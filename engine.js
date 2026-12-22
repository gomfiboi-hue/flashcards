/* Engine: scheduling, queues, stats and search. Pure functions: no DOM, no storage, `now` is always passed in.
 *
 * Beyond the contract, these are exported too:
 *   deckTree nodes      {id, name, label (last part of the name), depth, deck, children, ...deck fields}
 *   countsAll(state, now)   -> Map(deckId -> {new, learn, review}), each including its subdecks. Fastest for a deck list.
 *   index(state, now)       -> a snapshot to pass instead of `state` to several calls in a row while nothing changes.
 *   nextDayStart(now, settings) -> ms, use it as buriedUntil for "bury until tomorrow"
 *   ords(note)        -> the ords of the cards a note should have
 *   problem(note)     -> null, or one plain sentence saying what is missing before the note can be saved
 *   parts(note)       -> note.data cleaned up, so nothing else has to check it: {hint, concept, items, ordered, reveal, options:[{i, html, right}],
 *                        boxes:[{id, x, y, w, h, shape, group, front, back}], hideAll, cols:[{i, k, name, dir}], rows:[{k, cells}]}.
 *                        i is the position in note.data. Empty items and options, and boxes without a usable place, are left out.
 *   cell(note, ord)   -> for a table card {row, col, back:bool}, or null
 *   isLeech(card), formatInterval(ms), plain(html), parseCloze(text), clozeNumbers(text)
 *
 * Nothing has to be written for sibling burying or daily limits: both are worked out from today's reviews,
 * so undo = put the old card back and remove the review.
 * Review cards are due for a whole study day; `due` is stored as the middle of that day.
 */
