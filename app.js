'use strict';
(() => {
const E = globalThis.Engine, C = globalThis.Content, X = globalThis.Editors, db = globalThis.store;
const {h, btn, touch} = X;
const $ = id => document.getElementById(id);
const main = $('main');
const DAY = 864e5, MIN = 6e4;
const S = {decks: new Map, notes: new Map, cards: new Map, reviews: [], settings: {}};
const FALL = {newPerDay: 20, revPerDay: 200, retention: .9, learnSteps: '1m 10m', relearnSteps: '10m', dayStart: 4, theme: 'system', cardSize: 'normal'};
const cfg = () => ({...FALL, ...E.defaults, ...S.settings});
const SUBJECTS = E.SUBJECTS;
const SWATCH = ['#d42f1a', '#2368b5', '#7a3fa8', '#a05e00', '#0b7a85', '#c2297a', '#4a4fc4', '#8a4b2a', '#5a6068'];
const FLAGS = [['No flag', ''], ['Red flag', '#e5484d'], ['Orange flag', '#e8820c'], ['Green flag', '#2f9e55'], ['Blue flag', '#3b82f6']];
let info = {}, view = 'decks', byNote = new Map, version = 0;

/* small helpers */
const num = n => Math.round(n).toLocaleString();
const pl = (n, one, many = one + 's') => num(n) + ' ' + (n === 1 ? one : many);
const id = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const leaf = n => n.split('::').pop();
const parentName = n => n.split('::').slice(0, -1).join('::');
const clock = t => new Date(t).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
const dayName = (t, o = {weekday: 'short', day: 'numeric', month: 'short'}) => new Date(t).toLocaleDateString([], o);
const mins = ms => { const m = Math.round(ms / MIN); return ms && m < 1 ? 'under a minute' : m < 60 ? pl(m, 'minute') : Math.floor(m / 60) + ' h ' + (m % 60) + ' min'; };
const say = e => { const m = String(e && e.message || e || 'Something went wrong').replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^(\w*Error):\s*/, '').trim(); return /[.!?]$/.test(m) ? m : m + '.'; };
const typing = t => !!t?.closest?.('input:not([type=checkbox],[type=range]),textarea,select');
// Goes to a text box, but on a phone only when the keyboard is open already.
const focusText = (e, was) => { if (e && (!touch() || was)) e.focus({preventScroll: true}); };
const flag = n => h('span.flag', {style: {'--f': FLAGS[n][1]}, role: 'img', 'aria-label': FLAGS[n][0]});
const deckColour = d => d?.color || '#475569';
const deckLabel = d => d ? d.name.split('::').join(' / ') : 'No deck';
const local = {get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} }};

/* messages */
let toastT;
function toast(text, {action, run, bad, stay} = {}) {
  clearTimeout(toastT);
  const t = $('toast');
  t.className = action || bad ? '' : 'quiet';
  t.setAttribute('role', bad ? 'alert' : 'status');
  t.replaceChildren(h('span', null, text), ...(action ? [btn(action, () => { hideToast(); run(); })] : bad ? [btn('OK', hideToast)] : []));
  t.hidden = false;
  // A modal dialog makes the page behind it inert, so the message has to live inside the open one.
  const open = [...document.querySelectorAll('dialog[open]')].pop();
  (open || document.body).append(t);
  if (!stay) toastT = setTimeout(hideToast, bad ? 15000 : action ? 10000 : 3500);
}
function hideToast() { clearTimeout(toastT); $('toast').hidden = true; }
const fail = (what, e) => { console.error(what, e); toast(what + ' ' + say(e), {bad: true}); };

/* state: the disk is written first, memory follows only when that worked */
let chain = Promise.resolve();
const undoStack = [];
function index() { byNote = new Map; for (const c of S.cards.values()) { const a = byNote.get(c.noteId); a ? a.push(c) : byNote.set(c.noteId, [c]); } }
const cardsOf = n => byNote.get(n) || [];
function apply(ops) {
  const inv = [];
  for (const o of ops) {
    if (o.t === 'settings') { S.settings = {...S.settings, ...o.put}; continue; }
    const put = [], del = [];
    if (o.t === 'reviews') {
      const gone = new Set(o.del || []), incoming = o.put || [];
      const known = incoming.length > 1 ? new Set(S.reviews.map(r => r.id)) : null;
      for (const r of incoming) { if (known?.has(r.id)) { gone.add(r.id); } else del.push(r.id); }
      if (gone.size) {
        const last = S.reviews[S.reviews.length - 1];
        if (gone.size === 1 && last && gone.has(last.id)) put.push(S.reviews.pop());
        else S.reviews = S.reviews.filter(r => gone.has(r.id) ? (put.push(r), false) : true);
      }
      for (const r of incoming) S.reviews.push(r);
      if (incoming.length > 1 || put.length) S.reviews.sort((a, b) => a.at - b.at);
    } else {
      const m = S[o.t];
      for (const r of o.put || []) { const old = m.get(r.id); old ? put.push(old) : del.push(r.id); m.set(r.id, r); if (o.t === 'cards') link(old, r); }
      for (const i of o.del || []) { const old = m.get(i); if (old) { put.push(old); m.delete(i); if (o.t === 'cards') link(old, null); } }
    }
    inv.push({t: o.t, put, del});
  }
  version++;
  return inv.reverse();
}
function link(old, now) {
  const n = (old || now).noteId, a = (byNote.get(n) || []).filter(c => c.id !== (old || now).id);
  if (now && now.noteId === n) a.push(now);
  a.length ? byNote.set(n, a) : byNote.delete(n);
  if (now && now.noteId !== n) byNote.set(now.noteId, [...cardsOf(now.noteId), now]);
}
function commit(ops, undo) {
  const p = chain.then(async () => {
    ops = ops.filter(o => o.t === 'settings' ? Object.keys(o.put).length : o.put?.length || o.del?.length);
    if (!ops.length) return;
    await db.write(ops);
    const inv = apply(ops);
    if (undo) { undoStack.push({...undo, inv}); if (undoStack.length > 100) undoStack.shift(); }
    badge();
  });
  chain = p.catch(() => {});
  return p;
}
async function save(ops, undo, sorry = 'That was not saved.') {
  try { await commit(ops, undo); return true; } catch (e) { fail(sorry, e); return false; }
}
async function undo(entry = undoStack[undoStack.length - 1]) {
  const i = undoStack.indexOf(entry);
  if (i < 0) { toast('There is nothing to undo.'); return false; }
  undoStack.splice(i, 1);
  if (!await save(entry.inv, null, 'Undo did not work.')) { undoStack.splice(i, 0, entry); return false; }
  toast(entry.back || 'Undone.');
  if (view === 'study' && ses) studyUndo(entry); else render();
  return true;
}
const undoToast = text => { const e = undoStack[undoStack.length - 1]; toast(text, {action: 'Undo', run: () => undo(e)}); };
let badgeT;
function badge() { clearTimeout(badgeT); badgeT = setTimeout(() => { try { const c = E.counts(S, [...S.decks.keys()], Date.now()); Promise.resolve(db.setBadge?.(c.learn + c.review)).catch(() => {}); } catch (e) { console.error(e); } }, 1500); }
const nextPos = () => { let m = 0; for (const c of S.cards.values()) if (c.pos > m) m = c.pos; return m + 1; };
function makeCards(note, existing, now, pos) {
  return E.cardsForNote(note, existing, now, pos);
}

/* On a phone the bottom bar steps aside while the keyboard is open. The wait keeps a tap on a button from missing it. */
let kbT;
const keyboardOpen = () => document.body.classList.contains('keys-up');
addEventListener('focusin', e => { if (touch() && typing(e.target) && !e.target.matches('select,[type=file],[type=color]')) { clearTimeout(kbT); document.body.classList.add('keys-up'); } });
addEventListener('focusout', () => { clearTimeout(kbT); kbT = setTimeout(() => { if (!typing(document.activeElement)) document.body.classList.remove('keys-up'); }, 250); });

/* menus and dialogs */
function menu(anchor, items) {
  document.querySelectorAll('.menu').forEach(m => m.remove());
  const m = h('div.menu', {popover: 'auto', role: 'menu'}, items.map(i => i === '-' ? h('hr') : i instanceof Node ? i :
    h('button', {type: 'button', role: 'menuitem', onclick() { m.hidePopover(); i[1](); }}, h('span', null, i[0]), i[2] && h('kbd', null, i[2]))));
  m.addEventListener('toggle', e => { if (e.newState === 'closed') { const inside = m.contains(document.activeElement); m.remove(); if (inside && anchor.isConnected) anchor.focus(); } });
  m.addEventListener('keydown', e => {
    const b = [...m.querySelectorAll('button')], at = b.indexOf(document.activeElement), d = {ArrowDown: 1, ArrowUp: -1}[e.key];
    if (d) { e.preventDefault(); b[(at + d + b.length) % b.length].focus(); }
    e.stopPropagation();
  });
  (anchor.closest('dialog') || document.body).append(m);
  m.showPopover();
  const a = anchor.getBoundingClientRect(), w = m.offsetWidth, t = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(a.right - w, innerWidth - w - 8)) + 'px';
  m.style.top = (a.bottom + 6 + t > innerHeight - 8 ? Math.max(8, a.top - t - 6) : a.bottom + 6) + 'px';
  m.querySelector('button').focus();
  return m;
}
function dialog(title, body, foot, {wide, mid, onclose, busy} = {}) {
  const tid = id('t'), back = document.activeElement;
  const box = h('div.dlg', null, h('h2', {id: tid, tabIndex: -1}, title), body, foot && h('footer', null, foot));
  const d = h('dialog' + (wide ? '.wide' : mid ? '.mid' : ''), {'aria-labelledby': tid}, box);
  d.addEventListener('cancel', e => { if (busy) e.preventDefault(); });
  d.addEventListener('mousedown', e => { if (e.target === d && !busy) d.close(); });
  d.addEventListener('close', () => { if (d.contains($('toast'))) document.body.append($('toast')); d.remove(); onclose?.(); if (back?.isConnected) back.focus(); });
  document.body.append(d);
  d.showModal();
  if (touch() && typing(document.activeElement)) box.firstChild.focus(); // a text box here would open the keyboard unasked
  if (!$('toast').hidden) { if ($('toast').getAttribute('role') === 'alert') d.append($('toast')); else hideToast(); }
  return d;
}

/* navigation */
const NAV = [['decks', 'Decks'], ['add', 'Add'], ['browse', 'Browse'], ['stats', 'Stats'], ['settings', 'Settings']];
const VIEWS = {decks: viewDecks, study: viewStudy, add: viewAdd, browse: viewBrowse, stats: viewStats, settings: viewSettings};
let leave = null;
function go(v, opts) { view = v; render(opts); scrollTo(0, 0); }
function render(opts) {
  leave?.(); leave = null;
  document.querySelectorAll('.menu').forEach(m => m.remove());
  $('tip').hidden = true;
  document.body.classList.toggle('studying', view === 'study');
  $('nav').replaceChildren(...NAV.map(([k, t]) => btn(t, () => go(k), '', {'aria-current': view === k ? 'page' : null})));
  document.title = (NAV.find(n => n[0] === view)?.[1] || 'Study') + ' - Flashcards';
  try { VIEWS[view](opts || {}); } catch (e) { console.error(e); main.replaceChildren(h('div.nothing', null, h('h2', null, 'This screen could not open'), h('p', null, say(e)), btn('Back to decks', () => go('decks'), 'main'))); }
}
const given = document.documentElement.dataset.theme; // the Claude app may set light or dark on the page itself
function sysTheme() { const r = document.documentElement; given ? r.dataset.theme = given : delete r.dataset.theme; }
function theme() { const t = cfg().theme, r = document.documentElement; t === 'system' ? (db.web ? sysTheme() : delete r.dataset.theme) : r.dataset.theme = t; r.style.setProperty('--zoom', {small: .85, normal: 1, large: 1.25}[cfg().cardSize] || 1); }

/* decks */
const folded = new Set(local.get('folded') || []);
const kidsOf = name => [...S.decks.values()].filter(d => d.name === name || d.name.startsWith(name + '::'));
const allIds = () => [...S.decks.keys()];
const idsOf = d => E.deckAndChildren(S.decks, d.id);
const ordered = () => [...S.decks.values()].sort((a, b) => a.name.split('::').join('\u0001').localeCompare(b.name.split('::').join('\u0001'), undefined, {numeric: true}));
const left = c => c.new + c.learn + c.review;

