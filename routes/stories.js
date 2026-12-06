'use strict';

const express = require('express');
const multer = require('multer');
const fs = require('fs');
const os = require('os');
const router = express.Router();
const { ensureAuth } = require('../middleware/auth');
const { Books, Folders, Media, Favourites, Notifications } = require('../lib/queries');
const trash = require('../lib/trash');
const db = require('../lib/db');
const { THEME_KEYS } = require('../lib/themes');
const storage = require('../lib/storage');
const pdf = require('../lib/pdf');
const archiver = require('archiver');

// Media uploads stream straight to a temp file (no in-memory buffering and no
// size limit) so very large videos are bounded only by free disk space.
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, os.tmpdir()),
    filename: (req, file, cb) => cb(null, `up-${Date.now()}-${Math.random().toString(36).slice(2)}`),
  }),
});

// Private is the default and the resting state: a new story is private until
// you choose to publish it. (There used to be a third "Draft" — it only ever
// caught stories you'd closed without saving, which is what private means.)
const STATUS_DEFS = [
  { key: 'published', label: 'Published', desc: 'Visible to everyone' },
  { key: 'private', label: 'Private', desc: 'Only you can see it' },
];

// Make a just-uploaded photo's thumbnails while the original is still on this
// server's disk (the temp upload), so nothing has to be fetched back from
// storage later. If the temp file is already gone (the local-disk backend
// moves it), fall back to the background queue. Never fails the upload.
async function warmFromUpload(rec, tempPath) {
  if (!rec || !(rec.kind === 'photo' || rec.kind === 'cover' || rec.kind === 'video')) return;
  if (rec.kind !== 'video' && tempPath && fs.existsSync(tempPath)) {
    await storage.warmThumbs(rec.file_id, rec.kind, { source: tempPath }).catch(() => {});
  } else {
    storage.queueWarm(rec.file_id, rec.kind);
  }
}

function ownerOnly(book, req) {
  return book && req.user && book.user_id === req.user.id;
}

router.use(ensureAuth);

// ── Reader ──────────────────────────────────────────────────────────────────
router.get('/reader/:id', (req, res) => {
  let book = Books.findById(parseInt(req.params.id, 10));
  if (!book) return res.redirect('/dashboard');
  // An alternate ending has no page of its own — it reads as a tab on its
  // parent story, so bounce there with that ending preselected.
  if (book.parent_book_id) return res.redirect(`/reader/${book.parent_book_id}?ending=${book.id}`);
  if (book.status !== 'published' && !ownerOnly(book, req)) return res.redirect('/dashboard');

  if (book.status === 'published' && !ownerOnly(book, req)) Books.incrementViews(book.id);

  // The story's own photos always show. Its endings live in their own tabbed
  // section below. Every ending's gallery is rendered up front so switching
  // tabs is a class flip in the browser rather than a page load that would
  // throw the reader back to the top of the story — off-screen photos cost
  // nothing until they scroll into view (see windowImages in app.js).
  const photos = Media.listForBook(book.id);
  const endingTabs = Books.endingTabs(book).map((t) => ({ ...t, photos: Media.listForBook(t.id) }));
  const wanted = parseInt(req.query.ending, 10);
  const openEnding = endingTabs.find((t) => t.id === wanted) || endingTabs[0] || null;
  // Only show other books by this author that are public (published) — or the
  // viewer's own — so private stories never leak.
  const moreCandidates = Books.listByAuthor(book.author)
    .filter((b) => b.id !== book.id && (b.status === 'published' || b.user_id === req.user.id));
  // Shuffle before taking three — listByAuthor is ordered by id, so a plain
  // slice would always surface the same oldest three regardless of the story
  // being read. A Fisher–Yates shuffle keeps "More from {author}" varied.
  for (let i = moreCandidates.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [moreCandidates[i], moreCandidates[j]] = [moreCandidates[j], moreCandidates[i]];
  }
  // Up to 12; the page shows as many as fit one full row on the screen.
  const moreByAuthor = moreCandidates.slice(0, 12);
  const faved = Favourites.idsForUser(req.user.id).includes(book.id);

  // Where this reader got to (a media row of the story or one of its endings).
  const family = [{ id: book.id, photos }, ...endingTabs];
  const prog = db.prepare('SELECT media_id FROM reading_progress WHERE user_id = ? AND book_id = ?').get(req.user.id, book.id);
  let progress = null;
  if (prog) {
    family.some((part) => {
      const at = part.photos.findIndex((m) => m.id === prog.media_id);
      if (at < 0) return false;
      progress = { mediaId: prog.media_id, index: at, part: part.id === book.id ? 'story' : part.id, label: part.id === book.id ? null : part.label };
      return true;
    });
  }
  // This reader's bookmarked photos in the story and its endings.
  const allIds = family.flatMap((part) => part.photos.map((m) => m.id));
  const bookmarks = allIds.length
    ? db.prepare(`SELECT media_id FROM media_bookmarks WHERE user_id = ? AND media_id IN (${allIds.map(() => '?').join(',')})`).all(req.user.id, ...allIds).map((r) => r.media_id)
    : [];
  // Story facts: photos, films, endings and a rough reading time (a few
  // seconds a photo, longer for a film), for the story plus its first ending.
  const countKind = (list, k) => list.filter((m) => m.kind === k).length;
  const allMedia = family.flatMap((part) => part.photos);
  const readPart = photos.concat(endingTabs[0] ? endingTabs[0].photos : []);
  const facts = {
    photos: countKind(photos, 'photo'),
    films: countKind(allMedia, 'video'),
    endings: endingTabs.length,
    minutes: Math.max(1, Math.round((countKind(readPart, 'photo') * 4 + countKind(readPart, 'video') * 25) / 60)),
  };
  // Up next: the following story in the same folder (by date added) that this
  // reader may open.
  let upNext = null;
  if (book.folder_id) {
    const sib = Books.listByFolder(book.folder_id).filter((b) => b.user_id === book.user_id && (b.status === 'published' || ownerOnly(b, req)));
    const k = sib.findIndex((b) => b.id === book.id);
    if (k >= 0 && sib[k + 1]) {
      const nb = sib[k + 1];
      upNext = { book: nb, photos: Media.listForBook(nb.id).length, endings: Books.listEndings(nb.id).length };
    }
  }

  res.render('reader', {
    openBook: book, photos, moreByAuthor, faved, isOwner: ownerOnly(book, req),
    blocks: parseBlocks(book.content), endingTabs,
    // No ending asked for in the link: open the one this reader was last in.
    openEndingId: (!wanted && progress && progress.part !== 'story') ? progress.part : (openEnding ? openEnding.id : null),
    progress, bookmarks, facts, upNext,
  });
});

