/* Netflix Browse 0.6.0 helper. Runs inside TizenBrew's background service on the TV.
   1. Makes the Netflix page identify itself the way the TV's own browser does (real engine version).
   2. Closes Netflix if it is already open, then opens the chosen title in it.
   3. Brings this app back once Netflix is closed.
   It only talks to this TV. */
'use strict';
var http = require('http'), https = require('https'), crypto = require('crypto');
var page = null, busy = false, trip = 0, way = 0, tvHost = '127.0.0.1';

// Small WebSocket client, so nothing else needs downloading
function openSocket(opts, onMessage, onClose, onOpen, onFail) {
  opts.headers = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': 13,
    'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64') };
  var req = (opts.secure ? https : http).request(opts), done = false;
  function fail(e) { if (!done) { done = true; onFail(e); } }
  req.on('error', fail);
  req.on('response', function (res) { res.resume(); fail(new Error('HTTP ' + res.statusCode)); });
  req.on('upgrade', function (res, sock, head) {
    done = true;
    var buf = Buffer.alloc(0), parts = [], closed = false;
    function write(op, data) {
      var n = data.length, h, mask = crypto.randomBytes(4), out = Buffer.alloc(n), i;
      if (n < 126) { h = Buffer.from([128 | op, 128 | n]); }
      else if (n < 65536) { h = Buffer.alloc(4); h[0] = 128 | op; h[1] = 254; h.writeUInt16BE(n, 2); }
      else { h = Buffer.alloc(10); h[0] = 128 | op; h[1] = 255; h.writeUInt32BE(0, 2); h.writeUInt32BE(n, 6); }
      for (i = 0; i < n; i++) out[i] = data[i] ^ mask[i & 3];
      if (!closed) sock.write(Buffer.concat([h, mask, out]));
    }
    var conn = {
      send: function (o) { write(1, Buffer.from(JSON.stringify(o))); },
      close: function () { sock.destroy(); }
    };
    function read(chunk) {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        var op = buf[0] & 15, fin = buf[0] & 128, len = buf[1] & 127, at = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = buf.readUInt32BE(2) * 4294967296 + buf.readUInt32BE(6); at = 10; }
        if (buf.length < at + len) return;
        var data = buf.slice(at, at + len);
        buf = buf.slice(at + len);
        if (op === 8) { sock.destroy(); return; }
        if (op === 9) { write(10, data); continue; }
        if (op > 2) continue;
        parts.push(data);
        if (fin) {
          var text = Buffer.concat(parts).toString(), msg = null;
          parts = [];
          try { msg = JSON.parse(text); } catch (e) {}
          if (msg) onMessage(msg, conn);
        }
      }
    }
    sock.on('data', read);
    sock.on('error', function () {});
    sock.on('close', function () { if (!closed) { closed = true; onClose(conn); } });
    onOpen(conn);
    if (head && head.length) read(head);
  });
  req.setTimeout(opts.wait || 4000, function () { if (!done) req.abort(); });
  req.end();
}

// TizenBrew already holds a connection to its own page's debugger: reuse that address
function debuggers() {
  var seen = {};
  return process._getActiveHandles().filter(function (h) {
    var key = h && h.remotePort && h.remoteAddress && h.remoteAddress.replace('::ffff:', '') + ':' + h.remotePort;
    if (!key || seen[key] || [443, 8001, 8002, 8080, 26101].indexOf(h.remotePort) >= 0 || h.localPort === 8081) return false;
    seen[key] = true;
    return true;
  }).map(function (h) { return { host: h.remoteAddress.replace('::ffff:', ''), port: h.remotePort }; });
}

