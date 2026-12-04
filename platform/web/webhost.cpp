// side-08's Host: no window, no files, no clock of its own. The page owns the loop
// and drives the core through api.cpp. Started from test/stubhost.cpp.

#include <stdio.h>
#include <string.h>
#include <stdarg.h>
#include <map>
#include <deque>
#include <vector>
#include <stdlib.h>

#include "../../source/host.h"
#include "../../source/hostVmShared.h"
#include "../../source/logger.h"
#include "webhost.h"

// ---------------------------------------------------------------------------
// Input. The rule (api.h): a bit newly held is pending until the core's next
// scanInput(), which gives it in KDown (and KHeld) once.
// ---------------------------------------------------------------------------

static uint8_t inHeld = 0;
static uint8_t inPending = 0;
static int16_t inMouseX = 0;
static int16_t inMouseY = 0;
static uint8_t inMouseBtn = 0;
static uint8_t inMousePending = 0;
static std::deque<std::string> inKeys;
static const size_t KEY_QUEUE_MAX = 32;
static int inReads = 0;
static bool inFirstRead = true;
static bool inKeysHeld = false;
static bool inDropping = false;

void webhost_set_buttons(uint8_t held) {
    inPending |= held & ~inHeld;
    inHeld = held;
}

void webhost_set_mouse(int16_t x, int16_t y, uint8_t buttons) {
    inMouseX = x;
    inMouseY = y;
    inMousePending |= buttons & ~inMouseBtn;
    inMouseBtn = buttons;
}

void webhost_push_key(const std::string& key) {
    if (key.length() > 0 && inKeys.size() < KEY_QUEUE_MAX) {
        inKeys.push_back(key);
    }
}

void webhost_drop_pending() {
    inPending = 0;
    inMousePending = 0;
    inKeys.clear();
}

int webhost_reads() {
    return inReads;
}

void webhost_begin_step(bool paused) {
    inFirstRead = true;
    inKeysHeld = paused;
}

void webhost_drop_until_released() {
    inDropping = true;
}

// ---------------------------------------------------------------------------
// Saves
// ---------------------------------------------------------------------------

static uint8_t* cartdataMem = nullptr;
static std::map<std::string, std::string> saveStore;
// Per key: the 256 bytes as last read (cartdata()) or written.
static std::map<std::string, std::vector<uint8_t>> saveSeen;
static std::string saveCurrentKey;
static std::vector<std::string> outboxKeys;
static std::map<std::string, std::string> outboxText;

void webhost_attach_cartdata(uint8_t* cartdata) {
    cartdataMem = cartdata;
}

void webhost_save_put(const std::string& key, const std::string& text) {
    saveStore[key] = text;
}

const std::string& webhost_save_current_key() {
    return saveCurrentKey;
}

void webhost_save_forget_current_key() {
    saveCurrentKey = "";
}

// The 256 bytes Vm::deserializeCartDataToMemory() leaves from `text`, over `base`
// (what memory holds before: zeros for a new key). Same parsing as the core.
static std::vector<uint8_t> parseCartData(const std::string& text, std::vector<uint8_t> base) {
    std::string hex;
    for (char c : text) {
        if (c != '\n' && c != '\r') {
            hex += c;
        }
    }
    std::vector<uint8_t> bytes;
    for (size_t i = 0; i < hex.length(); i += 2) {
        bytes.push_back((uint8_t)strtol(hex.substr(i, 2).c_str(), NULL, 16));
    }
    for (size_t i = 0; i < 64; i++) {
        size_t start = i * 4;
        size_t end = start + 3;
        if (end < bytes.size()) {
            base[start + 0] = bytes[end];
            base[start + 1] = bytes[end - 1];
            base[start + 2] = bytes[end - 2];
            base[start + 3] = bytes[end - 3];
        }
    }
    return base;
}

