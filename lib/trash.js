'use strict';

// Recently deleted. Deleting a story, a library photo or a story photo saves a
// snapshot of its database rows here and removes the rows — but its stored
// files stay put. Restore puts the same rows back (same ids, so links keep
// working). After 30 days, or when emptied, the files are removed for good.

const db = require('./db');
const storage = require('./storage');

const KEEP_DAYS = 30;

db.exec(`
CREATE TABLE IF NOT EXISTS trash (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,            -- 'story' | 'photo' (library) | 'media' (in a story)
  title      TEXT,
  subtitle   TEXT,
  thumb_key  TEXT,                     -- a storage key to show as the preview
  thumb_kind TEXT,
  payload    TEXT NOT NULL,            -- JSON: { table: [rows] }
  file_keys  TEXT NOT NULL,            -- JSON: storage keys freed when purged
  deleted_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_trash_user ON trash(user_id, deleted_at);
`);

const all = (sql, ...a) => db.prepare(sql).all(...a);
const kindOf = (m) => (m.kind === 'video' || /^video\//.test(m.mime || '') ? 'video' : 'photo');

function add(userId, { kind, title, subtitle, thumb, payload, keys }) {
  db.prepare('INSERT INTO trash (user_id, kind, title, subtitle, thumb_key, thumb_kind, payload, file_keys) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(userId, kind, title || null, subtitle || null, thumb ? thumb.key : null, thumb ? thumb.kind : null, JSON.stringify(payload), JSON.stringify(keys.filter(Boolean)));
}

// A story with its endings, all their media (covers too) and its likes.
function trashStory(book) {
  const books = [db.prepare('SELECT * FROM books WHERE id = ?').get(book.id), ...all('SELECT * FROM books WHERE parent_book_id = ? ORDER BY id', book.id)];
  const ids = books.map((b) => b.id);
  const marks = ids.map(() => '?').join(',');
  const media = all(`SELECT * FROM media WHERE book_id IN (${marks}) ORDER BY book_id, position, id`, ...ids);
  const favourites = all(`SELECT * FROM favourites WHERE book_id IN (${marks})`, ...ids);
  const shown = media.filter((m) => m.kind !== 'cover');
  const first = shown.find((m) => m.kind === 'photo') || shown[0];
  const endings = books.length - 1;
  db.transaction(() => {
    add(book.user_id, {
      kind: 'story', title: book.title,
      subtitle: `Story · ${shown.length} ${shown.length === 1 ? 'item' : 'items'}${endings ? ` · ${endings} ${endings === 1 ? 'ending' : 'endings'}` : ''}`,
      thumb: first ? { key: first.telegram_file_id, kind: kindOf(first) } : null,
      payload: { books, media, favourites }, keys: media.map((m) => m.telegram_file_id),
    });
    db.prepare('DELETE FROM books WHERE id = ?').run(book.id); // endings, media, likes cascade
  })();
}

// A photo/video from the library (or the Inbox).
function trashPhoto(img) {
  const row = db.prepare('SELECT * FROM gallery_images WHERE id = ?').get(img.id);
  if (!row) return;
  db.transaction(() => {
    add(row.user_id, {
      kind: 'photo', title: row.file_name || 'Photo', subtitle: /^video\//.test(row.mime || '') ? 'Video from your library' : 'Photo from your library',
      thumb: { key: row.telegram_file_id, kind: /^video\//.test(row.mime || '') ? 'video' : 'photo' },
      payload: { gallery_images: [row] }, keys: [row.telegram_file_id],
    });
    db.prepare('DELETE FROM gallery_images WHERE id = ?').run(row.id);
  })();
}

// A photo/video removed from a story or ending in the editor.
function trashMedia(m, userId) {
  const row = db.prepare('SELECT * FROM media WHERE id = ?').get(m.id);
  if (!row) return;
  const book = db.prepare('SELECT title FROM books WHERE id = ?').get(row.book_id);
  db.transaction(() => {
    add(userId, {
      kind: 'media', title: row.label || row.file_name || 'Photo', subtitle: `From “${book ? book.title : 'a story'}”`,
      thumb: { key: row.telegram_file_id, kind: kindOf(row) },
      payload: { media: [row] }, keys: [row.telegram_file_id],
    });
    db.prepare('DELETE FROM media WHERE id = ?').run(row.id);
  })();
}

function insertRow(table, row) {
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => row[c]));
}
const exists = (table, id) => id != null && !!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id);

