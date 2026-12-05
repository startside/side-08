# side-08: the widget team's feedback (phase 6, first round)

December 4, 2026. The team building Startside's second PICO-8 widget sent seven points after building on side-08
(`docs/handoff-startside.md`). This plan digests them: what side-08 does today (read in the source), what changes,
how it is proved, and who builds it. Nothing here is built yet. Work lands as `AGENTS.md` says.

## The seven points, in short

| # | They asked | Today | What we do |
| --- | --- | --- | --- |
| 1 | The host decides when the player starts | `runtime.js` makes the module and starts its loop as soon as it loads | A held start: nothing made, nothing run, until `begin(cart)` |
| 2 | A real stop | Only the pause menu; the loop and the sound go on | `suspend()` / `resume()`: no animation frames, the sound context suspended |
| 3 | Cancel a pending start | `load()` calls overlap: an older one can finish after a newer one | The newest call wins; an older one resolves `false` and never loads |
| 4 | Carts as base64 text | A string is a URL; bytes are bytes | `{ base64: '…' }` accepted wherever a cart is |
| 5 | What the host's storage must guarantee | Not said | A paragraph in `saves.js`'s header |
| 6 | Tab never goes to a cart | In devkit mode Tab is typed into the cart and kept from the page | Tab is never taken: it always moves the focus |
| 7 | A stale pointer in the handoff | "start from branch `camille-405-pico8`", already merged | Fixed in the handoff |
| 8 | `ready` rejects when the wasm fails to start (second round) | `ready` never rejects: it resolves with `module: null` | It rejects with the error |

All of it is in the page layer (`platform/web/`: `runtime.js`, `audio.js`, `saves.js`, `frame.html`). The core and
`api.h` don't change.

## 1. A held start

**Today.** `runtime.js` ends with `rt.ready = start()`: it makes the module (compiles and runs the wasm,
`side08_init()`), loads the first cart if one is set, calls the `beforeFirstStep` hooks, and starts the
`requestAnimationFrame` loop. The widget wrote `startside-setup.js` to hold all of that back until the person
presses ▶.

**Change.** A new setting, read when `runtime.js` runs:

```
Module.side08Start = 'held'     // default 'auto': today's behaviour, unchanged
```

When held:
- `runtime.js` sets up its globals (`pico8_state`, `pico8_buttons`…), `window.side08Runtime` and the page API,
  and nothing else. No module is made, no wasm is compiled or run, no listener is attached, no loop turns.
- `side08Runtime.begin(cart)` starts it all with that cart: it makes the module, loads the cart, calls the
  `beforeFirstStep` hooks, and starts the loop. It returned `rt.ready`; since `fc4da91` (December 5, 2026) it resolves
  with it, and rejects when that first cart can't be loaded while `ready` resolves.
