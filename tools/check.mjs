#!/usr/bin/env node
// Replays a cart with its script and compares the listing with the one kept in
// tools/expected/ (phase 5: "What passed is kept").
//
//   node tools/check.mjs                         every kept listing in tools/expected/
//   node tools/check.mjs <kept.txt>...           these kept listings
//   node tools/check.mjs <cart> <script>         the kept listing for this pair
//   node tools/check.mjs --write <cart> <script> [--seed bits] [--steps n]
//                                                keep (or update) the listing
//   options: --carts dir   where carts outside the repo are (also SIDE08_CARTS;
//                          several joined by ':'), found by name and sha256
//            --expected dir (instead of tools/expected/)
//            --out dir     pictures of what differs (default tools/out/check/)
//            --scale n | --x4, --max n (lines and pictures shown, default 10)
//
// A kept listing is step.mjs's output; its header names the cart and the script
// (repo-relative, or carts:<name> for a file outside the repo), the seed and the
// steps, so it replays by itself. Frames are compared by their number, the other
// lines as a sequence. Exit 0 when every listing checked matches; 1 when one
// differs (what differs listed, pictures written of the differing frames and
// moments as side-08 draws them now); 2 on an error, or when nothing could be
// checked (a kept listing whose cart or script isn't there is skipped).

import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { playFiles, parseSeed, parseSteps, shownPath, locate, cartsDirs, sha, ROOT } from './lib/stepper.mjs';
import { parseArgs, parseScale, writePicture, frameName, showFile } from './lib/cli.mjs';

const MAGIC = '# side-08 step listing';

const readLines = (f) => readFileSync(f, 'utf8').replace(/\n$/, '').split('\n');
const isKept = (p) => existsSync(p) && readFileSync(p, 'utf8').startsWith(MAGIC);

// The header's fields: cart, cartSha, script, scriptSha, seed, steps.
export function readHeader(lines, file) {
  const get = (key) => lines.find((l) => l.startsWith(`# ${key} `))?.slice(key.length + 3).split(' ');
  // A file's name may hold spaces ("carts:Prism Planet.p8.png"): the name is all before " sha256 ".
  const named = (key) => {
    const m = /^(.+) (sha256) (\S+)$/.exec(lines.find((l) => l.startsWith(`# ${key} `))?.slice(key.length + 3) ?? '');
    return m ? [m[1], m[2], m[3]] : undefined;
  };
  const cart = named('cart');
  const script = named('script');
  const seed = get('seed');
  if (lines[0] !== MAGIC || !cart || !script || !seed) throw new Error(`${file}: not a kept listing (no cart, script or seed line)`);
  return {
    cart: cart[0],
    cartSha: cart[2],
    script: script[0],
    scriptSha: script[2],
    seed: seed[0],
    steps: seed[1] === 'steps' ? Number(seed[2]) : 0,
  };
}

// A listing's parts: frames by number, moments by name, the other lines in order.
const FRAME = /^step \d+ fc \d+ frame (\d+) hash /;
const MOMENT = /^step \d+ moment (\S+) /;
export function parseListing(lines) {
  const frames = new Map();
  const moments = new Map();
  const events = [];
  for (const l of lines) {
    if (l.startsWith('#')) continue;
    const f = FRAME.exec(l);
    if (f) {
      frames.set(Number(f[1]), l);
      continue;
    }
    const m = MOMENT.exec(l);
    if (m) moments.set(m[1], l);
    events.push(l);
  }
  return { frames, moments, events };
}

