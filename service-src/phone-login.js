'use strict';

/*
 * Sign in from the phone, like a TV app.
 *
 * While the Microsoft sign-in page is open in the app, it shows a QR code.
 * The phone (on the same Wi-Fi) opens a small page served from here, the
 * person types the email, password and codes on the phone, and each answer
 * is typed into the sign-in page on the projector. Nothing leaves the home
 * network and nothing is stored: this only types what the person sends.
 *
 * LAN side, port 8096, every request needs the token from the QR code:
 *   GET  /?k=TOKEN        -> the phone page
 *   GET  /state?k=TOKEN   -> {"login": true|false, "kind": "email"|"password"|"code"|"text"|"none"}
 *   POST /send?k=TOKEN    -> body {"text": "...", "next": true}: types it into the sign-in field
 *   POST /next?k=TOKEN    -> presses the page's main button ("Next", "Yes", ...)
 *
 * It only types while the app shows a Microsoft sign-in page, never into
 * the Xbox site or a game.
 */

var http = require('http');
var os = require('os');
var crypto = require('crypto');
var qrcode = require('qrcode-generator');

var PORT = 8096;
var TOKEN = crypto.randomBytes(16).toString('hex');

// The DevTools "send" of the attached app page, or null.
var cdpSend = null;

function lanAddress() {
  var nets = os.networkInterfaces();
  var names = Object.keys(nets);
  // Wi-Fi first, then wired, then anything else.
  names.sort(function (a, b) {
    function rank(n) { return /^wl/.test(n) ? 0 : /^eth/.test(n) ? 1 : 2; }
    return rank(a) - rank(b);
  });
  for (var i = 0; i < names.length; i++) {
    var list = nets[names[i]] || [];
    for (var j = 0; j < list.length; j++) {
      var a = list[j];
      if ((a.family === 'IPv4' || a.family === 4) && !a.internal) return a.address;
    }
  }
  return null;
}

// ---------- the QR card on the projector ----------
// Runs in every page the app opens; shows the card only on sign-in pages.
function pageScript() {
  var ip = lanAddress();
  if (!ip) return '';
  var url = 'http://' + ip + ':' + PORT + '/?k=' + TOKEN;
  var qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  var svg = qr.createSvgTag(6, 3);
  return '(' + function (svg) {
    var host = location.hostname;
    if (!/^(login\.live\.com|login\.microsoftonline\.com|account\.live\.com)$/.test(host)) return;
    var KO = /^ko/i.test(navigator.language || '');
    function show() {
      if (!document.body || document.getElementById('cp-phone-login')) return;
      var box = document.createElement('div');
      box.id = 'cp-phone-login';
      box.setAttribute('style', [
        'position:fixed', 'right:40px', 'bottom:40px', 'z-index:2147483647',
        'width:300px', 'padding:22px', 'border-radius:16px', 'background:#fff',
        'color:#1b1b1b', 'font:20px/1.4 sans-serif', 'text-align:center',
        'box-shadow:0 8px 32px rgba(0,0,0,.35)', 'pointer-events:none'
      ].join(';'));
      box.innerHTML = '<div style="font-weight:bold;font-size:24px;margin-bottom:10px">' +
        (KO ? '\uD734\uB300\uD3F0\uC73C\uB85C \uB85C\uADF8\uC778' : 'Sign in with your phone') + '</div>' +
        '<div style="width:240px;height:240px;margin:0 auto">' + svg + '</div>' +
        '<div style="margin-top:10px;font-size:18px;opacity:.8">' +
        (KO ? '\uD734\uB300\uD3F0 \uCE74\uBA54\uB77C\uB85C \uCC0D\uC73C\uC138\uC694.<br>\uD504\uB9AC\uC2A4\uD0C0\uC77C\uACFC \uAC19\uC740 \uC640\uC774\uD30C\uC774\uC5D0 \uC788\uC5B4\uC57C \uD574\uC694.'
            : 'Scan with your phone camera.<br>The phone must be on the same Wi-Fi.') + '</div>';
      var s = box.querySelector('svg');
      if (s) { s.setAttribute('width', '240'); s.setAttribute('height', '240'); }
      document.body.appendChild(box);
    }
    if (document.body) show();
    document.addEventListener('DOMContentLoaded', show);
    setInterval(show, 2000);
  } + ')(' + JSON.stringify(svg) + ');';
}

