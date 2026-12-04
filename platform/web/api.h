#pragma once

// side-08's C API: everything a page (through side08.js) or a tool needs to run
// a PICO-8 cart on the core. Frozen for phases 2-4: runtime.js, audio.js,
// saves.js and the tools are written against it; a change goes through the lead.
//
// Built for WebAssembly (every function exported by EMSCRIPTEN_KEEPALIVE) and
// natively (platform/web/test/native.cpp). The core is single-threaded and keeps
// one cart: call from one thread, the page's main thread.
//
// From JavaScript:
//   - Functions are Module._side08_*. Module.HEAPU8, UTF8ToString, stringToUTF8,
//     lengthBytesUTF8, ccall and cwrap are exported.
//   - Memory can grow during any call (a cart's Lua allocates), which replaces
//     the module's buffer. Read Module.HEAPU8 again after every call to build a
//     view on a returned pointer; never keep a view across calls. Pointers
//     themselves (offsets) stay valid as each function says.
//   - Strings in and out are UTF-8, NUL-terminated.
//   - The core writes text to stdout (Module.print): a cart's printh(), and the
//     message of a cart's error (see side08_error()). Module.print is called
//     from inside side08_step() (or side08_load_cart(), side08_reset()): a print
//     handler must not call any side08_* function; queue the text instead.
//
// The loop is the page's: 60 steps a second for every cart, by the clock (a 30
// fps cart works on every other step). Before each step: set the input. After
// each step: draw the frame, give the sound what it needs, drain saves.

#include <stdint.h>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define SIDE08_API EMSCRIPTEN_KEEPALIVE
#else
#define SIDE08_API
#endif

