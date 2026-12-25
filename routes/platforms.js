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
  res.render('platforms', {
    path: '/platforms',
    platforms: list.map((name) => ({ name, n: count[name.toLowerCase()] || 0 })),
    unlisted: Authors.unlisted(req.user.id, 'platforms'),
    none,
  });
});

module.exports = router;
