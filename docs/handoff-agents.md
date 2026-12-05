# Handoff for side-08's own agents (December 5, 2026)

For the next lead and the agents it briefs. Read [`AGENTS.md`](../AGENTS.md) first (roles, how work lands, the rules),
then the plan ([`plans/wasm-runtime.md`](plans/wasm-runtime.md)). The widget team's handoff is a different document:
[`handoff-startside.md`](handoff-startside.md), on GitHub with the code. Their feedback arrives as notes in their
repository (`~/Dev/widget-camille/agents/camille/research/`), passed on by the user.

## Where things stand

- **The core** (fake-08's, in `source/`) runs PICO-8 carts in WebAssembly. Since fake-08:
  - `menuitem()` takes PICO-8's button mask in the index's high byte;
  - the start screen says side-08 ("based on fake-08");
  - the pause menu is PICO-8 0.2.x's, matched pixel for pixel to Moss Moss's web export: OPTIONS (SOUND, VOLUME,
    FULLSCREEN, CONTROLS, BACK), and QUIT and FULLSCREEN when the page opts in (`Module.side08Quit`,
    `Module.side08Fullscreen`, hooks `quit` and `fullscreen`). The core API is in `platform/web/api.h`
    (`side08_set_host_quit`, `side08_set_sound`, `side08_set_volume`, `side08_menu_events`, ...); the test cart is
    `test/carts/pausemenu.p8`, the tests `test/pausemenutests.cpp`.
- **z8lua** (`libs/z8lua`) is our fork `startside/z8lua`, branch `side-08-next`: jtothebell's latest
  `z8lua-3ds-switch` (3f345520, July 19, 2026) plus two fixes of ours:
  - only a variable named `_ENV` falls back to the PICO-8 sandbox, and `ra` is re-read after `luaV_gettable` (this is
    what broke Dank Tomb);
  - a short IF's ELSE part ends at its line.

  fake-08's own master still uses the older z8lua (e6928578), so these commits run first in side-08. Our `main`
  already has all of fake-08's master: no fake-08 branch is ahead of it in a way that matters for the web.
- **The page layer** (`platform/web/`): `runtime.js`, `audio.js`, `worklet.js`, `saves.js`, `frame.html`,
  `shell.html`. The widget team's eight points are done (`plans/widget-feedback.md`):
  - a held start: `Module.side08Start = 'held'` and `begin(cart)`, with a `begin` hook called synchronously inside
    the click;
  - `suspend()` / `resume()`;
  - the newest `load()` wins, and `load()` takes an `AbortSignal`;
  - `{ base64 }` carts;
  - Tab and Escape are never taken;
  - `ready` rejects when the player can't start;
  - the saves' storage rule.

  Their third note (December 5, 2026): held, the first `begin(cart)` now rejects when its cart can't be loaded,
  while `ready` still resolves (`fc4da91`), unless a newer `load()` was asked for before it settled, whatever that
  call's outcome: the newest wins (`ebbaaf3`, `5aa4b03`).
- **The gamepad** (December 5, 2026, `db260e9`) is read as the official web player reads it (its table is in an
  author's own export, `~/Dev/side-08-carts/priority-carts/evidence/first-ten/just-one-boss-commit.json`): face
  buttons 0/3 O and 1/2 X, Select and Start the menu, a stick past 0.3, a pad without the standard mapping by its own
  table. Only the first pad, as player 0. The widget team asked for another pairing; the cause was their page sending
  the face buttons as Enter too, and they withdrew it.
- **The wasm build** (`5e3d67a`) uses the standard exception handling (`try_table`): Chrome 137, Firefox 131,
  Safari 18.4, Node 24.15 or later. Every object depends on the Makefile, so a flag change rebuilds them all.
- **`origin` is https://github.com/startside/side-08** (public, a GitHub fork of fake-08), `main` its default
  branch, first pushed December 5, 2026. `upstream` is fake-08, no push. Pushing still needs the user's yes.

## The proofs, and how to run them

- `make tests`: native doctest.
- `make -C platform/web page-proof audio-proof saves-proof proof`. `page-proof` and `saves-proof` build `page`
  first, so they never test a stale `dist/`. Woodworm comes from `$WOODWORM`, by default
  `~/Dev/side-08-carts/woodworm.p8.png`, and a missing cart is said plainly.
- **The kept listings:**
  `for f in tools/expected/*.txt; do SIDE08_CARTS=~/Dev/side-08-carts node tools/check.mjs "$f"; done` checks
  all 25, and all must print `ok`. They need `make -C platform/web node`.
- **A new listing:** `SIDE08_CARTS=~/Dev/side-08-carts node tools/check.mjs --write <cart> tools/scripts/<script>.txt`.
  It refuses a cart whose name is found first at another path in the carts folder. The batches have copies at the
  top level, so write from the copy it names.
- **A replay with pictures:** `node tools/step.mjs <cart> <script> --out <dir>`. Its listing prints
  `start_screen 1 error "..."` when a cart errors.
- **Comparison with the official player:** `tools/report.mjs`, with reference pictures from the author's itch.io
  export taken by `tools/itch-shots.js`, a console snippet run by a person or the lead in Chrome. Never the BBS.

## The carts

`~/Dev/side-08-carts/` holds the carts that aren't ours, never committed. Each batch's `README.md` says where every
cart came from and what its licence evidence is.

- **The folder's own:** Woodworm, Moss Moss, Prism Planet, and six MIT carts.
- **`priority-carts/`:** the user's ranked twenty, the ones found free from their authors.
- **`popular-carts/`:** seven more from itch.io.
- **Don't load as they are:** Elephant, Celeste Classic 2, POOM and Driftmania, which are split into `#include`
  files. Terra's X button opens its separate editor cart (a multicart `load()`), so its script uses O.
- **Not the catalogue:** a cart's presence in this folder admits nothing; the licences are a person's to confirm.

## Open work, in the order the lead would take it

1. **The new pause menu in a real browser.** Every proof is headless. In Chrome, with `frame.html`: QUIT (the game
   stops, its own screen stays behind ▶), FULLSCREEN with a key and with a click, SOUND and VOLUME against the page's
   sound button. A gamepad's FULLSCREEN can't enter full screen (no user activation): known, said in the widget
   handoff. Then ask the user to check what was guessed against the PICO-8 app (Moss Moss or Prism Planet in
   `~/Downloads`): the held key's colour on CONTROLS, BACK selecting OPTIONS, the menu reopening on CONTINUE, the
   darkening of colours the references don't show.
2. **Sound in the frame when ▶ is outside it: optional now.** Startside's ▶ is inside its own frame and calls
   `begin()` within the click, and its frames carry `allow="autoplay"`; the widget team saw the sound run in Chrome
   (December 4, 2026). `frame.html`'s ▶ is in the host page, and only a postMessage (no user activation) reaches the
   frame, so its sound may wait for a click inside. Worth checking only to make `frame.html` right for other hosts:
   report the frame's sound state in `side08State`, and try `allow="autoplay"`.
3. **Firefox and Safari.** The same checks as in the widget handoff's "Browser checks", plus: Firefox's "'try'
   instruction is deprecated" warning gone since `5e3d67a`, and Safari 18.4 or later starting the wasm. Only Chrome
   can be driven here; ask the user for the others.
4. **The gamepad on a real pad.** The user's SNES-style pad gave the right face buttons on `shell.html` (before
   `db260e9`); Select opening the menu, the thresholds and a pad in a frame (`allow="gamepad"`) are proved only with
   simulated pads. `test/carts/inputtest.p8` counts O and X on screen; `test/carts/padtest.p8` reports `btn()` on
   the pins.
5. **Reference pictures for the 13 new carts** from their itch.io exports, then `tools/report.mjs`. Also:
   - Prism Planet's yellow ball is in another place from the title on, not yet explained;
   - Dank Tomb's walk is kept (`tools/scripts/dank_tomb.txt`) but not compared.
6. **z8lua:**
   - `if(a) x=1 elseif b then if(c) y=1` NEWLINE `z=2` still swallows `z=2`, as the ELSE did. It's the same fix
     for the elseif body when the outer IF is short; PICO-8's own behaviour there is unchecked.
   - Tests worth adding: two statements in a short else, a nested short IF with its own else, and a short WHILE in
     a short else.
   - Patches for jtothebell (the sandbox holes, the ELSE fix) need the user's yes.
7. **Known differences** (the widget handoff lists them): the menu mask on O/X, two taps within one step,
   CONTROLS without the mouse arrow, and the joystick count.
8. **Plan decisions for the user:** the native PICO-8 app as a reference beside the web export (the plan names
   the web export only); licences of the carts outside the repo.

## Traps we fell into

- **An agent's "all proofs pass" isn't the proof.** Twice an agent's run passed where the lead's failed:
  - once on a stale `dist/` (fixed: `page-proof` now builds `page`);
  - once because no case covered the bug.

  The lead runs every proof itself, on a clean rebuild when the page layer changed.
- **The main checkout's `dist/` goes stale at every merge.** A branch is proved in its worktree; after the merge,
  rebuild on `main` (`make -C platform/web all page`) before any replay, picture or browser check there, or you'll
  look at the old player.
- **A fresh review finds what tests miss.** It caught the short-IF ELSE bug that every proof and all 25 listings
  passed. Review every change, a one-line one too.
- **`libs/z8lua`'s `origin` in the main checkout is jtothebell's repository.** Push to
  `https://github.com/startside/z8lua.git` by URL, only with the user's yes, and to a new branch rather than
  rewriting one that side-08's history points to.
- **Worktrees:**
  - a new one has no `libs/z8lua`: `rsync -a ~/Dev/side-08/libs/z8lua/ libs/z8lua/`. Delete the copied `.git`
    gitfile if it breaks git, and never commit the files;
  - after a z8lua change, re-copy it before proving, or the worktree tests the old Lua;
  - a removed worktree's agent can't be resumed: brief a new one with a self-contained brief.
- **`WOODWORM=~/...` in a make argument isn't expanded by zsh:** the Woodworm cases are skipped (the proof says
  "Woodworm NOT FOUND", one scenario fewer). Write `$HOME`, or leave the Makefile's default.
- **The sandbox:** `source ~/emsdk/emsdk_env.sh` may be refused. Set `EMSDK=~/emsdk` and put `~/emsdk` and
  `~/emsdk/upstream/emscripten` on `PATH`.
- **`frame.html` is an opaque-origin frame.** Its globals can't be read from the page. Use its `side08State`
  messages, or a scratch same-origin page (outside the repo) that loads the same `dist/` files.
- **Old carts:** some carts (Dank Tomb) use PICO-8's older `:c:` compressed code. To read a cart's code, decode
  that format too, not only PXA.
