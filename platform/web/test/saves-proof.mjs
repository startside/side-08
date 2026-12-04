// saves.js's proof, in Node: runtime.js and saves.js on a fake page with a
// clock the test holds (performance.now, requestAnimationFrame), the real
// side08.node.js, and the stores faked: the page's functions, a minimal
// IndexedDB written here, and frame.html's host and frame joined by a fake
// postMessage.
//
//   node platform/web/test/saves-proof.mjs     (make -C platform/web saves-proof)
//
// Exits 1 on any failure. Needs dist/side08.node.js (make node).

import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, '..');
const root = path.resolve(web, '../..');
const createSide08 = require(path.join(web, 'dist', 'side08.node.js'));
const runtimeSrc = readFileSync(path.join(web, 'runtime.js'), 'utf8');
const savesSrc = readFileSync(path.join(web, 'saves.js'), 'utf8');
const cart = (name) => new Uint8Array(readFileSync(path.join(root, 'test/carts', name)));
// Woodworm is not ours: not in the repo. $WOODWORM (the Makefile passes its
// own), else the Makefile's default.
const WOODWORM = process.env.WOODWORM || path.join(os.homedir(), 'Dev/side-08-carts/woodworm.p8.png');
const NO_WOODWORM = `Woodworm NOT FOUND at ${WOODWORM}: its cases did not run (set WOODWORM to the cart's path)`;
if (!existsSync(WOODWORM)) console.log(NO_WOODWORM);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A save's text: 64 numbers (16.16), 8 hex digits each, 8 a line.
function saveText(nums) {
  const all = [...nums, ...Array(64 - nums.length).fill(0)];
  let s = '';
  for (let r = 0; r < 8; r++) s += all.slice(r * 8, r * 8 + 8).map((n) => ((n * 65536) >>> 0).toString(16).padStart(8, '0')).join('') + '\n';
  return s;
}
// The number i of a save's text.
const numberOf = (text, i) => (parseInt(text.replace(/\n/g, '').slice(i * 8, i * 8 + 8), 16) | 0) / 65536;

const KEY = 'side08_savetest';

// --- a minimal IndexedDB: what saves.js uses (open, upgrade, one store,
// put, getAll, getAllKeys, transactions completing in order), asynchronous as
// the real one. `disk` outlives the page: a reload opens it again.
function fakeIndexedDB(disk = new Map(), { open: openMode = 'ok', read = 'ok' } = {}) {
  // openMode: 'ok', 'error' (an error event), 'hang' (never answers), 'blocked'
  // (onblocked, then nothing); read: 'ok', 'error' (the read transaction aborts).
  const log = { opens: 0, puts: 0, reads: 0 };
  const later = (fn) => setTimeout(fn, 0);
  const request = () => ({ result: undefined, error: null, onsuccess: null, onerror: null });
  const conns = [];
  function makeDb(name) {
    const data = disk.get(name);
    const db = {
      onversionchange: null,
      closed: false,
      objectStoreNames: { contains: (s) => data.stores.has(s) },
      createObjectStore: (s) => (data.stores.set(s, new Map()), {}),
      close() {
        db.closed = true;
      },
      transaction(storeName, mode = 'readonly') {
        if (db.closed) throw new Error('InvalidStateError: the connection is closed');
        const queue = [];
        let aborted = false;
        const tx = { oncomplete: null, onabort: null, error: null };
        tx.abort = () => {
          aborted = true;
        };
        const st = data.stores.get(storeName);
        const op = (fn) => {
          const req = request();
          queue.push(() => {
            req.result = fn(st);
            req.onsuccess && req.onsuccess({ target: req });
          });
          return req;
        };
        tx.objectStore = () => ({
          put(value, key) {
            if (mode !== 'readwrite') throw new Error('ReadOnlyError');
            return op((s) => (log.puts++, s.set(key, value), key));
          },
          get: (key) => op((s) => s.get(key)),
          getAll: () => (log.reads++, op((s) => [...s.keys()].sort().map((k) => s.get(k)))),
          getAllKeys: () => op((s) => [...s.keys()].sort()),
        });
        later(() => {
          if (mode === 'readonly' && read === 'error') aborted = true;
          // Writes land only when the transaction completes.
          const snapshot = new Map(st);
          while (queue.length && !aborted) queue.shift()();
          if (aborted) {
            st.clear();
            for (const [k, v] of snapshot) st.set(k, v);
            tx.error = new Error('AbortError');
            tx.onabort && tx.onabort();
          } else tx.oncomplete && tx.oncomplete();
        });
        return tx;
      },
    };
    conns.push(db);
    return db;
  }
  return {
    log,
    disk,
    records: () => Object.fromEntries(disk.get('side08')?.stores.get('saves') || []),
    // Another tab writing a record.
    seed(key, text) {
      if (!disk.has('side08')) disk.set('side08', { version: 1, stores: new Map([['saves', new Map()]]) });
      disk.get('side08').stores.get('saves').set(key, text);
    },
    // Another tab opening a newer version: every open connection is told.
    versionchange() {
      for (const db of conns) if (!db.closed && db.onversionchange) db.onversionchange({});
    },
    open(name, version) {
      log.opens++;
      const req = { ...request(), onupgradeneeded: null, onblocked: null };
      later(() => {
        if (openMode === 'hang') return;
        if (openMode === 'blocked') return req.onblocked && req.onblocked({});
        if (openMode === 'error') {
          req.error = new Error('UnknownError');
          return req.onerror && req.onerror({ target: req });
        }
        const isNew = !disk.has(name);
        if (isNew) disk.set(name, { version, stores: new Map() });
        req.result = makeDb(name);
        if (isNew && req.onupgradeneeded) req.onupgradeneeded({ target: req });
        req.onsuccess && req.onsuccess({ target: req });
      });
      return req;
    },
  };
}

// The page's functions over a Map, with a log of the puts and a getAll that
// answers after `delay` ms (real time), or fails.
function pageSaves(kept = new Map(), { delay = 0, fail = null, timeout, never = false } = {}) {
  const puts = [];
  const fns = {
    getAll: () =>
      never
        ? new Promise(() => {})
        : new Promise((resolve, reject) =>
            setTimeout(() => (fail ? reject(new Error(fail)) : resolve(Object.fromEntries(kept))), delay)
          ),
    put: (key, text) => {
      puts.push({ key, text, t: clockOf.t });
      kept.set(key, text);
    },
  };
  if (timeout != null) fns.timeout = timeout;
  return { fns, kept, puts };
}
let clockOf = { t: 0 }; // the running page's clock, for the put log

