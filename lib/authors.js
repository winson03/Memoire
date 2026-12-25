'use strict';

// Authors you've found: one row each, the same columns as the "Channel" tab of
// the Google Sheet the list started in (account name, platform, characters,
// death/nudity, Patreon, price a month, other platforms) plus a note.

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
// The account's own page (the link on its cell in the sheet).
if (!db.prepare('PRAGMA table_info(authors)').all().some((c) => c.name === 'url')) {
  db.exec("ALTER TABLE authors ADD COLUMN url TEXT NOT NULL DEFAULT ''");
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
  return db.prepare('DELETE FROM authors WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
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

module.exports = { FIELDS, KINDS, getList, setList, unlisted, rename, splitChars, listFor, find, create, update, remove, importCSV, importRows, parseCSV };
