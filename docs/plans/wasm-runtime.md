# side-08: a PICO-8 runtime in WebAssembly (basic plan)

December 4, 2026. A basic plan: the phases, what each must prove, and the choices still open. Each phase gets its
own detailed plan when it starts. Who builds what, and in what order:
[`wasm-runtime-agents.md`](wasm-runtime-agents.md).

**Goal.** A page plays a PICO-8 cart with a runtime we can ship: open source end to end, one `.wasm` and one `.js`,
no Lexaloffle code. The first cart is Woodworm (`woodworm.p8.png`, 29 KB).

**Approach.** side-08 is a fork of [fake-08](https://github.com/jtothebell/fake-08) (MIT). The core (`source/`,
`libs/`) stays as upstream's; we add one platform, `platform/web/`, built with Emscripten. On the page, the runtime
speaks the same API as the official PICO-8 web player (below), so a page written for an official export, starting
with Lexaloffle's CC0 shell, runs on side-08 by loading `side08.js` in place of the export's script and giving it the
cart. An export's script probably carries the cart itself (`_cartname` and `_cartdat`, at its top): then they move to
a small script of their own, or the cart comes as a `.p8.png`. To confirm in an export: none is on this Mac. Its saves
included: without the page's own save functions (phase 4), side-08 keeps them in IndexedDB as the official player
does. Two limits stay until the core changes: one player, not eight, and the API's "later" rows below.

## Where we start (checked)

- The fork: `~/Dev/side-08`, cloned from `jtothebell/fake-08` at `814991a`, with its submodule `libs/z8lua`
  (`jtothebell/z8lua`). The remote is `upstream`, fetch only (its push address is `no_push`). `master` is upstream's
  branch and stays untouched; our work is on `main`, so `git diff master..main` is everything we changed.
- The core builds and its tests pass on this Mac: `make tests`, 34 test cases, 926 assertions.
- Emscripten 7.0.1 is installed in `~/emsdk`. Nothing has been compiled to WebAssembly yet.
- The core is already driven from outside by the libretro port (`platform/libretro/libretro.cpp`): set the input,
  `Vm::Step()`, read the frame (`GetPicoInteralFb()`, `GetScreenPaletteMap()`), `Audio::FillAudioBuffer()` at
  22050 Hz. The web platform follows that model: the page owns the loop, the core has none.
- The test host (`test/stubhost.cpp`) is the smallest `Host` there is, and the starting point for ours.

## What the core expects of its host (read in the source)

Read at `814991a`, nothing run. The phases below are built on these.

- **Sixty steps a second, for every cart.** `Vm::Step()` is one sixtieth of a second. A cart with `_update` (30 fps)
  gets an empty step between two working ones from the core's own Lua loop (`__z8_run_cart`,
  `source/p8GlobalLuaFunctions.h`); `time()` is the step count over 60; `GetTargetFps()` answers 60 for every cart
  (`setTargetFps` is empty). The core can't tell a host a cart's rate, and the host doesn't need it: the libretro port
  steps at 60 too.
- **Input is read when the cart works, not once a step.** `Host::scanInput()` is called from that Lua loop: never on
  a 30 fps cart's empty step, twice on a working step of a cart with `_draw` (before the update, and again in
  `flip()`). Every read that finds the menu bit in `KDown` toggles the pause menu. fake-08's SDL2 desktop host
  empties `KDown` at each read and fills it from the events since the last one.
- **The seed comes from the clock, three times**: when the `Vm` is made, in `loadCart`, and in `vm_run()`, which is
  what starts a cart. A queued cart change runs the last two inside `Step()`. The cart's own code, `_init` included,
  runs on the step after.
- **A reset is a cart change by file name.** `extcmd("reset")` and the pause menu's "reset cart" (`__resetcart`)
  queue `CurrentCartFilename()`, empty for a cart loaded from memory. The menu's "exit to menu" and "exit to
  settings", `extcmd("shutdown")` and any cart error queue fake-08's own carts. A name that doesn't load ends on
  fake-08's start screen, with "cart file not found" and its cart list.
