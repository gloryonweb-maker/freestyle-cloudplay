/*
 * CloudPlay installer for Windows.
 *
 * Finds the Freestyle on the local network, downloads the latest
 * CloudPlay.wgt from this repository's releases and installs it over the
 * projector's developer connection (sdb, port 26101). The two developer
 * mode settings stay with the person; this program tells them what to do
 * and waits for them.
 *
 * Usage: CloudPlay-Installer.exe [projector IP]
 */
'use strict';
process.noDeprecation = true; // adbhost uses the old Buffer()

var adbhost = require('adbhost');
var packet = require('adbhost/lib/packet.js');
var http = require('http');
var https = require('https');
var net = require('net');
var os = require('os');
var readline = require('readline');

var REPO = 'gloryonweb-maker/freestyle-cloudplay';
var APP_ID = 'FrstyCloud.CloudPlay';
var REMOTE_FILE = '/home/owner/share/tmp/sdk_tools/package.wgt';

// ---------- small helpers ----------

function say(text) { console.log(text === undefined ? '' : text); }
function line() { say('------------------------------------------------------------'); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function ask(question) {
  var rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(function (resolve) {
    rl.question(question, function (a) { rl.close(); resolve(a.trim()); });
  });
}

function get(url, opts) {
  opts = opts || {};
  return new Promise(function (resolve, reject) {
    var lib = url.indexOf('https:') === 0 ? https : http;
    var req = lib.request(url, {
      method: opts.method || 'GET',
      timeout: opts.timeout || 15000,
      headers: { 'User-Agent': 'CloudPlay-Installer', 'Accept': opts.accept || '*/*' }
    }, function (res) {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(get(res.headers.location, opts));
      }
      var chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        resolve({ status: res.statusCode, body: Buffer.concat(chunks) });
      });
    });
    req.on('timeout', function () { req.destroy(new Error('timeout')); });
    req.on('error', reject);
    req.end();
  });
}

function portOpen(host, port, ms) {
  return new Promise(function (resolve) {
    var s = net.connect(port, host);
    var done = function (ok) { s.destroy(); resolve(ok); };
    s.setTimeout(ms || 800);
    s.on('connect', function () { done(true); });
    s.on('error', function () { done(false); });
    s.on('timeout', function () { done(false); });
  });
}

// This PC's IPv4 addresses on the local network.
function localAddresses() {
  var out = [];
  var ifs = os.networkInterfaces();
  Object.keys(ifs).forEach(function (name) {
    ifs[name].forEach(function (a) {
      if (a.family !== 'IPv4' && a.family !== 4) return;
      if (a.internal || /^169\.254\./.test(a.address)) return;
      out.push(a.address);
    });
  });
  return out;
}

// ---------- finding the projector ----------

// Samsung TVs and the Freestyle answer on port 8001 with their model.
function deviceInfo(ip) {
  return get('http://' + ip + ':8001/api/v2/', { timeout: 2500 }).then(function (r) {
    var j = JSON.parse(r.body.toString());
    var d = j.device || {};
    return { ip: ip, name: d.name || j.name || 'Samsung', model: d.modelName || '', os: d.OS || '' };
  }).catch(function () { return null; });
}

async function findProjectors() {
  var found = [];
  var subnets = {};
  localAddresses().forEach(function (a) { subnets[a.split('.').slice(0, 3).join('.')] = true; });
  var ips = [];
  Object.keys(subnets).forEach(function (s) {
    for (var i = 1; i < 255; i++) ips.push(s + '.' + i);
  });
  var next = 0;
  async function worker() {
    while (next < ips.length) {
      var ip = ips[next++];
      if (await portOpen(ip, 8001, 700)) {
        var info = await deviceInfo(ip);
        if (info) found.push(info);
      }
    }
  }
  var workers = [];
  for (var w = 0; w < 64; w++) workers.push(worker());
  await Promise.all(workers);
  return found;
}