// Every photo you bookmarked in the reader, grouped by story.
router.get('/bookmarks', (req, res) => {
  res.render('bookmarks', { groups: require('../lib/reading').bookmarks(req.user) });
});

// Remember where this reader is in a story (the photo they last opened).
router.post('/reader/:id/progress', (req, res) => {
  const book = Books.findById(parseInt(req.params.id, 10));
  if (!book || book.parent_book_id || (book.status !== 'published' && !ownerOnly(book, req))) return res.status(404).json({ error: 'not found' });
  const m = Media.findById(parseInt(req.body && req.body.media_id, 10));
  const owner = m && Books.findById(m.book_id);
  if (!m || !owner || (owner.id !== book.id && owner.parent_book_id !== book.id)) return res.status(400).json({ error: 'not in this story' });
  db.prepare(`INSERT INTO reading_progress (user_id, book_id, media_id, updated_at) VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(user_id, book_id) DO UPDATE SET media_id = excluded.media_id, updated_at = excluded.updated_at`).run(req.user.id, book.id, m.id);
  res.json({ ok: true });
});

// Bookmark / un-bookmark a photo you can read.
router.post('/media/:id/bookmark', (req, res) => {
  const m = Media.findById(parseInt(req.params.id, 10));
  let book = m && Books.findById(m.book_id);
  const top = book && book.parent_book_id ? Books.findById(book.parent_book_id) : book;
  if (!m || !top || (top.status !== 'published' && !ownerOnly(top, req))) return res.status(404).json({ error: 'not found' });
  const had = db.prepare('SELECT 1 FROM media_bookmarks WHERE user_id = ? AND media_id = ?').get(req.user.id, m.id);
  if (had) db.prepare('DELETE FROM media_bookmarks WHERE user_id = ? AND media_id = ?').run(req.user.id, m.id);
  else db.prepare('INSERT INTO media_bookmarks (user_id, media_id) VALUES (?, ?)').run(req.user.id, m.id);
  res.json({ ok: true, bookmarked: !had });
});

// ── Download a story as a zip (folder): its images in order + a text file ──────
router.get('/stories/:id/download', async (req, res) => {
  const book = Books.findById(parseInt(req.params.id, 10));
  if (!book) return res.redirect('/dashboard');
  // Same access rule as the reader: published, or your own.
  if (book.status !== 'published' && !ownerOnly(book, req)) return res.redirect('/dashboard');

  const photos = Media.listForBook(book.id).filter((m) => m.telegram_file_id);
  const safe = (book.title || 'story').replace(/[^\w\- ]+/g, '').trim().slice(0, 80) || 'story';
  // ?all=1 on a story with endings: the story's photos, then one folder per ending.
  const endingParts = req.query.all === '1' && !book.parent_book_id
    ? Books.endingTabs(book).map((t) => ({ label: t.label, media: Media.listForBook(t.id).filter((m) => m.telegram_file_id) }))
    : [];

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(safe)}.zip"`);

  const archive = archiver('zip', { zlib: { level: 6 } });
  archive.on('error', (err) => {
    console.error('[story download]', err.message);
    if (!res.headersSent) res.status(500);
    res.end();
  });
  archive.pipe(res);

  // Images only — zero-padded prefix keeps them in gallery order inside the folder.
  for (let i = 0; i < photos.length; i++) {
    const m = photos[i];
    try {
      const buf = await storage.fetchBuffer(m.telegram_file_id);
      const base = m.file_name || `image-${i + 1}.jpg`;
      archive.append(buf, { name: `${String(i + 1).padStart(3, '0')}-${base}` });
    } catch (e) {
      console.error('[story download] image', m.id, e.message);
    }
  }
  for (let k = 0; k < endingParts.length; k++) {
    const dir = `Ending ${k + 1} - ${(endingParts[k].label || '').replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || 'ending'}`;
    for (let i = 0; i < endingParts[k].media.length; i++) {
      const m = endingParts[k].media[i];
      try {
        const buf = await storage.fetchBuffer(m.telegram_file_id);
        archive.append(buf, { name: `${dir}/${String(i + 1).padStart(3, '0')}-${m.file_name || `image-${i + 1}.jpg`}` });
      } catch (e) {
        console.error('[story download] ending image', m.id, e.message);
      }
    }
  }

  archive.finalize();
});

