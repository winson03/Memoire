'use strict';

// Subscriptions: list, add/edit, cancel, resume, delete, link detection and
// the currency your totals are shown in.
const express = require('express');
const router = express.Router();
const { ensureAuth } = require('../middleware/auth');
const subs = require('../lib/subscriptions');
const fx = require('../lib/fx');
const Settings = require('../lib/settings');

router.use(ensureAuth);

const homeKey = (userId) => `sub_home_currency:${userId}`;
const homeCurrency = (userId) => Settings.get(homeKey(userId)) || 'MYR';

router.get('/', async (req, res, next) => {
  try {
    const now = subs.today();
    const all = subs.listFor(req.user.id).map((s) => subs.describe(s, now));
    const home = homeCurrency(req.user.id);
    const r = all.some((s) => s.currency !== home) ? await fx.rates() : null;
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

    // Every payment in the next 30 days (a weekly one can land several times).
    const upcoming = [];
    const horizon = 30;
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
    upcoming.sort((a, b) => a.date.localeCompare(b.date) || a.sub.id - b.sub.id);
    const next30 = sumBy(upcoming.map((u) => u.sub), (s) => s.amount);

    res.render('subscriptions', {
      now, home, active, ending, ended, upcoming, monthly, next30,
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

router.post('/', (req, res) => {
  const { data, error } = subs.clean(req.body);
  if (error) { req.flash('error', error); return res.redirect('/subscriptions'); }
  subs.create(req.user.id, data);
  subs.remind();
  req.flash('info', `Added ${subs.title(data)}.`);
  res.redirect('/subscriptions');
});

router.post('/currency', (req, res) => {
  const c = String(req.body.currency || '').trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(c)) Settings.set(homeKey(req.user.id), c);
  res.redirect('/subscriptions');
});

router.post('/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!subs.find(id, req.user.id)) return res.status(404).send('Not found');
  const { data, error } = subs.clean(req.body);
  if (error) { req.flash('error', error); return res.redirect('/subscriptions'); }
  subs.update(id, req.user.id, data);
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