// ---------- talking to the sign-in page ----------
// One DevTools call; cb(err, result) runs once, also when the app is gone
// or does not answer.
function call(method, params, cb) {
  var done = false;
  function finish(err, res) {
    if (done) return;
    done = true;
    if (cb) cb(err, res);
  }
  if (!cdpSend) return finish('app not attached');
  try {
    cdpSend(method, params, finish);
  } catch (e) {
    return finish(e.message);
  }
  setTimeout(function () { finish('timeout'); }, 5000);
}

function evaluate(expression, cb) {
  call('Runtime.evaluate', { expression: expression, returnByValue: true }, function (err, res) {
    cb(err || !res || !res.result ? null : res.result.value);
  });
}

// Finds the field the sign-in page is asking for. With focus=true it also
// focuses and empties it. Returns {login, kind}.
function fieldScript(focus) {
  return '(' + function (focus) {
    var host = location.hostname;
    if (!/^(login\.live\.com|login\.microsoftonline\.com|account\.live\.com)$/.test(host)) return { login: false, kind: 'none' };
    var list = document.querySelectorAll('input');
    var el = null;
    for (var i = 0; i < list.length; i++) {
      var t = (list[i].type || 'text').toLowerCase();
      if (!/^(text|email|password|tel|number|search)$/.test(t)) continue;
      if (list[i].disabled || list[i].readOnly) continue;
      var r = list[i].getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      if (!el || list[i] === document.activeElement) el = list[i];
    }
    if (!el) return { login: true, kind: 'none' };
    var type = (el.type || '').toLowerCase();
    var hint = (el.name || '') + ' ' + (el.id || '') + ' ' + (el.getAttribute('autocomplete') || '');
    var kind = type === 'password' ? 'password'
      : (type === 'tel' || type === 'number' || /otc|code|one-time/i.test(hint)) ? 'code'
      : (type === 'email' || /login|user|email|loginfmt/i.test(hint)) ? 'email' : 'text';
    if (focus) {
      el.focus();
      var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, '');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return { login: true, kind: kind };
  } + ')(' + (focus ? 'true' : 'false') + ')';
}

// Presses the page's main button, or Enter when there is none.
var NEXT_SCRIPT = '(' + function () {
  var b = document.querySelector('#idSIButton9, [data-testid="primaryButton"], input[type="submit"], button[type="submit"]');
  if (b && !b.disabled) { b.click(); return true; }
  return false;
} + ')()';

function pressEnter() {
  var key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  call('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown', text: '\r' }, key));
  call('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, key));
}

function next(cb) {
  evaluate(NEXT_SCRIPT, function (clicked) {
    if (!clicked) pressEnter();
    cb();
  });
}

function send(text, andNext, cb) {
  evaluate(fieldScript(true), function (r) {
    if (!r || !r.login) return cb('not on the sign-in page');
    if (r.kind === 'none') return cb('no field to type into');
    call('Input.insertText', { text: text }, function (err) {
      if (err) return cb('could not type');
      if (!andNext) return cb(null);
      setTimeout(function () { next(function () { cb(null); }); }, 300);
    });
  });
}

