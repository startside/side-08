#include <algorithm>
#include <string>
#include <vector>

#include "doctest.h"

#include "../source/vm.h"
#include "stubhost.h"

static const std::string resetTestCart =
    "pico-8 cartridge // http://www.pico-8.com\n"
    "version 41\n"
    "__lua__\n"
    "frames = 0\n"
    "function _update60()\n"
    " frames += 1\n"
    "end\n";

TEST_CASE("Reset a cart loaded from memory") {
    StubHost* stubHost = new StubHost();
    Vm* vm = new Vm(stubHost);

    //the host may reuse its buffer once the cart is loaded
    std::vector<unsigned char> bytes(resetTestCart.begin(), resetTestCart.end());
    REQUIRE(vm->LoadCart(bytes.data(), bytes.size(), false));
    std::fill(bytes.begin(), bytes.end(), 0);
    vm->vm_run();

    for (int i = 0; i < 10; i++) {
        vm->Step();
    }

    REQUIRE(vm->GetFrameCount() == 10);
    REQUIRE(vm->ExecuteLua("function framesis10() return frames == 10 end", "framesis10"));

    SUBCASE("extcmd reset restarts the same cart") {
        vm->ExecuteLua("extcmd(\"reset\")", "");
        vm->Step();
    }
    SUBCASE("pause menu reset cart restarts the same cart") {
        vm->togglePauseMenu();
        REQUIRE(vm->IsPaused());

        //down to "reset cart", then select it
        stubHost->stubInput(P8_KEY_DOWN, P8_KEY_DOWN);
        vm->Step();
        stubHost->stubInput(P8_KEY_X, P8_KEY_X);
        vm->Step();
        stubHost->stubInput(0, 0);
    }

    CHECK(vm->GetFrameCount() == 0);
    CHECK(vm->CurrentCartFilename() == "");
    CHECK(vm->GetBiosError() == "");
    CHECK_FALSE(vm->IsPaused());

    vm->Step();
    vm->Step();

    CHECK(vm->GetFrameCount() == 2);
    CHECK(vm->ExecuteLua("function framesis2() return frames == 2 end", "framesis2"));

    delete vm;
    delete stubHost;
}
