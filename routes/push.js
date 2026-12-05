'use strict';

// Turn phone/computer notifications on or off for this browser, and test them.
const express = require('express');
const router = express.Router();
const { ensureAuth } = require('../middleware/auth');
const push = require('../lib/push');

router.use(ensureAuth);

router.get('/key', (req, res) => res.json({ key: push.vapid().publicKey, devices: push.countFor(req.user.id) }));

router.post('/subscribe', (req, res) => {
  if (!push.save(req.user.id, req.body && req.body.subscription, req.get('user-agent'))) return res.status(400).json({ error: 'That browser didn’t give a usable subscription.' });
  res.json({ ok: true, devices: push.countFor(req.user.id) });
});

router.post('/unsubscribe', (req, res) => {
  push.remove(req.user.id, req.body && req.body.endpoint);
  res.json({ ok: true, devices: push.countFor(req.user.id) });
});

router.post('/test', async (req, res) => {
  const n = await push.send(req.user.id, { title: 'Mémoire · check 2 of 2', body: 'Sent through the server — reminders will arrive like this, even when Mémoire is closed.', url: '/subscriptions', tag: 'test' });
  res.json({ ok: n > 0, ...push.send.last });
});

module.exports = router;