static void outboxWrite(const std::string& key, const std::string& text) {
    saveStore[key] = text;
    if (outboxText.find(key) == outboxText.end()) {
        outboxKeys.push_back(key);
    }
    outboxText[key] = text;
}

void webhost_save_check(std::string (*serialize)()) {
    if (saveCurrentKey.empty() || !cartdataMem) {
        return;
    }
    std::vector<uint8_t>& seen = saveSeen[saveCurrentKey];
    if (seen.size() == 256 && memcmp(seen.data(), cartdataMem, 256) == 0) {
        return;
    }
    seen.assign(cartdataMem, cartdataMem + 256);
    outboxWrite(saveCurrentKey, serialize());
}

int webhost_save_count() {
    return (int)outboxKeys.size();
}

static const std::string emptyString;

const std::string& webhost_save_key(int i) {
    return (i >= 0 && i < (int)outboxKeys.size()) ? outboxKeys[i] : emptyString;
}

const std::string& webhost_save_text(int i) {
    return (i >= 0 && i < (int)outboxKeys.size()) ? outboxText[outboxKeys[i]] : emptyString;
}

void webhost_save_clear() {
    outboxKeys.clear();
    outboxText.clear();
}

// ---------------------------------------------------------------------------
// The logger: nothing written, as test/nooplogger.cpp (the core's logger.cpp
// writes a file).
// ---------------------------------------------------------------------------

void Logger_Initialize() {}
void Logger_LogOutput(const char * func, size_t line, const char * format, ...) {}
void Logger_Write(const char * format, ...) {}
void Logger_WriteUnformatted(const char * message) {}
void Logger_Exit() {}

// ---------------------------------------------------------------------------
// Host
// ---------------------------------------------------------------------------

Host::Host(int windowWidth, int windowHeight) { }

void Host::oneTimeSetup(Audio* audio) {}
void Host::oneTimeCleanup() {}
void Host::setTargetFps(int targetFps) {}
void Host::changeStretch() {}
void Host::forceStretch(StretchOption newStretch) {}

InputState_t Host::scanInput() {
    // A pending bit is in KHeld too for this read, so a press and release between
    // two reads shows in btn() as well as btnp().
    // A key only at a step's first read: the one the cart's code sees (in a
    // working step the loop reads again in flip(), and the next step's first
    // read replaces that before the cart looks).
    // Not in the pause menu's reads, nor in a read the core drops (it mirrors
    // Vm::update_buttons: after the menu closes or a cart starts, every read
    // until O and X are both released): the key waits for the cart.
    bool dropped = inDropping;
    if (inDropping && ((inHeld | inPending) & 0x30) == 0) {
        inDropping = false;
    }
    bool key = inFirstRead && !inKeysHeld && !dropped && !inKeys.empty();
    inFirstRead = false;
    InputState_t state {
        inPending, (uint8_t)(inHeld | inPending),
        inMouseX, inMouseY, (uint8_t)(inMouseBtn | inMousePending),
        key, key ? inKeys.front() : std::string("")
    };
    if (key) {
        inKeys.pop_front();
    }
    inPending = 0;
    inMousePending = 0;
    inReads++;
    return state;
}

bool Host::shouldQuit() { return false; }
void Host::waitForTargetFps() {}
void Host::drawFrame(uint8_t* picoFb, uint8_t* screenPaletteMap, uint8_t screenMode) {}

bool Host::shouldFillAudioBuff() { return false; }
void* Host::getAudioBufferPointer() { return nullptr; }
size_t Host::getAudioBufferSize() { return 0; }
void Host::playFilledAudioBuffer() {}

bool Host::shouldRunMainLoop() { return !shouldQuit(); }

std::vector<std::string> Host::listcarts() {
    std::vector<std::string> carts;
    return carts;
}

std::string Host::customBiosLua() { return ""; }

std::string Host::getCartDataFile(std::string cartDataKey) { return ""; }

