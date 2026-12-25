'use strict';

// Subscriptions you pay for: who, where, how much, how often. Works out the
// next payment from the start date and billing period, reminds you a few days
// before it (bell + email when SMTP is set up), and stops once you cancel.
// Dates are plain 'YYYY-MM-DD' strings in your own time zone.

const dns = require('dns').promises;
const fs = require('fs');
const path = require('path');
const net = require('net');
const db = require('./db');

const TZ = process.env.REMIND_TZ || 'Asia/Kuala_Lumpur';
const UNITS = ['day', 'week', 'month', 'year'];

db.exec(`
CREATE TABLE IF NOT EXISTS subscriptions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform     TEXT NOT NULL DEFAULT '',
  author       TEXT NOT NULL DEFAULT '',
  url          TEXT,
  plan         TEXT,
  amount       REAL NOT NULL DEFAULT 0,
  currency     TEXT NOT NULL DEFAULT 'USD',
  every        INTEGER NOT NULL DEFAULT 1,
  unit         TEXT NOT NULL DEFAULT 'month',  -- day | week | month | year
  start_date   TEXT NOT NULL,
  end_date     TEXT,                            -- last day you have it (no payments from then on)
  status       TEXT NOT NULL DEFAULT 'active',  -- active | cancelled
  cancelled_at TEXT,
  remind_days  INTEGER NOT NULL DEFAULT 3,
  reminded_for TEXT,                            -- the payment date we last reminded about
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_subs_user ON subscriptions(user_id, status);
-- Earlier plans of a subscription (before a resubscribe or plan change), so
-- history keeps the price you actually paid back then.
CREATE TABLE IF NOT EXISTS subscription_terms (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  sub_id     INTEGER NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  plan       TEXT,
  amount     REAL NOT NULL,
  currency   TEXT NOT NULL,
  every      INTEGER NOT NULL DEFAULT 1,
  unit       TEXT NOT NULL DEFAULT 'month',
  start_date TEXT NOT NULL,
  end_date   TEXT NOT NULL                  -- payments before this date belong to this plan
);
CREATE INDEX IF NOT EXISTS idx_subterms_sub ON subscription_terms(sub_id);
`);
{
  const cols = db.prepare('PRAGMA table_info(subscriptions)').all().map((c) => c.name);
  if (!cols.includes('avatar')) db.exec('ALTER TABLE subscriptions ADD COLUMN avatar TEXT');
  if (!cols.includes('avatar_src')) db.exec('ALTER TABLE subscriptions ADD COLUMN avatar_src TEXT');
}

