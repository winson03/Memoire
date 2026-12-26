'use strict';

const express = require('express');
const multer = require('multer');
const router = express.Router();
const { ensureAuth, ensureAdmin } = require('../middleware/auth');
const { Users, Books, Folders, Collections, Favourites, Notifications, Media, Gallery } = require('../lib/queries');
const reading = require('../lib/reading');
const trash = require('../lib/trash');
const { greeting, firstName, storageStats, coverImageId } = require('../lib/view-helpers');
const { learnSizes } = require('../lib/media-sizes');
const { themeGradient } = require('../lib/themes');
const { statusLabel, readersTxt } = require('../lib/themes');
const storage = require('../lib/storage');
const drive = require('../lib/drive');
const Settings = require('../lib/settings');
const Authors = require('../lib/authors');
const bcrypt = require('bcryptjs');

const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

function initialsFromName(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

// Filter a list of books by the search query (title/author/series/collection).
function filt(list, q) {
  const query = (q || '').trim().toLowerCase();
  if (!query) return list;
  return list.filter((b) =>
    `${b.title} ${b.author} ${b.series || ''} ${b.collection || ''}`.toLowerCase().includes(query));
}

// Parse a SQLite datetime ('YYYY-MM-DD HH:MM:SS', UTC) into a JS Date.
function parseTs(s) {
  if (!s) return null;
  const d = new Date(String(s).replace(' ', 'T') + 'Z');
  return isNaN(d) ? null : d;
}
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const startOfWeek = (d) => { const x = startOfDay(d); const dow = (x.getDay() + 6) % 7; return addDays(x, -dow); }; // Monday

// Build empty time buckets for a range (day/week/month/year).
function buildBuckets(range) {
  const now = new Date();
  const buckets = [];
  if (range === 'week') {
    for (let i = 11; i >= 0; i--) { const s = startOfWeek(addDays(now, -i * 7)); buckets.push({ start: s, end: addDays(s, 7), label: `${s.getDate()}/${s.getMonth() + 1}`, count: 0 }); }
  } else if (range === 'month') {
    for (let i = 11; i >= 0; i--) { const s = new Date(now.getFullYear(), now.getMonth() - i, 1); buckets.push({ start: s, end: new Date(s.getFullYear(), s.getMonth() + 1, 1), label: s.toLocaleString('en-US', { month: 'short' }), count: 0 }); }
  } else if (range === 'year') {
    for (let i = 5; i >= 0; i--) { const y = now.getFullYear() - i; buckets.push({ start: new Date(y, 0, 1), end: new Date(y + 1, 0, 1), label: String(y), count: 0 }); }
  } else { // day — last 14 days
    for (let i = 13; i >= 0; i--) { const s = startOfDay(addDays(now, -i)); buckets.push({ start: s, end: addDays(s, 1), label: `${s.getDate()}/${s.getMonth() + 1}`, count: 0 }); }
  }
  return buckets;
}

// Count a list of timestamp strings into range buckets → [{ label, count }].
function bucketCounts(tsList, range) {
  const buckets = buildBuckets(range);
  tsList.forEach((s) => {
    const t = parseTs(s);
    if (!t) return;
    const bk = buckets.find((x) => t >= x.start && t < x.end);
    if (bk) bk.count++;
  });
  return buckets.map((b) => ({ label: b.label, count: b.count }));
}

const isTodayTs = (s) => { const t = parseTs(s); const start = startOfDay(new Date()); return !!t && t >= start && t < addDays(start, 1); };

router.use(ensureAuth);

// ── Dashboard ────────────────────────────────────────────────────────────────
router.get('/dashboard', (req, res) => {
  Books.sweepEmptyDrafts(req.user.id);
  const u = req.user;
  const q = req.query.q || '';
  const mine = Books.listByUser(u.id);
  // Dashboard's "Your library" mixes your latest stories and gallery photos in
  // one strip (like the /library page), newest first, capped at a few. The full
  // combined list lives on /library. Photos are hidden while searching.
  const shownStories = filt(mine, q);
  const myImages = q ? [] : Gallery.listForUser(u.id);
  const libraryItems = [
    ...shownStories.map((b) => ({ type: 'story', book: b, date: b.created_at || '' })),
    ...myImages.map((i) => ({ type: 'photo', img: i, date: i.created_at || '' })),
  ].sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 5);
  // Dashboard shows only the hottest published stories (most readers); the full
  // list lives on the paginated /discover page.
  const hot = filt(Books.listPublished(), q)
    .sort((a, b) => (b.views || 0) - (a.views || 0))
    .slice(0, 5);
  const continueReading = q ? [] : reading.continueReading(u);
  const subsLib = require('../lib/subscriptions');
  const subsSoon = q ? [] : subsLib.dueSoon(u.id).sort((a, b) => a.next.localeCompare(b.next));
  res.render('dashboard', {
    continueReading,
    subsSoon, subMoney: subsLib.money, subWhen: subsLib.when,
    greeting: greeting(),
    firstName: firstName(u.name),
    libCount: mine.length,
    publishedCount: mine.filter((b) => b.status === 'published').length,
    libraryItems,
    discover: hot,
  });
});