// ── Compose: block-based story body (text + images interleaved) ───────────────
function parseBlocks(json) {
  let arr = [];
  try { arr = JSON.parse(json || '[]'); } catch (_) { arr = []; }
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((b) => b && (b.type === 'text' || b.type === 'image'))
    .map((b) => (b.type === 'text'
      ? { type: 'text', value: String(b.value || '') }
      : { type: 'image', mediaId: parseInt(b.mediaId, 10) || null, caption: String(b.caption || '') }))
    .filter((b) => (b.type === 'text' ? b.value.trim() !== '' : b.mediaId));
}

router.get('/stories/:id/compose', (req, res) => {
  const book = Books.findById(parseInt(req.params.id, 10));
  if (!ownerOnly(book, req)) return res.redirect('/dashboard');
  res.render('compose', { book, blocks: parseBlocks(book.content) });
});

router.post('/stories/:id/content', (req, res) => {
  const book = Books.findById(parseInt(req.params.id, 10));
  if (!ownerOnly(book, req)) return res.status(403).send('Forbidden');
  Books.setContent(book.id, JSON.stringify(parseBlocks(req.body.content)));
  req.flash('info', 'Story saved.');
  res.redirect('/reader/' + book.id);
});

// ── Editor ──────────────────────────────────────────────────────────────────
router.get('/editor', (req, res) => {
  const u = req.user;
  let book;

  if (req.query.id) {
    book = Books.findById(parseInt(req.query.id, 10));
    if (!book) return res.redirect('/dashboard');
    if (!ownerOnly(book, req)) return res.redirect('/reader/' + book.id);
  } else {
    Books.sweepEmptyDrafts(u.id);
    // "New story" / "New novel" — create a blank private story, then edit it.
    const type = req.query.type === 'novel' ? 'novel' : 'story';
    const folderId = req.query.folder ? parseInt(req.query.folder, 10) : null;
    const folder = folderId ? Folders.findById(folderId) : null;
    book = Books.create({
      user_id: u.id,
      title: type === 'novel' ? 'Untitled novel' : 'Untitled story',
      author: u.name,
      series: folder ? folder.name : null,
      collection: null,
      folder_id: folder && folder.user_id === u.id ? folder.id : null,
      status: 'private',
      theme: 'terra',
      year: new Date().getFullYear(),
      blurb: '',
      type,
    });
    // Cover follows the story's first photo (or video frame) until changed.
    Books.setCoverMode(book.id, 'first');
    return res.redirect('/editor?id=' + book.id);
  }

  const photos = Media.listForBook(book.id);
  const folders = Folders.listForUser(u.id);
  // The user's other story titles — the editor confirms before saving a duplicate.
  const otherTitles = Books.listByUser(u.id).filter((b) => b.id !== book.id).map((b) => b.title);
  // Endings are editable in place, right here — name and photos alike — so
  // there's no round trip through a second editor to touch one.
  const myEndings = Books.listEndings(book.id).map((e) => ({ ...e, photos: Media.listForBook(e.id) }));
  const parentBook = book.parent_book_id ? Books.findById(book.parent_book_id) : null;
  // Stories that can be merged in as endings of this one. Scoped to this
  // story's folder — endings are versions of the same story, and those live
  // together — so a big library doesn't drown the picker. A story that already
  // owns endings is excluded: nesting is capped at one level.
  const mergeChoices = parentBook ? [] : Books.listByFolder(book.folder_id)
    .filter((b) => b.id !== book.id && b.user_id === u.id && !Books.listEndings(b.id).length);
  res.render('editor', {
    book, photos, folders, otherTitles, statusDefs: STATUS_DEFS, themeKeys: THEME_KEYS,
    blocks: parseBlocks(book.content), parentBook, myEndings, mergeChoices,
  });
});

// ── Bulk folder import: one folder → one private story ───────────────────────
// Creates the story shell (named after the folder, private, first photo as
// cover, filed into the chosen app folder); the client then uploads the
// folder's files into it one by one.
router.post('/stories/import', (req, res) => {
  const title = (req.body.title || '').trim().slice(0, 120) || 'Untitled story';
  const folderId = req.body.folder_id ? parseInt(req.body.folder_id, 10) : null;
  const folder = folderId ? Folders.findById(folderId) : null;
  const dest = folder && folder.user_id === req.user.id ? folder : null;
  const book = Books.create({
    user_id: req.user.id,
    title,
    author: req.user.name,
    series: dest ? dest.name : null,
    folder_id: dest ? dest.id : null,
    status: 'private',
    theme: 'terra',
    blurb: '',
    type: 'story',
  });
  Books.update(book.id, {
    title,
    status: 'private',
    theme: 'terra',
    cover_mode: 'first',
    series: dest ? dest.name : null,
    folder_id: dest ? dest.id : null,
  });

  // Nested import: a sub-folder becomes an alternate ending of the story made
  // from its parent folder, so the whole tree lands as one story with tabs.
  const parent = req.body.parent_id ? Books.findById(parseInt(req.body.parent_id, 10)) : null;
  const label = (req.body.ending_label || '').trim().slice(0, 60) || null;
  if (parent && ownerOnly(parent, req) && !parent.parent_book_id) {
    Books.setParent(book.id, parent.id, label || title);
  }

  res.json({ id: book.id });
});