#ifdef __cplusplus
extern "C" {
#endif

// ===========================================================================
// Start
// ===========================================================================

// Makes the host, the memory, the sound and the VM; hides the pause menu's
// "exit to menu" and "exit to settings" (a page has no use for fake-08's own
// screens). Called once, before anything else; again is a no-op. 1 on success.
SIDE08_API int side08_init(void);

// Memory for the caller to put bytes or strings in (wasm: the module's heap).
// The API copies what it is given: free after the call.
SIDE08_API uint8_t* side08_alloc(int size);
SIDE08_API void side08_free(uint8_t* ptr);

// ===========================================================================
// The cart
// ===========================================================================

// Loads a cart from its file's bytes and starts it: .p8 text, .p8.png, or the
// 32,768-byte ROM itself (an export's _cartdat). The bytes are copied and kept
// for side08_reset(). Leaves the pause menu and fake-08's start screen. Frame
// count 0 after it; the cart's code, _init included, runs in the next step.
// Input, the same on every load and reset (and as on the core's own reset): the
// presses, clicks and keys still pending are dropped, and the core ignores the
// buttons (all of them) until O and X are both released.
//
// 1 when the cart loaded and started. 0 when the bytes are not a cart (they are
// parsed before anything is closed): nothing changes, the cart already running
// keeps running and side08_reset() still restarts it. Should the core still fail
// once the running cart is closed, the result is the "no cart" state:
// side08_step() and side08_reset() do nothing and return 0 until a cart loads.
SIDE08_API int side08_load_cart(const uint8_t* data, int size);

// Restarts the cart from its kept bytes, at once (no step of the old cart
// first), the seed applied after it; frame count 0 after it, so N steps later it
// is N. Leaves the pause menu and fake-08's start screen. Input as on a load
// (above). 1 on success; 0 when no cart is loaded. (A cart's own extcmd("reset") and the pause menu's "reset
// cart" restart it too, from the same bytes, inside a step.)
SIDE08_API int side08_reset(void);

// The seed, as the raw 16.16 bits PICO-8's srand() takes (srand(1) is 0x10000).
// The core seeds from the clock; with a seed set, runs are reproducible. Applied
// at once; after side08_load_cart() and side08_reset(); and after every
// side08_step() that ends with the frame count at 0. That is any step in which
// the core loaded a cart itself: a cart's own reset or load, and a cart error or
// shutdown that sends the core to its start screen (which then gets our seed
// too). Always before the new cart's code runs.
SIDE08_API void side08_set_seed(uint32_t seed_bits);
// Back to the core's own seeding from the clock, from the next (re)start.
SIDE08_API void side08_clear_seed(void);

// ===========================================================================
// The loop
// ===========================================================================

// One sixtieth of a second: Vm::Step(), then the save check (see Saves).
// Returns:
//    1  stepped;
//    2  stepped, and the core reports the cart's main loop is not running: its
//       code ended without _update/_draw (the last frame stays; the core sees
//       it, and 2 comes, from the step after the one the code ran in), or it
//       failed in this step (see side08_start_screen());
//    0  not stepped: no cart loaded;
//   -1  not stepped: waiting for saves (side08_saves_wait()).
SIDE08_API int side08_step(void);

// Steps since the cart (re)started: 0 right after a load or reset. A cart's
// time() is this over 60, as of the step it is read in: 1 in the 60th step.
// Both count the steps spent in the pause menu too (PICO-8 may not: phase 5).
SIDE08_API int side08_frame_count(void);

// 1 when the last step ran a frame of the cart (its _update/_update60 and _draw,
// or up to a cart's own flip()) or drew the pause menu: the screen may have
// changed. 0 for a 30 fps cart's empty step, a cart whose code has ended, no
// step yet since a load or reset. A page may present a frame only then; the
// frame functions give the screen as it is either way. (Measured as: the step
// read the input, which the cart's loop and the menu do once a frame.)
SIDE08_API int side08_frame_drawn(void);

// The cart's rate: 60 when it defines _update60, 30 otherwise (a cart with
// _update, or only _draw); 0 before the cart's code has run (before the first
// step after a load or reset). Found once a start, cheap to call every frame. Either way the page steps 60 times a second.
SIDE08_API int side08_cart_fps(void);

// ===========================================================================
// Input (player 0; players 1-7 need a core change)
// ===========================================================================

// The buttons held now, as pico8_buttons[0]: 0x1 left, 0x2 right, 0x4 up,
// 0x8 down, 0x10 O, 0x20 X, 0x40 menu. Call whenever they change (or before
// every step). The rule for 0x1-0x20: a bit newly held (not held at the
// previous call) is pending until the core's next read of the input
// (Host::scanInput(), made by the cart's loop, not by every step), which gives
// it as pressed (btnp) and held (btn), once; later reads give only what is
// still held. So:
//   - a press landing on a 30 fps cart's empty step is read on the next working
//     step;
//   - a press and release between two steps is still read once, by btn() too.
// The core repeats btnp() for a held button by time, as PICO-8 does: after 15
// frames, then every 4, at 30 fps (twice that at 60; 0x5f5c, 0x5f5d change it).
// After the pause menu closes, a load or reset, or a cart change the core makes
// itself (a cart's reset, the menu's "reset cart"), it ignores the buttons
// until O and X are released.
//
// The menu bit (0x40) never reaches the core (a cart's btn(6)/btnp(6) are
// false, as they already were in fake-08). A new press of it (newly held at a
// call) toggles the pause menu at the start of the next side08_step(), once,
// as side08_toggle_paused() does: holding it does nothing more, and the step
// that opens the menu draws the menu, not the cart.
SIDE08_API void side08_set_buttons(int held);

// The mouse, as pico8_mouse: x, y in screen pixels (0-127), buttons 0x1 left,
// 0x2 right, 0x4 middle. A button pressed and released before the next read is
// given once, as the buttons are. The core passes the mouse to a cart only in
// devkit mode (poke(0x5f2d, 1)), as PICO-8: stat(32), stat(33), stat(34).
SIDE08_API void side08_set_mouse(int x, int y, int buttons);

// A key typed, for a devkit-mode cart's stat(30)/stat(31): one character as
// the cart would see it, UTF-8; Enter is "\r", Backspace "\b", Tab "\t".
// Queued (32 at most; more are dropped); a step gives the cart one, the next in
// the queue, at its first read of the input (before _update/_update60): a
// cart's stat(30) sees one key a frame, a 30 fps cart one every other step.
// Keys wait while the pause menu is open, and through the reads the core drops
// after it closes (or a cart starts) until O and X are released: typed in the
// menu, a key reaches the cart once it runs again.
SIDE08_API void side08_set_key(const char* key);

// ===========================================================================
// Pause menu
// ===========================================================================

// 1 while the pause menu is open (the cart's code doesn't run then; the menu
// draws over the cart, and the sound is silent).
SIDE08_API int side08_is_paused(void);

// Opens (1) or closes (0) the pause menu, as pico8SetPaused(p), at once (between
// steps); returns the state after (1 open, 0 closed).
//   - Closing always closes (a suppressPause the cart poked is cleared first).
//   - Opening is refused once by a cart that poked 0x5f30 (suppressPause), which
//     it clears, as the core does; so set_paused(1) twice forces the pause.
//   - Opening is refused while the cart's loop isn't running (its code ended
//     without _update/_draw: nothing would draw the menu); see side08_step().
//   - Nothing happens when the state is already the one asked.
//   - A menu-bit press not yet acted on (see side08_set_buttons()) is dropped:
//     the call says what the menu is when the next step starts.
// 0 with no cart.
SIDE08_API int side08_set_paused(int paused);

// As pico8TogglePaused(): side08_set_paused(!side08_is_paused()), with its rules
// (closing always works; opening can be refused); returns the state after.
SIDE08_API int side08_toggle_paused(void);

// ===========================================================================
// The pause menu's host items, and the player's settings
// ===========================================================================
//
// The pause menu is PICO-8's: CONTINUE, the cart's items (menuitem()),
// OPTIONS, RESET CART, then QUIT when the host handles it. OPTIONS is SOUND,
// VOLUME, FULLSCREEN when the host handles it, CONTROLS (the keys, and
// "<n> JOYSTICKS DETECTED") and BACK. The pause button (the menu bit) closes the
// menu from any page; it opens on CONTINUE.
//
// The host's switches, at any time (read by the menu every frame); all off
// after side08_init():
//   side08_set_host_quit(1)        QUIT shown, last in the menu.
//   side08_set_host_fullscreen(1)  FULLSCREEN shown in OPTIONS, after VOLUME.
//   side08_set_fullscreen(on)      what FULLSCREEN shows: ON (1) or OFF (0), the
//                                  host's own state.
//   side08_set_joysticks(n)        the n of CONTROLS' "<n> JOYSTICKS DETECTED".
SIDE08_API void side08_set_host_quit(int handled);
SIDE08_API void side08_set_host_fullscreen(int handled);
SIDE08_API void side08_set_fullscreen(int on);
SIDE08_API void side08_set_joysticks(int count);

// The player's sound settings: one state, the menu's and the host's. SOUND on
// (1) or off (0); VOLUME in steps, 0 to 8 (8 after side08_init(); a value
// outside is clamped). The core keeps them across carts and only shows them:
// the host applies them (a page's gain: off 0, on volume / 8). The menu
// changes them (O or X on SOUND, left and right on VOLUME), which is an event
// (side08_menu_events()); a host's own set is none.
SIDE08_API void side08_set_sound(int on);
SIDE08_API int side08_sound(void);
SIDE08_API void side08_set_volume(int steps);
SIDE08_API int side08_volume(void);

// What the menu did since the last call, then cleared: bits
//   1  QUIT chosen (O or X on it). The core does nothing else: the menu stays
//      open, the cart paused; the host does what QUIT means to it.
//   2  FULLSCREEN chosen. The core does nothing else: the host goes in or out
//      of full screen and says so with side08_set_fullscreen().
//   4  SOUND or VOLUME changed: read side08_sound() and side08_volume().
// Read after every step (the menu runs inside a step).
#define SIDE08_MENU_QUIT 1
#define SIDE08_MENU_FULLSCREEN 2
#define SIDE08_MENU_SOUND 4
SIDE08_API int side08_menu_events(void);

// ===========================================================================
// The frame
// ===========================================================================

// The 128x128 frame as shown, row by row, with the screen mode (0x5f2c)
// applied as PICO-8 shows it:
//   1, 2, 3        stretch the left half / the top half / the top-left quarter;
//   5, 6, 7        mirror the left half onto the right / the top half onto the
//                  bottom / both;
//   129, 130, 131  flip horizontally / vertically / both;
//   133, 134, 135  rotate 90, 180, 270 degrees clockwise;
//   anything else  as drawn.
// While the pause menu is open, no screen mode: the menu is drawn for the
// screen as it is. As PICO-8 shows it, the menu's rectangle (the cart's screen
// darkened under it, one pixel round its frame) is in the default colours, and
// the cart's screen around it in the cart's screen palette.
// RGBA (65,536 bytes, alpha 255), or one byte a pixel with the screen colour
// (0-15, 128-143) to look up in side08_palette_rgba() (144 RGBA entries; 16-127
// unused). The pointers stay valid; the contents change at the next call.
SIDE08_API uint8_t* side08_frame_rgba(void);
SIDE08_API uint8_t* side08_frame_indexed(void);
SIDE08_API uint8_t* side08_palette_rgba(void);

// FNV-1a (32 bits) of side08_frame_rgba()'s 65,536 bytes.
SIDE08_API uint32_t side08_frame_hash(void);

// ===========================================================================
// Sound
// ===========================================================================

// The most samples side08_audio_fill() gives in one call: 8192.
SIDE08_API int side08_audio_max(void);

// Mixes the next `samples` samples (1 to side08_audio_max(); more is cut to the
// max, 0 or less gives none) and returns a pointer to them: mono, signed 16-bit,
// 22050 Hz. Valid until the next side08_* call: copy them out (slice() from a
// fresh HEAPU8/HEAP16 view) before posting them to a worklet. Silence while the
// pause menu is open.
//
// The pull rule: music and sound effects move forward only by the samples
// pulled, never by steps. What a cart sees of the sound (stat(46) to stat(57):
// the sfx and notes playing, the music pattern and its position, whether music
// plays; a music() fade ending) depends on how many samples were pulled before
// each step, and so can the frame.
//
// So the page always pulls, by the audio clock when there is one, by the wall
// clock when there isn't:
//   - with an audio output, what keeps about 100 ms queued, after each step
//     (phase 3);
//   - before there is one (no gesture yet, no AudioContext, the worklet not
//     ready, or it stalls) 22050 samples a second of elapsed time, after each
//     step, thrown away; so the music and stat(46-57) never freeze;
//   - muting is a gain at the output, never "stop pulling".
// A page's frames therefore follow its own clock: for a cart that reads the
// sound's state, they won't match the hashes of the canonical schedule below.
//
// The canonical schedule, for reproducible runs (the tools, the proofs): after
// every side08_step() that stepped (returned 1 or 2) and left
// side08_frame_count() even, pull 735 samples in one call (22050 a second, as
// the libretro port). Native and wasm give the same samples then. Runs that
// pull nothing are reproducible too, but their music never moves.
SIDE08_API int16_t* side08_audio_fill(int samples);

// ===========================================================================
// Pins
// ===========================================================================

// The cart's 128 GPIO pins (0x5f80-0x5fff), as pico8_gpio: read and write the
// 128 bytes between steps. The pointer stays valid; the core clears the bytes
// when a cart starts.
SIDE08_API uint8_t* side08_gpio(void);

// The cart's whole memory, 0x0000-0xffff (65,536 bytes), as peek/poke see it;
// same rules as side08_gpio(). For a page: 0x5f2d is the devkit flags the cart
// set, bit 0 (0x1) mouse and keyboard on, bit 2 (0x4) pointer lock asked
// (pico8_state.request_pointer_lock).
SIDE08_API uint8_t* side08_ram(void);

// ===========================================================================
// Saves (cartdata)
// ===========================================================================
//
// A save is the core's text for one cartdata key: 64 numbers as 8 hex digits
// each, 8 a line (the layout of fake-08's .p8d.txt files). A cart reads its save
// on the spot, inside cartdata(key), so the page gives every save it has before
// the first step. A cart may use up to four keys.

// Puts the save for `key` in the store the core reads. At any time; what the
// store has for a key is read at the cart's next cartdata(key).
SIDE08_API void side08_save_put(const char* key, const char* text);

// side08_saves_wait(): from now, side08_step() does nothing and returns -1
// until side08_saves_ready() ("all saves given"). For a page whose saves come
// later (a framed widget asking its page). Without it, steps run at once.
SIDE08_API void side08_saves_wait(void);
SIDE08_API void side08_saves_ready(void);

// The outbox: the saves to write. After every step, when the 256 bytes of the
// current key (0x5e00-0x5eff) differ from what was last read or written for it,
// the core's text for them goes in (dset() only writes memory: no waiting for
// the cart to close), except after a step in which the cart failed: the bytes
// may be half done (a refused cartdata() zeroes them), so that step checks
// nothing and the key is forgotten. The core's own writes go in too (when a cart closes,
// changes its key or another cart loads), unless the bytes are unchanged. One
// entry per key, its latest text; the order is that in which keys were first
// written since the last clear. The page drains it when it likes (rate
// limiting and pagehide are the page's): count, read each, clear.
SIDE08_API int side08_save_count(void);
// Key and text of entry i (0 to count-1); "" outside. Valid until the next call
// to any side08_* function but these two.
SIDE08_API const char* side08_save_key(int i);
SIDE08_API const char* side08_save_text(int i);
SIDE08_API void side08_save_clear(void);

// Runs the save check now (it runs after every step anyway), for bytes changed
// by something other than a step. Returns side08_save_count().
SIDE08_API int side08_save_flush(void);

// ===========================================================================
// State (for pico8_state)
// ===========================================================================
//
// Frame number: side08_frame_count(). Paused: side08_is_paused().

// Whether the core left the cart for fake-08's start screen (drawn as the frame,
// with an empty cart list; side08_reset() brings the cart back):
//   0  no: the cart runs (or no cart is loaded);
//   1  the cart failed: an error in its code (syntax or runtime), a cartdata()
//      key over 64 characters ("cart data id too long") and a fifth cartdata()
//      key ("too many cart data keys (max 4)", with 0x5e00-0x5eff zeroed and no
//      save written for it) included.
//   2  the cart asked to stop: extcmd("shutdown") (pico8_state.shutdown_requested),
//      and only that.
SIDE08_API int side08_start_screen(void);

// With side08_start_screen() == 1, the error's message as the core keeps it,
// what PICO-8 would show: the chunk, line and Lua message, e.g.
//   [string "-- my cart..."]:7: attempt to index local 't' (a nil value)
// (the core also prints it to stdout, Module.print). It stays until the next
// load or reset, though the start screen itself shows it once. "runtime error"
// if the core gave no text. "" otherwise. Valid until the next call.
SIDE08_API const char* side08_error(void);

#ifdef __cplusplus
}
#endif