// ── Global search (header dropdown) ─────────────────────────────────────────
// One query across everything the user can reach: pages, their folders,
// stories, photos/videos, published stories by others, storytellers, and (for
// admins) user accounts. Each group is capped; the dropdown highlights matches.
const SEARCH_PAGES = [
  { title: 'Dashboard', url: '/dashboard', words: 'home overview' },
  { title: 'Your library', url: '/library', words: 'library folders gallery photos videos stories' },
  { title: 'Favourites', url: '/favourites', words: 'favourites favorites liked hearts' },
  { title: 'Discover', url: '/discover', words: 'discover explore published browse' },
  { title: 'Subscriptions', url: '/subscriptions', words: 'subscriptions payments patreon fanbox fantia renew billing money' },
  { title: 'Reports', url: '/reports', words: 'reports stats analytics' },
  { title: 'Profile', url: '/profile', words: 'profile account me' },
  { title: 'Settings', url: '/settings', words: 'settings preferences storage' },
  { title: 'New story', url: '/editor', words: 'new story write create' },
  { title: 'New novel', url: '/editor?type=novel', words: 'new novel write create' },
  { title: 'Admin overview', url: '/admin', words: 'admin overview', admin: true },
  { title: 'Admin · Users', url: '/admin/users', words: 'admin users accounts', admin: true },
];

router.get('/search.json', (req, res) => {
  const u = req.user;
  const q = String(req.query.q || '').trim().slice(0, 80);
  if (!q) return res.json({ q, groups: [] });
  const needle = q.toLowerCase();
  const has = (...parts) => parts.some((p) => p && String(p).toLowerCase().includes(needle));
  const LIMIT = 6;
  const groups = [];
  const add = (key, label, all, map) => {
    if (!all.length) return;
    groups.push({ key, label, total: all.length, items: all.slice(0, LIMIT).map(map) });
  };
  const isAdmin = u.role === 'admin';

  add('pages', 'Pages', SEARCH_PAGES.filter((p) => (!p.admin || isAdmin) && has(p.title, p.words)),
    (p) => ({ title: p.title, url: p.url }));

  const folders = Folders.listForUser(u.id);
  const folderName = new Map(folders.map((f) => [f.id, f.name]));
  add('folders', 'Folders', folders.filter((f) => has(f.name)),
    (f) => ({ title: f.name, url: '/library?folder=' + f.id }));

  const cover = (b) => { const id = coverImageId(b); return id ? '/media/' + id + '?w=640' : null; };
  const mine = Books.listByUser(u.id).filter((b) => has(b.title, b.author, b.series, b.blurb))
    .sort((a, b) => b.id - a.id);
  add('stories', 'Your stories', mine, (b) => ({
    title: b.title, sub: [b.author, folderName.get(b.folder_id)].filter(Boolean).join(' · '),
    url: '/reader/' + b.id, thumb: cover(b),
  }));

  const media = Gallery.listForUser(u.id, 'newest').filter((i) => has(i.file_name, folderName.get(i.folder_id)));
  add('media', 'Photos & videos', media, (i) => {
    const video = String(i.mime || '').startsWith('video/');
    return {
      title: i.file_name || (video ? 'Video' : 'Photo'),
      sub: [video ? 'Video' : 'Photo', folderName.get(i.folder_id)].filter(Boolean).join(' · '),
      url: '/library' + (i.folder_id ? '?folder=' + i.folder_id : ''),
      thumb: '/gallery/' + i.id + '/raw?w=640', video,
    };
  });

  const others = Books.listPublished().filter((b) => b.user_id !== u.id && has(b.title, b.author, b.series, b.blurb))
    .sort((a, b) => (b.views || 0) - (a.views || 0));
  add('discover', 'Discover', others, (b) => ({ title: b.title, sub: b.author || '', url: '/reader/' + b.id, thumb: cover(b) }));

  const allUsers = Users.listAll();
  const publishedBy = new Set(Books.listPublished().map((b) => b.user_id));
  add('authors', 'Storytellers', allUsers.filter((x) => publishedBy.has(x.id) && has(x.name, x.username)),
    (x) => ({ title: x.name || x.username, sub: x.username ? '@' + x.username : '', url: '/u/' + x.id }));

  if (isAdmin) {
    add('users', 'Users (admin)', allUsers.filter((x) => has(x.name, x.username, x.email)),
      (x) => ({ title: x.name || x.username || x.email, sub: [x.email, x.role].filter(Boolean).join(' · '), url: '/admin/users/' + x.id + '/edit' }));
  }

  res.json({ q, groups });
});

// ── Library: folders hold everything ─────────────────────────────────────────
// One page for all of a user's stories, photos and videos. A folder holds any
// mix of them; "All" shows everything. Replaces the old separate Folders and
// Gallery pages (both now redirect here).
const LIBRARY_SORTS = ['latest', 'oldest', 'favourites', 'az', 'za'];
const LIBRARY_TYPES = ['all', 'stories', 'photos', 'videos'];

