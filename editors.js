/* Editors: the parts for writing cards, used by app.js.
 * A draft (d) holds what is being typed. Every piece of text in it is a "field": {t: text, pics: ['<img src="x">'], h: true when t is HTML,
 * o/t0/p0: the saved HTML and what it looked like, so an untouched field is saved back exactly as it was}. Drafts are plain JSON.
 *   Editors.blank() -> empty draft parts      Editors.fromNote(note) -> draft parts      Editors.toNote(d) -> {type, front, back, dir?, data?}
 *   Editors.field(f, opts, ctx) -> text box with its photos       Editors.panel(d, ctx) -> the part that belongs to list, choice, table, picture, descriptor
 *   Editors.lightbox(element)   Editors.pickType(d.type, ctx, done)
 * ctx: {ch(): something changed, last: the field used last, jobs: Set of uploads, dialog, menu, concepts(): [text]}
 */
(() => {
'use strict';
const C = globalThis.Content, db = globalThis.store;

/* making elements */
function h(tag, props, ...kids) {
  const [t, ...cls] = tag.split('.'), e = document.createElement(t || 'div');
  if (cls.length) e.className = cls.join(' ');
  for (const k in props || {}) {
    const v = props[k];
    if (v == null) continue;
    if (k.startsWith('aria-') || k === 'role') e.setAttribute(k, v);
    else if (v === false) { if (k in e) e[k] = false; }
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style') for (const p in v) e.style.setProperty(p, v[p]);
    else if (k in e) e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat(9).filter(x => x != null && x !== false && x !== ''));
  return e;
}
const btn = (text, onclick, cls = '', props) => h('button' + (cls && '.' + cls), {type: 'button', onclick, ...props}, text);
const touch = () => matchMedia('(hover:none)').matches;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* text and HTML
 * What you type is plain text, except these few simple tags, which work as formatting.
 * Anything richer (from an imported deck) is edited as HTML and saved as it is. */
const SIMPLE = /<\/?(?:b|i|u|sub|sup)>|<img src="[^"<>]+">|<audio controls src="[^"<>]+"><\/audio>/g;
const tagsIn = t => t.match(SIMPLE) || [];
const textToHtml = t => { const g = tagsIn(t); return t.split(SIMPLE).map(C.toHtml).reduce((a, x, i) => a + x + (g[i] || ''), ''); };
function htmlToText(html) {
  const parts = html.split(SIMPLE), tags = tagsIn(html);
  if (parts.some(C.isRich)) return null;
  const text = parts.map(C.fromHtml);
  if (text.some(x => tagsIn(x).length)) return null;
  const out = text.map((x, i) => x + (tags[i] || '')).join('');
  return tagsIn(out).length === tags.length ? out : null;
}
const PIC = '(?:<img\\b[^<>]*>|<audio controls src="[^"<>]+"><\\/audio>)', PICS = new RegExp(PIC, 'g'), TAIL = new RegExp(`(?:\\s|<br\\s*/?>)*${PIC}(?:(?:\\s|<br\\s*/?>)*${PIC})*(?:\\s|<br\\s*/?>)*$`);
const srcOf = tag => { const m = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag); if (!m) return ''; const t = document.createElement('textarea'); t.innerHTML = m[1] ?? m[2] ?? m[3]; return t.value; };
const mediaSrc = name => /^data:image\//.test(name) ? name : globalThis.MEDIA_URL ? globalThis.MEDIA_URL(name) : 'media://m/' + encodeURIComponent(name);
const tagFor = (name, type = '') => { const s = name.replace(/&/g, '&amp;').replace(/"/g, '&quot;'); return type.startsWith('audio') ? `<audio controls src="${s}"></audio>` : `<img src="${s}">`; };
const F = (t = '') => ({t, pics: []});
function fromHtml(html) {
  html = String(html ?? '');
  // Photos at the end go into the strip below the box. Photos in the middle of the text stay where they are.
  const m = TAIL.exec(html), body = m ? html.slice(0, m.index) : html, pics = m ? m[0].match(PICS) : [], t = htmlToText(body), f = {t: t ?? body, pics, o: html};
  f.t0 = f.t; f.p0 = pics.join('');
  if (t == null) f.h = true;
  return f;
}
function toHtml(f) {
  if (!f) return '';
  if (f.o != null && f.t === f.t0 && f.pics.join('') === f.p0) return f.o;
  const body = f.h ? f.t : textToHtml(f.t);
  return (body.trim() || !f.pics.length ? body : '') + (body.trim() && f.pics.length ? '<br>' : '') + f.pics.join('');
}
const empty = f => !f || !f.t.trim() && !f.pics.length;

/* card types */
const TYPES = [
  ['basic', 'Basic', 'See the front, recall the back.', 'M4 6h16v12H4zM8 12h8'],
  ['reversed', 'Both ways', 'Two cards, one in each direction.', 'M4 9h14l-4-4M20 15H6l4 4'],
  ['cloze', 'Cloze', 'Fill in the hidden words.', 'M3 12h4M17 12h4M9 8h6v8H9z'],
  ['typed', 'Type it', 'You type it, the app checks it.', 'M4 6h16v12H4zM8 10v4M11 14h5'],
  ['occlusion', 'Picture', 'Cover parts of a photo.', 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M14 8h3'],
  ['choice', 'Multiple choice', 'Pick from a few answers.', 'M4 7l2 2 3-4M12 7h8M4 16h5v4H4zM12 18h8'],
  ['list', 'List', 'Recall several items.', 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01'],
  ['table', 'Table', 'Compare things side by side.', 'M4 5h16v14H4zM4 10h16M10 5v14'],
  ['concept', 'Concept', 'A term and what it means.', 'M12 4a6 6 0 0 1 3 11v3H9v-3a6 6 0 0 1 3-11zM10 21h4'],
  ['descriptor', 'Descriptor', 'One fact about a concept.', 'M4 5h7l9 9-6 6-9-9zM8 9h.01']];
const typeOf = k => TYPES.find(t => t[0] === k) || TYPES[0];
function icon(path) {
  const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'icon'); p.setAttribute('d', path); s.append(p); return s;
}
function pickType(now, ctx, done) {
  const dlg = ctx.dialog('Type of card', h('div.types', {role: 'group', 'aria-label': 'Type of card'}, TYPES.map(([k, t, x, p]) =>
    h('button', {type: 'button', 'data-k': k, 'aria-pressed': String(k === now), onclick() { dlg.close(); done(k); }}, icon(p), h('span', null, h('b', null, t), h('small', null, x))))),
  [btn('Cancel', () => dlg.close())], {mid: true});
  dlg.querySelector('[aria-pressed=true]').focus();
}
const DIRS = {
  basic: ['Front to back', 'Back to front', 'Both ways, two cards'],
  concept: ['Term to meaning', 'Meaning to term', 'Both ways, two cards'],
  descriptor: ['Ask for the value', 'Ask for the concept', 'Both ways, two cards']};
const dirsFor = type => DIRS[type === 'reversed' ? 'basic' : type];
const dirOf = d => d.type === 'reversed' ? 'both' : d.dir[d.type] || (d.type === 'concept' ? 'both' : 'forward');

/* drafts */
const row = (k, n) => ({k, cells: Array.from({length: n}, () => F())});
const parts = {
  list: () => ({items: [F(), F(), F()], ordered: false, reveal: 'one'}),
  choice: () => ({options: [0, 1, 2, 3].map(i => ({f: F(), right: i === 0}))}),
  table: () => ({cols: [{k: 0, f: F(), dir: 'none'}, {k: 1, f: F(), dir: 'forward'}, {k: 2, f: F(), dir: 'forward'}], rows: [row(1, 3), row(2, 3), row(3, 3)], nc: 3, nr: 4}),
  occlusion: () => ({boxes: [], hideAll: false, ng: 1, nb: 1}),
  descriptor: () => ({concept: F()})};
const blank = () => ({type: 'basic', dir: {}, front: F(), back: F(), hint: F(), ...Object.fromEntries(Object.keys(parts).map(k => [k, parts[k]()]))});
// What goes after a card was added: the deck, type, tags, concept and column names stay for the next one.
function cleared(d) {
  const b = blank(), cols = d.table.cols;
  b.table = {...b.table, cols, rows: [1, 2, 3].map(k => row(k, cols.length)), nc: d.table.nc};
  b.list.ordered = d.list.ordered; b.list.reveal = d.list.reveal; b.occlusion.hideAll = d.occlusion.hideAll;
  Object.assign(d, {front: b.front, back: b.back, hint: b.hint, list: b.list, choice: b.choice, table: b.table, occlusion: b.occlusion});
}
function fromNote(n) {
  const d = blank(), x = n.data || {}, max = (l, f) => Math.max(0, ...l.map(f));
  d.type = n.type; d.front = fromHtml(n.front); d.back = fromHtml(n.back); d.hint = fromHtml(x.hint);
  if (n.dir) d.dir[n.type] = n.dir;
  if (n.type === 'list') d.list = {items: (x.items || []).map(fromHtml), ordered: !!x.ordered, reveal: x.reveal === 'one' ? 'one' : 'all'};
  if (n.type === 'choice') d.choice = {options: (x.options || []).map(o => ({f: fromHtml(o.html), right: !!o.right}))};
  if (n.type === 'descriptor') d.descriptor = {concept: fromHtml(x.concept)};
  if (n.type === 'table') { const cols = (x.cols || []).map(c => ({k: c.k, f: fromHtml(c.name), dir: c.dir || 'forward'})), rows = (x.rows || []).map(r => ({k: r.k, cells: cols.map((c, i) => fromHtml(r.cells?.[i]))})); d.table = {cols, rows, nc: Math.max(x.nextCol || 0, max(cols, c => c.k) + 1), nr: Math.max(x.nextRow || 0, max(rows, r => r.k) + 1)}; }
  if (n.type === 'occlusion') {
    // The picture may stand anywhere in the words, so take the first one out wherever it is.
    const m = String(n.front ?? '').match(PICS)?.find(t => /^<img/.test(t));
    if (m) { d.front = fromHtml(n.front.replace(m, '').replace(/^(?:\s|<br\s*\/?>)+|(?:\s|<br\s*\/?>)+$/g, '')); d.front.pics = [m, ...d.front.pics]; delete d.front.o; }
    const bs = x.boxes || [];
    d.occlusion = {boxes: bs.map(b => ({...b, front: fromHtml(b.front), back: fromHtml(b.back)})), hideAll: !!x.hideAll, ng: Math.max(x.nextGroup || 0, max(bs, b => b.group) + 1), nb: max(bs, b => +String(b.id).replace(/\D/g, '') || 0) + 1};
  }
  return d;
}
function toNote(d) {
  const t = d.type, out = {type: t, front: toHtml(d.front), back: toHtml(d.back)}, data = {};
  if (dirsFor(t) && t !== 'reversed') { const v = dirOf(d); if (v !== 'forward' || t === 'concept') out.dir = v; }
  if (t === 'list') Object.assign(data, {items: d.list.items.filter(f => !empty(f)).map(toHtml), ordered: d.list.ordered, reveal: d.list.reveal});
  if (t === 'choice') data.options = d.choice.options.filter(o => !empty(o.f)).map(o => ({html: toHtml(o.f), right: o.right}));
  if (t === 'descriptor') data.concept = toHtml(d.descriptor.concept);
  if (t === 'table') { const T = d.table; Object.assign(data, {cols: T.cols.map(c => ({k: c.k, name: toHtml(c.f), dir: c.dir})), rows: T.rows.filter(r => r.cells.some(c => !empty(c))).map(r => ({k: r.k, cells: r.cells.map(toHtml)})), nextCol: T.nc, nextRow: T.nr}); }
  if (t === 'occlusion') {
    const O = d.occlusion, pic = d.front.pics.find(p => /^<img/.test(p)) || '';
    out.front = toHtml({t: d.front.t, h: d.front.h, pics: pic ? [pic] : []});
    Object.assign(data, {boxes: O.boxes.map(b => ({id: b.id, x: b.x, y: b.y, w: b.w, h: b.h, shape: b.shape, group: b.group, front: toHtml(b.front), back: toHtml(b.back)})), hideAll: O.hideAll, nextGroup: O.ng});
  }
  if (!empty(d.hint)) data.hint = toHtml(d.hint);
  if (Object.keys(data).length) out.data = data;
  return out;
}

/* a text box with its photos */
const shown = new WeakMap;
const AUTOSIZE = CSS.supports('field-sizing', 'content');
const grow = ta => { if (!AUTOSIZE && ta.classList.contains('grow1')) { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 2 + 'px'; } };
const say = e => { const m = String(e?.message || e || '').replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^(\w*Error):\s*/, '').trim(); return m && (/[.!?]$/.test(m) ? m : m + '.'); };
function field(f, o, ctx) {
  const ta = h('textarea' + (o.rows === 1 ? '.grow1' : ''), {id: o.id, value: f.t, rows: o.rows || 4, spellcheck: true, placeholder: o.placeholder || '', 'aria-label': o.label ? null : o.aria, enterKeyHint: o.enter || null,
    oninput() { f.t = ta.value; grow(ta); inText(); ctx.ch(); }, onfocus() { ctx.last = api; }, onkeydown: o.onkey, onpaste: e => { if (!files(e, e.clipboardData)) o.onpaste?.(e); },
    ondragover(e) { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); ta.classList.add('over'); } }, ondragleave() { ta.classList.remove('over'); }, ondrop(e) { ta.classList.remove('over'); files(e, e.dataTransfer); }});
  const strip = h('ul.thumbs', {'aria-label': 'Photos'}), wrong = h('p.err', {role: 'alert', hidden: true}), going = new Set;
  function files(e, data) {
    const list = [...data.files].filter(x => /^(image|audio)\//.test(x.type));
    if (!list.length || e.type === 'paste' && data.types.includes('text/plain') && data.getData('text/plain')) return false;
    e.preventDefault(); e.stopPropagation(); const over = document.getElementById('drop'); if (over) over.hidden = true;
    (o.onfiles || add)(list); return true;
  }
  const texted = () => (f.h ? f.t.match(PICS) || [] : tagsIn(f.t).filter(t => /^<(?:img|audio)/.test(t)));
  let lastTexted = '';
  const inText = () => { const now = texted().join(''); if (now !== lastTexted) refresh(); };
  const thumb = (tag, remove) => {
    const name = srcOf(tag), audio = /^<audio/.test(tag), url = mediaSrc(name), img = !audio && url && h('img', {src: url, alt: 'Photo'});
    return h('li' + (audio ? '.sound' : ''), null, audio ? h('span', null, 'Sound') : h('button.look', {type: 'button', 'aria-label': 'See the photo full screen', onclick: () => url && lightbox(h('img', {src: url, alt: ''}))}, img || h('span', null, 'Not available')),
      btn('', remove, 'x', {'aria-label': audio ? 'Remove sound' : 'Remove photo', title: 'Remove'}));
  };
  function refresh() {
    const t = texted(); lastTexted = t.join('');
    strip.replaceChildren(...t.map(tag => thumb(tag, () => { f.t = ta.value = ta.value.replace(tag, ''); refresh(); ctx.ch(); })), ...(o.hidePics ? [] : f.pics.map((tag, i) => thumb(tag, () => { f.pics.splice(i, 1); refresh(); ctx.ch(); ctx.photo?.(); }))), ...[...going].map(g => g.el));
    strip.hidden = !strip.children.length;
  }
  function add(list) {
    wrong.hidden = true;
    for (const file of list) {
      const g = {}, url = /^image\//.test(file.type) ? URL.createObjectURL(file) : '';
      const drop = () => { going.delete(g); if (url) setTimeout(() => URL.revokeObjectURL(url), 1000); };
      const run = () => {
        g.el.className = 'busy'; g.el.querySelector('.again')?.remove(); wrong.hidden = true;
        const job = (async () => {
          const ext = (file.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg').replace(/\+.*/, ''), nm = file.name && file.name !== 'image.png' ? file.name : `picture-${Date.now()}.${ext}`;
          const name = await db.addMedia(/\.\w+$/.test(nm) ? nm : nm + '.' + ext, await file.arrayBuffer());
          f.pics.push(tagFor(name, file.type)); drop(); (shown.get(f) || api).refresh(); ctx.ch(); ctx.photo?.();
        })().catch(e => {
          console.warn(e); g.el.className = 'bad'; g.el.append(btn('Try again', run, 'again'));
          wrong.textContent = 'The photo was not added. ' + (say(e) || 'Try again.'); wrong.hidden = false; wrong.scrollIntoView({block: 'center'});
        }).finally(() => ctx.jobs.delete(job));
        ctx.jobs.add(job);
      };
      g.el = h('li', null, url ? h('img', {src: url, alt: ''}) : h('span', null, 'Sound'), h('div.spin', {role: 'progressbar', 'aria-label': 'Adding the photo'}, h('i')), btn('', () => { drop(); wrong.hidden = true; refresh(); }, 'x', {'aria-label': 'Do not add this photo'}));
      going.add(g); run();
    }
    refresh();
  }
  const pick = h('input', {type: 'file', accept: 'image/*', multiple: true, hidden: true, id: o.id && o.id + 'pic', onchange() { const l = [...pick.files]; pick.value = ''; if (l.length) add(l); }});
  const lab = o.label ? h('label', {htmlFor: o.id}, o.label) : null;
  const el = h('div.field', null, lab && h('div.labrow', null, lab, o.photo ? btn([icon('M4 7h4l2-2h4l2 2h4v12H4zM12 10a3 3 0 1 1 0 6 3 3 0 0 1 0-6'), 'Add photo'], () => pick.click(), 'addphoto', {'aria-label': 'Add photo, ' + o.label}) : null), ta, strip, wrong, pick);
  const api = {el, ta, lab, f, add, pick: () => pick.click(), refresh, focus: () => ta.focus()};
  shown.set(f, api); refresh(); requestAnimationFrame(() => grow(ta));
  return api;
}

/* full screen picture with zoom. One finger or the mouse moves it, two fingers or the wheel zoom. */
function zoomer(view, stage, base, max = 5) {
  let z = 1;
  const size = () => { stage.style.width = Math.max(1, base()) * z + 'px'; };
  const at = (nz, cx, cy) => {
    const r = stage.getBoundingClientRect(), v = view.getBoundingClientRect();
    cx ??= v.left + v.width / 2; cy ??= v.top + v.height / 2;
    const fx = (cx - r.left) / r.width, fy = (cy - r.top) / r.height;
    z = clamp(nz, 1, max); size();
    const q = stage.getBoundingClientRect(); view.scrollLeft += q.left + fx * q.width - cx; view.scrollTop += q.top + fy * q.height - cy;
  };
  view.addEventListener('wheel', e => { if (!e.ctrlKey && !view.classList.contains('full')) return; e.preventDefault(); at(z * Math.exp(-e.deltaY * (e.deltaMode ? .05 : .0025)), e.clientX, e.clientY); }, {passive: false});
  const ptr = new Map; let pin = null;
  const two = () => { const [a, b] = [...ptr.values()]; return {d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2}; };
  return {
    size, at, get z() { return z; }, by: f => at(z * f),
    // Feed every pointer event through these. They answer true while two fingers are down.
    down(e) { ptr.set(e.pointerId, {x: e.clientX, y: e.clientY}); if (ptr.size === 2) pin = {...two(), z}; return ptr.size > 1; },
    move(e) {
      const p = ptr.get(e.pointerId); if (!p) return false; p.x = e.clientX; p.y = e.clientY;
      if (ptr.size < 2) return false;
      const n = two(); view.scrollLeft -= n.x - pin.x; view.scrollTop -= n.y - pin.y; at(pin.z * n.d / pin.d, n.x, n.y); pin = {...pin, x: n.x, y: n.y};
      return true;
    },
    up(e) { ptr.delete(e.pointerId); if (ptr.size === 2) pin = {...two(), z}; return ptr.size > 0; }
  };
}
function lightbox(node) {
  const img = node.nodeName === 'IMG' ? node : node.querySelector('img'), stage = h('div.stage', null, node), view = h('div.view.full', null, stage), back = document.activeElement;
  const ratio = () => (img.naturalWidth || 4) / (img.naturalHeight || 3), zm = zoomer(view, stage, () => Math.min(view.clientWidth, view.clientHeight * ratio()), 8);
  const d = h('dialog.light', {'aria-label': 'Picture, full screen'}, view, h('div.lightbar', null, btn('−', () => zm.by(1 / 1.5), '', {'aria-label': 'Zoom out'}), btn('+', () => zm.by(1.5), '', {'aria-label': 'Zoom in'}), btn('Close', () => d.close(), 'main')));
  view.addEventListener('touchstart', e => e.preventDefault(), {passive: false});
  let from = null, moved = 0, tapped = 0;
  view.addEventListener('pointerdown', e => { try { view.setPointerCapture(e.pointerId); } catch {} from = zm.down(e) ? null : {x: e.clientX, y: e.clientY}; moved = from ? 0 : 99; });
  view.addEventListener('pointermove', e => { if (zm.move(e) || !from) return; view.scrollLeft -= e.clientX - from.x; view.scrollTop -= e.clientY - from.y; moved += Math.abs(e.clientX - from.x) + Math.abs(e.clientY - from.y); from = {x: e.clientX, y: e.clientY}; });
  const end = e => { zm.up(e); from = null; if (e.type === 'pointerup' && moved < 10) { if (e.timeStamp - tapped < 350) { zm.at(zm.z > 1.2 ? 1 : 2.5, e.clientX, e.clientY); tapped = 0; } else tapped = e.timeStamp; } };
  view.addEventListener('pointerup', end); view.addEventListener('pointercancel', end);
  d.addEventListener('keydown', e => { if (e.key === '+' || e.key === '=') zm.by(1.5); else if (e.key === '-') zm.by(1 / 1.5); else if (e.key !== 'Escape' && e.key !== 'Tab' && e.key !== 'Enter' && e.key !== ' ') return; e.stopPropagation(); });
  const ro = new ResizeObserver(() => zm.size());
  d.addEventListener('close', () => { ro.disconnect(); d.remove(); if (back?.isConnected) back.focus({preventScroll: true}); });
  document.body.append(d); d.showModal(); ro.observe(view); img.complete ? zm.size() : img.addEventListener('load', () => zm.size());
  d.querySelector('.lightbar .main').focus();
  return d;
}

/* small shared pieces */
const seg = (opts, get, set, label) => { const s = h('div.seg', {role: 'group', 'aria-label': label}, opts.map(([v, t]) => btn(t, () => { set(v); paint(); }, '', {'data-v': String(v)}))), paint = () => s.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === String(get())))); paint(); s.paint = paint; return s; };
const BULLET = /^\s*(?:[-*\u2022\u2013\u25cf\u25aa]|\(?\d{1,3}[.)]|\(?[a-zA-Z][.)])\s+/;
function lines(text) {
  const l = text.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  return l.length > 1 && l.every(x => BULLET.test(x)) ? l.map(x => x.replace(BULLET, '')) : l;
}
// Rows and cells copied from a spreadsheet: tabs between cells, quotes around cells with line breaks.
function cells(text) {
  const out = [[]]; let c = '', q = false;
  text = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  for (let i = 0; i < text.length; i++) {
    const x = text[i];
    if (q) { if (x === '"') { if (text[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += x; }
    else if (x === '"' && !c) q = true;
    else if (x === '\t' || x === '\n') { out[out.length - 1].push(c.trim()); c = ''; if (x === '\n') out.push([]); }
    else c += x;
  }
  out[out.length - 1].push(c.trim());
  return out;
}
const rowMenu = (ctx, name, i, n, move, del, words = ['Move up', 'Move down', 'Remove']) => btn('', e => ctx.menu(e.currentTarget, [i > 0 && [words[0], () => move(-1)], i < n - 1 && [words[1], () => move(1)], [words[2], del]].filter(Boolean)), 'more', {'aria-label': 'More for ' + name, 'aria-haspopup': 'menu'});

/* list */
function listPanel(d, ctx) {
  const L = d.list, box = h('ol.items'), fs = [];
  const put = (i, vals, focus) => { L.items.splice(i, 0, ...vals.map(F)); draw(focus); ctx.ch(); };
  const swap = (i, j) => { [L.items[i], L.items[j]] = [L.items[j], L.items[i]]; draw(); ctx.ch(); };
  function draw(focus) {
    fs.length = 0;
    box.replaceChildren(...L.items.map((f, i) => {
      const x = field(f, {rows: 1, aria: `Item ${i + 1}`, placeholder: i ? '' : 'First item', enter: 'next',
        onkey(e) {
          if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.isComposing) { e.preventDefault(); if (L.items[i + 1] && empty(L.items[i + 1])) fs[i + 1].focus(); else put(i + 1, [''], i + 1); }
          else if (e.key === 'Backspace' && empty(f) && L.items.length > 1) { e.preventDefault(); L.items.splice(i, 1); draw(Math.max(0, i - 1)); ctx.ch(); }
        },
        onpaste(e) { const l = lines(e.clipboardData.getData('text/plain')); if (l.length < 2) return; e.preventDefault(); const keep = f.t.trim() ? 1 : 0; if (!keep) L.items.splice(i, 1); put(i + keep, l, i + keep + l.length - 1); }}, ctx);
      fs.push(x);
      return h('li', null, h('span.no', {'aria-hidden': 'true'}, L.ordered ? i + 1 : ''), x.el, h('span.mv', null,
        btn('', () => { swap(i, i - 1); box.children[i - 1].querySelector('.up').focus(); }, 'up', {disabled: !i, 'aria-label': `Move item ${i + 1} up`}), btn('', () => { swap(i, i + 1); box.children[i + 1].querySelector('.down').focus(); }, 'down', {disabled: i === L.items.length - 1, 'aria-label': `Move item ${i + 1} down`}),
        btn('', () => { L.items.splice(i, 1); if (!L.items.length) L.items.push(F()); draw(); ctx.ch(); }, 'x', {'aria-label': `Remove item ${i + 1}`})));
    }));
    if (focus != null) fs[focus]?.focus();
  }
  draw();
  return h('div.field.part', {id: 'plist'}, h('span', null, 'Items'), box,
    h('div.row', null, btn('Add item', () => put(L.items.length, [''], L.items.length)), h('span.dim.grow', null, 'Paste a list and each line becomes an item.')),
    h('div.opts', null, h('label.check', null, h('input', {type: 'checkbox', checked: L.ordered, id: 'lord', onchange(e) { L.ordered = e.target.checked; draw(); ctx.ch(); }}), 'The order matters, so number them'),
      h('div.field', null, h('span', null, 'When studying'), seg([['one', 'One at a time'], ['all', 'All at once']], () => L.reveal, v => { L.reveal = v; ctx.ch(); }, 'When studying'))));
}

/* multiple choice */
function choicePanel(d, ctx) {
  const O = d.choice, box = h('ul.items'), fs = [];
  const put = (i, vals, focus) => { O.options.splice(i, 0, ...vals.map(t => ({f: F(t), right: false}))); draw(focus); ctx.ch(); };
  function draw(focus) {
    fs.length = 0;
    box.replaceChildren(...O.options.map((o, i) => {
      const x = field(o.f, {rows: 1, aria: `Option ${i + 1}`, placeholder: `Option ${i + 1}`, enter: 'next',
        onkey(e) { if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.isComposing) { e.preventDefault(); if (O.options[i + 1]) fs[i + 1].focus(); else put(i + 1, [''], i + 1); } },
        onpaste(e) { const l = lines(e.clipboardData.getData('text/plain')); if (l.length < 2) return; e.preventDefault(); l.forEach((t, k) => { if (!O.options[i + k]) O.options.push({f: F(), right: false}); O.options[i + k].f = F(t); }); draw(i + l.length - 1); ctx.ch(); }}, ctx);
      fs.push(x);
      const mark = btn(o.right ? 'Right' : 'Wrong', () => { o.right = !o.right; draw(); box.children[i].querySelector('.mark').focus({preventScroll: true}); ctx.ch(); }, 'mark', {'aria-pressed': String(o.right), 'aria-label': `Option ${i + 1} is ${o.right ? 'a right' : 'a wrong'} answer`});
      return h('li' + (o.right ? '.right' : ''), null, mark, x.el, btn('', () => { O.options.splice(i, 1); if (!O.options.length) O.options.push({f: F(), right: true}); draw(); ctx.ch(); }, 'x', {'aria-label': `Remove option ${i + 1}`}));
    }));
    if (focus != null) fs[focus]?.focus();
  }
  draw();
  return h('div.field.part', {id: 'pchoice'}, h('span', null, 'Options'), h('p.dim', null, 'Tap Wrong or Right to change it. More than one can be right. The order is mixed each time.'), box, h('div.row', null, btn('Add option', () => put(O.options.length, [''], O.options.length))));
}

/* table */
const TDIR = [['forward', 'Ask for the cell'], ['back', 'Ask for the row'], ['both', 'Ask both ways'], ['none', 'No cards']];
function tablePanel(d, ctx) {
  const T = d.table, box = h('div.tscroll', {tabIndex: -1}), at = [];
  const ch = () => ctx.ch();
  const addCol = () => { T.cols.push({k: T.nc++, f: F(), dir: 'forward'}); T.rows.forEach(r => r.cells.push(F())); }, addRow = () => T.rows.push(row(T.nr++, T.cols.length));
  const paste = (r, c) => e => {
    const text = e.clipboardData.getData('text/plain'); if (!/[\t\n]/.test(text.trim())) return;
    const g = cells(text); if (g.length < 2 && g[0].length < 2) return;
    e.preventDefault();
    g.forEach((line, i) => line.forEach((t, j) => {
      const R = r + i, K = c + j;
      while (T.cols.length <= K && T.cols.length < 40) addCol(); while (T.rows.length <= R && T.rows.length < 200) addRow();
      const f = R < 0 ? T.cols[K]?.f : T.rows[R]?.cells[K]; if (f) { Object.assign(f, F(t)); delete f.h; delete f.o; }
    }));
    draw([r, c]); ch();
  };
  const key = (r, c) => e => { if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.isComposing) { e.preventDefault(); if (r + 1 >= T.rows.length) { addRow(); draw([r + 1, c]); ch(); } else at[r + 2][c].focus(); } };
  function draw(focus) {
    at.length = 0; at.push([]);
    const swapC = (i, s) => { const w = a => { [a[i], a[i + s]] = [a[i + s], a[i]]; }; w(T.cols); T.rows.forEach(r => w(r.cells)); draw(); ch(); };
    const head = h('tr', null, T.cols.map((c, i) => {
      const x = field(c.f, {rows: 1, aria: i ? `Name of column ${i}` : 'What the rows are', placeholder: i ? `Column ${i}` : 'Name', enter: 'next', onkey: key(-1, i), onpaste: paste(-1, i)}, ctx); at[0].push(x);
      if (!i) return h('th', null, x.el);
      const sel = h('select', {'aria-label': `Cards from column ${i}`, onchange() { c.dir = sel.value; ch(); }}, TDIR.map(([v, t]) => h('option', {value: v}, t))); sel.value = c.dir;
      return h('th', null, h('div.cellrow', null, x.el, btn('', e => ctx.menu(e.currentTarget, [i > 1 && ['Move left', () => swapC(i, -1)], i < T.cols.length - 1 && ['Move right', () => swapC(i, 1)], T.cols.length > 2 && ['Remove column', () => { T.cols.splice(i, 1); T.rows.forEach(r => r.cells.splice(i, 1)); draw(); ch(); }]].filter(Boolean)), 'more', {'aria-label': `More for column ${i}`, 'aria-haspopup': 'menu', disabled: T.cols.length < 3})), sel);
    }));
    const body = T.rows.map((r, i) => { at.push([]); return h('tr', null, r.cells.map((f, c) => {
      const x = field(f, {rows: 1, aria: c ? `Row ${i + 1}, column ${c}` : `Name of row ${i + 1}`, placeholder: c ? '' : `Row ${i + 1}`, enter: 'next', onkey: key(i, c), onpaste: paste(i, c)}, ctx); at[i + 1].push(x);
      return h(c ? 'td' : 'th', null, c ? x.el : h('div.cellrow', null, rowMenu(ctx, `row ${i + 1}`, i, T.rows.length, s => { [T.rows[i], T.rows[i + s]] = [T.rows[i + s], T.rows[i]]; draw(); ch(); }, () => { T.rows.splice(i, 1); if (!T.rows.length) addRow(); draw(); ch(); }, ['Move up', 'Move down', 'Remove row']), x.el));
    })); });
    const x = box.scrollLeft; box.replaceChildren(h('table.grid', null, h('thead', null, head), h('tbody', null, body))); box.scrollLeft = x;
    if (focus) at[focus[0] + 1]?.[focus[1]]?.focus();
  }
  draw();
  return h('div.field.part', {id: 'ptable'}, h('span', null, 'Table'), h('p.dim', null, 'Things to learn go down the side, their features along the top. You can paste cells from a spreadsheet.'), box,
    h('div.row', null, btn('Add row', () => { addRow(); draw([T.rows.length - 1, 0]); ch(); }), btn('Add column', () => { addCol(); draw([-1, T.cols.length - 1]); ch(); box.scrollLeft = 1e5; })));
}

