"use strict";
// Downloads the standalone yt-dlp binary into ./bin on install (Linux, Windows, macOS).
// Failure is non-fatal: the bot falls back to a yt-dlp already on PATH.
const fs = require("node:fs");
const path = require("node:path");

const { platform, arch } = process;
const asset =
  platform === "win32" ? "yt-dlp.exe" :
  platform === "darwin" ? "yt-dlp_macos" :
  arch === "arm64" ? "yt-dlp_linux_aarch64" : "yt-dlp_linux";
const dest = path.join(__dirname, "..", "bin", platform === "win32" ? "yt-dlp.exe" : "yt-dlp");

(async () => {
  if (process.env.SKIP_YTDLP_DOWNLOAD === "1") return console.log("[yt-dlp] download skipped (SKIP_YTDLP_DOWNLOAD=1)");
  if (fs.existsSync(dest) && fs.statSync(dest).size > 1_000_000) return console.log("[yt-dlp] already present");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`;
  console.log(`[yt-dlp] downloading ${asset}`);
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1_000_000) throw new Error(`unexpected size ${buf.length}`);
  fs.writeFileSync(dest, buf);
  if (platform !== "win32") fs.chmodSync(dest, 0o755);
  console.log(`[yt-dlp] installed (${(buf.length / 1048576).toFixed(1)} MB)`);
})().catch(e => console.warn(`[yt-dlp] download failed: ${e.message}. Install yt-dlp yourself or set YTDLP_PATH.`));
