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

// --- 1. WEB SERVER (KEEPS CLOUD INSTANCES AWAKE) ---
// Remember to hook this URL up to cron-job.org or UptimeRobot to ping every 14 minutes!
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

// 🚀 MULTI-CHANNEL ROUTER
const channelRouter = {
  // Your Rat Race (Job Hunt) Channel
  "1521061785556488314": { dbId: "381422f573e280e3bdddd5a4b17ba19a", type: "job" },
  // Your Brain Dump (Todo) Channel
  "YOUR_DISCORD_TODO_CHANNEL_ID": { dbId: "YOUR_CALENDAR_DATABASE_ID", type: "todo" }
};

// --- 3. GLOBAL SCHEMA CACHE ---
const schemaCache = {}; 
const CACHE_TTL = 60 * 60 * 1000; 

async function getDatabaseSchema(targetDatabaseId) {
  const now = Date.now();
  if (schemaCache[targetDatabaseId] && (now - schemaCache[targetDatabaseId].timestamp < CACHE_TTL)) {
    return schemaCache[targetDatabaseId].data;
  }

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
  schemaCache[targetDatabaseId] = { timestamp: now, data: cachedResult };
  return cachedResult;
}

// --- 4. THE HEADLESS WEB SCRAPER ---
async function scrapeUrlText(url) {
  let browser;
  try {
    browser = await puppeteer.launch({ headless: "new", args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 45000 });
    const text = await page.evaluate(() => {
      document.querySelectorAll('script, style, nav, footer, noscript').forEach(el => el.remove());
      return document.body.innerText.replace(/\s+/g, ' ').trim();
    });
    await browser.close();
    return text.substring(0, 5000); 
  } catch (error) {
    if (browser) await browser.close();
    return null;
  }
}

