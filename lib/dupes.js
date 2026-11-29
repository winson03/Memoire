'use strict';

// Duplicate finder. Each photo gets a small picture fingerprint (a 64-bit
// "difference hash" of its 640px preview), so the same picture saved twice —
// even from different posts, or at a different size — gives the same or a
// nearly identical fingerprint. Fingerprints are made in the background from
// previews already on disk (cheap), never by downloading originals.

const sharp = require('sharp');
const db = require('./db');
const storage = require('./storage');

const MAX_DIFF = 5;   // bits that may differ for two photos to count as the same
const tried = new Set(); // rows with no preview on disk yet (retried after a restart)

async function fingerprint(file) {
  const px = await sharp(file).greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
  let bits = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += px[y * 9 + x] < px[y * 9 + x + 1] ? '1' : '0';
  let hex = '';
  for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

// Fingerprint up to `limit` photos/videos (library and stories) that lack one.
async function hashSome(limit = 400, userId = null) {
  const scope = userId ? ' AND user_id = ' + Number(userId) : '';
  const g = db.prepare(`SELECT 'g' AS t, id, telegram_file_id AS k, mime FROM gallery_images WHERE phash IS NULL AND telegram_file_id IS NOT NULL${scope} ORDER BY id DESC LIMIT ?`).all(limit * 2);
  const m = db.prepare(`SELECT 'm' AS t, m.id, m.telegram_file_id AS k, m.mime, m.kind FROM media m JOIN books b ON b.id = m.book_id
                        WHERE m.phash IS NULL AND m.telegram_file_id IS NOT NULL AND m.kind IN ('photo','video')${userId ? ' AND b.user_id = ' + Number(userId) : ''} ORDER BY m.id DESC LIMIT ?`).all(limit * 2);
  let done = 0;
  for (const r of g.concat(m)) {
    if (done >= limit) break;
    const tag = r.t + r.id;
    if (tried.has(tag)) continue;
    const video = r.kind === 'video' || /^video\//.test(r.mime || '');
    const file = storage.cachedThumb(r.k, 640, video ? 'video' : 'photo');
    if (!file) { tried.add(tag); continue; }
    try {
      const h = await fingerprint(file);
      db.prepare(`UPDATE ${r.t === 'g' ? 'gallery_images' : 'media'} SET phash = ? WHERE id = ?`).run(h, r.id);
      done += 1;
    } catch (_) { tried.add(tag); }
    if (done % 25 === 0) await new Promise((res) => setImmediate(res)); // stay responsive
  }
  return done;
}

const bitsDiff = (a, b) => {
  let n = 0;
  for (let i = 0; i < 16; i++) { let x = parseInt(a[i], 16) ^ parseInt(b[i], 16); while (x) { n += x & 1; x >>= 1; } }
  return n;
};

// Everything of this user's that can be compared, with where it lives.
function items(userId) {
  const g = db.prepare(`SELECT g.id, g.phash, g.file_size, g.width, g.height, g.mime, g.inbox, g.created_at, f.name AS folder
                        FROM gallery_images g LEFT JOIN folders f ON f.id = g.folder_id
                        WHERE g.user_id = ? AND g.phash IS NOT NULL AND g.phash != ''`).all(userId)
    .map((r) => ({ key: 'g' + r.id, id: r.id, t: 'g', phash: r.phash, size: r.file_size || 0, video: /^video\//.test(r.mime || ''),
      where: r.inbox ? 'In your Inbox' : (r.folder ? `In folder “${r.folder}”` : 'In your library'),
      thumb: `/gallery/${r.id}/raw?w=640`, open: `/gallery/${r.id}/raw` }));
  const m = db.prepare(`SELECT m.id, m.phash, m.file_size, m.kind, m.book_id, b.title, b.parent_book_id, b.ending_label, p.title AS parent_title
                        FROM media m JOIN books b ON b.id = m.book_id LEFT JOIN books p ON p.id = b.parent_book_id
                        WHERE b.user_id = ? AND m.phash IS NOT NULL AND m.phash != '' AND m.kind IN ('photo','video')`).all(userId)
    .map((r) => ({ key: 'm' + r.id, id: r.id, t: 'm', phash: r.phash, size: r.file_size || 0, video: r.kind === 'video',
      where: r.parent_book_id ? `In “${r.parent_title}” · ${(r.ending_label || '').trim() || 'ending'}` : `In story “${r.title}”`,
      bookId: r.parent_book_id || r.book_id, thumb: `/media/${r.id}?w=640`, open: `/media/${r.id}` }));
  return g.concat(m);
}

// Pairs of near-identical pictures, skipping ones the user chose to keep.
function pairs(userId, limit = 60) {
  // Featureless pictures (plain black, white or one colour) all fingerprint
  // alike, so they're left out rather than matched to each other.
  const detail = (h) => { let n = 0; for (const c of h) { let x = parseInt(c, 16); while (x) { n += x & 1; x >>= 1; } } return n >= 6 && n <= 58; };
  const list = items(userId).filter((it) => detail(it.phash));
  const ignored = new Set(db.prepare('SELECT a, b FROM dupe_ignore WHERE user_id = ?').all(userId).map((r) => r.a + '|' + r.b));
  // Candidates share at least one 16-bit quarter of the fingerprint.
  const buckets = new Map();
  list.forEach((it, idx) => {
    for (let q = 0; q < 4; q++) {
      const k = q + ':' + it.phash.slice(q * 4, q * 4 + 4);
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(idx);
    }
  });
  const seen = new Set(); const out = [];
  for (const idxs of buckets.values()) {
    if (idxs.length < 2 || idxs.length > 400) continue; // a huge bucket is a plain/blank image pattern
    for (let i = 0; i < idxs.length; i++) for (let j = i + 1; j < idxs.length; j++) {
      const a = list[idxs[i]], b = list[idxs[j]];
      if (a.video !== b.video) continue;
      const [x, y] = a.key < b.key ? [a, b] : [b, a];
      const id = x.key + '|' + y.key;
      if (seen.has(id) || ignored.has(id)) continue;
      seen.add(id);
      const diff = bitsDiff(x.phash, y.phash);
      if (diff <= MAX_DIFF) out.push({ a: x, b: y, diff });
    }
  }
  out.sort((p, q) => p.diff - q.diff);
  return out.slice(0, limit);
}

function progress(userId) {
  const g = db.prepare("SELECT COUNT(*) AS n, SUM(phash IS NOT NULL AND phash != '') AS h FROM gallery_images WHERE user_id = ?").get(userId);
  const m = db.prepare("SELECT COUNT(*) AS n, SUM(m.phash IS NOT NULL AND m.phash != '') AS h FROM media m JOIN books b ON b.id = m.book_id WHERE b.user_id = ? AND m.kind IN ('photo','video')").get(userId);
  return { total: (g.n || 0) + (m.n || 0), checked: (g.h || 0) + (m.h || 0) };
}

function ignore(userId, a, b) {
  const [x, y] = a < b ? [a, b] : [b, a];
  db.prepare('INSERT OR IGNORE INTO dupe_ignore (user_id, a, b) VALUES (?, ?, ?)').run(userId, x, y);
}

// Background: a batch every few minutes, low priority.
let running = false;
function startBackground() {
  const tick = async () => {
    if (running) return; running = true;
    try { await hashSome(300); } catch (e) { console.error('[dupes]', e.message); } finally { running = false; }
  };
  setTimeout(tick, 2 * 60 * 1000);
  setInterval(tick, 3 * 60 * 1000);
}

module.exports = { hashSome, pairs, progress, ignore, startBackground, fingerprint };
