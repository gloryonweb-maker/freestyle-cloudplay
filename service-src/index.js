'use strict';

/*
 * CloudPlay background service.
 *
 * The Xbox site replaces the app's own page, so the app loses its code as
 * soon as the site opens. This service brings it back: it asks the
 * projector's developer daemon (sdbd, 127.0.0.1:26101) to restart CloudPlay
 * with its web inspector on, attaches to it over the DevTools protocol, and
 * registers inject.js to run in every page the app opens.
 *
 * It only uses the Page domain (no Runtime/Debugger), which keeps the
 * inspector cheap while the game runs.
 *
 * The app page talks to it over plain HTTP on 127.0.0.1:8095:
 *   GET /status -> {"state": "idle"|"starting"|"ready"|"failed", "error": "..."}
 *   GET /start  -> starts the attach if not running yet
 *   GET /update?have=1.0.6 -> {"state": "none"|"available"|..., "latest": "1.0.7"}
 *   GET /update/install     -> downloads and installs the latest release
 *
 * Needs: developer mode on, Host PC IP set to 127.0.0.1.
 */

var http = require('http');
var adbhost = require('adbhost');
var WebSocket = require('ws');
var INJECT = require('./inject-source.js');
var css = require('./css-downlevel.js');
var js = require('./js-downlevel.js');
var updater = require('./updater.js');

var APP_ID = 'FrstyCloud.CloudPlay';
var PORT = 8095;
// Only for testing from a PC; on the projector both stay 127.0.0.1.
var HOST = process.env.CLOUDPLAY_TV_HOST || '127.0.0.1';

// "tv": the site sees a Samsung TV (its TV pages, TV-only games such as
// GTA VI; games need a controller). "pc": desktop Chrome, used only when
// the site turns the TV mode away (inject.js then opens /fallback); it
// lasts until the projector restarts, so TV mode gets tried again then.
var UA = {
  tv: 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 8.0) AppleWebKit/537.36 (KHTML, like Gecko) ' +
    '108.0.5359.1/8.0 TV Safari/537.36 FC4A1DA2-711C-4E9C-BC7F-047AF8A672EA',
  pc: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
    'Chrome/108.0.0.0 Safari/537.36'
};
var mode = 'tv';
var sendCdp = null;

function setMode(m) {
  if (!UA[m]) return;
  mode = m;
  if (sendCdp) sendCdp('Emulation.setUserAgentOverride', { userAgent: UA[mode] });
}

var state = 'idle';
var lastError = '';
var cdp = null;

function setState(s, err) {
  state = s;
  lastError = err || '';
  console.log('[cloudplay] state ' + s + (err ? ' (' + err + ')' : ''));
}

// ---------- sdb: relaunch the app with the inspector on ----------
function launchInDebug(cb) {
  var done = false;
  function finish(err, port) {
    if (done) return;
    done = true;
    cb(err, port);
  }
  var client;
  try {
    client = adbhost.createConnection({ host: HOST, port: 26101 });
  } catch (e) {
    return finish('sdb: ' + e.message);
  }
  client._stream.on('error', function (e) {
    finish('sdb: ' + (e.code || e.message) + ' (Host PC IP를 127.0.0.1로 설정해야 해요)');
  });
  client._stream.on('connect', function () {
    // Give the CNXN handshake a moment before opening a stream.
    setTimeout(function () {
      var out = '';
      var sh = client.createStream('shell:0 debug ' + APP_ID);
      sh.on('data', function (d) {
        out += d.toString();
        var m = out.match(/port:\s*(\d+)/i);
        if (m) {
          finish(null, Number(m[1]));
          setTimeout(function () { try { client._stream.end(); } catch (e) {} }, 1000);
        }
      });
      sh.on('close', function () {
        if (!done) finish('sdb: no debug port in "' + out.trim() + '"');
      });
    }, 800);
  });
  setTimeout(function () { finish('sdb: timeout'); }, 15000);
}

// Runs "shell:0 <cmd>" on the daemon; onData gets its output, onDone(err)
// runs once when the command ends or the connection fails.
function sdbShell(cmd, onData, onDone) {
  var done = false;
  function finish(err) {
    if (done) return;
    done = true;
    try { client._stream.end(); } catch (e) {}
    onDone(err);
  }
  var client;
  try {
    client = adbhost.createConnection({ host: HOST, port: 26101 });
  } catch (e) {
    return finish('sdb: ' + e.message);
  }
  client._stream.on('error', function (e) { finish('sdb: ' + (e.code || e.message)); });
  client._stream.on('connect', function () {
    setTimeout(function () {
      var sh = client.createStream('shell:0 ' + cmd);
      sh.on('data', function (d) { onData(d.toString()); });
      sh.on('end', function () { finish(); });
      sh.on('close', function () { finish(); });
    }, 800);
  });
  setTimeout(function () { finish('sdb: timeout'); }, 180000);
}

