// runtime.js's proof, in Node: the page API on a fake page with a clock it is
// handed (performance.now and requestAnimationFrame are the test's).
//
//   node platform/web/test/page-proof.mjs      (make -C platform/web page-proof)
//
// Each scenario runs runtime.js in a fresh vm context: a minimal DOM (document,
// window events, a canvas whose 2D context keeps what putImageData drew) and a
// fresh side08.node.js instance. Exits 1 on any failure.

import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fnv1a } from './driver.mjs';
import { romFromPng } from './page-cartjs.mjs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, '..');
const root = path.resolve(web, '../..');
const createSide08 = require(path.join(web, 'dist', 'side08.node.js'));
const runtimeSrc = readFileSync(path.join(web, 'runtime.js'), 'utf8');
const cart = (name) => new Uint8Array(readFileSync(path.join(root, 'test/carts', name)));
// Woodworm is not ours: not in the repo. $WOODWORM (the Makefile passes its
// own), else the Makefile's default.
const WOODWORM = process.env.WOODWORM || path.join(os.homedir(), 'Dev/side-08-carts/woodworm.p8.png');
const NO_WOODWORM = `Woodworm NOT FOUND at ${WOODWORM}: its cases did not run (set WOODWORM to the cart's path)`;
if (!existsSync(WOODWORM)) console.log(NO_WOODWORM);

// --- the fake page -----------------------------------------------------------

// scripts: the page's scripts, run in order; default: runtime.js on a page
// that set Module.canvas (and `module`'s keys), with side08.node.js's factory
// as createSide08.
function makePage({ globals = {}, hooks, scripts, module = {} } = {}) {
  const clock = { t: 1000 };
  let rafQueue = [];
  const raf = { asked: 0, next: 1 };
  const listeners = {};
  const on = (target) => (type, fn) => ((listeners[target + type] ||= []).push(fn));
  const fire = (target, type, e = {}) => {
    const ev = { type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, target: null, ...e };
    for (const fn of listeners[target + type] || []) fn(ev);
    return ev;
  };

  const canvas = {
    tagName: 'CANVAS',
    width: 300,
    height: 150,
    style: {},
    puts: 0,
    pixels: null,
    addEventListener: on('canvas:'),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 512, height: 512 }),
    getContext: () => ({
      createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: (img) => {
        canvas.puts++;
        canvas.pixels = Uint8Array.from(img.data);
      },
    }),
  };
  const document = {
    body: { tagName: 'BODY' },
    documentElement: { tagName: 'HTML' },
    hidden: false,
    hasFocus: () => true,
    querySelector: (s) => (s === 'canvas' ? canvas : null),
    getElementById: (id) => (id === 'canvas' ? canvas : null),
    addEventListener: on('doc:'),
  };
  const posted = [];
  const intervals = [];
  const pads = [];
  const context = {
    console,
    document,
    TextDecoder,
    atob,
    setInterval: (fn) => intervals.push(fn),
    parent: { postMessage: (msg) => posted.push(msg) },
    location: { origin: 'null', search: '' },
    navigator: { getGamepads: () => pads },
    performance: { now: () => clock.t },
    requestAnimationFrame: (fn) => {
      raf.asked++;
      const id = raf.next++;
      rafQueue.push({ id, fn });
      return id;
    },
    cancelAnimationFrame: (id) => (rafQueue = rafQueue.filter((x) => x.id !== id)),
    addEventListener: on('win:'),
    fetch: async () => {
      throw new Error('no fetch in the proof');
    },
    ...(scripts ? {} : { createSide08, Module: { canvas, print: () => {}, printErr: () => {}, ...module } }),
    ...globals,
  };
  context.window = context;
  if (hooks) context.side08Hooks = hooks;
  vm.createContext(context);
  (scripts || [runtimeSrc]).forEach((src, i) => vm.runInContext(src, context, { filename: `script ${i}` }));

  const page = {
    context,
    canvas,
    document,
    clock,
    posted,
    intervals,
    pads,
    raf,
    listeners,
    pending: () => rafQueue.length,
    rt: context.side08Runtime,
    get m() {
      return context.side08Runtime.module;
    },
    // One animation frame, `ms` after the last.
    frame(ms) {
      clock.t += ms;
      const q = rafQueue;
      rafQueue = [];
      for (const { fn } of q) fn(clock.t);
    },
    // `seconds` of a display at `hz` (jitter: +-ms per frame, deterministic).
    run(seconds, hz = 60, jitter = 0) {
      const n = Math.round(seconds * hz);
      let drift = 0;
      for (let i = 0; i < n; i++) {
        const j = jitter ? (i % 2 ? jitter : -jitter) : 0;
        page.frame(1000 / hz + j - drift);
        drift = j;
      }
    },
    key: (type, code, key = '', target = document.body) => fire('doc:', type, { code, key, target }),
    // mousedown on the document, mousemove/mouseup on the window, as browsers bubble them
    mouse: (type, x, y, buttons, target = canvas) =>
      fire(type === 'mousedown' ? 'doc:' : 'win:', type, { clientX: x, clientY: y, buttons, target }),
    fire,
    canvasHash: () => fnv1a(canvas.pixels),
    colours() {
      const s = new Set();
      for (let i = 0; i < canvas.pixels.length; i += 4) s.add((canvas.pixels[i] << 16) | (canvas.pixels[i + 1] << 8) | canvas.pixels[i + 2]);
      return s.size;
    },
    frameHash: () => (page.m._side08_frame_hash() >>> 0).toString(16).padStart(8, '0'),
  };
  return page;
}

// A page whose cart is `src` (Module.side08Cart) or the export's globals.
async function startPage(opts = {}) {
  const globals = { ...(opts.globals || {}) };
  const page = makePage({ globals, hooks: opts.hooks });
  if (opts.cart !== undefined) page.context.Module.side08Cart = opts.cart;
  await page.rt.ready;
  return page;
}

// A hook that seeds the cart before its first step: runs are reproducible.
const seeded = (seed = 0x10000) => ({ beforeFirstStep: [(rt) => rt.module._side08_set_seed(seed)] });

// --- scenarios -------------------------------------------------------------------

const scenarios = [];
const scenario = (name, fn) => scenarios.push({ name, fn });

for (const [hz, jitter] of [[50, 0], [60, 0], [120, 0], [60, 1.5], [59.94, 0], [144, 0], [30, 0]]) {
  scenario(`loop: 60 steps a second at ${hz} Hz${jitter ? ` (jitter +-${jitter} ms)` : ''} over 10 s`, async (check) => {
    const page = await startPage({ cart: cart('seedtest.p8') });
    const per = [];
    for (let s = 0; s < 10; s++) {
      const before = page.rt.steps;
      page.run(1, hz, jitter);
      per.push(page.rt.steps - before);
    }
    const total = page.rt.steps;
    const expected = Math.round(((page.clock.t - 1000) * 60) / 1000);
    check(Math.abs(total - expected) <= 1, `${total} steps in ${((page.clock.t - 1000) / 1000).toFixed(3)} s (expected ${expected} +-1); per second: ${per.join(' ')}`);
    check(per.every((n) => Math.abs(n - 60) <= 1), 'each second 60 +-1');
    check(page.context.pico8_state.frame_number === page.m._side08_frame_count() && page.m._side08_frame_count() === total, `pico8_state.frame_number = ${page.context.pico8_state.frame_number}`);
    check(page.canvas.puts > 0 && page.canvasHash() === fnv1a(page.m.HEAPU8.subarray(page.m._side08_frame_rgba(), page.m._side08_frame_rgba() + 65536)), `drawn ${page.canvas.puts} times; the canvas shows the last frame`);
  });
}

scenario('loop: a 5 s stall runs at most 8 steps, then 60 a second again', async (check) => {
  const page = await startPage({ cart: cart('seedtest.p8') });
  page.run(1);
  const a = page.rt.steps;
  page.frame(5000);
  const stall = page.rt.steps - a;
  check(stall <= 8 && stall > 0, `${stall} steps for the 5 s frame (cap 8)`);
  const b = page.rt.steps;
  page.run(2);
  check(Math.abs(page.rt.steps - b - 120) <= 1, `then ${page.rt.steps - b} steps in 2 s`);
});

scenario('loop: draws only when a step drew (30 fps cart at 120 Hz)', async (check) => {
  const page = await startPage({ cart: cart('inputtest.p8') });
  page.run(1, 120);
  const puts = page.canvas.puts;
  check(puts >= 29 && puts <= 32, `${puts} draws in 1 s for a 30 fps cart over 60 steps and 120 frames`);
});

scenario('input: pico8_buttons held bits reach the cart; a press between two steps counts once', async (check) => {
  const page = await startPage({ cart: cart('inputtest.p8') });
  const gpio = page.context.pico8_gpio;
  const btn = page.context.pico8_buttons;
  page.run(0.5);
  btn[0] = 0x10; // O held, less than btnp's repeat delay (15 updates)
  page.run(0.3);
  btn[0] = 0;
  page.run(0.2);
  check(gpio[0] === 1, `O pressed once: pin 0 = ${gpio[0]}`);
  check(gpio[15] >= 8 && gpio[15] <= 10, `btn(4) held for about 9 updates: pin 15 = ${gpio[15]}`);
  // keyboard: X by its keys, press and release inside one animation frame
  for (const code of ['KeyX', 'KeyV', 'KeyM']) {
    page.frame(5);
    const e = page.key('keydown', code);
    page.key('keyup', code);
    check(e.defaultPrevented, `${code} taken`);
    page.run(0.1);
  }
  check(gpio[1] === 3, `X, V, M each read once: pin 1 = ${gpio[1]}`);
  page.key('keydown', 'KeyZ');
  page.run(0.1);
  page.key('keyup', 'KeyZ');
  page.key('keydown', 'KeyC');
  page.key('keyup', 'KeyC');
  page.run(0.1);
  check(gpio[0] === 3, `Z and C: pin 0 = ${gpio[0]}`);
  const other = page.key('keydown', 'KeyQ', 'q'); // inputtest is a devkit cart: every key is typed
  check(other.defaultPrevented, 'devkit cart: Q taken (typed)');
});

scenario('input: typed keys (devkit) and the mouse on the canvas', async (check) => {
  const page = await startPage({ cart: cart('inputtest.p8') });
  const gpio = page.context.pico8_gpio;
  page.run(0.5);
  page.key('keydown', 'KeyA', 'a');
  page.key('keyup', 'KeyA', 'a');
  page.run(0.1);
  page.key('keydown', 'Backspace', 'Backspace');
  page.run(0.1);
  const mod = page.key('keydown', 'KeyR', 'r');
  const f = { ...page.fire('doc:', 'keydown', { code: 'KeyR', key: 'r', metaKey: true }) };
  page.run(0.1);
  check(gpio[0x0e] === 3 && gpio[0x10] === 97 && gpio[0x11] === 8 && gpio[0x12] === 114, `typed a, backspace, r: count ${gpio[0x0e]}, ords ${gpio[0x10]} ${gpio[0x11]} ${gpio[0x12]}`);
  check(mod.defaultPrevented && !f.defaultPrevented, 'Cmd+R left to the browser');
  page.mouse('mousemove', 256, 128, 0);
  page.mouse('mousedown', 256, 128, 1);
  page.run(0.1);
  page.mouse('mouseup', 256, 128, 0);
  page.run(0.1);
  check(gpio[0x0a] === 64 && gpio[0x0b] === 32, `mouse at 64,32: pins ${gpio[0x0a]},${gpio[0x0b]}`);
  check((gpio[0x0c] & 1) === 1, `left button seen: pin 12 = ${gpio[0x0c]}`);
  check(page.context.pico8_mouse.join() === '64,32,0', `pico8_mouse = ${page.context.pico8_mouse.join()}`);
});

scenario('input: a non-devkit cart leaves other keys to the page', async (check) => {
  const page = await startPage({ cart: cart('seedtest.p8') });
  page.run(0.2);
  check(!page.key('keydown', 'KeyQ', 'q').defaultPrevented, 'Q not taken');
  check(!page.key('keydown', 'Tab', 'Tab').defaultPrevented, 'Tab not taken');
  check(page.key('keydown', 'ArrowUp', 'ArrowUp').defaultPrevented, 'arrows taken');
});

scenario('pause: the menu bit pauses once; Enter and P; pico8SetPaused / TogglePaused', async (check) => {
  const page = await startPage({ cart: cart('inputtest.p8') });
  const st = page.context.pico8_state;
  const M = page.context.Module;
  const btn = page.context.pico8_buttons;
  page.run(0.5);
  btn[0] = 0x40;
  page.run(1);
  check(st.is_paused === 1, `menu bit held 1 s: paused once (${st.is_paused})`);
  btn[0] = 0;
  page.run(0.2);
  btn[0] = 0x40;
  page.run(0.2);
  btn[0] = 0;
  page.run(0.2);
  check(st.is_paused === 0, `pressed again: closed (${st.is_paused})`);
  page.key('keydown', 'Enter', 'Enter');
  page.run(0.2);
  page.key('keyup', 'Enter', 'Enter');
  check(st.is_paused === 1, 'Enter opens');
  page.key('keydown', 'KeyP', 'p');
  page.key('keyup', 'KeyP', 'p');
  page.run(0.2);
  check(st.is_paused === 0, 'P closes');
  M.pico8SetPaused(true);
  check(st.is_paused === 1, 'pico8SetPaused(true): paused at once');
  M.pico8SetPaused(true);
  page.run(0.1);
  check(st.is_paused === 1, 'pico8SetPaused(true) again: still paused');
  M.pico8SetPaused(false);
  check(st.is_paused === 0, 'pico8SetPaused(false): closed at once');
  M.pico8TogglePaused();
  check(st.is_paused === 1, 'pico8TogglePaused: open');
  page.context.pico8TogglePaused();
  check(st.is_paused === 0, 'the global pico8TogglePaused: closed');
  // page -> cart pins: pin 8 = 1 makes inputtest suppress the pause once
  page.context.pico8_gpio[8] = 1;
  page.run(0.1);
  M.pico8SetPaused(1);
  check(st.is_paused === 0, 'pico8_gpio[8] = 1 reached the cart: the pause is refused once');
  page.context.pico8_gpio[8] = 0;
  page.run(0.1);
  M.pico8SetPaused(1);
  check(st.is_paused === 1, 'then opens');
  M.pico8SetPaused(0);
  // pause from the page drops a pending menu press
  page.frame(1);
  page.key('keydown', 'Enter', 'Enter'); // given to the core at once, acted on at the next step
  M.pico8SetPaused(0);
  page.run(0.2);
  page.key('keyup', 'Enter', 'Enter');
  check(st.is_paused === 0, "the page's pico8SetPaused(0) wins over a pending menu press");
});

