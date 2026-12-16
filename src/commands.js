"use strict";
// One definition per command. The same spec drives the slash-command registration,
// the "!" prefix parser, permission checks and /help, so the two input styles can't drift apart.
const {
  SlashCommandBuilder, InteractionContextType, PermissionFlagsBits, EmbedBuilder,
  ActionRowBuilder, StringSelectMenuBuilder, ApplicationIntegrationType
} = require("discord.js");
const cfg = require("./config");
const sources = require("./sources");
const profile = require("./profile");
const panel = require("./panel");
const { getSession, VIBES } = require("./player");
const { runBattle } = require("./features/battle");
const { startGuess } = require("./features/guess");
const { fmt, parseTime, clip, mdSafe } = require("./util");

const O = (type, name, desc, extra = {}) => ({ type, name, desc, ...extra });
const VIBE_CHOICES = Object.entries(VIBES).map(([k, v]) => [k, `${v.emoji} ${v.label}`]);

// ---------- helpers ----------
const sessionOf = (ctx) => getSession(ctx.guild.id);
const requester = (ctx) => ({ id: ctx.user.id, name: ctx.member?.displayName || ctx.user.username });

async function needVoice(ctx) {
  const vc = ctx.member.voice?.channel;
  if (!vc) throw new Error("Join a voice channel first.");
  const s = sessionOf(ctx);
  if (s.connection && s.voiceChannelId !== vc.id && (s.current || s.game))
    throw new Error(`I'm already playing in <#${s.voiceChannelId}>.`);
  const p = vc.permissionsFor(ctx.guild.members.me);
  if (!p?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak]))
    throw new Error(`I need **View Channel, Connect and Speak** in ${vc}.`);
  await s.connect(vc, ctx.channel);
  profile.bannerFor(ctx.client, ctx.guild.id).then(u => { s.bannerUrl = u; }).catch(() => {});
  return s;
}
function needControl(ctx) {
  const s = sessionOf(ctx);
  if (!s.connection) throw new Error("I'm not in a voice channel.");
  if (ctx.member.voice?.channelId !== s.voiceChannelId) throw new Error("Join my voice channel first.");
  return s;
}
const needPlaying = (s) => { if (!s.current) throw new Error("Nothing is playing."); return s; };
const idx = (n, len, what = "position") => {
  if (!Number.isInteger(n) || n < 1 || n > len) throw new Error(`Pick a ${what} between 1 and ${len || 1}.`);
  return n - 1;
};