function viewDecks() {
  if (!S.decks.size) return firstRun();
  const now = Date.now(), all = E.counts(S, allIds(), now), n = left(all), st = E.stats(S, null, now);
  const has = S.cards.size > 0, week = st.days.slice(-7);
  const hero = h('section.today', {'aria-label': 'Today'}, h('div.stack' + (n > 2 ? '' : n > 1 ? '.two' : '.one'), null, h('div.sheet', null,
    h('header', null, h('span', null, 'Today'), h('span', null, dayName(now, {weekday: 'long', day: 'numeric', month: 'long'}))),
    h('div.in.ruled', null,
      n ? [h('p.n', null, num(n), h('small', null, n === 1 ? 'card to study' : 'cards to study')), h('p', null, countText(all))]
        : [h('p.words', null, has ? 'All done for today' : 'No cards yet'), h('p', null, has ? nextDueText(now) : 'Add your first card, or import a deck.')],
      h('p', null, st.today.count ? `${pl(st.today.count, 'answer')} so far, ${mins(st.today.ms)}` : has ? 'Nothing studied yet today' : ''),
      h('p', null, h('b', null, st.streak.current ? `${num(st.streak.current)} day streak` : 'No streak yet'), st.streak.best > st.streak.current ? `, best is ${num(st.streak.best)}` : ''),
      h('ul.week', {'aria-hidden': 'true'}, week.map((d, i) => h('li' + (i === 6 ? '.now' : ''), null, h('i' + (d.count ? '.on' : '')), new Date(d.day).toLocaleDateString([], {weekday: 'narrow'}))))),
    h('footer', null, n ? btn('Study everything', () => study(null), 'main.big', {id: 'studyall'}) : has ? btn('Add cards', () => go('add'), 'main.big') : btn('Add a card', () => go('add'), 'main.big')))));
  const rows = [], per = E.countsAll(S, now);
  const walk = (list, lv) => list.forEach(node => {
    const d = S.decks.get(node.id) || node.deck || node, kids = node.children || [];
    rows.push(deckRow(d, lv, kids.length, per.get(d.id), node.label));
    if (kids.length && !folded.has(d.id)) walk(kids, lv + 1);
  });
  walk(E.deckTree(S.decks), 0);
  main.replaceChildren(h('div.home', null, hero, h('section', null,
    h('div.pagehead', null, h('h2', null, 'Decks'), h('div.row', null, btn('Import', () => importDialog()), btn('Add deck', () => deckDialog()), photoBtn())),
    h('div.decks', null, rows))));
}
const countText = c => [c.new && num(c.new) + ' new', c.learn && num(c.learn) + ' learning', c.review && num(c.review) + ' to review'].filter(Boolean).join(', ');
function nextDueText(now) {
  let t = Infinity; const end = E.nextDayStart(now, cfg());
  for (const c of S.cards.values()) if (!c.suspended) { const d = c.state === 0 ? end : Math.max(c.due, c.buriedUntil || 0); if (d < t) t = d; }
  return t === Infinity ? 'Nothing is waiting.' : 'Next cards: ' + whenText(t, now);
}
function whenText(t, now = Date.now()) {
  if (t - now < DAY && E.dayStart(t, cfg()) === E.dayStart(now, cfg())) return 'at ' + clock(t);
  const days = Math.round((E.dayStart(t, cfg()) - E.dayStart(now, cfg())) / DAY);
  return days <= 1 ? 'tomorrow' : days < 7 ? 'on ' + dayName(t, {weekday: 'long'}) : 'on ' + dayName(t, {day: 'numeric', month: 'long'});
}
function deckRow(d, lv, kids, c, label) {
  const n = left(c), inDeck = new Set(n ? [] : idsOf(d));
  let total = 0; if (!n) for (const x of S.cards.values()) if (inDeck.has(x.deckId)) { total = 1; break; }
  const name = label.split('::').join(' / ');
  const part = (v, w) => v ? h('span', null, h('b', null, num(v)), ' ' + w) : null;
  return h('div.deck', {style: {'--c': deckColour(d), '--lv': Math.min(lv, 4)}, 'data-deck': d.id},
    kids ? btn('Subdecks', () => { folded.has(d.id) ? folded.delete(d.id) : folded.add(d.id); local.set('folded', [...folded]); render(); }, 'fold', {'aria-expanded': String(!folded.has(d.id)), 'aria-label': 'Subdecks of ' + name}) : null,
    h('div.name', null, h('h3', null, btn(name, () => browseDeck(d), '', {title: 'Browse ' + deckLabel(d)})),
      h('div.cnt', null, n ? [part(c.new, 'new'), part(c.learn, 'learning'), part(c.review, 'to review')] : total ? 'Done for today' : 'No cards yet')),
    n ? btn('Study', () => study(d.id), 'go', {'aria-label': 'Study ' + name}) : total ? null : btn('Add cards', () => addTo(d.id), 'go', {'aria-label': 'Add cards to ' + name}),
    btn('More', e => menu(e.currentTarget, [
      ['Add cards', () => addTo(d.id)], ['Browse cards', () => browseDeck(d)], ['Add a subdeck', () => deckDialog(null, d)], '-',
      ['Edit name, colour and limits', () => deckDialog(d)], ['Delete deck', () => deleteDeck(d)]]), 'more', {'aria-label': 'More for ' + name, 'aria-haspopup': 'menu'}));
}
function addTo(deckId) { draft().deckId = deckId; keepDraft(); go('add'); }
function browseDeck(d) { bq.text = `deck:"${d.name}"`; bq.sel.clear(); bq.top = 0; go('browse'); }

function deckDialog(d, parent) {
  const st = {color: d?.color || parent?.color || SUBJECTS.find(s => ![...S.decks.values()].some(x => x.color === s.color))?.color || SWATCH[0], subject: d ? d.subject : parent?.subject ?? null};
  const err = h('p.err', {role: 'alert', hidden: true});
  const name = h('input', {id: 'dname', maxLength: 80, value: d ? leaf(d.name) : '', autocomplete: 'off', placeholder: 'For example, Vectors'});
  const inside = h('select', {id: 'dparent'}, h('option', {value: ''}, 'Nothing, keep it at the top level'),
    ordered().filter(x => !d || !kidsOf(d.name).includes(x)).map(x => h('option', {value: x.name}, deckLabel(x))));
  inside.value = d ? parentName(d.name) : parent?.name || '';
  const custom = h('input', {type: 'color', value: st.color, 'aria-label': 'Another colour', title: 'Another colour', oninput() { st.color = custom.value; paint(); }});
  const sw = h('div.sw', null, SWATCH.map(c => btn('', () => { st.color = custom.value = c; paint(); }, '', {style: {'--c': c}, 'data-c': c, 'aria-label': 'Colour ' + (SUBJECTS.find(s => s.color === c)?.name || c)})), custom);
  const paint = () => sw.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.c === st.color));
  paint();
  const lim = (key, i, label) => h('div.field', null, h('label', {htmlFor: i}, label), h('input', {id: i, type: 'number', min: 0, max: 9999, value: d?.[key] ?? '', placeholder: `Usual: ${cfg()[key]}`}));
  const submit = async e => {
    e?.preventDefault();
    const nm = name.value.trim().replace(/\s*::\s*/g, '::').replace(/^(::)+|(::)+$/g, ''), full = (inside.value ? inside.value + '::' : '') + nm;
    const bad = t => { err.textContent = t; err.hidden = false; name.focus(); };
    if (!nm) return bad('Give the deck a name.');
    if ([...S.decks.values()].some(x => x.id !== d?.id && x.name.toLowerCase() === full.toLowerCase())) return bad('There is already a deck with that name.');
    const lv = i => { const v = dlg.querySelector('#' + i).value.trim(); return v === '' ? null : Math.max(0, Math.min(9999, Math.round(+v) || 0)); };
    const subject = SUBJECTS.find(s => s.name.toLowerCase() === full.split('::')[0].toLowerCase())?.name ?? st.subject;
    const row = {id: d?.id || id('d'), name: full, subject, color: st.color, newPerDay: lv('dnew'), revPerDay: lv('drev'), created: d?.created || Date.now()};
    const put = [row];
    if (d) for (const k of kidsOf(d.name)) if (k.id !== d.id) put.push({...k, name: full + k.name.slice(d.name.length), color: k.color === d.color ? row.color : k.color});
    if (await save([{t: 'decks', put}], {back: d ? 'Deck changed back.' : 'Deck removed.'}, 'The deck was not saved.')) { dlg.close(); render(); if (!d) toast(`${leaf(full)} added.`); }
  };
  const form = h('form.form', {onsubmit: submit, id: 'dform'},
    h('div.field', null, h('label', {htmlFor: 'dname'}, 'Name'), name), err,
    h('div.field', null, h('label', {htmlFor: 'dparent'}, 'Inside'), inside),
    h('div.field', null, h('span', null, 'Colour'), sw),
    h('div.g2', null, lim('newPerDay', 'dnew', 'New cards a day'), lim('revPerDay', 'drev', 'Reviews a day')), h('button', {type: 'submit', hidden: true}));
  const dlg = dialog(d ? 'Edit deck' : 'Add deck', form, [btn('Cancel', () => dlg.close()), btn(d ? 'Save' : 'Add deck', submit, 'main')]);
  if (!touch()) { name.focus(); name.select(); }
}
async function deleteDeck(d) {
  const ids = new Set(kidsOf(d.name).map(k => k.id)), notes = [], cards = [];
  for (const n of S.notes.values()) if (ids.has(n.deckId)) notes.push(n.id);
  const nset = new Set(notes);
  for (const c of S.cards.values()) if (ids.has(c.deckId) || nset.has(c.noteId)) cards.push(c.id);
  if (await save([{t: 'cards', del: cards}, {t: 'notes', del: notes}, {t: 'decks', del: [...ids]}], {back: 'Deck restored.'}, 'The deck was not deleted.')) { render(); undoToast(`${leaf(d.name)} deleted, with ${pl(cards.length, 'card')}.`); }
}

/* first run */
function subjectDecks() { const now = Date.now(); return SUBJECTS.map((s, i) => ({id: id('d') + i, name: s.name, subject: s.name, color: s.color, newPerDay: null, revPerDay: null, created: now + i})); }
function starterRows(decks) {
  const now = Date.now(), notes = [], cards = []; let pos = nextPos();
  for (const g of globalThis.STARTER || []) {
    const d = decks.find(x => x.subject === g.subject || x.name === g.subject); if (!d) continue;
    for (const c of g.cards) { const n = {id: id('n') + notes.length, deckId: d.id, type: c.type, front: c.front, back: c.back || '', tags: c.tags || ['starter'], created: now + notes.length, modified: now}; notes.push(n); cards.push(...makeCards(n, [], now, pos++).put); }
  }
  return {notes, cards};
}
function firstRun() {
  const nStart = (globalThis.STARTER || []).reduce((a, g) => a + g.cards.length, 0);
  const tick = h('input', {type: 'checkbox', checked: true, id: 'starter'});
  const start = btn('Set up my five decks', async () => {
    start.disabled = true;
    const decks = subjectDecks(), r = tick.checked ? starterRows(decks) : {notes: [], cards: []};
    if (await save([{t: 'decks', put: decks}, {t: 'notes', put: r.notes}, {t: 'cards', put: r.cards}], null, 'The decks were not created.')) go('decks'); else start.disabled = false;
  }, 'main.big', {id: 'setup'});
  main.replaceChildren(h('div.first', null,
    h('div', null, h('h2', null, 'A few cards a day, and it stays learnt'),
      h('p.lead', null, 'Each card comes back just before you would forget it. Start with a deck for each subject, then fill them as you go.'),
      nStart ? h('label.opt', null, tick, h('span', null, `Include ${nStart} starter cards to try it out`)) : null,
      h('div.row', null, start, btn('Import from Anki', () => importDialog(), 'big')),
      h('p', {style: {'margin-top': '16px'}}, btn('Start with an empty deck instead', () => deckDialog(), 'link')), db.web ? h('p', null, btn('Bring cards from the Linux app', () => fromDesktop(), 'link')) : null,
      globalThis.Offline && !Offline.synced ? h('p', null, btn('I already have cards on another device', () => Offline.ask(h, btn, dialog), 'link')) : null),
    h('div.stack', null, h('div.sheet', null, h('header', null, 'Your decks'), h('ul.ruled', null, SUBJECTS.map(s => h('li', {style: {'--c': s.color}}, h('span.dot'), s.name)), h('li')))))
  );
}