async function chooseProjector(argIp) {
  if (argIp) return argIp;
  say('같은 와이파이에서 프리스타일을 찾는 중이에요… (최대 1분)');
  var list = await findProjectors();
  if (!list.length) {
    say();
    say('프리스타일을 못 찾았어요. 프리스타일이 켜져 있고 이 PC와 같은 와이파이인지 확인해 주세요.');
    say('프리스타일의 IP를 알면 직접 입력해도 돼요.');
    say('(프리스타일 설정 > 일반 > 네트워크 > 네트워크 상태에서 볼 수 있어요)');
    var typed = await ask('IP 입력 (그냥 Enter를 누르면 다시 찾아요): ');
    return typed || chooseProjector();
  }
  list.sort(function (a, b) {
    return (/freestyle/i.test(b.name) ? 1 : 0) - (/freestyle/i.test(a.name) ? 1 : 0);
  });
  if (list.length === 1) {
    say('찾았어요: ' + list[0].name + ' (' + list[0].ip + ')');
    return list[0].ip;
  }
  say('삼성 기기가 여러 대 있어요. 프리스타일 번호를 골라 주세요.');
  list.forEach(function (d, i) { say('  ' + (i + 1) + '. ' + d.name + ' ' + d.model + ' (' + d.ip + ')'); });
  var n = parseInt(await ask('번호: '), 10);
  return (list[n - 1] || list[0]).ip;
}

// ---------- developer connection (sdb) ----------

function connectSdb(ip) {
  return new Promise(function (resolve, reject) {
    var c = adbhost.createConnection({ host: ip, port: 26101 });
    var settled = false;
    var finish = function (err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) { try { c._stream.destroy(); } catch (e) {} reject(err); } else resolve(c);
    };
    // The projector only answers the PC whose IP is set as Host PC IP.
    var timer = setTimeout(function () { finish(new Error('no answer')); }, 6000);
    c._stream.on('error', function (e) { finish(e); });
    c.on('connect', function () { finish(null); });
  });
}

function shell(c, cmd, ms) {
  return new Promise(function (resolve) {
    var out = '';
    var s = c.createStream('shell:0 ' + cmd);
    var t = setTimeout(function () { resolve(out); }, ms || 180000);
    s.on('data', function (d) { out += d.toString(); });
    s.on('end', function () { clearTimeout(t); resolve(out); });
  });
}

// Sends one file with the sync protocol. sdbd on the projector wants each
// header in its own packet: STAT, then SEND, DATA, DONE, QUIT.
function pushFile(c, path, data) {
  var W = packet.commands.WRTE;
  return new Promise(function (resolve, reject) {
    var s = c.createStream('sync:');
    var tries = 0;
    var timer = setInterval(function () {
      if (s._remoteId === -1 || s._remoteId === undefined) {
        if (++tries > 40) { clearInterval(timer); reject(new Error('sync did not open')); }
        return;
      }
      clearInterval(timer);
      var id = s._localId, rid = s._remoteId;
      var stat = Buffer.alloc(8);
      stat.write('STAT', 0);
      stat.writeUInt32LE(path.length, 4);
      c._writePacket(W, id, rid, stat);
      c._writePacket(W, id, rid, Buffer.from(path));
      var spec = Buffer.from(path + ',33261');
      var head = Buffer.alloc(8);
      head.write('SEND', 0);
      head.writeUInt32LE(spec.length, 4);
      c._writePacket(W, id, rid, head);
      c._writePacket(W, id, rid, spec);
      for (var i = 0; i < data.length; i += 1420) {
        var chunk = data.slice(i, i + 1420);
        var b = Buffer.alloc(8 + chunk.length);
        b.write('DATA', 0);
        b.writeUInt32LE(chunk.length, 4);
        chunk.copy(b, 8);
        c._writePacket(W, id, rid, b);
      }
      var done = Buffer.alloc(8);
      done.write('DONE', 0);
      done.writeUInt32LE(Math.floor(Date.now() / 1000), 4);
      c._writePacket(W, id, rid, done);
      var quit = Buffer.alloc(8);
      quit.write('QUIT', 0);
      c._writePacket(W, id, rid, quit);
      resolve();
    }, 250);
  });
}

// ---------- the app on the projector ----------

function appStatus(ip) {
  return get('http://' + ip + ':8001/api/v2/applications/' + APP_ID, { timeout: 4000 })
    .then(function (r) { return r.status === 200 ? JSON.parse(r.body.toString()) : null; })
    .catch(function () { return null; });
}