// Put an item back. Returns { ok, error?, href? }.
function restore(id, userId) {
  const t = db.prepare('SELECT * FROM trash WHERE id = ? AND user_id = ?').get(id, userId);
  if (!t) return { ok: false, error: 'Not found.' };
  const p = JSON.parse(t.payload);
  let href = null;
  try {
    db.transaction(() => {
      (p.books || []).forEach((b) => {
        if (!exists('folders', b.folder_id)) b.folder_id = null; // its folder was deleted since
        insertRow('books', b);
      });
      (p.media || []).forEach((m) => {
        if (!exists('books', m.book_id)) throw new Error('Its story was deleted too. Restore the story first.');
        if (t.kind === 'media') m.position = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM media WHERE book_id = ?').get(m.book_id).p;
        insertRow('media', m);
      });
      (p.favourites || []).forEach((f) => { if (exists('users', f.user_id)) insertRow('favourites', f); });
      (p.gallery_images || []).forEach((g) => {
        if (!exists('folders', g.folder_id)) g.folder_id = null;
        if (g.collection_id != null && !exists('collections', g.collection_id)) g.collection_id = null;
        insertRow('gallery_images', g);
      });
      db.prepare('DELETE FROM trash WHERE id = ?').run(t.id);
    })();
  } catch (e) {
    return { ok: false, error: /UNIQUE/.test(e.message) ? 'It’s already back.' : e.message };
  }
  if (t.kind === 'story') href = `/reader/${p.books[0].id}`;
  else if (t.kind === 'media') href = `/editor?id=${p.media[0].book_id}`;
  else href = '/library';
  return { ok: true, href };
}

// Remove for good: free the files (unless something live still uses them).
function purgeRow(t) {
  const stillUsed = db.prepare('SELECT 1 FROM media WHERE telegram_file_id = ? UNION ALL SELECT 1 FROM gallery_images WHERE telegram_file_id = ? LIMIT 1');
  JSON.parse(t.file_keys || '[]').forEach((k) => { if (!stillUsed.get(k, k)) storage.remove(k); });
  db.prepare('DELETE FROM trash WHERE id = ?').run(t.id);
}
function purgeOne(id, userId) {
  const t = db.prepare('SELECT * FROM trash WHERE id = ? AND user_id = ?').get(id, userId);
  if (t) purgeRow(t);
  return !!t;
}
function emptyAll(userId) {
  const rows = all('SELECT * FROM trash WHERE user_id = ?', userId);
  rows.forEach(purgeRow);
  return rows.length;
}
function purgeExpired() {
  const rows = all(`SELECT * FROM trash WHERE deleted_at < datetime('now', '-${KEEP_DAYS} days')`);
  rows.forEach(purgeRow);
  if (rows.length) console.log(`[trash] removed ${rows.length} item(s) older than ${KEEP_DAYS} days`);
}

function list(userId) {
  return all(`SELECT id, kind, title, subtitle, thumb_key, thumb_kind, deleted_at,
                CAST(julianday('now') - julianday(deleted_at) AS INTEGER) AS days
              FROM trash WHERE user_id = ? ORDER BY datetime(deleted_at) DESC, id DESC`, userId)
    .map((r) => ({ ...r, left: Math.max(0, KEEP_DAYS - r.days) }));
}
const count = (userId) => db.prepare('SELECT COUNT(*) AS c FROM trash WHERE user_id = ?').get(userId).c;
const find = (id, userId) => db.prepare('SELECT * FROM trash WHERE id = ? AND user_id = ?').get(id, userId);

module.exports = { KEEP_DAYS, trashStory, trashPhoto, trashMedia, restore, purgeOne, emptyAll, purgeExpired, list, count, find };
