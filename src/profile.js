"use strict";
// Bot profile editing: per-server (banner / avatar / bio / nickname) and global (banner / avatar, bot owner only).
const { Routes } = require("discord.js");

const MAX_BYTES = 8 * 1024 * 1024;
const CDN_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);

function sniff(buf) {
  if (buf.length > 12 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 6 && buf.toString("ascii", 0, 4) === "GIF8") return "image/gif";
  return null;
}

// Attachment (from slash option or message) -> data URI Discord accepts. Only Discord CDN files are fetched.
async function attachmentToDataUri(att) {
  if (!att?.url) throw new Error("Attach an image (PNG, JPG or GIF).");
  let u; try { u = new URL(att.url); } catch { throw new Error("Bad attachment URL."); }
  if (u.protocol !== "https:" || !CDN_HOSTS.has(u.hostname)) throw new Error("Only images uploaded to Discord are accepted.");
  if (att.size && att.size > MAX_BYTES) throw new Error("Image is too large (max 8 MB).");
  const res = await fetch(att.url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Couldn't download the image (HTTP ${res.status}).`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new Error("Image is too large (max 8 MB).");
  const type = sniff(buf);
  if (!type) throw new Error("Unsupported image type. Use PNG, JPG or GIF (WebP isn't accepted).");
  return `data:${type};base64,${buf.toString("base64")}`;
}

function apiError(e) {
  const raw = e?.rawError;
  const parts = [];
  if (raw?.message) parts.push(raw.message);
  const walk = (o) => { for (const v of Object.values(o || {})) { if (Array.isArray(v?._errors)) v._errors.forEach(x => parts.push(x.message)); else if (v && typeof v === "object") walk(v); } };
  walk(raw?.errors);
  return new Error(parts.filter(Boolean).join(" · ") || e?.message || "Discord rejected the change.");
}

const guildAsset = (guildId, userId, kind, hash, size = 1024) =>
  hash ? `https://cdn.discordapp.com/guilds/${guildId}/users/${userId}/${kind}/${hash}.${hash.startsWith("a_") ? "gif" : "png"}?size=${size}` : null;

async function getGuildProfile(client, guildId) {
  const m = await client.rest.get(Routes.guildMember(guildId, client.user.id));
  return {
    nick: m.nick || null, bio: m.bio || null,
    bannerHash: m.banner || null, avatarHash: m.avatar || null,
    bannerUrl: guildAsset(guildId, client.user.id, "banners", m.banner),
    avatarUrl: guildAsset(guildId, client.user.id, "avatars", m.avatar, 256)
  };
}

async function editGuildProfile(client, guildId, body) {
  try {
    const m = await client.rest.patch(Routes.guildMember(guildId, "@me"), { body });
    return {
      nick: m.nick || null, bio: m.bio || null,
      bannerUrl: guildAsset(guildId, client.user.id, "banners", m.banner),
      avatarUrl: guildAsset(guildId, client.user.id, "avatars", m.avatar, 256)
    };
  } catch (e) { throw apiError(e); }
}

async function editGlobalProfile(client, body) {
  try {
    const u = await client.rest.patch(Routes.user("@me"), { body });
    client.users.cache.delete(client.user.id);
    return u;
  } catch (e) { throw apiError(e); }
}

// Banner used on the control panel: the server banner if set, else the global one.
const bannerCache = new Map();
async function bannerFor(client, guildId, { force = false } = {}) {
  const hit = bannerCache.get(guildId);
  if (!force && hit && Date.now() - hit.at < 5 * 60_000) return hit.url;
  let url = null;
  try { url = (await getGuildProfile(client, guildId)).bannerUrl; } catch { /* endpoint may omit it */ }
  if (!url) {
    try { url = (await client.users.fetch(client.user.id, { force: true })).bannerURL({ size: 1024 }) || null; } catch { /* none */ }
  }
  bannerCache.set(guildId, { url, at: Date.now() });
  return url;
}
const dropBanner = (guildId) => bannerCache.delete(guildId);

let ownerIds = null, ownerAt = 0;
async function isBotOwner(client, userId) {
  if (!ownerIds || Date.now() - ownerAt > 10 * 60_000) {
    const app = await client.application.fetch();
    const o = app.owner;
    ownerIds = new Set(o?.members ? [...o.members.keys()] : o?.id ? [o.id] : []);
    ownerAt = Date.now();
  }
  return ownerIds.has(userId);
}

module.exports = { attachmentToDataUri, getGuildProfile, editGuildProfile, editGlobalProfile, bannerFor, dropBanner, isBotOwner };
