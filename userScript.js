/*
 * Freestyle CloudPlay - TizenBrew site modification module
 * Target: Samsung The Freestyle 1st gen (Tizen 6.5, Chromium 108)
 *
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