function findNetflix(list, cb) {
  var d = list.shift();
  if (!d) return cb(null);
  var ended = false;
  function next() { if (!ended) { ended = true; findNetflix(list, cb); } }
  var req = http.get({ host: d.host, port: d.port, path: '/json', agent: false }, function (res) {
    var body = '';
    res.on('data', function (c) { body += c; });
    res.on('end', function () {
      var hit = null;
      try {
        hit = JSON.parse(body).filter(function (t) { return /^https:\/\/([a-z0-9-]+\.)*netflix\.com\//.test(t.url); })[0];
      } catch (e) {}
      if (!hit || ended) return next();
      ended = true;
      cb({ host: d.host, port: d.port, id: hit.id });
    });
  });
  req.on('error', next);
  req.setTimeout(2000, function () { req.abort(); next(); });
}

function say(text) {
  if (page) page.send({ id: 90, method: 'Runtime.evaluate', params: { expression: 'window.__nfTvNote&&window.__nfTvNote(' + JSON.stringify(text) + ')' } });
}

function attach(target) {
  busy = true;
  tvHost = target.host;
  openSocket({ host: target.host, port: target.port, path: '/devtools/page/' + target.id }, function (msg, conn) {
    if (msg.id === 1) {
      var ua = String(msg.result && msg.result.result && msg.result.result.value || '');
      if (/Chrome\/\d/.test(ua)) return;
      var engine = (ua.match(/Gecko\) (?:Version\/)?(\d{2,3}\.[\d.]+)/) || [])[1], tz = (ua.match(/Tizen ([\d.]+)/) || [])[1];
      if (!engine || !tz) return say('Helper: unknown browser ' + ua.slice(-60));
      var sb = { '6.5': '5.0', '7.0': '6.0', '8.0': '7.0', '9.0': '8.0' }[tz] || '6.0';
      conn.send({ id: 2, method: 'Network.setUserAgentOverride', params: { userAgent: 'Mozilla/5.0 (SMART-TV; Linux; Tizen ' + tz +
        ') AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/' + sb + ' Chrome/' + engine + ' TV Safari/537.36' } });
    } else if (msg.id === 2) {
      if (msg.error) return say('Helper: could not change identity, ' + msg.error.message);
      conn.send({ id: 3, method: 'Page.navigate', params: { url: 'https://www.netflix.com/browse' } });
    } else if (msg.method === 'Runtime.bindingCalled' && msg.params.name === 'nfTvSend') {
      var id = String(msg.params.payload);
      if (/^\d{5,12}$/.test(id)) openTitle(id);
      else if (id === 'next') { way = (way + 1) % WAYS.length; say('OK now uses way ' + (way + 1) + ' of ' + WAYS.length); }
    }
  }, function (conn) { if (page === conn) page = null; }, function (conn) {
    page = conn; busy = false;
    conn.send({ id: 10, method: 'Runtime.enable' });
    conn.send({ id: 11, method: 'Runtime.addBinding', params: { name: 'nfTvSend' } });
    conn.send({ id: 1, method: 'Runtime.evaluate', params: { expression: 'navigator.userAgent', returnByValue: true } });
  }, function () { busy = false; });
}

var NETFLIX = '3201907018807';

// One request to the TV itself: cb(status, body), status 0 if it did not answer
function ask(verb, host, port, path, body, cb) {
  var ended = false;
  function end(code, text) { if (!ended) { ended = true; cb(code, text); } }
  var req = http.request({ method: verb, host: host, port: port, path: path, agent: false,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body || '') } }, function (res) {
    var text = '';
    res.on('data', function (c) { text += c; });
    res.on('end', function () { end(res.statusCode, text); });
  });
  req.on('error', function () { end(0, ''); });
  req.setTimeout(3000, function () { req.abort(); end(0, ''); });
  req.end(body || '');
}

function isRunning(cb) {
  ask('GET', '127.0.0.1', 8001, '/api/v2/applications/' + NETFLIX, '', function (code, text) {
    var info = {};
    try { info = JSON.parse(text); } catch (e) {}
    cb(typeof info.running === 'boolean' ? info.running : null);
  });
}

// An open Netflix ignores new titles, so close it and wait until it has gone
function closeNetflix(mine, done) {
  isRunning(function (running) {
    if (mine !== trip) return;
    if (running === false) return done('was closed');
    ask('DELETE', '127.0.0.1', 8001, '/api/v2/applications/' + NETFLIX, '', function (a) {
      ask('DELETE', tvHost, 8080, '/ws/apps/Netflix/run', '', function (b) {
        var tries = 0;
        (function check() {
          if (mine !== trip) return;
          isRunning(function (still) {
            if (mine !== trip) return;
            if (still === false) return done('closed first (' + a + '/' + b + ')');
            if (++tries >= 10) return done(still ? 'would not close (' + a + '/' + b + ')' : 'state unknown (' + a + '/' + b + ')');
            setTimeout(check, 500);
          });
        })();
      });
    });
  });
}