scenario('reset: pico8Reset restarts from the kept bytes; frame_number follows', async (check) => {
  const page = await startPage({ cart: cart('inputtest.p8'), hooks: seeded() });
  const st = page.context.pico8_state;
  page.run(2);
  check(Math.abs(st.frame_number - 120) <= 1, `frame_number ${st.frame_number} after 2 s`);
  page.context.pico8_buttons[0] = 0x10;
  page.run(0.2);
  page.context.pico8_buttons[0] = 0;
  page.run(0.2);
  check(page.context.pico8_gpio[0] === 1, 'one O press counted');
  page.context.Module.pico8Reset();
  check(st.frame_number === 0, 'frame_number 0 right after pico8Reset');
  page.run(1);
  check(Math.abs(st.frame_number - 60) <= 1, `frame_number ${st.frame_number} 1 s after`);
  check(page.context.pico8_gpio[0] === 0, 'the cart started again: its count is 0');
  page.context.Module.pico8Reset();
  page.run(0.5);
  check(Math.abs(st.frame_number - 30) <= 1 && st.side08_start_screen === 0, 'reset twice');
});

scenario('cart: _cartdat (an export ROM, 32,768 bytes) draws as its .p8', async (check) => {
  const rom = Array.from(cart('seedtest.rom'));
  const a = await startPage({ globals: { _cartname: ['seedtest.p8'], _cartdat: rom }, hooks: seeded() });
  a.run(1);
  const b = await startPage({ cart: cart('seedtest.p8'), hooks: seeded() });
  b.run(1);
  check(a.rt.steps === b.rt.steps, `same steps (${a.rt.steps})`);
  check(a.canvasHash() === b.canvasHash(), `same canvas ${a.canvasHash()}`);
  check(a.colours() >= 5, `${a.colours()} colours on the canvas`);
  check(a.canvas.width === 128 && a.canvas.style.imageRendering === 'pixelated', 'canvas 128x128, pixelated');
  const c = await startPage({ globals: { _cartname: ['seedtest.p8', 'other.p8'], _cartdat: [...rom, ...Array(5000).fill(7)] }, hooks: seeded() });
  c.run(1);
  check(c.canvasHash() === b.canvasHash(), '_cartdat longer than 32,768 bytes: the first 32,768 are the ROM');
});

// cartparsetest has no loop (its code is a=1): its sprites show it loaded.
const pngs = [['cartparsetest.p8.png', cart('cartparsetest.p8.png')], ['test_legacypng_cart.p8.png', cart('test_legacypng_cart.p8.png')]];
if (existsSync(WOODWORM)) pngs.push(['woodworm.p8.png', new Uint8Array(readFileSync(WOODWORM))]);
for (const [name, bytes] of pngs) {
  scenario(`cart: ${name} as bytes, and as its ROM in _cartdat`, async (check) => {
    const a = await startPage({ cart: bytes, hooks: seeded() });
    a.run(3);
    check(a.context.pico8_state.side08_start_screen === 0, `running (start screen ${a.context.pico8_state.side08_start_screen} ${a.context.pico8_state.side08_error})`);
    const h = a.m.HEAPU8, ram = a.m._side08_ram();
    if (name === 'cartparsetest.p8.png') check(h[ram] === 0xff && h[ram + 1] === 0x01, `its sprites in memory: ${h[ram].toString(16)} ${h[ram + 1].toString(16)}`);
    else check(a.canvas.puts > 0 && a.colours() >= 2, `drawn ${a.canvas.puts} times, ${a.colours()} colours, canvas ${a.canvasHash()}`);
    const b = await startPage({ globals: { _cartname: [name], _cartdat: Array.from(romFromPng(bytes)) }, hooks: seeded() });
    b.run(3);
    check(b.canvasHash() === a.canvasHash() && a.rt.steps === b.rt.steps, `the ROM from the PNG draws the same (${b.canvasHash()})`);
  });
}

scenario('cart: none at first, then side08Runtime.load(bytes)', async (check) => {
  const page = await startPage();
  page.run(0.5);
  check(page.rt.steps === 0 && page.canvas.puts === 0, 'no cart: no step, no draw');
  check(await page.rt.load(cart('seedtest.p8')), 'load() true');
  page.run(0.5);
  check(Math.abs(page.rt.steps - 30) <= 1 && page.canvas.puts > 0, `then ${page.rt.steps} steps, drawn`);
  check((await page.rt.load(new TextEncoder().encode('not a cart'))) === false, 'load() of junk: false, the cart keeps running');
  page.run(0.2);
  check(page.context.pico8_state.side08_start_screen === 0, 'still running');
});

scenario('hooks: beforeFirstStep awaited, afterStep once a step, hidden on visibilitychange and pagehide', async (check) => {
  let release;
  const calls = { before: 0, after: 0, results: new Set(), hidden: [] };
  const hooks = {
    beforeFirstStep: [
      () => {
        calls.before++;
        return new Promise((r) => (release = r));
      },
    ],
    afterStep: [(rt, r) => (calls.after++, calls.results.add(r))],
    hidden: [(rt, why) => calls.hidden.push(why)],
  };
  const page = makePage({ hooks });
  page.context.Module.side08Cart = cart('seedtest.p8');
  let ready = false;
  page.rt.ready.then(() => (ready = true));
  for (let i = 0; i < 50 && !release; i++) await new Promise((r) => setTimeout(r, 10));
  check(calls.before === 1 && !!release, 'beforeFirstStep called once');
  page.run(1);
  check(page.rt.steps === 0 && calls.after === 0 && !ready, 'no step while it is pending');
  release();
  await page.rt.ready;
  page.run(2);
  check(calls.after === page.rt.steps && Math.abs(calls.after - 120) <= 1, `afterStep ${calls.after} times for ${page.rt.steps} steps`);
  check([...calls.results].join() === '1', `results ${[...calls.results]}`);
  page.document.hidden = true;
  page.fire('doc:', 'visibilitychange');
  page.document.hidden = false;
  page.fire('doc:', 'visibilitychange');
  page.fire('win:', 'pagehide');
  check(calls.hidden.join() === 'visibilitychange,pagehide', `hidden: ${calls.hidden.join()}`);
  // a hook pushed later is called too; a throwing hook doesn't stop the loop
  let late = 0;
  const err = console.error;
  console.error = () => {};
  page.context.side08Hooks.afterStep.push(() => late++, () => {
    throw new Error('boom');
  });
  page.run(0.5);
  console.error = err;
  check(Math.abs(late - 30) <= 1, `a hook pushed later: ${late} calls`);
  check(Math.abs(page.rt.steps - 150) <= 1, 'a throwing hook: the loop goes on');
});

scenario('sound: pico8ToggleSound flips sound_volume and calls the sound hooks', async (check) => {
  const seen = [];
  const page = await startPage({ cart: cart('seedtest.p8'), hooks: { sound: [(rt, v) => seen.push(v)] } });
  const st = page.context.pico8_state;
  check(st.sound_volume === 256, 'on at first');
  page.context.Module.pico8ToggleSound();
  page.context.pico8ToggleSound();
  check(seen.join() === '0,256' && st.sound_volume === 256, `hook saw ${seen.join()}`);
  for (const k of ['pico8ToggleControlMenu', 'pico8DragOver', 'pico8DragStop']) page.context.Module[k]();
  check(true, 'the stubs are harmless');
});

scenario('error and shutdown: the start screen, pico8_state.system_messages', async (check) => {
  const page = await startPage({ cart: cart('errortest.p8') });
  const st = page.context.pico8_state;
  page.run(0.5);
  page.context.pico8_gpio[0] = 1; // the cart raises an error
  page.run(0.5);
  check(st.side08_start_screen === 1 && /attempt to index/.test(st.side08_error), `error: ${st.side08_error}`);
  check(st.system_messages.length === 1 && st.system_messages[0].startsWith('cart error: '), `messages: ${JSON.stringify(st.system_messages)}`);
  check(page.colours() >= 2, "fake-08's start screen drawn");
  page.context.Module.pico8Reset();
  page.run(0.5);
  check(st.side08_start_screen === 0 && st.side08_error === '', 'reset: running again');
  page.context.pico8_gpio[0] = 2; // extcmd("shutdown")
  page.run(0.5);
  check(st.shutdown_requested === 1 && st.side08_start_screen === 2 && st.system_messages[1] === 'cart shutdown', 'shutdown_requested');
  page.context.Module.pico8Reset();
  page.run(0.2);
  check(st.shutdown_requested === 0, 'reset clears shutdown_requested');
});

// frame.html's host script, run with ?search and a fetch that serves dist/ (and
// the test carts): the srcdoc it writes, and what it fetched.
async function frameSrcdoc(search, extra = {}) {
  const html = readFileSync(path.join(web, 'frame.html'), 'utf8');
  const hostJs = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => x[1]).join('\n');
  const els = {};
  const sent = [];
  const el = (id) => (els[id] ||= { id, textContent: '', srcdoc: '', onclick: null, addEventListener() {}, focus() {}, contentWindow: { postMessage: (m) => sent.push(m) } });
  const hostListeners = [];
  const docListeners = [];
  const served = [];
  // full screen: the host page's document, and the frame element's requestFullscreen
  const fullscreen = { requests: 0 };
  const document = {
    getElementById: el,
    querySelectorAll: () => [],
    addEventListener: (type, fn) => docListeners.push([type, fn]),
    fullscreenElement: null,
    exitFullscreen() {
      this.fullscreenElement = null;
      return Promise.resolve();
    },
  };
  el('widget').requestFullscreen = () => {
    fullscreen.requests++;
    document.fullscreenElement = el('widget');
    return Promise.resolve();
  };
  const host = {
    console, URLSearchParams, URL, btoa, Uint8Array, String, Math, RegExp,
    location: { search, href: 'http://localhost:8000/frame.html', origin: 'http://localhost:8000' },
    document,
    addEventListener: (type, fn) => hostListeners.push([type, fn]),
    fetch: async (url) => {
      served.push(url);
      if (extra[url] != null) return new Response(extra[url]);
      const file = url.startsWith('test/') ? path.join(root, 'test/carts', url.slice(5)) : path.join(web, url === 'runtime.js' ? 'runtime.js' : 'dist/' + url);
      return new Response(readFileSync(file));
    },
  };
  host.window = host;
  vm.createContext(host);
  vm.runInContext(hostJs, host);
  for (let i = 0; i < 100 && !el('widget').srcdoc; i++) await new Promise((r) => setTimeout(r, 10));
  // the frame posting its state to the host
  const post = (data) => hostListeners.forEach(([type, fn]) => type === 'message' && fn({ source: el('widget').contentWindow, data }));
  const fireDoc = (type) => docListeners.forEach(([t, fn]) => t === type && fn({ type }));
  return { srcdoc: el('widget').srcdoc, served, els, sent, post, document, fullscreen, fireDoc };
}

scenario('frame.html: its srcdoc plays with nothing fetched inside the frame (Node imitates the frame: the opaque origin and the sandbox are proved only in a browser)', async (check, note) => {
  const { srcdoc, served } = await frameSrcdoc('?cart=test/inputtest.p8');
  check(srcdoc.length > 800000, `srcdoc written: ${Math.round(srcdoc.length / 1024)} KB; the host fetched ${served.join(', ')}`);
  check(!/<script/.test(srcdoc.replace(/<script>[\s\S]*?<\/script>/g, '')), 'every script inline: no <script src> in the srcdoc');
  const inner = [...srcdoc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => x[1].replace(/<\\\/script/g, '</script'));
  check(/Module\.side08Cart = \{ base64: "[A-Za-z0-9+/=]+" \}/.test(inner[0]), 'the cart inlined as { base64 }');
  check(inner.length >= 4, `${inner.length} inline scripts: setup, side08.single.js, runtime.js, the bridge, and the sound's and saves.js`);
  // The frame: the fake page, fetch forbidden (it throws), no createSide08 given.
  const page = makePage({ scripts: inner });
  // saves.js asks the page for its saves before the first step: none kept.
  for (let i = 0; i < 500 && !page.posted.some((p) => p.side08Saves === 'getAll'); i++) await new Promise((r) => setTimeout(r, 10));
  const ask = page.posted.find((p) => p.side08Saves === 'getAll');
  page.fire('win:', 'message', { source: page.context.parent, data: { side08Saves: 'all', id: ask && ask.id, saves: {} } });
  await page.rt.ready;
  page.run(1);
  check(Math.abs(page.rt.steps - 60) <= 1 && page.canvas.puts > 0, `${page.rt.steps} steps, drawn ${page.canvas.puts} times`);
  page.intervals.forEach((fn) => fn());
  const st = page.posted.at(-1)?.side08State;
  check(st && Math.abs(st.frame_number - 60) <= 1 && st.is_paused === 0, `the bridge posts the state: ${JSON.stringify(st)}`);
  note('NOT proved here: the opaque origin, the sandbox, the absence of storage and fetch in a real frame; Node only runs the srcdoc\'s scripts with fetch removed. Those are proved in a browser.');
});

scenario('frame.html ?held=1: nothing runs in the frame until the host sends begin; suspend and resume by message', async (check, note) => {
  const { srcdoc } = await frameSrcdoc('?cart=test/inputtest.p8&held=1');
  const inner = [...srcdoc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => x[1].replace(/<\\\/script/g, '</script'));
  check(/Module\.side08Start = "held"/.test(inner[0]), "the setup holds it: Module.side08Start = 'held'");
  const page = makePage({ scripts: inner });
  const send = (what) => page.fire('win:', 'message', { source: page.context.parent, data: { side08: what } });
  await later();
  page.run(0.5);
  check(page.m === null && page.rt.steps === 0 && !page.posted.some((p) => p.side08Saves), 'held: no module, no step, saves.js asked nothing');
  note(`audio.js's own animation-frame watch asks frames while held (${page.raf.asked} here): audio.js is agent K's (widget-feedback.md, point 2)`);
  send('begin');
  for (let i = 0; i < 500 && !page.posted.some((p) => p.side08Saves === 'getAll'); i++) await later();
  const ask = page.posted.find((p) => p.side08Saves === 'getAll');
  page.fire('win:', 'message', { source: page.context.parent, data: { side08Saves: 'all', id: ask && ask.id, saves: {} } });
  await page.rt.ready;
  page.run(1);
  check(Math.abs(page.rt.steps - 60) <= 1, `begin: ${page.rt.steps} steps in 1 s`);
  send('suspend');
  page.run(1);
  page.intervals.forEach((fn) => fn());
  const st = page.posted.at(-1)?.side08State;
  check(Math.abs(page.rt.steps - 60) <= 1 && st && st.side08_suspended === 1 && st.begun === true, `suspend: no step (${page.rt.steps}); the bridge posts side08_suspended ${st && st.side08_suspended}`);
  send('resume');
  page.run(1);
  check(Math.abs(page.rt.steps - 120) <= 1, `resume: ${page.rt.steps} steps`);
});