router.get('/library', (req, res, next) => { Books.sweepEmptyDrafts(req.user.id); libraryPage(req, res).catch(next); });
async function libraryPage(req, res) {
  const u = req.user;
  const q = req.query.q || '';
  const books = Books.listByUser(u.id);
  const folders = Folders.listForUser(u.id);
  const allImages = Gallery.listForUser(u.id, 'newest');

  // Active folder: ?folder=<id>; legacy ?tab=<name> links resolve by name.
  let active = null;
  const fid = parseInt(req.query.folder, 10);
  if (fid) active = folders.find((f) => f.id === fid) || null;
  else if (req.query.tab != null) active = Folders.findByName(u.id, String(req.query.tab)) || null;

  // Sort mode, remembered in the session; a ?sort= in the URL updates it.
  let sort = req.query.sort;
  if (sort && LIBRARY_SORTS.includes(sort)) req.session.librarySort = sort;
  else sort = req.session.librarySort;
  if (!LIBRARY_SORTS.includes(sort)) sort = 'latest';

  // Type filter (All / Stories / Photos / Videos), remembered like the sort.
  let type = req.query.type;
  if (type && LIBRARY_TYPES.includes(type)) req.session.libraryType = type;
  else type = req.session.libraryType;
  if (!LIBRARY_TYPES.includes(type)) type = 'all';

  const stories = filt(active ? books.filter((b) => b.folder_id === active.id) : books, q);
  // Search filters stories by title/author; photos have no text, so they hide.
  const images = q ? [] : (active ? allImages.filter((i) => i.folder_id === active.id) : allImages);

  const isVid = (i) => String(i.mime || '').startsWith('video/');
  const videoTotal = images.filter(isVid).length;
  const shownStories = (type === 'all' || type === 'stories') ? stories : [];
  const shownImages = type === 'all' ? images
    : type === 'photos' ? images.filter((i) => !isVid(i))
    : type === 'videos' ? images.filter(isVid) : [];

  const favSet = new Set(Favourites.idsForUser(u.id));
  const items = [
    ...shownStories.map((b) => ({ type: 'story', book: b, date: b.created_at || '', title: b.title || '', faved: favSet.has(b.id) })),
    ...shownImages.map((i) => ({ type: 'photo', img: i, date: i.created_at || '', title: i.file_name || '', faved: !!i.is_favourite })),
  ];
  const byDateDesc = (a, b) => String(b.date).localeCompare(String(a.date));
  const byName = (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' });
  const comparators = {
    latest: byDateDesc,
    oldest: (a, b) => byDateDesc(b, a),
    az: byName,
    za: (a, b) => byName(b, a),
    favourites: (a, b) => (Number(b.faved) - Number(a.faved)) || byDateDesc(a, b),
  };
  items.sort(comparators[sort]);

  // Paginated: a bounded page keeps the number of decoded images (and memory,
  // on the server and in mobile Safari) in check.
  // ?view=folders shows every folder (with dates) instead of the item grid.
  const view = req.query.view === 'folders' ? 'folders' : 'items';
  const perPage = 24;
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const page = Math.min(Math.max(1, parseInt(req.query.page, 10) || 1), totalPages);
  const pageItems = items.slice((page - 1) * perPage, page * perPage);
  if (view === 'items') await learnSizes(pageItems.filter((it) => it.type === 'photo').map((it) => it.img));

  // Folder cards: counts + a 3-picture cover (photos first, then story covers).
  const photoCounts = Gallery.countsByFolder(u.id);
  const storyCounts = {};
  books.forEach((b) => { if (b.folder_id) storyCounts[b.folder_id] = (storyCounts[b.folder_id] || 0) + 1; });
  // Covers only use thumbnails that ALREADY exist on disk (a cheap stat), so a
  // page full of folder cards never makes the server generate anything — a
  // burst of cover generation is what overloaded the 512 MB instance. A folder
  // with nothing ready yet shows its colour until thumbnails exist.
  const ready = (key) => !!key && storage.hasThumbs(key, 'photo', [640]);
  const coverFor = (photoRows, storyList, theme) => {
    const cells = [];
    for (const p of photoRows) {
      if (cells.length >= 3) break;
      const ok = p.is_video ? storage.hasThumbs(p.k, 'video', [640]) : ready(p.k);
      if (ok) cells.push({ src: '/gallery/' + p.id + '/raw?w=640' });
    }
    for (const b of storyList) {
      if (cells.length >= 3) break;
      const cid = coverImageId(b);
      const m = cid ? Media.findById(cid) : null;
      const ok = m && (m.kind === 'video' ? storage.hasThumbs(m.telegram_file_id, 'video', [640]) : ready(m.telegram_file_id));
      if (ok) cells.push({ src: '/media/' + cid + '?w=640' });
    }
    if (!cells.length) {
      // Nothing ready yet: make the newest item's thumbnail in the background
      // (deduped, one at a time) so the cover appears on a later visit.
      const p = photoRows[0];
      if (p) storage.queueWarm(p.k, p.is_video ? 'video' : 'photo', p.is_video ? {} : { widths: [640] });
      cells.push({ bg: themeGradient(theme || 'terra') });
    }
    return cells;
  };
  // Dates come from the folder's contents as well as the folder row: folders
  // made by the collections merge are newer than what they hold, so "created"
  // is the earliest of the folder and its oldest item, and "updated" the
  // newest story edit or upload.
  const uploadDates = Gallery.datesByFolder(u.id);
  const firstTouch = {}; const lastTouch = {};
  const touch = (fid, first, last) => {
    if (!fid) return;
    if (first && (!firstTouch[fid] || String(first) < firstTouch[fid])) firstTouch[fid] = String(first);
    if (last && (!lastTouch[fid] || String(last) > lastTouch[fid])) lastTouch[fid] = String(last);
  };
  books.forEach((b) => touch(b.folder_id, b.created_at, b.updated_at || b.created_at));
  Object.keys(uploadDates).forEach((fid) => touch(Number(fid), uploadDates[fid].first, uploadDates[fid].last));
  const newestFirst = (list) => list.slice().sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  const folderCards = folders.map((f) => ({
    id: f.id,
    name: f.name,
    stories: storyCounts[f.id] || 0,
    photos: photoCounts[f.id] || 0,
    active: !!active && active.id === f.id,
    fav: !!f.is_fav,
    created: [f.created_at, firstTouch[f.id]].filter(Boolean).sort()[0],
    updated: lastTouch[f.id] || [f.created_at, firstTouch[f.id]].filter(Boolean).sort()[0],
    cover: coverFor(Gallery.recentPhotoKeys(u.id, f.id), newestFirst(books.filter((b) => b.folder_id === f.id)).slice(0, 6), f.theme),
  }));
  const allCover = coverFor(Gallery.recentPhotoKeys(u.id, null), newestFirst(books).slice(0, 6), 'terra');

  const FOLDER_SORTS = {
    custom: () => 0, // keep listForUser's order: favourites, then drag order
    updated: (a, b) => String(b.updated || '').localeCompare(String(a.updated || '')),
    created: (a, b) => String(b.created || '').localeCompare(String(a.created || '')),
    name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }),
    items: (a, b) => (b.stories + b.photos) - (a.stories + a.photos),
  };
  const fsort = FOLDER_SORTS[req.query.fsort] ? req.query.fsort : 'custom';
  const favFirst = (a, b) => (Number(b.fav) - Number(a.fav)) || FOLDER_SORTS[fsort](a, b);
  const allFolders = view === 'folders'
    ? folderCards.filter((f) => !q || f.name.toLowerCase().includes(q.toLowerCase())).sort(favFirst)
    : [];

  res.render('library', {
    // Folder of each item, labelled on tiles in the "All" view.
    folderNames: Object.fromEntries(folders.map((f) => [f.id, f.name])),
    view,
    fsort,
    allFolders,
    folderCards,
    allCover,
    activeFolder: active ? { id: active.id, name: active.name } : null,
    // The author linked to this folder, with their link and platform's site.
    folderAuthor: active ? (() => {
      const a = Authors.listFor(req.user.id).find((x) => x.folder_id === active.id);
      if (!a) return null;
      const site = a.platform ? Authors.platformSites(req.user.id)[a.platform.toLowerCase()] || null : null;
      return { id: a.id, name: a.name, url: /^https?:\/\//i.test(a.url || '') ? a.url : '', avatar: !!a.avatar, platform: a.platform || '', site };
    })() : null,
    allCount: books.length + allImages.length,
    items: pageItems,
    storyTotal: stories.length,
    photoTotal: images.length,
    videoTotal,
    type,
    page,
    totalPages,
    query: q,
    sort,
    // Every story you own, for the "Make endings of…" chooser — the grid is
    // paginated, so the page's own cards aren't a complete list of targets.
    allStories: books.map((b) => ({ id: b.id, title: b.title })),
    folders, // folder choosers (move, import)
  });
}