// --- the fake page -------------------------------------------------------------
// globals: what the page sets before its scripts (side08Saves, indexedDB...).
// scripts: run in order (default saves.js then runtime.js, with side08.node.js
// as createSide08).
function makePage({ globals = {}, scripts, cart: c, withSaves = true, setup, between } = {}) {
  const clock = { t: 1000 };
  clockOf = clock;
  let rafQueue = [];
  const listeners = {};
  const on = (target) => (type, fn) => ((listeners[target + type] ||= []).push(fn));
  const fire = (target, type, e = {}) => {
    for (const fn of listeners[target + type] || []) fn({ type, preventDefault() {}, target: null, ...e });
  };
  const canvas = {
    width: 128,
    height: 128,
    style: {},
    getContext: () => ({ createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} }),
  };
  const document = {
    body: {},
    documentElement: {},
    hidden: false,
    hasFocus: () => true,
    querySelector: () => canvas,
    getElementById: () => canvas,
    addEventListener: on('doc:'),
  };
  const context = {
    console: { log() {}, warn() {}, error() {} },
    document,
    TextDecoder,
    atob,
    Uint8Array,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    performance: { now: () => clock.t },
    requestAnimationFrame: (fn) => rafQueue.push(fn),
    addEventListener: on('win:'),
    location: { origin: 'null', search: '' },
    navigator: {},
    fetch: async () => {
      throw new Error('no fetch in the proof');
    },
    ...(scripts ? {} : { createSide08, Module: { canvas, print() {}, printErr() {}, side08Cart: c } }),
    ...globals,
  };
  context.window = context;
  if (setup) setup(context);
  vm.createContext(context);
  (scripts || (withSaves ? [savesSrc, ...(between ? [between] : []), runtimeSrc] : [runtimeSrc])).forEach((src, i) => vm.runInContext(src, context, { filename: `script ${i}` }));
  const page = {
    context,
    clock,
    rt: context.side08Runtime,
    get m() {
      return context.side08Runtime.module;
    },
    get st() {
      return context.pico8_state;
    },
    get gpio() {
      return context.pico8_gpio;
    },
    frame(ms) {
      clock.t += ms;
      const q = rafQueue;
      rafQueue = [];
      for (const fn of q) fn(clock.t);
    },
    // A browser runs other tasks between animation frames (promises, IndexedDB,
    // postMessage): the event loop gets a turn after each.
    async run(seconds) {
      for (let i = 0, n = Math.round(seconds * 60); i < n; i++) {
        page.frame(1000 / 60);
        await new Promise((r) => setImmediate(r));
      }
    },
    hide() {
      document.hidden = true;
      fire('doc:', 'visibilitychange');
    },
    show() {
      document.hidden = false;
      fire('doc:', 'visibilitychange');
    },
    pagehide: () => fire('win:', 'pagehide'),
    fire,
    // The core's text for the current key's 256 bytes, as Vm::getSerializedCartData().
    coreText() {
      const ram = page.m._side08_ram() + 0x5e00;
      const b = page.m.HEAPU8;
      let s = '';
      for (let i = 0; i < 64; i++) {
        for (let k = 3; k >= 0; k--) s += b[ram + i * 4 + k].toString(16).padStart(2, '0');
        if ((i + 1) % 8 === 0) s += '\n';
      }
      return s;
    },
    async press(bits, seconds = 0.2) {
      context.pico8_buttons[0] = bits;
      await page.run(seconds);
      context.pico8_buttons[0] = 0;
      await page.run(seconds);
    },
  };
  return page;
}

// savetest.p8 started with pin 8 = mode (1: dset(2, dget(2)+1) every frame).
async function savetest(globals, mode = 0, setup, c = cart('savetest.p8')) {
  const page = makePage({ globals, cart: c, setup });
  page.context.pico8_gpio[8] = mode;
  await page.rt.ready;
  return page;
}

// --- scenarios ---------------------------------------------------------------------
const scenarios = [];
const scenario = (name, fn) => scenarios.push({ name, fn });

scenario('page functions: a getAll answering 500 ms late is awaited; no step before; dget reads the save', async (check) => {
  const idb = fakeIndexedDB();
  const { fns } = pageSaves(new Map([[KEY, saveText([3, 4])]]), { delay: 500 });
  const t0 = Date.now();
  const page = makePage({ globals: { side08Saves: fns, indexedDB: idb }, cart: cart('savetest.p8') });
  let ready = false;
  page.rt.ready.then(() => (ready = true));
  while (!page.rt.saves) await sleep(5); // the saves were asked for
  await page.run(0.3); // animation frames while waiting: nothing steps
  const waitStep = page.m._side08_step(); // and the core itself refuses to
  check(!ready && page.rt.steps === 0 && waitStep === -1 && page.m._side08_frame_count() === 0, `while getAll waits: no step (steps ${page.rt.steps}, side08_step() = ${waitStep})`);
  await page.rt.ready;
  const waited = Date.now() - t0;
  check(waited >= 490, `the first step came after getAll answered (${waited} ms)`);
  await page.run(0.2);
  check(page.gpio[0] === 3 && page.gpio[1] === 4, `the cart's dget(0), dget(1) read the page's save: pins ${page.gpio[0]} ${page.gpio[1]} (pins page -> cart and cart -> page: runtime.js's pico8_gpio)`);
  check(page.rt.saves.mode === 'page' && page.rt.saves.writing, `mode ${page.rt.saves.mode}, writing`);
  check(idb.log.opens === 0 && idb.disk.size === 0, 'IndexedDB never opened');
});

scenario('rate: a cart saving every frame writes once a second; the last text is the core\'s; a reload reads it back', async (check) => {
  const idb = fakeIndexedDB();
  const store = pageSaves(new Map([[KEY, saveText([3, 4])]]));
  const page = await savetest({ side08Saves: store.fns, indexedDB: idb }, 1);
  await page.run(5);
  const puts = store.puts.filter((p) => p.key === KEY);
  const gaps = puts.slice(1).map((p, i) => Math.round(p.t - puts[i].t));
  check(puts.length >= 5 && puts.length <= 6, `${puts.length} writes in 5 s of a save changing every frame (${page.rt.steps} steps)`);
  check(gaps.every((g) => g >= 1000 && g <= 1017), `a second apart: ${gaps.join(', ')} ms`);
  const counted = numberOf(page.coreText(), 2);
  check(counted >= 295 && numberOf(puts.at(-1).text, 2) <= counted, `dget(2) is ${counted} in the core, ${numberOf(puts.at(-1).text, 2)} in the last write`);
  page.gpio[8] = 0; // the cart stops changing its save
  await page.run(1.2);
  const last = store.puts.at(-1);
  check(last.text === page.coreText() && numberOf(last.text, 0) === 3 && numberOf(last.text, 1) === 4, `within a second the latest text is written: the core's text after the last step (dget = 3, 4, ${numberOf(last.text, 2)})`);
  check(Object.keys(page.rt.saves.pending()).length === 0, 'nothing left waiting');
  check(idb.log.opens === 0, 'IndexedDB never opened with the page\'s functions');
  // Reload: a new runtime, the same store.
  const again = await savetest({ side08Saves: pageSaves(store.kept).fns, indexedDB: idb }, 0);
  await again.run(0.2);
  check(again.gpio[0] === 3 && again.gpio[1] === 4 && numberOf(again.coreText(), 2) === counted && again.coreText() === last.text, `after a reload the cart reads 3, 4, ${numberOf(again.coreText(), 2)} back`);
});