scenario('frame.html ?held=1&cartjs=: an export script whose _cartdat is longer than 32,768 bytes plays when begun', async (check) => {
  const rom = Array.from(cart('seedtest.rom'));
  const js = `var _cartname = ['seedtest.p8'];\nvar _cartdat = [${[...rom, ...Array(5000).fill(7)].join(',')}];\n`;
  const { srcdoc } = await frameSrcdoc('?cartjs=export.js&held=1', { 'export.js': js });
  const inner = [...srcdoc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => x[1].replace(/<\\\/script/g, '</script'));
  const page = makePage({ scripts: inner });
  page.fire('win:', 'message', { source: page.context.parent, data: { side08: 'begin' } });
  for (let i = 0; i < 500 && !page.posted.some((p) => p.side08Saves === 'getAll'); i++) await later();
  const ask = page.posted.find((p) => p.side08Saves === 'getAll');
  page.fire('win:', 'message', { source: page.context.parent, data: { side08Saves: 'all', id: ask && ask.id, saves: {} } });
  await page.rt.ready;
  page.run(1);
  const st = page.context.pico8_state;
  check(st.system_messages.length === 0 && st.side08_start_screen === 0 && Math.abs(page.rt.steps - 60) <= 1 && !!page.canvas.pixels && page.colours() >= 5, `the ROM (its first 32,768 bytes) runs: ${page.rt.steps} steps, ${page.canvas.pixels ? page.colours() : 0} colours, said ${JSON.stringify(st.system_messages)}`);
  page.intervals.forEach((fn) => fn());
  check(page.posted.at(-1)?.side08State?.begun === true, 'the bridge says begun');
  page.fire('win:', 'message', { source: page.context.parent, data: { side08: 'begin' } }); // already begun: a load()
  await later();
  check(st.system_messages.length === 0 && Math.abs(page.m._side08_frame_count()) <= 2, `begin again: the cart loaded again (frame ${page.m._side08_frame_count()})`);
});

scenario('frame.html ?held=1: the play button stays hidden once clicked; a failed first begin said once; an empty _cartdat is no cart', async (check) => {
  // the host: click, then a state post from a frame not yet begun
  const h = await frameSrcdoc('?cart=test/inputtest.p8&held=1');
  const b = h.els['b-begin'];
  check(b.hidden === false, 'held: the play button shown');
  b.onclick.call(b);
  check(b.hidden === true && h.sent.some((m) => m.side08 === 'begin'), 'clicked: hidden, begin sent');
  h.post({ side08State: { begun: false, side08_suspended: 0, is_paused: 0, sound_volume: 256, system_messages: [], frame_number: 0, steps: 0 } });
  check(b.hidden === true, 'a state post before ready (begun false): still hidden');
  // the frame: a module that can't be made, begin sent once
  const inner = (srcdoc) => [...srcdoc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => x[1].replace(/<\\\/script/g, '</script'));
  const scripts = inner(h.srcdoc);
  const at = scripts.findIndex((x) => /side08Runtime/.test(x) && /side08Start/.test(x));
  await quiet(async () => {
    const page = makePage({ scripts: [...scripts.slice(0, at), 'createSide08 = function () { throw new Error("no wasm here"); };', ...scripts.slice(at)] });
    page.fire('win:', 'message', { source: page.context.parent, data: { side08: 'begin' } });
    await later();
    const msgs = page.context.pico8_state.system_messages;
    check(msgs.length === 1 && /no wasm here/.test(msgs[0]), `a failed first begin: said once (${JSON.stringify(msgs)})`);
    page.fire('win:', 'message', { source: page.context.parent, data: { side08: 'begin' } }); // a load() now
    await later();
    check(msgs.length === 2 && /^frame: begin: /.test(msgs[1]), `a begin after it (a load()): said by the frame (${msgs[1]})`);
  });
  // a first cart that is not a cart: said once (by start(), not the frame), and begun (the loop runs)
  await quiet(async () => {
    const j = await frameSrcdoc('?cartjs=junk.js&held=1', { 'junk.js': "var _cartname = ['junk.p8'];\nvar _cartdat = [1, 2, 3];\n" });
    const page = makePage({ scripts: inner(j.srcdoc) });
    page.fire('win:', 'message', { source: page.context.parent, data: { side08: 'begin' } });
    for (let i = 0; i < 500 && !page.posted.some((p) => p.side08Saves === 'getAll'); i++) await later();
    const ask = page.posted.find((p) => p.side08Saves === 'getAll');
    page.fire('win:', 'message', { source: page.context.parent, data: { side08Saves: 'all', id: ask && ask.id, saves: {} } });
    await page.rt.ready;
    await later();
    page.intervals.forEach((fn) => fn());
    const st = page.posted.at(-1)?.side08State;
    const msgs = page.context.pico8_state.system_messages;
    check(msgs.length === 1 && /not a cart/.test(msgs[0]) && st && st.begun === true, `a first begin of a cart that is not a cart: said once (${JSON.stringify(msgs)}), the bridge says begun (${st && st.begun})`);
  });
  // an empty _cartdat
  const e = await frameSrcdoc('?cartjs=empty.js&held=1', { 'empty.js': "var _cartname = ['none.p8'];\nvar _cartdat = [];\n" });
  const page = makePage({ scripts: inner(e.srcdoc) });
  page.fire('win:', 'message', { source: page.context.parent, data: { side08: 'begin' } });
  for (let i = 0; i < 500 && !page.posted.some((p) => p.side08Saves === 'getAll'); i++) await later();
  const ask = page.posted.find((p) => p.side08Saves === 'getAll');
  page.fire('win:', 'message', { source: page.context.parent, data: { side08Saves: 'all', id: ask && ask.id, saves: {} } });
  await page.rt.ready;
  page.run(0.3);
  check(page.context.pico8_state.system_messages.length === 0 && page.rt.steps === 0 && page.m !== null, `an empty _cartdat: begun with no cart, nothing said (${JSON.stringify(page.context.pico8_state.system_messages)})`);
});

// The pause menu, on pausemenu.p8: the frame's indexed pixels, and presses as a
// page makes them (pico8_buttons, 0.1 s held, 0.1 s released).
function menuTools(page) {
  const btn = page.context.pico8_buttons;
  const px = (x, y) => page.m.HEAPU8[page.m._side08_frame_indexed() + y * 128 + x];
  const lit = (x0, y0, x1, y1, c = 7) => {
    let n = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (px(x, y) === c) n++;
    return n;
  };
  const press = (...bits) => {
    for (const b of bits) {
      btn[0] = b;
      page.run(0.1);
      btn[0] = 0;
      page.run(0.1);
    }
  };
  return { px, lit, press, DOWN: 8, UP: 4, LEFT: 1, RIGHT: 2, O: 0x10, X: 0x20, MENU: 0x40 };
}

scenario('pause menu: QUIT and FULLSCREEN shown when the page handles them (Module.side08Quit, side08Fullscreen); their hooks and pico8_state', async (check) => {
  const calls = { quit: 0, fullscreen: 0 };
  const page = await startPage({ cart: cart('pausemenu.p8'), hooks: { quit: [() => calls.quit++], fullscreen: [() => calls.fullscreen++] } });
  const st = page.context.pico8_state;
  const M = page.context.Module;
  const { px, lit, press, DOWN, O } = menuTools(page);
  page.run(0.3);
  M.pico8SetPaused(1);
  page.run(0.1);
  check(px(100, 48) === 7 && px(100, 44) !== 7, 'not handled: continue, options, reset cart (the frame from y 48)');
  M.pico8SetPaused(0);
  M.side08Quit = true;
  M.side08Fullscreen = true;
  page.run(0.1);
  M.pico8SetPaused(1);
  page.run(0.1);
  check(px(100, 44) === 7, 'Module.side08Quit: QUIT shown, last (4 items, the frame from y 44)');
  press(DOWN, DOWN, DOWN, O);
  check(calls.quit === 1 && st.side08_quit_requests === 1 && st.is_paused === 1,
    `QUIT chosen: the quit hook (${calls.quit}), side08_quit_requests ${st.side08_quit_requests}; the menu stays open (${st.is_paused})`);
  M.pico8SetPaused(0);
  M.pico8SetPaused(1);
  page.run(0.1);
  press(DOWN, O);
  check(px(100, 40) === 7, 'Module.side08Fullscreen: FULLSCREEN in OPTIONS (5 items, the frame from y 40)');
  press(DOWN, DOWN);
  // "fullscreen:off", selected at x 35 on row 62: its last character at x 87 to 89
  check(lit(87, 62, 89, 66) > 0 && st.side08_fullscreen === 0, 'FULLSCREEN:OFF');
  press(O);
  check(calls.fullscreen === 1 && st.side08_fullscreen_requests === 1 && calls.quit === 1,
    `FULLSCREEN chosen: the fullscreen hook (${calls.fullscreen}), side08_fullscreen_requests ${st.side08_fullscreen_requests}`);
  page.rt.setFullscreen(true);
  page.run(0.1);
  check(st.side08_fullscreen === 1 && lit(87, 62, 89, 66) === 0 && lit(83, 62, 85, 66) > 0, 'side08Runtime.setFullscreen(true): FULLSCREEN:ON');
  page.rt.setFullscreen(null);
  page.document.fullscreenElement = page.canvas;
  page.run(0.1);
  check(st.side08_fullscreen === 1, 'setFullscreen(null): document.fullscreenElement says it');
  page.document.fullscreenElement = null;
  page.run(0.1);
  check(st.side08_fullscreen === 0 && lit(87, 62, 89, 66) > 0, 'out of full screen: FULLSCREEN:OFF again');
});

scenario('pause menu: SOUND and VOLUME and pico8ToggleSound are one state (pico8_state.sound_volume, the sound hooks)', async (check) => {
  const sounds = [];
  const page = await startPage({ cart: cart('pausemenu.p8'), hooks: { sound: [(rt, v) => sounds.push(v)] } });
  const st = page.context.pico8_state;
  const M = page.context.Module;
  const m = page.m;
  const { px, press, DOWN, LEFT, RIGHT, O } = menuTools(page);
  page.run(0.3);
  check(st.sound_volume === 256 && st.side08_sound === 1 && st.side08_volume === 8 && m._side08_sound() === 1 && m._side08_volume() === 8,
    'at the start: on, volume 8 of 8, sound_volume 256, the core the same');
  M.pico8ToggleSound();
  check(st.sound_volume === 0 && st.side08_sound === 0 && m._side08_sound() === 0 && sounds.join() === '0', 'pico8ToggleSound(): off, in the core too, the sound hook told 0');
  M.pico8SetPaused(1);
  page.run(0.1);
  press(DOWN, O);
  // OPTIONS: sound:off selected (y 50), the volume (y 58) as dots: a hollow 3x3 square from x 66
  check(px(66, 58) !== 7 && px(66, 59) === 7 && px(67, 60) !== 7, 'the menu shows the page\'s off: dots');
  press(O);
  check(st.sound_volume === 256 && st.side08_sound === 1 && sounds.join() === '0,256', `O on SOUND: on again, sound_volume ${st.sound_volume}, the sound hook told 256`);
  check(px(66, 58) === 7 && px(67, 60) === 7, 'blocks');
  press(DOWN, LEFT);
  check(st.sound_volume === 224 && st.side08_volume === 7 && m._side08_volume() === 7 && sounds.at(-1) === 224, `left on VOLUME: 7 steps, sound_volume ${st.sound_volume}`);
  press(RIGHT, RIGHT);
  check(st.sound_volume === 256 && sounds.at(-1) === 256, 'right: 8 steps, no more');
  press(LEFT, LEFT, LEFT);
  M.pico8ToggleSound();
  check(st.sound_volume === 0 && m._side08_volume() === 5, 'pico8ToggleSound(): off, the volume kept (5)');
  M.pico8ToggleSound();
  check(st.sound_volume === 160 && st.side08_volume === 5 && m._side08_sound() === 1, `on again at 5 steps: sound_volume ${st.sound_volume}`);
  page.run(0.1);
  // VOLUME selected: its steps one pixel right, from x 67: 5 blocks, then dashes
  check(px(83, 58) === 7 && px(87, 58) !== 7 && px(87, 60) === 7, 'the menu shows the page\'s on, at 5 steps');
  // volume 0 from the menu: on and silent; the page's toggle off, then on at 1 step (heard)
  press(LEFT, LEFT, LEFT, LEFT, LEFT, LEFT);
  check(st.side08_sound === 1 && st.side08_volume === 0 && st.sound_volume === 0 && m._side08_sound() === 1,
    `VOLUME down to 0: SOUND:ON kept (side08_sound ${st.side08_sound}), sound_volume ${st.sound_volume}`);
  M.pico8ToggleSound();
  check(st.side08_sound === 0 && st.side08_volume === 0 && m._side08_sound() === 0, 'pico8ToggleSound(): off (the page\'s "on" was side08_sound)');
  M.pico8ToggleSound();
  check(st.side08_sound === 1 && st.side08_volume === 1 && st.sound_volume === 32 && m._side08_volume() === 1 && sounds.at(-1) === 32,
    `pico8ToggleSound() on at volume 0: 1 step, sound_volume ${st.sound_volume}, the core ${m._side08_volume()}`);
  page.run(0.1);
  check(px(67, 58) === 7 && px(71, 58) !== 7 && px(71, 60) === 7, 'the menu shows 1 block, then dashes');
});

scenario('pause menu: a page set to muted before runtime.js starts muted, in the menu too', async (check) => {
  const page = await startPage({ cart: cart('pausemenu.p8'), globals: { pico8_state: { sound_volume: 0 } } });
  const st = page.context.pico8_state;
  check(st.sound_volume === 0 && st.side08_sound === 0 && st.side08_volume === 8 && page.m._side08_sound() === 0, 'muted: sound off, volume 8');
});

