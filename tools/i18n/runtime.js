/* 多语言：把页面上的中文换成当前语言（英文 / 西班牙文）。说明见 tools/i18n/README.md。
 * 这个文件接在词典后面一起发（window.__I18N = { lang, dict } 在前），由页面 <head> 里的一小段脚本按浏览器语言决定要不要加载；中文不加载。
 * 源码里的字都还是中文。这里盯着整个页面：哪里出现了带中文的文字（文字节点、placeholder / title 这类属性、confirm 弹窗），
 * 就按词典换掉。一行字常常是几个片段加上数字拼出来的，所以是「从左到右、每次取能对上的最长片段」；
 * 只要有一个汉字对不上，这一段就整段不动（多半是玩家的名字、聊天、服务器名这类别人写的字，不能乱换）。 */
(function () {
  'use strict';
  var I = window.__I18N; if (!I || !I.dict || I.ready) return;
  I.ready = true;
  var dict = I.dict, own = Object.prototype.hasOwnProperty, byFirst = {}, missing = I.missing = {};
  var COLON = /(?:^|[^0-9])[:;,]$|[.!?]$/, CLOSE = /[\s,.;:!?)\]]/;   // 译文以冒号、逗号结尾，后面接着别的字：补一个空格（「Server started:」+ 名字）
  var HAN = /[㐀-鿿]/, ANY = /[　-〿㐀-鿿＀-￯…—·]/, WORD = /[A-Za-z0-9À-ɏ]/;
  var names = (I.names || []).map(function (pair) { return [new RegExp(pair[0], 'g'), pair[1]]; });
  for (var key in dict) if (own.call(dict, key)) { var first = key.charAt(0); (byFirst[first] || (byFirst[first] = [])).push(key); }
  for (var f in byFirst) byFirst[f].sort(function (a, b) { return b.length - a.length; });
  // 词典里没有的全角标点
  var PUNCT = { '，': ', ', '。': '. ', '：': ': ', '；': '; ', '！': '! ', '？': '? ', '（': ' (', '）': ') ', '、': ', ',
    '「': '"', '」': '"', '『': '"', '』': '"', '《': '"', '》': '"', '…': '...', '—': '-', '　': ' ', '【': '[', '】': '] ', '～': '~', '／': '/', '％': '%' };

  /** 一段文字 → 当前语言。换不全就原样返回 */
  var cache = {}, cached = 0;
  function tr(text) {
    if (!text || !ANY.test(text)) return text;
    var seen = cache[text]; if (seen !== undefined) return seen;
    var result = translate(text);
    // 「下载服务器程序」+ 另一个节点里的「（0.2.6 版）」：中文的括号自带间隔，换成英文括号以后前面要有个空格
    if (result !== text && /^\s*（/.test(text)) result = result.replace(/^(\s*)\(/, function (all, space) { return (space || ' ') + '('; });
    if (cached++ > 4000) { cache = {}; cached = 0; }   // 每帧都在变的字（倒计时之类）会一直进来，别让它涨个没完
    return (cache[text] = result);
  }
  /** 位置 at 前面的引号是不是单数个（= at 在一对引号里面） */
  function inside(core, at) { var count = 0; for (var k = core.indexOf('"'); k >= 0 && k < at; k = core.indexOf('"', k + 1)) count++; return count % 2 === 1; }
  var pending = '';
  /** 从 at 起到下一个引号之前是引号里的内容：处理好放进 pending，返回那个引号的位置（没有配对的引号就什么都不做） */
  function quoted(core, at) {
    var close = core.indexOf('"', at); pending = '';
    if (close < 0) return at;
    var inner = core.slice(at, close); pending = HAN.test(inner) ? tr(inner) : inner;
    return close;
  }
  function translate(text) {
    var lead = /^\s*/.exec(text)[0], tail = /\s*$/.exec(text)[0], core = text.slice(lead.length, text.length - tail.length);
    if (!core) return text;
    if (own.call(dict, core)) return lead + dict[core] + tail;
    for (var p = 0; p < names.length; p++) core = core.replace(names[p][0], names[p][1]);
    var out = '', i = 0, n = core.length, glued = false;
    while (i < n) {
      var ch = core.charAt(i), list = byFirst[ch], hit = null;
      if (list) for (var k = 0; k < list.length; k++) if (core.startsWith(list[k], i)) { hit = list[k]; break; }
      if (hit !== null) {
        var t = dict[hit];
        if (out && t.charAt(0) === '(' && !/[\s(\["']$/.test(out)) out += ' ';
        else if (out && t && (WORD.test(out.charAt(out.length - 1)) ? WORD.test(t.charAt(0)) : glued && COLON.test(out) && !CLOSE.test(t.charAt(0)))) out += ' ';
        out += t; i += hit.length; glued = true;
        if (hit.charAt(hit.length - 1) === '"' && inside(core, i)) { i = quoted(core, i); out += pending; glued = false; }
        continue;
      }
      // 引号里的是别人写的字（服务器日志照原版的习惯把玩家名、聊天括在 "" 里）：能整段翻就翻，翻不了原样留着，不连累这一行其它的字
      if (ch === '"' && !inside(core, i)) { out += '"'; i = quoted(core, i + 1); out += pending; glued = false; continue; }
      if (HAN.test(ch)) { if (HAN.test(core)) missing[core] = 1; return text; }
      var mark = PUNCT[ch];
      if (mark !== undefined) { out += mark; glued = false; }
      else { if (glued && out && (WORD.test(out.charAt(out.length - 1)) ? WORD.test(ch) : COLON.test(out) && !CLOSE.test(ch))) out += ' '; out += ch; glued = false; }
      i++;
    }
    out = out.replace(/ +([,.;:!?)\]])/g, '$1').replace(/([(\[]) +/g, '$1').replace(/ {2,}/g, ' ').replace(/^\s+|\s+$/g, '');
    return lead + out + tail;
  }

  var ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
  /** 这个元素（或者它的上级）里的字不许换：脚本、样式、输入框里的字，以及标了 translate="no" 的（玩家名、聊天、服务器名这些） */
  function skip(el) {
    for (; el && el.nodeType === 1; el = el.parentNode) {
      var tag = el.nodeName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA' || tag === 'NOSCRIPT' || el.getAttribute('translate') === 'no') return true;
    }
    return false;
  }
  function textNode(node) {
    var value = node.nodeValue;
    if (!value || !ANY.test(value) || skip(node.parentNode)) return;
    var next = tr(value); if (next !== value) node.nodeValue = next;
  }
  function element(el) {
    if (!el.getAttribute) return;
    for (var a = 0; a < ATTRS.length; a++) { var v = el.getAttribute(ATTRS[a]); if (v && ANY.test(v)) { var t = tr(v); if (t !== v) el.setAttribute(ATTRS[a], t); } }
    if (el.nodeName === 'INPUT' && /^(button|submit|reset)$/i.test(el.type || '') && el.value && ANY.test(el.value)) { var w = tr(el.value); if (w !== el.value) el.value = w; }
  }
  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) { textNode(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1) { if (skip(root)) return; element(root); }
    var walker = document.createTreeWalker(root, 5 /* 元素 + 文字 */, null), node;
    while ((node = walker.nextNode())) { if (node.nodeType === 3) textNode(node); else element(node); }
  }
  try {
    new MutationObserver(function (changes) {
      for (var c = 0; c < changes.length; c++) {
        var m = changes[c];
        if (m.type === 'characterData') textNode(m.target);
        else if (m.type === 'attributes') { if (!skip(m.target)) element(m.target); }
        else for (var a = 0; a < m.addedNodes.length; a++) walk(m.addedNodes[a]);
      }
    }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  } catch (error) { /* 很老的浏览器：只换一次 */ }
  walk(document.documentElement);
  document.addEventListener('DOMContentLoaded', function () { walk(document.documentElement); });
  // 弹窗里的字不在页面上，单独换
  ['alert', 'confirm', 'prompt'].forEach(function (name) {
    var original = window[name]; if (typeof original !== 'function') return;
    window[name] = function (message) { var args = Array.prototype.slice.call(arguments); args[0] = tr(String(message === undefined ? '' : message)); return original.apply(window, args); };
  });
  // 画在画布上的字（小地图上的「守」「救」这类）
  try {
    var proto = window.CanvasRenderingContext2D && CanvasRenderingContext2D.prototype;
    if (proto) ['fillText', 'strokeText', 'measureText'].forEach(function (name) {
      var original = proto[name]; if (typeof original !== 'function') return;
      proto[name] = function (text) { if (typeof text === 'string' && HAN.test(text)) arguments[0] = tr(text); return original.apply(this, arguments); };
    });
  } catch (error) { /* 没有画布就算了 */ }
  I.t = tr;
})();
