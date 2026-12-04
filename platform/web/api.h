#pragma once

// side-08's C API: what a page (through side08.js) or a native driver calls to
// drive the core. Plain C functions, no state of the caller's kept in the core.
// Built for WebAssembly (each one exported by EMSCRIPTEN_KEEPALIVE) and natively
// (platform/web/test/native.cpp).
//
// From JavaScript: memory can grow during any call (a cart's Lua allocates), which
// replaces the module's buffer. Read Module.HEAPU8 again after every call to
// build a view on a returned pointer; never keep a view across calls.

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

// Makes the host, the memory, the sound and the VM. Called once; again is a no-op. 1 on success.
SIDE08_API int side08_init(void);

// Memory for the caller to put a cart's bytes in (wasm: the module's heap).
SIDE08_API uint8_t* side08_alloc(int size);
SIDE08_API void side08_free(uint8_t* ptr);

// Loads a cart from its file's bytes (.p8 text or .p8.png) and starts it. The
// bytes are copied and kept for side08_reset(). The seed, if one was set, is
// applied after the start, before the cart's code runs (on the next step).
// Leaves the pause menu if it was open. Frame count 0 after it.
//
// 1 when the cart loaded and started. 0 when the bytes are not a cart (they are
// parsed before anything is closed): nothing changes, the cart already running
// keeps running and side08_reset() still restarts it. Should the core still fail
// once the running cart is closed, the result is the "no cart" state:
// side08_step() and side08_reset() do nothing and return 0 until a cart loads.
SIDE08_API int side08_load_cart(const uint8_t* data, int size);

// The seed, as the raw 16.16 bits PICO-8's srand() takes (srand(1) is 0x10000).
// Applied at once; after side08_load_cart() and side08_reset(); and after every
// side08_step() that ends with the frame count at 0. That is any step in which
// the core loaded a cart itself: a cart's own reset or load, and a cart error
// that sends the core to its start screen (which then gets our seed too).
SIDE08_API void side08_set_seed(uint32_t seed_bits);
// Back to the core's own seeding from the clock.
SIDE08_API void side08_clear_seed(void);

// Player 0's held buttons: 0x1 left, 0x2 right, 0x4 up, 0x8 down, 0x10 O, 0x20 X,
// 0x40 menu. The rule (the plan's, phase 2): a bit newly held is kept pending
// until the core's next scanInput() and given in KDown there, once; later reads
// don't carry it. So a press that lands on a 30 fps cart's empty step, or a press
// and release between two steps, is not lost, and the menu bit can't toggle the
// pause menu twice within one step.
// TO DO (A2): implemented today as the libretro port does, KDown = held now and
// not at the previous step, given to every read within the step.
SIDE08_API void side08_set_buttons(int held);

// One sixtieth of a second. Returns Vm::Step()'s result (1 while a cart runs);
// 0, doing nothing, when no cart is loaded.
SIDE08_API int side08_step(void);

// Restarts the cart from its kept bytes, at once (no step of the old cart
// first), the seed applied after it; frame count 0 after it, so N steps later it
// is N. Leaves the pause menu if it was open. 0 when no cart is loaded.
SIDE08_API int side08_reset(void);

// Steps since the cart (re)started (0 right after a load or reset).
SIDE08_API int side08_frame_count(void);

// The 128x128 frame, row by row: RGBA (65,536 bytes), or one byte a pixel with
// the screen colour (0-15, 128-143) to look up in side08_palette_rgba() (144 RGBA).
// The pointers stay valid; the contents change at the next call.
SIDE08_API uint8_t* side08_frame_rgba(void);
SIDE08_API uint8_t* side08_frame_indexed(void);
SIDE08_API uint8_t* side08_palette_rgba(void);

// FNV-1a (32 bits) of side08_frame_rgba()'s 65,536 bytes.
SIDE08_API uint32_t side08_frame_hash(void);

#ifdef __cplusplus
}
#endif
