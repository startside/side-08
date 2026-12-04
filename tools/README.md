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
| `report.mjs` | A page per cart: side-08's pictures beside a person's pictures of the embed, moment by moment |
| `itch-shots.js` | The reference pictures, in the browser, from the author's own PICO-8 export on itch.io (how to use it is at its top) |
| `report-proof.mjs` | The report's proof, on a test cart |
| `scripts/` | Input scripts: the repo's test carts, and Woodworm, Moss Moss and Prism Planet (carts outside the repo) |
| `expected/` | Kept listings (hashes) for those carts and scripts |
| `lib/` | `stepper.mjs` (the loop and the script), `png.mjs` (encode, decode), `cli.mjs`, `picture.mjs` (the report's reading of a person's picture) |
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
between two steps. Each command takes exactly its arguments (more are refused); a script may start with a BOM and
have CRLF line ends.

| Command | Meaning |
| --- | --- |
| `wait <n>` | n steps |
| `at <n>` | steps until n steps have been made since the start (an error if already past) |
| `hold <buttons>` | from now on, hold these buttons (and only these); `hold -` holds none |
| `release [buttons]` | stop holding these (all when none given) |
| `press <buttons> [n]` | hold them for n steps (default 1), then let them go; a button already held is no new press (a warning on stderr) and stays held after |
| `key <c>` | a key typed (`side08_set_key`): exactly one character (code point), or `enter`, `space`, `backspace`, `tab`; escapes: `\s` space, `\#` `#` (a bare `#` after a space starts a comment), `\\` backslash, `\t` tab, `\b` backspace, `\r` and `\n` both Enter (`"\r"`) |
| `type <text>` | one `key` per character, same escapes |
| `mouse <x> <y> [b]` | the mouse (`side08_set_mouse`): b is 1 left, 2 right, 4 middle |
| `moment <name>` | the current frame saved as `<name>.png` in the out folder, and listed; names are letters, digits, `. _ -`, each once, not starting `frame-` |
| `pause` / `resume` | `side08_set_paused(1)` / `(0)` |
| `reset` | `side08_reset()` |

Buttons are letters `L R U D O X M` (left, right, up, down, O, X, the menu bit), in one word or several (`OX`,
`L O`), or the words `left right up down menu`, or a number up to `0x7f` (`0x30`). `press M` opens the pause menu, as a page's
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

- The header: the cart and the script, each as its path relative to the repo when it is in the repo (symlinks
  resolved), else `carts:<file name>` (found again by `check.mjs` in the carts folders), with the first 16 hex digits
  of the file's SHA-256; the seed; `steps n` when given.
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

A kept listing is `step.mjs`'s listing, in `tools/expected/<cart file name>--<script name>.txt` (`-2`, `-3`... when
another pair has that name; a pair's file is found again by its header). Its header names the cart, the script and
the seed, so it replays by itself.

A cart (or script) outside the repo, such as Woodworm in `~/Dev/side-08-carts/`, is named `carts:<file name>`. `check.mjs`
looks for it by that name in the carts folders, `--carts <dir>` and the `SIDE08_CARTS` variable (several folders
joined by `:`; each searched three folders deep), and prefers the file whose SHA-256 is the header's. `--write`
refuses a file it couldn't find again that way.

```sh
node tools/check.mjs --write test/carts/inputtest.p8 tools/scripts/inputtest.txt   # keep (or update) it
node tools/check.mjs                                     # every kept listing
node tools/check.mjs tools/expected/inputtest.p8--inputtest.txt
SIDE08_CARTS=~/Dev/side-08-carts node tools/check.mjs --write ~/Dev/side-08-carts/woodworm.p8.png tools/scripts/woodworm.txt
node tools/check.mjs test/carts/inputtest.p8 tools/scripts/inputtest.txt
```

Options: `--carts dir`, `--expected dir` (instead of `tools/expected/`), `--out dir` (default `tools/out/check/`), `--scale n` /
`--x4`, `--max n` (lines and pictures shown, default 10).

Frames are compared by their number (a frame only kept, only now, or different), the other lines as a sequence (a
line added or dropped is that line only). Exit 0 when every listing checked matches; 1 when one differs: what
differs (kept and now), a note when the cart or the script changed since it was kept, and a picture of each
differing frame and moment as side-08 draws it now (`<out>/<kept name>/frame-<n>.png`, `moment-<name>.png`). A kept
listing whose cart or script isn't there is skipped (`skip <file>: cart not there`); exit 2 when nothing could be
checked, or on an error. The kept file holds hashes only: the picture of a frame as it was is the old
core's, to make by checking it out. A hash that moves is looked at, with its pictures, before `--write` accepts it.

