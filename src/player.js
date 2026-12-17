"use strict";
const { EventEmitter } = require("node:events");
const { spawn } = require("node:child_process");
const {
  createAudioPlayer, createAudioResource, joinVoiceChannel, entersState,
  AudioPlayerStatus, VoiceConnectionStatus, StreamType, NoSubscriberBehavior, generateDependencyReport
} = require("@discordjs/voice");
const cfg = require("./config");
const sources = require("./sources");
const { shuffle, pick, language } = require("./util");

console.log(generateDependencyReport());   // shows opus / encryption / DAVE libraries in the host logs

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const R48 = "aresample=48000";

// Each vibe: ffmpeg filter chain + the playback-speed factor it implies (for the progress bar).
const VIBES = {
  off:       { label: "Clean",         emoji: "◽", af: [],                                                          speed: 1 },
  nightcore: { label: "Nightcore",     emoji: "⚡", af: [R48, "asetrate=60000", R48],                               speed: 1.25 },
  slowed:    { label: "Slowed + Reverb", emoji: "🌙", af: [R48, "asetrate=40800", R48, "aecho=0.8:0.88:60:0.4"],    speed: 0.85 },
  vapor:     { label: "Vaporwave",     emoji: "🌴", af: [R48, "asetrate=38400", R48, "aecho=0.8:0.9:40:0.3"],       speed: 0.8 },
  bass:      { label: "Bass Boost",    emoji: "💥", af: ["bass=g=12:f=90", "acompressor=threshold=0.15:ratio=3"],   speed: 1 },
  club:      { label: "Club",          emoji: "🪩", af: ["bass=g=8", "treble=g=3", "aecho=0.8:0.7:40:0.25"],        speed: 1 },
  "8d":      { label: "8D Orbit",      emoji: "🌀", af: ["apulsator=hz=0.08"],                                      speed: 1 },
  karaoke:   { label: "Karaoke (vocal cut)", emoji: "🎤", af: ["pan=stereo|c0=c0-c1|c1=c1-c0"],                   speed: 1 },
  underwater:{ label: "Underwater",    emoji: "🫧", af: ["lowpass=f=600", "aecho=0.8:0.8:80:0.3"],                  speed: 1 },
  radio:     { label: "Old Radio",     emoji: "📻", af: ["highpass=f=300", "lowpass=f=3400", "acompressor=threshold=0.1:ratio=4"], speed: 1 }
};

const shortErr = (e) => String(e?.message || e).split("\n")[0].slice(0, 200);

class Session extends EventEmitter {
  constructor(guildId) {
    super();
    this.guildId = guildId;
    this.player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
    this.connection = null;
    this.queue = []; this.history = []; this.current = null;
    this.volume = 0.8; this.fade = 1;
    this.loop = "off";            // off | track | queue
    this.vibe = "off"; this.userSpeed = 1;
    this.autoDj = false; this.mood = "";
    this.textChannel = null; this.panelMsg = null; this.bannerUrl = null;
    this.proc = null; this.gen = 0; this.switching = false; this.advancing = false; this.skipFlag = false;
    this.base = 0; this.resumedAt = 0; this.paused = false;
    this.voteSkips = new Set();
    this.sleepAt = 0; this.sleepTimer = null; this.idleTimer = null; this.aloneTimer = null;
    this.game = null;

    this.startedAt = 0;
    this.player.on(AudioPlayerStatus.Idle, () => this.onIdle());
    this.player.on("stateChange", (o, n) => console.log(`[player] ${o.status} -> ${n.status}`));
    this.player.on("error", (e) => { console.error("[player]", e.message); this.notice(`⚠️ Audio error: ${shortErr(e)}`); });
  }

  // ---- derived state ----
  get rate() { return (VIBES[this.vibe]?.speed || 1) * this.userSpeed; }
  get position() { return this.base + (this.resumedAt ? ((Date.now() - this.resumedAt) / 1000) * this.rate : 0); }
  get voiceChannelId() { return this.connection?.joinConfig?.channelId || null; }
  get isPlaying() { return !!this.current && !this.paused; }
  filterChain() {
    const af = [...(VIBES[this.vibe]?.af || [])];
    if (this.userSpeed !== 1) af.push(`atempo=${this.userSpeed}`);
    return af.join(",");
  }
  notice(text) { this.emit("notice", text); }
  update() { this.emit("update"); }

