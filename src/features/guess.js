"use strict";
// /guess — blind-test game: a short clip plays, first person to type the title wins the round.
const { EmbedBuilder } = require("discord.js");
const cfg = require("../config");
const sources = require("../sources");
const { shuffle, mdSafe, guessMatches, sleep } = require("../util");

const CLIP_SEC = 20, ROUND_MS = 27_000;

class GuessGame {
  constructor(s, channel, tracks, hostId) {
    this.s = s; this.channel = channel; this.tracks = tracks; this.hostId = hostId;
    this.scores = new Map(); this.names = new Map();
    this.round = 0; this.active = true; this.current = null; this.resolveRound = null;
  }

  // Called for every non-command message in the game channel.
  onMessage(m) {
    if (!this.active || !this.current || m.author.bot || m.channelId !== this.channel.id) return;
    if (guessMatches(m.content, this.current.title)) {
      this.names.set(m.author.id, m.author.displayName || m.author.username);
      this.scores.set(m.author.id, (this.scores.get(m.author.id) || 0) + 1);
      m.react("✅").catch(() => {});
      this.resolveRound?.(m.author.id);
    }
  }

  async run() {
    const { s } = this;
    for (const t of this.tracks) {
      if (!this.active) break;
      this.round++;
      this.current = t;
      const offset = t.duration > 60 ? Math.floor(t.duration * 0.15 + Math.random() * t.duration * 0.45) : 0;
      await this.channel.send({ embeds: [new EmbedBuilder().setColor(cfg.color.play)
        .setTitle(`🎧 Round ${this.round}/${this.tracks.length}`)
        .setDescription(`Type the **song title** in chat. Clip is ${CLIP_SEC}s — first correct answer scores.`)] }).catch(() => {});
      try { await s.startStream(t, offset, CLIP_SEC); }
      catch (e) { await this.channel.send(`⚠️ Skipped a round: ${e.message}`).catch(() => {}); continue; }

      const winner = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), ROUND_MS);
        this.resolveRound = (id) => { clearTimeout(timer); resolve(id); };
      });
      this.resolveRound = null;
      s.killProc(); try { s.player.stop(true); } catch { /* ignore */ }
      if (!this.active) break;
      await this.channel.send({ embeds: [new EmbedBuilder().setColor(winner ? cfg.color.ok : cfg.color.bad)
        .setTitle(winner ? `✅ ${this.names.get(winner)} got it!` : "⏰ Nobody got it")
        .setDescription(`It was **[${mdSafe(t.title)}](${t.url})**${t.artist ? ` — ${mdSafe(t.artist)}` : ""}`)
        .setThumbnail(t.thumbnail || null)] }).catch(() => {});
      this.current = null;
      await sleep(4000);
    }
    await this.finish();
  }

  async finish() {
    const wasActive = this.active;
    this.active = false; this.current = null; this.resolveRound?.(null);
    const s = this.s;
    if (s.game === this) s.game = null;
    s.killProc(); try { s.player.stop(true); } catch { /* ignore */ }
    if (!wasActive) return;
    const board = [...this.scores.entries()].sort((a, b) => b[1] - a[1])
      .map(([id, n], i) => `${["🥇", "🥈", "🥉"][i] || "▫️"} <@${id}> — **${n}**`).join("\n") || "_No points scored._";
    await this.channel.send({ embeds: [new EmbedBuilder().setColor(cfg.color.play).setTitle("🏁 Game over").setDescription(board)],
      allowedMentions: { parse: [] } }).catch(() => {});
    s.armIdleLeave();
  }
  stop() { return this.finish(); }
}

async function startGuess(s, channel, requester, query, rounds) {
  if (s.game) throw new Error("A guess game is already running. Use `/guess` with action stop.");
  if (s.current || s.queue.length) throw new Error("Stop the music first (`/stop`) — the game needs the voice channel to itself.");
  const found = (await sources.search(query, 25, requester))
    .filter(t => t.duration >= 90 && t.duration <= 420);
  const seen = new Set(), pool = [];
  for (const t of found) if (!seen.has(t.id)) { seen.add(t.id); pool.push(t); }
  if (pool.length < 2) throw new Error("Couldn't find enough songs for that search. Try a broader query.");
  const game = new GuessGame(s, channel, shuffle(pool).slice(0, rounds), requester.id);
  s.game = game; s.clearIdleLeave();
  game.run().catch(e => { console.error("[guess]", e); game.finish(); });
  return `Guess game started: **${game.tracks.length}** rounds.`;
}

module.exports = { startGuess, GuessGame };