/* study */
let ses = null, tickT;
function study(deckId) { ses = {deckId, ids: deckId ? E.deckAndChildren(S.decks, deckId) : allIds(), done: 0, again: 0, ms: 0, last: null, cur: null, shown: false, deal: true, extra: 0, busy: false}; go('study'); }
function studyState() {
  if (!ses.extra) return S;
  const decks = new Map(S.decks), base = cfg().newPerDay;
  for (const [i, d] of decks) decks.set(i, {...d, newPerDay: (d.newPerDay ?? base) + ses.extra});
  return {...S, decks, settings: {...S.settings, newPerDay: base + ses.extra}};
}
function viewStudy() {
  if (!ses) return go('decks');
  if (ses.deckId) ses.ids = S.decks.has(ses.deckId) ? E.deckAndChildren(S.decks, ses.deckId) : allIds(); else ses.ids = allIds();
  leave = () => { clearInterval(tickT); };
  const st = ses.force && S.cards.has(ses.force) ? {card: S.cards.get(ses.force)} : E.nextCard(studyState(), ses.ids, Date.now(), {lastCardId: ses.last});
  ses.force = null;
  if (!st.card) return studyDone(st.waitUntil);
  if (ses.cur !== st.card.id) { ses.cur = st.card.id; ses.shown = false; ses.at = Date.now(); ses.typed = ''; ses.live = null; ses.suggest = 0; ses.deal = true; }
  drawCard();
}
function studyTop(c) {
  const d = ses.deckId ? S.decks.get(ses.deckId) : null, n = c ? left(c) : 0;
  return [h('div.studytop', null, btn('Close', endStudy, '', {'aria-label': 'Stop studying'}),
    h('div.left', null, h('b', null, d ? leaf(d.name) : 'Everything'), h('div.dim', null, c ? `${num(n)} left` : 'Finished')),
    btn('Undo', () => studyKey('z'), '', {disabled: !undoStack.some(u => u.card), id: 'sundo'}),
    c && btn('More', e => studyMenu(e.currentTarget), '', {'aria-haspopup': 'menu', id: 'smore'})),
  h('div.bar', {role: 'progressbar', 'aria-label': 'Progress', 'aria-valuemin': 0, 'aria-valuemax': ses.done + n, 'aria-valuenow': ses.done}, h('i', {style: {width: (ses.done + n ? ses.done / (ses.done + n) * 100 : 100) + '%'}}))];
}
function endStudy() { ses = null; go('decks'); $('studyall')?.focus({preventScroll: true}); }
const curCard = () => S.cards.get(ses?.cur);
function drawCard() {
  const card = curCard(), note = S.notes.get(card.noteId), deck = S.decks.get(card.deckId), now = Date.now(), c = E.counts(studyState(), ses.ids, now), n = left(c);
  const whole = C.whole(note), sum = C.summary(note), size = sum.f.length + (note.type === 'cloze' ? 0 : sum.b.length * .7);
  let q = h('div.txt.q'), a = null;
  // Lists and multiple choice are drawn once and then kept, so the order and what is already shown stay on screen.
  if (!ses.shown && ses.live?.note !== note) { const ctl = C.live(q, note, card, {onChange: liveChange, onDone: liveDone}); ses.live = ctl && {note, el: q, ctl}; }
  if (ses.live?.note === note) q = ses.live.el;
  else C.render(q, note, card, ses.shown && whole ? 'back' : 'front');
  const kind = ['New', 'Learning', 'Review', 'Learning again'][card.state];
  const face = h('div.face.ruled.of-' + note.type + (size > 420 ? '.long' : size > 130 || /^(?:occlusion|table)$/.test(note.type) ? '.mid' : ''), {tabIndex: -1, onclick: faceClick}, q);
  if (!ses.shown) {
    if (note.type === 'typed') face.append(h('input.typed', {id: 'typed', value: ses.typed || '', placeholder: 'Type your answer', title: 'Press Esc to use the other keys', 'aria-label': 'Type your answer', autocomplete: 'off', spellcheck: false, autocapitalize: 'off', enterKeyHint: 'done', oninput: e => ses.typed = e.target.value}));
  } else {
    if (note.type === 'typed') {
      const r = ses.typed.trim() ? C.compareTyped(ses.typed, note.back) : null, out = h('div', null);
      if (r) out.innerHTML = DOMPurify.sanitize(r.html);
      if (r) face.append(h('div.diff', null, h('span.lab', null, r.ok ? 'You typed it correctly' : 'What you typed'), out));
    }
    if (!whole) { a = h('div.txt.a'); C.render(a, note, card, 'back'); q.querySelector('.type-hint-btn')?.remove(); face.append(h('hr.cut', {id: 'cut'}), a); }
  }
  const box = h('div.study' + (n > 2 ? '.stack' : n > 1 ? '.stack.two' : '.stack.one') + (ses.deal ? '.deal' : ''), null, h('div.sheet', null,
    h('header', {style: {'--c': deckColour(deck)}}, h('span.dot'), h('span', null, deck ? leaf(deck.name) : ''), card.flag ? flag(card.flag) : null, h('span.kind', null, kind)), face));
  ses.deal = false;
  main.replaceChildren(...studyTop(c), box, h('div.act', {id: 'act'}), h('p.hintrow', {id: 'hints'}));
  drawActions(now);
  if (ses.shown) { const cut = $('cut'); if (cut && face.scrollHeight > face.clientHeight + 4) face.scrollTop = Math.max(0, Math.min(cut.offsetTop - face.offsetTop - 40, face.scrollHeight)); }
}
function drawActions(now = Date.now()) {
  const card = curCard(), note = S.notes.get(card.noteId), live = ses.live?.ctl;
  if (!ses.shown) {
    $('act').replaceChildren(btn(live?.label || 'Show answer', () => reveal(), 'main', {id: 'show'}));
    $('hints').textContent = note.type === 'typed' ? 'Enter shows the answer' : note.type === 'choice' ? 'Number keys choose an answer' : live?.label === 'Show next' ? 'Space shows the next item' : 'Space shows the answer';
    return void ((!touch() && $('typed')) || $('show')).focus({preventScroll: true});
  }
  const p = E.preview(card, cfg(), now), best = ses.suggest || 3, names = ['Again', 'Hard', 'Good', 'Easy'];
  $('act').replaceChildren(h('div.rate', {role: 'group', 'aria-label': 'How well did you know it'}, names.map((t, i) => h('button' + (i + 1 === best ? '.main' : ''), {type: 'button', onclick: () => rate(i + 1), id: 'r' + (i + 1), title: `Key ${i + 1}`}, h('span', null, t), h('small', null, p[i + 1].label)))));
  $('hints').textContent = `Keys 1 to 4, or Space for ${names[best - 1]}`;
  $('r' + best).focus({preventScroll: true});
}
const stop = () => { ses.shown = true; ses.took = Math.min(MIN, Date.now() - ses.at); };
function liveChange() {
  const c = ses?.live?.ctl; if (!c || c.state() === 'done') return;
  if ($('show')) $('show').textContent = c.label;
  ses.live.el.querySelector('.list-new:last-child')?.scrollIntoView({block: 'nearest'});
}
function liveDone(r) {
  if (!ses || ses.shown) return;
  ses.suggest = r.suggest || 0; stop(); drawActions();
  ses.live.el.querySelector(r.right == null ? '.list-new:last-child' : '.type-extra, .choice-result')?.scrollIntoView({block: 'nearest'});
}
// Tapping the card turns it over on a phone. Pictures open full screen everywhere.
function faceClick(e) {
  const pic = e.target.closest('img, .occ-pic');
  if (pic && !e.target.closest('button, .choice-opt')) { X.lightbox((pic.closest('.occ-pic') || pic).cloneNode(true)); return; }
  if (!touch() || ses.shown || e.target.closest('a,button,input,audio,summary,label,textarea,.missing-media') || String(getSelection())) return;
  if (ses.live && S.notes.get(curCard().noteId).type === 'choice') return;
  reveal();
}
function reveal() { if (!ses?.cur || ses.shown) return; if (ses.live) return void ses.live.ctl.step(); stop(); drawCard(); }
async function rate(r) {
  if (!ses.shown || ses.busy) return;
  ses.busy = true;
  const mine = ses, card = curCard(), now = Date.now(), ms = Math.min(MIN, now - ses.at);
  try {
    const x = E.answer(card, r, cfg(), now, ms);
    const ok = await save([{t: 'cards', put: [x.card]}, {t: 'reviews', put: [x.review]}], {card: card.id, ms, r, ses: mine, back: 'Last answer undone.'}, 'Your answer was not saved, so the card is still here.');
    if (ok) { mine.done++; mine.ms += ms; if (r === 1) mine.again++; mine.last = card.id; mine.cur = null; }
    mine.busy = false;
    if (ok && ses === mine && view === 'study') render();
  } catch (e) { mine.busy = false; fail('Your answer was not saved.', e); }
}
function studyUndo(entry) {
  if (entry.r && entry.ses === ses) { ses.done--; ses.ms -= entry.ms; if (entry.r === 1) ses.again--; }
  if (entry.card && S.cards.has(entry.card)) { ses.force = entry.card; ses.cur = null; }
  render();
}
const nextDay = () => E.nextDayStart(Date.now(), cfg());
async function setCards(cards, change, label, back, done) {
  const cur = view === 'study' ? ses?.cur : null;
  if (!await save([{t: 'cards', put: cards.map(c => ({...c, ...change(c)}))}], {back, card: cur || undefined})) return;
  if (cur && done !== false) ses.cur = null;
  render(); if (label) undoToast(label);
}
const act = {
  bury: () => setCards([curCard()], () => ({buriedUntil: nextDay()}), 'Put off until tomorrow.', 'Card is back.'),
  suspend: () => setCards([curCard()], () => ({suspended: true}), 'Card suspended. It stays out until you bring it back.', 'Card is back.'),
  flag: n => setCards([curCard()], () => ({flag: n}), '', 'Flag changed back.', false),
  edit: () => editDialog(S.notes.get(curCard().noteId)),
  del: () => deleteNotes([S.notes.get(curCard().noteId)])
};
function studyMenu(b) {
  const f = curCard().flag || 0;
  const m = menu(b, [['Edit card', act.edit, 'E'], ['Put off until tomorrow', act.bury, 'B'], ['Suspend card', act.suspend, 'S'], ['Delete note', act.del], '-',
    h('div.flags', null, FLAGS.map(([t], i) => h('button', {type: 'button', 'aria-label': t, title: t, 'aria-pressed': String(f === i), onclick() { m.hidePopover(); act.flag(i); }}, i ? flag(i) : h('span.nofl')))), ...(touch() ? [] : ['-', ['Keyboard shortcuts', shortcuts, '?']])]);
}
async function deleteNotes(notes) {
  const cards = notes.flatMap(n => cardsOf(n.id));
  if (!await save([{t: 'cards', del: cards.map(c => c.id)}, {t: 'notes', del: notes.map(n => n.id)}], {back: notes.length > 1 ? 'Notes restored.' : 'Note restored.', card: ses?.cur || undefined}, 'Nothing was deleted.')) return false;
  if (ses) ses.cur = null;
  render(); undoToast(`${pl(notes.length, 'note')} deleted.`);
  return true;
}
// The engine shows a learning card up to 20 minutes early when nothing else is left, so count down to that moment.
const AHEAD = 20 * MIN;
function studyDone(due) {
  ses.cur = null;
  const wait = due ? due - AHEAD : null;
  const now = Date.now(), did = ses.done, soon = wait && wait - now < 3 * 36e5;
  const more = studyMoreCount();
  const cnt = h('p.count', {role: 'timer'}), line = (k, v) => h('div', null, h('dt', null, k), h('dd', null, v));
  let next = Infinity; const ids = new Set(ses.ids), today = E.dayStart(now, cfg()), t0 = nextDay(); let tomorrow = 0;
  for (const c of S.cards.values()) if (ids.has(c.deckId) && !c.suspended && c.state !== 0) { const d = Math.max(c.due, c.buriedUntil || 0); if (d < next) next = d; if (d < t0 + DAY) tomorrow++; }
  const go2 = btn(soon ? 'Back to decks' : 'Done', endStudy, 'main.big', {id: 'finish'});
  main.replaceChildren(...studyTop(null), h('div.done', null, h('div.stack.one', null, h('div.sheet', null,
    h('header', null, soon ? 'Short break' : 'Finished'),
    h('div.in.ruled', null, h('h2', null, soon ? 'Next card in' : did ? 'All done for now' : 'Nothing is due here'), soon ? cnt : null,
      h('dl', null, did ? [line('Answered', pl(did, 'card')), line('Remembered', Math.round((did - ses.again) / did * 100) + '%'), line('Time', mins(ses.ms).replace(/^u/, 'U'))] : null,
        soon ? null : line('Next cards due', next === Infinity ? 'When you add some' : whenText(next, now)), tomorrow && !soon ? line('Due tomorrow', pl(tomorrow, 'card')) : null)),
    h('div.row', null, go2, more ? btn(`Learn ${Math.min(10, more)} more new`, () => { ses.extra += 10; render(); }, 'big') : null)))));
  go2.focus({preventScroll: true});
  if (wait) {
    const beat = () => {
      const l = wait - Date.now();
      if (l <= 0) { clearInterval(tickT); if (document.hidden) Promise.resolve(db.notify?.('A card is ready to study.')).catch(() => {}); if (!document.querySelector('dialog[open]')) render(); else tickT = setInterval(beat, 1000); return; }
      const s = Math.ceil(l / 1000); cnt.textContent = s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    };
    clearInterval(tickT); beat(); if (wait > Date.now()) tickT = setInterval(beat, 500);
  }
}
function studyMoreCount() { const was = ses.extra; ses.extra = was + 10; try { return E.counts(studyState(), ses.ids, Date.now()).new; } catch { return 0; } finally { ses.extra = was; } }
function studyKey(k, e) {
  if (k === 'z') { const u = undoStack[undoStack.length - 1]; if (u) undo(u); else toast('There is nothing to undo.'); return true; }
  if (k === 'Escape') { endStudy(); return true; }
  if (!ses.cur) return false;
  const own = e?.target.closest?.('button,a,summary,audio'), prim = !own || ['show', 'r1', 'r2', 'r3', 'r4'].includes(own.id);
  if (!ses.shown && ses.live && (prim || /^\d$/.test(k) || own.matches('.choice-opt')) && ses.live.ctl.key(k)) return true;
  if ((k === ' ' || k === 'Enter') && prim) { if (!ses.shown) reveal(); else if (k === 'Enter' && own) rate(+own.id[1]); else rate(ses.suggest || 3); return true; }
  if (k === 'h' && main.querySelector('.type-hint-btn')) { main.querySelector('.type-hint-btn').click(); return true; }
  if (ses.shown && /^[1-4]$/.test(k)) { rate(+k); return true; }
  const f = main.querySelector('.face');
  if (f && ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End'].includes(k)) { f.scrollTop = k === 'Home' ? 0 : k === 'End' ? 1e9 : f.scrollTop + ({ArrowDown: 60, ArrowUp: -60}[k] || (k === 'PageDown' ? .85 : -.85) * f.clientHeight); return true; }
  if (k === 'e') return act.edit(), true;
  if (k === 's') return act.suspend(), true;
  if (k === 'b') return act.bury(), true;
  if (k === 'f') return act.flag(((curCard().flag || 0) + 1) % 5), true;
  return false;
}

/* add and edit */
let dr = null, draftT;
const editDrafts = new Map;
function draft() {
  if (dr) return dr;
  const b = X.blank(), old = local.get('draft') || {};
  if (typeof old.front === 'string') { old.front = X.F(old.front); old.back = X.F(old.back); } // from the first version
  try { dr = {deckId: null, tags: '', ...b, ...old}; X.toNote(dr); if (!X.TYPES.some(t => t[0] === dr.type)) throw 0; } catch { dr = {deckId: null, tags: '', ...b}; }
  return dr;
}
function keepDraft() { clearTimeout(draftT); draftT = setTimeout(() => local.set('draft', dr), 200); }
addEventListener('pagehide', () => { if (dr) local.set('draft', dr); });
let dupIx = {v: -1, m: null};
const dupKey = n => (C.plain((n.type === 'descriptor' ? (n.data?.concept || '') + ' ' : '') + n.front) + (n.front.match(/<img\b[^>]*>/g) || []).map(X.srcOf).join(' ')).toLowerCase().replace(/\s+/g, ' ').trim();
function duplicates(note, not) {
  const k = dupKey(note); if (!k) return null;
  if (dupIx.v !== version) { const m = new Map; for (const n of S.notes.values()) { const q = dupCache.get(n) ?? (dupCache.set(n, dupKey(n)), dupCache.get(n)); const a = m.get(q); a ? a.push(n) : m.set(q, [n]); } dupIx = {v: version, m}; }
  return dupIx.m.get(k)?.find(n => n.id !== not) || null;
}
const dupCache = new WeakMap;
const splitTags = s => [...new Set(s.split(/[\s,]+/).filter(Boolean))];
function commonTags() { const m = new Map; for (const n of S.notes.values()) for (const t of n.tags || []) m.set(t, (m.get(t) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1]).slice(0, 8).map(x => x[0]); }

const TOOLS = [
  ['Fraction', 'm', '\\frac{§}{|}'], ['Power', 'm', '§^{|}'], ['Root', 'm', '\\sqrt{§}'], ['Integral', 'm', '\\int_{|}^{} § \\, dx'],
  ['Matrix', 'm', '\\begin{pmatrix} §| & \\\\ & \\end{pmatrix}'], ['Vector', 'm', '\\vec{§}'], ['Chemistry', 'm', '\\ce{§}'],
  ['Bold', 't', 'b'], ['Italic', 't', 'i']];
function insertText(ta, text, a, b) {
  ta.focus();
  if (!document.execCommand('insertText', false, text)) { ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input', {bubbles: true})); }
  if (a != null) ta.setSelectionRange(a, b ?? a);
}
function useTool(ta, kind, tpl) {
  const s = ta.selectionStart, e = ta.selectionEnd, sel = ta.value.slice(s, e), before = ta.value.slice(0, s);
  if (kind === 't') { insertText(ta, `<${tpl}>${sel}</${tpl}>`, s + 3 + (sel ? sel.length + 4 : 0)); return; }
  if (kind === 'cloze') { const n = C.nextCloze(ta.value), t = `{{c${n}::${sel}}}`; insertText(ta, t, sel ? s + t.length : s + t.length - 2); return; }
  const open = Math.max(before.lastIndexOf('\\('), before.lastIndexOf('\\[')), close = Math.max(before.lastIndexOf('\\)'), before.lastIndexOf('\\]')), inside = open > close;
  // § takes the selected text, | is where typing goes on. With nothing selected the caret goes to §.
  const bare = tpl === '§^{|}' && !sel ? 'x' : sel;
  let body = tpl.replace('§', '\u0001'), pre = inside ? '' : '\\(', post = inside ? '' : '\\)';
  const caretMark = sel || bare ? '|' : '\u0001';
  let out = pre + body + post;
  if (!out.includes('|') && caretMark === '|') { out = out.replace('\u0001', () => sel); insertText(ta, out, s + out.length); return; }
  let at;
  if (caretMark === '|') { out = out.replace('\u0001', () => bare); at = out.replace(bare, bare).lastIndexOf('|'); out = out.slice(0, at) + out.slice(at + 1); }
  else { out = out.replace('|', ''); at = out.indexOf('\u0001'); out = out.replace('\u0001', ''); }
  insertText(ta, out, s + at);
}
const LABELS = {basic: ['Front', 'Back'], cloze: ['Text', 'Extra, shown with the answer'], typed: ['Front', 'Answer to type'], concept: ['Term', 'Meaning'], descriptor: ['What about it', 'Answer'],
  list: ['Question'], choice: ['Question', 'Explanation, shown with the answer'], table: ['Title'], occlusion: ['Words above the picture', 'Extra, shown with the answer']};
const HOLD = {concept: ['For example, Homeostasis', ''], descriptor: ['For example, boiling point', 'For example, 78 °C'], table: ['For example, Alkanes', ''], choice: ['', 'Optional'], occlusion: ['Optional', 'Optional'], cloze: ['', 'Optional']};
const conceptNames = () => { const m = new Map; for (const n of S.notes.values()) { const h1 = n.type === 'concept' ? n.front : n.type === 'descriptor' ? n.data?.concept : ''; if (h1) { const t = X.htmlToText(h1); if (t && !/</.test(t)) m.set(t, 1); } } return [...m.keys()]; };
function editor(d, {note, onchange, onsave}) {
  let side = 0, F, B, built = '';
  const now = Date.now(), jobs = new Set;
  const ctx = {ch: () => ch(), last: null, jobs, dialog, menu, concepts: conceptNames};
  const deckSel = h('select', {id: 'edeck', onchange() { d.deckId = deckSel.value; ch(); }}, ordered().map(x => h('option', {value: x.id}, deckLabel(x))));
  if (!S.decks.has(d.deckId)) d.deckId = ordered()[0]?.id || null;
  deckSel.value = d.deckId;
  const setType = k => { d.type = k; side = 0; ch(); build(); paint(); };
  const typeBtn = h('button.pick', {type: 'button', id: 'etype', 'aria-haspopup': 'dialog', onclick: () => X.pickType(d.type, ctx, k => { setType(k); focusText(ctx.last?.ta); })});
  const dir = h('select', {id: 'edir', onchange() { if (d.type === 'basic' || d.type === 'reversed') { d.type = dir.value === 'both' ? 'reversed' : 'basic'; d.dir.basic = d.type === 'basic' ? dir.value : 'forward'; } else d.dir[d.type] = dir.value; side = 0; ch(); paint(); }});
  const dirRow = h('div.field', null, h('label', {htmlFor: 'edir'}, 'Direction'), dir);
  const cloze = btn('Hide a part', () => useTool(F.ta, 'cloze'), 'main', {title: 'Ctrl+Shift+C', id: 'tcloze'});
  const pic = btn('Photo', () => (ctx.last || F).pick(), '', {id: 'tpic', title: 'Add a photo to the box you are typing in'});
  const tools = h('div.tools.scrolls', {role: 'toolbar', 'aria-label': 'Insert'}, cloze, pic, TOOLS.map(([t, k, x]) => btn(t, () => useTool((ctx.last?.ta.isConnected ? ctx.last : F).ta, k, x))));
  tools.addEventListener('mousedown', e => e.preventDefault());
  const tags = h('input', {id: 'etags', value: d.tags, autocomplete: 'off', autocapitalize: 'off', placeholder: 'Separate with spaces', oninput() { d.tags = tags.value; ch(); }});
  const common = commonTags(), tagRow = common.length ? h('div.tags', {'aria-label': 'Tags you use'}, common.map(t => btn(t, () => { const l = splitTags(d.tags), i = l.indexOf(t); i < 0 ? l.push(t) : l.splice(i, 1); tags.value = d.tags = l.join(' '); ch(); }, '', {'data-t': t}))) : null;
  const dup = h('p.warn', {role: 'status', hidden: true}), err = h('p.err', {id: 'eerr', role: 'alert', hidden: true}), area = h('div.form.area'), hintRow = h('div.field');
  // The boxes for this type of card. What you typed stays when the type changes.
  function build() {
    const t = d.type === 'reversed' ? 'basic' : d.type, L = LABELS[t], P = HOLD[t] || ['', ''];
    if (built === t) return; built = t;
    const html = f => f.h ? ', as HTML because it has formatting' : '', panel = X.panel(d, ctx), sub = !!panel && !['descriptor', 'occlusion'].includes(t);
    F = X.field(d.front, {id: 'efront', label: L[0] + html(d.front), rows: sub || t === 'concept' || t === 'descriptor' || t === 'occlusion' ? 2 : 4, photo: t !== 'occlusion', hidePics: t === 'occlusion', onfiles: panel?.addPhoto, placeholder: P[0]}, ctx);
    B = L[1] ? X.field(d.back, {id: 'eback', label: L[1] + html(d.back), rows: panel || t === 'cloze' ? 2 : 4, photo: true, placeholder: P[1]}, ctx) : null;
    ctx.last = F; pic.hidden = !sub; cloze.hidden = t !== 'cloze';
    const parts = {descriptor: [panel, F.el, dup, B?.el], occlusion: [panel, F.el, dup, B?.el]}[t] || [F.el, dup, panel, B?.el];
    area.replaceChildren(...parts.filter(Boolean)); hints();
  }
  function hints(open) {
    const on = open || !X.empty(d.hint);
    if (!on) return hintRow.replaceChildren(h('div', null, btn('Add a hint', () => { hints(true); hintRow.querySelector('textarea').focus(); }, 'link', {id: 'ahint'})));
    hintRow.replaceChildren(X.field(d.hint, {id: 'ehint', rows: 1, label: 'Hint, shown only when you ask for it'}, ctx).el);
  }
  const shape = () => ({id: note?.id || 'preview', deckId: d.deckId, ...X.toNote(d), tags: splitTags(d.tags), created: note?.created || now, modified: Date.now(), ...(note?.source ? {source: note.source} : {})});
  const prev = h('div.prev');
  function paint() {
    const [, name, text, path] = X.typeOf(d.type), dirs = X.dirsFor(d.type);
    typeBtn.replaceChildren(X.icon(path), h('span', null, h('b', null, name), h('small', null, text))); typeBtn.dataset.k = d.type;
    dirRow.hidden = !dirs;
    if (dirs) { dir.replaceChildren(...['forward', 'back', 'both'].map((v, i) => h('option', {value: v}, dirs[i]))); dir.value = X.dirOf(d); }
    tagRow?.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', splitTags(d.tags).includes(b.dataset.t)));
    const n = shape(), nums = E.ords(n), any = !X.empty(d.front) || !X.empty(d.back) || !!n.data && !!C.summary(n).b;
    side = Math.max(0, Math.min(side, nums.length - 1));
    const deck = S.decks.get(d.deckId), card = {...E.newCard(n.id, d.deckId, nums[side] ?? (d.type === 'cloze' ? 1 : 0), now, 0)}, q = h('div.txt'), a = h('div.txt');
    if (any) { C.render(q, n, card, 'front'); C.render(a, n, card, 'back'); }
    const step = k => btn(k < 0 ? '‹' : '›', () => { side = (side + k + nums.length) % nums.length; paint(); }, 'sq', {'aria-label': k < 0 ? 'Card before' : 'Next card'});
    prev.replaceChildren(h('div.row', null, h('h3.grow', null, 'Preview'), nums.length > 1 ? h('div.row.stepper', {role: 'group', 'aria-label': 'Card shown'}, step(-1), h('span', null, `Card ${side + 1} of ${nums.length}`), step(1)) : null),
      h('div.sheet', null, h('header', {style: {'--c': deckColour(deck)}}, h('span.dot'), deck ? leaf(deck.name) : 'No deck'), h('div.in.ruled', null, any ? [q, h('hr'), a] : h('p', {style: {color: 'var(--pendim)'}}, 'Your card appears here as you type.'))));
  }
  let pt;
  function ch() {
    err.hidden = true; onchange?.(); clearTimeout(pt);
    pt = setTimeout(() => { paint(); const x = duplicates(shape(), note?.id); dup.hidden = !x; if (x) dup.replaceChildren(`You already have a card with this ${d.type === 'cloze' ? 'text' : 'front'} in ${deckLabel(S.decks.get(x.deckId))}.`); }, 90);
  }
  let busy = false;
  async function submit() {
    if (busy) return;
    const was = keyboardOpen(), bad = (t, x) => { err.textContent = t; err.hidden = false; if (x) focusText(x.ta, was); err.scrollIntoView({block: 'center'}); };
    busy = true;
    if (jobs.size) { bad('Waiting for the photo.'); while (jobs.size) await Promise.all([...jobs]); err.hidden = true; if (area.querySelector('.thumbs .bad')) { busy = false; return bad('A photo was not added. Try it again, or remove it first.'); } }
    const n = shape(), wrong = E.problem(n);
    if (wrong) { busy = false; return bad(wrong, X.empty(d.front) && d.type !== 'occlusion' || d.type === 'cloze' ? F : ['basic', 'reversed', 'typed', 'concept', 'descriptor'].includes(d.type) && X.empty(d.back) ? B : null); }
    if (!note) n.id = id('n');
    const old = note ? cardsOf(note.id) : [], r = makeCards(n, old, Date.now(), old[0]?.pos ?? nextPos());
    const ok = await save([{t: 'notes', put: [n]}, {t: 'cards', put: r.put, del: r.del}], {back: note ? 'Edit undone.' : 'Card removed.', card: view === 'study' ? ses?.cur || undefined : undefined}, 'The card was not saved. Your text is still here.');
    busy = false;
    if (ok) onsave(n, r, was);
  }
  const el = h('div.edit', null, h('div.form', null,
    h('div.two', null, h('div.field', null, h('label', {htmlFor: 'edeck'}, 'Deck'), deckSel), h('div.field', null, h('label', {htmlFor: 'etype'}, 'Type'), typeBtn), dirRow),
    tools, area, hintRow, h('div.field', null, h('label', {htmlFor: 'etags'}, 'Tags'), tags, tagRow), err), prev);
  el.addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey)) return;
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); submit(); }
    else if (e.shiftKey && e.key.toLowerCase() === 'c') { e.preventDefault(); if (d.type !== 'cloze') { const s = [F.ta.selectionStart, F.ta.selectionEnd]; setType('cloze'); F.ta.focus(); F.ta.setSelectionRange(...s); } useTool(F.ta, 'cloze'); }
    else if (!e.shiftKey && 'bi'.includes(e.key.toLowerCase()) && e.target.tagName === 'TEXTAREA') { e.preventDefault(); useTool(e.target, 't', e.key.toLowerCase()); }
  });
  build(); paint(); if (!X.empty(d.front)) ch();
  return {el, submit, focus: was => focusText(d.type === 'descriptor' && X.empty(d.descriptor.concept) ? $('econcept') : F.ta, was), clear(was) { X.cleared(d); built = ''; build(); dup.hidden = true; clearTimeout(pt); paint(); focusText(F.ta, was); }};
}
function viewAdd() {
  if (!S.decks.size) return main.replaceChildren(h('div.nothing', null, h('h2', null, 'Add a deck first'), h('p', {style: {margin: '8px 0 20px'}}, 'Cards live in decks, so you need at least one.'), h('div.row', {style: {'justify-content': 'center'}}, btn('Add deck', () => deckDialog(), 'main.big'))));
  const d = draft(); let n = 0;
  const said = h('span.dim.grow', {role: 'status'});
  const ed = editor(d, {onchange: keepDraft, onsave(x, r, was) { n++; ed.clear(was); if (touch()) scrollTo(0, 0); keepDraft(); said.textContent = `${n === 1 && r.put.length === 1 ? 'Card added' : r.put.length > 1 ? `${r.put.length} cards added` : 'Card added'}. ${pl(n, 'note')} this time.`; }});
  main.replaceChildren(h('div.pagehead', null, h('h2', null, 'Add cards'), h('div.row', null, photoBtn(), btn('Import', () => importDialog()))), ed.el);
  ed.el.firstChild.append(h('div.row.savebar', null, btn('Add card', ed.submit, 'main.big', {title: 'Ctrl+Enter', id: 'eadd'}), said));
  ed.focus();
}
function editDialog(note) {
  if (!note) return;
  const base = {deckId: note.deckId, tags: (note.tags || []).join(' '), ...X.fromNote(note)};
  const d = editDrafts.get(note.id) || base, start = JSON.stringify(base), restored = d !== base;
  const ed = editor(d, {note, onchange() { JSON.stringify(d) === start ? editDrafts.delete(note.id) : editDrafts.set(note.id, d); }, onsave() { editDrafts.delete(note.id); dlg.close(); render(); toast('Saved.'); }});
  const dlg = dialog('Edit card', [restored && h('p.warn', null, 'These are changes you had not saved yet. ', btn('Go back to the saved card', () => { editDrafts.delete(note.id); dlg.close(); editDialog(S.notes.get(note.id)); }, 'link')), ed.el],
    [btn('Delete note', async () => { if (await deleteNotes([note])) dlg.close(); }), h('span.grow'), btn('Close', () => dlg.close()), btn('Save', ed.submit, 'main', {title: 'Ctrl+Enter', id: 'esave'})], {wide: true, onclose() { if (view === 'study' && ses?.cur) ($('r' + (ses.suggest || 3)) || (!touch() && $('typed')) || $('show'))?.focus({preventScroll: true}); }});
  ed.focus();
}

