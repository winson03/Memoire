'use strict';

// Subscriptions: list, add/edit, cancel, resume, delete, link detection and
// the currency your totals are shown in.
const express = require('express');
const router = express.Router();
const { ensureAuth } = require('../middleware/auth');
const subs = require('../lib/subscriptions');
const fx = require('../lib/fx');
const Settings = require('../lib/settings');
const multer = require('multer');
const fs = require('fs');

// The add/edit form can carry a picture of the creator.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });

// After saving: an uploaded picture wins; else the one found from the link;
// else look it up from the link when it's new or changed. Lookups run in the
// background so saving stays instant.
async function applyAvatar(id, req, before) {
  const b = req.body;
  if (req.file && /^image\//.test(req.file.mimetype)) {
    try { await subs.saveAvatar(id, req.file.buffer, null); } catch (e) { req.flash('error', 'That picture couldn’t be read — try a JPG or PNG.'); }
    return;
  }
  if (b.avatar_clear === '1') { subs.clearAvatar(id); return; }
  const now = subs.find(id, req.user.id);
  const src = /^https:\/\//.test(b.avatar_src || '') ? b.avatar_src : null;
  if (src && src !== (now && now.avatar_src)) { subs.avatarFromImageUrl(id, src).catch(() => {}); return; }
  if (now && now.url && (!now.avatar || !before || before.url !== now.url)) subs.avatarFromPage(id).catch(() => {});
}

router.use(ensureAuth);

const homeKey = (userId) => `sub_home_currency:${userId}`;
const homeCurrency = (userId) => Settings.get(homeKey(userId)) || 'MYR';

router.get('/', async (req, res, next) => {
  try {
    const now = subs.today();
    subs.backfillAvatars(req.user.id);
    const all = subs.listFor(req.user.id).map((s) => subs.describe(s, now));
    const home = homeCurrency(req.user.id);
    const r = await fx.rates();
    const conv = (amt, cur) => fx.convert(amt, cur, home, r);

    const active = all.filter((s) => s.state === 'active').sort((a, b) => (a.next || '9999').localeCompare(b.next || '9999'));
    const ending = all.filter((s) => s.state === 'ending').sort((a, b) => a.end_date.localeCompare(b.end_date));
    const ended = all.filter((s) => s.state === 'ended').sort((a, b) => b.end_date.localeCompare(a.end_date));

    // Each month: renewing ones only, per currency, plus one total in your currency.
    const sumBy = (list, f) => {
      const per = {};
      list.forEach((s) => { per[s.currency] = (per[s.currency] || 0) + f(s); });
      let total = 0, ok = true;
      Object.keys(per).forEach((c) => { const v = conv(per[c], c); if (v == null) ok = false; else total += v; });
      return { per: Object.keys(per).sort().map((c) => ({ currency: c, amount: per[c] })), total: ok ? total : null };
    };
    const monthly = sumBy(active, (s) => s.monthly);

    // How far through the paid period each renewing one is (for the ring).
    const unitDays = { day: 1, week: 7, month: 30.44, year: 365.25 };
    active.forEach((s) => {
      const len = unitDays[s.unit] * s.every;
      s.pct = s.next ? Math.max(4, Math.min(100, Math.round(100 - (s.nextIn / len) * 100))) : 100;
    });

    // Every payment in the next 60 days (a weekly one can land several times),
    // plus the day each cancelled one runs out.
    const upcoming = [];
    const horizon = 60;
    active.forEach((s) => {
      if (!s.next) return;
      let k = 0, d = s.next;
      for (let i = 0; i < 60 && d; i++) {
        const left = Math.round((Date.parse(d) - Date.parse(now)) / 86400000);
        if (left > horizon || (s.end_date && d >= s.end_date)) break;
        upcoming.push({ sub: s, date: d, in: left });
        // Step to the following payment date.
        while (subs.occurrence(s, ++k) <= d && k < 5000);
        d = subs.occurrence(s, k);
      }
    });
    ending.forEach((s) => {
      const left = Math.round((Date.parse(s.end_date) - Date.parse(now)) / 86400000);
      if (left >= 0 && left <= horizon) upcoming.push({ sub: s, date: s.end_date, in: left, end: true });
    });
    upcoming.sort((a, b) => a.date.localeCompare(b.date) || a.sub.id - b.sub.id);
    const next30 = sumBy(upcoming.filter((u) => !u.end && u.in <= 30).map((u) => u.sub), (s) => s.amount);

    // History: every payment made (old plans at their old price), newest first,
    // and per author per year.
    const history = [];
    all.forEach((s) => subs.payments(s, now).forEach((p) => history.push({ ...p, sub: s })));
    history.sort((a, b) => b.date.localeCompare(a.date) || a.sub.id - b.sub.id);
    const years = [...new Set(history.map((p) => p.date.slice(0, 4)))].sort().reverse();
    const months = [];
    history.forEach((p) => {
      const key = p.date.slice(0, 7);
      let m = months[months.length - 1];
      if (!m || m.key !== key) { m = { key, year: key.slice(0, 4), label: new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(key + '-01T00:00:00Z')), items: [] }; months.push(m); }
      m.items.push(p);
    });
    months.forEach((m) => { m.sum = sumBy(m.items.map((p) => ({ currency: p.currency, amount: p.amount })), (x) => x.amount); });
    // Per author per year, plus an "all years" view.
    const byAuthor = {};
    ['all'].concat(years).forEach((y) => {
      const groups = {};
      history.filter((p) => y === 'all' || p.date.startsWith(y)).forEach((p) => {
        const who = (p.sub.author || p.sub.platform || '—');
        const key = who.toLowerCase() + '|' + (p.sub.platform || '').toLowerCase();
        const g = groups[key] || (groups[key] = { sub: p.sub, author: who, platform: p.sub.author ? p.sub.platform : '', count: 0, items: [], plans: new Set(), first: p.date, last: p.date });
        g.count++; g.items.push(p); if (p.plan) g.plans.add(p.plan);
        if (p.date < g.first) g.first = p.date; if (p.date > g.last) g.last = p.date;
      });
      const rows = Object.values(groups).map((g) => ({ ...g, plans: [...g.plans], sum: sumBy(g.items, (x) => x.amount) }));
      rows.sort((a, b) => (b.sum.total || 0) - (a.sum.total || 0) || b.count - a.count);
      byAuthor[y] = { rows, sum: sumBy(history.filter((p) => y === 'all' || p.date.startsWith(y)), (x) => x.amount) };
    });

    const thisYear = sumBy(history.filter((p) => p.date.startsWith(now.slice(0, 4))), (x) => x.amount);
    if (!years.includes(now.slice(0, 4))) years.unshift(now.slice(0, 4));

    res.render('subscriptions', {
      now, home, active, ending, ended, upcoming, monthly, next30, thisYear, months, years, byAuthor,
      rates: r && r.rates ? r.rates : null,
      ratesDate: r && r.updated ? r.updated.replace(/ \d\d:\d\d:\d\d.*$/, '') : null,
      inHome: (amt, cur) => { const v = conv(amt, cur); return v == null ? null : subs.money(v, home); },
      money: subs.money, niceDate: (d) => subs.niceDate(d, now), when: subs.when, units: subs.UNITS,
      paidUntil: (s) => subs.paidUntil(s, now),
    });
  } catch (e) { next(e); }
});