// ── Folder import: record a "import finished" bell notification ────────────────
// The import runs entirely in the browser (media uploads go straight to Drive),
// so the client reports the totals once the whole batch is done. Mirrors the
// per-story media upload notification.
router.post('/stories/import/notify-complete', (req, res) => {
  const stories = Math.max(0, parseInt(req.body && req.body.stories, 10) || 0);
  const photos = Math.max(0, parseInt(req.body && req.body.photos, 10) || 0);
  if (!stories) return res.json({ ok: true });

  const folderId = req.body && req.body.folder_id ? parseInt(req.body.folder_id, 10) : null;
  const folder = folderId ? Folders.findById(folderId) : null;
  const dest = folder && folder.user_id === req.user.id ? folder : null;

  const s = `${stories} ${stories === 1 ? 'story' : 'stories'}`;
  const p = `${photos} ${photos === 1 ? 'photo' : 'photos'}`;
  const message = `Imported ${s}${photos ? ` · ${p}` : ''}${dest ? ` into “${dest.name}”` : ''}`;
  Notifications.create({ user_id: req.user.id, type: 'upload', book_id: null, message });

  res.json({ ok: true, notification: { message, href: dest ? '/library?folder=' + dest.id : '/library' } });
});

// ── Bulk: make several stories alternate endings of one story ─────────────────
// Powers the library's select mode → "Make endings of…". Same guards as the
// editor's single-story path; unusable picks are skipped and counted rather
// than failing the whole batch.
router.post('/stories/bulk-endings', (req, res) => {
  const ids = Array.isArray(req.body.ids) ? req.body.ids.map((n) => parseInt(n, 10)).filter(Boolean) : [];
  const parent = Books.findById(parseInt(req.body.parent_id, 10));
  if (!ids.length || !ownerOnly(parent, req) || parent.parent_book_id) {
    return res.status(400).json({ error: 'Pick a story of your own to hold the endings.' });
  }

  let moved = 0;
  let skipped = 0;
  ids.forEach((id) => {
    const book = Books.findById(id);
    const ok = book
      && book.id !== parent.id                 // a story can't be its own ending
      && book.user_id === req.user.id
      && !Books.listEndings(book.id).length;   // it must not own endings itself
    if (!ok) { skipped += 1; return; }
    // Keep whatever ending name it already had; otherwise its title names the
    // tab, which is the useful default for "Fridge Dead Body" → "Dead body".
    Books.setParent(book.id, parent.id, book.ending_label || book.title);
    if (parent.status !== book.status) Books.setStatus(book.id, parent.status);
    moved += 1;
  });

  res.json({ ok: true, moved, skipped, parent: { id: parent.id, title: parent.title } });
});

// ── Endings built from inside the story ──────────────────────────────────────
// The story's own photos are what every reader sees; each ending is a child
// book shown as a tab after them. These act at once (like uploads and
// reorders), so the editor can move photos between the story and its endings.

// The story that owns the endings, or null when :id isn't one of yours or is
// itself an ending (nesting is one level only).
function endingsParent(req) {
  const book = Books.findById(parseInt(req.params.id, 10));
  if (!ownerOnly(book, req) || book.parent_book_id) return null;
  return book;
}
function ownEnding(parent, raw) {
  const e = Books.findById(parseInt(raw, 10));
  return e && e.parent_book_id === parent.id ? e : null;
}
const moveMediaStmt = db.prepare('UPDATE media SET book_id = ?, position = ? WHERE id = ?');

// Move photos to the story, to an ending, or into a brand-new ending.
// body: { media_ids: [..], to: 'story' | <ending id> | 'new', label? }
// "new" with no media_ids makes an empty ending.
router.post('/stories/:id/endings/move', (req, res) => {
  const parent = endingsParent(req);
  if (!parent) return res.status(403).json({ error: 'You can only change endings on your own story.' });
  const family = new Set([parent.id, ...Books.listEndings(parent.id).map((e) => e.id)]);
  const ids = (Array.isArray(req.body.media_ids) ? req.body.media_ids : [])
    .map((n) => parseInt(n, 10)).filter(Boolean)
    .filter((id) => { const m = Media.findById(id); return m && family.has(m.book_id) && m.kind !== 'cover'; });

  let target;
  if (req.body.to === 'story') target = parent;
  else if (req.body.to === 'new') {
    if (!ids.length && req.body.media_ids && req.body.media_ids.length) return res.status(400).json({ error: 'Those photos aren’t in this story.' });
    const n = Books.listEndings(parent.id).length + 1;
    const label = String(req.body.label || '').trim().slice(0, 60) || `Ending ${n}`;
    target = Books.create({
      user_id: parent.user_id, title: `${parent.title} · ${label}`, author: parent.author,
      series: parent.series, collection: parent.collection, folder_id: parent.folder_id,
      status: parent.status, theme: parent.theme, year: parent.year, blurb: '', type: 'story',
    });
    Books.setCoverMode(target.id, 'first');
    target = Books.setParent(target.id, parent.id, label);
  } else target = ownEnding(parent, req.body.to);
  if (!target) return res.status(400).json({ error: 'Pick the story or one of its endings.' });

  let pos = Media.nextPosition(target.id);
  db.transaction(() => { ids.forEach((id) => moveMediaStmt.run(target.id, pos++, id)); })();
  res.json({ ok: true, moved: ids.length, to: target.id === parent.id ? 'story' : target.id, label: target.ending_label || null });
});