scenario('pause and hidden write at once; pagehide attempts a write; a load writes before the new cart', async (check) => {
  const store = pageSaves();
  const page = await savetest({ side08Saves: store.fns }, 1);
  await page.run(1.5);
  const n0 = store.puts.length;
  page.context.Module.pico8SetPaused(1);
  page.frame(1000 / 60);
  check(store.puts.length === n0 + 1 && store.puts.at(-1).text === page.coreText(), `the cart paused: written in the same step (${store.puts.length - n0} write), the core's text`);
  await page.run(0.5);
  check(store.puts.length === n0 + 1, 'nothing more while paused (nothing changes)');
  page.context.Module.pico8SetPaused(0);
  await page.run(0.3);
  const n1 = store.puts.length;
  page.hide();
  check(store.puts.length === n1 + 1 && store.puts.at(-1).text === page.coreText(), `hidden (visibilitychange): written at once, ${Math.round(page.clock.t - store.puts.at(-2).t)} ms after the last write`);
  page.show();
  await page.run(0.3);
  const n2 = store.puts.length;
  page.pagehide();
  check(store.puts.length === n2 + 1 && store.puts.at(-1).text === page.coreText(), 'pagehide: a write attempted at once (a store answering later may not finish)');
  await page.run(0.3);
  const n3 = store.puts.length;
  const text = page.coreText();
  await page.rt.load(cart('seedtest.p8'));
  check(store.puts.length === n3 + 1 && store.puts.at(-1).key === KEY && store.puts.at(-1).text === text, 'a cart loaded: what the closing cart had is written at once');
});

scenario('IndexedDB without page functions: read before the first step, one record per key, nothing lost over a reload', async (check) => {
  const idb = fakeIndexedDB();
  idb.seed(KEY, saveText([5, 6]));
  const page = await savetest({ indexedDB: idb }, 1);
  check(page.rt.saves.mode === 'indexeddb', `mode ${page.rt.saves.mode}`);
  await page.run(0.2);
  check(page.gpio[0] === 5 && page.gpio[1] === 6, `the stored save read before the first step: pins ${page.gpio[0]} ${page.gpio[1]}`);
  await page.run(2.8);
  check(idb.log.puts >= 3 && idb.log.puts <= 4, `${idb.log.puts} IndexedDB writes in 3 s`);
  page.gpio[8] = 3; // a second key, side08_savetest2, dset(0, 9)
  await page.run(0.2);
  page.hide();
  await page.rt.saves.flush();
  const text = page.coreText();
  const recs = idb.records();
  check(Object.keys(recs).sort().join() === `${KEY},${KEY}2` && recs[`${KEY}2`] === text && numberOf(recs[KEY], 0) === 5, `records: ${Object.keys(recs).join(', ')}; the texts as the core made them`);
  const counted = numberOf(recs[KEY], 2);
  // Reload: a new runtime, the same IndexedDB.
  const again = await savetest({ indexedDB: idb }, 0);
  await again.run(0.2);
  check(again.gpio[0] === 5 && again.gpio[1] === 6 && numberOf(again.coreText(), 2) === counted && counted > 150, `after a reload: 5, 6, ${numberOf(again.coreText(), 2)} (dget(2) ${counted} stored)`);
});

scenario('no IndexedDB (a sandboxed frame without the bridge): the cart runs, saves kept in memory, said', async (check) => {
  const page = await savetest({}, 1, (ctx) =>
    Object.defineProperty(ctx, 'indexedDB', { get() { throw new Error('SecurityError'); } })
  );
  await page.run(1.2);
  check(page.rt.steps > 60 && page.rt.saves.mode === 'memory', `mode ${page.rt.saves.mode}, ${page.rt.steps} steps`);
  check(page.st.system_messages.some((m) => /no storage here/.test(m)), `said: ${page.st.system_messages.join(' | ')}`);
});

scenario('getAll rejects: the cart starts with no saves, and no write replaces what the page keeps', async (check) => {
  const store = pageSaves(new Map([[KEY, saveText([3, 4])], ['other', saveText([1])]]), { fail: 'offline' });
  const page = await savetest({ side08Saves: store.fns }, 1);
  await page.run(2);
  check(page.rt.steps >= 119 && page.gpio[0] === 0, `the cart runs (${page.rt.steps} steps), with no saves (pin 0 = ${page.gpio[0]})`);
  check(page.st.system_messages.some((m) => /getAll failed \(offline\)/.test(m)), `said: ${page.st.system_messages.join(' | ')}`);
  page.context.Module.pico8SetPaused(1);
  await page.run(0.1);
  page.context.Module.pico8SetPaused(0);
  page.hide();
  page.pagehide();
  page.context.Module.pico8Reset();
  await page.run(1.5);
  check(store.puts.length === 0 && store.kept.get(KEY) === saveText([3, 4]), 'no put through pause, hidden, pagehide, reset: the page\'s save is untouched');
  check(!page.rt.saves.writing && numberOf(page.rt.saves.unwritten()[KEY], 2) > 0, 'the session\'s own progress kept in memory (side08Runtime.saves.unwritten())');
});

scenario('getAll times out: no saves and no writes until it answers; then the next reset reads them and writing starts', async (check) => {
  const store = pageSaves(new Map([[KEY, saveText([3, 4, 100])]]), { delay: 600, timeout: 200 });
  const t0 = Date.now();
  const page = await savetest({ side08Saves: store.fns }, 1);
  const waited = Date.now() - t0;
  await page.run(1.5);
  check(waited < 550 && page.gpio[0] === 0 && store.puts.length === 0, `started after ${waited} ms with no saves; no write`);
  await sleep(500); // getAll answers
  await page.run(1.5);
  check(store.puts.length === 0, 'answered: still no write before the cart restarts');
  page.context.Module.pico8Reset();
  await page.run(0.2);
  page.gpio[8] = 1; // the core cleared the pins as the cart restarted
  check(page.gpio[0] === 3 && page.gpio[1] === 4, `after the reset the cart reads the late saves: pins ${page.gpio[0]} ${page.gpio[1]}`);
  await page.run(1.5);
  const last = store.puts.at(-1);
  check(store.puts.length >= 1 && numberOf(last.text, 0) === 3 && numberOf(last.text, 2) > 100, `then writes, from the page's save: dget = 3, 4, ${last && numberOf(last.text, 2)}`);
});

