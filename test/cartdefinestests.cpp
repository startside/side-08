#include <string>

#include "doctest.h"

#include "../source/vm.h"
#include "stubhost.h"

static std::string cartWithLua(std::string lua) {
    return "pico-8 cartridge // http://www.pico-8.com\n"
           "version 41\n"
           "__lua__\n" + lua;
}

TEST_CASE("CartDefines tells what the running cart defines") {
    StubHost* stubHost = new StubHost();
    Vm* vm = new Vm(stubHost);

    SUBCASE("no cart") {
        CHECK_FALSE(vm->CartDefines("_update60"));
        CHECK_FALSE(vm->CartDefines("_update"));
    }
    SUBCASE("60fps cart") {
        std::string cart = cartWithLua("function _update60()\nend\nfunction _draw()\nend\n");
        REQUIRE(vm->LoadCart((const unsigned char*)cart.data(), cart.length(), false));
        vm->vm_run();
        vm->Step();

        CHECK(vm->CartDefines("_update60"));
        CHECK(vm->CartDefines("_draw"));
        CHECK_FALSE(vm->CartDefines("_update"));
        //the api is in the sandbox too
        CHECK(vm->CartDefines("btnp"));

        vm->CloseCart();
        CHECK_FALSE(vm->CartDefines("_update60"));
    }
    SUBCASE("a second cart, before and after its first step") {
        std::string first = cartWithLua("function _update60()\nend\n");
        REQUIRE(vm->LoadCart((const unsigned char*)first.data(), first.length(), false));
        vm->vm_run();
        vm->Step();
        REQUIRE(vm->CartDefines("_update60"));

        std::string second = cartWithLua("function _update()\nend\n");
        REQUIRE(vm->LoadCart((const unsigned char*)second.data(), second.length(), false));
        vm->vm_run();

        CHECK_FALSE(vm->CartDefines("_update60"));
        CHECK_FALSE(vm->CartDefines("_update"));

        vm->Step();

        CHECK_FALSE(vm->CartDefines("_update60"));
        CHECK(vm->CartDefines("_update"));
    }
    SUBCASE("30fps cart") {
        std::string cart = cartWithLua("function _update()\nend\nfunction _draw()\nend\n");
        REQUIRE(vm->LoadCart((const unsigned char*)cart.data(), cart.length(), false));
        vm->vm_run();
        vm->Step();

        CHECK(vm->CartDefines("_update"));
        CHECK_FALSE(vm->CartDefines("_update60"));
    }
    SUBCASE("cart guarding its globals with a metatable") {
        //counts every read of a global it doesn't hold
        std::string cart = cartWithLua(
            "function _update60()\nend\n"
            "misses = {n = 0}\n"
            "local m = misses\n"
            "setmetatable(_ENV, {__index = function(t, k) m.n += 1 end})\n");
        REQUIRE(vm->LoadCart((const unsigned char*)cart.data(), cart.length(), false));
        vm->vm_run();
        vm->Step();
        REQUIRE(vm->GetBiosError() == "");
        REQUIRE(vm->ExecuteLua("before = misses.n", ""));

        CHECK(vm->CartDefines("_update60"));
        CHECK_FALSE(vm->CartDefines("_update"));
        CHECK_FALSE(vm->CartDefines("nosuchname"));

        CHECK(vm->ExecuteLua("function same() return misses.n == before end", "same"));
    }

    delete vm;
    delete stubHost;
}
