import { Client, GatewayIntentBits } from 'discord.js';
import { Client as NotionClient } from '@notionhq/client';
import { GoogleGenAI } from '@google/genai';
import express from 'express';
import dotenv from 'dotenv';
import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import axios from 'axios';

puppeteer.use(StealthPlugin());
dotenv.config();

// --- 1. WEB SERVER ---
const app = express();
const port = process.env.PORT || 3000;
app.get('/', (req, res) => res.send('Enterprise Notion AI Agent is online!'));
app.listen(port, () => console.log(`Web server listening on port ${port}`));

// --- 2. CLIENT SETUP ---
const discordClient = new Client({ 
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] 
});
const notion = new NotionClient({ auth: process.env.NOTION_INTEGRATION_TOKEN });
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const channelRouter = {
  "1521061785556488314": "381422f573e280e3bdddd5a4b17ba19a"
};

// --- 3. GLOBAL SCHEMA CACHE ---
const schemaCache = {}; 
const CACHE_TTL = 60 * 60 * 1000; // 1 Hour

async function getDatabaseSchema(targetDatabaseId) {
  const now = Date.now();
  
  if (schemaCache[targetDatabaseId] && (now - schemaCache[targetDatabaseId].timestamp < CACHE_TTL)) {
    console.log("Using cached Notion database schema...");
    return schemaCache[targetDatabaseId].data;
  }

  console.log("Cache miss. Fetching fresh schema from Notion...");
  const databaseMeta = await notion.databases.retrieve({ database_id: targetDatabaseId });
  let schemaProperties;
  let targetParentPayload;

  if (databaseMeta.data_sources && databaseMeta.data_sources.length > 0) {
    const dataSourceId = databaseMeta.data_sources[0].id;
    const dataSourceMeta = await notion.dataSources.retrieve({ data_source_id: dataSourceId });
    schemaProperties = dataSourceMeta.properties;
    targetParentPayload = { type: "data_source_id", data_source_id: dataSourceId };
  } else {
    schemaProperties = databaseMeta.properties;
    targetParentPayload = { database_id: targetDatabaseId };
  }

  const cachedResult = { schemaProperties, targetParentPayload };
  schemaCache[targetDatabaseId] = {
    timestamp: now,
    data: cachedResult
  };

  return cachedResult;
}

// --- 4. THE HEADLESS WEB SCRAPER ---
async function scrapeUrlText(url) {
  console.log(`Spinning up stealth browser for: ${url}...`);
  let browser;
  try {
    browser = await puppeteer.launch({ 
      headless: "new",
      args: ['--no-sandbox', '--disable-setuid-sandbox'] 
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 45000 });
    const text = await page.evaluate(() => {
      document.querySelectorAll('script, style, nav, footer, noscript, header, [role="navigation"]').forEach(el => el.remove());
      return document.body.innerText.replace(/\s+/g, ' ').trim();
    });
    await browser.close();
    return text.substring(0, 5000); 
  } catch (error) {
    console.log(`Headless scrape failed for ${url}:`, error.message);
    if (browser) await browser.close();
    return null;
  }
}

// --- 5. DETAILED JOB-HUNT AI PARSER ---
async function extractDataUsingSchema(aiParts, schemaProperties) {
  const columnBlueprint = Object.entries(schemaProperties).map(([name, schema]) => {
    return `- "${name}" (Type: ${schema.type})`;
  });

  const instructions = `
    You are an expert AI data entry assistant parsing job postings into a structural database row.
    
    Target Database Columns:
    ${columnBlueprint.join('\n')}
    
    Instructions:
    1. Extract all matching information from the text/image to fill the database columns.
    2. Respond ONLY with a valid flat JSON object mapping column names to extracted values. Do not include markdown code block backticks.
    3. CRITICAL VALIDATION: Add a special key called "_isValid" (boolean). Set to true ONLY IF the input contains actual useful job application info or recognizable company details. Set to false if it's a login screen or junk text.
    4. STATUS WORKFLOW RULE: If there is a column for "Status", default its value to "To Apply" UNLESS the text explicitly indicates an application has already been submitted or an interview is scheduled.
    5. TECH STACK / TAGS RULE: If a column relates to "Tags", "Skills", or "Tech Stack", return an array of strings (or a comma-separated string) containing the core programming languages and frameworks requested (e.g., "React", "Node.js", "TypeScript").
    6. EXPERIENCE LEVEL RULE: Identify if the role is tailored for junior engineering levels. If there's a matching column for experience level or comments, explicitly note if it mentions "Junior", "Associate", "Entry-Level", or specific years of experience requirements.
    7. For numbers, return a pure number type or null.
  `;

  aiParts.unshift({ text: instructions });

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: aiParts,
    config: { responseMimeType: "application/json" }
  });

  return JSON.parse(response.text);
}

