'use strict';

// Reading helpers for the Dashboard's "Continue reading" shelf and the
// Bookmarks page. Only stories this user may open (theirs, or published).

const db = require('./db');
const { Books, Media } = require('./queries');

const readable = (b, user) => b && (b.user_id === user.id || b.status === 'published');
const topOf = (b) => (b && b.parent_book_id ? Books.findById(b.parent_book_id) : b);

// Stories this user is partway through (most recent first). Finished ones —
// on the last photo of an ending, or of a story with no endings — are left off.
function continueReading(user, limit = 6) {
  const rows = db.prepare('SELECT book_id, media_id, updated_at FROM reading_progress WHERE user_id = ? ORDER BY datetime(updated_at) DESC LIMIT 40').all(user.id);
  const out = [];
  for (const r of rows) {
    if (out.length >= limit) break;
    const book = Books.findById(r.book_id);
    if (!book || book.parent_book_id || !readable(book, user)) continue;
    const m = Media.findById(r.media_id);
    if (!m) continue;
    const endings = Books.listEndings(book.id);
    const inEnding = endings.find((e) => e.id === m.book_id);
    const list = Media.listForBook(m.book_id);
    const at = list.findIndex((x) => x.id === m.id);
    if (at < 0) continue;
    const finished = at === list.length - 1 && (inEnding || !endings.length);
    if (finished) continue;
    const storyCount = inEnding ? Media.listForBook(book.id).length : list.length;
    out.push({
      book,
      label: inEnding ? `In “${(inEnding.ending_label || '').trim() || 'an ending'}” · photo ${at + 1} of ${list.length}` : `Photo ${at + 1} of ${list.length}`,
      pct: inEnding ? Math.round(((storyCount + at + 1) / (storyCount + list.length)) * 100) : Math.round(((at + 1) / list.length) * 100),
    });
  }
  return out;
}

// Every photo this user bookmarked, grouped by story (newest first).
function bookmarks(user) {
  const rows = db.prepare(`SELECT mb.media_id, mb.created_at, m.book_id, m.kind, m.label, m.file_name
                           FROM media_bookmarks mb JOIN media m ON m.id = mb.media_id
                           WHERE mb.user_id = ? ORDER BY datetime(mb.created_at) DESC`).all(user.id);
  const groups = new Map();
  rows.forEach((r) => {
    const book = Books.findById(r.book_id);
    const top = topOf(book);
    if (!top || !readable(top, user)) return;
    if (!groups.has(top.id)) groups.set(top.id, { book: top, items: [] });
    groups.get(top.id).items.push({
      mediaId: r.media_id, kind: r.kind, label: (r.label || (r.file_name || '').replace(/\.[^.]+$/, '')).trim(),
      href: `/reader/${top.id}?at=${r.media_id}${book.id !== top.id ? `&ending=${book.id}` : ''}`,
      ending: book.id !== top.id ? ((book.ending_label || '').trim() || 'Ending') : null,
    });
  });
  return [...groups.values()];
}

module.exports = { continueReading, bookmarks };
