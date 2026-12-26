'use strict';

// ── Theme gradients (mirror of lib/themes.js) for live cover preview ─────────
const THEMES = {
  terra: 'linear-gradient(140deg,#C2683E 0%,#8A3E22 100%)',
  sepia: 'linear-gradient(140deg,#9A6A3C 0%,#5A3414 100%)',
  olive: 'linear-gradient(140deg,#8A9A4E 0%,#4A5A22 100%)',
  blue:  'linear-gradient(140deg,#6E8794 0%,#3C5360 100%)',
  plum:  'linear-gradient(140deg,#A06A86 0%,#5A3450 100%)',
  ochre: 'linear-gradient(140deg,#D69A3A 0%,#9A6A14 100%)',
  slate: 'linear-gradient(140deg,#E0A054 0%,#B0762E 100%)',
  rose:  'linear-gradient(140deg,#D0787A 0%,#9A4448 100%)',
};

// ── Dialog overlay ──────────────────────────────────────────────────────────
function openDialog({ title, body, label, value, confirmLabel, danger, onConfirm, onCancel }) {
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop';
  const isInput = typeof label === 'string';
  backdrop.innerHTML = `
    <div class="dialog-card" role="dialog" aria-modal="true">
      <h3>${escapeHtml(title || '')}</h3>
      ${body ? `<p>${escapeHtml(body)}</p>` : ''}
      ${isInput ? `<label class="field-label">${escapeHtml(label)}</label>
        <input class="input" type="text" placeholder="Name…" value="${escapeAttr(value || '')}">` : ''}
      <div class="dialog-actions">
        <button type="button" class="dialog-cancel">Cancel</button>
        <button type="button" class="dialog-confirm ${danger ? 'danger' : 'accent'}">${escapeHtml(confirmLabel || 'Confirm')}</button>
      </div>
    </div>`;
  document.body.appendChild(backdrop);

  const card = backdrop.querySelector('.dialog-card');
  const input = backdrop.querySelector('input');
  if (input) setTimeout(() => input.focus(), 30);

  function close(confirmed) {
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
    if (!confirmed && onCancel) onCancel(input ? input.value : undefined);
  }
  function confirm() {
    const val = input ? input.value.trim() : true;
    if (input && !val) { input.focus(); return; }
    close(true);
    onConfirm(val);
  }
  function onKey(e) {
    if (e.key === 'Escape') close();
    if (e.key === 'Enter' && input) confirm();
  }

  backdrop.addEventListener('click', () => close());
  card.addEventListener('click', (e) => e.stopPropagation());
  backdrop.querySelector('.dialog-cancel').addEventListener('click', () => close());
  backdrop.querySelector('.dialog-confirm').addEventListener('click', confirm);
  document.addEventListener('keydown', onKey);
}

function postForm(action, fields) {
  const form = document.createElement('form');
  form.method = 'post';
  form.action = action;
  Object.entries(fields || {}).forEach(([k, v]) => {
    const i = document.createElement('input');
    i.type = 'hidden'; i.name = k; i.value = v;
    form.appendChild(i);
  });
  document.body.appendChild(form);
  showPageLoader();
  form.submit();
}

// ── Toast (reuses the .flash styling) ───────────────────────────────────────
// Returns a handle so a long action can update its message then dismiss it.
// timeout = 0 keeps it up until the caller calls done()/dismiss().
// POST JSON and read a JSON answer. While Render restarts the app (a deploy)
// it answers with its own HTML error page for a short while: wait and try
// again a few times instead of failing on "Unexpected token '<'". A signed-out
// session or any other non-JSON answer gives a plain message.
function postJSON(url, body, tries) {
  tries = tries == null ? 4 : tries;
  return fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body || {}) })
    .then(function (r) {
      var type = r.headers.get('content-type') || '';
      if (/json/.test(type)) return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'Something went wrong'); return d; });
      if ([502, 503, 504].indexOf(r.status) >= 0 && tries > 0) {
        return new Promise(function (ok) { setTimeout(ok, 4000); }).then(function () { return postJSON(url, body, tries - 1); });
      }
      if (r.redirected && /\/login/.test(r.url)) throw new Error('You’ve been signed out — reload the page and sign in again.');
      throw new Error([502, 503, 504].indexOf(r.status) >= 0 ? 'Mémoire is updating — try again in a minute.' : 'Something went wrong (' + r.status + '). Reload and try again.');
    }, function () {
      if (tries > 0) return new Promise(function (ok) { setTimeout(ok, 4000); }).then(function () { return postJSON(url, body, tries - 1); });
      throw new Error('Can’t reach Mémoire — check your connection and try again.');
    });
}

function showToast(message, type = 'info', timeout = 3200) {
  const el = document.createElement('div');
  el.className = 'flash ' + type;
  el.setAttribute('role', 'status');
  el.textContent = message;
  el.style.top = (18 + document.querySelectorAll('.flash').length * 56) + 'px';
  document.body.appendChild(el);
  const remove = () => {
    el.style.transition = 'opacity .4s ease, transform .4s ease';
    el.style.opacity = '0';
    el.style.transform = 'translateX(-50%) translateY(-8px)';
    setTimeout(() => el.remove(), 420);
  };
  let timer = timeout ? setTimeout(remove, timeout) : null;
  return {
    update(msg, newType) { el.textContent = msg; if (newType) el.className = 'flash ' + newType; },
    done(msg, newType, after = 2600) { if (timer) clearTimeout(timer); this.update(msg, newType); timer = setTimeout(remove, after); },
    dismiss: remove,
  };
}

// Fetch a file and save it under its server-provided filename, resolving only
// once the whole file has arrived — so callers can show a "complete" toast (and
// a live % while it streams, when the server sends Content-Length).
async function saveDownload(url, opts, onProgress) {
  const res = await fetch(url, opts);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const cd = res.headers.get('Content-Disposition') || '';
  const m = /filename\*?=(?:UTF-8'')?["']?([^"';]+)/i.exec(cd);
  let name = 'download';
  if (m) { try { name = decodeURIComponent(m[1]); } catch (_) { name = m[1]; } }
  const total = Number(res.headers.get('Content-Length')) || 0;
  let blob;
  if (onProgress && total && res.body && res.body.getReader) {
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      onProgress(received / total);
    }
    blob = new Blob(chunks);
  } else {
    blob = await res.blob();
  }
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 10000);
}

// ── Full-page loading overlay (initial load + between-page navigation) ──────
function showPageLoader() {
  const el = document.getElementById('pageLoader');
  if (el) el.classList.remove('hidden');
}
function hidePageLoader() {
  const el = document.getElementById('pageLoader');
  if (el) el.classList.add('hidden');
}
window.addEventListener('load', hidePageLoader);
setTimeout(hidePageLoader, 4000); // safety net if 'load' never fires
window.addEventListener('pageshow', (e) => { if (e.persisted) hidePageLoader(); }); // restored from bfcache

// Any normal same-origin link click or form submit navigates away from this
// page, so bring the loader back for the (server-rendered) page in transit.
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest('a[href]');
  if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
  const url = new URL(a.href, window.location.href);
  if (url.origin !== window.location.origin) return;
  const samePage = url.pathname === window.location.pathname && url.search === window.location.search;
  if (samePage && url.hash) return; // in-page anchor jump, not a navigation
  showPageLoader();
});
document.addEventListener('submit', (e) => { if (!e.defaultPrevented) showPageLoader(); });

function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// Long pick lists (folders, collections, stories): add a search box above the
// options. Typing filters by name; Enter picks the first match. Options with
// an empty id ("No folder" etc.) always stay visible.
function addChooserSearch(backdrop, placeholder) {
  const list = backdrop.querySelector('.chooser');
  if (!list) return;
  const opts = Array.from(list.querySelectorAll('.chooser-opt'));
  if (opts.length < 7) return;
  const wrap = document.createElement('label');
  wrap.className = 'chooser-search';
  wrap.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M16 16l4 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><input type="search" autocomplete="off" spellcheck="false">';
  const input = wrap.querySelector('input');
  input.placeholder = placeholder || 'Search';
  input.setAttribute('aria-label', placeholder || 'Search');
  const none = document.createElement('p');
  none.className = 'chooser-none';
  none.hidden = true;
  list.parentNode.insertBefore(wrap, list);
  list.appendChild(none);
  const norm = (t) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  input.addEventListener('input', () => {
    const q = norm(input.value);
    let shown = 0;
    opts.forEach((o) => {
      const keep = !q || o.dataset.id === '' || norm(o.textContent).includes(q);
      o.hidden = !keep;
      if (keep && o.dataset.id !== '') shown += 1;
    });
    none.hidden = !q || shown > 0;
    none.textContent = 'Nothing matches “' + input.value.trim() + '”';
    list.scrollTop = 0;
  });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const first = opts.find((o) => !o.hidden && (o.dataset.id !== '' || !input.value.trim()));
    if (first) first.click();
  });
  // Focus on computers only, so phones don't throw the keyboard up at once.
  if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) setTimeout(() => input.focus(), 30);
}
function escapeAttr(s) { return escapeHtml(s); }

// ── Fast preview (admin-only switch on /settings) ────────────────────────────
// Off (the default, and everything a storyteller ever sees): tiles load as they
// near the viewport and the lightbox fetches the full-res original on click.
// On: the load-ahead window widens, small grids skip windowing altogether, the
// lightbox paints the tile's thumbnail on the click frame while the original
// downloads behind it, and neighbouring originals are prefetched so arrowing
// through a gallery never stalls.
const FAST_PREVIEW = document.body.dataset.fastPreview === '1';
// Even with fast preview on, a big set keeps its window: Safari holds every
// decoded bitmap, so mounting 500 photos at once crashes the tab (see the note
// on windowImages below). Below this many tiles the memory cost is safe.
const FAST_MOUNT_ALL_MAX = 150;

// ── Lightbox (full-size image viewer) ────────────────────────────────────────
// The URL of a screen-sized version of a photo (the server makes it once and
// keeps it on disk). Two sizes only, so the server caches few variants: 1600
// px for phones and ordinary screens, 2000 px for large/retina ones.
function lightboxSrc(src) {
  if (!src || /^(blob|data):/.test(src)) return src;
  const long = Math.max(window.innerWidth, window.innerHeight) * (window.devicePixelRatio || 1);
  const w = long > 1600 ? 2000 : 1600;
  const base = src.replace(/([?&])w=\d+&?/, '$1').replace(/[?&]$/, '');
  return base + (base.includes('?') ? '&' : '?') + 'w=' + w;
}

// Full-screen image viewer. `items` is an array of { src, caption }; the
// viewer opens at `index` and can slide between images (buttons, arrow keys,
// swipe). `opts` (optional, used by the reading page): toolbarHtml (extra
// buttons in a top bar), progress (show a thin progress line), onShow(i, item)
// after each image shows, and onEnd() — called when stepping forward past the
// last image; return true to take over instead of wrapping to the first.
// Returns a small handle: { el, go, close, index }.
function openLightbox(items, index, onClose, opts) {
  opts = opts || {};
  if (!Array.isArray(items)) items = [{ src: items, caption: arguments[1] || '' }]; // legacy single-arg
  let i = Math.max(0, Math.min(index || 0, items.length - 1));
  const multi = items.length > 1;

  const bd = document.createElement('div');
  bd.className = 'lightbox-backdrop';
  bd.innerHTML = `
    <button class="lightbox-close" aria-label="Close">×</button>
    <button class="lightbox-nav prev" aria-label="Previous image" ${multi ? '' : 'hidden'}>‹</button>
    <div class="lightbox-media"></div>
    <button class="lightbox-nav next" aria-label="Next image" ${multi ? '' : 'hidden'}>›</button>
    <div class="lightbox-cap"></div>
    <div class="lightbox-count" ${multi ? '' : 'hidden'}></div>
    ${opts.toolbarHtml ? `<div class="lightbox-tools">${opts.toolbarHtml}</div>` : ''}
    ${opts.progress ? '<div class="lightbox-progress"><i></i></div>' : ''}`;
  document.body.appendChild(bd);
  document.body.style.overflow = 'hidden';

  const mediaEl = bd.querySelector('.lightbox-media');
  const capEl = bd.querySelector('.lightbox-cap');
  const countEl = bd.querySelector('.lightbox-count');

  // Warm the screen-sized versions on either side so arrowing through the
  // gallery doesn't wait on a download it could have started already.
  function prefetchNeighbours() {
    if (!multi) return;
    (FAST_PREVIEW ? [-2, -1, 1, 2] : [-1, 1]).forEach((d) => {
      const it = items[(i + d + items.length) % items.length];
      if (it && it.kind !== 'video') new Image().src = lightboxSrc(it.src);
    });
  }

  function render() {
    const it = items[i];
    resetZoom();
    if (it.kind === 'video') {
      mediaEl.innerHTML = `<video src="${it.src}" controls autoplay></video>`;
    } else {
      // Show a screen-sized version, not the multi-MB original (that only
      // loads when you zoom in). The grid thumbnail is usually already
      // decoded in this tab, so paint it on the click frame and swap the
      // sharper version in when it lands (same element — no flash of nothing).
      const disp = lightboxSrc(it.src);
      const first = it.thumb && it.thumb !== disp && !/^blob:/.test(it.thumb) ? it.thumb : disp;
      mediaEl.innerHTML = `<img src="${first}" alt="">`;
      const shown = mediaEl.querySelector('img');
      shown.dataset.original = it.src;
      if (first !== disp) {
        const sharp = new Image();
        // Ignore a load that arrives after the viewer moved on, or after the
        // original already took over for zooming.
        sharp.onload = () => { if (shown.isConnected && !shown.dataset.upgraded) shown.src = disp; };
        sharp.src = disp;
      }
    }
    capEl.textContent = it.caption || '';
    capEl.style.display = it.caption ? '' : 'none';
    if (multi) countEl.textContent = `${i + 1} / ${items.length}`;
    const pbar = bd.querySelector('.lightbox-progress i');
    if (pbar) pbar.style.width = `${((i + 1) / items.length) * 100}%`;
    prefetchNeighbours();
    if (typeof opts.onShow === 'function') opts.onShow(i, it);
  }
  function go(d) {
    if (d > 0 && i === items.length - 1 && typeof opts.onEnd === 'function' && opts.onEnd()) return;
    i = (i + d + items.length) % items.length;
    render();
  }

  // ── Zoom & pan ─────────────────────────────────────────────────────────────
  // Wheel or pinch to zoom, drag to pan, double-click / double-tap to toggle.
  // Images only — a video keeps its own controls. Zoom always resets when the
  // viewer moves to another image.
  const MAX_SCALE = 6;
  const TAP_SCALE = 2.5;
  let scale = 1, tx = 0, ty = 0, panned = false;

  function zoomEl() { const el = mediaEl.firstElementChild; return el && el.tagName === 'IMG' ? el : null; }

  function applyZoom(animate) {
    const el = zoomEl();
    if (!el) return;
    // The entry animation is fill-mode `both`, so it keeps owning `transform`
    // long after it finishes — drop it the moment we take the property over.
    el.style.animation = 'none';
    el.style.transition = animate ? 'transform .18s ease' : 'none';
    el.style.transform = scale === 1 ? '' : `translate(${tx}px, ${ty}px) scale(${scale})`;
    bd.classList.toggle('zoomed', scale > 1);
  }

  // Keep the image from being dragged off into the void: it may only pan by as
  // much as it actually overflows the viewport.
  function clampPan() {
    const el = zoomEl();
    if (!el) return;
    const maxX = Math.max(0, (el.offsetWidth * scale - window.innerWidth) / 2);
    const maxY = Math.max(0, (el.offsetHeight * scale - window.innerHeight) / 2);
    tx = Math.min(maxX, Math.max(-maxX, tx));
    ty = Math.min(maxY, Math.max(-maxY, ty));
  }

  // Zoom to `next`, keeping whatever sits under (cx, cy) pinned under it. The
  // image is centred in the viewport, so its centre is (w/2 + tx, h/2 + ty).
  function zoomTo(next, cx, cy, animate) {
    if (!zoomEl()) return;
    next = Math.min(MAX_SCALE, Math.max(1, next));
    const k = next / scale;
    tx = cx - (cx - (window.innerWidth / 2 + tx)) * k - window.innerWidth / 2;
    ty = cy - (cy - (window.innerHeight / 2 + ty)) * k - window.innerHeight / 2;
    scale = next;
    if (scale === 1) { tx = 0; ty = 0; }
    clampPan();
    applyZoom(animate);
    if (scale > 1.5) loadOriginal();
  }

  // Zoomed in past the screen-sized version's detail: fetch the full original
  // once and swap it in (same rendered size, so the zoom doesn't jump).
  function loadOriginal() {
    const el = zoomEl();
    if (!el || el.dataset.upgraded || !el.dataset.original) return;
    el.dataset.upgraded = '1';
    const want = el.dataset.original;
    const im = new Image();
    im.onload = () => { if (el.isConnected) el.src = want; };
    im.src = want;
  }

  function panBy(dx, dy) { tx += dx; ty += dy; panned = true; clampPan(); applyZoom(false); }
  function resetZoom() { scale = 1; tx = 0; ty = 0; panned = false; bd.classList.remove('zoomed'); }

  bd.addEventListener('wheel', (e) => {
    if (!zoomEl()) return;
    e.preventDefault();
    zoomTo(scale * Math.exp(-e.deltaY * 0.002), e.clientX, e.clientY, false);
  }, { passive: false });

  bd.addEventListener('dblclick', (e) => {
    if (!zoomEl() || e.target.closest('button')) return;
    zoomTo(scale > 1 ? 1 : TAP_SCALE, e.clientX, e.clientY, true);
  });

  // Mouse drag to pan (touch dragging is handled with the swipe below).
  let mx = 0, my = 0;
  function onMouseMove(e) { panBy(e.clientX - mx, e.clientY - my); mx = e.clientX; my = e.clientY; }
  function endDrag() {
    document.removeEventListener('mousemove', onMouseMove);
    document.removeEventListener('mouseup', endDrag);
    bd.classList.remove('dragging');
  }
  bd.addEventListener('mousedown', (e) => {
    panned = false; // every fresh press starts out as a plain click
    if (scale === 1 || e.button !== 0 || !zoomEl()) return;
    e.preventDefault(); // don't start the browser's own image drag
    mx = e.clientX; my = e.clientY;
    bd.classList.add('dragging');
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', endDrag);
  });
  function close() {
    bd.remove();
    document.body.style.overflow = '';
    document.removeEventListener('keydown', onKey);
    endDrag(); // drop the pan listeners if the viewer closed mid-drag
    // Tell the caller which image we ended on, so it can bring that one into
    // view (e.g. you paged 20 → 30 in the lightbox, then land back at 30).
    if (typeof onClose === 'function') onClose(i);
  }
  function onKey(e) {
    if (e.key === 'Escape') close();
    else if (multi && e.key === 'ArrowRight') go(1);
    else if (multi && e.key === 'ArrowLeft') go(-1);
  }

  // Only the empty backdrop closes — and not when the click ends a pan that
  // happened to run off the edge of the image.
  bd.addEventListener('click', (e) => { if (e.target === bd && !panned) close(); });
  bd.querySelector('.lightbox-close').addEventListener('click', close);
  bd.querySelector('.prev').addEventListener('click', (e) => { e.stopPropagation(); go(-1); });
  bd.querySelector('.next').addEventListener('click', (e) => { e.stopPropagation(); go(1); });
  document.addEventListener('keydown', onKey);

  // Touch: two fingers pinch to zoom; one finger pans when zoomed in and
  // swipes between images when not. Double-tap toggles zoom.
  const spread = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const midpoint = (t) => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
  let touch = null, pinch = null, lastTap = 0;

  bd.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2 && zoomEl()) { pinch = { d: spread(e.touches), s: scale }; touch = null; }
    else if (e.touches.length === 1 && !pinch) {
      const t = e.touches[0];
      touch = { x: t.clientX, y: t.clientY, x0: t.clientX, y0: t.clientY };
      panned = false;
    }
  }, { passive: true });

  bd.addEventListener('touchmove', (e) => {
    if (pinch && e.touches.length === 2) {
      e.preventDefault();
      const m = midpoint(e.touches);
      zoomTo(pinch.s * (spread(e.touches) / pinch.d), m.x, m.y, false);
    } else if (touch && scale > 1 && e.touches.length === 1) {
      e.preventDefault(); // panning, not scrolling the page behind
      panBy(e.touches[0].clientX - touch.x, e.touches[0].clientY - touch.y);
      touch.x = e.touches[0].clientX; touch.y = e.touches[0].clientY;
    }
  }, { passive: false });

  bd.addEventListener('touchend', (e) => {
    if (pinch) {
      if (e.touches.length === 0) {
        pinch = null;
        // Pinching back down to roughly 1x settles cleanly at 1x, centred.
        if (scale < 1.05) zoomTo(1, window.innerWidth / 2, window.innerHeight / 2, true);
      }
      return;
    }
    if (!touch) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - touch.x0, dy = t.clientY - touch.y0;
    touch = null;
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
      // A tap: pair it with a recent one to make a double-tap zoom.
      if (!zoomEl() || e.target.closest('button')) return;
      const now = Date.now();
      if (now - lastTap < 300) { lastTap = 0; zoomTo(scale > 1 ? 1 : TAP_SCALE, t.clientX, t.clientY, true); }
      else lastTap = now;
    } else if (scale === 1 && multi && Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
      go(dx < 0 ? 1 : -1);
    }
  });

  render();
  return { el: bd, go, close, index: () => i };
}

