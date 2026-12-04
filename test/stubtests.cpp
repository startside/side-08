#include <string>

#include "doctest.h"

#include "../source/vm.h"
#include "stubhost.h"

static std::string cartWithInit(std::string init) {
    return "pico-8 cartridge // http://www.pico-8.com\n"
           "version 41\n"
           "__lua__\n"
           "ran = false\n"
           "function _init()\n" + init + "\n ran = true\nend\n"
           "function _update60()\nend\n";
}

static Vm* runCart(StubHost* stubHost, std::string cart) {
    Vm* vm = new Vm(stubHost);
    REQUIRE(vm->LoadCart((const unsigned char*)cart.data(), cart.length(), false));
    vm->vm_run();
    vm->Step();
    return vm;
}

//opens the pause menu, goes down to the cart's first item and selects it
static void selectFirstMenuItem(StubHost* stubHost, Vm* vm) {
    vm->togglePauseMenu();
    stubHost->stubInput(P8_KEY_DOWN, P8_KEY_DOWN);
    vm->Step();
    stubHost->stubInput(0, 0);
    vm->Step();
    stubHost->stubInput(P8_KEY_X, P8_KEY_X);
    vm->Step();
    stubHost->stubInput(0, 0);
}

TEST_CASE("Unimplemented functions and abort") {
    StubHost* stubHost = new StubHost();

    SUBCASE("save, info, folder, resume, reboot and dir do nothing") {
        Vm* vm = runCart(stubHost, cartWithInit(
            " save() save(\"x\") info() folder() resume() reboot()\n"
            " assert(#ls() == 0)\n"
            " for f in all(dir()) do end"));

        CHECK(vm->CurrentCartFilename() == "");
        CHECK(vm->GetBiosError() == "");
        CHECK(vm->ExecuteLua("function didrun() return ran end", "didrun"));

        delete vm;
    }
    SUBCASE("abort stops the cart with its message") {
        Vm* vm = runCart(stubHost, cartWithInit(" abort(\"giving up\")"));

        CHECK(vm->CurrentCartFilename() == "__FAKE08-DEFAULT.p8");
        CHECK(vm->GetBiosError() == "giving up");

        delete vm;
    }
    SUBCASE("abort in a coroutine of the cart's own still stops the cart") {
        Vm* vm = runCart(stubHost, cartWithInit(
            " local c = cocreate(function() abort(\"from a coroutine\") end)\n"
            " coresume(c)"));

        CHECK(vm->CurrentCartFilename() == "__FAKE08-DEFAULT.p8");
        CHECK(vm->GetBiosError() == "from a coroutine");

        delete vm;
    }
    SUBCASE("a cartdata refusal in a coroutine of the cart's own still stops the cart") {
        Vm* vm = runCart(stubHost, cartWithInit(
            " local c = cocreate(function() cartdata(\"Bad Key\") end)\n"
            " coresume(c)"));

        CHECK(vm->CurrentCartFilename() == "__FAKE08-DEFAULT.p8");
        CHECK(vm->GetBiosError() == "cart data id: bad char");

        delete vm;
    }
    SUBCASE("abort in a pause menu item ends the cart at once") {
        Vm* vm = runCart(stubHost,
            "pico-8 cartridge // http://www.pico-8.com\n"
            "version 41\n"
            "__lua__\n"
            "function _init()\n"
            " cartdata(\"zzrev\")\n"
            " menuitem(1, \"quit\", function() aborting = true abort(\"from the menu\") end)\n"
            "end\n"
            "function _update60()\n"
            " if (aborting) dset(1, 99)\n"
            "end\n");

        selectFirstMenuItem(stubHost, vm);

        CHECK(vm->CurrentCartFilename() == "__FAKE08-DEFAULT.p8");
        CHECK(vm->GetBiosError() == "from the menu");

        //the start cart runs: the abort doesn't stop it too
        vm->Step();
        vm->Step();
        CHECK(vm->CurrentCartFilename() == "__FAKE08-DEFAULT.p8");
        CHECK(vm->GetBiosError() == "");

        //the cart ran no frame after the abort: its second number was never set
        std::string saved = stubHost->getCartDataFileContents("zzrev");
        REQUIRE(saved.length() >= 16);
        CHECK(saved.substr(8, 8) == "00000000");

        delete vm;
    }
    SUBCASE("an error in a pause menu item ends the cart at once") {
        Vm* vm = runCart(stubHost, cartWithInit(
            " menuitem(1, \"oops\", function() nosuchfunction() end)"));

        selectFirstMenuItem(stubHost, vm);

        CHECK(vm->CurrentCartFilename() == "__FAKE08-DEFAULT.p8");
        CHECK(vm->GetBiosError().find("Error in main loop: ") == 0);
        CHECK(vm->GetBiosError().find("nosuchfunction") != std::string::npos);

        delete vm;
    }
    SUBCASE("a cartdata key over 64 characters stops the cart with a message") {
        Vm* vm = runCart(stubHost, cartWithInit(
            " cartdata(\"a0123456789012345678901234567890123456789012345678901234567890123456789\")"));

        CHECK(vm->CurrentCartFilename() == "__FAKE08-DEFAULT.p8");
        CHECK(vm->GetBiosError() == "cart data id too long");

        delete vm;
    }
    SUBCASE("a cartdata key with a bad character stops the cart with a message") {
        Vm* vm = runCart(stubHost, cartWithInit(" cartdata(\"Bad Key\")"));

        CHECK(vm->CurrentCartFilename() == "__FAKE08-DEFAULT.p8");
        CHECK(vm->GetBiosError() == "cart data id: bad char");

        delete vm;
    }

    delete stubHost;
}
