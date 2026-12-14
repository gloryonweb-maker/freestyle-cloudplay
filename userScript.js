/*
 * Freestyle CloudPlay - TizenBrew site modification module
 * Target: Samsung The Freestyle 1st gen (Tizen 6.5, Chromium 108)
 *
 * v0.1.2  3. software mouse cursor  4. debug overlay (size, pixel ratio, fps)
 * v0.1.1 (v0.1.0 did not launch: evaluateScriptOnDocumentStart removed)
 *  1. Pretend to be desktop Chrome so the site does not show the
 *     "this version is no longer supported" (SMART-TV) screen.
 *  2. Turn off heavy visual effects (blur, animations, smooth scroll)
 *     that make the menus slow on the projector.
 */
(function () {
  'use strict';

  if (window.__fsCloudplayLoaded) return;
  window.__fsCloudplayLoaded = true;

  var DESKTOP_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36';
  var RELOAD_FLAG = 'fsCloudplayUaReloaded';
  var VERSION = '0.1.2';

  function log() {
    try {
      var args = Array.prototype.slice.call(arguments);
      args.unshift('[FreestyleCloudPlay]');
      console.log.apply(console, args);
    } catch (e) {}
  }

  // ---------------------------------------------------------------
  // 1. User agent
  // ---------------------------------------------------------------
  var originalUA = navigator.userAgent;
  var isTvUA = /SMART-TV|Tizen/i.test(originalUA);

  // 1-a. Real (network-level) UA via the Tizen web setting API.
  //      It applies to the next page load, so reload once.
  function setNativeUA() {
    try {
      if (window.tizen && tizen.websetting && tizen.websetting.setUserAgentString) {
        tizen.websetting.setUserAgentString(
          DESKTOP_UA,
          function () {
            log('native UA set');
            var already = false;
            try { already = sessionStorage.getItem(RELOAD_FLAG) === '1'; } catch (e) {}
            if (isTvUA && !already) {
              try { sessionStorage.setItem(RELOAD_FLAG, '1'); } catch (e) {}
              log('reloading once with desktop UA');
              location.reload();
            }
          },
          function (err) { log('setUserAgentString failed', err && err.message); }
        );
      } else {
        log('tizen.websetting not available');
      }
    } catch (e) {
      log('setNativeUA error', e && e.message);
    }
  }

  // 1-b. JS-level UA, for checks the page does in script.
  function overrideJsUA() {
    var props = {
      userAgent: DESKTOP_UA,
      appVersion: DESKTOP_UA.replace(/^Mozilla\//, ''),
      platform: 'Win32',
      vendor: 'Google Inc.'
    };
    Object.keys(props).forEach(function (key) {
      try {
        Object.defineProperty(Navigator.prototype, key, {
          get: function () { return props[key]; },
          configurable: true
        });
      } catch (e) {}
    });
    try {
      var brands = [
        { brand: 'Not?A_Brand', version: '8' },
        { brand: 'Chromium', version: '108' },
        { brand: 'Google Chrome', version: '108' }
      ];
      var uaData = {
        brands: brands,
        mobile: false,
        platform: 'Windows',
        getHighEntropyValues: function () {
          return Promise.resolve({
            brands: brands,
            mobile: false,
            platform: 'Windows',
            platformVersion: '10.0.0',
            architecture: 'x86',
            bitness: '64',
            model: '',
            uaFullVersion: '108.0.0.0'
          });
        },
        toJSON: function () {
          return { brands: brands, mobile: false, platform: 'Windows' };
        }
      };
      Object.defineProperty(Navigator.prototype, 'userAgentData', {
        get: function () { return uaData; },
        configurable: true
      });
    } catch (e) {}
  }

  // ---------------------------------------------------------------
  // 2. Performance CSS
  // ---------------------------------------------------------------
  var PERF_CSS = [
    '*, *::before, *::after {',
    '  backdrop-filter: none !important;',
    '  -webkit-backdrop-filter: none !important;',
    '  animation-duration: 0s !important;',
    '  animation-delay: 0s !important;',
    '  transition-duration: 0s !important;',
    '  transition-delay: 0s !important;',
    '  scroll-behavior: auto !important;',
    '}',
    'html { scroll-behavior: auto !important; }'
  ].join('\n');

  function injectCss() {
    if (document.getElementById('fs-cloudplay-perf')) return;
    var style = document.createElement('style');
    style.id = 'fs-cloudplay-perf';
    style.textContent = PERF_CSS;
    (document.head || document.documentElement).appendChild(style);
    log('perf css injected');
  }


  // ---------------------------------------------------------------
  // 3. Software mouse cursor
  //    TizenBrew's app does not enable the system pointer, so mouse
  //    events arrive but no cursor is drawn. Draw our own.
  // ---------------------------------------------------------------
  var cursorEl = null;
  var cursorX = -100, cursorY = -100, cursorDirty = false;
  var CURSOR_SVG =
    'data:image/svg+xml;utf8,' + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28">' +
      '<path d="M3 2 L3 22 L8.5 17 L12.5 26 L16 24.5 L12 15.5 L19.5 15.5 Z" ' +
      'fill="#ffffff" stroke="#000000" stroke-width="1.6" stroke-linejoin="round"/></svg>'
    );

  function ensureCursor() {
    if (cursorEl && cursorEl.isConnected) return;
    var root = document.body || document.documentElement;
    if (!root) return;
    cursorEl = document.createElement('div');
    cursorEl.id = 'fs-cloudplay-cursor';
    cursorEl.style.cssText =
      'position:fixed;left:0;top:0;width:28px;height:28px;' +
      'background:url("' + CURSOR_SVG + '") no-repeat;' +
      'pointer-events:none;z-index:2147483647;will-change:transform;' +
      'transform:translate(-100px,-100px);';
    root.appendChild(cursorEl);
  }

  function onMove(e) {
    cursorX = e.clientX;
    cursorY = e.clientY;
    cursorDirty = true;
  }
  window.addEventListener('mousemove', onMove, { capture: true, passive: true });
  window.addEventListener('pointermove', onMove, { capture: true, passive: true });

  document.addEventListener('pointerlockchange', function () {
    if (cursorEl) cursorEl.style.display = document.pointerLockElement ? 'none' : '';
  });

  // ---------------------------------------------------------------
  // 4. Small debug overlay: viewport size, pixel ratio, fps
  // ---------------------------------------------------------------
  var overlayEl = null;
  var frames = 0, lastFpsTime = 0, fps = 0;

  function ensureOverlay() {
    if (overlayEl && overlayEl.isConnected) return;
    var root = document.body || document.documentElement;
    if (!root) return;
    overlayEl = document.createElement('div');
    overlayEl.id = 'fs-cloudplay-overlay';
    overlayEl.style.cssText =
      'position:fixed;left:8px;bottom:8px;padding:4px 8px;' +
      'background:rgba(0,0,0,0.7);color:#7CFC00;font:14px monospace;' +
      'pointer-events:none;z-index:2147483646;border-radius:4px;';
    root.appendChild(overlayEl);
  }

  function tick(now) {
    if (cursorDirty) {
      ensureCursor();
      if (cursorEl) {
        cursorEl.style.transform = 'translate(' + cursorX + 'px,' + cursorY + 'px)';
      }
      cursorDirty = false;
    }
    frames++;
    if (!lastFpsTime) lastFpsTime = now;
    if (now - lastFpsTime >= 1000) {
      fps = Math.round(frames * 1000 / (now - lastFpsTime));
      frames = 0;
      lastFpsTime = now;
      ensureOverlay();
      if (overlayEl) {
        overlayEl.textContent =
          'CloudPlay ' + VERSION + ' | ' + window.innerWidth + 'x' + window.innerHeight +
          ' @' + (window.devicePixelRatio || 1) + ' | ' +
          screen.width + 'x' + screen.height + ' | ' + fps + 'fps';
      }
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  // ---------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------
  overrideJsUA();
  setNativeUA();

  if (document.documentElement) {
    injectCss();
  } else {
    document.addEventListener('DOMContentLoaded', injectCss);
  }

  log('loaded. original UA:', originalUA);
})();