// ── Upload tray: uploads that carry on across pages ─────────────────────────
// Files picked for a story are also kept in this browser's own storage
// (IndexedDB) until the server has them. The page you picked them on uploads
// them as before; if you move to another page, whichever Mémoire page is open
// carries on with the rest (one tab at a time), and a small tray in the corner
// shows how it's going. Each file has a reference, so one cut off mid-send by a
// page change is recognised by the server instead of saved twice.
const UploadQueue = (() => {
  let dbp = null;
  const claimed = new Set(); // refs this page is uploading itself
  const TAB = Math.random().toString(36).slice(2);
  const LOCK = 'memUploadLeader';
  let paused = false;
  try { paused = localStorage.getItem('memUploadPaused') === '1'; } catch (_) { /* ignore */ }

  function idb() {
    if (!('indexedDB' in window)) return Promise.reject(new Error('no storage'));
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const r = indexedDB.open('memoire-uploads', 1);
        r.onupgradeneeded = () => {
          const d = r.result;
          if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'ref' });
          if (!d.objectStoreNames.contains('batches')) d.createObjectStore('batches', { keyPath: 'id' });
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    return dbp;
  }
  const done = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  async function store(name, mode) { const d = await idb(); return d.transaction(name, mode).objectStore(name); }
  const getAll = async (name) => { try { return await done((await store(name, 'readonly')).getAll()); } catch (_) { return []; } };

  // meta: { kind: 'story', bookId } or { kind: 'gallery', folderId } plus a
  // title and the page to open from the tray.
  async function addAny(meta, entries) {
    try {
      const d = await idb();
      const id = 'b' + Date.now() + Math.random().toString(36).slice(2, 6);
      await new Promise((resolve, reject) => {
        const t = d.transaction(['files', 'batches'], 'readwrite');
        t.objectStore('batches').put({ id, ...meta, total: entries.length, done: 0, created: Date.now(), notified: false, refs: entries.map((e) => e.ref) });
        entries.forEach((e, idx) => t.objectStore('files').put({ ref: e.ref, batch: id, kind: meta.kind, bookId: meta.bookId || null, folderId: meta.folderId || '', idx, name: e.file.name, type: e.file.type, size: e.file.size, blob: e.file, setTitle: e.setTitle || '' }));
        t.oncomplete = resolve; t.onerror = () => reject(t.error); t.onabort = () => reject(t.error);
      });
      kick();
      return id;
    } catch (_) { return null; } // storage full or blocked: the page uploads as before
  }
  const addBatch = (bookId, title, entries) => addAny({ kind: 'story', bookId, title, href: '/editor?id=' + bookId }, entries);
  const addLibraryBatch = (folderId, title, entries, href) => addAny({ kind: 'gallery', folderId: folderId || '', title, href: href || (folderId ? '/library?folder=' + folderId : '/library') }, entries);

  async function markDone(ref) {
    pageSent.delete(ref);
    try {
      const files = await store('files', 'readwrite');
      const rec = await done(files.get(ref));
      if (!rec) return;
      await done((await store('files', 'readwrite')).delete(ref));
      const batches = await store('batches', 'readwrite');
      const b = await done(batches.get(rec.batch));
      if (b) { b.done = Math.min(b.total, b.done + 1); if (b.done >= b.total) b.finished = Date.now(); await done((await store('batches', 'readwrite')).put(b)); }
    } catch (_) { /* nothing stored */ }
    render();
  }
  async function dropFile(ref) {
    try {
      const rec = await done((await store('files', 'readonly')).get(ref));
      if (!rec) return;
      await done((await store('files', 'readwrite')).delete(ref));
      const b = await done((await store('batches', 'readonly')).get(rec.batch));
      if (b) {
        b.total = Math.max(0, b.total - 1);
        b.refs = (b.refs || []).filter((r) => r !== ref);
        if (!b.total) { await done((await store('batches', 'readwrite')).delete(b.id)); }
        else {
          if (b.done >= b.total) b.finished = Date.now();
          await done((await store('batches', 'readwrite')).put(b));
          if (b.finished && !b.notified && !inflight.size) await finishBatch(b);
        }
      }
    } catch (_) { /* gone */ }
    render();
  }
  async function cancelBatch(id) {
    for (const f of await getAll('files')) if (f.batch === id) await done((await store('files', 'readwrite')).delete(f.ref));
    try { await done((await store('batches', 'readwrite')).delete(id)); } catch (_) { /* gone */ }
    render();
  }

  // ── One tab uploads at a time (a lock in localStorage with a heartbeat).
  function lead() {
    try {
      const cur = JSON.parse(localStorage.getItem(LOCK) || 'null');
      if (cur && cur.id !== TAB && Date.now() - cur.ts < 8000) return false;
      localStorage.setItem(LOCK, JSON.stringify({ id: TAB, ts: Date.now() }));
      return true;
    } catch (_) { return true; }
  }
  window.addEventListener('pagehide', () => {
    try { const cur = JSON.parse(localStorage.getItem(LOCK) || 'null'); if (cur && cur.id === TAB) localStorage.removeItem(LOCK); } catch (_) { /* ignore */ }
  });

  // ── Background worker: two files at a time, in the order picked. Photos and
  // videos go straight to Google Drive when it's connected (as the pages do),
  // anything else through the server. Each finished file is announced with a
  // 'memoire:uploaded' event so the page that's open can show it right away.
  const inflight = new Map(); // ref → bytes sent so far
  const pageSent = new Map(); // ref → bytes sent, for files this page uploads itself
  let picking = false, wakeTimer = null, beat = null;
  const sentNow = () => { let n = 0; inflight.forEach((v) => { n += v; }); return n; };
  function kick() { clearTimeout(wakeTimer); wakeTimer = setTimeout(work, 400); }
  function viaServer(rec, file) {
    return new Promise((resolve) => {
      const fd = new FormData();
      fd.append('file', file, rec.name);
      fd.append('upload_ref', rec.ref);
      if (rec.kind === 'gallery') { if (rec.folderId) fd.append('folder_id', rec.folderId); }
      else { fd.append('label', rec.name.replace(/\.[^.]+$/, '')); if (rec.setTitle) fd.append('set_title', rec.setTitle); }
      const x = new XMLHttpRequest();
      x.open('POST', rec.kind === 'gallery' ? '/gallery' : `/stories/${rec.bookId}/media`);
      x.upload.onprogress = (e) => { inflight.set(rec.ref, e.loaded || 0); };
      x.onload = () => { let data = null; try { data = JSON.parse(x.responseText); } catch (_) { /* not json */ } resolve({ status: x.status, data }); };
      x.onerror = () => resolve({ status: 0 });
      x.send(fd);
    });
  }
  async function send(rec) {
    const file = rec.blob instanceof File ? rec.blob : new File([rec.blob], rec.name, { type: rec.type });
    if (typeof wantsDriveDirect === 'function' && wantsDriveDirect(file)) {
      try {
        const df = await uploadToDrive(file, (sent) => inflight.set(rec.ref, sent || 0));
        const r = await fetch(rec.kind === 'gallery' ? '/gallery/register-drive' : `/stories/${rec.bookId}/media/register-drive`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ drive_id: df.id, file_name: rec.name, mime: rec.type, upload_ref: rec.ref, folder_id: rec.folderId || '', label: rec.name.replace(/\.[^.]+$/, ''), set_title: rec.setTitle || '' }),
        });
        let data = null; try { data = await r.json(); } catch (_) { /* not json */ }
        return { status: r.status, data };
      } catch (_) { inflight.set(rec.ref, 0); /* Drive refused: send it through the server instead */ }
    }
    return viaServer(rec, file);
  }
  async function finishBatch(b) {
    b.notified = true;
    try { await done((await store('batches', 'readwrite')).put(b)); } catch (_) { /* ignore */ }
    const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    let n = null;
    if (b.kind === 'gallery') { if (b.total > 1) n = await post('/gallery/notify-complete', { count: b.total }); }
    else {
      if (b.refs && b.refs.length > 1) await post(`/stories/${b.bookId}/media/order-refs`, { refs: b.refs });
      if (b.total > 1) n = await post(`/stories/${b.bookId}/media/notify-complete`, { count: b.total });
    }
    if (n && n.notification) bumpBell(n.notification.message, n.notification.href);
    window.dispatchEvent(new CustomEvent('memoire:batch-done', { detail: { id: b.id, kind: b.kind || 'story', bookId: b.bookId, folderId: b.folderId || '', total: b.total } }));
  }
  async function run(rec) {
    inflight.set(rec.ref, 0);
    if (!beat) beat = setInterval(lead, 3000);
    render();
    try {
      const { status, data } = await send(rec);
      if (status >= 200 && status < 300) {
        await markDone(rec.ref);
        window.dispatchEvent(new CustomEvent('memoire:uploaded', { detail: { kind: rec.kind || 'story', bookId: rec.bookId, folderId: rec.folderId || '', ref: rec.ref, data } }));
        const b = (await getAll('batches')).find((x) => x.id === rec.batch);
        if (b && b.finished && !b.notified) await finishBatch(b);
      } else if (status === 403 || status === 404 || status === 400 || status === 413) {
        await markDone(rec.ref); // its story is gone or the file was refused: drop it
      } else {
        // Offline or a server error: try again shortly, up to 3 times for a
        // file the server keeps refusing (then it's dropped).
        if (status >= 500) {
          rec.attempts = (rec.attempts || 0) + 1;
          if (rec.attempts >= 3) await markDone(rec.ref);
          else { try { await done((await store('files', 'readwrite')).put(rec)); } catch (_) { /* ignore */ } }
        }
        await new Promise((r) => setTimeout(r, 5000));
      }
    } finally {
      inflight.delete(rec.ref);
      if (!inflight.size && beat) { clearInterval(beat); beat = null; }
    }
    work();
  }
  async function work() {
    if (paused || picking || inflight.size >= 2) return;
    picking = true;
    try {
      const next = (await getAll('files')).filter((f) => !claimed.has(f.ref) && !inflight.has(f.ref))
        .sort((a, b) => (a.batch === b.batch ? a.idx - b.idx : a.batch < b.batch ? -1 : 1));
      if (!next.length) { render(); return; }
      if (!inflight.size && !lead()) { clearTimeout(wakeTimer); wakeTimer = setTimeout(work, 4000); render(); return; }
      while (inflight.size < 2 && next.length) run(next.shift());
    } finally { picking = false; }
  }

  // ── The tray.
  let tray = null, collapsed = false;
  const samples = []; // [time, bytes left] for the time-left estimate
  function fmtLeft(sec) {
    if (!isFinite(sec) || sec <= 0) return '';
    if (sec < 60) return 'under a minute left';
    const m = Math.round(sec / 60);
    return m < 60 ? `about ${m} min left` : `about ${Math.floor(m / 60)} h ${m % 60} min left`;
  }
  async function render() {
    const [batches, files] = await Promise.all([getAll('batches'), getAll('files')]);
    // Forget finished batches after a short while.
    for (const b of batches) if (b.finished && Date.now() - b.finished > 20000) { try { await done((await store('batches', 'readwrite')).delete(b.id)); } catch (_) { /* ignore */ } }
    const live = batches.filter((b) => !(b.finished && Date.now() - b.finished > 20000)).sort((a, b) => a.created - b.created);
    if (!live.length) { if (tray) { tray.remove(); tray = null; } return; }
    const left = files.length;
    const bytesLeft = files.reduce((a, f) => a + (f.size || 0), 0) - sentNow();
    samples.push([Date.now(), bytesLeft]);
    while (samples.length > 2 && Date.now() - samples[0][0] > 30000) samples.shift();
    const [t0, b0] = samples[0];
    const rate = (b0 - bytesLeft) / Math.max(1, (Date.now() - t0) / 1000);
    const eta = rate > 0 ? fmtLeft(bytesLeft / rate) : '';
    if (!tray) {
      tray = document.createElement('div');
      tray.className = 'up-tray';
      tray.setAttribute('role', 'status');
      document.body.appendChild(tray);
      tray.addEventListener('click', (e) => {
        const b = e.target.closest('[data-up]');
        if (!b) return;
        const a = b.dataset.up;
        if (a === 'pause') { paused = !paused; try { localStorage.setItem('memUploadPaused', paused ? '1' : '0'); } catch (_) { /* ignore */ } if (!paused) kick(); render(); }
        if (a === 'min') { collapsed = !collapsed; render(); }
        if (a === 'drop') dropFile(b.dataset.ref);
        if (a === 'cancel') openDialog({ title: 'Stop this upload?', body: (b.dataset.kind === 'gallery' ? 'Photos already uploaded stay in your library' : 'Photos already uploaded stay in the story') + '; the rest won’t be sent.', confirmLabel: 'Stop', danger: true, onConfirm: () => cancelBatch(b.dataset.id) });
      });
    }
    tray.classList.toggle('min', collapsed);
    const lists = {}; tray.querySelectorAll('.up-files').forEach((el) => { lists[el.dataset.batch] = el.scrollTop; });
    const oldList = tray.querySelector('.up-list'); const listTop = oldList ? oldList.scrollTop : 0;
    // Only batches that are moving (or next in line) list their files; the
    // rest wait as one line each, so a big import doesn't bury the tray.
    const activeBatches = new Set(files.filter((f) => inflight.has(f.ref) || pageSent.has(f.ref)).map((f) => f.batch));
    if (!activeBatches.size) { const first = live.find((b) => b.done < b.total); if (first) activeBatches.add(first.id); }
    const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(n >= 104857600 ? 0 : 1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
    const fileRows = (b) => {
      if (!activeBatches.has(b.id)) return '';
      const mine = files.filter((f) => f.batch === b.id).sort((x, y) => x.idx - y.idx);
      if (!mine.length) return '';
      return `<div class="up-files" data-batch="${b.id}">` + mine.map((f) => {
        const sent = inflight.has(f.ref) ? inflight.get(f.ref) : pageSent.has(f.ref) ? pageSent.get(f.ref) : null;
        const busy = sent != null;
        const pct = busy && f.size ? Math.min(100, Math.round((sent / f.size) * 100)) : 0;
        const state = busy ? (pct >= 100 ? 'Saving…' : pct + '%') : (paused ? 'Paused' : 'Waiting');
        return `<div class="up-file${busy ? ' busy' : ''}"><span class="up-fname" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span>` +
          `<small>${fmtSize(f.size || 0)} · ${state}</small>` +
          (busy ? '' : `<button type="button" data-up="drop" data-ref="${escapeHtml(f.ref)}" aria-label="Don’t upload ${escapeHtml(f.name)}">✕</button>`) +
          `<span class="up-bar"><i style="width:${pct}%"></i></span></div>`;
      }).join('') + '</div>';
    };
    const head = left ? `${paused ? 'Paused' : 'Uploading'} ${left} ${left === 1 ? 'file' : 'files'}${eta && !paused ? ' · ' + eta : ''}` : 'Uploads done';
    tray.innerHTML = `<div class="up-head"><b>${escapeHtml(head)}</b>${left ? `<button type="button" data-up="pause">${paused ? 'Resume' : 'Pause'}</button>` : ''}<button type="button" data-up="min" aria-label="${collapsed ? 'Show' : 'Hide'} details">${collapsed ? '▴' : '▾'}</button></div>` +
      (collapsed ? '' : '<div class="up-list">' + live.map((b) => {
        const pct = Math.round((b.done / b.total) * 100);
        const fin = b.done >= b.total;
        const href = b.href || '/editor?id=' + b.bookId;
        return `<div class="up-row"><span class="up-body"><b>${escapeHtml(b.title || (b.kind === 'gallery' ? 'Library' : 'Story'))}</b><small>${fin ? 'Done · ' + b.total + ' uploaded' : b.done + ' / ' + b.total + (activeBatches.has(b.id) || b.done ? '' : ' · waiting')}</small><span class="up-bar"><i style="width:${pct}%"></i></span></span>` +
          `<span class="up-acts"><a href="${escapeHtml(href)}">Open</a>${fin ? '' : `<button type="button" data-up="cancel" data-id="${b.id}" data-kind="${b.kind || 'story'}" aria-label="Stop">✕</button>`}</span></div>` + fileRows(b);
      }).join('') + '</div>');
    const newList = tray.querySelector('.up-list'); if (newList) newList.scrollTop = listTop;
    tray.querySelectorAll('.up-files').forEach((el) => { if (lists[el.dataset.batch] != null) el.scrollTop = lists[el.dataset.batch]; });
  }

  // Every page: show the tray and carry on with anything left over.
  document.addEventListener('DOMContentLoaded', () => { render(); kick(); setInterval(() => { work(); }, 2000); setInterval(() => { if (tray || inflight.size || pageSent.size) render(); }, 1000); });
  window.addEventListener('storage', (e) => { if (e.key === LOCK && !e.newValue) kick(); });

  return {
    addBatch, addLibraryBatch, markDone,
    claim: (ref) => claimed.add(ref),
    progress: (ref, sent) => { if (ref) pageSent.set(ref, sent || 0); },
    newRef: () => 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10),
  };
})();

// ── Sidebar: every group folds and remembers being shut ────────────────────
// Groups start open; a group holding the page you're on always stays open.
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('details[data-nav-group]').forEach((d) => {
    const key = 'navFold:' + d.dataset.navGroup;
    if (!d.hasAttribute('data-active')) {
      try { d.open = localStorage.getItem(key) !== 'shut'; } catch (_) { /* private mode */ }
    }
    d.addEventListener('toggle', () => { try { localStorage.setItem(key, d.open ? 'open' : 'shut'); } catch (_) { /* ignore */ } });
  });
});

// ── Wire up the page ─────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {

  // Card / row navigation via data-href (ignore clicks on inner controls).
  document.querySelectorAll('[data-href]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('button, a, form, input, select, textarea, label')) return;
      window.location.href = el.dataset.href;
    });
  });

  // Heart / favourite toggle (AJAX, no reload).
  document.querySelectorAll('.heart-btn[data-fav-id]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      e.preventDefault();
      const id = btn.dataset.favId;
      try {
        const res = await fetch(`/stories/${id}/favourite-ajax`, { method: 'POST', headers: { 'X-Requested-With': 'fetch' } });
        const data = await res.json();
        btn.classList.toggle('faved', data.faved);
        btn.textContent = data.faved ? '♥' : '♡';
        // Keep the visible like count in sync.
        const card = btn.closest('.cover-card');
        const likeEl = card && card.querySelector('.cover-likes');
        if (likeEl) {
          const cur = parseInt((likeEl.textContent.match(/\d+/) || ['0'])[0], 10) || 0;
          const next = Math.max(0, cur + (data.faved ? 1 : -1));
          likeEl.textContent = '♥ ' + next;
          likeEl.title = next + ' likes';
        }
      } catch (_) { /* ignore */ }
    });
  });

  // Notifications dropdown — toggle the panel, close on outside click / Escape.
  const notif = document.getElementById('notif');
  const notifBell = document.getElementById('notifBell');
  const notifPanel = document.getElementById('notifPanel');
  if (notif && notifBell && notifPanel) {
    const setOpen = (open) => {
      notifPanel.hidden = !open;
      notifBell.setAttribute('aria-expanded', open ? 'true' : 'false');
      notif.classList.toggle('open', open);
    };
    notifBell.addEventListener('click', (e) => {
      e.stopPropagation();
      setOpen(notifPanel.hidden);
    });
    document.addEventListener('click', (e) => {
      if (!notif.contains(e.target)) setOpen(false);
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setOpen(false); });
  }

  // Flash toasts auto-dismiss after a few seconds.
  document.querySelectorAll('.flash').forEach((el, i) => {
    el.style.top = (18 + i * 56) + 'px';
    setTimeout(() => {
      el.style.transition = 'opacity .4s ease, transform .4s ease';
      el.style.opacity = '0';
      el.style.transform = 'translateX(-50%) translateY(-8px)';
      setTimeout(() => el.remove(), 420);
    }, 3200 + i * 400);
  });

  // Confirm dialogs (delete actions).
  document.querySelectorAll('[data-confirm]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openDialog({
        title: btn.dataset.title,
        body: btn.dataset.body,
        confirmLabel: 'Delete',
        danger: true,
        onConfirm: () => {
          if (btn.dataset.action) { postForm(btn.dataset.action, {}); return; }
          const form = btn.closest('form');
          if (form) { showPageLoader(); form.submit(); }
        },
      });
    });
  });

  // Create dialogs (new folder / collection). When data-existing lists the
  // current names, a duplicate asks for confirmation first — declining goes
  // back to the name editor instead of saving.
  document.querySelectorAll('[data-create-dialog]').forEach((btn) => {
    let existing = [];
    try { existing = JSON.parse(btn.dataset.existing || '[]').map((n) => String(n).trim().toLowerCase()); } catch (_) { /* none */ }

    const openEditor = (initial) => openDialog({
      title: btn.dataset.title,
      label: btn.dataset.label || 'Name',
      value: initial || '',
      confirmLabel: 'Create',
      onConfirm: (val) => {
        if (existing.includes(val.trim().toLowerCase())) {
          openDialog({
            title: 'Name already exists',
            body: `You already have “${val}”. Do you want to continue and save another one with the same name?`,
            confirmLabel: 'Yes, continue',
            onConfirm: () => postForm(btn.dataset.action, { name: val }),
            onCancel: () => openEditor(val), // back to editing the name
          });
          return;
        }
        postForm(btn.dataset.action, { name: val });
      },
    });

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      openEditor();
    });
  });

  // Edit profile dialog.
  document.querySelectorAll('[data-edit-profile]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openDialog({
        title: 'Edit profile',
        label: 'Display name',
        value: btn.dataset.name,
        confirmLabel: 'Save',
        onConfirm: (name) => {
          openDialog({
            title: 'About you',
            label: 'Short bio',
            value: btn.dataset.bio,
            confirmLabel: 'Save',
            onConfirm: (bio) => postForm(btn.dataset.action, { name, bio }),
          });
        },
      });
    });
  });

  // Expandable description (reader) — clamp long text, reveal a Show more toggle
  // only when the text actually overflows the clamp.
  document.querySelectorAll('[data-expandable]').forEach((wrap) => {
    const text = wrap.querySelector('.blurb');
    const toggle = wrap.querySelector('.desc-toggle');
    if (!text || !toggle) return;
    if (text.scrollHeight - text.clientHeight > 2) toggle.hidden = false;
    toggle.addEventListener('click', () => {
      const expanded = wrap.classList.toggle('expanded');
      toggle.textContent = expanded ? 'Show less' : 'Show more';
    });
  });

  // "New" / "Start writing" dropdowns — choose Story or Novel.
  document.querySelectorAll('.newmenu').forEach((menu) => {
    const btn = menu.querySelector('button');
    const pop = menu.querySelector('.newmenu-pop');
    if (!btn || !pop) return;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const willOpen = pop.hidden;
      document.querySelectorAll('.newmenu-pop').forEach((p) => { p.hidden = true; });
      pop.hidden = !willOpen;
      btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });
  });
  document.addEventListener('click', () => document.querySelectorAll('.newmenu-pop').forEach((p) => { p.hidden = true; }));

  // Story composer — interleave text + image blocks, reorder, then serialize on save.
  const composer = document.getElementById('composer');
  if (composer) {
    const bookId = composer.dataset.book;
    const blocks = document.getElementById('blocks');
    const form = composer.closest('form');
    const contentField = document.getElementById('contentField');
    const imgInput = document.getElementById('composerImageInput');
    const progress = document.getElementById('composeUpload');
    const ctrl = '<div class="block-ctrl"><button type="button" data-up title="Move up">↑</button><button type="button" data-down title="Move down">↓</button><button type="button" data-del title="Remove">✕</button></div>';

    function makeText(value) {
      const el = document.createElement('div');
      el.className = 'block block-text';
      el.innerHTML = ctrl + '<textarea class="input block-text-input" rows="4" placeholder="Write a paragraph…"></textarea>';
      el.querySelector('textarea').value = value || '';
      return el;
    }
    function makeImage(mediaId, caption) {
      const el = document.createElement('div');
      el.className = 'block block-image';
      el.dataset.mediaId = mediaId;
      el.innerHTML = ctrl + `<img src="/media/${mediaId}?w=1080" alt="">` + '<input class="input block-cap" placeholder="Caption (optional)">';
      el.querySelector('.block-cap').value = caption || '';
      return el;
    }

    blocks.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      const block = e.target.closest('.block');
      if (!btn || !block) return;
      if (btn.hasAttribute('data-del')) block.remove();
      else if (btn.hasAttribute('data-up')) { const p = block.previousElementSibling; if (p) blocks.insertBefore(block, p); }
      else if (btn.hasAttribute('data-down')) { const n = block.nextElementSibling; if (n) blocks.insertBefore(n, block); }
    });

    document.getElementById('addTextBtn').addEventListener('click', () => {
      const b = makeText('');
      blocks.appendChild(b);
      const ta = b.querySelector('textarea'); if (ta) ta.focus();
    });
    document.getElementById('addImageBtn').addEventListener('click', () => imgInput.click());

    imgInput.addEventListener('change', async () => {
      const files = Array.from(imgInput.files || []);
      if (files.length) { progress.hidden = false; }
      for (let i = 0; i < files.length; i++) {
        progress.textContent = `Uploading ${i + 1}/${files.length}…`;
        try {
          let res;
          // Photos/videos go browser → Google Drive, bypassing the server.
          if (wantsDriveDirect(files[i])) {
            const df = await uploadToDrive(files[i]);
            res = await fetch(`/stories/${bookId}/media/register-drive`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ drive_id: df.id, file_name: files[i].name, mime: files[i].type, label: files[i].name.replace(/\.[^.]+$/, '') }),
            });
          } else {
            const fd = new FormData();
            fd.append('file', files[i]);
            res = await fetch(`/stories/${bookId}/media`, { method: 'POST', body: fd });
          }
          if (!res.ok) throw new Error('upload failed');
          const data = await res.json();
          const items = data.items || (data.id ? [data] : []);
          items.forEach((m) => blocks.appendChild(makeImage(m.id, '')));
        } catch (err) { /* skip failed file */ }
      }
      progress.hidden = true;
      imgInput.value = '';
    });

    form.addEventListener('submit', () => {
      const arr = [];
      blocks.querySelectorAll('.block').forEach((b) => {
        if (b.classList.contains('block-text')) {
          arr.push({ type: 'text', value: b.querySelector('textarea').value });
        } else if (b.classList.contains('block-image')) {
          arr.push({ type: 'image', mediaId: parseInt(b.dataset.mediaId, 10), caption: (b.querySelector('.block-cap') || {}).value || '' });
        }
      });
      contentField.value = JSON.stringify(arr);
    });
  }

  // Visibility cards (editor) — selection drives the save button's label/action.
  const saveBtn = document.getElementById('saveBtn');
  const SAVE_LABELS = { published: 'Publish story', private: 'Save privately' };
  document.querySelectorAll('[data-visibility]').forEach((card) => {
    card.addEventListener('click', () => {
      document.querySelectorAll('[data-visibility]').forEach((c) => c.classList.remove('selected'));
      card.classList.add('selected');
      const radio = card.querySelector('input[type=radio]');
      if (radio) {
        radio.checked = true;
        if (saveBtn) saveBtn.textContent = SAVE_LABELS[radio.value] || 'Save story';
      }
    });
  });

  // Live cover preview (editor).
  const titleInput = document.getElementById('titleInput');
  const coverTitle = document.getElementById('coverTitle');
  if (titleInput && coverTitle) {
    titleInput.addEventListener('input', () => { coverTitle.textContent = titleInput.value || 'Untitled'; });
  }

  // Duplicate story titles ask for confirmation before saving; declining
  // returns to the editor with the title focused for editing.
  const editorForm = document.getElementById('editorForm');
  if (editorForm && titleInput) {
    let existingTitles = [];
    try { existingTitles = JSON.parse(editorForm.dataset.existingTitles || '[]').map((t) => String(t).trim().toLowerCase()); } catch (_) { /* none */ }
    let confirmedDuplicate = false;
    editorForm.addEventListener('submit', (e) => {
      if (confirmedDuplicate) return;
      const val = (titleInput.value || '').trim();
      if (!val || !existingTitles.includes(val.toLowerCase())) return;
      e.preventDefault();
      openDialog({
        title: 'Story name already exists',
        body: `You already have a story named “${val}”. Do you want to continue and save it anyway?`,
        confirmLabel: 'Yes, continue',
        onConfirm: () => {
          confirmedDuplicate = true;
          if (editorForm.requestSubmit) editorForm.requestSubmit(); else editorForm.submit();
        },
        onCancel: () => titleInput.focus(),
      });
    });
  }
  const seriesInput = document.getElementById('seriesInput');
  const folderSelect = document.getElementById('folderSelect');
  const coverSeries = document.getElementById('coverSeries');
  function syncSeries() {
    // Series shown on the cover follows the folder name (matches the design's seeding).
    const txt = folderSelect && folderSelect.selectedOptions.length ? folderSelect.selectedOptions[0].text : '';
    if (coverSeries) coverSeries.textContent = txt === 'No folder' ? '' : txt;
    if (seriesInput) seriesInput.value = txt === 'No folder' ? '' : txt;
  }
  if (folderSelect) { folderSelect.addEventListener('change', syncSeries); }

  // Cover source control (upload / colour theme / first photo).
  initCover();

  // Media management (editor) — the story's own grid plus one per ending.
  initMedia();

  // Editor: alternate endings edited in place, without leaving the page.
  initEndingCards();
  initEndingsBoard();
  initReadingPage();
  initEmptyDraftCleanup();

  // Standalone image gallery.
  initGallery();

  // Folder / collection tabs: one scrolling line, with an overflow hint.
  initTabStrips();

  // Library: view-only gallery photos merged into the folder tabs.
  initLibraryGallery();

  // Library: select several stories and fold them into one as its endings.
  initLibraryMosaic();

  // Favourites page: favourited gallery photos (heart to remove, click to zoom).
  initFavouritesGallery();

  // Reader: grid/list layout toggle for a photo story's images.
  initReaderFigs();

  // Reader: fold sections away (remembered per story).
  initReaderSections();

  // Reader: swap between alternate endings without reloading the page.
  initEndingTabs();

  // Reader: keep only the photos near the viewport loaded (memory-bounded).
  initReaderFigWindow();

  // Videos in the reader and editor: show a still poster instead of loading
  // the video itself until it's played.
  document.querySelectorAll('video[data-poster]').forEach(applyVideoPoster);

  // "Back" links return to the previous in-app page (the folder, library,
  // favourites, … you came from) rather than a fixed page. Referrer-Policy is
  // no-referrer, so the server can't know the origin — use history instead. The
  // href stays as a fallback for direct loads (no history) and no-JS.
  document.querySelectorAll('a[data-back]').forEach((a) => {
    a.addEventListener('click', (e) => {
      if (window.history.length > 1) { e.preventDefault(); window.history.back(); }
    });
  });

  // Folder view: per-folder story sorting (remembered per folder).
  initFolderSort();

  // Library: bulk folder import (1 folder = 1 private story).
  initFolderImport();

  // Library: import media straight into the gallery, assigned to a collection.

  // Library: sort mode — reload with ?sort= (the server remembers the choice).
  initFolderFavsAndOrder();

  const folderSort = document.getElementById('folderSortSelect');
  if (folderSort) folderSort.addEventListener('change', () => {
    const url = new URL(window.location.href);
    url.searchParams.set('fsort', folderSort.value);
    window.location.href = url.toString();
  });

  const librarySort = document.getElementById('librarySortSelect');
  if (librarySort) librarySort.addEventListener('change', () => {
    const url = new URL(window.location.href);
    url.searchParams.set('sort', librarySort.value);
    url.searchParams.delete('page'); // a new sort starts from page 1
    window.location.href = url.toString();
  });

  // Live search — debounced auto-submit, with focus/caret restored after reload.
  const searchForm = document.getElementById('searchForm');
  const searchInput = document.getElementById('searchInput');
  if (searchForm && searchInput) {
    if (searchInput.value) {
      searchInput.focus();
      const v = searchInput.value;
      searchInput.value = '';
      searchInput.value = v; // move caret to end
    }
    initGlobalSearch(searchForm, searchInput);
  }

  // Mobile sidebar drawer — dimmed overlay + auto-close on nav / outside / Esc.
  const menuToggle = document.getElementById('menuToggle');
  const sidebar = document.getElementById('sidebar');
  if (menuToggle && sidebar) {
    let overlay = null;
    const closeSidebar = () => {
      sidebar.classList.remove('open');
      if (overlay) { overlay.remove(); overlay = null; }
    };
    const openSidebar = () => {
      sidebar.classList.add('open');
      overlay = document.createElement('div');
      overlay.className = 'sidebar-overlay';
      overlay.addEventListener('click', closeSidebar);
      // Insert in the sidebar's own stacking context so the sidebar (z-index:40)
      // stays clickable above the overlay (z-index:39); appending to <body>
      // would put it in the root context, on top of the whole sidebar.
      sidebar.parentNode.insertBefore(overlay, sidebar);
    };
    menuToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      if (sidebar.classList.contains('open')) closeSidebar(); else openSidebar();
    });
    sidebar.querySelectorAll('a').forEach((a) => a.addEventListener('click', closeSidebar));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSidebar(); });
  }

  // Profile photo picker + live preview (edit profile page).
  const avatarBtn = document.getElementById('avatarBtn');
  const avatarInput = document.getElementById('avatarInput');
  const avatarPreview = document.getElementById('avatarPreview');
  if (avatarBtn && avatarInput) {
    avatarBtn.addEventListener('click', () => avatarInput.click());
    avatarInput.addEventListener('change', () => {
      const file = avatarInput.files && avatarInput.files[0];
      if (!file || !avatarPreview) return;
      const url = URL.createObjectURL(file);
      avatarPreview.textContent = '';
      avatarPreview.style.backgroundImage = `url(${url})`;
      avatarPreview.style.backgroundSize = 'cover';
      avatarPreview.style.backgroundPosition = 'center';
    });
  }

  // Auto-submit selects (e.g. moving a folder into a collection).
  document.querySelectorAll('select[data-autosubmit]').forEach((sel) => {
    sel.addEventListener('change', () => { if (sel.form) { showPageLoader(); sel.form.submit(); } });
  });

  // Reader: click a story photo to view it full-size, then slide between all
  // the story's images.
  const figImgs = Array.from(document.querySelectorAll(document.getElementById('readerCol') && document.querySelector('#readerCol.wide')
    ? '.story-body img' : '.reader-figs .photo-frame img, .story-body img'));
  if (figImgs.length) {
    // Built per click, not once up front: windowing mounts and unmounts tiles as
    // you scroll, so `thumb` is only accurate at the moment you open the viewer.
    const galleryNow = () => figImgs.map((img) => {
      const fig = img.closest('figure');
      const fc = fig && fig.querySelector('figcaption');
      // Tiles load a downscaled ?w= preview; the lightbox opens the full-res
      // original (data-full) so only the one on screen is decoded at full size.
      // `thumb` is whatever this tile has loaded right now — fast preview paints
      // it instantly while the original downloads (empty for unmounted tiles).
      return {
        src: img.dataset.full || img.getAttribute('src'),
        thumb: img.currentSrc || img.getAttribute('src') || '',
        caption: ((fc && fc.textContent) || '').trim(),
      };
    });
    figImgs.forEach((img, idx) => {
      img.style.cursor = 'zoom-in';
      img.addEventListener('click', () => openLightbox(galleryNow(), idx, (end) => {
        if (figImgs[end]) figImgs[end].scrollIntoView({ block: 'center' });
      }));
    });
  }

  // Auto-dismiss flash messages.
  document.querySelectorAll('.flash').forEach((f) => {
    setTimeout(() => { f.style.transition = 'opacity .4s'; f.style.opacity = '0'; setTimeout(() => f.remove(), 400); }, 3200);
  });
});

