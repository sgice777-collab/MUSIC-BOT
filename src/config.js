"use strict";
require("dotenv").config();
const fs = require("node:fs");
const path = require("node:path");

const env = (k, d = "") => String(process.env[k] ?? d).trim();
const root = path.join(__dirname, "..");

function findYtdlp() {
  if (env("YTDLP_PATH")) return env("YTDLP_PATH");
  const local = path.join(root, "bin", process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp");
  return fs.existsSync(local) ? local : "yt-dlp";
}
function findFfmpeg() {
  if (env("FFMPEG_PATH")) return env("FFMPEG_PATH");
  try { return require("ffmpeg-static") || "ffmpeg"; } catch { return "ffmpeg"; }
}

module.exports = {
  root,
  token: env("DISCORD_TOKEN"),
  clientId: env("CLIENT_ID"),
  guildId: env("GUILD_ID"),
  prefix: env("PREFIX", "!") || "!",
  panelChannelId: env("PANEL_CHANNEL_ID"),
  spotifyId: env("SPOTIFY_CLIENT_ID"),
  spotifySecret: env("SPOTIFY_CLIENT_SECRET"),
  cookiesB64: env("YT_COOKIES_B64"),
  ytdlpExtra: env("YTDLP_EXTRA_ARGS", "--js-runtimes node").split(/\s+/).filter(Boolean),
  ytdlp: findYtdlp(),
  ffmpeg: findFfmpeg(),
  color: { play: 0x8b5cf6, pause: 0xf59e0b, idle: 0x475569, ok: 0x22c55e, bad: 0xef4444 },
  maxQueue: 500,
  idleLeaveMs: 5 * 60_000,
  aloneLeaveMs: 60_000
};