  // ---- voice ----
  async connect(voiceChannel, textChannel) {
    this.textChannel = textChannel || this.textChannel;
    const same = this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed
      && this.connection.joinConfig.channelId === voiceChannel.id;
    if (!same) {
      try { this.connection?.destroy(); } catch { /* already gone */ }
      const conn = joinVoiceChannel({
        channelId: voiceChannel.id, guildId: this.guildId,
        adapterCreator: voiceChannel.guild.voiceAdapterCreator, selfDeaf: true
      });
      this.connection = conn;
      conn.on("stateChange", (o, n) => console.log(`[voice] ${o.status} -> ${n.status}` + (n.status === "disconnected" ? ` (reason ${n.reason}, close code ${n.closeCode ?? "-"})` : "")));
      conn.on("debug", (m) => { if (/dave|encrypt|close|udp|ip discovery|session|ready/i.test(m)) console.log("[voice:debug]", String(m).slice(0, 200)); });
      conn.on("error", (e) => console.error("[voice]", e.message));
      conn.on(VoiceConnectionStatus.Disconnected, async () => {
        try {
          await Promise.race([
            entersState(conn, VoiceConnectionStatus.Signalling, 5_000),
            entersState(conn, VoiceConnectionStatus.Connecting, 5_000)
          ]);
        } catch { if (conn.state.status !== VoiceConnectionStatus.Destroyed) conn.destroy(); }
      });
      conn.on(VoiceConnectionStatus.Destroyed, () => {
        if (this.connection === conn) { this.connection = null; this.hardStop(); this.update(); }
      });
      if (!conn.subscribe(this.player)) console.warn("[voice] subscribe to the audio player failed");
    }
    try { await entersState(this.connection, VoiceConnectionStatus.Ready, 20_000); }
    catch {
      try { this.connection?.destroy(); } catch { /* ignore */ }
      throw new Error("Couldn't connect to the voice channel. Check that I have Connect + Speak there.");
    }
  }