scenario('a getAll entry that is not text: that key is never written, the others are', async (check) => {
  const store = pageSaves(new Map([[KEY, 42]]));
  const page = await savetest({ side08Saves: store.fns }, 1);
  page.gpio[8] = 1;
  await page.run(1.5);
  page.gpio[8] = 3; // side08_savetest2
  await page.run(0.5);
  page.hide();
  check(store.puts.every((p) => p.key !== KEY) && store.kept.get(KEY) === 42, `${KEY}: never written`);
  check(store.puts.some((p) => p.key === `${KEY}2`), `${KEY}2: written`);
});

scenario('a put that fails is retried with the latest text', async (check) => {
  const kept = new Map();
  let failing = true;
  let tries = 0;
  const fns = {
    getAll: () => ({}),
    put: (key, text) => {
      tries++;
      if (failing) return Promise.reject(new Error('quota'));
      kept.set(key, text);
    },
  };
  const page = await savetest({ side08Saves: fns }, 1);
  await page.run(2.5);
  await sleep(10);
  failing = false;
  page.gpio[8] = 0;
  await page.run(1.5);
  check(tries >= 3 && kept.get(KEY) === page.coreText(), `${tries} tries; once the store works the latest text is there`);
  check(page.st.system_messages.filter((m) => /failed \(quota\)/.test(m)).length === 1, 'the failure said once');
});

scenario('frame.html: the frame asks the host by postMessage; the host keeps the saves; a reload reads them', async (check, note) => {
  const html = readFileSync(path.join(web, 'frame.html'), 'utf8');
  const hostJs = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => x[1]).join('\n');
  const localStorage = (() => {
    const m = new Map();
    return {
      map: m,
      get length() {
        return m.size;
      },
      key: (i) => [...m.keys()][i] ?? null,
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
    };
  })();
  localStorage.setItem('side08-frame-save:' + KEY, saveText([3, 4]));
  const stranger = { postMessage() {} };

  async function play(seconds, mode) {
    const hostListeners = [];
    const frameWindow = { postMessage: null };
    const els = {};
    const el = (id) => (els[id] ||= { id, textContent: '', srcdoc: '', onclick: null, addEventListener() {}, contentWindow: frameWindow });
    const host = {
      console, URLSearchParams, URL, btoa, Uint8Array, String, Math, RegExp, setTimeout, localStorage,
      location: { search: '?cart=test/savetest.p8', href: 'http://localhost:8000/frame.html', origin: 'http://localhost:8000' },
      document: { getElementById: el, querySelectorAll: () => [], addEventListener: () => {} },
      addEventListener: (type, fn) => type === 'message' && hostListeners.push(fn),
      fetch: async (url) => {
        const file = url.startsWith('test/') ? path.join(root, 'test/carts', url.slice(5)) : ['runtime.js', 'saves.js'].includes(url) ? path.join(web, url) : path.join(web, 'dist', url);
        return new Response(readFileSync(file));
      },
    };
    host.window = host;
    vm.createContext(host);
    vm.runInContext(hostJs, host);
    for (let i = 0; i < 200 && !el('widget').srcdoc; i++) await sleep(10);
    const srcdoc = el('widget').srcdoc;
    const inner = [...srcdoc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => x[1].replace(/<\\\/script/g, '</script'));
    // postMessage both ways, asynchronous, cloned, with the sender as source.
    let frameCtx = null;
    const parent = {
      postMessage: (msg) => setTimeout(() => hostListeners.forEach((fn) => fn({ source: frameWindow, data: structuredClone(msg) })), 0),
    };
    frameWindow.postMessage = (msg) =>
      setTimeout(() => (frameCtx.__msg || []).forEach((fn) => fn({ source: parent, data: structuredClone(msg) })), 0);
    const page = makePage({ scripts: [], globals: { parent } });
    frameCtx = page.context;
    const winOn = frameCtx.addEventListener;
    frameCtx.__msg = [];
    frameCtx.addEventListener = (type, fn) => (type === 'message' ? frameCtx.__msg.push(fn) : winOn(type, fn));
    delete frameCtx.indexedDB; // a sandboxed frame: no storage (saves.js must not need it)
    inner.forEach((src, i) => vm.runInContext(src, frameCtx, { filename: `srcdoc script ${i}` }));
    page.rt = frameCtx.side08Runtime;
    await page.rt.ready;
    page.gpio[8] = mode;
    await page.run(seconds);
    return { page, frameCtx, parent, hostListeners, frameWindow, inner };
  }

  const a = await play(2.5, 1);
  check(a.page.rt.saves.mode === 'page' && a.page.gpio[0] === 3 && a.page.gpio[1] === 4, `in the frame: saves from the host (mode ${a.page.rt.saves.mode}), the cart reads 3, 4`);
  // A message from another window: ignored by both halves.
  a.frameCtx.__msg.forEach((fn) => fn({ source: stranger, data: { side08Saves: 'all', id: 1, saves: { [KEY]: saveText([9]) } } }));
  let answered = false;
  a.hostListeners.forEach((fn) => fn({ source: { postMessage: () => (answered = true) }, data: { side08Saves: 'put', id: 1, key: KEY, text: 'x' } }));
  check(!answered && localStorage.getItem('side08-frame-save:' + KEY) !== 'x', 'messages from another window ignored (host and frame check event.source)');
  a.page.hide();
  const text = a.page.coreText();
  await sleep(20);
  const stored = localStorage.getItem('side08-frame-save:' + KEY);
  check(stored === text && numberOf(stored, 2) > 100, `hidden: the host's store has the core's text (dget(2) ${numberOf(stored, 2)}); writes ${a.page.rt.saves.writes}, acknowledged`);
  const b = await play(0.2, 0);
  check(b.page.gpio[0] === 3 && b.page.coreText() === text, 'a new frame (reload) reads it back');
  note('NOT proved here: a real sandboxed frame, its opaque origin and real postMessage; the lead checks frame.html in a browser.');
});