Kept here: the repo's test carts, and the three carts of the report (Woodworm, Moss Moss, Prism Planet) by their
`carts:` names, hashes only. The carts and pictures of them are not committed. To check those three as well:

```sh
SIDE08_CARTS="$HOME/Dev/side-08-carts" node tools/check.mjs
```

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
5. Another seed draws differently and alike twice; bad scripts and flags are refused; a BOM, CRLF, `key \#`,
   `key \n` and a press of a held button do what this page says.
6. A listing over 64 KiB comes whole through a pipe.
7. The same inputs played through `tools/` and through `platform/web/test/driver.mjs` give the same hashes.
8. `check.mjs` with kept listings shorter, longer, with a line added, a moment moved, a cart missing, the
   `<cart> <script>` form, a script changed since, a cart outside the repo (`--carts`, `SIDE08_CARTS`).

`.gitattributes` keeps the kept listings, the scripts (LF) and `.p8` carts byte for byte, as their SHA-256 in the
headers needs.

## report.mjs: side-08 beside the embed, by eye

The reference is Lexaloffle's own player, as a cart's Embed code gives it. Lexaloffle's terms keep their site for
people, so **a person plays the embed** in their own browser and takes the pictures. No tool here loads, fetches or
drives it. The report puts the person's pictures beside side-08's, moment by moment.

```sh
node tools/report.mjs <cart> <script> [--out dir] [--seed bits]
SIDE08_CARTS="$HOME/Dev/side-08-carts" node tools/report.mjs --all      # or --all --carts <dir>
```

- `--out`: the report's folder; default `reports/<cart>/` (`reports/` is not committed). With `--all`: the folder
  holding one folder per cart, default `reports/`.
- `--all`: Woodworm (`woodworm.p8.png`), Moss Moss (`moss_moss.p8.png`), Prism Planet (`Prism Planet.p8.png`), found
  by file name in the carts folders (three deep, as `check.mjs` looks), each with its script
  `tools/scripts/{woodworm,moss_moss,prism_planet}.txt`; reports in `reports/{woodworm,moss_moss,prism_planet}/`.
- Exit 2 on an error, or when `--all` finds none of the three.

### The moments and what the person does

A report script is an ordinary `step.mjs` script (the same file `check.mjs` keeps hashes for). Two kinds of comment
lines carry the words for the person; `step.mjs` ignores them like any comment:

| Line | Meaning |
| --- | --- |
| `#: text` | how to reach the next `moment` in the embed, from the moment before (several lines join) |
| `#! text` | a note for the whole cart, shown at the top of the page |

The moments are screens a person reaches the same way in both players: the title, the first screen of play, a
named point further on, the pause menu. Each instruction says what to press and roughly how long to wait, and what
the screen then shows, so the person knows they're there. Neither player can be timed to a frame by a person, and
both seed their random numbers from the clock: things that move or sparkle differ even where the players agree.

### The folder

```
reports/<cart>/
  index.html            the page (inline CSS, relative pictures: opens as a file, nothing fetched)
  report.json           the same, for tools: per moment its status, the count and the pixels that differ
  side08/<moment>.png   side-08 at that moment, 4x
  embed/<moment>.png    THE PERSON'S: the embed at that moment (never written or removed by the tool)
  diff/<moment>-embed.png   the embed's screen as read, 4x
  diff/<moment>.png     the pixels that differ: magenta; side-08's frame in dim grey where they agree, 4x
```

