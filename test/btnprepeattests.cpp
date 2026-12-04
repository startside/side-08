#include <string>
#include <vector>

#include "doctest.h"

#include "../source/vm.h"
#include "stubhost.h"

//PICO-8's manual: btnp repeats after 15 frames, then every 4 frames (at 30fps -- double
//that at 60fps). 0x5f5c and 0x5f5d set the delays, in frames at 30fps

struct InputPhase {
    uint8_t kdown;
    uint8_t kheld;
    int steps;
    std::string lua; //run in the cart before the phase's steps
};

//how many times btnp(5) is true in the cart's update
static int countBtnp(std::string update, bool draw, std::string init, std::vector<InputPhase> phases) {
    std::string cart =
        "pico-8 cartridge // http://www.pico-8.com\n"
        "version 41\n"
        "__lua__\n"
        "n = 0\n"
        "function _init()\n" + init + "\nend\n"
        "function " + update + "()\n if btnp(5) then n += 1 end\nend\n" +
        (draw ? "function _draw()\nend\n" : "");

    StubHost* stubHost = new StubHost();
    Vm* vm = new Vm(stubHost);

    REQUIRE(vm->LoadCart((const unsigned char*)cart.data(), cart.length(), false));
    vm->vm_run();

    for (auto phase : phases) {
        if (phase.lua.length() > 0) {
            REQUIRE(vm->ExecuteLua(phase.lua, ""));
        }
        stubHost->stubInput(phase.kdown, phase.kheld);
        for (int i = 0; i < phase.steps; i++) {
            vm->Step();
        }
    }
    stubHost->stubInput(0, 0);

    int n = -1;
    for (int i = 0; i <= 200 && n < 0; i++) {
        if (vm->ExecuteLua("function nis() return n == " + std::to_string(i) + " end", "nis")) {
            n = i;
        }
    }

    delete vm;
    delete stubHost;

    return n;
}

//held from the start, never newly pressed: only repeats count
static int countRepeats(std::string update, std::string init, int steps, bool draw = true) {
    return countBtnp(update, draw, init, {{0, P8_KEY_X, steps, ""}});
}

TEST_CASE("btnp repeats by time, at PICO-8's rate") {
    //two seconds: repeats at 15, 19, ... 59 frames at 30fps; 30, 38, ... 118 at 60fps
    SUBCASE("30fps cart with _draw") {
        CHECK(countRepeats("_update", "", 120) == 12);
    }
    SUBCASE("60fps cart with _draw") {
        CHECK(countRepeats("_update60", "", 120) == 12);
    }
    SUBCASE("carts without _draw") {
        CHECK(countRepeats("_update", "", 120, false) == 12);
        CHECK(countRepeats("_update60", "", 120, false) == 12);
    }
    SUBCASE("custom repeat interval") {
        //15, 17, ... 59 frames at 30fps
        CHECK(countRepeats("_update", "poke(0x5f5d, 2)", 120) == 23);
        CHECK(countRepeats("_update60", "poke(0x5f5d, 2)", 120) == 23);
    }
    SUBCASE("custom initial delay") {
        //5, 9, ... 57 frames at 30fps
        CHECK(countRepeats("_update", "poke(0x5f5c, 5)", 120) == 14);
        CHECK(countRepeats("_update60", "poke(0x5f5c, 5)", 120) == 14);
    }
    SUBCASE("255 never repeats") {
        CHECK(countRepeats("_update", "poke(0x5f5c, 255)", 120) == 0);
        CHECK(countRepeats("_update60", "poke(0x5f5c, 255)", 120) == 0);
    }
    SUBCASE("the hold is counted while 255 stops the repeats") {
        //40 60ths held with no repeat; back to the defaults, the repeats due at 46 and 54
        CHECK(countBtnp("_update60", true, "poke(0x5f5c, 255)", {
            {0, P8_KEY_X, 40, ""},
            {0, P8_KEY_X, 20, "poke(0x5f5c, 0)"}}) == 2);
    }
    SUBCASE("initial delay changed during a hold") {
        //20 60ths held, then a delay of 5 frames: repeats at 26, 34, 42, 50, 58
        CHECK(countBtnp("_update60", true, "", {
            {0, P8_KEY_X, 20, ""},
            {0, P8_KEY_X, 40, "poke(0x5f5c, 5)"}}) == 5);
    }
    SUBCASE("a fresh press fires once, on the update's read") {
        //a 30fps cart reads on its second step, twice (before _update and in flip)
        CHECK(countBtnp("_update", true, "", {
            {P8_KEY_X, P8_KEY_X, 2, ""},
            {0, P8_KEY_X, 10, ""}}) == 1);
        CHECK(countBtnp("_update60", true, "", {
            {P8_KEY_X, P8_KEY_X, 1, ""},
            {0, P8_KEY_X, 10, ""}}) == 1);
    }
    SUBCASE("releasing the button resets the count") {
        //29 60ths held, released, 29 again: the first repeat is due at 30
        CHECK(countBtnp("_update60", true, "", {
            {0, P8_KEY_X, 29, ""},
            {0, 0, 1, ""},
            {0, P8_KEY_X, 29, ""}}) == 0);
        CHECK(countBtnp("_update", true, "", {
            {0, P8_KEY_X, 28, ""},
            {0, 0, 2, ""},
            {0, P8_KEY_X, 28, ""}}) == 0);
    }
}