scenario('saves.js after the first step began: off, and said', async (check) => {
  const store = pageSaves();
  const page = makePage({ globals: { side08Saves: store.fns }, cart: cart('savetest.p8'), withSaves: false });
  await page.rt.ready;
  await page.run(0.1);
  vm.runInContext(savesSrc, page.context);
  page.gpio[8] = 1;
  await page.run(2);
  check(store.puts.length === 0 && page.st.system_messages.some((m) => /after the first step/.test(m)), 'no write, said in system_messages');
});


// --- carts written here, as .p8 text -------------------------------------------------
const p8 = (lua) => new TextEncoder().encode(`pico-8 cartridge // http://www.pico-8.com\nversion 42\n__lua__\n${lua}\n`);
// savetest with pin 8 = 4: extcmd("reset") (the core restarts the cart in a step).
const RESETCART = p8(`function _init() cartdata("${KEY}") poke(0x5f80,dget(0)) poke(0x5f81,dget(1)) end
function _update60() local m=peek(0x5f88) if (m==1) dset(2,dget(2)+1)
 if (m==4) extcmd("reset") end
function _draw() cls() end`);
// No cartdata() until pin 8 is set: then it reads its save and counts in dget(2).
const LAZYCART = p8(`function _update60() local m=peek(0x5f88)
 if m>0 and not o then o=true cartdata("${KEY}") poke(0x5f80,dget(0)) poke(0x5f81,dget(1)) end
 if (m==1) dset(2,dget(2)+1) end
function _draw() cls() end`);
// A key that isn't printable ASCII.
const BADKEYCART = p8(`function _init() cartdata("ab\\130") end
function _update60() dset(0,dget(0)+1) end
function _draw() cls() end`);
// Timers 100 times faster (the IndexedDB timeout, 10 s, in 0.1 s).
const fastTimers = { setTimeout: (fn, ms) => setTimeout(fn, (ms || 0) / 100), clearTimeout };

for (const [what, answer] of [['undefined', undefined], ['null', null], ['an array', []], ['a Date', new Date(0)], ['a string', 'x']]) {
  scenario(`getAll answering ${what}: a failed read, nothing written (the stored 3, 4, 50 stay)`, async (check) => {
    const kept = new Map([[KEY, saveText([3, 4, 50])]]);
    const puts = [];
    const fns = { getAll: async () => answer, put: (k, t) => (puts.push(k), kept.set(k, t)) };
    const page = await savetest({ side08Saves: fns }, 1);
    await page.run(1.5);
    page.hide();
    page.context.Module.pico8Reset();
    page.gpio[8] = 1;
    await page.run(1.5);
    page.pagehide();
    check(puts.length === 0 && kept.get(KEY) === saveText([3, 4, 50]) && !page.rt.saves.writing, `no put; the page's save unchanged; said: ${page.st.system_messages[0]}`);
  });
}

scenario('stored texts that are not saves, keys that are not printable ASCII: never read, never written', async (check) => {
  const kept = new Map([[KEY, 'ff'.repeat(100)], [`${KEY}2`, saveText([1]).replace('0', 'g')], ['café', saveText([1])]]);
  const store = pageSaves(kept);
  const page = await savetest({ side08Saves: store.fns }, 1);
  page.gpio[8] = 1;
  await page.run(1.2);
  page.gpio[8] = 3;
  await page.run(0.3);
  page.hide();
  check(page.gpio[0] === 0 && store.puts.length === 0, `the cart reads nothing from them, and nothing is written (${store.puts.length} puts)`);
  check(page.st.system_messages.filter((m) => /not a save|printable ASCII/.test(m)).length === 3, `said for each: ${page.st.system_messages.join(' | ')}`);
});

scenario("an outbox key that isn't printable ASCII: held back, escaped, said; not written", async (check, note) => {
  // The core refuses such keys itself (cartdata(): "cart data id: bad char", a-z 0-9 _ - only),
  // so the outbox is given one here: saves.js must not trust it.
  const store = pageSaves();
  const page = await savetest({ side08Saves: store.fns }, 0, undefined, BADKEYCART);
  await page.run(0.2);
  check(page.st.side08_start_screen === 1 && /bad char/.test(page.st.side08_error), `the core refuses cartdata("ab\\130"): ${page.st.side08_error}`);
  const m = page.m;
  const bad = m._side08_alloc(8);
  m.HEAPU8.set([0x61, 0x62, 0x82, 0], bad);
  const text = m._side08_alloc(600);
  m.stringToUTF8(saveText([5]), text, 600);
  let given = false;
  const { _side08_save_count: count, _side08_save_key: key, _side08_save_text: txt } = m;
  m._side08_save_count = () => (given ? count() : 1);
  m._side08_save_key = (i) => (given ? key(i) : bad);
  m._side08_save_text = (i) => (given ? txt(i) : text);
  const clear = m._side08_save_clear;
  m._side08_save_clear = () => ((given = true), clear());
  await page.run(1.5);
  page.hide();
  const un = page.rt.saves.unwritten();
  check(store.puts.length === 0 && un['ab\\x82'] === saveText([5]), `no put; unwritten() has "ab\\x82": ${JSON.stringify(Object.keys(un))}`);
  check(page.st.system_messages.some((msg) => /ab\\x82.*printable ASCII/.test(msg)), 'said');
});

scenario('one put in flight per key: puts finishing out of order never leave an older text stored', async (check) => {
  const kept = new Map();
  let inFlight = 0;
  let most = 0;
  let n = 0;
  const fns = {
    getAll: () => ({}),
    put: (key, text) => {
      inFlight++;
      most = Math.max(most, inFlight);
      const delay = n++ % 2 ? 5 : 300; // every other put slow: they would finish out of order
      return new Promise((r) => setTimeout(() => (kept.set(key, text), inFlight--, r()), delay));
    },
  };
  const page = await savetest({ side08Saves: fns }, 1);
  await page.run(1.1);
  page.hide(); // at once, while a put is in flight
  page.show();
  await page.run(1.5);
  page.hide();
  page.gpio[8] = 0;
  const ok = await page.rt.saves.flush();
  check(most === 1, `at most ${most} put in flight`);
  check(ok && kept.get(KEY) === page.coreText(), `flush() settled (${ok}); the stored text is the core's (dget(2) ${numberOf(kept.get(KEY), 2)} = ${numberOf(page.coreText(), 2)})`);
});

scenario('IndexedDB that fails to open, hangs, is blocked, or fails to read: read-only, nothing written', async (check) => {
  for (const opts of [{ open: 'error' }, { open: 'hang' }, { open: 'blocked' }, { read: 'error' }]) {
    const idb = fakeIndexedDB(new Map(), opts);
    idb.seed(KEY, saveText([3, 4, 50]));
    const page = await savetest({ indexedDB: idb, ...fastTimers }, 1);
    await page.run(1.5);
    page.hide();
    await sleep(20);
    const rec = idb.records()[KEY];
    check(page.rt.steps > 60 && !page.rt.saves.writing && idb.log.puts === 0 && rec === saveText([3, 4, 50]), `${JSON.stringify(opts)}: the cart runs (${page.rt.steps} steps), read-only, the record untouched; said: ${page.st.system_messages[0]}`);
  }
});

