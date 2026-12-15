'use strict';

/*
 * Rewrites CSS that Chromium 85 (the projector's app engine) would throw away
 * into forms it understands. The Xbox site is built for current browsers;
 * without this its whole responsive layout (top bar, side bar, grid sizes) is
 * dropped and the header with the sign-in button never shows.
 *
 *  - Media query range syntax (Chromium 104):  (width>=960px) -> (min-width:960px)
 *  - :is() / :where() in selectors (Chromium 88): expanded into plain selector lists
 *  - inset / inset-inline / inset-block and their -start/-end longhands
 *    (Chromium 87): top/right/bottom/left (the site is left-to-right)
 *  - dvh/svh/lvh, dvw/svw/lvw units (Chromium 108): vh / vw
 *
 * Anything else is passed through untouched. Plain string work, no CSS
 * library: it has to run in the projector's old Node.js.
 */

var MAX_EXPANSION = 64;

// ---------- media queries ----------
var EPS = 0.02;

function shift(value, delta) {
  var m = /^(-?\d*\.?\d+)([a-z%]*)$/i.exec(value.trim());
  if (!m) return null;
  var n = Math.round((Number(m[1]) + delta) * 1000) / 1000;
  return n + m[2];
}

function rangeFeature(feature, op, value) {
  // feature op value, e.g. width >= 960px
  var v = value.trim();
  if (op === '>=') return '(min-' + feature + ':' + v + ')';
  if (op === '<=') return '(max-' + feature + ':' + v + ')';
  if (op === '>') { var a = shift(v, EPS); return a ? '(min-' + feature + ':' + a + ')' : null; }
  if (op === '<') { var b = shift(v, -EPS); return b ? '(max-' + feature + ':' + b + ')' : null; }
  if (op === '=') return '(' + feature + ':' + v + ')';
  return null;
}

var FLIP = { '>=': '<=', '<=': '>=', '>': '<', '<': '>', '=': '=' };
var FEATURES = '(width|height|aspect-ratio|resolution|device-width|device-height)';
var VAL = '([-\\d.]+[a-z%]*(?:\\s*\\/\\s*[\\d.]+)?)';
var OP = '(>=|<=|>|<|=)';

var RE_TWO_SIDED = new RegExp('\\(\\s*' + VAL + '\\s*' + OP + '\\s*' + FEATURES + '\\s*' + OP + '\\s*' + VAL + '\\s*\\)', 'gi');
var RE_FEATURE_FIRST = new RegExp('\\(\\s*' + FEATURES + '\\s*' + OP + '\\s*' + VAL + '\\s*\\)', 'gi');
var RE_VALUE_FIRST = new RegExp('\\(\\s*' + VAL + '\\s*' + OP + '\\s*' + FEATURES + '\\s*\\)', 'gi');

function downlevelQuery(q) {
  var out = q.replace(RE_TWO_SIDED, function (all, v1, op1, f, op2, v2) {
    var a = rangeFeature(f, FLIP[op1], v1);
    var b = rangeFeature(f, op2, v2);
    return a && b ? a + ' and ' + b : all;
  });
  out = out.replace(RE_FEATURE_FIRST, function (all, f, op, v) {
    return rangeFeature(f, op, v) || all;
  });
  out = out.replace(RE_VALUE_FIRST, function (all, v, op, f) {
    return rangeFeature(f, FLIP[op], v) || all;
  });
  return out;
}

