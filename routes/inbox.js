'use strict';

// Inbox: photos and videos saved from the web (extension, iPhone Shortcut,
// Paste a link) with no folder chosen wait here. From here they can become a
// new story, join an existing story, be filed into a folder, or be deleted.

const express = require('express');
const router = express.Router();
const db = require('../lib/db');
const { ensureAuth } = require('../middleware/auth');
const { Books, Folders, Gallery, Media } = require('../lib/queries');
const trash = require('../lib/trash');

router.use(ensureAuth);

// The ticked Inbox rows that belong to this user, in the order given.
function picked(req) {
  const ids = (Array.isArray(req.body && req.body.ids) ? req.body.ids : []).map((n) => parseInt(n, 10)).filter(Boolean).slice(0, 2000);
  return ids.map((id) => Gallery.findById(id)).filter((g) => g && g.user_id === req.user.id && g.inbox === 1);
}

const { moveIntoStory } = require('../lib/importer');

router.get('/', (req, res) => {
  const items = Gallery.inboxList(req.user.id);
  const sources = {};
  items.forEach((g) => { const k = g.source || 'Web'; sources[k] = (sources[k] || 0) + 1; });
  const stories = Books.listByUser(req.user.id).map((b) => ({ id: b.id, title: b.title }));
  const made = db.prepare(`SELECT b.*, (SELECT COUNT(*) FROM media m WHERE m.book_id = b.id) AS n,
    (SELECT m.id FROM media m WHERE m.book_id = b.id ORDER BY m.position, m.id LIMIT 1) AS first_media
    FROM books b WHERE b.user_id = ? AND b.inbox = 1 ORDER BY b.id DESC`).all(req.user.id);
  res.render('inbox', { items, sources, stories, made, folders: Folders.listForUser(req.user.id) });
});

// Stories made from saved posts: keep (leave the Inbox) or delete.
function ownInboxStory(req) {
  const b = Books.findById(parseInt(req.params.id, 10));
  return b && b.user_id === req.user.id && b.inbox === 1 ? b : null;
}
router.post('/story/:id/keep', (req, res) => {
  const b = ownInboxStory(req);
  if (!b) return res.status(404).json({ error: 'Story not found.' });
  db.prepare('UPDATE books SET inbox = 0 WHERE id = ?').run(b.id);
  res.json({ ok: true, message: `Kept “${b.title}” in your stories` });
});
router.post('/story/:id/delete', (req, res) => {
  const b = ownInboxStory(req);
  if (!b) return res.status(404).json({ error: 'Story not found.' });
  db.prepare('UPDATE books SET inbox = 0 WHERE id = ?').run(b.id);
  trash.trashStory(Books.findById(b.id));
  res.json({ ok: true, message: `“${b.title}” moved to Recently deleted` });
});

router.post('/make-story', (req, res) => {
  const rows = picked(req);
  if (!rows.length) return res.status(400).json({ error: 'Tick some photos first.' });
  const folderId = parseInt(req.body.folder_id, 10) || null;
  const folder = folderId ? Folders.findById(folderId) : null;
  const own = folder && folder.user_id === req.user.id ? folder : null;
  const book = Books.create({
    user_id: req.user.id, title: String(req.body.title || '').trim().slice(0, 140) || 'Untitled story', author: req.user.name,
    series: own ? own.name : null, folder_id: own ? own.id : null, status: 'private', theme: 'terra', blurb: '', type: 'story',
  });
  Books.setCoverMode(book.id, 'first');
  db.prepare('UPDATE books SET is_saved = 1 WHERE id = ?').run(book.id);
  const order = req.body.order === 'oldest' ? rows.slice().sort((a, b) => a.id - b.id) : (req.body.order === 'newest' ? Gallery.newestFirst(rows) : rows);
  moveIntoStory(order, book.id);
  res.json({ ok: true, href: `/editor?id=${book.id}`, message: `Story made from ${rows.length} ${rows.length === 1 ? 'item' : 'items'}` });
});

router.post('/add-to-story', (req, res) => {
  const rows = picked(req);
  const book = Books.findById(parseInt(req.body.book_id, 10));
  if (!rows.length || !book || book.user_id !== req.user.id) return res.status(400).json({ error: 'Pick photos and one of your stories.' });
  moveIntoStory(rows, book.id);
  res.json({ ok: true, href: `/editor?id=${book.id}`, message: `Added ${rows.length} to “${book.title}”` });
});

// File into a folder, or keep in the library with no folder.
router.post('/file', (req, res) => {
  const rows = picked(req);
  const folderId = parseInt(req.body.folder_id, 10) || null;
  const folder = folderId ? Folders.findById(folderId) : null;
  if (folderId && (!folder || folder.user_id !== req.user.id)) return res.status(400).json({ error: 'Pick one of your folders.' });
  const st = db.prepare('UPDATE gallery_images SET inbox = 0, folder_id = ? WHERE id = ?');
  db.transaction(() => rows.forEach((g) => st.run(folder ? folder.id : null, g.id)))();
  res.json({ ok: true, message: folder ? `Moved ${rows.length} to “${folder.name}”` : `Kept ${rows.length} in your library` });
});

router.post('/delete', (req, res) => {
  const rows = picked(req);
  rows.forEach((g) => trash.trashPhoto(g));
  res.json({ ok: true, message: `${rows.length} moved to Recently deleted` });
});

module.exports = router;
