# side-08: handoff to Startside (phase 6)

December 4, 2026. side-08 is the PICO-8 player in WebAssembly built from a fork of fake-08. This file is for the
agents who build the second PICO-8 widget in Startside's repository. The plan's "Ready for Startside" section
(`docs/plans/wasm-runtime.md`) says what the widget is to be. This file says what exists now, what was proved, and
what is left.

## Where it is

- **side-08:** this repository, `main`. Today it is on this Mac only (`~/Dev/side-08`), with no remote of its own
  (`upstream` is fake-08, push disabled).
- **z8lua:** the submodule `libs/z8lua` comes from the fork https://github.com/startside/z8lua, branch `side-08`.
  The fork adds three fixes: an include, nested one-line `if`s, and `chr` with any number of arguments.

## Building

```
source ~/emsdk/emsdk_env.sh          # Emscripten 7.0.1
git submodule update --init
make -C platform/web all page        # into platform/web/dist/
```

The files a framed widget needs, from `platform/web/dist/`:

| File | Size | What it is |
| --- | --- | --- |
| `side08.single.js` | 911 KB | The runtime with the wasm inside (base64). A sandboxed frame can't fetch the `.wasm`, so use this, not `side08.js` + `side08.wasm`. |
| `saves.js` | 27 KB | Saves. Must run before `runtime.js`. |
| `runtime.js` | 31 KB | The official player's page API: `pico8_buttons`, `pico8_gpio`, `pico8_state`, `Module.pico8Reset()`, etc. |
| `worklet.js`, `audio.js` | 11 + 21 KB | Sound. Loaded after `runtime.js`. |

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
- **Hooks:** `side08Hooks = { beforeFirstStep, afterStep, hidden, sound, load }`.
  - `side08Runtime.crashed` is set after a wasm trap.
  - `load(rt, reason, info)` has `info.afterTrap`.
- **Loading a cart later:** `side08Runtime.load(urlOrBytes)`.
- **Diagnostics:** `side08Audio.stats()`, which has `dry` and `dryEvents`.
- **Not Lexaloffle's names:** `side08Saves.getAll/put` and `side08SavesOverMessages` are ours (an open choice in
  the plan).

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
- **Gamepads and full screen in the frame.** Untested. A frame may need its page's leave for these (the iframe's
  `allow` attribute, e.g. `gamepad; fullscreen`); `frame.html` sets none.
- **Other browsers.** Only Chrome was tried. Firefox and Safari remain, especially the Blob URL worklet in an
  opaque origin, and starting sound from a gesture inside a frame.
- **The catalogue.** `catalogue/` doesn't exist yet: a person must confirm each cart's licence, or quote its
  author's words, before it ships.
  - Woodworm: which Creative Commons licence is still to confirm.
  - Moss Moss and Prism Planet: their authors' words are still to quote.
  - The carts are not in any repository; they are in `~/Dev/side-08-carts/` (`SIDE08_CARTS` points there).
- **Comparison with the official player.** `tools/report.mjs` writes a page per cart. The reference pictures come
  from each author's PICO-8 export on itch.io, taken by `tools/itch-shots.js` (December 4, 2026; PICO-8 0.2.7):
  - Woodworm: the same as side-08 from the shelf on (0 pixels); the title and the note differ only in the jar's
    random sawdust.
  - Moss Moss: only stars and the moss's growth differ, as the timing does. The pause menu lacks OPTIONS (below).
  - Prism Planet: its "MUTE MUSIC" item was missing from side-08's pause menu: `menuitem(770, ...)` carries a button
    mask in its high byte, which side-08 refused. Fixed, as PICO-8 0.2.7 does it in the itch export: the high byte
    lists buttons that don't run the item (0x300: left and right), and a label without a callback keeps the
    callback (Moss Moss relies on it). The yellow ball is in another place from the title on: not yet explained.
- **Known differences:**
  - Two taps within one step (1/60 s) count as one press.
  - Woodworm's colours behind the pause menu have not been compared with the official player.
  - PICO-8 0.2.7's pause menu has an OPTIONS item (SOUND, VOLUME, CONTROLS, BACK) that side-08's doesn't: the
    player's own settings, which belong to the page or the widget. Every pause menu picture differs by that line.
  - A menu item's mask is checked against PICO-8 only for left and right (0x100, 0x200). Not observed: a mask on
    O or X (side-08 then neither runs the item nor closes the menu), and an item relabelled without the mask
    (side-08 drops the mask; Prism Planet relabels with it, Moss Moss's item has none).
- **Sound latency.** The queue is 100 ms or more. A page stall of about 100 ms or longer empties it once. Whether
  to raise it waits for a real `dryEvents` entry.

## Rules that carry over

- **Lexaloffle's site is for people.** No tool, script or widget of ours fetches from it. side-08 never takes a
  cart from the BBS.
- **Upstream proposals.** Anything sent to fake-08 needs the user's yes.
