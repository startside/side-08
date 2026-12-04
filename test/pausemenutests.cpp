#include <string>
#include <vector>
#include <unistd.h>
#include <string.h>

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

    //the menu is PICO-8's: 80 wide (x 24 to 103), 8 + 8 per item high, centered; its border
    //is white. Its top border is at y 52 for 2 items (continue, reset cart), 48 for 3, 44 for 4

    SUBCASE("shown by default") {
        REQUIRE(vm->LoadCart("cliptest.p8", false));
        vm->vm_run();
        vm->Step();

        vm->togglePauseMenu();
        vm->Step();

        CHECK(graphics->pget(100, 44) == 7);
        CHECK(graphics->pget(100, 52) != 7);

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

        CHECK(graphics->pget(100, 52) == 7);
        CHECK(graphics->pget(100, 44) != 7);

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
        CHECK(graphics->pget(100, 48) == 7);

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

    SUBCASE("a cart's items, with the button mask in the index") {
        vm->SetPauseMenuExits(false);
        REQUIRE(vm->LoadCart("cliptest.p8", false));
        vm->vm_run();
        vm->Step();

        //as Prism Planet's (770 = 0x302: slot 2, left and right ignored) and Moss Moss's (a
        //label alone, from its own callback, keeps the callback), as PICO-8 0.2.7 does
        REQUIRE(vm->ExecuteLua(
            "masked, plain, plainb = 0, 0, nil "
            "menuitem(1, \"plain\", function(b) plain += 1 plainb = b menuitem(1, \"plain \"..plain) end) "
            "menuitem(770, \"masked\", function(b) masked += 1 end)",
            ""));

        vm->togglePauseMenu();
        vm->Step();

        //continue, plain, masked, reset cart: the top border at y 44, the menu at x 24, the
        //labels at x 34 (35 when selected; 4 px a character), one row every 8 from y 50; "plain"
        //ends at x 53 (54); a label change adds " 1", on the plain row (y 58 to 62)
        CHECK(graphics->pget(100, 44) == 7);
        auto litAfterPlain = [&]() {
            int lit = 0;
            for (int y = 58; y <= 62; y++) {
                for (int x = 55; x <= 64; x++) {
                    if (graphics->pget(x, y) == 7) lit++;
                }
            }
            return lit;
        };
        CHECK(litAfterPlain() == 0);

        //left and right run the plain item and keep the menu open, again after its label changed
        pressInPauseMenu(stubHost, vm, P8_KEY_DOWN);
        pressInPauseMenu(stubHost, vm, P8_KEY_RIGHT);
        CHECK(vm->ExecuteLua("function f() return plain == 1 and plainb == 2 end", "f"));
        CHECK(vm->IsPaused());
        //the label is now "plain 1"
        CHECK(litAfterPlain() > 0);
        pressInPauseMenu(stubHost, vm, P8_KEY_LEFT);
        CHECK(vm->ExecuteLua("function f() return plain == 2 and plainb == 1 end", "f"));
        CHECK(vm->IsPaused());

        //left and right don't run the masked item
        pressInPauseMenu(stubHost, vm, P8_KEY_DOWN);
        pressInPauseMenu(stubHost, vm, P8_KEY_RIGHT);
        pressInPauseMenu(stubHost, vm, P8_KEY_LEFT);
        CHECK(vm->ExecuteLua("function f() return masked == 0 end", "f"));
        CHECK(vm->IsPaused());

        //X runs the masked item and closes the menu
        stubHost->stubInput(P8_KEY_X, P8_KEY_X);
        vm->Step();
        CHECK(vm->ExecuteLua("function f() return masked == 1 end", "f"));
        CHECK_FALSE(vm->IsPaused());

        //no label: the item goes
        REQUIRE(vm->ExecuteLua("menuitem(770)", ""));
        stubHost->stubInput(0, 0);
        vm->Step();
        vm->togglePauseMenu();
        vm->Step();
        CHECK(graphics->pget(100, 48) == 7);
        CHECK(graphics->pget(100, 44) != 7);
    }

    stubHost->stubInput(0, 0);

    delete vm;
    delete audio;
    delete input;
    delete graphics;
    delete memory;
    delete stubHost;
}

