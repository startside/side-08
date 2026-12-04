# side-08: who builds what (the agents)

December 4, 2026. How the phases of [`wasm-runtime.md`](wasm-runtime.md) are split between agents: which run one
after the other, which side by side, what each one owns and what proves its work. The plan says what to build; this
says in what order and by whom.

## The shape

One session leads. It writes each agent's brief, runs every proof itself, lands the work and tells the user what
landed. It writes no code. Eight agents do the building, up to four at a time.

```
lane 1   A1 gate ─▶ A2 the C side ─┬─▶ D page ─┬─▶ F sound ─┬─▶ H compare ─▶ one agent per difference
lane 2   B core, three changes ────┘           └─▶ G saves ─┤
lane 3                             └─▶ E stepper ───────────┤
lane 4   C export: only if a reference a tool may drive comes
```

Three rules decide the order:

- **Phase 1 is the gate.** It is the phase that can fail, so its first half (A1) answers one question before much is
  spent: do the core and z8lua compile for the browser and step a cart. Only B runs beside it, because B's work is
  worth having either way: three core changes, tested natively.
- **All the C++ is written once, early.** A2 delivers our host and the C functions of every phase, sound and saves
  included, in a header that then stays as it is. From there the agents write JavaScript against it and can work side
  by side; one that needs the header changed asks the lead.
- **One browser at a time.** This Mac is short of memory. Agents prove what Node and the native build can prove; the
  proofs that need a browser are run by the lead, one after the other.

## The agents

| Agent | Phase | Starts after | Owns | Its proof |
| --- | --- | --- | --- | --- |
| **A1 gate** | 1, first half | the plan is on `main` | `platform/web/Makefile`, `api.cpp`, `webhost.cpp` (from `test/stubhost.cpp`) | Node loads `side08.wasm`, loads a test cart, steps 60 times, and the frame's hash equals the native build's |
| **A2 the C side** | 1, the rest, and the C++ of 2, 3, 4 | A1 (the same agent, a second brief) | the same files, `platform/web/api.h`, test carts | Native and in Node: the seed holds through a reset; a 30 fps cart's `time()` is 1 after 60 steps and it counts every press, one landing on an empty step included; the menu bit toggles the pause menu once; a save's text goes in before the first step and comes back the same; the sound fills any number of samples asked |
| **B core** | 2's core changes | the plan is on `main` | `source/`, `test/` | `make tests` passes with a new test for each: a 32,768-byte ROM loads (`Cart(bytes, size)`); `extcmd("reset")` and "reset cart" restart a cart loaded from memory; the two exit items are hidden for a host with no cart list |
| **C export** | the reference, and 5's frame by frame check | a reference a tool may drive is here: a cart exported by PICO-8, or Lexaloffle's leave for the embed | the reference section of `wasm-runtime.md` | Written there: where an export sets `_cartname` and `_cartdat`; whether the official player's clock can be held frame by frame; what its IndexedDB store holds |
| **D page** | 2 | A2 and B | `platform/web/runtime.js`, `shell.html` | In Node, with a clock it is handed: sixty steps a second whether the display draws 50, 60 or 120 frames. In a browser: Woodworm starts from `_cartdat` and from its `.p8.png`, the shell's buttons and the pause menu's |
| **E stepper** | 5, side-08's half | A2 | `tools/` | Node plays an input script on `side08.wasm` and lists each drawn frame's hash, and writes any frame as a picture; two runs give the same list |
| **F sound** | 3 | D | `platform/web/audio.js`, `worklet.js` | In Node, with a clock it is handed: the queue holds its 100 ms over ten minutes at 59.94 and at 60 steps a second. In a browser: five minutes of Woodworm, the queue never dry |
| **G saves** | 4 | D | `platform/web/saves.js` | In Node: a page function that answers late is awaited before the first step; a cart saving on every frame writes once a second. In a browser: Woodworm's progress survives a reload, with the page's functions and with IndexedDB |
| **H compare** | 5 | D, E | `tools/` | A report per cart: side-08's pictures at the cart's listed moments, with a place for the pictures a person takes of the embed at the same moments; side-08's hashes kept in `tools/expected/` for later changes. Frame by frame, with each differing frame marked, only after C |

