# side-08: handoff to Startside (phase 6)

December 4, 2026. side-08 is the PICO-8 player in WebAssembly built from a fork of fake-08. This file is for the
agents who build the second PICO-8 widget in Startside's repository. The plan's "Ready for Startside" section
(`docs/plans/wasm-runtime.md`) says what the widget is to be. This file says what exists now, what was proved, and
what is left.

## Where it is

- **side-08:** https://github.com/startside/side-08, branch `main` (public, a fork of fake-08). It is pushed when
  François says so, so it can be behind `~/Dev/side-08`.
- **z8lua:** the submodule `libs/z8lua` comes from the fork https://github.com/startside/z8lua, branch
  `side-08-next`. It is jtothebell's latest z8lua (`z8lua-3ds-switch`, July 19, 2026, newer than the one fake-08
  ships) with two fixes of ours: only `_ENV` falls back to the PICO-8 API (Dank Tomb), and a one-line `if`'s `else`
  ends at its line.

## Building

```
source ~/emsdk/emsdk_env.sh          # Emscripten 7.0.1
git submodule update --init
make -C platform/web all page        # into platform/web/dist/
```

The files a framed widget needs, from `platform/web/dist/`:

| File | Size | What it is |
| --- | --- | --- |
| `side08.single.js` | 920 KB | The runtime with the wasm inside (base64). A sandboxed frame can't fetch the `.wasm`, so use this, not `side08.js` + `side08.wasm`. |
| `saves.js` | 28 KB | Saves. Must run before `runtime.js`. |
| `runtime.js` | 50 KB | The official player's page API: `pico8_buttons`, `pico8_gpio`, `pico8_state`, `Module.pico8Reset()`, etc. |
| `worklet.js`, `audio.js` | 10 + 32 KB | Sound. Loaded after `runtime.js`. |

**Browsers:** the wasm uses the standard exception handling (`try_table`, `5e3d67a`, December 5, 2026), so it needs
Chrome 137, Firefox 131, Safari 18.4 (iOS 18.4) or later; an older browser can't start it, and `ready` rejects.

The plan says to deliver them as the consoles' are: `public/vendor/side08/`, with the side-08 commit they were
built from and the script that builds them, as `public/vendor/ioq3/` does for Quake III.

## How to host it: `platform/web/frame.html` is the model

`frame.html` hosts the player as Startside hosts a framed widget: an `<iframe srcdoc>` with
`sandbox="allow-scripts allow-forms"`, so the frame has an opaque origin and no storage. The host page fetches the
files and inlines them into the srcdoc in this order:

1. setup: `var Module = { canvas: … }` and the cart, as `Module.side08Cart = <Uint8Array>` (or `_cartdat`);
2. `side08.single.js`;
3. `saves.js` + `window.side08Saves = side08SavesOverMessages(parent);`;
4. `runtime.js`;
5. `worklet.js`;
6. `audio.js`;
7. the bridge to the host page: pause, reset and sound buttons, and status.

The inlining escapes `</script` and `<!--` (see `inline()` in `frame.html`). The widget file
(`public/xwa/side08.swa.html`, a copy of `pico8.swa.html`) takes this role, so start from `frame.html`'s script.

### Saves: the widget's storage answers these messages

The frame asks and the host page answers, both by `postMessage`. Accept a message only when `event.source` is the
frame's `contentWindow`, and echo its `id`.

| Frame sends | Host page answers |
| --- | --- |
| `{side08Saves: 'getAll', id}` | `{side08Saves: 'all', id, saves: {key: text, …}}` (`{}` when there are none), or `{…, error}` |
| `{side08Saves: 'put', id, key, text}` | `{side08Saves: 'done', id}` or `{…, error}` |

- **Read:** `getAll` comes once, before the cart's first step, and the cart waits up to 30 s for the answer.
- **Keys:** a key is the cart's `cartdata` id.
- **Values:** the text is the core's own save, 512 hex digits. Store it unchanged, one record per key.
- **When writes come:** at most once a second per key, and at once on pause, hide, reset and pagehide.
- **A failed or malformed answer:** if `getAll` fails or answers something that isn't saves, the session writes
  nothing, so stored progress is never overwritten. The full rules are in the header of `saves.js`.

