// side-08's C API, modelled on how the libretro port drives the core
// (platform/libretro/libretro.cpp): the caller owns the loop, sets the input,
// steps, and reads the frame.

#include <stdlib.h>
#include <string.h>
#include <vector>

#include "../../source/vm.h"
#include "../../source/cart.h"
#include "../../source/PicoRam.h"
#include "../../source/Audio.h"
#include "../../source/host.h"
#include "../../source/hostVmShared.h"
#include "../../source/nibblehelpers.h"

#include "webhost.h"
#include "api.h"

static const int W = 128;
static const int H = 128;

static Host* _host = nullptr;
static PicoRam* _memory = nullptr;
static Audio* _audio = nullptr;
static Vm* _vm = nullptr;

// The running cart's bytes, kept for reset.
static std::vector<uint8_t> _cartBytes;

// False until a cart loads, and after the core failed to load one: then
// stepping would resume a closed cart's Lua.
static bool _cartRunning = false;

static bool _seedSet = false;
static uint32_t _seedBits = 0;

static uint8_t _held = 0;
static uint8_t _prevHeld = 0;

static uint8_t _rgba[W * H * 4];
static uint8_t _indexed[W * H];
static uint8_t _paletteRgba[144 * 4];

static void applySeed() {
    if (_vm && _seedSet) {
        _vm->api_srand(fix32::frombits((int32_t)_seedBits));
    }
}

// Loads and starts the cart in _cartBytes, at once, as Vm::vm_load does: load,
// then run (which seeds from the clock and readies the cart's code to run on
// the next step); our seed goes in after. On failure: the "no cart" state.
static bool startKeptCart() {
    // Leave the pause menu, as Vm::QueueCartChange() does. Toggled twice at most:
    // the first toggle may only clear a cart's suppressPause.
    for (int i = 0; i < 2 && _vm->IsPaused(); i++) {
        _vm->togglePauseMenu();
    }
    _cartRunning = _vm->LoadCart(_cartBytes.data(), _cartBytes.size(), false);
    if (!_cartRunning) {
        return false;
    }
    _vm->vm_run();
    applySeed();
    return true;
}

extern "C" {

int side08_init(void) {
    if (_vm) {
        return 1;
    }
    _host = new Host();
    _memory = new PicoRam();
    _audio = new Audio(_memory);
    _vm = new Vm(_host, _memory, nullptr, nullptr, _audio);

    _host->setUpPaletteColors();
    _host->oneTimeSetup(_audio);

    Color* colors = _host->GetPaletteColors();
    for (int i = 0; i < 144; i++) {
        _paletteRgba[i * 4 + 0] = colors[i].Red;
        _paletteRgba[i * 4 + 1] = colors[i].Green;
        _paletteRgba[i * 4 + 2] = colors[i].Blue;
        _paletteRgba[i * 4 + 3] = 255;
    }

    _vm->SetCartList(_host->listcarts());
    return 1;
}

uint8_t* side08_alloc(int size) {
    return (uint8_t*)malloc(size > 0 ? size : 1);
}

void side08_free(uint8_t* ptr) {
    free(ptr);
}

int side08_load_cart(const uint8_t* data, int size) {
    if (!_vm || !data || size <= 0) {
        return 0;
    }
    // Parse first, close nothing: Vm::LoadCart() closes the running cart before
    // it knows the new one is good, and a failure there would leave the old
    // cart's Lua running with no cart behind it.
    {
        Cart probe(data, (size_t)size);
        if (!probe.LoadError.empty() || probe.LuaString.empty()) {
            return 0;
        }
    }
    _cartBytes.assign(data, data + size);
    return startKeptCart() ? 1 : 0;
}

void side08_set_seed(uint32_t seed_bits) {
    _seedSet = true;
    _seedBits = seed_bits;
    applySeed();
}

void side08_clear_seed(void) {
    _seedSet = false;
}

void side08_set_buttons(int held) {
    _held = (uint8_t)(held & 0xff);
}

int side08_step(void) {
    if (!_vm || !_cartRunning) {
        return 0;
    }
    // As the libretro port: a button held now and not at the last step is "down".
    uint8_t down = _held & ~_prevHeld;
    webhost_set_input(down, _held);

    bool ret = _vm->Step();
    _prevHeld = _held;

    // A step in which the core loaded a cart (a cart's own reset or load, an
    // error sending it to the start screen) ends with the frame count at 0, the
    // cart started (seeded from the clock by vm_run) and its code not yet run.
    if (_vm->GetFrameCount() == 0) {
        applySeed();
    }
    return ret ? 1 : 0;
}

int side08_reset(void) {
    if (!_vm || !_cartRunning) {
        return 0;
    }
    return startKeptCart() ? 1 : 0;
}

int side08_frame_count(void) {
    return _vm ? _vm->GetFrameCount() : 0;
}

uint8_t* side08_frame_indexed(void) {
    if (!_vm) {
        return _indexed;
    }
    uint8_t* fb = _vm->GetPicoInteralFb();
    uint8_t* map = _vm->GetScreenPaletteMap();
    for (int y = 0; y < H; y++) {
        for (int x = 0; x < W; x++) {
            _indexed[y * W + x] = map[getPixelNibble(x, y, fb)] & 0x8f;
        }
    }
    return _indexed;
}

uint8_t* side08_frame_rgba(void) {
    side08_frame_indexed();
    for (int i = 0; i < W * H; i++) {
        memcpy(&_rgba[i * 4], &_paletteRgba[_indexed[i] * 4], 4);
    }
    return _rgba;
}

uint8_t* side08_palette_rgba(void) {
    return _paletteRgba;
}

uint32_t side08_frame_hash(void) {
    side08_frame_rgba();
    uint32_t h = 2166136261u;
    for (int i = 0; i < W * H * 4; i++) {
        h ^= _rgba[i];
        h *= 16777619u;
    }
    return h;
}

} // extern "C"