// Bulk move: selected stories and/or photos into a folder (or out of any).
router.post('/library/move', (req, res) => {
  const body = req.body || {};
  const ids = (v) => (Array.isArray(v) ? v : []).map((x) => parseInt(x, 10)).filter(Boolean);
  const fid = parseInt(body.folder_id, 10) || null;
  const folder = fid ? Folders.findById(fid) : null;
  if (fid && (!folder || folder.user_id !== req.user.id)) return res.status(404).json({ error: 'Folder not found.' });
  let moved = 0;
  ids(body.stories).forEach((id) => {
    const b = Books.findById(id);
    if (b && b.user_id === req.user.id) { Books.setFolder(b.id, fid); moved += 1; }
  });
  ids(body.photos).forEach((id) => {
    const img = Gallery.findById(id);
    if (img && img.user_id === req.user.id) { Gallery.setFolder(img.id, fid); moved += 1; }
  });
  res.json({ ok: true, moved, folder_id: fid });
});

// Bulk delete: selected stories (with their endings and media) and photos.
router.post('/library/bulk-delete', (req, res) => {
  const body = req.body || {};
  const ids = (v) => (Array.isArray(v) ? v : []).map((x) => parseInt(x, 10)).filter(Boolean);
  let deleted = 0;
  ids(body.stories).forEach((id) => {
    const book = Books.findById(id);
    if (!book || book.user_id !== req.user.id || book.parent_book_id) return;
    trash.trashStory(book);
    deleted += 1;
  });
  ids(body.photos).forEach((id) => {
    const img = Gallery.findById(id);
    if (!img || img.user_id !== req.user.id) return;
    trash.trashPhoto(img);
    deleted += 1;
  });
  res.json({ ok: true, deleted });
});

// ── Discover (all published stories, paginated) ───────────────────────────────
router.get('/discover', (req, res) => {
  const q = req.query.q || '';
  const perPage = 10;
  const all = filt(Books.listPublished(), q).sort((a, b) => b.id - a.id); // newest first
  const total = all.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const page = Math.min(Math.max(1, parseInt(req.query.page, 10) || 1), totalPages);
  const books = all.slice((page - 1) * perPage, page * perPage);
  res.render('discover', { books, page, totalPages, total, query: q });
});

// ── Folders ───────────────────────────────────────────────────────────────────
// Hierarchy: Folders → Stories. (Collections feature disabled.)
// Folders now live on the Library page.
router.get('/folders', (req, res) => {
  const open = parseInt(req.query.open, 10);
  res.redirect(open ? '/library?folder=' + open : '/library');
});