router.get('/detect', async (req, res) => {
  const r = await subs.detect(String(req.query.url || '').slice(0, 500));
  if (!r) return res.status(400).json({ error: 'That doesn’t look like a link.' });
  res.json(r);
});

router.post('/', upload.single('avatar_file'), async (req, res) => {
  const { data, error } = subs.clean(req.body);
  if (error) { req.flash('error', error); return res.redirect('/subscriptions'); }
  const id = subs.create(req.user.id, data);
  await applyAvatar(Number(id), req, null);
  subs.remind();
  req.flash('info', `Added ${subs.title(data)}.`);
  res.redirect('/subscriptions');
});

router.post('/currency', (req, res) => {
  const c = String(req.body.currency || '').trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(c)) Settings.set(homeKey(req.user.id), c);
  res.redirect('/subscriptions');
});

router.get('/:id/avatar', (req, res) => {
  const s = subs.find(parseInt(req.params.id, 10), req.user.id);
  if (!s || !s.avatar || !fs.existsSync(subs.avatarPath(s.avatar))) return res.status(404).end();
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  res.type('image/webp').sendFile(subs.avatarPath(s.avatar));
});

router.post('/:id', upload.single('avatar_file'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const before = subs.find(id, req.user.id);
  if (!before) return res.status(404).send('Not found');
  const { data, error } = subs.clean(req.body);
  if (error) { req.flash('error', error); return res.redirect('/subscriptions'); }
  subs.update(id, req.user.id, data);
  await applyAvatar(id, req, before);
  subs.remind();
  req.flash('info', 'Saved.');
  res.redirect('/subscriptions');
});

router.post('/:id/cancel', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const s = subs.find(id, req.user.id);
  if (!s || !subs.cancel(id, req.user.id, req.body.end_date)) return res.status(404).send('Not found');
  subs.remind();
  req.flash('info', `Cancelled ${subs.title(s)} — no more payment reminders.`);
  res.redirect('/subscriptions');
});

router.post('/:id/renew', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const s = subs.find(id, req.user.id);
  if (!s) return res.status(404).send('Not found');
  const r = subs.renew(id, req.user.id, req.body);
  if (r.error) { req.flash('error', r.error); return res.redirect('/subscriptions'); }
  subs.remind();
  req.flash('info', req.body.mode === 'change' ? `New plan saved for ${subs.title(s)}.` : `${subs.title(s)} is renewing again.`);
  res.redirect('/subscriptions');
});

router.post('/:id/resume', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const s = subs.find(id, req.user.id);
  if (!s || !subs.resume(id, req.user.id, req.body.start_date)) return res.status(404).send('Not found');
  subs.remind();
  req.flash('info', `${subs.title(s)} is renewing again.`);
  res.redirect('/subscriptions');
});

router.post('/:id/delete', (req, res) => {
  subs.remove(parseInt(req.params.id, 10), req.user.id);
  req.flash('info', 'Removed.');
  res.redirect('/subscriptions');
});

module.exports = router;
