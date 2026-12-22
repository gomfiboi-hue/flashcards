/* window.store for the version that runs in Claude: the same functions as the desktop app's preload.js. */
(() => {
  'use strict';
  const T = {decks: 'd', notes: 'n', cards: 'c', reviews: 'r'}, NAME = Object.fromEntries(Object.entries(T).map(e => e.reverse()));
  const media = new Map, pending = new Map; // name -> asset id; name -> {type, bytes} still to be uploaded
  let sync, assets, remote, statusFn, lastStatus = ['opening'];
  const status = (s, d) => { lastStatus = [s, d]; statusFn?.(s, d); };
  globalThis.MEDIA_URL = name => { const id = media.get(name); if (id && /^[\w-]+$/.test(id)) return '/_blob/' + id; const p = pending.get(name); return p ? p.url ??= URL.createObjectURL(new Blob([p.bytes], {type: p.type})) : ''; };

  /* pictures that a note shows, wherever it holds HTML (front, back, and any depth of data) */
  const SRC = /<(?:img|audio|video|source)\b(?:[^<>"']|"[^"]{0,2000}"|'[^']{0,2000}'){0,2000}?\ssrc\s{0,9}=\s{0,9}("[^"]{0,2000}"|'[^']{0,2000}'|[^\s"'<>]{1,2000})/gi;
  const plain = s => { if (!s.includes('&')) return s; const t = document.createElement('textarea'); t.innerHTML = s; return t.value; };
  function pictures(notes) {
    const out = new Set;
    const look = (v, deep) => {
      if (typeof v === 'string') { if (v.includes('<')) for (const m of v.matchAll(SRC)) out.add(plain(/^["']/.test(m[1]) ? m[1].slice(1, -1) : m[1])); }
      else if (v && typeof v === 'object' && deep < 12) for (const k in v) look(v[k], deep + 1);
    };
    for (const n of notes) { look(n.front, 0); look(n.back, 0); look(n.data, 0); }
    return out;
  }

  /* heavy work: imports and backups */
  let worker, n = 0; const jobs = new Map;
  function job(name, args, move = []) {
    if (!worker) {
      try { worker = new Worker('importer.js'); } catch (e) { console.warn(e); return Promise.reject(new Error('Files cannot be opened in this view. Open this page in a browser and try again.')); }
      worker.onmessage = ({data: d}) => { const j = jobs.get(d.id); jobs.delete(d.id); d.error ? j.no(new Error(d.error)) : j.ok(d.ok); };
      worker.onerror = () => { for (const j of jobs.values()) j.no(new Error('That file is too large or too unusual to open here.')); jobs.clear(); worker.terminate(); worker = null; };
    }
    return new Promise((ok, no) => { jobs.set(++n, {ok, no}); worker.postMessage({id: n, job: name, args}, move); });
  }
  function pick() {
    return new Promise(ok => {
      const i = document.createElement('input'); i.type = 'file'; i.hidden = true; i.id = 'filepick';
      i.onchange = () => { ok(i.files[0] || null); i.remove(); }; i.oncancel = () => { ok(null); i.remove(); };
      document.getElementById('filepick')?.remove(); document.body.append(i); i.click();
    });
  }
  async function importFile(f) {
    if (!f) return null;
    if (!/\.(apkg|colpkg|csv|tsv|txt)$/i.test(f.name)) throw new Error(/\.(zip|flashcards)$/i.test(f.name) ? 'That looks like a backup. Use Restore a backup in Settings.' : 'Choose an Anki deck (.apkg or .colpkg) or a text file (.csv, .tsv or .txt).');
    if (f.size > 4e8) throw new Error('That file is too large to open here. Export one deck at a time in Anki.');
    const bytes = await f.arrayBuffer(), r = await job('import', {name: f.name, bytes}, [bytes]);
    return hold(r);
  }
  function hold(r) {
    if (r.files.length && !assets) r.result.warnings?.push('The pictures were left out, because they can only be added by the owner of this page.');
    else for (const f of r.files) if (!media.has(f.name)) pending.set(f.name, f);
    return r.result;
  }

  /* pictures */
  const OK = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml']);
  const UNREADABLE = 'That kind of picture cannot be opened here. Try a JPEG or PNG.';
  async function shrink(blob) {
    if (blob.type === 'image/svg+xml' || blob.type === 'image/gif' || OK.has(blob.type) && blob.size < 6e5) return blob;
    let img; try { img = await createImageBitmap(blob); } catch { if (OK.has(blob.type)) return blob; throw new Error(UNREADABLE); }
    const k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement('canvas');
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height); img.close();
    const out = await new Promise(r => c.toBlob(r, 'image/jpeg', .86));
    return out && (out.size < blob.size || !OK.has(blob.type)) ? out : blob;
  }
  const BUSY = new Set(['store_unavailable', 'rate_limited', 'upstream_error']), NEVER = new Set(['unsupported_type', 'too_large', 'invalid_request']);
  async function upload(name, blob) {
    let r; for (let i = 0; !r; i++) try { r = await within(assets.upload(blob, {type: blob.type}), 12e4); if (!r) throw {code: 'upstream_error'}; } catch (e) {
      if (i > 3 || !BUSY.has(e?.code) || navigator.onLine === false) throw e;
      await new Promise(q => setTimeout(q, 1200 * 2 ** i * (.7 + Math.random() * .6)));
    }
    media.set(name, r.id); await sync.write([['m', name, {id: r.id, type: r.contentType, size: r.sizeBytes}]]);
  }
  async function uploadFor(ops) {
    if (!pending.size) return;
    const used = pictures(ops.filter(o => o.t === 'notes').flatMap(o => o.put || [])), list = [...pending].filter(([k]) => used.has(k)), all = list.length;
    let left = 0, i = 0, stop = null;
    await Promise.all([1, 2, 3].map(async () => {
      while (list.length && !stop) {
        const [name, f] = list.shift(); status('saving', all > 1 ? `Saving pictures, ${++i} of ${all}` : undefined);
        try { await upload(name, await shrink(new Blob([f.bytes], {type: f.type}))); pending.delete(name); if (f.url) URL.revokeObjectURL(f.url); }
        catch (e) { console.warn(name, e); if (e?.code === 'quota_or_state') stop = 'There is no room for more pictures.'; else if (NEVER.has(e?.code)) { left++; pending.delete(name); } else stop = 'The pictures could not be saved. Check your connection and try again.'; }
      }
    }));
    status('saving');
    if (stop) throw new Error(stop);
    if (left) setTimeout(() => dispatchEvent(new CustomEvent('store-note', {detail: `${left === 1 ? '1 picture' : left + ' pictures'} could not be kept.`})), 800);
  }

  /* rows */
  const toOps = list => {
    const by = {}, set = {};
    for (const [t, id, v] of list) {
      if (t === 'm') { v ? media.set(id, v.id) : media.delete(id); continue; }
      if (t === 's') { if (v !== null) set[id] = v; continue; }
      const o = by[t] ??= {t: NAME[t], put: [], del: []}; v ? o.put.push(v) : o.del.push(id);
    }
    return [...Object.values(by), ...(Object.keys(set).length ? [{t: 'settings', put: set}] : [])];
  };
  function snapshot() {
    const out = {decks: [], notes: [], cards: [], reviews: [], settings: {}};
    for (const w of sync.rows.values()) if (w.v !== null) { if (w.t === 's') out.settings[w.id] = w.v; else if (w.t === 'm') media.set(w.id, w.v.id); else out[NAME[w.t]].push(w.v); }
    return out;
  }
  async function replaceAll(data) {
    const have = new Set, list = [];
    for (const t in T) for (const r of data[t]) { have.add(T[t] + ':' + r.id); list.push([T[t], r.id, r]); }
    for (const [k, v] of Object.entries(data.settings || {})) { have.add('s:' + k); list.push(['s', k, v]); }
    const same = ([t, id, v]) => { const w = sync.rows.get(t + ':' + id); return w && w.v !== null && JSON.stringify(w.v) === JSON.stringify(v); }, all = list.splice(0);
    for (const x of all) if (!same(x)) list.push(x);
    for (const w of sync.rows.values()) if (w.v !== null && w.t !== 'm' && w.t !== 's' && !have.has(w.t + ':' + w.id)) list.push([w.t, w.id, null]);
    await sync.write(list);
  }

  /* copies on this device, in case something goes wrong */
  const day = (d = new Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  async function autoBackup(kind) {
    if (!sync.has()) return;
    const data = snapshot(); if (!data.decks.length) return;
    const json = JSON.stringify(data), name = `${kind}-${day()}${kind === 'daily' ? '' : '-' + Date.now()}`;
    const b = {at: Date.now(), size: json.length};
    try { b.gz = await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(); b.size = b.gz.byteLength; } catch { b.json = json; }
    await sync.tx(['backups'], s => s('backups').put(b, name));
    const old = (await sync.entries('backups')).filter(e => e[0].startsWith(kind)).sort((a, b) => b[1].at - a[1].at).slice(kind === 'daily' ? 5 : 2);
    if (old.length) await sync.tx(['backups'], s => { for (const [k] of old) s('backups').delete(k); });
  }

  function within(p, ms) { return Promise.race([p, new Promise(r => setTimeout(r, ms, null))]); }
  globalThis.store = {
    web: true,
    async load() {
      const use = n => globalThis.claude?.use ? globalThis.claude.use(n).catch(() => null) : Promise.resolve(null);
      const [db, user] = await within(Promise.all([use('db'), use('user')]), 60e3) || [];
      const uid = db && user && await within(user.id(), 20e3);
      if (!uid) throw new Error('Sign in to Claude to open your cards. If you are signed in, check your connection and try again.');
      use('assets').then(a => { assets = a; });
      sync = FlashSync({db, uid, onStatus: status, onRemote: list => { const ops = toOps(list); remote?.(ops); }});
      await sync.open();
      const data = snapshot(); sync.listen(); // from here on, changes from other devices are passed on one by one
      const today = `daily-${day()}`;
      setTimeout(async () => { try { if (data.decks.length && !await sync.read('backups', today)) await autoBackup('daily'); } catch (e) { console.warn(e); } }, 5000);
      return {...data, info: {version: '1.2.0', dataDir: '', firstRun: !data.decks.length, recovered: null}};
    },
    async write(ops) {
      const since = sync.told; await uploadFor(ops);
      const list = [];
      for (const o of ops) {
        if (o.t === 'settings') { for (const [k, v] of Object.entries(o.put || {})) if (v !== undefined) list.push(['s', k, v]); continue; }
        for (const id of o.del || []) list.push([T[o.t], id, null]);
        for (const r of o.put || []) list.push([T[o.t], r.id, r]);
      }
      const last = new Map(list.map(x => [x[0] + ':' + x[1], x]));
      await sync.write([...last.values()], since);
      return true;
    },
    onRemote(f) { remote = f; }, onStatus(f) { statusFn = f; f(...lastStatus); },
    pathOf: async f => f, importFile,
    pickImport: async () => importFile(await pick()),
    importText: async text => (await job('text', {text})).result,
    async addMedia(name, data) {
      if (!assets) throw new Error('Pictures can only be added by the owner of this page, while signed in.');
      const ext = (/\.(\w+)$/.exec(name) || [])[1]?.toLowerCase(), type = {jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', bmp: 'image/bmp'}[ext];
      if (!type) throw new Error('Only pictures can be added here.');
      if (!data.byteLength) throw new Error('That file is empty.');
      if (type !== 'image/svg+xml') try { (await createImageBitmap(new Blob([data], {type}))).close(); } catch { throw new Error(UNREADABLE); }
      const blob = await shrink(new Blob([data], {type})), sum = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
      const to = {'image/jpeg': 'jpg', 'image/svg+xml': 'svg'}[blob.type] || blob.type.split('/')[1];
      const file = (name.replace(/\.\w+$/, '').normalize('NFC').replace(/[^\p{L}\p{N}_-]+/gu, '_').replace(/^_+/, '').slice(0, 40) || 'picture') + '-' + [...sum.slice(0, 4)].map(b => b.toString(16).padStart(2, '0')).join('') + '.' + to;
      if (!media.has(file)) try { await upload(file, blob); } catch (e) { throw new Error(e?.code === 'quota_or_state' ? 'There is no room for more pictures.' : e?.code === 'too_large' ? 'That picture is too large.' : 'The picture could not be uploaded. Check your connection and try again.'); }
      return file;
    },
    async backup() {
      const dl = await globalThis.claude.use('downloads'); if (!dl) throw new Error('Files cannot be saved in this view.');
      const data = snapshot(), files = [], used = pictures(data.notes); let lost = 0;
      for (const [name, id] of media) if (used.has(name)) try { const r = await fetch('/_blob/' + id); if (!r.ok) throw r.status; files.push({name, bytes: new Uint8Array(await r.arrayBuffer())}); } catch { lost++; }
      const r = await job('backup', {data, files});
      try { await dl.save({filename: `flashcards-${day()}.zip`, data: new Blob([r.result], {type: 'application/zip'})}); }
      catch (e) { if (e?.code === 'declined') return null; throw new Error(e?.code === 'host_unavailable' ? 'The Claude app cannot save files here. Open this page in a browser to save a backup.' : 'The file could not be saved.'); }
      if (lost) throw new Error(`The backup was saved, but ${lost === 1 ? '1 picture is' : lost + ' pictures are'} missing from it.`);
      return {path: ''};
    },
    async restore() { const f = await pick(); return f ? this.restoreFile(f) : null; },
    /** Restores a backup file that was picked or dropped. */
    async restoreFile(f) {
      if (f.size > 6e8) throw new Error('That backup is too large to open here.');
      const bytes = await f.arrayBuffer(), r = await job('restore', {bytes}, [bytes]);
      hold(r); await uploadFor([{t: 'notes', put: r.result.notes}]);
      await autoBackup('before-restore'); await replaceAll(r.result);
      return {ok: true};
    },
    async listAutoBackups() { return (await sync.entries('backups')).map(([name, b]) => ({name, at: b.at, size: b.size})).sort((a, b) => b.at - a.at); },
    async restoreAuto(name) { const b = await sync.read('backups', name); if (!b) throw new Error('That backup could not be found.'); await autoBackup('before-restore'); const json = b.gz ? await new Response(new Blob([b.gz]).stream().pipeThrough(new DecompressionStream('gzip'))).text() : b.json; await replaceAll(JSON.parse(json)); return {ok: true}; },
    openDataFolder: async () => {}, notify: async () => {}, setBadge: async () => {},
  };
})();