// ── Favourites ─────────────────────────────────────────────────────────────────
// Favourites: laid out like the Library — folder cards (folders holding a
// favourite) above a Mosaic grid of the favourited stories and photos/videos.
router.get('/favourites', (req, res, next) => favouritesPage(req, res).catch(next));
async function favouritesPage(req, res) {
  const u = req.user;
  const q = req.query.q || '';
  const norm = (s) => (s || '').trim().toLowerCase();

  const ids = new Set(Favourites.idsForUser(u.id));
  // A favourite stays visible only while it's public or owned by the user.
  const allFavBooks = Books.listAll().filter((b) => ids.has(b.id) && (b.status === 'published' || b.user_id === u.id));
  const allFavImages = Gallery.listFavourites(u.id);

  const folders = Folders.listForUser(u.id); // favourites first, then your order
  let active = null;
  const fid = parseInt(req.query.folder, 10);
  if (fid) active = folders.find((f) => f.id === fid) || null;
  else if (req.query.tab != null) active = folders.find((f) => norm(f.name) === norm(req.query.tab)) || null;

  // Sort is shared with the Library; the type filter is remembered separately.
  let sort = req.query.sort;
  if (sort && LIBRARY_SORTS.includes(sort)) req.session.librarySort = sort;
  else sort = req.session.librarySort;
  if (!LIBRARY_SORTS.includes(sort)) sort = 'latest';
  let type = req.query.type;
  if (type && LIBRARY_TYPES.includes(type)) req.session.favouritesType = type;
  else type = req.session.favouritesType;
  if (!LIBRARY_TYPES.includes(type)) type = 'all';

  const isVid = (i) => String(i.mime || '').startsWith('video/');
  const stories = filt(active ? allFavBooks.filter((b) => b.folder_id === active.id) : allFavBooks, q);
  const images = q ? [] : (active ? allFavImages.filter((i) => i.folder_id === active.id) : allFavImages);
  const videoTotal = images.filter(isVid).length;
  const shownStories = (type === 'all' || type === 'stories') ? stories : [];
  const shownImages = type === 'all' ? images
    : type === 'photos' ? images.filter((i) => !isVid(i))
    : type === 'videos' ? images.filter(isVid) : [];

  const items = [
    ...shownStories.map((b) => ({ type: 'story', book: b, date: b.created_at || '', title: b.title || '' })),
    ...shownImages.map((i) => ({ type: 'photo', img: i, date: i.created_at || '', title: i.file_name || '' })),
  ];
  const byDateDesc = (a, b) => String(b.date).localeCompare(String(a.date));
  const byName = (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' });
  items.sort({ latest: byDateDesc, oldest: (a, b) => byDateDesc(b, a), az: byName, za: (a, b) => byName(b, a), favourites: byDateDesc }[sort]);

  const perPage = 24;
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const page = Math.min(Math.max(1, parseInt(req.query.page, 10) || 1), totalPages);
  const pageItems = items.slice((page - 1) * perPage, page * perPage);
  await learnSizes(pageItems.filter((it) => it.type === 'photo').map((it) => it.img));

  // Folder cards: only folders holding a favourite; covers from favourited
  // items whose thumbnails already exist (never generated on page view).
  const ready = (key, video) => !!key && storage.hasThumbs(key, video ? 'video' : 'photo', [640]);
  const coverFor = (imgs, books, theme) => {
    const cells = [];
    const sortedImgs = imgs.slice().sort((a, b) => Number(isVid(a)) - Number(isVid(b)) || b.id - a.id);
    for (const i of sortedImgs) {
      if (cells.length >= 3) break;
      if (ready(i.telegram_file_id, isVid(i))) cells.push({ src: '/gallery/' + i.id + '/raw?w=640' });
    }
    for (const b of books) {
      if (cells.length >= 3) break;
      const cid = coverImageId(b);
      const m = cid ? Media.findById(cid) : null;
      if (m && ready(m.telegram_file_id, m.kind === 'video')) cells.push({ src: '/media/' + cid + '?w=640' });
    }
    if (!cells.length) cells.push({ bg: themeGradient(theme || 'terra') });
    return cells;
  };
  const folderCards = folders.map((f) => {
    const fb = allFavBooks.filter((b) => b.folder_id === f.id);
    const fi = allFavImages.filter((i) => i.folder_id === f.id);
    return { id: f.id, name: f.name, fav: !!f.is_fav, stories: fb.length, photos: fi.length, fb, fi, theme: f.theme, active: !!active && active.id === f.id };
  }).filter((f) => f.stories + f.photos > 0)
    .map((f) => ({ ...f, cover: coverFor(f.fi, f.fb.slice(0, 6), f.theme), fb: undefined, fi: undefined }));
  const allCover = coverFor(allFavImages.slice(0, 12), allFavBooks.slice(0, 6), 'terra');

  res.render('favourites', {
    folderCards,
    allCover,
    allCount: allFavBooks.length + allFavImages.length,
    activeFolder: active ? { id: active.id, name: active.name } : null,
    // The author linked to this folder, with their link and platform's site.
    folderAuthor: active ? (() => {
      const a = Authors.listFor(req.user.id).find((x) => x.folder_id === active.id);
      if (!a) return null;
      const site = a.platform ? Authors.platformSites(req.user.id)[a.platform.toLowerCase()] || null : null;
      return { id: a.id, name: a.name, url: /^https?:\/\//i.test(a.url || '') ? a.url : '', avatar: !!a.avatar, platform: a.platform || '', site };
    })() : null,
    folderNames: Object.fromEntries(folders.map((f) => [f.id, f.name])),
    items: pageItems,
    storyTotal: stories.length,
    photoTotal: images.length,
    videoTotal,
    type,
    sort,
    page,
    totalPages,
    query: q,
  });
}

// ── Profile ──────────────────────────────────────────────────────────────────
router.get('/profile', (req, res) => {
  const u = req.user;
  const mine = Books.listByUser(u.id);
  const stats = {
    stories: mine.length,
    published: mine.filter((b) => b.status === 'published').length,
    folders: Folders.listForUser(u.id).length,
    readers: mine.reduce((a, b) => a + (b.views || 0), 0),
    likes: Favourites.countForUserStories(u.id),
  };
  res.render('profile', { yourBooks: mine, stats });
});

// ── Reports — today's views & likes per story ─────────────────────────────────
router.get('/reports', (req, res) => {
  const isAdmin = req.user.role === 'admin';
  const scope = isAdmin && req.query.scope === 'all' ? 'all' : 'mine';
  const range = ['day', 'week', 'month', 'year'].includes(req.query.chart) ? req.query.chart : 'day';
  const userId = scope === 'all' ? null : req.user.id;

  const viewTs = Books.viewTimestamps(userId);
  const likeTs = Favourites.likeTimestamps(userId);

  const viewsChart = bucketCounts(viewTs, range);
  const likesChart = bucketCounts(likeTs, range);
  const totalViewsToday = viewTs.filter(isTodayTs).length;
  const totalLikesToday = likeTs.filter(isTodayTs).length;

  res.render('reports', { isAdmin, scope, range, viewsChart, likesChart, totalViewsToday, totalLikesToday });
});

// ── Public author profile ───────────────────────────────────────────────────
// A read-only view of any storyteller, reachable from a story byline. Shows
// only their published stories and public stats — never email or phone.
router.get('/u/:id', (req, res) => {
  const author = Users.findById(parseInt(req.params.id, 10));
  if (!author) return res.redirect('/dashboard');

  const published = Books.listByUser(author.id).filter((b) => b.status === 'published');
  const stats = {
    published: published.length,
    readers: published.reduce((a, b) => a + (b.views || 0), 0),
    likes: published.reduce((a, b) => a + (b.likes || 0), 0),
  };
  res.render('author', { author, books: published, stats, isSelf: !!(req.user && req.user.id === author.id) });
});

// ── Notifications ────────────────────────────────────────────────────────────
router.post('/notifications/read', (req, res) => {
  Notifications.markAllRead(req.user.id);
  res.redirect(req.get('Referer') || '/dashboard');
});

// Edit profile form.
router.get('/profile/edit', (req, res) => {
  res.render('profile-edit', {});
});

// Save profile — name, email, phone, date of birth, bio, and an optional avatar.
router.post('/profile', avatarUpload.single('avatar'), async (req, res, next) => {
  const name = (req.body.name || '').trim() || req.user.name;
  const phone = (req.body.phone || '').trim() || null;
  const dob = (req.body.dob || '').trim() || null;
  const bio = (req.body.bio || '').trim() || null;

  try {
    // Email is fixed after sign-up — not updated here (admins change it via Users → Edit).
    Users.updateProfile(req.user.id, { name, phone, dob, bio, initials: initialsFromName(name) });

    if (req.file) {
      if (!(req.file.mimetype || '').startsWith('image/')) {
        req.flash('error', 'Profile image must be an image file.');
        return res.redirect('/profile/edit');
      }
      const tg = await storage.uploadBuffer(req.file.buffer, req.file.originalname, req.file.mimetype, { asDocument: true });
      Users.setAvatar(req.user.id, tg.file_id, tg.mime);
    }
    req.flash('info', 'Profile updated.');
    res.redirect('/profile');
  } catch (err) {
    next(err);
  }
});

// Change (or first-time set) the account password.
router.post('/profile/password', (req, res) => {
  const current = req.body.current_password || '';
  const next = req.body.new_password || '';
  const confirm = req.body.confirm_password || '';
  const hasPassword = !!req.user.password_hash;

  const fail = (msg) => { req.flash('error', msg); return res.redirect('/profile/edit'); };

  if (hasPassword && !bcrypt.compareSync(current, req.user.password_hash)) return fail('Current password is incorrect.');
  if (next.length < 8) return fail('New password must be at least 8 characters.');
  if (next !== confirm) return fail('New passwords do not match.');

  Users.setPassword(req.user.id, bcrypt.hashSync(next, 10));
  req.flash('info', hasPassword ? 'Password updated.' : 'Password set.');
  res.redirect('/profile/edit');
});

// Stream a user's profile image from Telegram.
router.get('/users/:id/avatar', async (req, res) => {
  const user = Users.findById(parseInt(req.params.id, 10));
  if (!user || !user.avatar_file_id) return res.status(404).send('No avatar');
  try {
    await storage.streamTo(user.avatar_file_id, res, { mime: user.avatar_mime, inline: true });
  } catch (err) {
    if (!res.headersSent) res.status(502).send('Could not load avatar.');
  }
});

// ── Admin ──────────────────────────────────────────────────────────────────────
router.get('/admin', ensureAdmin, (req, res) => {
  const q = req.query.q || '';
  const books = Books.listAll();
  const folders = Folders.listForUser(req.user.id);
  const folderName = (id) => (folders.find((f) => f.id === id) || {}).name;

  const adminStats = [
    { label: 'Total stories', value: String(books.length) },
    { label: 'Published', value: String(books.filter((b) => b.status === 'published').length) },
    { label: 'Private', value: String(books.filter((b) => b.status !== 'published').length) },
    { label: 'Total readers', value: books.reduce((a, b) => a + (b.views || 0), 0).toLocaleString('en-US') },
  ];

  adminStats.push({ label: 'Users', value: String(Users.listAll().length) });

  // Paginated stories table (10 per page), newest first.
  const filtered = filt(books, q).map((b) => ({ ...b, folderName: folderName(b.folder_id) })).sort((a, b) => b.id - a.id);
  const perPage = 10;
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const page = Math.min(Math.max(1, parseInt(req.query.page, 10) || 1), totalPages);
  const adminRows = filtered.slice((page - 1) * perPage, page * perPage);

  // Publish chart (daily / weekly / monthly / yearly).
  const chartRange = ['day', 'week', 'month', 'year'].includes(req.query.chart) ? req.query.chart : 'day';
  const publishedBooks = books.filter((b) => b.status === 'published' && b.published_at);
  const chart = bucketCounts(publishedBooks.map((b) => b.published_at), chartRange);
  const todayKey = new Date();
  const publishedToday = publishedBooks.filter((b) => {
    const t = parseTs(b.published_at);
    return t && t >= startOfDay(todayKey) && t < addDays(startOfDay(todayKey), 1);
  }).length;

  res.render('admin', {
    adminStats, adminRows, storage: storageStats(), page, totalPages, total, query: q,
    chart, chartRange, publishedToday,
  });
});

// Admin: change a story's visibility (published / private) for any user.
router.post('/admin/stories/:id/status', ensureAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const status = ['published', 'private'].includes(req.body.status) ? req.body.status : null;
  const book = Books.findById(id);
  if (book && status) Books.setStatus(id, status);
  res.redirect(req.get('Referer') || '/admin');
});

// Admin: delete any user's story (bypasses the owner-only check on /stories/:id/delete).
router.post('/admin/stories/:id/delete', ensureAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const book = Books.findById(id);
  if (book && !book.parent_book_id) trash.trashStory(book); // the owner can restore it
  res.redirect(req.get('Referer') || '/admin');
});

