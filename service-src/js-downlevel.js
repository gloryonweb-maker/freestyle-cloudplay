'use strict';
// Rewrites the JavaScript syntax that the projector's Chromium 85 cannot
// parse. A module with one such token fails to load as a whole, which takes
// down whatever imports it (on play.xbox.com: the title history, and with it
// the age rating check that sends every game launch back to its store page).
//
// Handled: class static blocks (Chromium 94), `static{ BODY }`, rewritten as
// a static field whose arrow initializer runs BODY: `static __cpN=(()=>{ BODY })();`.
// The arrow keeps `this` (the class) and `super`, and static fields run in
// the same order as static blocks, so behaviour is the same.

var REGEX_BEFORE = '(,=:[!&|?{};+-*%<>~^';
var REGEX_WORDS = /(?:^|[^\w$])(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/;

// Index just past the `}` that closes the `{` at `open`, or -1.
function closeBrace(src, open) {
  var depth = 0;
  var templ = []; // brace depth at which each open template's ${ started
  var i = open;
  var n = src.length;
  var last = '{';
  while (i < n) {
    var c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      i = src.indexOf('\n', i);
      if (i < 0) return -1;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i = src.indexOf('*/', i + 2);
      if (i < 0) return -1;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") {
      i += 1;
      while (i < n && src[i] !== c) i += src[i] === '\\' ? 2 : 1;
      i += 1;
      last = c;
      continue;
    }
    if (c === '`' || (c === '}' && templ.length && templ[templ.length - 1] === depth)) {
      if (c === '}') { templ.pop(); depth -= 1; }
      i += 1;
      var opened = false;
      while (i < n && src[i] !== '`') {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '$' && src[i + 1] === '{') { depth += 1; templ.push(depth); i += 2; opened = true; break; }
        i += 1;
      }
      if (opened) last = '{';
      else { i += 1; last = '`'; }
      continue;
    }
    if (c === '/') {
      var before = src.slice(Math.max(0, i - 12), i).replace(/\s+$/, '');
      var prev = before[before.length - 1];
      if (!prev || REGEX_BEFORE.indexOf(prev) >= 0 || REGEX_WORDS.test(before)) {
        // Regex literal: skip to its closing slash, minding classes.
        var inClass = false;
        i += 1;
        while (i < n) {
          var r = src[i];
          if (r === '\\') { i += 2; continue; }
          if (r === '\n') return -1;
          if (r === '[') inClass = true;
          else if (r === ']') inClass = false;
          else if (r === '/' && !inClass) break;
          i += 1;
        }
        i += 1;
        last = '/';
        continue;
      }
    }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    if (!/\s/.test(c)) last = c;
    i += 1;
  }
  return -1;
}

var STATIC_BLOCK = /([{;}])(\s*)static(\s*)\{/g;

function downlevel(src) {
  if (src.indexOf('static') < 0) return src;
  var out = '';
  var from = 0;
  var count = 0;
  var m;
  STATIC_BLOCK.lastIndex = 0;
  while ((m = STATIC_BLOCK.exec(src))) {
    var open = m.index + m[0].length - 1;
    var end = closeBrace(src, open);
    if (end < 0) continue;
    var body = src.slice(open + 1, end - 1);
    out += src.slice(from, m.index + 1) + m[2] + 'static __cp' + count + '=(()=>{' + downlevel(body) + '})();';
    count += 1;
    from = end;
    STATIC_BLOCK.lastIndex = end;
  }
  return count ? out + src.slice(from) : src;
}

module.exports = { downlevel: downlevel };
