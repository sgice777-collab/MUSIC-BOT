"use strict";

const fmt = (sec) => {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
};

// "90", "1:23", "1:02:03", "1m30s", "2h5m" -> seconds, or null when unreadable
function parseTime(input) {
  const t = String(input ?? "").trim().toLowerCase();
  if (!t) return null;
  if (/^\d+$/.test(t)) return Number(t);
  if (/^\d+(:\d{1,2}){1,2}$/.test(t)) return t.split(":").map(Number).reduce((a, x) => a * 60 + x, 0);
  const m = t.match(/^(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?$/);
  if (m && (m[1] || m[2] || m[3])) return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
  return null;
}

const clip = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const mdSafe = (s) => String(s ?? "").replace(/[\[\]*_`~|>]/g, "").trim();

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

function bar(pos, total, len = 18) {
  if (!total || total <= 0) return "▱".repeat(len);
  const f = Math.max(0, Math.min(len, Math.round((pos / total) * len)));
  return "▰".repeat(f) + "▱".repeat(len - f);
}

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function language(t = "") {
  if (/[\u0B80-\u0BFF]/.test(t) || /\b(tamil|kollywood|anirudh|ar rahman)\b/i.test(t)) return "Tamil";
  if (/[\u0C00-\u0C7F]/.test(t) || /\b(telugu|tollywood)\b/i.test(t)) return "Telugu";
  if (/[\u0900-\u097F]/.test(t) || /\b(hindi|bollywood)\b/i.test(t)) return "Hindi";
  if (/[\u0D00-\u0D7F]/.test(t) || /\b(malayalam|mollywood)\b/i.test(t)) return "Malayalam";
  return "English";
}

// ---- guess-the-song matching ----
const NOISE = /\b(official|video|music|lyrics?|lyrical|audio|hd|4k|full|song|ft|feat|featuring|remastered|version|visualizer|mv)\b/g;
function normTitle(s) {
  return String(s ?? "").toLowerCase()
    .replace(/[\(\[\{][^\)\]\}]*[\)\]\}]/g, " ")
    .replace(NOISE, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ").trim();
}
function guessMatches(guess, title) {
  const g = normTitle(guess), t = normTitle(title);
  if (g.length < 3 || t.length < 3) return false;
  if (g === t) return true;
  if (g.length >= 4 && t.includes(g) && g.split(" ").length >= Math.min(2, t.split(" ").length)) return true;
  const tt = t.split(" ").filter(w => w.length > 1), gg = new Set(g.split(" "));
  if (!tt.length) return false;
  const hit = tt.filter(w => gg.has(w)).length;
  return hit >= Math.max(1, Math.ceil(tt.length * 0.6));
}

module.exports = { fmt, parseTime, clip, mdSafe, shuffle, bar, pick, sleep, language, normTitle, guessMatches };