var WAYS = [
  function appLink(link, done) {
    tizen.application.launchAppControl(
      new tizen.ApplicationControl('http://samsung.com/appcontrol/operation/eden_resume', null, null, null,
        [new tizen.ApplicationControlData('PAYLOAD', [link])]),
      NETFLIX, function () { done(''); }, function (e) { done(e && e.name || String(e)); });
  },
  // The TV's remote control port. The TV asks for permission the first time. Its certificate is
  // self-signed, so the check is skipped for this one connection, which never leaves the TV.
  function remoteLink(link, done) {
    var name = Buffer.from('Netflix Browse').toString('base64');
    openSocket({ secure: true, rejectUnauthorized: false, host: '127.0.0.1', port: 8002, wait: 30000,
      path: '/api/v2/channels/samsung.remote.control?name=' + encodeURIComponent(name) }, function (msg, conn) {
      if (msg.event === 'ms.channel.connect') {
        conn.send({ method: 'ms.channel.emit', params: { event: 'ed.apps.launch', to: 'host',
          data: { appId: NETFLIX, action_type: 'DEEP_LINK', metaTag: link } } });
        setTimeout(conn.close, 5000);
        done('');
      } else if (/unauthorized|timeOut/i.test(msg.event || '')) { conn.close(); done('permission refused'); }
    }, function () {}, function () {}, function (e) { done(e.message); });
  },
  // The casting route phones use
  function castLink(link, done) {
    ask('POST', tvHost, 8080, '/ws/apps/Netflix', link, function (code) { done(code === 200 || code === 201 ? '' : 'answer ' + code); });
  }
];

function openTitle(id) {
  var mine = ++trip, used = way;
  closeNetflix(mine, function (state) {
    say('Netflix ' + state + ', opening ' + id + ' with way ' + (used + 1));
    function done(problem) {
      if (mine !== trip) return;
      if (problem) return say('Way ' + (used + 1) + ' failed: ' + problem);
      waitForReturn(mine);
    }
    try { WAYS[used]('m=https://www.netflix.com/title/' + id + '&source_type=4', done); } catch (e) { done(e.name || String(e)); }
  });
}

// Is Netflix on screen? Calls back with true, false or null (unknown)
function netflixOnScreen(cb) {
  var ended = false;
  function end(v) { if (!ended) { ended = true; cb(v); } }
  function running() {
    try {
      tizen.application.getAppsContext(function (list) {
        end(list.some(function (a) { return a.appId === NETFLIX || a.appId === 'org.tizen.netflix-app'; }));
      }, function () { end(null); });
    } catch (e) { end(null); }
  }
  var req = http.get({ host: '127.0.0.1', port: 8001, path: '/api/v2/applications/' + NETFLIX, agent: false }, function (res) {
    var body = '';
    res.on('data', function (c) { body += c; });
    res.on('end', function () {
      var info = {};
      try { info = JSON.parse(body); } catch (e) {}
      if (typeof info.visible === 'boolean') end(info.visible); else running();
    });
  });
  req.on('error', running);
  req.setTimeout(2000, function () { req.abort(); });
}

// Come back once per title opened, and only after Netflix has actually been on screen
function waitForReturn(mine) {
  var seen = false, away = 0, checks = 0;
  (function check() {
    if (mine !== trip) return;
    netflixOnScreen(function (on) {
      if (mine !== trip) return;
      checks++;
      if (on) { seen = true; away = 0; } else if (on === false && seen) away++;
      if (away >= 2) {
        try { tizen.application.launch(tizen.application.getAppInfo().packageId + '.TizenBrewStandalone', function () { say('Back from Netflix'); },
          function (e) { say('Could not return: ' + (e && e.name || e)); }); } catch (e) { say('Could not return: ' + (e.name || e)); }
        return;
      }
      if (!seen && checks > 45) return say('Netflix was never seen on screen');
      setTimeout(check, 1000);
    });
  })();
}

setInterval(function () {
  if (busy) return;
  busy = true;
  findNetflix(debuggers(), function (target) {
    busy = false;
    if (!target && page) { page.close(); page = null; }   // left Netflix: put the identity back
    if (target && !page) attach(target);
  });
}, 1000);
