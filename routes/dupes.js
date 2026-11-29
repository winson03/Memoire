'use strict';

// Duplicates: pairs of near-identical photos/videos in your library, Inbox and
// stories. Keeping one sends the other to Recently deleted.
const express = require('express');
const router = express.Router();
const { ensureAuth } = require('../middleware/auth');
const { Gallery, Media, Books } = require('../lib/queries');
const dupes = require('../lib/dupes');
const trash = require('../lib/trash');

router.use(ensureAuth);

// 'g12' (library/Inbox photo) or 'm34' (story photo) → drop it, if it's yours.
function drop(key, user) {
  const id = parseInt(String(key).slice(1), 10);
  if (String(key)[0] === 'g') {
    const g = Gallery.findById(id);
    if (!g) return true; // already gone (e.g. a retried request)
    if (g.user_id !== user.id) return false;
    trash.trashPhoto(g);
    return true;
  }
  const m = Media.findById(id);
  if (!m) return true; // already gone
  const b = Books.findById(m.book_id);
  if (!b || b.user_id !== user.id) return false;
  trash.trashMedia(m, user.id);
  return true;
}

router.get('/', async (req, res) => {
  try { await dupes.hashSome(150, req.user.id); } catch (_) { /* background will catch up */ }
  res.render('duplicates', { pairs: dupes.pairs(req.user.id), progress: dupes.progress(req.user.id) });
});

router.post('/keep', (req, res) => {
  const ok = drop(req.body.drop, req.user);
  res.status(ok ? 200 : 400).json(ok ? { ok: true } : { error: 'Couldn’t remove that copy.' });
});

router.post('/both', (req, res) => {
  dupes.ignore(req.user.id, String(req.body.a), String(req.body.b));
  res.json({ ok: true });
});

// Keep the bigger file of every pair shown.
router.post('/keep-bigger', (req, res) => {
  const gone = new Set(); let n = 0;
  dupes.pairs(req.user.id, 500).forEach(({ a, b }) => {
    if (gone.has(a.key) || gone.has(b.key)) return;
    const small = (a.size || 0) >= (b.size || 0) ? b : a;
    if (drop(small.key, req.user)) { gone.add(small.key); n += 1; }
  });
  res.json({ ok: true, removed: n });
});

module.exports = router;
