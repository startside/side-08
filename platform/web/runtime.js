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
// player has it. It starts on its own as soon as it is loaded, unless held.
//
// --- Held start --------------------------------------------------------------
//   Module.side08Start    read when runtime.js runs: 'auto' (or unset) starts at
//                         once; 'held' sets up the globals below,
//                         window.side08Runtime and the page API, and nothing
//                         else: no module made (side08.js's factory is not
//                         called, no wasm compiled or run), no listener, no
//                         animation frame, and the runtime calls no hook on
//                         its own, until side08Runtime.begin(cart). (A page
//                         action still calls its hooks: pico8ToggleSound()
//                         calls the sound hooks while held, so a mute button
//                         on a cover works.) Module.side08Cart and
//                         _cartdat are ignored when held: the cart comes with
//                         begin().
//
// --- The cart ----------------------------------------------------------------
// A cart, wherever one is taken (Module.side08Cart, begin(), load()), is:
//   a string           a URL of a .p8.png, .p8 or 32,768-byte ROM, fetched (a
//                      data: URL too);
//   bytes              the file's bytes: a Uint8Array, an ArrayBuffer or an
//                      array of numbers;
//   { base64: '...' }  the file's bytes as base64 text (no data: prefix).
// The first cart, when not held: the first of these that is set when
// runtime.js runs:
//   Module.side08Cart  ours: a cart as above.
//   _cartdat           the official export's: the ROM as bytes (an array of
//                      numbers, a Uint8Array or an ArrayBuffer), with _cartname.
//                      Longer than 32,768 bytes: the first 32,768 are the ROM.
// None: the runtime runs without a cart; side08Runtime.load(cart) starts one
// later (the shell's file picker uses it). A first cart that fails (not found,
// not a cart, bad base64, _cartdat not bytes) is said in
// pico8_state.system_messages and the runtime runs without a cart, ready for
// load() (held, begin() rejects with it too). The core keeps the bytes for
// reset.
// The newest cart asked for wins: the first cart, begin() and every load()
// take a number when called (a load() whose signal is already aborted too:
// it still gives up the older ones pending); one that a newer call overtook
// before its bytes loaded loads nothing (load() resolves false; a first cart
// overtaken is not said, and the start goes on at once without waiting for
// its fetch, which is aborted where AbortController exists).
//
// --- What the page sets (page -> runtime), all optional -----------------------
//   Module.canvas         where the frame is drawn: 128x128, scaled by the page's
//                         CSS (made crisp with image-rendering: pixelated unless
//                         the page set its own). Default: the first <canvas>.
//                         May be replaced at any time.
//   Module.print/printErr the core's text (printh, a cart's error); console else.
//                         Called between steps, never inside a side08_* call.
//   pico8_buttons[0]      player 0's held bits (0x1 left, 0x2 right, 0x4 up,
//                         0x8 down, 0x10 O, 0x20 X, 0x40 menu), ORed with the
//                         keyboard's and the first gamepad's, read before every
//                         step. Players 1-7 are kept but not used (one player).
//   pico8_mouse           [x, y, buttons], 0-127 screen pixels. The runtime
//                         writes the mouse over the canvas there; a page may
//                         write it too. Read before every step.
//   pico8_gpio[128]       the cart's pins, both ways: a pin the page set (before
//                         runtime.js too) or changed since the last step goes to
//                         the cart before the next step; after each step all 128
//                         come back from the cart.
//   pico8_audio_context   left to the sound (audio.js, phase 3).
//   Module.side08Quit     truthy: the page handles QUIT, which the pause menu
//                         then shows, last (PICO-8's native app has it). Read
//                         before every step: a page may set it at any time.
//                         Choosing it calls the quit hooks; the runtime does
//                         nothing else (the menu stays open: the page closes
//                         it, suspends, ejects, as QUIT means to it).
//   Module.side08Fullscreen  truthy: the page handles full screen, which the
//                         pause menu's OPTIONS then shows (FULLSCREEN:ON/OFF,
//                         after VOLUME). Choosing it calls the fullscreen
//                         hooks; the page goes in or out of full screen.
//                         ON/OFF is document.fullscreenElement, or what the
//                         page last gave side08Runtime.setFullscreen(on) (a
//                         framed player whose frame the host page puts in full
//                         screen: inside the frame, fullscreenElement stays null).
//
// --- What the runtime gives (runtime -> page) ----------------------------------
//   pico8_state           is_paused (0/1), frame_number (steps since the cart
//                         started), sound_volume (256 on, 0 muted), has_focus
//                         (0/1, the window's), request_pointer_lock (0x5f2d bit
//                         2), require_page_navigate_confirmation (0),
//                         shutdown_requested (0/1: extcmd("shutdown")),
//                         system_messages (strings appended: a cart's error, a
//                         shutdown, a cart that didn't load, a failed step or
//                         hook; the page may empty it), and ours:
//                         side08_start_screen (0, 1 error, 2 shutdown: api.h's
//                         side08_start_screen()), side08_error (the message),
//                         side08_suspended (0/1: side08Runtime.suspend()),
//                         side08_sound (0/1) and side08_volume (0-8): the
//                         pause menu's SOUND and VOLUME, the same state as
//                         sound_volume (side08_sound ? side08_volume * 32 : 0).
//                         The menu's SOUND:ON at volume 0 is on and silent:
//                         sound_volume 0, side08_sound 1. A page's sound
//                         button shows side08_sound; pico8ToggleSound()
//                         turning the sound on at volume 0 sets the volume to
//                         1 step, so the page's "on" is heard.
//                         side08_quit_requests and side08_fullscreen_requests
//                         (how many times QUIT and FULLSCREEN were chosen),
//                         side08_fullscreen (0/1: what FULLSCREEN shows).
//   pico8_gamepads.count  gamepads connected (the runtime polls them); the
//                         pause menu's CONTROLS says "<count> JOYSTICKS DETECTED".
//   Module.pico8Reset()            restart the cart from its kept bytes
//   Module.pico8SetPaused(p)       open (truthy) or close the pause menu
//   Module.pico8TogglePaused()
//   Module.pico8ToggleSound()      sound on or off (the pause menu's SOUND too;
//                                  VOLUME kept), calls the sound hooks
//   Module.pico8ToggleControlMenu(), pico8DragOver(), pico8DragStop(): no-ops
//   (also as plain globals of the same names, for pages that call them so)
//
// --- The keyboard (on the document) and gamepads --------------------------------
//   arrows; Z, C, N = O; X, V, M = X; Enter, P = the menu (pause). By position
//   (KeyboardEvent.code), so the keys sit where they do on a QWERTY board.
//   In devkit mode (the cart poked 0x5f2d bit 0) every key typed also goes to
//   the cart (stat(30)/stat(31)): the character, Enter "\r", Backspace "\b".
//   Only keys aimed at the page itself are taken (default prevented): their
//   target is the body, the document or the canvas. A key on a button, a link,
//   a form field or anything else focused is left alone, and so is any key
//   with Ctrl/Cmd/Alt. Tab (Shift+Tab too) and Escape are never taken, devkit
//   or not: not typed into the cart, the default not prevented, so the focus
//   can always leave the player. While suspended no key is taken. Keys are
//   released when the window loses focus, the page is hidden or the runtime
//   is suspended.
//   Gamepads (the first connected), read as the official web player reads
//   them. Standard mapping: d-pad or left stick (past 0.3), A/Y = O, B/X = X,
//   Select or Start = menu; a button counts pressed or past 0.5. Any other
//   mapping: left stick (axes 0/1, past 0.3), buttons 0 and 3 = O, 1 and 2 =
//   X, 6-8 = menu; a button counts pressed or past 0.
//
// --- The loop -------------------------------------------------------------------
//   requestAnimationFrame drives it; performance.now() decides the steps: 60 a
//   second, by an accumulator, whatever the display's rate. At most
//   MAX_STEPS_PER_FRAME (8, 133 ms) per animation frame: after a stall (a
//   debugger, a slow frame) the time past that is dropped, the cart doesn't
//   race; after the page was hidden, the hidden time is dropped (no burst). A
//   step is taken once the accumulator is within STEP_SLACK_MS (2 ms) of a full
//   step, so a 60 Hz display with jitter gets one step a frame, not 0 and 2;
//   the long-run rate stays exactly 60.
//   Drawing: once per animation frame, only when a step in it drew
//   (side08_frame_drawn()) or the runtime changed the screen itself (a load, a
//   reset, the pause set from the page).
//   A step that throws (a wasm trap) stops the stepping, says so in
//   system_messages; load() and pico8Reset() start it again.
//   side08Runtime.suspend(): no animation frame is asked for (the pending one
//   is cancelled), no step, nothing drawn after it: a change the page made just
//   before it and not yet drawn (load(), pico8Reset(), pico8SetPaused(): the
//   pico8SetPaused(0) of frame.html's QUIT) is drawn first, so the canvas
//   shows the cart as it is left; a step's frame is not. The cart is not paused: its memory,
//   its frame count and is_paused are untouched, nothing is drawn over it.
//   The keyboard's, the gamepad's and the mouse's held buttons are released
//   (pico8_buttons is the page's). Hidden and offscreen don't restart it.
//   side08Runtime.resume(): the loop again; the time away is dropped, not
//   caught up, as after a hidden page (the next step's info.dropped). Both are
//   idempotent. Suspended before the first step (or while held), the first
//   step waits for resume(). A suspend() from inside a frame (a hook,
//   Module.print) stops that frame too: no further step, no draw. load(), pico8Reset() and pico8SetPaused() work
//   while suspended; their frame is drawn after resume().
//
// --- Hooks (for audio.js, saves.js: they add their own file, no edit here) ----
//   window.side08Hooks = { beforeFirstStep: [], afterStep: [], hidden: [], sound: [], load: [],
//                          suspend: [], resume: [], begin: [], quit: [], fullscreen: [] }
//   made by whichever script runs first; push functions into the arrays:
//     begin(rt)              held only: once, synchronously inside the first
//                            side08Runtime.begin(cart), before side08.js's
//                            factory is called (rt.module still null, and
//                            the module may yet fail to be made), so a hook
//                            acts within the page's own call: the user
//                            gesture (a click on ▶) that called begin().
//                            (audio.js: make or resume its AudioContext
//                            then.) Not called when not held, nor by a
//                            later begin() (a load()). Comes before the
//                            suspend hook of a suspend() made while held.
//     beforeFirstStep(rt)    once, after the first cart loaded (or failed to),
//                            before the first step; may return a promise: all
//                            are awaited (saves.js: the saves before the cart's
//                            cartdata()). A hook that throws or rejects is said
//                            in system_messages and doesn't block the cart.
//                            The runtime calls them once the document has
//                            loaded (DOMContentLoaded), so a script in the
//                            page's HTML may come before or after runtime.js; a
//                            script added later by code must run before
//                            runtime.js. One pushed after they were called is
//                            never called (a warning on the console says so).
//     afterStep(rt, result, info)  after every side08_step() that was called,
//                            with its result (1, 2, 0, -1: api.h) and info:
//                              time     the step's time on performance.now()'s
//                                       clock: when it was due (the steps of one
//                                       animation frame are 1000/60 ms apart,
//                                       the last at about the frame's time);
//                              dropped  ms of clock the runtime dropped just
//                                       before this step (the catch-up cap, a
//                                       hidden page), 0 almost always.
//     hidden(rt, reason)     the player is being hidden: reason 'visibilitychange'
//                            (document.hidden became true), 'pagehide', or
//                            'offscreen' (the canvas left the viewport, seen by
//                            an IntersectionObserver where there is one: Chrome
//                            stops animation frames in an offscreen
//                            cross-origin frame, a srcdoc frame included,
//                            without a visibilitychange; elsewhere they may go
//                            on). On the way back (visible, or the canvas in
//                            view again) the time away is dropped, not caught
//                            up: the next step's info.dropped says how much.
//                            Called while rt.crashed too. 'offscreen' can come
//                            before the first step (a canvas below the fold)
//                            and again for a new Module.canvas out of view.
//     sound(rt, volume)      pico8ToggleSound(), or the pause menu's SOUND or
//                            VOLUME (after the step): the new
//                            pico8_state.sound_volume.
//     quit(rt)               the pause menu's QUIT was chosen (Module.side08Quit),
//                            after the step; the menu is still open.
//     fullscreen(rt)         the pause menu's FULLSCREEN was chosen
//                            (Module.side08Fullscreen), after the step.
//     load(rt, reason, info) a cart (re)started: 'load' (the first cart or
//                            load()), 'reset' (pico8Reset()), 'cart' (the core
//                            restarted or changed carts within a step: a cart's
//                            reset, the pause menu's "reset cart", an error or
//                            shutdown sending it to its start screen).
//                            info.afterTrap: true when this load or reset
//                            restarted a crashed runtime (rt.crashed was true
//                            just before; it is false by now): the closing
//                            cart's own save write, made from memory a trap may
//                            have half-written, may be in the outbox then.
//                            false otherwise, and always for 'cart'.
//     suspend(rt)            side08Runtime.suspend() stopped the loop (once per
//                            change: a second suspend() calls nothing), after
//                            the held buttons were released. It can come
//                            before the first step, the module still being
//                            made (rt.module null) or the first cart loading.
//                            A suspend() made while held calls it when begin()
//                            starts making the module (still suspended then),
//                            not before. Called while rt.crashed too.
//                            (audio.js: suspend the AudioContext; saves.js:
//                            write every key waiting, as for hidden.)
//     resume(rt)             side08Runtime.resume(), before the loop asks for
//                            its next frame; only after a suspend hook call:
//                            the two come in pairs (a suspend() and resume()
//                            both made while held call neither). (audio.js:
//                            resume the AudioContext.)
//   Except beforeFirstStep, hooks pushed later are called too (the arrays are
//   read at each call). A hook that throws is reported on the console; the
//   loop goes on.
//   After a trap (rt.crashed true: a call into the module threw a wasm trap
//   (WebAssembly.RuntimeError), in a step, a load, a reset, an input call or
//   a hook; until pico8Reset() or load() restarts stepping) the module's
//   memory may be half-written by the call that threw, and its C state is not
//   to be trusted. No afterStep comes for a step that threw, no step follows,
//   and the runtime makes no other call into the module (input included).
//   While crashed, hooks may only:
//     - read the saves outbox (side08_save_count/key/text, then
//       side08_save_clear): it holds only what good steps put there (the step
//       fills it after the core's step, which is where a trap stops);
//     - read rt.state (pico8_state) and the JS state they keep themselves.
//   Nothing else: no side08_step, side08_save_flush or side08_save_put, no
//   side08_audio_fill (play silence), no reading or writing of the cart's memory
//   (side08_ram, side08_gpio, the frame) to act on it.
//   rt is window.side08Runtime: {
//     module    the side08.js instance (Module._side08_*); null until made
//               (set once side08_init() succeeded: never when it fails).
//     ready     a promise: resolves with rt once the loop runs (or would, when
//               suspended), with or without a cart (a first cart that fails is
//               said, not rejected: held, begin() rejects for it); rejects with the error when the module
//               can't be made (no side08.js factory, the factory throws or
//               rejects: the wasm doesn't compile or instantiate;
//               side08_init() fails), said in system_messages too (a page
//               that never reads ready gets no unhandled rejection). There
//               is no retry: after that, begin() and load() reject with the
//               same error. Held: pending until begin().
//     begin(cart)  held: makes the module, loads the cart, calls the
//               beforeFirstStep hooks, starts the loop; returns a promise
//               that settles with ready: resolves with rt, or rejects with
//               ready's error; and rejects with the error when the cart was
//               asked for but not loaded (the bytes are not a cart, the URL
//               can't be read, the base64 is not base64), said in
//               system_messages too, while ready resolves and the loop runs,
//               ready for load(). begin(null), and a cart overtaken by a
//               newer load() before its bytes loaded, resolve; so does a
//               cart that failed when a newer load() or begin() was asked
//               for before begin() settled, whatever that call's outcome
//               (true, false for bytes that are not a cart, an AbortError
//               for a signal aborted before or during it): the newest wins,
//               that call's own promise says how it went, and the failure
//               is still said in system_messages. A page that never reads
//               it gets no unhandled rejection. Once begun (and
//               always when not held), begin(cart) is load(cart) and returns
//               what load() does.
//     load(cart, { signal })  resolves to true when the cart loaded, false
//               when the bytes are not a cart or a newer begin()/load()
//               overtook it before its bytes loaded (the running cart goes
//               on); rejects when the URL can't be read or the base64 is not
//               base64, when the module can't be made, and, held, before
//               begin() (the error says to call begin()). The second argument
//               is optional (null or { signal }). signal, an AbortSignal:
//               aborted before the bytes load, load() rejects with an
//               AbortError and loads nothing; aborted after, nothing happens.
//               Already aborted when called: the AbortError comes first, even
//               when the module failed, except held before begin() (the
//               begin() error comes first). Bytes are taken whole (the 32,768-
//               byte cut is _cartdat's only: a .p8.png is longer).
//     suspend(), resume()  see the loop above.
//     setFullscreen(on)  what the pause menu's FULLSCREEN shows: true/false,
//               or null for document.fullscreenElement (the default).
//     steps     side08_step() calls that stepped, since the start.
//     state     = pico8_state.
//     crashed   read-only: true after a step threw, until pico8Reset() or
//               load() restarts stepping. }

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
  if (!g.pico8_gamepads || typeof g.pico8_gamepads !== 'object') g.pico8_gamepads = { count: 0 };
  const state = (g.pico8_state = g.pico8_state || {});
  // The sound: on or off, and the volume in the pause menu's 8 steps; one state
  // with the core's (pushed to it, read back when its menu changed them).
  const VOLUME_STEPS = 8;
  let soundOn = (state.sound_volume ?? 256) > 0;
  let volume = soundOn ? Math.max(1, Math.min(VOLUME_STEPS, Math.round((state.sound_volume ?? 256) / 32))) : VOLUME_STEPS;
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
    side08_suspended: 0,
    side08_sound: soundOn ? 1 : 0,
    side08_volume: volume,
    side08_quit_requests: 0,
    side08_fullscreen_requests: 0,
    side08_fullscreen: 0,
  });
  state.sound_volume = soundOn ? volume * 32 : 0; // in the menu's steps
  if (!Array.isArray(state.system_messages)) state.system_messages = [];
  const say = (msg) => state.system_messages.push(msg);
  const errText = (e) => String(e && e.message ? e.message : e);

  const hooks = (g.side08Hooks = g.side08Hooks || {});
  for (const k of ['beforeFirstStep', 'afterStep', 'hidden', 'sound', 'load', 'suspend', 'resume', 'begin', 'quit', 'fullscreen']) if (!Array.isArray(hooks[k])) hooks[k] = [];

  // A wasm trap, from any realm (the module may come from another).
  const isTrap = (e) =>
    !!e && ((g.WebAssembly && e instanceof g.WebAssembly.RuntimeError) || (e.constructor && e.constructor.name === 'RuntimeError'));
  // The module can't be trusted after a trap: stepping stops until a restart.
  function crash(e, what) {
    crashed = true;
    console.error(`side08: ${what} failed; stepping stops until load() or pico8Reset()`, e);
    say(`side08: ${what} failed: ` + errText(e));
  }

  const callHooks = (name, ...args) => {
    const out = [];
    for (const fn of hooks[name].slice()) {
      try {
        out.push(fn(rt, ...args));
      } catch (e) {
        if (isTrap(e)) crash(e, `${name} hook`);
        else console.error(`side08: ${name} hook failed`, e);
        if (name === 'beforeFirstStep') out.push(Promise.reject(e)); // said by start()
      }
    }
    return out;
  };

  // --- the module ---
  // 'held': nothing is made or run until side08Runtime.begin(cart).
  const held = Module.side08Start === 'held';
  let moduleReady = null; // the module being made: set by boot()
  let m = null; // the side08.js instance
  let cartLoaded = false;
  let started = false; // the loop runs
  let crashed = false; // a trap: no call into the module until load() or pico8Reset()
  let dirty = true; // draw at the next animation frame
  let pageChanged = false; // and the page changed the screen (load, reset, the pause): suspend() draws it
  let keyBits = 0; // the keyboard's held bits
  let padBits = 0; // the gamepad's
  let lastHeld = -1;
  let lastMouse = '';
  let latest = 0; // the number of the newest cart asked for (the first cart, begin(), load())
  let suspended = false; // suspend(): no animation frames, no steps
  let suspendHooked = false; // the suspend hooks were called: resume's come next
  const gpioSeen = new Array(128).fill(0); // pico8_gpio as the cart last had it

  const rt = (g.side08Runtime = {
    module: null,
    ready: null,
    steps: 0,
    state,
    load,
    begin,
    suspend,
    resume,
    setFullscreen,
  });
  Object.defineProperty(rt, 'crashed', { get: () => crashed, enumerable: true });

  const heap = () => m.HEAPU8; // read again after every call (api.h)

  // The core's text, held while inside a side08_* call (api.h: a print handler
  // must not call back in), given to the page after it.
  let depth = 0;
  const printed = [];
  const deliver = (err, s) => {
    const fn = err ? Module.printErr : Module.print;
    if (typeof fn === 'function') fn(s);
    else (err ? console.warn : console.log)(s);
  };
  function call(fn) {
    depth++;
    try {
      return fn();
    } finally {
      depth--;
      if (!depth) while (printed.length) deliver(...printed.shift());
    }
  }

  function toBytes(x) {
    if (x == null) return null;
    if (ArrayBuffer.isView(x)) return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
    if (Object.prototype.toString.call(x) === '[object ArrayBuffer]') return new Uint8Array(x);
    if (Array.isArray(x)) return Uint8Array.from(x, (v) => v & 255);
    return null;
  }

  // { base64: '...' }: the file's bytes as base64 text (not a data: URL).
  function fromBase64(text) {
    const native = typeof Uint8Array.fromBase64 === 'function';
    if (!native && typeof g.atob !== 'function') throw new Error('side08: no base64 decoder here (no Uint8Array.fromBase64, no atob)');
    try {
      if (native) return Uint8Array.fromBase64(text);
      const bin = g.atob(text);
      const b = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
      return b;
    } catch (e) {
      throw new Error('side08: the cart\'s base64 is not base64');
    }
  }

  async function cartBytes(src, signal) {
    if (typeof src === 'string') {
      const res = await fetch(src, signal ? { signal } : undefined);
      if (!res.ok) throw new Error(`side08: ${src}: ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    }
    const b = toBytes(src);
    if (b) return b;
    if (src && typeof src === 'object' && typeof src.base64 === 'string') return fromBase64(src.base64);
    throw new Error('side08: a cart is a URL, bytes or { base64 }');
  }

  function abortError() {
    const msg = 'side08: load() aborted';
    if (typeof g.DOMException === 'function') return new g.DOMException(msg, 'AbortError');
    const e = new Error(msg);
    e.name = 'AbortError';
    return e;
  }

  function loadBytes(bytes) {
    let r;
    try {
      r = call(() => {
        const ptr = m._side08_alloc(bytes.length);
        heap().set(bytes, ptr);
        const ok = m._side08_load_cart(ptr, bytes.length);
        m._side08_free(ptr);
        return ok;
      });
    } catch (e) {
      crash(e, 'load');
      throw e;
    }
    if (r) {
      const afterTrap = crashed;
      cartLoaded = true;
      crashed = false;
      lastHeld = -1; // given again to the restarted module
      lastMouse = '';
      syncState();
      dirty = pageChanged = true;
      callHooks('load', 'load', { afterTrap });
    }
    return r;
  }

  // Loads and starts a cart (URL, bytes or { base64 }): true when it loaded,
  // false when the bytes are not a cart or a newer cart was asked for since
  // (the running cart goes on).
  async function load(src, opts) {
    const signal = opts && opts.signal;
    if (!moduleReady) throw new Error('side08: held: call side08Runtime.begin(cart) first');
    const n = takeNumber();
    const check = () => {
      if (signal && signal.aborted) throw abortError();
      return n === latest;
    };
    check(); // already aborted: an AbortError, before the module's own error
    await moduleReady;
    if (!check()) return false;
    let bytes;
    try {
      bytes = await cartBytes(src, signal);
    } catch (e) {
      if (!check()) return false; // aborted while fetching: an AbortError, whatever fetch threw
      throw e;
    }
    if (!check()) return false;
    return !!loadBytes(bytes);
  }

  // The first cart: a URL, bytes, or null; throws when _cartdat is not bytes.
  function firstCart() {
    if (Module.side08Cart != null) return Module.side08Cart;
    if (g._cartdat != null) {
      const b = toBytes(g._cartdat);
      if (!b) throw new Error('side08: _cartdat is not bytes');
      if (!b.length) return null;
      return b.length > ROM_SIZE ? b.subarray(0, ROM_SIZE) : b;
    }
    return null;
  }

  // A newer cart asked for: the first cart's pending fetch is given up.
  let overtake = null;
  function takeNumber() {
    const n = ++latest;
    if (overtake) overtake();
    return n;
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
      if (ss === 1) say('cart error: ' + state.side08_error);
      if (ss === 2) {
        state.shutdown_requested = 1;
        say('cart shutdown');
      }
      if (ss === 0) state.shutdown_requested = 0;
      lastStartScreen = ss;
    }
  }

  // --- input ---
  function pushButtons() {
    if (!m || crashed) return;
    const held = (keyBits | padBits | (g.pico8_buttons[0] | 0)) & 0x7f;
    if (held !== lastHeld) {
      try {
        m._side08_set_buttons(held);
      } catch (e) {
        crash(e, 'input');
        return;
      }
      lastHeld = held;
    }
  }

  // The pause menu's host items and the joysticks, given to the core when they
  // change (read before every step).
  let fullscreenSet = null; // setFullscreen(): null for document.fullscreenElement
  let lastHost = '';
  function fullscreenNow() {
    if (fullscreenSet !== null) return fullscreenSet ? 1 : 0;
    const d = typeof document !== 'undefined' ? document : null;
    return d && (d.fullscreenElement || d.webkitFullscreenElement) ? 1 : 0;
  }
  function pushHost() {
    if (!m || crashed) return;
    const quit = Module.side08Quit ? 1 : 0;
    const full = Module.side08Fullscreen ? 1 : 0;
    const on = fullscreenNow();
    const pads = g.pico8_gamepads.count | 0;
    state.side08_fullscreen = on;
    const key = `${quit},${full},${on},${pads}`;
    if (key === lastHost) return;
    m._side08_set_host_quit(quit);
    m._side08_set_host_fullscreen(full);
    m._side08_set_fullscreen(on);
    m._side08_set_joysticks(pads);
    lastHost = key;
  }
  function setFullscreen(on) {
    fullscreenSet = on == null ? null : !!on;
    state.side08_fullscreen = fullscreenNow();
  }

  // The sound: the page's state to the core, and pico8_state from it.
  function soundState() {
    state.side08_sound = soundOn ? 1 : 0;
    state.side08_volume = volume;
    state.sound_volume = soundOn ? volume * 32 : 0;
  }
  function pushSound() {
    if (!m || crashed) return;
    m._side08_set_sound(soundOn ? 1 : 0);
    m._side08_set_volume(volume);
  }
  // What the pause menu did in the step: QUIT, FULLSCREEN, SOUND or VOLUME.
  function menuEvents() {
    const ev = m._side08_menu_events();
    if (ev & 4) {
      soundOn = !!m._side08_sound();
      volume = m._side08_volume();
      soundState();
      callHooks('sound', state.sound_volume);
    }
    if (ev & 1) {
      state.side08_quit_requests++;
      callHooks('quit');
    }
    if (ev & 2) {
      state.side08_fullscreen_requests++;
      callHooks('fullscreen');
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
      if (v != null && (v & 255) !== gpioSeen[i]) {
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

  // As the official web player reads a pad. A pad without axes or buttons
  // gives nothing. The left stick (axes 0/1) past AXIS on either mapping.
  // Standard mapping: buttons 12-15 the d-pad, 0 A and 3 Y = O, 1 B and 2 X
  // = X, 8 Select and 9 Start = menu; a button counts pressed or past
  // STD_BUTTON. Any other mapping: buttons 0-3 are the reasonably reliable
  // ones, 0 and 3 = O, 1 and 2 = X; 6-8 as the menu is a guess, for want of
  // a better one; nothing else is read; a button counts pressed or past 0.
  const AXIS = 0.3;
  const STD_BUTTON = 0.5;
  const STD_BITS = { 0: 0x10, 1: 0x20, 2: 0x20, 3: 0x10, 8: 0x40, 9: 0x40, 12: 0x4, 13: 0x8, 14: 0x1, 15: 0x2 };
  const OTHER_BITS = { 0: 0x10, 1: 0x20, 2: 0x20, 3: 0x10, 6: 0x40, 7: 0x40, 8: 0x40 };
  function padBitsOf(p) {
    const standard = p.mapping === 'standard';
    const map = standard ? STD_BITS : OTHER_BITS;
    const least = standard ? STD_BUTTON : 0;
    const axes = p.axes;
    const buttons = p.buttons;
    if (!axes || !buttons) return 0;
    let bits = 0;
    const ax = axes[0] || 0;
    const ay = axes[1] || 0;
    if (ax < -AXIS) bits |= 0x1;
    if (ax > AXIS) bits |= 0x2;
    if (ay < -AXIS) bits |= 0x4;
    if (ay > AXIS) bits |= 0x8;
    for (let k = 0; k < buttons.length; k++) {
      const bt = buttons[k];
      if (map[k] && bt && (bt.pressed || bt.value > least)) bits |= map[k];
    }
    return bits;
  }
  function pollGamepads() {
    const nav = g.navigator;
    if (!nav || typeof nav.getGamepads !== 'function') return;
    let pads;
    try {
      pads = nav.getGamepads() || [];
    } catch (e) {
      return; // not allowed here (a frame without the gamepad permission)
    }
    let count = 0;
    let bits = 0;
    for (const p of pads) {
      if (!p || p.connected === false) continue;
      if (count++) continue; // player 0: the first pad
      bits = padBitsOf(p);
    }
    g.pico8_gamepads.count = count;
    padBits = bits;
  }

  // --- the frame ---
  let ctx2d = null;
  let ctxCanvas = null;
  let image = null;
  function canvas() {
    if (!Module.canvas && typeof document !== 'undefined' && document.querySelector) Module.canvas = document.querySelector('canvas');
    return Module.canvas;
  }
  function draw() {
    const c = canvas();
    if (!c) return;
    if (c !== ctxCanvas) {
      if (c.width !== 128) c.width = 128;
      if (c.height !== 128) c.height = 128;
      if (c.style && !c.style.imageRendering) c.style.imageRendering = 'pixelated';
      ctx2d = c.getContext('2d');
      image = ctx2d.createImageData(128, 128);
      ctxCanvas = c;
      watchCanvas();
    }
    const p = m._side08_frame_rgba();
    image.data.set(heap().subarray(p, p + 128 * 128 * 4));
    ctx2d.putImageData(image, 0, 0);
    pageChanged = false;
  }

  // --- the loop ---
  let acc = 0;
  let last = 0;
  let dropped = 0; // ms dropped, reported with the next step

  function step(info) {
    pushButtons();
    pushMouse();
    pushGpio();
    pushHost();
    const before = m._side08_frame_count();
    const r = call(() => m._side08_step());
    if (r > 0) {
      rt.steps++;
      if (m._side08_frame_drawn()) dirty = true;
    }
    pullGpio();
    syncState();
    // The core (re)started a cart within the step: its frame count is back at 0.
    if (r > 0 && before > 0 && m._side08_frame_count() === 0) callHooks('load', 'cart', { afterTrap: false });
    menuEvents();
    callHooks('afterStep', r, info);
    return r;
  }

  // One loop at a time: suspend() makes the frame already asked for (if the
  // browser still calls it) a no-op.
  let loopId = 0;
  let rafId = 0;
  function requestFrame() {
    const id = loopId;
    rafId = g.requestAnimationFrame(() => frame(id));
  }

  function frame(id) {
    if (!started || suspended || id !== loopId) return;
    requestFrame();
    const now = g.performance.now();
    // Back from offscreen: the browser runs this frame before the observer
    // says the canvas is in view again, so the time away is dropped here, all
    // but this frame's one step.
    if (offscreen && now - last > 4 * STEP_MS) {
      dropped += now - last + acc - STEP_MS;
      acc = 0;
      last = now - STEP_MS;
    }
    acc += now - last;
    last = now;
    pollGamepads();
    pushButtons();
    if (crashed) acc = 0;
    const cap = MAX_STEPS_PER_FRAME * STEP_MS;
    if (acc > cap) {
      dropped += acc - cap; // a stall: the time past the cap is dropped
      acc = cap;
    }
    let n = 0;
    while (!crashed && !suspended && acc >= STEP_MS - STEP_SLACK_MS && n < MAX_STEPS_PER_FRAME) {
      acc -= STEP_MS;
      n++;
      const info = { time: now - acc, dropped };
      dropped = 0;
      try {
        step(info);
      } catch (e) {
        crash(e, 'step');
      }
    }
    if (dirty && cartLoaded && !crashed && !suspended) {
      dirty = false;
      try {
        draw();
      } catch (e) {
        console.error('side08: draw failed', e);
      }
    }
  }

  // --- the page API ---
  function pico8Reset() {
    if (!m || !cartLoaded) return;
    const afterTrap = crashed;
    try {
      call(() => m._side08_reset());
      crashed = false;
      lastHeld = -1; // given again to the restarted module
      lastMouse = '';
      syncState();
    } catch (e) {
      crash(e, 'reset');
      return;
    }
    dirty = pageChanged = true;
    callHooks('load', 'reset', { afterTrap });
  }
  function pico8SetPaused(p) {
    if (!m || crashed) return;
    call(() => m._side08_set_paused(p ? 1 : 0));
    syncState();
    dirty = pageChanged = true;
  }
  function pico8TogglePaused() {
    if (!m || crashed) return;
    call(() => m._side08_toggle_paused());
    syncState();
    dirty = pageChanged = true;
  }
  function pico8ToggleSound() {
    soundOn = !soundOn;
    if (soundOn && volume === 0) volume = 1; // on from the page is heard
    soundState();
    try {
      pushSound();
    } catch (e) {
      if (isTrap(e)) crash(e, 'sound');
      else throw e;
    }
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
  const TYPED = { Enter: '\r', NumpadEnter: '\r', Backspace: '\b' };

  // A key aimed at the page itself: not at a button, a link, a field...
  const forUs = (e) => {
    const t = e.target;
    return t == null || t === document || t === document.body || t === document.documentElement || t === canvas();
  };
  const devkit = () => {
    if (!m || !cartLoaded || crashed) return false;
    const ram = m._side08_ram();
    return (heap()[ram + 0x5f2d] & 1) === 1;
  };

  function onKeyDown(e) {
    if (suspended || e.key === 'Tab' || e.code === 'Tab' || e.key === 'Escape' || e.code === 'Escape') return;
    if (e.ctrlKey || e.metaKey || e.altKey || !forUs(e)) return;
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
      keyBits &= ~bit; // released wherever the focus went
      pushButtons();
      if (e.preventDefault && forUs(e)) e.preventDefault();
    }
  }
  function typeKey(ch) {
    if (crashed) return;
    try {
      const n = m.lengthBytesUTF8(ch) + 1;
      const ptr = m._side08_alloc(n);
      m.stringToUTF8(ch, ptr, n);
      m._side08_set_key(ptr);
      m._side08_free(ptr);
    } catch (e) {
      crash(e, 'input');
    }
  }
  function releaseAll() {
    keyBits = 0;
    pushButtons();
  }

  // The mouse: pressed on the canvas, followed and released anywhere (so a
  // button let go off the canvas doesn't stick).
  let mouseOn = false;
  function mouseAt(e) {
    const c = canvas();
    if (!c || !c.getBoundingClientRect) return;
    const r = c.getBoundingClientRect();
    const clamp = (v) => Math.max(0, Math.min(127, Math.floor(v)));
    g.pico8_mouse[0] = clamp(((e.clientX - r.left) * 128) / (r.width || 128));
    g.pico8_mouse[1] = clamp(((e.clientY - r.top) * 128) / (r.height || 128));
    if (typeof e.buttons === 'number') g.pico8_mouse[2] = mouseOn ? e.buttons & 7 : 0;
  }
  function onMouseDown(e) {
    if (suspended || e.target !== canvas()) return;
    mouseOn = true;
    mouseAt(e);
  }
  function onMouseMove(e) {
    if (mouseOn || e.target === canvas()) mouseAt(e);
  }
  function onMouseUp(e) {
    if (!mouseOn) return;
    mouseAt(e);
    if (!(e.buttons & 7)) {
      mouseOn = false;
      g.pico8_mouse[2] = 0;
    }
  }

  function listen() {
    if (typeof document === 'undefined') return;
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('contextmenu', (e) => {
      if (e.target === canvas() && e.preventDefault) e.preventDefault();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        releaseAll();
        callHooks('hidden', 'visibilitychange');
      } else back();
    });
    watchCanvas();
    if (g.addEventListener) {
      g.addEventListener('mousemove', onMouseMove);
      g.addEventListener('mouseup', onMouseUp);
      g.addEventListener('pagehide', () => callHooks('hidden', 'pagehide'));
      g.addEventListener('blur', () => {
        state.has_focus = 0;
        releaseAll();
        if (mouseOn) {
          mouseOn = false;
          g.pico8_mouse[2] = 0;
        }
      });
      g.addEventListener('focus', () => (state.has_focus = 1));
    }
  }

  // Back from hidden or offscreen: the time away is dropped, not caught up.
  // When animation frames went on (a same-origin page scrolled back), there
  // is nothing to drop.
  function back() {
    if (!started) return;
    const now = g.performance.now();
    if (now - last < 2 * STEP_MS) return;
    dropAway(now);
  }
  function dropAway(now) {
    dropped += now - last + acc;
    last = now;
    acc = 0;
  }

  // --- suspend and resume ---
  function releaseInput() {
    keyBits = 0;
    padBits = 0;
    if (mouseOn) {
      mouseOn = false;
      g.pico8_mouse[2] = 0;
    }
    pushButtons();
  }
  function suspend() {
    if (suspended) return;
    suspended = true;
    state.side08_suspended = 1;
    loopId++;
    if (rafId && typeof g.cancelAnimationFrame === 'function') g.cancelAnimationFrame(rafId);
    rafId = 0;
    releaseInput();
    if (pageChanged && dirty && cartLoaded && !crashed && moduleReady) {
      dirty = false;
      try {
        draw();
      } catch (e) {
        console.error('side08: draw failed', e);
      }
    }
    if (moduleReady) {
      suspendHooked = true;
      callHooks('suspend');
    }
  }
  function resume() {
    if (!suspended) return;
    suspended = false;
    state.side08_suspended = 0;
    if (suspendHooked) {
      suspendHooked = false;
      callHooks('resume');
    }
    if (!started) return; // start() asks for the first frame
    dropAway(g.performance.now());
    requestFrame();
  }

  // The canvas out of view: 'offscreen'. Where there is no
  // IntersectionObserver (Node, old browsers) nothing is watched.
  let observer = null;
  let watched = null;
  let offscreen = false;
  function watchCanvas() {
    if (typeof g.IntersectionObserver !== 'function') return;
    const c = canvas();
    if (!c || c === watched) return;
    if (!observer) {
      observer = new g.IntersectionObserver((entries) => {
        const mine = entries.filter((x) => x.target === watched);
        const e = mine[mine.length - 1];
        if (!e) return;
        if (!e.isIntersecting && !offscreen) {
          offscreen = true;
          callHooks('hidden', 'offscreen');
        } else if (e.isIntersecting && offscreen) {
          offscreen = false;
          back();
        }
      });
    }
    if (watched) observer.unobserve(watched);
    watched = c;
    offscreen = false;
    try {
      observer.observe(c);
    } catch (e) {
      watched = null; // not an Element: not watched
    }
  }

  // --- start ---
  const domLoaded = () =>
    typeof document === 'undefined' || !document.readyState || document.readyState !== 'loading'
      ? Promise.resolve()
      : new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));

  async function makeModule() {
    const factory = Module.side08Factory || g.createSide08;
    if (typeof factory !== 'function') throw new Error('side08: load side08.js before runtime.js');
    const print = (s) => (depth ? printed.push([false, s]) : deliver(false, s));
    const printErr = (s) => (depth ? printed.push([true, s]) : deliver(true, s));
    const made = await factory({ print, printErr });
    // Kept, here and as rt.module, only once side08_init() succeeded: a module
    // whose init failed is never seen (nothing calls into it, a hook doesn't
    // take the runtime for begun).
    if (!made._side08_init()) throw new Error('side08: init failed');
    m = made;
    rt.module = m;
    pushSound();
    pushHost();
    listen();
    return m;
  }

  // cart: a function giving the first cart (it may throw), called once the
  // module is made; n: its number (a newer load() wins over it); failed: told
  // the error and n when that cart was asked for but not loaded (not when
  // overtaken).
  async function start(cart, n, failed) {
    try {
      await moduleReady;
    } catch (e) {
      console.error(e);
      say(errText(e));
      throw e; // no module: nothing can run
    }
    try {
      const src = cart();
      if (src != null && n === latest) {
        // A newer load() gives this one up at once: its fetch is aborted where
        // AbortController exists, and the start goes on without waiting for it.
        const ac = typeof g.AbortController === 'function' ? new g.AbortController() : null;
        const overtaken = new Promise((r) => (overtake = () => (ac && ac.abort(), r(null))));
        let bytes;
        try {
          bytes = await Promise.race([cartBytes(src, ac ? ac.signal : undefined), overtaken]);
        } finally {
          overtake = null;
        }
        if (bytes && n === latest && !loadBytes(bytes)) throw new Error('side08: the first cart is not a cart');
      }
    } catch (e) {
      if (n === latest) {
        console.error(e);
        say(errText(e)); // overtaken by a load(): not said
        if (failed) failed(e, n);
      }
    }
    await domLoaded();
    const results = await Promise.allSettled(callHooks('beforeFirstStep'));
    const late = hooks.beforeFirstStep;
    late.push = function (...fns) {
      console.warn('side08: a beforeFirstStep hook pushed after the first step began is never called');
      return Array.prototype.push.apply(this, fns);
    };
    for (const r of results) {
      if (r.status === 'rejected') {
        console.error('side08: beforeFirstStep hook failed', r.reason);
        say('side08: beforeFirstStep hook failed: ' + errText(r.reason));
      }
    }
    started = true;
    last = g.performance.now();
    acc = 0;
    if (!suspended) requestFrame();
    return rt;
  }

  // Makes the module and starts the loop with the first cart.
  function boot(cart, failed) {
    const n = takeNumber();
    moduleReady = makeModule();
    moduleReady.catch(() => {}); // said by start()
    if (suspended && !suspendHooked) {
      suspendHooked = true; // suspend() came while held: the hooks hear it now
      callHooks('suspend');
    }
    return start(cart, n, failed);
  }

  // Held: the first begin(cart) starts everything; later ones are load()s.
  // The begin hooks first, within the caller's own gesture, before the factory.
  let begun = !held;
  let settleReady = null;
  function begin(cart) {
    if (begun) return load(cart);
    begun = true;
    callHooks('begin');
    let failure = null; // { e, n }: the error, and the first cart's number
    boot(() => cart, (e, n) => (failure = { e, n })).then(settleReady.resolve, settleReady.reject);
    const p = rt.ready.then((r) => {
      // The loop runs (ready resolved), the cart didn't load; a newer cart
      // asked for since wins: this one, overtaken, says nothing more.
      if (failure && failure.n === latest) throw failure.e;
      return r;
    });
    p.catch(() => {}); // as ready: said in system_messages, no unhandled rejection
    return p;
  }

  if (held) {
    rt.ready = new Promise((resolve, reject) => (settleReady = { resolve, reject }));
  } else {
    rt.ready = boot(firstCart);
  }
  // A page that never reads ready (an official export's) gets no "Uncaught (in
  // promise)": the failure is said in system_messages. A page that reads it
  // still sees the rejection. The first begin()'s promise follows it, and
  // rejects too when its cart was not loaded, unless a newer load() was asked
  // for before it settled.
  rt.ready.catch(() => {});
})();
