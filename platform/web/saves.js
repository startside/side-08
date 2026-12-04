// side-08 saves.js: a cart's saves (cartdata) kept by the page, or in
// IndexedDB. Loaded with runtime.js (before or after it, as long as both are in
// the page's HTML, or this one first when scripts are added by code):
//
//   <script src="side08.js"></script>
//   <script src="saves.js"></script>
//   <script src="runtime.js"></script>
//
// A save is the core's own text for one cartdata key (64 numbers, 8 hex digits
// each, 8 a line: api.h), stored as it is, one record per key. A key is
// printable ASCII, 1 to 64 characters.
//
// --- Where the saves go ----------------------------------------------------------
// The page's own functions, when it sets them before the first step:
//
//   window.side08Saves = {
//     getAll(),         every save the page keeps: a plain object {key: text}
//                       or a Map, or a promise of one ({} when it keeps none).
//                       Asked once, before the cart's first step, and awaited
//                       (it may answer late). Anything else (undefined, null,
//                       an array, another kind of object) is a failed read.
//     put(key, text),   writes one save; may return a promise. One put per key
//                       at a time: the next waits until it settles. A rejection
//                       is retried at the key's next second, with its latest
//                       text. The page's store is last-writer-wins: two pages
//                       playing the same cart write over each other.
//     timeout,          optional: ms to wait for getAll (default 10000; 0 waits
//                       for ever).
//   };
//
// What the page's store must guarantee (a page may hold several copies of the
// player, each with its own runtime and its own put()s):
//   - getAll() returns every key that any put() has written, from every copy
//     of the player, on any page, not only this one's.
//   - Keep one record per key, and list the saves by reading those records (a
//     key prefix, a store or a table of their own). Don't keep a separate list
//     of keys that each copy reads, changes and writes back: two copies writing
//     at once each read the list without the other's key, and the last write
//     drops one of them (found with two copies on one page).
//   - Two copies of the same cart write the same key: the last put() wins, a
//     whole text at a time (never part of one). That is enough: side-08 never
//     merges two texts.
//
// Without them: IndexedDB, our own store (database "side08", object store
// "saves", the key is the cartdata key, the value the text), read whole before
// the first step too (10 s at most). Each write checks, in its transaction, that
// the record is still what this page last read or wrote: one changed by another
// tab is not written over (that key stops being written, said).
// Without IndexedDB at all (a sandboxed frame has none): the saves live in
// memory for the page's life only, said in system_messages.
//
// In a frame whose page keeps the saves, side08SavesOverMessages(parent) makes
// the two functions out of postMessage (frame.html does):
//   frame -> page  {side08Saves: 'getAll', id}
//   page -> frame  {side08Saves: 'all', id, saves: {key: text}}  or  {..., error}
//   frame -> page  {side08Saves: 'put', id, key, text}
//   page -> frame  {side08Saves: 'done', id}  or  {side08Saves: 'done', id, error}
// The id is a string, unique to this page (a random part, then a count); the
// page echoes it. The frame takes from that window only (event.source) the
// answer of the type its request expects ('all' to 'getAll', 'done' to 'put'),
// for an id still waiting. An 'all' without an object `saves` is a failed read.
// Defaults: getAll waits 30 s (the timeout option), a put 10 s (putTimeout),
// then fails and is retried.
//
// --- When a save is written --------------------------------------------------------
//   - After every step the outbox (api.h) is drained: the core puts there a
//     key's text whenever the cart's 256 bytes changed. Each key is written at
//     most once a second, its latest text; a key that changed within the
//     second is written when the second is up (at the first step after it).
//   - At once, every key waiting: when the cart pauses (pico8_state.is_paused
//     becomes 1), when the page is hidden (visibilitychange; side08_save_flush
//     first), when the runtime is suspended (side08Runtime.suspend(): the
//     suspend hook, as for hidden; nothing more at resume), and when a cart
//     (re)starts (the load hook: what the closing cart left is written before
//     the new one runs).
//   - pagehide: the same, as a last try. A store that answers later (IndexedDB,
//     a page across a frame, a put returning a promise) may not finish once the
//     page is gone: what was written at the last visibilitychange is what is
//     sure to be kept.
//   - A trap (side08Runtime.crashed: the module's memory may be half written,
//     and runtime.js allows no call into it but the outbox): until a cart
//     (re)starts, being hidden writes only what good steps left (the outbox is
//     read, no side08_save_flush); a late getAll answer waits for the restart.
//     The first (re)start after a trap puts what the closing cart wrote (from
//     that memory) in unwritten(), not in the store, and gives the restarted
//     cart the last good text of those keys instead (the core's store took the
//     closing cart's). The load hook's info.afterTrap says it is that restart.
//
// --- When the saves can't be read: no write that could lose a save ------------
// The core reads a save on the spot, inside the cart's cartdata(): a save not
// given before the first step reads as empty, and writing what the cart then
// makes of it would replace the stored one. So:
//   - getAll rejects or answers something that isn't saves, or IndexedDB can't
//     be opened, read, or answers in 10 s: the cart starts with no saves, and
//     nothing is written for the rest of the page's life. Said in
//     system_messages.
//   - getAll doesn't answer within its timeout: the cart starts with no saves,
//     nothing is written. Should getAll answer later: when the cart hasn't read
//     any save yet (no cartdata() since it started, nothing it wrote held
//     back), its saves are put in the core's store and writing starts at once;
//     otherwise they are put in the core's store and writing starts at the
//     next cart (re)start (the shell's reset, the pause menu's "reset cart",
//     load()), whose cart reads them. A late rejection: nothing is written.
//   - An entry that isn't a save (not text, not 512 hex digits once spaces and
//     newlines are taken out) or whose key isn't printable ASCII: that key is
//     never written.
//   - IndexedDB closed under us (another tab upgrading it): nothing is written
//     from then.
// What a session doesn't write is kept in memory for the page to see:
// side08Runtime.saves.unwritten().
//
// --- What the page can read (side08Runtime.saves, from the first step) -------
//   mode         'page', 'indexeddb' or 'memory'
//   writing      true when writes go to the store (false: read-only, above)
//   writes       put calls made; failures: those that failed
//   readStore()  a promise of what the store holds now: {key: text}
//   pending()    {key: text} waiting for their second (or their put)
//   unwritten()  {key: text} held back (keys not printable ASCII escaped \xNN)
//   flush()      writes every key waiting, now; a promise, true once all are
//                written, false when some failed or after 15 s

