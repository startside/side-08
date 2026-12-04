#include <string>

#include "doctest.h"

#include "../source/vm.h"
#include "stubhost.h"

static std::string cartWithLua(std::string lua) {
    return "pico-8 cartridge // http://www.pico-8.com\n"
           "version 41\n"
           "__lua__\n" + lua;
}

TEST_CASE("A cart's error is kept for the start screen") {
    StubHost* stubHost = new StubHost();
    Vm* vm = new Vm(stubHost);

    std::string cart;
    std::string expected;

    SUBCASE("runtime error") {
        cart = cartWithLua("function _update60()\n nosuchfunction()\nend\n");
        expected = "nosuchfunction";
    }
    SUBCASE("syntax error") {
        cart = cartWithLua("function _update60(\n");
        expected = "expected";
    }

    REQUIRE(vm->LoadCart((const unsigned char*)cart.data(), cart.length(), false));
    vm->vm_run();
    vm->Step();

    //a host asking right after the failing step gets the message
    CHECK(vm->CurrentCartFilename() == "__FAKE08-DEFAULT.p8");
    std::string error = vm->GetBiosError();
    CAPTURE(error);
    CHECK(error.find(expected) != std::string::npos);
    //one location prefix, not two
    CHECK(error.find("[string") == error.rfind("[string"));

    //the start cart reads it as it starts, and it is gone after that:
    //a later start of the start cart doesn't show it again
    vm->Step();
    vm->Step();

    CHECK(vm->CurrentCartFilename() == "__FAKE08-DEFAULT.p8");
    CHECK(vm->GetBiosError() == "");

    delete vm;
    delete stubHost;
}
