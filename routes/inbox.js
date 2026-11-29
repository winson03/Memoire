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

// Turn library rows into a story's media (same stored files) and drop the rows.
function moveIntoStory(rows, bookId) {
  let pos = Media.nextPosition(bookId);
  db.transaction(() => {
    rows.forEach((g) => {
      const video = /^video\//.test(g.mime || '');
      Media.create({
        book_id: bookId, kind: video ? 'video' : 'photo', mime: g.mime, file_name: g.file_name,
        label: (g.file_name || '').replace(/\.[^.]+$/, '') || null, file_size: g.file_size,
        telegram_file_id: g.telegram_file_id, telegram_unique_id: g.telegram_unique_id, telegram_message_id: g.telegram_message_id,
        position: pos++,
      });
      db.prepare('DELETE FROM gallery_images WHERE id = ?').run(g.id);
    });
  })();
}

router.get('/', (req, res) => {
  const items = Gallery.inboxList(req.user.id);
  const sources = {};
  items.forEach((g) => { const k = g.source || 'Web'; sources[k] = (sources[k] || 0) + 1; });
  const stories = Books.listByUser(req.user.id).map((b) => ({ id: b.id, title: b.title }));
  res.render('inbox', { items, sources, stories, folders: Folders.listForUser(req.user.id) });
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
  const order = req.body.order === 'oldest' ? rows.slice().sort((a, b) => a.id - b.id) : (req.body.order === 'newest' ? rows.slice().sort((a, b) => b.id - a.id) : rows);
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