/* descriptor: which concept is it about */
function descriptorPanel(d, ctx) {
  const f = d.descriptor.concept, sug = h('div.tags', {'aria-label': 'Concepts you have'}), all = ctx.concepts?.() || [];
  const x = field(f, {id: 'econcept', rows: 1, label: 'Concept', placeholder: 'For example, Ethanol'}, {...ctx, get last() { return ctx.last; }, set last(v) { ctx.last = v; }, ch() { hint(); ctx.ch(); }});
  function hint() {
    const q = f.t.trim().toLowerCase(), hit = all.filter(a => a.toLowerCase() !== q && (!q || a.toLowerCase().includes(q))).sort((a, b) => b.toLowerCase().startsWith(q) - a.toLowerCase().startsWith(q)).slice(0, 6);
    if (all.some(a => a.toLowerCase() === q)) hit.length = 0;
    sug.replaceChildren(...hit.map(a => btn(a.length > 40 ? a.slice(0, 38) + '...' : a, () => { x.ta.value = f.t = a; hint(); ctx.ch(); })));
    sug.hidden = !hit.length;
  }
  hint();
  x.el.append(sug); x.el.id = 'pconcept';
  return x.el;
}

/* picture: draw boxes on a photo */
const HANDLES = ['nw', 'ne', 'sw', 'se'];
function occlusionPanel(d, ctx) {
  const O = d.occlusion, sel = new Set, undo = [], root = h('div.field.part.opanel', {id: 'pocc'});
  let shape = 'rect', several = false, stage, view, zm, img, bar, info, acts, act = null, ro, url = null;
  const pic = () => d.front.pics.find(p => /^<img/.test(p)), chosen = () => O.boxes.filter(b => sel.has(b.id));
  const keep = () => { undo.push(JSON.stringify(O.boxes)); if (undo.length > 60) undo.shift(); };
  const groups = () => [...new Set(O.boxes.map(b => b.group))].sort((a, b) => a - b);
  // The picture is the first photo of the front, so it stays when you change the type.
  const up = field({t: '', pics: d.front.pics}, {id: 'eocc'}, {...ctx, photo: null, ch() {}}), hold = up.f;
  async function take(files, instead) {
    if (!files.length) return;
    const before = d.front.pics.length; up.add(files.slice(0, 1)); draw();
    await Promise.all([...ctx.jobs]);
    if (d.front.pics.length > before) { const now = d.front.pics.splice(before); d.front.pics.splice(0, instead ? 1 : 0, ...now); }
    draw(); ctx.ch();
  }
  const input = h('input', {type: 'file', accept: 'image/*', hidden: true, id: 'opic', onchange() { const l = [...input.files], was = !!pic(); input.value = ''; take(l, was); }});
  function draw() {
    const tag = pic(), bad = up.el.querySelector('.err:not([hidden])'); ro?.disconnect();
    if (!tag) {
      url = null;
      const zone = h('div.zone', {ondragover(e) { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); zone.classList.add('over'); } }, ondragleave() { zone.classList.remove('over'); }, ondrop(e) { const l = [...e.dataTransfer.files].filter(x => /^image\//.test(x.type)); if (!l.length) return; e.preventDefault(); e.stopPropagation(); const o = document.getElementById('drop'); if (o) o.hidden = true; take(l); }},
        ctx.jobs.size ? [h('p', null, 'Adding the photo'), h('div.spin', null, h('i'))] : [btn('Choose or take a photo', () => input.click(), 'main.big', {id: 'opick'}), h('p', null, 'Then draw boxes over the parts you want to recall.')]);
      return root.replaceChildren(h('span', null, 'Picture'), zone, ...(bad ? [bad] : []), input);
    }
    img = h('img', {src: url = mediaSrc(srcOf(tag)), alt: 'Your picture', draggable: false});
    stage = h('div.stage', null, img, h('div.boxes')); view = h('div.view', {tabIndex: 0, role: 'group', 'aria-label': 'Picture with boxes. Drag to draw a box. Arrow keys move the chosen box, Delete removes it.'}, stage);
    zm = zoomer(view, stage, () => Math.min(view.clientWidth, Math.max(220, innerHeight * .56) * ((img.naturalWidth || 4) / (img.naturalHeight || 3))));
    bar = h('div.tools.obar', {role: 'toolbar', 'aria-label': 'Boxes'}); info = h('div.oinfo'); acts = h('div.tools.oacts');
    img.addEventListener('load', () => zm.size()); ro = new ResizeObserver(() => zm.size()); ro.observe(view);
    wire();
    root.replaceChildren(h('div.labrow', null, h('span', null, 'Picture'), btn('Change photo', () => input.click(), 'addphoto')), ...(bad ? [bad] : []), bar, view, acts, info,
      h('label.check', null, h('input', {type: 'checkbox', checked: O.hideAll, id: 'ohide', onchange(e) { O.hideAll = e.target.checked; ctx.ch(); }}), h('span', null, h('b', null, 'Hide all, test one'), h('small', null, 'The other boxes stay covered too, so they give nothing away.'))), input);
    paint();
  }
  const place = (el, b) => { for (const [k, v] of [['left', b.x], ['top', b.y], ['width', b.w], ['height', b.h]]) el.style[k] = v * 100 + '%'; };
  function boxes() {
    const g = groups(), only = sel.size === 1 ? [...sel][0] : null;
    stage.querySelector('.boxes').replaceChildren(...O.boxes.map(b => {
      const el = h('div.obox' + (b.shape === 'ellipse' ? '.ell' : '') + (sel.has(b.id) ? '.on' : ''), {'data-b': b.id}, h('span', null, g.indexOf(b.group) + 1), only === b.id ? HANDLES.map(k => h('i.hd.' + k, {'data-h': k})) : null);
      place(el, b); return el;
    }));
  }
  let shownFor = '';
  function paint() {
    if (!pic()) return;
    for (const i of [...sel]) if (!O.boxes.some(b => b.id === i)) sel.delete(i);
    boxes();
    const c = chosen(), shared = c.some(b => O.boxes.some(o => o !== b && o.group === b.group));
    bar.replaceChildren(h('div.seg', {role: 'group', 'aria-label': 'Shape'}, [['rect', 'Rectangle'], ['ellipse', 'Ellipse']].map(([v, t]) => btn(t, () => { shape = v; if (c.length) { keep(); c.forEach(b => { b.shape = v; }); ctx.ch(); } paint(); }, '', {'data-shape': v, 'aria-pressed': String((c.length ? c[0].shape || 'rect' : shape) === v)}))),
      btn('Undo', undoBox, '', {id: 'oundo', disabled: !undo.length}),
      btn('−', () => zm.by(1 / 1.5), 'sq', {'aria-label': 'Zoom out'}), btn('+', () => zm.by(1.5), 'sq', {'aria-label': 'Zoom in'}),
      btn('Select several', () => { several = !several; if (!several && sel.size > 1) sel.clear(); paint(); }, '', {id: 'oseveral', disabled: O.boxes.length < 2, 'aria-pressed': String(several && O.boxes.length > 1)}));
    // Under the picture, so that the picture stays in place when a box is chosen.
    acts.replaceChildren(...[
      c.length > 1 && new Set(c.map(b => b.group)).size > 1 && btn('Merge into one card', () => { keep(); const to = Math.min(...c.map(b => b.group)); c.forEach(b => { b.group = to; }); several = false; done(); }, 'main', {id: 'omerge'}),
      c.length && shared && btn('Split into cards', () => { keep(); const seen = new Set; for (const b of O.boxes) if (c.some(x => x.group === b.group)) { if (seen.has(b.group)) b.group = O.ng++; else seen.add(b.group); } several = false; done(); }, '', {id: 'osplit'}),
      c.length && btn(c.length > 1 ? 'Delete boxes' : 'Delete box', remove, '', {id: 'odel'}),
      !c.length && btn('Add a box', () => add({x: .35, y: .4, w: .3, h: .16}), '', {id: 'oadd'})].filter(Boolean));
    const one = c.length === 1 ? c[0] : null, key = one ? one.id : c.length + '/' + O.boxes.length + several;
    if (key !== shownFor || !info.children.length) {
      shownFor = key;
      info.replaceChildren(...(one ? [h('div.g2', null, field(one.back, {id: 'olabel', rows: 1, label: 'What is under it', placeholder: 'Shown with the answer'}, ctx).el, field(one.front, {id: 'ohint', rows: 1, label: 'Hint', placeholder: 'Shown on the box'}, ctx).el)]
        : [h('p.dim', null, several ? 'Tap the boxes that belong together, then merge them.' : O.boxes.length ? `${new Set(O.boxes.map(b => b.group)).size === 1 ? 'Makes 1 card' : `Makes ${groups().length} cards`}. Tap a box to name, move or resize it.` : touch() ? 'Draw a box with one finger. Two fingers move and zoom.' : 'Drag to draw a box. Hold Ctrl and scroll to zoom.')]));
    }
  }
  const done = () => { shownFor = ''; paint(); ctx.ch(); };
  const undoBox = () => { const x = undo.pop(); if (!x) return; const now = new Map(O.boxes.map(b => [b.id, b])); O.boxes = JSON.parse(x).map(b => { const o = now.get(b.id); return o ? {...b, front: o.front, back: o.back} : b; }); done(); };
  const remove = () => { if (!sel.size) return; keep(); O.boxes = O.boxes.filter(b => !sel.has(b.id)); sel.clear(); done(); view.focus({preventScroll: true}); };
  const r4 = v => Math.round(v * 1e4) / 1e4;
  function add(r) { keep(); const b = {id: 'b' + O.nb++, ...tidy(r), shape, group: O.ng++, front: F(), back: F()}; O.boxes.push(b); sel.clear(); sel.add(b.id); done(); }
  const tidy = r => { const w = clamp(r.w, .01, 1), hh = clamp(r.h, .01, 1); return {x: r4(clamp(r.x, 0, 1 - w)), y: r4(clamp(r.y, 0, 1 - hh)), w: r4(w), h: r4(hh)}; };
  function wire() {
    const pt = e => { const r = stage.getBoundingClientRect(); return {x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1), px: e.clientX, py: e.clientY}; };
    const elOf = b => stage.querySelector(`[data-b="${b.id}"]`);
    const cancel = () => { if (act?.b && act.moved) { Object.assign(act.b, act.was); undo.pop(); } act?.ghost?.remove(); act = null; boxes(); };
    // No scrolling, no text selection, and no leftover fling that would swallow the next tap.
    view.addEventListener('touchstart', e => { if (stage.contains(e.target)) e.preventDefault(); }, {passive: false});
    view.addEventListener('mousedown', e => { if (stage.contains(e.target)) { e.preventDefault(); view.focus({preventScroll: true}); } });
    view.addEventListener('pointerdown', e => {
      if (e.button || !stage.contains(e.target)) return;
      try { view.setPointerCapture(e.pointerId); } catch {}
      if (e.pointerType !== 'mouse') view.focus({preventScroll: true});
      if (zm.down(e)) return cancel();
      const hd = e.target.closest('[data-h]')?.dataset.h, id = e.target.closest('[data-b]')?.dataset.b, b = O.boxes.find(x => x.id === id), p = pt(e);
      act = {id: e.pointerId, p, b, hd, was: b && {x: b.x, y: b.y, w: b.w, h: b.h}, moved: false, add: several || e.shiftKey};
    });
    view.addEventListener('pointermove', e => {
      if (zm.move(e) || !act || act.id !== e.pointerId) return;
      const p = pt(e), a = act;
      if (!a.moved) { if (Math.hypot(p.px - a.p.px, p.py - a.p.py) < 5) return; a.moved = true; if (a.b) { keep(); if (!sel.has(a.b.id)) { sel.clear(); sel.add(a.b.id); boxes(); } } }
      const dx = p.x - a.p.x, dy = p.y - a.p.y;
      if (a.hd) {
        const m = .012, w = a.was; let x1 = w.x, y1 = w.y, x2 = w.x + w.w, y2 = w.y + w.h;
        if (a.hd[1] === 'w') x1 = clamp(x1 + dx, 0, x2 - m); else x2 = clamp(x2 + dx, x1 + m, 1);
        if (a.hd[0] === 'n') y1 = clamp(y1 + dy, 0, y2 - m); else y2 = clamp(y2 + dy, y1 + m, 1);
        Object.assign(a.b, tidy({x: x1, y: y1, w: x2 - x1, h: y2 - y1})); place(elOf(a.b), a.b);
      } else if (a.b) { Object.assign(a.b, tidy({...a.was, x: a.was.x + dx, y: a.was.y + dy})); place(elOf(a.b), a.b); }
      else {
        a.ghost ||= stage.querySelector('.boxes').appendChild(h('div.obox.on' + (shape === 'ellipse' ? '.ell' : '')));
        a.r = {x: Math.min(p.x, a.p.x), y: Math.min(p.y, a.p.y), w: Math.abs(dx), h: Math.abs(dy)}; place(a.ghost, a.r);
      }
    });
    const end = e => {
      const more = zm.up(e); if (!act || act.id !== e.pointerId) return;
      const a = act; if (e.type === 'pointercancel' || more) return cancel();
      act = null; a.ghost?.remove();
      if (a.moved && a.b) return done();
      if (a.b) { if (a.add) sel.has(a.b.id) ? sel.delete(a.b.id) : sel.add(a.b.id); else { sel.clear(); sel.add(a.b.id); } shownFor = ''; return paint(); }
      const r = stage.getBoundingClientRect();
      if (a.r && a.r.w * r.width > 9 && a.r.h * r.height > 9) return add(a.r);
      if (!a.add) sel.clear(); paint();
    };
    view.addEventListener('pointerup', end); view.addEventListener('pointercancel', end);
    view.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.stopPropagation(); return undoBox(); }
      const c = chosen(), s = e.shiftKey ? .02 : .004, v = {ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s], ArrowDown: [0, s]}[e.key];
      if (!c.length) return;
      if (v) { e.preventDefault(); if (!e.repeat) keep(); c.forEach(b => { Object.assign(b, tidy({...b, x: b.x + v[0], y: b.y + v[1]})); place(elOf(b), b); }); ctx.ch(); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); sel.clear(); paint(); }
    });
  }
  // shared list, so uploads through either end in the same place
  hold.pics = d.front.pics;
  draw();
  root.addPhoto = take;
  return root;
}

const PANELS = {list: listPanel, choice: choicePanel, table: tablePanel, descriptor: descriptorPanel, occlusion: occlusionPanel};
const panel = (d, ctx) => PANELS[d.type]?.(d, ctx) || null;

globalThis.Editors = {h, btn, icon, touch, TYPES, typeOf, pickType, dirsFor, dirOf, blank, cleared, fromNote, toNote, F, fromHtml, toHtml, empty, field, panel, lightbox, lines, cells, textToHtml, htmlToText, srcOf, mediaSrc};
})();
