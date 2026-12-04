// side-08 saves.js: a cart's saves (cartdata) kept by the page, or in
// IndexedDB. Loaded with runtime.js (before or after it, as long as both are in
// the page's HTML, or this one first when scripts are added by code):
//
//   <script src="side08.js"></script>
//   <script src="saves.js"></script>
//   <script src="runtime.js"></script>
//
// A save is the core's own text for one cartdata key (64 numbers, 8 hex digits
// each, 8 a line: api.h), stored as it is, one record per key.
//
// --- Where the saves go ----------------------------------------------------------
// The page's own functions, when it sets them before the first step:
//
//   window.side08Saves = {
//     getAll(),         every save the page keeps: {key: text} or a Map, or a
//                       promise of one. Asked once, before the cart's first
//                       step, and awaited (it may answer late).
//     put(key, text),   writes one save; may return a promise (a rejection is
//                       retried a second later, with the key's latest text).
//     timeout,          optional: ms to wait for getAll (default 10000; 0 waits
//                       for ever).
//   };
//
// Without them: IndexedDB, our own store (database "side08", object store
// "saves", the key is the cartdata key, the value the text), read whole before
// the first step too. Without IndexedDB either (a sandboxed frame has none):
// the saves live in memory for the page's life only, and system_messages says
// so.
//
// In a frame whose page keeps the saves, side08SavesOverMessages(parent) makes
// the two functions out of postMessage (frame.html does):
//   frame -> page  {side08Saves: 'getAll', id}
//   page -> frame  {side08Saves: 'all', id, saves: {key: text}}  or  {..., error}
//   frame -> page  {side08Saves: 'put', id, key, text}
//   page -> frame  {side08Saves: 'done', id}  or  {side08Saves: 'done', id, error}
// The frame takes messages from that window only (event.source).
//
// --- When a save is written --------------------------------------------------------
//   - After every step the outbox (api.h) is drained: the core puts there a
//     key's text whenever the cart's 256 bytes changed. Each key is written at
//     most once a second, its latest text; a key that changed within the
//     second is written when the second is up (at the first step after it).
//   - At once, every key waiting: when the cart pauses (pico8_state.is_paused
//     becomes 1), when the page is hidden (visibilitychange; side08_save_flush
//     first), and when a cart (re)starts (the load hook: what the closing cart
//     left is written before the new one runs).
//   - pagehide: the same, as a last try. A store that answers later (IndexedDB,
//     a page across a frame, a put returning a promise) may not finish once the
//     page is gone: what was written at the last visibilitychange is what is
//     sure to be kept.
//   - Nothing is written while the stepping has stopped (a step that trapped)
//     until the page is hidden or a cart (re)starts.
//
// --- When the saves can't be read: no write that could lose a save ------------
// The core reads a save on the spot, inside the cart's cartdata(): a save not
// given before the first step reads as empty, and writing what the cart then
// makes of it would replace the stored one. So:
//   - getAll rejects (or answers something that isn't saves), or IndexedDB
//     opens but can't be read: the cart starts with no saves, and nothing is
//     written for the rest of the page's life. Said in system_messages.
//   - getAll doesn't answer within its timeout: the cart starts with no saves,
//     nothing is written. Should getAll answer later, its saves are put in the
//     core's store, and writing starts at the next cart (re)start (the shell's
//     reset, the pause menu's "reset cart"): that cart reads them.
//   - An entry of getAll's answer that isn't a string: that key is never
//     written.
// What a session doesn't write is kept in memory for the page to see:
// side08Runtime.saves.unwritten().
//
// --- What the page can read (side08Runtime.saves, from the first step) -------
//   mode         'page', 'indexeddb' or 'memory'
//   writing      true when writes go to the store (false: read-only, above)
//   writes       put calls made; failures: those that failed
//   readStore()  a promise of what the store holds now: {key: text}
//   pending()    {key: text} waiting for their second
//   unwritten()  {key: text} held back by a read-only session
//   flush()      writes every key waiting, now; a promise, settled when they are

