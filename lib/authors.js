'use strict';

// Authors you've found: one row each, the same columns as the "Channel" tab of
// the Google Sheet the list started in (account name, platform, characters,
// death/nudity, Patreon, price a month, other platforms) plus a note.

const fs = require('fs');
const path = require('path');
const db = require('./db');
const Settings = require('./settings');

db.exec(`
CREATE TABLE IF NOT EXISTS authors (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pos         INTEGER NOT NULL DEFAULT 0,
  name        TEXT NOT NULL DEFAULT '',
  platform    TEXT NOT NULL DEFAULT '',
  characters  TEXT NOT NULL DEFAULT '',
  content     TEXT NOT NULL DEFAULT '',   -- the sheet's "Death/ Nudity"
  patreon     TEXT NOT NULL DEFAULT '',
  price       TEXT NOT NULL DEFAULT '',   -- as typed: "$5", "RM 20"…
  other       TEXT NOT NULL DEFAULT '',   -- other platforms / links
  note        TEXT NOT NULL DEFAULT '',
  created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_authors_user ON authors(user_id, pos);
`);
// The account's own page (the link on its cell in the sheet), and its
// profile picture looked up from that page (a file name, or what we tried).
{
  const cols = db.prepare('PRAGMA table_info(authors)').all().map((c) => c.name);
  if (!cols.includes('url')) db.exec("ALTER TABLE authors ADD COLUMN url TEXT NOT NULL DEFAULT ''");
  if (!cols.includes('avatar')) db.exec('ALTER TABLE authors ADD COLUMN avatar TEXT');
  if (!cols.includes('avatar_src')) db.exec('ALTER TABLE authors ADD COLUMN avatar_src TEXT');
  if (!cols.includes('folder_id')) db.exec('ALTER TABLE authors ADD COLUMN folder_id INTEGER');
}

const FIELDS = ['name', 'url', 'platform', 'characters', 'content', 'patreon', 'price', 'other', 'note'];
const MAX = { name: 200, url: 1000, platform: 100, characters: 2000, content: 200, patreon: 500, price: 60, other: 2000, note: 4000 };

function clean(b) {
  const o = {};
  FIELDS.forEach((f) => { o[f] = String(b[f] == null ? '' : b[f]).replace(/\r/g, '').trim().slice(0, MAX[f]); });
  return o;
}

function listFor(userId) {
  return db.prepare('SELECT * FROM authors WHERE user_id = ? ORDER BY pos ASC, id ASC').all(userId);
}

function find(id, userId) {
  return db.prepare('SELECT * FROM authors WHERE id = ? AND user_id = ?').get(id, userId);
}

function nextPos(userId) {
  const r = db.prepare('SELECT MAX(pos) AS m FROM authors WHERE user_id = ?').get(userId);
  return (r && r.m != null ? r.m : 0) + 1;
}

// Only the fields that were sent: the page no longer shows every column, and
// the hidden ones (death/nudity, Patreon, price, other) keep what they had.
function cleanSent(b) {
  const o = {};
  FIELDS.forEach((f) => { if (b[f] !== undefined) o[f] = String(b[f] == null ? '' : b[f]).replace(/\r/g, '').trim().slice(0, MAX[f]); });
  return o;
}