/* browse */
const bq = {text: '', sort: 'new', sel: new Set, top: 0, anchor: null};
const CHIPS = [['Due', 'is:due'], ['New', 'is:new'], ['Learning', 'is:learn'], ['Suspended', 'is:suspended'], ['Tricky', 'is:leech'], ['Flagged', 'flag:1', 'flags']];
const plainC = new WeakMap;
// One line of readable text for lists: LaTeX commands become the signs they stand for.
const SIGNS = {alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', Delta: 'Δ', theta: 'θ', lambda: 'λ', mu: 'μ', nu: 'ν', pi: 'π', rho: 'ρ', sigma: 'σ', phi: 'φ', omega: 'ω', Omega: 'Ω', epsilon: 'ε', varepsilon: 'ε', times: '×', div: '÷', cdot: '·', pm: '±', infty: '∞', int: '∫', sum: 'Σ', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', to: '→', rightarrow: '→', Rightarrow: '⇒', in: '∈', degree: '°', circ: '°', partial: '∂', nabla: '∇', ldots: '...', dots: '...', prime: "'", sqrt: '√'};
function tidy(t) {
  if (!/[\\$]/.test(t)) return t;
  return t.replace(/\\\\/g, '; ').replace(/\\[()[\]]/g, '').replace(/\\(?:begin|end)\{\w+\}/g, ' ').replace(/\\(?:left|right|[bB]igg?[lr]?|displaystyle|limits)(?![a-zA-Z])|\\[,;:! ]/g, ' ').replace(/(^|[^\\])&/g, '$1 ').replace(/\\operatorname\s*\{(\w+)\}/g, ' $1 ')
    .replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, (m, a, b) => (/^\\?\w+$/.test(a) ? a : `(${a})`) + '/' + (/^\\?\w+$/.test(b) ? b : `(${b})`) + ' ')
    .replace(/\\(?:ce|pu|text|mathrm|mathbf|mathbb|operatorname|vec|overline|bar|hat|boxed)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\([a-zA-Z]+)/g, (m, w) => SIGNS[w] ?? ` ${w} `).replace(/[_^]\{(\w)\}/g, m => m[0] + m[2]).replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
}
function plainOf(n) { let p = plainC.get(n); if (!p) { const s = C.summary(n); p = {f: tidy(s.f) || 'No text', b: tidy(s.b)}; plainC.set(n, p); } return p; }
function cardState(n, now) {
  const cs = cardsOf(n.id); if (!cs.length) return '';
  if (cs.every(c => c.suspended)) return 'Suspended';
  const live = cs.filter(c => !c.suspended).sort((a, b) => a.due - b.due), c = live.find(x => x.state) || live[0];
  if (c.state === 0) return 'New';
  if (c.state !== 2) return 'Learning';
  const at = Math.max(c.due, c.buriedUntil || 0), days = Math.round((E.dayStart(at, cfg()) - E.dayStart(now, cfg())) / DAY);
  return days <= 0 ? 'Due now' : days === 1 ? 'Due tomorrow' : days < 60 ? `In ${days} days` : `In ${Math.round(days / 30.4)} months`;
}
function viewBrowse() {
  let list = [], t; const H = 60, now = Date.now();
  const q = h('input', {type: 'text', id: 'bq', value: bq.text, placeholder: 'Search your cards', 'aria-label': 'Search', autocomplete: 'off', spellcheck: false, oninput() { bq.text = q.value; clearTimeout(t); t = setTimeout(() => { bq.top = 0; run(); }, 120); }});
  const sort = h('select', {'aria-label': 'Sort', onchange() { bq.sort = sort.value; run(); }}, [['new', 'Newest first'], ['old', 'Oldest first'], ['az', 'A to Z'], ['due', 'Due soonest']].map(([v, x]) => h('option', {value: v}, x)));
  sort.value = bq.sort;
  const deckOpts = h('select', {'aria-label': 'Deck', onchange() { const v = deckOpts.value; q.value = bq.text = (strip(/-?deck:("[^"]*"|\S+)/g) + (v ? ` deck:"${v}"` : '')).trim(); bq.top = 0; run(); }}, h('option', {value: ''}, 'All decks'), ordered().map(d => h('option', {value: d.name}, deckLabel(d))));
  const strip = re => bq.text.replace(re, '').replace(/\s+/g, ' ').trim();
  const chips = h('div.chips', {role: 'group', 'aria-label': 'Filters'}, CHIPS.map(([label, term, special]) => btn(label, e => {
    if (special) return menu(e.currentTarget, [['Any flag', () => set(FLAGRE, '-flag:0')], ...FLAGS.slice(1).map(([n], i) => [n, () => set(FLAGRE, 'flag:' + (i + 1))]), '-', ['Do not filter', () => set(FLAGRE, '')]]);
    const on = has(term); set(/(^|\s)is:\w+/g, on ? '' : term);
  }, '', {'data-term': term, 'aria-haspopup': special ? 'menu' : null})));
  const FLAGRE = /(^|\s)-?flag:\d/g, has = term => bq.text.split(/\s+/).includes(term);
  const set = (re, add) => { q.value = bq.text = (strip(re) + ' ' + add).trim(); bq.top = 0; run(); };
  const box = h('div.list', {tabIndex: 0, role: 'group', 'aria-label': 'Cards', onscroll() { bq.top = box.scrollTop; draw(); }}), bulk = h('div.bulk');
  let first = -1, lastN = -1;
  function run() {
    try { list = E.search(S, bq.text); } catch (e) { list = []; console.error(e); }
    const due = n => { let m = Infinity; for (const c of cardsOf(n.id)) if (!c.suspended && c.state) m = Math.min(m, c.due); return m; };
    if (bq.sort === 'az') { const co = new Intl.Collator(undefined, {numeric: true}); list = [...list].sort((a, b) => co.compare(plainOf(a).f, plainOf(b).f)); }
    else if (bq.sort === 'due') { const m = new Map(list.map(n => [n, due(n)])); list = [...list].sort((a, b) => m.get(a) === m.get(b) ? 0 : m.get(a) - m.get(b)); }
    else list = [...list].sort((a, b) => (b.created - a.created) * (bq.sort === 'old' ? -1 : 1));
    const inList = new Set(list.map(n => n.id)); for (const i of bq.sel) if (!inList.has(i)) bq.sel.delete(i);
    chips.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.term === 'flag:1' ? /(^|\s)-?flag:\d/.test(bq.text) : has(b.dataset.term)));
    const dm = bq.text.match(/(?:^|\s)deck:(?:"([^"]*)"|(\S+))/), dn = dm ? dm[1] ?? dm[2] : ''; deckOpts.value = [...S.decks.values()].some(d => d.name === dn) ? dn : '';
    space.style.height = list.length * H + 'px';
    empty.hidden = !!list.length;
    empty.replaceChildren(h('h3', null, S.notes.size ? 'No cards match' : 'No cards yet'), h('p', {style: {margin: '4px 0 16px'}}, S.notes.size ? 'Try fewer words, or clear the filters.' : 'Cards you add or import show up here.'), S.notes.size ? btn('Clear search', () => { q.value = bq.text = ''; run(); focusText(q); }, 'main') : btn('Add a card', () => go('add'), 'main'));
    box.scrollTop = bq.top; first = -1; draw(); bar();
  }
  const space = h('div'), rows = h('div'), empty = h('div.nothing', {hidden: true});
  box.append(space, rows, empty);
  function draw(force) {
    const from = Math.max(0, Math.floor(box.scrollTop / H) - 6), to = Math.min(list.length, from + Math.ceil(box.clientHeight / H) + 12);
    if (!force && from === first && to === lastN) return;
    const at = document.activeElement?.closest?.('.item')?.dataset.i, tag = document.activeElement?.tagName;
    first = from; lastN = to;
    rows.replaceChildren(...list.slice(from, to).map((n, k) => {
      const i = from + k, p = plainOf(n), d = S.decks.get(n.deckId), on = bq.sel.has(n.id), f = cardsOf(n.id).find(c => c.flag)?.flag, cs = cardsOf(n.id).length;
      return h('div.item' + (on ? '.sel' : ''), {style: {top: i * H + 'px'}, 'data-i': i, onclick(e) { if (e.target.closest('input')) return; if (e.shiftKey || e.ctrlKey || e.metaKey) pick(i, e.shiftKey); else editDialog(n); }},
        h('input', {type: 'checkbox', checked: on, 'aria-label': 'Select ' + p.f.slice(0, 80), onclick(e) { pick(i, e.shiftKey); }}),
        h('div.t', null, btn(p.f.slice(0, 200)), h('span', null, p.b.slice(0, 200) || (n.type === 'cloze' ? pl(cs, 'hidden part') : ''))),
        f ? flag(f) : null,
        h('div.d', {style: {'--c': deckColour(d)}, title: deckLabel(d)}, h('span.dot'), h('span', null, d ? leaf(d.name) : '')),
        h('div.s', null, cardState(n, now), n.type !== 'basic' ? h('div.kindof', null, X.typeOf(n.type)[1]) : null));
    }));
    if (at != null) rows.querySelector(`[data-i="${at}"] ${tag === 'INPUT' ? 'input' : 'button'}`)?.focus({preventScroll: true});
  }
  function pick(i, range) {
    const n = list[i], on = !bq.sel.has(n.id);
    if (range && bq.anchor != null) for (let k = Math.min(i, bq.anchor); k <= Math.max(i, bq.anchor); k++) list[k] && bq.sel.add(list[k].id);
    else on ? bq.sel.add(n.id) : bq.sel.delete(n.id);
    bq.anchor = i; draw(true); bar();
  }
  const picked = () => [...bq.sel].map(i => S.notes.get(i)).filter(Boolean), pcards = () => picked().flatMap(n => cardsOf(n.id));
  async function bulkSave(ops, text, back) { if (await save(ops, {back})) { run(); undoToast(text); } }
  function bar() {
    const n = bq.sel.size, all = h('input', {type: 'checkbox', checked: n > 0 && n === list.length, indeterminate: n > 0 && n < list.length, onclick() { if (n === list.length) bq.sel.clear(); else list.forEach(x => bq.sel.add(x.id)); draw(true); bar(); }});
    const cards = x => pl(x, 'note');
    bulk.replaceChildren(h('label' + (n ? '.on' : ''), null, all, n ? `${num(n)} selected` : cards(list.length)), ...(n ? [
      btn('Move', () => moveDialog()),
      btn('Tags', () => tagDialog()),
      btn('Flag', e => menu(e.currentTarget, FLAGS.map(([t], i) => [t, () => bulkSave([{t: 'cards', put: pcards().map(c => ({...c, flag: i}))}], `${cards(n)} changed.`, 'Flags changed back.')]))),
      btn('Suspend', e => menu(e.currentTarget, [['Suspend', () => bulkSave([{t: 'cards', put: pcards().map(c => ({...c, suspended: true}))}], `${cards(n)} suspended.`, 'Suspended cards are back.')], ['Bring back', () => bulkSave([{t: 'cards', put: pcards().map(c => ({...c, suspended: false, buriedUntil: 0}))}], `${cards(n)} brought back.`, 'Suspended again.')]])),
      btn('Reset progress', () => { let p = nextPos(); const at = Date.now(); bulkSave([{t: 'cards', put: pcards().map(c => ({...E.newCard(c.noteId, c.deckId, c.ord, at, p++), id: c.id, flag: c.flag, created: c.created}))}], `${cards(n)} set back to new.`, 'Progress restored.'); }),
      btn('Delete', () => deleteNotes(picked()))] : []));
  }
  function moveDialog() {
    const n = bq.sel.size, sel = h('select', {'aria-label': 'Deck'}, ordered().map(d => h('option', {value: d.id}, deckLabel(d))));
    const dlg = dialog(`Move ${pl(n, 'note')}`, sel, [btn('Cancel', () => dlg.close()), btn('Move', async () => { const to = sel.value; const ops = [{t: 'notes', put: picked().map(x => ({...x, deckId: to}))}, {t: 'cards', put: pcards().map(c => ({...c, deckId: to}))}]; dlg.close(); await bulkSave(ops, `${pl(n, 'note')} moved to ${leaf(S.decks.get(to).name)}.`, 'Moved back.'); }, 'main')]);
    sel.focus();
  }
  function tagDialog() {
    const n = bq.sel.size, add = h('input', {id: 'tadd', placeholder: 'Separate with spaces', autocomplete: 'off'}), rem = h('input', {id: 'trem', placeholder: 'Separate with spaces', autocomplete: 'off'}), have = new Map;
    picked().forEach(x => (x.tags || []).forEach(t => have.set(t, (have.get(t) || 0) + 1)));
    const ok = async e => { e?.preventDefault(); const a = splitTags(add.value), r = new Set(splitTags(rem.value)); if (!a.length && !r.size) return dlg.close(); const at = Date.now(), put = picked().map(x => ({...x, tags: [...new Set([...(x.tags || []).filter(t => !r.has(t)), ...a])], modified: at})); dlg.close(); await bulkSave([{t: 'notes', put}], `Tags changed on ${pl(n, 'note')}.`, 'Tags changed back.'); };
    const dlg = dialog(`Tags on ${pl(n, 'note')}`, h('form.form', {onsubmit: ok}, h('div.field', null, h('label', {htmlFor: 'tadd'}, 'Add'), add), h('div.field', null, h('label', {htmlFor: 'trem'}, 'Remove'), rem, have.size ? h('div.tags', null, [...have.keys()].slice(0, 20).map(t => btn(t, () => { rem.value = [...new Set([...splitTags(rem.value), t])].join(' '); }))) : null), h('button', {type: 'submit', hidden: true})), [btn('Cancel', () => dlg.close()), btn('Change tags', ok, 'main')]);
    focusText(add);
  }
  box.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'a') { e.preventDefault(); list.forEach(x => bq.sel.add(x.id)); draw(true); bar(); return; }
    if (e.key === 'Delete' && bq.sel.size) { e.preventDefault(); deleteNotes(picked()); return; }
    const d = {ArrowDown: 1, ArrowUp: -1}[e.key]; if (!d) return;
    e.preventDefault();
    const cur = +(document.activeElement.closest('.item')?.dataset.i ?? first + 5), i = Math.max(0, Math.min(list.length - 1, document.activeElement === box ? Math.ceil(box.scrollTop / H) : cur + d));
    if (i * H < box.scrollTop) box.scrollTop = i * H; else if ((i + 1) * H > box.scrollTop + box.clientHeight) box.scrollTop = (i + 1) * H - box.clientHeight;
    draw(true); rows.querySelector(`[data-i="${i}"] button`)?.focus({preventScroll: true});
  });
  main.replaceChildren(h('div.pagehead', null, h('h2', null, 'Browse')), h('div.bsearch', {role: 'search'}, q, deckOpts, sort), chips, bulk, box);
  const ro = new ResizeObserver(() => draw(true)); ro.observe(box); leave = () => { ro.disconnect(); clearTimeout(t); };
  run();
}

