'use strict';

// Web push: notifications that pop up on the phone or computer even when
// Mémoire isn't open (like WhatsApp Web or YouTube). Each browser that turns
// it on is stored here; reminders are sent to all of a person's devices.
//
// Keys: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY from the env if set, otherwise
// made once and kept in app_settings so nothing needs setting up.

const webpush = require('web-push');
const db = require('./db');
const Settings = require('./settings');

db.exec(`CREATE TABLE IF NOT EXISTS push_subscriptions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   TEXT NOT NULL UNIQUE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  device     TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);

let keys = null;
function vapid() {
  if (keys) return keys;
  let pub = (process.env.VAPID_PUBLIC_KEY || '').trim();
  let priv = (process.env.VAPID_PRIVATE_KEY || '').trim();
  if (!pub || !priv) {
    pub = Settings.get('vapid_public_key'); priv = Settings.get('vapid_private_key');
    if (!pub || !priv) {
      const k = webpush.generateVAPIDKeys();
      pub = k.publicKey; priv = k.privateKey;
      Settings.set('vapid_public_key', pub); Settings.set('vapid_private_key', priv);
    }
  }
  const contact = (process.env.BASE_URL || process.env.APP_URL || '').startsWith('https://')
    ? (process.env.BASE_URL || process.env.APP_URL) : 'mailto:noreply@example.com';
  webpush.setVapidDetails(contact, pub, priv);
  keys = { publicKey: pub };
  return keys;
}

function deviceName(ua = '') {
  const os = /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Device';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return br ? `${os} · ${br}` : os;
}

function save(userId, sub, ua) {
  if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return false;
  db.prepare(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, device) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, device = excluded.device`)
    .run(userId, sub.endpoint.slice(0, 1000), String(sub.keys.p256dh).slice(0, 200), String(sub.keys.auth).slice(0, 100), deviceName(ua));
  return true;
}
function remove(userId, endpoint) {
  db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(userId, String(endpoint || ''));
}
function countFor(userId) {
  return db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?').get(userId).n;
}

// payload: { title, body, url, tag }. Gone devices (404/410) are dropped.
async function send(userId, payload) {
  vapid();
  const rows = db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?').all(userId);
  let ok = 0;
  const errors = [];
  await Promise.all(rows.map(async (r) => {
    try {
      await webpush.sendNotification({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }, JSON.stringify(payload), { TTL: 60 * 60 * 24, urgency: 'high' });
      ok++;
    } catch (e) {
      errors.push({ device: r.device, status: e.statusCode || null, message: String(e.body || e.message || '').slice(0, 200) });
      if (e.statusCode === 404 || e.statusCode === 410) db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(r.id);
      else console.error('[push] send failed:', e.statusCode || '', e.message);
    }
  }));
  send.last = { devices: rows.length, sent: ok, errors };
  return ok;
}

module.exports = { vapid, save, remove, countFor, send };