// ---------- command table ----------
const commands = [
  // ===== Music =====
  { name: "play", aliases: ["p"], cat: "🎵 Music", desc: "Play a song, YouTube/SoundCloud link, playlist or Spotify link",
    opts: [O("string", "query", "Song name or link", { required: true }), O("bool", "next", "Put it at the front of the queue")],
    async run(ctx) {
      const s = await needVoice(ctx);
      const tracks = await sources.resolve(ctx.opts.query, requester(ctx));
      if (!tracks.length) throw new Error("No results found.");
      const idle = !s.current && !s.advancing;
      await s.enqueue(tracks, { next: !!ctx.opts.next });
      if (idle && !s.current) return "⚠️ I couldn't start playback — see the message above.";
      if (tracks.length > 1) return `✅ Added **${tracks.length}** tracks to the queue.`;
      const t = tracks[0];
      return idle ? `▶️ Starting **${mdSafe(clip(t.title, 120))}**` : `✅ Queued **${mdSafe(clip(t.title, 120))}** · \`${t.duration ? fmt(t.duration) : "live"}\` · position **${ctx.opts.next ? 1 : s.queue.length}**`;
    } },

  { name: "search", aliases: ["find"], cat: "🎵 Music", desc: "Search and pick from the top 5 results",
    opts: [O("string", "query", "What to search for", { required: true })],
    async run(ctx) {
      if (!ctx.member.voice?.channel) throw new Error("Join a voice channel first.");
      const res = await sources.search(ctx.opts.query, 5, requester(ctx));
      if (!res.length) throw new Error("No results found.");
      pending.set(ctx.user.id, { res, at: Date.now(), guildId: ctx.guild.id });
      const menu = new StringSelectMenuBuilder().setCustomId("mew_pick").setPlaceholder("Choose a track")
        .addOptions(res.map((t, i) => ({ label: clip(t.title, 100), description: clip(`${t.artist || t.source} · ${t.duration ? fmt(t.duration) : "live"}`, 100), value: String(i) })));
      return { content: `🔎 Results for **${mdSafe(clip(ctx.opts.query, 80))}**`, components: [new ActionRowBuilder().addComponents(menu)] };
    } },

  { name: "join", aliases: ["summon"], cat: "🎵 Music", desc: "Make the bot join your voice channel", opts: [],
    async run(ctx) { await needVoice(ctx); return "✅ Joined."; } },
  { name: "leave", aliases: ["dc", "disconnect"], cat: "🎵 Music", desc: "Stop and leave the voice channel", opts: [],
    async run(ctx) { needControl(ctx).leave(); return "👋 Disconnected."; } },
  { name: "nowplaying", aliases: ["np"], cat: "🎵 Music", desc: "Show the control panel for the current track", opts: [],
    async run(ctx) { const s = sessionOf(ctx); await panel.sendPanel(s, ctx.channel); return null; } },
  { name: "panel", cat: "🎵 Music", desc: "Post the interactive control panel here", opts: [],
    async run(ctx) { const s = sessionOf(ctx); await panel.sendPanel(s, ctx.channel); return null; } },
  { name: "queue", aliases: ["q"], cat: "🎵 Music", desc: "Show the queue", opts: [O("int", "page", "Page number", { min: 1 })],
    async run(ctx) { return { embeds: [panel.queueEmbed(sessionOf(ctx), ctx.opts.page || 1)] }; } },
  { name: "remove", aliases: ["rm"], cat: "🎵 Music", desc: "Remove a track from the queue",
    opts: [O("int", "position", "Queue position", { required: true, min: 1 })],
    async run(ctx) {
      const s = needControl(ctx);
      const [t] = s.queue.splice(idx(ctx.opts.position, s.queue.length), 1); s.update();
      return `🗑️ Removed **${mdSafe(clip(t.title, 100))}**.`;
    } },
  { name: "move", cat: "🎵 Music", desc: "Move a queued track to another position",
    opts: [O("int", "from", "Current position", { required: true, min: 1 }), O("int", "to", "New position", { required: true, min: 1 })],
    async run(ctx) {
      const s = needControl(ctx);
      const a = idx(ctx.opts.from, s.queue.length, "source position"), b = idx(ctx.opts.to, s.queue.length, "target position");
      const [t] = s.queue.splice(a, 1); s.queue.splice(b, 0, t); s.update();
      return `↕️ Moved **${mdSafe(clip(t.title, 100))}** to position **${b + 1}**.`;
    } },
  { name: "clear", cat: "🎵 Music", desc: "Clear the queue (keeps the current track)", opts: [],
    async run(ctx) { const s = needControl(ctx); const n = s.queue.length; s.queue = []; s.update(); return `🧹 Cleared **${n}** track${n === 1 ? "" : "s"}.`; } },

  // ===== Controls =====
  { name: "pause", cat: "⏯️ Controls", desc: "Pause playback", opts: [],
    async run(ctx) { const s = needPlaying(needControl(ctx)); return s.pause() ? "⏸️ Paused." : "Already paused."; } },
  { name: "resume", aliases: ["r"], cat: "⏯️ Controls", desc: "Resume playback", opts: [],
    async run(ctx) { const s = needControl(ctx); return s.resume() ? "▶️ Resumed." : "Nothing to resume."; } },
  { name: "skip", aliases: ["s", "next"], cat: "⏯️ Controls", desc: "Skip the current track", opts: [],
    async run(ctx) { needPlaying(needControl(ctx)).skip(); return "⏭️ Skipped."; } },
  { name: "skipto", cat: "⏯️ Controls", desc: "Jump ahead to a queue position",
    opts: [O("int", "position", "Queue position", { required: true, min: 1 })],
    async run(ctx) {
      const s = needControl(ctx); const i = idx(ctx.opts.position, s.queue.length);
      const [t] = s.queue.splice(i, 1); s.queue.unshift(t);
      s.queue.splice(1, i);                     // drop what was skipped over
      s.skip(); return `⏩ Jumping to **${mdSafe(clip(t.title, 100))}**.`;
    } },
  { name: "previous", aliases: ["prev", "back"], cat: "⏯️ Controls", desc: "Play the previous track", opts: [],
    async run(ctx) { await needControl(ctx).previous(); return "⏮️ Going back."; } },
  { name: "stop", cat: "⏯️ Controls", desc: "Stop playback and clear the queue", opts: [],
    async run(ctx) { needControl(ctx).stop(); return "⏹️ Stopped."; } },
  { name: "shuffle", aliases: ["sh"], cat: "⏯️ Controls", desc: "Shuffle the queue", opts: [],
    async run(ctx) { const s = needControl(ctx); s.shuffleQueue(); return `🔀 Shuffled **${s.queue.length}** tracks.`; } },
  { name: "loop", aliases: ["l"], cat: "⏯️ Controls", desc: "Set loop mode (or cycle it)",
    opts: [O("string", "mode", "off, track or queue", { choices: [["off", "Off"], ["track", "Track"], ["queue", "Queue"]] })],
    async run(ctx) {
      const s = needControl(ctx);
      if (ctx.opts.mode) { s.loop = ctx.opts.mode; s.update(); } else s.cycleLoop();
      return `🔁 Loop: **${s.loop}**`;
    } },
  { name: "volume", aliases: ["vol"], cat: "⏯️ Controls", desc: "Show or set the volume (0-200%)",
    opts: [O("int", "percent", "Volume in percent", { min: 0, max: 200 })],
    async run(ctx) {
      const s = sessionOf(ctx);
      if (ctx.opts.percent === undefined) return `🔊 Volume is **${Math.round(s.volume * 100)}%**.`;
      needControl(ctx); s.setVolume(ctx.opts.percent); return `🔊 Volume set to **${ctx.opts.percent}%**.`;
    } },
  { name: "seek", cat: "⏯️ Controls", desc: "Jump to a time (1:23, 90, 1m30s) or +/- seconds",
    opts: [O("string", "time", "e.g. 1:23, 90, +30, -15", { required: true })],
    async run(ctx) {
      const s = needPlaying(needControl(ctx));
      const raw = String(ctx.opts.time).trim();
      const rel = /^[+-]\d+$/.test(raw) ? Number(raw) : null;
      const target = rel !== null ? s.position + rel : parseTime(raw);
      if (target === null || target < 0) throw new Error("Couldn't read that time. Try `1:23`, `90`, `+30` or `-15`.");
      await s.seek(target); return `⏩ Jumped to **${fmt(target)}**.`;
    } },

  // ===== Audio FX =====
  { name: "vibe", cat: "🎛️ Audio FX", desc: "Change the sound: nightcore, slowed+reverb, 8D, bass boost, karaoke…",
    opts: [O("string", "name", "Vibe preset", { required: true, choices: VIBE_CHOICES })],
    async run(ctx) { const s = needControl(ctx); await s.setVibe(ctx.opts.name); const v = VIBES[ctx.opts.name]; return `${v.emoji} Vibe: **${v.label}**`; } },
  { name: "speed", cat: "🎛️ Audio FX", desc: "Change playback speed (0.5×–2×) without changing pitch",
    opts: [O("number", "rate", "Speed multiplier, e.g. 1.25", { required: true, min: 0.5, max: 2 })],
    async run(ctx) { const s = needControl(ctx); await s.setSpeed(ctx.opts.rate); return `⏱️ Speed: **${s.userSpeed}×**`; } },
  { name: "sleep", cat: "🎛️ Audio FX", desc: "Sleep timer: fade out and leave after N minutes (0 cancels)",
    opts: [O("int", "minutes", "Minutes (0 = cancel)", { required: true, min: 0, max: 720 })],
    async run(ctx) {
      const s = needControl(ctx); s.setSleep(ctx.opts.minutes);
      return ctx.opts.minutes ? `😴 I'll fade out and leave <t:${Math.floor(s.sleepAt / 1000)}:R>.` : "⏰ Sleep timer cancelled.";
    } },
  { name: "autodj", aliases: ["dj"], cat: "🎛️ Audio FX", desc: "Auto-DJ keeps similar songs coming; optional mood (e.g. chill, workout)",
    opts: [O("string", "mood", "Mood or genre, or 'off'")],
    async run(ctx) {
      const s = needControl(ctx); const m = (ctx.opts.mood || "").trim();
      if (m.toLowerCase() === "off") s.autoDj = false;
      else { s.autoDj = m ? true : !s.autoDj; if (m) s.mood = m; else if (!s.autoDj) s.mood = ""; }
      s.update();
      if (s.autoDj && !s.current && !s.advancing && s.history[0]) await s.advance();
      return s.autoDj ? `🤖 Auto-DJ **on**${s.mood ? ` · mood: **${clip(mdSafe(s.mood), 40)}**` : ""}` : "🤖 Auto-DJ **off**";
    } },

  // ===== Fun / social =====
  { name: "voteskip", aliases: ["vs"], cat: "🎉 Social", desc: "Vote to skip — passes when half the listeners agree", opts: [],
    async run(ctx) {
      const s = needPlaying(needControl(ctx));
      const vc = ctx.guild.channels.cache.get(s.voiceChannelId);
      const listeners = vc ? vc.members.filter(m => !m.user.bot).size : 1;
      s.voteSkips.add(ctx.user.id);
      const need = Math.max(1, Math.ceil(listeners / 2));
      if (s.voteSkips.size >= need) { s.skip(); return `🗳️ Vote passed (${s.voteSkips.size}/${need}) — skipping.`; }
      return `🗳️ Skip vote **${s.voteSkips.size}/${need}**.`;
    } },
  { name: "battle", cat: "🎉 Social", desc: "Pit two songs against each other — the room votes, the winner plays next",
    opts: [O("string", "song_a", "First song or link", { required: true, quote: true }), O("string", "song_b", "Second song or link", { required: true })],
    async run(ctx) { const s = await needVoice(ctx); return runBattle(s, ctx.channel, requester(ctx), ctx.opts.song_a, ctx.opts.song_b); } },
  { name: "guess", cat: "🎉 Social", desc: "Blind-test game: guess the song from a 20-second clip",
    opts: [O("int", "rounds", "Rounds (3-15, default 5)", { min: 3, max: 15 }), O("string", "query", "Genre / artist / playlist idea, e.g. 90s hits"), O("bool", "stop", "Stop the running game")],
    async run(ctx) {
      const s = sessionOf(ctx);
      if (ctx.opts.stop) { if (!s.game) return "No game is running."; await s.game.stop(); return "🛑 Game stopped."; }
      if (!ctx.opts.query) throw new Error("Tell me what to quiz on, e.g. `/guess query:90s hits`.");
      await needVoice(ctx);
      return startGuess(s, ctx.channel, requester(ctx), ctx.opts.query, ctx.opts.rounds || 5);
    } },
  { name: "history", cat: "🎉 Social", desc: "Recently played tracks", opts: [],
    async run(ctx) {
      const h = sessionOf(ctx).history.slice(0, 10);
      if (!h.length) return "Nothing played yet.";
      return { embeds: [new EmbedBuilder().setColor(cfg.color.play).setTitle("🕘 Recently played")
        .setDescription(h.map((t, i) => `\`${i + 1}.\` [${clip(mdSafe(t.title), 70)}](${t.url})`).join("\n"))
        .setFooter({ text: "Use /replay <number> to play one again" })] };
    } },
  { name: "replay", cat: "🎉 Social", desc: "Play a track from /history again",
    opts: [O("int", "number", "Number from /history (default 1)", { min: 1, max: 50 })],
    async run(ctx) {
      const s = await needVoice(ctx);
      const h = s.history[idx(ctx.opts.number || 1, s.history.length, "history number")];
      await s.enqueue([{ ...h, requester: requester(ctx) }]);
      return `🔁 Replaying **${mdSafe(clip(h.title, 100))}**.`;
    } },
  { name: "bookmark", aliases: ["save"], cat: "🎉 Social", desc: "DM yourself the current track", opts: [],
    async run(ctx) {
      const t = needPlaying(sessionOf(ctx)).current;
      try { await ctx.user.send({ embeds: [new EmbedBuilder().setColor(cfg.color.play).setTitle("💾 Saved track").setDescription(`[${mdSafe(t.title)}](${t.url})\n${t.artist || ""}`).setThumbnail(t.thumbnail || null)] }); }
      catch { throw new Error("I can't DM you. Enable DMs from server members."); }
      return "💾 Sent to your DMs.";
    } },

  // ===== Bot profile =====
  { name: "profile", cat: "🖼️ Bot profile", desc: "Show the bot's profile in this server", opts: [],
    async run(ctx) {
      const p = await profile.getGuildProfile(ctx.client, ctx.guild.id).catch(() => null);
      const e = new EmbedBuilder().setColor(cfg.color.play).setTitle("🖼️ Bot profile in this server")
        .setDescription(p ? `**Nickname:** ${p.nick || "_default_"}\n**Bio:** ${p.bio || "_none_"}\n**Banner:** ${p.bannerUrl ? "set" : "_none_"}  ·  **Avatar:** ${p.avatarUrl ? "custom" : "_default_"}` : "Couldn't read the server profile.")
        .addFields({ name: "Change it (needs Manage Server)", value: "`/banner` `/avatar` `/bio` `/botnick` — attach an image or use `reset`." });
      if (p?.bannerUrl) e.setImage(p.bannerUrl);
      if (p?.avatarUrl) e.setThumbnail(p.avatarUrl);
      return { embeds: [e] };
    } },
  { name: "banner", cat: "🖼️ Bot profile", desc: "Set the bot's profile banner for THIS server", perm: "ManageGuild",
    opts: [O("attachment", "image", "PNG / JPG / GIF image"), O("bool", "reset", "Remove the server banner", { bare: true })],
    async run(ctx) { return editImage(ctx, "banner"); } },
  { name: "avatar", cat: "🖼️ Bot profile", desc: "Set the bot's avatar for THIS server", perm: "ManageGuild",
    opts: [O("attachment", "image", "PNG / JPG / GIF image"), O("bool", "reset", "Remove the server avatar", { bare: true })],
    async run(ctx) { return editImage(ctx, "avatar"); } },
  { name: "bio", cat: "🖼️ Bot profile", desc: "Set the bot's 'About me' text for THIS server", perm: "ManageGuild",
    opts: [O("string", "text", "Up to 190 characters"), O("bool", "reset", "Remove the bio")],
    async run(ctx) {
      if (!ctx.opts.reset && !ctx.opts.text) throw new Error("Give me some text, or use reset.");
      if (ctx.opts.text && ctx.opts.text.length > 190) throw new Error("Bio is limited to 190 characters.");
      await profile.editGuildProfile(ctx.client, ctx.guild.id, { bio: ctx.opts.reset ? null : ctx.opts.text });
      return ctx.opts.reset ? "✅ Bio removed." : "✅ Bio updated.";
    } },
  { name: "botnick", cat: "🖼️ Bot profile", desc: "Set the bot's nickname in THIS server", perm: "ManageGuild",
    opts: [O("string", "name", "New nickname (max 32)"), O("bool", "reset", "Reset to default")],
    async run(ctx) {
      if (!ctx.opts.reset && !ctx.opts.name) throw new Error("Give me a name, or use reset.");
      if (ctx.opts.name && ctx.opts.name.length > 32) throw new Error("Nicknames are limited to 32 characters.");
      await profile.editGuildProfile(ctx.client, ctx.guild.id, { nick: ctx.opts.reset ? null : ctx.opts.name });
      return ctx.opts.reset ? "✅ Nickname reset." : `✅ Nickname set to **${mdSafe(ctx.opts.name)}**.`;
    } },
  { name: "globalbanner", cat: "🖼️ Bot profile", desc: "Bot owner only: set the bot's global profile banner",
    owner: true, opts: [O("attachment", "image", "PNG / JPG / GIF image"), O("bool", "reset", "Remove the global banner", { bare: true })],
    async run(ctx) { return editGlobal(ctx, "banner"); } },
  { name: "globalavatar", cat: "🖼️ Bot profile", desc: "Bot owner only: set the bot's global avatar",
    owner: true, opts: [O("attachment", "image", "PNG / JPG / GIF image"), O("bool", "reset", "Reset the global avatar", { bare: true })],
    async run(ctx) { return editGlobal(ctx, "avatar"); } },

  // ===== General =====
  { name: "help", aliases: ["h", "commands"], cat: "ℹ️ General", desc: "Show every command", opts: [],
    async run() {
      const e = new EmbedBuilder().setColor(cfg.color.play).setTitle("MEW MUSIC · commands")
        .setDescription(`Every command works as a slash command and as \`${cfg.prefix}command\`.`);
      const cats = new Map();
      for (const c of commands) { if (!cats.has(c.cat)) cats.set(c.cat, []); cats.get(c.cat).push(`\`${c.name}\``); }
      for (const [cat, list] of cats) e.addFields({ name: cat, value: list.join(" · ") });
      return { embeds: [e] };
    } },
  { name: "ping", cat: "ℹ️ General", desc: "Check latency", opts: [],
    async run(ctx) { return `🏓 ${Math.round(ctx.client.ws.ping)} ms`; } }
];

