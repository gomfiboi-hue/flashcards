/* Keeps rows the same on every device.
   Each device only ever writes its own documents: "segments" of rows, and one "head" that lists them. A row carries the
   time it was changed, and the newest one wins, so devices cannot overwrite each other. A change is first kept on this
   device (the outbox) and then sent, so a dropped connection loses nothing.
   Row: [table, id, stamp, value or null when deleted].
   Head: {v: goes up with each write, n: last segment number, a: the small segment that still gets rows, segs: {id: r}, at,
   gone: [segments that are no longer listed and are to be deleted], temp: true when the device cannot remember its name}.
   Segment: {r: goes up when it is rewritten, j: the rows as JSON}. */
globalThis.FlashSync = function (options) {
  'use strict';
  const {db, uid, onRemote, onStatus} = options;
  const base = `data/users/${uid}/app`, heads = db.collection(base + '/heads'), segs = db.collection(base + '/segs');
  const rows = new Map, seen = new Map, listed = new Set, headDocs = new Map;
  const SMALL = 24e3, BIG = 160e3, MAX = 24e4, STALE = 60 * 864e5, STALE_TEMP = 3 * 864e5, BATCH = 2000;
  const enc = new TextEncoder; // the size once stored; < > & are counted as if they were escaped, as some servers do
  const size = r => { const s = JSON.stringify(JSON.stringify(r)); let z = enc.encode(s).length + 2; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c === 60 || c === 62 || c === 38) z += 5; } return z; };
  const key = r => r[0] + ':' + r[1], sleep = ms => new Promise(r => setTimeout(r, ms));
  const rnd = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');
  const blank = () => ({v: 0, n: 0, a: null, segs: {}, gone: [], ...(idb ? {} : {temp: true})});
  let idb = null, dev = null, head = null, top = 0, leader = false, synced = false, live = false, over = false, beat = 0;

  /* this device */
  const req = q => new Promise((ok, no) => { q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
  function openIdb() {
    return new Promise(ok => {
      const t = setTimeout(() => ok(null), 4000);
      try {
        const q = indexedDB.open('flashcards-' + uid, 1);
        q.onupgradeneeded = () => { for (const s of ['kv', 'segs', 'backups']) q.result.createObjectStore(s); q.result.createObjectStore('out', {autoIncrement: true}); };
        q.onsuccess = () => { clearTimeout(t); q.result.onversionchange = () => q.result.close(); ok(q.result); }; q.onerror = () => { clearTimeout(t); ok(null); };
      } catch { clearTimeout(t); ok(null); }
    });
  }
  async function begin(stores, mode) { // browsers may close the connection, for example when storage is cleared
    try { return idb.transaction(stores, mode, {durability: 'strict'}); } catch (e) { if (e?.name !== 'InvalidStateError') throw e; const again = await openIdb(); if (!again) throw e; idb = again; return idb.transaction(stores, mode, {durability: 'strict'}); }
  }
  async function tx(stores, work) { // resolves once it is really on the disk
    const t = await begin(stores, 'readwrite');
    return new Promise((ok, no) => { let out; t.oncomplete = () => ok(out); t.onabort = t.onerror = () => no(t.error || new Error('This device has no room left to save.')); out = work(n => t.objectStore(n)); });
  }
  const read = async (s, k) => idb ? req((await begin(s, 'readonly')).objectStore(s).get(k)) : undefined;
  async function entries(s) { if (!idb) return []; const o = (await begin(s, 'readonly')).objectStore(s), [k, v] = await Promise.all([req(o.getAllKeys()), req(o.getAll())]); return k.map((x, i) => [x, v[i]]); }
  /* Changes that are still to be sent. The ones in `mem` could not be kept on this device. */
  const mem = new Map, memSegs = new Map; let memKey = 0;
  async function outbox(max = Infinity) { // the oldest ones, up to about `max` rows
    const out = [...mem].map(([k, l]) => ['m' + k, l]); if (!idb) return out;
    const o = (await begin('out', 'readonly')).objectStore('out').openCursor(); let n = 0;
    return new Promise((ok, no) => { o.onerror = () => no(o.error); o.onsuccess = () => { const c = o.result; if (!c || n >= max) return ok(out); out.push([c.key, c.value]); n += c.value.length; c.continue(); }; });
  }
  async function keep(list) {
    const parts = []; for (let i = 0; i < list.length; i += BATCH) parts.push(list.slice(i, i + BATCH));
    if (idb) try { await tx(['out'], s => { for (const p of parts) s('out').add(p); }); return null; } catch (e) { console.warn('outbox', e); }
    return parts.map(p => { mem.set(++memKey, p); return memKey; });
  }

  /* calls to the account, tried again when the connection is bad */
  const again = new Set(['unavailable', 'resource_exhausted', 'timeout']);
  async function call(f, {tries = 6, late = true} = {}) {
    for (let i = 0; ; i++) try {
      let t; const slow = new Promise((_, no) => { t = setTimeout(() => no({code: 'timeout', message: 'No answer.'}), 25e3); });
      try { const x = await Promise.race([f(), slow]); beat = Date.now(); return x; } finally { clearTimeout(t); }
    } catch (e) {
      if (i >= tries - 1 || !again.has(e?.code) || e.code === 'timeout' && (!late || i > 0) || navigator.onLine === false) throw e;
      await sleep(Math.min(600 * 2 ** i, 12e3) * (.7 + Math.random() * .6));
    }
  }
  /** Runs `work` on all, n at a time. After an error no new ones start, and it throws once the running ones are done. */
  async function pool(list, n, work) {
    let i = 0, bad = null;
    await Promise.all(Array.from({length: Math.min(n, list.length)}, async () => { while (i < list.length && !bad) try { await work(list[i++]); } catch (e) { bad ??= e || {}; } }));
    if (bad) throw bad;
  }

  /* merging */
  function merge(list, seg, changed) {
    for (const [t, id, u, v] of list) {
      const k = t + ':' + id, was = rows.get(k);
      if (u > top) top = u;
      if (was && was.u >= u) { if (was.u === u && seg !== 'out') was.s = seg; continue; }
      rows.set(k, {t, id, u, v, s: seg}); changed?.push([t, id, v]);
    }
  }
  let told = 0;
  /** Passes changes on to the page: each row once, as it is by then, since one read can hold several versions of a row. */
  const tell = changed => { if (live && changed.length) { told++; setTimeout(() => onRemote?.([...new Map(changed.map(r => [key(r), r])).values()].map(([t, id]) => [t, id, rows.get(t + ':' + id)?.v ?? null]))); } };
  const tag = () => { let h = 0; for (const c of dev) h = (h * 31 + c.charCodeAt(0)) % 1000; return h; };
  // Always later than anything seen so far, so a device with a slow clock can still change what a fast one wrote.
  const stamp = () => { const ms = Math.max(Date.now(), Math.floor(top / 1000) + 1); return top = ms * 1000 + tag(); };

  /* One thing at a time writes to this device's documents. */
  let line = Promise.resolve();
  const inLine = f => { const p = line.then(f); line = p.catch(() => {}); return p; };

  /* sending */
  let timer, retryT, waiting = null, job = null, lastSt = '';
  function status(s, detail) {
    if (over) s = 'gone';
    lastSt = s; onStatus?.(s, detail); if (leader) post({st: [s, detail]});
  }
  function soon(ms = db.delay || 1200) { clearTimeout(timer); timer = setTimeout(() => flush().catch(() => {}), ms); }
  /** Sends all that waits. Throws if that does not work; it is then tried again later. */
  function flush() { return waiting ??= inLine(() => { waiting = null; return work(); }); }
  async function work() {
    if (!leader || !synced || over) return;
    clearTimeout(timer);
    try {
      await ownHead();
      const left = idb ? await req((await begin('out', 'readonly')).objectStore('out').count()) + mem.size : mem.size; let done = 0;
      for (;;) {
        const share = f => left > 4 ? `Saving, ${Math.min(99, Math.round((done + f) / left * 100))}%` : undefined;
        if (job) { const n = job.outKeys.length; await finish(share); done += n; continue; }
        const out = await outbox(1e4); if (!out.length) break;
        status('saving', share(0));
        const latest = new Map, fresh = [];
        for (const [, l] of out) { merge(l, 'out', fresh); for (const r of l) { const w = latest.get(key(r)); if (!w || w[2] <= r[2]) latest.set(key(r), r); } }
        tell(fresh);
        plan([...latest.values()].filter(r => rows.get(key(r)).u === r[2]), out.map(e => e[0]));
      }
      status('saved');
    } catch (e) {
      if (e?.code === 'stopped') return;
      console.warn('sync', e?.code || '', e?.message || e); const full = e?.code === 'quota_exceeded', no = e?.code === 'invalid_argument';
      if (no) job = null;
      status(full ? 'full' : no ? 'refused' : 'offline', e?.message);
      clearTimeout(retryT); retryT = setTimeout(() => flush().catch(() => {}), full || no ? 3e5 : 15e3);
      throw e;
    }
  }
  /** Plans the documents for some rows: segments, then a head that lists them. `drop`: own segments that these rows replace. */
  function plan(list, outKeys, drop = []) {
    const next = {...structuredClone(head), v: head.v + 1}, chunks = []; let cur = null, old = 0;
    for (const s of Object.values(head.segs)) if (s > old) old = s;
    for (const s of drop) { delete next.segs[s]; next.gone.push(s); if (next.a === s) next.a = null; }
    const add = list.map(x => [x, size(x)]), sum = add.reduce((a, x) => a + x[1], 0), cap = sum > SMALL ? BIG : SMALL * 2;
    if (next.a && sum && sum <= SMALL) { // the small segment is written again, with all of this in it, so that it never lacks a row it had
      cur = {id: next.a, rows: [], z: 0};
      for (const w of rows.values()) if (w.s === next.a) { const x = [w.t, w.id, w.u, w.v]; cur.rows.push(x); cur.z += size(x); }
      chunks.push(cur);
    }
    for (const [x, z] of add) {
      if (!cur || cur.rows.length && cur.z + z > cap && cur.id !== next.a) chunks.push(cur = {id: `${dev}-${++next.n}`, rows: [], z: 0});
      cur.rows.push(x); cur.z += z;
    }
    if (cur) next.a = cur.z < SMALL ? cur.id : null;
    job = {next, chunks, outKeys, drop, r: Math.max(Date.now(), old + 1)};
  }
  /** Carries out the plan. After an error it goes on where it stopped. */
  async function finish(share) {
    const {next, chunks, outKeys, drop, r} = job; let done = chunks.filter(c => c.ok).length;
    await pool(chunks.filter(c => !c.ok), 4, async c => {
      c.j ??= JSON.stringify(c.rows);
      for (let i = 0; ; i++) try { await call(() => segs.doc(c.id).set({r, j: c.j}), {late: false}); break; } catch (e) {
        if (e?.code !== 'timeout') throw e;
        // That write may still arrive, much later. So nothing else may ever be written there.
        if (next.a === c.id) next.a = null;
        delete next.segs[c.id]; next.gone.push(c.id); c.id = `${dev}-${++next.n}`;
        if (i > 0) throw e;
      }
      c.ok = true; if (++done && share && chunks.length > 3) status('saving', share(done / chunks.length * outKeys.length));
    });
    if (!leader) { job = null; throw {code: 'stopped'}; }
    for (const c of chunks) { next.segs[c.id] = r; seen.set(c.id, r); }
    next.at = Date.now();
    if (chunks.length || drop.length) try { await call(() => heads.doc(dev).set(next)); } catch (e) { for (const c of chunks) seen.delete(c.id); throw e; } else Object.assign(next, head);
    head = next; job = null; headDocs.set(dev, head);
    for (const d of drop) { memSegs.delete(d); listed.delete(d); }
    for (const c of chunks) { listed.add(c.id); for (const x of c.rows) { const w = rows.get(key(x)); if (w && w.u === x[2]) w.s = c.id; } }
    for (const k of outKeys) if (typeof k === 'string') mem.delete(+k.slice(1));
    const sent = outKeys.filter(k => typeof k !== 'string');
    if (idb) {
      const small = s => { s('kv').put({dev, head}, 'me'); for (const k of sent) s('out').delete(k); };
      try { await tx(['segs', 'kv', 'out'], s => { for (const c of chunks) s('segs').put({r, j: c.j}, c.id); for (const d of drop) s('segs').delete(d); small(s); }); } // no room for the copies: they can be read again from the account
      catch (e) { console.warn('copy', e); await tx(['kv', 'out'], small); }
    } else for (const c of chunks) memSegs.set(c.id, c.j);
  }
  /** Makes sure that what this device believes about its own head is also what the account has. */
  async function ownHead() {
    const h = headDocs.get(dev), mine = Object.keys(head.segs).length > 0;
    if (h && h.v === head.v || !h && !mine) return;
    const x = await call(() => heads.doc(dev).get()), real = x.exists ? x.data() : null;
    if (real && real.v > head.v) { job = null; head = structuredClone(real); head.gone ??= []; } // stopped after sending, before noting it down
    else if (real && real.v < head.v) await call(() => heads.doc(dev).set(head)); // an old write arrived late
    else if (!real && mine) { // another device took over this one's rows while it was away
      const others = [...headDocs].filter(([d]) => d !== dev).map(([, o]) => o.segs || {});
      for (const s in head.segs) if (!others.some(o => o[s])) listed.delete(s);
      job = null; dev = 'd' + rnd(); head = blank();
      if (idb) await tx(['kv'], s => s('kv').put({dev, head}, 'me'));
      await rescue();
    }
    headDocs.set(dev, head);
  }
  /** Rows that this device knows and that no listed segment holds are sent again. */
  async function rescue() {
    const lost = []; for (const w of rows.values()) if (w.s !== 'out' && !listed.has(w.s)) lost.push([w.t, w.id, w.u, w.v]);
    if (!lost.length) return;
    await keep(lost); for (const r of lost) rows.get(key(r)).s = 'out';
  }
  const cached = async id => { const j = idb ? (await read('segs', id))?.j : memSegs.get(id); return j ? JSON.parse(j) : null; };

  /* receiving */
  let pulling = Promise.resolve(), newest = null, repull = null;
  function pull(snap) { newest = snap; return pulling = pulling.catch(() => {}).then(() => snap === newest ? doPull(snap) : []); }
  async function doPull(snap) {
    const now = new Set, want = [], sure = !snap.metadata.hasPendingWrites, own = headDocs.get(dev);
    headDocs.clear(); if (!sure && own) headDocs.set(dev, own);
    for (const d of snap.docs) { const h = d.data(); if (sure || d.id !== dev) headDocs.set(d.id, h); for (const [s, r] of Object.entries(h.segs || {})) { now.add(s); if (seen.get(s) !== r) want.push([s, r]); } }
    const changed = [], store = []; let done = 0; const missed = [];
    try {
      await pool(want, 6, async ([s, r]) => {
        let doc = await read('segs', s);
        if (doc?.r !== r) {
          for (let i = 0; ; i++) { const x = await call(() => segs.doc(s).get()); doc = x.exists ? x.data() : null; if (!doc || doc.r >= r || i > 3) break; await sleep(700); }
          if (doc) store.push([s, {r: doc.r, j: doc.j}]);
        }
        if (!doc) { missed.push([s, r]); return; } // tidied away in between: a newer head is on its way
        merge(JSON.parse(doc.j), s, changed); if (doc.r >= r) seen.set(s, r); else missed.push([s, r]);
        if (++done && !live && want.length > 4) status('opening', `Getting your cards, ${Math.round(done / want.length * 100)}%`);
      });
    } finally {
      listed.clear(); now.forEach(s => listed.add(s)); for (const s in head.segs) if (seen.get(s) === head.segs[s]) listed.add(s);
      tell(changed);
      if (idb && store.length) await tx(['segs'], o => { for (const [k, v] of store) { const s = o('segs'), q = s.get(k); q.onsuccess = () => { if (!q.result || q.result.r < v.r) s.put(v, k); }; } }).catch(e => console.warn('copy', e)); // another tab may have a newer one
    }
    return missed;
  }
  /** Reads what a snapshot lists, and tries again until that has worked. */
  let missedN = 0;
  async function take(snap) {
    try {
      const missed = await pull(snap);
      if (missed.length && ++missedN < 4) { clearTimeout(repull); repull = setTimeout(ask, synced ? 4000 : 1500); return; }
      for (const [s, r] of missed) { console.warn('missing', s); seen.set(s, r); } // it is gone for good: go on without it
      missedN = 0; clearTimeout(repull); repull = null;
      const first = !synced; synced = true;
      if (first) { if (idb) await tx(['kv'], s => s('kv').put(true, 'complete')).catch(() => {}); ready(); inLine(tidy).catch(e => console.warn('tidy', e)).then(() => flush()).catch(() => {}); }
      else if (lastSt === 'offline' || leader && (headDocs.get(dev)?.v ?? 0) !== head.v) soon(300);
    } catch (e) { console.warn('pull', e?.code || '', e?.message || e); if (e?.code === 'revoked') return end(); status('offline'); clearTimeout(repull); repull = setTimeout(ask, 10e3); }
  }
  async function ask() { clearTimeout(repull); repull = null; try { await take(await call(() => heads.get())); } catch (e) { if (!over) { status('offline'); repull = setTimeout(ask, 15e3); } } }
  function end() { over = true; status('gone'); bad({code: 'revoked'}); }
  function subscribe(wait = 5e3) {
    heads.onSnapshot(snap => { if (!snap.metadata.fromCache) { wait = 5e3; beat = Date.now(); take(snap); } }, e => {
      console.warn('heads', e?.code || '', e?.message || e); if (e?.code === 'revoked') return end();
      status('offline'); setTimeout(() => subscribe(Math.min(wait * 2, 12e4)), wait);
    });
  }

  /** Once, after the first full read: repair, and keep the number of stored rows down. Only one tab does this. */
  async function tidy() {
    if (!leader || !synced) return;
    await ownHead(); await rescue();
    if (idb) { // copies of segments that are gone. Their rows are safe by now: listed elsewhere, or in the outbox
      const keys = (await req((await begin('segs', 'readonly')).objectStore('segs').getAllKeys())).filter(k => !listed.has(k) && !head.segs[k]);
      if (keys.length) await tx(['segs'], o => { for (const k of keys) o('segs').delete(k); });
    }
    await work();
    const own = Object.keys(head.segs);
    if (own.length > 5) {
      const keepRows = [], got = new Set; let z = 0, total = 0, whole = true;
      for (const s of own) {
        const l = await cached(s) ?? await call(() => segs.doc(s).get()).then(x => x.exists ? JSON.parse(x.data().j) : null); if (!l) { whole = false; break; }
        for (const x of l) { const w = rows.get(key(x)), n = JSON.stringify(x).length; total += n; if (w?.u === x[2] && !got.has(key(x)) && (head.segs[w.s] || !listed.has(w.s))) { got.add(key(x)); keepRows.push(x); z += n; } }
      }
      if (whole && (z < total / 2 || own.length > 40 && total / own.length < 5e4)) { plan(keepRows, [], own); await finish(); }
    }
    for (const [d, h] of [...headDocs]) if (d !== dev && h.at < Date.now() - (h.temp ? STALE_TEMP : STALE)) {
      const ids = Object.keys(h.segs || {}), more = [];
      if (ids.some(s => seen.get(s) !== h.segs[s])) continue;
      const x = await call(() => heads.doc(d).get()); if (!x.exists || x.data().v !== h.v) continue; // it is back, or already taken
      for (const w of rows.values()) if (h.segs[w.s]) more.push([w.t, w.id, w.u, w.v]);
      head.gone.push(...ids, ...(h.gone || []));
      plan(more, []); await finish();
      await call(() => heads.doc(d).delete()); headDocs.delete(d);
    }
    if (head.gone.length) { // deleted from the account; the list stays until that is done
      const gone = head.gone.filter(s => !head.segs[s]), lists = [...headDocs].filter(([d]) => d !== dev).map(([, h]) => h.segs || {});
      await pool(gone.filter(s => !lists.some(l => l[s])), 4, s => call(() => segs.doc(s).delete()));
      const next = {...head, v: head.v + 1, gone: gone.filter(s => lists.some(l => l[s])), at: Date.now()};
      await call(() => heads.doc(dev).set(next)); head = next; if (idb) await tx(['kv'], s => s('kv').put({dev, head}, 'me'));
    }
  }

  /* several tabs on one device: one of them, the leader, does the sending */
  let bc = null, pong = 0;
  const post = m => { try { bc?.postMessage(m); } catch {} };
  try {
    bc = new BroadcastChannel('flashcards-' + uid);
    bc.onmessage = ({data: m}) => {
      if (m.rows) { const c = []; merge(m.rows, 'out', c); tell(c); if (leader) soon(); }
      if (m.st && !leader) { lastSt = m.st[0]; onStatus?.(...m.st); }
      if (m.ping && leader) { post({pong: 1}); soon(); }
      if (m.pong) pong = Date.now();
    };
  } catch {}
  let turn = 0;
  function lead() {
    return new Promise(ok => {
      if (!idb || !navigator.locks) { leader = true; return ok(); }
      const t = setTimeout(ok, 1500), name = 'flashcards-' + uid; // another tab leads for now; this one takes over when that closes
      const run = async () => {
        const mine = ++turn, later = live; if (later) { await sleep(1500); if (synced) await pull(await call(() => heads.get())).catch(() => {}); } // what the other tab was sending has arrived by now
        const me = await read('kv', 'me'); if (mine !== turn) return;
        if (me) { dev = me.dev; head = later ? {...me.head, a: null, n: me.head.n + 1000} : me.head; } // names that the other tab cannot be using
        leader = true; clearTimeout(t); ok(); if (later) soon(50);
        return new Promise(() => {});
      };
      const lost = e => { turn++; leader = false; job = null; if (e?.name === 'AbortError') navigator.locks.request(name, run).catch(lost); else { leader = true; clearTimeout(t); ok(); } };
      const want = steal => navigator.locks.request(name, steal ? {steal: true} : {}, run).catch(lost);
      takeOver = () => want(true); want(false);
    });
  }
  let takeOver = null, watch = null;
  /** The leading tab may be asleep, as phones do with pages in the background. Then the tab in use takes over. */
  function nudge() {
    clearTimeout(watch); watch = setTimeout(async () => {
      if (leader || document.hidden || !takeOver) return;
      const t = Date.now(); post({ping: 1}); await sleep(3000);
      if (!leader && pong < t && !document.hidden) takeOver();
    }, 4000);
  }

  let ready, bad;
  async function open() {
    idb = await openIdb();
    const me = await read('kv', 'me').catch(() => { idb = null; }); dev = me?.dev || 'd' + rnd(); head = me?.head || blank();
    if (idb && !me) await tx(['kv'], s => s('kv').put({dev, head}, 'me')).catch(() => { idb = null; head = blank(); });
    for (const [s, d] of await entries('segs')) { merge(JSON.parse(d.j), s); seen.set(s, d.r); }
    for (const [, l] of await outbox()) merge(l, 'out');
    const known = !!await read('kv', 'complete');
    await lead();
    const first = new Promise((ok, no) => { ready = ok; bad = no; }); first.catch(() => {});
    beat = Date.now(); subscribe();
    const start = Date.now(); let stop = false;
    const wait = (async () => { while (!stop) { await sleep(250); if (Date.now() - (known ? start : beat) > (!known ? 45e3 : navigator.onLine === false ? 700 : 5000)) throw {code: 'timeout'}; } })(); wait.catch(() => {});
    try { await Promise.race([first, wait]); } catch (e) {
      if (!known) throw new Error('Your saved cards could not be reached. Check your connection and try again.');
      if (!over) status('offline'); // carry on with what this device has; the rest is added when it arrives
      if (!repull) repull = setTimeout(ask, 10e3);
    } finally { stop = true; }
    for (const ev of ['online', 'pageshow']) addEventListener(ev, () => { if (repull) ask(); soon(50); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && !leader) nudge(); if (leader) flush().catch(() => {}); });
    addEventListener('pagehide', () => { if (leader) flush().catch(() => {}); });
  }
  /** list: [table, id, value or null]. Resolves when the change is safe on this device, or in the account if this device cannot keep it. */
  async function write(list, since = told) {
    if (!list.length) return;
    const u = stamp(), out = list.map(([t, id, v]) => [t, id, u, v]);
    for (const r of out) if (r[3] && JSON.stringify(r[3]).length > 3e4 && size(r) > MAX) throw new Error('That card is too long. Split it into smaller cards.');
    // Known here at once, so that an older change arriving meanwhile is not taken for a newer one.
    const was = out.map(r => rows.get(key(r))); merge(out, 'out');
    if (told !== since) tell(list.filter(r => r[0] !== 'r')); // something arrived since the page made this change: this one stands
    const undo = () => out.forEach((r, i) => { if (rows.get(key(r))?.u === u) was[i] ? rows.set(key(r), was[i]) : rows.delete(key(r)); });
    const inMem = await keep(out);
    if (inMem) {
      const waits = () => inMem.some(k => mem.has(k));
      try { await flush(); if (waits()) await flush(); if (waits()) throw {code: 'unavailable'}; }
      catch (e) {
        for (const k of inMem) mem.delete(k); job = null; undo();
        throw new Error(e?.code === 'quota_exceeded' ? 'Your storage is full, so that was not saved.' : 'Your account could not be reached, so that was not saved. Try again.');
      }
    }
    post({rows: out});
    if (inMem) return;
    status('saving'); if (leader) soon(list.length > 200 ? 50 : undefined); else nudge();
  }
  return {open, write, flush, rows, tx, entries, read, has: () => !!idb, listen() { live = true; }, get told() { return told; }, get synced() { return synced; }, get dev() { return dev; }, get leader() { return leader; }};
};
