import { Client, GatewayIntentBits } from 'discord.js';
import { Client as NotionClient } from '@notionhq/client';
import express from 'express';
import dotenv from 'dotenv';

dotenv.config();

// --- 1. THE WEB SERVER (For Cloud Hosting) ---
const app = express();
const port = process.env.PORT || 3000;

app.get('/', (req, res) => {
  res.send('Notion Bot is alive and running!');
});

app.listen(port, () => {
  console.log(`Web server listening on port ${port}`);
});

// --- 2. THE DISCORD & NOTION SETUP ---
const discordClient = new Client({ 
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] 
});

const notion = new NotionClient({ auth: process.env.NOTION_INTEGRATION_TOKEN });

const channelRouter = {
  //"YOUR_DISCORD_CHANNEL_ID": "YOUR_NOTION_DATABASE_ID",
  "1521061785556488314":"381422f573e280e3bdddd5a4b17ba19a",
  // Add more as you build your dashboard out!
};

// --- 3. THE LISTENER ---
discordClient.on('messageCreate', async (message) => {
  const targetDatabaseId = channelRouter[message.channelId];
  if (message.author.bot || !targetDatabaseId) return;

  try {
    await notion.pages.create({
      parent: { database_id: targetDatabaseId },
      properties: {
        Company: {
          title: [{ text: { content: message.content.trim() } }]
        }
      }
    });
    await message.react('✅');
  } catch (error) {
    console.error("Sync Error:", error);
    await message.react('❌');
  }
});

discordClient.login(process.env.DISCORD_TOKEN);