// ---------- profile helpers ----------
async function editImage(ctx, kind) {
  const { opts, client, guild } = ctx;
  if (!opts.reset && !opts.image) {
    const p = await profile.getGuildProfile(client, guild.id).catch(() => null);
    const url = kind === "banner" ? p?.bannerUrl : p?.avatarUrl;
    return url ? { content: `Current ${kind}:`, embeds: [new EmbedBuilder().setColor(cfg.color.play).setImage(url)] }
               : `No ${kind} set. Attach an image: \`/${kind} image:<file>\`.`;
  }
  const body = { [kind]: opts.reset ? null : await profile.attachmentToDataUri(opts.image) };
  const p = await profile.editGuildProfile(client, guild.id, body);
  const s = sessionOf(ctx);
  s.bannerUrl = await profile.bannerFor(client, guild.id, { force: true }).catch(() => null);
  s.update();
  const url = kind === "banner" ? p.bannerUrl : p.avatarUrl;
  return opts.reset ? `✅ Server ${kind} removed.`
    : { content: `✅ Server ${kind} updated.`, embeds: url ? [new EmbedBuilder().setColor(cfg.color.ok).setImage(url)] : [] };
}
async function editGlobal(ctx, kind) {
  const { opts, client } = ctx;
  if (!opts.reset && !opts.image) throw new Error("Attach an image, or use reset.");
  const u = await profile.editGlobalProfile(client, { [kind]: opts.reset ? null : await profile.attachmentToDataUri(opts.image) });
  profile.dropBanner(ctx.guild.id);
  return opts.reset ? `✅ Global ${kind} removed.` : `✅ Global ${kind} updated${u?.[kind] ? "" : " (Discord may take a moment to show it)"}.`;
}

