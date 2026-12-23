/* Netflix Browse 0.6.0: browse the website with the remote, play in the Netflix app.
   Runs only on netflix.com. Sends nothing anywhere and does not touch DRM. */
(function () {
  'use strict';
  if (window.top !== window || !/(^|\.)netflix\.com$/.test(location.hostname)) return;
  if (window.__nfTv) return;
  window.__nfTv = true;

  var KEY = { ENTER: 13, LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, BACK: 10009, PLAYPAUSE: 10252, YELLOW: 405, BLUE: 406, IME_DONE: 65376, IME_CANCEL: 65385 };
  var SELECTOR = 'a[href],button,input,select,textarea,[role="button"],[role="link"],[tabindex="0"]';
  var current = null, ring, panel, lines = {};

  // Diagnostics: only watches and reports what the page does, and changes nothing
  var log = [], logBox, t0 = Date.now();
  function note(text) {
    text = String(text).replace(/https?:\/\/([^\/\s?]+)\S*/g, '$1').slice(0, 110);
    if (log.length && log[log.length - 1].text === text) return;
    log.push({ t: Math.round((Date.now() - t0) / 1000), text: text });
    if (log.length > 10) log.shift();
    showLog();
  }
  function showLog() {
    if (logBox) logBox.textContent = log.map(function (l) { return l.t + 's  ' + l.text; }).join('\n');
  }
  var nativeRequest = navigator.requestMediaKeySystemAccess;
  if (nativeRequest) {
    try {
      navigator.requestMediaKeySystemAccess = function (system, configs) {
        var p = nativeRequest.call(navigator, system, configs), level = '';
        try { level = configs[0].videoCapabilities[0].robustness || ''; } catch (e) {}
        p.then(function () { note('DRM ok: ' + system + ' ' + level); },
          function (e) { note('DRM refused: ' + system + ' ' + level + ' ' + e.name); });
        return p;
      };
    } catch (e) { note('Could not watch DRM requests'); }
  }
  window.addEventListener('error', function (e) { if (e.message) note('Error: ' + e.message); }, true);
  window.addEventListener('unhandledrejection', function (e) { note('Rejected: ' + ((e.reason && (e.reason.message || e.reason.name)) || e.reason)); });
  ['encrypted', 'loadedmetadata', 'waitingforkey', 'playing', 'stalled', 'error'].forEach(function (type) {
    document.addEventListener(type, function (e) {
      var v = e.target;
      if (!v || v.tagName !== 'VIDEO') return;
      note('Video ' + type + (type === 'error' && v.error ? ' ' + v.error.code + ' ' + (v.error.message || '') : ''));
    }, true);
  });

  // service.js changes the identity, then reloads the page
  function identity() {
    return /Chrome\/\d/.test(navigator.userAgent) ? 'as the TV browser' : 'as the TV app (helper has not changed it)';
  }
  window.__nfTvNote = note;

  // OK on a title opens it in the installed Netflix app
  function titleId() {
    var el = current, id = null;
    for (var i = 0; el && i < 1 && !id; i++, el = el.parentElement) {
      var links = [el].concat(i < 3 ? [].slice.call(el.querySelectorAll('a[href]'), 0, 1) : []);
      links.forEach(function (a) {
        var m = a && a.getAttribute && (a.getAttribute('href') || '').match(/(?:\/watch\/|\/title\/|[?&]jbv=)(\d+)/);
        if (m && !id) id = m[1];
      });
    }
    return id;
  }
  var lastOpen = 0;
  function handoff(id) {
    if (!id || Date.now() - lastOpen < 1500) return;
    if (typeof window.nfTvSend !== 'function') { note('Helper is not connected yet'); return; }
    lastOpen = Date.now();
    var named = current && (current.getAttribute('aria-label') ? current : current.querySelector('[aria-label],img[alt]'));
    var name = named ? named.getAttribute('aria-label') || named.getAttribute('alt') : '';
    var context = current && (current.closest('[data-ui-tracking-context]') || current.querySelector('[data-ui-tracking-context]'));
    var other = context && (decodeURIComponent(context.getAttribute('data-ui-tracking-context')).match(/"video_id":"?(\d+)/) || [])[1];
    note('You picked: ' + (name || 'no name') + ', ' + id + (other && other !== id ? ' (page also says ' + other + ')' : ''));
    window.nfTvSend(id);
  }

  function watching() { return location.pathname.indexOf('/watch') === 0; }
  function isText(el) {
    return !!el && (el.tagName === 'TEXTAREA' ||
      (el.tagName === 'INPUT' && !/^(checkbox|radio|submit|button|hidden)$/.test(el.type)));
  }
  function typing() { return isText(document.activeElement); }
  function visible(el) {
    var r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || el.disabled) return false;
    var x = r.left + r.width / 2;
    if (x < 0 || x > innerWidth) return false;
    var s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none';
  }

  function candidates() {
    var root = document;
    var dialogs = [].filter.call(document.querySelectorAll('[role="dialog"]'), visible);
    if (dialogs.length) root = dialogs[dialogs.length - 1];
    return [].filter.call(root.querySelectorAll(SELECTOR), function (el) {
      var parent = el.parentElement && el.parentElement.closest(SELECTOR);
      return visible(el) && !(parent && root.contains(parent) && parent !== root);
    });
  }

  function nearest(key) {
    var a = current.getBoundingClientRect(), best = null, bestScore = Infinity;
    var ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    candidates().forEach(function (el) {
      if (el === current) return;
      var b = el.getBoundingClientRect();
      var dx = b.left + b.width / 2 - ax, dy = b.top + b.height / 2 - ay, main, cross;
      if (key === KEY.LEFT || key === KEY.RIGHT) {
        // Stay on the same row
        if (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) <= 0) return;
        main = key === KEY.RIGHT ? dx : -dx; cross = Math.abs(dy);
      } else {
        main = key === KEY.DOWN ? dy : -dy; cross = Math.abs(dx) * 0.3;
        if (main < Math.min(a.height, b.height) / 2) return;
      }
      if (main <= 1) return;
      var score = main + cross;
      if (score < bestScore) { bestScore = score; best = el; }
    });
    return best;
  }

  function select(el) {
    if (!el) return;
    if (isText(document.activeElement) && document.activeElement !== el) document.activeElement.blur();
    current = el;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    drawRing();
  }

  // Rows on the website are paged: press the row's own arrow at either end
  function pageRow(key) {
    var arrow = key === KEY.RIGHT ? '.handleNext' : '.handlePrev';
    for (var n = current.parentElement, i = 0; n && i < 12; n = n.parentElement, i++) {
      var h = n.querySelector(arrow);
      if (h) {
        var row = n;
        h.click();
        setTimeout(function () {
          var items = candidates().filter(function (el) { return row.contains(el) && !/handle(Next|Prev)/.test(el.className); });
          if (items.length) select(key === KEY.RIGHT ? items[0] : items[items.length - 1]);
        }, 900);
        return;
      }
    }
  }

  function move(key) {
    if (!current || !document.contains(current) || !visible(current) || candidates().indexOf(current) < 0) {
      var c = candidates().filter(function (el) {
        var r = el.getBoundingClientRect();
        return r.bottom > 0 && r.top < innerHeight;
      });
      select(c[0]);
      return;
    }
    var next = nearest(key);
    if (next && !(/handle(Next|Prev)/.test(next.className))) select(next);
    else if (key === KEY.LEFT || key === KEY.RIGHT) pageRow(key);
  }

  function drawRing() {
    if (!ring) return;
    if (!current || !document.contains(current) || watching()) { ring.style.display = 'none'; return; }
    var r = current.getBoundingClientRect();
    ring.style.display = 'block';
    ring.style.left = r.left - 4 + 'px';
    ring.style.top = r.top - 4 + 'px';
    ring.style.width = r.width + 'px';
    ring.style.height = r.height + 'px';
  }

  function stop(e) { e.preventDefault(); e.stopImmediatePropagation(); }

  window.addEventListener('keydown', function (e) {
    var k = e.keyCode, video = document.querySelector('video');
    if (k === KEY.YELLOW) { stop(e); panel.style.display = panel.style.display === 'none' ? 'block' : 'none'; return; }
    if (k === KEY.BLUE) { stop(e); if (typeof window.nfTvSend === 'function') window.nfTvSend('next'); return; }
    if (k === KEY.PLAYPAUSE && video) { stop(e); if (video.paused) video.play(); else video.pause(); return; }
    if (k === KEY.BACK) {
      stop(e);
      if (typing()) document.activeElement.blur();
      else if (location.pathname === '/browse' && !/jbv=/.test(location.search)) { window.scrollTo(0, 0); current = null; }
      else history.back();
      return;
    }
    if (k === KEY.IME_DONE || k === KEY.IME_CANCEL) { if (document.activeElement) document.activeElement.blur(); return; }
    if (watching()) return; // Netflix's own player handles arrows and OK
    if (k >= KEY.LEFT && k <= KEY.DOWN) {
      if (typing() && (k === KEY.LEFT || k === KEY.RIGHT)) return;
      stop(e); move(k);
    } else if (k === KEY.ENTER && current && document.contains(current)) {
      if (typing()) return;
      stop(e);
      if (isText(current) || current.tagName === 'SELECT') current.focus();
      else if (titleId() && typeof window.nfTvSend === 'function') handoff(titleId());
      else current.click();
    }
  }, true);

  function line(id, text, colour) {
    if (!lines[id]) { lines[id] = document.createElement('div'); panel.appendChild(lines[id]); }
    lines[id].textContent = text;
    lines[id].style.color = colour || '#fff';
  }

  function drmCheck(id, label, system) {
    if (!nativeRequest) { line(id, label + ': NO', '#ff7070'); return Promise.resolve(false); }
    return nativeRequest.call(navigator, system, [{
      initDataTypes: ['cenc'],
      videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.640028"' }],
      audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }]
    }]).then(function () { line(id, label + ': YES', '#7dff9a'); return true; },
      function () { line(id, label + ': NO', '#ff7070'); return false; });
  }

  function start() {
    if (!document.body) { setTimeout(start, 100); return; }
    ring = document.createElement('div');
    ring.style.cssText = 'position:fixed;display:none;border:4px solid #fff;border-radius:6px;box-shadow:0 0 0 2px #000;pointer-events:none;box-sizing:content-box;z-index:2147483646';
    panel = document.createElement('div');
    panel.style.cssText = 'position:fixed;right:24px;bottom:24px;padding:16px 20px;background:rgba(0,0,0,.88);border:2px solid #888;border-radius:8px;font:20px/1.5 sans-serif;pointer-events:none;z-index:2147483647';
    document.documentElement.appendChild(ring);
    document.documentElement.appendChild(panel);

    var ua = navigator.userAgent;
    line('title', 'Netflix Browse 0.6.0 (yellow hides this, blue changes how OK opens)');
    line('ua', 'Tizen ' + ((ua.match(/Tizen ([\d.]+)/) || [])[1] || '?') + ', Chrome ' + ((ua.match(/Chrome\/(\d+)/) || [])[1] || '?'));
    line('id', 'Identified ' + identity());
    line('helper', 'Helper: waiting');
    line('wv', 'Widevine: checking'); line('pr', 'PlayReady: checking'); line('result', 'Result: checking');
    line('video', 'Video: not started');
    logBox = document.createElement('div');
    logBox.style.cssText = 'white-space:pre-wrap;max-width:760px;margin-top:8px;font:16px/1.4 monospace;color:#ffd97a';
    panel.appendChild(logBox);
    showLog();
    Promise.all([
      drmCheck('wv', 'Widevine', 'com.widevine.alpha'),
      drmCheck('pr', 'PlayReady', 'com.microsoft.playready')
    ]).then(function (ok) {
      if (ok[0] || ok[1]) line('result', 'Result: promising. Sign in and play something.', '#7dff9a');
      else line('result', 'Result: playback will not work here. No need to sign in.', '#ff7070');
    });
    setInterval(function () {
      drawRing();
      // Anything that still reaches the web player goes to the app instead
      var playing = location.pathname.match(/^\/watch\/(\d+)/);
      if (playing && typeof window.nfTvSend === 'function' && Date.now() - lastOpen > 3000) { handoff(playing[1]); history.back(); }
      if (typeof window.nfTvSend === 'function') line('helper', 'Helper: connected', '#7dff9a');
      var v = watching() && document.querySelector('video');
      if (v && v.currentTime > 0 && v.videoWidth) line('video', 'Video: PLAYING at ' + v.videoWidth + 'x' + v.videoHeight, '#7dff9a');
    }, 250);
  }
  start();
})();
