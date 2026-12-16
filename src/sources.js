"use strict";
// Track discovery and stream-URL resolution through yt-dlp (+ optional Spotify metadata matching).
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const cfg = require("./config");

const COOKIE_FILE = path.join(os.tmpdir(), "mew-yt-cookies.txt");
let cookiesReady = false;
function prepareCookies() {
  if (cookiesReady || !cfg.cookiesB64) return;
  try {
    fs.writeFileSync(COOKIE_FILE, Buffer.from(cfg.cookiesB64, "base64").toString("utf8"), { mode: 0o600 });
    cookiesReady = true;
    console.log("[yt-dlp] cookies loaded from YT_COOKIES_B64");
  } catch (e) { console.warn("[yt-dlp] YT_COOKIES_B64 unreadable:", e.message); }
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
  if (!r.ok) throw new Error("Spotify authentication failed (check the client id/secret).");
  const j = await r.json();
  spotifyCache = { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 };
  return spotifyCache.token;
}
async function spotifyNames(url) {
  const m = url.match(/spotify\.com\/(?:intl-[a-z]+\/)?(track|album|playlist)\/([A-Za-z0-9]+)/i);
  if (!m) throw new Error("Unsupported Spotify link (track, album or playlist only).");
  const [, kind, id] = m, token = await spotifyToken();
  const get = async (p) => {
    const r = await fetch(`https://api.spotify.com/v1/${p}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`Spotify returned ${r.status} for that ${kind}; it may be private or restricted for API apps.`);
    return r.json();
  };
  const nm = (t) => t?.name ? `${t.name} ${(t.artists || []).map(a => a.name).join(" ")}` : null;
  if (kind === "track") return [nm(await get(`tracks/${id}`))].filter(Boolean);
  if (kind === "album") return ((await get(`albums/${id}`)).tracks?.items || []).map(nm).filter(Boolean);
  return ((await get(`playlists/${id}/tracks?limit=50&fields=items(track(name,artists(name)))`)).items || []).map(i => nm(i.track)).filter(Boolean);
}
async function fromSpotify(url, requester) {
  const names = (await spotifyNames(url)).slice(0, 40), out = [];
  for (let i = 0; i < names.length; i += 4) {
    const batch = await Promise.all(names.slice(i, i + 4).map(n => search(n, 1, requester).catch(() => [])));
    for (const b of batch) if (b[0]) out.push(b[0]);
  }
  return out;
}

async function resolve(query, requester) {
  const q = String(query).trim();
  if (/open\.spotify\.com\//i.test(q)) return fromSpotify(q, requester);
  if (/^https?:\/\//i.test(q)) return fromUrl(q, requester);
  return search(q, 1, requester);
}

// Direct audio URL for ffmpeg. Falls back to a SoundCloud match when YouTube refuses.
async function streamUrl(track) {
  if (track.streamUrl && Date.now() - track.streamAt < 3 * 3600_000) return track.streamUrl;
  const grab = async (u) => {
    const out = await run(["-f", "bestaudio/best", "-g", "--no-playlist", u], { timeout: 45_000 });
    const line = out.split("\n").map(s => s.trim()).find(s => /^https?:\/\//.test(s));
    if (!line) throw new Error("No audio stream found.");
    return line;
  };
  let url;
  try { url = await grab(track.url); }
  catch (e) {
    if (track.source !== "YouTube") throw e;
    const alt = await searchWith("scsearch", `${track.title}`, 1).catch(() => []);
    if (!alt[0]) throw e;
    url = await grab(alt[0].url);
    track.source = "SoundCloud (fallback)";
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

module.exports = { search, resolve, streamUrl, selfUpdate, version, toTrack };
