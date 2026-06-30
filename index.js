import { Client, GatewayIntentBits } from 'discord.js';
import { Client as NotionClient } from '@notionhq/client';
import { GoogleGenAI } from '@google/genai';
import express from 'express';
import dotenv from 'dotenv';

dotenv.config();

// --- 1. WEB SERVER ---
const app = express();
const port = process.env.PORT || 3000;
app.get('/', (req, res) => res.send('Dynamic AI Notion Bot is online!'));
app.listen(port, () => console.log(`Web server listening on port ${port}`));

// --- 2. CLIENT SETUP ---
const discordClient = new Client({ 
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] 
});
const notion = new NotionClient({ auth: process.env.NOTION_INTEGRATION_TOKEN });
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const channelRouter = {
  //"YOUR_DISCORD_CHANNEL_ID": "YOUR_NOTION_DATABASE_ID",
  "1521061785556488314":"381422f573e280e3bdddd5a4b17ba19a",
};

// --- 3. DYNAMIC AI PARSER ---import { Client, GatewayIntentBits } from 'discord.js';
import { Client as NotionClient } from '@notionhq/client';
import { GoogleGenAI } from '@google/genai';
import express from 'express';
import dotenv from 'dotenv';
import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';

// Tell Puppeteer to use the stealth plugin to avoid anti-bot walls
puppeteer.use(StealthPlugin());

dotenv.config();

// --- 1. WEB SERVER ---
const app = express();
const port = process.env.PORT || 3000;
app.get('/', (req, res) => res.send('Ultimate Notion AI Bot is online!'));
app.listen(port, () => console.log(`Web server listening on port ${port}`));

// --- 2. CLIENT SETUP ---
const discordClient = new Client({ 
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] 
});
const notion = new NotionClient({ auth: process.env.NOTION_INTEGRATION_TOKEN });
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const channelRouter = {
  //"YOUR_DISCORD_CHANNEL_ID": "YOUR_NOTION_DATABASE_ID",
  "1521061785556488314":"381422f573e280e3bdddd5a4b17ba19a",
};

// --- 3. THE HEADLESS WEB SCRAPER ---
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

// --- 4. DYNAMIC AI PARSER ---
async function extractDataUsingSchema(rawText, schemaProperties) {
  const columnBlueprint = Object.entries(schemaProperties).map(([name, schema]) => {
    return `- "${name}" (Type: ${schema.type})`;
  });

  const prompt = `
    You are an AI data entry assistant extracting unstructured text into a JSON database row.
    
    Target Database Columns:
    ${columnBlueprint.join('\n')}
    
    User Input / Web Page Content: 
    "${rawText}"
    
    Instructions:
    1. Extract relevant pieces of information from the text to match the Target Database Columns.
    2. Respond ONLY with a valid flat JSON object mapping column names to extracted values. 
    3. CRITICAL VALIDATION: Add a special key called "_isValid" (boolean). Set this to true ONLY IF the text contains actual useful job application information. Set it to false if the text looks like a login screen, CAPTCHA, "Access Denied", or is completely irrelevant.
    4. CRITICAL STATUS RULE: If there is a column for "Status" (or similar), default its value to "Applied" UNLESS the text explicitly states or strongly implies otherwise (e.g., "interviewing", "got an offer", "rejected").
    5. Do not include markdown code block formatting or backticks.
    6. For numbers, return a pure number type or null. 
    7. For 'select' fields, provide a single string value that fits best.
  `;

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: prompt,
    config: { responseMimeType: "application/json" }
  });

  return JSON.parse(response.text);
}