// --- 6. THE MESSAGE LISTENER ---
discordClient.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  const targetDatabaseId = channelRouter[message.channelId];
  if (!targetDatabaseId) return;

  try {
    console.log(`\n--- New Message received from channel: ${message.channelId} ---`);
    await message.react('👀');

    let geminiPayloadParts = [];

    // Step 1: Text & Link Scraping
    let finalPromptText = message.content;
    const urlRegex = /(https?:\/\/[^\s]+)/g;
    const urlsFound = message.content.match(urlRegex);

    if (urlsFound && urlsFound.length > 0) {
      const scrapedText = await scrapeUrlText(urlsFound[0]);
      if (scrapedText) {
        finalPromptText = `User Context: ${message.content}\n\nWebpage Content:\n${scrapedText}`;
      }
    }
    
    geminiPayloadParts.push({ text: `User Input: "${finalPromptText}"` });

    // Step 2: Image Scraping (Vision Processing)
    if (message.attachments.size > 0) {
      const attachment = message.attachments.first();
      if (attachment.contentType && attachment.contentType.startsWith('image/')) {
        console.log("Downloading image for Gemini Vision processing...");
        const imageResponse = await axios.get(attachment.url, { responseType: 'arraybuffer' });
        const base64Data = Buffer.from(imageResponse.data, 'binary').toString('base64');
        
        geminiPayloadParts.push({
          inlineData: {
            data: base64Data,
            mimeType: attachment.contentType
          }
        });
      }
    }

    // Step 3: Fetch cached or fresh schema
    const { schemaProperties, targetParentPayload } = await getDatabaseSchema(targetDatabaseId);

    // Step 4: Run AI Inference
    const extractedData = await extractDataUsingSchema(geminiPayloadParts, schemaProperties);
    console.log("AI Extracted Values:", extractedData);

    // Step 5: Content Validation Barrier
    if (extractedData._isValid === false) {
      await message.reactions.removeAll();
      await message.react('⚠️');
      await message.reply("🛑 **Unable to Extract Details!**\nI couldn't identify job details from that input. If it was a link, it might be blocking bot traffic. If it was an image, make sure the text is clear.");
      return; 
    }

    // Step 6: Map to Notion Properties Payload
    const finalPropertiesPayload = {};
    for (const [columnName, columnSchema] of Object.entries(schemaProperties)) {
      const aiValue = extractedData[columnName];
      if (aiValue === undefined || aiValue === null || columnName === '_isValid') continue;

      switch (columnSchema.type) {
        case 'title':
          finalPropertiesPayload[columnName] = { title: [{ text: { content: String(aiValue) } }] };
          break;
        case 'rich_text':
          finalPropertiesPayload[columnName] = { rich_text: [{ text: { content: String(aiValue) } }] };
          break;
        case 'number':
          const parsedNumber = Number(aiValue);
          if (!isNaN(parsedNumber)) finalPropertiesPayload[columnName] = { number: parsedNumber };
          break;
        case 'select':
          finalPropertiesPayload[columnName] = { select: { name: String(aiValue).trim() } };
          break;
        case 'multi_select':
          const tagsArray = Array.isArray(aiValue) 
            ? aiValue 
            : String(aiValue).split(',').map(t => t.trim());
          finalPropertiesPayload[columnName] = {
            multi_select: tagsArray.filter(Boolean).map(tag => ({ name: tag }))
          };
          break;
      }
    }

    // Step 7: Push payload directly to Notion
    await notion.pages.create({
      parent: targetParentPayload,
      properties: finalPropertiesPayload
    });

    await message.reactions.removeAll();
    await message.react('🤖');
    await message.react('✅');
    
  } catch (error) {
    console.error("Dynamic Sync Error:", error);
    await message.reactions.removeAll();
    await message.react('❌');
  }
});

discordClient.login(process.env.DISCORD_TOKEN);