// ---------- the phone page ----------
var PHONE_PAGE = '<!DOCTYPE html><html><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<title>CloudPlay</title><style>' +
  'body{margin:0;font-family:sans-serif;background:#14162e;color:#e8e8ff}' +
  '.w{max-width:420px;margin:0 auto;padding:28px 20px}' +
  'h1{font-size:24px;margin:0 0 6px}#step{font-size:18px;margin:18px 0 10px;min-height:24px}' +
  'input{width:100%;box-sizing:border-box;font-size:20px;padding:14px;border-radius:10px;border:0}' +
  'button{width:100%;font-size:19px;padding:14px;margin-top:12px;border-radius:10px;border:0;background:#5b6cff;color:#fff}' +
  'button.s{background:#30345a}label{display:block;margin-top:10px;font-size:16px;opacity:.8}' +
  '#msg{margin-top:14px;font-size:16px;min-height:22px;opacity:.85}' +
  '</style></head><body><div class="w">' +
  '<h1>CloudPlay</h1><div id="sub"></div>' +
  '<div id="step"></div>' +
  '<form id="f"><input id="t" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">' +
  '<label><input type="checkbox" id="show" style="width:auto"> <span id="showl"></span></label>' +
  '<button type="submit" id="go"></button></form>' +
  '<button class="s" id="nx"></button>' +
  '<div id="msg"></div></div><script>' +
  '(' + function () {
    var KO = /^ko/i.test(navigator.language || '');
    function T(ko, en) { return KO ? ko : en; }
    var k = (/[?&]k=([0-9a-f]+)/.exec(location.search) || [])[1] || '';
    var $ = function (id) { return document.getElementById(id); };
    var kind = 'none', wasLogin = false, done = false;
    $('sub').textContent = T('\uD504\uB85C\uC81D\uD130\uC758 Microsoft \uB85C\uADF8\uC778\uC744 \uC5EC\uAE30\uC11C \uC785\uB825\uD574\uC694.', 'Type the projector\'s Microsoft sign-in here.');
    $('showl').textContent = T('\uBE44\uBC00\uBC88\uD638 \uBCF4\uAE30', 'Show password');
    $('go').textContent = T('TV\uB85C \uBCF4\uB0B4\uAE30', 'Send to TV');
    $('nx').textContent = T('TV\uC5D0\uC11C \uB2E4\uC74C/\uC608 \uB204\uB974\uAE30', 'Press Next/Yes on TV');
    function req(method, path, body, cb) {
      var x = new XMLHttpRequest();
      x.open(method, path + (path.indexOf('?') < 0 ? '?' : '&') + 'k=' + k);
      x.timeout = 8000;
      x.onload = function () { var r = null; try { r = JSON.parse(x.responseText); } catch (e) {} cb(x.status === 200 ? r : null, r); };
      x.onerror = x.ontimeout = function () { cb(null, null); };
      if (body) x.setRequestHeader('Content-Type', 'application/json');
      x.send(body ? JSON.stringify(body) : null);
    }
    function setKind(r) {
      if (done) return;
      if (!r) { $('step').textContent = T('\uD504\uB9AC\uC2A4\uD0C0\uC77C\uC5D0 \uC5F0\uACB0\uC774 \uC548 \uB3FC\uC694', 'Cannot reach the projector'); return; }
      if (!r.login) {
        if (wasLogin) {
          done = true;
          $('f').style.display = $('nx').style.display = 'none';
          $('step').textContent = T('\uB85C\uADF8\uC778 \uB05D! \uC774\uC81C TV\uB97C \uBCF4\uC138\uC694.', 'Signed in! Look at the TV now.');
        } else {
          $('step').textContent = T('TV\uC5D0 \uB85C\uADF8\uC778 \uD654\uBA74\uC774 \uC5F4\uB824 \uC788\uC9C0 \uC54A\uC544\uC694', 'The TV is not showing the sign-in page');
        }
        return;
      }
      wasLogin = true;
      kind = r.kind;
      var label = {
        email: T('\uC774\uBA54\uC77C(\uB610\uB294 \uC804\uD654\uBC88\uD638)', 'Email (or phone number)'),
        password: T('\uBE44\uBC00\uBC88\uD638', 'Password'),
        code: T('\uC778\uC99D \uCF54\uB4DC', 'Code'),
        text: T('\uC785\uB825', 'Text'),
        none: T('TV \uD654\uBA74\uC5D0 \uC785\uB825\uCE78\uC774 \uC5C6\uC5B4\uC694. \uD544\uC694\uD558\uBA74 \uC544\uB798 \uB2E4\uC74C/\uC608\uB97C \uB204\uB974\uC138\uC694.', 'No field on the TV. Press Next/Yes below if needed.')
      }[kind] || '';
      $('step').textContent = label;
      var t = $('t');
      var want = kind === 'password' && !$('show').checked ? 'password' : kind === 'email' ? 'email' : kind === 'code' ? 'tel' : 'text';
      if (t.type !== want) t.type = want;
      t.placeholder = label;
      $('f').style.display = kind === 'none' ? 'none' : '';
    }
    function poll() { req('GET', '/state', null, function (r) { setKind(r); if (!done) setTimeout(poll, 1500); }); }
    $('show').onchange = function () { setKind({ login: true, kind: kind }); };
    $('f').onsubmit = function (e) {
      e.preventDefault();
      var v = $('t').value;
      if (!v) return;
      $('msg').textContent = T('\uBCF4\uB0B4\uB294 \uC911\u2026', 'Sending\u2026');
      req('POST', '/send', { text: v, next: true }, function (ok, r) {
        if (ok) { $('t').value = ''; $('msg').textContent = T('\uBCF4\uB0C8\uC5B4\uC694. TV \uD654\uBA74\uC744 \uD655\uC778\uD558\uC138\uC694.', 'Sent. Check the TV.'); }
        else $('msg').textContent = T('\uBABB \uBCF4\uB0C8\uC5B4\uC694', 'Could not send') + (r && r.error ? ' (' + r.error + ')' : '');
      });
    };
    $('nx').onclick = function () {
      req('POST', '/next', {}, function (ok) {
        $('msg').textContent = ok ? T('\uB20C\uB800\uC5B4\uC694.', 'Pressed.') : T('\uBABB \uB20C\uB800\uC5B4\uC694', 'Could not press');
      });
    };
    poll();
  } + ')();' +
  '</script></body></html>';