scenario('pause menu: CONTROLS says how many gamepads the page sees', async (check) => {
  const page = await startPage({ cart: cart('pausemenu.p8') });
  const { px, press, DOWN, O, MENU } = menuTools(page);
  page.run(0.3);
  press(MENU, DOWN, O, DOWN, DOWN, O);
  // "<n> joysticks detected" at x 24, y 99, in 13: the digit's third row
  check(px(19, 19) === 7 && px(24, 101) === 13 && px(25, 101) !== 13, '"0 joysticks detected"');
  page.pads.push({ connected: true, buttons: [], axes: [] });
  page.run(0.1);
  check(page.context.pico8_gamepads.count === 1 && px(24, 101) !== 13 && px(25, 101) === 13, '"1 joysticks detected" once a gamepad is seen');
  press(O);
  check(px(19, 19) === 7, 'O doesn\'t leave CONTROLS');
  press(MENU);
  check(page.context.pico8_state.is_paused === 0, 'the menu button closes it all');
});

scenario('frame.html: the pause menu\'s QUIT ejects (menu closed, suspended; the host shows the play button, which resumes); FULLSCREEN toggles the frame\'s full screen', async (check) => {
  const h = await frameSrcdoc('?cart=test/pausemenu.p8');
  const inner = [...h.srcdoc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((x) => x[1].replace(/<\\\/script/g, '</script'));
  check(/side08Quit: true, side08Fullscreen: true/.test(inner[0]), 'the frame handles QUIT and FULLSCREEN');
  const page = makePage({ scripts: inner });
  for (let i = 0; i < 500 && !page.posted.some((p) => p.side08Saves === 'getAll'); i++) await later();
  const ask = page.posted.find((p) => p.side08Saves === 'getAll');
  page.fire('win:', 'message', { source: page.context.parent, data: { side08Saves: 'all', id: ask && ask.id, saves: {} } });
  await page.rt.ready;
  const st = page.context.pico8_state;
  const send = (data) => page.fire('win:', 'message', { source: page.context.parent, data });
  const { px, press, DOWN, O, MENU } = menuTools(page);
  page.run(0.3);
  press(MENU);
  check(px(100, 44) === 7, 'QUIT in the frame\'s menu');
  press(DOWN, DOWN, DOWN, O);
  const steps = page.rt.steps;
  page.run(0.5);
  check(st.is_paused === 0 && st.side08_suspended === 1 && page.rt.steps === steps, `QUIT: the menu closed (${st.is_paused}), suspended (${st.side08_suspended}), no step`);
  check(page.posted.some((p) => p.side08Event === 'quit'), 'the frame tells the host: {side08Event: \'quit\'}');
  // the canvas: the cart's own screen (top half 1, bottom half 7), no menu
  const cv = (x, y) => [...page.canvas.pixels.subarray((y * 128 + x) * 4, (y * 128 + x) * 4 + 3)].join();
  const rgba = page.m._side08_frame_rgba();
  check(page.canvasHash() === fnv1a(page.m.HEAPU8.subarray(rgba, rgba + 65536)) && px(60, 70) === 7 && px(60, 50) === 1 &&
    cv(60, 70) === '255,241,232' && cv(60, 50) === '29,43,83',
    `QUIT: the canvas shows the cart's own screen behind the play button, not the menu (${cv(60, 70)} at 60,70)`);
  // the host
  const b = h.els['b-begin'];
  check(b.hidden !== false, 'not held: no play button before');
  h.post({ side08Event: 'quit' });
  check(b.hidden === false, 'quit: the host shows the play button');
  h.post({ side08State: { begun: true, side08_suspended: 1, is_paused: 0, sound_volume: 256, system_messages: [], frame_number: 9, steps: 9 } });
  check(b.hidden === false, 'a state post keeps it shown');
  b.onclick.call(b);
  check(b.hidden === true && h.sent.at(-1)?.side08 === 'resume', 'clicked: hidden, resume sent (not begin)');
  send({ side08: 'resume' });
  page.run(0.5);
  check(st.side08_suspended === 0 && page.rt.steps > steps && st.is_paused === 0, 'resumed: the cart runs, unpaused');
  // FULLSCREEN
  press(MENU, DOWN, O);
  check(px(100, 40) === 7, 'FULLSCREEN in the frame\'s OPTIONS');
  press(DOWN, DOWN, O);
  check(page.posted.some((p) => p.side08Event === 'fullscreen') && st.is_paused === 1, 'the frame tells the host: {side08Event: \'fullscreen\'}; the menu stays');
  h.post({ side08Event: 'fullscreen' });
  check(h.fullscreen.requests === 1 && h.document.fullscreenElement === h.els.widget, 'the host puts the frame in full screen');
  h.fireDoc('fullscreenchange');
  const said = h.sent.at(-1);
  check(said && said.side08 === 'fullscreen' && said.on === true, `the host tells the frame: ${JSON.stringify(said)}`);
  send(said);
  page.run(0.1);
  check(st.side08_fullscreen === 1 && lit2(page, 83, 62, 85, 66) > 0 && lit2(page, 87, 62, 89, 66) === 0, 'the frame\'s menu: FULLSCREEN:ON');
  h.post({ side08Event: 'fullscreen' });
  check(h.document.fullscreenElement === null, 'chosen again: out of full screen');
  h.post({ side08Event: 'quit' });
  check(b.hidden === false, 'quit while in full screen: the play button');
  // resumed with the bar's button instead: the play button goes
  h.post({ side08State: { begun: true, side08_suspended: 1, is_paused: 0, sound_volume: 256, system_messages: [], frame_number: 9, steps: 9 } });
  const r = h.els['b-suspend'];
  r.onclick.call(r);
  check(b.hidden === true && h.sent.at(-1)?.side08 === 'resume', 'after QUIT, the bar\'s resume: resume sent, the play button hidden');
  h.post({ side08State: { begun: true, side08_suspended: 0, is_paused: 0, sound_volume: 256, system_messages: [], frame_number: 10, steps: 10 } });
  check(b.hidden === true, 'and it stays hidden once running (no longer ejected)');
  // the sound button shows side08_sound: on at volume 0 is on
  h.post({ side08State: { begun: true, side08_suspended: 0, is_paused: 0, sound_volume: 0, side08_sound: 1, side08_volume: 0, system_messages: [], frame_number: 11, steps: 11 } });
  check(h.els['b-sound'].textContent === 'sound: on', `SOUND:ON at volume 0: the host's button says "${h.els['b-sound'].textContent}"`);
  h.post({ side08State: { begun: true, side08_suspended: 0, is_paused: 0, sound_volume: 0, side08_sound: 0, side08_volume: 5, system_messages: [], frame_number: 12, steps: 12 } });
  check(h.els['b-sound'].textContent === 'sound: off', 'off: "sound: off"');
});
const lit2 = (page, x0, y0, x1, y1) => menuTools(page).lit(x0, y0, x1, y1);

scenario('shell.html and frame.html: ?cartjs= / ?cart= take relative paths on the server only', async (check) => {
  for (const file of ['shell.html', 'frame.html']) {
    const html = readFileSync(path.join(web, file), 'utf8');
    const fnSrc = html.match(/function sameOriginPath[\s\S]*?\n  \}/)[0];
    const ctx = vm.createContext({ URL, location: { href: 'http://localhost:8000/shell.html', origin: 'http://localhost:8000' } });
    const f = vm.runInContext(`(${fnSrc})`, ctx);
    const ok = ['woodworm.js', 'carts/a.js', './x.js', '/x.js'].every((p) => f(p) === p);
    const refused = ['https://evil.example/x.js', '//evil.example/x.js', '\\\\evil.example/x.js', 'javascript:alert(1)', 'data:text/javascript,1', 'HTTP://x/y'].every((p) => f(p) === null);
    check(ok && refused, `${file}: relative paths kept, other origins and schemes refused`);
  }
});

// --- the review's cases ------------------------------------------------------------

const PRINTS = new TextEncoder().encode('pico-8 cartridge // http://www.pico-8.com\nversion 42\n__lua__\nfunction _update60() printh("tick") end\nfunction _draw() cls(1) end\n');
const quiet = async (fn) => {
  const { error, warn } = console;
  const said = [];
  console.error = console.warn = (...a) => said.push(a.map(String).join(' '));
  try {
    await fn(said);
  } finally {
    Object.assign(console, { error, warn });
  }
};

for (const [what, globals, cartSrc] of [
  ['a URL that is not found (404)', { fetch: async () => new Response('no', { status: 404 }) }, 'missing.p8.png'],
  ['bytes that are not a cart', {}, new TextEncoder().encode('not a cart')],
]) {
  scenario(`first cart fails, ${what}: said, the player lives, load() works`, async (check) => {
    await quiet(async () => {
      const page = await startPage({ cart: cartSrc, globals });
      const msgs = page.context.pico8_state.system_messages;
      check(msgs.length === 1 && /side08: /.test(msgs[0]), `system_messages: ${JSON.stringify(msgs)}`);
      page.run(0.3);
      check(page.rt.steps === 0, 'running, no cart: no step');
      check((await page.rt.load(cart('seedtest.p8'))) === true, 'load() after it: true');
      page.run(0.5);
      check(Math.abs(page.rt.steps - 30) <= 1 && page.canvas.puts > 0, `then ${page.rt.steps} steps, drawn`);
    });
  });
}

scenario('first cart: _cartdat as Uint8Array, as ArrayBuffer; a string is said', async (check) => {
  const rom = cart('seedtest.rom');
  for (const [name, dat] of [['Uint8Array', Uint8Array.from(rom)], ['ArrayBuffer', Uint8Array.from(rom).buffer]]) {
    const page = await startPage({ globals: { _cartdat: dat }, hooks: seeded() });
    page.run(0.5);
    check(Math.abs(page.rt.steps - 30) <= 1 && page.colours() >= 5, `${name}: ${page.rt.steps} steps, ${page.colours()} colours`);
  }
  await quiet(async () => {
    const page = await startPage({ globals: { _cartdat: 'abc' } });
    check(page.context.pico8_state.system_messages.join() === 'side08: _cartdat is not bytes', `string: ${JSON.stringify(page.context.pico8_state.system_messages)}`);
  });
});

scenario('beforeFirstStep: one that rejects and one that throws do not block the cart', async (check) => {
  await quiet(async (said) => {
    let ran = 0;
    const hooks = {
      beforeFirstStep: [
        () => Promise.reject(new Error('store down')),
        () => {
          throw new Error('boom');
        },
        async () => void ran++,
      ],
    };
    const page = await startPage({ cart: cart('seedtest.p8'), hooks });
    page.run(0.5);
    const msgs = page.context.pico8_state.system_messages;
    check(ran === 1 && Math.abs(page.rt.steps - 30) <= 1, `the cart runs: ${page.rt.steps} steps`);
    check(msgs.length === 2 && msgs.every((m) => m.startsWith('side08: beforeFirstStep hook failed: ')), `said: ${JSON.stringify(msgs)}`);
  });
});

scenario('beforeFirstStep: waits for DOMContentLoaded; one pushed after it began warns', async (check) => {
  const page = makePage();
  page.document.readyState = 'loading';
  page.context.Module.side08Cart = cart('seedtest.p8');
  let called = 0;
  // A script after runtime.js in the page's HTML, run once the module is made.
  await new Promise((r) => setTimeout(r, 200));
  page.context.side08Hooks.beforeFirstStep.push(() => void called++);
  page.document.readyState = 'interactive';
  page.fire('doc:', 'DOMContentLoaded');
  await page.rt.ready;
  check(called === 1, 'a hook pushed before DOMContentLoaded is called');
  await quiet(async (said) => {
    page.context.side08Hooks.beforeFirstStep.push(() => void called++);
    page.run(0.2);
    check(called === 1 && said.some((s) => /never called/.test(s)), `pushed later: not called, warned (${said.join(' | ')})`);
  });
});

scenario('pins: set by the page before runtime.js reach the cart before its first update', async (check) => {
  const pins = new Array(128);
  pins[0] = 1; // errortest: raise an error
  await quiet(async () => {
    const page = await startPage({ cart: cart('errortest.p8'), globals: { pico8_gpio: pins } });
    page.run(0.2);
    check(page.context.pico8_state.side08_start_screen === 1, `the cart saw pin 0 = 1: start screen ${page.context.pico8_state.side08_start_screen}`);
  });
});

scenario('mouse: released off the canvas does not stick; moves off it are not clicks', async (check) => {
  const page = await startPage({ cart: cart('inputtest.p8') });
  const pm = page.context.pico8_mouse;
  page.run(0.2);
  page.mouse('mousedown', 100, 100, 1);
  page.mouse('mousemove', 700, 100, 1, page.document.body); // dragged off the canvas
  check(pm.join() === '127,25,1', `held, dragged off: ${pm.join()}`);
  page.mouse('mouseup', 700, 100, 0, page.document.body);
  check(pm[2] === 0, `released off the canvas: buttons ${pm[2]}`);
  page.mouse('mousedown', 10, 10, 1, page.document.body); // a click elsewhere on the page
  page.mouse('mousemove', 20, 20, 1, page.canvas);
  check(pm[2] === 0, 'a press that began elsewhere is no click on the canvas');
  page.mouse('mouseup', 20, 20, 0, page.canvas);
  page.mouse('mousedown', 20, 20, 1);
  page.fire('win:', 'blur');
  check(pm[2] === 0, 'blur releases the mouse');
});

scenario('afterStep info: time 1000/60 apart, dropped after a stall and after the page was hidden', async (check) => {
  const infos = [];
  const page = await startPage({ cart: cart('seedtest.p8'), hooks: { afterStep: [(rt, r, info) => infos.push(info)] } });
  page.run(1);
  const gaps = infos.slice(1).map((x, i) => x.time - infos[i].time);
  check(gaps.every((d) => Math.abs(d - 1000 / 60) < 1e-6), `steps 16.667 ms apart (${gaps.length} gaps)`);
  check(infos.every((x) => x.dropped === 0), 'nothing dropped while running');
  check(Math.abs(infos.at(-1).time - page.clock.t) < 2, `the last step at the frame's time (${(infos.at(-1).time - page.clock.t).toFixed(3)} ms)`);
  infos.length = 0;
  page.frame(5000);
  check(infos.length === 8 && Math.abs(infos[0].dropped - (5000 - 8000 / 60)) < 20 && infos.slice(1).every((x) => x.dropped === 0), `a 5 s frame: 8 steps, the first says dropped ${infos[0].dropped.toFixed(1)} ms`);
  page.run(0.5);
  infos.length = 0;
  page.document.hidden = true;
  page.fire('doc:', 'visibilitychange');
  page.clock.t += 30000; // hidden: no animation frames
  page.document.hidden = false;
  page.fire('doc:', 'visibilitychange');
  page.frame(1000 / 60);
  check(infos.length === 1 && infos[0].dropped >= 30000, `back after 30 s hidden: ${infos.length} step, dropped ${infos[0]?.dropped.toFixed(1)} ms`);
});