// Put an ending's photos back onto the end of the story and remove the ending.
router.post('/stories/:id/endings/:endingId/join', (req, res) => {
  const parent = endingsParent(req);
  const ending = parent && ownEnding(parent, req.params.endingId);
  if (!ending) return res.status(404).json({ error: 'Ending not found.' });
  let pos = Media.nextPosition(parent.id);
  // An uploaded cover of the ending goes with it; its file is freed too.
  db.prepare("SELECT telegram_file_id FROM media WHERE book_id = ? AND kind = 'cover'").all(ending.id)
    .forEach((c) => { if (c.telegram_file_id) storage.remove(c.telegram_file_id); });
  db.transaction(() => {
    Media.listForBook(ending.id).forEach((m) => moveMediaStmt.run(parent.id, pos++, m.id));
    Books.remove(ending.id);
  })();
  res.json({ ok: true });
});

// Turn an ending back into a story of its own.
router.post('/stories/:id/endings/:endingId/split', (req, res) => {
  const parent = endingsParent(req);
  const ending = parent && ownEnding(parent, req.params.endingId);
  if (!ending) return res.status(404).json({ error: 'Ending not found.' });
  Books.setParent(ending.id, null, null);
  res.json({ ok: true, id: ending.id });
});

// Leaving the editor of a never-saved story that has nothing in it removes it
// (sent by the page as it closes). A story with anything in it is kept.
router.post('/stories/:id/discard-empty', (req, res) => {
  const removed = Books.removeIfEmptyDraft(parseInt(req.params.id, 10), req.user.id);
  res.json({ ok: true, removed });
});

// ── Create / Update story ─────────────────────────────────────────────────────
router.post('/stories/:id', (req, res) => {
  const book = Books.findById(parseInt(req.params.id, 10));
  if (!ownerOnly(book, req)) return res.status(403).send('Forbidden');

  // Saving honours the selected Visibility (Published / Private).
  const status = ['published', 'private'].includes(req.body.status) ? req.body.status : book.status;

  const folderId = req.body.folder_id ? parseInt(req.body.folder_id, 10) : null;
  const folder = folderId ? Folders.findById(folderId) : null;
  const ownFolder = folder && folder.user_id === req.user.id ? folder : null;

  Books.update(book.id, {
    title: (req.body.title || '').trim() || 'Untitled story',
    blurb: req.body.blurb || '',
    status,
    theme: THEME_KEYS.includes(req.body.theme) ? req.body.theme : book.theme,
    cover_mode: req.body.cover_mode,
    series: ownFolder ? ownFolder.name : (req.body.series || null),
    collection: (req.body.collection || '').trim() || null,
    folder_id: ownFolder ? ownFolder.id : null,
  });

  // Novels carry their written body inline in the editor form.
  if (typeof req.body.content === 'string') {
    Books.setContent(book.id, JSON.stringify(parseBlocks(req.body.content)));
  }

  // Alternate endings — this story is either one itself (rename / split out) or
  // a story other stories can be merged into.
  if (book.parent_book_id) {
    if (req.body.detach) {
      Books.setParent(book.id, null, null);
      req.flash('info', 'Split back out into its own story.');
      return res.redirect('/reader/' + book.id);
    }
    if (req.body.ending_label !== undefined) Books.setEndingLabel(book.id, req.body.ending_label);
  }

  // The question shown to readers above this story's endings.
  if (!book.parent_book_id && req.body.ending_prompt !== undefined) {
    db.prepare('UPDATE books SET ending_prompt = ? WHERE id = ?').run(String(req.body.ending_prompt).trim().slice(0, 140) || null, book.id);
  }

  // Names typed into the editor's inline ending cards. Each card posts its id
  // alongside an `ending_label_<id>` field, so they save with the story.
  [].concat(req.body.ending_ids || [])
    .map((n) => parseInt(n, 10))
    .filter(Boolean)
    .forEach((id) => {
      const ending = Books.findById(id);
      if (!ending || ending.parent_book_id !== book.id || ending.user_id !== req.user.id) return;
      const label = req.body['ending_label_' + id];
      if (label !== undefined) Books.setEndingLabel(id, label);
    });

  // Stories ticked in the editor's endings picker fold into this one.
  const mergeIds = [].concat(req.body.merge_ids || [])
    .map((n) => parseInt(n, 10))
    .filter(Boolean);
  let merged = 0;
  if (mergeIds.length && !book.parent_book_id) {
    mergeIds.forEach((id) => {
      const target = Books.findById(id);
      const ok = target
        && target.id !== book.id                  // can't be its own ending
        && target.user_id === req.user.id         // must be your story
        && !Books.listEndings(target.id).length;  // one level of nesting only
      if (!ok) return;
      Books.setParent(target.id, book.id, target.ending_label || target.title);
      // An ending isn't publishable on its own — it inherits the story's
      // visibility so its download link obeys the reader page's rule.
      if (target.status !== status) Books.setStatus(target.id, status);
      merged += 1;
    });
  }

  req.flash('info', merged
    ? `${merged} ${merged === 1 ? 'ending' : 'endings'} merged into “${book.title}”.`
    : ({ published: 'Story published.', private: 'Saved privately.' }[status] || 'Story saved.'));
  if (merged) return res.redirect('/reader/' + book.id);
  // A story filed in a folder returns to that folder (you came from there, and
  // history-based "back" is unreliable across the create→edit redirect chain);
  // an unfiled story opens in the reader.
  res.redirect(ownFolder ? ('/library?folder=' + ownFolder.id) : ('/reader/' + book.id));
});