### The page API

The headers of `runtime.js`, `saves.js` and `audio.js` hold the full API. The widget will mostly use:

- **Buttons:** `Module.pico8Reset()`, `pico8SetPaused(p)`, `pico8TogglePaused()`, `pico8ToggleSound()`.
- **State:** `pico8_state`, which has `is_paused`, `sound_volume`, `system_messages` (a cart's error and the
  player's own messages), `side08_start_screen` and `side08_error`.
- **Starting and stopping:** `Module.side08Start = 'held'`, `side08Runtime.begin(cart)`, `suspend()`, `resume()`
  (below).
- **Hooks:** `side08Hooks = { beforeFirstStep, afterStep, hidden, sound, load, begin, suspend, resume }`.
  - `side08Runtime.crashed` is set after a wasm trap.
  - `load(rt, reason, info)` has `info.afterTrap`.
- **Loading a cart later:** `side08Runtime.load(cart, { signal })`, the cart a URL, bytes or `{ base64 }`.
- **Diagnostics:** `side08Audio.stats()`, which has `dry` and `dryEvents`.
- **Not Lexaloffle's names:** `side08Saves.getAll/put` and `side08SavesOverMessages` are ours (an open choice in
  the plan).

## Your first feedback: what changed (December 4, 2026)

Your points, answered as `docs/plans/widget-feedback.md` plans them. All landed on `main`: the runtime (`runtime.js`,
`frame.html`), the sound and the saves (`audio.js`, `saves.js`), each proved in Node, reviewed, and checked in Chrome
(below). Firefox and Safari are not checked yet. The full description of each call is in the header of
`runtime.js`.

| # | You asked | What side-08 now does | What you can remove |
| --- | --- | --- | --- |
| 1 | The host decides when the player starts | `Module.side08Start = 'held'` (set before `runtime.js` runs): the globals, `side08Runtime` and the page API, and nothing else. No wasm compiled or run, no listener, no animation frame, until `side08Runtime.begin(cart)`, which resolves with `ready` once the loop runs, and rejects when that first cart can't be loaded (see your third feedback below). Once begun, `begin(cart)` is a `load(cart)`. `Module.side08Cart` and `_cartdat` are ignored when held. | `startside-setup.js` |
| 2 | A real stop | `side08Runtime.suspend()` / `resume()`: no animation frame, no step, no drawing (except, once, a change the page made just before: `load()`, `pico8Reset()`, `pico8SetPaused()`); the cart's state kept, not paused, no menu drawn; held buttons released. `pico8_state.side08_suspended` is 1. On resume the time away is dropped, not caught up. Hooks `suspend(rt)` / `resume(rt)`, in pairs. A suspend made while held reaches the hooks at `begin()`. Sound: our `AudioContext` suspended and resumed, nothing pulled while suspended, the sound's own frame loop stopped; a resume the browser refuses is said in `system_messages`, and the sound comes back at the next gesture. Saves: every waiting save written at suspend. | Your own pause-behind-the-cover logic |
| 3 | Cancel a pending start | The newest `load()`/`begin()` wins. An older call loads nothing and resolves `false`, and a first cart still downloading is aborted at once. `load(cart, { signal })` takes an `AbortSignal`: aborted before the bytes load, it rejects with an `AbortError`. To eject, call `suspend()` and hide the canvas: there is no unload. | Your guard against a stale `ready` |
| 4 | Carts as base64 | `{ base64: '…' }` is a cart wherever one is taken: `Module.side08Cart`, `begin()`, `load()`. A plain string is still a URL. `frame.html` inlines its cart this way. | Your own base64 decoding |
| 5 | What the host's storage must guarantee | `saves.js`'s header: `getAll()` returns every key any `put()` wrote, from every copy of the widget. Keep one record per key and list the saves by reading the records, never through a shared list of keys that each copy reads, changes and writes back (two copies lose a key). The last `put()` wins, a whole text at a time. | Your shared key list, if you have one |
| 6 | Tab | Tab and Shift+Tab are never taken, in any mode: never typed into a cart, never default-prevented. Escape is left alone too. | Your Tab filter (keep it if you like: harmless) |
| 7 | The stale branch pointer | Fixed: "Start from Startside's `main`", under "Not done" below. | — |
| 8 | `ready` rejects when the wasm fails | `ready` (and `begin()`) rejects with the error: no `side08.js`, the wasm fails, init fails. A cart that isn't a cart, or a URL that can't be read, still resolves and is said in `system_messages`. The rejection is never unhandled, so a page that doesn't read `ready` gets no console error. | Your `module: null` check |