- `side08Runtime.ready` stays pending until `begin()` is called. (It already never rejects.)
- A second `begin()` is a `load()` (point 3's rule applies).
- `Module.side08Cart` and `_cartdat` are ignored when held: the cart comes with `begin()`.

`load()` called before `begin()` in held mode is an error that says to call `begin()`. Audio and saves need no
change: they already wait for the first gesture and for `beforeFirstStep`.

**No ahead-of-time compile** (decided with the widget team, December 4, 2026). A held runtime compiles nothing
before `begin()`. We measure ▶ on a phone first. If a compile ahead of time is ever added, it is the host's choice
and off by default: a page may hold several widgets, each with a cover, and the widget promises that no wasm runs
before ▶.

## 2. Suspend and resume

**Today.** `pico8SetPaused(1)` opens the pause menu: the loop goes on, the menu is drawn, the sound worklet keeps
running (silent). When the page is hidden or the canvas leaves the viewport, the browser stops the animation
frames, but nothing is suspended when the widget only covers the canvas.

**Change.** Two calls on `side08Runtime`:
- `suspend()`: no more animation frames (`cancelAnimationFrame`), no steps, no drawing. The cart is not paused:
  its memory, its frame count and `pico8_state.is_paused` are untouched, and nothing is drawn over it. A new hook,
  `suspend(rt)`, is called: `audio.js` suspends its `AudioContext` (`ctx.suspend()`) and `saves.js` writes every
  key waiting, as it does when the page is hidden. `pico8_state.side08_suspended` becomes 1.
- `resume()`: the `resume(rt)` hook (`audio.js`: `ctx.resume()`), then the loop again. The time away is dropped,
  not caught up, as after a hidden page (the next step's `info.dropped` says how much).
- Both are idempotent. `suspend()` before the first step (or while held) makes the first step wait for `resume()`.
- Keys and buttons held when suspending are released, as when the window loses focus.

**To check in the browsers.** That `ctx.resume()` works without a new gesture once the context ran (Chrome yes;
Safari, inside a sandboxed frame, to try). If it doesn't, `resume()` leaves the sound to the next gesture, as at
the start, and says so in `system_messages`.

## 3. Cancelling a pending start

**Today.** `load(src)` awaits the module, then fetches or decodes the cart, then loads it. Two calls in flight
finish in their own order: if the person ejects or changes the cart while one is pending, the older cart can load
after the newer one, and run unseen.

**Change.** The newest request wins:
- Every `load()` and `begin()` takes a number when it is called. Before loading the bytes, a call checks that it is
  still the newest; if not, it loads nothing and resolves to `false`.
- `load(src, { signal })` also takes an `AbortSignal`: aborted before the bytes load, it rejects with an
  `AbortError` and loads nothing. Aborted after, it does nothing (the cart is already running; the host suspends
  or loads another).
- Ejecting a cart: `suspend()` (point 2). There is no `unload()`: the core always has a cart or its start screen.
  If the widget needs the screen cleared on eject, it hides the canvas.

## 4. Carts as base64

**Today.** A string is a URL to fetch; bytes are a `Uint8Array`, an `ArrayBuffer` or an array of numbers.
`frame.html` inlines the cart as bytes.

**Change.** Anywhere a cart is accepted (`Module.side08Cart`, `begin()`, `load()`), `{ base64: 'iVBORw0…' }` is a
cart too, decoded by `runtime.js` (`atob`, or `Uint8Array.fromBase64` where it exists). A `data:` URL keeps working
as a URL. A plain string is still a URL: an object, not a guess, says it is base64. `frame.html` switches to it, so
the reference host does what Startside does.

## 5. What the host's storage must guarantee

**Today.** `saves.js` describes the `getAll` / `put` functions and messages, but not what the host must do with
them.

**Change.** A paragraph in `saves.js`'s header (and in the handoff):
- `getAll()` returns every key that any `put()` has written, from every copy of the widget, on any page.
- Keep one record per key and list the saves by reading those records (a key prefix, a store or a table of their
  own). Don't keep a separate list of keys that each copy reads, changes and writes back: two copies writing at
  once lose a key from the list. (Found by the widget team with two copies on one page.)
- Two copies of the same cart write the same key: the last `put()` wins, a whole text at a time. That is enough;
  side-08 never merges.

No code change. The saves proof gains a case: two runtimes on one page with a host that keeps one record per key;
both keys come back.

## 6. Tab

**Today.** In devkit mode (`0x5f2d` bit 0) every key typed goes to the cart, Tab included as `"\t"`, and the page
doesn't get it, so the focus can't leave the game: a keyboard trap.

**Change.** Tab, with or without Shift, is never taken: it is not typed into the cart, its default is not prevented,
and the focus moves as on any page. Escape is left alone too (the runtime doesn't use it). A cart that reads `"\t"`
from `stat(31)` doesn't get it on side-08: listed under the handoff's known differences.

No key filter for the host for now: Tab was the only key they needed, and a page can already stop a key in the
capture phase before `runtime.js` sees it. We add one if a second case comes.

## 7. The handoff

The handoff's "Not done" list says to start from `camille-405-pico8`; that branch is merged. The line becomes "Start
from Startside's `main` (WIDGET-142's widget, merged)". Done by the lead, now.

## 8. `ready` rejects when the player can't start

Asked in the widget team's second round: their widget showed a blank screen because `ready` resolved with
`module: null` when the wasm failed to start.

**Today.** `ready` never rejects. When the module can't be made (no `side08.js`, the wasm doesn't compile or
instantiate, `side08_init()` fails), `start()` says so in `system_messages` and resolves with `rt`.

**Change.** `ready` (and `begin()`, which returns it) rejects with that error. Everything else keeps resolving: a
first cart that isn't a cart, or a URL that can't be read, is still said in `system_messages` and the runtime runs
with no cart, ready for `load()`; a `beforeFirstStep` hook that fails still doesn't block. The header's description
of `ready` changes to match.

## Who builds it

`runtime.js` is changed by one agent only, so the four changes to it don't collide.

| Agent | Points | Owns | Its proof |
| --- | --- | --- | --- |
| **J runtime** | 1, 2 (the loop), 3, 4, 6, 8 | `runtime.js`, `frame.html`, `test/page-proof.mjs` | `make -C platform/web page-proof` with new cases. Held: no module made, no hook called, no frame requested until `begin()`; then the cart runs. Suspend: no frame requested and no step while suspended; resume drops the time away. Two overlapping `load()`s: only the newer cart runs, the older resolves `false`; an aborted one rejects and loads nothing. `{base64}` loads the same cart as its bytes (same frame hash). Tab in devkit mode: not typed, default not prevented; other keys as before. A factory that throws, or an init that fails: `ready` (and `begin()`) rejects with the error; a first cart that isn't a cart still resolves. Today's cases all pass unchanged (`'auto'` is today's behaviour). |
| **K sound and saves** | 2 (the hooks), 5 | `audio.js`, `saves.js`, their proofs | After J (the two new hooks). `make -C platform/web audio-proof`: `suspend` suspends the context, `resume` resumes it, no samples asked while suspended. `make -C platform/web saves-proof`: `suspend` writes every waiting key; two runtimes, one-record-per-key host, both keys back. |

Then the lead, in Chrome, with `frame.html` (one browser at a time): held until ▶, suspend behind a cover (no
animation frames: the Performance panel), resume with sound, eject during a pending start, Tab leaving Woodworm.
Firefox and Safari stay on the handoff's list.

The handoff gets a section for the widget team: the new calls, and which part of `startside-setup.js` and of their
guards they can remove.

## Decided (the widget team, through the user, December 4, 2026)

- Tab: never given to a cart (WCAG 2.1.2). No cart they know of needs it.
- No ahead-of-time compile; if one comes later, the host's choice, off by default. Measure ▶ on a phone first.
- The names stand: `Module.side08Start = 'held'`, `begin(cart)`, `suspend()` / `resume()` (distinct from
  `pico8SetPaused`: no menu, the cart's state kept, no catch-up burst on resume), `load({ base64 })` and the first
  `begin({ base64 })`.
- `ready` rejects when the wasm fails to start (point 8).
