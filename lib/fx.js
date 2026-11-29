'use strict';

// Exchange rates for adding up subscriptions in different currencies. Daily
// reference rates from open.er-api.com (free, no key; only the base currency is
// sent). Kept in app_settings so a restart doesn't need the network.

const Settings = require('./settings');

const KEY = 'fx_rates_usd';
const MAX_AGE = 12 * 60 * 60 * 1000;
let cache = null;
let inflight = null;

function load() {
  if (cache) return cache;
  try { cache = JSON.parse(Settings.get(KEY) || 'null'); } catch (_) { cache = null; }
  return cache;
}

async function refresh() {
  if (inflight) return inflight;
  inflight = (async () => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 6000);
    try {
      const res = await fetch('https://open.er-api.com/v6/latest/USD', { signal: ctl.signal });
      const j = await res.json();
      if (j && j.result === 'success' && j.rates) {
        cache = { at: Date.now(), updated: j.time_last_update_utc || null, rates: j.rates };
        Settings.set(KEY, JSON.stringify(cache));
      }
    } catch (e) {
      console.error('[fx] rates unavailable:', e.message);
    } finally { clearTimeout(t); inflight = null; }
    return cache;
  })();
  return inflight;
}

// Rates (per 1 USD), waiting briefly for the first fetch; stale ones refresh
// in the background.
async function rates() {
  const c = load();
  if (!c) return (await refresh()) || null;
  if (Date.now() - c.at > MAX_AGE) refresh();
  return c;
}

function convert(amount, from, to, r) {
  if (from === to) return amount;
  if (!r || !r.rates || !r.rates[from] || !r.rates[to]) return null;
  return (amount / r.rates[from]) * r.rates[to];
}

module.exports = { rates, convert };