// ---------- LAN server ----------
function readBody(req, cb) {
  var body = '';
  req.on('data', function (c) {
    body += c;
    if (body.length > 4096) req.destroy();
  });
  req.on('end', function () {
    var r = null;
    try { r = JSON.parse(body || '{}'); } catch (e) {}
    cb(r);
  });
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function serve() {
  var server = http.createServer(function (req, res) {
    var m = /^([^?]*)(?:\?(.*))?$/.exec(req.url);
    var path = m[1];
    var k = (/(?:^|&)k=([0-9a-f]+)/.exec(m[2] || '') || [])[1];
    if (k !== TOKEN) return json(res, 403, { error: 'forbidden' });
    if (req.method === 'GET' && path === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      return res.end(PHONE_PAGE);
    }
    if (req.method === 'GET' && path === '/state') {
      if (!cdpSend) return json(res, 200, { login: false, kind: 'none' });
      return evaluate(fieldScript(false), function (r) { json(res, 200, r || { login: false, kind: 'none' }); });
    }
    if (req.method === 'POST' && path === '/send') {
      return readBody(req, function (b) {
        if (!b || typeof b.text !== 'string' || !b.text || b.text.length > 256) return json(res, 400, { error: 'bad text' });
        send(b.text, !!b.next, function (err) {
          if (err) return json(res, 409, { error: err });
          json(res, 200, { ok: true });
        });
      });
    }
    if (req.method === 'POST' && path === '/next') {
      return readBody(req, function () {
        evaluate(fieldScript(false), function (r) {
          if (!r || !r.login) return json(res, 409, { error: 'not on the sign-in page' });
          next(function () { json(res, 200, { ok: true }); });
        });
      });
    }
    json(res, 404, { error: 'not found' });
  });
  server.on('error', function (e) {
    console.log('[cloudplay] phone sign-in server: ' + e.message);
  });
  server.listen(PORT, '0.0.0.0');
}

module.exports = {
  start: serve,
  pageScript: pageScript,
  attach: function (send) { cdpSend = send; },
  detach: function (send) { if (cdpSend === send) cdpSend = null; }
};