scenario('a step that throws: stepping stops, said; pico8Reset and load() start it again', async (check) => {
  const page = await startPage({ cart: cart('seedtest.p8') });
  page.run(0.5);
  const m = page.m;
  const real = m._side08_step;
  m._side08_step = () => {
    throw new Error('unreachable executed');
  };
  await quiet(async () => page.run(0.5));
  m._side08_step = real;
  const n = page.rt.steps;
  page.run(0.5);
  check(page.rt.steps === n, 'no stepping after it');
  check(page.context.pico8_state.system_messages.join() === 'side08: step failed: unreachable executed', `said: ${page.context.pico8_state.system_messages}`);
  page.context.Module.pico8Reset();
  page.run(0.5);
  check(Math.abs(page.rt.steps - n - 30) <= 1, `pico8Reset: stepping again (${page.rt.steps - n})`);
  m._side08_step = () => {
    throw new Error('again');
  };
  await quiet(async () => page.run(0.2));
  m._side08_step = real;
  await page.rt.load(cart('seedtest.p8'));
  const k = page.rt.steps;
  page.run(0.5);
  check(Math.abs(page.rt.steps - k - 30) <= 1, `load(): stepping again (${page.rt.steps - k})`);
});

scenario("Module.print: the core's text comes after the step, never inside it", async (check) => {
  const page = makePage();
  let inside = false;
  const seen = [];
  page.context.Module.print = (s) => {
    seen.push([s, inside]);
    page.context.side08Runtime.module._side08_frame_count(); // calling back in is safe here
  };
  page.context.Module.side08Cart = PRINTS;
  await page.rt.ready;
  const real = page.m._side08_step;
  page.m._side08_step = () => {
    inside = true;
    try {
      return real();
    } finally {
      inside = false;
    }
  };
  page.run(0.5);
  check(seen.length >= 29 && seen.every(([s, i]) => s === 'tick' && !i), `${seen.length} prints, none inside a step`);
});

scenario('keys: Enter on a focused button, a key in an INPUT are left alone; blur releases keys', async (check) => {
  const page = await startPage({ cart: cart('inputtest.p8') });
  const gpio = page.context.pico8_gpio;
  const st = page.context.pico8_state;
  page.run(0.3);
  const e = page.key('keydown', 'Enter', 'Enter', { tagName: 'BUTTON' });
  page.key('keyup', 'Enter', 'Enter', { tagName: 'BUTTON' });
  page.run(0.2);
  check(!e.defaultPrevented && st.is_paused === 0, 'Enter on a button: not taken, no pause');
  const a = page.key('keydown', 'KeyA', 'a', { tagName: 'INPUT' });
  const z = page.key('keydown', 'KeyZ', 'z', { tagName: 'INPUT' });
  page.run(0.2);
  check(!a.defaultPrevented && !z.defaultPrevented && gpio[0x0e] === 0 && gpio[0] === 0, 'keys in an INPUT: not typed, not pressed, not taken');
  const c = page.key('keydown', 'KeyX', 'x', page.canvas);
  check(c.defaultPrevented, 'a key on the focused canvas is taken');
  page.key('keyup', 'KeyX', 'x', page.canvas);
  page.key('keydown', 'KeyZ', 'z');
  page.run(0.3);
  const held = gpio[0x0f];
  page.fire('win:', 'blur');
  page.run(0.3);
  check(held >= 8 && gpio[0x0f] === held, `Z held (${held} updates), then blur: released (${gpio[0x0f]})`);
  check(st.has_focus === 0, 'has_focus 0 after blur');
});

scenario('gamepad: the first pad, standard mapping, reaches the cart', async (check) => {
  const page = await startPage({ cart: cart('inputtest.p8') });
  const btns = (on) => Array.from({ length: 17 }, (_, i) => ({ pressed: on.includes(i), value: on.includes(i) ? 1 : 0 }));
  const pad = (on) => ({ connected: true, mapping: 'standard', buttons: btns(on), axes: [0, 0] });
  page.run(0.3);
  page.pads.push(null, pad([0]));
  page.run(0.2);
  page.pads[1] = pad([]);
  page.run(0.2);
  page.pads[1] = pad([1]);
  page.run(0.2);
  page.pads[1] = pad([9]);
  page.run(0.2);
  check(page.context.pico8_gpio[0] === 1 && page.context.pico8_gpio[1] === 1, `A = O once, B = X once (pins ${page.context.pico8_gpio[0]} ${page.context.pico8_gpio[1]})`);
  check(page.context.pico8_state.is_paused === 1, 'Start = the menu');
  check(page.context.pico8_gamepads.count === 1, 'pico8_gamepads.count 1');
});

scenario('gamepad: Select opens the menu on a standard pad, once per press', async (check) => {
  const page = await startPage({ cart: cart('inputtest.p8') });
  const st = page.context.pico8_state;
  const pad = (on) => ({ connected: true, mapping: 'standard', buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: on.includes(i), value: on.includes(i) ? 1 : 0 })), axes: [0, 0] });
  page.run(0.3);
  page.pads.push(pad([8]));
  page.run(0.5);
  check(st.is_paused === 1, 'Select held half a second: the menu open (toggled once)');
  page.pads[0] = pad([]);
  page.run(0.2);
  check(st.is_paused === 1, 'released: still open');
  page.pads[0] = pad([8]);
  page.run(0.5);
  check(st.is_paused === 0, 'a second press closes it');
  page.pads[0] = pad([]);
  page.run(0.2);
  check(st.is_paused === 0, 'released: still closed');
});

// padtest.p8: pin 0 btn() now, pin 1 every bit seen since the page wrote 0
function padSeen(page) {
  const gpio = page.context.pico8_gpio;
  return (p) => {
    page.pads[0] = { connected: true, buttons: [], axes: [0, 0], ...p };
    gpio[1] = 0;
    page.run(0.2);
    const seen = gpio[1];
    page.pads[0] = { connected: true, mapping: p.mapping, buttons: [], axes: [0, 0] };
    page.run(0.2);
    return seen;
  };
}

scenario('gamepad: the thresholds (a standard button past 0.5, a stick past 0.3)', async (check) => {
  const page = await startPage({ cart: cart('padtest.p8') });
  page.run(0.3);
  page.pads.push({ connected: true, mapping: 'standard', buttons: [], axes: [0, 0] });
  const seen = padSeen(page);
  const value = (k, v) => Array.from({ length: 17 }, (_, i) => ({ pressed: false, value: i === k ? v : 0 }));
  let s;
  s = seen({ mapping: 'standard', buttons: value(0, 0.8) });
  check(s === 0x10, `button 0 at 0.8, not pressed: O (seen 0x${s.toString(16)})`);
  s = seen({ mapping: 'standard', buttons: value(1, 0.4) });
  check(s === 0, `button 1 at 0.4, not pressed: nothing (seen 0x${s.toString(16)})`);
  s = seen({ mapping: 'standard', buttons: value(-1, 0), axes: [0.4, 0] });
  check(s === 0x2, `stick x 0.4: right (seen 0x${s.toString(16)})`);
  s = seen({ mapping: 'standard', buttons: value(-1, 0), axes: [0, -0.4] });
  check(s === 0x4, `stick y -0.4: up (seen 0x${s.toString(16)})`);
  s = seen({ mapping: 'standard', buttons: value(-1, 0), axes: [-0.2, 0.2] });
  check(s === 0, `stick at 0.2: nothing (seen 0x${s.toString(16)})`);
  s = seen({ mapping: 'standard', buttons: value(14, 1) });
  check(s === 0x1, `d-pad left (button 14) at 1: left (seen 0x${s.toString(16)})`);
  s = seen({ mapping: 'standard', buttons: value(0, 0.5) });
  check(s === 0, `button 0 at exactly 0.5, not pressed: nothing (seen 0x${s.toString(16)})`);
  s = seen({ mapping: 'standard', buttons: value(-1, 0), axes: [0.3, -0.3] });
  check(s === 0, `stick at exactly 0.3, -0.3: nothing (seen 0x${s.toString(16)})`);
  s = seen({ mapping: 'standard', buttons: value(-1, 0), axes: [-0.3, 0.3] });
  check(s === 0, `stick at exactly -0.3, 0.3: nothing (seen 0x${s.toString(16)})`);
  const st = page.context.pico8_state;
  for (const k of [6, 7]) {
    s = seen({ mapping: 'standard', buttons: value(k, 1).map((b, i) => (i === k ? { pressed: true, value: 1 } : b)) });
    check(s === 0 && st.is_paused === 0, `standard button ${k} pressed: nothing, the menu closed (seen 0x${s.toString(16)}, paused ${st.is_paused})`);
  }
});

scenario('gamepad: a pad missing its axes or its buttons gives nothing', async (check) => {
  const page = await startPage({ cart: cart('padtest.p8') });
  const st = page.context.pico8_state;
  page.run(0.3);
  page.pads.push({ connected: true, mapping: 'standard', buttons: [], axes: [0, 0] });
  const seen = padSeen(page);
  const on = (ks) => Array.from({ length: 17 }, (_, i) => ({ pressed: ks.includes(i), value: ks.includes(i) ? 1 : 0 }));
  for (const mapping of ['standard', '']) {
    let s = seen({ mapping, buttons: on([0, 1, 9]), axes: undefined });
    check(s === 0 && st.is_paused === 0, `${mapping || 'non-standard'}, buttons but no axes: nothing (seen 0x${s.toString(16)}, paused ${st.is_paused})`);
    s = seen({ mapping, buttons: undefined, axes: [-1, 1] });
    check(s === 0, `${mapping || 'non-standard'}, axes but no buttons: nothing (seen 0x${s.toString(16)})`);
  }
  check(page.context.pico8_gamepads.count === 1, 'still counted: pico8_gamepads.count 1');
});

scenario('gamepad: a pad without the standard mapping (stick, buttons 0-3, 6-8 the menu)', async (check) => {
  const page = await startPage({ cart: cart('padtest.p8') });
  const st = page.context.pico8_state;
  page.run(0.3);
  page.pads.push({ connected: true, mapping: '', buttons: [], axes: [0, 0] });
  const seen = padSeen(page);
  const on = (k, b = { pressed: true, value: 1 }) => Array.from({ length: 10 }, (_, i) => (i === k ? b : { pressed: false, value: 0 }));
  const got = [0, 1, 2, 3].map((k) => seen({ mapping: '', buttons: on(k) }));
  check(got.join() === [0x10, 0x20, 0x20, 0x10].join(), `buttons 0-3: O X X O (seen ${got.map((x) => '0x' + x.toString(16)).join(' ')})`);
  let s = seen({ mapping: '', buttons: on(0, { pressed: false, value: 0.1 }) });
  check(s === 0x10, `button 0 at 0.1, not pressed: O (seen 0x${s.toString(16)})`);
  s = seen({ mapping: '', buttons: on(9) });
  check(s === 0 && st.is_paused === 0, `button 9 (Start on a standard pad): nothing, no menu (seen 0x${s.toString(16)})`);
  s = seen({ mapping: '', buttons: on(-1), axes: [-0.4, 0.4] });
  check(s === 0x9, `stick -0.4, 0.4: left and down (seen 0x${s.toString(16)})`);
  for (const k of [12, 13, 14, 15]) {
    const b = Array.from({ length: 17 }, (_, i) => ({ pressed: i === k, value: i === k ? 1 : 0 }));
    s = seen({ mapping: '', buttons: b });
    check(s === 0, `button ${k} (the d-pad on a standard pad): nothing (seen 0x${s.toString(16)})`);
  }
  for (const k of [6, 7, 8]) {
    page.pads[0] = { connected: true, mapping: '', buttons: on(k), axes: [0, 0] };
    page.run(0.2);
    const open = st.is_paused;
    page.pads[0] = { connected: true, mapping: '', buttons: on(-1), axes: [0, 0] };
    page.run(0.2);
    page.pads[0] = { connected: true, mapping: '', buttons: on(k), axes: [0, 0] };
    page.run(0.2);
    const closed = st.is_paused;
    page.pads[0] = { connected: true, mapping: '', buttons: on(-1), axes: [0, 0] };
    page.run(0.2);
    check(open === 1 && closed === 0, `button ${k}: the menu opens, then closes (${open} ${closed})`);
  }
});

scenario("load hook: 'load', 'reset', and 'cart' when the core changes carts in a step", async (check) => {
  const seen = [];
  await quiet(async () => {
    const page = await startPage({ cart: cart('errortest.p8'), hooks: { load: [(rt, why) => seen.push(why)] } });
    page.run(0.3);
    page.context.Module.pico8Reset();
    page.run(0.3);
    await page.rt.load(cart('errortest.p8'));
    page.run(0.3);
    page.context.pico8_gpio[0] = 1; // error: to the start screen
    page.run(0.3);
  });
  check(seen.join() === 'load,reset,load,cart', `load hooks: ${seen.join()}`);
});

scenario('canvas: a new Module.canvas is drawn on', async (check) => {
  const page = await startPage({ cart: cart('seedtest.p8') });
  page.run(0.2);
  const c2 = { width: 1, height: 1, style: {}, puts: 0, getContext: () => ({ createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: () => c2.puts++ }) };
  const before = page.canvas.puts;
  page.context.Module.canvas = c2;
  page.run(0.2);
  check(c2.puts > 0 && page.canvas.puts === before && c2.width === 128, `the new canvas: ${c2.puts} draws, the old one none`);
});

scenario('rt.crashed: read-only, true after a trap until pico8Reset() / load(); hidden hooks still called', async (check) => {
  const seen = [];
  const hooks = { hidden: [(rt, why) => seen.push(`${why}:${rt.crashed}`)] };
  const page = await startPage({ cart: cart('seedtest.p8'), hooks });
  const rt = page.rt;
  page.run(0.3);
  check(rt.crashed === false, 'false while running');
  let threw = false;
  try {
    rt.crashed = true;
  } catch (e) {
    threw = e instanceof TypeError;
  }
  check(threw && rt.crashed === false, 'read-only: assigning throws (strict mode), the value stays');
  const real = page.m._side08_step;
  page.m._side08_step = () => {
    throw new Error('trap');
  };
  await quiet(async () => page.run(0.2));
  page.m._side08_step = real;
  check(rt.crashed === true, 'true after a step threw');
  page.document.hidden = true;
  page.fire('doc:', 'visibilitychange');
  page.document.hidden = false;
  page.fire('doc:', 'visibilitychange');
  page.fire('win:', 'pagehide');
  check(seen.join() === 'visibilitychange:true,pagehide:true', `hidden hooks while crashed: ${seen.join()}`);
  page.context.Module.pico8Reset();
  check(rt.crashed === false, 'pico8Reset(): false');
  page.m._side08_step = () => {
    throw new Error('trap');
  };
  await quiet(async () => page.run(0.2));
  page.m._side08_step = real;
  check(rt.crashed === true, 'trapped again');
  await rt.load(cart('seedtest.p8'));
  check(rt.crashed === false, 'load(): false');
  page.run(0.3);
  check(rt.crashed === false && page.context.pico8_state.side08_start_screen === 0, 'stepping again');
});