// --- 5. THE MESSAGE LISTENER ---
discordClient.on('messageCreate', async (message) => {
  const targetDatabaseId = channelRouter[message.channelId];
  if (message.author.bot || !targetDatabaseId) return;

  try {
    console.log(`\n--- New Message received from channel: ${message.channelId} ---`);
    await message.react('👀');

    // Step 1: Check for URLs in the Discord message
    let finalPromptText = message.content;
    const urlRegex = /(https?:\/\/[^\s]+)/g;
    const urlsFound = message.content.match(urlRegex);

    if (urlsFound && urlsFound.length > 0) {
      const scrapedText = await scrapeUrlText(urlsFound[0]);
      if (scrapedText) {
        finalPromptText = `User Context: ${message.content}\n\nWebpage Content:\n${scrapedText}`;
      }
    }

    // Step 2: Fetch the live database schema from Notion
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

    // Step 3: Feed everything to Gemini
    const extractedData = await extractDataUsingSchema(finalPromptText, schemaProperties);
    console.log("AI Extracted Values:", extractedData);

    // Step 4: Check if the AI flagged it as junk data
    if (extractedData._isValid === false) {
      await message.reactions.removeAll();
      await message.react('⚠️');
      await message.reply("🛑 **Anti-Bot Wall Detected!**\nI couldn't read the details from that link. The website is likely hiding behind a login wall (like LinkedIn).\n\n*Fix: Copy the actual text of the job description and paste it here instead!*");
      return; 
    }

    // Step 5: Map data back to Notion
    const finalPropertiesPayload = {};
    for (const [columnName, columnSchema] of Object.entries(schemaProperties)) {
      const aiValue = extractedData[columnName];
      // Ignore undefined, null, or our secret validation flag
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
      }
    }

    // Step 6: Write to Notion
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
async function extractDataUsingSchema(rawText, schemaProperties) {
  // Build a simplified blueprint of the database columns for Gemini to read
  const columnBlueprint = Object.entries(schemaProperties).map(([name, schema]) => {
    return `- "${name}" (Type: ${schema.type})`;
  });

  const prompt = `
    You are an AI data entry assistant. Your job is to extract unstructured text into a structured JSON database row.
    
    Target Database Columns:
    ${columnBlueprint.join('\n')}
    
    User Input Text: "${rawText}"
    
    Instructions:
    1. Extract relevant pieces of information from the user input text that match the Target Database Columns.
    2. Respond ONLY with a valid flat JSON object mapping column names to extracted values. 
    3. Do not include markdown code block formatting or backticks.
    4. For numbers, return a pure number type or null. 
    5. For 'select' fields, provide a single string value that fits best.
  `;

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: prompt,
    config: { responseMimeType: "application/json" }
  });

  return JSON.parse(response.text);
}

// --- 4. THE MESSAGE LISTENER ---
// --- 4. THE MESSAGE LISTENER ---
discordClient.on('messageCreate', async (message) => {
  const targetDatabaseId = channelRouter[message.channelId];
  if (message.author.bot || !targetDatabaseId) return;

  try {
    console.log(`\n--- New Message received from channel: ${message.channelId} ---`);
    
    // Step 1: Fetch the live database schema from Notion
    const databaseMeta = await notion.databases.retrieve({ database_id: targetDatabaseId });
    
    let schemaProperties;
    let targetParentPayload;

    // Handle Notion's 2025 API split (Databases vs. Data Sources)
    if (databaseMeta.data_sources && databaseMeta.data_sources.length > 0) {
      const dataSourceId = databaseMeta.data_sources[0].id;
      // Fetch the actual data source to get the column schema
      const dataSourceMeta = await notion.dataSources.retrieve({ data_source_id: dataSourceId });
      schemaProperties = dataSourceMeta.properties;
      targetParentPayload = { type: "data_source_id", data_source_id: dataSourceId };
    } else {
      // Legacy fallback just in case
      schemaProperties = databaseMeta.properties;
      targetParentPayload = { database_id: targetDatabaseId };
    }

    // Step 2: Feed the text and live schema layout to Gemini
    const extractedData = await extractDataUsingSchema(message.content, schemaProperties);
    console.log("AI Extracted Values:", extractedData);

    // Step 3: Map the AI data back to Notion's exact property formatting rules dynamically
    const finalPropertiesPayload = {};

    for (const [columnName, columnSchema] of Object.entries(schemaProperties)) {
      const aiValue = extractedData[columnName];
      if (aiValue === undefined || aiValue === null) continue;

      switch (columnSchema.type) {
        case 'title':
          finalPropertiesPayload[columnName] = {
            title: [{ text: { content: String(aiValue) } }]
          };
          break;
          
        case 'rich_text':
          finalPropertiesPayload[columnName] = {
            rich_text: [{ text: { content: String(aiValue) } }]
          };
          break;
          
        case 'number':
          const parsedNumber = Number(aiValue);
          if (!isNaN(parsedNumber)) {
            finalPropertiesPayload[columnName] = { number: parsedNumber };
          }
          break;
          
        case 'select':
          finalPropertiesPayload[columnName] = {
            select: { name: String(aiValue).trim() }
          };
          break;

        default:
          console.log(`Skipping unsupported property type: ${columnSchema.type} for column ${columnName}`);
          break;
      }
    }

    // Step 4: Write to Notion using the dynamically detected parent type
    await notion.pages.create({
      parent: targetParentPayload,
      properties: finalPropertiesPayload
    });

    await message.react('🤖');
    await message.react('✅');
    console.log("Successfully logged row dynamically!");
    
  } catch (error) {
    console.error("Dynamic Sync Error:", error);
    await message.react('❌');
  }
});

discordClient.login(process.env.DISCORD_TOKEN);