(function (root) {
  'use strict';
  const FSRS = root.FSRS || (typeof require === 'function' ? require('./vendor/fsrs.js') : null);

  const MIN = 60000, DAY = 86400000, LEARN_AHEAD = 20 * MIN, MATURE = 21, LEECH = 8, MAX_MS = 10 * MIN;
  const defaults = {
    newPerDay: 20, revPerDay: 200, retention: 0.9, learnSteps: '1m 10m', relearnSteps: '10m', dayStart: 4, theme: 'system',
  };
  const SUBJECTS = [
    { name: 'Specialised', color: '#d42f1a' },
    { name: 'Chemistry', color: '#2368b5' },
    { name: 'HAP maths', color: '#7a3fa8' },
    { name: 'Economics', color: '#a05e00' },
    { name: 'UCAT', color: '#0b7a85' },
  ];

  const opt = (settings, key) => (settings && settings[key] != null ? settings[key] : defaults[key]);
  const list = (x) => (!x ? [] : Array.isArray(x) ? x : [...x.values()]);
  const finite = (x, d) => (typeof x === 'number' && Number.isFinite(x) ? x : d);

  // ---------- study days (whole-number day index, in local time, DST-safe) ----------
  function rollHour(settings) {
    const h = Math.floor(Number(opt(settings, 'dayStart')));
    return h >= 0 && h <= 23 ? h : 4;
  }
  function dayNum(t, h) {
    const d = new Date(t), y = d.getFullYear(), m = d.getMonth(), date = d.getDate();
    const n = Math.round(Date.UTC(y, m, date) / DAY);
    return t < new Date(y, m, date, h).getTime() ? n - 1 : n;
  }
  function dayMs(n, h) {
    const d = new Date(n * DAY);
    return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h).getTime();
  }
  const dayStart = (now, settings) => { const h = rollHour(settings); return dayMs(dayNum(now, h), h); };
  const nextDayStart = (now, settings) => { const h = rollHour(settings); return dayMs(dayNum(now, h) + 1, h); };

  // ---------- cloze parsing (shared with content.js) ----------
  // Returns a tree: [{n, start, end, from, to, hintFrom, children}] with offsets into `text`.
  // Braces inside an answer are balanced first, so {{c1::x^{2}}} works; unbalanced text falls back to the first }}.
  function parseCloze(text) {
    text = String(text == null ? '' : text);
    const top = { children: [], depth: 0 };
    if (text.indexOf('{{c') < 0 && text.indexOf('{{C') < 0) return top.children;
    const stack = [top], open = /\{\{c(\d{1,3})::/iy;
    const close = (node, at) => {
      const parent = stack[stack.length - 1];
      node.to = at; node.end = at + 2;
      // children that turn out to lie after the end belong to the parent
      const inside = node.children.filter((c) => c.start < at), after = node.children.filter((c) => c.start >= at);
      node.children = inside;
      parent.children.push(node, ...after);
    };
    for (let i = 0; i < text.length; i++) {
      const ch = text[i], cur = stack[stack.length - 1];
      if (ch === '\\' && /[{}\\]/.test(text[i + 1] || '')) { i++; continue; }
      if (ch === '{') {
        open.lastIndex = i;
        const m = open.exec(text);
        if (m && +m[1] > 0 && stack.length < 40) {
          stack.push({ n: +m[1], start: i, from: i + m[0].length, children: [], depth: 0 });
          i += m[0].length - 1;
        } else cur.depth++;
      } else if (ch === '}' && cur !== top) {
        if (cur.depth > 0) cur.depth--;
        else if (text[i + 1] === '}') { stack.pop(); close(cur, i); i++; }
      }
    }
    let limit = text.length;
    while (stack.length > 1) {
      const node = stack.pop();
      let at = text.indexOf('}}', node.from);
      for (const c of node.children) if (at >= c.start && at < c.end) at = text.indexOf('}}', c.end);
      if (at >= 0 && at + 2 <= limit) close(node, at);
      else stack[stack.length - 1].children.push(...node.children);
      limit = node.start;
    }
    const finish = (nodes) => {
      nodes.sort((a, b) => a.start - b.start);
      for (const c of nodes) {
        finish(c.children);
        c.hintFrom = -1;
        let at = text.indexOf('::', c.from);
        for (const k of c.children) if (at >= k.start && at < k.end) at = text.indexOf('::', k.end);
        if (at >= 0 && at < c.to) c.hintFrom = at + 2;
      }
    };
    finish(top.children);
    return top.children;
  }
  function clozeNumbers(text) {
    const out = new Set();
    (function walk(nodes) { for (const c of nodes) { out.add(c.n); walk(c.children); } })(parseCloze(text));
    return [...out].sort((a, b) => a - b);
  }
  // Text with every cloze replaced by its answer.
  function stripCloze(text) {
    const nodes = parseCloze(text);
    if (!nodes.length) return text;
    const span = (from, to, kids) => {
      let s = '', p = from;
      for (const k of kids) {
        if (k.start >= to) break;
        s += text.slice(p, k.start) + span(k.from, k.hintFrom < 0 ? k.to : k.hintFrom - 2, k.children);
        p = k.end;
      }
      return s + text.slice(p, Math.max(p, to));
    };
    return span(0, text.length, nodes);
  }

  // ---------- HTML to text ----------
  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  // the rest of the HTML 4 names: 161 to 255 in order, then name:hex
  ('iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm '
    + 'raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH '
    + 'Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig '
    + 'ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml '
    + 'yacute thorn yuml')
    .split(' ').forEach((name, i) => { ENT[name] = String.fromCharCode(161 + i); });
  ('OElig:152 oelig:153 Scaron:160 scaron:161 Yuml:178 fnof:192 circ:2c6 tilde:2dc Alpha:391 Beta:392 Gamma:393 Delta:394 Epsilon:395 Zeta:396 '
    + 'Eta:397 Theta:398 Iota:399 Kappa:39a Lambda:39b Mu:39c Nu:39d Xi:39e Omicron:39f Pi:3a0 Rho:3a1 Sigma:3a3 Tau:3a4 Upsilon:3a5 Phi:3a6 '
    + 'Chi:3a7 Psi:3a8 Omega:3a9 alpha:3b1 beta:3b2 gamma:3b3 delta:3b4 epsilon:3b5 zeta:3b6 eta:3b7 theta:3b8 iota:3b9 kappa:3ba lambda:3bb mu:3bc '
    + 'nu:3bd xi:3be omicron:3bf pi:3c0 rho:3c1 sigmaf:3c2 sigma:3c3 tau:3c4 upsilon:3c5 phi:3c6 chi:3c7 psi:3c8 omega:3c9 thetasym:3d1 upsih:3d2 '
    + 'piv:3d6 ensp:2002 emsp:2003 thinsp:2009 zwnj:200c zwj:200d lrm:200e rlm:200f ndash:2013 mdash:2014 lsquo:2018 rsquo:2019 sbquo:201a '
    + 'ldquo:201c rdquo:201d bdquo:201e dagger:2020 Dagger:2021 bull:2022 hellip:2026 permil:2030 prime:2032 Prime:2033 lsaquo:2039 rsaquo:203a '
    + 'oline:203e frasl:2044 euro:20ac image:2111 weierp:2118 real:211c trade:2122 alefsym:2135 larr:2190 uarr:2191 rarr:2192 darr:2193 harr:2194 '
    + 'crarr:21b5 lArr:21d0 uArr:21d1 rArr:21d2 dArr:21d3 hArr:21d4 forall:2200 part:2202 exist:2203 empty:2205 nabla:2207 isin:2208 notin:2209 '
    + 'ni:220b prod:220f sum:2211 minus:2212 lowast:2217 radic:221a prop:221d infin:221e ang:2220 and:2227 or:2228 cap:2229 cup:222a int:222b '
    + 'there4:2234 sim:223c cong:2245 asymp:2248 ne:2260 equiv:2261 le:2264 ge:2265 sub:2282 sup:2283 nsub:2284 sube:2286 supe:2287 oplus:2295 '
    + 'otimes:2297 perp:22a5 sdot:22c5 lceil:2308 rceil:2309 lfloor:230a rfloor:230b lang:2329 rang:232a loz:25ca spades:2660 clubs:2663 '
    + 'hearts:2665 diams:2666')
    .split(' ').forEach((x) => { const [name, hex] = x.split(':'); ENT[name] = String.fromCharCode(parseInt(hex, 16)); });
  function decode(s) {
    if (s.indexOf('&') < 0) return s;
    return s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z][a-z0-9]*));/gi, (m, d, x, name) => {
      if (name) return Object.prototype.hasOwnProperty.call(ENT, name) ? ENT[name] : m;
      const c = d ? parseInt(d, 10) : parseInt(x, 16);
      return c > 0 && c <= 0x10ffff && !(c >= 0xd800 && c < 0xe000) ? String.fromCodePoint(c) : m;
    });
  }
  function plain(html, media) {
    let s = stripCloze(String(html == null ? '' : html));
    if (s.indexOf('<') >= 0) {
      s = s.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ');
      if (media) s = s.replace(/<img\b[^>]*>/gi, ' [picture] ').replace(/<audio\b[^>]*>/gi, ' [sound] ');
      s = s.replace(/<\/?(?:br|p|div|li|ul|ol|tr|td|th|table|h[1-6]|hr|blockquote|pre)\b[^>]*>/gi, ' ')
        .replace(/<[a-z/!](?:[^<>"']|"[^"]*"|'[^']*')*>/gi, '');
    }
    return decode(s).replace(/[\s\u00a0]+/g, ' ').trim();
  }

  // ---------- cards ----------
  function newCard(noteId, deckId, ord, now, pos) {
    return { id: noteId + '-' + ord, noteId, deckId, ord, state: 0, due: now, stability: 0, difficulty: 0, reps: 0, lapses: 0,
      lastReview: null, steps: 0, scheduledDays: 0, suspended: false, buriedUntil: 0, flag: 0, created: now, pos: pos == null ? now : pos };
  }
  // ---------- card types ----------
  const str = (x) => (typeof x === 'string' ? x : typeof x === 'number' && Number.isFinite(x) ? String(x) : '');
  const arr = (x) => (Array.isArray(x) ? x : []);
  const obj = (x) => (x && typeof x === 'object' ? x : {});
  const whole = (x, max) => (Number.isInteger(x) && x >= 0 && x < max ? x : -1);
  const blank = (html) => plain(html, true) === '';
  function parts(note) {
    const d = obj(obj(note).data);
    const html = (x) => str(x && typeof x === 'object' ? x.html : x);
    const boxes = [];
    for (const b of arr(d.boxes)) {
      if (!b || ![b.x, b.y, b.w, b.h].every((v) => typeof v === 'number' && Number.isFinite(v))) continue;
      const x = Math.min(1, Math.max(0, b.x)), y = Math.min(1, Math.max(0, b.y));
      const w = Math.min(1, b.x + b.w) - x, h = Math.min(1, b.y + b.h) - y;
      if (!(w > 0 && h > 0)) continue;
      boxes.push({ id: str(b.id), x, y, w, h, shape: b.shape === 'ellipse' ? 'ellipse' : 'rect', group: Math.max(0, whole(b.group, 1e9)), front: str(b.front), back: str(b.back) });
    }
    // a number used twice would give two cells the same card, so only the first one counts
    const once = (rows, max) => { const seen = new Set(); return rows.map((r) => { let k = whole(obj(r).k, max); if (seen.has(k)) k = -1; seen.add(k); return k; }); };
    const ck = once(arr(d.cols), 500), rk = once(arr(d.rows), 1e9);
    return {
      hint: str(d.hint), concept: str(d.concept),
      items: arr(d.items).map(html).filter((x) => !blank(x)), ordered: d.ordered === true, reveal: d.reveal === 'one' ? 'one' : 'all',
      options: arr(d.options).map((o, i) => ({ i, html: html(o), right: !!(o && o.right === true) })).filter((o) => !blank(o.html)),
      boxes, hideAll: d.hideAll === true,
      cols: arr(d.cols).map((c, i) => ({ i, k: ck[i], name: str(obj(c).name), dir: ['forward', 'back', 'both', 'none'].includes(obj(c).dir) ? c.dir : 'forward' })),
      rows: arr(d.rows).map((r, i) => ({ k: rk[i], cells: arr(obj(r).cells).map(str) })),
    };
  }
  const direction = (note) => (['forward', 'back', 'both'].includes(note.dir) ? note.dir : note.type === 'concept' ? 'both' : 'forward');
  function ords(note) {
    note = obj(note);
    switch (note.type) {
      case 'reversed': return [0, 1];
      case 'basic': case 'concept': case 'descriptor': return { forward: [0], back: [1], both: [0, 1] }[direction(note)];
      case 'cloze': { const n = clozeNumbers(note.front); return n.length ? n : [1]; }
      case 'occlusion': return [...new Set(parts(note).boxes.map((b) => b.group))].filter((g) => g > 0).sort((a, b) => a - b);
      case 'table': {
        const p = parts(note), out = [];
        for (const r of p.rows) {
          if (r.k < 0 || blank(r.cells[0])) continue;
          for (const c of p.cols) {
            if (!c.i || c.k < 0 || c.dir === 'none' || blank(r.cells[c.i])) continue;
            const o = r.k * 1000 + c.k * 2;
            if (c.dir !== 'back') out.push(o);
            if (c.dir !== 'forward') out.push(o + 1);
          }
        }
        return out;
      }
      default: return [0];
    }
  }
  function cell(note, ord) {
    if (!Number.isInteger(ord) || ord < 0) return null;
    const p = parts(note), rk = Math.floor(ord / 1000), ck = Math.floor((ord % 1000) / 2);
    const row = p.rows.find((r) => r.k === rk), col = p.cols.find((c) => c.i && c.k === ck);
    return row && col ? { row, col, back: ord % 2 === 1 } : null;
  }
  function problem(note) {
    note = obj(note);
    const p = parts(note), noFront = blank(note.front), noBack = blank(note.back), d = obj(note.data);
    switch (note.type) {
      case 'cloze': return noFront ? 'Write the text first.' : !clozeNumbers(note.front).length ? 'Select the words to hide, then press Hide a part.' : null;
      case 'concept': return noFront ? 'Write the concept first.' : noBack ? 'Write what the concept means.' : null;
      case 'descriptor': return blank(p.concept) ? 'Write which concept this is about.' : noFront ? 'Write what is being described, such as boiling point.' : noBack ? 'Write the answer first.' : null;
      case 'list': return noFront ? 'Write the question first.' : !p.items.length ? 'Add at least one item to the list.' : null;
      case 'choice': return noFront ? 'Write the question first.' : p.options.length < 2 ? 'Write at least two answers.' : !p.options.some((o) => o.right) ? 'Mark at least one answer as right.' : null;
      case 'occlusion': {
        const n = (str(note.front).match(/<img\b/gi) || []).length;
        return !n ? 'Add a picture first.' : n > 1 ? 'Use only one picture on this card.' : !ords(note).length ? 'Draw a box over at least one part of the picture.' : null;
      }
      case 'table': {
        if (p.cols.length < 2) return 'Add at least one more column.';
        const filled = (c) => p.rows.some((r) => !blank(r.cells[c.i]));
        if (!p.cols.some((c) => c.i && filled(c))) return 'Fill in at least one cell.';
        if (p.rows.some((r) => blank(r.cells[0]) && r.cells.some((x) => !blank(x)))) return 'Give every row a name in the first column.';
        if (p.cols.some((c) => c.i && blank(c.name) && filled(c))) return 'Give every column a name.';
        return ords(note).length ? null : 'Choose at least one column to be asked about.';
      }
      default: return noFront ? 'Write something on the front first.' : noBack ? 'Write something on the back first.' : null;
    }
  }

  // The same number means different things in different types: 1 is "back to front", but also cloze 1 and box group 1.
  // A letter in the card's id says which, so changing the type never hands one card's progress to another:
  // -0 and -r1 front/back, -c1 cloze, -b1 picture boxes, -t1002 table cell. Older and imported cards have no letter:
  // they are front/back when the note has a card 0, or `side` was set as that card went away, and otherwise cloze.
  const kindOf = (note) => (note.type === 'cloze' ? 'c' : note.type === 'occlusion' ? 'b' : note.type === 'table' ? 't' : 'r');
  function idKind(card) {
    const id = String(card.id), m = id.startsWith(card.noteId + '-') ? /^([rcbt])\d+x*$/.exec(id.slice(String(card.noteId).length + 1)) : null;
    return m ? m[1] : card.ord === 0 || card.side ? 'r' : '';
  }
  function cardsForNote(note, existingCards, now, pos) {
    const order = ords(note), want = new Set(order), kind = kindOf(note);
    const mine = list(existingCards).filter((c) => c.noteId === note.id).sort((a, b) => b.reps - a.reps);
    const have = new Set(), put = [], del = [];
    const twoSided = mine.some((c) => c.ord === 0);
    const fits = (c) => (idKind(c) || (twoSided ? 'r' : 'c')) === kind;
    for (const c of mine) {
      if (!want.has(c.ord) || have.has(c.ord) || !fits(c)) { del.push(c.id); continue; }
      have.add(c.ord);
      const side = kind === 'r' && !want.has(0) && !idKind(c);
      if (c.deckId !== note.deckId || side) put.push(side ? { ...c, deckId: note.deckId, side: true } : { ...c, deckId: note.deckId });
    }
    const taken = new Set(mine.map((c) => c.id));
    if (pos == null && mine.length) pos = Math.min(...mine.map((c) => finite(c.pos, now)));
    for (const ord of order) {
      if (have.has(ord)) continue;
      const c = newCard(note.id, note.deckId, ord, now, pos);
      if (ord || kind !== 'r') c.id = note.id + '-' + kind + ord;
      while (taken.has(c.id)) c.id += 'x';
      taken.add(c.id);
      put.push(c);
    }
    return { put, del };
  }
  const isLeech = (card) => card.lapses >= LEECH;

  // ---------- scheduling ----------
  function parseSteps(v) {
    const parts = Array.isArray(v) ? v.map(String) : String(v).split(/[\s,]+/);
    const out = [];
    for (const p of parts) {
      const m = /^(\d+(?:\.\d+)?)(s|m|h|d)?$/i.exec(p.trim());
      if (!m) continue;
      const mins = +m[1] * { s: 1 / 60, m: 1, h: 60, d: 1440 }[(m[2] || 'm').toLowerCase()];
      if (mins > 0) out.push(Math.min(mins, 365 * 1440));
    }
    return out;
  }
  const algos = new Map();
  function algo(retention) {
    const r = Math.min(0.97, Math.max(0.7, Number(retention) || defaults.retention));
    if (!algos.has(r)) algos.set(r, FSRS.fsrs({ request_retention: r, enable_fuzz: true, enable_short_term: true }));
    return algos.get(r);
  }
  function memory(card) {
    if (card.state === 0) return { stability: 0, difficulty: 0 };
    let s = finite(card.stability, 0), d = finite(card.difficulty, 0);
    if (s <= 0 && card.state !== 2) return { stability: 0, difficulty: 0 };
    if (s <= 0) s = Math.max(1, finite(card.scheduledDays, 1));
    if (d < 1) d = d > 0 ? 1 : 5;
    return { stability: Math.min(36500, Math.max(0.001, s)), difficulty: Math.min(10, d) };
  }

  // The four possible results of answering a card now. preview() and answer() both read from this.
  function outcomes(card, settings, now) {
    const h = rollHour(settings), today = dayNum(now, h), f = algo(opt(settings, 'retention'));
    const elapsed = card.state !== 0 && card.lastReview ? Math.max(0, today - dayNum(card.lastReview, h)) : 0;
    const mem = memory(card);
    const steps = parseSteps(card.state >= 2 ? opt(settings, 'relearnSteps') : opt(settings, 'learnSteps'));
    const at = Math.max(0, Math.min(finite(card.steps, 0), steps.length - 1));
    f.seed = card.id + '_' + card.reps + '_' + (card.lastReview || 0); // not the time, so preview equals answer
    const st = {}, ivl = {}, wait = {}, step = {};
    for (let g = 1; g <= 4; g++) {
      st[g] = f.next_state(mem, elapsed, g);
      ivl[g] = f.next_interval(st[g].stability, elapsed);
    }
    if (steps.length) {
      wait[1] = steps[0]; step[1] = 0;
      if (card.state !== 2) {
        wait[2] = at > 0 ? steps[at] : steps.length > 1 ? (steps[0] + steps[1]) / 2 : Math.min(steps[0] * 1.5, steps[0] + 1440);
        step[2] = at;
        if (at + 1 < steps.length) { wait[3] = steps[at + 1]; step[3] = at + 1; }
      }
    }
    // keep the day intervals in order: again <= hard <= good < easy
    if (card.state === 2) { ivl[2] = Math.min(ivl[2], ivl[3]); ivl[3] = Math.max(ivl[3], ivl[2] + 1); }
    else ivl[3] = Math.max(ivl[3], wait[2] ? 1 : ivl[2]);
    ivl[1] = Math.min(ivl[1], ivl[2]);
    ivl[4] = Math.max(ivl[4], ivl[3] + 1);

    const out = {};
    for (let g = 1; g <= 4; g++) {
      const c = { ...card, stability: st[g].stability, difficulty: st[g].difficulty, reps: finite(card.reps, 0) + 1,
        lapses: finite(card.lapses, 0) + (card.state === 2 && g === 1 ? 1 : 0), lastReview: now, steps: 0, buriedUntil: 0 };
      let label;
      if (wait[g]) {
        c.state = card.state >= 2 ? 3 : 1;
        c.steps = step[g];
        const days = Math.round(wait[g] / 1440);
        if (wait[g] >= 1440) { c.scheduledDays = days; c.due = midDay(today + days, h); label = formatInterval(days * DAY); }
        else { c.scheduledDays = 0; c.due = now + Math.round(wait[g] * MIN); label = formatInterval(wait[g] * MIN); }
      } else {
        c.state = 2; c.scheduledDays = ivl[g]; c.due = midDay(today + ivl[g], h); label = formatInterval(ivl[g] * DAY);
      }
      out[g] = { label, card: c };
    }
    return out;
  }
  const midDay = (n, h) => dayMs(n, h) + DAY / 2;
  function formatInterval(ms) {
    const one = (x) => String(Math.round(x * 10) / 10);
    if (ms < MIN) return Math.max(1, Math.round(ms / 1000)) + 's';
    if (ms < 60 * MIN) return Math.round(ms / MIN) + 'm';
    if (ms < DAY) return one(ms / (60 * MIN)) + 'h';
    const d = Math.round(ms / DAY);
    if (d < 31) return d + 'd';
    if (d < 365) return one(d / 30.4375) + 'mo';
    return one(d / 365.25) + 'y';
  }
  const preview = (card, settings, now) => outcomes(card, settings, now);
  function answer(card, rating, settings, now, ms) {
    if (![1, 2, 3, 4].includes(rating)) throw new Error('Rating must be 1, 2, 3 or 4');
    const next = outcomes(card, settings, now)[rating].card;
    return { card: next, review: { id: 'r' + card.id + '-' + now, cardId: card.id, deckId: card.deckId, at: now, rating, state: card.state,
      ms: Math.round(Math.min(MAX_MS, Math.max(0, Number(ms) || 0))), scheduledDays: next.scheduledDays } };
  }

  // ---------- decks ----------
  const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
  // Map id -> id of the nearest parent deck which exists, or null
  function parents(decks) {
    const byName = new Map(), out = new Map();
    for (const d of decks) if (!byName.has(d.name)) byName.set(d.name, d.id);
    for (const d of decks) {
      let p = null, name = String(d.name), at;
      while (p == null && (at = name.lastIndexOf('::')) > 0) { name = name.slice(0, at); p = byName.get(name) || null; }
      out.set(d.id, p === d.id ? null : p);
    }
    return out;
  }
  function deckTree(decks) {
    decks = list(decks);
    const par = parents(decks), nodes = new Map(), roots = [];
    for (const d of decks) nodes.set(d.id, { ...d, deck: d, label: d.name, depth: 0, children: [] });
    for (const d of decks) {
      const n = nodes.get(d.id), p = nodes.get(par.get(d.id));
      if (p) { p.children.push(n); n.label = d.name.slice(p.name.length + 2); } else roots.push(n);
    }
    (function sort(level, depth) {
      level.sort((a, b) => collator.compare(a.label, b.label));
      for (const n of level) { n.depth = depth; sort(n.children, depth + 1); }
    })(roots, 0);
    return roots;
  }
  function childMap(decks, par) {
    const kids = new Map();
    for (const d of decks) { const p = par.get(d.id); if (p) (kids.get(p) || kids.set(p, []).get(p)).push(d.id); }
    return kids;
  }
  function deckAndChildren(decks, id) {
    decks = list(decks);
    const kids = childMap(decks, parents(decks)), out = [id];
    for (let i = 0; i < out.length; i++) out.push(...(kids.get(out[i]) || []));
    return out;
  }

  // ---------- queues ----------
  const SNAP = Symbol('snapshot');
  const cache = new WeakMap(); // state.cards -> last gathered queue

  function gather(state, now) {
    if (state[SNAP] && state[SNAP].usable(now)) return state[SNAP];
    const old = cache.get(state.cards);
    if (old && old.usable(now) && old.matches(state)) return old;
    const g = build(state, now);
    cache.set(state.cards, g);
    return g;
  }
  function build(state, now) {
    const { cards, reviews, settings } = state;
    const h = rollHour(settings), today = dayNum(now, h), start = dayMs(today, h), end = dayMs(today + 1, h);
    const bury = !(settings && settings.burySiblings === false);
    const seen = new Array(cards.size), due = new Float64Array(cards.size), until = new Float64Array(cards.size);
    const bits = new Uint8Array(cards.size), deckOf = new Array(cards.size);

    const doneNew = new Map(), doneRev = new Map(), answered = new Map(); // answered: note -> card id, or true when several
    const last = reviews[reviews.length - 1];
    for (let i = reviews.length - 1; i >= 0; i--) {
      const r = reviews[i];
      if (r.at < start || r.at >= end) continue;
      const c = cards.get(r.cardId), deck = c ? c.deckId : r.deckId;
      if (r.state === 0) doneNew.set(deck, (doneNew.get(deck) || 0) + 1);
      else if (r.state === 2) doneRev.set(deck, (doneRev.get(deck) || 0) + 1);
      if (c) { const a = answered.get(c.noteId); answered.set(c.noteId, a === undefined || a === c.id ? c.id : true); }
    }

    const learn = [], fresh = [], revs = [];
    let wake = end, i = 0;
    for (const c of cards.values()) {
      seen[i] = c; due[i] = c.due; until[i] = c.buriedUntil || 0; bits[i] = c.state | (c.suspended ? 4 : 0); deckOf[i] = c.deckId;
      i++;
      if (c.suspended) continue;
      if (c.buriedUntil > now) { if (c.buriedUntil < wake) wake = c.buriedUntil; continue; }
      if (c.state === 1 || c.state === 3) learn.push(c);
      else if (c.state === 0) fresh.push(c);
      else if (c.due < end) revs.push(c);
    }
    // one card per note per day: learning cards win, then reviews, then new cards
    let keepRev = revs, keepNew = fresh;
    if (bury) {
      // The cells of a table and the parts of a picture are separate facts, so each counts as a note of its own.
      const group = (c) => { const n = state.notes && state.notes.get && state.notes.get(c.noteId), t = n && n.type; return t === 'table' || t === 'occlusion' ? c.id : c.noteId; };
      const best = new Map(), busy = new Set();
      for (const c of learn) if (c.due < end) busy.add(group(c));
      const pick = (arr, before) => {
        best.clear();
        for (const c of arr) {
          const k = group(c), a = answered.get(k);
          if (busy.has(k) || (a !== undefined && a !== c.id)) continue;
          const b = best.get(k);
          if (!b || before(c, b)) best.set(k, c);
        }
        return [...best.values()];
      };
      keepRev = pick(revs, (a, b) => a.due < b.due || (a.due === b.due && a.ord < b.ord));
      for (const c of keepRev) busy.add(group(c));
      keepNew = pick(fresh, (a, b) => a.pos < b.pos || (a.pos === b.pos && a.ord < b.ord));
    }
    const tally = (arr) => { const m = new Map(); for (const c of arr) m.set(c.deckId, (m.get(c.deckId) || 0) + 1); return m; };
    const n = reviews.length, first = reviews[0];
    return {
      today, start, end, learn, fresh: keepNew, revs: keepRev, nNew: tally(keepNew), nRev: tally(keepRev), doneNew, doneRev,
      usable: (t) => t >= now && t < wake,
      // notices replaced, added, removed and edited-in-place cards
      matches(s) {
        if (s.reviews !== reviews || reviews.length !== n || reviews[0] !== first || reviews[n - 1] !== last) return false;
        if (s.cards.size !== seen.length || rollHour(s.settings) !== h || bury !== !(s.settings && s.settings.burySiblings === false)) return false;
        let k = 0;
        for (const c of s.cards.values()) {
          if (c !== seen[k] || c.due !== due[k] || (c.buriedUntil || 0) !== until[k] || (c.state | (c.suspended ? 4 : 0)) !== bits[k] || c.deckId !== deckOf[k]) return false;
          k++;
        }
        return true;
      },
    };
  }
  function index(state, now) {
    return { ...state, [SNAP]: gather(state, now == null ? Date.now() : now) };
  }

  // Daily limits. A deck's limit covers its subdecks, and every parent's limit applies as well.
  // A parent with no limit of its own uses the setting, but never blocks a higher limit set on one of its subdecks.
  function limits(state, g) {
    const decks = list(state.decks), par = parents(decks), kids = childMap(decks, par);
    const roots = decks.filter((d) => !par.get(d.id)).map((d) => d.id), order = roots.slice();
    for (let i = 0; i < order.length; i++) order.push(...(kids.get(order[i]) || []));
    const left = (key, done) => {
      const base = Math.max(0, finite(Number(opt(state.settings, key)), defaults[key])), own = new Map(), most = new Map(), total = new Map();
      for (const d of decks) own.set(d.id, d[key] == null || !Number.isFinite(+d[key]) ? null : Math.max(0, +d[key]));
      const out = new Map();
      for (let i = order.length - 1; i >= 0; i--) {
        const id = order[i];
        let t = done.get(id) || 0, m = own.get(id) == null ? -1 : own.get(id);
        for (const k of kids.get(id) || []) { t += total.get(k); m = Math.max(m, most.get(k)); }
        total.set(id, t); most.set(id, m);
        out.set(id, Math.max(0, (own.get(id) == null ? Math.max(base, m) : own.get(id)) - t));
      }
      return out;
    };
    return { par, kids, roots, order, left: { new: left('newPerDay', g.doneNew), review: left('revPerDay', g.doneRev) } };
  }
  // Cards available in each deck's subtree, counting only the decks in `sel` (all if null), before the caps of its parents
  function fill(L, kind, have, sel) {
    const sum = new Map();
    for (let i = L.order.length - 1; i >= 0; i--) {
      const id = L.order[i];
      let n = !sel || sel.has(id) ? have.get(id) || 0 : 0;
      for (const k of L.kids.get(id) || []) n += sum.get(k);
      sum.set(id, Math.min(n, L.left[kind].get(id)));
    }
    return sum;
  }
  const learnDue = (c, g, now) => c.due < g.end || c.due <= now + LEARN_AHEAD;
  function countFor(state, g, L, sel, now) {
    const total = (kind, have) => { const s = fill(L, kind, have, sel); let n = 0; for (const r of L.roots) n += s.get(r); return n; };
    let learn = 0;
    for (const c of g.learn) if (sel.has(c.deckId) && learnDue(c, g, now)) learn++;
    return { new: total('new', g.nNew), learn, review: total('review', g.nRev) };
  }
  const selection = (state, deckIds) => new Set(deckIds == null ? list(state.decks).map((d) => d.id) : typeof deckIds === 'string' ? [deckIds] : deckIds);
  function counts(state, deckIds, now) {
    const g = gather(state, now);
    return countFor(state, g, limits(state, g), selection(state, deckIds), now);
  }
  function countsAll(state, now) {
    const g = gather(state, now), L = limits(state, g), out = new Map();
    const learn = new Map(), n = fill(L, 'new', g.nNew, null), r = fill(L, 'review', g.nRev, null);
    for (const c of g.learn) if (learnDue(c, g, now)) learn.set(c.deckId, (learn.get(c.deckId) || 0) + 1);
    for (let i = L.order.length - 1; i >= 0; i--) { const id = L.order[i], p = L.par.get(id); if (p) learn.set(p, (learn.get(p) || 0) + (learn.get(id) || 0)); }
    for (const id of L.order) {
      let a = n.get(id), b = r.get(id);
      for (let p = L.par.get(id); p; p = L.par.get(p)) { a = Math.min(a, L.left.new.get(p)); b = Math.min(b, L.left.review.get(p)); }
      out.set(id, { new: a, learn: learn.get(id) || 0, review: b });
    }
    return out;
  }

  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); h ^= h >>> 15; return Math.imul(h, 2246822507) >>> 0; }

  function nextCard(state, deckIds, now, opts) {
    const lastId = opts && opts.lastCardId, g = gather(state, now), sel = selection(state, deckIds);
    const found = (card) => ({ card, waitUntil: null });
    let ready = null, soon = null, again = null, later = Infinity;
    for (const c of g.learn) {
      if (!sel.has(c.deckId) || !learnDue(c, g, now)) continue;
      const isReady = c.due <= now || (c.scheduledDays >= 1 && c.due < g.end);
      if (c.due < later) later = c.due;
      if (c.id === lastId) { if (isReady || c.due <= now + LEARN_AHEAD) again = c; }
      else if (isReady) { if (!ready || c.due < ready.due) ready = c; }
      else if (c.due <= now + LEARN_AHEAD && (!soon || c.due < soon.due)) soon = c;
    }
    if (ready) return found(ready);

    const L = limits(state, g), have = countFor(state, g, L, sel, now);
    const open = (kind) => {
      const ok = new Set();
      for (const id of L.order) { // parents come first
        const p = L.par.get(id);
        if (L.left[kind].get(id) > 0 && (!p || ok.has(p))) ok.add(id);
      }
      return ok;
    };
    const pick = (arr, kind, before) => {
      const ok = open(kind);
      let best = null, last = null;
      for (const c of arr) {
        if (!sel.has(c.deckId) || !ok.has(c.deckId)) continue;
        if (c.id === lastId) last = c;
        else if (!best || before(c, best)) best = c;
      }
      return best || last;
    };
    const pickNew = () => pick(g.fresh, 'new', (a, b) => a.pos < b.pos || (a.pos === b.pos && a.noteId === b.noteId && a.ord < b.ord));
    // oldest due day first, shuffled within the day (the same shuffle all day)
    const day = (c) => Math.floor((c.due - g.start) / DAY), rnd = (c) => hash(c.id + g.today);
    const pickRev = () => pick(g.revs, 'review', (a, b) => { const d = day(a) - day(b); return d < 0 || (d === 0 && rnd(a) < rnd(b)); });

    // spread new cards evenly through the reviews
    let dn = 0, dr = 0;
    for (const id of sel) { dn += g.doneNew.get(id) || 0; dr += g.doneRev.get(id) || 0; }
    let card = null;
    if (have.new && have.review) card = (dn + 0.5) / (dn + have.new) < (dr + 0.5) / (dr + have.review) ? pickNew() : pickRev();
    else if (have.review) card = pickRev();
    else if (have.new) card = pickNew();
    if (card) return found(card);
    if (soon) return found(soon);
    if (again) return found(again);
    return { card: null, waitUntil: later < Infinity ? later : null };
  }

  // ---------- stats ----------
  function stats(state, deckIds, now) {
    const h = rollHour(state.settings), today = dayNum(now, h), all = deckIds == null, sel = selection(state, deckIds);
    const { cards, reviews } = state;
    // start of each day back to the first review, so bucketing needs no Date per review
    let min = now;
    for (const r of reviews) if (r.at > 0 && r.at < min) min = r.at;
    const day0 = Math.min(dayNum(min, h), today - 364), size = today - day0 + 1, starts = new Float64Array(size + 1);
    for (let i = 0; i <= size; i++) starts[i] = dayMs(day0 + i, h);
    const bucket = (t) => { let i = Math.floor((t - starts[0]) / DAY); if (i < 0) return -1; if (i > size) return size; while (i > 0 && t < starts[i]) i--; while (i < size && t >= starts[i + 1]) i++; return i; };

    const perDay = new Uint32Array(size), t = { count: 0, ms: 0, again: 0 }, hours = [];
    for (let i = 0; i < 24; i++) hours.push({ hour: i, count: 0, correct: 0 });
    let kept = 0, total = 0;
    for (const r of reviews) {
      if (!(r.rating >= 1 && r.rating <= 4)) continue;
      if (!all) { const c = cards.get(r.cardId); if (!sel.has(c ? c.deckId : r.deckId)) continue; }
      const b = bucket(r.at);
      if (b < 0 || b >= size) continue;
      perDay[b]++;
      if (b === size - 1) { t.count++; t.ms += finite(r.ms, 0); if (r.rating === 1) t.again++; }
      if (b >= size - 30) {
        const hr = hours[new Date(r.at).getHours()];
        hr.count++; if (r.rating > 1) hr.correct++;
        if (r.state === 2) { total++; if (r.rating > 1) kept++; }
      }
    }
    let run = 0, best = 0, current = 0;
    for (let i = 0; i < size; i++) {
      if (perDay[i]) { run++; if (run > best) best = run; } else if (i < size - 1) run = 0;
      if (i === size - 1) current = run; // an empty today keeps yesterday's streak alive
    }
    const days = [];
    for (let i = size - 365; i < size; i++) days.push({ day: starts[i], count: perDay[i] });

    const states = { new: 0, learning: 0, young: 0, mature: 0, suspended: 0 }, forecast = [], ends = [];
    for (let i = 0; i < 30; i++) { forecast.push({ day: dayMs(today + i, h), count: 0 }); ends.push(dayMs(today + i + 1, h)); }
    for (const c of cards.values()) {
      if (!all && !sel.has(c.deckId)) continue;
      if (c.suspended) { states.suspended++; continue; }
      if (c.state === 0) { states.new++; continue; }
      if (c.state === 2) states[c.scheduledDays >= MATURE ? 'mature' : 'young']++; else states.learning++;
      const due = Math.max(c.due, finite(c.buriedUntil, 0));
      if (due < ends[29]) { let i = Math.max(0, Math.min(29, Math.floor((due - forecast[0].day) / DAY))); while (i > 0 && due < ends[i - 1]) i--; while (due >= ends[i]) i++; forecast[i].count++; }
    }
    return { today: t, streak: { current, best }, days, forecast, retention: { rate: total ? kept / total : null, total }, states, hours };
  }

  // ---------- search ----------
  // Every piece of HTML which a note shows. Leftovers from another type are not included.
  function words(n) {
    const out = n.type === 'list' || n.type === 'table' ? [n.front] : [n.front, n.back];
    if (!n.data) return out;
    const p = parts(n);
    if (n.type === 'descriptor') out.push(p.concept);
    else if (n.type === 'list') out.push(...p.items);
    else if (n.type === 'choice') out.push(...p.options.map((o) => o.html));
    else if (n.type === 'occlusion') for (const b of p.boxes) out.push(b.back, b.front);
    else if (n.type === 'table') { out.push(...p.cols.map((c) => c.name)); for (const r of p.rows) out.push(...r.cells); }
    out.push(p.hint);
    return out;
  }
  const texts = new WeakMap();
  function noteText(n) {
    let e = texts.get(n);
    if (!e || e.front !== n.front || e.back !== n.back || e.data !== n.data || e.type !== n.type || e.modified !== n.modified) {
      e = { front: n.front, back: n.back, data: n.data, type: n.type, modified: n.modified, text: words(n).map((x) => plain(x)).join('\n').toLowerCase() };
      texts.set(n, e);
    }
    return e.text;
  }
  function parseQuery(q) {
    const out = [], re = /(-?)(?:([a-z]+):)?(?:"([^"]*)(?:"|$)|([^\s"]+))/gi;
    let m;
    while ((m = re.exec(String(q || '')))) {
      let key = (m[2] || '').toLowerCase(), val = m[3] != null ? m[3] : m[4];
      if (key && !['deck', 'tag', 'is', 'flag'].includes(key)) { val = m[2] + ':' + val; key = ''; }
      if (val) out.push({ not: !!m[1], key, val: val.toLowerCase().replace(/\s+/g, ' ') });
    }
    return out;
  }
  function search(state, query) {
    const now = arguments[2] == null ? Date.now() : arguments[2]; // only is:due needs the time; a third argument fixes it for tests
    const terms = parseQuery(query);
    if (!terms.length) return [...state.notes.values()];
    const end = nextDayStart(now, state.settings);
    const wild = (v) => new RegExp('^' + v.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '(::.*)?$', 's');
    const noteTests = [], cardTests = [];
    for (const { not, key, val } of terms) {
      let f, onCard = true;
      if (key === 'deck') {
        const all = list(state.decks), re = wild(val);
        let hit = all.filter((d) => re.test(d.name.toLowerCase()));
        if (!hit.length) hit = all.filter((d) => d.name.toLowerCase().includes(val));
        const ids = new Set(hit.map((d) => d.id));
        f = (n, c) => ids.has(c ? c.deckId : n.deckId);
      } else if (key === 'tag') {
        const re = wild(val);
        onCard = false;
        f = val === 'none' ? (n) => !(n.tags && n.tags.length) : (n) => (n.tags || []).some((t) => re.test(String(t).toLowerCase()));
      } else if (key === 'flag') f = (n, c) => !!c && (c.flag || 0) === +val;
      else if (key === 'is') {
        f = {
          due: (n, c) => c && !c.suspended && !(c.buriedUntil > now) && c.state !== 0 && c.due < end,
          new: (n, c) => c && c.state === 0,
          learn: (n, c) => c && (c.state === 1 || c.state === 3),
          review: (n, c) => c && c.state === 2,
          suspended: (n, c) => c && c.suspended,
          buried: (n, c) => c && c.buriedUntil > now,
          leech: (n, c) => c && isLeech(c),
        }[val === 'learning' ? 'learn' : val] || (() => false);
      } else { onCard = false; f = (n) => noteText(n).includes(val) || (n.tags || []).some((t) => String(t).toLowerCase().includes(val)); }
      (onCard ? cardTests : noteTests).push(not ? (n, c) => !f(n, c) : (n, c) => !!f(n, c));
    }
    const pass = (tests, n, c) => { for (const t of tests) if (!t(n, c)) return false; return true; };
    if (!cardTests.length) return [...state.notes.values()].filter((n) => pass(noteTests, n));
    // a note matches when one of its cards matches every card term
    const ok = new Set(), withCards = new Set();
    for (const c of state.cards.values()) {
      withCards.add(c.noteId);
      if (ok.has(c.noteId)) continue;
      const n = state.notes.get(c.noteId);
      if (n && pass(cardTests, n, c)) ok.add(c.noteId);
    }
    return [...state.notes.values()].filter((n) => (ok.has(n.id) || (!withCards.has(n.id) && pass(cardTests, n, null))) && pass(noteTests, n));
  }

  const Engine = { defaults, SUBJECTS, newCard, cardsForNote, ords, problem, parts, cell, dayStart, nextDayStart, preview, answer, deckTree, deckAndChildren, index, counts, countsAll,
    nextCard, stats, search, isLeech, formatInterval, parseCloze, clozeNumbers, plain, decode };
  root.Engine = Engine;
  if (typeof module !== 'undefined' && module.exports) module.exports = Engine;
})(typeof globalThis !== 'undefined' ? globalThis : this);
