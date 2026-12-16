"use strict";
const { REST, Routes, PermissionsBitField } = require("discord.js");
const cfg = require("./config");
const { slashJSON } = require("./commands");

const appIdFromToken = (t) => { try { return Buffer.from(t.split(".")[0], "base64").toString("utf8"); } catch { return ""; } };

function inviteUrl(appId) {
  const bits = new PermissionsBitField([
    "ViewChannel", "SendMessages", "EmbedLinks", "AttachFiles", "ReadMessageHistory",
    "AddReactions", "UseExternalEmojis", "ChangeNickname", "Connect", "Speak"
  ]).bitfield;
  return `https://discord.com/oauth2/authorize?client_id=${appId}&scope=bot%20applications.commands&permissions=${bits}`;
}

// GUILD_ID set  -> register to that server (instant) and clear global duplicates.
// GUILD_ID empty -> register globally.
async function registerCommands(token, appId) {
  const rest = new REST({ version: "10" }).setToken(token);
  const body = slashJSON();
  if (cfg.guildId) {
    try {
      await rest.put(Routes.applicationGuildCommands(appId, cfg.guildId), { body });
      await rest.put(Routes.applicationCommands(appId), { body: [] }).catch(() => {});
      return `${body.length} commands registered to server ${cfg.guildId}`;
    } catch (e) {
      console.warn(`[commands] Guild registration failed (${e.message}). Is the bot in server ${cfg.guildId}, invited with the applications.commands scope?`);
      console.warn(`[commands] Re-invite with: ${inviteUrl(appId)}`);
    }
  }
  await rest.put(Routes.applicationCommands(appId), { body });
  return `${body.length} commands registered globally`;
}

module.exports = { registerCommands, inviteUrl, appIdFromToken };

if (require.main === module) {
  if (!cfg.token) { console.error("DISCORD_TOKEN is missing."); process.exit(1); }
  registerCommands(cfg.token, cfg.clientId || appIdFromToken(cfg.token))
    .then(m => console.log("✅", m)).catch(e => { console.error("❌", e.message); process.exit(1); });
}
