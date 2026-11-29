'use strict';

// Recently deleted: list, restore, delete now, empty, and a preview image.
const express = require('express');
const router = express.Router();
const { ensureAuth } = require('../middleware/auth');
const trash = require('../lib/trash');
const storage = require('../lib/storage');

router.use(ensureAuth);

router.get('/', (req, res) => {
  res.render('trash', { items: trash.list(req.user.id), keepDays: trash.KEEP_DAYS });
});

router.get('/:id/thumb', async (req, res) => {
  const t = trash.find(parseInt(req.params.id, 10), req.user.id);
  if (!t || !t.thumb_key) return res.status(404).send('No preview');
  try { await storage.streamThumb(t.thumb_key, 640, res, t.thumb_kind === 'video' ? { kind: 'video' } : {}); }
  catch (_) { if (!res.headersSent) res.status(404).send('No preview'); }
});

router.post('/:id/restore', (req, res) => {
  const r = trash.restore(parseInt(req.params.id, 10), req.user.id);
  if (req.get('accept') && req.get('accept').includes('json')) return res.status(r.ok ? 200 : 400).json(r);
  req.flash(r.ok ? 'info' : 'error', r.ok ? 'Restored.' : r.error);
  res.redirect(r.ok && r.href ? r.href : '/trash');
});

router.post('/:id/delete', (req, res) => {
  trash.purgeOne(parseInt(req.params.id, 10), req.user.id);
  req.flash('info', 'Deleted for good.');
  res.redirect('/trash');
});

router.post('/empty', (req, res) => {
  const n = trash.emptyAll(req.user.id);
  req.flash('info', n ? `${n} ${n === 1 ? 'item' : 'items'} deleted for good.` : 'Nothing to delete.');
  res.redirect('/trash');
});

module.exports = router;