// Admin: users management — paginated (10 per page), searchable.
router.get('/admin/users', ensureAdmin, (req, res) => {
  const q = (req.query.q || '').trim();
  const books = Books.listAll();
  let all = Users.listAll();
  if (q) {
    const ql = q.toLowerCase();
    all = all.filter((u) => `${u.name} ${u.username || ''} ${u.email || ''} ${u.phone || ''}`.toLowerCase().includes(ql));
  }
  const perPage = 10;
  const total = all.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const page = Math.min(Math.max(1, parseInt(req.query.page, 10) || 1), totalPages);
  const users = all.slice((page - 1) * perPage, page * perPage).map((u) => ({
    ...u,
    storyCount: books.filter((b) => b.user_id === u.id).length,
    isSelf: u.id === req.user.id,
  }));
  res.render('admin-users', { users, page, totalPages, total, query: q });
});

// Admin: new-user form.
router.get('/admin/users/new', ensureAdmin, (req, res) => {
  res.render('admin-user-new', { form: {} });
});

// Admin: create a user (local account with email + password).
router.post('/admin/users', ensureAdmin, (req, res) => {
  const name = (req.body.name || '').trim();
  const username = (req.body.username || '').trim();
  const email = (req.body.email || '').trim().toLowerCase();
  const password = req.body.password || '';
  const phone = (req.body.phone || '').trim() || null;
  const dob = (req.body.dob || '').trim() || null;
  const bio = (req.body.bio || '').trim() || null;
  const role = req.body.role === 'admin' ? 'admin' : 'storyteller';

  const fail = (msg) => {
    req.flash('error', msg);
    return res.render('admin-user-new', { form: { name, username, email, phone, dob, bio, role } });
  };

  if (!name) return fail('Please enter a name.');
  if (username && !/^[A-Za-z0-9_.-]{3,32}$/.test(username)) return fail('Username must be 3–32 characters (letters, numbers, . _ -).');
  if (username && Users.findByUsername(username)) return fail('That username is already taken.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail('Please enter a valid email address.');
  if (Users.findByEmail(email)) return fail('That email is already registered.');
  if (password.length < 8) return fail('Password must be at least 8 characters.');

  const user = Users.create({
    name,
    username: username || null,
    handle: username || null,
    email,
    password_hash: bcrypt.hashSync(password, 10),
    initials: initialsFromName(name),
    bio,
    role,
  });
  if (phone || dob) Users.updateProfile(user.id, { phone, dob });
  req.flash('info', `Created ${name}.`);
  res.redirect('/admin/users');
});

// Admin: edit a user's full profile.
router.get('/admin/users/:id/edit', ensureAdmin, (req, res) => {
  const u = Users.findById(parseInt(req.params.id, 10));
  if (!u) { req.flash('error', 'User not found.'); return res.redirect('/admin/users'); }
  res.render('admin-user-edit', { u, isSelf: u.id === req.user.id });
});

router.post('/admin/users/:id', ensureAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const target = Users.findById(id);
  if (!target) { req.flash('error', 'User not found.'); return res.redirect('/admin/users'); }

  const name = (req.body.name || '').trim() || target.name;
  const username = (req.body.username || '').trim() || null;
  const email = (req.body.email || '').trim().toLowerCase() || null;
  const phone = (req.body.phone || '').trim() || null;
  const dob = (req.body.dob || '').trim() || null;
  const bio = (req.body.bio || '').trim() || null;
  const newPassword = req.body.new_password || '';
  // Can't change your own role here (avoids locking yourself out of admin).
  const role = id === req.user.id ? target.role : (req.body.role === 'admin' ? 'admin' : 'storyteller');

  const fail = (msg) => { req.flash('error', msg); return res.redirect('/admin/users/' + id + '/edit'); };

  if (username && !/^[A-Za-z0-9_.-]{3,32}$/.test(username)) return fail('Username must be 3–32 characters (letters, numbers, . _ -).');
  if (username) { const c = Users.findByUsername(username); if (c && c.id !== id) return fail('That username is taken.'); }
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail('Please enter a valid email address.');
  if (email) { const c = Users.findByEmail(email); if (c && c.id !== id) return fail('That email is already in use.'); }
  if (newPassword && newPassword.length < 8) return fail('New password must be at least 8 characters.');

  Users.adminUpdate(id, { name, username, handle: username || target.handle, email, phone, dob, bio, role, initials: initialsFromName(name) });
  if (newPassword) Users.setPassword(id, bcrypt.hashSync(newPassword, 10));
  req.flash('info', `Updated ${name}.`);
  res.redirect('/admin/users');
});

