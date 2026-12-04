// side-08 runtime.js: the official PICO-8 web player's page API on top of
// side08.js (platform/web/api.h). A page written for an official export runs on
// side-08 by loading side08.js, then this file, in place of the export's script.
//
//   <canvas id="canvas"></canvas>
//   <script>var Module = { canvas: document.getElementById('canvas') };</script>
//   <script src="side08.js"></script>          (or side08.single.js)
//   <script src="runtime.js"></script>
//
// Classic script, no modules: everything is a plain global, as the official
// player has it. It starts on its own as soon as it is loaded.
//
// --- The cart ----------------------------------------------------------------
// The first of these that is set when runtime.js runs:
//   Module.side08Cart  ours: a URL (string) of a .p8.png, .p8 or 32,768-byte
//                      ROM, fetched; or the file's bytes (Uint8Array,
//                      ArrayBuffer or an array of numbers).
//   _cartdat           the official export's: the ROM as an array of bytes, with
//                      _cartname. Longer than 32,768 bytes: the first 32,768 are
//                      the ROM.
// None: the runtime waits; side08Runtime.load(urlOrBytes) starts a cart later
// (the shell's file picker uses it). The core keeps the bytes for reset.
//
// --- What the page sets (page -> runtime), all optional -----------------------
//   Module.canvas         where the frame is drawn: 128x128, scaled by the page's
//                         CSS (made crisp with image-rendering: pixelated unless
//                         the page set its own). Default: the first <canvas>.
//   Module.print/printErr the core's text (printh, a cart's error); console else.
//   pico8_buttons[0]      player 0's held bits (0x1 left, 0x2 right, 0x4 up,
//                         0x8 down, 0x10 O, 0x20 X, 0x40 menu), ORed with the
//                         keyboard's, read before every step. Players 1-7 are
//                         kept but not used (the core has one player).
//   pico8_mouse           [x, y, buttons], 0-127 screen pixels. The runtime
//                         writes the mouse over the canvas there; a page may
//                         write it too. Read before every step.
//   pico8_gpio[128]       the cart's pins, both ways: a pin the page changed
//                         since the last step goes to the cart before the next
//                         step; after each step all 128 come back from the cart.
//   pico8_audio_context   left to the sound (audio.js, phase 3).
//
// --- What the runtime gives (runtime -> page) ----------------------------------
//   pico8_state           is_paused (0/1), frame_number (steps since the cart
//                         started), sound_volume (256 on, 0 muted), has_focus
//                         (0/1, the window's), request_pointer_lock (0x5f2d bit
//                         2), require_page_navigate_confirmation (0),
//                         shutdown_requested (0/1: extcmd("shutdown")),
//                         system_messages (strings appended: a cart's error, a
//                         shutdown; the page may empty it), and ours:
//                         side08_start_screen (0, 1 error, 2 shutdown: api.h's
//                         side08_start_screen()), side08_error (the message).
//   Module.pico8Reset()            restart the cart from its kept bytes
//   Module.pico8SetPaused(p)       open (truthy) or close the pause menu
//   Module.pico8TogglePaused()
//   Module.pico8ToggleSound()      flips sound_volume, calls the sound hooks
//   Module.pico8ToggleControlMenu(), pico8DragOver(), pico8DragStop(): no-ops
//   (also as plain globals of the same names, for pages that call them so)
//
// --- The keyboard (on the document) ----------------------------------------------
//   arrows; Z, C, N = O; X, V, M = X; Enter, P = the menu (pause). By position
//   (KeyboardEvent.code), so the keys sit where they do on a QWERTY board.
//   These are always taken (default prevented). In devkit mode (the cart poked
//   0x5f2d bit 0) every key typed also goes to the cart (stat(30)/stat(31)):
//   the character, Enter "\r", Backspace "\b", Tab "\t"; then those keys are
//   taken too. Keys with Ctrl/Cmd/Alt, and keys typed into a form field, are
//   never touched.
//
// --- The loop -------------------------------------------------------------------
//   requestAnimationFrame drives it; performance.now() decides the steps: 60 a
//   second, by an accumulator, whatever the display's rate. At most
//   MAX_STEPS_PER_FRAME (8, 133 ms) per animation frame: after a stall (a hidden
//   tab, a debugger) the time past that is dropped, the cart doesn't race. A
//   step is taken once the accumulator is within STEP_SLACK_MS (2 ms) of a full
//   step, so a 60 Hz display with jitter gets one step a frame, not 0 and 2;
//   the long-run rate stays exactly 60.
//   Drawing: once per animation frame, only when a step in it drew
//   (side08_frame_drawn()) or the runtime changed the screen itself (a load, a
//   reset, the pause set from the page).
//
// --- Hooks (for audio.js, saves.js: they add their own file, no edit here) ----
//   window.side08Hooks = { beforeFirstStep: [], afterStep: [], hidden: [], sound: [] }
//   made by whichever script runs first; push functions into the arrays:
//     beforeFirstStep(rt)    once, after the cart loaded, before the first step;
//                            may return a promise: all are awaited (saves.js:
//                            the saves before the cart's cartdata()).
//     afterStep(rt, result)  after every side08_step() that was called, with its
//                            result (1, 2, 0, -1: api.h).
//     hidden(rt, reason)     the page is being hidden: reason 'visibilitychange'
//                            (document.hidden became true) or 'pagehide'.
//     sound(rt, volume)      pico8ToggleSound(): the new pico8_state.sound_volume.
//   Hooks pushed after the runtime started are called too (read at each call).
//   A hook that throws is reported on the console; the loop goes on.
//   rt is window.side08Runtime: { module (the side08.js instance, Module._side08_*),
//   ready (a promise, the module and the first cart started), load(urlOrBytes),
//   steps (side08_step() calls that stepped, since the start), state (=
//   pico8_state) }.