// ── Delete story ──────────────────────────────────────────────────────────────
router.post('/stories/:id/delete', (req, res) => {
  const book = Books.findById(parseInt(req.params.id, 10));
  if (!ownerOnly(book, req)) return res.status(403).send('Forbidden');
  // Goes to Recently deleted (with its endings); files stay for 30 days.
  trash.trashStory(book);
  req.flash('info', `“${book.title}” moved to Recently deleted. You can restore it for 30 days.`);
  res.redirect(req.body.redirect || '/dashboard');
});

// ── Favourite toggle (form) ───────────────────────────────────────────────────
router.post('/stories/:id/favourite', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const book = Books.findById(id);
  if (book) {
    const faved = Favourites.toggle(req.user.id, id);
    if (faved) Notifications.createLike({ recipientId: book.user_id, actorId: req.user.id, bookId: id });
  }
  res.redirect(req.body.redirect || '/dashboard');
});

// ── Favourite toggle (AJAX) ───────────────────────────────────────────────────
router.post('/stories/:id/favourite-ajax', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const book = Books.findById(id);
  if (!book) return res.status(404).json({ error: 'not found' });
  const faved = Favourites.toggle(req.user.id, id);
  if (faved) Notifications.createLike({ recipientId: book.user_id, actorId: req.user.id, bookId: id });
  res.json({ faved });
});

// ── Media: register a browser-direct Google Drive upload ─────────────────────
// Photos and videos go browser → Drive (see POST /drive/upload-session); this
// stores the resulting Drive file as a media row after verifying it exists.
router.post('/stories/:id/media/register-drive', async (req, res) => {
  const book = Books.findById(parseInt(req.params.id, 10));
  if (!ownerOnly(book, req)) return res.status(403).json({ error: 'forbidden' });
  const driveId = String((req.body && req.body.drive_id) || '').trim();
  if (!driveId) return res.status(400).json({ error: 'Missing drive_id.' });
  const uploadRef = String(req.body.upload_ref || '').slice(0, 64) || null;
  if (uploadRef) {
    const had = db.prepare('SELECT id, kind, label, file_name FROM media WHERE book_id = ? AND upload_ref = ? ORDER BY id').all(book.id, uploadRef);
    if (had.length) return res.json({ items: had, again: true });
  }
  try {
    const drive = require('../lib/drive');
    const meta = await drive.fileMeta(driveId);
    const mime = req.body.mime || meta.mimeType || '';
    const fileName = req.body.file_name || meta.name || null;

    // Match the Telegram path's kinds so the reader/editor render it right
    // (photo → <img>, video → <video>, pdf → <iframe>).
    const kind = mime.startsWith('image/') ? 'photo'
      : mime.startsWith('video/') ? 'video'
      : (mime === 'application/pdf' ? 'pdf' : 'document');

    const setTitle = (req.body.set_title || '').trim().slice(0, 120);
    if (setTitle && /^untitled (story|novel)$/i.test((book.title || '').trim())) {
      Books.setTitle(book.id, setTitle);
    }

    const media = Media.create({
      book_id: book.id,
      label: (req.body.label || (fileName || 'Untitled').replace(/\.[^.]+$/, '')).slice(0, 120),
      kind,
      mime,
      file_name: fileName,
      file_size: Number(meta.size) || null,
      telegram_file_id: storage.driveKey(meta.id),
      telegram_unique_id: meta.id,
      telegram_message_id: null,
      position: Media.nextPosition(book.id),
    });
    if (uploadRef) db.prepare('UPDATE media SET upload_ref = ? WHERE id = ?').run(uploadRef, media.id);
    Books.touch(book.id);
    storage.queueWarm(media.telegram_file_id, media.kind);
    res.json({ items: [{ id: media.id, kind: media.kind, label: media.label, file_name: media.file_name }] });
  } catch (err) {
    console.error('[media register-drive]', err.message);
    res.status(502).json({ error: 'Could not register the upload: ' + err.message });
  }
});

// ── Media: record a "batch upload finished" bell notification ─────────────────
// Called by the client once an upload batch completes (uploads run in the
// browser, so the server can't tell on its own). Links back to the editor.
router.post('/stories/:id/media/notify-complete', (req, res) => {
  const book = Books.findById(parseInt(req.params.id, 10));
  if (!ownerOnly(book, req)) return res.status(403).json({ error: 'forbidden' });
  const count = Math.max(0, parseInt(req.body && req.body.count, 10) || 0);
  if (!count) return res.json({ ok: true });
  const title = (book.title || 'your story').trim();
  const message = `${count} ${count === 1 ? 'photo' : 'photos'} added to “${title}”`;
  Notifications.create({ user_id: req.user.id, type: 'upload', book_id: book.id, message });
  res.json({ ok: true, notification: { message, href: '/editor?id=' + book.id } });
});

