"use strict";
// Offline self-check: nothing here talks to Discord or YouTube. Run with `npm run check`.
const { spawnSync } = require("node:child_process");
const assert = require("node:assert/strict");
const cfg = require("../src/config");
const U = require("../src/util");
const { slashJSON, commands, byName, parsePrefix } = require("../src/commands");
const { Session, VIBES } = require("../src/player");
const panel = require("../src/panel");

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log("  ✓", name); } catch (e) { fail++; console.log("  ✗", name, "\n   ", e.message); } };

console.log("util");
t("fmt", () => { assert.equal(U.fmt(83), "1:23"); assert.equal(U.fmt(3723), "1:02:03"); });
t("parseTime", () => { assert.equal(U.parseTime("1:23"), 83); assert.equal(U.parseTime("90"), 90); assert.equal(U.parseTime("1m30s"), 90); assert.equal(U.parseTime("1:02:03"), 3723); assert.equal(U.parseTime("abc"), null); });
t("guess matcher", () => {
  assert.ok(U.guessMatches("shape of you", "Ed Sheeran - Shape of You (Official Music Video)"));
  assert.ok(U.guessMatches("blinding lights", "The Weeknd - Blinding Lights (Official Audio)"));
  assert.ok(!U.guessMatches("hello", "Ed Sheeran - Shape of You"));
  assert.ok(!U.guessMatches("lol", "Anything"));
});

console.log("slash definitions");
const json = slashJSON();
t(`${json.length} commands build and validate`, () => { assert.ok(json.length > 30); assert.ok(json.length <= 100); });
t("unique names + aliases", () => { const seen = new Set(); for (const c of commands) for (const n of [c.name, ...(c.aliases || [])]) { assert.ok(!seen.has(n), "duplicate " + n); seen.add(n); } });
t("required options precede optional ones", () => { for (const c of json) { let optional = false; for (const o of c.options || []) { if (!o.required) optional = true; else assert.ok(!optional, `${c.name}.${o.name}`); } } });

console.log("prefix parser");
const msg = { attachments: { first: () => null } };
t("!play rest-of-line", () => assert.deepEqual(parsePrefix(byName.get("play"), " lofi hip hop --next", msg), { query: "lofi hip hop", next: true }));
t("!volume", () => assert.deepEqual(parsePrefix(byName.get("vol"), " 80", msg), { percent: 80 }));
t("!volume out of range rejected", () => assert.throws(() => parsePrefix(byName.get("vol"), " 500", msg)));
t("!guess 7 90s hits", () => assert.deepEqual(parsePrefix(byName.get("guess"), " 7 90s hits", msg), { rounds: 7, query: "90s hits" }));
t("!guess 90s hits (no rounds)", () => assert.deepEqual(parsePrefix(byName.get("guess"), " 90s hits", msg), { query: "90s hits" }));
t('!battle "a b" c', () => assert.deepEqual(parsePrefix(byName.get("battle"), ' "song one" song two', msg), { song_a: "song one", song_b: "song two" }));
t("!banner reset", () => assert.deepEqual(parsePrefix(byName.get("banner"), " reset", msg), { reset: true }));
t("!vibe choice", () => assert.deepEqual(parsePrefix(byName.get("vibe"), " night", msg), { name: "nightcore" }));
t("missing required -> usage", () => assert.throws(() => parsePrefix(byName.get("play"), "", msg), /Usage/));

console.log("panel");
t("idle panel builds", () => { const s = new Session("1"); const p = panel.payload(s); p.components.forEach(r => r.toJSON()); p.embeds[0].toJSON(); });
t("playing panel builds", () => {
  const s = new Session("1");
  s.current = { id: "x", title: "Test [Official] *Song*", url: "https://example.com/a", duration: 200, artist: "Artist", source: "YouTube", thumbnail: "https://example.com/t.jpg", requester: { id: "1", name: "rin" } };
  s.queue = [{ ...s.current, title: "Next one" }]; s.bannerUrl = "https://example.com/b.png"; s.resumedAt = Date.now(); s.vibe = "nightcore"; s.userSpeed = 1.1;
  const p = panel.payload(s); p.components.forEach(r => r.toJSON()); p.embeds[0].toJSON();
  assert.ok(Math.abs(s.rate - 1.375) < 1e-9);
});
t("position math follows pause/rate", () => { const s = new Session("1"); s.base = 10; s.resumedAt = 0; assert.equal(s.position, 10); });

console.log("tools");
const ff = spawnSync(cfg.ffmpeg, ["-version"], { encoding: "utf8" });
t("ffmpeg runs", () => assert.equal(ff.status, 0));
if (ff.status === 0) for (const [k, v] of Object.entries(VIBES)) {
  t(`ffmpeg filter chain: ${k}`, () => {
    const s = new Session("1"); s.vibe = k; s.userSpeed = 1.2;
    const af = s.filterChain();
    const r = spawnSync(cfg.ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=44100", ...(af ? ["-af", af] : []), "-f", "s16le", "-ar", "48000", "-ac", "2", "-"], { encoding: "buffer" });
    assert.equal(r.status, 0, String(r.stderr));
    assert.ok(r.stdout.length > 1000);
  });
}
const yd = spawnSync(cfg.ytdlp, ["--version"], { encoding: "utf8" });
t(`yt-dlp runs (${(yd.stdout || "").trim() || "missing"})`, () => assert.equal(yd.status, 0));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