// A stand-in for the browser's IntersectionObserver: the test says what is in view.
function fakeObserverClass() {
  const all = [];
  class FakeIO {
    constructor(cb) {
      this.cb = cb;
      this.targets = new Set();
      all.push(this);
    }
    observe(t) {
      this.targets.add(t);
    }
    unobserve(t) {
      this.targets.delete(t);
    }
    disconnect() {
      this.targets.clear();
    }
  }
  const show = (target, inView) => {
    for (const io of all) if (io.targets.has(target)) io.cb([{ target, isIntersecting: inView }], io);
  };
  return { FakeIO, all, show };
}

scenario("offscreen: the canvas out of view calls hidden('offscreen') once; back in view, the time away is dropped", async (check) => {
  const { FakeIO, all, show } = fakeObserverClass();
  const seen = [];
  const infos = [];
  const hooks = { hidden: [(rt, why) => seen.push(why)], afterStep: [(rt, r, info) => infos.push(info)] };
  const page = await startPage({ cart: cart('seedtest.p8'), hooks, globals: { IntersectionObserver: FakeIO } });
  check(all.length === 1 && all[0].targets.has(page.canvas), 'the canvas is watched');
  show(page.canvas, true); // the observer's first report: in view
  page.run(0.5);
  check(seen.length === 0, 'in view: no hook');
  show(page.canvas, false);
  show(page.canvas, false);
  check(seen.join() === 'offscreen', `out of view: ${seen.join()}`);
  page.clock.t += 10000; // offscreen: Chrome gives the frame no animation frames
  infos.length = 0;
  show(page.canvas, true);
  page.frame(1000 / 60);
  check(infos.length === 1 && infos[0].dropped >= 10000, `back in view: ${infos.length} step, dropped ${infos[0]?.dropped.toFixed(1)} ms (no burst)`);
  page.run(1);
  check(Math.abs(infos.length - 61) <= 1, `then 60 a second (${infos.length - 1})`);
  // a new canvas is watched instead of the old one
  const c2 = { width: 1, height: 1, style: {}, getContext: () => ({ createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} }) };
  page.context.Module.canvas = c2;
  page.run(0.1);
  check(all[0].targets.has(c2) && !all[0].targets.has(page.canvas), 'a new Module.canvas is watched, the old one no longer');
  show(page.canvas, false);
  check(seen.length === 1, 'the old canvas leaving the view does nothing');
});

scenario('offscreen: without IntersectionObserver nothing is watched, nothing breaks', async (check) => {
  const page = await startPage({ cart: cart('seedtest.p8') });
  check(typeof page.context.IntersectionObserver === 'undefined', 'no IntersectionObserver in this page');
  page.run(1);
  check(Math.abs(page.rt.steps - 60) <= 1, `${page.rt.steps} steps`);
});

scenario('offscreen, browser order: the first frame back runs before the observer reports; no burst', async (check) => {
  const { FakeIO, show } = fakeObserverClass();
  const infos = [];
  const page = await startPage({ cart: cart('seedtest.p8'), hooks: { afterStep: [(rt, r, info) => infos.push(info)] }, globals: { IntersectionObserver: FakeIO } });
  show(page.canvas, true);
  page.run(0.5);
  show(page.canvas, false);
  page.clock.t += 10000; // no animation frames offscreen
  infos.length = 0;
  page.frame(1000 / 60); // the rendering update: animation frames first...
  show(page.canvas, true); // ...then the observer's task
  check(infos.length === 1 && infos[0].dropped >= 9980, `first frame back: ${infos.length} step, dropped ${infos.map((x) => x.dropped.toFixed(0)).join(',')}`);
  page.frame(1000 / 60);
  check(infos.length === 2 && infos[1].dropped === 0, 'the observer report after it drops nothing more');
  // hidden while offscreen, visible again while still offscreen, then in view later
  show(page.canvas, false);
  page.document.hidden = true;
  page.fire('doc:', 'visibilitychange');
  page.clock.t += 10000;
  page.document.hidden = false;
  page.fire('doc:', 'visibilitychange');
  page.clock.t += 5000; // still offscreen: no frames
  infos.length = 0;
  page.frame(1000 / 60);
  show(page.canvas, true);
  check(infos.length === 1, `hidden, visible while offscreen, then back in view: ${infos.length} step, dropped ${infos.map((x) => x.dropped.toFixed(0)).join(',')}`);
});

scenario('offscreen, same-origin page scrolled: frames went on, nothing dropped on the way back', async (check) => {
  const { FakeIO, show } = fakeObserverClass();
  const infos = [];
  const seen = [];
  const page = await startPage({ cart: cart('seedtest.p8'), hooks: { afterStep: [(rt, r, info) => infos.push(info)], hidden: [(rt, why) => seen.push(why)] }, globals: { IntersectionObserver: FakeIO } });
  show(page.canvas, true);
  page.run(0.5);
  show(page.canvas, false);
  infos.length = 0;
  page.run(1); // frames keep coming
  show(page.canvas, true);
  page.run(0.5);
  check(seen.join() === 'offscreen', 'hidden(offscreen) once');
  check(Math.abs(infos.length - 90) <= 1 && infos.every((x) => x.dropped === 0), `${infos.length} steps in 1.5 s, nothing dropped`);
});

scenario('offscreen: the observer report for the watched canvas is found among other entries', async (check) => {
  const { FakeIO, all } = fakeObserverClass();
  const seen = [];
  const page = await startPage({ cart: cart('seedtest.p8'), hooks: { hidden: [(rt, why) => seen.push(why)] }, globals: { IntersectionObserver: FakeIO } });
  const io = all[0];
  io.cb([{ target: page.canvas, isIntersecting: false }, { target: { other: 1 }, isIntersecting: true }], io);
  check(seen.join() === 'offscreen', `the canvas's entry first, another last: ${seen.join()}`);
  io.cb([{ target: { other: 1 }, isIntersecting: false }], io);
  check(seen.length === 1, 'an entry for another target alone: nothing');
  // a canvas the observer refuses (not an Element) is simply not watched
  class Picky extends FakeIO {
    observe() {
      throw new TypeError('not an Element');
    }
  }
  const p2 = await startPage({ cart: cart('seedtest.p8'), globals: { IntersectionObserver: Picky } });
  p2.run(0.5);
  check(Math.abs(p2.rt.steps - 30) <= 1, 'observe() throwing: the player runs');
});

scenario('traps: in a hook, in load(): crashed; while crashed no call into the module; reset gives the held keys again', async (check) => {
  await quiet(async () => {
    let trapNext = false;
    const page = await startPage({
      cart: cart('inputtest.p8'),
      hooks: {
        afterStep: [
          () => {
            if (trapNext) {
              trapNext = false;
              throw new WebAssembly.RuntimeError('unreachable');
            }
          },
          () => {
            if (page0 && page0.plain) {
              page0.plain = false;
              throw new Error('a plain error');
            }
          },
        ],
      },
    });
    var page0 = { plain: true };
    page.run(0.3);
    check(page.rt.crashed === false, 'a plain Error in a hook: not crashed');
    trapNext = true;
    page.run(0.1);
    check(page.rt.crashed === true && /afterStep hook failed: unreachable/.test(page.context.pico8_state.system_messages.join()), `a RuntimeError in a hook: crashed (${page.context.pico8_state.system_messages.at(-1)})`);
    const n = page.rt.steps;
    page.run(0.3);
    check(page.rt.steps === n, 'no step after it');
    // no call into the module while crashed: input included
    const m = page.m;
    const calls = [];
    const realSet = m._side08_set_buttons;
    const realKey = m._side08_set_key;
    m._side08_set_buttons = (b) => (calls.push(`buttons ${b}`), realSet(b));
    m._side08_set_key = (k) => (calls.push('key'), realKey(k));
    page.key('keydown', 'KeyZ', 'z'); // held through the reset
    page.key('keydown', 'KeyA', 'a');
    page.context.pico8_buttons[0] = 0x2;
    page.run(0.2);
    check(calls.length === 0, `crashed: no input call (${calls.join()})`);
    page.context.pico8_buttons[0] = 0;
    page.context.Module.pico8Reset();
    page.run(0.1);
    check(page.rt.crashed === false && calls[0] === 'buttons 16', `after pico8Reset the held Z is given again: ${calls.join()}`);
    // a trap in an input call sets crashed and doesn't escape the frame
    m._side08_set_buttons = () => {
      throw new WebAssembly.RuntimeError('trap in set_buttons');
    };
    let escaped = null;
    try {
      page.key('keyup', 'KeyZ', 'z');
      page.run(0.2);
    } catch (e) {
      escaped = e;
    }
    check(!escaped && page.rt.crashed === true, `a trap in set_buttons: crashed, nothing escaped (${escaped})`);
    m._side08_set_buttons = realSet;
    m._side08_set_key = realKey;
    // a trap inside load()
    const realLoad = m._side08_load_cart;
    m._side08_load_cart = () => {
      throw new WebAssembly.RuntimeError('trap in load');
    };
    await page.rt.load(cart('inputtest.p8')).then(
      () => check(false, 'load() should reject'),
      (e) => check(page.rt.crashed === true && /trap in load/.test(String(e)), `a trap in load(): rejects, crashed (${page.context.pico8_state.system_messages.at(-1)})`),
    );
    m._side08_load_cart = realLoad;
    check((await page.rt.load(cart('inputtest.p8'))) === true && page.rt.crashed === false, 'load() again: crashed false');
    page.run(0.3);
    check(page.rt.steps > n, 'stepping again');
  });
});

scenario('load hook info.afterTrap: true for load() and pico8Reset() after a trap, false otherwise', async (check) => {
  const seen = [];
  await quiet(async () => {
    const page = await startPage({ cart: cart('errortest.p8'), hooks: { load: [(rt, why, info) => seen.push(`${why}:${info.afterTrap}:${rt.crashed}`)] } });
    const m = page.m;
    const real = m._side08_step;
    const trap = () => {
      m._side08_step = () => {
        throw new WebAssembly.RuntimeError('unreachable');
      };
      page.run(0.1);
      m._side08_step = real;
    };
    page.run(0.3);
    page.context.Module.pico8Reset(); // reset, no trap
    page.run(0.2);
    trap();
    page.context.Module.pico8Reset(); // reset after a trap
    page.run(0.2);
    trap();
    await page.rt.load(cart('errortest.p8')); // load() after a trap
    page.run(0.2);
    await page.rt.load(cart('errortest.p8')); // load(), no trap
    page.run(0.2);
    page.context.pico8_gpio[0] = 1; // the cart errors: the core changes carts in a step
    page.run(0.3);
  });
  check(
    seen.join(' ') === 'load:false:false reset:false:false reset:true:false load:true:false load:false:false cart:false:false',
    `load hooks (reason:afterTrap:rt.crashed): ${seen.join(' ')}`,
  );
});

// --- the widget team's feedback (docs/plans/widget-feedback.md) ----------------------

const settle = (p) => p.then((v) => ({ v }), (e) => ({ e }));
const later = () => new Promise((r) => setTimeout(r, 20));
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
// A fetch the test answers: fetch(url) waits until release(url).
function heldFetch() {
  const waiting = {};
  const asked = [];
  const signals = {};
  return {
    asked,
    signals,
    fetch: (url, opts) => {
      asked.push(url);
      signals[url] = opts && opts.signal;
      return new Promise((r) => (waiting[url] = r));
    },
    release: (url, bytes, status = 200) => waiting[url](new Response(bytes, { status })),
  };
}
// Every hook, counted.
function countingHooks() {
  const calls = [];
  const hooks = {};
  for (const k of ['beforeFirstStep', 'afterStep', 'hidden', 'sound', 'load', 'suspend', 'resume']) hooks[k] = [(rt, why) => calls.push(k === 'load' || k === 'hidden' ? `${k}:${why}` : k)];
  return { hooks, calls, count: (k) => calls.filter((c) => c === k || c.startsWith(k + ':')).length };
}

scenario("held: side08Start 'held' makes nothing, calls no hook, asks no frame until begin(cart); then the cart runs", async (check) => {
  let made = 0;
  const { hooks, calls } = countingHooks();
  const page = makePage({
    module: { side08Start: 'held', side08Cart: cart('errortest.p8') },
    globals: { createSide08: (o) => (made++, createSide08(o)), _cartdat: Array.from(cart('inputtest.p8')) },
    hooks: { ...hooks, beforeFirstStep: [...hooks.beforeFirstStep, ...seeded().beforeFirstStep] },
  });
  let ready = false;
  page.rt.ready.then(() => (ready = true));
  await later();
  page.run(1);
  check(made === 0 && page.m === null, `no module made (factory called ${made} times)`);
  check(calls.length === 0, `no hook called (${calls.join()})`);
  check(page.raf.asked === 0 && Object.keys(page.listeners).length === 0, `no frame asked (${page.raf.asked}), no listener (${Object.keys(page.listeners).join()})`);
  check(!ready, 'ready pending');
  page.context.Module.pico8ToggleSound(); // a mute button on the cover: a page action
  page.context.Module.pico8ToggleSound();
  check(calls.join() === 'sound,sound' && page.context.pico8_state.sound_volume === 256, `held: pico8ToggleSound() calls the sound hooks, and only them (${calls.join()})`);
  calls.length = 0;
  check(typeof page.context.Module.pico8Reset === 'function' && typeof page.context.pico8_state === 'object' && Array.isArray(page.context.pico8_buttons), 'the page API and the globals are there');
  page.context.Module.pico8Reset(); // harmless while held
  page.context.Module.pico8SetPaused(1);
  const early = await settle(page.rt.load(cart('seedtest.p8')));
  check(early.e && /begin\(/.test(String(early.e)) && made === 0, `load() before begin(): rejects (${early.e})`);
  const r = page.rt.begin(cart('seedtest.p8'));
  check((await r) === page.rt && made === 1 && ready, 'begin() and ready resolve with side08Runtime once begun; the module made once');
  check(calls.slice(0, 2).join() === 'load:load,beforeFirstStep', `hooks: ${calls.slice(0, 2).join()}`);
  page.run(1);
  check(Math.abs(page.rt.steps - 60) <= 1 && page.canvas.puts > 0, `${page.rt.steps} steps in 1 s, drawn`);
  const auto = await startPage({ cart: cart('seedtest.p8'), hooks: seeded() });
  auto.run(1);
  check(page.frameHash() === auto.frameHash() && page.rt.steps === auto.rt.steps, `begin(cart): the cart given, not Module.side08Cart or _cartdat (frame ${page.frameHash()} as an auto page with it)`);
  check((await page.rt.begin(cart('inputtest.p8'))) === true && made === 1 && calls.filter((c) => c === 'load:load').length === 2, 'a second begin() is a load(): true, no new module');
});

// A .p8.png whose PNG is corrupt: the signature, a 160 x 205 IHDR, then an
// IDAT that says 4,096 bytes and has 10.
function corruptPng() {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes) => {
    let c = 0xffffffff;
    for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const u32 = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
  const ihdr = [...Buffer.from('IHDR'), ...u32(160), ...u32(205), 8, 6, 0, 0, 0];
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...u32(13), ...ihdr, ...u32(crc(ihdr)), ...u32(4096), ...Buffer.from('IDAT'), 0x78, 0x9c, 1, 2, 3, 4, 5, 6, 7, 8]);
}