// ── Media: upload to Telegram ─────────────────────────────────────────────────
router.post('/stories/:id/media', upload.single('file'), async (req, res) => {
  const book = Books.findById(parseInt(req.params.id, 10));
  if (!ownerOnly(book, req)) return res.status(403).json({ error: 'forbidden' });
  if (!req.file) return res.status(400).json({ error: 'no file' });

  // Sent again from the upload tray after a page change cut it off: if it
  // already arrived, return what was saved instead of saving it twice.
  const uploadRef = String(req.body.upload_ref || '').slice(0, 64) || null;
  if (uploadRef) {
    const had = db.prepare('SELECT id, kind, label, file_name FROM media WHERE book_id = ? AND upload_ref = ? ORDER BY id').all(book.id, uploadRef);
    if (had.length) { fs.promises.unlink(req.file.path).catch(() => {}); return res.json({ items: had, again: true }); }
  }

  try {
    const baseLabel = (req.body.label || req.file.originalname.replace(/\.[^.]+$/, '')).slice(0, 120);

    // Folder upload: name the story after the folder, but only while it still
    // has its auto-generated default title (never clobber a real title).
    const setTitle = (req.body.set_title || '').trim().slice(0, 120);
    if (setTitle && /^untitled (story|novel)$/i.test((book.title || '').trim())) {
      Books.setTitle(book.id, setTitle);
    }

    // Store one already-uploaded buffer as a Media row and return its summary.
    const addMedia = (rec, label) => {
      const media = Media.create({
        book_id: book.id,
        label,
        kind: rec.kind,
        mime: rec.mime,
        file_name: rec.file_name,
        file_size: rec.file_size,
        telegram_file_id: rec.file_id,
        telegram_unique_id: rec.unique_id,
        telegram_message_id: rec.message_id,
        position: Media.nextPosition(book.id),
      });
      return { id: media.id, kind: media.kind, label: media.label, file_name: media.file_name };
    };

    const items = [];
    const isPdf = req.file.mimetype === 'application/pdf' || /\.pdf$/i.test(req.file.originalname);

    if (isPdf) {
      // Render each page to a JPEG and store them as photos (1 page = 1 image).
      let pages = null;
      try {
        const buf = await fs.promises.readFile(req.file.path);
        pages = await pdf.pdfToImages(buf, { dpi: 150, maxPages: 100 });
      } catch (e) {
        console.error('[pdf convert]', e.message); // fall back to storing the PDF itself
      }
      if (pages && pages.length) {
        for (let i = 0; i < pages.length; i++) {
          // Keep PDF page images off Telegram — store them on Google Drive when
          // it's connected (falls back to the default backend if it isn't).
          const rec = await storage.uploadBuffer(pages[i], `${baseLabel}-p${i + 1}.jpg`, 'image/jpeg', { preferDrive: true });
          items.push(addMedia(rec, `${baseLabel} · p${i + 1}`));
          storage.queueWarm(rec.file_id, 'photo', { source: pages[i] });
        }
      } else {
        const rec = await storage.saveFile(req.file.path, req.file.originalname, req.file.mimetype);
        items.push(addMedia(rec, baseLabel));
      }
    } else {
      const rec = await storage.saveFile(req.file.path, req.file.originalname, req.file.mimetype);
      items.push(addMedia(rec, baseLabel));
      await warmFromUpload(rec, req.file.path);
    }

    if (uploadRef) { const st = db.prepare('UPDATE media SET upload_ref = ? WHERE id = ?'); items.forEach((it) => st.run(uploadRef, it.id)); }
    Books.touch(book.id);
    res.json({ items });
  } catch (err) {
    console.error('[media upload]', err.message);
    res.status(500).json({ error: 'Upload failed: ' + err.message });
  } finally {
    // Clean up the temp upload if it wasn't moved into the store.
    if (req.file && req.file.path && fs.existsSync(req.file.path)) {
      fs.promises.unlink(req.file.path).catch(() => {});
    }
  }
});

// ── Cover image: register a browser-direct Google Drive upload ────────────────
router.post('/stories/:id/cover/register-drive', async (req, res) => {
  const book = Books.findById(parseInt(req.params.id, 10));
  if (!ownerOnly(book, req)) return res.status(403).json({ error: 'forbidden' });
  const driveId = String((req.body && req.body.drive_id) || '').trim();
  if (!driveId) return res.status(400).json({ error: 'Missing drive_id.' });
  try {
    const drive = require('../lib/drive');
    const meta = await drive.fileMeta(driveId);
    const mime = req.body.mime || meta.mimeType || '';
    if (!mime.startsWith('image/')) return res.status(400).json({ error: 'Cover must be an image.' });
    Media.removeCovers(book.id); // replace any previous cover
    const media = Media.create({
      book_id: book.id,
      label: 'Cover',
      kind: 'cover',
      mime,
      file_name: req.body.file_name || meta.name || null,
      file_size: Number(meta.size) || null,
      telegram_file_id: storage.driveKey(meta.id),
      telegram_unique_id: meta.id,
      telegram_message_id: null,
      position: -1,
    });
    Books.setCover(book.id, media.id);
    storage.queueWarm(media.telegram_file_id, 'cover');
    res.json({ id: media.id, url: '/media/' + media.id });
  } catch (err) {
    console.error('[cover register-drive]', err.message);
    res.status(502).json({ error: 'Could not register the cover: ' + err.message });
  }
});

