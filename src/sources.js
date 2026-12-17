"use strict";
// Track discovery and stream-URL resolution through yt-dlp (+ optional Spotify metadata matching).
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cfg = require("./config");

const COOKIE_FILE = cfg.cookiesPath || path.join(os.tmpdir(), "mew-yt-cookies.txt");
let cookiesReady = false, cookiesInit = false;
function prepareCookies() {
  if (cookiesInit) return;
  cookiesInit = true;
  try {
    if (fs.existsSync(COOKIE_FILE) && fs.statSync(COOKIE_FILE).size > 0) { cookiesReady = true; console.log("[yt-dlp] using saved cookies file"); return; }
    if (cfg.cookiesB64) {
      fs.writeFileSync(COOKIE_FILE, Buffer.from(cfg.cookiesB64, "base64").toString("utf8"), { mode: 0o600 });
      cookiesReady = true;
      console.log("[yt-dlp] cookies loaded from YT_COOKIES_B64");
    }
  } catch (e) { console.warn("[yt-dlp] cookies unreadable:", e.message); }
}

// Netscape cookies.txt -> summary. "#HttpOnly_" lines are real cookies, other # lines are comments.
const LOGIN_COOKIES = new Set(["SID", "__Secure-1PSID", "__Secure-3PSID", "SAPISID", "LOGIN_INFO"]);
function parseCookies(text) {
  let total = 0, youtube = 0, loggedIn = false;
  for (let line of String(text).split(/\r?\n/)) {
    if (line.startsWith("#HttpOnly_")) line = line.slice(10);
    else if (!line.trim() || line.startsWith("#")) continue;
    const f = line.split("\t");
    if (f.length < 7) continue;
    total++;
    if (/(^|\.)youtube\.com$/i.test(f[0].replace(/^\./, "")) || /google\.com$/i.test(f[0])) {
      youtube++;
      if (LOGIN_COOKIES.has(f[5])) loggedIn = true;
    }
  }
  return { total, youtube, loggedIn };
}
function setCookies(text) {
  const info = parseCookies(text);
  if (!info.total) throw new Error("That doesn't look like a Netscape-format cookies.txt (no cookie lines found).");
  if (!info.youtube) throw new Error("No youtube.com or google.com cookies in that file. Export while on youtube.com.");
  fs.mkdirSync(path.dirname(COOKIE_FILE), { recursive: true });
  fs.writeFileSync(COOKIE_FILE, text, { mode: 0o600 });
  cookiesReady = true; cookiesInit = true;
  return info;
}
function clearCookies() {
  try { fs.unlinkSync(COOKIE_FILE); } catch { /* none */ }
  cookiesReady = false; cookiesInit = true;
}
function cookieStatus() {
  prepareCookies();
  if (!cookiesReady) return null;
  try { return { ...parseCookies(fs.readFileSync(COOKIE_FILE, "utf8")), savedAt: fs.statSync(COOKIE_FILE).mtime }; }
  catch { return null; }
}

function friendly(stderr = "") {
  const s = String(stderr);
  if (/confirm you.?re not a bot|Sign in to confirm/i.test(s))
    return "YouTube is bot-checking this server's IP. Set YT_COOKIES_B64 (see README) or use a SoundCloud link.";
  if (/Video unavailable|Private video|This video is not available/i.test(s)) return "That video is unavailable.";
  if (/age/i.test(s) && /restricted|confirm your age/i.test(s)) return "Age-restricted video (needs cookies).";
  if (/Unsupported URL/i.test(s)) return "Unsupported link.";
  const last = s.trim().split("\n").filter(Boolean).pop() || "yt-dlp failed";
  return last.replace(/^ERROR:\s*/, "").slice(0, 220);
}

function run(args, { timeout = 60_000 } = {}) {
  prepareCookies();
  const base = ["--no-warnings", "--no-colors", ...cfg.ytdlpExtra];
  if (cookiesReady) base.push("--cookies", COOKIE_FILE);
  const exec = (a) => new Promise((resolve, reject) => {
    execFile(cfg.ytdlp, a, { timeout, maxBuffer: 128 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) { const e = new Error(friendly(stderr || err.message)); e.stderr = String(stderr || ""); e.code = err.code; return reject(e); }
      resolve(String(stdout));
    });
  });
  // An older yt-dlp may not know an extra flag; retry once without the extras.
  return exec([...base, ...args]).catch(e => {
    if (/no such option|unrecognized arguments/i.test(e.stderr) && cfg.ytdlpExtra.length) {
      const plain = ["--no-warnings", "--no-colors", ...(cookiesReady ? ["--cookies", COOKIE_FILE] : [])];
      return exec([...plain, ...args]);
    }
    throw e;
  });
}

