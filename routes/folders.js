'use strict';

// Folders hold a memory's stories AND its photos/videos (they're browsed on the
// Library page). Create and delete live here.

const express = require('express');
const router = express.Router();
const { ensureAuth } = require('../middleware/auth');
const { Folders, Books } = require('../lib/queries');
const db = require('../lib/db');
const trash = require('../lib/trash');
const { FOLDER_PALETTE } = require('../lib/themes');
const storage = require('../lib/storage');

router.use(ensureAuth);

const wantsJson = (req) => req.get('X-Requested-With') === 'fetch' || (req.get('Accept') || '').includes('application/json');

// Create a folder (theme cycles). Form posts land in the new folder; fetch
// calls (folder upload) get JSON back. With `reuse`, an existing folder of the
// same name is returned instead of making a duplicate.
router.post('/', (req, res) => {
  const name = String((req.body && req.body.name) || '').trim().slice(0, 120);
  if (!name) return wantsJson(req) ? res.status(400).json({ error: 'Folder name is required.' }) : res.redirect('/library');
  let folder = req.body.reuse ? Folders.findByName(req.user.id, name) : null;
  if (!folder) {
    const existing = Folders.listForUser(req.user.id);
    folder = Folders.create(req.user.id, name, FOLDER_PALETTE[existing.length % FOLDER_PALETTE.length], null);
    // Every new folder is an author too (see Authors).
    try { require('../lib/authors').forNewFolder(req.user.id, folder); } catch (e) { console.warn('[authors] folder → author:', e.message); }
  }
  if (wantsJson(req)) return res.json({ id: folder.id, name: folder.name });
  res.redirect('/library?folder=' + folder.id);
});

// Star / unstar a folder — favourites are listed first everywhere.
router.post('/:id/fav', (req, res) => {
  const folder = Folders.findById(parseInt(req.params.id, 10));
  if (!folder || folder.user_id !== req.user.id) return res.status(404).json({ error: 'Folder not found.' });
  const on = req.body && 'on' in req.body ? !!req.body.on && req.body.on !== '0' : !folder.is_fav;
  Folders.setFav(folder.id, on);
  res.json({ id: folder.id, fav: on });
});

// Save the drag-and-drop order from the All folders page.
router.post('/order', (req, res) => {
  const ids = (Array.isArray(req.body && req.body.ids) ? req.body.ids : [])
    .map((x) => parseInt(x, 10)).filter(Boolean).slice(0, 5000);
  Folders.setOrder(req.user.id, ids);
  res.json({ ok: true, count: ids.length });
});

// Delete a folder AND everything in it. Its stories (with their endings) and
// its photos/videos go to Recently deleted, where each can be restored for 30
// days (back with no folder). Owner only.
router.post('/:id/delete', (req, res) => {
  const folder = Folders.findById(parseInt(req.params.id, 10));
  if (folder && folder.user_id === req.user.id) {
    Books.listByFolder(folder.id).filter((b) => b.user_id === req.user.id).forEach((b) => trash.trashStory(b));
    db.prepare('SELECT * FROM gallery_images WHERE folder_id = ? AND user_id = ?').all(folder.id, req.user.id).forEach((g) => trash.trashPhoto(g));
    Folders.removeWithContents(folder.id); // only the empty folder row is left to remove
    require('../lib/authors').unlinkFolder(folder.id); // its author stays, without a folder
    req.flash('info', `Folder “${folder.name}” deleted. Its stories and photos are in Recently deleted for 30 days.`);
  }
  res.redirect('/library');
});

module.exports = router;
