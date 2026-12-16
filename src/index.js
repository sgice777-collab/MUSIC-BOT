"use strict";
const { Client, GatewayIntentBits, Partials, Events, ActivityType } = require("discord.js");
const cfg = require("./config");
const sources = require("./sources");
const panel = require("./panel");
const { sessions, onSession } = require("./player");
const { commands, byName, parsePrefix, execute, handlePick, usage } = require("./commands");
const { registerCommands, inviteUrl } = require("./deploy-commands");

if (!cfg.token) { console.error("DISCORD_TOKEN is missing. Set it in .env or your host's variables."); process.exit(1); }

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildVoiceStates],
  partials: [Partials.Channel]
});

// ---------- per-session wiring ----------
onSession((s) => {
  s.on("notice", (t) => s.textChannel?.send({ content: String(t).slice(0, 1900), allowedMentions: { parse: [] } }).catch(() => {}));
  s.on("trackstart", () => {
    const ch = cfg.panelChannelId && s.textChannel?.guild?.channels.cache.get(cfg.panelChannelId);
    panel.sendPanel(s, ch?.isTextBased?.() ? ch : s.textChannel);
  });
  s.on("empty", () => panel.refreshPanel(s));
  s.on("update", () => {
    clearTimeout(s._refresh);
    s._refresh = setTimeout(() => panel.refreshPanel(s), 700);
  });
});
setInterval(() => {
  for (const s of sessions.values()) if (s.current && !s.paused && s.panelMsg && !s.game) panel.refreshPanel(s);
}, 15_000).unref();

// ---------- replies ----------
const safeText = (t) => (t.length > 1990 ? t.slice(0, 1989) + "…" : t);
const norm = (r) => (typeof r === "string" ? { content: safeText(r) } : r);

// ---------- prefix commands ----------
client.on(Events.MessageCreate, async (m) => {
  try {
    if (m.author.bot || !m.guild) return;
    if (!m.content.startsWith(cfg.prefix)) { sessions.get(m.guildId)?.game?.onMessage(m); return; }
    const body = m.content.slice(cfg.prefix.length).trim();
    const name = body.split(/\s+/)[0]?.toLowerCase();
    const c = name && byName.get(name);
    if (!c) return;                                          // not ours: stay silent
    if (!m.channel.permissionsFor(m.guild.members.me)?.has("SendMessages")) return;
    const member = m.member ?? await m.guild.members.fetch(m.author.id);
    const reply = (r) => m.reply({ ...norm(r), allowedMentions: { parse: [], repliedUser: false } })
      .catch(() => m.channel.send({ ...norm(r), allowedMentions: { parse: [] } }));
    try {
      const opts = parsePrefix(c, body.slice(name.length), m);
      m.channel.sendTyping().catch(() => {});
      const r = await execute(c, { client, guild: m.guild, member, user: m.author, channel: m.channel, message: m, opts });
      if (r) await reply(r);
    } catch (e) { await reply(`⚠️ ${e.message}`); if (!e.expected) console.warn(`[!${c.name}]`, e.message); }
  } catch (e) { console.error("[messageCreate]", e); }
});

// ---------- slash commands + components ----------
client.on(Events.InteractionCreate, async (i) => {
  try {
    if (!i.guild) return;
    if (i.isChatInputCommand()) {
      const c = commands.find(x => x.name === i.commandName);
      if (!c) return;
      await i.deferReply();
      const opts = {};
      for (const d of i.options.data) opts[d.name] = d.attachment ?? d.value;
      try {
        const r = await execute(c, { client, guild: i.guild, member: i.member, user: i.user, channel: i.channel, interaction: i, opts });
        if (r) await i.editReply(norm(r));
        else { await i.editReply("📟 Done."); setTimeout(() => i.deleteReply().catch(() => {}), 2500); }
      } catch (e) {
        console.warn(`[/${c.name}]`, e.message);
        await i.editReply({ content: safeText(`⚠️ ${e.message}`), embeds: [], components: [] }).catch(() => {});
      }
      return;
    }
    if ((i.isButton() || i.isStringSelectMenu()) && i.customId.startsWith("mew_")) {
      if (i.customId === "mew_pick") return handlePick(i);
      return panel.handleComponent(i, (g) => require("./player").getSession(g));
    }
  } catch (e) { console.error("[interaction]", e); }
});

// ---------- leave when alone ----------
client.on(Events.VoiceStateUpdate, (_o, n) => {
  const s = sessions.get(n.guild.id);
  if (!s?.connection) return;
  const ch = n.guild.channels.cache.get(s.voiceChannelId);
  if (ch) s.checkAlone(ch.members.filter(x => !x.user.bot).size);
});

// ---------- lifecycle ----------
client.once(Events.ClientReady, async (c) => {
  console.log(`✅ Logged in as ${c.user.tag} · prefix "${cfg.prefix}" · ${commands.length} commands`);
  c.user.setActivity(`${cfg.prefix}help · /play`, { type: ActivityType.Listening });
  console.log(`🔗 Invite: ${inviteUrl(c.application.id)}`);
  try { console.log("🧭", await registerCommands(cfg.token, c.application.id)); }
  catch (e) { console.error("❌ Slash registration failed:", e.message); }
  const v = await sources.version();
  if (v) { console.log(`🎞️ yt-dlp ${v} · ffmpeg ${cfg.ffmpeg}`); sources.selfUpdate(); }
  else console.error(`❌ yt-dlp not runnable at "${cfg.ytdlp}". Run "npm install" again or set YTDLP_PATH — playback will fail until fixed.`);
});

client.on(Events.Error, (e) => console.error("[client]", e.message));
process.on("unhandledRejection", (e) => console.error("[unhandledRejection]", e));
process.on("uncaughtException", (e) => console.error("[uncaughtException]", e));

let closing = false;
async function shutdown() {
  if (closing) return; closing = true;
  for (const s of sessions.values()) { try { s.leave(); } catch { /* ignore */ } }
  await client.destroy();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

client.login(cfg.token).catch((e) => {
  if (/disallowed intents/i.test(e.message))
    console.error("❌ Message Content Intent is OFF. Discord Developer Portal → your app → Bot → enable 'MESSAGE CONTENT INTENT' → Save.");
  else if (/invalid token/i.test(e.message)) console.error("❌ DISCORD_TOKEN is invalid. Reset it in the Developer Portal and update the variable.");
  else console.error("❌ Login failed:", e.message);
  process.exit(1);
});