// Called by the core inside the cart's cartdata(key), which uses the answer at
// once: the store must hold the page's saves before the first step.
std::string Host::getCartDataFileContents(std::string cartDataKey) {
    std::vector<uint8_t> base(256, 0);
    // The core clears the 256 bytes only when the key changes.
    if (cartDataKey == saveCurrentKey && cartdataMem) {
        base.assign(cartdataMem, cartdataMem + 256);
    }
    std::string text = saveStore[cartDataKey];
    saveSeen[cartDataKey] = parseCartData(text, base);
    saveCurrentKey = cartDataKey;
    return text;
}

// Called by the core when a cart closes, changes its key or loads another.
// Nothing written when the bytes are those last read or written for the key.
void Host::saveCartData(std::string cartDataKey, std::string contents) {
    std::vector<uint8_t> bytes = parseCartData(contents, std::vector<uint8_t>(256, 0));
    auto seen = saveSeen.find(cartDataKey);
    if (seen != saveSeen.end() && seen->second == bytes) {
        return;
    }
    saveSeen[cartDataKey] = bytes;
    outboxWrite(cartDataKey, contents);
}

void Host::writeBufferToFile(std::string fileName, char* buffer, size_t length) {}

size_t Host::getFileContents(std::string fileName, char* buffer) { return 0; }

// fake-08's default settings (hostCommonFunctions.cpp without a settings.ini):
// the start screen and the pause menu read them for their colours.
int Host::getSetting(std::string sname) {
    if (sname == "stretch") return PixelPerfectStretch;
    if (sname == "resizekey") return YesResize;
    if (sname == "kbmode") return Emoji;
    if (sname == "menustyle") return Classic;
    if (sname == "bgcolor") return Gray;
    if (sname == "p8_bgcolor") return 5;   // Gray
    if (sname == "p8_textcolor") return 7;
    return 0;
}
void Host::setSetting(std::string sname, int sval) {}

std::string Host::getCartDirectory() { return ""; }

void Host::setCartDirectory(std::string cartDirectory) {
    _cartDirectory = cartDirectory;
}

std::vector<std::string> Host::listdirs() {
    std::vector<std::string> dirs;
    return dirs;
}

void Host::setUpPaletteColors() {
    _paletteColors[0] = COLOR_00;
    _paletteColors[1] = COLOR_01;
    _paletteColors[2] = COLOR_02;
    _paletteColors[3] = COLOR_03;
    _paletteColors[4] = COLOR_04;
    _paletteColors[5] = COLOR_05;
    _paletteColors[6] = COLOR_06;
    _paletteColors[7] = COLOR_07;
    _paletteColors[8] = COLOR_08;
    _paletteColors[9] = COLOR_09;
    _paletteColors[10] = COLOR_10;
    _paletteColors[11] = COLOR_11;
    _paletteColors[12] = COLOR_12;
    _paletteColors[13] = COLOR_13;
    _paletteColors[14] = COLOR_14;
    _paletteColors[15] = COLOR_15;

    for (int i = 16; i < 128; i++) {
        _paletteColors[i] = {0, 0, 0, 0};
    }

    _paletteColors[128] = COLOR_128;
    _paletteColors[129] = COLOR_129;
    _paletteColors[130] = COLOR_130;
    _paletteColors[131] = COLOR_131;
    _paletteColors[132] = COLOR_132;
    _paletteColors[133] = COLOR_133;
    _paletteColors[134] = COLOR_134;
    _paletteColors[135] = COLOR_135;
    _paletteColors[136] = COLOR_136;
    _paletteColors[137] = COLOR_137;
    _paletteColors[138] = COLOR_138;
    _paletteColors[139] = COLOR_139;
    _paletteColors[140] = COLOR_140;
    _paletteColors[141] = COLOR_141;
    _paletteColors[142] = COLOR_142;
    _paletteColors[143] = COLOR_143;
}

Color* Host::GetPaletteColors() {
    return _paletteColors;
}