**Also changed:**
- The start screen (shown when no cart runs: a cart that didn't load, an error, `extcmd("shutdown")`) now says
  side-08 ("based on fake-08"). Its layout is fake-08's. **To read why it is shown:**
  `pico8_state.side08_start_screen` (0 no cart loaded, 1 an error, 2 a shutdown) and `pico8_state.side08_error`,
  which keeps the error's text until the next load or reset, even after the screen stops showing it.
- `menuitem()` takes PICO-8's button mask in the index's high byte (Prism Planet's "MUTE MUSIC" shows), and a label
  without a callback keeps the callback.

**The pause menu: OPTIONS, QUIT and FULLSCREEN.** The menu is now drawn as PICO-8's web player draws it: CONTINUE,
the cart's items, OPTIONS, RESET CART, and, as the PICO-8 app has it, QUIT. OPTIONS holds SOUND, VOLUME (8 steps),
FULLSCREEN (as in the app), CONTROLS and BACK.
- **QUIT and FULLSCREEN are yours.** They show only when your page says it handles them:
  `Module.side08Quit = true`, `Module.side08Fullscreen = true`. Choosing them calls the hooks `quit(rt)` and
  `fullscreen(rt)`, and the core does nothing else. QUIT is your eject (`frame.html`: `pico8SetPaused(0)`, then
  `suspend()`, and ▶ shown). Tell the menu what FULLSCREEN shows with `side08Runtime.setFullscreen(on)`; by default
  it follows `document.fullscreenElement`.
- **The sound is one setting.** The menu's SOUND and VOLUME and the page's `pico8ToggleSound()` change the same
  state: `pico8_state.side08_sound` (0/1), `side08_volume` (0 to 8), and `sound_volume` (`volume × 32` when on).
  The `sound` hook is called when the menu changes them. Show your sound button from `side08_sound`.
- **CONTROLS** shows the keys, and the number of gamepads from `pico8_gamepads.count`.

**The sound, and the checks in a browser:**
- **The ▶ click and the sound.** `begin()` now calls a `begin` hook synchronously, before
  anything is loaded, and `audio.js` makes and resumes its sound there, inside your ▶ click. Nothing plays until the
  cart runs. If the player then fails to start, that sound is closed. A script of yours can use the same hook
  (`side08Hooks.begin`).
- **Chrome: checked (December 4, 2026). Firefox and Safari: not yet.** In Chrome, with the built
  page on localhost, a held page asked no animation frame, fetched no wasm and made no sound for 2 s. A real ▶ click:
  the sound context was running when `begin()` returned, before the module existed, and the cart ran at 60 steps a
  second. `suspend()`: no frame, no step, sound suspended for 2 s; `resume()`: 60 steps a second and the sound running
  again. Ejected while starting (`begin()`, then `suspend()` at once): the module was made but nothing stepped,
  until `resume()`. Tab from the focused game moved focus to the next control, not prevented, and Woodworm kept
  running. Nothing said in `system_messages` in any of them. `frame.html?held=1` (the sandboxed frame) began on ▶
  as well; its sound state can't be read from outside the frame, so the sound checks used a same-origin page.
- **▶ inside your frame (your answer, December 4, 2026).** Startside's ▶ is inside the widget's frame and calls
  `begin()` from that click's handler with nothing awaited before it; your frames carry `allow="autoplay"`. In
  Chrome you saw the `begin` hook run within the click, before the module existed, and the sound context running
  at once and a second later. A ▶ outside the frame (as in `frame.html`'s host bar) reaches the frame by a message,
  which doesn't carry the click; side-08 hasn't checked that case, and Startside doesn't need it.
- **Dank Tomb: fixed.** It errored a few seconds into the tomb (`field 'qj' (a nil value)`): side-08's Lua answered
  a missing field of any table with the cart's global of that name. Now only `_ENV` falls back to the PICO-8 API, as
  in PICO-8 (z8lua `side-08-next`, with tests). A kept listing replays the walk.
- **More carts checked.** 25 kept listings replay carts after every change: Woodworm, Moss Moss, Prism Planet, and
  22 more from their authors' itch.io pages and repositories (Dank Tomb, Just One Boss, Slipways, PICOHOT, The Lair,
  UFO Swamp Odyssey, X-Zero, Terra and others). Most only check that the cart starts and runs; none is in the
  catalogue (their licences are a person's to confirm).

## Your second feedback: the controller (December 5, 2026)

You asked side-08 to pair the face buttons as your console widgets do (A with X, B with Y). It stays as it is:
side-08's pairing is the official web player's, read in an author's own PICO-8 export. On a standard pad, buttons 0
and 3 (bottom, top) give O, and 1 and 2 (right, left) give X. On a SNES-style pad: B and X give O, A and Y give X.
Checked on François's pad with a cart that counts presses: one press of each gave `o 2 x 2`. Your own note found why
X seemed dead: your page also sends each face button to the focused frame as Enter, and Enter opens the pause menu.
A frame that runs side-08 with `allow="gamepad"` reads the pad itself, so it must not also get those keys.

**What changed in side-08 (`db260e9`, `runtime.js` only):** the pad is now read as the official player reads it.
- **Select** (button 8) opens the menu, like Start (9).
- A stick counts past 0.3 (was 0.5). A standard button counts when it is pressed or its value is past 0.5.
- A pad without the standard mapping (`mapping !== 'standard'`): only the stick moves; buttons 0-3 give O, X, X, O,
  and 6-8 open the menu. Its d-pad buttons and Start are no longer read, as in the official player.
- Only the first connected pad is read, as player 0. The official player gives players 2 to 8 a pad each.
- A real pad was tried for the face buttons only. Select and the thresholds are proved with simulated pads in
  `platform/web/test/page-proof.mjs`.

## Your third feedback: a first cart that fails (December 5, 2026)

You found that a first cart with the PNG signature and 160 × 205, but corrupt inside, left `begin()` resolved and
`side08_start_screen` at 0: a blank screen the widget couldn't tell from a start.

**What changed in side-08 (`fc4da91`, `runtime.js` only):** held, the first `begin(cart)` rejects with the error when
its cart was asked for but not loaded: bytes that are not a cart (a corrupt `.p8.png` included), a URL that can't be
read, base64 that isn't. The message is the one said in `system_messages`.
- `ready` keeps its meaning: it resolves once the loop runs, so after a failed first cart the player still runs,
  empty, and a later `load()` works. `begin()` no longer returns `ready` itself.
- `begin(null)` resolves (no cart asked for). A first cart overtaken by a newer `load()` resolves too, before its
  bytes loaded or after they failed, as long as that `load()` came before `begin()` settled (`ebbaaf3`): the newest
  wins, and that `load()`'s own promise says how it went (true, false, or a rejection). So `begin()` never rejects
  over a cart your page has since replaced.
- Later `begin()` calls are `load()`s, as before. Not held (an official export's page): unchanged, said in
  `system_messages`.
- Proved in Node with a hand-made corrupt PNG (real signature, 160 × 205 header, data cut short), not with your file.

## What was proved

The proofs are commands on `main`:

- `make tests`;
- `make -C platform/web proof`, `page-proof`, `audio-proof` and `saves-proof`;
- `node tools/proof.mjs`;
- `node tools/report-proof.mjs`.

In Chrome, in `frame.html` (opaque origin, no storage):

- **Woodworm plays:**
  - the host's pause, reset and sound buttons work across the frame;
  - a frame scrolled off screen stops stepping and comes back without a burst;
  - there are no console errors.
- **Sound:**
  - the worklet loads from a Blob URL, with nothing fetched;
  - a click inside the frame starts sound, without `allow="autoplay"`;
  - five minutes of play never ran dry.
- **Saves:** the level picked is kept in the host's storage through the messages above, and a reload opens on it.

## Not done, or not checked

- **The widget itself.** Its name and description must say which player each PICO-8 widget uses. Start from
  Startside's `main` (WIDGET-142's widget, merged).
- **Gamepads and full screen in the frame.** A pad was tried on `shell.html`, not in a frame. A frame needs its
  page's leave for these (the iframe's `allow` attribute, e.g. `gamepad; fullscreen`); `frame.html` sets none. With
  `gamepad` allowed, side-08 reads the pad itself: the page must not also forward it as keys (above).
- **Other browsers.** Only Chrome was tried. Firefox and Safari remain, especially the Blob URL worklet in an
  opaque origin, starting sound from a gesture inside a frame, and from the `begin` hook.
- **Getting the code.** The source is at https://github.com/startside/side-08. Whether the widget takes it from
  there or as built files in `public/vendor/side08/` is still to decide.
- **The catalogue.** `catalogue/` doesn't exist yet: a person must confirm each cart's licence, or quote its
  author's words, before it ships.
  - Woodworm: which Creative Commons licence is still to confirm.
  - Moss Moss and Prism Planet: their authors' words are still to quote.
  - The carts are not in any repository; they are in `~/Dev/side-08-carts/` (`SIDE08_CARTS` points there).
- **Comparison with the official player.** `tools/report.mjs` writes a page per cart. The reference pictures come
  from each author's PICO-8 export on itch.io, taken by `tools/itch-shots.js` (December 4, 2026; PICO-8 0.2.7):
  - Woodworm: the same as side-08 from the shelf on (0 pixels); the title and the note differ only in the jar's
    random sawdust.
  - Moss Moss: only stars and the moss's growth differ, as the timing does.
  - Prism Planet: its "MUTE MUSIC" item was missing from side-08's pause menu: `menuitem(770, ...)` carries a button
    mask in its high byte, which side-08 refused. Fixed, as PICO-8 0.2.7 does it in the itch export: the high byte
    lists buttons that don't run the item (0x300: left and right), and a label without a callback keeps the
    callback (Moss Moss relies on it). The yellow ball is in another place from the title on: not yet explained.
- **Known differences:**
  - Two taps within one step (1/60 s) count as one press.
  - The pause menu: matched to PICO-8's web player pixel for pixel (Moss Moss's itch.io export, December 4, 2026),
    OPTIONS included. Guessed, not observed: the colour of a held key on CONTROLS, the darkening of colours the
    references don't show, BACK selecting OPTIONS, the menu reopening on CONTINUE. CONTROLS doesn't draw the web
    player's mouse arrow. A FULLSCREEN chosen with a gamepad can't enter full screen (browsers want a key, click or
    tap); with the keyboard it can.
  - A menu item's mask is checked against PICO-8 only for left and right (0x100, 0x200). Not observed: a mask on
    O or X (side-08 then neither runs the item nor closes the menu), and an item relabelled without the mask
    (side-08 drops the mask; Prism Planet relabels with it, Moss Moss's item has none).
- **Sound latency.** The queue is 100 ms or more. A page stall of about 100 ms or longer empties it once. Whether
  to raise it waits for a real `dryEvents` entry.

## Rules that carry over

- **Lexaloffle's site is for people.** No tool, script or widget of ours fetches from it. side-08 never takes a
  cart from the BBS.
- **Upstream proposals.** Anything sent to fake-08 needs the user's yes.
