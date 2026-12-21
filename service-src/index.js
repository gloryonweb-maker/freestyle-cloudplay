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
 * phone-login.js serves the phone sign-in page on port 8096 (see there).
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
var phoneLogin = require('./phone-login.js');

var APP_ID = 'FrstyCloud.CloudPlay';
var PORT = 8095;
// Only for testing from a PC; on the projector both stay 127.0.0.1.
var HOST = process.env.CLOUDPLAY_TV_HOST || '127.0.0.1';

// The site sees a Samsung TV: its TV pages and TV-only games such as GTA VI.
var TV_UA = 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 8.0) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  '108.0.5359.1/8.0 TV Safari/537.36 FC4A1DA2-711C-4E9C-BC7F-047AF8A672EA';

var state = 'idle';
var lastError = '';
var cdp = null;

function setState(s, err) {
  state = s;
  lastError = err || '';
  console.log('[cloudplay] state ' + s + (err ? ' (' + err + ')' : ''));
}

// ---------- sdb: relaunch the app with the inspector on ----------
// "debug" fails while the closing copy of the app is still on its way out
// (it can take a few seconds, more after a long session), so try again for
// a while instead of giving up on the first answer. A refused connection
// means the daemon will not talk to us (Host PC IP): no point retrying that.
var DEBUG_TRIES = 8;
var DEBUG_RETRY_MS = 1500;

function launchInDebug(cb, attempt) {
  attempt = attempt || 1;
  launchInDebugOnce(function (err, port) {
    if (!err || attempt >= DEBUG_TRIES || /ECONNREFUSED|Host PC IP/.test(err)) return cb(err, port);
    console.log('[cloudplay] debug launch try ' + attempt + ' failed (' + err + '), retrying');
    setTimeout(function () { launchInDebug(cb, attempt + 1); }, DEBUG_RETRY_MS);
  });
}

function launchInDebugOnce(cb) {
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
        try { client._stream.end(); } catch (e) {}
      });
    }, 800);
  });
  setTimeout(function () {
    if (!done) { try { client._stream.end(); } catch (e) {} }
    finish('sdb: timeout');
  }, 15000);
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
  // The daemon takes the connection but never answers when the Host PC IP is
  // another machine: say so soon instead of waiting for the whole timeout.
  setTimeout(function () {
    if (client._state !== 2) finish('sdb: no answer (Host PC IP를 127.0.0.1로 설정해야 해요)');
  }, 10000);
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
      send('Emulation.setUserAgentOverride', { userAgent: TV_UA });
      send('Page.enable');
      // Drop the site's service worker and its cache: it would serve the
      // stylesheets from there, past the rewriting below.
      ['https://play.xbox.com', 'https://www.xbox.com'].forEach(function (origin) {
        send('Storage.clearDataForOrigin', { origin: origin, storageTypes: 'service_workers,cache_storage' });
      });
      send('Page.addScriptToEvaluateOnNewDocument', { source: INJECT });
      // QR code on the Microsoft sign-in page, to sign in from the phone.
      var phoneScript = phoneLogin.pageScript();
      if (phoneScript) send('Page.addScriptToEvaluateOnNewDocument', { source: phoneScript });
      phoneLogin.attach(send);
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
      phoneLogin.detach(send);
      // A late close of an old link must not undo a newer one.
      if (cdp !== ws && (cdp || state !== 'ready')) return;
      cdp = null;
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

// The app can go away without the inspector socket ever closing (the
// projector drops the process). Ask the page something; no answer means the
// link is dead, so let the app's next start attach again.
function checkAlive(cb) {
  var ws = cdp;
  if (!ws || state !== 'ready') return cb();
  var answered = false;
  function done() {
    if (answered) return;
    answered = true;
    cb();
  }
  try {
    ws.__ping = (ws.__ping || 0) + 1;
    var pingId = 1000000000 + ws.__ping;
    var onMsg = function (raw) {
      if (String(raw).indexOf('"id":' + pingId) < 0) return;
      ws.removeListener('message', onMsg);
      done();
    };
    ws.on('message', onMsg);
    ws.send(JSON.stringify({ id: pingId, method: 'Page.getFrameTree', params: {} }));
    setTimeout(function () {
      ws.removeListener('message', onMsg);
      if (answered) return;
      console.log('[cloudplay] inspector link is dead, dropping it');
      if (cdp === ws) {
        cdp = null;
        setState('idle');
      }
      try { ws.terminate(); } catch (e) {}
      done();
    }, 1000);
  } catch (e) {
    if (cdp === ws) { cdp = null; setState('idle'); }
    done();
  }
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
      return res.end(JSON.stringify({ state: state, error: lastError }));
    }
    checkAlive(function () {
      res.end(JSON.stringify({ state: state, error: lastError }));
    });
  }).listen(PORT, '127.0.0.1');
}

module.exports.onStart = function () {
  console.log('[cloudplay] service started');
  serve();
  phoneLogin.start();
};

module.exports.onRequest = function () {};

module.exports.onExit = function () {
  if (cdp) { try { cdp.close(); } catch (e) {} }
};