// --- 5. DYNAMIC MULTI-AGENT PARSER ---
async function extractDataUsingSchema(aiParts, schemaProperties, taskType) {
  const columnBlueprint = Object.entries(schemaProperties).map(([name, schema]) => {
    return `- "${name}" (Type: ${schema.type})`;
  });

  // Inject real-world time in both readable and strict ISO formats
  const todayText = new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const todayISO = new Date().toISOString().split('T')[0];

  let specificRules = "";
  if (taskType === "job") {
    specificRules = `
      4. STATUS RULE: Default the "Status" column to "To Apply". HOWEVER, if the user explicitly writes at the top or bottom of their message that they "applied" or "have applied", you MUST override this and set the status to "Applied".
      5. TAGS RULE: Extract core programming languages (e.g., "React", "Node.js") as an array.
      6. EXPERIENCE RULE: Summarize the "Experience Level" in 1 to 3 words MAX.
      7. SALARY RULE: Extract the full salary range exactly as written.
      8. DATE RULE: Any date value (like 'Application Date') MUST be formatted as a valid ISO 8601 string (YYYY-MM-DD). Do not write literal words like "July 1". For reference, today's date in ISO format is ${todayISO}.
    `;
  } else if (taskType === "todo") {
    specificRules = `
      4. TASK BREAKDOWN RULE: Break multiple tasks down into completely separate logical JSON objects.
      5. DATE RULE: Convert relative time (e.g., "tomorrow") into a strict "YYYY-MM-DD" format. Today is ${todayText} (${todayISO}).
      6. STATUS RULE: Default to "To Do" or "Not Started".
    `;
  }

  const instructions = `
    You are an expert AI data entry assistant.
    Target Database Columns:
    ${columnBlueprint.join('\n')}
    
    Instructions:
    1. Extract all matching information from the input to fill the database columns.
    2. RESPOND ONLY WITH A JSON ARRAY OF OBJECTS (e.g., [ {task 1} ]). Even if there is only 1 item, wrap it in an array!
    3. CRITICAL VALIDATION: Add a special key called "_isValid" (boolean) to each object. Set to true if it contains actual data.
    7. STRICT LINK RULE: You MUST extract any URL/Link provided in the prompt and map it directly to the "Reference Link" or "Website" column.
    ${specificRules}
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
discordClient.on('ready', () => {
  console.log(`✅ Bot is logged in as ${discordClient.user.tag}!`);
  console.log(`✅ Bot is monitoring the following channel IDs: ${Object.keys(channelRouter).join(', ')}`);
});

discordClient.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  
  const route = channelRouter[message.channelId];
  if (!route) return; // Ignore messages in unassigned channels

  const safeRemoveReaction = async () => {
    try {
      const reaction = message.reactions.cache.get('👀');
      if (reaction) await reaction.users.remove(discordClient.user.id);
    } catch (e) {}
  };

  try {
    await message.react('👀');
    let geminiPayloadParts = [];

    // Step 1: Text & Link Scraping
    let finalPromptText = message.content;
    const urlRegex = /(https?:\/\/[^\s]+)/g;
    const urlsFound = message.content.match(urlRegex);

    if (urlsFound && urlsFound.length > 0) {
      const scrapedText = await scrapeUrlText(urlsFound[0]);
      finalPromptText = scrapedText 
        ? `User Context: ${message.content}\nScraped URL: ${urlsFound[0]}\nWebpage Content:\n${scrapedText}`
        : `User Context: ${message.content}\nScraped URL: ${urlsFound[0]}`;
    }
    
    geminiPayloadParts.push({ text: `User Input: "${finalPromptText}"` });

    // Step 2: Image Scraping
    if (message.attachments.size > 0) {
      const attachment = message.attachments.first();
      if (attachment.contentType?.startsWith('image/')) {
        const imageResponse = await axios.get(attachment.url, { responseType: 'arraybuffer' });
        geminiPayloadParts.push({
          inlineData: { data: Buffer.from(imageResponse.data, 'binary').toString('base64'), mimeType: attachment.contentType }
        });
      }
    }

    // Step 3: Fetch Schema
    const { schemaProperties, targetParentPayload } = await getDatabaseSchema(route.dbId);

    // Step 4: Run AI Inference
    const extractedDataArray = await extractDataUsingSchema(geminiPayloadParts, schemaProperties, route.type);
    console.log("AI Extracted Array:", extractedDataArray);

    let createdCount = 0;

    // Step 5: Process and Push Payload
    for (const extractedData of extractedDataArray) {
      if (extractedData._isValid === false) continue;

      const finalPropertiesPayload = {};
      for (const [columnName, columnSchema] of Object.entries(schemaProperties)) {
        const aiValue = extractedData[columnName];
        
        // 🔥 THE FIX: Skip empty strings ('') so Notion doesn't crash!
        if (aiValue === undefined || aiValue === null || aiValue === '' || columnName === '_isValid') continue;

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
            const tagsArray = Array.isArray(aiValue) ? aiValue : String(aiValue).split(',').map(t => t.trim());
            finalPropertiesPayload[columnName] = { multi_select: tagsArray.filter(Boolean).map(tag => ({ name: tag })) };
            break;
          case 'url':
            let validUrl = String(aiValue).trim();
            if (!validUrl.startsWith('http')) validUrl = `https://${validUrl}`;
            finalPropertiesPayload[columnName] = { url: validUrl };
            break;
          case 'email':
            finalPropertiesPayload[columnName] = { email: String(aiValue).trim() };
            break;
          case 'date':
            // Forces strict parsing to avoid Notion API crashes
            finalPropertiesPayload[columnName] = { date: { start: String(aiValue).trim() } };
            break;
        }
      }

      // Bulletproof Link Injection
      if (urlsFound && urlsFound.length > 0) {
        if (schemaProperties['Reference Link']) finalPropertiesPayload['Reference Link'] = { url: urlsFound[0] };
        else if (schemaProperties['Website']) finalPropertiesPayload['Website'] = { url: urlsFound[0] };
      }

      // Push payload directly to Notion
      await notion.pages.create({
        parent: targetParentPayload,
        properties: finalPropertiesPayload
      });
      createdCount++;
    }

    await safeRemoveReaction();
    
    if (createdCount > 0) {
      await message.react('🤖');
      await message.react('✅');
    } else {
      await message.react('⚠️');
      await message.reply("🛑 **Unable to Extract Details!** Couldn't parse the data properly.");
    }
    
  } catch (error) {
    console.error("Dynamic Sync Error:", error);
    await safeRemoveReaction();
    await message.react('❌');
  }
});

discordClient.login(process.env.DISCORD_TOKEN);