// ── Your lists of platforms and characters (set in Settings) ────────────────
const KINDS = ['platforms', 'characters'];
const listKey = (kind, userId) => `authors_${kind}:${userId}`;
const splitChars = (t) => String(t || '').split(/[,\n、，]+/).map((x) => x.trim()).filter(Boolean);
function uniq(arr) {
  const seen = new Set(), out = [];
  arr.forEach((x) => { const v = String(x || '').trim().slice(0, 100); const k = v.toLowerCase(); if (v && !seen.has(k)) { seen.add(k); out.push(v); } });
  return out;
}
// The first time, a list starts from what your authors already have.
function getList(userId, kind) {
  const raw = Settings.get(listKey(kind, userId));
  if (raw) { try { return JSON.parse(raw); } catch (_) { /* fall through */ } }
  const rows = listFor(userId);
  const seed = kind === 'platforms' ? rows.map((a) => a.platform) : rows.flatMap((a) => splitChars(a.characters));
  return uniq(seed);
}
function setList(userId, kind, items) {
  const list = uniq(Array.isArray(items) ? items : []).slice(0, 500);
  Settings.set(listKey(kind, userId), JSON.stringify(list));
  return list;
}
// Names your authors use that aren't in the list (e.g. "Twitter" when the
// list says "X"), with how many authors use each.
function unlisted(userId, kind) {
  const have = new Set(getList(userId, kind).map((v) => v.toLowerCase()));
  const count = {};
  listFor(userId).forEach((a) => {
    const vals = kind === 'platforms' ? [a.platform] : splitChars(a.characters);
    uniq(vals).forEach((v) => { if (!have.has(v.toLowerCase())) count[v] = (count[v] || 0) + 1; });
  });
  return Object.keys(count).sort((x, y) => count[y] - count[x] || x.localeCompare(y)).map((name) => ({ name, n: count[name] }));
}

// Rename a platform or character everywhere: in the list and on every author
// that has it. Renaming to a name already in the list merges the two.
function rename(userId, kind, from, to) {
  from = String(from || '').trim(); to = String(to || '').trim().slice(0, 100);
  if (!from || !to) return { error: 'Give it a name.' };
  const same = (x) => x.toLowerCase() === from.toLowerCase();
  let changed = 0;
  db.transaction(() => {
    listFor(userId).forEach((a) => {
      if (kind === 'platforms') {
        if (same(a.platform) && a.platform !== to) { db.prepare('UPDATE authors SET platform = ? WHERE id = ?').run(to, a.id); changed++; }
      } else {
        const cs = splitChars(a.characters);
        if (!cs.some(same)) return;
        const next = uniq(cs.map((c) => (same(c) ? to : c))).join(', ');
        if (next !== a.characters) { db.prepare('UPDATE authors SET characters = ? WHERE id = ?').run(next, a.id); changed++; }
      }
    });
  })();
  const list = getList(userId, kind);
  const at = list.findIndex(same);
  const hasTo = list.some((v) => v.toLowerCase() === to.toLowerCase() && !same(v));
  if (at >= 0) { if (hasTo) list.splice(at, 1); else list[at] = to; } else if (!hasTo) list.push(to);
  return { changed, items: setList(userId, kind, list) };
}

// New values from an import join the lists.
function addToLists(userId, platforms, characters) {
  setList(userId, 'platforms', getList(userId, 'platforms').concat(platforms));
  setList(userId, 'characters', getList(userId, 'characters').concat(characters));
}