// ── Editor cover: upload image / colour theme / first photo ─────────────────
function imgBg(url) {
  return `linear-gradient(180deg,rgba(0,0,0,0.35) 0%,rgba(0,0,0,0.12) 42%,rgba(0,0,0,0.62) 100%), url(${url}) center/cover no-repeat`;
}

function initCover() {
  const preview = document.getElementById('coverPreview');
  if (!preview) return;
  const themeSelect = document.getElementById('themeSelect');
  const coverInput = document.getElementById('coverInput');
  const coverUploadBtn = document.getElementById('coverUploadBtn');
  const grid = document.getElementById('mediaGrid');

  const themeBg = () => THEMES[themeSelect ? themeSelect.value : 'terra'] || THEMES.terra;
  const firstPhotoUrl = () => {
    const img = grid && grid.querySelector('.media-tile img');
    return img ? img.getAttribute('src') : null;
  };

  function setImage(url) { preview.classList.add('has-image'); preview.style.background = imgBg(url); }
  function setTheme() { preview.classList.remove('has-image'); preview.style.background = themeBg(); }

  function applyMode(mode) {
    document.querySelectorAll('[data-cover-panel]').forEach((p) => { p.hidden = p.dataset.coverPanel !== mode; });
    document.querySelectorAll('#coverModes .cover-mode').forEach((l) => {
      const r = l.querySelector('input');
      l.classList.toggle('selected', !!(r && r.value === mode));
    });
    if (mode === 'upload') {
      if (preview.dataset.coverUrl) setImage(preview.dataset.coverUrl); else setTheme();
    } else if (mode === 'first') {
      const url = firstPhotoUrl();
      if (url) setImage(url); else setTheme();
    } else {
      setTheme();
    }
  }

  function currentMode() {
    const c = document.querySelector('#coverModes input[name=cover_mode]:checked');
    return c ? c.value : 'theme';
  }

  document.querySelectorAll('#coverModes .cover-mode').forEach((label) => {
    label.addEventListener('click', () => {
      const r = label.querySelector('input');
      if (r) { r.checked = true; applyMode(r.value); }
    });
  });

  if (themeSelect) {
    themeSelect.addEventListener('change', () => { if (currentMode() === 'theme') setTheme(); });
  }

  if (coverUploadBtn && coverInput) {
    if (preview.dataset.coverUrl) coverUploadBtn.textContent = '⤓ Replace cover image';
    coverUploadBtn.addEventListener('click', () => coverInput.click());
    coverInput.addEventListener('change', async () => {
      const file = coverInput.files && coverInput.files[0];
      if (!file) return;
      const original = coverUploadBtn.innerHTML;
      coverUploadBtn.disabled = true;
      coverUploadBtn.innerHTML = '<span class="spinner spinner-sm"></span>Uploading…';
      const book = coverUploadBtn.dataset.book;
      try {
        let res;
        // Cover photos go browser → Google Drive, bypassing the server.
        if (wantsDriveDirect(file)) {
          const df = await uploadToDrive(file);
          res = await fetch(`/stories/${book}/cover/register-drive`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ drive_id: df.id, file_name: file.name, mime: file.type }),
          });
        } else {
          const fd = new FormData();
          fd.append('cover', file);
          res = await fetch(`/stories/${book}/cover`, { method: 'POST', body: fd });
        }
        if (!res.ok) throw new Error('failed');
        const data = await res.json();
        preview.dataset.coverUrl = data.url;
        const up = document.querySelector('#coverModes input[value=upload]');
        if (up) up.checked = true;
        applyMode('upload');
        coverUploadBtn.disabled = false;
        coverUploadBtn.innerHTML = '⤓ Replace cover image';
      } catch (err) {
        coverUploadBtn.disabled = false;
        coverUploadBtn.innerHTML = 'Upload failed — try again';
        setTimeout(() => { coverUploadBtn.innerHTML = original; }, 2500);
      }
      coverInput.value = '';
    });
  }
}

// ── Batch-upload time estimate ───────────────────────────────────────────────
// Each file makes two hops (browser → server → storage). Live XHR progress
// tells us how many bytes have left the browser; those count half until the
// server confirms the file is stored (full credit), since the second hop is
// still pending. Rate = credited bytes / elapsed. The readout is smoothed so
// it counts down steadily instead of jumping around.
function makeUploadEta(files) {
  const totalBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);
  const start = Date.now();
  let doneBytes = 0;
  let smoothed = null;
  const inflight = new Map(); // file → bytes sent so far
  return {
    progress(file, sentBytes) { inflight.set(file, Math.min(sentBytes, file.size || sentBytes)); },
    fileDone(file) { inflight.delete(file); doneBytes += (file.size || 0); },
    text() {
      const elapsed = (Date.now() - start) / 1000;
      let sent = 0;
      inflight.forEach((b) => { sent += b; });
      // Sent-but-unconfirmed bytes count 70%: the browser→server hop (what we
      // can measure) is normally the slow one; the server→storage hop behind
      // it rides datacenter bandwidth.
      const credited = doneBytes + sent * 0.7;
      if (!credited || !totalBytes || elapsed < 1.5) return 'estimating time';
      const raw = (totalBytes - credited) / (credited / elapsed);
      smoothed = smoothed === null ? raw : (smoothed + raw) / 2;
      return `about ${formatDuration(smoothed)} left`;
    },
  };
}

// ── Browser-direct Google Drive uploads ──────────────────────────────────────
// Photos and videos upload straight to Google, bypassing this server: the
// server mints a resumable session URL (bound to this origin for CORS), the
// browser PUTs the bytes to Google with progress, then registers the file id
// with the app. This keeps upload traffic off the host's metered bandwidth.
// (PDFs/other files still relay through the server so they keep Telegram's
// document handling — they're small and rare.)
function wantsDriveDirect(file) {
  if (document.body.dataset.driveDirect !== '1') return false;
  const t = file.type || '';
  return t.startsWith('image/') || t.startsWith('video/');
}

async function uploadToDrive(file, onProgress) {
  const sess = await fetch('/drive/upload-session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ file_name: file.name, mime: file.type, size: file.size }),
  });
  if (!sess.ok) {
    let msg = 'Could not start the Drive upload';
    try { msg = (await sess.json()).error || msg; } catch (_) { /* non-JSON */ }
    throw new Error(msg);
  }
  const { url } = await sess.json();
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    if (xhr.upload && onProgress) {
      xhr.upload.addEventListener('progress', (e) => { if (e.lengthComputable) onProgress(e.loaded); });
    }
    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText)); } // { id, size }
        catch (_) { reject(new Error('Unexpected response from Google Drive')); }
      } else {
        reject(new Error('Drive upload failed (HTTP ' + xhr.status + ')'));
      }
    });
    xhr.addEventListener('error', () => reject(new Error('Network error during the Drive upload')));
    xhr.send(file);
  });
}

// When an upload batch finishes, ask the server to record a bell notification
// ("N photos added to …"), then drop it into the bell live so the user sees it
// without a refresh. The server keeps the persistent copy for later loads.
function notifyUploadComplete(url, count) {
  if (!count || count <= 0) return;
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ count }),
  })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => { if (d && d.notification) bumpBell(d.notification.message, d.notification.href); })
    .catch(() => { /* the notification is still saved server-side */ });
}

// Live-update the notification bell: bump the unread badge and prepend an item,
// matching the server-rendered markup so it looks identical after a reload.
function bumpBell(message, href) {
  const bell = document.getElementById('notifBell');
  if (bell) {
    let badge = bell.querySelector('.notif-badge');
    if (!badge) { badge = document.createElement('span'); badge.className = 'notif-badge'; bell.appendChild(badge); }
    const cur = parseInt(badge.textContent, 10) || 0;
    badge.textContent = cur + 1 > 9 ? '9+' : String(cur + 1);
  }
  const list = document.querySelector('.notif-list');
  if (list) {
    const empty = list.querySelector('.notif-empty');
    if (empty) empty.remove();
    const a = document.createElement('a');
    a.className = 'notif-item unread';
    a.href = href || '#';
    a.innerHTML = '<span class="notif-ic upload">🖼️</span><span class="notif-body">'
      + '<span class="notif-text"></span><span class="notif-time">just now</span></span>';
    a.querySelector('.notif-text').textContent = message;
    list.insertBefore(a, list.firstChild);
  }
}

// POST a FormData like fetch(), but report upload progress along the way.
// Resolves to a fetch-Response-alike ({ ok, status, json }).
function postFormWithProgress(url, formData, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    if (xhr.upload && onProgress) {
      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable) onProgress(e.loaded);
      });
    }
    xhr.addEventListener('load', () => resolve({
      ok: xhr.status >= 200 && xhr.status < 300,
      status: xhr.status,
      json: async () => JSON.parse(xhr.responseText),
    }));
    xhr.addEventListener('error', () => reject(new Error('network error')));
    xhr.addEventListener('abort', () => reject(new Error('upload cancelled')));
    xhr.send(formData);
  });
}

// Recursively gather File objects from a drag-and-drop directory entry.
// (The entries API reads dropped folders directly, with no browser prompt.)
function readEntryFiles(entry) {
  return new Promise((resolve) => {
    if (entry.isFile) {
      entry.file((f) => resolve([f]), () => resolve([]));
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      const acc = [];
      const readBatch = () => reader.readEntries(async (batch) => {
        if (!batch.length) {
          const nested = await Promise.all(acc.map(readEntryFiles));
          resolve(nested.flat());
        } else {
          acc.push(...batch);
          readBatch(); // readEntries yields ~100 at a time; keep going
        }
      }, () => resolve([]));
      readBatch();
    } else {
      resolve([]);
    }
  });
}

// One level down a dropped folder: the files sitting directly inside it, and
// each direct sub-folder flattened into its own bundle. That shape is what lets
// "a folder of two folders" become one story with two endings — a fully
// recursive read would lose the boundary between them.
function readDirShallow(entry) {
  return new Promise((resolve) => {
    const reader = entry.createReader();
    const acc = [];
    const readBatch = () => reader.readEntries(async (batch) => {
      if (batch.length) { acc.push(...batch); readBatch(); return; }
      const files = [];
      const subs = [];
      for (const en of acc) {
        if (en.isFile) {
          const [f] = await readEntryFiles(en);
          if (f) files.push(f);
        } else if (en.isDirectory) {
          subs.push({ name: en.name, files: await readEntryFiles(en) });
        }
      }
      resolve({ files, subs });
    }, () => resolve({ files: [], subs: [] }));
    readBatch();
  });
}

// Recursively gather File objects from a File System Access directory handle
// (nested folders included, mirroring the drag-and-drop path).
async function collectDirFiles(dirHandle) {
  const out = [];
  for await (const entry of dirHandle.values()) {
    if (entry.kind === 'file') {
      try { out.push(await entry.getFile()); } catch (_) { /* unreadable file */ }
    } else if (entry.kind === 'directory') {
      out.push(...await collectDirFiles(entry));
    }
  }
  return out;
}