`runtime.js` is D's. It calls sound and saves through two lines D leaves in the loop (after each step, when the page
is hidden), so F and G add their own files and don't edit D's.

**Every browser proof runs twice**: in `shell.html`, and in `platform/web/frame.html`, which hosts the runtime as
Startside hosts a framed widget (the plan's "Ready for Startside"). D writes `frame.html` with its own proof; F and
G prove theirs in it too. A1 builds both forms, two files and `side08.js` alone with the wasm inside, so D can use
whichever the frame lets load.

After H, each difference in its report is one agent's work: a fix in the core with its test in `test/`. Differences
in separate parts of the core (drawing, sound, Lua) run side by side; two in the same file run one after the other.

Phase 6, the Startside widget, is planned and built in Startside's repository once G's work is on `main` and proved
in `frame.html`: a copy of `pico8.swa.html` on our runtime, beside the first.

## What every brief carries

An agent starts knowing nothing of this conversation, so its brief is the phase's detailed plan, written when the
phase starts:

- The goal in a sentence, and the part of `wasm-runtime.md` it comes from, "What the core expects of its host"
  included.
- The files it owns, and that everything else is read only: `source/` and `libs/` for all but B, `platform/web/api.h`
  for all but A2.
- Its proof, as commands that pass or fail.
- What to do when stuck: stop and say what was found. No way around a failing proof, no change to another agent's
  files.
- What to send back: what changed, the proof's output, what it could not check.

## Where they work

Each agent has a worktree of its own (`~/Dev/side-08-<name>`, a branch `<name>` from `main`, with
`git submodule update --init` for z8lua and its own build). It commits on its branch: that is how its work is handed
over and read.

B made four commits, one a change, each able to stand alone (the three changes, and the `<cstdlib>` include that
Emscripten needed): they are the candidates for fake-08, proposed only with the user's yes. The menu commit also
fixes breadcrumbs, which never showed upstream, because its test needs them.

## How work lands

Code is committed and merged without asking (the user, December 4, 2026: "code should land (commit/merge) in
autonomy"). What lets a branch onto `main` is its proof and its review, in this order:

1. **The lead runs the proof** in the agent's worktree. The agent's own account of it is not the proof.
2. **A fresh agent reads the diff** against the plan, without the author's summary, and lists what is wrong.
3. **The author fixes** what holds (the same agent, so it keeps what it learned), and the proof runs again.
4. **The branch is rebased on `main` and lands**, `make tests` passing on the result. Agents still at work rebase
   before their own landing.
5. **The user is told** what landed: the proof's output, and what could not be checked.

A proof that fails, or a review finding the author can't settle, keeps the branch off `main` and goes to the user.

F and G land one after the other, F first; G's proof runs again on top of F.

## What waits on the user

- **The reference, played by a person.** It is Lexaloffle's embed (the user, December 4, 2026), and their terms keep
  it for people: for each cart, a person plays it in their browser and takes the pictures H's report has a place for.
- **A reference a tool may drive**, for the frame by frame comparison: a cart exported by PICO-8, or Lexaloffle's
  leave to drive the embed. Without one, C doesn't start and the comparison stays by eye.
- **The catalogue's carts.** A person reads each cart's licence, or its author's words, on its page and downloads
  the file: no script of ours reaches Lexaloffle's site.
- **What only a person can check**: playing Woodworm (D), the music in time by ear (F). The work lands on what the
  proofs show, and these are listed as not checked until the user has tried.
- **Anything sent to fake-08.** Each proposal needs the user's yes.
- **Woodworm's licence**, before anything ships. It holds nothing up.

Three choices in the plan are built as it has them, and can still be changed: the exit items hidden (B), the save
functions' shape (A2, then G), what a cart's error shows (D).

## If the gate fails

A1 stops and reports what does not compile or run, with the errors. The plan's "What could stop it" names the likely
one: z8lua's exceptions under Emscripten. B's three changes still stand, natively; nothing else has started.