function closeApp(ip) {
  return get('http://' + ip + ':8001/api/v2/applications/' + APP_ID, { method: 'DELETE', timeout: 4000 })
    .catch(function () {});
}

async function latestRelease() {
  var r = await get('https://api.github.com/repos/' + REPO + '/releases/latest', { accept: 'application/vnd.github+json' });
  var j = JSON.parse(r.body.toString());
  var asset = (j.assets || []).filter(function (a) { return /\.wgt$/.test(a.name); })[0];
  if (!asset) throw new Error('release has no .wgt');
  var file = await get(asset.browser_download_url, { timeout: 60000 });
  if (file.status !== 200 || file.body.slice(0, 2).toString() !== 'PK') throw new Error('download failed');
  return { version: String(j.tag_name || '').replace(/^v/, ''), data: file.body };
}

// ---------- steps the person does ----------

// The Freestyle remote has no number keys; developer mode is opened with
// the number pad of the SmartThings phone app's remote. Show pictures.
function openPictureGuide(pcIp) {
  try {
    var pics = require('./guide-images.js');
    var fs = require('fs');
    var path = require('path');
    var img = function (f) { return 'data:image/jpeg;base64,' + pics[f]; };
    var html = '<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>CloudPlay 설치 안내</title>' +
      '<style>body{font-family:"Malgun Gothic",sans-serif;background:#14162e;color:#eee;margin:0;padding:32px;line-height:1.6}' +
      'h1{font-size:28px}ol{font-size:20px;max-width:900px}li{margin:10px 0}.pics{display:flex;gap:24px;flex-wrap:wrap;margin:24px 0}' +
      '.pics img{width:320px;border-radius:16px}.ip{font-size:40px;font-weight:bold;color:#9fe870;letter-spacing:2px}</style></head><body>' +
      '<h1>프리스타일 개발자 모드 켜기</h1>' +
      '<p>프리스타일 리모컨에는 숫자 버튼이 없어요. 휴대폰 <b>SmartThings 앱</b>의 리모컨을 써요.</p>' +
      '<ol>' +
      '<li>프리스타일 메인(홈) 화면에서 <b>[앱]</b> 화면으로 들어가요.</li>' +
      '<li>앱 화면을 맨 아래까지 내려서 <b>[앱 설정]</b>을 골라요.</li>' +
      '<li>앱 설정 화면이 떠 있는 상태에서, 휴대폰 SmartThings 앱의 프리스타일 리모컨으로 <b>123</b> 버튼을 누르고 나온 숫자판에서 <b>1 2 3 4 5</b> 를 차례로 눌러요.</li>' +
      '<li>개발자 모드 창이 뜨면 <b>켜기(On)</b>를 골라요.</li>' +
      '<li><b>Host PC IP</b> 칸에 아래 숫자를 넣어요. (SmartThings 숫자판으로 넣으면 편해요)<div class="ip">' + pcIp + '</div></li>' +
      '<li><b>확인</b>을 누르고 프리스타일을 재부팅해요. 설치 프로그램이 알아서 이어서 설치해요.</li>' +
      '</ol><div class="pics"><img src="' + img('step1-123.jpg') + '"><img src="' + img('step2-12345.jpg') + '"></div>' +
      '</body></html>';
    var file = path.join(require('os').tmpdir(), 'CloudPlay-설치안내.html');
    fs.writeFileSync(file, html);
    require('child_process').exec('start "" "' + file + '"');
  } catch (e) {}
}

