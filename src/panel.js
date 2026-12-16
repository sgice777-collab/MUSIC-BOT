"use strict";
const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, MessageFlags
} = require("discord.js");
const cfg = require("./config");
const { VIBES } = require("./player");
const profile = require("./profile");
const { fmt, bar, clip, mdSafe } = require("./util");

const LOOP = { off: ["Off", "➖"], track: ["Track", "🔂"], queue: ["Queue", "🔁"] };

function buildEmbed(s) {
  const t = s.current;
  const e = new EmbedBuilder().setColor(!t ? cfg.color.idle : s.paused ? cfg.color.pause : cfg.color.play);
  e.setAuthor({ name: "MEW MUSIC · CYBER CORE" });
  if (t) {
    const pos = Math.min(s.position, t.duration || s.position);
    const line = t.duration
      ? `\`${fmt(pos)}\` ${bar(pos, t.duration)} \`${fmt(t.duration)}\``
      : `\`${fmt(pos)}\` ▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰ \`LIVE\``;
    e.setDescription(
      `${s.paused ? "⏸️ **Paused**" : "▶️ **Now playing**"}\n` +
      `### [${clip(mdSafe(t.title), 150)}](${t.url})\n` +
      `${t.artist ? `**${clip(mdSafe(t.artist), 60)}** · ` : ""}${t.source}\n\n${line}`
    );
    if (t.thumbnail) e.setThumbnail(t.thumbnail);
    if (t.requester?.id && t.requester.id !== "autodj") e.setFooter({ text: `Requested by ${t.requester.name}` });
    else if (t.requester?.id === "autodj") e.setFooter({ text: "Picked by Auto-DJ" });
  } else {
    e.setDescription("### Nothing playing\nUse `/play` or `!play <song or link>`, or press **Queue** to see what's lined up.");
  }
  const v = VIBES[s.vibe] || VIBES.off;
  const up = s.queue.slice(0, 3).map((q, i) => `\`${i + 1}\` ${clip(mdSafe(q.title), 48)}`).join("\n") || "—";
  e.addFields(
    { name: "Volume", value: `${Math.round(s.volume * 100)}%`, inline: true },
    { name: "Loop", value: `${LOOP[s.loop][1]} ${LOOP[s.loop][0]}`, inline: true },
    { name: "Auto-DJ", value: s.autoDj ? (s.mood ? `🟢 ${clip(s.mood, 20)}` : "🟢 On") : "⚫ Off", inline: true },
    { name: "Vibe", value: `${v.emoji} ${v.label}${s.userSpeed !== 1 ? ` · ${s.userSpeed}×` : ""}`, inline: true },
    { name: "Queue", value: `${s.queue.length} track${s.queue.length === 1 ? "" : "s"}`, inline: true },
    { name: "Sleep", value: s.sleepAt ? `<t:${Math.floor(s.sleepAt / 1000)}:R>` : "—", inline: true },
    { name: "Up next", value: up }
  );
  if (s.bannerUrl) e.setImage(s.bannerUrl);
  return e;
}

const btn = (id, emoji, style = ButtonStyle.Secondary, label) => {
  const b = new ButtonBuilder().setCustomId(`mew_${id}`).setEmoji(emoji).setStyle(style);
  if (label) b.setLabel(label);
  return b;
};

function buildRows(s) {
  const idle = !s.current;
  const row1 = new ActionRowBuilder().addComponents(
    btn("prev", "⏮️"),
    btn("toggle", s.paused ? "▶️" : "⏸️", s.paused ? ButtonStyle.Success : ButtonStyle.Primary),
    btn("skip", "⏭️"),
    btn("stop", "⏹️", ButtonStyle.Danger),
    btn("shuffle", "🔀")
  );
  const row2 = new ActionRowBuilder().addComponents(
    btn("loop", LOOP[s.loop][1], s.loop === "off" ? ButtonStyle.Secondary : ButtonStyle.Success),
    btn("voldown", "🔉"), btn("volup", "🔊"),
    btn("back", "⏪"), btn("fwd", "⏩")
  );
  const menu = new StringSelectMenuBuilder().setCustomId("mew_vibe").setPlaceholder("🎛️ Pick a vibe")
    .addOptions(Object.entries(VIBES).map(([k, v]) => ({ label: v.label, value: k, emoji: v.emoji, default: k === s.vibe })));
  const row3 = new ActionRowBuilder().addComponents(menu);
  const row4 = new ActionRowBuilder().addComponents(
    btn("queue", "📜", ButtonStyle.Secondary, "Queue"),
    btn("save", "💾", ButtonStyle.Secondary, "Save"),
    btn("autodj", "🤖", s.autoDj ? ButtonStyle.Success : ButtonStyle.Secondary, "Auto-DJ"),
    btn("leave", "🚪", ButtonStyle.Secondary, "Leave")
  );
  if (idle) for (const id of ["prev", "toggle", "skip", "shuffle", "back", "fwd", "save"]) {
    for (const r of [row1, row2, row4]) for (const c of r.components) if (c.data.custom_id === `mew_${id}`) c.setDisabled(true);
  }
  return [row1, row2, row3, row4];
}

