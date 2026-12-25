'use strict';

// Authors you've found: list, add, edit, delete, and import from a CSV
// exported from the Google Sheet.
const express = require('express');
const multer = require('multer');
const fs = require('fs');
const router = express.Router();
const { ensureAuth } = require('../middleware/auth');
const Authors = require('../lib/authors');
const xlsx = require('../lib/xlsx');
const { Folders } = require('../lib/queries');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1 } });

router.use(ensureAuth);

router.get('/', (req, res) => {
  Authors.backfillAvatars(req.user.id);
  const folders = Folders.listForUser(req.user.id).map((f) => ({ id: f.id, name: f.name }));
  res.render('authors', {
    folders,
    path: '/authors',
    authors: Authors.listFor(req.user.id),
    platforms: Authors.getList(req.user.id, 'platforms'),
    characters: Authors.getList(req.user.id, 'characters'),
  });
});

// Settings → Authors: save the whole list of platforms or characters.
router.post('/lists/:kind', (req, res) => {
  const kind = req.params.kind;
  if (!Authors.KINDS.includes(kind)) return res.status(404).json({ error: 'Unknown list.' });
  res.json({ ok: true, items: Authors.setList(req.user.id, kind, (req.body || {}).items) });
});

// Settings → Authors: rename a platform or character on every author too.
router.post('/lists/:kind/rename', (req, res) => {
  const kind = req.params.kind;
  if (!Authors.KINDS.includes(kind)) return res.status(404).json({ error: 'Unknown list.' });
  const b = req.body || {};
  const r = Authors.rename(req.user.id, kind, b.from, b.to);
  if (r.error) return res.status(400).json({ error: r.error });
  res.json({ ok: true, ...r });
});

// Link folders: authors and folders with the same name. Preview, then apply.
router.post('/folders/match', (req, res) => {
  if ((req.body || {}).apply) return res.json({ ok: true, ...Authors.applyFolderMatches(req.user.id) });
  res.json({ ok: true, matches: Authors.folderMatches(req.user.id), create: Authors.foldersWithoutAuthor(req.user.id) });
});

// Platforms → Check from links: preview, then apply.
router.post('/platforms/check', (req, res) => {
  if ((req.body || {}).apply) return res.json({ ok: true, changed: Authors.applyPlatformChanges(req.user.id) });
  res.json({ ok: true, changes: Authors.platformChanges(req.user.id) });
});

router.post('/', (req, res) => {
  const b = req.body || {};
  if (!String(b.name || '').trim()) return res.status(400).json({ error: 'Give the account a name.' });
  let a = Authors.create(req.user.id, b);
  if ('folder_id' in b) { Authors.setFolder(a.id, req.user.id, b.folder_id); a = Authors.find(a.id, req.user.id); }
  if (a.url) Authors.refreshAvatar(a.id);
  res.json({ ok: true, author: a });
});

router.get('/:id/avatar', (req, res) => {
  const a = Authors.find(Number(req.params.id), req.user.id);
  if (!a || !a.avatar || !fs.existsSync(Authors.avatarPath(a.avatar))) return res.status(404).end();
  res.set('Cache-Control', 'private, max-age=604800');
  res.type('image/webp').sendFile(Authors.avatarPath(a.avatar));
});

router.post('/import', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a file.' });
  const buf = req.file.buffer;
  let r;
  // Excel files are zips ("PK"): they keep the links on cells.
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    let sheet;
    try { sheet = xlsx.readSheet(buf, 'Channel'); } catch (e) { return res.status(400).json({ error: 'That Excel file couldn’t be read.' }); }
    r = Authors.importRows(req.user.id, sheet.rows, sheet.links);
  } else {
    r = Authors.importCSV(req.user.id, buf.toString('utf8'));
  }
  if (r.error) return res.status(400).json({ error: r.error });
  res.json({ ok: true, ...r });
});

router.post('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Authors.find(id, req.user.id)) return res.status(404).json({ error: 'That author is gone.' });
  const b = req.body || {};
  if (!String(b.name || '').trim()) return res.status(400).json({ error: 'Give the account a name.' });
  const before = Authors.find(id, req.user.id);
  if (!String(b.platform || '').trim() && /^https?:\/\//i.test(b.url || '')) b.platform = Authors.platformFor(b.url, Authors.getList(req.user.id, 'platforms')) || '';
  let a = Authors.update(id, req.user.id, b);
  if ('folder_id' in b) { Authors.setFolder(id, req.user.id, b.folder_id); a = Authors.find(id, req.user.id); }
  if (a.url && a.url !== before.url) Authors.refreshAvatar(id);
  res.json({ ok: true, author: a });
});

router.post('/:id/delete', (req, res) => {
  if (!Authors.remove(Number(req.params.id), req.user.id)) return res.status(404).json({ error: 'That author is gone.' });
  res.json({ ok: true });
});

module.exports = router;