// ── Cover image: upload a custom cover to Telegram ────────────────────────────
router.post('/stories/:id/cover', upload.single('cover'), async (req, res) => {
  const book = Books.findById(parseInt(req.params.id, 10));
  if (!ownerOnly(book, req)) return res.status(403).json({ error: 'forbidden' });
  if (!req.file) return res.status(400).json({ error: 'no file' });
  if (!(req.file.mimetype || '').startsWith('image/')) {
    return res.status(400).json({ error: 'Cover must be an image.' });
  }

  try {
    const tg = await storage.saveFile(req.file.path, req.file.originalname, req.file.mimetype);
    Media.removeCovers(book.id); // replace any previous cover
    const media = Media.create({
      book_id: book.id,
      label: 'Cover',
      kind: 'cover',
      mime: tg.mime,
      file_name: tg.file_name,
      file_size: tg.file_size,
      telegram_file_id: tg.file_id,
      telegram_unique_id: tg.unique_id,
      telegram_message_id: tg.message_id,
      position: -1,
    });
    Books.setCover(book.id, media.id);
    await warmFromUpload({ file_id: media.telegram_file_id, kind: 'cover' }, req.file.path);
    res.json({ id: media.id, url: '/media/' + media.id });
  } catch (err) {
    console.error('[cover upload]', err.message);
    res.status(500).json({ error: 'Upload failed: ' + err.message });
  } finally {
    if (req.file && req.file.path && fs.existsSync(req.file.path)) {
      fs.promises.unlink(req.file.path).catch(() => {});
    }
  }
});

// ── Media: stream from Telegram ───────────────────────────────────────────────
router.get('/media/:id', async (req, res) => {
  const media = Media.findById(parseInt(req.params.id, 10));
  if (!media || !media.telegram_file_id) return res.status(404).send('Not found');
  // Grid tiles and covers request a small preview with ?w=<px>; only photos
  // and covers are shrunk. If thumbnailing fails, fall through to the full image.
  const w = parseInt(req.query.w, 10);
  if (w && (media.kind === 'photo' || media.kind === 'cover')) {
    try {
      return await storage.streamThumb(media.telegram_file_id, w, res);
    } catch (err) {
      if (res.headersSent) return;
      console.error('[media thumb]', err.message);
    }
  }
  // Videos with ?w= get a still poster frame, never the video itself — grids
  // show it instead of opening every video. No poster yet → 404, and the page
  // falls back to loading the video's first frame.
  if (w && media.kind === 'video') {
    try {
      return await storage.streamThumb(media.telegram_file_id, w, res, { kind: 'video' });
    } catch (err) {
      storage.queueWarm(media.telegram_file_id, 'video'); // make one in the background
      if (!res.headersSent) res.set('Cache-Control', 'no-store').status(404).send('No poster');
      return;
    }
  }
  try {
    await storage.streamTo(media.telegram_file_id, res, {
      mime: media.mime,
      fileName: media.file_name,
      inline: req.query.download ? false : true,
      range: req.headers.range || null,
    });
  } catch (err) {
    console.error('[media stream]', err.message);
    if (!res.headersSent) res.status(502).send('Could not load media.');
  }
});

// ── Media: delete ─────────────────────────────────────────────────────────────
router.post('/stories/:id/media/:mediaId/delete', (req, res) => {
  const book = Books.findById(parseInt(req.params.id, 10));
  if (!ownerOnly(book, req)) return res.status(403).json({ error: 'forbidden' });
  const media = Media.findById(parseInt(req.params.mediaId, 10));
  if (media && media.book_id === book.id) trash.trashMedia(media, req.user.id);
  res.json({ ok: true });
});

// ── Media: bulk delete ────────────────────────────────────────────────────────
// Powers the editor's select mode — clearing out a bad batch one ✕ at a time is
// no way to spend an afternoon.
router.post('/stories/:id/media/bulk-delete', (req, res) => {
  const book = Books.findById(parseInt(req.params.id, 10));
  if (!ownerOnly(book, req)) return res.status(403).json({ error: 'forbidden' });
  const ids = Array.isArray(req.body.ids) ? req.body.ids.map((n) => parseInt(n, 10)).filter(Boolean) : [];
  let removed = 0;
  ids.forEach((mediaId) => {
    const media = Media.findById(mediaId);
    if (!media || media.book_id !== book.id) return;
    trash.trashMedia(media, req.user.id);
    removed += 1;
  });
  res.json({ ok: true, removed });
});

// ── Media: put one upload batch back in the order it was picked ─────────────
// The upload tray sends the batch's references in order once it finishes; the
// matching media keep their slots in the story but in that order.
router.post('/stories/:id/media/order-refs', (req, res) => {
  const book = Books.findById(parseInt(req.params.id, 10));
  if (!ownerOnly(book, req)) return res.status(403).json({ error: 'forbidden' });
  const refs = (Array.isArray(req.body.refs) ? req.body.refs : []).map(String).slice(0, 2000);
  if (!refs.length) return res.json({ ok: true });
  const rows = db.prepare(`SELECT id, position, upload_ref FROM media WHERE book_id = ? AND upload_ref IN (${refs.map(() => '?').join(',')}) ORDER BY position, id`).all(book.id, ...refs);
  const slots = rows.map((r) => r.position);
  const sorted = rows.slice().sort((a, b) => refs.indexOf(a.upload_ref) - refs.indexOf(b.upload_ref) || a.id - b.id);
  const st = db.prepare('UPDATE media SET position = ? WHERE id = ?');
  db.transaction(() => sorted.forEach((r, i) => st.run(slots[i], r.id)))();
  res.json({ ok: true, ordered: sorted.length });
});

// ── Media: reorder ────────────────────────────────────────────────────────────
router.post('/stories/:id/media/reorder', (req, res) => {
  const book = Books.findById(parseInt(req.params.id, 10));
  if (!ownerOnly(book, req)) return res.status(403).json({ error: 'forbidden' });
  const order = Array.isArray(req.body.order) ? req.body.order.map((n) => parseInt(n, 10)).filter(Boolean) : [];
  Media.reorder(book.id, order);
  res.json({ ok: true });
});

module.exports = router;