// ── Dates ─────────────────────────────────────────────────────────────────────
const pad = (n) => String(n).padStart(2, '0');
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z'));
function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function addDays(s, n) {
  const d = new Date(s + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function daysBetween(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000); }

// The k-th payment date (k = 0 is the start). Months stay anchored to the
// start day — the 31st renews on the 30th in short months, then back to the 31st.
function occurrence(sub, k) {
  const every = Math.max(1, sub.every | 0);
  if (sub.unit === 'day') return addDays(sub.start_date, k * every);
  if (sub.unit === 'week') return addDays(sub.start_date, k * every * 7);
  const [y, m, d] = sub.start_date.split('-').map(Number);
  const months = (m - 1) + k * every * (sub.unit === 'year' ? 12 : 1);
  const ny = y + Math.floor(months / 12), nm = months % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${ny}-${pad(nm + 1)}-${pad(Math.min(d, last))}`;
}
function periodDays(sub) {
  const e = Math.max(1, sub.every | 0);
  return { day: e, week: 7 * e, month: 30.44 * e, year: 365.25 * e }[sub.unit] || 30.44;
}
// Smallest k ≥ minK whose date is on/after `day` (strict: after).
function firstOnOrAfter(sub, day, minK, strict) {
  let k = Math.max(minK, Math.floor(daysBetween(sub.start_date, day) / periodDays(sub)) - 2);
  for (let i = 0; i < 4000; i++, k++) {
    const o = occurrence(sub, k);
    if (strict ? o > day : o >= day) return { k, date: o };
  }
  return null;
}

// Everything the page needs about one subscription, as of `now`.
function describe(sub, now = today()) {
  const ended = !!(sub.end_date && sub.end_date < now);
  let next = null;
  if (sub.status === 'active' && !ended) {
    // Paid on the start day; after that, the next renewal on/after today.
    next = sub.start_date > now ? sub.start_date : (firstOnOrAfter(sub, now, 1, sub.start_date === now) || {}).date || null;
    if (next && sub.end_date && next >= sub.end_date) next = null;
  }
  // Payments on the current plan so far.
  const paid = termDates(sub, sub.end_date, now).length;
  const state = ended ? 'ended' : sub.status === 'cancelled' ? 'ending' : 'active';
  return {
    ...sub, state, next,
    nextIn: next ? daysBetween(now, next) : null,
    endIn: sub.end_date ? daysBetween(now, sub.end_date) : null,
    paid, spent: paid * sub.amount,
    monthly: sub.amount * (30.44 / periodDays(sub)),
  };
}

// Payment dates of one plan: from its start, up to today, before `end`.
function termDates(t, end, now = today()) {
  const out = [];
  for (let k = 0; k < 5000; k++) {
    const d = occurrence(t, k);
    if (d > now || (end && d >= end)) break;
    out.push(d);
  }
  return out;
}

// Every payment of a subscription, old plans included, oldest first.
function payments(sub, now = today()) {
  const terms = db.prepare('SELECT * FROM subscription_terms WHERE sub_id = ? ORDER BY start_date').all(sub.id);
  const rows = [];
  terms.concat([{ ...sub, current: true }]).forEach((t) => {
    termDates(t, t.end_date, now).forEach((date) => rows.push({ date, amount: t.amount, currency: t.currency, plan: t.plan, current: !!t.current }));
  });
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

// Where your access runs until if you cancel today: the end of the paid period.
function paidUntil(sub, now = today()) {
  if (sub.start_date > now) return now;
  const f = firstOnOrAfter(sub, now, 1, true);
  return f ? f.date : now;
}

// ── Storage ───────────────────────────────────────────────────────────────────
const listFor = (userId) => db.prepare('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY id').all(userId);
const find = (id, userId) => db.prepare('SELECT * FROM subscriptions WHERE id = ? AND user_id = ?').get(id, userId);

// Cleans form input. Returns { data } or { error }.
function clean(b) {
  const amount = Number(String(b.amount || '').replace(/,/g, ''));
  const currency = String(b.currency || '').trim().toUpperCase();
  const every = parseInt(b.every, 10) || 1;
  const unit = UNITS.includes(b.unit) ? b.unit : 'month';
  const url = String(b.url || '').trim();
  const platform = String(b.platform || '').trim().slice(0, 60);
  const author = String(b.author || '').trim().slice(0, 120);
  if (!platform && !author) return { error: 'Add a platform or an author.' };
  if (!(amount >= 0) || amount > 1e9) return { error: 'The amount doesn’t look right.' };
  if (!/^[A-Z]{3}$/.test(currency)) return { error: 'Currency should be a 3-letter code, like USD, JPY or CNY.' };
  if (!isDate(b.start_date)) return { error: 'Pick a start date.' };
  const end = b.end_date ? String(b.end_date) : null;
  if (end && !isDate(end)) return { error: 'The end date doesn’t look right.' };
  if (end && end < b.start_date) return { error: 'The end date is before the start date.' };
  if (url && !/^https?:\/\//i.test(url)) return { error: 'The link should start with http:// or https://' };
  return { data: {
    platform, author, url: url ? url.slice(0, 500) : null, plan: String(b.plan || '').trim().slice(0, 120) || null,
    amount: Math.round(amount * 100) / 100, currency,
    every: Math.min(Math.max(every, 1), 365), unit,
    start_date: b.start_date, end_date: end,
    remind_days: Math.min(Math.max(parseInt(b.remind_days, 10) || 0, 0), 30),
    status: b.status === 'cancelled' ? 'cancelled' : 'active',
  } };
}
function create(userId, d) {
  const cancelled = d.status === 'cancelled';
  const end = cancelled && !d.end_date ? paidUntil(d) : d.end_date;
  return db.prepare(`INSERT INTO subscriptions (user_id, platform, author, url, plan, amount, currency, every, unit, start_date, end_date, remind_days, status, cancelled_at)
    VALUES (@user_id, @platform, @author, @url, @plan, @amount, @currency, @every, @unit, @start_date, @end_date, @remind_days, @status, @cancelled_at)`)
    .run({ user_id: userId, ...d, end_date: end, status: cancelled ? 'cancelled' : 'active', cancelled_at: cancelled ? today() : null }).lastInsertRowid;
}
function update(id, userId, d) {
  const s = find(id, userId);
  if (!s) return;
  // Status from the form: cancelling keeps it until the end date (or the end
  // of the paid period); switching back to renewing simply undoes the cancel.
  let { status, end_date } = d;
  let cancelledAt = s.cancelled_at;
  if (status === 'cancelled') {
    if (!end_date) end_date = paidUntil({ ...s, ...d });
    if (s.status !== 'cancelled') cancelledAt = today();
  } else { status = 'active'; cancelledAt = null; }
  db.prepare(`UPDATE subscriptions SET platform=@platform, author=@author, url=@url, plan=@plan, amount=@amount, currency=@currency,
    every=@every, unit=@unit, start_date=@start_date, end_date=@end_date, remind_days=@remind_days, reminded_for=NULL,
    status=@status, cancelled_at=@cancelled_at
    WHERE id=@id AND user_id=@user_id`).run({ ...d, end_date, status, cancelled_at: cancelledAt, id, user_id: userId });
}
function cancel(id, userId, until) {
  const s = find(id, userId);
  if (!s) return false;
  const end = isDate(until) ? until : paidUntil(s);
  db.prepare("UPDATE subscriptions SET status='cancelled', cancelled_at=?, end_date=?, reminded_for=NULL WHERE id=?").run(today(), end, s.id);
  return true;
}
// Resubscribe or change plan from `start`: the current plan goes into history
// (ending where the new one starts, or earlier if it had already ended) and
// the new plan takes over. Same plan → just pass the same values.
function renew(id, userId, b) {
  const s = find(id, userId);
  if (!s) return { error: 'Not found.' };
  const { data, error } = clean({ ...s, ...b, platform: s.platform, author: s.author, url: s.url, remind_days: s.remind_days, end_date: '' });
  if (error) return { error };
  const start = data.start_date;
  db.transaction(() => {
    if (start > s.start_date) {
      const end = s.end_date && s.end_date < start ? s.end_date : start;
      db.prepare('INSERT INTO subscription_terms (sub_id, plan, amount, currency, every, unit, start_date, end_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(s.id, s.plan, s.amount, s.currency, s.every, s.unit, s.start_date, end);
    } else {
      // Starting on/before the current plan began: it replaces it outright,
      // along with any older plans that would overlap.
      db.prepare('DELETE FROM subscription_terms WHERE sub_id = ? AND start_date >= ?').run(s.id, start);
    }
    db.prepare(`UPDATE subscriptions SET plan=?, amount=?, currency=?, every=?, unit=?, start_date=?, end_date=NULL,
      status='active', cancelled_at=NULL, reminded_for=NULL WHERE id=?`)
      .run(data.plan, data.amount, data.currency, data.every, data.unit, start, s.id);
  })();
  return { ok: true };
}

function resume(id, userId, startDate) {
  const s = find(id, userId);
  if (!s) return false;
  // Coming back after it ended starts a fresh billing cycle today (or the date given).
  const restart = isDate(startDate) ? startDate : (s.end_date && s.end_date < today() ? today() : s.start_date);
  db.prepare("UPDATE subscriptions SET status='active', cancelled_at=NULL, end_date=NULL, start_date=?, reminded_for=NULL WHERE id=?").run(restart, s.id);
  return true;
}
function remove(id, userId) {
  const s = find(id, userId);
  if (!s) return false;
  if (s.avatar) fs.rm(avatarPath(s.avatar), { force: true }, () => {});
  return db.prepare('DELETE FROM subscriptions WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}

// Payments due within each subscription's own reminder window (for the badge).
function dueSoon(userId) {
  const now = today();
  return db.prepare("SELECT * FROM subscriptions WHERE user_id = ? AND status = 'active'").all(userId)
    .map((s) => describe(s, now)).filter((s) => s.next && s.nextIn <= Math.max(s.remind_days, 0));
}

// ── Money ─────────────────────────────────────────────────────────────────────
function money(amount, currency) {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: 'code' }).format(amount).replace(/ /g, ' ');
  } catch (_) { return `${currency} ${Number(amount).toFixed(2)}`; }
}
function niceDate(s, now = today()) {
  const d = new Date(s + 'T00:00:00Z');
  const opts = { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' };
  if (s.slice(0, 4) !== now.slice(0, 4)) { delete opts.weekday; opts.year = 'numeric'; }
  return new Intl.DateTimeFormat('en-GB', opts).format(d);
}
function when(n) {
  if (n == null) return '';
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  return n > 0 ? `in ${n} days` : `${-n} days ago`;
}
const title = (s) => [s.author, s.platform].filter(Boolean).join(' on ') || 'A subscription';

// ── Reminders ─────────────────────────────────────────────────────────────────
// One bell notification (and email) per upcoming payment, and one when a
// cancelled subscription is about to run out.
function remind() {
  const Notifications = require('./queries').Notifications;
  const mailer = require('./mailer');
  const now = today();
  const rows = db.prepare(`SELECT s.*, u.email, u.name AS user_name FROM subscriptions s JOIN users u ON u.id = s.user_id
                           WHERE s.status = 'active' OR (s.end_date IS NOT NULL AND s.end_date >= ?)`).all(now);
  let sent = 0;
  rows.forEach((row) => {
    const s = describe(row, now);
    let key = null, msg = null;
    if (s.state === 'active' && s.next && s.nextIn <= s.remind_days) {
      key = s.next;
      msg = `${title(s)} renews ${when(s.nextIn)} (${niceDate(s.next, now)}) — ${money(s.amount, s.currency)}`;
    } else if (s.state === 'ending' && s.endIn != null && s.endIn >= 0 && s.endIn <= Math.max(s.remind_days, 1)) {
      key = 'end:' + s.end_date;
      msg = `${title(s)} ends ${when(s.endIn)} (${niceDate(s.end_date, now)}). You cancelled it, so there’s no payment.`;
    }
    if (!key || s.reminded_for === key) return;
    db.prepare('UPDATE subscriptions SET reminded_for = ? WHERE id = ?').run(key, s.id);
    Notifications.create({ user_id: s.user_id, type: 'subscription', message: msg });
    sent++;
    // Pop-up on every phone/computer that turned notifications on.
    require('./push').send(s.user_id, {
      title: key.startsWith('end:') ? `Ending ${when(s.endIn)}: ${title(s)}` : `${money(s.amount, s.currency)} · ${title(s)} ${when(s.nextIn)}`,
      body: msg, url: '/subscriptions', tag: 'sub-' + s.id,
      icon: s.avatar ? `/subscriptions/${s.id}/avatar` : null,
    }).catch((e) => console.error('[subscriptions] push failed:', e.message));
    if (row.email && mailer.isConfigured()) {
      const link = (process.env.BASE_URL || process.env.APP_URL || '').replace(/\/$/, '');
      mailer.sendMail({
        to: row.email,
        subject: key.startsWith('end:') ? `Ending soon: ${title(s)}` : `Payment ${when(s.nextIn)}: ${title(s)} — ${money(s.amount, s.currency)}`,
        text: `${msg}\n\n${link ? link + '/subscriptions' : 'Open Subscriptions in Mémoire'} to see all of them or cancel.`,
      }).catch((e) => console.error('[subscriptions] email failed:', e.message));
    }
  });
  if (sent) console.log(`[subscriptions] sent ${sent} reminder(s)`);
}
function startReminders() {
  const run = () => { try { remind(); } catch (e) { console.error('[subscriptions] reminders failed:', e.message); } };
  setTimeout(run, 30 * 1000);
  setInterval(run, 60 * 60 * 1000);
}

// ── Link detection ────────────────────────────────────────────────────────────
// Recognises the usual creator platforms from the link alone; anything else
// falls back to the page's own title.
const NOT_NAMES = new Set(['home', 'explore', 'search', 'settings', 'posts', 'post', 'c', 'u', 'user', 'users', 'i', 'a', 'join', 'checkout',
  'membership', 'memberships', 'creator', 'creators', 'fanclubs', 'fanclub', 'space', 'channel', 'profile', 'login', 'signup', 'messages', 'notifications']);
const seg0 = (segs) => segs.find((x) => !NOT_NAMES.has(x.toLowerCase())) || null;
const sub = (host, base) => { const h = host.slice(0, -(base.length + 1)); return h && h !== 'www' ? h : null; };
const PLATFORMS = [
  { name: 'Patreon', re: /(^|\.)patreon\.com$/, cur: 'USD', who: (h, s) => { const n = s[0] === 'c' || s[0] === 'cw' ? s[1] : s[0] && !NOT_NAMES.has(s[0]) ? s[0] : null; return n && !/^u\d+$/.test(n) ? n : null; } },
  { name: 'pixivFANBOX', re: /(^|\.)fanbox\.cc$/, cur: 'JPY', who: (h, s) => sub(h, 'fanbox.cc') || (s[0] && s[0][0] === '@' ? s[0].slice(1) : null) },
  { name: 'Fantia', re: /(^|\.)fantia\.jp$/, cur: 'JPY', who: () => null },
  { name: 'Ci-en', re: /^ci-en\.(dlsite\.com|net|jp)$/, cur: 'JPY', who: () => null },
  { name: 'Afdian', re: /(^|\.)(afdian\.(com|net|tv)|ifdian\.net)$/, cur: 'CNY', who: (h, s) => (s[0] === 'a' ? s[1] : s[0] && s[0][0] === '@' ? s[0].slice(1) : null) },
  { name: 'OnlyFans', re: /(^|\.)onlyfans\.com$/, cur: 'USD', who: (h, s) => seg0(s) },
  { name: 'Fansly', re: /(^|\.)fansly\.com$/, cur: 'USD', who: (h, s) => seg0(s) },
  { name: 'SubscribeStar', re: /(^|\.)subscribestar\.(com|adult)$/, cur: 'USD', who: (h, s) => seg0(s) },
  { name: 'Ko-fi', re: /(^|\.)ko-fi\.com$/, cur: 'USD', who: (h, s) => seg0(s) },
  { name: 'Buy Me a Coffee', re: /(^|\.)buymeacoffee\.com$/, cur: 'USD', who: (h, s) => seg0(s) },
  { name: 'X', re: /(^|\.)(x|twitter)\.com$/, cur: 'USD', who: (h, s) => (seg0(s) ? '@' + seg0(s) : null) },
  { name: 'Gumroad', re: /\.gumroad\.com$/, cur: 'USD', who: (h) => sub(h, 'gumroad.com') },
  { name: 'Substack', re: /\.substack\.com$/, cur: 'USD', who: (h) => sub(h, 'substack.com') },
  { name: 'YouTube', re: /(^|\.)youtube\.com$/, cur: 'USD', who: (h, s) => (s[0] && s[0][0] === '@' ? s[0] : null) },
  { name: 'Twitch', re: /(^|\.)twitch\.tv$/, cur: 'USD', who: (h, s) => seg0(s) },
  { name: 'Discord', re: /(^|\.)discord\.(gg|com)$/, cur: 'USD', who: () => null },
  { name: 'Skeb', re: /(^|\.)skeb\.jp$/, cur: 'JPY', who: (h, s) => (s[0] && s[0][0] === '@' ? s[0].slice(1) : null) },
  { name: 'BOOTH', re: /\.booth\.pm$/, cur: 'JPY', who: (h) => sub(h, 'booth.pm') },
  { name: 'pixiv', re: /(^|\.)pixiv\.net$/, cur: 'JPY', who: () => null },
  { name: 'DLsite', re: /(^|\.)dlsite\.com$/, cur: 'JPY', who: () => null },
  { name: 'Bilibili', re: /(^|\.)bilibili\.com$/, cur: 'CNY', who: () => null },
  { name: 'Weibo', re: /(^|\.)weibo\.(com|cn)$/, cur: 'CNY', who: () => null },
  { name: 'Telegram', re: /^t\.me$/, cur: 'USD', who: (h, s) => seg0(s) },
];
function parseLink(raw) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw); } catch (_) { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m|mobile)\./, '');
  const segs = u.pathname.split('/').filter(Boolean).map((x) => { try { return decodeURIComponent(x); } catch (_) { return x; } });
  const p = PLATFORMS.find((x) => x.re.test(host));
  if (p) return { url: u.href, platform: p.name, author: p.who(host, segs) || null, currency: p.cur, known: true };
  // Any other site is taken as an app or service (ChatGPT, Netflix, OneDrive…).
  const base = net.isIP(host) ? host : host.split('.').slice(-2, -1)[0] || host;
  return { url: u.href, platform: base.charAt(0).toUpperCase() + base.slice(1), author: null, currency: null, known: false };
}

// Fetch a page's title (public hosts only, small, quick) to fill in a name.
function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:');
}
// GET a public URL (no private/local addresses, also after redirects).
async function safeFetch(href, accept, ms = 8000, extra) {
  let url = href;
  for (let hop = 0; hop < 4; hop++) {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return null;
    const addrs = await dns.lookup(u.hostname, { all: true });
    if (!addrs.length || addrs.some((a) => privateIp(a.address))) return null;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms);
    const res = await fetch(url, { redirect: 'manual', signal: ctl.signal, headers: { Accept: accept, 'Accept-Language': 'en,ja;q=0.8,zh;q=0.7', ...(extra || {}) } })
      .finally(() => clearTimeout(timer));
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { url = new URL(res.headers.get('location'), url).href; continue; }
    return { res, url };
  }
  return null;
}
async function readCapped(res, max, stopAtHead) {
  const reader = res.body.getReader();
  const chunks = []; let got = 0;
  while (got < max) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.length; chunks.push(Buffer.from(value));
    if (stopAtHead && /<\/head>/i.test(Buffer.concat(chunks).toString('utf8'))) break;
  }
  try { reader.cancel(); } catch (_) {}
  return Buffer.concat(chunks);
}
async function pageMeta(href) {
  const r = await safeFetch(href, 'text/html', 7000);
  if (!r || !r.res.ok || !/html/i.test(r.res.headers.get('content-type') || '')) return null;
  const host = new URL(r.url).hostname;
  // Patreon keeps the profile photo in the page data further down, and
  // YouTube puts its og:image tags after a very long head.
  const deep = /(patreon|youtube)\.com$/.test(host);
  const html = (await readCapped(r.res, deep ? 1500000 : 400000, !deep)).toString('utf8');
  const meta = (prop) => {
    const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']*)["']`, 'i'))
           || html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${prop}["']`, 'i'));
    return m ? decode(m[1]) : null;
  };
  const t = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  // The site's own app icon, biggest first (for services rather than creators).
  let icon = null, best = 0;
  (html.match(/<link\b[^>]*>/gi) || []).forEach((tag) => {
    const rel = (tag.match(/\brel=["']([^"']+)["']/i) || [])[1] || '';
    const href = (tag.match(/\bhref=["']([^"']+)["']/i) || [])[1];
    if (!href || !/icon/i.test(rel) || /mask-icon/i.test(rel)) return;
    const sz = parseInt(((tag.match(/\bsizes=["'](\d+)/i) || [])[1]) || (/apple-touch/i.test(rel) ? '180' : /\.svg(\?|$)/i.test(href) ? '256' : '32'), 10);
    if (sz > best) { try { icon = new URL(decode(href), r.url).href; best = sz; } catch (_) {} }
  });
  let image = null;
  const shareImage = meta('og:image') || meta('twitter:image');
  const pa = html.match(/avatar_photo_image_urls\\*"\s*:\s*\{\\*"(?:thumbnail|default|original)\\*"\s*:\s*\\*"(https:.+?)\\*"/);
  if (pa) image = pa[1].replace(/\\+u0026/gi, '&').replace(/\\+\//g, '/').replace(/\\+$/, '');
  if (!image) image = meta('og:image') || meta('twitter:image');
  if (image) { try { image = new URL(image, r.url).href; } catch (_) { image = null; } }
  // A site's own logo or placeholder isn't the creator's picture.
  if (image && /(^|[\/_.-])(logo|favicon|default|placeholder|no[-_]?image|og[-_]?default)([\/_.-]|$)/i.test(new URL(image).pathname)) image = null;
  let share = null;
  if (shareImage) { try { share = new URL(shareImage, r.url).href; } catch (_) {} }
  return { site: meta('og:site_name'), title: meta('og:title') || (t ? decode(t[1]) : null), image, icon, share };
}

// ── Creator pictures ──────────────────────────────────────────────────────────
// A small square copy kept next to the database (never hot-linked).
const AVATAR_DIR = path.join(path.dirname(path.resolve(process.env.DATABASE_PATH || './data/memoire.db')), 'sub-avatars');
const avatarPath = (file) => path.join(AVATAR_DIR, path.basename(file));
// Favicons often come as .ico, which sharp can't read: take the biggest image
// inside — a PNG as is, or a 32-bit bitmap turned into raw pixels for sharp.
function fromIco(buf) {
  if (buf.length < 6 || buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) return buf;
  const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  let best = null;
  for (let i = 0, n = buf.readUInt16LE(4); i < n && 6 + i * 16 + 16 <= buf.length; i++) {
    const e = 6 + i * 16, size = buf.readUInt32LE(e + 8), off = buf.readUInt32LE(e + 12);
    const data = buf.subarray(off, off + size);
    if (data.length !== size || size < 40) continue;
    const w = buf[e] || 256;
    if (best && w <= best.w) continue;
    if (data.subarray(0, 8).equals(PNG)) { best = { w, input: data }; continue; }
    // BITMAPINFOHEADER, 32 bits per pixel, rows bottom-up in BGRA.
    const bw = data.readInt32LE(4), bh = data.readInt32LE(8) / 2, bpp = data.readUInt16LE(14), hdr = data.readUInt32LE(0);
    if (bpp !== 32 || bw <= 0 || bh <= 0 || hdr + bw * bh * 4 > data.length) continue;
    const px = Buffer.alloc(bw * bh * 4);
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const src = hdr + ((bh - 1 - y) * bw + x) * 4, dst = (y * bw + x) * 4;
        px[dst] = data[src + 2]; px[dst + 1] = data[src + 1]; px[dst + 2] = data[src]; px[dst + 3] = data[src + 3];
      }
    }
    best = { w, input: px, raw: { width: bw, height: bh, channels: 4 } };
  }
  return best ? best : buf;
}
// Any picture → a 200 px square WebP.
async function squareWebp(buf) {
  const sharp = require('sharp');
  const ico = fromIco(buf);
  const img = Buffer.isBuffer(ico) ? sharp(ico, { failOn: 'none' }) : sharp(ico.input, ico.raw ? { raw: ico.raw } : { failOn: 'none' });
  return img.rotate().resize(200, 200, { fit: 'cover', position: 'attention' }).webp({ quality: 82 }).toBuffer();
}
// Download a picture (public hosts only) as a square WebP, or null.
async function downloadSquare(imageUrl, extra) {
  const r = await safeFetch(imageUrl, 'image/*', 10000, extra);
  if (!r || !r.res.ok || !/^image\/|octet-stream/i.test(r.res.headers.get('content-type') || '')) return null;
  return squareWebp(await readCapped(r.res, 8 * 1024 * 1024, false));
}
// The picture a link's page shows for its creator (or the site's icon).
async function pictureForLink(url) {
  return pictureFor(parseLink(url), await pageMeta(url).catch(() => null));
}
async function saveAvatar(subId, buf, src) {
  const out = await squareWebp(buf);
  fs.mkdirSync(AVATAR_DIR, { recursive: true });
  const file = `${subId}-${Date.now()}.webp`;
  fs.writeFileSync(avatarPath(file), out);
  const old = db.prepare('SELECT avatar FROM subscriptions WHERE id = ?').get(subId);
  db.prepare('UPDATE subscriptions SET avatar = ?, avatar_src = ? WHERE id = ?').run(file, src || null, subId);
  if (old && old.avatar) fs.rm(avatarPath(old.avatar), { force: true }, () => {});
  return file;
}
function clearAvatar(subId) {
  const old = db.prepare('SELECT avatar FROM subscriptions WHERE id = ?').get(subId);
  db.prepare('UPDATE subscriptions SET avatar = NULL, avatar_src = NULL WHERE id = ?').run(subId);
  if (old && old.avatar) fs.rm(avatarPath(old.avatar), { force: true }, () => {});
}
async function avatarFromImageUrl(subId, imageUrl) {
  const r = await safeFetch(imageUrl, 'image/*', 10000);
  if (!r || !r.res.ok || !/^image\/|octet-stream/i.test(r.res.headers.get('content-type') || '')) return false;
  const buf = await readCapped(r.res, 8 * 1024 * 1024, false);
  await saveAvatar(subId, buf, imageUrl);
  return true;
}
// Look the picture up from the subscription's link (in the background).
async function avatarFromPage(subId) {
  const s = db.prepare('SELECT id, url FROM subscriptions WHERE id = ?').get(subId);
  if (!s || !s.url) return false;
  let ok = false;
  try { const img = await pictureFor(parseLink(s.url), await pageMeta(s.url).catch(() => null)); ok = !!(img && await avatarFromImageUrl(subId, img)); } catch (_) { ok = false; }
  // Remember the miss so the page doesn't ask the site again for a week.
  if (!ok) db.prepare("UPDATE subscriptions SET avatar_src = ? WHERE id = ? AND avatar IS NULL").run('tried:' + today(), subId);
  return ok;
}
// Pictures for older entries: a few at a time, each tried at most once a week.
function backfillAvatars(userId) {
  const weekAgo = addDays(today(), -7);
  db.prepare("SELECT id, avatar_src FROM subscriptions WHERE user_id = ? AND avatar IS NULL AND url IS NOT NULL AND url != ''").all(userId)
    .filter((s) => !(s.avatar_src || '').startsWith('tried:') || s.avatar_src.slice(6) < weekAgo)
    .slice(0, 3)
    .forEach((s) => { avatarFromPage(s.id).catch(() => {}); });
}

function decode(s) {
  return String(s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/\s+/g, ' ').trim();
}
// "Name | Patreon", "Name｜ファンティア[Fantia]", "Name - pixivFANBOX" → "Name"
function nameFromTitle(t, platform) {
  if (!t) return null;
  let first = t.split(/\s*[|｜]\s*|\s+[-–—]\s+/)[0].trim();
  first = first.replace(/^(?:creating|is creating)\s+/i, '').replace(/\s+is creating .*/i, '').replace(/[のの]?(?:ファンクラブ|ファンティア|fanclub)$/i, '').trim();
  if (!first || (platform && first.toLowerCase() === platform.toLowerCase())) return null;
  return first.slice(0, 80);
}
// Is this a creator (a known platform with a name) or an app/service?
const isCreator = (r) => !!(r && !r.service && r.known && r.author);
// A site's icon when its page couldn't be read (many apps block robots).
async function siteIcon(href) {
  const origin = new URL(href).origin;
  for (const p of ['/apple-touch-icon.png', '/apple-touch-icon-precomposed.png', '/favicon.ico']) {
    try {
      const r = await safeFetch(origin + p, 'image/*', 5000);
      if (r && r.res.ok && /^image\/|octet-stream/i.test(r.res.headers.get('content-type') || '')) { try { r.res.body.cancel(); } catch (_) {} return origin + p; }
    } catch (_) { /* next */ }
  }
  return null;
}
// The picture to use: a creator's profile photo, or a service's app icon.
async function pictureFor(r, m) {
  if (!r) return null;
  if (!r.service && !isCreator(r) && r.known) r = { ...r, service: true };
  if (isCreator(r)) return (m && m.image) || null;
  return (m && (m.icon || m.share)) || await siteIcon(r.url);
}
async function detect(raw) {
  const r = parseLink(String(raw || '').trim());
  if (!r) return null;
  let m = null;
  try { m = await pageMeta(r.url); } catch (_) { /* page refused or timed out — keep what the link gave us */ }
  if (r.known && !r.author && m && m.title) r.author = nameFromTitle(m.title, r.platform);
  if (!isCreator(r)) {
    // A service: its name goes in the name field, e.g. "ChatGPT", "Netflix".
    const fromTitle = m && m.title ? m.title.split(/\s*[|｜:·]\s*|\s+[-–—]\s+/)[0].trim() : '';
    r.author = ((m && m.site) || (fromTitle && fromTitle.length <= 40 ? fromTitle : '') || r.platform || '').slice(0, 60) || null;
    r.platform = r.known && r.platform !== r.author ? r.platform : null;
    r.service = true;
  }
  try { r.image = await pictureFor(r, m); } catch (_) { r.image = null; }
  return r;
}

module.exports = {
  TZ, UNITS, today, describe, paidUntil, payments, listFor, find, clean, create, update, cancel, resume, renew, remove, dueSoon,
  money, niceDate, when, title, remind, startReminders, detect, parseLink, occurrence,
  saveAvatar, clearAvatar, avatarFromImageUrl, avatarFromPage, avatarPath, backfillAvatars,
  squareWebp, downloadSquare, pictureForLink, pageMeta,
};