scenario('held: begin() of a first cart that is not loaded rejects (said); ready resolves, the loop runs, load() works', async (check) => {
  await quiet(async () => {
    for (const [what, src, globals, re] of [
      ['a corrupt .p8.png (160 x 205, truncated)', corruptPng(), {}, /not a cart/],
      ['junk bytes', new TextEncoder().encode('not a cart'), {}, /not a cart/],
      ['a 404 URL', 'missing.p8.png', { fetch: async () => new Response('no', { status: 404 }) }, /404/],
      ['bad base64', { base64: '%%% not base64' }, {}, /base64/],
    ]) {
      const page = makePage({ module: { side08Start: 'held' }, globals });
      const out = await settle(page.rt.begin(src));
      const msgs = page.context.pico8_state.system_messages;
      check(out.e && re.test(out.e.message) && msgs.length === 1 && msgs[0] === out.e.message, `${what}: begin() rejects (${out.e && out.e.message}), said (${JSON.stringify(msgs)})`);
      check((await page.rt.ready) === page.rt && page.context.pico8_state.side08_start_screen === 0, `${what}: ready resolves with rt`);
      page.run(0.3);
      check(page.rt.steps === 0, `${what}: running, no cart: no step`);
      check((await page.rt.load(cart('seedtest.p8'))) === true, `${what}: load() after it: true`);
      page.run(0.5);
      check(Math.abs(page.rt.steps - 30) <= 1 && page.canvas.puts > 0, `${what}: then ${page.rt.steps} steps, drawn`);
      check((await page.rt.begin(cart('inputtest.p8'))) === true && msgs.length === 1, `${what}: a later begin() is a load(): true`);
    }
  });
  const none = makePage({ module: { side08Start: 'held' } });
  const out = await settle(none.rt.begin(null));
  check(out.v === none.rt && none.context.pico8_state.system_messages.length === 0, 'begin(null): resolves, nothing said, runs empty');
  check((await none.rt.load(cart('seedtest.p8'))) === true, 'begin(null): load() after it: true');
});