function create(userId, b) {
  const o = clean(b);
  if (!o.platform && /^https?:\/\//i.test(o.url)) o.platform = platformFor(o.url, getList(userId, 'platforms')) || '';
  const info = db.prepare(`INSERT INTO authors (user_id, pos, ${FIELDS.join(', ')})
    VALUES (?, ?, ${FIELDS.map(() => '?').join(', ')})`).run(userId, nextPos(userId), ...FIELDS.map((f) => o[f]));
  return find(info.lastInsertRowid, userId);
}

function update(id, userId, b) {
  const o = cleanSent(b);
  const keys = Object.keys(o);
  if (!keys.length) return find(id, userId);
  db.prepare(`UPDATE authors SET ${keys.map((f) => f + ' = ?').join(', ')}, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND user_id = ?`).run(...keys.map((f) => o[f]), id, userId);
  return find(id, userId);
}

function remove(id, userId) {
  const a = find(id, userId);
  const ok = db.prepare('DELETE FROM authors WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  if (ok && a && a.avatar) fs.rm(avatarPath(a.avatar), { force: true }, () => {});
  return ok;
}

// ── Folders ─────────────────────────────────────────────────────────────────
// An author can be linked to one folder of theirs. Every new folder makes a
// linked author (or links the unlinked author of the same name).
const nameKey = (t) => String(t || '').toLowerCase().replace(/^[@~\s]+/, '').replace(/[^\p{L}\p{N}]/gu, '');
function ownFolder(userId, folderId) {
  const id = Number(folderId) || null;
  return id ? db.prepare('SELECT id, name FROM folders WHERE id = ? AND user_id = ?').get(id, userId) || null : null;
}
function setFolder(id, userId, folderId) {
  const f = ownFolder(userId, folderId);
  db.prepare('UPDATE authors SET folder_id = ? WHERE id = ? AND user_id = ?').run(f ? f.id : null, id, userId);
}
function forNewFolder(userId, folder) {
  if (!folder || db.prepare('SELECT 1 FROM authors WHERE user_id = ? AND folder_id = ?').get(userId, folder.id)) return null;
  const k = nameKey(folder.name);
  const same = k && listFor(userId).find((a) => !a.folder_id && nameKey(a.name) === k);
  if (same) { setFolder(same.id, userId, folder.id); return find(same.id, userId); }
  const a = create(userId, { name: folder.name });
  setFolder(a.id, userId, folder.id);
  return find(a.id, userId);
}
function unlinkFolder(folderId) {
  db.prepare('UPDATE authors SET folder_id = NULL WHERE folder_id = ?').run(folderId);
}
// Unlinked authors and unlinked folders with the same name (case, spaces, @
// and punctuation aside). Only one-to-one matches.
function folderMatches(userId) {
  const folders = db.prepare('SELECT id, name FROM folders WHERE user_id = ?').all(userId);
  const authors = listFor(userId);
  const taken = new Set(authors.filter((a) => a.folder_id).map((a) => a.folder_id));
  const fBy = {}, aBy = {};
  folders.filter((f) => !taken.has(f.id)).forEach((f) => { const k = nameKey(f.name); if (k) (fBy[k] = fBy[k] || []).push(f); });
  authors.filter((a) => !a.folder_id || !folders.some((f) => f.id === a.folder_id)).forEach((a) => { const k = nameKey(a.name); if (k) (aBy[k] = aBy[k] || []).push(a); });
  return Object.keys(aBy).filter((k) => fBy[k] && fBy[k].length === 1 && aBy[k].length === 1)
    .map((k) => ({ id: aBy[k][0].id, name: aBy[k][0].name, folder_id: fBy[k][0].id, folder: fBy[k][0].name }));
}
// Folders still without an author after matching (they get a new one).
function foldersWithoutAuthor(userId) {
  const linked = new Set(db.prepare('SELECT folder_id FROM authors WHERE user_id = ? AND folder_id IS NOT NULL').all(userId).map((r) => r.folder_id));
  const matched = new Set(folderMatches(userId).map((m) => m.folder_id));
  return db.prepare('SELECT id, name FROM folders WHERE user_id = ? ORDER BY name COLLATE NOCASE').all(userId)
    .filter((f) => !linked.has(f.id) && !matched.has(f.id));
}
// Link the name matches, then give every folder left an author of its own.
function applyFolderMatches(userId) {
  const m = folderMatches(userId);
  let created = 0;
  db.transaction(() => {
    m.forEach((x) => setFolder(x.id, userId, x.folder_id));
    foldersWithoutAuthor(userId).forEach((f) => { if (forNewFolder(userId, f)) created++; });
  })();
  return { linked: m.length, created };
}

// ── Platform from a link ────────────────────────────────────────────────────
// The site a link is on, spelled as in your platform list: twitter.com → X,
// youtu.be → YouTube, deviantart.com → DeviantArt. A site not in your list
// → Others. Names compare without case, spaces or punctuation.
const SITE_ALIASES = [
  [/(^|\.)(x|twitter)\.com$|^t\.co$/, ['X', 'Twitter']],
  [/(^|\.)youtube\.com$|^youtu\.be$/, ['YouTube']],
  [/(^|\.)pixiv\.net$/, ['Pixiv']],
  [/(^|\.)fanbox\.cc$/, ['Fanbox', 'pixivFANBOX', 'Pixiv Fanbox']],
  [/(^|\.)deviantart\.com$/, ['DeviantArt']],
  [/(^|\.)patreon\.com$/, ['Patreon']],
  [/(^|\.)bilibili\.com$|^b23\.tv$/, ['bilibili']],
  [/^t\.me$|(^|\.)telegram\.(me|org)$/, ['Telegram']],
  [/(^|\.)bsky\.app$/, ['Bluesky']],
  [/(^|\.)gumroad\.com$/, ['Gumroad']],
  [/(^|\.)tiktok\.com$/, ['TikTok']],
  [/(^|\.)instagram\.com$/, ['Instagram']],
  [/(^|\.)unifans\.io$/, ['UniFans']],
];
const squash = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
function platformFor(url, list) {
  let host; try { host = new URL(url).hostname.toLowerCase().replace(/^(www|m|mobile)\./, ''); } catch (_) { return null; }
  if (host.split('.').length > 2) host = host.replace(/^[a-z]{2}\./, ''); // en.example.com → example.com
  const byKey = {}; list.forEach((p) => { byKey[squash(p)] = p; });
  const al = SITE_ALIASES.find((a) => a[0].test(host));
  const names = (al ? al[1] : []).concat([host.split('.').slice(-2, -1)[0] || host]);
  for (const n of names) if (byKey[squash(n)]) return byKey[squash(n)];
  return byKey.others || byKey.other || 'Others';
}
// What "check from links" would change: [{ id, name, from, to }].
function platformChanges(userId) {
  const list = getList(userId, 'platforms');
  return listFor(userId)
    .filter((a) => /^https?:\/\//i.test(a.url || ''))
    .map((a) => ({ id: a.id, name: a.name, from: a.platform, to: platformFor(a.url, list) }))
    .filter((c) => c.to && c.to !== c.from);
}
function applyPlatformChanges(userId) {
  const changes = platformChanges(userId);
  const st = db.prepare('UPDATE authors SET platform = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?');
  db.transaction(() => changes.forEach((c) => st.run(c.to, c.id, userId)))();
  return changes.length;
}

// ── Platform logos ──────────────────────────────────────────────────────────
// Each platform's site: the one most of its authors' links are on, else a
// known site for the name. Its app icon is fetched once and kept next to the
// database, so the page never hot-links it.
const KNOWN_SITES = { x: 'x.com', twitter: 'x.com', youtube: 'youtube.com', pixiv: 'pixiv.net', fanbox: 'fanbox.cc', pixivfanbox: 'fanbox.cc',
  deviantart: 'deviantart.com', patreon: 'patreon.com', bilibili: 'bilibili.com', telegram: 'telegram.org', bluesky: 'bsky.app',
  gumroad: 'gumroad.com', tiktok: 'tiktok.com', instagram: 'instagram.com', unifans: 'app.unifans.io', facebook: 'facebook.com',
  reddit: 'reddit.com', tumblr: 'tumblr.com', weibo: 'weibo.com', discord: 'discord.com', onlyfans: 'onlyfans.com', fansly: 'fansly.com', kofi: 'ko-fi.com' };
const SITE_FIX = { 'twitter.com': 'x.com', 't.co': 'x.com', 'youtu.be': 'youtube.com', 'b23.tv': 'bilibili.com', 't.me': 'telegram.org' };
function hostOf(url) {
  try {
    const h = new URL(url).hostname.toLowerCase().replace(/^(www|m|mobile)\./, '');
    return SITE_FIX[h] || h;
  } catch (_) { return null; }
}
// { platform name (lower case) → host }, for every platform the user has.
function platformSites(userId) {
  const tally = {};
  listFor(userId).forEach((a) => {
    const k = (a.platform || '').trim().toLowerCase(), h = /^https?:\/\//i.test(a.url || '') && hostOf(a.url);
    if (!k || !h) return;
    (tally[k] = tally[k] || {})[h] = (tally[k][h] || 0) + 1;
  });
  const out = {};
  getList(userId, 'platforms').concat(unlisted(userId, 'platforms').map((u) => u.name)).forEach((name) => {
    const k = name.toLowerCase();
    if (k === 'others' || k === 'other') return;
    const known = KNOWN_SITES[squash(name)];
    const t = tally[k] || {}, top = Object.keys(t).sort((a, b) => t[b] - t[a])[0];
    // A known name keeps its own site; otherwise the site most of its authors use.
    const host = known || top;
    if (host && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) out[k] = host;
  });
  return out;
}
const LOGO_DIR = path.join(path.dirname(path.resolve(process.env.DATABASE_PATH || './data/memoire.db')), 'platform-logos');
const logoPath = (host) => path.join(LOGO_DIR, host.replace(/[^a-z0-9.-]/g, '') + '.webp');
const logoTried = new Map(), logoBusy = new Map();
// The logo file for a host, fetching it the first time (null when the site
// has none we can read; tried again after a day).
function platformLogo(host) {
  const file = logoPath(host);
  if (fs.existsSync(file)) return Promise.resolve(file);
  if (Date.now() - (logoTried.get(host) || 0) < 864e5) return Promise.resolve(null);
  if (logoBusy.has(host)) return logoBusy.get(host);
  const job = (async () => {
    const subs = require('./subscriptions');
    const site = 'https://' + host + '/';
    let out = null;
    try {
      const m = await subs.pageMeta(site).catch(() => null);
      const cands = [m && m.icon, site + 'apple-touch-icon.png', site + 'favicon.ico'].filter(Boolean);
      for (const c of cands) { out = await subs.downloadSquare(c).catch(() => null); if (out) break; }
    } catch (_) { out = null; }
    logoBusy.delete(host);
    if (!out) { logoTried.set(host, Date.now()); return null; }
    fs.mkdirSync(LOGO_DIR, { recursive: true });
    fs.writeFileSync(file, out);
    return file;
  })();
  logoBusy.set(host, job);
  return job;
}

// ── Profile pictures ────────────────────────────────────────────────────────
// A small square copy kept next to the database, looked up from each author's
// link in the background, one at a time. X pages don't show the picture to
// a plain fetch, so X links ask the fxtwitter API for it instead.
const AVATAR_DIR = path.join(path.dirname(path.resolve(process.env.DATABASE_PATH || './data/memoire.db')), 'author-avatars');
const avatarPath = (file) => path.join(AVATAR_DIR, path.basename(file));
const API_UA = { 'User-Agent': 'Memoire/1.0' };

function xHandle(url) {
  let u; try { u = new URL(url); } catch (_) { return null; }
  if (!/(^|\.)(x|twitter)\.com$/i.test(u.hostname)) return null;
  const h = u.pathname.split('/').filter(Boolean)[0] || '';
  return /^[A-Za-z0-9_]{1,15}$/.test(h) && !/^(i|home|intent|search|share|hashtag|explore|notifications|messages|settings)$/i.test(h) ? h : null;
}
async function getJSON(url, headers) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, { headers: { ...API_UA, Accept: 'application/json', ...(headers || {}) }, signal: ctl.signal });
    return r.ok ? await r.json() : null;
  } catch (_) { return null; } finally { clearTimeout(t); }
}
async function xPicture(handle) {
  const fx = await getJSON('https://api.fxtwitter.com/' + encodeURIComponent(handle));
  let img = fx && fx.user && fx.user.avatar_url;
  if (!img) { const vx = await getJSON('https://api.vxtwitter.com/' + encodeURIComponent(handle)); img = vx && vx.profile_image_url; }
  return img ? img.replace(/_normal(\.\w+)$/, '_400x400$1') : null;
}
function pixivId(url) {
  const m = /pixiv\.net\/(?:[a-z]{2}\/)?(?:users\/(\d+)|member(?:_illust)?\.php\?id=(\d+))/i.exec(url);
  return m ? m[1] || m[2] : null;
}
const PIXIV_REF = { Referer: 'https://www.pixiv.net/' };

