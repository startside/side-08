# tools

Node scripts that drive side-08's wasm build (phase 5, side-08's half). No npm packages: Node's standard library
only (PNG through `node:zlib`). They need the Node build:

```sh
source ~/emsdk/emsdk_env.sh
make -C platform/web node        # platform/web/dist/side08.node.js + .wasm
```

| File | What it does |
| --- | --- |
| `step.mjs` | Plays an input script on a cart, lists each drawn frame's hash, writes chosen frames and moments as PNG |
| `check.mjs` | Replays a cart and script and compares with the listing kept in `expected/` |
| `proof.mjs` | The proof: two runs alike, frames by rate, `check.mjs` passing and failing, PNGs decoding |
| `scripts/` | Input scripts for the repo's test carts |
| `expected/` | Kept listings (hashes) for those carts and scripts |
| `lib/` | `stepper.mjs` (the loop and the script), `png.mjs` (encode, decode), `cli.mjs` |
| `out/` | Pictures and the proof's files; not committed |

## step.mjs

```sh
node tools/step.mjs <cart> <script> [--out dir] [--frames list] [--scale n | --x4] [--seed bits] [--steps n]
```

- `<cart>`: `.p8`, `.p8.png`, or the 32 KiB ROM itself.
- `--out`: where pictures go; default `tools/out/<cart>/`.
- `--frames`: drawn frames to write as PNG, by their number in the listing: `5`, `3,10-20`, `all`. Written as
  `frame-000005.png`.
- `--scale n` or `--x4`: pictures scaled up, nearest neighbour; default 128x128.
- `--seed`: the raw 16.16 bits `srand()` takes; default `0x10000` (`srand(1)`). `clock` leaves the core's own
  seeding, which is not reproducible.
- `--steps n`: play at least n steps in all, after the script.

The listing goes to stdout, the names of the pictures written to stderr. Exit 2 on an error (a bad script, a file
that is not a cart).

### How it steps

As `api.h` says a page does, without the clock: one `side08_step()` per sixtieth of a second, for every cart (a 30
fps cart draws on every other step); the buttons set before each step; after each step the sound pulled on api.h's
**canonical schedule** (735 samples after every step that stepped and left the frame count even), so what a cart
sees of its sound (`stat(46)`-`stat(57)`) and so its frames are reproducible. Each run gets its own wasm instance,
the seed set before the cart loads.

### The script

One command a line; `#` starts a comment. Time moves only with `wait`, `at` and `press`; everything else happens
between two steps.

| Command | Meaning |
| --- | --- |
| `wait <n>` | n steps |
| `at <n>` | steps until n steps have been made since the start (an error if already past) |
| `hold <buttons>` | from now on, hold these buttons (and only these); `hold -` holds none |
| `release [buttons]` | stop holding these (all when none given) |
| `press <buttons> [n]` | hold them for n steps (default 1), then let them go |
| `key <c>` | a key typed (`side08_set_key`): one character, or `enter`, `space`, `backspace`, `tab`; `\s` is a space |
| `type <text>` | one `key` per character (`\s` for a space) |
| `mouse <x> <y> [b]` | the mouse (`side08_set_mouse`): b is 1 left, 2 right, 4 middle |
| `moment <name>` | the current frame saved as `<name>.png` in the out folder, and listed |
| `pause` / `resume` | `side08_set_paused(1)` / `(0)` |
| `reset` | `side08_reset()` |

Buttons are letters `L R U D O X M` (left, right, up, down, O, X, the menu bit), in one word or several (`OX`,
`L O`), or the words `left right up down menu`, or a number (`0x30`). `press M` opens the pause menu, as a page's
Enter would: api.h's menu-bit rule.

```
# Woodworm: the title, the instructions, the first screen of play
at 180
moment title
press X 2
at 300
moment instructions
press X 2
at 420
moment first_play
hold R
wait 40
release
at 600
moment later
```

### The listing

