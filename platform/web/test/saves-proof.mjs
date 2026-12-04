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
const WOODWORM = path.join(os.homedir(), 'Downloads/woodworm.p8.png');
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
function fakeIndexedDB(disk = new Map()) {
  const log = { opens: 0, puts: 0, reads: 0 };
  const later = (fn) => setTimeout(fn, 0);
  const request = () => ({ result: undefined, error: null, onsuccess: null, onerror: null });
  function makeDb(name) {
    const data = disk.get(name);
    return {
      objectStoreNames: { contains: (s) => data.stores.has(s) },
      createObjectStore: (s) => (data.stores.set(s, new Map()), {}),
      close() {},
      transaction(storeName, mode = 'readonly') {
        const ops = [];
        const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
        tx.objectStore = () => {
          const st = data.stores.get(storeName);
          const op = (fn) => {
            const req = request();
            ops.push(() => {
              req.result = fn(st);
              req.onsuccess && req.onsuccess({ target: req });
            });
            return req;
          };
          return {
            put(value, key) {
              if (mode !== 'readwrite') throw new Error('ReadOnlyError');
              log.puts++;
              return op((s) => (s.set(key, value), key));
            },
            getAll: () => (log.reads++, op((s) => [...[...s.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, v]) => v)])),
            getAllKeys: () => op((s) => [...s.keys()].sort()),
          };
        };
        later(() => {
          for (const fn of ops) fn();
          tx.oncomplete && tx.oncomplete();
        });
        return tx;
      },
    };
  }
  return {
    log,
    disk,
    // The records of store "saves" in database "side08".
    records: () => Object.fromEntries(disk.get('side08')?.stores.get('saves') || []),
    seed(key, text) {
      if (!disk.has('side08')) disk.set('side08', { version: 1, stores: new Map([['saves', new Map()]]) });
      disk.get('side08').stores.get('saves').set(key, text);
    },
    open(name, version) {
      log.opens++;
      const req = { ...request(), onupgradeneeded: null, onblocked: null };
      later(() => {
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
function makePage({ globals = {}, scripts, cart: c, withSaves = true, setup } = {}) {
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
  (scripts || (withSaves ? [savesSrc, runtimeSrc] : [runtimeSrc])).forEach((src, i) => vm.runInContext(src, context, { filename: `script ${i}` }));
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
    run(seconds) {
      for (let i = 0, n = Math.round(seconds * 60); i < n; i++) page.frame(1000 / 60);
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
    press(bits, seconds = 0.2) {
      context.pico8_buttons[0] = bits;
      page.run(seconds);
      context.pico8_buttons[0] = 0;
      page.run(seconds);
    },
  };
  return page;
}

// savetest.p8 started with pin 8 = mode (1: dset(2, dget(2)+1) every frame).
async function savetest(globals, mode = 0, setup) {
  const page = makePage({ globals, cart: cart('savetest.p8'), setup });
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
  page.run(0.3); // animation frames while waiting: nothing steps
  const waitStep = page.m._side08_step(); // and the core itself refuses to
  check(!ready && page.rt.steps === 0 && waitStep === -1 && page.m._side08_frame_count() === 0, `while getAll waits: no step (steps ${page.rt.steps}, side08_step() = ${waitStep})`);
  await page.rt.ready;
  const waited = Date.now() - t0;
  check(waited >= 490, `the first step came after getAll answered (${waited} ms)`);
  page.run(0.2);
  check(page.gpio[0] === 3 && page.gpio[1] === 4, `the cart's dget(0), dget(1) read the page's save: pins ${page.gpio[0]} ${page.gpio[1]} (pins page -> cart and cart -> page: runtime.js's pico8_gpio)`);
  check(page.rt.saves.mode === 'page' && page.rt.saves.writing, `mode ${page.rt.saves.mode}, writing`);
  check(idb.log.opens === 0 && idb.disk.size === 0, 'IndexedDB never opened');
});

scenario('rate: a cart saving every frame writes once a second; the last text is the core\'s; a reload reads it back', async (check) => {
  const idb = fakeIndexedDB();
  const store = pageSaves(new Map([[KEY, saveText([3, 4])]]));
  const page = await savetest({ side08Saves: store.fns, indexedDB: idb }, 1);
  page.run(5);
  const puts = store.puts.filter((p) => p.key === KEY);
  const gaps = puts.slice(1).map((p, i) => Math.round(p.t - puts[i].t));
  check(puts.length >= 5 && puts.length <= 6, `${puts.length} writes in 5 s of a save changing every frame (${page.rt.steps} steps)`);
  check(gaps.every((g) => g >= 1000 && g <= 1017), `a second apart: ${gaps.join(', ')} ms`);
  const counted = numberOf(page.coreText(), 2);
  check(counted >= 295 && numberOf(puts.at(-1).text, 2) <= counted, `dget(2) is ${counted} in the core, ${numberOf(puts.at(-1).text, 2)} in the last write`);
  page.gpio[8] = 0; // the cart stops changing its save
  page.run(1.2);
  const last = store.puts.at(-1);
  check(last.text === page.coreText() && numberOf(last.text, 0) === 3 && numberOf(last.text, 1) === 4, `within a second the latest text is written: the core's text after the last step (dget = 3, 4, ${numberOf(last.text, 2)})`);
  check(Object.keys(page.rt.saves.pending()).length === 0, 'nothing left waiting');
  check(idb.log.opens === 0, 'IndexedDB never opened with the page\'s functions');
  // Reload: a new runtime, the same store.
  const again = await savetest({ side08Saves: pageSaves(store.kept).fns, indexedDB: idb }, 0);
  again.run(0.2);
  check(again.gpio[0] === 3 && again.gpio[1] === 4 && numberOf(again.coreText(), 2) === counted && again.coreText() === last.text, `after a reload the cart reads 3, 4, ${numberOf(again.coreText(), 2)} back`);
});

scenario('pause and hidden write at once; pagehide attempts a write; a load writes before the new cart', async (check) => {
  const store = pageSaves();
  const page = await savetest({ side08Saves: store.fns }, 1);
  page.run(1.5);
  const n0 = store.puts.length;
  page.context.Module.pico8SetPaused(1);
  page.frame(1000 / 60);
  check(store.puts.length === n0 + 1 && store.puts.at(-1).text === page.coreText(), `the cart paused: written in the same step (${store.puts.length - n0} write), the core's text`);
  page.run(0.5);
  check(store.puts.length === n0 + 1, 'nothing more while paused (nothing changes)');
  page.context.Module.pico8SetPaused(0);
  page.run(0.3);
  const n1 = store.puts.length;
  page.hide();
  check(store.puts.length === n1 + 1 && store.puts.at(-1).text === page.coreText(), `hidden (visibilitychange): written at once, ${Math.round(page.clock.t - store.puts.at(-2).t)} ms after the last write`);
  page.show();
  page.run(0.3);
  const n2 = store.puts.length;
  page.pagehide();
  check(store.puts.length === n2 + 1 && store.puts.at(-1).text === page.coreText(), 'pagehide: a write attempted at once (a store answering later may not finish)');
  page.run(0.3);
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
  page.run(0.2);
  check(page.gpio[0] === 5 && page.gpio[1] === 6, `the stored save read before the first step: pins ${page.gpio[0]} ${page.gpio[1]}`);
  page.run(2.8);
  check(idb.log.puts >= 3 && idb.log.puts <= 4, `${idb.log.puts} IndexedDB writes in 3 s`);
  page.gpio[8] = 3; // a second key, side08_savetest2, dset(0, 9)
  page.run(0.2);
  page.hide();
  await page.rt.saves.flush();
  const text = page.coreText();
  const recs = idb.records();
  check(Object.keys(recs).sort().join() === `${KEY},${KEY}2` && recs[`${KEY}2`] === text && numberOf(recs[KEY], 0) === 5, `records: ${Object.keys(recs).join(', ')}; the texts as the core made them`);
  const counted = numberOf(recs[KEY], 2);
  // Reload: a new runtime, the same IndexedDB.
  const again = await savetest({ indexedDB: idb }, 0);
  again.run(0.2);
  check(again.gpio[0] === 5 && again.gpio[1] === 6 && numberOf(again.coreText(), 2) === counted && counted > 150, `after a reload: 5, 6, ${numberOf(again.coreText(), 2)} (dget(2) ${counted} stored)`);
});

scenario('no IndexedDB (a sandboxed frame without the bridge): the cart runs, saves kept in memory, said', async (check) => {
  const page = await savetest({}, 1, (ctx) =>
    Object.defineProperty(ctx, 'indexedDB', { get() { throw new Error('SecurityError'); } })
  );
  page.run(1.2);
  check(page.rt.steps > 60 && page.rt.saves.mode === 'memory', `mode ${page.rt.saves.mode}, ${page.rt.steps} steps`);
  check(page.st.system_messages.some((m) => /no storage here/.test(m)), `said: ${page.st.system_messages.join(' | ')}`);
});

scenario('getAll rejects: the cart starts with no saves, and no write replaces what the page keeps', async (check) => {
  const store = pageSaves(new Map([[KEY, saveText([3, 4])], ['other', saveText([1])]]), { fail: 'offline' });
  const page = await savetest({ side08Saves: store.fns }, 1);
  page.run(2);
  check(page.rt.steps >= 119 && page.gpio[0] === 0, `the cart runs (${page.rt.steps} steps), with no saves (pin 0 = ${page.gpio[0]})`);
  check(page.st.system_messages.some((m) => /getAll failed \(offline\)/.test(m)), `said: ${page.st.system_messages.join(' | ')}`);
  page.context.Module.pico8SetPaused(1);
  page.run(0.1);
  page.context.Module.pico8SetPaused(0);
  page.hide();
  page.pagehide();
  page.context.Module.pico8Reset();
  page.run(1.5);
  check(store.puts.length === 0 && store.kept.get(KEY) === saveText([3, 4]), 'no put through pause, hidden, pagehide, reset: the page\'s save is untouched');
  check(!page.rt.saves.writing && numberOf(page.rt.saves.unwritten()[KEY], 2) > 0, 'the session\'s own progress kept in memory (side08Runtime.saves.unwritten())');
});

scenario('getAll times out: no saves and no writes until it answers; then the next reset reads them and writing starts', async (check) => {
  const store = pageSaves(new Map([[KEY, saveText([3, 4, 100])]]), { delay: 600, timeout: 200 });
  const t0 = Date.now();
  const page = await savetest({ side08Saves: store.fns }, 1);
  const waited = Date.now() - t0;
  page.run(1.5);
  check(waited < 550 && page.gpio[0] === 0 && store.puts.length === 0, `started after ${waited} ms with no saves; no write`);
  await sleep(500); // getAll answers
  page.run(1.5);
  check(store.puts.length === 0, 'answered: still no write before the cart restarts');
  page.context.Module.pico8Reset();
  page.run(0.2);
  page.gpio[8] = 1; // the core cleared the pins as the cart restarted
  check(page.gpio[0] === 3 && page.gpio[1] === 4, `after the reset the cart reads the late saves: pins ${page.gpio[0]} ${page.gpio[1]}`);
  page.run(1.5);
  const last = store.puts.at(-1);
  check(store.puts.length >= 1 && numberOf(last.text, 0) === 3 && numberOf(last.text, 2) > 100, `then writes, from the page's save: dget = 3, 4, ${last && numberOf(last.text, 2)}`);
});

scenario('a getAll entry that is not text: that key is never written, the others are', async (check) => {
  const store = pageSaves(new Map([[KEY, 42]]));
  const page = await savetest({ side08Saves: store.fns }, 1);
  page.gpio[8] = 1;
  page.run(1.5);
  page.gpio[8] = 3; // side08_savetest2
  page.run(0.5);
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
  page.run(2.5);
  await sleep(10);
  failing = false;
  page.gpio[8] = 0;
  page.run(1.5);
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
      document: { getElementById: el, querySelectorAll: () => [] },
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
    page.run(seconds);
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
  page.run(0.1);
  vm.runInContext(savesSrc, page.context);
  page.gpio[8] = 1;
  page.run(2);
  check(store.puts.length === 0 && page.st.system_messages.some((m) => /after the first step/.test(m)), 'no write, said in system_messages');
});

if (existsSync(WOODWORM)) {
  scenario('Woodworm: the level picked is saved (dset(1, level)) and read back after a reload', async (check) => {
    const store = pageSaves();
    const bytes = new Uint8Array(readFileSync(WOODWORM));
    const start = async () => {
      const page = makePage({ globals: { side08Saves: pageSaves(store.kept).fns }, cart: bytes });
      await page.rt.ready;
      page.run(2);
      return page;
    };
    const page = makePage({ globals: { side08Saves: store.fns }, cart: bytes });
    await page.rt.ready;
    page.run(2);
    page.press(0x20, 0.1); // X: the help
    page.run(1.5);
    page.press(0x20, 0.1); // X: level select
    page.run(1.5);
    page.press(0x2, 0.1); // right, right: level 3
    page.press(0x2, 0.1);
    page.press(0x20, 0.1); // X: play it (load_level: dset(1, 3))
    page.run(1.5);
    const saved = store.kept.get('spratt_woodworm_1');
    check(saved && numberOf(saved, 1) === 3, `"spratt_woodworm_1" written, dget(1) = ${saved && numberOf(saved, 1)}`);
    const again = await start();
    check(numberOf(again.coreText(), 1) === 3, `after a reload Woodworm's dget(1) is ${numberOf(again.coreText(), 1)}`);
  });
}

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
if (!existsSync(WOODWORM)) console.log(`(skipped: ${WOODWORM} not found)`);
console.log(`\n${scenarios.length - failed}/${scenarios.length} scenarios passed`);
process.exit(failed ? 1 : 0);