// ── Library: bulk folder import — 1 folder = 1 private story ────────────────
function initFolderImport() {
  const btn = document.getElementById('importFoldersBtn');
  if (!btn) return;
  const input = document.getElementById('importFolderInput');
  const zone = document.getElementById('importDropzone');
  const progress = document.getElementById('importProgress');
  // On a folder's page the button carries the open folder's id, so imports file
  // straight into it and the dialog drops its "add to folder" chooser.
  const presetFolder = btn.dataset.presetFolder || null;

  function show(text) {
    if (!progress) return;
    progress.hidden = !text;
    progress.textContent = text || '';
  }

  // A folder pick doesn't always set a PDF's MIME type, so fall back to the
  // extension. PDFs upload through the server, which renders each page to an
  // image — same as dropping one into the editor.
  const isPdfFile = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');
  const isMedia = (f) => /^(image|video)\//.test(f.type || '') || isPdfFile(f);
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

  // Keep only photo/video files, sort everything by name, drop empty folders.
  // `subs` (direct sub-folders) are normalised the same way and kept alongside
  // the loose files — how they become stories is decided at import time.
  function normalizeGroups(groups) {
    return groups
      .map((g) => ({
        name: g.name,
        files: (g.files || []).filter(isMedia).sort(byName),
        subs: (g.subs || [])
          .map((s) => ({ name: s.name, files: (s.files || []).filter(isMedia).sort(byName) }))
          .filter((s) => s.files.length)
          .sort(byName),
      }))
      .filter((g) => g.files.length || g.subs.length)
      .sort(byName);
  }

  // A nested folder becomes one story plus its endings: loose files at the top
  // are the story's own photos, and every sub-folder becomes an ending shown
  // below them. A folder holding nothing but sub-folders makes a story with no
  // photos of its own — just its endings.
  function toStoryPlan(g) {
    return { name: g.name, files: g.files, label: null, endings: g.subs };
  }

  // "Separate stories" mode: the same tree, flattened the way it used to import
  // — every sub-folder its own story, loose files a story named after the parent.
  function toSeparateStories(g) {
    if (!g.subs.length) return [{ name: g.name, files: g.files, label: null, endings: [] }];
    const out = g.files.length ? [{ name: g.name, files: g.files, label: null, endings: [] }] : [];
    g.subs.forEach((s) => out.push({ name: s.name, files: s.files, label: null, endings: [] }));
    return out;
  }

  // The user's app folders (for the "add to folder" dropdown), embedded by the
  // library view as JSON.
  function appFolders() {
    const el = document.getElementById('importFoldersData');
    try { return el ? JSON.parse(el.textContent) : []; } catch (_) { return []; }
  }

  // The one import dialog. It holds a running list of folders to import: you
  // keep adding folders (Add folder… opens the picker, or drop them in) — since
  // no browser lets you multi-select folders in one dialog, you build the list
  // up here — then Import turns each into its own private story. Only one
  // dialog exists at a time; opening again while it's up just adds to the list.
  let dlg = null; // { pending: [{name, files}], root: element, rerender, addGroups }

  function openImportDialog(seedGroups) {
    if (dlg) { if (seedGroups) dlg.addGroups(seedGroups); return; }

    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';
    const folderOptions = ['<option value="">No folder</option>']
      .concat(appFolders().map((f) => `<option value="${f.id}">${escapeHtml(f.name)}</option>`))
      .join('');
    // On a folder's page the destination is fixed, so skip the chooser.
    const folderPicker = presetFolder ? '' : `
        <label class="field-label" for="importIntoFolder" style="font-size:12px;">Add the new stories to</label>
        <select class="pseudo-select" id="importIntoFolder" style="width:100%;cursor:pointer;">${folderOptions}</select>`;
    backdrop.innerHTML = `
      <div class="dialog-card" role="dialog" aria-modal="true">
        <h3>Import folders</h3>
        <p>Add each folder you want to import — every folder becomes its own private story, named after the folder, with its first photo as the cover.</p>
        <div id="importDropTarget" style="border:2px dashed rgba(140,100,60,.45);border-radius:12px;padding:22px 16px;margin:0 0 4px;text-align:center;font-size:13px;opacity:.85;cursor:pointer;">
          Drop folders here, or <span style="text-decoration:underline;">click to add a folder</span>
        </div>
        <div id="importList" style="max-height:230px;overflow:auto;margin:10px 0 20px;"></div>
        <div id="importNestRow" hidden style="margin:4px 0 14px;">
          <label class="field-label" style="font-size:12px;">Folders inside a folder become</label>
          <div class="sort-toggle" id="importNestMode" style="width:100%;">
            <a href="#" data-mode="endings" class="active">Endings of one story</a>
            <a href="#" data-mode="stories">Separate stories</a>
          </div>
        </div>
        ${folderPicker}
        <div class="dialog-actions">
          <button type="button" class="dialog-cancel">Cancel</button>
          <button type="button" class="dialog-confirm accent" id="importGo" disabled>Import</button>
        </div>
      </div>`;
    document.body.appendChild(backdrop);

    const card = backdrop.querySelector('.dialog-card');
    const target = backdrop.querySelector('#importDropTarget');
    const list = backdrop.querySelector('#importList');
    const goBtn = backdrop.querySelector('#importGo');
    const nestRow = backdrop.querySelector('#importNestRow');
    const pending = [];
    let nestMode = 'endings'; // how sub-folders import: 'endings' | 'stories'

    const close = () => { backdrop.remove(); document.removeEventListener('keydown', onKey); dlg = null; };
    const onKey = (e) => { if (e.key === 'Escape') close(); };

    // How many stories the current list will actually create, and how each
    // folder breaks down — a nested folder reads "1 story · 2 endings".
    function plansFor(g) { return nestMode === 'endings' ? [toStoryPlan(g)] : toSeparateStories(g); }
    function countFiles(g) { return g.files.length + g.subs.reduce((n, s) => n + s.files.length, 0); }

    function rerender() {
      const nested = pending.some((g) => g.subs.length);
      nestRow.hidden = !nested;
      if (!pending.length) {
        list.innerHTML = '<div style="opacity:.55;font-size:13px;padding:6px 2px;">No folders added yet.</div>';
      } else {
        list.innerHTML = pending.map((g, i) => {
          const plans = plansFor(g);
          const endings = plans.reduce((n, p) => n + p.endings.length, 0);
          const shape = plans.length > 1
            ? `${plans.length} stories`
            : (endings ? `1 story · ${endings} ending${endings === 1 ? '' : 's'}` : '1 story');
          return `
          <div style="display:flex;align-items:center;gap:10px;padding:7px 2px;">
            <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(g.name)}</span>
            <span style="opacity:.6;font-size:12px;flex-shrink:0;">${countFiles(g)} file${countFiles(g) === 1 ? '' : 's'} · ${shape}</span>
            <button type="button" data-rm="${i}" title="Remove" style="border:none;background:none;cursor:pointer;font-size:16px;opacity:.6;line-height:1;">×</button>
          </div>`;
        }).join('');
      }
      const stories = pending.reduce((n, g) => n + plansFor(g).length, 0);
      goBtn.disabled = !pending.length;
      goBtn.textContent = stories ? `Import ${stories} ${stories === 1 ? 'story' : 'stories'}` : 'Import';
    }

    // Add folders, keeping only those with media and skipping duplicates (by
    // name) already in the list.
    function addGroups(groups) {
      const clean = normalizeGroups(groups);
      let added = 0;
      for (const g of clean) {
        if (pending.some((p) => p.name === g.name)) continue;
        pending.push(g);
        added += 1;
      }
      rerender();
      if (!added && clean.length === 0) flashTarget('No photos or videos in there');
    }

    let flashTimer = null;
    function flashTarget(msg) {
      target.dataset.msg = target.dataset.msg || target.textContent;
      target.textContent = msg;
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => { target.innerHTML = 'Drop folders here, or <span style="text-decoration:underline;">click to add a folder</span>'; }, 2500);
    }

    list.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-rm]');
      if (rm) { pending.splice(Number(rm.dataset.rm), 1); rerender(); }
    });

    backdrop.querySelector('#importNestMode').addEventListener('click', (e) => {
      const a = e.target.closest('[data-mode]');
      if (!a) return;
      e.preventDefault();
      nestMode = a.dataset.mode;
      backdrop.querySelectorAll('#importNestMode a').forEach((el) => el.classList.toggle('active', el === a));
      rerender();
    });

    target.addEventListener('click', async () => { const g = await pickFolderGroups(); if (g) addGroups(g); });
    target.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; target.classList.add('drop-active'); });
    target.addEventListener('dragleave', () => target.classList.remove('drop-active'));
    target.addEventListener('drop', async (e) => {
      e.preventDefault();
      target.classList.remove('drop-active');
      const g = await groupsFromDrop(e);
      if (g) addGroups(g);
    });

    backdrop.addEventListener('click', close);
    card.addEventListener('click', (e) => e.stopPropagation());
    backdrop.querySelector('.dialog-cancel').addEventListener('click', close);
    goBtn.addEventListener('click', async () => {
      if (!pending.length) return;
      const picker = backdrop.querySelector('#importIntoFolder');
      const folderId = presetFolder || (picker && picker.value) || null;
      const plans = pending.flatMap(plansFor);
      close();
      await importGroups(plans, folderId);
    });
    document.addEventListener('keydown', onKey);

    dlg = { pending, addGroups };
    rerender();
    if (seedGroups) addGroups(seedGroups);
  }

  // Kept name for existing drop callers — funnel into the accumulating dialog.
  function confirmAndImport(groups) { openImportDialog(groups); }

  // plans: [{ name, files, label, endings: [{name, files}] }] — each plan makes
  // one private story named after the folder (files in name order, first photo
  // as the cover, filed into the chosen app folder), plus one extra story per
  // ending, attached to it and hidden from the library.
  async function importGroups(plans, folderId) {
    const allFiles = plans.flatMap((p) => p.files.concat(p.endings.flatMap((e) => e.files)));
    const eta = makeUploadEta(allFiles);
    let storyNo = 0;
    let storiesDone = 0, photosDone = 0; // totals for the completion notification
    let queuedAny = false; // files handed to the background queue
    const label = () => `Importing story ${storyNo}/${plans.length} · ${eta.text()}…`;
    const ticker = setInterval(() => show(label()), 1000);

    // Create one story and fill it. `parentId` set makes it an alternate ending
    // of that story instead of a library entry of its own. Returns its id, or
    // null if it could not be created (its files are still marked done so the
    // ETA stays honest).
    async function makeStory({ title, files, endingLabel, parentId }) {
      let id = null;
      try {
        const createRes = await fetch('/stories/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title,
            folder_id: parentId ? null : folderId, // endings aren't filed on their own
            parent_id: parentId || null,
            ending_label: endingLabel || null,
          }),
        });
        if (createRes.ok) id = (await createRes.json()).id;
      } catch (_) { /* fall through */ }
      if (!id) { files.forEach((f) => eta.fileDone(f)); return null; }

      // Hand the files to the background queue: they upload (in name order)
      // while you carry on, and the tray shows how far along each story is.
      if (files.length) {
        const batch = await UploadQueue.addBatch(id, title, files.map((file) => ({ file, ref: UploadQueue.newRef() })));
        if (batch) { files.forEach((f) => eta.fileDone(f)); queuedAny = true; return id; }
      }

      // Upload the folder's files, a couple at a time, remembering each media
      // id. One file can yield several (a PDF renders to one image per page),
      // so each slot holds a list, kept in file order for the reorder below.
      const ids = new Array(files.length).fill(null);
      const queue = files.map((file, idx) => ({ file, idx }));
      const worker = async () => {
        for (let it = queue.shift(); it; it = queue.shift()) {
          try {
            let res;
            // Photos/videos go browser → Google Drive (bypass the server);
            // anything else relays through the server as before.
            if (wantsDriveDirect(it.file)) {
              const df = await uploadToDrive(it.file, (sent) => eta.progress(it.file, sent));
              res = await fetch(`/stories/${id}/media/register-drive`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  drive_id: df.id,
                  file_name: it.file.name,
                  mime: it.file.type,
                  label: it.file.name.replace(/\.[^.]+$/, ''),
                }),
              });
            } else {
              const fd = new FormData();
              fd.append('file', it.file);
              fd.append('label', it.file.name.replace(/\.[^.]+$/, ''));
              res = await postFormWithProgress(`/stories/${id}/media`, fd, (sent) => eta.progress(it.file, sent));
            }
            if (res.ok) {
              const returned = ((await res.json()).items || []).map((x) => x.id).filter((x) => x != null);
              if (returned.length) ids[it.idx] = returned;
            }
          } catch (_) { /* skip failed file */ }
          eta.fileDone(it.file);
        }
      };
      await Promise.all(Array.from({ length: Math.min(2, files.length) }, worker));

      // Uploads finish out of order — persist the by-name order (a PDF's pages
      // stay contiguous, in page order, wherever the PDF sat among its siblings).
      const order = ids.filter(Boolean).flat();
      photosDone += order.length;
      if (order.length > 1) {
        await fetch(`/stories/${id}/media/reorder`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ order }),
        }).catch(() => {});
      }
      return id;
    }

    try {
      for (const p of plans) {
        storyNo += 1;
        show(label());
        const parentId = await makeStory({ title: p.name, files: p.files, endingLabel: p.label });
        if (!parentId) {
          // The story failed — its endings have nothing to hang off, so skip them.
          p.endings.forEach((e) => e.files.forEach((f) => eta.fileDone(f)));
          continue;
        }
        storiesDone += 1;
        for (const e of p.endings) {
          await makeStory({ title: e.name, files: e.files, endingLabel: e.name, parentId });
        }
      }
    } finally {
      clearInterval(ticker);
    }
    show('');
    // Record a bell notification summarising the import (like media uploads).
    // The page reloads next, so the persisted notification shows in the bell.
    // (Queued uploads send their own "N photos added" notifications as each
    // story finishes, so the summary is only for imports done right here.)
    if (storiesDone > 0 && !queuedAny) {
      try {
        await fetch('/stories/import/notify-complete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stories: storiesDone, photos: photosDone, folder_id: folderId }),
        });
      } catch (_) { /* best-effort; nothing to show if it fails */ }
    }
    location.reload(); // show the new stories
  }

  // Pull folder groups out of a drag-and-drop event: each dropped folder =
  // one group. Returns null when nothing droppable was there.
  async function groupsFromDrop(e) {
    const entries = Array.from(e.dataTransfer.items || [])
      .map((it) => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null))
      .filter((en) => en && en.isDirectory);
    if (!entries.length) return null;
    const groups = [];
    for (const d of entries) {
      const { files, subs } = await readDirShallow(d);
      groups.push({ name: d.name, files, subs });
    }
    return groups;
  }

  // Open the system folder picker for ONE folder and return its groups:
  // its subfolders each become a group, and loose files right inside it
  // become one group named after the folder itself. Returns null on cancel.
  // (The browser shows its own folder-access confirmation here — unavoidable
  // for browsing; drag-and-drop avoids it.)
  let pendingPickerResolve = null;
  async function pickFolderGroups() {
    if (!window.showDirectoryPicker) {
      // No File System Access API — fall back to <input webkitdirectory>, which
      // resolves asynchronously via its change handler below.
      if (!input) return null;
      return new Promise((resolve) => { pendingPickerResolve = resolve; input.click(); });
    }
    let dir;
    try {
      dir = await window.showDirectoryPicker();
    } catch (err) {
      if (err && err.name === 'AbortError') return null; // user cancelled
      if (!input) return null;
      return new Promise((resolve) => { pendingPickerResolve = resolve; input.click(); });
    }
    // One group for the picked folder, its sub-folders kept separate so they can
    // become endings (or separate stories — the dialog decides).
    const subs = [];
    const loose = [];
    for await (const entry of dir.values()) {
      if (entry.kind === 'directory') subs.push({ name: entry.name, files: await collectDirFiles(entry) });
      else { try { loose.push(await entry.getFile()); } catch (_) { /* unreadable */ } }
    }
    return [{ name: dir.name, files: loose, subs }];
  }

  // Button → open the accumulating import dialog.
  btn.addEventListener('click', () => openImportDialog());

  // Fallback <input webkitdirectory>: picks one parent folder; group each file
  // by the subfolder it sits in ("Parent/Sub/x.png" → "Sub"; files right inside
  // the parent group under the parent's name). Result goes back to whoever is
  // awaiting the picker, or opens the dialog directly.
  if (input) {
    input.addEventListener('change', async () => {
      // The picker can hand back more than one top-level folder (the input is
      // `multiple`), so key the groups off the first path segment: each selected
      // folder becomes its own story, and its direct sub-folders (segment two)
      // become that story's endings. One group per top-level folder — collapsing
      // them all into a single group merged separately-picked folders into one
      // story, losing the folder-per-story split.
      const files = Array.from(input.files || []);
      const roots = new Map(); // rootName → { files: File[], subs: Map<name, File[]> }
      const rootOf = (name) => {
        if (!roots.has(name)) roots.set(name, { files: [], subs: new Map() });
        return roots.get(name);
      };
      for (const f of files) {
        const seg = (f.webkitRelativePath || f.name).split('/').filter(Boolean);
        const r = rootOf(seg.length > 1 ? seg[0] : 'Import');
        if (seg.length > 2) {
          if (!r.subs.has(seg[1])) r.subs.set(seg[1], []);
          r.subs.get(seg[1]).push(f);
        } else {
          r.files.push(f);
        }
      }
      const groups = [...roots.entries()].map(([name, r]) => ({
        name,
        files: r.files,
        subs: [...r.subs.entries()].map(([sname, fs]) => ({ name: sname, files: fs })),
      }));
      input.value = '';
      if (pendingPickerResolve) { const r = pendingPickerResolve; pendingPickerResolve = null; r(groups); }
      else openImportDialog(groups); // input used directly (no dialog awaiting)
    });
  }

  // Drag & drop: each dropped folder becomes a story (no prompt at all).
  if (zone) {
    let depth = 0;
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    zone.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth += 1;
      zone.classList.add('drop-active');
    });
    zone.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    zone.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) zone.classList.remove('drop-active');
    });
    zone.addEventListener('drop', async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      zone.classList.remove('drop-active');
      const groups = await groupsFromDrop(e);
      if (!groups) return;
      show('Reading folders…');
      await confirmAndImport(groups);
    });
  }
}

// Upload photos/videos into a folder (folderId '' = no folder), two at a time,
// big videos straight to Google Drive. `show(text)` reports progress. Resolves
// to the number uploaded.
// With the background queue available, the files are handed to it and this
// resolves at once to { batch } — the upload carries on across pages.
async function uploadMediaFiles(files, folderId, show, title) {
  const batch = await UploadQueue.addLibraryBatch(folderId || '', title || 'Your library', files.map((file) => ({ file, ref: UploadQueue.newRef() })));
  if (batch) return { batch };
  const eta = makeUploadEta(files);
  let done = 0;
  let uploaded = 0;
  const label = () => `Uploading ${Math.min(done + 1, files.length)}/${files.length} · ${eta.text()}…`;
  const ticker = setInterval(() => show(label()), 1000);
  try {
    const queue = files.slice();
    const worker = async () => {
      for (let file = queue.shift(); file; file = queue.shift()) {
        show(label());
        try {
          let res;
          if (wantsDriveDirect(file)) {
            const df = await uploadToDrive(file, (sent) => eta.progress(file, sent));
            res = await fetch('/gallery/register-drive', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ drive_id: df.id, file_name: file.name, mime: file.type, folder_id: folderId || '' }),
            });
          } else {
            const fd = new FormData();
            fd.append('file', file);
            if (folderId) fd.append('folder_id', folderId);
            res = await postFormWithProgress('/gallery', fd, (sent) => eta.progress(file, sent));
          }
          if (res.ok) uploaded += 1;
        } catch (_) { /* skip failed file */ }
        eta.fileDone(file);
        done += 1;
      }
    };
    await Promise.all(Array.from({ length: Math.min(2, files.length) }, worker));
  } finally {
    clearInterval(ticker);
  }
  show('');
  return uploaded;
}