// Admin: promote / demote a user's role.
router.post('/admin/users/:id/role', ensureAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (id === req.user.id) {
    req.flash('error', 'You can’t change your own role.');
    return res.redirect(req.get('Referer') || '/admin/users');
  }
  const target = Users.findById(id);
  if (!target) {
    req.flash('error', 'User not found.');
    return res.redirect('/admin/users');
  }
  const role = req.body.role === 'admin' ? 'admin' : 'storyteller';
  Users.setRole(id, role);
  req.flash('info', `${target.name} is now ${role === 'admin' ? 'an admin' : 'a storyteller'}.`);
  res.redirect(req.get('Referer') || '/admin/users');
});

// Admin: delete a user (and their stories/media).
router.post('/admin/users/:id/delete', ensureAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (id === req.user.id) {
    req.flash('error', 'You can’t delete your own account here.');
    return res.redirect(req.get('Referer') || '/admin/users');
  }
  const target = Users.findById(id);
  if (!target) {
    req.flash('error', 'User not found.');
    return res.redirect('/admin/users');
  }
  // Remove this user's media files from disk before the rows cascade away.
  Books.listByUserIncludingEndings(id).forEach((b) => Media.listForBook(b.id).forEach((m) => storage.remove(m.telegram_file_id)));
  if (target.avatar_file_id) storage.remove(target.avatar_file_id);
  Users.remove(id);
  req.flash('info', `Deleted ${target.name} and their stories.`);
  res.redirect('/admin/users');
});