/* stats */
let statDeck = '';
function tipOn(root) {
  const t = $('tip');
  root.addEventListener('pointermove', e => { const x = e.target.closest('[data-tip]'); if (!x) return t.hidden = true; t.textContent = x.dataset.tip; t.hidden = false; const w = t.offsetWidth; t.style.left = Math.max(8, Math.min(e.clientX - w / 2, innerWidth - w - 8)) + 'px'; t.style.top = (e.clientY - t.offsetHeight - 14 < 8 ? e.clientY + 20 : e.clientY - t.offsetHeight - 14) + 'px'; });
  root.addEventListener('pointerleave', () => t.hidden = true);
}
const table = (heads, rows) => h('details.tab', null, h('summary', null, 'Show as a table'), h('div', null, h('table', null, h('thead', null, h('tr', null, heads.map(x => h('th', null, x)))), h('tbody', null, rows.map(r => h('tr', null, r.map(x => h('td', null, String(x)))))))));
function viewStats() {
  const now = Date.now(); if (statDeck && !S.decks.has(statDeck)) statDeck = '';
  const s = E.stats(S, statDeck ? E.deckAndChildren(S.decks, statDeck) : null, now);
  const pickD = h('select', {'aria-label': 'Deck', id: 'sdeck', style: {width: 'auto', 'max-width': '240px'}, onchange() { statDeck = pickD.value; render(); $('sdeck').focus(); }}, h('option', {value: ''}, 'All decks'), ordered().map(d => h('option', {value: d.id}, deckLabel(d)))); pickD.value = statDeck;
  const tile = (t, v, unit, sub) => h('div.tile', null, h('span.t', null, t), h('b', null, v, unit && h('small', null, ' ' + unit)), h('span', null, sub));
  const ret = s.retention.total ? Math.round(s.retention.rate * 100) : null;
  // heatmap: whole weeks, Monday first
  const days = s.days, dow = t => (new Date(t).getDay() + 6) % 7, lead = days.length ? dow(days[0].day) : 0, max = Math.max(...days.map(d => d.count), 0), step = Math.max(max, 20) / 4;
  const g = h('div.g', {role: 'img', 'aria-label': `Reviews on each day of the last year. ${pl(days.reduce((a, d) => a + d.count, 0), 'review')} on ${pl(days.filter(d => d.count).length, 'day')}.`});
  ['Mon', '', 'Wed', '', 'Fri', '', ''].forEach((x, i) => x && g.append(h('span', {style: {'grid-area': `${i + 2}/1`}}, x)));
  let month = -1, lastCol = -9;
  days.forEach((d, i) => { const col = Math.floor((i + lead) / 7) + 2; if (col > 54) return; const D = new Date(d.day), row = dow(d.day) + 2;
    if (D.getMonth() !== month) { month = D.getMonth(); if (col - lastCol > 2 && col < 53) { g.append(h('span', {style: {'grid-area': `1/${col}/2/span 2`}}, D.toLocaleDateString([], {month: 'short'}))); lastCol = col; } }
    g.append(h('i' + (d.count ? '.l' + Math.min(4, Math.ceil(d.count / step)) : ''), {style: {'grid-area': `${row}/${col}`}, 'data-tip': `${dayName(d.day)}: ${d.count ? pl(d.count, 'review') : 'nothing studied'}`})); });
  const months = new Map; days.forEach(d => { const k = dayName(d.day, {month: 'long', year: 'numeric'}), m = months.get(k) || [0, 0]; m[0] += d.count; m[1] += d.count ? 1 : 0; months.set(k, m); });
  const heat = h('div.heat', {tabIndex: 0, 'aria-label': 'Last year, scrolls sideways'}, g);
  // forecast
  const fc = s.forecast, fm = Math.max(...fc.map(f => f.count), 1), nice = [4, 8, 12, 20, 40, 60, 80, 100, 160, 200, 300, 400, 600, 800, 1000, 1600, 2000, 4000, 8000, 10000, 20000, 50000].find(x => x >= fm) || fm, total = fc.reduce((a, f) => a + f.count, 0);
  const cols = h('div.cols', {role: 'img', 'aria-label': `Cards due over the next 30 days, ${num(total)} in all.`}, [0, .5, 1].map(f => h('div.gl', {style: {bottom: f * 100 + '%'}})), h('div.ax', null, [0, .5, 1].map(f => h('span', {style: {top: (1 - f) * 100 + '%'}}, num(nice * f)))),
    fc.map((f, i) => h('div.c', {'data-tip': `${i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : dayName(f.day)}: ${pl(f.count, 'card')}`}, f.count ? h('i', {style: {height: `max(3px,${f.count / nice * 100}%)`}}) : null)));
  const colx = h('div.colx', {'aria-hidden': 'true'}, h('span'), fc.map((f, i) => h('span', null, i % 7 === 0 && i < 28 ? i ? dayName(f.day, {day: 'numeric', month: 'short'}) : 'Today' : '')));
  const SC = [['New', 'new', 'light-dark(#e0a100,#c39500)', 'Not studied yet'], ['Learning', 'learning', 'light-dark(#c2410c,#c4443f)', 'In their first steps'], ['Young', 'young', 'light-dark(#5d7de6,#7c98f6)', 'Coming back within 21 days'], ['Known well', 'mature', 'light-dark(#2f49b8,#4b64d6)', 'Waiting 21 days or more'], ['Suspended', 'suspended', 'light-dark(#8b8f9c,#8f8a7c)', 'Taken out for now']], tot = SC.reduce((a, x) => a + s.states[x[1]], 0);
  main.replaceChildren(h('div.pagehead', null, h('h2', null, 'Stats'), pickD),
    h('div.tiles', null,
      tile('Streak', num(s.streak.current), s.streak.current === 1 ? 'day' : 'days', `Best is ${pl(s.streak.best, 'day')}`),
      tile('Today', num(s.today.count), s.today.count === 1 ? 'review' : 'reviews', s.today.count ? mins(s.today.ms).replace(/^u/, 'U') : 'Nothing yet'),
      tile('Remembered', ret == null ? 'No data' : ret + '%', '', ret == null ? 'Needs a few days of reviews' : `Last 30 days, aim is ${Math.round(cfg().retention * 100)}%`),
      tile('Cards', num(tot), '', `${num(s.states.mature)} known well`)),
    h('section.panel', null, h('header', null, h('h3', null, 'Last year')), h('div.plot', null, heat, h('div.legend', null, h('span', null, 'Fewer ', h('i'), h('i.l1'), h('i.l2'), h('i.l3'), h('i.l4'), ' More')), table(['Month', 'Reviews', 'Days studied'], [...months].reverse().map(([k, m]) => [k, num(m[0]), m[1]])))),
    h('div.pair', null,
      h('section.panel', null, h('header', null, h('h3', null, 'Next 30 days'), h('p', null, total ? `${pl(total, 'review')} coming up, about ${num(total / 30) === '0' ? 'one or fewer' : num(total / 30)} a day` : 'Nothing scheduled yet')), h('div.plot', null, cols, colx, table(['Day', 'Cards due'], fc.map(f => [dayName(f.day), num(f.count)])))),
      h('section.panel', null, h('header', null, h('h3', null, 'Your cards')), h('div.plot', null, h('div.states', {'aria-hidden': 'true'}, SC.filter(x => s.states[x[1]]).map(x => h('i', {style: {'--c': x[2], flex: s.states[x[1]]}, 'data-tip': `${x[0]}: ${num(s.states[x[1]])}`}))),
        h('ul.stlist', null, SC.map(x => h('li', {style: {'--c': x[2]}, title: x[3]}, h('span.dot'), h('span', null, x[0]), h('b', null, num(s.states[x[1]])))))))));
  heat.scrollLeft = 1e6; main.querySelectorAll('.panel').forEach(tipOn);
}