```
# side-08 step listing
# cart test/carts/inputtest.p8 sha256 5b851e33339b4bdc
# script tools/scripts/inputtest.txt sha256 0c2248787ed366a2
# seed 0x00010000
step 1 fps 30
step 2 fc 2 frame 1 hash 69d97d23 held -
...
step 18 fc 18 frame 9 hash 9cff5cbb held X
...
step 70 fc 70 frame 35 hash 4401d871 held M
step 70 paused 1
...
step 90 reset 1
step 98 moment after_reset frame 54 hash 69d97d23
end step 98 fc 8 frames 54
```

- The header: the cart and the script (paths relative to the repo when in it, else the file name; the first 16 hex
  digits of each file's SHA-256), the seed, `steps n` when given.
- A drawn frame (`side08_frame_drawn() == 1`): `step <s> fc <frame count> frame <n> hash <h> held <buttons>`. `s` is
  the step that drew it, counted from 1 since the run started (a reset doesn't restart it); `fc` is
  `side08_frame_count()` (0 again after a reset); `n` counts drawn frames since the run started, the number
  `--frames` takes; `h` is `side08_frame_hash()` (FNV-1a of the RGBA frame); `held` the buttons held for that step.
- Anything else is `step <s> <what>`, s being the steps made when it happened: `fps 30|60` when the cart's rate is
  first known (after a load or reset), `paused 0|1` when the pause menu opens or closes, `start_screen 1 error "..."`
  or `start_screen 2 shutdown` (and `start_screen 0` when back), `result <r>` when `side08_step()` returns something
  other than 1 (2: the cart's loop isn't running), `print "..."` for a cart's `printh()` (and the core's other
  stdout), `key`, `mouse`, `moment`, `set_paused <p> -> <state>`, `reset <r>`.
- The last line: `end step <steps> fc <frame count> frames <drawn>`.

## check.mjs: what passed is kept

A kept listing is `step.mjs`'s listing, in `tools/expected/<cart>.<script>.txt`. Its header names the cart, the
script and the seed, so it replays by itself.

```sh
node tools/check.mjs --write test/carts/inputtest.p8 tools/scripts/inputtest.txt   # keep (or update) it
node tools/check.mjs                                     # every kept listing
node tools/check.mjs tools/expected/inputtest.inputtest.txt
node tools/check.mjs test/carts/inputtest.p8 tools/scripts/inputtest.txt
```

Options: `--expected dir` (instead of `tools/expected/`), `--out dir` (default `tools/out/check/`), `--scale n` /
`--x4`, `--max n` (lines and pictures shown, default 10).

Exit 0 when the replay gives the kept listing line for line; 1 when it doesn't: the first differing lines (kept and
now), a note when the cart or the script changed since, and a picture of each differing frame as side-08 draws it now
(`<out>/<kept name>/frame-<n>.png`). The kept file holds hashes only: the picture of a frame as it was is the old
core's, to make by checking it out. A hash that moves is looked at, with its pictures, before `--write` accepts it.

Kept here: the repo's test carts only. Lexaloffle's carts and pictures of them are not committed.

## proof.mjs

```sh
node tools/proof.mjs
```

1. Each test cart with its script (`inputtest.p8`, `musictest.p8`, `seedtest.rom`): two runs of `step.mjs`, each its
   own process, give the same listing byte for byte, and the same pictures.
2. A 30 fps cart draws at steps 2, 4, ... 120 in 120 steps; a 60 fps cart at every step.
3. `check.mjs` passes against freshly written kept listings and against `tools/expected/`; with one hash altered it
   exits 1, names that frame, and writes its picture, whose pixels hash to the real value.
4. The PNGs decode (signature, IHDR, CRCs, inflated rows) to the frame: their FNV-1a is the listing's hash, at x1,
   and at x4 once the 4x4 blocks are folded back.
5. Another seed draws differently and alike twice; a bad script is refused.

## What the listing can't promise

- Anything a cart reads from the host's clock or date (`stat(90)`-`stat(95)`, the local date and time; the core has no `stat(80)`-`stat(85)`) is the machine's; a cart that draws it
  won't list the same twice.
- The hashes are side-08's own: a page that pulls its sound by its own clock draws differently for a cart that reads
  the sound's state (api.h).
