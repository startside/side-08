#pragma once

// side-08's C API: what a page (through side08.js) or a native driver calls to
// drive the core. Plain C functions, no state of the caller's kept in the core.
// Built for WebAssembly (each one exported) and natively (platform/web/test/native.cpp).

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
// 1 when the cart loaded and started, 0 otherwise.
SIDE08_API int side08_load_cart(const uint8_t* data, int size);

// The seed, as the raw 16.16 bits PICO-8's srand() takes (srand(1) is 0x10000).
// Applied at once, and again after every step that (re)starts a cart.
SIDE08_API void side08_set_seed(uint32_t seed_bits);
// Back to the core's own seeding from the clock.
SIDE08_API void side08_clear_seed(void);

// Player 0's held buttons: 0x1 left, 0x2 right, 0x4 up, 0x8 down, 0x10 O, 0x20 X,
// 0x40 menu. A button newly held since the last step is "down" for the next step.
SIDE08_API void side08_set_buttons(int held);

// One sixtieth of a second. Returns Vm::Step()'s result (1 while a cart runs).
SIDE08_API int side08_step(void);

// Restarts the cart from its kept bytes: queued, done inside the next step,
// the seed applied after it. 0 when no cart was loaded.
SIDE08_API int side08_reset(void);

// Steps since the cart (re)started (0 right after a load).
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
