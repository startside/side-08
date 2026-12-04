#pragma once

// What api.cpp and our Host (webhost.cpp) share: the input waiting for the
// core's next scanInput(), and the saves (the store the core reads, the outbox
// the page drains). The contracts the page sees are in api.h.

#include <stdint.h>
#include <string>

#include "../../source/host.h"

// --- Input -----------------------------------------------------------------

// Player 0's held buttons, the menu bit taken out (api.cpp handles it). A bit
// newly held is pending until the next read.
void webhost_set_buttons(uint8_t held);
void webhost_set_mouse(int16_t x, int16_t y, uint8_t buttons);
// A key typed: queued (32 at most), one given at the first read of a step, kept
// while the pause menu is open and through the reads the core drops.
void webhost_push_key(const std::string& key);
// Forget the pending presses, clicks and keys (a cart starts).
void webhost_drop_pending();
// How many times the core read the input so far.
int webhost_reads();
// A step begins (its first read may give a key, unless the menu is open).
void webhost_begin_step(bool paused);
// The core now drops its reads until O and X are released (the menu closed, a
// cart started): no key is given in those reads.
void webhost_drop_until_released();

// --- Saves -----------------------------------------------------------------

// Where the cart's 256 bytes of cartdata live (PicoRam 0x5e00).
void webhost_attach_cartdata(uint8_t* cartdata);

// The store the core reads cartdata from.
void webhost_save_put(const std::string& key, const std::string& text);

// The key of the cartdata the cart opened last; "" when none. The core forgets
// its key when a cart loads: api.cpp calls the second one then.
const std::string& webhost_save_current_key();
void webhost_save_forget_current_key();

// When the cart's 256 bytes differ from what was last read or written for the
// current key, writes serialize() (the core's text for them) to the store and
// the outbox. serialize is only called then.
void webhost_save_check(std::string (*serialize)());

// The outbox: one entry per key, its latest text, in the order keys were first
// written since the last clear.
int webhost_save_count();
const std::string& webhost_save_key(int i);
const std::string& webhost_save_text(int i);
void webhost_save_clear();
