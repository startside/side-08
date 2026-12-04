// side-08's C API (api.h), modelled on how the libretro port drives the core
// (platform/libretro/libretro.cpp): the caller owns the loop, sets the input,
// steps, and reads the frame, the sound and the saves.

#include <stdlib.h>
#include <string.h>
#include <string>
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
static const int AUDIO_MAX = 8192;

// The core's own carts: where it goes on an error or a shutdown.
static const char DefaultCartName[] = "__FAKE08-DEFAULT.p8";
static const char SettingsCartName[] = "__FAKE08-SETTINGS.p8";

static Host* _host = nullptr;
static PicoRam* _memory = nullptr;
static Audio* _audio = nullptr;
static Vm* _vm = nullptr;

// The running cart's bytes, kept for reset.
static std::vector<uint8_t> _cartBytes;

// False until a cart loads, and after the core failed to load one: then
// stepping would resume a closed cart's Lua.
static bool _haveCart = false;
static bool _savesWait = false;
// Whether the cart's main loop ran in the last step (Vm::Step() returned
// true); true from a (re)start until a step says otherwise.
static bool _loopRunning = false;
// Whether a step ran since the cart (re)started: its code has run.
static bool _codeRan = false;
// The menu bit: newly held since the last side08_set_buttons(), not yet acted on.
static uint8_t _heldButtons = 0;
static bool _menuPress = false;
// side08_cart_fps(), found once a start.
static int _cartFps = 0;
// Input reads by the core during the last step (side08_frame_drawn()).
static int _readsLastStep = 0;

static bool _seedSet = false;
static uint32_t _seedBits = 0;

// side08_start_screen() and side08_error().
static int _startScreen = 0;
static std::string _error;
// The core's error text, caught before loading its start screen clears it.
static std::string _pendingError;

static uint8_t _rgba[W * H * 4];
static uint8_t _indexed[W * H];
static uint8_t _paletteRgba[144 * 4];
static int16_t _audioBuffer[AUDIO_MAX];

static void applySeed() {
    if (_vm && _seedSet) {
        _vm->api_srand(fix32::frombits((int32_t)_seedBits));
    }
}

static bool onCoreScreen() {
    std::string name = _vm->CurrentCartFilename();
    return name == DefaultCartName || name == SettingsCartName;
}

static std::string serializeCartData() {
    return _vm->getSerializedCartData();
}

// Whatever error the core holds now, kept for when its start screen shows.
static void catchCoreError() {
    std::string e = _vm->GetBiosError();
    if (!e.empty()) {
        _pendingError = e;
    }
}

// Loads and starts the cart in _cartBytes, at once, as Vm::vm_load does: load,
// then run (which seeds from the clock and readies the cart's code to run on
// the next step); our seed goes in after. On failure: the "no cart" state.
static bool startKeptCart() {
    _startScreen = 0;
    _error.clear();
    _pendingError.clear();

    // One rule for input on a (re)start, the core's own for a cart change:
    // nothing pending carries over, and the core drops what it reads until O
    // and X are released. Vm::QueueCartChange() sets that (and leaves the pause
    // menu, sound on); the load right after takes the queued change off.
    webhost_drop_pending();
    webhost_drop_until_released();
    _menuPress = false;
    _cartFps = 0;
    _vm->QueueCartChange(_cartBytes.data(), _cartBytes.size());

    // Closing the cart may write its save (the core's own write).
    _haveCart = _vm->LoadCart(_cartBytes.data(), _cartBytes.size(), false);
    webhost_save_forget_current_key();
    _loopRunning = _haveCart;
    _codeRan = false;
    _readsLastStep = 0;
    if (!_haveCart) {
        return false;
    }
    _vm->vm_run();
    catchCoreError(); // a syntax error: the start screen loads in the next step
    applySeed();
    return true;
}

// Whether the cart's code defined a global `name` (looked up in its sandbox,
// nothing run or written). The core answers false until the cart's first step
// has run its code: both callers ask only after one.
static bool cartDefines(const char* name) {
    return _vm->CartDefines(name);
}