scenario('IndexedDB changed by another tab: not written over (that key stops); a version change: read-only', async (check) => {
  const idb = fakeIndexedDB();
  idb.seed(KEY, saveText([3, 4]));
  const page = await savetest({ indexedDB: idb }, 1);
  await page.run(1.2);
  idb.seed(KEY, saveText([7, 7, 7])); // the other tab's write
  await page.run(2.5);
  await page.rt.saves.flush();
  check(idb.records()[KEY] === saveText([7, 7, 7]), 'the other tab\'s record stays');
  check(page.st.system_messages.some((m) => /changed by another page/.test(m)) && KEY in page.rt.saves.unwritten(), 'said; this tab\'s text kept in unwritten()');
  // A version change.
  const idb2 = fakeIndexedDB();
  const p2 = await savetest({ indexedDB: idb2 }, 1);
  await p2.run(1.2);
  const before = idb2.log.puts;
  idb2.versionchange();
  await p2.run(2);
  p2.hide();
  await sleep(10);
  check(before >= 1 && idb2.log.puts === before && !p2.rt.saves.writing && p2.st.system_messages.some((m) => /new version/.test(m)), `versionchange: ${before} writes before, none after; said`);
});

scenario('getAll late: the answer read at once when the cart has not read a save yet', async (check) => {
  const store = pageSaves(new Map([[KEY, saveText([3, 4, 100])]]), { delay: 400, timeout: 100 });
  const page = await savetest({ side08Saves: store.fns }, 0, undefined, LAZYCART);
  await page.run(0.5);
  await sleep(400);
  await page.run(0.2);
  check(page.rt.saves.writing, 'writing at once after the late answer (no reset)');
  page.gpio[8] = 1;
  await page.run(1.5);
  check(page.gpio[0] === 3 && page.gpio[1] === 4 && numberOf(store.puts.at(-1).text, 2) > 100, `the cart then reads 3, 4 and writes from 100 on (${numberOf(store.puts.at(-1).text, 2)})`);
});

scenario("getAll late: the next (re)start reads it, by the core's own reset ('cart') or load()", async (check) => {
  for (const how of ['cart', 'load']) {
    const store = pageSaves(new Map([[KEY, saveText([3, 4, 100])]]), { delay: 400, timeout: 100 });
    const page = await savetest({ side08Saves: store.fns }, 1, undefined, RESETCART);
    await page.run(0.5);
    await sleep(400);
    await page.run(0.5);
    const none = store.puts.length === 0 && !page.rt.saves.writing;
    if (how === 'cart') page.gpio[8] = 4;
    else await page.rt.load(RESETCART);
    await page.run(0.2);
    const read = page.gpio[0] === 3 && page.gpio[1] === 4;
    page.gpio[8] = 1;
    await page.run(1.5);
    const last = store.puts.at(-1);
    check(none && read && last && numberOf(last.text, 0) === 3 && numberOf(last.text, 2) > 100, `${how}: nothing written before; after it the cart reads 3, 4 and writes from 100 on (${last && numberOf(last.text, 2)})`);
  }
});

scenario('getAll late and then rejecting: nothing written, even after a reset', async (check) => {
  const kept = new Map([[KEY, saveText([3, 4])]]);
  let reject;
  const puts = [];
  const fns = { timeout: 100, getAll: () => new Promise((_, r) => (reject = r)), put: (k, t) => (puts.push(k), kept.set(k, t)) };
  const page = await savetest({ side08Saves: fns }, 1);
  await page.run(0.5);
  reject(new Error('gone'));
  await sleep(5);
  page.context.Module.pico8Reset();
  page.gpio[8] = 1;
  await page.run(1.5);
  page.hide();
  check(puts.length === 0 && kept.get(KEY) === saveText([3, 4]) && page.st.system_messages.some((m) => /failed late \(gone\)/.test(m)), 'no put; said');
});

scenario('bridge (saves.js in a frame): only the answer of the right type, from the parent, for an id waiting; puts time out; flush() settles', async (check) => {
  // The parent: answers getAll after 200 ms, never answers puts.
  let page;
  const asked = [];
  const parent = {
    postMessage: (msg) => {
      asked.push(msg);
      if (msg.side08Saves === 'getAll')
        setTimeout(() => page.fire('win:', 'message', { source: parent, data: { side08Saves: 'all', id: msg.id, saves: { [KEY]: saveText([3, 4]) } } }), 200);
    },
  };
  const stranger = {};
  page = makePage({ globals: { parent }, cart: cart('savetest.p8'), between: 'window.side08Saves = side08SavesOverMessages(parent, { putTimeout: 50 });' });
  while (!asked.length) await sleep(5);
  const id = asked[0].id;
  // While the id waits: a stranger's answer, and the parent's answer of the wrong type.
  page.fire('win:', 'message', { source: stranger, data: { side08Saves: 'all', id, saves: { [KEY]: saveText([9]) } } });
  page.fire('win:', 'message', { source: parent, data: { side08Saves: 'done', id } });
  page.fire('win:', 'message', { source: parent, data: { side08Saves: 'all', id: 1, saves: { [KEY]: saveText([9]) } } });
  await page.rt.ready;
  page.gpio[8] = 1;
  await page.run(0.3);
  check(typeof id === 'string' && /^[0-9a-z]+:1$/.test(id) && page.gpio[0] === 3, `id "${id}"; the stranger's, the wrong type and a bare number ignored; the parent's answer read (pin 0 = ${page.gpio[0]})`);
  page.hide();
  const ok = await page.rt.saves.flush();
  await page.run(1.2);
  check(ok === false && page.rt.saves.failures >= 1, `a put with no answer fails after its timeout, flush() settles (${ok}); retried (${page.rt.saves.writes} writes, ${page.rt.saves.failures} failed)`);
  // An 'all' without saves: a failed read.
  let p2;
  const parent2 = { postMessage: (msg) => msg.side08Saves === 'getAll' && setTimeout(() => p2.fire('win:', 'message', { source: parent2, data: { side08Saves: 'all', id: msg.id } }), 0) };
  p2 = makePage({ globals: { parent: parent2 }, cart: cart('savetest.p8'), between: 'window.side08Saves = side08SavesOverMessages(parent);' });
  await p2.rt.ready;
  check(!p2.rt.saves.writing && p2.st.system_messages.some((m) => /without saves/.test(m)), `an 'all' without saves: read-only (${p2.st.system_messages[0]})`);
  // Two frames: different ids.
  const ids = [];
  for (let i = 0; i < 2; i++) {
    const c = { postMessage: (msg) => ids.push(msg.id) };
    makePage({ globals: { parent: c }, cart: cart('savetest.p8'), between: 'window.side08Saves = side08SavesOverMessages(parent);' });
  }
  while (ids.length < 2) await sleep(5);
  check(ids[0] !== ids[1], `each page its own ids: ${ids.join(', ')}`);
});