// ---------- selectors ----------
function splitTop(s, sep) {
  var out = [], depth = 0, cur = '', q = null;
  for (var i = 0; i < s.length; i++) {
    var ch = s[i];
    if (ch === '\\') { cur += ch + (s[i + 1] || ''); i++; continue; }
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    if (ch === sep && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}

// Index of the ")" that closes the "(" at position open.
function closeParen(s, open) {
  var depth = 0;
  for (var i = open; i < s.length; i++) {
    var ch = s[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

// Finds an unescaped ":is(" or ":where(" that is not inside another
// function (like :not()). Returns {start, open, close} or null.
function findIsWhere(sel) {
  var depth = 0;
  for (var i = 0; i < sel.length; i++) {
    var ch = sel[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ':' && depth === 0) {
      var m = /^:(is|where)\(/.exec(sel.substr(i, 7));
      if (m) {
        var open = i + m[0].length - 1;
        var close = closeParen(sel, open);
        if (close < 0) return null;
        return { start: i, open: open, close: close };
      }
    }
  }
  return null;
}

function expandSelector(sel, budget) {
  var hit = findIsWhere(sel);
  if (!hit) return [sel];
  var before = sel.slice(0, hit.start);
  var after = sel.slice(hit.close + 1);
  var args = splitTop(sel.slice(hit.open + 1, hit.close), ',');
  var out = [];
  for (var i = 0; i < args.length; i++) {
    var arg = args[i].trim();
    if (!arg) continue;
    // An argument with a combinator only works at the start of a compound.
    var parts = expandSelector(before + arg + after, budget);
    for (var j = 0; j < parts.length; j++) {
      out.push(parts[j]);
      if (out.length > budget) return null;
    }
  }
  return out;
}

// Also handles ":not(:is(a, b))" -> ":not(a):not(b)" for simple arguments.
function notIs(sel) {
  return sel.replace(/:not\(:(?:is|where)\(([^()]*)\)\)/g, function (all, inner) {
    var args = splitTop(inner, ',');
    for (var i = 0; i < args.length; i++) if (/[\s>+~]/.test(args[i].trim())) return all;
    return args.map(function (a) { return ':not(' + a.trim() + ')'; }).join('');
  });
}

function downlevelSelectorList(list) {
  if (!/:(is|where)\(/.test(list)) return list;
  var sels = splitTop(list, ',');
  var out = [];
  for (var i = 0; i < sels.length; i++) {
    var s = notIs(sels[i].trim());
    var ex = expandSelector(s, MAX_EXPANSION);
    if (!ex) return list; // too big: leave it (the browser drops it as before)
    for (var j = 0; j < ex.length; j++) out.push(ex[j]);
  }
  return out.join(',');
}

// ---------- declarations ----------
function boxValues(v) {
  var parts = splitTop(v.trim(), ' ').filter(function (p) { return p !== ''; });
  if (parts.length === 1) return [parts[0], parts[0], parts[0], parts[0]];
  if (parts.length === 2) return [parts[0], parts[1], parts[0], parts[1]];
  if (parts.length === 3) return [parts[0], parts[1], parts[2], parts[1]];
  return parts.slice(0, 4);
}

function pairValues(v) {
  var parts = splitTop(v.trim(), ' ').filter(function (p) { return p !== ''; });
  return parts.length === 1 ? [parts[0], parts[0]] : [parts[0], parts[1]];
}

function downlevelDeclarations(body) {
  var out = body;
  if (/inset/.test(out)) {
    out = out.replace(/(^|[;{\s])inset\s*:\s*([^;}]+?)(\s*!important)?(?=\s*[;}]|$)/g, function (all, pre, v, imp) {
      imp = imp || '';
      var b = boxValues(v);
      return pre + 'top:' + b[0] + imp + ';right:' + b[1] + imp + ';bottom:' + b[2] + imp + ';left:' + b[3] + imp;
    });
    out = out.replace(/(^|[;{\s])inset-inline\s*:\s*([^;}]+?)(\s*!important)?(?=\s*[;}]|$)/g, function (all, pre, v, imp) {
      imp = imp || '';
      var p = pairValues(v);
      return pre + 'left:' + p[0] + imp + ';right:' + p[1] + imp;
    });
    out = out.replace(/(^|[;{\s])inset-block\s*:\s*([^;}]+?)(\s*!important)?(?=\s*[;}]|$)/g, function (all, pre, v, imp) {
      imp = imp || '';
      var p = pairValues(v);
      return pre + 'top:' + p[0] + imp + ';bottom:' + p[1] + imp;
    });
    out = out.replace(/(^|[;{\s])inset-inline-start\s*:/g, '$1left:')
      .replace(/(^|[;{\s])inset-inline-end\s*:/g, '$1right:')
      .replace(/(^|[;{\s])inset-block-start\s*:/g, '$1top:')
      .replace(/(^|[;{\s])inset-block-end\s*:/g, '$1bottom:');
  }
  // Container query units (Chromium 105). Without them the TV pages' tile
  // widths are invalid and the tiles blow up to full screen. The screen is
  // the nearest stand-in for the container: most rows span it.
  if (/\dcq(?:w|h|i|b|min|max)\b/.test(out)) {
    out = out.replace(/(\d)cq(w|h|i|b|min|max)\b/g, function (all, d, u) {
      return d + ({ w: 'vw', h: 'vh', i: 'vw', b: 'vh', min: 'vmin', max: 'vmax' })[u];
    });
  }
  // overflow: clip (Chromium 90). The TV rows bleed past the screen edge
  // and rely on it; without it the whole page zooms out a little.
  if (/overflow(?:-[xy])?\s*:\s*clip/.test(out)) {
    out = out.replace(/(overflow(?:-[xy])?\s*:\s*)clip\b/g, '$1hidden');
  }
  if (/\d(dv|sv|lv)[hw]\b/.test(out)) {
    out = out.replace(/(\d)(?:dv|sv|lv)(h|w)\b/g, '$1v$2');
  }
  return out;
}

// ---------- walker ----------
// Walks the stylesheet block by block. Rule preludes (selectors, @media
// queries) and declaration blocks are rewritten; comments and strings are
// kept as they are.
function downlevel(css) {
  var out = '';
  var i = 0, n = css.length;
  var stack = []; // 'rule' | 'at' (block kinds we are inside)
  var start = 0;

  function inDeclarations() {
    return stack.length && stack[stack.length - 1] === 'rule';
  }

  while (i < n) {
    var ch = css[i];
    if (ch === '/' && css[i + 1] === '*') {
      var end = css.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      var j = i + 1;
      while (j < n && css[j] !== ch) { if (css[j] === '\\') j++; j++; }
      i = j + 1;
      continue;
    }
    if (ch === '\\') { i += 2; continue; }
    if (ch === '{') {
      var prelude = css.slice(start, i);
      if (inDeclarations()) {
        // Nested rule inside a declaration block (CSS nesting): leave as is.
        out += prelude + '{';
        stack.push('rule');
      } else if (/^\s*@/.test(prelude)) {
        var p = prelude;
        if (/^\s*@(media|container)\b/i.test(p)) p = downlevelQuery(p);
        // Container queries (Chromium 105) are dropped whole on this engine,
        // and the TV pages size their rows with them. Rows span the screen,
        // so ask the screen instead.
        p = p.replace(/^(\s*)@container(?:\s+(?!not\b|and\b|or\b)[a-zA-Z_][\w-]*)?\s*(?=\(|not\b)/i, '$1@media ');
        out += p + '{';
        // @font-face, @page and friends hold declarations; group rules hold rules.
        stack.push(/^\s*@(media|supports|container|document|layer)\b/i.test(prelude) ? 'at' : 'rule');
      } else {
        out += downlevelSelectorList(prelude) + '{';
        stack.push('rule');
      }
      i++;
      start = i;
      continue;
    }
    if (ch === '}') {
      var body = css.slice(start, i);
      out += inDeclarations() ? downlevelDeclarations(body) : body;
      out += '}';
      stack.pop();
      i++;
      start = i;
      continue;
    }
    if (ch === ';' && !stack.length) {
      // Top-level statement such as @import or @charset.
      out += css.slice(start, i + 1);
      i++;
      start = i;
      continue;
    }
    i++;
  }
  out += css.slice(start);
  return out;
}

module.exports = {
  downlevel: downlevel,
  downlevelQuery: downlevelQuery,
  downlevelSelectorList: downlevelSelectorList,
  downlevelDeclarations: downlevelDeclarations
};
