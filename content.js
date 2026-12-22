/* Content: turns note text (untrusted HTML, LaTeX, cloze) into safe, typeset DOM.
 *
 * Beyond the contract:
 *   isRich(html)      true when the HTML has formatting that plain typing cannot make. The editor should then edit the
 *                     HTML source itself and save it as is, NOT pass it through toHtml (which would escape the tags).
 *   renderHtml(el, html)   sanitise and typeset any piece of HTML, for editor or import previews
 *   clean(html)       sanitised HTML string, no maths
 * Classes in the output, for app.css:
 *   .cloze (revealed answer), .cloze-blank ("[...]" or "[hint]"), .cloze-extra (extra text on the back of a cloze),
 *   .math-error (LaTeX source which could not be typeset, reason in title), .missing-media
 *   compareTyped: .typed-ok .typed-bad .typed-missing, and .typed-answer around the correct answer when wrong
 *
 * Card types (reference styles: test/core/types.css). Everything is drawn by script, so nothing in a note can imitate these classes.
 *   whole(note)       true when the back side already repeats the question (cloze, list, choice, occlusion, table).
 *                     Show it INSTEAD of the front. For the others (false) show the front, a line, then the back.
 *   live(el, note, card, {onDone, onChange, seed}) -> controller for list and choice, null for the rest. See the comment there.
 *   summary(note) -> {f, b} plain text, typeName(type), typeName() -> [[type, name]]
 *   .type-label   small word above the card ("Concept", "Which concept?")
 *   .type-line    concept, descriptor: holds .type-term (bold), .type-sep (", ") and .type-attr (italic)
 *   .type-q       the question of a list or choice, the words above a picture, the title of a table
 *   .type-note    small dim text ("3 items", "2 of 5 shown", "Choose every right answer")
 *   .type-extra   explanation or extra text on the back
 *   button.type-hint-btn, replaced by .type-hint when pressed. .click() it for a keyboard shortcut.
 *   list:         ol|ul.list-items > li.list-item (.list-new on the ones just revealed)
 *   choice:       div.choice (.choice-many when several are right, .choice-done after answering) > button.choice-opt > span.choice-key,
 *                 div.choice-text, span.choice-mark. aria-pressed while choosing. After answering: .choice-right, .choice-wrong (picked, not right),
 *                 .choice-missed (right, not picked). In still drawings the options are div.choice-opt. p.choice-result (role status).
 *   occlusion:    div.occ > div.occ-pic > img.occ-img + div.occ-box* (left, top, width, height in percent; .occ-round for an ellipse), and one of
 *                 .occ-active (front, asked about; holds .occ-in with the hint, number or ?), .occ-other (covered, not asked about), .occ-shown (back, outline;
 *                 .occ-n number when there are several). Under the picture ul.occ-list > li (.occ-n + div): labels on the back, and hints
 *                 too long for their box on the front. .occ-broken on .occ when the picture will not load.
 *   table:        div.type-scroll > table.type-table > th, td.type-asked (the cell asked for), holding .cloze-blank or .cloze
 * Class, id and data attributes in notes are dropped, so a deck cannot pick up the app's own styles.
 */