function formatDuration(secs) {
  secs = Math.max(1, Math.round(secs));
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  if (m < 60) return secs % 60 ? `${m}m ${secs % 60}s` : `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

// ── Editor media: upload / remove / reorder / bulk select ───────────────────
// One editor page can hold several of these grids — the story's own photos and
// one per alternate ending edited inline below them — so every control is
// looked up inside its own section rather than by a page-wide id.
function initMedia() {
  document.querySelectorAll('[data-media-section]').forEach(initMediaSection);
}

function initMediaSection(section) {
  const grid = section.querySelector('.media-grid');
  if (!grid) return;
  const bookId = grid.dataset.book;
  const input = section.querySelector('[data-media-input]');
  const addBtn = section.querySelector('[data-add-media]');
  const addTile = section.querySelector('[data-add-tile]');
  // Only the story's own grid renames an untitled story after a dropped folder;
  // an ending's grid leaves the story's title alone.
  const isPrimary = section.dataset.primary === '1';

  function trigger() { input.click(); }
  if (addBtn) addBtn.addEventListener('click', trigger);
  if (addTile) addTile.addEventListener('click', trigger);

  const progress = section.querySelector('[data-upload-progress]');
  function showProgress(done, total, eta) {
    if (!progress) return;
    if (total <= 0) { progress.hidden = true; progress.textContent = ''; return; }
    progress.hidden = false;
    progress.textContent = `Uploading ${done}/${total}${eta ? ` · ${eta.text()}` : ''}…`;
  }

  // Upload a list of files, a few at a time. When folderName is set, an
  // untitled story is renamed after it (mirrored on the server via set_title).
  // Placeholder tiles are created in file order as uploads start and replaced
  // in place, so the grid keeps the sorted order even when uploads finish out
  // of order; saveOrder() at the end makes the server match the grid.
  const UPLOAD_CONCURRENCY = 2;
  async function uploadList(files, folderName) {
    if (!files.length) return;
    if (folderName) applyFolderTitle(folderName);
    const total = files.length;
    const eta = makeUploadEta(files);
    // Keep a copy in the upload tray's queue so the rest still uploads if you
    // move to another page (the tray carries on from wherever you are).
    const setTitleAll = (folderName && isPrimary) ? folderName : '';
    const refs = new Map();
    files.forEach((f) => { const r = UploadQueue.newRef(); refs.set(f, r); UploadQueue.claim(r); });
    const titleNow = (document.getElementById('titleInput') || {}).value || setTitleAll || 'Story';
    const stored = refs.size ? UploadQueue.addBatch(bookId, setTitleAll || titleNow, files.filter((f) => refs.has(f)).map((f) => ({ file: f, ref: refs.get(f), setTitle: setTitleAll }))) : Promise.resolve(null);
    let done = 0;
    let failed = 0;
    // Tick every second so the time-left estimate counts down between files.
    const ticker = setInterval(() => showProgress(Math.min(done + 1, total), total, eta), 1000);
    try {
      const queue = files.slice();
      const worker = async () => {
        for (let file = queue.shift(); file; file = queue.shift()) {
          showProgress(Math.min(done + 1, total), total, eta);
          const ref = refs.get(file);
          const good = await uploadFile(file, Object.assign((folderName && isPrimary) ? { setTitle: folderName } : {}, ref ? { uploadRef: ref } : {}), (sent) => { eta.progress(file, sent); UploadQueue.progress(ref, sent); });
          if (good !== false && ref) stored.then(() => UploadQueue.markDone(ref));
          if (good === false) failed += 1;
          eta.fileDone(file);
          done += 1;
        }
      };
      await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, total) }, worker));
    } finally {
      clearInterval(ticker);
    }
    showProgress(0, 0);
    refreshOrders();
    if (total > 1) await saveOrder();
    // One bell notification per batch (skip trivial single-photo adds).
    if (total > 1) notifyUploadComplete(`/stories/${bookId}/media/notify-complete`, total - failed);
  }

  // Natural file-name sort: 1,2,…,10 (not 1,10,2); non-numeric names fall to A–Z.
  function sortByName(files) {
    return files.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  }

  if (input) {
    input.addEventListener('change', async () => {
      await uploadList(Array.from(input.files || []), '');
      input.value = '';
    });
  }

  // Folder upload via the picker — pulls out images, sorts by name, titles an
  // untitled story after the folder.
  const folderBtn = section.querySelector('[data-add-folder]');
  const folderInput = section.querySelector('[data-folder-input]');
  if (folderBtn && folderInput) folderBtn.addEventListener('click', () => pickFolder());
  if (folderInput) {
    folderInput.addEventListener('change', async () => {
      const all = Array.from(folderInput.files || []);
      const images = sortByName(all.filter((f) => (f.type || '').startsWith('image/')));
      await uploadList(images, folderNameOf(all[0]));
      folderInput.value = '';
    });
  }

  // Where the File System Access API exists (Chrome/Edge over https), use the
  // system directory picker — its lightweight "view files" permission replaces
  // the scary "Upload N files to this site?" dialog that <input webkitdirectory>
  // triggers. Other browsers fall back to that input.
  async function pickFolder() {
    if (!window.showDirectoryPicker) return folderInput.click();
    let dir;
    try {
      dir = await window.showDirectoryPicker();
    } catch (err) {
      if (err && err.name === 'AbortError') return; // user cancelled the picker
      return folderInput.click(); // API blocked (e.g. plain-http) — classic picker
    }
    const files = await collectDirFiles(dir);
    const images = sortByName(files.filter((f) => (f.type || '').startsWith('image/')));
    await uploadList(images, dir.name);
  }

  // Top folder segment of a webkitdirectory file path ("Folder/img.png" → "Folder").
  function folderNameOf(file) {
    const rel = (file && file.webkitRelativePath) || '';
    const seg = rel.split('/').filter(Boolean);
    return seg.length > 1 ? seg[0] : '';
  }

  // Mirror the server: only rename a story that still has its default title.
  function applyFolderTitle(name) {
    if (!name || !isPrimary) return;
    const titleInput = document.getElementById('titleInput');
    if (!titleInput) return;
    const cur = (titleInput.value || '').trim();
    if (cur === '' || /^untitled (story|novel)$/i.test(cur)) {
      titleInput.value = name;
      const coverTitle = document.getElementById('coverTitle');
      if (coverTitle) coverTitle.textContent = name;
    }
  }

  const dropzone = grid.closest('.panel') || grid;
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');

  dropzone.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth += 1;
    dropzone.classList.add('drop-active');
  });
  dropzone.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  dropzone.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropzone.classList.remove('drop-active');
  });
  dropzone.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dropzone.classList.remove('drop-active');

    const items = Array.from(e.dataTransfer.items || []);
    const entries = items.map((it) => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null)).filter(Boolean);

    // A single dropped folder names the story after itself.
    let folderName = '';
    if (entries.length === 1 && entries[0].isDirectory) folderName = entries[0].name;

    let files;
    if (entries.length) {
      const collected = (await Promise.all(entries.map(readEntryFiles))).flat();
      files = sortByName(collected.filter((f) => (f.type || '').startsWith('image/')));
    } else {
      // Browsers without the entries API: fall back to the flat file list.
      files = sortByName(Array.from(e.dataTransfer.files || []).filter((f) => (f.type || '').startsWith('image/')));
    }
    await uploadList(files, folderName);
  });

  async function uploadFile(file, opts = {}, onProgress) {
    const tile = makeUploadingTile(file);
    grid.insertBefore(tile, addTile);
    try {
      let res;
      if (wantsDriveDirect(file)) {
        const df = await uploadToDrive(file, onProgress);
        res = await fetch(`/stories/${bookId}/media/register-drive`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            drive_id: df.id,
            file_name: file.name,
            mime: file.type,
            label: file.name.replace(/\.[^.]+$/, ''),
            set_title: opts.setTitle || '',
            upload_ref: opts.uploadRef || '',
          }),
        });
      } else {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('label', file.name.replace(/\.[^.]+$/, ''));
        if (opts.setTitle) fd.append('set_title', opts.setTitle);
        if (opts.uploadRef) fd.append('upload_ref', opts.uploadRef);
        res = await postFormWithProgress(`/stories/${bookId}/media`, fd, onProgress);
      }
      if (!res.ok) {
        let msg = 'Upload failed';
        try { const j = await res.json(); if (j && j.error) msg = j.error; } catch (_) { /* non-JSON */ }
        throw new Error(msg);
      }
      const data = await res.json();
      const items = data.items || (data.id ? [data] : []);
      if (!items.length) throw new Error('No media returned');
      // One upload can yield several tiles (e.g. a PDF → one image per page).
      const tiles = items.map(makeTile);
      tile.replaceWith(tiles[0]);
      for (let k = 1; k < tiles.length; k++) tiles[k - 1].after(tiles[k]);
      items.forEach((m) => bindTile(grid.querySelector(`[data-media-id="${m.id}"]`)));
      refreshOrders();
      return true;
    } catch (err) {
      tile.classList.remove('uploading');
      tile.classList.add('failed');
      const nameEl = tile.querySelector('.media-name');
      const msg = (err && err.message) ? err.message.replace(/^Upload failed:\s*/, '') : 'Upload failed';
      if (nameEl) { nameEl.textContent = msg; nameEl.title = msg; }
      setTimeout(() => tile.remove(), 4000);
      return false;
    }
  }

  // Placeholder tile shown while a file uploads: instant local preview for
  // images, dimmed under a spinner overlay until the server responds.
  function makeUploadingTile(file) {
    const el = document.createElement('div');
    el.className = 'media-tile uploading';
    const isImg = file.type && file.type.startsWith('image/');
    const previewUrl = isImg ? URL.createObjectURL(file) : '';
    el.innerHTML =
      '<div class="media-thumb">' +
        (previewUrl ? `<img class="upload-preview" src="${previewUrl}" alt="" draggable="false">` : '') +
        '<div class="upload-overlay"><span class="spinner"></span></div>' +
      '</div>' +
      `<div class="media-name">Uploading ${escapeHtml(file.name)}…</div>`;
    if (previewUrl) {
      const img = el.querySelector('.upload-preview');
      img.addEventListener('load', () => URL.revokeObjectURL(previewUrl));
    }
    return el;
  }

  function thumbInner(m) {
    if (m.kind === 'photo') return `<img src="/media/${m.id}?w=640" alt="" draggable="false">`;
    if (m.kind === 'video') return `<video src="/media/${m.id}#t=0.1" muted preload="metadata"></video>`;
    return `<span class="media-kind">${escapeHtml((m.kind || 'file').toUpperCase())}</span>`;
  }

  function makeTile(m) {
    const el = document.createElement('div');
    el.className = 'media-tile';
    el.dataset.mediaId = m.id;
    el.innerHTML = `
      <div class="media-thumb">
        <span class="tile-check" aria-hidden="true">✓</span>
        <select class="media-order" aria-label="Position"></select>
        <button type="button" class="media-remove" data-remove="${m.id}" title="Remove">×</button>
        ${thumbInner(m)}
      </div>
      <div class="media-name">${escapeHtml(m.label || m.file_name || 'Untitled')}</div>`;
    return el;
  }

  // Number-based reorder — each tile carries a position dropdown (1..n). Picking
  // a new number moves that image there and shifts the rest to make room, e.g.
  // changing image 5 to 2 pushes the old 2→3, 3→4, 4→5. Far friendlier on
  // touch than dragging, and works identically on every device.
  function orderableTiles() {
    // Tiles still uploading / failed have no media id and don't take a slot.
    return [...grid.querySelectorAll('.media-tile:not(.uploading):not(.failed)')];
  }

  function bindTile(tile) {
    if (!tile) return;
    const removeBtn = tile.querySelector('[data-remove]');
    if (removeBtn) {
      removeBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = removeBtn.dataset.remove;
        await fetch(`/stories/${bookId}/media/${id}/delete`, { method: 'POST' });
        flipMove(() => tile.remove());
        refreshOrders();
        saveOrder();
      });
    }
  }

  // Point every tile's dropdown at its current slot, rebuilding the 1..n option
  // list whenever the number of images changes.
  function refreshOrders() {
    const tiles = orderableTiles();
    const n = tiles.length;
    tiles.forEach((tile, i) => {
      const sel = tile.querySelector('.media-order');
      if (!sel) return;
      if (sel.options.length !== n) {
        const frag = document.createDocumentFragment();
        for (let k = 1; k <= n; k++) {
          const o = document.createElement('option');
          o.value = String(k);
          o.textContent = String(k);
          frag.appendChild(o);
        }
        sel.replaceChildren(frag);
      }
      sel.value = String(i + 1);
    });
  }

  // Move a tile to a new 0-based slot, shifting the others, then persist.
  function moveTile(tile, toIndex) {
    const tiles = orderableTiles();
    const from = tiles.indexOf(tile);
    if (from < 0) return;
    toIndex = Math.max(0, Math.min(toIndex, tiles.length - 1));
    if (from === toIndex) return;
    tiles.splice(from, 1);
    tiles.splice(toIndex, 0, tile);
    flipMove(() => tiles.forEach((t) => grid.insertBefore(t, addTile)));
    refreshOrders();
    saveOrder();
  }

  grid.addEventListener('change', (e) => {
    const sel = e.target.closest('.media-order');
    if (!sel) return;
    const tile = sel.closest('.media-tile');
    if (tile) moveTile(tile, parseInt(sel.value, 10) - 1);
  });

  // FLIP: smoothly slide the tiles to their new spots when the order changes.
  function flipMove(mutate) {
    const tiles = [...grid.querySelectorAll('.media-tile')];
    const first = new Map();
    tiles.forEach((t) => first.set(t, t.getBoundingClientRect()));
    mutate();
    [...grid.querySelectorAll('.media-tile')].forEach((t) => {
      const f = first.get(t);
      if (!f) return;
      const l = t.getBoundingClientRect();
      const dx = f.left - l.left;
      const dy = f.top - l.top;
      if (!dx && !dy) return;
      t.style.transition = 'none';
      t.style.transform = `translate(${dx}px, ${dy}px)`;
      requestAnimationFrame(() => {
        t.style.transition = 'transform .18s ease';
        t.style.transform = '';
      });
    });
  }

  async function saveOrder() {
    const ids = orderableTiles().map((t) => t.dataset.mediaId).filter(Boolean);
    await fetch(`/stories/${bookId}/media/reorder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order: ids }),
    });
  }

  // ── Select mode: tick several tiles and clear them out in one go ──────────
  // Removing a bad batch one ✕ at a time is nobody's idea of an afternoon.
  const selectBtn = section.querySelector('[data-select-media]');
  const selectBar = section.querySelector('[data-select-bar]');
  if (selectBtn && selectBar) {
    const countEl = selectBar.querySelector('[data-select-count]');
    const deleteBtn = selectBar.querySelector('[data-select-delete]');
    const allBtn = selectBar.querySelector('[data-select-all]');
    const selected = () => [...grid.querySelectorAll('.media-tile.selected')];

    function update() {
      const n = selected().length;
      if (countEl) countEl.textContent = `${n} ${n === 1 ? 'item' : 'items'} selected`;
      if (deleteBtn) deleteBtn.disabled = !n;
      if (allBtn) allBtn.textContent = n && n === orderableTiles().length ? 'Select none' : 'Select all';
    }
    function exitSelect() {
      grid.classList.remove('select-mode');
      selected().forEach((t) => t.classList.remove('selected'));
      selectBar.hidden = true;
      selectBtn.classList.remove('on');
    }

    selectBtn.addEventListener('click', () => {
      if (grid.classList.contains('select-mode')) return exitSelect();
      grid.classList.add('select-mode');
      selectBar.hidden = false;
      selectBtn.classList.add('on');
      update();
    });
    selectBar.querySelector('[data-select-cancel]').addEventListener('click', exitSelect);
    if (allBtn) allBtn.addEventListener('click', () => {
      const tiles = orderableTiles();
      const all = selected().length === tiles.length;
      tiles.forEach((t) => t.classList.toggle('selected', !all));
      update();
    });

    // Capture phase: in select mode a click ticks the tile instead of reaching
    // the order dropdown or the per-tile ✕ underneath it.
    grid.addEventListener('click', (e) => {
      if (!grid.classList.contains('select-mode')) return;
      const tile = e.target.closest('.media-tile');
      if (!tile || tile.classList.contains('uploading') || tile.classList.contains('failed')) return;
      e.preventDefault();
      e.stopPropagation();
      tile.classList.toggle('selected');
      update();
    }, true);

    if (deleteBtn) deleteBtn.addEventListener('click', () => {
      const tiles = selected();
      if (!tiles.length) return;
      const n = tiles.length;
      openDialog({
        title: 'Remove media?',
        body: `Remove ${n} ${n === 1 ? 'item' : 'items'} from this story? This can’t be undone.`,
        confirmLabel: 'Remove',
        danger: true,
        onConfirm: async () => {
          deleteBtn.disabled = true;
          const ids = tiles.map((t) => t.dataset.mediaId).filter(Boolean);
          try {
            const res = await fetch(`/stories/${bookId}/media/bulk-delete`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ids }),
            });
            if (!res.ok) throw new Error('failed');
            flipMove(() => tiles.forEach((t) => t.remove()));
            refreshOrders();
            await saveOrder();
            exitSelect();
            showToast(`${n} ${n === 1 ? 'item' : 'items'} removed ✓`);
          } catch (_) {
            showToast('Could not remove those — please try again', 'error');
          } finally {
            deleteBtn.disabled = false;
          }
        },
      });
    });
  }

  orderableTiles().forEach(bindTile);
  refreshOrders();
}