scenario('held: the first cart fails, then a load() before begin() settles: the newest wins, begin() resolves', async (check) => {
  const seen = [];
  const onUnhandled = (e) => seen.push(String(e && e.message));
  process.on('unhandledRejection', onUnhandled);
  try {
    await quiet(async () => {
      for (const [what, src, newer, expect] of [
        ['a corrupt .p8.png, then a good cart', corruptPng(), () => cart('seedtest.p8'), true],
        ['junk bytes, then a good cart', new TextEncoder().encode('not a cart'), () => cart('seedtest.p8'), true],
        ['junk bytes, then a load() that is not a cart', new TextEncoder().encode('not a cart'), () => new TextEncoder().encode('nor this'), false],
        ['junk bytes, then a load() already aborted', new TextEncoder().encode('not a cart'), () => cart('seedtest.p8'), 'AbortError'],
      ]) {
        let release;
        const gate = new Promise((r) => (release = r));
        const page = makePage({ module: { side08Start: 'held' }, hooks: { beforeFirstStep: [() => gate] } });
        let settled = false;
        const begun = settle(page.rt.begin(src)).then((o) => ((settled = true), o));
        const msgs = page.context.pico8_state.system_messages;
        for (let i = 0; i < 200 && !msgs.length; i++) await later();
        check(msgs.length === 1 && /not a cart/.test(msgs[0]) && !settled, `${what}: the failure said, begin() not settled yet (${JSON.stringify(msgs)})`);
        let opts = null;
        if (expect === 'AbortError') {
          const ac = new AbortController();
          ac.abort();
          opts = { signal: ac.signal };
        }
        const l = await settle(page.rt.load(newer(), opts));
        const lOk = expect === 'AbortError' ? l.e && l.e.name === 'AbortError' : l.v === expect;
        check(lOk, `${what}: load() after the failure, before begin() settles: ${l.e ? 'rejects ' + l.e.name : l.v}`);
        release();
        const out = await begun;
        check(out.v === page.rt, `${what}: begin() resolves with rt (${out.e ? 'rejected: ' + out.e.message : 'resolved'})`);
        page.run(0.5);
        if (expect === true) check(Math.abs(page.rt.steps - 30) <= 1 && page.canvas.puts > 0, `${what}: the loaded cart runs: ${page.rt.steps} steps, drawn`);
        else check(page.rt.steps === 0, `${what}: no cart runs (${page.rt.steps} steps)`);
        check(msgs.length === 1, `${what}: the failure said once (${JSON.stringify(msgs)})`);
      }
      await later();
    });
    check(seen.length === 0, `no unhandled rejection (${seen.join(' | ')})`);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

scenario('suspend(): no frame asked, no step, no draw, the cart untouched; resume() drops the time away', async (check) => {
  const { FakeIO, show } = fakeObserverClass();
  const { hooks, calls, count } = countingHooks();
  const infos = [];
  hooks.afterStep.push((rt, r, info) => infos.push(info));
  const page = await startPage({ cart: cart('inputtest.p8'), hooks, globals: { IntersectionObserver: FakeIO } });
  const st = page.context.pico8_state;
  const gpio = page.context.pico8_gpio;
  show(page.canvas, true);
  page.run(0.5);
  page.key('keydown', 'KeyZ', 'z'); // held through the suspend: no keyup ever comes
  page.run(0.2);
  const held = gpio[0x0f]; // inputtest: updates where btn(4) (O) was held
  check(held >= 5, `Z held: btn(4) seen held in ${held} updates`);
  const given = [];
  const realSet = page.m._side08_set_buttons;
  page.m._side08_set_buttons = (b) => (given.push(b), realSet(b));
  const before = { steps: page.rt.steps, puts: page.canvas.puts, frame: page.m._side08_frame_count(), hash: page.frameHash(), asked: page.raf.asked };
  page.rt.suspend();
  page.rt.suspend();
  check(st.side08_suspended === 1 && count('suspend') === 1, `side08_suspended 1, the suspend hook once for two calls (${count('suspend')})`);
  check(given.join() === '0', `suspend() gives the cart its buttons released: side08_set_buttons(${given.join()})`);
  check(page.pending() === 0, 'the frame asked for is cancelled');
  page.run(2);
  page.document.hidden = true;
  page.fire('doc:', 'visibilitychange');
  page.clock.t += 10000;
  page.document.hidden = false;
  page.fire('doc:', 'visibilitychange'); // back from hidden: still suspended
  show(page.canvas, false);
  show(page.canvas, true); // back in view: still suspended
  page.clock.t += 20000;
  page.run(1);
  check(page.raf.asked === before.asked && page.pending() === 0, `no frame asked while suspended (${page.raf.asked - before.asked}), hidden and offscreen included`);
  check(page.rt.steps === before.steps && page.canvas.puts === before.puts, 'no step, no draw');
  check(page.m._side08_frame_count() === before.frame && page.frameHash() === before.hash && st.is_paused === 0, 'the cart untouched: its frame count, its screen, not paused');
  const e = page.key('keydown', 'KeyX', 'x');
  check(!e.defaultPrevented, 'a key while suspended is not taken');
  infos.length = 0;
  page.rt.resume();
  page.rt.resume();
  check(st.side08_suspended === 0 && count('resume') === 1 && page.pending() === 1, `resume(): side08_suspended 0, the resume hook once, one frame asked (${page.pending()})`);
  page.frame(1000 / 60);
  check(infos.length === 1 && infos[0].dropped >= 32900, `the first frame back: ${infos.length} step, dropped ${infos[0]?.dropped.toFixed(0)} ms (no burst)`);
  page.run(1);
  check(Math.abs(infos.length - 61) <= 1, `then 60 a second (${infos.length - 1})`);
  const updates = gpio[2];
  page.run(1);
  check(gpio[2] - updates >= 29 && gpio[0x0f] === held, `after resume, with Z never let go: btn(4) held in none of ${gpio[2] - updates} more updates (count still ${gpio[0x0f]})`);
  check(gpio[1] === 0, 'X pressed while suspended never reached the cart');
  check(calls.filter((c) => c === 'suspend' || c === 'resume').join() === 'suspend,resume', 'hooks: suspend, then resume');
});

scenario('suspend() before the first step: the first step waits for resume(); held: the suspend hook when begun', async (check) => {
  // auto: suspended at once, while the module is being made
  const a = countingHooks();
  const page = makePage({ hooks: a.hooks, module: { side08Cart: cart('seedtest.p8') } });
  page.rt.suspend();
  await page.rt.ready;
  page.run(1);
  check(page.rt.steps === 0 && page.raf.asked === 0, `ready, no frame asked, no step (${page.rt.steps})`);
  check(a.count('suspend') === 1, 'the suspend hook called (the module is being made)');
  page.rt.resume();
  page.run(1);
  check(Math.abs(page.rt.steps - 60) <= 1 && a.count('resume') === 1, `resume(): ${page.rt.steps} steps in 1 s`);
  // held: suspended before begin()
  const h = countingHooks();
  const p2 = makePage({ hooks: h.hooks, module: { side08Start: 'held' } });
  p2.rt.suspend();
  check(h.calls.length === 0 && p2.context.pico8_state.side08_suspended === 1, 'held: suspend() calls no hook');
  await p2.rt.begin(cart('seedtest.p8'));
  p2.run(1);
  check(p2.rt.steps === 0 && p2.raf.asked === 0, 'begun while suspended: no frame, no step');
  p2.rt.resume();
  p2.run(1);
  check(h.calls.filter((c) => c === 'suspend' || c === 'resume').join() === 'suspend,resume' && Math.abs(p2.rt.steps - 60) <= 1, `begin() while suspended calls the suspend hook, resume() the resume hook (${h.calls.filter((c) => c === 'suspend' || c === 'resume').join()}); ${p2.rt.steps} steps`);
});

scenario('held: the begin hook, once, synchronously inside the first begin(), before the factory; not when not held, nor by a later begin()', async (check) => {
  const order = [];
  let inside = false; // within the page's begin() call
  const factory = (o) => (order.push('factory'), createSide08(o));
  const hooks = { begin: [(rt, ...rest) => order.push(`begin:${inside ? 'inside' : 'outside'}:${rt.module === null ? 'no module' : 'module'}:${rest.length}`)] };
  const page = makePage({ module: { side08Start: 'held' }, hooks, globals: { createSide08: factory } });
  await later();
  page.run(0.2);
  page.rt.suspend();
  page.rt.resume(); // while held: no hook, the begin hook not either
  check(order.length === 0, `held: not called before begin() (${order.join()})`);
  inside = true;
  const r = page.rt.begin(cart('seedtest.p8'));
  inside = false;
  check(order.join() === 'begin:inside:no module:0,factory', `the first begin(): the hook inside the call, the module not made, then the factory (${order.join()})`);
  await r;
  page.run(0.5);
  check((await page.rt.begin(cart('inputtest.p8'))) === true && order.filter((x) => x.startsWith('begin')).length === 1, `a second begin() (a load()): not called again (${order.join()})`);
  // not held: never called, even by begin() (a load())
  const a = [];
  const auto = makePage({ module: { side08Cart: cart('seedtest.p8') }, hooks: { begin: [() => a.push('begin')] } });
  await auto.rt.ready;
  auto.run(0.5);
  check((await auto.rt.begin(cart('inputtest.p8'))) === true && a.length === 0, `not held: never called (${a.length})`);
  // a suspend() made while held: the begin hook, then the suspend hook; resume() pairs it
  const h = countingHooks();
  h.hooks.begin = [() => h.calls.push('begin')];
  const p2 = makePage({ hooks: h.hooks, module: { side08Start: 'held' } });
  p2.rt.suspend();
  p2.rt.begin(cart('seedtest.p8'));
  check(h.calls.join() === 'begin,suspend', `suspended while held: begin, then suspend, both within begin() (${h.calls.join()})`);
  await p2.rt.ready;
  p2.run(1);
  check(p2.rt.steps === 0, 'no step while suspended');
  p2.rt.resume();
  p2.run(1);
  const pair = h.calls.filter((c) => c === 'begin' || c === 'suspend' || c === 'resume').join();
  check(pair === 'begin,suspend,resume' && Math.abs(p2.rt.steps - 60) <= 1, `suspend and resume hooks still in pairs (${pair}); ${p2.rt.steps} steps`);
  // a begin hook that throws: said on the console, the start goes on
  await quiet(async () => {
    const p3 = makePage({ hooks: { begin: [() => { throw new Error('a hook fails'); }] }, module: { side08Start: 'held' } });
    check((await p3.rt.begin(cart('seedtest.p8'))) === p3.rt, 'a begin hook that throws does not stop the start');
  });
});

scenario('init failing: rt.module stays unset (held and auto), ready rejects as before, nothing calls into that module', async (check) => {
  await quiet(async () => {
    for (const mode of ['auto', 'held']) {
      const called = [];
      let made = null;
      const initFails = async (o) => {
        made = await createSide08(o);
        made._side08_init = () => 0;
        for (const k of ['_side08_set_paused', '_side08_toggle_paused', '_side08_reset', '_side08_set_buttons']) {
          const real = made[k];
          made[k] = (...a) => (called.push(k), real(...a));
        }
        return made;
      };
      const seen = [];
      const hooks = { suspend: [(rt) => seen.push(rt.module)], resume: [(rt) => seen.push(rt.module)] };
      const page = makePage({ hooks, globals: { createSide08: initFails }, module: mode === 'held' ? { side08Start: 'held' } : { side08Cart: cart('seedtest.p8') } });
      const r = await settle(mode === 'held' ? page.rt.begin(cart('seedtest.p8')) : page.rt.ready);
      check(r.e && /init failed/.test(r.e.message) && page.context.pico8_state.system_messages.length === 1, `${mode}: ready rejects (${r.e && r.e.message}), said once`);
      check(made !== null && page.rt.module === null, `${mode}: the module was made, its init failed: rt.module stays null (${page.rt.module === null ? 'null' : 'set'})`);
      page.context.Module.pico8SetPaused(1);
      page.context.Module.pico8TogglePaused();
      page.context.Module.pico8Reset();
      page.rt.suspend();
      page.rt.resume();
      check(called.length === 0 && seen.length === 2 && seen.every((x) => x === null), `${mode}: no call into it (${called.join() || 'none'}); hooks see rt.module null`);
    }
  });
});

scenario('newest wins: two overlapping load()s, only the newer loads; the older resolves false', async (check) => {
  const f = heldFetch();
  const { hooks, count } = countingHooks();
  const page = await startPage({ cart: cart('seedtest.p8'), hooks, globals: { fetch: f.fetch } });
  page.run(0.2);
  const older = page.rt.load('a.p8');
  await later();
  const newer = page.rt.load(cart('inputtest.p8'));
  check((await newer) === true, 'the newer (bytes): true');
  f.release('a.p8', cart('errortest.p8'));
  check((await older) === false, 'the older (a URL fetched after it): false');
  check(count('load') === 2, `loaded: the first cart and the newer only (${count('load')} load hooks)`);
  page.run(0.5);
  const ref = await startPage({ cart: cart('inputtest.p8') });
  ref.run(0.5);
  check(page.frameHash() === ref.frameHash(), `inputtest runs (frame ${page.frameHash()})`);
  // two loads of bytes called together: the second wins
  const [x, y] = await Promise.all([page.rt.load(cart('errortest.p8')), page.rt.load(cart('seedtest.p8'))]);
  check(x === false && y === true && count('load') === 3, `bytes, then bytes: ${x}, ${y}`);
  // held: begin(slow URL), then load(bytes): the first cart never loads
  const g2 = heldFetch();
  const c2 = countingHooks();
  const p2 = makePage({ module: { side08Start: 'held' }, hooks: c2.hooks, globals: { fetch: g2.fetch } });
  const ready = p2.rt.begin('slow.p8');
  for (let i = 0; i < 100 && !g2.asked.length; i++) await later();
  const l = p2.rt.load(cart('seedtest.p8'));
  check((await l) === true, 'load() during begin(): true');
  g2.release('slow.p8', cart('errortest.p8'));
  const overtaken = await settle(ready);
  check(overtaken.v === p2.rt && c2.count('load') === 1 && p2.context.pico8_state.system_messages.length === 0, `begin()'s cart, overtaken: begin() resolves (not rejects), not loaded, nothing said (${c2.count('load')} load hook)`);
});

scenario('load(src, { signal }): aborted before the bytes load, rejects with an AbortError and loads nothing', async (check) => {
  const f = heldFetch();
  const { hooks, count } = countingHooks();
  const page = await startPage({ cart: cart('seedtest.p8'), hooks, globals: { fetch: f.fetch } });
  page.run(0.2);
  const hash = page.frameHash();
  const c1 = new AbortController();
  const p = settle(page.rt.load('a.p8', { signal: c1.signal }));
  for (let i = 0; i < 100 && !f.asked.length; i++) await later();
  c1.abort();
  f.release('a.p8', cart('inputtest.p8'));
  const r = await p;
  check(r.e && r.e.name === 'AbortError', `aborted while fetching: rejects ${r.e && r.e.name} (${r.e && r.e.message})`);
  const c2 = new AbortController();
  c2.abort();
  const q = await settle(page.rt.load(cart('inputtest.p8'), { signal: c2.signal }));
  check(q.e && q.e.name === 'AbortError', `aborted before the call: rejects ${q.e && q.e.name}`);
  page.run(0.2);
  check(count('load') === 1 && page.context.pico8_state.side08_start_screen === 0, `nothing loaded (${count('load')} load hook): the cart runs on`);
  const c3 = new AbortController();
  check((await page.rt.load(cart('inputtest.p8'), { signal: c3.signal })) === true, 'not aborted: true');
  c3.abort();
  page.run(0.2);
  check(count('load') === 2 && page.frameHash() !== hash, 'aborted after it loaded: nothing happens, the cart runs');
});

scenario('{ base64 }: Module.side08Cart, begin() and load() take it; the same frame as the bytes', async (check) => {
  const bytes = cart('seedtest.p8');
  const ref = await startPage({ cart: bytes, hooks: seeded() });
  ref.run(1);
  const a = await startPage({ cart: { base64: b64(bytes) }, hooks: seeded() });
  a.run(1);
  check(a.frameHash() === ref.frameHash() && a.canvasHash() === ref.canvasHash() && a.rt.steps === ref.rt.steps, `Module.side08Cart = { base64 }: frame ${a.frameHash()} (bytes: ${ref.frameHash()})`);
  const h = makePage({ module: { side08Start: 'held' }, hooks: seeded() });
  await h.rt.begin({ base64: b64(bytes) });
  h.run(1);
  check(h.frameHash() === ref.frameHash(), `begin({ base64 }): frame ${h.frameHash()}`);
  const png = cart('cartparsetest.p8.png');
  const l = await startPage({ hooks: seeded() });
  check((await l.rt.load({ base64: b64(png) })) === true, 'load({ base64 }) of a .p8.png: true');
  l.run(0.5);
  const mem = l.m.HEAPU8, ram = l.m._side08_ram();
  check(mem[ram] === 0xff && mem[ram + 1] === 0x01, 'its sprites in memory');
  // the atob path, where Uint8Array.fromBase64 is missing
  const o = makePage({ hooks: seeded() });
  const had = vm.runInContext('typeof Uint8Array.fromBase64', o.context);
  vm.runInContext('delete Uint8Array.fromBase64', o.context);
  await o.rt.ready;
  check((await o.rt.load({ base64: b64(bytes) })) === true, `without Uint8Array.fromBase64 (atob; this Node has it: ${had}): true`);
  o.run(1);
  check(o.frameHash() === ref.frameHash(), `same frame ${o.frameHash()}`);
  const bad = await settle(l.rt.load({ base64: '%%% not base64' }));
  check(bad.e && /base64/.test(bad.e.message), `bad base64: rejects (${bad.e && bad.e.message})`);
  const s = await settle(l.rt.load(b64(bytes)));
  check(s.e && /no fetch/.test(s.e.message), 'a plain string is still a URL (fetched)');
});

scenario('Tab is never taken: not typed into a devkit cart, default not prevented; Escape too; other keys as before', async (check) => {
  const page = await startPage({ cart: cart('inputtest.p8') });
  const gpio = page.context.pico8_gpio;
  page.run(0.5);
  const tab = page.key('keydown', 'Tab', 'Tab');
  const shiftTab = page.fire('doc:', 'keydown', { code: 'Tab', key: 'Tab', shiftKey: true, target: page.document.body });
  const onCanvas = page.key('keydown', 'Tab', 'Tab', page.canvas);
  const esc = page.key('keydown', 'Escape', 'Escape');
  page.run(0.1);
  check(!tab.defaultPrevented && !shiftTab.defaultPrevented && !onCanvas.defaultPrevented, 'Tab, Shift+Tab, Tab on the canvas: default not prevented');
  check(!esc.defaultPrevented, 'Escape: default not prevented');
  check(gpio[0x0e] === 0, `nothing typed (count ${gpio[0x0e]})`);
  const a = page.key('keydown', 'KeyA', 'a');
  const up = page.key('keydown', 'ArrowUp', 'ArrowUp');
  page.run(0.1);
  check(a.defaultPrevented && up.defaultPrevented && gpio[0x0e] === 1 && gpio[0x10] === 97, `a typed and taken, arrows taken (count ${gpio[0x0e]}, ord ${gpio[0x10]})`);
});

scenario('the first cart overtaken: a fetch that never ends does not hold up the start', async (check) => {
  for (const mode of ['held', 'auto']) {
    const f = heldFetch(); // never released
    const c = countingHooks();
    // held: with AbortController (the fetch is aborted); auto: without (only the race)
    const globals = { fetch: (url, opts) => f.fetch(url, opts), ...(mode === 'held' ? { AbortController } : {}) };
    const page = makePage({ module: mode === 'held' ? { side08Start: 'held' } : { side08Cart: 'slow.p8' }, hooks: c.hooks, globals });
    let ready = false;
    const r = mode === 'held' ? page.rt.begin('slow.p8') : page.rt.ready;
    r.then(() => (ready = true));
    for (let i = 0; i < 100 && !f.asked.length; i++) await later();
    check((await page.rt.load(cart('seedtest.p8'))) === true, `${mode}: load() during the first cart's fetch: true`);
    for (let i = 0; i < 25 && !ready; i++) await later();
    check(ready && c.count('beforeFirstStep') === 1, `${mode}: ready resolved, beforeFirstStep called, the fetch still pending`);
    page.run(1);
    check(Math.abs(page.rt.steps - 60) <= 1 && page.context.pico8_state.system_messages.length === 0, `${mode}: ${page.rt.steps} steps in 1 s; nothing said`);
    const sig = f.signals['slow.p8'];
    if (mode === 'held') check(!!sig && sig.aborted === true, `held, AbortController there: the first cart's fetch got a signal, aborted when overtaken (${sig && sig.aborted})`);
    else check(sig === undefined, 'auto, no AbortController: no signal, the race alone');
  }
});

scenario('a module that cannot be made: no unhandled rejection for a page that never reads ready', async (check) => {
  const seen = [];
  const onUnhandled = (e) => seen.push(String(e && e.message));
  process.on('unhandledRejection', onUnhandled);
  try {
    await quiet(async () => {
      const auto = makePage({ globals: { createSide08: () => { throw new Error('no wasm here'); } }, module: { side08Cart: cart('seedtest.p8') } });
      const held = makePage({ globals: { createSide08: async () => { throw new Error('compile failed'); } }, module: { side08Start: 'held' } });
      held.rt.begin(cart('seedtest.p8')); // its promise not read either
      await new Promise((r) => setTimeout(r, 100));
      check(auto.context.pico8_state.system_messages.length === 1 && held.context.pico8_state.system_messages.length === 1, 'both said in system_messages');
      check(seen.length === 0, `no unhandled rejection (${seen.join(' | ')})`);
      const r = await settle(auto.rt.ready);
      check(r.e && /no wasm here/.test(r.e.message), 'a page that reads ready still sees the rejection');
    });
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

scenario('suspend() inside a frame (from an afterStep hook) stops that frame: no more step, no draw', async (check) => {
  let suspendNext = false;
  let after = 0;
  const page = await startPage({
    cart: cart('seedtest.p8'),
    hooks: { afterStep: [(rt) => { after++; if (suspendNext) { suspendNext = false; rt.suspend(); } }] },
  });
  page.run(0.5);
  const steps = page.rt.steps;
  const puts = page.canvas.puts;
  after = 0;
  suspendNext = true;
  page.frame(5 * (1000 / 60)); // a frame owing 5 steps
  check(after === 1 && page.rt.steps === steps + 1, `one step, then suspended: ${after} afterStep, ${page.rt.steps - steps} steps`);
  check(page.canvas.puts === puts && page.pending() === 0, `no draw (${page.canvas.puts - puts}), no frame asked`);
  page.rt.resume();
  page.run(0.5);
  check(page.canvas.puts > puts && Math.abs(page.rt.steps - steps - 31) <= 1, `resume(): drawn again, ${page.rt.steps - steps} steps`);
});

scenario('small cases: load(src, null), no base64 decoder, an aborted signal with a failed module', async (check) => {
  const page = await startPage({ cart: cart('seedtest.p8') });
  check((await page.rt.load(cart('inputtest.p8'), null)) === true, 'load(src, null): true');
  const bare = makePage({ globals: { atob: undefined } });
  vm.runInContext('delete Uint8Array.fromBase64', bare.context);
  await bare.rt.ready;
  const r = await settle(bare.rt.load({ base64: b64(cart('seedtest.p8')) }));
  check(r.e && /no base64 decoder/.test(r.e.message), `no Uint8Array.fromBase64, no atob: ${r.e && r.e.message}`);
  await quiet(async () => {
    const broken = makePage({ globals: { createSide08: () => { throw new Error('no wasm here'); } } });
    const c = new AbortController();
    c.abort();
    const a = await settle(broken.rt.load(cart('seedtest.p8'), { signal: c.signal }));
    check(a.e && a.e.name === 'AbortError', `an aborted signal, the module failed: the AbortError first (${a.e && a.e.name})`);
    const b = await settle(broken.rt.begin(cart('seedtest.p8')));
    check(b.e && /no wasm here/.test(b.e.message), 'no retry after a failed module: begin() is a load(), rejected with the module\'s error');
  });
});

scenario('ready rejects when the module cannot be made: no factory, a factory that throws or rejects, init failing', async (check) => {
  await quiet(async () => {
    const initFails = async (o) => {
      const m = await createSide08(o);
      m._side08_init = () => 0;
      return m;
    };
    for (const [what, factory, re] of [
      ['no factory', undefined, /load side08\.js before runtime\.js/],
      ['a factory that throws', () => { throw new Error('no wasm here'); }, /no wasm here/],
      ['a factory that rejects', async () => { throw new Error('compile failed'); }, /compile failed/],
      ['side08_init() failing', initFails, /init failed/],
    ]) {
      const page = makePage({ globals: { createSide08: factory }, module: { side08Cart: cart('seedtest.p8') } });
      const r = await settle(page.rt.ready);
      check(r.e && re.test(r.e.message) && page.context.pico8_state.system_messages.length === 1, `auto, ${what}: ready rejects (${r.e && r.e.message}), said`);
      const l = await settle(page.rt.load(cart('seedtest.p8')));
      check(!!l.e && page.raf.asked === 0, `auto, ${what}: load() rejects, no loop`);
      const h = makePage({ globals: { createSide08: factory }, module: { side08Start: 'held' } });
      const b = await settle(h.rt.begin(cart('seedtest.p8')));
      const rr = await settle(h.rt.ready);
      check(b.e && re.test(b.e.message) && rr.e === b.e, `held, ${what}: begin() and ready reject with it`);
    }
  });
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
