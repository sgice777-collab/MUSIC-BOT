"use strict";
// /battle — two songs, the room votes with buttons for 30 s, the winner jumps the queue.
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require("discord.js");
const cfg = require("../config");
const sources = require("../sources");
const { fmt, clip, mdSafe, pick } = require("../util");

const VOTE_MS = 30_000;

async function runBattle(s, channel, requester, qa, qb) {
  const [a, b] = await Promise.all([sources.resolve(qa, requester), sources.resolve(qb, requester)]);
  const A = a[0], B = b[0];
  if (!A || !B) throw new Error("Couldn't find both songs.");
  const votes = new Map();                       // userId -> "a" | "b"
  const tally = () => [...votes.values()].reduce((r, v) => (r[v]++, r), { a: 0, b: 0 });
  const line = (t) => `[${clip(mdSafe(t.title), 70)}](${t.url}) · \`${t.duration ? fmt(t.duration) : "live"}\``;
  const embed = (ended, winner) => {
    const c = tally();
    return new EmbedBuilder().setColor(ended ? cfg.color.ok : cfg.color.play).setTitle("⚔️ SONG BATTLE")
      .setDescription(`🅰️ ${line(A)}\n**${c.a}** vote${c.a === 1 ? "" : "s"}\n\n🅱️ ${line(B)}\n**${c.b}** vote${c.b === 1 ? "" : "s"}`)
      .setFooter({ text: ended ? `Winner: ${winner.title}`.slice(0, 120) : `Vote now — ends in ${VOTE_MS / 1000}s · you can change your vote` });
  };
  const row = (off) => new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("battle_a").setLabel("Song A").setEmoji("🅰️").setStyle(ButtonStyle.Primary).setDisabled(off),
    new ButtonBuilder().setCustomId("battle_b").setLabel("Song B").setEmoji("🅱️").setStyle(ButtonStyle.Danger).setDisabled(off)
  );
  const msg = await channel.send({ embeds: [embed(false)], components: [row(false)] });
  const col = msg.createMessageComponentCollector({ time: VOTE_MS });
  col.on("collect", async (i) => {
    votes.set(i.user.id, i.customId === "battle_a" ? "a" : "b");
    await i.update({ embeds: [embed(false)] }).catch(() => {});
  });
  col.on("end", async () => {
    const c = tally();
    const win = c.a === c.b ? pick([A, B]) : c.a > c.b ? A : B;
    const lose = win === A ? B : A;
    await msg.edit({ embeds: [embed(true, win)], components: [row(true)] }).catch(() => {});
    try {
      await s.enqueue([win], { next: true });
      channel.send(`🏆 **${mdSafe(win.title)}** wins${c.a === c.b ? " (coin-flip tie-break)" : ""} and plays next. **${mdSafe(lose.title)}** is out.`).catch(() => {});
    } catch (e) { channel.send(`⚠️ ${e.message}`).catch(() => {}); }
  });
  return `Battle started — ${VOTE_MS / 1000}s to vote.`;
}

module.exports = { runBattle };