// The pause menu, opened or closed by the page (side08_set_paused, the menu
// bit). Closing always closes: a suppressPause poked meanwhile is cleared first.
// Opening is refused while the cart's loop isn't running (nothing would draw the
// menu), and once by a cart's suppressPause, as the core does (togglePauseMenu
// clears it and refuses).
static void closePause() {
    if (_vm->IsPaused()) {
        _memory->drawState.suppressPause = 0;
        _vm->togglePauseMenu();
        webhost_drop_until_released();
    }
}

static void openPause() {
    if (!_vm->IsPaused() && _loopRunning) {
        _vm->togglePauseMenu();
    }
}

// The frame as drawn -> as shown: for an output pixel, the pixel it shows.
static inline void sourcePixel(uint8_t mode, int x, int y, int& sx, int& sy) {
    sx = x;
    sy = y;
    switch (mode) {
        case 1: sx = x / 2; break;
        case 2: sy = y / 2; break;
        case 3: sx = x / 2; sy = y / 2; break;
        case 5: sx = x < 64 ? x : 127 - x; break;
        case 6: sy = y < 64 ? y : 127 - y; break;
        case 7: sx = x < 64 ? x : 127 - x; sy = y < 64 ? y : 127 - y; break;
        case 129: sx = 127 - x; break;
        case 130: sy = 127 - y; break;
        case 131: sx = 127 - x; sy = 127 - y; break;
        case 133: sx = y; sy = 127 - x; break;          // 90 clockwise
        case 134: sx = 127 - x; sy = 127 - y; break;    // 180
        case 135: sx = 127 - y; sy = x; break;          // 270 clockwise
        default: break;
    }
}