// ── Editor: alternate endings edited in place ───────────────────────────────
// Each ending is a fold-out card holding its name and its own photo grid. They
// start shut so a story with a dozen endings doesn't fetch every thumbnail at
// once; the name typed inside keeps the card's header honest.
function initEndingCards() {
  document.querySelectorAll('[data-ending-card]').forEach((card) => {
    const head = card.querySelector('[data-ending-toggle]');
    const body = card.querySelector('.ending-card-body');
    const label = card.querySelector('[data-ending-label]');
    const title = card.querySelector('[data-ending-title]');
    if (!head || !body) return;

    const open = (want) => {
      body.hidden = !want;
      card.classList.toggle('open', want);
      head.setAttribute('aria-expanded', want ? 'true' : 'false');
    };
    head.addEventListener('click', () => open(body.hidden));

    if (label && title) {
      const fallback = title.textContent;
      label.addEventListener('input', () => { title.textContent = label.value.trim() || fallback; });
    }

    // "Edit this ending" in the reader links straight to this card.
    if (card.id && window.location.hash === '#' + card.id) {
      open(true);
      requestAnimationFrame(() => card.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    }
  });
}

// ── Editor: don't leave empty "Untitled story" drafts behind ──────────────────
// "New story" creates the story at once. If it's left without ever being saved
// and with nothing in it, tell the server as the page closes; the server only
// removes it when it's still unsaved and truly empty (no photos, endings, text).
function initEmptyDraftCleanup() {
  const form = document.getElementById('editorForm');
  if (!form || form.dataset.draft !== '1' || !form.dataset.book) return;
  let saving = false;
  form.addEventListener('submit', () => { saving = true; });
  window.addEventListener('pagehide', () => {
    if (saving || window.__edKeepDraft || !navigator.sendBeacon) return;
    navigator.sendBeacon(`/stories/${form.dataset.book}/discard-empty`);
  });
}

// ── Editor: endings built from inside the story ─────────────────────────────
// The story's photos are what every reader sees; each ending column is a child
// book. Cutting, moving, joining and splitting happen at once on the server,
// then the page reloads. Fields not yet saved (title, names, visibility…) are
// kept across that reload so nothing typed is lost.
function initEndingsBoard() {
  const board = document.querySelector('[data-endings-board]');
  const form = document.getElementById('editorForm');
  if (!board || !form) return;
  const parentId = board.dataset.parent;
  const DRAFT = 'editorDraft:' + parentId;

  // Restore what was typed before a structural change reloaded the page.
  try {
    const raw = sessionStorage.getItem(DRAFT);
    if (raw) {
      sessionStorage.removeItem(DRAFT);
      const d = JSON.parse(raw);
      Object.keys(d.fields || {}).forEach((name) => {
        const els = form.querySelectorAll(`[name="${CSS.escape(name)}"]`);
        els.forEach((el) => {
          if (el.type === 'radio') {
            if (el.value === d.fields[name] && !el.checked) { const lab = el.closest('label'); if (lab) lab.click(); else el.checked = true; }
          } else if (el.type === 'checkbox') el.checked = (d.checked || []).includes(name + '=' + el.value);
          else if (el.type !== 'hidden' && el.type !== 'file') { el.value = d.fields[name]; el.dispatchEvent(new Event('input', { bubbles: true })); }
        });
      });
      if (d.scroll) requestAnimationFrame(() => { const c = document.querySelector('.content'); if (c) c.scrollTop = d.scroll; else window.scrollTo(0, d.scroll); });
      if (d.toast) setTimeout(() => showToast(d.toast), 200);
      if (d.flash) requestAnimationFrame(() => { const el = document.getElementById('ending' + d.flash); if (el) { el.classList.add('ed-flash'); el.scrollIntoView({ block: 'nearest', inline: 'center' }); } });
    }
  } catch (_) { /* nothing saved */ }

  function reloadKeeping(toast, flash) {
    const fields = {}; const checked = [];
    form.querySelectorAll('input[name], textarea[name], select[name]').forEach((el) => {
      if (el.type === 'radio') { if (el.checked) fields[el.name] = el.value; }
      else if (el.type === 'checkbox') { if (el.checked) checked.push(el.name + '=' + el.value); fields[el.name] = ''; }
      else if (el.type !== 'hidden' && el.type !== 'file') fields[el.name] = el.value;
    });
    const c = document.querySelector('.content');
    try { sessionStorage.setItem(DRAFT, JSON.stringify({ fields, checked, toast, flash, scroll: c ? c.scrollTop : window.scrollY })); } catch (_) { /* ok */ }
    window.__edKeepDraft = true;
    window.location.reload();
  }

  async function post(url, body) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong — please try again.');
    return data;
  }
  const endingCount = () => board.querySelectorAll('.ed-lane:not(.ed-new)').length;

  // Move media ids to 'story', an ending id, or 'new' (asks for a name).
  function move(ids, to, opts) {
    opts = opts || {};
    const go = async (label) => {
      try {
        const d = await post(`/stories/${parentId}/endings/move`, { media_ids: ids, to, label });
        const n = ids.length;
        const what = `${n} ${n === 1 ? 'item' : 'items'}`;
        reloadKeeping(to === 'new' ? (n ? `New ending “${d.label}” made from ${what}` : `Empty ending “${d.label}” added`) : (to === 'story' ? `Moved ${what} back to the story` : `Moved ${what}`), d.to);
      } catch (e) { showToast(e.message, 'error', 3600); }
    };
    if (to !== 'new') return go();
    openDialog({
      title: opts.title || 'New ending',
      body: opts.body || '',
      label: 'Name this ending',
      value: 'Ending ' + (endingCount() + 1),
      confirmLabel: opts.confirm || 'Make ending',
      onConfirm: (label) => go(label),
      onCancel: opts.onCancel,
    });
  }

  // Select-bar buttons: Make into an ending / Move to … / Move back to story.
  document.querySelectorAll('[data-media-section] [data-move-to]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const section = btn.closest('[data-media-section]');
      const ids = [...section.querySelectorAll('.media-tile.selected')].map((t) => t.dataset.mediaId).filter(Boolean);
      if (!ids.length) { showToast('Tick some photos first', 'error'); return; }
      const n = ids.length;
      move(ids, btn.dataset.moveTo, { body: `${n} ${n === 1 ? 'item moves' : 'items move'} into a new ending.` });
    });
  });

  // ✂ Cut here on every story photo after the first (tiles added by an upload too).
  const storySection = document.querySelector('[data-media-section][data-ending-target="story"]');
  const storyGrid = storySection && storySection.querySelector('.media-grid');
  function storyTiles() { return storyGrid ? [...storyGrid.querySelectorAll('.media-tile[data-media-id]')].filter((t) => !t.classList.contains('uploading')) : []; }
  function decorate() {
    storyTiles().forEach((tile, i) => {
      const thumb = tile.querySelector('.media-thumb');
      let cut = tile.querySelector('.ed-cut');
      if (i === 0) { if (cut) cut.remove(); return; }
      if (!cut && thumb) {
        cut = document.createElement('button');
        cut.type = 'button';
        cut.className = 'ed-cut';
        cut.textContent = '✂ Cut here';
        cut.title = 'This photo and everything after it become a new ending';
        thumb.appendChild(cut);
      }
    });
    document.querySelectorAll('[data-media-section][data-ending-target] .media-tile[data-media-id]').forEach((t) => { t.draggable = true; });
  }
  decorate();
  if (storyGrid) new MutationObserver(decorate).observe(storyGrid, { childList: true });
  if (storyGrid) storyGrid.addEventListener('click', (e) => {
    const cut = e.target.closest('.ed-cut');
    if (!cut) return;
    e.preventDefault(); e.stopPropagation();
    const tiles = storyTiles();
    const at = tiles.indexOf(cut.closest('.media-tile'));
    if (at < 1) return;
    const after = tiles.slice(at);
    after.forEach((t, k) => { t.classList.add('ed-cut-preview'); if (!k) t.classList.add('ed-cut-first'); });
    const clear = () => after.forEach((t) => t.classList.remove('ed-cut-preview', 'ed-cut-first'));
    move(after.map((t) => t.dataset.mediaId), 'new', {
      title: 'Cut here?',
      body: `Photos ${at + 1}–${tiles.length} (${after.length}) leave the story and become a new ending. Everything before stays the same for every reader.`,
      confirm: '✂ Cut into an ending',
      onCancel: clear,
    });
  }, true);

  // New-ending column.
  const q = (sel) => board.querySelector(sel);
  if (q('[data-new-ending]')) q('[data-new-ending]').addEventListener('click', () => move([], 'new', { body: 'Add media or drop a folder into it after.' }));
  if (q('[data-cut-hint]')) q('[data-cut-hint]').addEventListener('click', () => {
    if (!storySection) return;
    storySection.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const tiles = storyTiles();
    if (tiles.length < 2) { showToast('Add at least two photos to the story first', 'error'); return; }
    showToast('Hover the first photo of the ending and click ✂ Cut here');
    tiles.slice(1).forEach((t) => t.classList.add('ed-hint'));
    const last = tiles[tiles.length - 1].querySelector('.ed-cut');
    if (last) { last.style.opacity = '1'; last.style.transform = 'none'; setTimeout(() => { last.style.opacity = ''; last.style.transform = ''; }, 4000); }
  });
  if (q('[data-tick-hint]')) q('[data-tick-hint]').addEventListener('click', () => {
    if (!storySection) return;
    storySection.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const sel = storySection.querySelector('[data-select-media]');
    if (sel && !storySection.querySelector('.media-grid.select-mode')) sel.click();
    showToast('Tick photos, then press ✂ Make into an ending');
  });
  if (q('[data-show-merge]')) q('[data-show-merge]').addEventListener('click', () => {
    const panel = document.getElementById('mergePanel');
    if (!panel) return;
    panel.hidden = !panel.hidden;
    if (!panel.hidden) panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  // ⋯ menu: join back / split out.
  board.querySelectorAll('[data-join]').forEach((b) => b.addEventListener('click', () => {
    const lane = b.closest('.ed-lane');
    const name = (lane.querySelector('.ed-lane-name').value || lane.querySelector('.ed-lane-name').placeholder).trim();
    openDialog({
      title: `Join “${name}” back into the story?`,
      body: 'Its photos go back onto the end of the story and the ending tab is removed.',
      confirmLabel: 'Join back',
      onConfirm: async () => { try { await post(`/stories/${parentId}/endings/${b.dataset.join}/join`); reloadKeeping(`“${name}” joined back into the story`); } catch (e) { showToast(e.message, 'error', 3600); } },
    });
  }));
  board.querySelectorAll('[data-split]').forEach((b) => b.addEventListener('click', () => {
    const lane = b.closest('.ed-lane');
    const name = (lane.querySelector('.ed-lane-name').value || lane.querySelector('.ed-lane-name').placeholder).trim();
    openDialog({
      title: `Split “${name}” out?`,
      body: 'It becomes a story of its own in your library, with its photos.',
      confirmLabel: 'Split out',
      onConfirm: async () => { try { await post(`/stories/${parentId}/endings/${b.dataset.split}/split`); reloadKeeping(`“${name}” is its own story again`); } catch (e) { showToast(e.message, 'error', 3600); } },
    });
  }));
  document.addEventListener('click', (e) => { board.querySelectorAll('.ed-more[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; }); });

  // Drag photos (and any ticked with them) between the story and ending columns.
  const TYPE = 'application/x-memoire-media';
  let dragFrom = null;
  document.addEventListener('dragstart', (e) => {
    const tile = e.target.closest && e.target.closest('[data-ending-target] .media-tile[data-media-id]');
    if (!tile) return;
    const section = tile.closest('[data-ending-target]');
    const picked = tile.classList.contains('selected') ? [...section.querySelectorAll('.media-tile.selected')] : [tile];
    dragFrom = section.dataset.endingTarget;
    e.dataTransfer.setData(TYPE, JSON.stringify(picked.map((t) => t.dataset.mediaId)));
    e.dataTransfer.effectAllowed = 'move';
  });
  document.addEventListener('dragend', () => { dragFrom = null; document.querySelectorAll('.ed-drop').forEach((el) => el.classList.remove('ed-drop')); });
  const dropTarget = (e) => {
    const zone = e.target.closest && e.target.closest('.ed-story, .ed-lane:not(.ed-new)');
    if (!zone || !dragFrom) return null;
    const section = zone.querySelector('[data-ending-target]');
    if (!section || section.dataset.endingTarget === dragFrom) return null;
    return { zone, to: section.dataset.endingTarget };
  };
  document.addEventListener('dragover', (e) => {
    if (!Array.from(e.dataTransfer.types || []).includes(TYPE)) return;
    const t = dropTarget(e);
    document.querySelectorAll('.ed-drop').forEach((el) => { if (!t || el !== t.zone) el.classList.remove('ed-drop'); });
    if (!t) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    t.zone.classList.add('ed-drop');
  });
  document.addEventListener('drop', (e) => {
    if (!Array.from(e.dataTransfer.types || []).includes(TYPE)) return;
    const t = dropTarget(e);
    if (!t) return;
    e.preventDefault();
    let ids = [];
    try { ids = JSON.parse(e.dataTransfer.getData(TYPE)); } catch (_) { /* none */ }
    t.zone.classList.remove('ed-drop');
    if (ids.length) move(ids, t.to);
  });
}

// ── Folder view: sort a folder's stories, remembered per folder ─────────────
// The choice is stored under folderSort:<id>, so each folder keeps its own
// sort and it survives refresh/return.
function initFolderSort() {
  const grid = document.getElementById('folderStories');
  const select = document.getElementById('folderSortSelect');
  if (!grid || !select) return;
  const KEY = 'folderSort:' + grid.dataset.folder;

  function apply(mode) {
    const cards = Array.from(grid.querySelectorAll('.cover-card'));
    const dateDesc = (a, b) => (b.dataset.date || '').localeCompare(a.dataset.date || ''); // newest first
    const name = (a, b) => (a.dataset.title || '').localeCompare(b.dataset.title || '', undefined, { numeric: true, sensitivity: 'base' });
    let cmp;
    if (mode === 'oldest') cmp = (a, b) => dateDesc(b, a);
    else if (mode === 'az') cmp = name;
    else if (mode === 'za') cmp = (a, b) => name(b, a);
    else if (mode === 'fav') cmp = (a, b) => (Number(b.dataset.fav) - Number(a.dataset.fav)) || dateDesc(a, b);
    else cmp = dateDesc; // 'latest'
    cards.sort(cmp).forEach((c) => grid.appendChild(c)); // re-append in new order
  }

  let saved = 'latest';
  try { saved = localStorage.getItem(KEY) || 'latest'; } catch (_) { /* private mode */ }
  select.value = saved;
  apply(saved);

  select.addEventListener('change', () => {
    apply(select.value);
    try { localStorage.setItem(KEY, select.value); } catch (_) { /* ignore */ }
  });
}

// ── Reader: grid/list toggle, photos per row, and loading in batches ───────
// List or grid is remembered in localStorage. In grid view "Per row" picks how
// many photos share a row: 5–10 on a computer, 2–5 on a phone, each remembered
// separately. A big story shows about 40 photos at a time with "Show more",
// always rounded to whole rows so the last row before the button is full.
const READER_BATCH = 40;
function initReaderFigs() {
  // A story with alternate endings renders several galleries — its own and one
  // per ending. One toggle drives them all.
  const galleries = Array.from(document.querySelectorAll('.reader-figs'));
  const toggle = document.getElementById('figsView');
  if (!galleries.length || !toggle) return;
  const KEY = 'readerFigsView';
  const buttons = toggle.querySelectorAll('button[data-view]');
  const colsBox = document.getElementById('figsCols');
  const colButtons = colsBox ? [...colsBox.querySelectorAll('button[data-cols]')] : [];
  const phoneMq = window.matchMedia('(max-width: 640px)');
  const range = () => (phoneMq.matches ? { min: 2, max: 5, def: 3, key: 'readerCols:phone' } : { min: 5, max: 10, def: 5, key: 'readerCols:desk' });
  const batched = !!document.querySelector('#readerCol.wide');
  let view = 'list';
  try { if (localStorage.getItem(KEY) === 'grid') view = 'grid'; } catch (_) { /* ignore */ }

  function cols() {
    const r = range();
    let n = r.def;
    try { n = parseInt(localStorage.getItem(r.key), 10) || r.def; } catch (_) { /* ignore */ }
    return Math.min(r.max, Math.max(r.min, n));
  }

  // Show the first `shown` figures, rounded up to a full row.
  function layoutBatch(figs) {
    if (!batched) return;
    const all = [...figs.querySelectorAll(':scope > figure')];
    if (figs._shown == null) figs._shown = READER_BATCH;
    const perRow = view === 'grid' ? cols() : 1;
    const lim = Math.min(all.length, Math.ceil(figs._shown / perRow) * perRow);
    all.forEach((f, i) => { f.hidden = i >= lim; });
    let more = figs.nextElementSibling && figs.nextElementSibling.classList.contains('rd-more') ? figs.nextElementSibling : null;
    if (lim >= all.length) { if (more) more.remove(); return; }
    if (!more) {
      more = document.createElement('div');
      more.className = 'rd-more';
      more.innerHTML = '<button type="button" class="btn btn-soft"></button>';
      more.querySelector('button').addEventListener('click', () => { figs._shown = lim + READER_BATCH; layoutBatch(figs); });
      figs.after(more);
    }
    more.querySelector('button').textContent = `Show more · ${all.length - lim} left`;
  }
  // Make sure figure `fig` is shown (the reader jumped to it).
  window.revealReaderFig = (fig) => {
    const figs = fig && fig.closest('.reader-figs');
    if (!figs || !fig.hidden) return;
    figs._shown = Number(fig.dataset.i) + 1;
    layoutBatch(figs);
  };

  function apply(nextView, save) {
    view = nextView;
    const n = cols();
    galleries.forEach((figs) => {
      figs.classList.toggle('grid', view === 'grid');
      figs.style.setProperty('--cols', n);
      figs.classList.toggle('dense', view === 'grid' && n >= (phoneMq.matches ? 4 : 7));
      layoutBatch(figs);
      figs.dispatchEvent(new CustomEvent('reader:viewchange')); // reload loaded imgs at the new size
    });
    buttons.forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    if (colsBox) {
      colsBox.hidden = view !== 'grid';
      const r = range();
      colButtons.forEach((b) => {
        const k = Number(b.dataset.cols);
        b.hidden = k < r.min || k > r.max;
        b.classList.toggle('active', k === n);
      });
    }
    if (save) { try { localStorage.setItem(KEY, view); } catch (_) { /* private mode */ } }
  }

  apply(view, false);
  // Bind each button directly (reliable taps on mobile).
  buttons.forEach((b) => b.addEventListener('click', () => apply(b.dataset.view, true)));
  colButtons.forEach((b) => b.addEventListener('click', () => {
    try { localStorage.setItem(range().key, b.dataset.cols); } catch (_) { /* private mode */ }
    apply(view, false);
  }));
  if (phoneMq.addEventListener) phoneMq.addEventListener('change', () => apply(view, false));
}

// ── Reading page: start / continue, the reader, bookmarks, endings, menus ──
// The full-screen reader is the photo viewer with a few extras: it remembers
// where you are (saved to your account), can play as a slideshow, bookmarks
// photos, and when you step past the story's last photo it asks the ending
// question and lets you pick an ending to carry on with.
function initReadingPage() {
  const col = document.querySelector('#readerCol.wide');
  if (!col) return;
  const bookId = col.dataset.book;
  const prompt = col.dataset.prompt || '';
  const storyFigs = document.querySelector('.reader-section[data-section="story"] .reader-figs');
  const endingPanel = (id) => document.querySelector(`.ending-panel[data-ending="${id}"]`);
  const figsFor = (part) => (part === 'story' ? storyFigs : (endingPanel(part) && endingPanel(part).querySelector('.reader-figs')));
  const cards = [...document.querySelectorAll('.rd-ecard')];

  // Ending cards: paint each card's first photo.
  cards.forEach((c) => { const im = c.querySelector('.rd-ecard-img'); if (im && im.dataset.bg) im.style.backgroundImage = `url("${im.dataset.bg}")`; });

  function itemsFor(part) {
    const figs = figsFor(part);
    if (!figs) return [];
    return [...figs.querySelectorAll(':scope > figure')].map((fig) => {
      const img = fig.querySelector('.photo-frame img[data-full]');
      if (!img) return null;
      const fc = fig.querySelector('figcaption');
      return { src: img.dataset.full, thumb: img.currentSrc || img.getAttribute('src') || '', caption: ((fc && fc.textContent) || '').trim(), mediaId: fig.dataset.mediaId, fig };
    }).filter(Boolean);
  }

  let saveTimer = null;
  function saveProgress(mediaId) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      fetch(`/reader/${bookId}/progress`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ media_id: mediaId }) }).catch(() => {});
    }, 500);
    col.dataset.progressMedia = mediaId;
  }
  function markHere(fig) {
    document.querySelectorAll('.reader-figs figure.here').forEach((f) => { f.classList.remove('here'); const t = f.querySelector('.fig-here'); if (t) t.remove(); });
    fig.classList.add('here');
    const frame = fig.querySelector('.photo-frame');
    if (frame && !frame.querySelector('.fig-here')) frame.insertAdjacentHTML('beforeend', '<span class="fig-here">You’re here</span>');
    const figs = fig.closest('.reader-figs');
    [...figs.querySelectorAll(':scope > figure')].forEach((f) => f.classList.toggle('seen', Number(f.dataset.i) < Number(fig.dataset.i)));
  }

  function showEnding(id) {
    const tab = document.querySelector(`.ending-tab[data-ending="${id}"]`);
    if (tab && !tab.classList.contains('on')) tab.click();
  }

  function open(part, index) {
    const items = itemsFor(part);
    if (!items.length) return;
    index = Math.max(0, Math.min(index, items.length - 1));
    let auto = null;
    const tools = '<button type="button" data-lb="auto">▶ Autoplay</button><button type="button" data-lb="mark">☆ Bookmark</button>';
    const hasEndings = part === 'story' && cards.length > 0;
    let lb = null;
    const stopAuto = () => { clearInterval(auto); auto = null; const b = lb && lb.el.querySelector('[data-lb="auto"]'); if (b) { b.textContent = '▶ Autoplay'; b.classList.remove('on'); } };
    lb = openLightbox(items, index, (end) => {
      stopAuto();
      const fig = items[end] && items[end].fig;
      if (fig) { if (window.revealReaderFig) window.revealReaderFig(fig); fig.scrollIntoView({ block: 'center' }); }
    }, {
      toolbarHtml: tools,
      progress: true,
      onShow: (i, it) => {
        saveProgress(it.mediaId);
        markHere(it.fig);
        const mb = lb && lb.el.querySelector('[data-lb="mark"]');
        const on = !it.fig.querySelector('.fig-bm').hidden;
        if (mb) { mb.textContent = on ? '★ Bookmarked' : '☆ Bookmark'; mb.classList.toggle('on', on); }
        const ch = lb && lb.el.querySelector('.lb-choice'); if (ch) ch.remove();
      },
      onEnd: () => {
        if (!hasEndings) return false;
        stopAuto();
        if (lb.el.querySelector('.lb-choice')) return true;
        const box = document.createElement('div');
        box.className = 'lb-choice';
        box.innerHTML = `<div class="lb-choice-box"><p class="lb-choice-q"></p><div class="lb-choice-opts"></div><button type="button" class="lb-choice-back">Back to the story</button></div>`;
        box.querySelector('.lb-choice-q').textContent = prompt || 'Choose an ending';
        const opts = box.querySelector('.lb-choice-opts');
        cards.forEach((c) => {
          const b = document.createElement('button');
          b.type = 'button';
          const img = c.querySelector('.rd-ecard-img');
          b.innerHTML = `<span class="lb-choice-img"></span><b></b>`;
          if (img && img.dataset.bg) b.querySelector('.lb-choice-img').style.backgroundImage = `url("${img.dataset.bg}")`;
          b.querySelector('b').textContent = c.querySelector('.rd-ecard-in b').textContent;
          b.addEventListener('click', (e) => { e.stopPropagation(); const id = c.dataset.ending; lb.close(); showEnding(id); open(id, 0); });
          opts.appendChild(b);
        });
        box.querySelector('.lb-choice-back').addEventListener('click', (e) => { e.stopPropagation(); box.remove(); });
        box.addEventListener('click', (e) => e.stopPropagation());
        lb.el.appendChild(box);
        return true;
      },
    });
    // The first image showed before `lb` existed: set its bookmark button now.
    { const it0 = items[lb.index()]; const mb0 = lb.el.querySelector('[data-lb="mark"]'); const on0 = !it0.fig.querySelector('.fig-bm').hidden; mb0.textContent = on0 ? '★ Bookmarked' : '☆ Bookmark'; mb0.classList.toggle('on', on0); }
    lb.el.querySelector('[data-lb="auto"]').addEventListener('click', (e) => {
      e.stopPropagation();
      if (auto) { stopAuto(); return; }
      e.currentTarget.textContent = '❚❚ Pause';
      e.currentTarget.classList.add('on');
      auto = setInterval(() => { if (!lb.el.isConnected) { stopAuto(); return; } lb.go(1); }, 3500);
    });
    lb.el.querySelector('[data-lb="mark"]').addEventListener('click', async (e) => {
      e.stopPropagation();
      const it = items[lb.index()];
      const btn = e.currentTarget;
      try {
        const r = await fetch(`/media/${it.mediaId}/bookmark`, { method: 'POST' });
        const d = await r.json();
        it.fig.querySelector('.fig-bm').hidden = !d.bookmarked;
        btn.textContent = d.bookmarked ? '★ Bookmarked' : '☆ Bookmark';
        btn.classList.toggle('on', !!d.bookmarked);
      } catch (_) { showToast('Could not save the bookmark', 'error'); }
    });
  }

  // Clicking a photo opens the reader there.
  document.querySelectorAll('.reader-figs').forEach((figs) => {
    figs.addEventListener('click', (e) => {
      const img = e.target.closest('.photo-frame img[data-full]');
      if (!img) return;
      const fig = img.closest('figure');
      const part = fig.dataset.part;
      const items = itemsFor(part);
      open(part, Math.max(0, items.findIndex((it) => it.fig === fig)));
    });
  });

  // Start / Continue.
  document.querySelectorAll('[data-read-start]').forEach((b) => b.addEventListener('click', () => {
    const mid = col.dataset.progressMedia;
    const fig = mid && document.querySelector(`.reader-figs figure[data-media-id="${mid}"]`);
    if (!fig) { open('story', 0); return; }
    const part = fig.dataset.part;
    if (part !== 'story') showEnding(part);
    const items = itemsFor(part);
    open(part, Math.max(0, items.findIndex((it) => it.fig === fig)));
  }));

  // ?at=<media id> (from Bookmarks): open the reader right at that photo.
  const atId = new URLSearchParams(window.location.search).get('at');
  const atFig = atId && document.querySelector(`.reader-figs figure[data-media-id="${CSS.escape(atId)}"]`);
  if (atFig) {
    const part = atFig.dataset.part;
    if (part !== 'story') showEnding(part);
    const items = itemsFor(part);
    const k = items.findIndex((it) => it.fig === atFig);
    if (k >= 0) setTimeout(() => open(part, k), 60);
  }

  // Mini bar once the header has scrolled away.
  const mini = document.getElementById('readerMini');
  const head = document.getElementById('readerHead');
  // The page's top bar stays pinned, so the mini bar sits just below it.
  const topbar = document.querySelector('.topbar');
  // Pinned to the window (moved out of the animated page so "fixed" means the
  // screen), lined up with the content column under the top bar.
  if (mini) document.body.appendChild(mini);
  const content = document.querySelector('.content');
  const placeMini = () => {
    if (!mini) return;
    const r = (content || col).getBoundingClientRect();
    mini.style.top = `${topbar ? Math.max(0, topbar.getBoundingClientRect().bottom) : 0}px`;
    mini.style.left = `${r.left}px`;
    mini.style.width = `${r.width}px`;
  };
  window.addEventListener('scroll', () => { if (mini && mini.classList.contains('on')) placeMini(); }, { passive: true });
  placeMini();
  window.addEventListener('resize', placeMini);
  if (mini && head && 'IntersectionObserver' in window) {
    new IntersectionObserver(([en]) => {
      const on = !en.isIntersecting && en.boundingClientRect.top < 0;
      mini.classList.toggle('on', on);
      mini.setAttribute('aria-hidden', on ? 'false' : 'true');
      mini.querySelectorAll('button').forEach((b) => { b.tabIndex = on ? 0 : -1; });
    }).observe(head);
  }

  // "More from …": show exactly one full row for this screen width.
  const more = document.getElementById('moreFrom');
  if (more) {
    const fitRow = () => {
      const cards = [...more.children];
      cards.forEach((c) => { c.hidden = false; });
      const per = getComputedStyle(more).gridTemplateColumns.split(' ').filter(Boolean).length || cards.length;
      cards.forEach((c, i) => { c.hidden = i >= per; });
    };
    fitRow();
    window.addEventListener('resize', fitRow);
  }

  // Menus (⤓ and ⋯): close when clicking elsewhere.
  document.addEventListener('click', (e) => {
    document.querySelectorAll('.rd-menu[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; });
  });
  const copy = document.querySelector('[data-copy-link]');
  if (copy) copy.addEventListener('click', () => {
    const url = `${window.location.origin}/reader/${bookId}`;
    (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(() => showToast('Link copied'), () => showToast(url));
    const d = copy.closest('details'); if (d) d.open = false;
  });
}

// ── Reader: fold a story's sections away ────────────────────────────────────
// A story can run to hundreds of photos, and its endings to hundreds more —
// folding a section shut is the only way to reach what's under it. Sections
// start open (the story is what you came for) and the choice is remembered per
// story, so a story you always read collapsed stays that way.
function initReaderSections() {
  document.querySelectorAll('.reader-section').forEach((section) => {
    const toggle = section.querySelector('[data-section-toggle]');
    const body = section.querySelector('.section-body');
    if (!toggle || !body) return;
    const KEY = `readerSection:${section.dataset.book}:${section.dataset.section}`;

    function apply(open, save) {
      section.classList.toggle('collapsed', !open);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (save) { try { localStorage.setItem(KEY, open ? 'open' : 'shut'); } catch (_) { /* private mode */ } }
    }

    let open = true;
    try { open = localStorage.getItem(KEY) !== 'shut'; } catch (_) { /* ignore */ }
    apply(open, false);

    toggle.addEventListener('click', () => apply(section.classList.contains('collapsed'), true));
  });
}

// ── Reader: switch between a story's alternate endings ──────────────────────
// Every ending's gallery is already on the page, so a tab swaps which panel is
// visible — no page load, and the reader keeps its place instead of being
// thrown back to the top of the story. The URL follows along so a reload, a
// share or the back button all land on the ending you were reading.
function initEndingTabs() {
  const strip = document.getElementById('endingTabs');
  if (!strip) return;
  const tabs = [...strip.querySelectorAll('.ending-tab')];
  const panels = [...document.querySelectorAll('.ending-panel')];
  if (!tabs.length) return;

  function show(id, push) {
    let matched = false;
    panels.forEach((p) => {
      const on = p.dataset.ending === id;
      p.hidden = !on;
      matched = matched || on;
    });
    if (!matched) return;
    tabs.forEach((t) => {
      const on = t.dataset.ending === id;
      t.classList.toggle('on', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    // The photos in the panel just shown were never loaded (see windowImages);
    // unhiding them is a visibility change, which the observer picks up itself.
    if (push) {
      const url = new URL(window.location.href);
      url.searchParams.set('ending', id);
      window.history.pushState({ ending: id }, '', url.toString());
    }
  }

  strip.addEventListener('click', (e) => {
    const tab = e.target.closest('.ending-tab');
    if (!tab) return;
    e.preventDefault();
    show(tab.dataset.ending, true);
  });

  window.addEventListener('popstate', () => {
    const id = new URL(window.location.href).searchParams.get('ending');
    show(id || (tabs[0] && tabs[0].dataset.ending), false);
  });
}

// ── Reader: window the photo grid ───────────────────────────────────────────
// A story can hold hundreds of photos. loading="lazy" only defers the initial
// load — once you scroll past an image Safari keeps its decoded bitmap, so
// memory climbs until the phone's per-tab budget is hit and the tab crashes
// ("A problem repeatedly occurred"). Each .photo-frame reserves its space with
// a fixed CSS aspect-ratio, so we can drop an off-screen image's src to free
// its memory with no layout shift, and reload it when it scrolls back — keeping
// the number of decoded images (and thus memory) bounded to the visible window.
// Keep only images near the viewport loaded. `widthFor()` returns the ?w= width
// to request (tiny grid tiles need far less than full-width list images). The
// window is small on purpose: a story can hold 500+ photos, and every decoded
// image counts against the phone's per-tab budget. `refresh` (optional) is an
// element that fires 'reader:viewchange' when layout changes so loaded images
// re-request at the new size.
function windowImages(imgs, widthFor, refresh) {
  if (!imgs.length) return;
  const srcFor = (img) => `${img.dataset.full}?w=${widthFor()}`;
  const mount = (img) => { const s = srcFor(img); if (img.getAttribute('src') !== s) img.src = s; };
  const unmount = (img) => { if (img.getAttribute('src')) img.removeAttribute('src'); };

  // Old browser, or fast preview on a set small enough to hold entirely: load
  // every image up front and never unmount, so nothing ever waits on a scroll.
  const mountAll = !('IntersectionObserver' in window) || (FAST_PREVIEW && imgs.length <= FAST_MOUNT_ALL_MAX);
  if (mountAll) {
    imgs.forEach(mount);
  } else {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) { if (e.isIntersecting) mount(e.target); else unmount(e.target); }
    }, { rootMargin: FAST_PREVIEW ? '2000px 0px' : '400px 0px', threshold: 0 });
    imgs.forEach((img) => io.observe(img));
  }

  if (refresh) refresh.addEventListener('reader:viewchange', () => {
    imgs.forEach((img) => { if (img.getAttribute('src')) mount(img); }); // reload visible at new size
  });
}

function initReaderFigWindow() {
  // Both the story's gallery and its open ending's are windowed independently.
  document.querySelectorAll('.reader-figs').forEach((figs) => {
    // Grid tiles are small (~2-4 per row); list images span the column.
    windowImages(Array.from(figs.querySelectorAll('img[data-full]')),
      () => (figs.classList.contains('grid') ? 640 : 1080), figs);
  });
  const body = document.querySelector('.story-body');
  if (body) windowImages(Array.from(body.querySelectorAll('img[data-full]')), () => 1080, null);
}

// ── Video posters ────────────────────────────────────────────────────────────
// The server answers `<video url>?w=640` with a still JPEG frame (Google
// Drive's own preview) or a 404 when it has none yet. Showing that instead of
// opening every video makes grids far lighter: one small image per tile rather
// than a video request relayed through the server. Results are remembered per
// URL so scrolling back doesn't re-ask.
const posterProbes = new Map();
function probePoster(url) {
  if (!posterProbes.has(url)) {
    posterProbes.set(url, new Promise((resolve) => {
      const im = new Image();
      im.onload = () => resolve(im.naturalWidth > 0);
      im.onerror = () => resolve(false);
      im.src = url;
    }));
  }
  return posterProbes.get(url);
}
function videoPosterUrl(full) { return String(full).split('#')[0] + '?w=640'; }

// For a <video data-poster data-fallback-src>: use the poster if the server has
// one; otherwise load the video's first frame as before.
function applyVideoPoster(video) {
  const url = video.dataset.poster;
  if (!url) return;
  probePoster(url).then((ok) => {
    if (ok) { video.poster = url; return; }
    const fallback = video.dataset.fallbackSrc;
    if (fallback && video.getAttribute('src') !== fallback) {
      video.preload = 'metadata';
      video.src = fallback;
    }
  });
}

// ── Memory-bounded windowing for a MIX of <img> and <video> tiles ───────────
// Like windowImages, but also handles <video data-full> tiles: a live <video>
// element holds a decoded frame and iOS caps how many can exist at once, so a
// grid of many videos crashes the tab ("A problem repeatedly occurred"). We keep
// only tiles near the viewport loaded — mounting sets the src (video previews at
// #t=0.1), and off-screen tiles have their src removed (video.load() releases the
// decoded frame). Elements must start with NO src, just data-full. Returns the
// IntersectionObserver so callers can observe tiles added later (e.g. uploads).
function windowMedia(els, widthFor) {
  const mount = (el) => {
    if (el.tagName === 'VIDEO') {
      // Prefer the server's still poster (a small JPEG); only if there isn't one
      // load the video itself for its first frame.
      const token = el._mountToken = {};
      const poster = videoPosterUrl(el.dataset.full);
      probePoster(poster).then((ok) => {
        if (el._mountToken !== token) return; // scrolled away meanwhile
        if (ok) { if (el.getAttribute('poster') !== poster) el.poster = poster; el.classList.remove('no-poster'); return; }
        // No still yet (the server is making one in the background). Don't
        // stream the video just for its first frame — that pulls the file
        // through the server for every tile. Show a placeholder; the video
        // itself plays when opened.
        el.classList.add('no-poster');
      });
    } else {
      const want = `${el.dataset.full}?w=${widthFor()}`;
      if (el.getAttribute('src') !== want) el.src = want;
    }
  };
  const unmount = (el) => {
    if (el.tagName === 'VIDEO') { el._mountToken = null; el.removeAttribute('poster'); }
    if (!el.getAttribute('src')) return;
    el.removeAttribute('src');
    if (el.tagName === 'VIDEO') el.load(); // free the decoded frame / media resource
  };
  if (!('IntersectionObserver' in window)) { els.forEach(mount); return null; }

  // Fast preview on a small enough grid: mount every image up front and never
  // unmount it, so scrolling back never re-fetches. Videos stay windowed either
  // way — iOS caps how many <video> elements can hold a decoded frame at once,
  // and that cap is what the tab crash comes from.
  const pinImages = FAST_PREVIEW && els.length <= FAST_MOUNT_ALL_MAX;
  const isPinned = (el) => pinImages && el.tagName !== 'VIDEO';
  if (pinImages) els.forEach((el) => { if (isPinned(el)) mount(el); });

  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) mount(e.target);
      else if (!isPinned(e.target)) unmount(e.target);
    }
  }, { rootMargin: FAST_PREVIEW ? '2000px 0px' : '600px 0px', threshold: 0 });
  els.forEach((el) => io.observe(el));
  return io;
}

// ── Library: view-only gallery photos shown under the folder tabs ───────────
// The photos live on the dedicated /gallery page for upload/management; here we
// just render memory-bounded thumbnails/videos and open a lightbox on click.
// ── Folder / collection tab strips ──────────────────────────────────────────
// The strip is one scrolling line at every width. Show the "more →" edge fade
// only when it actually overflows (so a few tabs stay snug, not stretched), and
// bring the active tab into view when it starts off-screen. Runs on every page
// that has a strip — library, gallery, favourites.
function initTabStrips() {
  // The reader's endings strip behaves the same way; its active tab is .on.
  document.querySelectorAll('.gallery-tabs .sort-toggle, .ending-tabs').forEach((strip) => {
    const sync = () => strip.classList.toggle('scrollable', strip.scrollWidth > strip.clientWidth + 4);
    sync();
    window.addEventListener('resize', sync);
    const active = strip.querySelector('.active, .on');
    if (active && strip.scrollWidth > strip.clientWidth + 4) {
      // Centre it without scrolling the page itself (scrollIntoView would).
      strip.scrollLeft = Math.max(0, active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2);
    }
  });
}