// ---------- search picker ----------
const pending = new Map();
async function handlePick(i) {
  const p = pending.get(i.user.id);
  if (!p || Date.now() - p.at > 120_000 || p.guildId !== i.guildId) return i.reply({ content: "That search expired. Run it again.", flags: 64 });
  await i.deferUpdate();
  const ctx = { client: i.client, guild: i.guild, member: i.member, user: i.user, channel: i.channel };
  try {
    const s = await needVoice(ctx);
    const t = p.res[Number(i.values[0])];
    if (!t) throw new Error("Invalid choice.");
    pending.delete(i.user.id);
    await s.enqueue([{ ...t, requester: requester(ctx) }]);
    await i.editReply({ content: `✅ Queued **${mdSafe(clip(t.title, 100))}**`, components: [] });
  } catch (e) { await i.editReply({ content: `⚠️ ${e.message}`, components: [] }).catch(() => {}); }
}

// ---------- slash registration data ----------
const TYPE_ADD = { string: "addStringOption", int: "addIntegerOption", number: "addNumberOption", bool: "addBooleanOption", attachment: "addAttachmentOption" };
function toSlashJSON(c) {
  const b = new SlashCommandBuilder().setName(c.name).setDescription(c.desc)
    .setContexts(InteractionContextType.Guild).setIntegrationTypes(ApplicationIntegrationType.GuildInstall);
  if (c.perm) b.setDefaultMemberPermissions(PermissionFlagsBits[c.perm]);
  for (const o of c.opts) {
    b[TYPE_ADD[o.type]]((x) => {
      x.setName(o.name).setDescription(o.desc).setRequired(!!o.required);
      if (o.min !== undefined && x.setMinValue) x.setMinValue(o.min);
      if (o.max !== undefined && x.setMaxValue) x.setMaxValue(o.max);
      if (o.choices) x.addChoices(...o.choices.map(([value, name]) => ({ name, value })));
      return x;
    });
  }
  return b.toJSON();
}
const slashJSON = () => commands.map(toSlashJSON);