/* settings */
async function setPref(put) { const ok = await save([{t: 'settings', put}], null, 'The setting was not saved.'); if (ok) theme(); else render(); return ok; }
function viewSettings() {
  const c = cfg(), stepRe = /^\s*(\d+(\.\d+)?\s*[smhd]\s*)*$/i;
  const row = (label, ctl, small, i) => h('div.set', null, i ? h('label', {htmlFor: i}, label) : h('span.lab', null, label), ctl, small && h('small', null, small));
  const number = (k, max) => h('input', {id: 's-' + k, type: 'number', min: 0, max, value: c[k], onchange(e) { const v = e.target.value === '' ? c[k] : Math.max(0, Math.min(max, Math.round(+e.target.value))); e.target.value = v; setPref({[k]: v}); }});
  const steps = k => h('input.wide', {id: 's-' + k, value: c[k], autocomplete: 'off', onchange(e) { const v = e.target.value.trim(); if (!stepRe.test(v)) { toast('Write steps like 1m 10m 1d. The old steps are still in use.', {bad: true}); e.target.value = cfg()[k]; return; } setPref({[k]: v.toLowerCase().replace(/(\d)\s+([smhd])/g, '$1$2').replace(/([smhd])(?=\d)/g, '$1 ')}); }});
  const seg = (k, opts, label) => { const s = h('div.seg', {role: 'group', 'aria-label': label}, opts.map(([v, t]) => btn(t, async () => { if (await setPref({[k]: v})) s.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === v)); }, '', {'data-v': v, 'aria-pressed': String(c[k] === v)}))); return s; };
  const out = h('output', null, Math.round(c.retention * 100) + '%'), range = h('input', {id: 's-ret', type: 'range', min: 80, max: 97, step: 1, value: Math.round(c.retention * 100), oninput() { out.textContent = range.value + '%'; }, onchange() { setPref({retention: +range.value / 100}); }});
  const start = h('select', {id: 's-start', onchange() { setPref({dayStart: +start.value}); }}, [0, 1, 2, 3, 4, 5, 6].map(x => h('option', {value: x}, x ? x + ' am' : 'Midnight'))); start.value = c.dayStart;
  const backs = h('ul.backs', null, h('li.dim', null, 'Looking for backups'));
  Promise.resolve(db.listAutoBackups()).then(l => backs.replaceChildren(...(l.length ? l.map(b => h('li', null, h('span', null, dayName(b.at, {weekday: 'short', day: 'numeric', month: 'short'}) + ', ' + clock(b.at), h('div.dim', null, (b.size / 1048576 < .1 ? 'Under 0.1' : (b.size / 1048576).toFixed(1)) + ' MB')), btn('Restore', () => confirmRestore(b), '', {'aria-label': 'Restore backup from ' + dayName(b.at)}))) : [h('li.dim', null, 'The first one is made automatically.')]))).catch(e => backs.replaceChildren(h('li', null, say(e))));
  const run = (label, f) => { const b = btn(label, async () => { b.disabled = true; try { await f(); } catch (e) { fail(label + ' did not work.', e); } b.disabled = false; }); return b; };
  main.replaceChildren(h('div.pagehead', null, h('h2', null, 'Settings')), h('div.settings', null,
    h('section', null, h('h2', null, 'Each day'),
      row('New cards a day', number('newPerDay', 9999), 'Each new card adds about eight reviews over the next month. A deck can have its own number.', 's-newPerDay'),
      row('Reviews a day', number('revPerDay', 9999), '', 's-revPerDay'),
      row('A new day starts at', start, 'Studying past midnight still counts for the day before.', 's-start')),
    h('section', null, h('h2', null, 'Memory'),
      row('Aim to remember', h('div.rng', null, range, out), 'Higher means you see cards more often. 90% suits most people.', 's-ret'),
      row('Steps for new cards', steps('learnSteps'), 'How long before a new card is shown again on its first day.', 's-learnSteps'),
      row('Steps after forgetting', steps('relearnSteps'), '', 's-relearnSteps')),
    h('section', null, h('h2', null, 'Look'), row('Theme', seg('theme', [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']], 'Theme')), row('Text on cards', seg('cardSize', [['small', 'Small'], ['normal', 'Normal'], ['large', 'Large']], 'Text on cards'))),
    globalThis.Offline?.section(h, btn, dialog),
    h('section', null, h('h2', null, 'Bring cards in'), h('p', {style: {margin: '0 0 12px'}}, 'Anki decks keep their pictures and your progress. Lists from a spreadsheet or Quizlet work too. ' + (db.web || touch() ? '' : 'You can also drop a file anywhere in the window.')), h('div.row', null, btn('Import cards', () => importDialog(), 'main'))),
    h('section', null, h('h2', null, 'Keep it safe'), h('p', {style: {margin: '0 0 12px'}}, 'A backup is one file with every card, picture and review in it.'),
      h('div.row', {style: {'margin-bottom': '16px'}}, run('Save a backup', async () => { const r = await db.backup(); if (r) toast('Backup saved.'); }), run('Restore a backup', async () => { const r = await db.restore(); if (r) location.reload(); }), db.web ? null : run('Open data folder', () => db.openDataFolder())),
      h('h3', {style: {'margin-bottom': '6px'}}, 'Automatic backups'), backs),
    h('section', null, h('p.dim', null, 'Flashcards ' + (info.version || '') + (db.web ? '. ' + (globalThis.Offline?.about || 'Your cards are saved to your Claude account, and show up wherever you open this page.') : '. Everything stays on this computer.')))));
}
function confirmRestore(b) {
  const dlg = dialog('Go back to this backup?', h('p', null, `Your cards will be as they were on ${dayName(b.at, {weekday: 'long', day: 'numeric', month: 'long'})} at ${clock(b.at)}. What you have now is backed up first, so you can come back.`), [btn('Cancel', () => dlg.close()), btn('Restore', async e => { e.target.disabled = true; try { await db.restoreAuto(b.name); location.reload(); } catch (x) { e.target.disabled = false; fail('The backup was not restored.', x); } }, 'main')]);
}

function fromDesktop() {
  const go2 = btn('Choose the backup', async () => { go2.disabled = true; try { if (await db.restore()) return location.reload(); } catch (e) { fail('The backup was not opened.', e); } go2.disabled = false; }, 'main');
  const dlg = dialog('Bring cards from the Linux app', h('p', null, 'In the Linux app, open Settings and press Save a backup. Then choose that file here. It is easiest to do this on the computer; your phone will have the cards straight after.'), [btn('Cancel', () => dlg.close()), go2]);
}

/* cards from a photo (web version, when Claude can read pictures) */
let photoOK = false;
const photoBtn = () => btn('Make cards from a photo', photoCards, 'pcbtn', {hidden: !photoOK});
Promise.resolve(globalThis.PhotoCards?.available()).then(v => { photoOK = !!v; document.querySelectorAll('.pcbtn').forEach(b => { b.hidden = !v; }); }).catch(e => console.warn(e));
function photoCards() {
  const known = [draft().deckId, bq.lastTarget].find(i => S.decks.has(i));
  PhotoCards.open({decks: ordered().map(d => ({id: d.id, name: d.name})), deckId: known || ordered()[0]?.id, async onAdd(list, deckId) {
    const now = Date.now(), notes = [], cards = []; let pos = nextPos();
    list.forEach((x, i) => { const n = {id: id('n') + i, deckId, type: x.type, front: x.front || '', back: x.back || '', tags: x.tags || [], created: now + i, modified: now, ...(x.dir ? {dir: x.dir} : {}), ...(x.data ? {data: x.data} : {})}; if (E.problem(n)) return; notes.push(n); cards.push(...makeCards(n, [], now, pos++).put); });
    if (!notes.length) return false;
    if (!await save([{t: 'notes', put: notes}, {t: 'cards', put: cards}], {back: 'Cards removed.'}, 'The cards were not saved.')) return false;
    const e = undoStack[undoStack.length - 1];
    setTimeout(() => { if (view === 'decks') render(); toast(`${pl(cards.length, 'card')} added to ${leaf(S.decks.get(deckId).name)}.`, {action: 'Undo', run: () => undo(e)}); }, 60);
    return true;
  }});
}

/* import */
function importDialog() {
  const saved = local.get('paste') || '';
  const ta = h('textarea', {id: 'ptext', rows: 6, value: saved, placeholder: 'Question, then a tab or comma, then the answer. One card on each line.', oninput() { local.set('paste', ta.value || null); }});
  const dlg = dialog('Import cards', [
    h('div.form', null, h('h3', null, 'From a file'), h('p', null, 'Anki decks (.apkg or .colpkg), CSV and text files.'), h('div.row', null, btn('Choose a file', () => { dlg.close(); readImport(db.pickImport()); }, 'main', {id: 'pick'}))),
    h('div.form', null, h('label', {htmlFor: 'ptext'}, h('h3', null, 'Or paste a list')), ta)],
  [btn('Cancel', () => dlg.close()), btn('Preview the list', () => { if (!ta.value.trim()) return ta.focus(); dlg.close(); readImport(db.importText(ta.value), true); }, '', {id: 'pprev'})]);
}
async function readImport(p, pasted) {
  let r, wait, d; wait = setTimeout(() => { d = dialog('Reading the file', [h('p', null, 'Large decks can take a minute.'), h('div.spin', null, h('i'))], null, {busy: true}); }, 400);
  try { r = await p; } catch (e) { clearTimeout(wait); d?.close(); return fail('That could not be imported.', e); }
  clearTimeout(wait); d?.close();
  if (r) importPreview(r, pasted);
}
function importPreview(r, pasted) {
  const text = r.kind === 'text', st = {keep: true, type: 'basic', target: ''};
  if (!r.notes.length) return toast('No cards were found in there.', {bad: true});
  const seen = r.notes.filter(n => S.notes.has(n.id)).length, studied = r.cards.filter(c => c.state !== 0).length;
  const target = h('select', {id: 'itarget'}, text ? null : h('option', {value: ''}, 'Keep the decks as they are'), ordered().map(d => h('option', {value: d.id}, (text ? '' : 'Inside ') + deckLabel(d))), text ? h('option', {value: '+'}, 'A new deck') : null);
  const newName = h('input', {id: 'iname', placeholder: 'Name of the new deck', 'aria-label': 'Name of the new deck', value: pasted ? '' : (r.fileName || '').replace(/\.\w+$/, ''), hidden: !text || S.decks.size > 0});
  if (text && bq.lastTarget && S.decks.has(bq.lastTarget)) target.value = bq.lastTarget;
  target.onchange = () => { newName.hidden = target.value !== '+'; if (!newName.hidden) newName.focus(); };
  const keep = h('input', {type: 'checkbox', checked: true}), err = h('p.err', {role: 'alert', hidden: true});
  const seg = h('div.seg', {role: 'group', 'aria-label': 'Card type'}, [['basic', 'Basic'], ['reversed', 'Both ways'], ['typed', 'Type it']].map(([k, t]) => btn(t, () => { st.type = k; seg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.k === k)); }, '', {'data-k': k, 'aria-pressed': String(k === 'basic')})));
  const stat = (n, t) => h('div', null, h('b', null, num(n)), t);
  const per = new Map; r.notes.forEach(n => per.set(n.deckId, (per.get(n.deckId) || 0) + 1));
  const ok = btn(`Import ${pl(r.notes.length, 'note')}`, async () => {
    const dn = newName.value.trim();
    if (text && target.value === '+' && !dn) { err.textContent = 'Name the new deck.'; err.hidden = false; newName.focus(); return; }
    ok.disabled = true; ok.textContent = 'Importing';
    await new Promise(q => setTimeout(q, 30));
    try {
      const ops = importOps(r, {target: target.value, name: dn, keep: keep.checked, type: st.type});
      await commit(ops, {back: 'Import undone.'});
      if (text) { bq.lastTarget = ops[1].put[0]?.deckId; if (pasted) local.set('paste', null); }
      dlg.close(); go('decks'); undoToast(`${pl(r.notes.length, 'note')} imported.`);
    } catch (e) { ok.disabled = false; ok.textContent = 'Try again'; fail('Nothing was imported.', e); }
  }, 'main', {id: 'iok'});
  const smp = r.notes.slice(0, 8).map(n => plainOf(n));
  const dlg = dialog(text ? 'Check the list' : 'Check the import', [
    h('div.sum', null, stat(r.notes.length, 'notes'), r.cards.length !== r.notes.length && !text ? stat(r.cards.length, 'cards') : null, !text ? stat(r.decks.length, r.decks.length === 1 ? 'deck' : 'decks') : null, r.media ? stat(r.media, 'pictures and sounds') : null, studied ? stat(studied, 'already studied') : null),
    seen ? h('p.warn', null, `${pl(seen, 'note')} of these are already here. Their text is updated, and whichever progress is further along is kept.`) : null,
    r.warnings?.length ? h('div.warn', null, r.warnings.slice(0, 5).map(w => h('p', null, w)), r.warnings.length > 5 ? h('p', null, `And ${r.warnings.length - 5} more.`) : null) : null,
    h('ul.sample.sheet', {'aria-label': 'First few cards', tabIndex: 0}, smp.map(p => h('li', null, h('span', null, p.f.slice(0, 160)), h('span', null, p.b.slice(0, 160))))),
    h('div.field', null, h('label', {htmlFor: 'itarget'}, text ? 'Put them in' : 'Decks'), target, newName),
    text ? h('div.field', null, h('span', null, 'Card type'), seg) : null,
    !text && studied ? h('label.check', null, keep, h('span', null, h('b', null, 'Keep my progress'), h('small', null, 'Turn this off to learn every card from the start.'))) : null, err],
  [btn('Cancel', () => dlg.close()), ok]);
  ok.focus({preventScroll: true});
}
function importOps(r, o) {
  const now = Date.now(); let pos = nextPos();
  if (r.kind === 'text') {
    const decks = []; let to = o.target;
    if (to === '+' || !to) { const same = [...S.decks.values()].find(d => d.name.toLowerCase() === o.name.toLowerCase()), sub = SUBJECTS.find(s => s.name.toLowerCase() === o.name.toLowerCase()); if (same) to = same.id; else { to = id('d'); decks.push({id: to, name: o.name, subject: sub?.name || null, color: sub?.color || SWATCH[(S.decks.size + 5) % SWATCH.length], newPerDay: null, revPerDay: null, created: now}); } }
    const notes = r.notes.map(n => ({...n, deckId: to, type: n.type === 'basic' ? o.type : n.type})), cards = [], del = [];
    for (const n of notes) { const x = makeCards(n, cardsOf(n.id), now, pos++); cards.push(...x.put); del.push(...x.del); }
    return [{t: 'decks', put: decks}, {t: 'notes', put: notes}, {t: 'cards', put: cards, del}];
  }
  const into = o.target && S.decks.get(o.target), map = new Map, byName = new Map([...S.decks.values()].map(d => [d.name.toLowerCase(), d])), decks = [];
  for (const d of r.decks) {
    if (S.decks.has(d.id) && !into) { map.set(d.id, d.id); continue; }
    const name = into ? into.name + '::' + d.name : d.name, same = byName.get(name.toLowerCase());
    if (same) { map.set(d.id, same.id); continue; }
    const root = S.decks.size && byName.get(name.split('::')[0].toLowerCase()), sub = SUBJECTS.find(s => s.name.toLowerCase() === name.split('::')[0].toLowerCase());
    const row = {...d, name, color: into?.color || root?.color || sub?.color || d.color || SWATCH[5], subject: into?.subject ?? root?.subject ?? sub?.name ?? d.subject ?? null, newPerDay: d.newPerDay ?? null, revPerDay: d.revPerDay ?? null};
    decks.push(row); map.set(d.id, row.id); byName.set(name.toLowerCase(), row);
  }
  const notes = r.notes.map(n => ({...n, deckId: map.get(n.deckId) ?? n.deckId}));
  const cards = r.cards.map(c => {
    const deckId = map.get(c.deckId) ?? c.deckId, mine = S.cards.get(c.id);
    if (mine && (mine.reps >= c.reps || !o.keep)) return {...mine, deckId, ord: c.ord, noteId: c.noteId};
    return o.keep ? {...c, deckId, pos: c.pos ?? pos++} : {...E.newCard(c.noteId, deckId, c.ord, now, pos++), id: c.id, flag: c.flag || 0};
  });
  return [{t: 'decks', put: decks}, {t: 'notes', put: notes}, {t: 'cards', put: cards}, {t: 'reviews', put: o.keep ? r.reviews.map(v => ({...v, deckId: map.get(v.deckId) ?? v.deckId})) : []}];
}
let dragN = 0;
const fileDrag = e => e.dataTransfer?.types?.includes('Files');
addEventListener('dragenter', e => { if (fileDrag(e)) { dragN++; if (!e.target.closest?.('textarea')) $('drop').hidden = !!document.querySelector('dialog[open]'); } });
addEventListener('dragleave', e => { if (fileDrag(e) && --dragN <= 0) { dragN = 0; $('drop').hidden = true; } });
addEventListener('dragover', e => { if (fileDrag(e)) { e.preventDefault(); if (e.target.closest?.('textarea')) $('drop').hidden = true; } });
addEventListener('drop', e => {
  dragN = 0; $('drop').hidden = true; if (!fileDrag(e)) return; e.preventDefault();
  if (e.defaultPrevented && e.target.closest?.('.edit textarea') && [...e.dataTransfer.files].every(f => /^(image|audio)\//.test(f.type))) return;
  const f = e.dataTransfer.files[0]; if (!f) return;
  if (/\.(flashcards|zip)$/i.test(f.name)) return toast('That is a backup. Use Restore a backup in Settings.', {bad: true});
  if (!/\.(apkg|colpkg|csv|tsv|txt)$/i.test(f.name)) return toast('Drop an Anki deck, a CSV or a text file. Pictures go on the front or back of a card.', {bad: true});
  document.querySelectorAll('dialog[open]').forEach(d => d.close());
  readImport(Promise.resolve(db.pathOf(f)).then(p => db.importFile(p)));
});

/* keyboard */
function shortcuts() {
  const g = (t, l) => h('div', null, h('h3', {style: {'margin-bottom': '4px'}}, t), h('ul', null, l.map(([a, b]) => h('li', null, h('span', null, a), h('b', null, b)))));
  const d = dialog('Keyboard shortcuts', h('div.keys', null,
    g('Studying', [['Show the answer', 'Space or Enter'], ['Choose an answer', '1 to 9'], ['Again, Hard, Good, Easy', '1, 2, 3, 4'], ['Good', 'Space'], ['Show the hint', 'H'], ['Undo', 'Z or Ctrl+Z'], ['Edit card', 'E'], ['Put off until tomorrow', 'B'], ['Suspend', 'S'], ['Change the flag', 'F'], ['Scroll a long card', 'Up and Down'], ['Stop', 'Esc']]),
    g('Adding cards', [['Save the card', 'Ctrl+Enter'], ['Hide the selected words', 'Ctrl+Shift+C'], ['Bold, italic', 'Ctrl+B, Ctrl+I']]),
    g('Anywhere', [['Decks', 'D'], ['Add cards', 'A'], ['Browse', 'W'], ['Stats', 'T'], ['Study everything', 'S'], ['Search', '/ or Ctrl+F'], ['Undo', 'Ctrl+Z'], ['This list', '?']])), [btn('Close', () => d.close(), 'main')]);
  d.classList.add('mid');
  d.querySelector('footer button').focus();
}
addEventListener('keydown', e => {
  if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open],.menu')) return;
  const mod = e.ctrlKey || e.metaKey, k = e.key.length === 1 ? e.key.toLowerCase() : e.key, inText = typing(e.target);
  if (mod && k === 'f') { e.preventDefault(); if (view !== 'browse') { ses = null; go('browse'); } $('bq').focus(); $('bq').select(); return; }
  if (mod && k === 'z' && !e.shiftKey && (!inText || (e.target.id === 'typed' && !e.target.value))) { e.preventDefault(); if (!e.repeat) undo(); return; }
  if (e.altKey || mod) return;
  if (inText) {
    if (view === 'study' && e.target.id === 'typed' && k === 'Enter') { e.preventDefault(); reveal(); }
    else if (view === 'study' && k === 'Escape') { e.preventDefault(); $('show').focus(); }
    return;
  }
  if (k === '?') { e.preventDefault(); return shortcuts(); }
  if (view === 'study') { if (e.repeat && !k.startsWith('Arrow') && !k.startsWith('Page')) { if (k === ' ' || k === 'Enter') e.preventDefault(); return; } if (ses && studyKey(k, e)) e.preventDefault(); return; }
  if (e.repeat) return;
  const to = {d: 'decks', a: 'add', w: 'browse', t: 'stats'}[k];
  if (to) { e.preventDefault(); go(to); }
  else if (k === '/') { e.preventDefault(); go('browse'); $('bq').focus(); }
  else if (k === 's' && view === 'decks' && $('studyall')) { e.preventDefault(); study(null); }
});
// Buttons fire on keyup of Space; the study keys already handled it on keydown.
addEventListener('keyup', e => { if (view === 'study' && e.key === ' ' && (['show', 'r1', 'r2', 'r3', 'r4'].includes(e.target.id) || e.target.matches?.('.choice-opt'))) e.preventDefault(); });
$('help').onclick = shortcuts;

/* keep "today" honest while the window stays open */
let shownDay, shownAt = Date.now();
function refresh() {
  if (view !== 'decks' || document.querySelector('dialog[open],.menu')) return;
  const d = E.dayStart(Date.now(), cfg());
  if (d !== shownDay || Date.now() - shownAt > 55e3) { const f = document.activeElement, key = f?.getAttribute?.('aria-label') || f?.textContent; shownDay = d; shownAt = Date.now(); render(); if (key && f !== document.body) [...main.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent) === key)?.focus({preventScroll: true}); }
}

function dialogRecovered(r) {
  const d = dialog('Your cards were repaired', [h('p', null, r.backupAt ? `The card file was damaged, so the backup from ${dayName(r.backupAt, {weekday: 'long', day: 'numeric', month: 'long'})} at ${clock(r.backupAt)} was opened. Anything after that may be missing.` : 'The card file was damaged and there was no backup to open, so this is a fresh start.'), r.savedCopy ? h('p', null, 'The damaged file was kept in the data folder.') : null],
    [btn('Open data folder', () => db.openDataFolder()), btn('Continue', () => d.close(), 'main')]);
}

async function start() {
  try {
    const r = await db.load(); info = r.info || {};
    for (const t of ['decks', 'notes', 'cards']) S[t] = new Map(r[t].map(x => [x.id, x]));
    S.reviews = r.reviews.sort((a, b) => a.at - b.at); S.settings = r.settings || {};
  } catch (e) {
    console.error(e);
    return main.replaceChildren(h('div.nothing', null, h('h2', null, 'Your cards could not be opened'), h('p', {style: {margin: '8px auto 20px', 'max-width': '34em'}}, say(e) + (db.web ? '' : ' Nothing has been changed. The data folder holds your automatic backups.')), h('div.row', {style: {'justify-content': 'center'}}, btn('Try again', () => location.reload(), 'main'), db.web ? null : btn('Open data folder', () => db.openDataFolder()))));
  }
  index(); theme(); render(); badge();
  if (info.recovered) dialogRecovered(info.recovered);
  setInterval(refresh, 60e3); addEventListener('focus', refresh);
}
/* web version: changes from another device, and whether everything is saved */
db.onRemote?.(ops => {
  chain = chain.then(() => {
    apply(ops); S.reviews.sort((a, b) => a.at - b.at); badge();
    if (ops.some(o => o.t === 'settings')) theme();
    if (document.querySelector('dialog[open],.menu') || view === 'add' || view === 'settings') return;
    if (view === 'study') { const hit = ses?.cur && !ses.busy && ops.some(o => (o.t === 'cards' || o.t === 'notes') && [...(o.put || []).map(r => r.id), ...(o.del || [])].some(i => i === ses.cur || i === S.cards.get(ses.cur)?.noteId)) || ses?.cur && !S.cards.has(ses.cur); if (hit || !ses?.cur) { if (ses) ses.cur = null; render(); } return; }
    if (view === 'browse' && typing(document.activeElement)) return;
    render();
  }).catch(e => console.error(e));
});
db.onStatus?.((s, detail) => {
  const e = $('sync'); if (!e) return;
  e.className = s === 'full' || s === 'refused' || s === 'gone' ? 'bad' : '';
  e.textContent = detail && (s === 'saving' || s === 'opening') ? detail : {offline: 'Offline, will sync', full: 'Storage is full', refused: 'Not syncing', gone: 'Reload to sync'}[s] || '';
  const l = main.querySelector('.loading'); if (l && s === 'opening' && detail) l.textContent = detail;
});
addEventListener('store-note', e => toast(e.detail, {bad: true}));
addEventListener('unhandledrejection', e => fail('Something went wrong.', e.reason));
start();
})();