The person saves each picture as `embed/<moment>.png` and runs the report again. The tool remakes `side08/` and
`diff/` each time, only in a folder it made or wrote a `report.json` in; any other `--out` with files in it is refused. Without a picture, the page shows a
"take this picture" box with the file name. Any file in `embed/` that no moment names is listed. The page itself says how to
take the pictures, in a private window or a fresh browser profile (a reload doesn't clear what a cart saved).

### Reading the person's picture

A screenshot of the page is fine: the tool finds the 128x128 screen in it. Where it can't be sure, it says so and
shows the pictures side by side, rather than give a count that may be wrong.

- Any PNG a screenshot tool writes (`lib/picture.mjs`: grey, RGB, palette, with alpha, 8 or 16 bits; not interlaced).
  Its colour chunks (`iCCP`'s profile name, `sRGB`, `gAMA`) are read and named on the page.
- **Where**, from shapes, not colours: side-08's neighbouring pixels that differ in colour should differ in the
  picture, and those beside them that are one colour should be one colour (within 30 of RGB). That holds through any
  colour profile. Every whole-number scale k is tried, from the largest that fits down to 1: every place on a sample
  of those pairs, then the best few hundred on all of them, at each block's centre and corners (a place off the grid
  by part of a block loses). It's taken only if, at that place, at least 80 % of side-08's changes of colour are in
  the picture, and 80 % of all the pairs agree; the k x k blocks next to a change of colour are one colour (at most 2
  and 2 % of them aren't); and some run of one colour, inside the screen, is narrower than 2k (one screen pixel). A
  scale that isn't a whole number, a smoothed picture, or a mostly dark screen read at the wrong scale fails these.
- **Colours**, through a map fitted on the picture: a 3x3 matrix in linear light (sRGB's curve, which Display P3
  shares) from the picture's colours to side-08's palette, by least squares over the distinct (picture colour,
  side-08 colour) pairs, refitted twice without the pairs it misses (real differences), pulled towards no change. A
  Display-P3 screenshot holds other values than the sRGB palette (read raw, thousands of pixels would differ); through
  the map they read as the palette. The map is refused (side by side only) when it fits less than 70 % of the screen
  or strays far from any profile; the page says how the colours were read. Each pixel is then the nearest of
  PICO-8's 32 colours (within 48); 98 % must be near one. Pixels differ when their PICO-8 colours differ.
- **The screen's edges**: where the screen's edge can't be told from the page around it (a black edge of the screen
  on a black page), or a window one screen pixel over agrees about as well, the page says "edge ambiguous" and gives
  the count one screen pixel over beside the count as placed: a whole screen drawn one pixel off can't hide behind a
  black border. The page asks for some of the page around the game screen in each picture.
- Side-08's frame chooses the place, so a picture of a quite different screen (another moment, an error) isn't
  aligned: it's shown side by side.
- Time: a whole screen (2880x1800) takes about 3 s per moment where the screen is found at 6x, and up to about
  12 s, at most about 20 s, where it isn't (every scale is tried); cropping close to the game screen is quicker.

### report-proof.mjs

```sh
node tools/report-proof.mjs
```

On `test/carts/inputtest.p8` with a script of three moments, written to `tools/out/report-proof/`:

1. The report is written; the HTML references only files in its folder that exist, has no script, stylesheet file
   or CSS `url()`, shows the placeholder for each moment, and carries the instructions and the note, escaped.
2. A fake picture of the embed from side-08's own frame (black as (0,0,0)), 3x, padded with a border of no PICO-8
   colour, as RGBA: read at 3x where it was put, 0 pixels differ, and the screen as read is the frame.
3. The same with 7 pixels changed, 5x, padded otherwise: 7 differ, those 7, and the marked picture is magenta at
   exactly those.
4. The moment without a picture keeps its placeholder.
5. At 2.5x: not aligned, said so, side by side, no difference picture. A file that isn't a PNG: unreadable. A
   picture named for no moment: listed.
6. The person's pictures are still there after the report is written again; `readPng` reads what `png.mjs` writes.
7. What must not give a wrong count: a dark frame at 1.25x and 1.5x is not aligned; the screen drawn one pixel off,
   on a black page and on a grey one, is flagged edge ambiguous with the count one pixel over. A Display-P3 picture
   (`test/carts/memgrowtest.p8`'s squares of all 16 colours, converted, with an `iCCP` chunk "Display P3"), which read
   raw would differ in thousands of pixels, reads with 0 differences, and with 7 pixels changed, 7; the page names
   the profile. A file in `embed/` that no moment names, PNG or not, is listed; a folder holding other files and no
   `report.json` is refused and left as it was.

## What the listing can't promise

- Anything a cart reads from the host's clock or date (`stat(90)`-`stat(95)`, the local date and time; the core has no `stat(80)`-`stat(85)`) is the machine's; a cart that draws it
  won't list the same twice.
- The hashes are side-08's own: a page that pulls its sound by its own clock draws differently for a cart that reads
  the sound's state (api.h).