// "Make endings of…": fold the chosen stories into another story as its
// alternate endings. Used by the Library's select mode.
function openEndingsChooser(ids) {
  if (!ids.length) return;
  let stories = [];
  try { stories = JSON.parse((document.getElementById('libraryStoriesData') || {}).textContent || '[]'); } catch (_) { /* none */ }
  // The story that keeps its place in the library — the selected ones become
  // its endings, so it can't be one of them.
  const opts = stories.filter((st) => !ids.includes(String(st.id)));
  if (!opts.length) {
    showToast('Leave at least one story unselected to hold the endings', 'error');
    return;
  }
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop';
  backdrop.innerHTML =
    '<div class="dialog-card" role="dialog" aria-modal="true">' +
    `<h3>Make ${ids.length} ${ids.length === 1 ? 'story an ending' : 'stories endings'} of…</h3>` +
    '<p>They keep their own photos and leave your library — readers switch between them as tabs on the story you pick.</p>' +
    '<div class="chooser">' +
    opts.map((st) => `<button type="button" class="chooser-opt" data-id="${st.id}">${escapeHtml(st.title)}</button>`).join('') +
    '</div><div class="dialog-actions"><button type="button" class="dialog-cancel">Cancel</button></div></div>';
  document.body.appendChild(backdrop);
  addChooserSearch(backdrop, 'Search stories');
  const close = () => backdrop.remove();
  backdrop.addEventListener('click', close);
  backdrop.querySelector('.dialog-card').addEventListener('click', (e) => e.stopPropagation());
  backdrop.querySelector('.dialog-cancel').addEventListener('click', close);
  backdrop.querySelectorAll('.chooser-opt').forEach((btn) => btn.addEventListener('click', async () => {
    close();
    const toast = showToast('Grouping endings…', 'info', 0);
    try {
      const res = await fetch('/stories/bulk-endings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, parent_id: btn.dataset.id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'failed');
      const n = data.moved;
      toast.done(`${n} ${n === 1 ? 'ending' : 'endings'} added to “${data.parent.title}”${data.skipped ? ` · ${data.skipped} skipped` : ''} ✓`, 'info');
      window.location.href = '/reader/' + data.parent.id;
    } catch (err) {
      toast.done('Could not group those stories — please try again', 'error', 3600);
    }
  }));
}

// ── Library: folders hold stories + photos (one Mosaic grid) ────────────────
function initLibraryMosaic() {
  const grid = document.getElementById('libraryGrid');
  if (!grid) return;
  const folderId = grid.dataset.folder || '';
  const progress = document.getElementById('importProgress');
  const show = (text) => { if (progress) { progress.hidden = !text; progress.textContent = text || ''; } };
  const isMedia = (f) => /^(image|video)\//.test(f.type || '');
  const folderList = () => {
    try { return JSON.parse((document.getElementById('importFoldersData') || {}).textContent || '[]'); } catch (_) { return []; }
  };

  initMasonry(grid);
  windowMedia(Array.from(grid.querySelectorAll('video[data-full]')), () => 640);

  // The folder row is a horizontal scroller and each folder is a full page
  // load — remember where it was scrolled so clicking a folder doesn't jump
  // back to the start, and always keep the open folder in view.
  const colls = document.querySelector('.g-colls');
  if (colls) {
    const KEY = 'libraryFolderScroll';
    try {
      const saved = parseInt(sessionStorage.getItem(KEY) || '', 10);
      if (!isNaN(saved)) colls.scrollLeft = saved;
    } catch (_) { /* storage unavailable */ }
    const active = colls.querySelector('[aria-current="page"]');
    if (active) {
      const l = active.offsetLeft - colls.offsetLeft;
      const r = l + active.offsetWidth;
      if (l < colls.scrollLeft || r > colls.scrollLeft + colls.clientWidth) {
        colls.scrollLeft = Math.max(0, l - (colls.clientWidth - active.offsetWidth) / 2);
      }
    }
    const save = () => { try { sessionStorage.setItem(KEY, String(colls.scrollLeft)); } catch (_) { /* ignore */ } };
    colls.addEventListener('click', save);
    colls.addEventListener('scroll', () => { clearTimeout(colls._st); colls._st = setTimeout(save, 150); }, { passive: true });
  }

  // "+ Add" menu
  const addBtn = document.getElementById('libraryAddBtn');
  const addMenu = document.getElementById('libraryAddMenu');
  const setMenu = (open) => {
    if (!addMenu) return;
    addMenu.hidden = !open;
    if (addBtn) addBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  if (addBtn && addMenu) {
    addBtn.addEventListener('click', (e) => { e.stopPropagation(); setMenu(addMenu.hidden); });
    addMenu.addEventListener('click', (e) => { if (e.target.closest('button, a')) setMenu(false); });
    document.addEventListener('click', (e) => { if (!e.target.closest('.g-addmenu')) setMenu(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });
  }

  // Uploads run in the background (the tray shows them). Once everything this
  // page started has arrived — and you're still here — show it.
  const waiting = new Set();
  let goWhenDone = null;
  window.addEventListener('memoire:batch-done', (e) => {
    if (!waiting.delete(e.detail.id)) return;
    if (!waiting.size) { if (goWhenDone) window.location.href = goWhenDone; else window.location.reload(); }
  });
  const queued = (batches, n, goTo) => {
    batches.forEach((b) => waiting.add(b));
    goWhenDone = goTo || null;
    showToast(`Uploading ${n} ${n === 1 ? 'file' : 'files'} in the background — keep browsing, the tray in the corner shows progress.`, 'success', 5000);
  };
  const folderTitle = grid.dataset.folderName || 'Your library';

  const finishUpload = async (uploaded, goTo) => {
    if (uploaded > 1) {
      try {
        await fetch('/gallery/notify-complete', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ count: uploaded }),
        });
      } catch (_) { /* best-effort */ }
    }
    if (goTo) window.location.href = goTo; else window.location.reload();
  };

  // Photos & videos → the open folder (or no folder on "All").
  const mediaInput = document.getElementById('libraryMediaInput');
  const mediaBtn = document.getElementById('libraryUploadMedia');
  if (mediaBtn && mediaInput) {
    mediaBtn.addEventListener('click', () => mediaInput.click());
    mediaInput.addEventListener('change', async () => {
      const files = Array.from(mediaInput.files || []).filter(isMedia);
      mediaInput.value = '';
      if (!files.length) return;
      const r = await uploadMediaFiles(files, folderId, show, folderTitle);
      if (r && r.batch) { queued([r.batch], files.length); return; }
      await finishUpload(r);
    });
  }

  // A computer folder → a library folder of the same name holding its photos
  // and videos (files in sub-folders included). Picking a parent with several
  // folders makes one library folder per top-level folder.
  const dirInput = document.getElementById('libraryFolderInput');
  const dirBtn = document.getElementById('libraryUploadFolder');
  if (dirBtn && dirInput) {
    dirBtn.addEventListener('click', () => dirInput.click());
    dirInput.addEventListener('change', async () => {
      const all = Array.from(dirInput.files || []).filter(isMedia);
      dirInput.value = '';
      if (!all.length) { showToast('No photos or videos found in that folder', 'error'); return; }
      const groups = new Map();
      all.forEach((f) => {
        const parts = (f.webkitRelativePath || f.name).split('/');
        const name = parts.length > 1 ? parts[0] : 'Uploads';
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push(f);
      });
      let uploaded = 0;
      let lastFolder = null;
      const batches = [];
      for (const [name, files] of groups) {
        let target;
        try {
          const res = await fetch('/folders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
            body: JSON.stringify({ name, reuse: 1 }),
          });
          target = await res.json();
          if (!res.ok) throw new Error(target.error || 'failed');
        } catch (err) {
          showToast(`Could not create the folder “${name}”`, 'error', 3600);
          continue;
        }
        lastFolder = target.id;
        const r = await uploadMediaFiles(files, String(target.id), (t) => show(t ? `${name}: ${t}` : ''), name);
        if (r && r.batch) batches.push(r.batch); else uploaded += r;
      }
      const goTo = groups.size === 1 && lastFolder ? '/library?folder=' + lastFolder : null;
      if (batches.length) { queued(batches, all.length, goTo); return; }
      await finishUpload(uploaded, goTo);
    });
  }

  // Favourites: photos and stories each have their own endpoint.
  grid.addEventListener('click', async (e) => {
    if (grid.classList.contains('select-mode')) return;
    const fav = e.target.closest('.gallery-fav');
    if (fav) {
      e.preventDefault(); e.stopPropagation();
      const tile = fav.closest('.gallery-tile');
      fav.disabled = true;
      try {
        const story = tile.dataset.kind === 'story';
        const res = await fetch(story ? `/stories/${tile.dataset.id}/favourite-ajax` : `/gallery/${tile.dataset.id}/favourite`,
          { method: 'POST', headers: { 'X-Requested-With': 'fetch' } });
        const data = await res.json();
        const on = story ? !!data.faved : !!data.favourite;
        fav.classList.toggle('faved', on);
        fav.setAttribute('aria-pressed', on ? 'true' : 'false');
      } catch (_) { /* ignore */ } finally { fav.disabled = false; }
      return;
    }
    // Photos open in the lightbox (stories are links to the reader).
    const clicked = e.target.closest('.gallery-tile[data-kind="photo"] img, .gallery-tile[data-kind="photo"] video');
    if (!clicked) return;
    const items = [...grid.querySelectorAll('.gallery-tile[data-kind="photo"] img, .gallery-tile[data-kind="photo"] video')];
    openLightbox(
      items.map((x) => ({ src: x.dataset.full || x.currentSrc || x.src, thumb: x.currentSrc || x.getAttribute('src') || '', caption: '', kind: x.tagName === 'VIDEO' ? 'video' : 'photo' })),
      items.indexOf(clicked),
      (end) => { if (items[end]) items[end].scrollIntoView({ block: 'center' }); }
    );
  });

  // ── Select mode ────────────────────────────────────────────────────────────
  const selectBtn = document.getElementById('librarySelectBtn');
  const bar = document.getElementById('librarySelectBar');
  const countEl = document.getElementById('librarySelectCount');
  const btnMove = document.getElementById('librarySelectMove');
  const btnDownload = document.getElementById('librarySelectDownload');
  const btnEndings = document.getElementById('librarySelectEndings');
  const btnDelete = document.getElementById('librarySelectDelete');
  const selected = () => [...grid.querySelectorAll('.gallery-tile.selected')];
  const picked = () => {
    const out = { stories: [], photos: [] };
    selected().forEach((t) => out[t.dataset.kind === 'story' ? 'stories' : 'photos'].push(t.dataset.id));
    return out;
  };
  const update = () => {
    const p = picked();
    const n = p.stories.length + p.photos.length;
    if (countEl) countEl.textContent = n ? `${n} selected` : 'Tap items to select';
    if (btnMove) btnMove.disabled = !n;
    if (btnDelete) btnDelete.disabled = !n;
    if (btnDownload) btnDownload.hidden = !p.photos.length || !!p.stories.length;
    if (btnEndings) btnEndings.hidden = !p.stories.length || !!p.photos.length;
  };
  const exit = () => {
    grid.classList.remove('select-mode');
    selected().forEach((t) => t.classList.remove('selected'));
    if (bar) bar.hidden = true;
  };
  if (selectBtn) selectBtn.addEventListener('click', () => {
    grid.classList.add('select-mode');
    if (bar) bar.hidden = false;
    update();
  });
  const cancel = document.getElementById('librarySelectCancel');
  if (cancel) cancel.addEventListener('click', exit);
  // Capture phase, so a tap ticks the tile instead of opening the story/photo.
  grid.addEventListener('click', (e) => {
    if (!grid.classList.contains('select-mode')) return;
    e.preventDefault(); e.stopPropagation();
    const tile = e.target.closest('.gallery-tile');
    if (!tile) return;
    tile.classList.toggle('selected');
    update();
  }, true);

  if (btnMove) btnMove.addEventListener('click', () => {
    const p = picked();
    const n = p.stories.length + p.photos.length;
    if (!n) return;
    const opts = folderList().filter((f) => String(f.id) !== folderId).concat([{ id: '', name: 'No folder' }]);
    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';
    backdrop.innerHTML =
      '<div class="dialog-card" role="dialog" aria-modal="true">' +
      `<h3>Move ${n} ${n === 1 ? 'item' : 'items'} to…</h3>` +
      '<div class="chooser">' +
      opts.map((f) => `<button type="button" class="chooser-opt" data-id="${f.id}">${escapeHtml(f.name)}</button>`).join('') +
      '</div><div class="dialog-actions"><button type="button" class="dialog-cancel">Cancel</button></div></div>';
    document.body.appendChild(backdrop);
    addChooserSearch(backdrop, 'Search folders');
    const close = () => backdrop.remove();
    backdrop.addEventListener('click', close);
    backdrop.querySelector('.dialog-card').addEventListener('click', (e) => e.stopPropagation());
    backdrop.querySelector('.dialog-cancel').addEventListener('click', close);
    backdrop.querySelectorAll('.chooser-opt').forEach((b) => b.addEventListener('click', async () => {
      close();
      try {
        const res = await fetch('/library/move', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...p, folder_id: b.dataset.id }),
        });
        if (!res.ok) throw new Error('failed');
        window.location.reload();
      } catch (_) { showToast('Could not move those items — please try again', 'error', 3600); }
    }));
  });

  if (btnDownload) btnDownload.addEventListener('click', async () => {
    const ids = picked().photos;
    if (!ids.length) return;
    const n = ids.length;
    const label = `${n} ${n === 1 ? 'item' : 'items'}`;
    const toast = showToast(`Downloading ${label}…`, 'info', 0);
    btnDownload.disabled = true;
    const onProgress = (frac) => toast.update(`Downloading ${label}… ${Math.round(frac * 100)}%`);
    try {
      if (n === 1) await saveDownload('/gallery/' + ids[0] + '/raw?download=1', undefined, onProgress);
      else await saveDownload('/gallery/bulk-download', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) }, onProgress);
      toast.done(`Downloaded ${label} ✓`, 'info');
    } catch (_) {
      toast.done('Download failed — please try again', 'error', 3600);
    } finally {
      btnDownload.disabled = false;
    }
  });

  if (btnEndings) btnEndings.addEventListener('click', () => openEndingsChooser(picked().stories));

  if (btnDelete) btnDelete.addEventListener('click', () => {
    const p = picked();
    const parts = [];
    if (p.stories.length) parts.push(`${p.stories.length} ${p.stories.length === 1 ? 'story' : 'stories'}`);
    if (p.photos.length) parts.push(`${p.photos.length} ${p.photos.length === 1 ? 'photo or video' : 'photos and videos'}`);
    if (!parts.length) return;
    openDialog({
      title: 'Delete permanently?',
      body: `${parts.join(' and ')} will be deleted. This can’t be undone.`,
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: async () => {
        try {
          const res = await fetch('/library/bulk-delete', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p),
          });
          if (!res.ok) throw new Error('failed');
          window.location.reload();
        } catch (_) { showToast('Could not delete — please try again', 'error', 3600); }
      },
    });
  });
}

function initLibraryGallery() {
  // The Library and the Dashboard's "Your library" strip both mix story covers
  // with gallery photos in one grid — bind the same behaviour to whichever exists.
  ['libraryCombined', 'dashLibrary'].forEach((id) => bindPhotoGrid(document.getElementById(id)));
}
function bindPhotoGrid(grid) {
  if (!grid) return;
  windowMedia(Array.from(grid.querySelectorAll('img[data-full], video[data-full]')), () => 640);
  grid.addEventListener('click', async (e) => {
    // The heart toggles a photo's favourite flag (no reload).
    const fav = e.target.closest('.gallery-fav');
    if (fav) {
      e.preventDefault(); e.stopPropagation();
      const tile = fav.closest('.gallery-tile');
      fav.disabled = true;
      try {
        const res = await fetch('/gallery/' + tile.dataset.id + '/favourite', { method: 'POST', headers: { 'X-Requested-With': 'fetch' } });
        const data = await res.json();
        fav.classList.toggle('faved', data.favourite);
        fav.textContent = data.favourite ? '♥' : '♡';
      } catch (_) { /* ignore */ } finally { fav.disabled = false; }
      return;
    }
    const clicked = e.target.closest('.gallery-tile img, .gallery-tile video');
    if (!clicked) return;
    const items = [...grid.querySelectorAll('.gallery-tile img, .gallery-tile video')];
    openLightbox(
      items.map((x) => ({ src: x.dataset.full || x.currentSrc || x.src, thumb: x.currentSrc || x.getAttribute('src') || '', caption: '', kind: x.tagName === 'VIDEO' ? 'video' : 'photo' })),
      items.indexOf(clicked),
      (end) => { if (items[end]) items[end].scrollIntoView({ block: 'center' }); }
    );
  });
}

// ── Favourites page: one combined grid of favourited stories + gallery media ──
// (heart to un-favourite, click a photo to zoom; stories navigate via data-href
// and their hearts use the global .heart-btn handler).
function initFavouritesGallery() {
  const grid = document.getElementById('favouritesGrid');
  if (!grid) return;
  const emptyEl = document.getElementById('favEmpty');
  initMasonry(grid);
  windowMedia(Array.from(grid.querySelectorAll('video[data-full]')), () => 640);

  // Folder row: keep its scroll position across folder clicks (full reloads).
  const colls = document.querySelector('.g-colls[data-scroll-key]');
  if (colls) {
    const KEY = colls.dataset.scrollKey;
    try { const saved = parseInt(sessionStorage.getItem(KEY) || '', 10); if (!isNaN(saved)) colls.scrollLeft = saved; } catch (_) { /* ignore */ }
    const active = colls.querySelector('[aria-current="page"]');
    if (active) {
      const l = active.offsetLeft - colls.offsetLeft; const r = l + active.offsetWidth;
      if (l < colls.scrollLeft || r > colls.scrollLeft + colls.clientWidth) colls.scrollLeft = Math.max(0, l - (colls.clientWidth - active.offsetWidth) / 2);
    }
    const save = () => { try { sessionStorage.setItem(KEY, String(colls.scrollLeft)); } catch (_) { /* ignore */ } };
    colls.addEventListener('click', save);
    colls.addEventListener('scroll', () => { clearTimeout(colls._st); colls._st = setTimeout(save, 150); }, { passive: true });
  }

  const showEmptyIfBare = () => {
    if (grid.querySelector('.gallery-tile')) return;
    // Emptying a page isn't emptying the list when more pages follow.
    if (document.querySelector('.pager')) { window.location.reload(); return; }
    if (emptyEl) emptyEl.hidden = false;
  };

  grid.addEventListener('click', async (e) => {
    // Un-heart: remove the favourite and drop its tile from the page.
    const fav = e.target.closest('.gallery-fav');
    if (fav) {
      e.preventDefault(); e.stopPropagation();
      const tile = fav.closest('.gallery-tile');
      const story = tile.dataset.kind === 'story';
      fav.disabled = true;
      try {
        const res = await fetch(story ? `/stories/${tile.dataset.id}/favourite-ajax` : `/gallery/${tile.dataset.id}/favourite`,
          { method: 'POST', headers: { 'X-Requested-With': 'fetch' } });
        const data = await res.json();
        const on = story ? !!data.faved : !!data.favourite;
        if (!on) { tile.remove(); showEmptyIfBare(); showToast('Removed from favourites', 'success', 1600); }
        else { fav.classList.add('faved'); fav.setAttribute('aria-pressed', 'true'); }
      } catch (_) { showToast('Could not update — please try again', 'error', 3000); } finally { fav.disabled = false; }
      return;
    }
    const clicked = e.target.closest('.gallery-tile[data-kind="photo"] img, .gallery-tile[data-kind="photo"] video');
    if (!clicked) return;
    const items = [...grid.querySelectorAll('.gallery-tile[data-kind="photo"] img, .gallery-tile[data-kind="photo"] video')];
    openLightbox(
      items.map((x) => ({ src: x.dataset.full || x.currentSrc || x.src, thumb: x.currentSrc || x.getAttribute('src') || '', caption: '', kind: x.tagName === 'VIDEO' ? 'video' : 'photo' })),
      items.indexOf(clicked),
      (end) => { if (items[end]) items[end].scrollIntoView({ block: 'center' }); }
    );
  });
}

// ── Standalone image gallery (upload, delete, lightbox) ─────────────────────
// ── Masonry grid (Gallery) ──────────────────────────────────────────────────
// CSS grid with 4px rows: each tile spans as many rows as its aspect ratio
// needs, so tiles keep their real shape while reading left-to-right in date
// order (CSS columns would read top-to-bottom). The ratio comes from the
// server (data-ar, learned from the thumbnail) or, failing that, from the image
// once it loads.
function initMasonry(grid) {
  if (!grid || !grid.classList.contains('g-masonry')) return;
  const ROW = 4;
  const ratioOf = (tile) => parseFloat(tile.dataset.ar) || 1;
  const sizeTile = (tile, colW) => {
    const media = tile.querySelector('.g-media');
    if (!media) return;
    const ar = ratioOf(tile);
    media.style.setProperty('--ar', String(ar));
    const gap = parseFloat(getComputedStyle(tile).marginBottom) || 0;
    tile.style.gridRowEnd = 'span ' + Math.max(1, Math.ceil((colW / ar + gap) / ROW));
  };
  const colWidth = () => {
    const first = grid.querySelector('.gallery-tile');
    return first ? first.getBoundingClientRect().width : 0;
  };
  const watch = (tile) => {
    if (tile.dataset.ar) return;
    const img = tile.querySelector('img');
    const learn = () => {
      if (!img.naturalWidth || !img.naturalHeight) return;
      tile.dataset.ar = (img.naturalWidth / img.naturalHeight).toFixed(4);
      sizeTile(tile, colWidth());
    };
    if (img) { if (img.complete) learn(); else img.addEventListener('load', learn, { once: true }); }
    const vid = tile.querySelector('video');
    if (vid) vid.addEventListener('loadedmetadata', () => {
      if (!vid.videoWidth || !vid.videoHeight || tile.dataset.ar) return;
      tile.dataset.ar = (vid.videoWidth / vid.videoHeight).toFixed(4);
      sizeTile(tile, colWidth());
    });
  };
  const layout = () => {
    const w = colWidth();
    if (!w) return;
    grid.querySelectorAll('.gallery-tile').forEach((t) => sizeTile(t, w));
  };
  grid.querySelectorAll('.gallery-tile').forEach(watch);
  layout();
  let raf = 0;
  const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(layout); };
  if ('ResizeObserver' in window) new ResizeObserver(schedule).observe(grid);
  else window.addEventListener('resize', schedule);
  // Tiles added after load (fresh uploads) get sized and watched too.
  new MutationObserver((muts) => {
    muts.forEach((m) => m.addedNodes.forEach((n) => {
      if (n.nodeType === 1 && n.classList.contains('gallery-tile')) { watch(n); sizeTile(n, colWidth()); }
    }));
  }).observe(grid, { childList: true });
}

const GALLERY_ICONS = {
  heart: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>',
  play: '<svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor" aria-hidden="true"><path d="M7 4v16l13-8z"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  download: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v12M7 11l5 5 5-5M5 20h14"/></svg>',
};