// ---------- prefix parsing ----------
const byName = new Map();
for (const c of commands) { byName.set(c.name, c); for (const a of c.aliases || []) byName.set(a, c); }

function usage(c) {
  return `${cfg.prefix}${c.name} ` + c.opts.map(o => {
    const n = o.type === "bool" ? `--${o.name}` : o.type === "attachment" ? `<${o.name} attachment>` : o.name;
    return o.required ? `<${n}>` : `[${n}]`;
  }).join(" ");
}

function parsePrefix(c, rest, message) {
  let tokens = rest.trim().split(/\s+/).filter(Boolean);
  const opts = {};
  for (const o of c.opts.filter(x => x.type === "bool")) {
    const i = tokens.findIndex(t => t.toLowerCase() === `--${o.name}` || (o.bare && t.toLowerCase() === o.name));
    if (i >= 0) { opts[o.name] = true; tokens.splice(i, 1); }
  }
  const att = message.attachments?.first();
  const slots = c.opts.filter(x => x.type !== "bool");
  slots.forEach((o, n) => {
    if (o.type === "attachment") { if (att) opts[o.name] = att; return; }
    if (!tokens.length) return;
    if ((o.type === "int" || o.type === "number") && !o.required && !Number.isFinite(Number(tokens[0]))) return;
    const last = slots.slice(n + 1).every(x => x.type === "attachment");
    let raw = last ? tokens.splice(0).join(" ") : tokens.shift();
    if (o.type === "string" && o.quote && !last && /^["“]/.test(raw)) {      // "quoted first arg"
      const all = [raw, ...tokens]; const j = all.findIndex(t => /["”]$/.test(t));
      if (j >= 0) { raw = all.slice(0, j + 1).join(" ").replace(/^["“]|["”]$/g, ""); tokens = all.slice(j + 1); }
    }
    if (o.type === "int" || o.type === "number") {
      const v = Number(raw);
      if (!Number.isFinite(v) || (o.type === "int" && !Number.isInteger(v))) throw new Error(`\`${o.name}\` must be a number.\nUsage: \`${usage(c)}\``);
      if ((o.min !== undefined && v < o.min) || (o.max !== undefined && v > o.max)) throw new Error(`\`${o.name}\` must be between ${o.min ?? "−∞"} and ${o.max ?? "∞"}.`);
      opts[o.name] = v;
    } else if (o.choices) {
      const hit = o.choices.find(([v, n]) => v === raw.toLowerCase() || n.toLowerCase().includes(raw.toLowerCase()));
      if (!hit) throw new Error(`\`${o.name}\` must be one of: ${o.choices.map(x => x[0]).join(", ")}`);
      opts[o.name] = hit[0];
    } else opts[o.name] = raw;
  });
  for (const o of c.opts) if (o.required && opts[o.name] === undefined) throw new Error(`Usage: \`${usage(c)}\``);
  return opts;
}

// ---------- shared execution ----------
async function authorize(c, ctx) {
  if (c.perm && !ctx.member.permissions.has(PermissionFlagsBits[c.perm]))
    throw new Error("You need the **Manage Server** permission for that.");
  if (c.owner && !(await profile.isBotOwner(ctx.client, ctx.user.id)))
    throw new Error("Only the bot owner can do that.");
}
async function execute(c, ctx) { await authorize(c, ctx); return c.run(ctx); }

module.exports = { commands, byName, slashJSON, parsePrefix, execute, handlePick, usage };