(function () {
  'use strict';

  const g = globalThis;
  const RATE_MS = 1000;
  const DEFAULT_TIMEOUT_MS = 10000;
  const BRIDGE_TIMEOUT_MS = 30000;
  const BRIDGE_PUT_TIMEOUT_MS = 10000;
  const IDB_TIMEOUT_MS = 10000;
  const FLUSH_MAX_MS = 15000;
  const DB_NAME = 'side08';
  const DB_STORE = 'saves';
  const DB_VERSION = 1;

  const tag = (x) => Object.prototype.toString.call(x);
  // A plain object, from this realm or another (postMessage clones).
  const isPlain = (x) => {
    if (!x || typeof x !== 'object' || tag(x) !== '[object Object]') return false;
    const p = Object.getPrototypeOf(x);
    return p === null || Object.getPrototypeOf(p) === null;
  };

  // --- the frame's half of the postMessage bridge ---------------------------------
  g.side08SavesOverMessages = function (target, opts) {
    opts = opts || {};
    const timeout = opts.timeout != null ? opts.timeout : BRIDGE_TIMEOUT_MS;
    const putTimeout = opts.putTimeout != null ? opts.putTimeout : BRIDGE_PUT_TIMEOUT_MS;
    let nonce;
    try {
      nonce = Array.from(g.crypto.getRandomValues(new Uint32Array(2)), (v) => v.toString(36)).join('');
    } catch (e) {
      nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    }
    let next = 1;
    const waiting = new Map(); // id -> { expect, resolve, reject, timer }
    g.addEventListener('message', (e) => {
      const d = e.data;
      if (e.source !== target || !d || typeof d !== 'object' || typeof d.id !== 'string') return;
      const w = waiting.get(d.id);
      if (!w || d.side08Saves !== w.expect) return;
      waiting.delete(d.id);
      if (w.timer != null && g.clearTimeout) g.clearTimeout(w.timer);
      if (d.error != null) w.reject(new Error(String(d.error)));
      else if (w.expect === 'all' && !isPlain(d.saves)) w.reject(new Error('the page answered without saves'));
      else w.resolve(w.expect === 'all' ? d.saves : undefined);
    });
    const ask = (msg, expect, ms) =>
      new Promise((resolve, reject) => {
        const id = `${nonce}:${next++}`;
        const w = { expect, resolve, reject, timer: null };
        if (ms > 0 && typeof g.setTimeout === 'function') {
          w.timer = g.setTimeout(() => {
            waiting.delete(id);
            reject(new Error(`the page gave no answer in ${ms} ms`));
          }, ms);
        }
        waiting.set(id, w);
        target.postMessage(Object.assign({ id }, msg), '*');
      });
    return {
      timeout,
      // getAll's own timeout is saves.js's (it keeps listening for a late answer).
      getAll: () => ask({ side08Saves: 'getAll' }, 'all', 0),
      put: (key, text) => ask({ side08Saves: 'put', key, text }, 'done', putTimeout),
    };
  };

  // --- hooks ---------------------------------------------------------------------
  const hooks = (g.side08Hooks = g.side08Hooks || {});
  for (const k of ['beforeFirstStep', 'afterStep', 'hidden', 'sound', 'load', 'suspend', 'resume']) if (!Array.isArray(hooks[k])) hooks[k] = [];
  // runtime.js replaces this push once the first step has begun: too late to
  // read the saves before the cart's cartdata(), so saves.js stays off.
  const tooLate = hooks.beforeFirstStep.push !== Array.prototype.push;

  let rt = null;
  let m = null;
  let store = null; // { mode, put(key, text) -> promise, readAll() -> promise }
  let active = false; // the saves were asked for; the outbox is ours
  let readOnly = false; // nothing written for the page's life
  let waitLate = false; // getAll timed out: nothing written until it answers (and maybe a cart (re)starts)
  let lateSaves = null; // its late answer, put again at the next (re)start, when writing starts
  const lastGood = new Map(); // key -> its last text from a good step or the store
  const blocked = new Set(); // keys never written
  const pending = new Map(); // key -> text waiting for its second
  const unwritten = new Map(); // key -> text held back
  const lastWrite = new Map(); // key -> time of its last write
  const busy = new Set(); // keys with a put in flight
  const urgent = new Set(); // keys to write as soon as their put settles
  const inFlight = new Set();
  let wasPaused = 0;
  let failSaid = false;
  const stats = { writes: 0, failures: 0 };

  const now = () => (g.performance && g.performance.now ? g.performance.now() : Date.now());
  const errText = (e) => String(e && e.message ? e.message : e);
  const say = (msg) => {
    const st = (rt && rt.state) || g.pico8_state;
    if (st && Array.isArray(st.system_messages)) st.system_messages.push(msg);
    console.warn(msg);
  };
  const goReadOnly = (msg) => {
    if (!readOnly) say(msg);
    readOnly = true;
    for (const [k, t] of pending) unwritten.set(k, t);
    pending.clear();
  };
  const crashed = () => !!(rt && rt.crashed);

  // --- the stores --------------------------------------------------------------------
  function pageStore(fns) {
    return {
      mode: 'page',
      put: (key, text) => fns.put(key, text),
      readAll: () => new Promise((resolve) => resolve(fns.getAll())).then(toSaves),
    };
  }

  function memoryStore(mode = 'memory') {
    const kept = new Map();
    return {
      mode,
      put: (key, text) => void kept.set(key, text),
      readAll: () => Promise.resolve(Object.fromEntries(kept)),
    };
  }

  const req2promise = (req) =>
    new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  const txDone = (tx) =>
    new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });

  // Resolves to the database; rejects with .noStorage when the page has no
  // IndexedDB at all (nothing there to lose), plainly otherwise.
  function idbOpen() {
    let idb;
    let req;
    try {
      idb = g.indexedDB; // a sandboxed frame may throw here
      if (!idb) throw new Error('no IndexedDB here');
      req = idb.open(DB_NAME, DB_VERSION);
    } catch (e) {
      return Promise.reject(Object.assign(e instanceof Error ? e : new Error(String(e)), { noStorage: true }));
    }
    return new Promise((resolve, reject) => {
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
      // onblocked: another tab holds an older version; wait (the timeout decides).
    });
  }

  function idbStore(db) {
    const known = new Map(); // key -> the text last read or written (absent: none)
    return {
      mode: 'indexeddb',
      known,
      put(key, text) {
        return new Promise((resolve, reject) => {
          const tx = db.transaction(DB_STORE, 'readwrite');
          const os = tx.objectStore(DB_STORE);
          let conflict = false;
          const get = os.get(key);
          get.onsuccess = () => {
            if (get.result !== known.get(key)) {
              conflict = true;
              tx.abort();
            } else os.put(text, key);
          };
          tx.oncomplete = () => {
            known.set(key, text);
            resolve();
          };
          tx.onabort = () =>
            reject(conflict ? Object.assign(new Error('changed by another page'), { conflict: true }) : tx.error || new Error('IndexedDB write aborted'));
        });
      },
      readAll() {
        const tx = db.transaction(DB_STORE, 'readonly');
        const os = tx.objectStore(DB_STORE);
        const keys = req2promise(os.getAllKeys());
        const values = req2promise(os.getAll());
        return Promise.all([keys, values, txDone(tx)]).then(([k, v]) => {
          const out = {};
          k.forEach((key, i) => (out[key] = v[i]));
          return out;
        });
      },
    };
  }

  // getAll's answer; throws when it isn't a plain object or a Map.
  function toSaves(x) {
    if (tag(x) === '[object Map]') return Object.fromEntries(x);
    if (isPlain(x)) return x;
    const what = x === null ? 'null' : Array.isArray(x) ? 'an array' : typeof x === 'object' ? tag(x) : typeof x;
    throw new Error(`getAll gave ${what}, not {key: text}`);
  }

  function withTimeout(promise, ms) {
    if (!ms || !(ms > 0) || ms === Infinity || typeof g.setTimeout !== 'function') return promise;
    return new Promise((resolve, reject) => {
      const t = g.setTimeout(() => reject(Object.assign(new Error(`no answer in ${ms} ms`), { timedOut: true })), ms);
      promise.then(
        (v) => {
          if (g.clearTimeout) g.clearTimeout(t);
          resolve(v);
        },
        (e) => {
          if (g.clearTimeout) g.clearTimeout(t);
          reject(e);
        }
      );
    });
  }

  // --- keys and texts ----------------------------------------------------------------
  const KEY_OK = /^[\x20-\x7e]{1,64}$/;
  const isSaveText = (t) => typeof t === 'string' && /^[0-9a-fA-F]{512}$/.test(t.replace(/\s+/g, ''));
  // A NUL-terminated string from the module as bytes, and as text when it is
  // printable ASCII (else escaped \xNN, and not ok).
  function cstring(ptr) {
    const h = m.HEAPU8;
    let end = ptr;
    while (h[end]) end++;
    const bytes = h.subarray(ptr, end);
    let s = '';
    let ok = bytes.length > 0 && bytes.length <= 64;
    for (const b of bytes) {
      if (b >= 0x20 && b < 0x7f) s += String.fromCharCode(b);
      else {
        ok = false;
        s += '\\x' + b.toString(16).padStart(2, '0');
      }
    }
    return { s, ok };
  }

  // --- the core's store -----------------------------------------------------------
  function putInCore(saves) {
    for (const [key, text] of Object.entries(saves)) {
      if (!KEY_OK.test(key)) {
        blocked.add(key);
        say(`saves: a stored key that isn't 1-64 printable ASCII characters is not used or written: "${key}"`);
      } else if (!isSaveText(text)) {
        blocked.add(key);
        say(`saves: the save for "${key}" is not a save (512 hex digits); that key is not read or written`);
      } else {
        m.ccall('side08_save_put', null, ['string', 'string'], [key, text]);
        lastGood.set(key, text);
      }
    }
  }

  const holding = (key) => readOnly || waitLate || blocked.has(key);
  let badKeySaid = new Set();

  // The outbox into `pending` (or `unwritten`, when held, or `into` given).
  function drain(into) {
    const n = m._side08_save_count();
    const out = [];
    for (let i = 0; i < n; i++) {
      const key = cstring(m._side08_save_key(i));
      const text = m.UTF8ToString(m._side08_save_text(i)); // hex digits and newlines
      out.push([key, text]);
    }
    if (n) m._side08_save_clear();
    if (into && n) say('saves: after a failed step, what the closing cart wrote is kept aside (side08Runtime.saves.unwritten())');
    for (const [key, text] of out) if (!into && key.ok) lastGood.set(key.s, text);
    for (const [key, text] of out) {
      if (!key.ok) {
        unwritten.set(key.s, text);
        if (!badKeySaid.has(key.s)) say(`saves: the cart's key "${key.s}" isn't printable ASCII; not written`);
        badKeySaid.add(key.s);
      } else if (into || holding(key.s)) unwritten.set(key.s, text);
      else pending.set(key.s, text);
    }
    return out.map(([key]) => key);
  }

  function write(key, t) {
    if (!pending.has(key) || holding(key)) return;
    if (busy.has(key)) {
      urgent.add(key);
      return; // the latest text waits for the put in flight
    }
    const text = pending.get(key);
    pending.delete(key);
    urgent.delete(key);
    lastWrite.set(key, t);
    busy.add(key);
    stats.writes++;
    let p;
    try {
      const r = store.put(key, text);
      if (!r || typeof r.then !== 'function') {
        // Written already (a put that returns nothing).
        busy.delete(key);
        failSaid = false;
        return;
      }
      p = Promise.resolve(r);
    } catch (e) {
      p = Promise.reject(e);
    }
    let failed = false;
    const done = p
      .then(
        () => {
          failSaid = false;
        },
        (e) => {
          failed = true;
          stats.failures++;
          if (e && e.conflict) {
            blocked.add(key);
            unwritten.set(key, pending.get(key) ?? text);
            pending.delete(key);
            say(`saves: "${key}" was changed by another page; it is not written from here any more`);
            return;
          }
          // Retried at the key's next second, with its latest text.
          if (!pending.has(key)) pending.set(key, text);
          if (!failSaid) say(`saves: writing "${key}" failed (${errText(e)}); retrying`);
          failSaid = true;
        }
      )
      .then(() => {
        busy.delete(key);
        inFlight.delete(done);
        if (urgent.has(key)) {
          urgent.delete(key);
          if (!failed) write(key, now()); // a failure waits for its second
        }
      });
    inFlight.add(done);
  }

  function writeDue(t) {
    for (const key of [...pending.keys()]) {
      const last = lastWrite.get(key);
      if (!busy.has(key) && (last === undefined || t - last >= RATE_MS)) write(key, t);
    }
  }

  function writeAll(t) {
    for (const key of [...pending.keys()]) write(key, t);
  }

  // Every put in flight settled (and those they started), or FLUSH_MAX_MS.
  async function settle() {
    const end = now() + FLUSH_MAX_MS;
    let timer = null;
    const giveUp = new Promise((r) => {
      if (typeof g.setTimeout === 'function') timer = g.setTimeout(r, FLUSH_MAX_MS);
    });
    while (inFlight.size && now() < end) await Promise.race([Promise.allSettled([...inFlight]), giveUp]);
    if (timer != null && g.clearTimeout) g.clearTimeout(timer);
    return inFlight.size === 0 && pending.size === 0;
  }

  function flushNow() {
    if (!active) return Promise.resolve(true);
    if (!crashed()) m._side08_save_flush(); // after a trap: only what good steps left
    drain();
    writeAll(now());
    return settle();
  }

  // Whether the running cart has read a save (called cartdata()) since it
  // started: the core keeps a current key then, which side08_save_flush() shows
  // when the 256 bytes differ from what it last saw. One byte flipped, the check
  // run, the byte put back, the check run again (the core sees its bytes as
  // they were), the outbox emptied. Called with the outbox drained.
  function cartReadASave() {
    const at = m._side08_ram() + 0x5e00;
    const before = m.HEAPU8[at];
    m.HEAPU8[at] = before ^ 1;
    const n = m._side08_save_flush();
    m.HEAPU8[at] = before;
    if (n) m._side08_save_flush();
    m._side08_save_clear();
    return n > 0;
  }

  // --- the hooks -------------------------------------------------------------------
  async function begin(runtime) {
    rt = runtime;
    m = runtime.module;
    if (!m) return; // no module: nothing runs
    rt.saves = api;
    m._side08_saves_wait();
    try {
      const fns = g.side08Saves;
      if (fns && typeof fns.getAll === 'function' && typeof fns.put === 'function') {
        store = pageStore(fns);
        const timeout = fns.timeout != null ? fns.timeout : DEFAULT_TIMEOUT_MS;
        const answer = store.readAll();
        try {
          putInCore(await withTimeout(answer, timeout));
        } catch (e) {
          if (e && e.timedOut) {
            waitLate = true;
            say(`saves: the page's getAll gave no answer in ${timeout} ms; the cart starts with no saves and nothing is written until it answers`);
            answer.then(late, (err) => goReadOnly(`saves: the page's getAll failed late (${errText(err)}); nothing is written`));
          } else {
            goReadOnly(`saves: the page's getAll failed (${errText(e)}); the cart starts with no saves and nothing is written`);
          }
        }
      } else if (fns) {
        store = memoryStore();
        goReadOnly('saves: window.side08Saves needs getAll() and put(); nothing is written');
      } else {
        const opened = idbOpen();
        try {
          const db = await withTimeout(opened, IDB_TIMEOUT_MS);
          db.onversionchange = () => {
            db.close();
            goReadOnly('saves: IndexedDB was closed for another page (a new version); nothing is written from now');
          };
          store = idbStore(db);
          const saves = await withTimeout(store.readAll(), IDB_TIMEOUT_MS);
          for (const [k, v] of Object.entries(saves)) store.known.set(k, v);
          putInCore(saves);
        } catch (e) {
          if (e && e.noStorage) {
            store = memoryStore();
            say(`saves: no storage here (${errText(e)}); saves last until the page closes`);
          } else {
            if (!store) store = memoryStore('indexeddb');
            opened.then((db) => !store.known && db.close(), () => {}); // an open that answers after its timeout
            goReadOnly(`saves: IndexedDB could not be read (${errText(e)}); the cart starts with no saves and nothing is written`);
          }
        }
      }
    } catch (e) {
      goReadOnly(`saves: ${errText(e)}; nothing is written`); // anything unforeseen
    } finally {
      if (!store) store = memoryStore();
      m._side08_save_clear();
      m._side08_saves_ready();
      wasPaused = m._side08_is_paused();
      active = true;
    }
  }

  // getAll's answer after its timeout.
  function late(saves) {
    if (readOnly) return;
    drain(); // held: waitLate
    if (crashed()) {
      // No call into the module now: the saves go in at the restart.
      lateSaves = saves;
      say('saves: the page\'s saves came late, after a failed step; they are read and written from the next reset');
      return;
    }
    const readOne = unwritten.size > 0 || cartReadASave();
    putInCore(saves);
    if (!readOne) {
      waitLate = false;
      say('saves: the page\'s saves came late, before the cart read any; written from now');
    } else {
      lateSaves = saves;
      say('saves: the page\'s saves came late, after the cart read its own; they are read and written from the next reset');
    }
  }

  function afterStep(runtime, result, info) {
    if (!active) return;
    drain();
    const t = info && typeof info.time === 'number' ? info.time : now();
    const paused = runtime.state.is_paused ? 1 : 0;
    if (paused && !wasPaused) writeAll(t);
    else writeDue(t);
    wasPaused = paused;
  }

  function hidden() {
    if (!active) return;
    flushNow(); // while crashed: no save_flush, only what good steps left
  }

  function load(runtime, reason, info) {
    if (!active) return;
    if (info && info.afterTrap) {
      // The closing cart's write may carry memory a trap left half done: kept
      // aside, and the core's store given back the last good text (or none).
      for (const key of drain(true)) {
        if (key.ok) m.ccall('side08_save_put', null, ['string', 'string'], [key.s, lastGood.get(key.s) ?? '']);
      }
    } else {
      drain(); // what the closing cart left, under the rules it ran with
    }
    writeAll(now());
    if (waitLate && lateSaves && !readOnly) {
      // The closing cart's own write went into the core's store: the late saves
      // again, so the cart starting now reads them.
      putInCore(lateSaves);
      waitLate = false;
      lateSaves = null;
      unwritten.clear();
      say('saves: writing from now');
    }
    wasPaused = m._side08_is_paused();
  }

  const api = {
    get mode() {
      return store ? store.mode : null;
    },
    get writing() {
      return !!store && !readOnly && !waitLate;
    },
    get writes() {
      return stats.writes;
    },
    get failures() {
      return stats.failures;
    },
    readStore: () => (store ? store.readAll() : Promise.resolve({})),
    pending: () => Object.fromEntries(pending),
    unwritten: () => Object.fromEntries(unwritten),
    flush: flushNow,
  };

  if (tooLate) {
    const msg = 'saves: saves.js was loaded after the first step; saves are off (load it before runtime.js)';
    if (g.pico8_state && Array.isArray(g.pico8_state.system_messages)) g.pico8_state.system_messages.push(msg);
    console.warn(msg);
    return;
  }
  hooks.beforeFirstStep.push(begin);
  hooks.afterStep.push(afterStep);
  hooks.hidden.push(hidden);
  hooks.suspend.push(hidden); // side08Runtime.suspend(): the same as hidden
  hooks.load.push(load);
})();