const payload = (s) => ({ embeds: [buildEmbed(s)], components: buildRows(s) });

async function sendPanel(s, channel) {
  channel = channel || s.textChannel;
  if (!channel?.send) return;
  s.textChannel = channel;
  if (!s.bannerUrl) s.bannerUrl = await profile.bannerFor(channel.client, s.guildId).catch(() => null);
  const old = s.panelMsg; s.panelMsg = null;
  try {
    s.panelMsg = await channel.send(payload(s));
    s.panelStamp = Date.now();
  } catch (e) { console.warn("[panel] send failed:", e.message); }
  if (old) old.delete().catch(() => {});
}

let busy = new Set();
async function refreshPanel(s) {
  if (!s.panelMsg || busy.has(s.guildId)) return;
  busy.add(s.guildId);
  try { await s.panelMsg.edit(payload(s)); }
  catch (e) { if (e.code === 10008 || e.code === 50001) s.panelMsg = null; }
  finally { busy.delete(s.guildId); }
}

function queueEmbed(s, page = 1) {
  const per = 10, pages = Math.max(1, Math.ceil(s.queue.length / per));
  page = Math.max(1, Math.min(page, pages));
  const rows = s.queue.slice((page - 1) * per, page * per)
    .map((t, i) => `\`${(page - 1) * per + i + 1}.\` [${clip(mdSafe(t.title), 60)}](${t.url}) · \`${t.duration ? fmt(t.duration) : "live"}\``);
  const total = s.queue.reduce((a, t) => a + (t.duration || 0), 0);
  return new EmbedBuilder().setColor(cfg.color.play).setTitle("📜 Queue")
    .setDescription((s.current ? `**Now:** [${clip(mdSafe(s.current.title), 70)}](${s.current.url})\n\n` : "") + (rows.join("\n") || "_Queue is empty._"))
    .setFooter({ text: `Page ${page}/${pages} · ${s.queue.length} tracks · ${fmt(total)} total` });
}

const eph = (content) => ({ content, flags: MessageFlags.Ephemeral });

// Buttons and the vibe menu. Returns nothing; replies itself.
async function handleComponent(i, getSession) {
  const s = getSession(i.guildId);
  const id = i.customId.slice(4);
  const free = ["queue", "save"];
  if (!free.includes(id)) {
    const mine = i.member?.voice?.channelId;
    if (!s.connection) return i.reply(eph("I'm not in a voice channel. Use `/play` first."));
    if (mine !== s.voiceChannelId) return i.reply(eph("Join my voice channel to use the controls."));
  }
  if (id === "queue") return i.reply({ embeds: [queueEmbed(s)], flags: MessageFlags.Ephemeral });
  if (id === "save") {
    if (!s.current) return i.reply(eph("Nothing is playing."));
    const t = s.current;
    try {
      await i.user.send({ embeds: [new EmbedBuilder().setColor(cfg.color.play).setTitle("💾 Saved track")
        .setDescription(`[${mdSafe(t.title)}](${t.url})\n${t.artist || ""}`).setThumbnail(t.thumbnail || null)] });
      return i.reply(eph("Sent to your DMs 💾"));
    } catch { return i.reply(eph("I can't DM you. Enable DMs from server members.")); }
  }

  await i.deferUpdate();
  try {
    switch (id) {
      case "toggle": s.paused ? s.resume() : s.pause(); break;
      case "skip": s.skip(); break;
      case "prev": await s.previous(); break;
      case "stop": s.stop(); break;
      case "shuffle": s.shuffleQueue(); break;
      case "loop": s.cycleLoop(); break;
      case "voldown": s.setVolume(Math.round(s.volume * 100) - 10); break;
      case "volup": s.setVolume(Math.round(s.volume * 100) + 10); break;
      case "back": await s.seek(Math.max(0, s.position - 10)); break;
      case "fwd": await s.seek(s.position + 10); break;
      case "autodj": s.autoDj = !s.autoDj; if (s.autoDj && !s.current && !s.queue.length && s.history[0]) await s.advance(); break;
      case "leave": s.leave(); break;
      case "vibe": await s.setVibe(i.values[0]); break;
    }
  } catch (e) {
    i.followUp(eph(`⚠️ ${e.message}`)).catch(() => {});
  }
  await i.editReply(payload(s)).catch(() => {});
}

module.exports = { payload, sendPanel, refreshPanel, queueEmbed, handleComponent, buildEmbed };
