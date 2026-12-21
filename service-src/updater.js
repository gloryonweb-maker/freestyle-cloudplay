'use strict';
// Installs new CloudPlay releases on the projector by itself, so an update
// does not need a PC (installing from a PC means switching the developer
// mode Host PC IP away from 127.0.0.1 and back).
//
// It reads the latest release of the app's GitHub repository, downloads its
// CloudPlay.wgt and installs it through the projector's developer daemon,
// as the Tizen Studio tools do (vd_appinstall).

var https = require('https');
var fs = require('fs');

var REPO = 'gloryonweb-maker/freestyle-cloudplay';
var PKG_ID = 'FrstyCloud';
var DIR = '/home/owner/share/tmp/sdk_tools';
var FILE = DIR + '/package.wgt';
// The service lives as long as the projector is on, so look again now and then.
var CHECK_EVERY_MS = 20 * 60 * 1000;

// state: idle | checking | none | available | downloading | installing | failed
var info = { state: 'idle', latest: '', error: '' };
var checkedAt = 0;
var asset = '';
// The version install() last dealt with and how that ended (null while it has
// not). check() keeps that answer until it looks for releases again;
// otherwise a failed install would turn back into "available" at the app's
// next question, and the app would wait on its update screen forever.
var tried = '';
var triedState = null;

function ended(state, error) {
  tried = info.latest;
  triedState = state;
  info.state = state;
  info.error = error || '';
  console.log('[cloudplay] update ' + info.latest + ': ' + state + (error ? ' (' + error + ')' : ''));
}

function newer(a, b) {
  var x = String(a).replace(/^v/, '').split('.');
  var y = String(b).replace(/^v/, '').split('.');
  for (var i = 0; i < Math.max(x.length, y.length); i++) {
    var d = (Number(x[i]) || 0) - (Number(y[i]) || 0);
    if (d) return d > 0;
  }
  return false;
}

function get(url, cb, hops) {
  hops = hops || 0;
  var req = https.get(url, { headers: { 'User-Agent': 'CloudPlay-updater', Accept: '*/*' } }, function (res) {
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 5) {
      res.resume();
      return get(res.headers.location, cb, hops + 1);
    }
    var chunks = [];
    res.on('data', function (c) { chunks.push(c); });
    res.on('end', function () {
      if (res.statusCode !== 200) return cb(new Error('HTTP ' + res.statusCode));
      cb(null, Buffer.concat(chunks));
    });
  });
  req.on('error', cb);
  req.setTimeout(60000, function () { req.abort(); });
}

// Looks up the latest release (cached for a few hours); cb() when known.
function check(have, cb) {
  if (info.state === 'downloading' || info.state === 'installing') return cb && cb();
  if (Date.now() - checkedAt < CHECK_EVERY_MS && info.latest) {
    if (!newer(info.latest, have)) info.state = 'none';
    else info.state = triedState && tried === info.latest ? triedState : 'available';
    return cb && cb();
  }
  if (info.state === 'checking') return cb && cb();
  info.state = 'checking';
  get('https://api.github.com/repos/' + REPO + '/releases/latest', function (err, body) {
    if (err) {
      info.state = 'failed';
      info.error = 'check: ' + err.message;
      return cb && cb();
    }
    try {
      var rel = JSON.parse(body.toString('utf8'));
      var wgt = (rel.assets || []).filter(function (a) { return /\.wgt$/.test(a.name); })[0];
      info.latest = String(rel.tag_name || '').replace(/^v/, '');
      asset = wgt ? wgt.browser_download_url : '';
      checkedAt = Date.now();
      triedState = null;
      info.error = '';
      info.state = asset && newer(info.latest, have) ? 'available' : 'none';
    } catch (e) {
      info.state = 'failed';
      info.error = 'check: ' + e.message;
    }
    if (cb) cb();
  });
}

// sdbShell(cmd, onOutput, onDone) runs "shell:0 <cmd>" on the daemon.
function install(sdbShell) {
  if (info.state !== 'available' || !asset) return;
  info.state = 'downloading';
  info.error = '';
  get(asset, function (err, data) {
    if (err) return ended('failed', 'download: ' + err.message);
    try {
      if (!fs.existsSync(DIR)) {
        DIR.split('/').reduce(function (p, part) {
          var next = p + '/' + part;
          if (part && !fs.existsSync(next)) fs.mkdirSync(next);
          return next;
        }, '');
      }
      fs.writeFileSync(FILE, data);
    } catch (e) {
      return ended('failed', 'save: ' + e.message);
    }
    info.state = 'installing';
    // Installing replaces this app, which also stops this service; the
    // install itself carries on in the daemon.
    var out = '';
    sdbShell('vd_appinstall ' + PKG_ID + ' ' + FILE, function (d) { out += d; }, function (e) {
      if (/install completed/i.test(out)) ended('none');
      else ended('failed', 'install: ' + (e || out.trim().split('\n').pop() || 'no output'));
    });
  });
}

module.exports = { check: check, install: install, info: info };