// A step that traps after scribbling over the save's bytes (0x5e08: dget(2)), as
// a half-done write would. Calls into the module while crashed are counted.
function trapNextStep(page) {
  const m = page.m;
  const step = m._side08_step;
  const watched = { flush: 0, put: 0 };
  const flush = m._side08_save_flush;
  const ccall = m.ccall;
  m._side08_save_flush = (...a) => (page.rt.crashed && watched.flush++, flush(...a));
  m.ccall = (name, ...a) => (page.rt.crashed && name === 'side08_save_put' && watched.put++, ccall(name, ...a));
  m._side08_step = () => {
    m._side08_step = step;
    m.HEAPU8.fill(0xde, m._side08_ram() + 0x5e08, m._side08_ram() + 0x5e0c);
    throw new WebAssembly.RuntimeError('unreachable');
  };
  return watched;
}

for (const how of ['hidden, then reset', 'reset', 'load()']) {
  scenario(`a trap, then ${how}: only good steps' texts written; the closing cart's write kept aside; the restart reads the last good text`, async (check) => {
    const store = pageSaves(new Map([[KEY, saveText([3, 4])]]));
    const page = await savetest({ side08Saves: store.fns }, 1);
    await page.run(1.3); // a write at the start, the latest waits for its second
    const good = page.coreText();
    const watched = trapNextStep(page);
    await page.run(0.1);
    check(page.rt.crashed, `crashed: ${page.st.system_messages.at(-1)}`);
    const n = store.puts.length;
    if (how.startsWith('hidden')) {
      page.hide();
      check(store.puts.length === n + 1 && store.puts.at(-1).text === good, 'hidden: the text of the last good step written, not the scribbled bytes');
      page.show();
    }
    if (how === 'load()') await page.rt.load(cart('savetest.p8'));
    else page.context.Module.pico8Reset();
    await page.run(0.1);
    const aside = page.rt.saves.unwritten()[KEY];
    check(watched.flush === 0 && watched.put === 0, 'no side08_save_flush or side08_save_put while crashed');
    check(aside && aside.slice(16, 24) === 'dededede' && store.puts.every((p) => !p.text.includes('dededede')), `the closing cart's write (dget(2) bytes ${aside && aside.slice(16, 24)}) in unwritten(), never in the store`);
    page.gpio[8] = 0;
    await page.run(0.1);
    check(page.coreText() === good && page.gpio[0] === 3 && page.gpio[1] === 4, `the restarted cart reads the last good text (dget(2) ${numberOf(page.coreText(), 2)})`);
    page.gpio[8] = 1;
    await page.run(1.5);
    page.hide();
    check(numberOf(store.kept.get(KEY), 2) > numberOf(good, 2), `then writes again from it (dget(2) ${numberOf(store.kept.get(KEY), 2)})`);
  });
}

scenario('a late getAll answer during a trap: no call into the module; the restart reads it', async (check) => {
  const store = pageSaves(new Map([[KEY, saveText([3, 4, 100])]]), { delay: 300, timeout: 100 });
  const page = await savetest({ side08Saves: store.fns }, 1);
  await page.run(0.2);
  const watched = trapNextStep(page);
  await page.run(0.1);
  await sleep(300); // the answer comes while crashed
  check(page.rt.crashed && watched.flush === 0 && watched.put === 0, 'answered while crashed: no call into the module');
  page.context.Module.pico8Reset();
  await page.run(0.1);
  page.gpio[8] = 1;
  await page.run(1.2);
  check(page.gpio[0] === 3 && page.gpio[1] === 4 && numberOf(store.kept.get(KEY), 2) > 100, `after the reset: 3, 4, writing from 100 (${numberOf(store.kept.get(KEY), 2)})`);
});

if (existsSync(WOODWORM)) {
  const WW = 'spratt_woodworm_1';
  const bytes = new Uint8Array(readFileSync(WOODWORM));
  // Title, X: help, X: level select, right, right, X: level 3 starts (load_level: dset(1, 3)).
  async function pickLevel3(page) {
    await page.run(2);
    await page.press(0x20, 0.1);
    await page.run(1.5);
    await page.press(0x20, 0.1);
    await page.run(1.5);
    await page.press(0x2, 0.1);
    await page.press(0x2, 0.1);
    await page.press(0x20, 0.1);
    await page.run(1.5);
  }
  const woodworm = async (globals) => {
    const page = makePage({ globals, cart: bytes });
    await page.rt.ready;
    return page;
  };

  scenario('Woodworm, page functions answering 500 ms late: the level picked survives a reload; nothing in IndexedDB', async (check) => {
    const idb = fakeIndexedDB();
    const store = pageSaves(new Map(), { delay: 500 });
    await pickLevel3(await woodworm({ side08Saves: store.fns, indexedDB: idb }));
    const saved = store.kept.get(WW);
    check(saved && numberOf(saved, 1) === 3, `"${WW}" written, dget(1) = ${saved && numberOf(saved, 1)}`);
    const again = await woodworm({ side08Saves: pageSaves(store.kept, { delay: 500 }).fns, indexedDB: idb });
    await again.run(1);
    check(numberOf(again.coreText(), 1) === 3, `after a reload Woodworm's dget(1) is ${numberOf(again.coreText(), 1)}`);
    check(idb.log.opens === 0 && idb.disk.size === 0, 'IndexedDB never opened');
  });

  scenario('Woodworm, IndexedDB: the level picked survives a reload', async (check) => {
    const idb = fakeIndexedDB();
    const page = await woodworm({ indexedDB: idb });
    await pickLevel3(page);
    page.hide();
    await page.rt.saves.flush();
    const saved = idb.records()[WW];
    check(saved && numberOf(saved, 1) === 3, `record "${WW}", dget(1) = ${saved && numberOf(saved, 1)}`);
    const again = await woodworm({ indexedDB: idb });
    await again.run(1);
    check(numberOf(again.coreText(), 1) === 3, `after a reload Woodworm's dget(1) is ${numberOf(again.coreText(), 1)}`);
  });

  scenario('Woodworm, getAll past its timeout: the stored progress is not written over; read at the reset', async (check) => {
    const kept = new Map([[WW, saveText([0, 2])]]); // level 2 stored
    const store = pageSaves(kept, { delay: 400, timeout: 100 });
    const page = await woodworm({ side08Saves: store.fns });
    await pickLevel3(page); // played with no saves: dset(1, 3) again, held back
    await sleep(400);
    await page.run(0.5);
    check(store.puts.length === 0 && kept.get(WW) === saveText([0, 2]), 'level 3 picked with no saves: nothing written over the stored level 2');
    page.context.Module.pico8Reset();
    await page.run(1);
    check(numberOf(page.coreText(), 1) === 2 && page.rt.saves.writing, `after the reset Woodworm reads the stored dget(1) = ${numberOf(page.coreText(), 1)}, and writes from now`);
  });
}

