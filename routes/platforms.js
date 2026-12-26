'use strict';

// Platforms: the sites your authors are on, each with how many authors it
// has. Adding, renaming and removing save through /authors/lists/platforms.
const express = require('express');
const router = express.Router();
const { ensureAuth } = require('../middleware/auth');
const Authors = require('../lib/authors');

router.use(ensureAuth);

router.get('/', (req, res) => {
  const list = Authors.getList(req.user.id, 'platforms');
  const count = {};
  let none = 0;
  Authors.listFor(req.user.id).forEach((a) => {
    const k = (a.platform || '').trim().toLowerCase();
    if (k) count[k] = (count[k] || 0) + 1; else none++;
  });
  const sites = Authors.platformSites(req.user.id);
  const withSite = (p) => ({ ...p, site: sites[p.name.toLowerCase()] || null });
  res.render('platforms', {
    path: '/platforms',
    platforms: list.map((name) => withSite({ name, n: count[name.toLowerCase()] || 0 })),
    unlisted: Authors.unlisted(req.user.id, 'platforms').map(withSite),
    none,
  });
});

// A platform's logo, from its site's app icon (fetched once, then kept).
// Only sites of this user's own platforms are looked up.
router.get('/logo/:host', async (req, res) => {
  const host = String(req.params.host || '').toLowerCase();
  if (!Object.values(Authors.platformSites(req.user.id)).includes(host)) return res.status(404).end();
  const file = await Authors.platformLogo(host).catch(() => null);
  if (!file) return res.status(404).end();
  res.set('Cache-Control', 'private, max-age=604800');
  res.type('image/webp').sendFile(file);
});

module.exports = router;