async function fetchAvatar(id) {
  const subs = require('./subscriptions');
  const a = db.prepare('SELECT id, url, avatar FROM authors WHERE id = ?').get(id);
  if (!a || !/^https?:\/\//i.test(a.url || '')) return false;
  let img = null, out = null;
  try {
    const h = xHandle(a.url), pid = pixivId(a.url);
    if (h) img = await xPicture(h);
    else if (pid) { const j = await getJSON('https://www.pixiv.net/ajax/user/' + pid, PIXIV_REF); img = j && j.body && (j.body.imageBig || j.body.image); }
    else { const m = await subs.pageMeta(a.url).catch(() => null); img = m && m.image; } // the creator's picture only, never the site's icon
    if (img) out = await subs.downloadSquare(img, pid ? PIXIV_REF : null);
  } catch (_) { out = null; }
  if (!out) { db.prepare('UPDATE authors SET avatar_src = ? WHERE id = ?').run('tried:' + new Date().toISOString().slice(0, 10), id); return false; }
  fs.mkdirSync(AVATAR_DIR, { recursive: true });
  const file = `${id}-${Date.now()}.webp`;
  fs.writeFileSync(avatarPath(file), out);
  db.prepare('UPDATE authors SET avatar = ?, avatar_src = ? WHERE id = ?').run(file, img, id);
  if (a.avatar) fs.rm(avatarPath(a.avatar), { force: true }, () => {});
  return true;
}

// Work through every author missing a picture (each site tried at most once
// a week), a second apart, so a page visit never waits for it.
let running = false;
function backfillAvatars(userId) {
  if (running) return;
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const ids = db.prepare("SELECT id, avatar_src FROM authors WHERE user_id = ? AND avatar IS NULL AND url LIKE 'http%'").all(userId)
    .filter((a) => !(a.avatar_src || '').startsWith('tried:') || a.avatar_src.slice(6) < weekAgo)
    .map((a) => a.id);
  if (!ids.length) return;
  running = true;
  (async () => {
    for (const id of ids) {
      await fetchAvatar(id).catch(() => false);
      await new Promise((r) => setTimeout(r, 1000));
    }
  })().finally(() => { running = false; });
}

// A new or changed link gets its picture looked up again.
function refreshAvatar(id) {
  db.prepare('UPDATE authors SET avatar_src = NULL WHERE id = ? AND avatar IS NULL').run(id);
  fetchAvatar(id).catch(() => {});
}

// ── CSV import ──────────────────────────────────────────────────────────────
function parseCSV(text) {
  const rows = [];
  let row = [], f = '', q = false;
  const s = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (c !== '\r') f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}

// Sheet headings → fields. Spaces, slashes and case don't matter.
const HEAD = {
  accountname: 'name', account: 'name', name: 'name', author: 'name', authorname: 'name',
  platform: 'platform',
  characters: 'characters', character: 'characters',
  deathnudity: 'content', nuditydeath: 'content', content: 'content',
  patreon: 'patreon',
  pricemonth: 'price', price: 'price', pricepermonth: 'price', monthlyprice: 'price',
  otherplatform: 'other', otherplatforms: 'other', other: 'other', links: 'other',
  note: 'note', notes: 'note', remark: 'note', remarks: 'note',
  link: 'url', url: 'url', channel: 'url', channellink: 'url', profile: 'url',
};
const norm = (h) => String(h || '').toLowerCase().replace(/[^a-z]/g, '');

// Import rows from the sheet (CSV text, or an Excel file which also carries
// the links on cells). An author already in the list (same name) isn't added
// again; it only gets the link / Patreon / other platforms it's missing.
function importCSV(userId, text) {
  return importRows(userId, parseCSV(text), null);
}

function importRows(userId, rows, links) {
  const keep = rows.map((r, i) => i).filter((i) => rows[i].some((c) => String(c).trim()));
  rows = keep.map((i) => rows[i].map((c) => String(c == null ? '' : c)));
  links = links ? keep.map((i) => links[i] || []) : null;
  if (!rows.length) return { error: 'That file is empty.' };
  // The heading row is the first one that names the account column.
  const hi = rows.findIndex((r) => r.some((c) => HEAD[norm(c)] === 'name'));
  if (hi < 0) return { error: 'No “Account Name” column found. Use the Channel tab of your sheet.' };
  const map = rows[hi].map((c) => HEAD[norm(c)] || null);
  const isUrl = (t) => /^https?:\/\//i.test(String(t || '').trim());
  // Same name = same author. Several with one name: the one on the same platform.
  const byName = {};
  listFor(userId).forEach((a) => { (byName[a.name.toLowerCase()] = byName[a.name.toLowerCase()] || []).push(a); });
  let added = 0, updated = 0, skipped = 0;
  const plats = [], chars = [];
  // Fix the lists' starting point before adding rows.
  if (!Settings.get(listKey('platforms', userId))) setList(userId, 'platforms', getList(userId, 'platforms'));
  if (!Settings.get(listKey('characters', userId))) setList(userId, 'characters', getList(userId, 'characters'));
  db.transaction(() => {
    // The sheet keeps its dropdown choices in a small table under the list,
    // headed "Option": everything from there on isn't an author.
    let body = rows.slice(hi + 1).map((r, k) => ({ r, l: links ? links[hi + 1 + k] : [] }));
    const stop = body.findIndex((x) => x.r.some((c) => /^options?$/i.test(c.trim())));
    if (stop >= 0) body = body.slice(0, stop);
    body.forEach(({ r, l }) => {
      const b = {};
      map.forEach((f, i) => { if (f && r[i] != null && r[i].trim()) b[f] = b[f] ? b[f] + '\n' + r[i] : r[i]; });
      // Links on cells: the account / platform cell → its page; Patreon and
      // other-platform cells → their links when the text isn't one already.
      map.forEach((f, i) => {
        const u = l && l[i]; if (!u) return;
        if ((f === 'name' || f === 'platform') && !b.url) b.url = u;
        else if (f === 'patreon' && !isUrl(b.patreon)) b.patreon = u;
        else if (f === 'other' && !String(b.other || '').includes(u)) b.other = b.other ? b.other + '\n' + u : u;
      });
      if (!b.url && isUrl(b.name)) b.url = b.name.trim();
      const o = clean(b);
      if (!o.name) { skipped++; return; }
      const same = byName[o.name.toLowerCase()] || [];
      const hit = same.find((a) => a.platform.toLowerCase() === o.platform.toLowerCase()) || same.find((a) => !a.url) || same[0];
      if (hit) {
        const fill = {};
        ['url', 'patreon', 'other'].forEach((f) => { if (o[f] && !hit[f]) fill[f] = o[f]; });
        if (Object.keys(fill).length) { update(hit.id, userId, fill); Object.assign(hit, fill); updated++; } else skipped++;
        return;
      }
      const a = create(userId, o);
      (byName[o.name.toLowerCase()] = byName[o.name.toLowerCase()] || []).push(a);
      plats.push(o.platform); chars.push(...splitChars(o.characters));
      added++;
    });
  })();
  addToLists(userId, plats, chars);
  return { added, updated, skipped };
}

module.exports = { FIELDS, KINDS, getList, setList, unlisted, rename, splitChars, listFor, find, create, update, remove, importCSV, importRows, parseCSV, avatarPath, backfillAvatars, refreshAvatar, fetchAvatar, platformFor, platformChanges, applyPlatformChanges, platformSites, platformLogo,
  ownFolder, setFolder, forNewFolder, unlinkFolder, folderMatches, foldersWithoutAuthor, applyFolderMatches };