  armIdleLeave() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.current && !this.game) { this.notice("👋 Left the voice channel after 5 minutes of silence."); this.leave(); }
    }, cfg.idleLeaveMs);
  }
  clearIdleLeave() { clearTimeout(this.idleTimer); this.idleTimer = null; }
  checkAlone(humans) {
    clearTimeout(this.aloneTimer); this.aloneTimer = null;
    if (humans === 0 && this.connection) {
      this.aloneTimer = setTimeout(() => { this.notice("👋 Everyone left, so I did too."); this.leave(); }, cfg.aloneLeaveMs);
    }
  }
  leave() {
    clearTimeout(this.sleepTimer); this.sleepAt = 0;
    this.hardStop();
    try { this.connection?.destroy(); } catch { /* ignore */ }
    this.connection = null;
    this.update();
  }

  // ---- ffmpeg pipeline ----
  killProc() { if (this.proc) { try { this.proc.kill("SIGKILL"); } catch { /* ignore */ } this.proc = null; } }

  // offset in source seconds; duration limits the clip (used by the guess game).
  async startStream(track, offset = 0, duration = 0) {
    const gen = ++this.gen;
    this.switching = true;
    try {
      const url = await sources.streamUrl(track);
      if (gen !== this.gen) return;               // superseded while resolving
      let host = "?"; try { host = new URL(url).hostname; } catch { /* keep ? */ }
      console.log(`[stream] ${track.source} -> ${host}`);
      const args = ["-hide_banner", "-loglevel", "error", "-nostdin",
        "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5", "-user_agent", UA];
      if (offset > 0) args.push("-ss", String(offset));
      args.push("-i", url);
      if (duration > 0) args.push("-t", String(duration));
      args.push("-vn");
      const af = this.filterChain();
      if (af) args.push("-af", af);
      args.push("-f", "s16le", "-ar", "48000", "-ac", "2", "pipe:1");

      this.killProc();
      const proc = spawn(cfg.ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      this.proc = proc;
      const t0 = Date.now();
      let err = "";
      console.log(`[ffmpeg] start host=${new URL(url).hostname} offset=${offset} filters="${af || "none"}"`);
      proc.stderr.on("data", (d) => { err = (err + d).slice(-600); });
      proc.on("error", (e) => { console.error("[ffmpeg] spawn error:", e.message); if (gen === this.gen) this.notice(`⚠️ ffmpeg failed to start: ${e.message}`); });
      const stall = setTimeout(() => { if (gen === this.gen && !proc.stdout.bytesRead) console.warn("[ffmpeg] no audio data after 10 s (stalled connecting to the source)"); }, 10_000);
      proc.on("close", (code, sig) => {
        clearTimeout(stall);
        const bytes = proc.stdout.bytesRead || 0;
        console.log(`[ffmpeg] exit code=${code} signal=${sig || "-"} bytes=${bytes} after ${Date.now() - t0} ms${err.trim() ? ` stderr="${err.trim().split("\n").pop()}"` : ""}`);
        if (gen === this.gen && !bytes && sig !== "SIGKILL")
          this.notice(`⚠️ ffmpeg gave no audio (exit ${code}): ${err.trim().split("\n").pop() || "no error text"}`);
      });

      const resource = createAudioResource(proc.stdout, { inputType: StreamType.Raw, inlineVolume: true });
      resource.volume.setVolume(this.volume * this.fade);
      this.base = offset; this.paused = false; this.resumedAt = Date.now(); this.startedAt = Date.now();
      this.player.play(resource);
    } finally {
      if (gen === this.gen) this.switching = false;
    }
  }

  setLiveVolume() {
    const r = this.player.state.resource;
    if (r?.volume) r.volume.setVolume(Math.max(0, this.volume * this.fade));
  }

  // ---- queue flow ----
  pushHistory(t) { this.history.unshift(t); if (this.history.length > 50) this.history.length = 50; }

  onIdle() {
    if (this.switching || this.game) return;
    this.killProc();
    const prev = this.current;
    if (prev && !this.skipFlag && Date.now() - this.startedAt < 3000)
      this.notice(`⚠️ **${String(prev.title).slice(0, 80)}** stopped after ${((Date.now() - this.startedAt) / 1000).toFixed(1)}s, before any real playback. The Railway logs ([ffmpeg] / [voice] lines) show why.`);
    this.current = null; this.base = 0; this.resumedAt = 0; this.paused = false;
    if (prev) {
      if (this.loop === "track" && !this.skipFlag) this.queue.unshift(prev);
      else { this.pushHistory(prev); if (this.loop === "queue") this.queue.push(prev); }
    }
    this.skipFlag = false; this.voteSkips.clear();
    this.advance().catch(e => console.error("[advance]", e));
  }

  async advance() {
    if (this.advancing) return;
    this.advancing = true;
    let fails = 0;
    try {
      for (;;) {
        if (!this.queue.length && this.autoDj) {
          const seed = this.history[0];
          if (seed) await this.autoDjFill(seed).catch(e => console.warn("[autodj]", e.message));
        }
        const t = this.queue.shift();
        if (!t) { this.current = null; this.emit("empty"); this.armIdleLeave(); return; }
        this.clearIdleLeave();
        this.current = t; this.voteSkips.clear();
        try {
          await this.startStream(t, 0);
          this.emit("trackstart", t);
          return;
        } catch (e) {
          this.notice(`⚠️ Couldn't play **${t.title}** — ${shortErr(e)}`);
          this.current = null;
          if (++fails >= 4 && this.autoDj) { this.autoDj = false; this.notice("🤖 Auto-DJ switched off after repeated failures."); }
        }
      }
    } finally { this.advancing = false; this.update(); }
  }

  async autoDjFill(seed) {
    const lang = language(seed.title + " " + seed.artist);
    const q = this.mood
      ? `${this.mood} ${lang} songs like ${seed.title}`
      : `${seed.artist || ""} ${seed.title} ${lang} similar songs`.trim();
    const seen = new Set([...this.history.slice(0, 25).map(t => t.id), ...this.queue.map(t => t.id)]);
    const res = (await sources.search(q, 10, { id: "autodj", name: "Auto-DJ" }))
      .filter(t => !seen.has(t.id) && t.duration >= 60 && t.duration <= 720);
    if (res.length) this.queue.push(pick(res.slice(0, 5)));
  }

  async enqueue(tracks, { next = false } = {}) {
    const room = cfg.maxQueue - this.queue.length;
    if (room <= 0) throw new Error(`Queue is full (${cfg.maxQueue}).`);
    const add = tracks.slice(0, room);
    if (next) this.queue.unshift(...add); else this.queue.push(...add);
    if (!this.current && !this.advancing && !this.game) await this.advance();
    this.update();
    return add.length;
  }

  async restartAt(sec) {
    if (!this.current) return;
    await this.startStream(this.current, Math.max(0, sec));
    this.update();
  }
  async seek(sec) {
    const t = this.current;
    if (!t) throw new Error("Nothing is playing.");
    if (t.duration && sec >= t.duration) throw new Error(`That's past the end (${t.duration}s).`);
    await this.restartAt(sec);
  }

  pause() { if (!this.current || this.paused) return false; this.base = this.position; this.resumedAt = 0; this.paused = true; this.player.pause(true); this.update(); return true; }
  resume() { if (!this.current || !this.paused) return false; this.paused = false; this.resumedAt = Date.now(); this.player.unpause(); this.update(); return true; }
  skip() { if (!this.current) return false; this.skipFlag = true; this.player.stop(true); return true; }
  hardStop() {
    this.gen++; this.queue = []; this.loop = "off"; this.skipFlag = false;
    this.killProc(); this.current = null; this.base = 0; this.resumedAt = 0; this.paused = false;
    this.fade = 1; this.game = null;
    try { this.player.stop(true); } catch { /* ignore */ }
  }
  stop() { this.hardStop(); this.armIdleLeave(); this.update(); }

  async previous() {
    const prev = this.history.shift();
    if (!prev) throw new Error("No previous track.");
    if (this.current) this.queue.unshift(this.current);
    this.queue.unshift(prev);
    this.skipFlag = true;
    if (this.current) this.player.stop(true); else await this.advance();
  }
  shuffleQueue() { shuffle(this.queue); this.update(); }
  setVolume(pct) { this.volume = Math.max(0, Math.min(2, pct / 100)); this.setLiveVolume(); this.update(); }
  cycleLoop() { this.loop = this.loop === "off" ? "track" : this.loop === "track" ? "queue" : "off"; this.update(); return this.loop; }

  async setVibe(name) {
    if (!VIBES[name]) throw new Error("Unknown vibe.");
    const p = this.position; this.vibe = name;
    if (this.current) { this.base = p; await this.restartAt(p); } else this.update();
  }
  async setSpeed(x) {
    if (!(x >= 0.5 && x <= 2)) throw new Error("Speed must be between 0.5 and 2.");
    const p = this.position; this.userSpeed = Math.round(x * 100) / 100;
    if (this.current) { this.base = p; await this.restartAt(p); } else this.update();
  }

  // Sleep timer: after N minutes the volume fades out over ~10 s, then playback stops and the bot leaves.
  setSleep(minutes) {
    clearTimeout(this.sleepTimer); this.sleepTimer = null; this.sleepAt = 0;
    if (!minutes) { this.update(); return; }
    this.sleepAt = Date.now() + minutes * 60_000;
    this.sleepTimer = setTimeout(async () => {
      for (let i = 20; i >= 0; i--) { this.fade = i / 20; this.setLiveVolume(); await new Promise(r => setTimeout(r, 500)); }
      this.notice("😴 Sleep timer finished — goodnight.");
      this.leave();
    }, minutes * 60_000);
    this.update();
  }
}

const sessions = new Map();
const hooks = [];
const onSession = (fn) => { hooks.push(fn); };
const getSession = (guildId) => {
  if (!sessions.has(guildId)) {
    const s = new Session(guildId);
    sessions.set(guildId, s);
    for (const fn of hooks) fn(s);
  }
  return sessions.get(guildId);
};

module.exports = { Session, getSession, onSession, sessions, VIBES };