(function () {
  'use strict';

  const g = globalThis;
  const STEP_MS = 1000 / 60;
  const MAX_STEPS_PER_FRAME = 8;
  const STEP_SLACK_MS = 2;
  const ROM_SIZE = 0x8000;

  // --- globals, as the official shell makes them (kept when the page did) ---
  const Module = (g.Module = g.Module || {});
  if (!Array.isArray(g.pico8_buttons)) g.pico8_buttons = [0, 0, 0, 0, 0, 0, 0, 0];
  if (!Array.isArray(g.pico8_mouse)) g.pico8_mouse = [0, 0, 0];
  if (!g.pico8_gpio || typeof g.pico8_gpio.length !== 'number') g.pico8_gpio = new Array(128);
  const state = (g.pico8_state = g.pico8_state || {});
  Object.assign(state, {
    is_paused: 0,
    frame_number: 0,
    sound_volume: state.sound_volume ?? 256,
    has_focus: typeof document !== 'undefined' && document.hasFocus ? (document.hasFocus() ? 1 : 0) : 0,
    request_pointer_lock: 0,
    require_page_navigate_confirmation: 0,
    shutdown_requested: 0,
    side08_start_screen: 0,
    side08_error: '',
  });
  if (!Array.isArray(state.system_messages)) state.system_messages = [];

  const hooks = (g.side08Hooks = g.side08Hooks || {});
  for (const k of ['beforeFirstStep', 'afterStep', 'hidden', 'sound']) if (!Array.isArray(hooks[k])) hooks[k] = [];

  const callHooks = (name, ...args) => {
    const out = [];
    for (const fn of hooks[name].slice()) {
      try {
        out.push(fn(rt, ...args));
      } catch (e) {
        console.error(`side08: ${name} hook failed`, e);
      }
    }
    return out;
  };

  // --- the module ---
  let m = null; // the side08.js instance
  let cartLoaded = false;
  let started = false; // the loop runs
  let dirty = true; // draw at the next animation frame
  let keyBits = 0; // the keyboard's held bits
  let lastHeld = -1;
  let lastMouse = '';
  const gpioSeen = new Array(128); // pico8_gpio as the runtime last wrote it
  for (let i = 0; i < 128; i++) gpioSeen[i] = g.pico8_gpio[i];

  const rt = (g.side08Runtime = {
    module: null,
    ready: null,
    steps: 0,
    state,
    load,
  });

  const heap = () => m.HEAPU8; // read again after every call (api.h)

  function toBytes(x) {
    if (x == null) return null;
    if (ArrayBuffer.isView(x)) return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
    if (Object.prototype.toString.call(x) === '[object ArrayBuffer]') return new Uint8Array(x);
    if (Array.isArray(x)) return Uint8Array.from(x, (v) => v & 255);
    return null;
  }

  async function cartBytes(src) {
    if (typeof src === 'string') {
      const res = await fetch(src);
      if (!res.ok) throw new Error(`side08: ${src}: ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    }
    const b = toBytes(src);
    if (!b) throw new Error('side08: a cart is a URL or bytes');
    return b;
  }

  function loadBytes(bytes) {
    const ptr = m._side08_alloc(bytes.length);
    heap().set(bytes, ptr);
    const r = m._side08_load_cart(ptr, bytes.length);
    m._side08_free(ptr);
    if (r) {
      cartLoaded = true;
      syncState();
      dirty = true;
    }
    return r;
  }

  // Loads and starts a cart (URL or bytes). Resolves to true when it loaded.
  async function load(src) {
    await rt.ready;
    return !!loadBytes(await cartBytes(src));
  }

  function firstCart() {
    if (Module.side08Cart != null) return Module.side08Cart;
    if (g._cartdat != null && g._cartdat.length) {
      const b = toBytes(g._cartdat);
      return b && b.length > ROM_SIZE ? b.subarray(0, ROM_SIZE) : b;
    }
    return null;
  }

  // --- state ---
  let lastStartScreen = 0;
  function syncState() {
    state.is_paused = m._side08_is_paused();
    state.frame_number = m._side08_frame_count();
    const ram = m._side08_ram();
    state.request_pointer_lock = heap()[ram + 0x5f2d] & 4 ? 1 : 0;
    const ss = m._side08_start_screen();
    state.side08_start_screen = ss;
    state.side08_error = ss === 1 ? m.UTF8ToString(m._side08_error()) : '';
    if (ss !== lastStartScreen) {
      if (ss === 1) state.system_messages.push('cart error: ' + state.side08_error);
      if (ss === 2) {
        state.shutdown_requested = 1;
        state.system_messages.push('cart shutdown');
      }
      if (ss === 0) state.shutdown_requested = 0;
      lastStartScreen = ss;
    }
  }

  // --- input ---
  function pushButtons() {
    if (!m) return;
    const held = (keyBits | (g.pico8_buttons[0] | 0)) & 0x7f;
    if (held !== lastHeld) {
      m._side08_set_buttons(held);
      lastHeld = held;
    }
  }

  function pushMouse() {
    const pm = g.pico8_mouse;
    const key = `${pm[0] | 0},${pm[1] | 0},${pm[2] | 0}`;
    if (key !== lastMouse) {
      m._side08_set_mouse(pm[0] | 0, pm[1] | 0, pm[2] | 0);
      lastMouse = key;
    }
  }

  function pushGpio() {
    const pins = g.pico8_gpio;
    let base = -1;
    for (let i = 0; i < 128; i++) {
      const v = pins[i];
      if (v !== gpioSeen[i] && v != null) {
        if (base < 0) base = m._side08_gpio();
        heap()[base + i] = v & 255;
      }
    }
  }

  function pullGpio() {
    const base = m._side08_gpio();
    const h = heap();
    const pins = g.pico8_gpio;
    for (let i = 0; i < 128; i++) {
      pins[i] = h[base + i];
      gpioSeen[i] = pins[i];
    }
  }

  // --- the frame ---
  let ctx2d = null;
  let image = null;
  function canvas() {
    if (!Module.canvas && typeof document !== 'undefined') Module.canvas = document.querySelector('canvas');
    return Module.canvas;
  }
  function draw() {
    const c = canvas();
    if (!c) return;
    if (!ctx2d) {
      if (c.width !== 128) c.width = 128;
      if (c.height !== 128) c.height = 128;
      if (c.style && !c.style.imageRendering) c.style.imageRendering = 'pixelated';
      ctx2d = c.getContext('2d');
      image = ctx2d.createImageData(128, 128);
    }
    const p = m._side08_frame_rgba();
    image.data.set(heap().subarray(p, p + 128 * 128 * 4));
    ctx2d.putImageData(image, 0, 0);
  }

  // --- the loop ---
  let acc = 0;
  let last = 0;

  function step() {
    pushButtons();
    pushMouse();
    pushGpio();
    const r = m._side08_step();
    if (r > 0) {
      rt.steps++;
      if (m._side08_frame_drawn()) dirty = true;
    }
    pullGpio();
    syncState();
    callHooks('afterStep', r);
    return r;
  }

  function frame() {
    if (!started) return;
    g.requestAnimationFrame(frame);
    const now = g.performance.now();
    acc += now - last;
    last = now;
    let n = 0;
    while (acc >= STEP_MS - STEP_SLACK_MS && n < MAX_STEPS_PER_FRAME) {
      acc -= STEP_MS;
      n++;
      try {
        step();
      } catch (e) {
        started = false;
        console.error('side08: step failed; the loop stops', e);
        return;
      }
    }
    if (acc >= STEP_MS - STEP_SLACK_MS) acc = 0; // capped: drop the rest of the stall
    if (dirty && cartLoaded) {
      dirty = false;
      draw();
    }
  }

  // --- the page API ---
  function pico8Reset() {
    if (!m || !cartLoaded) return;
    m._side08_reset();
    syncState();
    dirty = true;
  }
  function pico8SetPaused(p) {
    if (!m) return;
    m._side08_set_paused(p ? 1 : 0);
    syncState();
    dirty = true;
  }
  function pico8TogglePaused() {
    if (!m) return;
    m._side08_toggle_paused();
    syncState();
    dirty = true;
  }
  function pico8ToggleSound() {
    state.sound_volume = state.sound_volume > 0 ? 0 : 256;
    callHooks('sound', state.sound_volume);
  }
  const noop = () => {};
  const api = {
    pico8Reset,
    pico8SetPaused,
    pico8TogglePaused,
    pico8ToggleSound,
    pico8ToggleControlMenu: noop,
    pico8DragOver: noop,
    pico8DragStop: noop,
  };
  Object.assign(Module, api);
  for (const [k, fn] of Object.entries(api)) if (typeof g[k] !== 'function') g[k] = fn;

  // --- the keyboard, the mouse, the page's visibility ---
  const KEYS = {
    ArrowLeft: 0x1, ArrowRight: 0x2, ArrowUp: 0x4, ArrowDown: 0x8,
    KeyZ: 0x10, KeyC: 0x10, KeyN: 0x10,
    KeyX: 0x20, KeyV: 0x20, KeyM: 0x20,
    Enter: 0x40, NumpadEnter: 0x40, KeyP: 0x40,
  };
  const TYPED = { Enter: '\r', NumpadEnter: '\r', Backspace: '\b', Tab: '\t' };

  const inField = (e) => {
    const t = e.target;
    if (!t || !t.tagName) return false;
    return /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || !!t.isContentEditable;
  };
  const devkit = () => !!m && cartLoaded && (heap()[m._side08_ram() + 0x5f2d] & 1) === 1;

  function onKeyDown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || inField(e)) return;
    let taken = false;
    const bit = KEYS[e.code];
    if (bit) {
      keyBits |= bit;
      taken = true;
      pushButtons();
    }
    if (devkit()) {
      const ch = TYPED[e.key] ?? TYPED[e.code] ?? (e.key && [...e.key].length === 1 ? e.key : null);
      if (ch != null) {
        typeKey(ch); // a held key repeats, as the system types it
        taken = true;
      }
    }
    if (taken && e.preventDefault) e.preventDefault();
  }
  function onKeyUp(e) {
    const bit = KEYS[e.code];
    if (bit && keyBits & bit) {
      keyBits &= ~bit;
      pushButtons();
      if (e.preventDefault && !inField(e)) e.preventDefault();
    }
  }
  function typeKey(ch) {
    const n = m.lengthBytesUTF8(ch) + 1;
    const ptr = m._side08_alloc(n);
    m.stringToUTF8(ch, ptr, n);
    m._side08_set_key(ptr);
    m._side08_free(ptr);
  }
  function releaseAll() {
    keyBits = 0;
    pushButtons();
  }

  function mouseAt(e) {
    const c = canvas();
    if (!c || !c.getBoundingClientRect) return;
    const r = c.getBoundingClientRect();
    const clamp = (v) => Math.max(0, Math.min(127, Math.floor(v)));
    g.pico8_mouse[0] = clamp(((e.clientX - r.left) * 128) / (r.width || 128));
    g.pico8_mouse[1] = clamp(((e.clientY - r.top) * 128) / (r.height || 128));
    if (typeof e.buttons === 'number') g.pico8_mouse[2] = e.buttons & 7;
  }

  function listen() {
    if (typeof document === 'undefined') return;
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        releaseAll();
        callHooks('hidden', 'visibilitychange');
      }
    });
    if (g.addEventListener) {
      g.addEventListener('pagehide', () => callHooks('hidden', 'pagehide'));
      g.addEventListener('blur', () => {
        state.has_focus = 0;
        releaseAll();
      });
      g.addEventListener('focus', () => (state.has_focus = 1));
    }
    const c = canvas();
    if (c && c.addEventListener) {
      for (const type of ['mousemove', 'mousedown', 'mouseup']) c.addEventListener(type, mouseAt);
      c.addEventListener('contextmenu', (e) => e.preventDefault());
    }
  }

  // --- start ---
  async function start() {
    const factory = Module.side08Factory || g.createSide08;
    if (typeof factory !== 'function') throw new Error('side08: load side08.js before runtime.js');
    const print = (s) => (Module.print ? Module.print(s) : console.log(s));
    const printErr = (s) => (Module.printErr ? Module.printErr(s) : console.warn(s));
    m = await factory({ print, printErr });
    rt.module = m;
    if (!m._side08_init()) throw new Error('side08: init failed');
    listen();
    const src = firstCart();
    if (src != null) {
      const bytes = await cartBytes(src);
      if (!loadBytes(bytes)) throw new Error('side08: not a cart');
    }
    await Promise.all(callHooks('beforeFirstStep'));
    started = true;
    last = g.performance.now();
    acc = 0;
    g.requestAnimationFrame(frame);
    return rt;
  }

  rt.ready = start();
  rt.ready.catch((e) => {
    console.error(e);
    state.system_messages.push(String(e && e.message ? e.message : e));
  });
})();
