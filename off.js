/* The Home Screen version: gives the page what `window.claude` gives it inside Claude, so that web-sync.js and web-store.js
   work unchanged. Everything is kept on this device. With a sync key it is also kept in the user's own private GitHub
   repository: heads/<device>.json and segs/<id>.json as web-sync.js writes them, and the pictures in pics/. */
(() => {
  'use strict';
  const API = 'https://api.github.com', REPO = 'flashcards-cards', CONF = 'flashcards-sync', POLL = 30e3;
  let conf = null; try { conf = JSON.parse(localStorage.getItem(CONF)); } catch {}
  const note = s => dispatchEvent(new CustomEvent('store-note', {detail: s}));
  const req = q => new Promise((ok, no) => { q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });

  /* on this device: `docs` stands in for the account while there is no sync key, `pics` holds every picture */
  let idb;
  const open = () => idb ??= new Promise((ok, no) => {
    const q = indexedDB.open('flashcards-device', 1);
    q.onupgradeneeded = () => { q.result.createObjectStore('docs'); q.result.createObjectStore('pics'); };
    q.onsuccess = () => { q.result.onclose = () => { idb = null; }; ok(q.result); }; q.onerror = () => { idb = null; no(q.error); };
  });
  const store = async (s, mode, f) => { const o = (await open()).transaction(s, mode).objectStore(s); return req(f(o)); };

  const snapDoc = (id, v) => ({id, exists: v !== undefined, data: () => v});
  const snapAll = list => ({docs: list.map(([id, v]) => snapDoc(id, v)), metadata: {hasPendingWrites: false, fromCache: false}});

  const local = {
    get: p => store('docs', 'readonly', o => o.get(p)),
    set: (p, v) => store('docs', 'readwrite', o => o.put(v, p)),
    del: p => store('docs', 'readwrite', o => o.delete(p)),
    async all(dir) { const r = IDBKeyRange.bound(dir + '/', dir + '/\uffff'), [k, v] = await Promise.all([store('docs', 'readonly', o => o.getAllKeys(r)), store('docs', 'readonly', o => o.getAll(r))]); return k.map((x, i) => [x.slice(dir.length + 1), v[i]]); },
    watch(dir, cb, err) { local.all(dir).then(l => cb(snapAll(l)), err); return () => {}; },
  };

  /* GitHub */
  let pause = 0, warned = false;
  async function api(c, method, path, {body, raw, etag} = {}) {
    if (Date.now() < pause) throw {code: 'resource_exhausted', message: 'GitHub asked to wait.'};
    const headers = {Authorization: 'Bearer ' + c.key, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28'};
    if (etag) headers['If-None-Match'] = etag;
    let r; try { r = await fetch(API + path, {method, headers, cache: 'no-store', body: body && JSON.stringify(body), signal: AbortSignal.timeout(22e3)}); } catch (e) { throw {code: 'unavailable', message: String(e?.message || e)}; }
    if (r.ok || r.status === 304) return r;
    const text = await r.text().catch(() => ''), wait = +r.headers.get('retry-after');
    if (r.status === 429 || r.status === 403 && (wait || /rate limit/i.test(text))) { pause = Date.now() + Math.min(wait || 60, 900) * 1e3; throw {code: 'resource_exhausted', message: 'GitHub asked to wait.'}; }
    if (r.status === 401 && c === conf && !warned) { warned = true; note('Your sync key has stopped working. Add a new one in Settings.'); }
    throw {code: r.status >= 500 ? 'unavailable' : r.status === 401 ? 'key' : 'http', status: r.status, message: text.slice(0, 200)};
  }
  const b64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(s); };
  function github(c) {
    const at = '/repos/' + c.repo; let files = new Map, etag = null, asking = null, line = Promise.resolve();
    /** path -> sha of every file. When nothing changed, GitHub answers 304, which does not count towards the hourly limit. */
    const tree = fresh => asking ??= (async () => {
      let r; try { r = await api(c, 'GET', `${at}/git/trees/${encodeURIComponent(c.branch)}?recursive=1`, {etag: fresh ? null : etag}); } catch (e) { if (e.status === 409) return files = new Map; throw e; } // 409: nothing in it yet
      if (r.status !== 304) { const j = await r.json(); files = new Map(j.tree.filter(f => f.type === 'blob').map(f => [f.path, f.sha])); etag = r.headers.get('etag'); }
      return files;
    })().finally(() => { asking = null; });
    const blob = sha => api(c, 'GET', `${at}/git/blobs/${sha}`, {raw: true});
    /** One at a time: each write is a commit on the same branch. */
    const change = (method, path, body) => {
      const p = line.then(async () => {
        for (let i = 0; ; i++) {
          const sha = files.get(path); if (method === 'DELETE' && !sha) return;
          try { const r = await (await api(c, method, `${at}/contents/${path}`, {body: {message: 'Sync', branch: c.branch, ...body, ...(sha ? {sha} : {})}})).json(); r.content ? files.set(path, r.content.sha) : files.delete(path); return; }
          catch (e) { if (e.status === 404 && method === 'DELETE') { files.delete(path); return; } if (i > 3 || e.status !== 409 && e.status !== 422) throw e; await new Promise(q => setTimeout(q, 300 * (i + 1))); await tree(true); } // someone else wrote first
        }
      });
      line = p.catch(() => {}); return p;
    };
    const put = (path, bytes) => change('PUT', path, {content: b64(bytes)});
    const known = new Map; // sha -> head, which the poll below reads again and again
    const g = {
      tree, blob, put,
      async get(p) { const sha = (await tree()).get(p + '.json'); return sha ? (await blob(sha)).json() : undefined; },
      set: (p, v) => put(p + '.json', new TextEncoder().encode(JSON.stringify(v))),
      del: p => change('DELETE', p + '.json'),
      async all(dir) {
        const f = await tree(), list = [...f].filter(([p]) => p.startsWith(dir + '/')), now = new Set(list.map(x => x[1]));
        for (const k of known.keys()) if (!now.has(k)) known.delete(k);
        return Promise.all(list.map(async ([p, sha]) => { if (!known.has(sha)) known.set(sha, await (await blob(sha)).json()); return [p.slice(dir.length + 1, -5), known.get(sha)]; }));
      },
      watch(dir, cb, err) {
        let on = true, last = null, t, busy = false;
        const stop = () => { on = false; clearTimeout(t); document.removeEventListener('visibilitychange', look); };
        async function look() {
          if (!on || busy || document.hidden) return; clearTimeout(t); busy = true;
          try { const l = await g.all(dir), sig = JSON.stringify(l.map(([id, v]) => [id, v.v]).sort()); if (on && sig !== last) { last = sig; cb(snapAll(l)); } pictures(); t = setTimeout(look, POLL); }
          catch (e) { stop(); err(e); } finally { busy = false; }
        }
        document.addEventListener('visibilitychange', look); look(); return stop;
      },
    };
    return g;
  }
  const hub = conf && github(conf), back = hub || local;

  /* pictures: always from this device; sent and fetched in the background */
  const EXT = {'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg'}, TYPE = Object.fromEntries(Object.entries(EXT).map(e => e.reverse()));
  let moving = null, more = false;
  function pictures() { if (!hub) return; if (moving) { more = true; return; } moving = move().catch(e => console.warn('pictures', e?.code || e)).finally(() => { moving = null; if (more) { more = false; pictures(); } }); }
  async function move() {
    const there = await hub.tree(), have = new Set(await store('pics', 'readonly', o => o.getAllKeys()));
    const id = p => p.slice(5).replace(/\.\w+$/, ''), theirs = new Map([...there].filter(([p]) => p.startsWith('pics/')).map(([p, sha]) => [id(p), [p, sha]]));
    let got = 0;
    for (const [i, [p, sha]] of theirs) if (!have.has(i)) { const bytes = await (await hub.blob(sha)).arrayBuffer(); await store('pics', 'readwrite', o => o.put({type: TYPE[p.split('.').pop()] || 'image/jpeg', bytes}, i)); got++; }
    if (got) for (const im of document.querySelectorAll('img')) if (im.complete && !im.naturalWidth && im.src.includes('/_blob/')) im.src = im.getAttribute('src');
    for (const i of have) if (!theirs.has(i)) { const f = await store('pics', 'readonly', o => o.get(i)); await hub.put(`pics/${i}.${EXT[f.type] || 'jpg'}`, new Uint8Array(f.bytes)); }
  }
  const assets = {async upload(blob) {
    const bytes = await blob.arrayBuffer(), id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('');
    try { await store('pics', 'readwrite', o => o.put({type: blob.type, bytes}, id)); } catch (e) { throw {code: 'quota_or_state', message: String(e)}; }
    pictures(); return {id, contentType: blob.type, sizeBytes: blob.size};
  }};
  addEventListener('online', pictures);

  const tail = p => p.split('/').slice(-1)[0];
  const db = {
    delay: hub ? 20e3 : 1200, // GitHub allows about 500 writes an hour, and each save is two
    collection(path) {
      const dir = tail(path);
      return {
        doc: id => ({get: async () => snapDoc(id, await back.get(dir + '/' + id)), set: v => back.set(dir + '/' + id, v), delete: () => back.del(dir + '/' + id)}),
        get: async () => snapAll(await back.all(dir)), onSnapshot: (cb, err) => back.watch(dir, cb, err),
      };
    },
  };
  const downloads = {async save({filename, data}) {
    const file = new File([data], filename, {type: data.type || 'application/octet-stream'});
    if (matchMedia('(hover:none)').matches && navigator.canShare?.({files: [file]})) try { await navigator.share({files: [file]}); return true; } catch (e) { if (e?.name === 'AbortError') throw {code: 'declined'}; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = filename; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 6e4); return true;
  }};
  const has = {db, assets, downloads, user: {id: async () => 'home'}};
  Object.defineProperty(globalThis, 'claude', {value: {use: async n => has[n] || null}});

  /** Checks a key by really writing with it. */
  async function connect(key) {
    key = key.trim(); if (!/^(github_pat_|gh[a-z]_)\w+$/.test(key)) throw new Error('That is not a GitHub key. It starts with github_pat_.');
    const c = {key}; let me, repo;
    try { me = await (await api(c, 'GET', '/user')).json(); } catch (e) { throw new Error(e.code === 'key' ? 'GitHub does not accept that key. Copy it again, or make a new one.' : 'GitHub could not be reached. Check your connection and try again.'); }
    c.repo = me.login + '/' + REPO;
    try { repo = await (await api(c, 'GET', '/repos/' + c.repo)).json(); } catch (e) { throw new Error(e.status === 404 || e.status === 403 ? `This key cannot open ${REPO}. Make one that has access to that repository.` : 'GitHub could not be reached. Check your connection and try again.'); }
    if (!repo.private) throw new Error(`${REPO} is public, so anyone could read your cards. Make it private first.`);
    c.branch = repo.default_branch || 'main';
    try { const g = github(c); if (!(await g.tree()).has('about.txt')) await g.put('about.txt', new TextEncoder().encode('Your flashcards, kept in sync by the Flashcards app. Do not edit these files.\n')); }
    catch (e) { throw new Error(e.status === 403 || e.status === 404 ? 'This key can only read. Make one where Contents is set to Read and write.' : 'GitHub could not be reached. Check your connection and try again.'); }
    localStorage.setItem(CONF, JSON.stringify(c));
  }
  const NEW_KEY = 'https://github.com/settings/personal-access-tokens/new?name=Flashcards&description=Flashcards+sync&contents=write&expires_in=none';
  globalThis.Offline = {
    about: conf ? 'Your cards are on this device and in your private GitHub repository.' : 'Your cards are only on this device. Turn on sync to have them on your other devices too.',
    get synced() { return !!conf; },
    section(h, btn, dialog) {
      const text = conf ? `Your cards sync through your private GitHub repository ${conf.repo}. Changes are sent about every 20 seconds, and when you close the app.` : 'Have the same cards on your phone and computer. They are kept in a private GitHub repository that only you can open.';
      return h('section', null, h('h2', null, 'Sync'), h('p', {style: {margin: '0 0 12px'}}, text), h('div.row', null, btn(conf ? 'Change sync key' : 'Turn on sync', () => Offline.ask(h, btn, dialog), conf ? '' : 'main'),
        conf ? btn('Stop syncing here', () => { const d = dialog('Stop syncing on this device?', h('p', null, 'Your cards stay on this device and on GitHub, but changes no longer go between them.'), [btn('Keep syncing', () => d.close()), btn('Stop syncing', () => { localStorage.removeItem(CONF); location.reload(); }, 'main')]); }) : null));
    },
    ask(h, btn, dialog) {
      const input = h('input', {type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Sync key', placeholder: 'github_pat_...', style: {width: '100%'}}), err = h('p.err', {role: 'alert'}); err.hidden = true;
      const go = btn('Turn on sync', async () => { go.disabled = true; go.textContent = 'Checking'; err.hidden = true; try { await connect(input.value); location.reload(); return; } catch (e) { err.textContent = e.message; err.hidden = false; } go.disabled = false; go.textContent = 'Turn on sync'; }, 'main');
      const d = dialog('Turn on sync', h('div.keydlg', null,
        h('p', null, h('a', {href: NEW_KEY, target: '_blank', rel: 'noopener'}, 'Make a key on GitHub'), `. Under Repository access choose Only select repositories, then ${REPO}. Check that Contents is set to Read and write, then make the key and copy it.`),
        h('p', null, 'Paste it here. The key stays on this device.'), input, err), [btn('Cancel', () => d.close()), go]);
      input.focus();
    },
  };

  /* installing */
  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', {updateViaCache: 'none'}).catch(e => console.warn('offline', e));
  addEventListener('DOMContentLoaded', () => {
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    if (!ios || navigator.standalone) return;
    // Safari and the Home Screen app do not share what they save, so cards made here would not be in the app.
    const b = document.createElement('div'); b.id = 'addhome'; b.setAttribute('role', 'note');
    b.innerHTML = '<b>Add this to your Home Screen first</b><span>Tap the Share button, then Add to Home Screen, and open Flashcards from there. Cards you make here in Safari will not show up in the app.</span>';
    document.body.prepend(b);
  });
})();