// ---------- DevTools ----------
function getJson(port, cb) {
  http.get({ host: HOST, port: port, path: '/json' }, function (res) {
    var body = '';
    res.on('data', function (c) { body += c; });
    res.on('end', function () {
      try { cb(null, JSON.parse(body)); } catch (e) { cb(e); }
    });
  }).on('error', cb);
}

function attach(port, attempt) {
  attempt = attempt || 1;
  getJson(port, function (err, targets) {
    var page = !err && targets && targets.filter(function (t) {
      return t.type === 'page' && t.webSocketDebuggerUrl;
    })[0];
    if (!page) {
      if (attempt >= 20) return setState('failed', 'inspector: ' + (err ? err.message : 'no page'));
      return setTimeout(function () { attach(port, attempt + 1); }, 750);
    }
    var ws = new WebSocket(page.webSocketDebuggerUrl.replace(/\/\/[^/]+\//, '//' + HOST + ':' + port + '/'));
    var id = 0;
    var waiting = {};
    function send(method, params, cb) {
      id += 1;
      if (cb) waiting[id] = cb;
      ws.send(JSON.stringify({ id: id, method: method, params: params || {} }));
    }
    ws.on('open', function () {
      cdp = ws;
      sendCdp = send;
      setMode(mode);
      send('Page.enable');
      // Drop the site's service worker and its cache: it would serve the
      // stylesheets from there, past the rewriting below.
      ['https://play.xbox.com', 'https://www.xbox.com'].forEach(function (origin) {
        send('Storage.clearDataForOrigin', { origin: origin, storageTypes: 'service_workers,cache_storage' });
      });
      send('Page.addScriptToEvaluateOnNewDocument', { source: INJECT });
      // Rewrite the site's stylesheets and scripts on their way in (see
      // css-downlevel.js and js-downlevel.js).
      send('Fetch.enable', { patterns: [
        { urlPattern: '*', resourceType: 'Stylesheet', requestStage: 'Response' },
        { urlPattern: 'https://play.xbox.com/*', resourceType: 'Script', requestStage: 'Response' }
      ] });
      setState('ready');
    });
    ws.on('message', function (raw) {
      var msg;
      try { msg = JSON.parse(raw); } catch (e) { return; }
      if (msg.id && waiting[msg.id]) {
        var cb = waiting[msg.id];
        delete waiting[msg.id];
        cb(msg.error, msg.result);
        return;
      }
      if (msg.method === 'Fetch.requestPaused') {
        if (msg.params.resourceType === 'Script') rewriteScript(send, msg.params);
        else rewriteStylesheet(send, msg.params);
      } else if (msg.method === 'Inspector.detached' || msg.method === 'Inspector.targetCrashed') {
        try { ws.close(); } catch (e) {}
      }
    });
    ws.on('close', function () {
      if (cdp === ws) { cdp = null; sendCdp = null; }
      setState('idle');
    });
    ws.on('error', function (e) {
      if (state !== 'ready') {
        if (attempt >= 20) return setState('failed', 'inspector: ' + e.message);
        setTimeout(function () { attach(port, attempt + 1); }, 750);
      }
    });
  });
}

// ---------- stylesheet rewriting ----------
function bufferFrom(data, enc) {
  // Buffer.from is missing in the Node.js of older TVs.
  return Buffer.from && Buffer.from !== Uint8Array.from ? Buffer.from(data, enc) : new Buffer(data, enc);
}

var cssCache = {}; // url -> rewritten text (base64), for this service's lifetime
var cssCacheSize = 0;

function rewriteStylesheet(send, p) {
  var url = p.request.url;
  function pass() { send('Fetch.continueRequest', { requestId: p.requestId }); }
  if (p.responseErrorReason || !p.responseStatusCode || p.responseStatusCode >= 300) return pass();
  function fulfill(b64) {
    var headers = (p.responseHeaders || []).filter(function (h) {
      return !/^(content-length|content-encoding)$/i.test(h.name);
    });
    send('Fetch.fulfillRequest', {
      requestId: p.requestId, responseCode: p.responseStatusCode,
      responseHeaders: headers, body: b64
    });
  }
  if (cssCache[url]) return fulfill(cssCache[url]);
  send('Fetch.getResponseBody', { requestId: p.requestId }, function (err, res) {
    if (err || !res) return pass();
    try {
      var text = res.base64Encoded ? bufferFrom(res.body, 'base64').toString('utf8') : res.body;
      var b64 = bufferFrom(css.downlevel(text), 'utf8').toString('base64');
      if (cssCacheSize < 30 * 1024 * 1024) {
        cssCache[url] = b64;
        cssCacheSize += b64.length;
      }
      fulfill(b64);
    } catch (e) {
      console.log('[cloudplay] css rewrite failed for ' + url + ': ' + e.message);
      pass();
    }
  });
}

function reopenApp() {
  try {
    tizen.application.launch(APP_ID, function () {}, function (e) {
      console.log('[cloudplay] reopen failed: ' + (e && e.message));
    });
  } catch (e) {
    console.log('[cloudplay] reopen failed: ' + e.message);
  }
}

// url -> false (left as is) or the rewritten text (base64). The site's
// script names carry a content hash, so one look per URL is enough.
var jsSeen = {};

function rewriteScript(send, p) {
  var url = p.request.url;
  function pass() { send('Fetch.continueRequest', { requestId: p.requestId }); }
  if (p.responseErrorReason || !p.responseStatusCode || p.responseStatusCode >= 300) return pass();
  var seen = jsSeen[url];
  if (seen === false) return pass();
  function fulfill(b64) {
    var headers = (p.responseHeaders || []).filter(function (h) {
      return !/^(content-length|content-encoding)$/i.test(h.name);
    });
    send('Fetch.fulfillRequest', {
      requestId: p.requestId, responseCode: p.responseStatusCode,
      responseHeaders: headers, body: b64
    });
  }
  if (seen) return fulfill(seen);
  send('Fetch.getResponseBody', { requestId: p.requestId }, function (err, res) {
    if (err || !res) return pass();
    try {
      var text = res.base64Encoded ? bufferFrom(res.body, 'base64').toString('utf8') : res.body;
      var out = js.downlevel(text);
      if (out === text) {
        jsSeen[url] = false;
        return pass();
      }
      var b64 = bufferFrom(out, 'utf8').toString('base64');
      jsSeen[url] = b64;
      console.log('[cloudplay] rewrote script ' + url);
      fulfill(b64);
    } catch (e) {
      console.log('[cloudplay] script rewrite failed for ' + url + ': ' + e.message);
      jsSeen[url] = false;
      pass();
    }
  });
}

function start() {
  if (state === 'starting' || state === 'ready') return;
  setState('starting');
  // The app closes itself after asking for this; "debug" only launches an
  // app that is not running, so give it a moment to go.
  setTimeout(function () {
    launchInDebug(function (err, port) {
      if (err) {
        setState('failed', err);
        // The app closed itself for the debug launch: bring it back without
        // the helper, so the person is not left at the TV home screen.
        reopenApp();
        return;
      }
      console.log('[cloudplay] inspector port ' + port);
      attach(port);
    });
  }, 1500);
}

// ---------- HTTP for the app page ----------
function serve() {
  http.createServer(function (req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'application/json');
    if (req.url.indexOf('/fallback') === 0) {
      console.log('[cloudplay] TV mode refused by the site, switching to PC mode');
      setMode('pc');
      var to = decodeURIComponent((/[?&]to=([^&]*)/.exec(req.url) || [])[1] || '');
      if (!/^https:\/\/play\.xbox\.com\//.test(to)) to = 'https://play.xbox.com/';
      res.writeHead(302, { Location: to });
      return res.end();
    }
    if (req.url.indexOf('/update/install') === 0) {
      updater.install(sdbShell);
      return res.end(JSON.stringify(updater.info));
    }
    if (req.url.indexOf('/update') === 0) {
      var have = (/[?&]have=([0-9.]+)/.exec(req.url) || [])[1] || '0';
      var answered = false;
      var reply = function () {
        if (answered) return;
        answered = true;
        res.end(JSON.stringify(updater.info));
      };
      updater.check(have, reply);
      // Do not hold the app's start for a slow network.
      setTimeout(reply, 2500);
      return;
    }
    if (req.url.indexOf('/start') === 0) {
      // Retry after a failure, but not while starting or attached.
      if (state === 'failed') state = 'idle';
      start();
    }
    res.end(JSON.stringify({ state: state, error: lastError }));
  }).listen(PORT, '127.0.0.1');
}

module.exports.onStart = function () {
  console.log('[cloudplay] service started');
  serve();
};

module.exports.onRequest = function () {};

module.exports.onExit = function () {
  if (cdp) { try { cdp.close(); } catch (e) {} }
};