// ── Google Drive: mint a browser-direct resumable upload session ──────────────
// Big videos upload straight from the browser to Google (the session URL is
// bound to our origin for CORS), bypassing this server's body-size and memory
// limits. The client then registers the finished file via the register-drive
// endpoints, which verify the file against the Drive API.
router.post('/drive/upload-session', async (req, res) => {
  if (!drive.isConfigured()) return res.status(400).json({ error: 'Google Drive is not connected.' });
  const size = parseInt(req.body && req.body.size, 10);
  if (!size || size <= 0) return res.status(400).json({ error: 'Missing file size.' });
  try {
    const origin = req.get('Origin') || `${req.protocol}://${req.get('host')}`;
    const url = await drive.createUploadSession({
      fileName: String((req.body.file_name || 'upload')).slice(0, 200),
      mime: String(req.body.mime || 'application/octet-stream'),
      size,
      origin,
    });
    res.json({ url });
  } catch (err) {
    console.error('[drive session]', err.message);
    res.status(502).json({ error: err.message });
  }
});

// ── Settings ─────────────────────────────────────────────────────────────────
router.get('/settings', async (req, res) => {
  // Live-probe Google Drive for the admin status pill (skipped for regular
  // users — the Storage section is admin-only anyway).
  let driveStatus = {
    configured: drive.isConfigured(),
    connected: false,
    user: null,
    reason: null,
    mode: drive.authMode(),
    oauthAvailable: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
    token: null,
  };
  if (req.user.role === 'admin') {
    if (driveStatus.configured) {
      const check = await drive.checkConnection();
      driveStatus.connected = check.connected;
      driveStatus.user = check.user || null;
      driveStatus.reason = check.reason || null;
    }
    driveStatus.token = drive.storedToken();
  }
  res.render('settings', {
    storage: storageStats(),
    driveStatus,
    driveMinMb: Number(process.env.GDRIVE_VIDEO_MIN_MB || 15),
    fastPreviewOn: Settings.getBool('fast_preview'),
    authorLists: { characters: Authors.getList(req.user.id, 'characters') },
    authorUnlisted: { characters: Authors.unlisted(req.user.id, 'characters') },
  });
});

// Settings: fast preview on/off. Admin-only, and it only changes what admins
// see — storytellers keep the bandwidth-light default (see middleware/auth.js).
router.post('/settings/fast-preview', ensureAdmin, (req, res) => {
  const on = req.body.on === '1';
  Settings.setBool('fast_preview', on);
  req.flash('info', on
    ? 'Fast preview on — photos load ahead and open instantly for admins.'
    : 'Fast preview off — photos load as you scroll.');
  res.redirect('/settings');
});

// ── Settings: connect Google Drive (admin) ────────────────────────────────────
// Reuses the app's Google OAuth client with the narrow drive.file scope; the
// refresh token is stored in app_settings. The redirect URI
// (<APP_URL>/settings/drive/callback) must be registered on the OAuth client
// in the Google Cloud console.
function driveRedirectUri(req) {
  const base = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  return `${base}/settings/drive/callback`;
}

router.get('/settings/drive/connect', ensureAdmin, (req, res) => {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    req.flash('error', 'Google OAuth is not configured (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).');
    return res.redirect('/settings');
  }
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.searchParams.set('client_id', process.env.GOOGLE_CLIENT_ID);
  u.searchParams.set('redirect_uri', driveRedirectUri(req));
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', drive.oauthScope);
  u.searchParams.set('access_type', 'offline'); // ask for a refresh token
  u.searchParams.set('prompt', 'consent');      // re-issue one even if already granted
  res.redirect(u.toString());
});

router.get('/settings/drive/callback', ensureAdmin, async (req, res) => {
  try {
    if (req.query.error) throw new Error(req.query.error);
    if (!req.query.code) throw new Error('no authorization code returned');
    const axios = require('axios');
    const { data } = await axios.post('https://oauth2.googleapis.com/token', new URLSearchParams({
      code: req.query.code,
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: driveRedirectUri(req),
      grant_type: 'authorization_code',
    }), { timeout: 30000 });
    if (!data.refresh_token) {
      throw new Error('Google did not return a refresh token — remove the app at myaccount.google.com/permissions and connect again.');
    }
    drive.saveRefreshToken(data.refresh_token);
    req.flash('info', 'Google Drive connected — large videos will be stored there.');
  } catch (err) {
    const detail = err.response && err.response.data && (err.response.data.error_description || err.response.data.error);
    req.flash('error', 'Google Drive connect failed: ' + (detail || err.message));
  }
  res.redirect('/settings');
});

router.post('/settings/drive/disconnect', ensureAdmin, (req, res) => {
  drive.disconnect();
  req.flash('info', 'Google Drive disconnected. Already-uploaded videos stay in Drive but can no longer be played.');
  res.redirect('/settings');
});

router.post('/settings/account', (req, res) => {
  Users.updateProfile(req.user.id, { name: req.body.name || req.user.name, bio: req.user.bio });
  req.flash('info', 'Account updated.');
  res.redirect('/settings');
});

router.post('/settings/reconnect', (req, res) => {
  req.flash('info', 'Storage is local — always connected.');
  res.redirect('/settings');
});

router.post('/settings/delete-account', (req, res, next) => {
  const userId = req.user.id;
  req.logout((err) => {
    if (err) return next(err);
    Users.byId && require('../lib/queries').db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    res.redirect('/');
  });
});

module.exports = router;