// The lines of `a` not in `b` ('-') and of `b` not in `a` ('+'), in order: a
// longest common subsequence, after the common start and end are set aside.
export function diffLines(a, b) {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const A = a.slice(s, a.length - e);
  const B = b.slice(s, b.length - e);
  if (A.length * B.length > 4e6) return [...A.map((l) => ['-', l]), ...B.map((l) => ['+', l])];
  const L = Array.from({ length: A.length + 1 }, () => new Uint32Array(B.length + 1));
  for (let i = A.length - 1; i >= 0; i--) {
    for (let j = B.length - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < A.length || j < B.length) {
    if (i < A.length && j < B.length && A[i] === B[j]) {
      i++;
      j++;
    } else if (j >= B.length || (i < A.length && L[i + 1][j] >= L[i][j + 1])) out.push(['-', A[i++]]);
    else out.push(['+', B[j++]]);
  }
  return out;
}

// --- kept listings: their names --------------------------------------------------------

// The kept listing for a pair, found by its header; else a new name:
// <cart file name>--<script name without extension>.txt, -2, -3... when taken.
export function keptFileFor(dir, cartShown, scriptShown) {
  const existing = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.txt')).sort() : [];
  for (const f of existing) {
    try {
      const h = readHeader(readLines(path.join(dir, f)), f);
      if (h.cart === cartShown && h.script === scriptShown) return { file: path.join(dir, f), found: true };
    } catch {
      // not a kept listing
    }
  }
  const bare = (s) => path.posix.basename(s.replace(/^carts:/, ''));
  const base = `${bare(cartShown)}--${bare(scriptShown).replace(/\.[^.]*$/, '')}`;
  let name = `${base}.txt`;
  for (let k = 2; existing.includes(name); k++) name = `${base}-${k}.txt`;
  return { file: path.join(dir, name), found: false };
}

// --- write -------------------------------------------------------------------------------

async function write(cartPath, scriptPath, args, expected, dirs) {
  // Only what a replay finds again: the same file, by the name the header gives it.
  for (const [what, p] of [['cart', cartPath], ['script', scriptPath]]) {
    const shown = shownPath(p);
    const found = locate(shown, sha(readFileSync(p)), dirs);
    if (!found || realpathSync(found.file) !== realpathSync(p)) {
      throw new Error(
        `--write: the ${what} ${p} is outside the repo and isn't found again as ${shown}` +
          (found ? ` (${showFile(found.file)} is found first)` : '') +
          ': pass --carts <its folder> (or SIDE08_CARTS)',
      );
    }
  }
  const { lines } = await playFiles(cartPath, scriptPath, { seed: parseSeed(args.seed), steps: parseSteps(args.steps) });
  mkdirSync(expected, { recursive: true });
  const { file } = keptFileFor(expected, shownPath(cartPath), shownPath(scriptPath));
  writeFileSync(file, lines.join('\n') + '\n');
  console.log(`wrote ${showFile(file)} (${parseListing(lines).frames.size} frames)`);
}

// --- check -------------------------------------------------------------------------------

// 'ok', 'fail' or 'skip'. `files` gives the cart and script to use instead of the header's.
async function check(keptFile, args, dirs, files = {}) {
  const name = showFile(keptFile);
  const keptLines = readLines(keptFile);
  const h = readHeader(keptLines, name);
  const found = {};
  for (const what of ['cart', 'script']) {
    if (files[what]) {
      found[what] = { file: files[what], same: sha(readFileSync(files[what])) === h[`${what}Sha`] };
      continue;
    }
    found[what] = locate(h[what], h[`${what}Sha`], dirs);
    if (!found[what]) {
      const hint = h[what].startsWith('carts:') ? (dirs.length ? ' in the carts folders' : ' (no --carts or SIDE08_CARTS given)') : '';
      console.log(`skip ${name}: ${what} not there: ${h[what]}${hint}`);
      return 'skip';
    }
  }
  const max = Number(args.max ?? 10);
  const scale = parseScale(args);
  const outDir = path.join(args.out ?? path.join(ROOT, 'tools/out/check'), path.basename(keptFile, '.txt'));

  const kept = parseListing(keptLines);
  const pictures = [];
  const picture = (n, rgba) => {
    if (pictures.length < max) pictures.push(writePicture(outDir, n, rgba(), scale));
  };
  const { lines } = await playFiles(found.cart.file, found.script.file, {
    seed: parseSeed(h.seed),
    steps: h.steps,
    onFrame: ({ n, line, rgba }) => {
      if (kept.frames.get(n) !== line) picture(frameName(n), rgba);
    },
    onMoment: ({ name: m, line, rgba }) => {
      if (kept.moments.get(m) !== line) picture(`moment-${m}`, rgba);
    },
  });
  const now = parseListing(lines);

  const notes = [];
  if (!found.cart.same) notes.push(`the cart ${h.cart} changed since it was kept (sha256 now ${sha(readFileSync(found.cart.file))})`);
  if (!found.script.same) notes.push(`the script ${h.script} changed since it was kept`);

  // Frames by number.
  const frameDiffs = [];
  const numbers = [...new Set([...kept.frames.keys(), ...now.frames.keys()])].sort((a, b) => a - b);
  for (const n of numbers) {
    if (kept.frames.get(n) !== now.frames.get(n)) frameDiffs.push(n);
  }
  const onlyKept = frameDiffs.filter((n) => !now.frames.has(n));
  const onlyNow = frameDiffs.filter((n) => !kept.frames.has(n));
  const changed = frameDiffs.length - onlyKept.length - onlyNow.length;
  // The other lines as a sequence.
  const eventDiffs = diffLines(kept.events, now.events);

  const where = `(${h.cart}, ${h.script}, seed ${h.seed})`;
  if (!frameDiffs.length && !eventDiffs.length) {
    console.log(`ok   ${name}: ${kept.frames.size} frames ${where}`);
    for (const note of notes) console.log(`     note: ${note}`);
    return 'ok';
  }
  const summary = [
    changed && `${changed} frames differ`,
    onlyKept.length && `${onlyKept.length} frames only kept`,
    onlyNow.length && `${onlyNow.length} frames only now`,
    eventDiffs.length && `${eventDiffs.length} other lines differ`,
  ].filter(Boolean);
  console.log(`FAIL ${name}: ${summary.join(', ')} ${where}`);
  for (const note of notes) console.log(`     note: ${note}`);
  for (const n of frameDiffs.slice(0, max)) {
    console.log(`     frame ${n}`);
    console.log(`       kept: ${kept.frames.get(n) ?? '(none)'}`);
    console.log(`       now:  ${now.frames.get(n) ?? '(none)'}`);
  }
  if (frameDiffs.length > max) console.log(`     ... and ${frameDiffs.length - max} more frames (the last: ${frameDiffs.at(-1)})`);
  if (eventDiffs.length) {
    console.log('     other lines (- kept, + now):');
    for (const [k, l] of eventDiffs.slice(0, max)) console.log(`       ${k} ${l}`);
    if (eventDiffs.length > max) console.log(`       ... and ${eventDiffs.length - max} more`);
  }
  for (const p of pictures) console.log(`     picture: ${showFile(p)}`);
  return 'fail';
}

async function main() {
  const args = parseArgs(process.argv.slice(2), ['write', 'x4']);
  const expected = path.resolve(args.expected ?? path.join(ROOT, 'tools/expected'));
  const dirs = cartsDirs(args.carts);
  if (args.write) {
    if (args._.length !== 2) throw new Error('--write <cart> <script>');
    await write(args._[0], args._[1], args, expected, dirs);
    return 0;
  }
  let jobs;
  if (args._.length === 0) {
    jobs = existsSync(expected)
      ? readdirSync(expected).filter((f) => f.endsWith('.txt')).sort().map((f) => ({ file: path.join(expected, f) }))
      : [];
    if (!jobs.length) throw new Error(`no kept listings in ${showFile(expected)}`);
  } else if (args._.length === 2 && !isKept(args._[0])) {
    const [cart, script] = args._;
    const k = keptFileFor(expected, shownPath(cart), shownPath(script));
    if (!k.found) throw new Error(`no kept listing for ${shownPath(cart)} and ${shownPath(script)} in ${showFile(expected)}: write it with --write`);
    jobs = [{ file: k.file, files: { cart, script } }];
  } else {
    jobs = args._.map((f) => ({ file: f }));
  }
  const count = { ok: 0, fail: 0, skip: 0, error: 0 };
  for (const j of jobs) {
    try {
      count[await check(j.file, args, dirs, j.files)]++;
    } catch (e) {
      console.log(`error ${showFile(j.file)}: ${e.message}`);
      count.error++;
    }
  }
  if (jobs.length > 1) console.log(`${count.ok} ok, ${count.fail} failed, ${count.skip} skipped, ${count.error} errors`);
  if (count.error) return 2;
  if (count.fail) return 1;
  return count.ok ? 0 : 2;
}

// exitCode, not exit(): exit() would cut a piped stdout short.
main().then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    console.error(`check: ${e.message}`);
    process.exitCode = 2;
  },
);
