#include <string>

#include "doctest.h"

#include "../source/vm.h"
#include "stubhost.h"

//the first number of a key's saved data, as the core writes it: 8 hex digits, 16.16
static std::string firstSaved(StubHost* host, std::string key) {
    return host->getCartDataFileContents(key).substr(0, 8);
}

TEST_CASE("A fifth cartdata key is refused") {
    StubHost* stubHost = new StubHost();
    Vm* vm = new Vm(stubHost);

    std::string cart =
        "pico-8 cartridge // http://www.pico-8.com\n"
        "version 41\n"
        "__lua__\n"
        "function _init()\n"
        " for i=1,5 do\n"
        "  cartdata(\"k\"..i)\n"
        "  if (i == 5 and dget(0) != 0) refused_cartdata_read_nonzero()\n"
        "  dset(0,i)\n"
        " end\n"
        "end\n"
        "function _update60()\nend\n";

    REQUIRE(vm->LoadCart((const unsigned char*)cart.data(), cart.length(), false));
    vm->vm_run();
    vm->Step();

    //the start screen, with the reason. Right after the refusal the cart data
    //reads 0, not k4's 4: otherwise the call to an undefined function would
    //make the cart's error the message
    CHECK(vm->CurrentCartFilename() == "__FAKE08-DEFAULT.p8");
    CHECK(vm->GetBiosError() == "too many cart data keys (max 4)");

    //the dset after the refusal lands under no key
    CHECK(firstSaved(stubHost, "k1") == "00010000");
    CHECK(firstSaved(stubHost, "k4") == "00040000");
    CHECK(stubHost->getCartDataFileContents("k5") == "");

    delete vm;
    delete stubHost;
}