//PICO-8 0.2.x's pause menu, as its web player draws it (measured on Moss Moss's and Prism
//Planet's itch.io exports): OPTIONS (SOUND, VOLUME, CONTROLS, BACK), the host's QUIT and
//FULLSCREEN, the darkened screen under the menu
TEST_CASE("Pause menu as PICO-8 draws it") {
    StubHost* stubHost = new StubHost();
    PicoRam* memory = new PicoRam();
    memory->Reset();
    Graphics* graphics = new Graphics(get_font_data(), memory);
    Input* input = new Input(memory);
    Audio* audio = new Audio(memory);

    Vm* vm = new Vm(stubHost, memory, graphics, input, audio);
    vm->SetPauseMenuExits(false);
    vm->SetPauseMenuOptions(true);

    //pausemenu.p8: the top half 1, the bottom half 7
    REQUIRE(vm->LoadCart("pausemenu.p8", false));
    vm->vm_run();
    vm->Step();
    vm->Step();

    auto press = [&](uint8_t button) { pressInPauseMenu(stubHost, vm, button); };
    auto open = [&]() {
        vm->togglePauseMenu();
        vm->Step();
    };
    //the leftmost white pixel of an item's row, between x 31 and 60
    auto leftmost = [&](int y) {
        for (int x = 31; x <= 60; x++) {
            for (int r = y; r < y + 5; r++) {
                if (graphics->pget(x, r) == 7) return x;
            }
        }
        return -1;
    };
    auto lit = [&](int x0, int y0, int x1, int y1) {
        int n = 0;
        for (int y = y0; y <= y1; y++) {
            for (int x = x0; x <= x1; x++) {
                if (graphics->pget(x, y) == 7) n++;
            }
        }
        return n;
    };

    SUBCASE("the menu: CONTINUE, OPTIONS, RESET CART; its frame, cursor and backdrop") {
        open();
        //3 items: the frame x 24 to 103, y 48 to 79
        CHECK(graphics->pget(24, 48) == 7);
        CHECK(graphics->pget(103, 48) == 7);
        CHECK(graphics->pget(24, 79) == 7);
        CHECK(graphics->pget(103, 79) == 7);
        CHECK(graphics->pget(100, 44) != 7);
        //the cursor on CONTINUE (y 54): x 28 (5 high), 29 (3), 30 (1)
        CHECK(graphics->pget(28, 54) == 7);
        CHECK(graphics->pget(28, 58) == 7);
        CHECK(graphics->pget(29, 55) == 7);
        CHECK(graphics->pget(29, 54) != 7);
        CHECK(graphics->pget(30, 56) == 7);
        CHECK(graphics->pget(30, 55) != 7);
        //the item selected one pixel right of the others: rows at y 54, 62, 70
        CHECK(leftmost(54) == 35);
        CHECK(leftmost(62) == 34);
        CHECK(leftmost(70) == 34);
        //the backdrop, one pixel round the frame (x 23 to 104, y 47 to 80): 1 goes black, 7
        //goes dark blue; outside it, the cart's screen
        CHECK(graphics->pget(23, 47) == 0);
        CHECK(graphics->pget(100, 50) == 0);
        CHECK(graphics->pget(100, 70) == 1);
        CHECK(graphics->pget(104, 80) == 1);
        CHECK(graphics->pget(22, 47) == 1);
        CHECK(graphics->pget(105, 80) == 7);
        CHECK(graphics->pget(100, 81) == 7);
        //the same every frame, not darkened again
        vm->Step();
        CHECK(graphics->pget(100, 70) == 1);
        CHECK(graphics->pget(100, 50) == 0);

        //down to OPTIONS: the cursor and the shift follow
        press(P8_KEY_DOWN);
        CHECK(graphics->pget(28, 62) == 7);
        CHECK(graphics->pget(28, 54) != 7);
        CHECK(leftmost(54) == 34);
        CHECK(leftmost(62) == 35);

        //closed, the cart gets its own screen back at once
        vm->togglePauseMenu();
        CHECK(graphics->pget(100, 70) == 7);
        CHECK(graphics->pget(24, 48) == 1);
        CHECK(vm->TakeMenuEvents() == 0);

        //opened again: on CONTINUE
        open();
        CHECK(graphics->pget(28, 54) == 7);
        CHECK(graphics->pget(28, 62) != 7);
    }

    SUBCASE("the backdrop darkens the colours the cart's screen palette shows") {
        //7 shown as 1: black under the menu; the cart's screen palette kept for the host
        vm->vm_poke(0x5f80, 1);
        vm->Step();
        vm->Step();
        open();
        CHECK(graphics->pget(100, 70) == 0);
        CHECK(vm->GetPausedScreenPaletteMap()[7] == 1);
        int rect[4];
        REQUIRE(vm->GetPauseMenuRect(rect));
        CHECK(rect[0] == 23);
        CHECK(rect[1] == 47);
        CHECK(rect[2] == 104);
        CHECK(rect[3] == 80);
        vm->togglePauseMenu();
        CHECK_FALSE(vm->GetPauseMenuRect(rect));

        //7 shown as 8: dark blue
        vm->vm_poke(0x5f80, 8);
        vm->Step();
        vm->Step();
        open();
        CHECK(graphics->pget(100, 70) == 1);
        CHECK(vm->GetPausedScreenPaletteMap()[7] == 8);
    }

    SUBCASE("without OPTIONS (fake-08's own hosts), and a cart's item before it") {
        vm->SetPauseMenuOptions(false);
        open();
        //continue, reset cart
        CHECK(graphics->pget(100, 52) == 7);
        vm->togglePauseMenu();

        vm->SetPauseMenuOptions(true);
        vm->vm_poke(0x5f81, 1);
        vm->Step();
        vm->Step();
        open();
        //continue, item, options, reset cart: O on the item runs it and closes the menu
        CHECK(graphics->pget(100, 44) == 7);
        press(P8_KEY_DOWN);
        press(P8_KEY_O);
        CHECK(vm->vm_peek(0x5f82) == 1);
        CHECK_FALSE(vm->IsPaused());
    }

    SUBCASE("a cart loaded from a menu item: the menu closed, nothing of it kept") {
        //noloop.p8 draws once (cls(2)) and never again: what the screen holds stays
        char cwd[1024];
        REQUIRE(getcwd(cwd, sizeof(cwd)) != nullptr);
        std::string other = std::string(cwd) + "/carts/noloop.p8";
        REQUIRE(vm->ExecuteLua("menuitem(1, \"go\", function() load(\"" + other + "\") end)", ""));
        //the screen the menu keeps: all 12
        memset(memory->screenBuffer, 0xcc, sizeof(memory->screenBuffer));
        open();
        press(P8_KEY_DOWN);
        //the step that runs the item: the new cart loaded, its code not run yet
        stubHost->stubInput(P8_KEY_O, P8_KEY_O);
        vm->Step();
        stubHost->stubInput(0, 0);
        CHECK(vm->CurrentCartFilename() == other);
        CHECK_FALSE(vm->IsPaused());
        int rect[4];
        CHECK_FALSE(vm->GetPauseMenuRect(rect));
        //its screen cleared, not the old one's given back, no menu over it
        int kept = 0;
        for (int y = 0; y < 128; y++) for (int x = 0; x < 128; x++) if (graphics->pget(x, y) != 0) kept++;
        CHECK(kept == 0);
        vm->Step();
        CHECK(graphics->pget(0, 0) == 2);
        CHECK(graphics->pget(64, 64) == 2);
        //its own menu gives its own screen back
        uint8_t before[128 * 64];
        memcpy(before, memory->screenBuffer, sizeof(before));
        open();
        vm->togglePauseMenu();
        CHECK(memcmp(before, memory->screenBuffer, sizeof(before)) == 0);
    }

    SUBCASE("RESET CART: the cart starts again with the menu closed, its screen its own") {
        //by its full path, which the reset loads again
        char cwd[1024];
        REQUIRE(getcwd(cwd, sizeof(cwd)) != nullptr);
        std::string cart = std::string(cwd) + "/carts/pausemenu.p8";
        REQUIRE(vm->LoadCart(cart, false));
        vm->vm_run();
        vm->Step();
        vm->Step();
        open();
        press(P8_KEY_DOWN);
        press(P8_KEY_DOWN);
        press(P8_KEY_O);
        CHECK_FALSE(vm->IsPaused());
        int rect[4];
        CHECK_FALSE(vm->GetPauseMenuRect(rect));
        CHECK(vm->GetFrameCount() < 4);
        for (int i = 0; i < 4; i++) vm->Step();
        CHECK(vm->CurrentCartFilename() == cart);
        CHECK(vm->GetBiosError() == "");
        CHECK(graphics->pget(24, 48) == 1);
        CHECK(graphics->pget(100, 70) == 7);
    }

    SUBCASE("a host's restart while the menu is open (side08_reset, after a trap): the menu closed") {
        open();
        int rect[4];
        REQUIRE(vm->GetPauseMenuRect(rect));
        REQUIRE(vm->LoadCart("pausemenu.p8", false));
        vm->vm_run();
        CHECK_FALSE(vm->IsPaused());
        CHECK_FALSE(vm->GetPauseMenuRect(rect));
        vm->Step();
        vm->Step();
        CHECK(graphics->pget(24, 48) == 1);
        CHECK(graphics->pget(100, 70) == 7);
    }

    SUBCASE("an error in a menu item: the core's start screen, the menu closed") {
        REQUIRE(vm->ExecuteLua("menuitem(1, \"bad\", function() error(\"boom\") end)", ""));
        open();
        press(P8_KEY_DOWN);
        press(P8_KEY_O);
        CHECK_FALSE(vm->IsPaused());
        int rect[4];
        CHECK_FALSE(vm->GetPauseMenuRect(rect));
    }

    SUBCASE("QUIT, last, only when the host handles it: an event, nothing else") {
        vm->SetHostQuit(true);
        open();
        //continue, options, reset cart, quit: the frame from y 44, quit's row at y 74
        CHECK(graphics->pget(100, 44) == 7);
        CHECK(graphics->pget(100, 83) == 7);
        CHECK(leftmost(74) == 34);
        press(P8_KEY_DOWN);
        press(P8_KEY_DOWN);
        press(P8_KEY_DOWN);
        press(P8_KEY_DOWN);
        CHECK(graphics->pget(28, 74) == 7);
        CHECK(vm->TakeMenuEvents() == 0);
        press(P8_KEY_X);
        CHECK(vm->TakeMenuEvents() == Vm::MenuEventQuit);
        CHECK(vm->TakeMenuEvents() == 0);
        CHECK(vm->IsPaused());
        CHECK(vm->GetFrameCount() > 2);
        //left and right don't choose it
        press(P8_KEY_LEFT);
        press(P8_KEY_RIGHT);
        CHECK(vm->TakeMenuEvents() == 0);
    }

    SUBCASE("OPTIONS: SOUND and VOLUME, one state with the host's") {
        open();
        press(P8_KEY_DOWN);
        press(P8_KEY_O);
        //sound:on, volume, controls, back: the frame from y 44, SOUND selected (y 50)
        CHECK(graphics->pget(100, 44) == 7);
        CHECK(graphics->pget(28, 50) == 7);
        CHECK(leftmost(50) == 35);
        CHECK(vm->GetSoundOn());
        CHECK(vm->GetVolume() == 8);

        //VOLUME's row (y 58): "volume:" at x 34, then 8 steps 4 apart from x 66, each 3 wide:
        //with the sound on, a block (5 high) per step
        CHECK(lit(66, 58, 68, 62) == 15);
        CHECK(lit(94, 58, 96, 62) == 15);
        CHECK(graphics->pget(65, 60) != 7);
        CHECK(graphics->pget(69, 60) != 7);

        //O on SOUND turns it off: dots (3x3 squares, hollow) in the blocks' place
        press(P8_KEY_O);
        CHECK_FALSE(vm->GetSoundOn());
        CHECK(vm->TakeMenuEvents() == Vm::MenuEventSound);
        CHECK(lit(66, 58, 68, 62) == 8);
        CHECK(graphics->pget(66, 58) != 7);
        CHECK(graphics->pget(67, 60) != 7);
        CHECK(graphics->pget(66, 59) == 7);
        CHECK(graphics->pget(68, 61) == 7);
        //right on SOUND does nothing
        press(P8_KEY_RIGHT);
        CHECK_FALSE(vm->GetSoundOn());
        CHECK(vm->TakeMenuEvents() == 0);

        //VOLUME: left lowers it one step, right raises it, 0 to 8; O does nothing
        press(P8_KEY_DOWN);
        press(P8_KEY_LEFT);
        CHECK(vm->GetVolume() == 7);
        CHECK(vm->TakeMenuEvents() == Vm::MenuEventSound);
        //selected, the row moves right one pixel: the last step (x 95) a dash (y 60)
        CHECK(lit(95, 58, 97, 62) == 3);
        CHECK(graphics->pget(96, 60) == 7);
        press(P8_KEY_O);
        press(P8_KEY_X);
        CHECK(vm->GetVolume() == 7);
        CHECK_FALSE(vm->GetSoundOn());
        CHECK(vm->TakeMenuEvents() == 0);
        press(P8_KEY_RIGHT);
        press(P8_KEY_RIGHT);
        CHECK(vm->GetVolume() == 8);
        for (int i = 0; i < 10; i++) {
            press(P8_KEY_LEFT);
        }
        CHECK(vm->GetVolume() == 0);
        CHECK(lit(67, 58, 69, 62) == 3);

        //the host's own changes show at the next frame, and are no event
        vm->TakeMenuEvents();
        vm->SetSoundOn(true);
        vm->SetVolume(3);
        vm->Step();
        CHECK(lit(67, 58, 69, 62) == 15);
        CHECK(lit(75, 58, 77, 62) == 15);
        CHECK(lit(79, 58, 81, 62) == 3);
        CHECK(vm->TakeMenuEvents() == 0);
        vm->SetVolume(20);
        CHECK(vm->GetVolume() == 8);
        vm->SetVolume(-1);
        CHECK(vm->GetVolume() == 0);

        //the settings are the core's, not the cart's: kept when the cart restarts
        vm->SetVolume(5);
        vm->SetSoundOn(false);
        vm->QueueCartReset();
        vm->Step();
        CHECK(vm->GetVolume() == 5);
        CHECK_FALSE(vm->GetSoundOn());
    }

    SUBCASE("OPTIONS: BACK, and the pause button from OPTIONS") {
        open();
        press(P8_KEY_DOWN);
        press(P8_KEY_O);
        press(P8_KEY_DOWN);
        press(P8_KEY_DOWN);
        press(P8_KEY_DOWN);
        //back (y 74)
        CHECK(graphics->pget(28, 74) == 7);
        press(P8_KEY_X);
        //the menu, on OPTIONS (y 62)
        CHECK(graphics->pget(100, 48) == 7);
        CHECK(graphics->pget(28, 62) == 7);
        CHECK(vm->IsPaused());

        press(P8_KEY_O);
        CHECK(graphics->pget(100, 44) == 7);
        vm->togglePauseMenu();
        CHECK_FALSE(vm->IsPaused());
        open();
        CHECK(graphics->pget(100, 48) == 7);
        CHECK(graphics->pget(28, 54) == 7);
    }

    SUBCASE("OPTIONS: FULLSCREEN, after VOLUME, only when the host handles it") {
        vm->SetHostFullscreen(true);
        open();
        press(P8_KEY_DOWN);
        press(P8_KEY_O);
        //sound, volume, fullscreen, controls, back: the frame from y 40, fullscreen at y 62
        CHECK(graphics->pget(100, 40) == 7);
        CHECK(graphics->pget(100, 87) == 7);
        press(P8_KEY_DOWN);
        press(P8_KEY_DOWN);
        CHECK(graphics->pget(28, 62) == 7);
        //"fullscreen:off", 14 characters from x 35: its last at x 87 to 89
        CHECK(lit(87, 62, 89, 66) > 0);
        press(P8_KEY_O);
        CHECK(vm->TakeMenuEvents() == Vm::MenuEventFullscreen);
        //the label is the host's state: "fullscreen:on", 13 characters
        CHECK(lit(87, 62, 89, 66) > 0);
        vm->SetFullscreen(true);
        vm->Step();
        CHECK(lit(87, 62, 89, 66) == 0);
        CHECK(lit(83, 62, 85, 66) > 0);
        CHECK(vm->TakeMenuEvents() == 0);
        CHECK(vm->IsPaused());
    }

    SUBCASE("OPTIONS: CONTROLS, left only by the pause button") {
        vm->SetJoystickCount(8);
        open();
        press(P8_KEY_DOWN);
        press(P8_KEY_O);
        press(P8_KEY_DOWN);
        press(P8_KEY_DOWN);
        press(P8_KEY_O);
        //the frame x 19 to 108, y 19 to 108, on a backdrop one pixel round it
        CHECK(graphics->pget(19, 19) == 7);
        CHECK(graphics->pget(108, 108) == 7);
        CHECK(graphics->pget(18, 18) == 0);
        CHECK(graphics->pget(109, 109) == 1);
        CHECK(graphics->pget(17, 17) == 1);
        //"button" and "key" in 14, underlined (y 28, x 38 to 68 and 76 to 102)
        CHECK(graphics->pget(38, 22) == 14);
        CHECK(graphics->pget(38, 28) == 14);
        CHECK(graphics->pget(68, 28) == 14);
        CHECK(graphics->pget(69, 28) != 14);
        CHECK(graphics->pget(76, 28) == 14);
        CHECK(graphics->pget(102, 28) == 14);
        //separators in 13, x 23 to 104, at y 55, 82, 94
        CHECK(graphics->pget(23, 55) == 13);
        CHECK(graphics->pget(104, 82) == 13);
        CHECK(graphics->pget(60, 94) == 13);
        //player 1's left key at x 37, y 33: a white face, its arrow in 5, its side in 13, the
        //corners left as they are
        CHECK(graphics->pget(38, 33) == 7);
        CHECK(graphics->pget(37, 34) == 7);
        CHECK(graphics->pget(39, 35) == 5);
        CHECK(graphics->pget(40, 34) == 5);
        CHECK(graphics->pget(39, 34) == 7);
        CHECK(graphics->pget(37, 37) == 13);
        CHECK(graphics->pget(40, 38) == 13);
        CHECK(graphics->pget(37, 33) == 0);
        //O at x 37, y 44: a ring; X at x 45: a cross
        CHECK(graphics->pget(40, 46) == 7);
        CHECK(graphics->pget(39, 46) == 5);
        CHECK(graphics->pget(48, 46) == 5);
        CHECK(graphics->pget(47, 46) == 7);
        //the players' badges in 14, at x 25, y 38 and 65, "p1" and "p2" cut out
        CHECK(graphics->pget(25, 38) == 14);
        CHECK(graphics->pget(26, 39) == 0);
        CHECK(graphics->pget(25, 65) == 14);
        //"pause menu: p", its "/" in 5, "enter"
        CHECK(graphics->pget(26, 86) == 13);
        CHECK(graphics->pget(80, 86) == 5);
        //"8 joysticks detected" at x 24, y 99: the 8's middle bar
        CHECK(graphics->pget(25, 101) == 13);
        vm->SetJoystickCount(0);
        vm->Step();
        CHECK(graphics->pget(25, 101) != 13);
        CHECK(graphics->pget(24, 101) == 13);

        //a held button's key is lit (8), here and nowhere else
        stubHost->stubInput(P8_KEY_LEFT, P8_KEY_LEFT);
        vm->Step();
        CHECK(graphics->pget(38, 33) == 8);
        CHECK(graphics->pget(46, 33) == 7);
        stubHost->stubInput(0, 0);
        vm->Step();
        CHECK(graphics->pget(38, 33) == 7);

        //O, X and the arrows don't leave it
        press(P8_KEY_O);
        press(P8_KEY_X);
        press(P8_KEY_UP);
        CHECK(graphics->pget(19, 19) == 7);
        CHECK(vm->IsPaused());
        //the pause button closes the menu
        vm->togglePauseMenu();
        CHECK_FALSE(vm->IsPaused());
        open();
        CHECK(graphics->pget(100, 48) == 7);
        CHECK(graphics->pget(19, 19) != 7);
    }

    stubHost->stubInput(0, 0);

    delete vm;
    delete audio;
    delete input;
    delete graphics;
    delete memory;
    delete stubHost;
}