extern "C" {

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

int side08_init(void) {
    if (_vm) {
        return 1;
    }
    _host = new Host();
    _memory = new PicoRam();
    _audio = new Audio(_memory);
    _vm = new Vm(_host, _memory, nullptr, nullptr, _audio);
    _vm->SetPauseMenuExits(false);
    _vm->SetPauseMenuOptions(true);

    _host->setUpPaletteColors();
    _host->oneTimeSetup(_audio);

    Color* colors = _host->GetPaletteColors();
    for (int i = 0; i < 144; i++) {
        _paletteRgba[i * 4 + 0] = colors[i].Red;
        _paletteRgba[i * 4 + 1] = colors[i].Green;
        _paletteRgba[i * 4 + 2] = colors[i].Blue;
        _paletteRgba[i * 4 + 3] = 255;
    }

    webhost_attach_cartdata(_memory->cartData);
    _vm->SetCartList(_host->listcarts());
    return 1;
}

uint8_t* side08_alloc(int size) {
    return (uint8_t*)malloc(size > 0 ? size : 1);
}

void side08_free(uint8_t* ptr) {
    free(ptr);
}

// ---------------------------------------------------------------------------
// The cart
// ---------------------------------------------------------------------------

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

int side08_reset(void) {
    if (!_vm || !_haveCart) {
        return 0;
    }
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

// ---------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------

int side08_step(void) {
    if (!_vm || !_haveCart) {
        return 0;
    }
    if (_savesWait) {
        return -1;
    }
    // A new press of the menu bit toggles the pause menu here, between steps,
    // once: the core never sees the bit (read twice in a working step, it would
    // also toggle twice; and a menu opened inside a step lets the cart's _draw
    // run after the menu reset the draw state).
    if (_menuPress) {
        _menuPress = false;
        if (_vm->IsPaused()) {
            closePause();
        } else {
            openPause();
        }
    }

    bool wasOnCoreScreen = onCoreScreen();
    bool wasPaused = _vm->IsPaused();
    int readsBefore = webhost_reads();
    webhost_begin_step(wasPaused);

    bool ret = _vm->Step();
    catchCoreError();
    _readsLastStep = webhost_reads() - readsBefore;
    // The core closed its menu ("continue") or changed cart itself: it drops
    // its reads until O and X are released.
    if ((wasPaused && !_vm->IsPaused()) || _vm->GetFrameCount() == 0) {
        webhost_drop_until_released();
    }
    if (_vm->GetFrameCount() == 0) {
        _cartFps = 0;
    }
    // The loop runs while the core's coroutine lives. On the step where the
    // cart's code ends, the core still says it does (it sees the end at the
    // next step). The code that ends without a loop does so in the cart's first
    // step: one that read no input, of a cart with no _update, _update60 or
    // _draw. (Code that ends later is seen one step late.)
    _loopRunning = ret;
    if (ret && _vm->GetFrameCount() == 1 && _readsLastStep == 0 && !onCoreScreen()) {
        _loopRunning = cartDefines("_update60") || cartDefines("_update") || cartDefines("_draw");
    }
    _codeRan = true;

    // A step in which the core loaded a cart (a cart's own reset or load, an
    // error or a shutdown sending it to the start screen) ends with the frame
    // count at 0, the cart started (seeded from the clock by vm_run) and its code
    // not yet run; the core forgot the cart's cartdata key.
    if (_vm->GetFrameCount() == 0) {
        applySeed();
        webhost_save_forget_current_key();

        bool nowOnCoreScreen = onCoreScreen();
        if (nowOnCoreScreen && !wasOnCoreScreen) {
            // An error leaves its message (kept by the core until the start
            // screen reads it, in its first step) or a failed tick; a shutdown
            // leaves neither.
            if (!_pendingError.empty() || !ret) {
                _startScreen = 1;
                _error = _pendingError.empty() ? "runtime error" : _pendingError;
            }
            else {
                _startScreen = 2;
                _error.clear();
            }
        }
        else if (!nowOnCoreScreen) {
            // The cart restarted: only an error from this start counts.
            _startScreen = 0;
            _error.clear();
            _pendingError = _vm->GetBiosError();
        }
        if (nowOnCoreScreen) {
            _pendingError.clear();
        }
    }

    // A step that failed may have left the cart data as no save should be
    // (a refused cartdata() zeroes it, and the failing tick ends the step
    // before the core changes cart): no check for it, the key is forgotten.
    if (!_vm->GetBiosError().empty()) {
        webhost_save_forget_current_key();
    }
    webhost_save_check(serializeCartData);
    return ret ? 1 : 2;
}

int side08_frame_count(void) {
    return _vm ? _vm->GetFrameCount() : 0;
}

int side08_frame_drawn(void) {
    return _readsLastStep > 0 ? 1 : 0;
}

int side08_cart_fps(void) {
    if (!_vm || !_haveCart || !_codeRan) {
        return 0;
    }
    if (_cartFps == 0) {
        _cartFps = cartDefines("_update60") ? 60 : 30;
    }
    return _cartFps;
}
// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

void side08_set_buttons(int held) {
    uint8_t h = (uint8_t)(held & 0xff);
    if ((h & 0x40) && !(_heldButtons & 0x40)) {
        _menuPress = true;
    }
    _heldButtons = h;
    webhost_set_buttons(h & ~0x40);
}

void side08_set_mouse(int x, int y, int buttons) {
    webhost_set_mouse((int16_t)x, (int16_t)y, (uint8_t)(buttons & 0xff));
}

void side08_set_key(const char* key) {
    if (key) {
        webhost_push_key(key);
    }
}

// ---------------------------------------------------------------------------
// Pause menu
// ---------------------------------------------------------------------------

int side08_is_paused(void) {
    return (_vm && _vm->IsPaused()) ? 1 : 0;
}

int side08_set_paused(int paused) {
    if (!_vm || !_haveCart) {
        return 0;
    }
    // The page's own call wins over a menu-bit press not yet acted on.
    _menuPress = false;
    if (paused) {
        openPause();
    } else {
        closePause();
    }
    return _vm->IsPaused() ? 1 : 0;
}

int side08_toggle_paused(void) {
    if (!_vm || !_haveCart) {
        return 0;
    }
    return side08_set_paused(_vm->IsPaused() ? 0 : 1);
}

// ---------------------------------------------------------------------------
// The pause menu's host items and the player's settings
// ---------------------------------------------------------------------------

void side08_set_host_quit(int handled) {
    if (_vm) {
        _vm->SetHostQuit(handled != 0);
    }
}

void side08_set_host_fullscreen(int handled) {
    if (_vm) {
        _vm->SetHostFullscreen(handled != 0);
    }
}

void side08_set_fullscreen(int on) {
    if (_vm) {
        _vm->SetFullscreen(on != 0);
    }
}

void side08_set_joysticks(int count) {
    if (_vm) {
        _vm->SetJoystickCount(count);
    }
}

void side08_set_sound(int on) {
    if (_vm) {
        _vm->SetSoundOn(on != 0);
    }
}

int side08_sound(void) {
    return (!_vm || _vm->GetSoundOn()) ? 1 : 0;
}

void side08_set_volume(int steps) {
    if (_vm) {
        _vm->SetVolume(steps);
    }
}

int side08_volume(void) {
    return _vm ? _vm->GetVolume() : Vm::PauseMenuVolumeSteps;
}

int side08_menu_events(void) {
    return _vm ? _vm->TakeMenuEvents() : 0;
}

// ---------------------------------------------------------------------------
// The frame
// ---------------------------------------------------------------------------

uint8_t* side08_frame_indexed(void) {
    if (!_vm) {
        return _indexed;
    }
    uint8_t* fb = _vm->GetPicoInteralFb();
    uint8_t* map = _vm->GetScreenPaletteMap();
    // The pause menu is drawn for the screen as it is: no screen mode. Its
    // rectangle is shown with the default palette, the cart's screen around it
    // with the cart's screen palette, as PICO-8 shows them.
    uint8_t mode = _vm->IsPaused() ? 0 : _memory->drawState.drawMode;
    int rect[4];
    bool menu = _vm->GetPauseMenuRect(rect);
    uint8_t* cartMap = _vm->GetPausedScreenPaletteMap();
    for (int y = 0; y < H; y++) {
        for (int x = 0; x < W; x++) {
            int sx, sy;
            sourcePixel(mode, x, y, sx, sy);
            uint8_t* m = map;
            if (menu && (x < rect[0] || x > rect[2] || y < rect[1] || y > rect[3])) {
                m = cartMap;
            }
            _indexed[y * W + x] = m[getPixelNibble(sx, sy, fb)] & 0x8f;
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

// ---------------------------------------------------------------------------
// Sound
// ---------------------------------------------------------------------------

int side08_audio_max(void) {
    return AUDIO_MAX;
}

int16_t* side08_audio_fill(int samples) {
    if (samples > AUDIO_MAX) {
        samples = AUDIO_MAX;
    }
    if (_audio && samples > 0) {
        _audio->FillMonoAudioBuffer(_audioBuffer, 0, (size_t)samples);
    }
    return _audioBuffer;
}

// ---------------------------------------------------------------------------
// Pins
// ---------------------------------------------------------------------------

uint8_t* side08_gpio(void) {
    return _memory ? _memory->hwState.gpioPins : nullptr;
}

uint8_t* side08_ram(void) {
    return _memory ? _memory->data : nullptr;
}

// ---------------------------------------------------------------------------
// Saves
// ---------------------------------------------------------------------------

void side08_save_put(const char* key, const char* text) {
    if (key && text) {
        webhost_save_put(key, text);
    }
}

void side08_saves_wait(void) {
    _savesWait = true;
}

void side08_saves_ready(void) {
    _savesWait = false;
}

int side08_save_count(void) {
    return webhost_save_count();
}

const char* side08_save_key(int i) {
    return webhost_save_key(i).c_str();
}

const char* side08_save_text(int i) {
    return webhost_save_text(i).c_str();
}

void side08_save_clear(void) {
    webhost_save_clear();
}

int side08_save_flush(void) {
    if (_vm) {
        webhost_save_check(serializeCartData);
    }
    return webhost_save_count();
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

int side08_start_screen(void) {
    return _startScreen;
}

const char* side08_error(void) {
    return _error.c_str();
}

} // extern "C"