scenario('suspend (side08Runtime.suspend()) writes every key waiting at once, as hidden; nothing more at resume', async (check) => {
  const store = pageSaves();
  const page = await savetest({ side08Saves: store.fns }, 1);
  await page.run(1.5);
  await page.run(0.3); // a write is due within the second: the latest text waits
  const n0 = store.puts.length;
  check(Object.keys(page.rt.saves.pending()).length === 1, `a key waiting for its second (${Object.keys(page.rt.saves.pending()).join(', ')})`);
  page.rt.suspend();
  check(store.puts.length === n0 + 1 && store.puts.at(-1).key === KEY && store.puts.at(-1).text === page.coreText(), `suspend(): written at once (${store.puts.length - n0} write), the core's text, ${Math.round(page.clock.t - store.puts.at(-2).t)} ms after the last write`);
  check(Object.keys(page.rt.saves.pending()).length === 0, 'nothing left waiting');
  await page.run(2);
  check(store.puts.length === n0 + 1, 'suspended 2 s: no step, nothing more written');
  page.rt.resume();
  check(store.puts.length === n0 + 1, 'resume(): nothing written by it');
  await page.run(1.2);
  check(store.puts.length >= n0 + 2 && store.puts.at(-1).text !== store.puts[n0].text, `then the cart's changes are written again, once a second (${store.puts.length - n0 - 1} more)`);
});

// Two copies of the player (two runtimes, as two frames on one page) over one
// host store whose put() answers later. Copy A's cart writes KEY, copy B's
// KEY + '2'; their first writes are in flight together.
const later = (ms) => new Promise((r) => setTimeout(r, ms));
// One record per key, the saves listed by reading the records.
function recordHost() {
  const records = new Map();
  const host = { records, inFlight: 0, most: 0 };
  host.fns = () => ({
    getAll: async () => (await later(1), Object.fromEntries(records)),
    put: async (key, text) => {
      host.most = Math.max(host.most, ++host.inFlight);
      await later(5);
      records.set(key, text);
      host.inFlight--;
    },
  });
  return host;
}
// A shared list of keys, read, changed and written back by each put().
function listHost() {
  const records = new Map();
  const host = { records, list: '[]' };
  host.fns = () => ({
    getAll: async () => {
      await later(1);
      return Object.fromEntries(JSON.parse(host.list).map((k) => [k, records.get(k)]));
    },
    put: async (key, text) => {
      const keys = JSON.parse(host.list);
      await later(5);
      records.set(key, text);
      if (!keys.includes(key)) keys.push(key);
      host.list = JSON.stringify(keys);
    },
  });
  return host;
}
async function twoCopies(host) {
  const a = await savetest({ side08Saves: host.fns() }, 2); // dset(3, 7): KEY
  const b = await savetest({ side08Saves: host.fns() }, 3); // cartdata("side08_savetest2"), dset(0, 9)
  for (let i = 0; i < 90; i++) {
    a.frame(1000 / 60);
    b.frame(1000 / 60);
    await new Promise((r) => setImmediate(r));
  }
  await a.rt.saves.flush();
  await b.rt.saves.flush();
  return { a, b, all: await host.fns().getAll() };
}

scenario('two copies on one page, a host keeping one record per key: getAll gives both keys back', async (check) => {
  const host = recordHost();
  const { a, b, all } = await twoCopies(host);
  check(a.rt.saves.writes >= 1 && b.rt.saves.writes >= 1 && host.most === 2, `copy A wrote ${a.rt.saves.writes}, copy B ${b.rt.saves.writes}; ${host.most} puts in flight together`);
  check(all[KEY] != null && numberOf(all[KEY], 3) === 7, `getAll: ${KEY} (dget(3) = ${all[KEY] && numberOf(all[KEY], 3)})`);
  check(all[KEY + '2'] != null && numberOf(all[KEY + '2'], 0) === 9, `getAll: ${KEY}2 (dget(0) = ${all[KEY + '2'] && numberOf(all[KEY + '2'], 0)})`);
  // a third copy, as after a reload, reads copy A's save
  const c = await savetest({ side08Saves: host.fns() }, 0);
  await c.run(0.2);
  check(numberOf(c.coreText(), 3) === 7, `a third copy reads copy A's save: dget(3) = ${numberOf(c.coreText(), 3)}`);
});

scenario('for contrast (saves.js\'s header): a host keeping a shared list of keys, read-modified-written by each copy, loses one', async (check) => {
  const host = listHost();
  const { a, b, all } = await twoCopies(host);
  check(a.rt.saves.writes >= 1 && b.rt.saves.writes >= 1 && a.rt.saves.failures === 0 && b.rt.saves.failures === 0, `copy A wrote ${a.rt.saves.writes}, copy B ${b.rt.saves.writes}, no put failed`);
  check(host.records.has(KEY) && host.records.has(KEY + '2'), 'both records were written');
  const keys = Object.keys(all);
  check(keys.length === 1, `but the list kept ${keys.length} key (${keys.join(', ')}): getAll loses the other`);
});

// --- run ---------------------------------------------------------------------------
let failed = 0;
for (const s of scenarios) {
  const lines = [];
  let ok = true;
  const check = (cond, what) => {
    lines.push(`  ${cond ? 'ok  ' : 'FAIL'} ${what}`);
    if (!cond) ok = false;
  };
  const note = (what) => lines.push(`  note ${what}`);
  try {
    await s.fn(check, note);
  } catch (e) {
    ok = false;
    lines.push(`  FAIL threw: ${e.stack}`);
  }
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${s.name}`);
  for (const l of lines) console.log(l);
}
if (!existsSync(WOODWORM)) console.log(NO_WOODWORM);
console.log(`\n${scenarios.length - failed}/${scenarios.length} scenarios passed`);
process.exit(failed ? 1 : 0);