- **A save is text, read on the spot.** `cartdata(key)` calls `Host::getCartDataFileContents(key)` and uses the
  answer at once. What the core hands `Host::saveCartData(key, text)` is 64 numbers as 8 hex digits each, 8 a line
  (`Vm::getSerializedCartData()`, the layout of fake-08's `.p8d.txt` files), and it expects the same back. A cart may
  use four keys.
- **Sound is counted in samples.** `Audio::FillAudioBuffer()` moves the music and the effects forward by the samples
  it is asked for, whatever the number of steps: the libretro port asks for 735 every other step.

## The reference: the official player's page API

Read from an official export (PICO-8 0.2.6b): the comments of its CC0 shell and the JavaScript the runtime runs
against the page. Everything is a plain global. The BBS player (`bbs/widget.php`) is the same family, as the export's
runtime tests for that address; its own page is still to read and compare.

| Official name | Direction | What it is | In the fork |
| --- | --- | --- | --- |
| `_cartname`, `_cartdat` | page → runtime | The cart's name and its 32,768-byte ROM; in an export, probably set at the top of the runtime's own script, not by the page (to confirm) | `Vm::LoadCart(bytes, size)` takes `.p8` and `.p8.png` only; anything else is "unknown cart file format". The raw ROM loader is phase 2's (below) |
| `Module.canvas` | page → runtime | The canvas to draw on | Our host draws the 128×128 frame there |
| `pico8_buttons[0..7]` | page → runtime | One bitfield per player: `0x1` left, `0x2` right, `0x4` up, `0x8` down, `0x10` O, `0x20` X, `0x40` menu | Player 0 only: the core has one `KDown`/`KHeld` pair (`InputState_t`, `Input::SetState`), with the same bits as `P8_KEY_*`. The page's bits are "held"; the host turns a newly held one into `KDown` for the core's next read, once (phase 2). Players 1–7 need a core change |
| `pico8_mouse` | page → runtime | `[x, y, buttons]` | `InputState_t.mouseX/Y/BtnState` |
| `pico8_gamepads.count` | page → runtime | How many gamepads the shell found | Nothing to do: the shell fills `pico8_buttons` |
| `pico8_gpio[128]` | both | The cart's 128 pins (`0x5f80`–`0x5fff`) | `PicoRam.gpioPins` |
| `pico8_audio_context` | page → runtime | The page's `AudioContext`; the runtime makes its own without it | Our host plays into it |
| `pico8_state` | runtime → page | `is_paused`, `sound_volume`, `frame_number`, `has_focus`, `show_dpad`, `request_pointer_lock`, `require_page_navigate_confirmation`, `shutdown_requested`, `system_messages[]` | `Vm::IsPaused()`, `GetFrameCount()`; the rest filled as it gains meaning |
| `Module.pico8Reset()` | page → runtime | Restart the cart | `Vm::QueueCartChange(bytes, size)` from the copy of the cart's bytes the host keeps. Not `CurrentCartFilename()`: a cart loaded from memory has no file name, and `LoadCart("")` fails |
| `Module.pico8SetPaused(p)`, `pico8TogglePaused()` | page → runtime | The pause menu | `Vm::togglePauseMenu()`, which toggles and can be refused (a cart's `suppressPause`): `pico8SetPaused(p)` toggles only when `IsPaused()` differs from `p`, then reads `IsPaused()` again for `pico8_state.is_paused` |
| `Module.pico8ToggleSound()` | page → runtime | Mute | To add in our host |
| `Module.pico8ToggleControlMenu()`, `pico8DragOver()`, `pico8DragStop()` | page → runtime | The controls screen, a cart dropped on the player | Later |
| `codo_textarea` | both | Clipboard and typed text | Later |
| The keyboard, the wheel | runtime | The runtime listens on the document itself | Our host does the same |
| IndexedDB (`/user_data`) | runtime | Where `cartdata` saves go | `Host::getCartDataFileContents()`, `saveCartData()`, which exchange the core's text and want the answer on the spot; the core writes only when a cart closes or changes its key, so the host flushes itself: see phase 4 |

The official player's sound is mono, mixed at 22050 Hz and resampled to the context's rate.

## What we add

```
platform/web/
  Makefile        emcc → dist/side08.js + dist/side08.wasm
  api.cpp         the C functions the page calls (load, step, frame, buttons, audio, pins, commands)
  webhost.cpp     our Host: no window, no files of its own, saves handed to the page
  runtime.js      the official page API on top of api.cpp: the loop, the canvas, the keys, the sound
  shell.html      Lexaloffle's CC0 shell, as exported, loading side08.js
  frame.html      the same player hosted as Startside hosts a framed widget (see "Ready for Startside")
catalogue/        the carts we may share, each with its licence and credit (see "The catalogue")
tools/
  compare.mjs     plays one cart in the official export and in side-08 with the same inputs, compares frames
```

## Phases

Each one ends on something that can be shown.

1. **The core in WebAssembly.** `platform/web/Makefile`, `api.cpp` and `webhost.cpp` (from `test/stubhost.cpp`).
   `api.cpp` also builds natively, and has a function that sets the random seed (`Vm::api_srand`): the core seeds
   from the clock, so without it no two runs of a cart using `rnd()` draw alike. The core seeds again as it starts a
   cart (`vm_run()`), so `api.cpp` sets ours after the cart is started, and again after any step that loaded one (a
   reset: the frame count is back at 0 when `Step()` returns); either way before the cart's code runs. **Proof:** a
   Node script loads `side08.wasm`, loads a test cart from `test/carts/` that calls `rnd()` in `_init`, sets the seed,
   steps 60 times, and the frame's hash equals the native build's for the same cart, seed and steps; the same again
   after a reset. The build comes in two forms, `side08.js` with `side08.wasm`, and `side08.js` alone with the wasm
   inside, for a frame that can't fetch (see "Ready for Startside"). This is the phase that can fail: it shows whether
   the core and z8lua compile for the browser at all.
2. **A cart on a page.** `runtime.js`: the loop, the frame on `Module.canvas`, `pico8_buttons[0]` (player 0), the
   keyboard with the official keys, `_cartdat` or a `.p8.png` as the cart, its bytes kept for reset.
   - **The loop** is sixty steps a second by the clock, for every cart: a display at another rate still gets sixty,
     and a 30 fps cart draws on every other step.
   - **A press** is kept by the host until the core reads it, and given once: the first `scanInput()` after it
     carries it in `KDown`, the next ones don't. So a press that lands on a 30 fps cart's empty step isn't lost, and
     the menu key can't open and close the pause menu within one step.
   - **The raw ROM loader** goes in the core (`source/cart.cpp`), where the `.p8.png` loader already decodes the same
     ROM once it has it from the image (`pxa_decompress` included): a `Cart(bytes, size)` that takes 32,768 bytes,
     with a test in `test/`.
   - **Reset from the kept bytes**, in the core too: `extcmd("reset")` (`vm.cpp`) and the pause menu's "reset cart"
     (`__resetcart`, `picoluaapi.cpp`) reload by file name, and a cart loaded from memory has none. One function for
     both, which queues the bytes the cart came from when there is no name.
   - **The pause menu's "exit to menu" and "exit to settings"** lead to fake-08's own screens, which a page has no
     use for: hidden when the host asks (`Vm::SetPauseMenuExits(false)`; every other host keeps them), a third core
     change, the smallest.

   Core changes are candidates for upstream. **Proof:** Woodworm starts and plays in `shell.html` from `_cartdat` and
   from its `.p8.png`, the shell's own buttons included (pause on a paused cart, reset twice) and the pause menu's
   (the menu key opens it once; "reset cart" restarts Woodworm); a 30 fps test cart whose `time()` keeps with the
   clock and that counts every press.
3. **Sound.** The sound follows the audio's clock, not the steps. The worklet reports what it has played, the main
   thread knows what it has sent: after each step it asks `Audio::FillAudioBuffer()` for what the queue is missing to
   hold about 100 ms, and posts the samples to the `AudioWorklet` over its `MessagePort`. The worklet resamples
   22050 Hz to the context's rate and plays silence when the queue runs dry. A fixed number of samples a step would
   run the queue dry after about 73 seconds and keep it there: 22050 over 60 is 367.5, and the page's loop and the
   audio run on two clocks. The worklet never calls the wasm module: it runs on the audio thread, and sharing the
   module there needs threads and `SharedArrayBuffer`, so cross-origin isolation, which a framed widget won't have.
   Started on the first gesture as the shell already arranges; `pico8ToggleSound()`, `pico8_state.sound_volume`.
   **Proof:** Woodworm's music plays in time, with no gaps over five minutes, the worklet counting the times its
   queue ran dry: none.
4. **Saves and pins.** A save is the core's own text for one cartdata key, stored as it is: one format, nothing to
   convert. The page can supply two functions: one gives every save it keeps, asked once and awaited before the
   first step (it may answer later, as a framed widget asking its page does); one writes a save. Without them, in
   IndexedDB, as the official player does (our own store: the official one's format is unread), read whole before
   the first step too. Before the first step, because the core reads a save on the spot, inside the cart's
   `cartdata()` call, and neither IndexedDB nor a page across a frame answers on the spot: a save not yet in memory
   would read as empty, and the next write would replace it. The core calls `Host::saveCartData()` only when a cart
   closes, changes its cartdata key or loads another, and `dset()` only writes memory, so a reload would lose
   everything: after each step the host compares `0x5e00`–`0x5eff` with what it last saw and, when they differ,
   writes `Vm::getSerializedCartData()`, once a second at most, and at once when the cart pauses or the page is
   hidden (`visibilitychange`). `pagehide` is a last try, which a store that answers later may not finish.
   `pico8_gpio` both ways. **Proof:** Woodworm's progress survives a reload on a page that supplies the two
   functions, one that answers late included, with nothing written to IndexedDB, and on a page that doesn't; a test
   cart that saves on every frame writes once a second, and reads back the numbers it saved.
5. **How close to the original.** The reference is Lexaloffle's own player as a cart's Embed code gives it (the
   user, December 4, 2026: "we'll use the embed as reference"): the player Startside's first PICO-8 widget shows.
   Lexaloffle's terms keep their site for people, not for automated systems, so **a person plays the reference**, in
   their own browser. No tool of ours loads it or drives it, unless Lexaloffle allows it. Differences are fixed in
   the core, each with a test in `test/`.
   - **By eye, with pictures.** Each cart has a short list of moments a person reaches the same way in both players
     (the title, the first screen of play, a named point further on). The person plays the embed and takes a picture
     at each; the tool takes side-08's at the same moments. One page per cart (`reports/<cart>/index.html`, not
     committed) puts them side by side.
     Where the cart's author publishes a PICO-8 web export on itch.io, that export is the reference for the pictures
     (the user, December 4, 2026), and a tool may take them: `tools/itch-shots.js` plays the cart's script in the
     export's own page and reads its canvas. The export carries the PICO-8 player it was built with (0.2.7 for the
     three carts here), which may differ from the BBS embed. Lexaloffle's site stays out of reach of any tool.
   - **Frame by frame, where a tool may drive the reference.** `tools/compare.mjs` plays one input script in both
     players and lists the frames that differ. It needs a reference a tool may hold: the embed with Lexaloffle's
     leave, or a cart exported by PICO-8, which runs from our own files. Neither is here today. Both players seed
     from the clock, so the tool plays a copy of each cart whose code starts with `srand(0)`, made for the comparison
     and never shipped. side-08 is stepped by the tool; the official player has no step, so the tool holds its clock
     (`requestAnimationFrame` and the time the page reads), sets `pico8_buttons` before each frame it grants and
     reads the canvas after. Frames are paired as drawn: a 30 fps cart draws on every other step of side-08. The
     report then adds, for each frame that differs, the two pictures and a third marking the pixels that differ,
     with the frame's number and the inputs so far.
   - **What passed is kept.** side-08's frame hashes for each cart and script go in `tools/expected/`. A later change
     to the core is checked against them in Node, without any reference; a hash that moves is looked at, with its
     pictures, before the new one is accepted.
   - **Sound is outside this comparison**: by ear, until a measure exists.

   **Proof:** a report per cart, by eye against the embed, for Woodworm, Moss Moss and Prism Planet. Where a tool
   may drive a reference: that reference compared with itself over two runs gives no difference, then the frame by
   frame report.
6. **A Startside widget.** A second widget file beside Startside's PICO-8 widget, started as a copy of it
   (`public/xwa/pico8.swa.html` duplicated as `side08.swa.html`; the user, December 4, 2026: "I would duplicate
   public/xwa/pico8.swa.html into side08 for our own runtime"): Lexaloffle's player gives way to `side08.js`, the
   picks to the catalogue's carts, and it runs framed, its saves through the page. Planned in Startside's repository,
   once phase 4 holds in `frame.html`.

## Ready for Startside

The runtime's first home is a Startside widget, so it is built to Startside's rules from phase 2 on, and phase 6 is
left with little to find.

Two PICO-8 widgets, side by side. Which uses what:

| | The first (today's) | The second (ours) |
| --- | --- | --- |
| Widget file | `public/xwa/pico8.swa.html` | `public/xwa/side08.swa.html`, its copy |
| Player | Lexaloffle's own BBS player, loaded from lexaloffle.com in a frame of theirs | side-08, our runtime: `side08.js`, served by Startside |
| Carts | Any cart of the BBS, by its id, fetched by Lexaloffle's player | The catalogue's carts only, served by Startside |
| Lexaloffle's site | Reached by the person's browser, for the player, the cart and the pictures | Never reached |
| Runs | Inline, an exception (SEC-15's list) | Framed, as widget files do |
| Saves | Kept by Lexaloffle's player, under their site | The widget's storage, through the page |
| Pause, the keyboard, the sound | Theirs, out of the widget's reach | Ours: the page API of this plan |

Each widget's name and description say which player it uses, so nobody takes one for the other; the words are
chosen in phase 6.

- **A widget file, framed.** An SWA (`*.swa.html`), not a native widget. Startside's PICO-8 widget is one already
  (WIDGET-142, on its branch `camille-405-pico8`): the first screen, the picks, full screen, Stop, Reset and Eject
  are there, and ours starts as its copy. That one frames Lexaloffle's BBS player and runs inline for it, an
  exception to Startside's rule; ours holds no other site's frame and runs framed, as widget files do.
- **Beside, to start** (the user, December 4, 2026: "we can start hybrid/beside"). The new widget file plays the
  catalogue's carts on side-08; the first keeps playing BBS carts in Lexaloffle's player. side-08 never takes a cart
  from the BBS: Lexaloffle's terms keep their site for people and their own software, and a cart stays its author's.
- **A frame like Startside's, in this repository.** `platform/web/frame.html` hosts the runtime as Startside hosts a
  framed widget (read in Startside's source, December 4, 2026): a `srcdoc` frame sandboxed with `allow-scripts
  allow-forms`, so an opaque origin; requests to `https:` addresses only; no storage of its own. Phases 2, 3 and 4
  prove their work in it as well as in `shell.html`.
- **Saves through the widget's storage.** Phase 4's two functions are what the widget file gives the runtime: every
  save read from the widget's storage before the first step, each write handed back to it.
- **The build, delivered as the consoles' are.** Startside keeps the built files in `public/vendor/side08/`, with the
  commit they were built from and the script that builds them, as `public/vendor/ioq3/` for Quake III.

What `frame.html` is expected to show first, none of it tried yet:

- **The `.wasm`'s fetch.** From an opaque origin it needs the server's leave (CORS) and an `https:` address, which a
  development server doesn't have. The build may have to carry the wasm inside `side08.js`: one file, not two. Phase 1
  builds both forms.
- **The worklet's module**, loaded from an opaque origin too.
- **No IndexedDB**: in a frame, saves go by the page's functions only.
- **The gamepad and full screen**, which a frame has only when its page grants them.

## The catalogue

Our own catalogue of carts that are free to share (the user, December 4, 2026: "we will build our own catalogue of
free to share widgets", said of the carts). `catalogue/` holds each cart's `.p8.png`, and `catalogue/README.md` its
name, author, licence, the page it comes from and its credit line.

A cart is in when:

- **Its licence lets us share it, or its author says so**, read by a person, who also downloads the file: no script
  of ours reaches Lexaloffle's site. Where there is no licence, `catalogue/README.md` quotes the author's own words
  and the page they are on, and the cart is shared as it is: unchanged, with its author's name.
- **Its report in phase 5 is clean**: it plays on side-08 as in the official player. The official side of that
  comparison is the cart's embed, played by a person.

The first three candidates, named by the user on December 4, 2026:

- **Woodworm** (spratt): `~/Dev/side-08-carts/woodworm.p8.png`. Creative Commons, the user says; which one is to confirm.
- **Moss Moss** (noelcody): `~/Dev/side-08-carts/moss_moss.p8.png` (from its itch.io download, 1.5).
- **Prism Planet** (noelcody, on itch.io; its words still to quote): `~/Dev/side-08-carts/Prism Planet.p8.png` (from its itch.io download, 1.3).

Moss Moss and Prism Planet are "free to circulate but no clear license" (the user, December 4, 2026): in, on their
authors' words, which are still to quote in `catalogue/README.md` with the page that carries them.

The releases of Moss Moss and Prism Planet also hold each game exported by PICO-8 as programs (macOS, Windows,
Linux, Raspberry Pi): the official runtime, on this Mac, for a person to play beside side-08. No web export is in
them, and phase 5's tool drives the web player.

## What could stop it

- **z8lua's error handling.** Lua is compiled as C++ and unwinds with exceptions; Emscripten needs them enabled
  (`-fwasm-exceptions`). Expected to work, not tried.
- **Files the core expects.** The cart list, the settings and the saves go through `Host`, and our host answers from
  memory; the log is replaced as the tests do (`test/nooplogger.cpp`). Anything the core opens by itself would surface
  in phase 1.
- **Sound.** fake-08 says its own sound is imperfect, the noise instrument most. Phase 5 has no measure for sound
  yet: by ear until one exists.
- **Sound in a background tab.** The page owns the loop, and a hidden tab throttles it, so the queue runs dry and the
  music stops. Whether the official player's stops too: to compare in phase 3.
- **Speed.** Not measured. The official player is the yardstick: the same cart at the same rate on the same machine.

## Open choices

- **The catalogue's carts.** Which ones; Woodworm's exact Creative Commons licence (it decides the credit line and
  whether we may modify the cart); and whether a licence that forbids commercial use is free enough to be in.
- **The two PICO-8 widgets, later.** They start side by side. Whether the BBS one stays once the catalogue has grown
  is Startside's to decide then.
- **The page API's extensions.** The save functions of phase 4 are ours, not Lexaloffle's. As built (G, December 4,
  2026): `window.side08Saves = { getAll(), put(key, text), timeout }`, IndexedDB without them, and
  `side08SavesOverMessages(window)` for a frame whose host keeps the saves; besides them `side08Hooks` and
  `side08Runtime` (D), `side08Audio.stats()` (F). The names can still change, or the API stay exactly the official
  one.
- **What a cart's error shows.** fake-08 leaves the cart for its own start screen, which shows the error with its
  cart list; the shell's reset then restarts the cart. PICO-8 prints the error over the cart and stops there. Phase 2
  keeps fake-08's and looks at that screen with an empty list; `extcmd("shutdown")` ends on it too.
- **More players.** Players 1–7 need the core's input to hold eight pairs; to do when a cart we ship needs them.
- **Upstream.** Fixes to the core can be proposed to fake-08, each with the user's yes; the web platform stays here
  (fake-08's README rules out web builds).
- **The name and the notices.** "side-08", MIT kept, fake-08 and the projects it builds on credited, and the line
  fake-08 carries: not related to PICO-8 or Lexaloffle.
- **Where it lives.** Local for now; a repository on GitHub when there is something to show.
- **Splitting the fork from the page layer.** Later, along `platform/web/api.h`. The fork keeps the core, z8lua,
  `api.h`/`api.cpp`/`webhost.cpp` and the native and wasm builds, and publishes versioned builds; a second
  repository takes the JavaScript (`runtime.js`, `audio.js`, `saves.js`, `worklet.js`, the frames), their proofs and
  `tools/`, pinned to a build (`git filter-repo` keeps their history). When: after the widget feedback's J and K
  land, once `api.h` has gone a round unchanged, and when side-08 gets a remote. Until then `AGENTS.md` keeps core and
  page-layer changes in separate commits.