const isYoutubeUrl = (u = "") => /(^|\/\/)(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(u);

function toTrack(e, requester) {
  if (!e) return null;
  let url = e.webpage_url || e.original_url || e.url;
  if (!/^https?:\/\//i.test(url || "")) url = e.id ? `https://www.youtube.com/watch?v=${e.id}` : null;
  if (!url) return null;
  const yt = isYoutubeUrl(url);
  const thumb = e.thumbnail || (Array.isArray(e.thumbnails) && e.thumbnails.length ? e.thumbnails[e.thumbnails.length - 1].url : null)
    || (yt && e.id ? `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg` : null);
  return {
    id: e.id || url,
    title: String(e.title || "Unknown title").slice(0, 200),
    url,
    duration: Number.isFinite(e.duration) ? Math.floor(e.duration) : 0,
    artist: String(e.uploader || e.channel || e.artist || "").slice(0, 100),
    thumbnail: thumb && /^https?:/.test(thumb) ? thumb : null,
    source: yt ? "YouTube" : /soundcloud\.com/i.test(url) ? "SoundCloud" : "Web",
    requester: requester || null,
    streamUrl: null, streamAt: 0
  };
}

async function searchWith(prefix, query, n, requester) {
  const out = await run([`${prefix}${n}:${query}`, "--flat-playlist", "-J"]);
  const info = JSON.parse(out);
  return (info.entries || []).map(e => toTrack(e, requester)).filter(Boolean);
}

async function search(query, n = 1, requester) {
  try {
    const r = await searchWith("ytsearch", query, n, requester);
    if (r.length) return r;
  } catch (e) {
    console.warn("[search] YouTube failed:", e.message);
    try { const r = await searchWith("scsearch", query, n, requester); if (r.length) return r; } catch { /* fall through */ }
    throw e;
  }
  return searchWith("scsearch", query, n, requester).catch(() => []);
}

async function fromUrl(url, requester) {
  const isPlaylist = /[?&]list=/.test(url) && !/[?&]v=/.test(url) || /\/playlist\b|\/sets\//i.test(url);
  const args = isPlaylist ? ["--flat-playlist", "--playlist-end", "50", "-J", url] : ["--no-playlist", "-J", url];
  const info = JSON.parse(await run(args));
  if (info._type === "playlist") return (info.entries || []).map(e => toTrack(e, requester)).filter(Boolean);
  const t = toTrack(info, requester);
  return t ? [t] : [];
}

// ---- Spotify (metadata only; audio is matched from YouTube/SoundCloud) ----
let spotifyCache = { token: null, exp: 0 };
async function spotifyToken() {
  if (!cfg.spotifyId || !cfg.spotifySecret) throw new Error("Spotify links need SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET.");
  if (spotifyCache.token && Date.now() < spotifyCache.exp) return spotifyCache.token;
  const r = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { Authorization: "Basic " + Buffer.from(`${cfg.spotifyId}:${cfg.spotifySecret}`).toString("base64"), "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials", signal: AbortSignal.timeout(15_000)
  });
  if (!r.ok) { const e = new Error("Spotify authentication failed (check the client id/secret)."); e.status = 401; throw e; }
  const j = await r.json();
  spotifyCache = { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 };
  return spotifyCache.token;
}
async function spotifyNamesApi(kind, id) {
  const token = await spotifyToken();
  const get = async (p) => {
    const r = await fetch(`https://api.spotify.com/v1/${p}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) { const e = new Error(`Spotify API returned ${r.status}`); e.status = r.status; throw e; }
    return r.json();
  };
  const nm = (t) => t?.name ? `${t.name} ${(t.artists || []).map(a => a.name).join(" ")}` : null;
  if (kind === "track") return [nm(await get(`tracks/${id}`))].filter(Boolean);
  if (kind === "album") return ((await get(`albums/${id}`)).tracks?.items || []).map(nm).filter(Boolean);
  return ((await get(`playlists/${id}/tracks?limit=50&fields=items(track(name,artists(name)))`)).items || []).map(i => nm(i.track)).filter(Boolean);
}

// No-login fallback: reads the public embed page's data (track names + artists). Needs no credentials.
// Layout is Spotify's, not a documented API, so it can break; errors say so.
async function spotifyNamesPublic(kind, id) {
  const r = await fetch(`https://open.spotify.com/embed/${kind}/${id}`, {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36", "Accept-Language": "en" },
    signal: AbortSignal.timeout(15_000)
  });
  if (!r.ok) throw new Error(`Couldn't read that Spotify ${kind} (HTTP ${r.status}). It may be private.`);
  const m = (await r.text()).match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  let entity = null;
  try { const d = JSON.parse(m?.[1] || "null"); entity = d?.props?.pageProps?.state?.data?.entity ?? d?.props?.pageProps?.data?.entity ?? null; } catch { /* handled below */ }
  if (!entity) throw new Error("Couldn't read that Spotify page (Spotify changed its layout). Search by name or paste a YouTube link instead.");
  const clean = (x) => String(x || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  const list = Array.isArray(entity.trackList) && entity.trackList.length
    ? entity.trackList.map(t => clean(`${t.title || ""} ${t.subtitle || ""}`))
    : [clean(`${entity.name || entity.title || ""} ${(entity.artists || []).map(a => a.name).join(" ") || entity.subtitle || ""}`)];
  const out = list.filter(Boolean);
  if (!out.length) throw new Error("That Spotify link has no readable tracks.");
  return out;
}

async function spotifyNames(url) {
  const m = url.match(/spotify\.com\/(?:intl-[a-z]+\/)?(track|album|playlist)\/([A-Za-z0-9]+)/i);
  if (!m) throw new Error("Unsupported Spotify link (track, album or playlist only).");
  const [, kind, id] = m;
  if (spotifyApiUsable()) {
    try { return await spotifyNamesApi(kind, id); }
    catch (e) {
      if (![401, 403, 404].includes(e.status)) throw e;
      if (e.status !== 404) blockSpotify();
      console.warn(`[spotify] API refused (${e.status}); using the public page instead.`);
    }
  }
  return spotifyNamesPublic(kind, id);
}
async function fromSpotify(url, requester) {
  const names = (await spotifyNames(url)).slice(0, 40), out = [];
  for (let i = 0; i < names.length; i += 4) {
    const batch = await Promise.all(names.slice(i, i + 4).map(n => search(n, 1, requester).catch(() => [])));
    for (const b of batch) if (b[0]) out.push(b[0]);
  }
  return out;
}

// ---- Spotify search + audio matching ----
// Spotify restricted client-credentials apps in 2026 (403/401). After one refusal we stop calling the API for 30 min.
let spotifyBlockedUntil = 0;
const spotifyApiUsable = () => !!(cfg.spotifyId && cfg.spotifySecret) && Date.now() >= spotifyBlockedUntil;
const blockSpotify = () => { spotifyBlockedUntil = Date.now() + 30 * 60_000; };
const spotifySearchOn = () => spotifyApiUsable() && cfg.searchSource !== "youtube";

function spotifyTrack(t, requester) {
  const imgs = t.album?.images || [];
  return {
    id: `sp:${t.id}`, title: String(t.name || "Unknown").slice(0, 200),
    url: t.external_urls?.spotify || `https://open.spotify.com/track/${t.id}`,   // link shown in Discord
    audioUrl: null,                                                              // filled by matchAudio()
    duration: Math.round((t.duration_ms || 0) / 1000),
    artist: (t.artists || []).map(a => a.name).join(", ").slice(0, 100),
    thumbnail: imgs[0]?.url || null, source: "Spotify", requester: requester || null,
    streamUrl: null, streamAt: 0
  };
}
async function spotifySearch(query, n, requester) {
  const token = await spotifyToken();
  const r = await fetch(`https://api.spotify.com/v1/search?type=track&limit=${Math.min(n, 10)}&q=${encodeURIComponent(query)}`,
    { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) { if (r.status === 401 || r.status === 403) blockSpotify(); throw new Error(`Spotify search returned ${r.status}`); }
  return ((await r.json()).tracks?.items || []).filter(t => t?.id).map(t => spotifyTrack(t, requester));
}

// Choose the candidate whose length matches the Spotify track; skip remixes/covers/live unless the song itself is one.
const ALT_VERSION = /\b(cover|remix|live|karaoke|reaction|slowed|sped up|8d|nightcore|instrumental)\b/i;
function pickBest(meta, cands) {
  const metaAlt = ALT_VERSION.test(meta.title);
  let best = null, bestScore = Infinity;
  for (const c of cands) {
    if (!c.duration || !meta.duration) continue;
    let score = Math.abs(c.duration - meta.duration);
    if (!metaAlt && ALT_VERSION.test(c.title)) score += 40;
    if (score < bestScore) { bestScore = score; best = c; }
  }
  return best && bestScore <= 25 ? best : null;
}

async function matchAudio(track) {
  if (track.audioUrl || track.source !== "Spotify") return track;
  const q = `${(track.artist.split(",")[0] || "").trim()} ${track.title}`.trim();
  const order = cfg.audioSource === "soundcloud" ? ["scsearch", "ytsearch"] : ["ytsearch", "scsearch"];
  let best = null, firstCand = null, lastErr = null;
  for (const prefix of order) {
    try {
      const cands = await searchWith(prefix, q, 5);
      firstCand = firstCand || cands[0] || null;
      best = pickBest(track, cands);
      if (best) break;
    } catch (e) { lastErr = e; }
  }
  best = best || firstCand;
  if (!best) throw lastErr || new Error("Couldn't find audio for that Spotify track.");
  track.audioUrl = best.url;
  track.source = `Spotify · ${best.source}`;
  return track;
}

// Top-N results for the /search picker: Spotify when enabled, else YouTube.
async function searchMany(query, n, requester) {
  if (spotifySearchOn()) {
    try { const r = await spotifySearch(query, n, requester); if (r.length) return r; }
    catch (e) { console.warn("[spotify search] falling back to YouTube:", e.message); }
  }
  return search(query, n, requester);
}

async function resolve(query, requester) {
  const q = String(query).trim();
  if (/open\.spotify\.com\//i.test(q)) return fromSpotify(q, requester);
  if (/^https?:\/\//i.test(q)) return fromUrl(q, requester);              // YouTube / SoundCloud / other links play as-is
  const found = await searchMany(q, 1, requester);
  if (found[0]?.source === "Spotify") await matchAudio(found[0]);
  return found;
}

// Direct audio URL for ffmpeg. Falls back to a SoundCloud match when YouTube refuses.
async function streamUrl(track) {
  if (track.streamUrl && Date.now() - track.streamAt < 3 * 3600_000) return track.streamUrl;
  if (track.source === "Spotify" && !track.audioUrl) await matchAudio(track);
  const src = track.audioUrl || track.url;
  const grab = async (u) => {
    const out = await run(["-f", "bestaudio/best", "-g", "--no-playlist", u], { timeout: 45_000 });
    const line = out.split("\n").map(s => s.trim()).find(s => /^https?:\/\//.test(s));
    if (!line) throw new Error("No audio stream found.");
    return line;
  };
  let url;
  try { url = await grab(src); }
  catch (e) {
    if (!isYoutubeUrl(src)) throw e;
    const alt = await searchWith("scsearch", `${track.artist || ""} ${track.title}`.trim(), 1).catch((err) => { console.warn("[fallback] SoundCloud search failed:", err.message); return []; });
    if (!alt[0]) throw e;
    try { url = await grab(alt[0].url); }
    catch (err) { console.warn("[fallback] SoundCloud stream failed:", err.message); throw e; }
    track.source = "SoundCloud (fallback)"; track.audioUrl = alt[0].url;
  }
  track.streamUrl = url; track.streamAt = Date.now();
  return url;
}

async function selfUpdate() {
  if (!/yt-dlp(\.exe)?$/.test(cfg.ytdlp) || cfg.ytdlp === "yt-dlp") return;
  execFile(cfg.ytdlp, ["-U"], { timeout: 120_000, windowsHide: true }, (err, out) => {
    if (!err) console.log("[yt-dlp] update check:", String(out).trim().split("\n").pop());
  });
}
async function version() { try { return (await run(["--version"], { timeout: 15_000 })).trim(); } catch (e) { return null; } }

module.exports = { spotifyNames, parseCookies, search, searchMany, matchAudio, pickBest, spotifySearch, resolve, streamUrl, selfUpdate, version, toTrack, setCookies, clearCookies, cookieStatus };
