# side-08: how work is done here

side-08 is a fork of fake-08 that runs PICO-8 carts in WebAssembly. The work follows a plan. Read it before doing
anything, even a small fix:

- [`docs/plans/wasm-runtime.md`](docs/plans/wasm-runtime.md): what to build, phase by phase, and the rules about
  Lexaloffle's site.
- [`docs/plans/wasm-runtime-agents.md`](docs/plans/wasm-runtime-agents.md): who builds what, and how work lands.
- [`docs/handoff-startside.md`](docs/handoff-startside.md): what exists now, what was proved, what is left.
- [`docs/handoff-agents.md`](docs/handoff-agents.md): for the next lead and its agents: where things stand, the open
  work in order, and the traps we fell into.

## Roles

- **One session leads.** It writes the agents' briefs, runs every proof itself, lands the work and tells the user
  what landed. **The lead writes no code**, not even a one-line fix: it briefs an agent. The lead may write docs
  and plans.
- **Agents build**, each from a brief, in its own branch or worktree.
- **`libs/z8lua`** is our fork, `startside/z8lua`, branch `side-08-next`: jtothebell's `z8lua-3ds-switch` with as few
  side-08 fixes on top as possible (its README says so). Its `origin` in a checkout may point at jtothebell's repository:
  push only to `startside/z8lua`, by URL, and only with the user's yes.
- **A new worktree has no `libs/z8lua`** (a submodule), and the sandbox refuses `git submodule update` from a
  local path. Brief agents to copy it from the main checkout (`rsync -a ~/Dev/side-08/libs/z8lua/ libs/z8lua/`)
  and never commit it.

## The carts outside the repo

Carts that are not ours are not committed. They live in `~/Dev/side-08-carts/`: Woodworm, Moss Moss and Prism
Planet (licences still to confirm), and more carts from their authors' GitHub repositories and free itch.io downloads, each batch listed
with its sources and licence evidence in a `README.md` (the folder's own, `priority-carts/`, `popular-carts/`). Kept
listings in `tools/expected/` cover the ones that load (most with `tools/scripts/smoke.txt`); carts split into
`#include` files (Elephant, Celeste Classic 2, POOM, Driftmania) don't load as they are. A cart's presence there is not catalogue admission. For all of them run the tools with `SIDE08_CARTS=~/Dev/side-08-carts`, and the page target with
`WOODWORM=~/Dev/side-08-carts/woodworm.p8.png` (the Makefile's and the proofs' default). Never commit them.
Carts written for a test go in `test/carts/`.

## How work lands (no asking, but no shortcuts)

Code is committed and merged **without asking the user** (the user, December 4, 2026). What lets it onto `main`:

1. **The proof**, run by the lead, not the agent's account of it. `make tests` passes, along with the phase's own
   proof (`tools/` and `platform/web` proofs, the kept listings in `tools/expected/`).
2. **A review by a fresh agent** that reads the diff against the plan, without the author's summary.
3. **The author fixes** what holds, and the proof runs again.
4. **Rebased on `main`, and it lands.**
5. **The user is told** what landed, the proof's output, and what could not be checked.

A failing proof, or a review finding the author can't settle, keeps the work off `main` and goes to the user.

## Core and page layer, never in one commit

The core (`source/`, `libs/`, `platform/web/api.h`, `api.cpp`, `webhost.cpp`, the native and wasm build rules) and the
page layer (`platform/web/*.js`, the frames, `tools/`) change in separate commits, never one commit touching both.
The core's commits are the ones that could go to fake-08, and the page layer is to move to a repository of its own
(`docs/plans/wasm-runtime.md`, open choices).

## Still needs the user's yes

- Pushing anywhere.
- Anything sent to fake-08 (upstream).
- Changing the plan's decisions (the reference player, the catalogue, the roles above).

## Fixed rules

- **Lexaloffle's site is for people.** No tool, script or agent fetches lexaloffle.com (the BBS, the manual, the
  embed). Every agent brief says so, and says no other web fetch without asking the lead.
- **The reference pictures** come from the cart author's own PICO-8 export on itch.io (`tools/itch-shots.js`), or
  from a person playing the embed.
- **Differences from the official player** are fixed in the core, each with a test in `test/`.
- **No AI attribution** in commits, PRs or issues.
- Commit messages follow the log: `area: what changed` (`core:`, `web:`, `tools:`, `docs:`).
