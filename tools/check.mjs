#!/usr/bin/env node
// Replays a cart with its script and compares the listing with the one kept in
// tools/expected/ (phase 5: "What passed is kept").
//
//   node tools/check.mjs                         every kept listing in tools/expected/
//   node tools/check.mjs <kept.txt>...           these kept listings
//   node tools/check.mjs <cart> <script>         the kept listing for this pair
//   node tools/check.mjs --write <cart> <script> [--seed bits] [--steps n]
//                                                (re)writes the kept listing
//   options: --expected dir (instead of tools/expected/)
//            --out dir (pictures of differing frames; default tools/out/check/)
//            --scale n | --x4, --max n (differing frames shown/pictured, default 10)
//
// A kept listing is step.mjs's output; its header names the cart, the script
// (repo-relative paths), the seed and the steps, so it replays by itself.
// Exits 0 when every listing matches, 1 when one differs (the first differing
// lines are listed and the pictures of differing frames written), 2 on errors.

import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { playFiles, parseSeed, shownPath, sha, ROOT } from './lib/stepper.mjs';
import { parseArgs, parseScale, writePicture, frameName, cartStem, showFile } from './lib/cli.mjs';

let EXPECTED = path.join(ROOT, 'tools/expected');
const MAGIC = '# side-08 step listing';

export const keptName = (cart, script) => `${cartStem(cart)}.${path.basename(script).replace(/\.[^.]*$/, '')}.txt`;
const isKept = (p) => existsSync(p) && readFileSync(p, 'utf8').startsWith(MAGIC);

// The header's fields: cart, cartSha, script, scriptSha, seed, steps.
function readHeader(lines, file) {
  const get = (key) => lines.find((l) => l.startsWith(`# ${key} `))?.slice(key.length + 3).split(' ');
  const cart = get('cart');
  const script = get('script');
  const seed = get('seed');
  if (!cart || !script || !seed) throw new Error(`${file}: not a kept listing (no cart, script or seed line)`);
  return {
    cart: cart[0],
    cartSha: cart[2],
    script: script[0],
    scriptSha: script[2],
    seed: seed[0],
    steps: seed[1] === 'steps' ? Number(seed[2]) : 0,
  };
}

async function write(cartPath, scriptPath, args) {
  const { lines } = await playFiles(cartPath, scriptPath, {
    seed: parseSeed(args.seed),
    steps: args.steps === undefined ? 0 : Number(args.steps),
  });
  mkdirSync(EXPECTED, { recursive: true });
  const file = path.join(EXPECTED, keptName(cartPath, scriptPath));
  writeFileSync(file, lines.join('\n') + '\n');
  console.log(`wrote ${showFile(file)} (${lines.filter((l) => l.includes(' fc ') && l.includes(' hash ')).length} frames)`);
}

// Returns true when the replay matches the kept listing.
async function check(keptFile, args) {
  const kept = readFileSync(keptFile, 'utf8').replace(/\n$/, '').split('\n');
  const h = readHeader(kept, keptFile);
  const cartPath = path.resolve(ROOT, h.cart);
  const scriptPath = path.resolve(ROOT, h.script);
  const name = path.relative(process.cwd(), keptFile);
  for (const [what, p] of [['cart', cartPath], ['script', scriptPath]]) {
    if (!existsSync(p)) throw new Error(`${name}: the ${what} ${h[what]} is not there`);
  }
  const max = Number(args.max ?? 10);
  const scale = parseScale(args);
  const outDir = path.join(args.out ?? path.join(ROOT, 'tools/out/check'), path.basename(keptFile, '.txt'));

  // Kept frame lines by frame number, to picture each differing frame as it is drawn.
  const keptFrames = new Map();
  for (const l of kept) {
    const m = / frame (\d+) hash /.exec(l);
    if (m && l.startsWith('step ') && l.includes(' fc ')) keptFrames.set(Number(m[1]), l);
  }
  const pictures = [];
  const { lines } = await playFiles(cartPath, scriptPath, {
    seed: parseSeed(h.seed),
    steps: h.steps,
    onFrame: ({ n, line, rgba }) => {
      if (keptFrames.get(n) !== line && pictures.length < max) {
        pictures.push(writePicture(outDir, frameName(n), rgba(), scale));
      }
    },
  });

  const notes = [];
  if (sha(readFileSync(cartPath)) !== h.cartSha) notes.push(`the cart ${h.cart} changed since it was kept`);
  if (sha(readFileSync(scriptPath)) !== h.scriptSha) notes.push(`the script ${h.script} changed since it was kept`);

  const diffs = [];
  const n = Math.max(kept.length, lines.length);
  for (let i = 0; i < n; i++) {
    if (kept[i] !== lines[i]) diffs.push(i);
  }
  if (!diffs.length) {
    console.log(`ok   ${name}: ${keptFrames.size} frames`);
    return true;
  }
  console.log(`FAIL ${name}: ${diffs.length} lines differ (${h.cart}, ${h.script}, seed ${h.seed})`);
  for (const note of notes) console.log(`     note: ${note}`);
  for (const i of diffs.slice(0, max)) {
    console.log(`     line ${i + 1}`);
    console.log(`       kept: ${kept[i] ?? '(none)'}`);
    console.log(`       now:  ${lines[i] ?? '(none)'}`);
  }
  if (diffs.length > max) console.log(`     ... and ${diffs.length - max} more`);
  for (const p of pictures) console.log(`     picture: ${showFile(p)}`);
  return false;
}

async function main() {
  const args = parseArgs(process.argv.slice(2), ['write', 'x4']);
  if (args.expected) EXPECTED = path.resolve(args.expected);
  if (args.write) {
    if (args._.length !== 2) throw new Error('--write <cart> <script>');
    await write(args._[0], args._[1], args);
    return 0;
  }
  let files;
  if (args._.length === 0) {
    files = existsSync(EXPECTED)
      ? readdirSync(EXPECTED).filter((f) => f.endsWith('.txt')).sort().map((f) => path.join(EXPECTED, f))
      : [];
    if (!files.length) throw new Error('no kept listings in tools/expected/');
  } else if (args._.length === 2 && !isKept(args._[0])) {
    const f = path.join(EXPECTED, keptName(args._[0], args._[1]));
    if (!existsSync(f)) throw new Error(`no kept listing ${shownPath(f)}: write it with --write`);
    files = [f];
  } else {
    files = args._;
  }
  let ok = true;
  for (const f of files) ok = (await check(f, args)) && ok;
  return ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`check: ${e.message}`);
    process.exit(2);
  },
);
