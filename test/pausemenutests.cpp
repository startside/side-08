#include <string>
#include <vector>
#include <unistd.h>

#include "doctest.h"

#include "../source/vm.h"
#include "../source/fontdata.h"
#include "stubhost.h"

static void pressInPauseMenu(StubHost* stubHost, Vm* vm, uint8_t button) {
    stubHost->stubInput(button, button);
    vm->Step();
    stubHost->stubInput(0, 0);
    vm->Step();
}

TEST_CASE("Pause menu exit items") {
    StubHost* stubHost = new StubHost();
    PicoRam* memory = new PicoRam();
    memory->Reset();
    Graphics* graphics = new Graphics(get_font_data(), memory);
    Input* input = new Input(memory);
    Audio* audio = new Audio(memory);

    Vm* vm = new Vm(stubHost, memory, graphics, input, audio);

    //the menu is 82 wide, 8 + 10 per item high, centered; its border is white.
    //its top border is at y 51 for 2 items (continue, reset cart), 46 for 3, 41 for 4

    SUBCASE("shown by default") {
        REQUIRE(vm->LoadCart("cliptest.p8", false));
        vm->vm_run();
        vm->Step();

        vm->togglePauseMenu();
        vm->Step();

        CHECK(graphics->pget(60, 41) == 7);
        CHECK(graphics->pget(60, 51) != 7);

        //down from "reset cart" to "exit to settings", and select it
        pressInPauseMenu(stubHost, vm, P8_KEY_DOWN);
        pressInPauseMenu(stubHost, vm, P8_KEY_DOWN);
        pressInPauseMenu(stubHost, vm, P8_KEY_DOWN);
        stubHost->stubInput(P8_KEY_X, P8_KEY_X);
        vm->Step();

        CHECK(vm->CurrentCartFilename() == "__FAKE08-SETTINGS.p8");
    }
    SUBCASE("hidden when the host turns them off") {
        vm->SetPauseMenuExits(false);
        REQUIRE(vm->LoadCart("cliptest.p8", false));
        vm->vm_run();
        vm->Step();

        vm->togglePauseMenu();
        vm->Step();

        CHECK(graphics->pget(60, 51) == 7);
        CHECK(graphics->pget(60, 41) != 7);

        //going down past "reset cart", the last item, keeps the menu open
        pressInPauseMenu(stubHost, vm, P8_KEY_DOWN);
        pressInPauseMenu(stubHost, vm, P8_KEY_DOWN);
        pressInPauseMenu(stubHost, vm, P8_KEY_DOWN);

        CHECK(vm->IsPaused());
        CHECK(vm->CurrentCartFilename() == "carts/cliptest.p8");
        CHECK(vm->GetBiosError() == "");
    }
    SUBCASE("hidden, with a breadcrumb") {
        char cwd[1024];
        REQUIRE(getcwd(cwd, sizeof(cwd)) != nullptr);
        std::string cart = std::string(cwd) + "/carts/cliptest.p8";

        vm->SetPauseMenuExits(false);
        REQUIRE(vm->LoadCart(cart, false));
        vm->vm_run();
        vm->Step();
        REQUIRE(vm->vm_load(cart, "back", ""));
        vm->Step();

        vm->togglePauseMenu();
        vm->Step();

        //continue, reset cart, back
        CHECK(graphics->pget(60, 46) == 7);

        //down to the breadcrumb, the last item, then close the menu
        pressInPauseMenu(stubHost, vm, P8_KEY_DOWN);
        pressInPauseMenu(stubHost, vm, P8_KEY_DOWN);
        pressInPauseMenu(stubHost, vm, P8_KEY_DOWN);
        CHECK(vm->IsPaused());
        vm->togglePauseMenu();

        //a cart loaded starts its menu on "continue"
        REQUIRE(vm->vm_load(cart, "back", ""));
        vm->Step();
        vm->togglePauseMenu();
        vm->Step();
        stubHost->stubInput(P8_KEY_X, P8_KEY_X);
        vm->Step();

        CHECK_FALSE(vm->IsPaused());
        CHECK(vm->GetFrameCount() > 1);
    }

    stubHost->stubInput(0, 0);

    delete vm;
    delete audio;
    delete input;
    delete graphics;
    delete memory;
    delete stubHost;
}
