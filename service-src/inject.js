/*
 * CloudPlay helper, injected into every page the app opens (play.xbox.com,
 * login.live.com, ...) by the background service through the DevTools
 * protocol. Plain ES5: it runs as-is in Chromium 108 and is not transpiled.
 *
 * What it adds on top of the site:
 *  - Back on the remote (and the mouse "back" button) goes back a page,
 *    closes an open dialog, or (in a game) asks once before leaving.
 *  - Remote arrow keys: the site's own arrow navigation gets them first;
 *    where it does nothing, a visible focus moves between buttons and links.
 *  - A normal arrow mouse cursor instead of the TV ring.
 *  - Lighter rendering: no backdrop blur.
 *  - Opens the Microsoft sign-in page first when nobody is signed in.
 *  - A loading screen over the home until it reacts to the remote.
 */
(function () {
  'use strict';
  var VERSION = 7;
  if (window.__cloudplay && window.__cloudplay.version >= VERSION) return;
  window.__cloudplay = { version: VERSION };

  // ---------- polyfills ----------
  // The app runtime on the projector is Chromium 85 (the Samsung browser
  // is newer). The Xbox site uses a few newer built-ins and breaks without
  // them: no sign-in, dead buttons. Add the ones it needs.
  function def(obj, name, fn) {
    if (obj && !obj[name]) {
      try {
        Object.defineProperty(obj, name, { value: fn, writable: true, configurable: true, enumerable: false });
      } catch (e) {}
    }
  }

  def(window, 'structuredClone', function structuredClone(value) {
    var seen = typeof Map === 'function' ? new Map() : null;
    function clone(v) {
      if (v === null || typeof v !== 'object') {
        if (typeof v === 'function' || typeof v === 'symbol') {
          throw new DOMException('could not be cloned', 'DataCloneError');
        }
        return v;
      }
      if (seen && seen.has(v)) return seen.get(v);
      var out, i;
      var tag = Object.prototype.toString.call(v);
      if (tag === '[object Date]') out = new Date(v.getTime());
      else if (tag === '[object RegExp]') out = new RegExp(v.source, v.flags);
      else if (tag === '[object Boolean]' || tag === '[object Number]' || tag === '[object String]') out = Object(v.valueOf());
      else if (tag === '[object ArrayBuffer]') out = v.slice(0);
      else if (ArrayBuffer.isView(v)) {
        out = tag === '[object DataView]'
          ? new DataView(v.buffer.slice(0), v.byteOffset, v.byteLength)
          : new v.constructor(v);
      } else if (typeof Blob === 'function' && v instanceof Blob) out = v.slice(0, v.size, v.type);
      else if (tag === '[object Map]') {
        out = new Map(); seen && seen.set(v, out);
        v.forEach(function (val, key) { out.set(clone(key), clone(val)); });
        return out;
      } else if (tag === '[object Set]') {
        out = new Set(); seen && seen.set(v, out);
        v.forEach(function (val) { out.add(clone(val)); });
        return out;
      } else if (Array.isArray(v)) {
        out = new Array(v.length); seen && seen.set(v, out);
        for (i = 0; i < v.length; i++) if (i in v) out[i] = clone(v[i]);
        return out;
      } else if (tag === '[object Error]') {
        out = new Error(v.message); out.name = v.name; out.stack = v.stack;
      } else {
        out = {}; seen && seen.set(v, out);
        var keys = Object.keys(v);
        for (i = 0; i < keys.length; i++) {
          var val = v[keys[i]];
          if (typeof val === 'function') {
            throw new DOMException('could not be cloned', 'DataCloneError');
          }
          out[keys[i]] = clone(val);
        }
        return out;
      }
      seen && seen.set(v, out);
      return out;
    }
    return clone(value);
  });

  // Error "cause" (Chromium 93). The site tells "nobody is signed in" apart
  // from a real failure by the error's cause; without it every signed-out
  // check counts as a failure, is retried at once, and the page re-renders
  // forever.
  (function () {
    if (new Error('', { cause: 1 }).cause === 1) return;
    ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError'].forEach(function (name) {
      var Orig = window[name];
      if (typeof Orig !== 'function' || typeof Reflect !== 'object') return;
      var Wrapped = function (message, options) {
        var args = arguments.length ? [message] : [];
        var e = Reflect.construct(Orig, args, new.target || Wrapped);
        if (options && typeof options === 'object' && 'cause' in options) {
          Object.defineProperty(e, 'cause', { value: options.cause, writable: true, configurable: true, enumerable: false });
        }
        return e;
      };
      Wrapped.prototype = Orig.prototype;
      try { Object.defineProperty(Wrapped, 'name', { value: name }); } catch (e) {}
      if (Orig.captureStackTrace) Wrapped.captureStackTrace = Orig.captureStackTrace;
      if (name === 'Error') {
        Object.defineProperty(Wrapped, 'stackTraceLimit', {
          get: function () { return Orig.stackTraceLimit; },
          set: function (v) { Orig.stackTraceLimit = v; },
          configurable: true
        });
      } else {
        Object.setPrototypeOf(Wrapped, window.Error);
      }
      try {
        Object.defineProperty(Orig.prototype, 'constructor', { value: Wrapped, writable: true, configurable: true });
      } catch (e) {}
      try {
        Object.defineProperty(window, name, { value: Wrapped, writable: true, configurable: true });
      } catch (e) { window[name] = Wrapped; }
    });
  })();

  function at(n) {
    n = Math.trunc(n) || 0;
    if (n < 0) n += this.length;
    if (n < 0 || n >= this.length) return undefined;
    return this[n];
  }
  def(Array.prototype, 'at', at);
  def(String.prototype, 'at', at);
  [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array,
    Uint32Array, Float32Array, Float64Array].forEach(function (T) { def(T.prototype, 'at', at); });

  def(Object, 'hasOwn', function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(Object(o), k); });

  def(Array.prototype, 'findLast', function findLast(fn, self) {
    for (var i = this.length - 1; i >= 0; i--) if (fn.call(self, this[i], i, this)) return this[i];
    return undefined;
  });
  def(Array.prototype, 'findLastIndex', function findLastIndex(fn, self) {
    for (var i = this.length - 1; i >= 0; i--) if (fn.call(self, this[i], i, this)) return i;
    return -1;
  });
  def(Array.prototype, 'toReversed', function toReversed() { return this.slice().reverse(); });
  def(Array.prototype, 'toSorted', function toSorted(fn) { return this.slice().sort(fn); });
  def(Array.prototype, 'toSpliced', function toSpliced() {
    var a = this.slice(); a.splice.apply(a, arguments); return a;
  });
  def(Array.prototype, 'with', function (i, v) {
    var a = this.slice(); if (i < 0) i += a.length;
    if (i < 0 || i >= a.length) throw new RangeError('Invalid index');
    a[i] = v; return a;
  });

  def(Object, 'groupBy', function groupBy(items, fn) {
    var out = Object.create(null), i = 0;
    Array.prototype.forEach.call(Array.from(items), function (v) {
      var k = fn(v, i++); (out[k] || (out[k] = [])).push(v);
    });
    return out;
  });

  def(String.prototype, 'replaceAll', function replaceAll(a, b) {
    if (a instanceof RegExp) return this.replace(a, b);
    return this.split(a).join(typeof b === 'function' ? b(a) : b);
  });

  if (window.Element) {
    def(Element.prototype, 'replaceChildren', function replaceChildren() {
      while (this.lastChild) this.removeChild(this.lastChild);
      if (arguments.length) this.append.apply(this, arguments);
    });
  }
  if (window.DocumentFragment) {
    def(DocumentFragment.prototype, 'replaceChildren', function replaceChildren() {
      while (this.lastChild) this.removeChild(this.lastChild);
      if (arguments.length) this.append.apply(this, arguments);
    });
  }

  if (window.crypto && crypto.getRandomValues) {
    def(Crypto.prototype, 'randomUUID', function randomUUID() {
      var b = crypto.getRandomValues(new Uint8Array(16));
      b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
      var h = [];
      for (var i = 0; i < 16; i++) h.push((b[i] + 0x100).toString(16).slice(1));
      return h.slice(0, 4).join('') + '-' + h.slice(4, 6).join('') + '-' + h.slice(6, 8).join('') +
        '-' + h.slice(8, 10).join('') + '-' + h.slice(10).join('');
    });
  }

  if (window.AbortSignal) {
    def(AbortSignal, 'timeout', function timeout(ms) {
      var c = new AbortController();
      setTimeout(function () {
        try { c.abort(new DOMException('signal timed out', 'TimeoutError')); } catch (e) { c.abort(); }
      }, ms);
      return c.signal;
    });
    def(AbortSignal, 'abort', function abort(reason) {
      var c = new AbortController(); c.abort(reason); return c.signal;
    });
    def(AbortSignal.prototype, 'throwIfAborted', function throwIfAborted() {
      if (this.aborted) throw (this.reason !== undefined ? this.reason : new DOMException('aborted', 'AbortError'));
    });
  }

  def(Promise, 'withResolvers', function withResolvers() {
    var r = {};
    r.promise = new Promise(function (res, rej) { r.resolve = res; r.reject = rej; });
    return r;
  });

  // Chromium 85 returns a GamepadList, the site calls .filter() on it in a
  // loop every frame: hand it a real array.
  if (navigator.getGamepads) {
    var nativeGetGamepads = navigator.getGamepads;
    try {
      Object.defineProperty(Navigator.prototype, 'getGamepads', {
        configurable: true, writable: true,
        value: function getGamepads() {
          return Array.prototype.slice.call(nativeGetGamepads.call(this) || []);
        }
      });
    } catch (e) {}
  }

  // Media features Chromium 85 does not know ("not all"): the site asks
  // whether the screen is one piece or a foldable. Answer as a normal
  // single screen does in a current browser.
  (function () {
    var nativeMM = window.matchMedia;
    if (!nativeMM) return;
    var FIXED = [
      [/^\(\s*(horizontal|vertical)-viewport-segments\s*:\s*1\s*\)$/i, true],
      [/^\(\s*(horizontal|vertical)-viewport-segments\s*:\s*\d+\s*\)$/i, false],
      [/^\(\s*device-posture\s*:\s*continuous\s*\)$/i, true],
      [/^\(\s*device-posture\s*:\s*\w+\s*\)$/i, false]
    ];
    function fake(q, matches) {
      return {
        media: q, matches: matches, onchange: null,
        addListener: function () {}, removeListener: function () {},
        addEventListener: function () {}, removeEventListener: function () {},
        dispatchEvent: function () { return false; }
      };
    }
    window.matchMedia = function matchMedia(q) {
      var m = nativeMM.call(window, q);
      if (m.media === 'not all') {
        var t = String(q).trim();
        for (var i = 0; i < FIXED.length; i++) {
          if (FIXED[i][0].test(t)) return fake(q, FIXED[i][1]);
        }
      }
      return m;
    };
  })();

  // CSS :has() (Chromium 105) and complex :not()/:is() (Chromium 88) are
  // missing. The site's menu code uses them in querySelectorAll and the whole
  // page crashes. Fallback: try the native call; on a syntax error, take
  // those parts out, query the rest and filter the result by hand.
  (function () {
    function supported() {
      try {
        var f = document.createDocumentFragment();
        f.querySelector(':has(*)'); f.querySelector('a:not(b c)');
        return true;
      } catch (e) { return false; }
    }
    if (supported()) return;

    function splitTop(sel, sep) {
      var out = [], depth = 0, cur = '', q = null;
      for (var i = 0; i < sel.length; i++) {
        var ch = sel[i];
        if (q) { cur += ch; if (ch === q && sel[i - 1] !== '\\') q = null; continue; }
        if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
        if (ch === '(' || ch === '[') depth++;
        if (ch === ')' || ch === ']') depth--;
        if (ch === sep && depth === 0) { out.push(cur); cur = ''; continue; }
        cur += ch;
      }
      out.push(cur);
      return out;
    }

    // Pull the parts Chromium 85 cannot parse out of a selector:
    //   :has(X), :not(:has(X)), :not(<complex>), :is(X), :where(X)
    // and turn them into checks on the element itself.
    function parsePart(part) {
      var conds = [], base = '', i = 0;
      while (i < part.length) {
        var m = /^:(not|has|is|where)\(/.exec(part.substr(i, 7));
        if (!m) { base += part[i]; i++; continue; }
        var kind = m[1], start = i + m[0].length, depth = 1, j = start;
        while (j < part.length && depth > 0) {
          if (part[j] === '(') depth++;
          else if (part[j] === ')') depth--;
          j++;
        }
        var inner = part.slice(start, j - 1).trim();
        if (kind === 'not' && !/:has\(|[\s>+~,]|:is\(|:where\(/.test(inner)) {
          // A simple :not() that Chromium 85 understands: keep it.
          base += part.slice(i, j); i = j; continue;
        }
        if (kind === 'not' && /^:has\(/.test(inner) && inner.charAt(inner.length - 1) === ')') {
          conds.push({ type: 'has', sel: inner.slice(5, -1).trim(), neg: true });
        } else if (kind === 'has') {
          conds.push({ type: 'has', sel: inner, neg: false });
        } else {
          conds.push({ type: 'match', sel: inner, neg: kind === 'not' });
        }
        i = j;
      }
      base = base.trim();
      if (!base || /[\s>+~]$/.test(base)) base += '*';
      return { base: base, conds: conds };
    }

    function test(el, c) {
      var sel = c.sel;
      var found;
      if (c.type === 'match') {
        found = fallbackMatches(el, sel);
      } else if (/^[>+~]/.test(sel)) {
        var op = sel[0], rest = sel.slice(1).trim();
        if (op === '>') {
          found = false;
          for (var k = 0; k < el.children.length; k++) {
            if (fallbackMatches(el.children[k], rest)) { found = true; break; }
          }
        } else if (op === '+') {
          found = !!(el.nextElementSibling && fallbackMatches(el.nextElementSibling, rest));
        } else {
          found = false;
          for (var n = el.nextElementSibling; n; n = n.nextElementSibling) {
            if (fallbackMatches(n, rest)) { found = true; break; }
          }
        }
      } else {
        found = fallbackAll(el, sel).length > 0;
      }
      return c.neg ? !found : found;
    }

    function needsHelp(sel) {
      return typeof sel === 'string' && /:(has|not|is|where)\(/.test(sel);
    }

    function split(part) {
      return needsHelp(part) ? parsePart(part) : { base: part, conds: [] };
    }

    function fallbackAll(root, sel) {
      var parts = splitTop(sel, ','), result = [];
      for (var i = 0; i < parts.length; i++) {
        var p = split(parts[i]);
        var list = nativeQSA.call(root, p.base);
        for (var j = 0; j < list.length; j++) {
          var ok = true;
          for (var c = 0; c < p.conds.length && ok; c++) ok = test(list[j], p.conds[c]);
          if (ok && result.indexOf(list[j]) < 0) result.push(list[j]);
        }
      }
      // Keep document order like the real call.
      result.sort(function (a, b) {
        return a === b ? 0 : (a.compareDocumentPosition(b) & 4 ? -1 : 1);
      });
      return result;
    }

    function fallbackMatches(el, sel) {
      var parts = splitTop(sel, ',');
      for (var i = 0; i < parts.length; i++) {
        var p = split(parts[i]);
        if (!nativeMatches.call(el, p.base)) continue;
        var ok = true;
        for (var c = 0; c < p.conds.length && ok; c++) ok = test(el, p.conds[c]);
        if (ok) return true;
      }
      return false;
    }

    var EP = Element.prototype, DP = Document.prototype, FP = DocumentFragment.prototype;
    var nativeQSA = EP.querySelectorAll, nativeQS = EP.querySelector;
    var nativeMatches = EP.matches, nativeClosest = EP.closest;
    var dQSA = DP.querySelectorAll, dQS = DP.querySelector;
    var fQSA = FP.querySelectorAll, fQS = FP.querySelector;

    function wrapAll(native) {
      return function querySelectorAll(sel) {
        if (needsHelp(sel)) {
          try { return native.call(this, sel); } catch (e) { return fallbackAll(this, sel); }
        }
        return native.call(this, sel);
      };
    }
    function wrapOne(native) {
      return function querySelector(sel) {
        if (needsHelp(sel)) {
          try { return native.call(this, sel); } catch (e) { return fallbackAll(this, sel)[0] || null; }
        }
        return native.call(this, sel);
      };
    }
    // fallbackAll calls the Element versions; make them work on a Document too.
    var elQSA = nativeQSA, elQS = nativeQS;
    nativeQSA = function (sel) { return (this.nodeType === 1 ? elQSA : this.nodeType === 9 ? dQSA : fQSA).call(this, sel); };
    nativeQS = function (sel) { return (this.nodeType === 1 ? elQS : this.nodeType === 9 ? dQS : fQS).call(this, sel); };

    EP.querySelectorAll = wrapAll(elQSA); EP.querySelector = wrapOne(elQS);
    DP.querySelectorAll = wrapAll(dQSA); DP.querySelector = wrapOne(dQS);
    FP.querySelectorAll = wrapAll(fQSA); FP.querySelector = wrapOne(fQS);
    EP.matches = function matches(sel) {
      if (needsHelp(sel)) {
        try { return nativeMatches.call(this, sel); } catch (e) { return fallbackMatches(this, sel); }
      }
      return nativeMatches.call(this, sel);
    };
    EP.closest = function closest(sel) {
      if (needsHelp(sel)) {
        try { return nativeClosest.call(this, sel); } catch (e) {
          for (var n = this; n && n.nodeType === 1; n = n.parentElement) if (fallbackMatches(n, sel)) return n;
          return null;
        }
      }
      return nativeClosest.call(this, sel);
    };
  })();

  // CSS aspect-ratio arrived in Chromium 88. Without it the game tiles have
  // no height, the site measures them, resizes, measures again... and the
  // page never stops re-rendering (the freeze after a few clicks). Size the
  // Tailwind "aspect-*" elements by hand.
  (function () {
    if (!window.CSS || CSS.supports('aspect-ratio', '1 / 1') || !window.ResizeObserver) return;
    var NAMED = { 'aspect-video': 16 / 9, 'aspect-square': 1 };
    function ratioOf(el) {
      var list = String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className).split(/\s+/);
      var r = 0;
      for (var i = 0; i < list.length; i++) {
        var c = list[i].replace(/^!/, '').replace(/^[a-z0-9-]+:/, '');
        if (c === 'aspect-auto') return 0;
        if (NAMED[c]) r = NAMED[c];
        var m = /^aspect-\[(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)\]$/.exec(c);
        if (m) r = Number(m[1]) / Number(m[2]);
        if (c === 'aspect-[var(--aspect-ratio)]') {
          var v = getComputedStyle(el).getPropertyValue('--aspect-ratio').trim();
          var mm = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(v);
          if (mm) r = Number(mm[1]) / Number(mm[2]);
          else if (Number(v)) r = Number(v);
        }
      }
      return r;
    }
    var sized = typeof WeakMap === 'function' ? new WeakMap() : null;
    function apply(el) {
      var r = ratioOf(el);
      if (!r) return;
      var w = el.offsetWidth, h = el.offsetHeight;
      var mine = sized && sized.get(el);
      // A Tailwind height (h-[...], h-12...) means the height is given and
      // the width follows from it (the TV pages' game rows).
      if (h > 0 && (mine === 'w' || (!mine && /(^|\s)h-(?!full\b|auto\b)\S/.test(String(el.className))))) {
        var nw = Math.round(h * r * 100) / 100;
        if (Math.abs(nw - w) > 0.5) el.style.width = nw + 'px';
        sized && sized.set(el, 'w');
        return;
      }
      if (w > 0 && (!h || mine === 'h')) {
        var nh = Math.round(w / r * 100) / 100;
        if (Math.abs(nh - h) > 0.5) el.style.height = nh + 'px';
        sized && sized.set(el, 'h');
      } else if (!w && h > 0 && (!mine || mine === 'w')) {
        el.style.width = Math.round(h * r * 100) / 100 + 'px';
        sized && sized.set(el, 'w');
      }
    }
    var ro = new ResizeObserver(function (entries) {
      for (var i = 0; i < entries.length; i++) apply(entries[i].target);
    });
    var watched = typeof WeakSet === 'function' ? new WeakSet() : null;
    function scan(root) {
      if (!root.querySelectorAll) return;
      var list = root.querySelectorAll('[class*="aspect-"]');
      for (var i = 0; i < list.length; i++) {
        var el = list[i];
        if (watched && watched.has(el)) continue;
        watched && watched.add(el);
        apply(el);
        ro.observe(el);
      }
      if (root.className && String(root.className).indexOf('aspect-') >= 0 && !(watched && watched.has(root))) {
        watched && watched.add(root); apply(root); ro.observe(root);
      }
    }
    // One document-wide look per batch of DOM changes: far cheaper on this
    // CPU than a query under every added node.
    var queued = false;
    new MutationObserver(function (records) {
      if (queued) return;
      for (var i = 0; i < records.length; i++) {
        if (records[i].addedNodes.length) {
          queued = true;
          // Before the next paint, so the site measures the sized tiles.
          Promise.resolve().then(function () {
            queued = false;
            scan(document);
          });
          return;
        }
      }
    }).observe(document, { childList: true, subtree: true });
  })();

  // The site's service worker answers requests from its own cache, past the
  // app's stylesheet fixes; keep it off. (Also one less thing running.)
  if (navigator.serviceWorker && window.ServiceWorkerContainer) {
    try {
      ServiceWorkerContainer.prototype.register = function register() {
        return Promise.reject(new DOMException('Service workers are off in CloudPlay', 'SecurityError'));
      };
      navigator.serviceWorker.getRegistrations().then(function (list) {
        list.forEach(function (r) { r.unregister(); });
      }, function () {});
    } catch (e) {}
  }

  var KEY = {
    LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, ENTER: 13,
    BACK: 10009, EXIT: 10182
  };

  // ---------- styles ----------
  function arrowCursor() {
    try {
      var c = document.createElement('canvas');
      c.width = 24; c.height = 32;
      var g = c.getContext('2d');
      g.beginPath();
      g.moveTo(1, 1); g.lineTo(1, 25); g.lineTo(7, 19); g.lineTo(11, 29);
      g.lineTo(15, 27); g.lineTo(11, 18); g.lineTo(19, 18); g.closePath();
      g.fillStyle = '#fff'; g.fill();
      g.lineWidth = 1.5; g.strokeStyle = '#000'; g.stroke();
      return 'url(' + c.toDataURL('image/png') + ') 1 1, default';
    } catch (e) {
      return 'default';
    }
  }

  var css =
    'html, html * { cursor: ' + arrowCursor() + ' !important; }' +
    'input[type=text], input[type=email], input[type=password], input[type=tel],' +
    'input:not([type]), textarea { cursor: text !important; }' +
    // Blur behind panels is the costliest effect on this GPU. Animations and
    // transitions stay: the site waits for their end events.
    '*, *::before, *::after { scroll-behavior: auto !important;' +
    '  -webkit-backdrop-filter: none !important; backdrop-filter: none !important; }' +
    // Signed in, the cloud gaming home keeps a tall empty hero area and puts
    // "Jump back in" at its bottom. Pull that row up under the header (no
    // scaling: only the empty space goes).
    '#shell-content section > div:first-child > div.justify-end {' +
    '  min-height: 0 !important; padding-top: 60px !important; margin-top: 0 !important; }' +
    '.cp-focus { outline: 4px solid #4fc3ff !important; outline-offset: 2px !important;' +
    '  box-shadow: 0 0 0 8px rgba(79,195,255,0.35) !important; }' +
    '#cp-toast { position: fixed; left: 50%; bottom: 60px; transform: translateX(-50%);' +
    '  z-index: 2147483647; background: rgba(0,0,0,0.85); color: #fff;' +
    '  font: 600 26px/1.3 sans-serif; padding: 16px 28px; border-radius: 12px;' +
    '  pointer-events: none; display: none; }';

  function addStyle() {
    if (document.getElementById('cp-style')) return;
    var root = document.head || document.documentElement;
    if (!root) return;
    var s = document.createElement('style');
    s.id = 'cp-style';
    s.textContent = css;
    root.appendChild(s);
  }

  // ---------- toast ----------
  var toastTimer = null;
  // Korean for a Korean TV, English otherwise.
  var KO = /^ko/i.test(navigator.language || '');
  function T(ko, en) { return KO ? ko : en; }

  function toast(text, ms) {
    var t = document.getElementById('cp-toast');
    if (!t) {
      if (!document.body) return;
      t = document.createElement('div');
      t.id = 'cp-toast';
      document.body.appendChild(t);
    }
    t.textContent = text;
    t.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.style.display = 'none'; }, ms || 2500);
  }

  // ---------- page state ----------
  function inGame() {
    // The stream page is /play/launch/<game>/<id>; while streaming there is
    // a <video> covering most of the screen.
    if (/\/play\/launch\//.test(location.pathname)) return true;
    var v = document.querySelector('video');
    if (v && v.offsetWidth > window.innerWidth * 0.6) return true;
    return false;
  }

  function isTextField(el) {
    if (!el) return false;
    if (el.isContentEditable) return true;
    var tag = el.tagName;
    if (tag === 'TEXTAREA') return true;
    if (tag !== 'INPUT') return false;
    var t = (el.type || 'text').toLowerCase();
    return ['text', 'email', 'password', 'search', 'tel', 'url', 'number'].indexOf(t) >= 0;
  }

  function openDialog() {
    var list = document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"]');
    for (var i = list.length - 1; i >= 0; i--) {
      if (visible(list[i])) return list[i];
    }
    return null;
  }

  // ---------- back ----------
  var lastBack = 0;
  function sendEscape(target) {
    var t = target || document.activeElement || document.body;
    ['keydown', 'keyup'].forEach(function (type) {
      var ev = new KeyboardEvent(type, {
        key: 'Escape', code: 'Escape', keyCode: 27, which: 27,
        bubbles: true, cancelable: true
      });
      t.dispatchEvent(ev);
    });
  }

  function goBack() {
    if (inGame()) {
      var now = Date.now();
      if (now - lastBack < 2000) {
        lastBack = 0;
        history.back();
      } else {
        lastBack = now;
        toast(T('한 번 더 누르면 게임에서 나가요', 'Press Back again to leave the game'));
      }
      return;
    }
    var dlg = openDialog();
    if (dlg) {
      sendEscape(dlg);
      return;
    }
    if (history.length > 1) {
      history.back();
    } else {
      toast(T('처음 화면이에요. 나가려면 홈 버튼을 눌러 주세요', 'This is the first page. Press Home to leave'));
    }
  }

  // ---------- spatial navigation for the remote ----------
  var FOCUSABLE =
    'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"]),' +
    '[role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"],' +
    '[role="checkbox"], [role="radio"], [role="switch"]';

  function visible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    if (r.bottom < 0 || r.right < 0 || r.top > window.innerHeight || r.left > window.innerWidth) return false;
    var cs = window.getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return false;
    return true;
  }

  function candidates(scope) {
    var list = (scope || document).querySelectorAll(FOCUSABLE);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (el.disabled || el.getAttribute('aria-hidden') === 'true') continue;
      if (!visible(el)) continue;
      // Skip an element that only wraps another focusable one.
      if (el.querySelector && el.querySelector(FOCUSABLE) && !el.matches('a[href], button, [role="button"]')) continue;
      out.push(el);
    }
    return out;
  }

  var current = null;
  function setFocus(el) {
    if (current && current !== el) current.classList.remove('cp-focus');
    current = el;
    if (!el) return;
    el.classList.add('cp-focus');
    try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} }
    var r = el.getBoundingClientRect();
    if (r.top < 80 || r.bottom > window.innerHeight - 80 || r.left < 0 || r.right > window.innerWidth) {
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
  }

  function center(r) { return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }

  function best(from, dir, list) {
    var fr = from.getBoundingClientRect();
    var fc = center(fr);
    var pick = null, score = Infinity;
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (el === from || el.contains(from) || from.contains(el)) continue;
      var r = el.getBoundingClientRect();
      var c = center(r);
      var dx = c.x - fc.x, dy = c.y - fc.y;
      var main, cross;
      if (dir === KEY.RIGHT) { if (r.left < fr.right - 4 && c.x <= fc.x + 4) continue; main = dx; cross = dy; }
      else if (dir === KEY.LEFT) { if (r.right > fr.left + 4 && c.x >= fc.x - 4) continue; main = -dx; cross = dy; }
      else if (dir === KEY.DOWN) { if (r.top < fr.bottom - 4 && c.y <= fc.y + 4) continue; main = dy; cross = dx; }
      else { if (r.bottom > fr.top + 4 && c.y >= fc.y - 4) continue; main = -dy; cross = dx; }
      if (main <= 0) continue;
      var s = main + Math.abs(cross) * 2.5;
      if (s < score) { score = s; pick = el; }
    }
    return pick;
  }

  function scrollStep(dir) {
    var dy = dir === KEY.DOWN ? 1 : dir === KEY.UP ? -1 : 0;
    var dx = dir === KEY.RIGHT ? 1 : dir === KEY.LEFT ? -1 : 0;
    window.scrollBy(dx * window.innerWidth * 0.5, dy * window.innerHeight * 0.4);
  }

  function move(dir) {
    var scope = openDialog();
    var list = candidates(scope);
    if (!list.length) { scrollStep(dir); return; }
    var from = current && document.contains(current) && visible(current) ? current : null;
    if (!from) {
      var ae = document.activeElement;
      from = ae && ae !== document.body && visible(ae) ? ae : null;
    }
    if (!from) {
      // Start at the element nearest the top-left of the screen.
      list.sort(function (a, b) {
        var ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
        return (ra.top + ra.left * 0.5) - (rb.top + rb.left * 0.5);
      });
      setFocus(list[0]);
      return;
    }
    var next = best(from, dir, list);
    if (next) setFocus(next);
    else scrollStep(dir);
  }

  function activate() {
    var el = current && document.contains(current) ? current : document.activeElement;
    if (!el || el === document.body) return false;
    if (isTextField(el)) return false; // let OK open the on-screen keyboard
    el.click();
    return true;
  }

  // ---------- key handling ----------
  var ARROW_KEYS = {};
  ARROW_KEYS[KEY.LEFT] = 'ArrowLeft'; ARROW_KEYS[KEY.UP] = 'ArrowUp';
  ARROW_KEYS[KEY.RIGHT] = 'ArrowRight'; ARROW_KEYS[KEY.DOWN] = 'ArrowDown';

  // The site has its own arrow-key navigation (as on a PC). We let it try
  // first, and only move the focus ourselves when it did nothing.
  function arrow(e, k) {
    var before = document.activeElement;
    if (!e.key || e.key === 'Unidentified') {
      // Some TV remotes send only keyCode; give the site a proper key name.
      e.preventDefault(); e.stopImmediatePropagation();
      var ev = new KeyboardEvent('keydown', {
        key: ARROW_KEYS[k], code: ARROW_KEYS[k], keyCode: k, which: k,
        bubbles: true, cancelable: true
      });
      (before || document.body).dispatchEvent(ev);
    }
    setTimeout(function () {
      if (document.activeElement === before) move(k);
      else if (current && current !== document.activeElement) {
        current.classList.remove('cp-focus'); current = null;
      }
    }, 200);
  }

  // In TV mode (the app claims to be a Samsung TV) the Xbox site has its
  // own remote support: Back, arrows and OK. Leave its pages to it.
  var siteHandlesRemote = /SMART-TV/.test(navigator.userAgent) && location.hostname === 'play.xbox.com';

  window.addEventListener('keydown', function (e) {
    if (siteHandlesRemote) return;
    var k = e.keyCode;
    if (k === KEY.BACK) {
      e.preventDefault(); e.stopImmediatePropagation();
      goBack();
      return;
    }
    if (!e.isTrusted) return; // our own re-sent arrow keys
    if (inGame()) return; // games get every other key untouched
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    var ae = document.activeElement;
    if (ARROW_KEYS[k]) {
      if (isTextField(ae) && (k === KEY.LEFT || k === KEY.RIGHT)) return;
      if (ae && ae.tagName === 'SELECT') return;
      arrow(e, k);
    } else if (k === KEY.ENTER) {
      // Buttons and links handle OK themselves; elements we focused that
      // are not real buttons get a click.
      if (current && current === ae && !ae.matches('a[href], button, input, select, textarea, summary')) {
        e.preventDefault(); e.stopImmediatePropagation();
        activate();
      }
    }
  }, true);

  // Mouse: the side "back" button goes back; a mouse move hides the remote focus.
  window.addEventListener('mouseup', function (e) {
    if (e.button === 3) { e.preventDefault(); goBack(); }
  }, true);
  window.addEventListener('mousemove', function () {
    if (current) { current.classList.remove('cp-focus'); current = null; }
  }, true);

  // ---------- loading screen ----------
  // The home arrives with its icons and game tiles already drawn, seconds
  // before it reacts to anything. Keep a loading screen (looks like the app's
  // splash) over it until the page is live, so nobody presses dead buttons.
  // It is a style sheet only: no elements in the page, which React is about
  // to take over, and no box in front of what the site looks at.
  var ICON = 'data:image/webp;base64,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';
  var signInAt = 0; // when autoSignIn pressed the button
  function loadingScreen() {
    if (window.top !== window || location.hostname !== 'play.xbox.com') return;
    var HOME = /^\/[a-z]{2}-[a-z]{2}(\/play)?\/?$/i;
    if (!HOME.test(location.pathname)) return;
    var sheet;
    try {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(
        'html::before, html::after, body::before { position: fixed !important; box-sizing: border-box !important;' +
        '  z-index: 2147483647 !important; pointer-events: none !important; margin: 0 !important; opacity: 1 !important; }' +
        'html::before { content: "CloudPlay" !important; display: block !important;' +
        '  left: 0 !important; top: 0 !important; width: 100% !important; height: 100% !important;' +
        '  padding: calc(50vh + 52px) 0 0 !important; text-align: center !important;' +
        '  font: bold 44px/50px sans-serif !important; color: #e8e8ff !important;' +
        '  background: #14162e url(' + ICON + ') no-repeat center calc(50vh - 196px) / 220px 220px !important; }' +
        'body::before { content: "' + T('불러오는 중…', 'Loading…') + '" !important; display: block !important;' +
        '  left: 0 !important; top: calc(50vh + 130px) !important; width: 100% !important; height: 37px !important;' +
        '  text-align: center !important; font: 26px/37px sans-serif !important; color: rgba(232,232,255,.75) !important; }' +
        'html::after { content: "" !important; display: block !important;' +
        '  left: calc(50% - 28px) !important; top: calc(50vh + 205px) !important; width: 56px !important; height: 56px !important;' +
        '  border: 6px solid rgba(232,232,255,.2) !important; border-top-color: #e8e8ff !important;' +
        '  border-radius: 50% !important; animation: cp-spin 1s linear infinite !important; }' +
        '@keyframes cp-spin { to { transform: rotate(360deg); } }');
      document.adoptedStyleSheets = Array.prototype.slice.call(document.adoptedStyleSheets).concat([sheet]);
    } catch (e) { return; }

    var started = Date.now();
    var liveAt = 0;
    var MOUSE = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick'];
    function block(e) {
      // Real presses only: autoSignIn's click must get through.
      if (e.isTrusted && !e.button) { e.preventDefault(); e.stopImmediatePropagation(); }
    }
    MOUSE.forEach(function (t) { window.addEventListener(t, block, true); });

    function focused() {
      var a = document.activeElement;
      return !!a && a !== document.body && a !== document.documentElement;
    }
    // React puts its own keys on an element once it handles it.
    function live() {
      var el = document.querySelector('.z-skip-to-main button') ||
        document.querySelector('#shell-content a[href], #shell-content button');
      return !!el && Object.keys(el).some(function (k) { return k.indexOf('__react') === 0; });
    }
    function tileShown() {
      var list = document.querySelectorAll('#shell-content img');
      for (var i = 0; i < list.length; i++) {
        if (list[i].complete && list[i].naturalWidth > 0 && list[i].offsetWidth > 100) return true;
      }
      return false;
    }
    function done() {
      var now = Date.now();
      if (!HOME.test(location.pathname)) return true;
      if (now - started > 45000) return true; // never lock anyone out
      if (!liveAt && (focused() || live())) liveAt = now;
      if (!liveAt) return false;
      // The sign-in page is about to replace this one.
      if (signInAt) return now - signInAt > 5000;
      if (openDialog()) return true;
      // On the TV the site puts the focus on its first button ("skip to main
      // page") when it is ready. The longer waits are for when it does not.
      var wait = focused() ? (tileShown() ? 0 : 3000) : (tileShown() ? 4000 : 10000);
      return now - liveAt >= wait;
    }
    var timer = setInterval(function () {
      var ok = true;
      try { ok = done(); } catch (e) {}
      if (!ok) return;
      clearInterval(timer);
      MOUSE.forEach(function (t) { window.removeEventListener(t, block, true); });
      document.adoptedStyleSheets = Array.prototype.filter.call(document.adoptedStyleSheets, function (x) { return x !== sheet; });
    }, 200);
  }

  // ---------- sign in first ----------
  // On the cloud gaming home, if nobody is signed in, open the Microsoft
  // sign-in page once per app session (the person asked for sign-in first).
  function autoSignIn() {
    if (location.hostname !== 'play.xbox.com') return;
    try { if (sessionStorage.getItem('cp_signin_opened')) return; } catch (e) { return; }
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (tries > 90) { clearInterval(timer); return; }
      var list = document.querySelectorAll('[role="toolbar"] button, header button');
      for (var i = 0; i < list.length; i++) {
        var b = list[i];
        var label = (b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '');
        if (!/(\uB85C\uADF8\uC778|Sign in)/i.test(label)) continue;
        var r = b.getBoundingClientRect();
        if (r.width < 4 || r.top > 150) continue;
        clearInterval(timer);
        try { sessionStorage.setItem('cp_signin_opened', '1'); } catch (e) {}
        toast(T('Xbox 로그인 화면을 여는 중…', 'Opening the Xbox sign-in…'));
        signInAt = Date.now();
        b.click();
        return;
      }
      // A profile button instead of "sign in" means we are signed in.
      if (document.querySelector('[role="toolbar"] [aria-label*="\uD504\uB85C\uD544"], [role="toolbar"] img[alt]')) {
        if (tries > 10) clearInterval(timer);
      }
    }, 1000);
  }

  // ---------- start ----------
  loadingScreen();
  addStyle();
  document.addEventListener('DOMContentLoaded', addStyle);
  autoSignIn();
  // Some single-page apps rebuild <head>; put the style back if it goes.
  setInterval(addStyle, 3000);
})();