function initGallery() {
  const grid = document.getElementById('galleryGrid');
  if (!grid) return;
  initMasonry(grid);
  if (grid.dataset.assign) return initGalleryAssign(grid); // bulk-assign mode
  const input = document.getElementById('galleryInput');
  const btn = document.getElementById('galleryUploadBtn');
  const empty = document.getElementById('galleryEmpty');
  const progress = document.getElementById('galleryProgress');
  const newestFirst = grid.dataset.order !== 'oldest';
  const activeCollection = grid.dataset.collection || '';
  let collections = [];
  try { collections = JSON.parse(grid.dataset.collections || '[]'); } catch (_) { /* none */ }

  if (btn && input) btn.addEventListener('click', () => input.click());

  // Window the video tiles so only those near the viewport hold a live <video>
  // (many at once crash iOS). Images already load lazy 640px thumbnails, so they
  // stay light on their own. Newly-uploaded video tiles are observed in addTile.
  const videoWindow = windowMedia(Array.from(grid.querySelectorAll('video[data-full]')), () => 640);

  function showProgress(done, total, eta) {
    if (!progress) return;
    if (total <= 0) { progress.hidden = true; progress.textContent = ''; return; }
    progress.hidden = false;
    progress.textContent = `Uploading ${done}/${total}${eta ? ` · ${eta.text()}` : ''}…`;
  }

  function addTile(img) {
    const el = document.createElement('div');
    el.className = 'gallery-tile';
    el.dataset.id = img.id;
    const isVideo = (img.mime || '').startsWith('video/');
    if (grid.classList.contains('g-masonry')) {
      const name = img.file_name ? escapeHtml(img.file_name) : '';
      el.innerHTML =
        '<div class="g-media">' +
          (isVideo
            ? `<video muted playsinline preload="none" data-full="${img.url}"></video><span class="media-play">${GALLERY_ICONS.play}Video</span>`
            : `<img src="${img.url}?w=640" data-full="${img.url}" alt="${name}" loading="lazy">`) +
        '</div>' +
        `<span class="tile-check" aria-hidden="true">${GALLERY_ICONS.check}</span>` +
        `<button type="button" class="gallery-fav" aria-label="Favourite" aria-pressed="false">${GALLERY_ICONS.heart}</button>` +
        '<div class="g-foot">' +
          (name ? `<span class="tile-name" title="${name}">${name}</span>` : '<span></span>') +
          `<a class="g-dl" href="${img.url}?download=1" download aria-label="Download">${GALLERY_ICONS.download}</a>` +
        '</div>';
    } else {
      el.innerHTML =
        '<span class="tile-check" aria-hidden="true">✓</span>' +
        '<button type="button" class="gallery-fav" aria-label="Favourite">♡</button>' +
        (isVideo
          ? `<video muted preload="metadata" data-full="${img.url}"></video><div class="media-play">▶</div>`
          : `<img src="${img.url}?w=640" data-full="${img.url}" alt="" loading="lazy">`) +
        (img.file_name ? `<div class="tile-name" title="${escapeHtml(img.file_name)}">${escapeHtml(img.file_name)}</div>` : '');
    }
    // Newest-first view shows fresh uploads at the top; oldest-first at the bottom.
    grid.insertAdjacentElement(newestFirst ? 'afterbegin' : 'beforeend', el);
    // Keep new video tiles memory-bounded like the initial ones.
    if (isVideo && videoWindow) videoWindow.observe(el.querySelector('video[data-full]'));
    if (empty) empty.hidden = true;
  }

  if (input) {
    input.addEventListener('change', async () => {
      const files = Array.from(input.files || []).filter((f) => /^(image|video)\//.test(f.type || ''));
      if (!files.length) { input.value = ''; return; }
      const eta = makeUploadEta(files);
      let done = 0;
      let uploaded = 0;
      const ticker = setInterval(() => showProgress(Math.min(done + 1, files.length), files.length, eta), 1000);
      try {
        // A few files travel at once — much faster for big batches.
        const queue = files.slice();
        const worker = async () => {
          for (let file = queue.shift(); file; file = queue.shift()) {
            showProgress(Math.min(done + 1, files.length), files.length, eta);
            try {
              let res;
              if (wantsDriveDirect(file)) {
                const df = await uploadToDrive(file, (sent) => eta.progress(file, sent));
                res = await fetch('/gallery/register-drive', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ drive_id: df.id, file_name: file.name, mime: file.type, collection_id: activeCollection }),
                });
              } else {
                const fd = new FormData();
                fd.append('file', file);
                if (activeCollection) fd.append('collection_id', activeCollection);
                res = await postFormWithProgress('/gallery', fd, (sent) => eta.progress(file, sent));
              }
              if (res.ok) { addTile(await res.json()); uploaded += 1; }
            } catch (_) { /* skip failed file */ }
            eta.fileDone(file);
            done += 1;
          }
        };
        await Promise.all(Array.from({ length: Math.min(2, files.length) }, worker));
      } finally {
        clearInterval(ticker);
      }
      showProgress(0, 0);
      input.value = '';
      if (files.length > 1) notifyUploadComplete('/gallery/notify-complete', uploaded);
    });
  }

  // ── Bulk select: download / delete several images at once ──────────────────
  const selectBtn = document.getElementById('gallerySelectBtn');
  const selectBar = document.getElementById('gallerySelectBar');
  const selectCount = document.getElementById('gallerySelectCount');
  const selectedTiles = () => grid.querySelectorAll('.gallery-tile.selected');
  const selectedIds = () => [...selectedTiles()].map((t) => t.dataset.id);

  function updateSelect() {
    const n = selectedTiles().length;
    if (selectCount) selectCount.textContent = `${n} ${n === 1 ? 'image' : 'images'} selected`;
  }
  function exitSelect() {
    grid.classList.remove('select-mode');
    selectedTiles().forEach((t) => t.classList.remove('selected'));
    if (selectBar) selectBar.hidden = true;
  }
  if (selectBtn) selectBtn.addEventListener('click', () => {
    grid.classList.add('select-mode');
    if (selectBar) selectBar.hidden = false;
    updateSelect();
  });
  const selCancel = document.getElementById('gallerySelectCancel');
  if (selCancel) selCancel.addEventListener('click', exitSelect);

  // Chooser dialog for adding the selected images to a collection (or removing
  // them from one via "No collection").
  function openBulkCollectionChooser(ids) {
    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';
    const opts = collections.concat([{ id: '', name: 'No collection (remove)' }]);
    backdrop.innerHTML =
      '<div class="dialog-card" role="dialog" aria-modal="true">' +
      `<h3>Add ${ids.length} ${ids.length === 1 ? 'image' : 'images'} to…</h3>` +
      '<div class="chooser">' +
      opts.map((c) => `<button type="button" class="chooser-opt" data-id="${c.id}">${escapeHtml(c.name)}</button>`).join('') +
      '</div><div class="dialog-actions"><button type="button" class="dialog-cancel">Cancel</button></div></div>';
    document.body.appendChild(backdrop);
    addChooserSearch(backdrop, 'Search collections');
    const close = () => backdrop.remove();
    backdrop.addEventListener('click', close);
    backdrop.querySelector('.dialog-card').addEventListener('click', (e) => e.stopPropagation());
    backdrop.querySelector('.dialog-cancel').addEventListener('click', close);
    backdrop.querySelectorAll('.chooser-opt').forEach((b) => b.addEventListener('click', async () => {
      await fetch('/gallery/move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, collection_id: b.dataset.id }),
      });
      close();
      // If viewing a specific collection and the images moved elsewhere, drop them.
      if (activeCollection && b.dataset.id !== activeCollection) {
        selectedTiles().forEach((t) => t.remove());
        if (empty && !grid.querySelector('.gallery-tile')) empty.hidden = false;
      }
      exitSelect();
    }));
  }
  const selAssign = document.getElementById('gallerySelectAssign');
  if (selAssign) selAssign.addEventListener('click', () => {
    const ids = selectedIds();
    if (ids.length) openBulkCollectionChooser(ids);
  });

  const selDownload = document.getElementById('gallerySelectDownload');
  if (selDownload) selDownload.addEventListener('click', async () => {
    const ids = selectedIds();
    if (!ids.length) return;
    const n = ids.length;
    const label = `${n} ${n === 1 ? 'item' : 'items'}`;
    const toast = showToast(`Downloading ${label}…`, 'info', 0);
    selDownload.disabled = true;
    const onProgress = (frac) => toast.update(`Downloading ${label}… ${Math.round(frac * 100)}%`);
    try {
      // A single item downloads straight from its media URL — streamed with its
      // real filename/extension (so a video comes down as a playable .mp4).
      // Multiple items are zipped server-side. Either way we resolve when the
      // whole file has arrived, then confirm with a completion toast.
      if (n === 1) {
        await saveDownload('/gallery/' + ids[0] + '/raw?download=1', undefined, onProgress);
      } else {
        await saveDownload('/gallery/bulk-download', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids }),
        }, onProgress);
      }
      toast.done(`Downloaded ${label} ✓`, 'info');
    } catch (err) {
      toast.done('Download failed — please try again', 'error', 3600);
    } finally {
      selDownload.disabled = false;
    }
  });

  const selDelete = document.getElementById('gallerySelectDelete');
  if (selDelete) selDelete.addEventListener('click', () => {
    const ids = selectedIds();
    if (!ids.length) return;
    const n = ids.length;
    openDialog({
      title: 'Delete media?',
      body: `Delete ${n} ${n === 1 ? 'item' : 'items'}? This can’t be undone.`,
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: async () => {
        selDelete.disabled = true;
        try {
          await fetch('/gallery/bulk-delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids }),
          });
          selectedTiles().forEach((t) => t.remove());
          // With more pages behind this one, emptying the page doesn't mean the
          // gallery is empty — reload so the following page's media move up.
          if (!grid.querySelector('.gallery-tile') && document.querySelector('.pager')) {
            window.location.reload();
            return;
          }
          if (empty && !grid.querySelector('.gallery-tile')) empty.hidden = false;
          exitSelect();
        } finally {
          selDelete.disabled = false;
        }
      },
    });
  });

  // Toggle an image's favourite flag when its heart is tapped (owner only).
  async function toggleFav(fav) {
    const tile = fav.closest('.gallery-tile');
    if (!tile) return;
    fav.disabled = true;
    try {
      const res = await fetch('/gallery/' + tile.dataset.id + '/favourite', { method: 'POST', headers: { 'X-Requested-With': 'fetch' } });
      const data = await res.json();
      fav.classList.toggle('faved', data.favourite);
      fav.setAttribute('aria-pressed', data.favourite ? 'true' : 'false');
      // The redesigned tile draws its heart as an SVG (filled via .faved);
      // older tiles still use a text glyph.
      if (!fav.querySelector('svg')) fav.textContent = data.favourite ? '♥' : '♡';
      // In the Favourites tab, un-favouriting drops the tile from view.
      if (grid.dataset.fav && !data.favourite) {
        tile.remove();
        if (empty && !grid.querySelector('.gallery-tile')) empty.hidden = false;
      }
    } catch (_) { /* ignore */ } finally {
      fav.disabled = false;
    }
  }

  grid.addEventListener('click', (e) => {
    // The heart toggles favourite (in any mode) — handle it before selection/zoom.
    const fav = e.target.closest('.gallery-fav');
    if (fav) { e.preventDefault(); e.stopPropagation(); toggleFav(fav); return; }
    // In select mode, tapping a tile toggles its selection instead of zooming.
    if (grid.classList.contains('select-mode')) {
      const tile = e.target.closest('.gallery-tile');
      if (tile) { e.preventDefault(); tile.classList.toggle('selected'); updateSelect(); }
      return;
    }
    const clicked = e.target.closest('.gallery-tile img, .gallery-tile video');
    if (clicked) {
      const items = [...grid.querySelectorAll('.gallery-tile img, .gallery-tile video')];
      openLightbox(
        items.map((x) => ({ src: x.dataset.full || x.currentSrc || x.src, thumb: x.currentSrc || x.getAttribute('src') || '', caption: '', kind: x.tagName === 'VIDEO' ? 'video' : 'photo' })),
        items.indexOf(clicked),
        (end) => { if (items[end]) items[end].scrollIntoView({ block: 'center' }); }
      );
    }
  });
}

// Gallery bulk-assign mode: tap tiles to toggle selection (no lightbox), then
// Save posts the full selected set as the collection's membership.
function initGalleryAssign(grid) {
  const collId = grid.dataset.collection;
  const countEl = document.getElementById('assignCount');
  const saveBtn = document.getElementById('assignSave');

  const update = () => {
    const n = grid.querySelectorAll('.gallery-tile.selected').length;
    if (countEl) countEl.textContent = `${n} ${n === 1 ? 'image' : 'images'} selected`;
  };

  grid.addEventListener('click', (e) => {
    const tile = e.target.closest('.gallery-tile');
    if (!tile) return;
    e.preventDefault();
    tile.classList.toggle('selected');
    update();
  });
  update();

  if (saveBtn) saveBtn.addEventListener('click', async () => {
    const ids = [...grid.querySelectorAll('.gallery-tile.selected')].map((t) => t.dataset.id);
    saveBtn.disabled = true;
    try {
      await fetch('/gallery/collections/' + collId + '/assign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      window.location.href = '/gallery?collection=' + collId; // back to the collection
    } catch (_) {
      saveBtn.disabled = false;
    }
  });
}


// ── Global search dropdown ──────────────────────────────────────────────────
// Typing in the header search shows matches from every part of the site
// (pages, folders, stories, photos/videos, Discover, storytellers, admin
// users) with the matched text highlighted. Arrow keys + Enter pick a result;
// Enter with nothing picked still searches the current page as before.
function initGlobalSearch(form, input) {
  const box = document.createElement('div');
  box.className = 'gsearch';
  box.id = 'globalSearchResults';
  box.setAttribute('role', 'listbox');
  box.hidden = true;
  form.appendChild(box);
  input.setAttribute('aria-controls', box.id);
  input.setAttribute('aria-autocomplete', 'list');
  input.placeholder = 'Search everything…';

  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const mark = (text, q) => {
    const src = String(text == null ? '' : text);
    if (!q) return esc(src);
    const lower = src.toLowerCase(); const n = q.toLowerCase();
    let out = ''; let i = 0; let hit;
    while ((hit = lower.indexOf(n, i)) !== -1) {
      out += esc(src.slice(i, hit)) + '<mark>' + esc(src.slice(hit, hit + n.length)) + '</mark>';
      i = hit + n.length;
    }
    return out + esc(src.slice(i));
  };

  let timer = null; let seq = 0; let active = -1; let links = [];
  const close = () => { box.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); };
  const open = () => { box.hidden = false; input.setAttribute('aria-expanded', 'true'); };
  const setActive = (i) => {
    links.forEach((a) => a.classList.remove('active'));
    active = links.length ? (i + links.length) % links.length : -1;
    if (active >= 0) { links[active].classList.add('active'); links[active].scrollIntoView({ block: 'nearest' }); }
  };

  const render = (data) => {
    const q = data.q;
    if (!data.groups.length) {
      box.innerHTML = '<div class="gsearch-empty">No results for “' + esc(q) + '”</div>';
    } else {
      box.innerHTML = data.groups.map((g) => (
        '<div class="gsearch-group"><div class="gsearch-label">' + esc(g.label) +
        (g.total > g.items.length ? ' <span>' + g.total.toLocaleString('en-US') + '</span>' : '') + '</div>' +
        g.items.map((it) => (
          '<a class="gsearch-item" role="option" href="' + esc(it.url) + '">' +
            (it.thumb ? '<span class="gsearch-thumb' + (it.video ? ' is-video' : '') + '"><img src="' + esc(it.thumb) + '" alt="" loading="lazy"></span>'
                      : '<span class="gsearch-thumb gsearch-ic">' + esc((g.label || '?').charAt(0)) + '</span>') +
            '<span class="gsearch-text"><span class="gsearch-title">' + mark(it.title, q) + '</span>' +
            (it.sub ? '<span class="gsearch-sub">' + mark(it.sub, q) + '</span>' : '') + '</span>' +
          '</a>'
        )).join('') + '</div>'
      )).join('') +
      '<button type="button" class="gsearch-page">Search this page for “' + esc(q) + '” ↵</button>';
    }
    box.querySelectorAll('.gsearch-thumb img').forEach((img) => img.addEventListener('error', () => img.remove(), { once: true }));
    const pageBtn = box.querySelector('.gsearch-page');
    if (pageBtn) pageBtn.addEventListener('click', () => { showPageLoader(); form.submit(); });
    links = Array.from(box.querySelectorAll('.gsearch-item'));
    active = -1;
    open();
  };

  const run = () => {
    const q = input.value.trim();
    if (!q) { close(); box.innerHTML = ''; return; }
    const mine = ++seq;
    fetch('/search.json?q=' + encodeURIComponent(q), { headers: { Accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => { if (data && mine === seq && input.value.trim() === q) render(data); })
      .catch(() => {});
  };

  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 180); });
  input.addEventListener('focus', () => { if (input.value.trim() && box.innerHTML) open(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (box.hidden) run(); else setActive(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
    else if (e.key === 'Escape') { close(); }
    else if (e.key === 'Enter' && !box.hidden && active >= 0) { e.preventDefault(); window.location.href = links[active].href; }
  });
  document.addEventListener('click', (e) => { if (!form.contains(e.target)) close(); });
  form.addEventListener('submit', () => { showPageLoader(); });
}


// ── All folders: ★ favourites and drag-and-drop order ─────────────────────────
function initFolderFavsAndOrder() {
  const grid = document.getElementById('folderGrid');
  if (!grid) return;
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  grid.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-folder-fav]');
    if (!btn) return;
    e.preventDefault();
    const card = btn.closest('.g-fcard');
    const on = btn.getAttribute('aria-pressed') !== 'true';
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    card.classList.toggle('is-fav', on);
    card.dataset.fav = on ? '1' : '0';
    try {
      const res = await post('/folders/' + btn.dataset.folderFav + '/fav', { on: on ? 1 : 0 });
      if (!res.ok) throw new Error('failed');
      // Favourites lead the list: move the card to the end of the favourites.
      const cards = Array.from(grid.querySelectorAll('.g-fcard'));
      const lastFav = cards.filter((c) => c !== card && c.dataset.fav === '1').pop();
      if (on) { if (lastFav) lastFav.after(card); else grid.prepend(card); }
      else if (lastFav) lastFav.after(card);
      showToast(on ? 'Added to favourites' : 'Removed from favourites', 'success', 1800);
    } catch (_) {
      btn.setAttribute('aria-pressed', on ? 'false' : 'true');
      card.classList.toggle('is-fav', !on);
      card.dataset.fav = on ? '0' : '1';
      showToast('Could not update — please try again', 'error', 3000);
    }
  });

  if (!grid.dataset.sortable) return;
  let dragging = null; let startOrder = '';
  const order = () => Array.from(grid.querySelectorAll('.g-fcard')).map((c) => c.dataset.id);
  grid.addEventListener('dragstart', (e) => {
    const card = e.target.closest('.g-fcard');
    if (!card) return;
    dragging = card; startOrder = order().join(',');
    card.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', card.dataset.id); } catch (_) { /* old browsers */ }
  });
  grid.addEventListener('dragover', (e) => {
    if (!dragging) return;
    e.preventDefault();
    const over = e.target.closest('.g-fcard');
    if (!over || over === dragging) return;
    // Favourites stay ahead of the rest: only reorder within the same group.
    if (over.dataset.fav !== dragging.dataset.fav) return;
    const r = over.getBoundingClientRect();
    const after = (e.clientX - r.left) > r.width / 2;
    if (after) over.after(dragging); else over.before(dragging);
  });
  const finish = async () => {
    if (!dragging) return;
    dragging.classList.remove('dragging');
    dragging = null;
    const ids = order();
    if (ids.join(',') === startOrder) return;
    try {
      const res = await post('/folders/order', { ids });
      if (!res.ok) throw new Error('failed');
      showToast('Folder order saved', 'success', 1500);
    } catch (_) { showToast('Could not save the order — please try again', 'error', 3000); }
  };
  grid.addEventListener('drop', (e) => { e.preventDefault(); finish(); });
  grid.addEventListener('dragend', finish);
}

// Show Mémoire's own "updating" page (not Render's 502) while a new version
// goes live — see /sw.js.
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/sw.js').catch(function () {});
  });
}

// ── Searchable dropdown ─────────────────────────────────────────────────────
// <select data-search="placeholder"> gets a button that opens a list with a
// search box. The real <select> stays in the form (hidden) and fires `change`.
function searchSelect(sel) {
  if (sel.dataset.searchReady) return;
  sel.dataset.searchReady = '1';
  const wrap = document.createElement('div');
  wrap.className = 'ss';
  sel.parentNode.insertBefore(wrap, sel);
  wrap.appendChild(sel);
  sel.classList.add('ss-native');
  sel.tabIndex = -1;
  sel.setAttribute('aria-hidden', 'true');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ss-btn ' + (sel.className.replace('ss-native', '').trim());
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  if (sel.id) { const lab = document.querySelector('label[for="' + sel.id + '"]'); if (lab) { btn.id = sel.id + 'Btn'; lab.htmlFor = btn.id; } }
  wrap.appendChild(btn);
  const label = () => { btn.innerHTML = '<span class="ss-val">' + escapeHtml(sel.selectedOptions.length ? sel.selectedOptions[0].text : '') + '</span><span class="ss-caret" aria-hidden="true">▾</span>'; };
  label();
  sel.addEventListener('change', label);

  let pop = null; let active = 0;
  // The list lives on <body> (position: fixed) so no card around the field can
  // cover or clip it; it follows the field on scroll and resize.
  const place = () => {
    if (!pop) return;
    const r = btn.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 12;
    const up = below < 220 && r.top > below;
    pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - Math.max(r.width, 220) - 8)) + 'px';
    pop.style.width = Math.max(r.width, 220) + 'px';
    pop.style.top = up ? '' : (r.bottom + 6) + 'px';
    pop.style.bottom = up ? (window.innerHeight - r.top + 6) + 'px' : '';
    pop.querySelector('.ss-list').style.maxHeight = Math.max(120, Math.min(300, (up ? r.top : below) - 70)) + 'px';
  };
  const close = () => {
    if (!pop) return;
    pop.remove(); pop = null; btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', outside, true);
    window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place);
  };
  const outside = (e) => { if (!wrap.contains(e.target) && !(pop && pop.contains(e.target))) close(); };
  const pick = (v) => { if (sel.value !== v) { sel.value = v; sel.dispatchEvent(new Event('change', { bubbles: true })); } close(); btn.focus(); };
  const draw = (q) => {
    const list = pop.querySelector('.ss-list');
    const needle = q.trim().toLowerCase();
    const opts = Array.from(sel.options).filter((o) => !needle || o.text.toLowerCase().includes(needle));
    active = Math.max(0, Math.min(active, opts.length - 1));
    list.innerHTML = opts.length
      ? opts.map((o, i) => '<li role="option" data-v="' + escapeAttr(o.value) + '" class="ss-opt' + (i === active ? ' on' : '') + (o.value === sel.value ? ' cur' : '') + '" aria-selected="' + (o.value === sel.value) + '">' + escapeHtml(o.text) + '</li>').join('')
      : '<li class="ss-none">No match</li>';
    const on = list.querySelector('.on'); if (on) on.scrollIntoView({ block: 'nearest' });
  };
  const open = () => {
    if (pop) return close();
    pop = document.createElement('div');
    pop.className = 'ss-pop';
    pop.innerHTML = '<input type="text" class="ss-q" autocomplete="off" placeholder="' + escapeAttr(sel.dataset.search || 'Search…') + '" aria-label="' + escapeAttr(sel.dataset.search || 'Search') + '"><ul class="ss-list" role="listbox"></ul>';
    document.body.appendChild(pop);
    btn.setAttribute('aria-expanded', 'true');
    place();
    window.addEventListener('scroll', place, true); window.addEventListener('resize', place);
    const q = pop.querySelector('.ss-q');
    active = Math.max(0, Array.from(sel.options).findIndex((o) => o.value === sel.value));
    draw('');
    q.focus();
    q.addEventListener('input', () => { active = 0; draw(q.value); });
    q.addEventListener('keydown', (e) => {
      const n = pop.querySelectorAll('.ss-opt').length;
      if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(n - 1, active + 1); draw(q.value); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); draw(q.value); }
      else if (e.key === 'Enter') { e.preventDefault(); const o = pop.querySelector('.ss-opt.on'); if (o) pick(o.dataset.v); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); btn.focus(); }
      else if (e.key === 'Tab') close();
    });
    pop.querySelector('.ss-list').addEventListener('mousedown', (e) => { const o = e.target.closest('.ss-opt'); if (o) { e.preventDefault(); pick(o.dataset.v); } });
    document.addEventListener('mousedown', outside, true);
  };
  btn.addEventListener('click', open);
  btn.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' || (e.key.length === 1 && !e.metaKey && !e.ctrlKey)) { e.preventDefault(); open(); if (e.key.length === 1 && pop) { const q = pop.querySelector('.ss-q'); q.value = e.key; q.dispatchEvent(new Event('input')); } } });
}
document.addEventListener('DOMContentLoaded', () => { document.querySelectorAll('select[data-search]').forEach(searchSelect); });