(function () {
  'use strict';

  const g = globalThis;
  const RATE_MS = 1000;
  const DEFAULT_TIMEOUT_MS = 10000;
  const DB_NAME = 'side08';
  const DB_STORE = 'saves';
  const DB_VERSION = 1;

  // --- the frame's half of the postMessage bridge ---------------------------------
  g.side08SavesOverMessages = function (target, opts) {
    const timeout = opts && opts.timeout != null ? opts.timeout : DEFAULT_TIMEOUT_MS;
    let next = 1;
    const waiting = new Map();
    g.addEventListener('message', (e) => {
      const d = e.data;
      if (e.source !== target || !d || typeof d !== 'object') return;
      if (d.side08Saves !== 'all' && d.side08Saves !== 'done') return;
      const w = waiting.get(d.id);
      if (!w) return;
      waiting.delete(d.id);
      if (d.error != null) w.reject(new Error(String(d.error)));
      else w.resolve(d.side08Saves === 'all' ? d.saves : undefined);
    });
    const ask = (msg) =>
      new Promise((resolve, reject) => {
        const id = next++;
        waiting.set(id, { resolve, reject });
        target.postMessage(Object.assign({ id }, msg), '*');
      });
    return {
      timeout,
      getAll: () => ask({ side08Saves: 'getAll' }),
      put: (key, text) => ask({ side08Saves: 'put', key, text }),
    };
  };

  // --- hooks ---------------------------------------------------------------------
  const hooks = (g.side08Hooks = g.side08Hooks || {});
  for (const k of ['beforeFirstStep', 'afterStep', 'hidden', 'sound', 'load']) if (!Array.isArray(hooks[k])) hooks[k] = [];
  // runtime.js replaces this push once the first step has begun: too late to
  // read the saves before the cart's cartdata(), so saves.js stays off.
  const tooLate = hooks.beforeFirstStep.push !== Array.prototype.push;

  let rt = null;
  let m = null;
  let store = null; // { mode, put(key, text) -> promise, readAll() -> promise }
  let active = false; // the saves were asked for; the outbox is ours
  let readOnly = false; // nothing written for the page's life
  let waitLate = false; // getAll timed out: nothing written until it answers and a cart (re)starts
  let lateSaves = null; // its late answer, put again at each (re)start until writing starts
  const blocked = new Set(); // keys never written
  const pending = new Map(); // key -> text waiting for its second
  const unwritten = new Map(); // key -> text a read-only session held back
  const lastWrite = new Map(); // key -> time of its last write
  const issued = new Map(); // key -> id of its latest put
  let putId = 0;
  let inFlight = new Set();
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

  // --- the stores --------------------------------------------------------------------
  function pageStore(fns) {
    return {
      mode: 'page',
      put: (key, text) => fns.put(key, text),
      readAll: () => new Promise((resolve) => resolve(fns.getAll())).then(toObject),
    };
  }

  function memoryStore() {
    const kept = new Map();
    return {
      mode: 'memory',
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
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });

  function idbOpen() {
    let idb;
    try {
      idb = g.indexedDB; // a sandboxed frame may throw here
    } catch (e) {
      return Promise.reject(e);
    }
    if (!idb) return Promise.reject(new Error('no IndexedDB here'));
    return new Promise((resolve, reject) => {
      const req = idb.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('IndexedDB blocked by another tab'));
    });
  }

  function idbStore(db) {
    return {
      mode: 'indexeddb',
      put(key, text) {
        const tx = db.transaction(DB_STORE, 'readwrite');
        tx.objectStore(DB_STORE).put(text, key);
        return txDone(tx);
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

  // getAll's answer as entries; throws when it isn't an object or a Map.
  function toObject(x) {
    if (x instanceof Map) return Object.fromEntries(x);
    if (x && typeof x === 'object') return x;
    if (x == null) return {};
    throw new Error('getAll gave ' + typeof x + ', not {key: text}');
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

  // --- the core's store -----------------------------------------------------------
  function putInCore(saves) {
    let n = 0;
    for (const [key, text] of Object.entries(saves)) {
      if (typeof text !== 'string' || !key || key.length > 64) {
        blocked.add(key);
        say(`saves: the save for "${key}" is not text; that key won't be written`);
        continue;
      }
      m.ccall('side08_save_put', null, ['string', 'string'], [key, text]);
      n++;
    }
    return n;
  }

  // The outbox into `pending` (or `unwritten`, when writes are held).
  function drain() {
    const n = m._side08_save_count();
    const out = [];
    for (let i = 0; i < n; i++) out.push([m.UTF8ToString(m._side08_save_key(i)), m.UTF8ToString(m._side08_save_text(i))]);
    if (n) m._side08_save_clear();
    for (const [key, text] of out) {
      if (readOnly || waitLate || blocked.has(key)) unwritten.set(key, text);
      else pending.set(key, text);
    }
  }

  function write(key, t) {
    const text = pending.get(key);
    pending.delete(key);
    lastWrite.set(key, t);
    const id = ++putId;
    issued.set(key, id);
    stats.writes++;
    let p;
    try {
      p = Promise.resolve(store.put(key, text));
    } catch (e) {
      p = Promise.reject(e);
    }
    const done = p.then(
      () => {
        failSaid = false;
      },
      (e) => {
        stats.failures++;
        // Retried at the key's next second, unless a newer text was handed out.
        if (issued.get(key) === id && !pending.has(key)) pending.set(key, text);
        if (!failSaid) say(`saves: writing "${key}" failed (${errText(e)}); retrying`);
        failSaid = true;
      }
    );
    inFlight.add(done);
    done.then(() => inFlight.delete(done));
  }

  function writeDue(t) {
    for (const key of [...pending.keys()]) {
      const last = lastWrite.get(key);
      if (last === undefined || t - last >= RATE_MS) write(key, t);
    }
  }

  function writeAll(t) {
    for (const key of [...pending.keys()]) write(key, t);
  }

  function flushNow() {
    if (!active) return Promise.resolve();
    m._side08_save_flush();
    drain();
    writeAll(now());
    return Promise.allSettled([...inFlight]).then(() => {});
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
            say(`saves: the page's getAll gave no answer in ${timeout} ms; the cart starts with no saves and nothing is written until it answers and the cart restarts`);
            answer.then(
              (saves) => {
                lateSaves = saves;
                putInCore(saves);
                say('saves: the page\'s saves came late; they are read and written from the next reset');
              },
              (err) => {
                readOnly = true;
                say(`saves: the page's getAll failed late (${errText(err)}); nothing is written`);
              }
            );
          } else {
            readOnly = true;
            say(`saves: the page's getAll failed (${errText(e)}); the cart starts with no saves and nothing is written`);
          }
        }
      } else if (fns) {
        store = memoryStore();
        readOnly = true;
        say('saves: window.side08Saves needs getAll() and put(); nothing is written');
      } else {
        let db = null;
        try {
          db = await idbOpen();
        } catch (e) {
          store = memoryStore();
          say(`saves: no storage here (${errText(e)}); saves last until the page closes`);
        }
        if (db) {
          store = idbStore(db);
          try {
            putInCore(await store.readAll());
          } catch (e) {
            readOnly = true;
            say(`saves: IndexedDB could not be read (${errText(e)}); the cart starts with no saves and nothing is written`);
          }
        }
      }
    } catch (e) {
      readOnly = true; // anything unforeseen: never write over what wasn't read
      say(`saves: ${errText(e)}; nothing is written`);
    } finally {
      if (!store) store = memoryStore();
      m._side08_save_clear();
      m._side08_saves_ready();
      wasPaused = m._side08_is_paused();
      active = true;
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
    flushNow();
  }

  function load() {
    if (!active) return;
    drain(); // what the closing cart left, under the rules it ran with
    writeAll(now());
    if (waitLate && lateSaves) {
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
  hooks.load.push(load);
})();