(function (root) {
  'use strict';
  const E = root.Engine || (typeof require === 'function' ? require('./engine.js') : null);
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // ---------- sanitising ----------
  const TAGS = ('b i u s em strong sub sup small big mark br wbr p div span h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot tr td th caption '
    + 'colgroup col blockquote pre code kbd samp var tt hr img audio ruby rt rp font center q cite abbr del ins strike details summary figure figcaption').split(' ');
  const PLAIN_ATTR = 'alt title class style width height align valign colspan rowspan span color size dir lang start type reversed value controls open'.split(' ');
  const STYLES = new Set(('color background-color font-weight font-style font-size text-decoration-line text-decoration-style text-decoration-color text-align '
    + 'vertical-align white-space white-space-collapse text-wrap-mode text-indent line-height letter-spacing list-style-type width height max-width max-height min-width min-height '
    + 'margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left border-collapse border-spacing float clear '
    + ['top', 'right', 'bottom', 'left'].map((s) => ['width', 'style', 'color'].map((k) => `border-${s}-${k}`).join(' ')).join(' ')).split(' '));

  // Black, white and grey come from pasted web pages and would vanish on a dark or light card, so they are left to the theme.
  function isGrey(color) {
    const v = color.trim().toLowerCase();
    if (/^(black|white|(dim|dark|light|slate|darkslate|lightslate)?gr[ae]y|silver|gainsboro|whitesmoke|snow|ivory|windowtext|window|canvas|canvastext|initial|inherit|currentcolor|transparent)$/.test(v)) return true;
    let rgb = null, m = /^#([0-9a-f]{3,8})$/.exec(v);
    if (m) rgb = m[1].length < 6 ? [...m[1].slice(0, 3)].map((x) => parseInt(x + x, 16)) : [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
    else if ((m = /^rgba?\(([^)]*)\)$/.exec(v))) rgb = m[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3).map(parseFloat);
    return !!rgb && Math.max(...rgb) - Math.min(...rgb) < 24;
  }
  function safeStyle(css, doc) {
    const probe = doc.createElement('span'), out = [];
    probe.style.cssText = css;
    for (const name of probe.style) {
      const v = probe.style.getPropertyValue(name);
      if (!STYLES.has(name) || !v || /[\\<>@]|\/\*|(?:url|var|env|attr|image|image-set|expression|element|gradient)\s*\(/i.test(v)) continue;
      if (/^(?:background-)?color$/.test(name) && isGrey(v)) continue;
      if (/^(?:margin|text-indent|letter-spacing)/.test(name) && /-\s*[\d.]/.test(v)) continue;
      const num = Math.max(0, ...(v.match(/[\d.]+/g) || []).map(Number));
      if (name === 'font-size' ? num > 400 || (/r?em|vw|vh/.test(v) && num > 5) || (/px|pt/.test(v) && num > 72) : !/color/.test(name) && num > 2000) continue;
      out.push(name + ':' + v);
    }
    return out.join(';');
  }
  // A bare file name becomes a media address. Anything on the internet or the disk becomes ''.
  function mediaUrl(src) {
    let s = String(src || '').trim();
    if (/^media:\/\/m\//i.test(s)) s = s.slice(10);
    else if (/^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(s)) return s;
    else if (/^[\s\x00-\x20]*(?:https?|ftp|file|blob|data|javascript|vbscript|about|chrome|view-source):/i.test(s.replace(/[\t\r\n]/g, '')) || /^[\\/]{2}/.test(s)) return '';
    try { s = decodeURIComponent(s); } catch { /* a file name with a real % in it */ }
    if (!s) return '';
    try { return 'media://m/' + encodeURIComponent(s); } catch { return ''; }
  }

  let purifier = null;
  function purify() {
    if (purifier) return purifier;
    purifier = root.DOMPurify(root.window || root); // own instance, so these hooks touch nobody else
    purifier.addHook('uponSanitizeAttribute', (node, data) => {
      const v = data.attrValue;
      if (data.attrName === 'src') {
        data.attrValue = mediaUrl(v);
        if (!data.attrValue) data.keepAttr = false;
      } else if (data.attrName === 'style') {
        data.attrValue = safeStyle(v, node.ownerDocument);
        if (!data.attrValue) data.keepAttr = false;
      } else if (data.attrName === 'class') {
        data.attrValue = v.split(/\s+/).filter((c) => c === 'cloze' || c === 'cloze-blank').join(' ');
        if (!data.attrValue) data.keepAttr = false;
      } else if (data.attrName === 'color' && isGrey(v)) data.keepAttr = false;
    });
    purifier.addHook('afterSanitizeAttributes', (node) => {
      const tag = node.nodeName;
      if (tag === 'AUDIO') { node.setAttribute('controls', ''); node.setAttribute('preload', 'none'); }
      if ((tag === 'IMG' || tag === 'AUDIO') && !node.getAttribute('src')) {
        const note = node.ownerDocument.createElement('span');
        note.className = 'missing-media';
        note.textContent = node.getAttribute('alt') || (tag === 'IMG' ? '[picture not available]' : '[sound not available]');
        if (node.parentNode) node.parentNode.replaceChild(note, node);
      }
    });
    return purifier;
  }
  const config = { ALLOWED_TAGS: TAGS, ALLOWED_ATTR: ['src', ...PLAIN_ATTR], ADD_URI_SAFE_ATTR: PLAIN_ATTR, ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:media:\/\/m\/[^/?#\\]+|data:image\/(?:png|jpe?g|gif|webp);base64,)/i };
  const fragment = (html) => purify().sanitize(String(html == null ? '' : html), { ...config, RETURN_DOM_FRAGMENT: true });
  // In the web version pictures have another address. The html comes from a document that loads nothing, so this is in time.
  const placed = (html) => {
    const f = fragment(html);
    if (root.MEDIA_URL) for (const e of f.querySelectorAll('img,audio')) if (/^media:/.test(e.getAttribute('src') || '')) {
      const url = root.MEDIA_URL(decodeURIComponent(e.getAttribute('src').slice(10)));
      if (url) e.setAttribute('src', url);
      else { const n = document.createElement('span'); n.className = 'missing-media'; n.textContent = e.getAttribute('alt') || (e.nodeName === 'IMG' ? '[picture not available]' : '[sound not available]'); e.replaceWith(n); }
    }
    return f;
  };
  const clean = (html) => purify().sanitize(String(html == null ? '' : html), config);

  // ---------- cloze ----------
  function fillCloze(text, active, side) {
    text = String(text == null ? '' : text);
    const span = (from, to, kids) => {
      let s = '', p = from;
      for (const k of kids) {
        if (k.start >= to) break;
        s += text.slice(p, k.start);
        const inner = () => span(k.from, k.hintFrom < 0 ? k.to : k.hintFrom - 2, k.children);
        if (k.n !== active) s += inner();
        else if (side === 'front') s += '<span class="cloze-blank">[' + (k.hintFrom < 0 ? '...' : span(k.hintFrom, k.to, k.children.filter((c) => c.start >= k.hintFrom)) || '...') + ']</span>';
        else s += '<span class="cloze">' + inner() + '</span>';
        p = k.end;
      }
      return s + text.slice(p, Math.max(p, to));
    };
    return span(0, text.length, E.parseCloze(text));
  }

  // ---------- finding maths ----------
  const WORDS_OK = /^(?:sin|cos|tan|sec|csc|cot|sinh|cosh|tanh|log|exp|lim|max|min|det|dim|mod|gcd)$/;
  // Is the text between two single dollar signs clearly maths, and not two prices?
  function looksLikeMath(c) {
    if (!c || c.length > 400 || /^\s|\s$|[\n\ufffc]|\\[()[\]]/.test(c)) return false;
    const money = /^[-+]?[\d.,]*\d(?:\s?(?:k|m|b|bn|mn|million|billion|trillion|thousand|each|per|a|to|and|or|for|in|is|was|at|of|on)\b(?!\s*[-+*/=^_])|[,;:.!?)]?\s+[a-z]{2,}|[,;:!?)])/i.test(c);
    if (/\\[a-zA-Z]+|[\^_]/.test(c)) return !money || /\\[a-zA-Z]+/.test(c) && !/\s[a-z]{3,}\s/.test(c);
    if (/^(?:and|or|to|per|for|the|is)$/i.test(c)) return false;
    const words = (c.match(/[A-Za-z]+/g) || []).filter((w) => /[a-z]{3,}/.test(w) && !WORDS_OK.test(w));
    if (words.length && /[\s\d]/.test(c)) return false;
    if (money && /\d\s?(?:million|billion|[,;:])/i.test(c)) return false;
    if (/^[-+]?[\d.]/.test(c)) return !/(?:US|AU|NZ|HK|CA|AUD|USD|A|S)$/.test(c) && !/^[\d.,]+\s*[-\u2013/]$/.test(c) && !(/\s(?:to|and|or|is|a|per|in|of)\s/i.test(c));
    return !/\s(?:to|and|or|is|per|in|of|at|by)\s/i.test(c) && /[A-Za-z0-9\u0370-\u03ff]/.test(c);
  }
  // Index of `close` after `from`, preferring one outside any { }.
  function findClose(s, close, from) {
    let depth = 0, first = -1;
    for (let i = from; i < s.length; i++) {
      if (s.startsWith(close, i)) { if (depth <= 0) return i; if (first < 0) first = i; }
      const ch = s[i];
      if (ch === '\\') i++;
      else if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    return first;
  }
  function braceEnd(s, at) { // s[at] is '{'; index after its partner, or -1
    let depth = 0;
    for (let i = at; i < s.length; i++) {
      if (s[i] === '\\') i++;
      else if (s[i] === '{') depth++;
      else if (s[i] === '}' && --depth === 0) return i + 1;
    }
    return -1;
  }
  // -> [{start, end, from, to, display, ce}] or {start, end, dollar:true} for an escaped \$
  function findMath(s) {
    const out = [], dead = {};
    const close = (d, from) => { if (dead[d]) return -1; const i = findClose(s, d, from); if (i < 0) dead[d] = true; return i; };
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\') {
        const two = s[i + 1];
        if (two === '(' || two === '[') {
          const end = close(two === '(' ? '\\)' : '\\]', i + 2);
          if (end >= 0) { out.push({ start: i, end: end + 2, from: i + 2, to: end, display: two === '[' }); i = end + 1; } else i++;
        } else if (two === '$') { out.push({ start: i, end: i + 2, dollar: true }); i++; }
        else if (s.startsWith('\\ce{', i) || s.startsWith('\\pu{', i)) { // chemistry typed without delimiters
          const end = braceEnd(s, i + 3);
          if (end > 0) { out.push({ start: i, end, from: i, to: end, display: false }); i = end - 1; } else i += 3;
        } else if (two === '\\') i++;
      } else if (ch === '$') {
        if (s[i + 1] === '$') {
          const end = close('$$', i + 2);
          if (end > 0 && looksLikeMath(s.slice(i + 2, end).replace(/[\n\ufffc]/g, ' ').trim())) { out.push({ start: i, end: end + 2, from: i + 2, to: end, display: true }); i = end + 1; }
          else while (s[i + 1] === '$') i++;
          continue;
        }
        if (/\s/.test(s[i + 1] || ' ') || /[A-Za-z0-9]/.test(s[i - 1] || '')) continue;
        let end = i + 1;
        while (end < s.length && end - i < 402 && s[end] !== '$' && s[end] !== '\n' && s[end] !== '\ufffc') end += s[end] === '\\' ? 2 : 1;
        if (s[end] !== '$' || /[A-Za-z0-9]/.test(s[end + 1] || '') || !looksLikeMath(s.slice(i + 1, end))) continue;
        out.push({ start: i, end: end + 1, from: i + 1, to: end, display: false });
        i = end;
      }
    }
    return out;
  }

  // ---------- typesetting ----------
  const BLOCK = /^(?:P|DIV|H[1-6]|UL|OL|LI|DL|DT|DD|TABLE|T[RDH]|THEAD|TBODY|TFOOT|CAPTION|BLOCKQUOTE|PRE|HR|CENTER|FIGURE|FIGCAPTION|DETAILS|SUMMARY)$/;
  const SKIP = /^(?:CODE|PRE|KBD|SAMP|TT|AUDIO|IMG)$/;
  const texEsc = (s) => s.replace(/\\/g, '\\backslash ').replace(/[{}#%&$_]/g, '\\$&').replace(/\^/g, '\\char94 ').replace(/~/g, '\\char126 ');

  // LaTeX of a piece of a card: tags are dropped, cloze spans become \htmlClass
  function toLatex(node) {
    let s = '';
    for (const c of node.childNodes) {
      if (c.nodeType === 3) s += c.data;
      else if (c.nodeType !== 1) continue;
      else if (c.nodeName === 'BR') s += ' ';
      else if (c.className === 'cloze-blank') {
        const hint = c.textContent.replace(/^\[|\]$/g, '');
        s += '\ue000' + (hint === '...' ? '[\\ldots]' : /[\\^_]/.test(hint) && !/&|(?:^|\s)[a-z]{3,}/i.test(hint) ? '[' + hint + ']' : '[\\text{' + texEsc(hint) + '}]') + '\ue002';
      } else if (c.className === 'cloze') s += '\ue001' + toLatex(c) + '\ue002';
      else s += (BLOCK.test(c.nodeName) ? ' ' : '') + toLatex(c);
    }
    return s;
  }
  // Private-use marks -> \htmlClass. Inside \ce{ } the class has to go through mhchem's $ $ escape.
  function markLatex(s, plainOnly) {
    if (plainOnly) return s.replace(/[\ue000-\ue002]/g, '');
    if (!/[\ue000-\ue002]/.test(s)) return s;
    const chem = [];
    for (let i = s.indexOf('\\ce{'); i >= 0; i = s.indexOf('\\ce{', i + 4)) { const e = braceEnd(s, i + 3); if (e > 0) chem.push([i + 4, e - 1]); }
    let out = '';
    const ends = [];
    for (let i = 0; i < s.length; i++) {
      const ch = s[i], inChem = chem.some(([a, b]) => i >= a && i < b);
      if (ch === '\ue000') { out += (inChem ? '$' : '') + '\\htmlClass{cloze-blank}{'; ends.push('}' + (inChem ? '$' : '')); }
      else if (ch === '\ue001') { out += (inChem ? '$\\htmlClass{cloze}{\\ce{' : '\\htmlClass{cloze}{'); ends.push(inChem ? '}}$' : '}'); }
      else if (ch === '\ue002') out += ends.pop() || '';
      else out += ch;
    }
    return out;
  }
  const options = (display) => ({ displayMode: display, throwOnError: true, strict: false, maxSize: 40, maxExpand: 2000, macros: {},
    trust: (c) => c.command === '\\htmlClass' && /^cloze(?:-blank)?$/.test(c.class) });
  function typeset(latex, display, doc) {
    const box = doc.createElement('span');
    let error = null;
    for (const plainOnly of /[\ue000-\ue002]/.test(latex) ? [false, true] : [true]) {
      try { root.katex.render(markLatex(latex, plainOnly).replace(/\u00a0/g, ' ').trim(), box, options(display)); return box; }
      catch (e) { error = e; box.textContent = ''; }
    }
    throw error;
  }

  function typesetAll(el) {
    const doc = el.ownerDocument, map = []; // map: [offset in text, text node]
    let text = '';
    (function walk(node, blank) { // a hidden answer's hint is words, so it must not decide whether $ $ is maths
      for (const c of node.childNodes) {
        if (c.nodeType === 3) { map.push([text.length, c]); text += blank ? 'X'.repeat(c.data.length) : c.data; }
        else if (c.nodeType === 1) {
          if (c.nodeName === 'BR') text += '\n';
          else if (SKIP.test(c.nodeName)) text += '\ufffc';
          else { const b = BLOCK.test(c.nodeName); if (b) text += '\n'; walk(c, blank || c.className === 'cloze-blank'); if (b) text += '\n'; }
        }
      }
    })(el);
    if (!/[\\$]/.test(text)) return;
    const locate = (pos) => { let a = 0, b = map.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (map[m][0] <= pos) a = m; else b = m - 1; } return [map[a][1], pos - map[a][0]]; };
    // last to first, so earlier offsets stay right
    for (const m of findMath(text).reverse()) {
      const range = doc.createRange(), [n1, o1] = locate(m.start), [n2, o2] = locate(m.end - 1);
      range.setStart(n1, o1); range.setEnd(n2, o2 + 1);
      let node;
      if (m.dollar) node = doc.createTextNode('$');
      else {
        const piece = range.cloneContents(), lead = m.from - m.start, tail = m.end - m.to;
        let latex = toLatex(piece);
        // the delimiters may have cloze marks around them, so cut by counting real characters
        const cut = (s, n) => { let i = 0; const keep = []; while (n > 0 && i < s.length) { if (/[\ue000-\ue002]/.test(s[i])) keep.push(s[i]); else n--; i++; } return [keep, s.slice(i)]; };
        const back = (s) => [...s].reverse().join('');
        const [k1, rest] = cut(latex, lead); const [k2, rest2] = cut(back(rest), tail);
        latex = k1.join('') + back(rest2) + back(k2.join(''));
        try { node = typeset(latex, m.display, doc); if (m.display) node.className = 'math-display'; }
        catch (e) {
          node = doc.createElement('span');
          node.className = 'math-error';
          node.title = 'This maths could not be read: ' + String((e && e.message) || e).replace(/^KaTeX parse error:\s*/, '');
          node.appendChild(piece);
        }
      }
      range.deleteContents();
      range.insertNode(node);
    }
  }

  function renderHtml(el, html, ready) { // ready: the same html as a fragment which went through placed()
    el.textContent = '';
    if (!ready && (html == null || html === '')) return;
    try { el.appendChild(ready || placed(html)); } catch { el.textContent = plain(html); return; }
    try { typesetAll(el); } catch { /* the source text stays visible */ }
  }
  function render(el, note, card, side) {
    note = note || {};
    if (Object.hasOwn(PAINT, note.type)) { el.textContent = ''; PAINT[note.type](el, note, card, side === 'back', E.parts(note)); }
    else renderPlain(el, note, card, side);
    if (side !== 'back') addHint(el, note);
  }
  function renderPlain(el, note, card, side) {
    if (note.type === 'cloze') {
      renderHtml(el, fillCloze(note.front, card ? card.ord : 0, side));
      if (side === 'back' && plain(note.back)) {
        const extra = el.ownerDocument.createElement('div');
        extra.className = 'cloze-extra';
        renderHtml(extra, note.back);
        el.appendChild(extra);
      }
      return;
    }
    const swap = backwards(note, card);
    renderHtml(el, (side === 'back') !== !!swap ? note.back : note.front);
  }

  // ---------- card types with parts ----------
  const has = (html) => E.plain(html, true) !== '';
  const backwards = (note, card) => /^(?:reversed|basic|concept|descriptor)$/.test(note.type || 'basic') && !!card && card.ord === 1;
  const whole = (note) => /^(?:cloze|list|choice|occlusion|table)$/.test((note || {}).type);
  function add(parent, tag, cls, text) {
    const e = parent.ownerDocument.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return parent.appendChild(e);
  }
  const put = (parent, tag, cls, html) => { const e = add(parent, tag, cls); renderHtml(e, html); return e; };
  const extra = (el, html) => { if (has(html)) put(el, 'div', 'type-extra', html); };

  function addHint(el, note) {
    const hint = E.parts(note).hint;
    if (!has(hint)) return;
    const b = add(el, 'button', 'type-hint-btn', 'Show hint');
    b.type = 'button';
    b.addEventListener('click', () => {
      const box = el.ownerDocument.createElement('div');
      box.className = 'type-hint';
      box.tabIndex = -1; // so a screen reader goes on from here
      renderHtml(box, hint);
      b.replaceWith(box);
      box.focus({ preventScroll: true });
    });
  }

  // Always the same mixed-up order for the same note, so a preview does not jump about while someone types
  function shuffled(options, seed) {
    const key = (o) => { let h = 2166136261; for (const c of seed + ':' + o.i) h = Math.imul(h ^ c.codePointAt(0), 16777619); h = Math.imul(h ^ (h >>> 15), 2246822507); return (h ^ (h >>> 13)) >>> 0; };
    return options.map((o) => [key(o), o]).sort((a, b) => a[0] - b[0] || a[1].i - b[1].i).map((x) => x[1]);
  }
  const several = (p) => p.options.filter((o) => o.right).length > 1;
  const choiceNote = (el, p) => { if (several(p)) add(el, 'p', 'type-note', 'Choose every right answer'); };
  function option(box, tag, o, n) {
    const e = add(box, tag, 'choice-opt');
    const k = add(e, 'span', 'choice-key', n < 9 ? String(n + 1) : '');
    k.setAttribute('aria-hidden', 'true');
    put(e, 'div', 'choice-text', o.html);
    return e;
  }
  function mark(e, right, picked) {
    if (!right && !picked) return;
    e.classList.add(right ? (picked === false ? 'choice-missed' : 'choice-right') : 'choice-wrong');
    add(e, 'span', 'choice-mark', !right ? 'Wrong' : picked === false ? 'Right answer' : 'Right');
  }
  const count = (n, one, many) => n + ' ' + (n === 1 ? one : many);

  const PAINT = {
    concept(el, note, card, back) {
      const swap = backwards(note, card);
      if (!back) add(el, 'div', 'type-label', swap ? 'Which concept?' : 'Concept');
      if (back !== swap) put(el, 'div', 'type-def', note.back);
      else put(add(el, 'div', 'type-line'), 'span', 'type-term', note.front);
    },
    descriptor(el, note, card, back, p) {
      const swap = backwards(note, card);
      if (back) { if (swap) put(add(el, 'div', 'type-line'), 'span', 'type-term', p.concept); else put(el, 'div', 'type-def', note.back); return; }
      if (swap) add(el, 'div', 'type-label', 'Which concept?');
      const line = add(el, 'div', 'type-line');
      if (!swap) { put(line, 'span', 'type-term', p.concept); add(line, 'span', 'type-sep', ', '); }
      put(line, 'span', 'type-attr', note.front);
      if (swap) put(el, 'div', 'type-def', note.back);
    },
    list(el, note, card, back, p) {
      put(el, 'div', 'type-q', note.front);
      if (!back) { add(el, 'p', 'type-note', count(p.items.length, 'item', 'items')); return; }
      const box = add(el, p.ordered ? 'ol' : 'ul', 'list-items');
      for (const x of p.items) put(box, 'li', 'list-item', x);
    },
    choice(el, note, card, back, p) {
      put(el, 'div', 'type-q', note.front);
      if (!back) choiceNote(el, p);
      const box = add(el, 'div', 'choice' + (several(p) ? ' choice-many' : '') + (back ? ' choice-done' : ''));
      shuffled(p.options, String(note.id)).forEach((o, n) => { const e = option(box, 'div', o, n); if (back) mark(e, o.right); });
      if (back) extra(el, note.back);
    },
    occlusion(el, note, card, back, p) {
      const group = card ? card.ord : 0, doc = el.ownerDocument;
      let rest, pic = null;
      try { rest = placed(note.front); pic = rest.querySelector('img'); } catch { rest = doc.createDocumentFragment(); }
      if (pic) pic.remove();
      if (rest.textContent.trim() || rest.querySelector('img,audio')) renderHtml(add(el, 'div', 'type-q'), '', rest);
      if (pic) {
        const occ = add(el, 'div', 'occ'), frame = add(occ, 'div', 'occ-pic'), img = doc.createElement('img');
        // a new element: the size, title and words which the note gave its picture could move the boxes or give the answer away
        img.className = 'occ-img'; img.alt = back ? 'The picture with the answer outlined' : 'A picture with a covered part'; img.draggable = false;
        const mine = p.boxes.filter((b) => b.group === group), list = [];
        img.addEventListener('error', () => { occ.classList.add('occ-broken'); add(occ, 'span', 'missing-media', '[picture not available]'); }, { once: true });
        img.src = pic.getAttribute('src');
        frame.appendChild(img);
        const place = (b, cls) => {
          const e = add(frame, 'div', 'occ-box ' + cls + (b.shape === 'ellipse' ? ' occ-round' : ''));
          for (const [k, v] of [['left', b.x], ['top', b.y], ['width', b.w], ['height', b.h]]) e.style[k] = v * 100 + '%';
          return e;
        };
        if (p.hideAll) for (const b of p.boxes) if (b.group !== group) place(b, 'occ-other').setAttribute('aria-hidden', 'true');
        const number = (n) => (mine.length > 1 ? String(n + 1) : '');
        const row = (n, html) => { const li = doc.createElement('li'); if (number(n)) add(li, 'span', 'occ-n', number(n)); put(li, 'div', '', html); return li; };
        const boxes = mine.map((b, n) => {
          const e = place(b, back ? 'occ-shown' : 'occ-active');
          if (back) { if (number(n)) add(e, 'span', 'occ-n', number(n)); if (has(b.back)) list.push(row(n, b.back)); return null; }
          const inner = add(e, 'div', 'occ-in');
          if (has(b.front)) renderHtml(inner, b.front); else inner.textContent = number(n) || '?';
          return { e, inner, n, html: b.front, small: !has(b.front) };
        });
        const ul = doc.createElement('ul');
        ul.className = 'occ-list';
        if (back) { if (list.length) { ul.append(...list); occ.appendChild(ul); } }
        else if (boxes.some((b) => !b.small)) {
          // a hint too long for its box goes under the picture, and the box shows a number or a question mark
          const fit = () => {
            if (!frame.clientWidth) return;
            const out = [];
            for (const b of boxes) {
              if (b.small) continue;
              if (b.moved) { renderHtml(b.inner, b.html); b.moved = false; }
              if (b.inner.scrollWidth > b.e.clientWidth + 1 || b.inner.scrollHeight > b.e.clientHeight + 1) { b.inner.textContent = number(b.n) || '?'; b.moved = true; out.push(row(b.n, b.html)); }
            }
            ul.replaceChildren(...out);
            if (out.length) occ.appendChild(ul); else ul.remove();
          };
          if (root.ResizeObserver) { let w = -1; new root.ResizeObserver(() => { const now = frame.clientWidth; if (now !== w) { w = now; fit(); } }).observe(frame); }
          img.addEventListener('load', fit);
        }
      } else if (!el.querySelector('.missing-media')) add(el, 'span', 'missing-media', '[picture not available]');
      if (back) extra(el, note.back);
    },
    table(el, note, card, back, p) {
      if (has(note.front)) put(el, 'div', 'type-q', note.front);
      const at = E.cell(note, card ? card.ord : -1);
      const wrap = add(el, 'div', 'type-scroll'), table = add(wrap, 'table', 'type-table');
      const top = add(add(table, 'thead'), 'tr'), body = add(table, 'tbody'), th = (tr, scope, html) => { put(tr, 'th', '', html).scope = scope; };
      if (!at) { // no such cell, for example in the preview of an unfinished table: the whole table without a question
        const cols = p.cols.slice(0, 20);
        for (const c of cols) th(top, 'col', c.name);
        for (const r of p.rows.slice(0, 60)) { const tr = add(body, 'tr'); cols.forEach((c) => { if (c.i) put(tr, 'td', '', r.cells[c.i] || ''); else th(tr, 'row', r.cells[0] || ''); }); }
        return;
      }
      const ask = (e, html) => { e.classList.add('type-asked'); if (back) put(e, 'div', 'cloze', html); else add(e, 'span', 'cloze-blank', '[...]'); };
      th(top, 'col', (p.cols[0] || {}).name); th(top, 'col', at.col.name);
      const tr = add(body, 'tr'), name = add(tr, 'th'), value = add(tr, 'td');
      name.scope = 'row';
      if (at.back) { ask(name, at.row.cells[0]); renderHtml(value, at.row.cells[at.col.i]); }
      else { renderHtml(name, at.row.cells[0]); ask(value, at.row.cells[at.col.i]); }
    },
  };

  /* Studying a list or a choice card. Draws into el and returns a controller, or null for types which only need render().
   *   step()    what the main button does: next item, all items, check the choice, or show the answer when nothing was chosen.
   *             Returns true while there is more to come.
   *   key(k)    KeyboardEvent.key -> true when used, then call preventDefault. Always false once done, so 1 to 4 can rate. Ignore event.repeat,
   *             or a held key answers and then rates.
   *   state()   'open' | 'done'        reveal()  show everything now
   *   label     text for the main button, read it again in onChange
   *   suggest   null | 1 | 3: the rating to preselect. 1 when a choice was wrong or not answered. Lists give null.
   *   result    null, then what onDone gets: {right: true | false | null (list), suggest, picked: [positions in data.options]}
   * onChange fires after every tap or step, before onDone. A card is drawn once: keep el in the page while rating, do not call live() again.
   * opts.seed gives a fixed order for a choice card. Without it the order is new each time. */
  function live(el, note, card, opts) {
    note = note || {};
    if (note.type !== 'list' && note.type !== 'choice') return null;
    const p = E.parts(note), on = opts || {}, doc = el.ownerDocument;
    let done = false;
    const c = { label: 'Show answer', suggest: null, result: null, state: () => (done ? 'done' : 'open') };
    const finish = (right, picked) => {
      done = true;
      c.label = '';
      c.suggest = right == null ? null : right ? 3 : 1;
      c.result = { right, suggest: c.suggest, picked };
      const h = el.querySelector('.type-hint-btn');
      if (h) h.remove();
      if (on.onChange) on.onChange();
      if (on.onDone) on.onDone(c.result);
    };
    el.textContent = '';
    put(el, 'div', 'type-q', note.front);

    if (note.type === 'list') {
      const one = p.reveal === 'one', say = add(el, 'p', 'type-note'), box = add(el, p.ordered ? 'ol' : 'ul', 'list-items');
      let shown = 0;
      box.setAttribute('aria-live', 'polite');
      const tell = () => { say.textContent = shown && shown < p.items.length ? shown + ' of ' + p.items.length + ' shown' : count(p.items.length, 'item', 'items'); };
      const show = (upTo) => {
        if (done) return false;
        for (const e of box.querySelectorAll('.list-new')) e.classList.remove('list-new');
        while (shown < Math.min(upTo, p.items.length)) put(box, 'li', 'list-item list-new', p.items[shown++]);
        tell();
        if (shown < p.items.length) { if (on.onChange) on.onChange(); return true; }
        finish(null, []);
        return false;
      };
      if (one && p.items.length > 1) c.label = 'Show next';
      tell();
      addHint(el, note);
      c.step = () => show(one ? shown + 1 : Infinity);
      c.reveal = () => { show(Infinity); };
      c.key = (k) => { if (done || (k !== ' ' && k !== 'Enter')) return false; c.step(); return true; };
      return c;
    }

    const many = several(p), picked = new Set();
    choiceNote(el, p);
    const box = add(el, 'div', 'choice' + (many ? ' choice-many' : ''));
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Answers');
    let order = p.options.slice();
    if (on.seed != null) order = shuffled(order, String(on.seed));
    else for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    const say = add(el, 'p', 'choice-result');
    say.setAttribute('role', 'status');
    const settle = () => {
      const right = p.options.filter((o) => o.right), found = right.filter((o) => picked.has(o.i)).length;
      const ok = right.length > 0 && found === right.length && picked.size === found;
      order.forEach((o, n) => {
        const b = buttons[n];
        b.setAttribute('aria-disabled', 'true');
        mark(b, o.right, picked.has(o.i));
      });
      box.classList.add('choice-done');
      say.classList.add(ok ? 'is-right' : 'is-wrong');
      say.textContent = ok ? 'Right.' : !picked.size ? (right.length === 1 ? 'The right answer is marked.' : 'The right answers are marked.')
        : found === right.length ? 'Not quite. You also chose a wrong answer.'
        : right.length > 1 ? 'Not quite. You found ' + found + ' of ' + right.length + '.' : 'Not quite. The right answer is marked.';
      extra(el, note.back);
      finish(ok, [...picked].sort((a, b) => a - b));
    };
    const pick = (n) => {
      if (done) return;
      const id = order[n].i;
      if (!many) { picked.add(id); buttons[n].setAttribute('aria-pressed', 'true'); settle(); return; }
      if (!picked.delete(id)) picked.add(id);
      buttons[n].setAttribute('aria-pressed', String(picked.has(id)));
      c.label = picked.size ? 'Check' : 'Show answer';
      if (on.onChange) on.onChange();
    };
    const buttons = order.map((o, n) => {
      const b = option(box, 'button', o, n);
      b.type = 'button';
      b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', (e) => { if (!e.target.closest('audio,summary')) pick(n); });
      return b;
    });
    addHint(el, note);
    c.step = () => { if (!done) settle(); return false; };
    c.reveal = () => { if (!done) settle(); };
    c.key = (k) => {
      if (done) return false;
      if (/^[1-9]$/.test(k)) { if (!buttons[k - 1]) return false; pick(k - 1); return true; }
      if (k !== ' ' && k !== 'Enter') return false;
      const n = buttons.indexOf(doc.activeElement);
      if (n >= 0) pick(n); else c.step();
      return true;
    };
    return c;
  }

  // ---------- names and plain text for lists ----------
  const NAMES = [['basic', 'Basic'], ['reversed', 'Both ways'], ['cloze', 'Cloze'], ['typed', 'Type it'], ['concept', 'Concept'], ['descriptor', 'Descriptor'],
    ['list', 'List'], ['choice', 'Multiple choice'], ['occlusion', 'Hide parts of a picture'], ['table', 'Table']];
  const typeName = (type) => (type === undefined ? NAMES.map((x) => x.slice()) : (NAMES.find((x) => x[0] === type) || NAMES[0])[1]);
  function summary(note) {
    note = note || {};
    const f = plain(note.front), b = plain(note.back), p = E.parts(note);
    const join = (a, by) => a.map(plain).filter(Boolean).join(by || '; ');
    switch (note.type) {
      case 'descriptor': return { f: join([p.concept, note.front], ', '), b };
      case 'list': return { f, b: join(p.items) };
      case 'choice': { const wrong = join(p.options.filter((o) => !o.right).map((o) => o.html)); return { f, b: join(p.options.filter((o) => o.right).map((o) => o.html)) + (wrong ? ' (not ' + wrong + ')' : '') }; }
      case 'occlusion': {
        const words = f.replace('[picture]', '').replace(/\s+/g, ' ').trim(), labels = join(p.boxes.map((x) => x.back));
        return { f: words || (labels ? 'Picture: ' + labels : f), b: labels || b };
      }
      case 'table': return { f: f || join(p.cols.map((c) => c.name), ', '), b: join(p.rows.map((r) => { const x = r.cells.slice(1).map(plain).filter(Boolean).join(', '), n = plain(r.cells[0]); return esc(n && x ? n + ': ' + x : n + x); })) };
      default: return { f, b };
    }
  }

  // ---------- plain text ----------
  function plain(html) { return E.plain(html, true); }
  const clozeNumbers = (text) => E.clozeNumbers(text);
  const nextCloze = (text) => Math.max(0, ...clozeNumbers(text)) + 1;

  function toHtml(text) {
    return String(text == null ? '' : text).replace(/\r\n?/g, '\n').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/ (?= )/g, '&nbsp;').replace(/\n/g, '<br>');
  }
  const isRich = (html) => /<(?!br\s*\/?>)[a-z/!?]/i.test(String(html == null ? '' : html));
  function fromHtml(html) {
    html = String(html == null ? '' : html);
    return isRich(html) ? html : E.decode(html.replace(/<br\s*\/?>/gi, '\n'));
  }

  // ---------- typed answers ----------
  const tidy = (s) => s.normalize('NFC').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2010-\u2015\u2212]/g, '-');
  const key = (s) => tidy(s).toLowerCase().replace(/\s+/g, '');
  const bare = (s) => s.replace(/\\[()[\]]|\$/g, '').replace(/\\(?:ce|text|mathrm)\{([^{}]*)\}/g, '$1');
  // `expected` is the note's back (HTML is fine), `typed` is what the user typed
  function compareTyped(typed, expected) {
    const a = String(typed == null ? '' : typed).trim(), full = plain(expected), b = bare(full).trim();
    const ok = key(a) === key(b) || key(a) === key(full) || (key(bare(a)) === key(b) && key(b) !== '');
    const answer = `<span class="typed-answer">${esc(b)}</span>`;
    if (ok) return { ok, html: `<span class="typed-ok">${esc(b)}</span>` };
    if (!a) return { ok, html: answer };
    const x = [...a], y = [...b];
    if (x.length > 400 || y.length > 400) return { ok, html: `<span class="typed-bad">${esc(a)}</span><br>${answer}` };
    const same = (p, q) => tidy(p).toLowerCase() === tidy(q).toLowerCase(), w = y.length + 1, t = new Uint16Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) t[i * w + j] = same(x[i], y[j]) ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    const runs = [];
    const add = (cls, ch) => { const r = runs[runs.length - 1]; if (r && r[0] === cls) r[1] += ch; else runs.push([cls, ch]); };
    let i = 0, j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && same(x[i], y[j])) { add('typed-ok', x[i]); i++; j++; }
      else if (i < x.length && (j >= y.length || t[(i + 1) * w + j] >= t[i * w + j + 1])) add('typed-bad', x[i++]);
      else add('typed-missing', y[j++]);
    }
    return { ok, html: runs.map(([c, s]) => `<span class="${c}">${esc(s)}</span>`).join('') + '<br>' + answer };
  }

  const Content = { render, live, whole, summary, typeName, renderHtml, clean, plain, clozeNumbers, nextCloze, compareTyped, toHtml, fromHtml, isRich, findMath, fillCloze, mediaUrl };
  root.Content = Content;
  if (typeof module !== 'undefined' && module.exports) module.exports = Content;
})(typeof globalThis !== 'undefined' ? globalThis : this);
