// X / Twitter: a "Save" button on every post that has photos or videos.
(function () {
  var M = window.__memoire;
  var MEDIA = '[data-testid="tweetPhoto"], [data-testid="videoPlayer"], [data-testid="videoComponent"], video, img[src*="pbs.twimg.com/media/"]';

  // The post's own link. X keeps changing its markup, so look at every link
  // in the post (timestamp, views, photo links…) and take the first
  // /<user>/status/<id> that isn't a quoted post's.
  var STATUS_RE = /^\/(?:[^/?#]+|i(?:\/web)?)\/status(?:es)?\/(\d+)/;
  function statusLink(article) {
    var best = null;
    var links = article.querySelectorAll('a[href*="/status/"], [data-href*="/status/"]');
    for (var i = 0; i < links.length; i++) {
      var el = links[i];
      var raw = el.getAttribute('href') || el.getAttribute('data-href') || '';
      var path;
      try { path = new URL(raw, location.origin).pathname; } catch (_) { continue; }
      var m = path.match(STATUS_RE);
      if (!m) continue;
      // Skip links inside a quoted post (a nested box with its own author).
      var quoted = el.closest('[role="link"]:not(a)');
      if (quoted && quoted !== article && article.contains(quoted) && !el.querySelector('time')) { if (!best) best = m[1]; continue; }
      return 'https://x.com/i/status/' + m[1];
    }
    if (best) return 'https://x.com/i/status/' + best;
    // Open post page: the address bar has it.
    var here = location.pathname.match(STATUS_RE);
    if (here && document.querySelectorAll('article').length && document.querySelector('article') === article) return 'https://x.com/i/status/' + here[1];
    console.warn('[Mémoire] no status link in post; links seen:', [].map.call(article.querySelectorAll('a[href]'), function (a) { return a.getAttribute('href'); }).slice(0, 20));
    return null;
  }

  function domPhotos(article) {
    var seen = {};
    var out = [];
    article.querySelectorAll('img[src*="pbs.twimg.com/media/"]').forEach(function (img) {
      var m = img.src.match(/^https:\/\/pbs\.twimg\.com\/media\/([\w-]+)/);
      if (!m || seen[m[1]]) return;
      // Skip the photos of a quoted post shown inside this one.
      var q = img.closest('div[role="link"]');
      if (q && article.contains(q) && q.querySelector('[data-testid="User-Name"]')) return;
      seen[m[1]] = 1;
      var fmt = new URL(img.src).searchParams.get('format') || 'jpg';
      // X lays a 4-photo grid out in columns, so page order is 1,3,2,4: use
      // the photo number in the link (/photo/N) to keep the post's own order.
      var a = img.closest('a[href*="/photo/"]');
      var n = a ? parseInt((a.getAttribute('href').match(/\/photo\/(\d+)/) || [])[1], 10) : NaN;
      out.push({ url: 'https://pbs.twimg.com/media/' + m[1] + '?format=' + fmt + '&name=orig', n: isNaN(n) ? 99 + out.length : n });
    });
    out.sort(function (x, y) { return x.n - y.n; });
    return out.map(function (o) { return { url: o.url }; });
  }

  // The post's own text, for naming its folder (quoted posts are skipped).
  function caption(article) {
    var t = article.querySelector('[data-testid="tweetText"]');
    return t ? t.innerText : '';
  }

  async function save(article, btn) {
    var link = statusLink(article);
    if (!link) {
      // No link to the post: save the photos visible on screen instead.
      var only = domPhotos(article);
      if (!only.length) return M.toast('Couldn’t find this post’s link. Open the post itself and press Save to Mémoire.', false);
      M.busy(btn, true, 'Saving…');
      var r = await M.call('/urls', { source: 'X', link: location.href, items: only, caption: caption(article) });
      M.busy(btn, false, r.error ? 'Save' : 'Saved ✓');
      return M.toast(r.error || r.message, !r.error);
    }
    M.busy(btn, true, 'Saving…');
    var d = await M.call('/link', { link: link });
    if (d.error && !/import key|reach Mémoire|reload/i.test(d.error)) {
      // Sensitive / protected posts: fall back to the photos visible on screen.
      var photos = domPhotos(article);
      if (photos.length) d = await M.call('/urls', { source: 'X', link: link, items: photos, caption: caption(article) });
      if (!d.error && article.querySelector('video')) d.message += ' (this post’s video could not be saved)';
    }
    M.busy(btn, false, d.error ? 'Save' : 'Saved ✓');
    M.toast(d.error || d.message, !d.error);
  }

  function decorate(article) {
    if (article.dataset.memoire) return;
    if (!article.querySelector(MEDIA)) return;
    article.dataset.memoire = '1';
    var wrap = document.createElement('div');
    wrap.className = 'memoire-save-wrap';
    wrap.style.cssText = 'display:flex;align-items:center;flex:none;margin-left:8px;';
    var btn = M.button('Save');
    btn.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); save(article, btn); });
    wrap.appendChild(btn);
    // Normally in the reply/repost/like row; if X changes that row, put it
    // under the photos instead so it is never missing.
    var bars = article.querySelectorAll('[role="group"]');
    var bar = bars[bars.length - 1];
    if (bar) { bar.appendChild(wrap); return; }
    var media = article.querySelector('[data-testid="tweetPhoto"], [data-testid="videoPlayer"], [data-testid="videoComponent"], img[src*="pbs.twimg.com/media/"], video');
    var host = (media && media.closest('div[aria-labelledby]')) || media && media.parentElement || article;
    wrap.style.margin = '8px 0';
    host.parentElement ? host.parentElement.insertBefore(wrap, host.nextSibling) : article.appendChild(wrap);
  }

  // Single post page: a floating button too, saving the post in the address bar.
  var floating = null;
  function syncFloating() {
    var onPost = /^\/[^/]+\/status\/\d+/.test(location.pathname);
    if (onPost && !floating) {
      floating = M.button('Save to Mémoire');
      floating.style.position = 'fixed';
      floating.style.right = '20px';
      floating.style.bottom = '76px';
      floating.style.zIndex = '2147483646';
      floating.style.height = '36px';
      floating.style.padding = '0 16px';
      floating.addEventListener('click', function () {
        var main = document.querySelector('article');
        if (main) return save(main, floating);
        M.busy(floating, true, 'Saving…');
        M.call('/link', { link: location.href }).then(function (d) {
          M.busy(floating, false, d.error ? 'Save to Mémoire' : 'Saved ✓');
          M.toast(d.error || d.message, !d.error);
        });
      });
      document.documentElement.appendChild(floating);
    } else if (!onPost && floating) {
      floating.remove(); floating = null;
    }
    if (floating && onPost && floating.textContent === 'Saved ✓' && floating.dataset.path !== location.pathname) floating.textContent = 'Save to Mémoire';
    if (floating) floating.dataset.path = location.pathname;
  }

  function scan() {
    syncFloating();
    // X dropped its data-testid labels (Nov 2026), so match every post <article>
    // (skipping any nested inside another post, e.g. quoted posts).
    document.querySelectorAll('article').forEach(function (a) {
      if (a.parentElement && a.parentElement.closest('article')) return;
      decorate(a);
    });
  }
  console.info('[Mémoire] Save buttons ready on X');
  var pending = false;
  new MutationObserver(function () {
    if (pending) return;
    pending = true;
    requestAnimationFrame(function () { pending = false; scan(); });
  }).observe(document.body, { childList: true, subtree: true });
  scan();
})();