function devModeGuide(pcIp) {
  line();
  say('프리스타일에서 개발자 모드를 켜 주세요. (그림 안내 창도 열어 둘게요)');
  say('프리스타일 리모컨에는 숫자 버튼이 없어서, 휴대폰 SmartThings 앱의 리모컨을 써요.');
  say();
  say(' 1. 프리스타일 메인(홈) 화면에서 [앱] 화면으로 들어가요.');
  say(' 2. 앱 화면을 맨 아래까지 내려서 [앱 설정]을 골라요.');
  say(' 3. 앱 설정 화면에서, 휴대폰 SmartThings 앱의 프리스타일 리모컨으로');
  say('    [123] 버튼을 누르고, 나온 숫자판에서 1 2 3 4 5 를 차례로 눌러요.');
  say(' 4. 개발자 모드 창이 뜨면 [켜기(On)]를 골라요.');
  say(' 5. Host PC IP 칸에 아래 숫자를 넣어요.');
  say();
  say('        ' + pcIp);
  say();
  say(' 6. [확인]을 누르고, 프리스타일 전원을 껐다 켜요(재부팅).');
  say('    다시 켜지면 이 프로그램이 프리스타일에 연결해서 알아서 설치해요.');
  line();
  openPictureGuide(pcIp);
}

function finalGuide() {
  line();
  say('설치 완료! 마지막으로 한 번만 더 설정해 주세요.');
  say('(이걸 해야 리모컨 이동, 뒤로가기, 자동 업데이트가 작동해요)');
  say();
  say(' 1. 다시 메인 화면 → [앱] → 맨 아래 [앱 설정]에서 SmartThings 리모컨의 [123] → 1 2 3 4 5 를 눌러요.');
  say(' 2. 개발자 모드는 [켜기] 그대로 두고, Host PC IP를 아래로 바꿔요.');
  say();
  say('        127.0.0.1');
  say();
  say(' 3. [확인]을 누르고 프리스타일을 재부팅해요.');
  say(' 4. 앱 목록에서 CloudPlay를 켜고 Xbox 계정으로 로그인하면 끝이에요.');
  say();
  say('앞으로 새 버전은 앱을 켤 때 알아서 설치돼요. 이 프로그램은 다시 안 써도 돼요.');
  line();
}

// ---------- main ----------

async function main() {
  say('CloudPlay 설치 프로그램 (더 프리스타일 1세대용)');
  line();

  var pcIps = localAddresses();
  if (!pcIps.length) {
    say('이 PC가 네트워크에 연결돼 있지 않아요. 와이파이나 랜선을 확인해 주세요.');
    return;
  }

  var ip = await chooseProjector(process.argv[2]);
  var pcIp = pcIps.filter(function (a) { return a.split('.').slice(0, 3).join('.') === ip.split('.').slice(0, 3).join('.'); })[0] || pcIps[0];

  say('최신 CloudPlay를 내려받는 중이에요…');
  var rel = await latestRelease();
  say('내려받기 완료: 버전 ' + rel.version);

  var c = null;
  var guided = false;
  while (!c) {
    try {
      if (!(await portOpen(ip, 26101, 1500))) throw new Error('closed');
      c = await connectSdb(ip);
    } catch (e) {
      if (!guided) {
        devModeGuide(pcIp);
        say('다 하면 프리스타일이 다시 켜질 때까지 기다려 주세요. 연결되면 자동으로 이어서 설치해요…');
        guided = true;
      }
      await sleep(4000);
    }
  }
  say('프리스타일과 연결됐어요.');

  await closeApp(ip);
  await sleep(1500);
  say('프리스타일로 보내는 중이에요…');
  await pushFile(c, REMOTE_FILE, rel.data);
  await sleep(3000);
  say('설치하는 중이에요… (1~2분)');
  var out = await shell(c, 'vd_appinstall FrstyCloud ' + REMOTE_FILE);
  try { c._stream.destroy(); } catch (e) {}

  var st = await appStatus(ip);
  if (st && st.version === rel.version) {
    finalGuide();
  } else if (/install completed|100%/i.test(out)) {
    say('설치는 끝났다고 나왔는데 버전 확인이 안 돼요. 프로그램을 한 번 더 실행해 주세요.');
  } else {
    say('설치가 안 됐어요. 프로그램을 다시 실행해 주세요.');
    say('프리스타일이 보낸 내용:');
    say(out.trim().split('\n').slice(-6).join('\n'));
  }
}

main().catch(function (e) {
  say();
  say('문제가 생겼어요: ' + (e && e.message));
  say('인터넷 연결을 확인하고 프로그램을 다시 실행해 주세요.');
}).then(async function () {
  say();
  await ask('Enter를 누르면 창이 닫혀요.');
  process.exit(0);
});
