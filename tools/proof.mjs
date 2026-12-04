#!/usr/bin/env node
// The stepper's proof (phase 5, side-08's half). Exits 1 on any failure.
//
//   node tools/proof.mjs        (needs make -C platform/web node)
//
//   1. Each test cart with its script: two runs of step.mjs, each its own
//      process, print the same listing byte for byte, and the same pictures.
//   2. A 30 fps cart draws on every other step, a 60 fps cart on every step.
//   3. check.mjs passes against freshly written kept listings, and against the
//      ones in tools/expected/; it fails (exit 1) when one hash in a kept
//      listing is altered, naming that frame and writing its picture.
//   4. The PNGs decode: signature, IHDR, CRCs, inflated pixels give the frame
//      back (its FNV-1a is the listing's hash), at x1 and x4.
//   5. A different seed draws differently (seedtest); a bad script is refused.
//
// Its files go to tools/out/proof/ (not committed).

import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng } from './lib/png.mjs';
import { fnv1a } from '../platform/web/test/driver.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const out = path.join(here, 'out/proof');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

let failures = 0;
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures++;
};
const node = (args) => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
const step = (args) => {
  const r = node([path.join(here, 'step.mjs'), ...args]);
  if (r.status !== 0) throw new Error(`step.mjs ${args.join(' ')}: exit ${r.status}\n${r.stderr}`);
  return r.stdout;
};
const frameLines = (listing) =>
  listing.split('\n').filter((l) => / fc \d+ frame \d+ hash /.test(l)).map((l) => {
    const [, s, fc, n, h, held] = /^step (\d+) fc (\d+) frame (\d+) hash (\w+) held (\S+)$/.exec(l);
    return { step: +s, fc: +fc, n: +n, hash: h, held };
  });

const carts = [
  ['test/carts/inputtest.p8', 'tools/scripts/inputtest.txt'],
  ['test/carts/musictest.p8', 'tools/scripts/musictest.txt'],
  ['test/carts/seedtest.rom', 'tools/scripts/seedtest.txt'],
];

// --- 1. two runs, the same listing and pictures ------------------------------------
console.log('# two runs give the same listing, byte for byte');
const listings = {};
for (const [cart, script] of carts) {
  const a = step([cart, script, '--out', path.join(out, 'run1', path.basename(cart)), '--frames', '1-40']);
  const b = step([cart, script, '--out', path.join(out, 'run2', path.basename(cart)), '--frames', '1-40']);
  const n = frameLines(a).length;
  check(a === b && n > 0, `${cart} + ${path.basename(script)}: ${n} frames, ${a.split('\n').length - 1} lines, identical`);
  const d1 = path.join(out, 'run1', path.basename(cart));
  const pics = readdirSync(d1).sort();
  const same = pics.every((f) => readFileSync(path.join(d1, f)).equals(readFileSync(path.join(out, 'run2', path.basename(cart), f))));
  check(same && pics.length >= 40, `${cart}: ${pics.length} pictures, identical over the two runs`);
  listings[cart] = a;
}

// --- 2. 30 fps: every other step; 60 fps: every step --------------------------------
console.log('# drawn frames by rate');
const plain = path.join(out, 'wait120.txt');
writeFileSync(plain, 'wait 120\n');
{
  const l = step(['test/carts/inputtest.p8', plain]);
  const f = frameLines(l);
  const every2 = f.length === 60 && f.every((x, i) => x.step === 2 * (i + 1) && x.fc === x.step && x.n === i + 1);
  check(l.includes('step 1 fps 30') && every2, `inputtest.p8 (30 fps): ${f.length} frames in 120 steps, at steps ${f[0]?.step}, ${f[1]?.step}, ... ${f.at(-1)?.step}`);
}
for (const cart of ['test/carts/seedtest.rom', 'test/carts/musictest.p8']) {
  const l = step([cart, plain]);
  const f = frameLines(l);
  const every1 = f.length === 120 && f.every((x, i) => x.step === i + 1 && x.n === i + 1);
  check(l.includes('step 1 fps 60') && every1, `${path.basename(cart)} (60 fps): ${f.length} frames in 120 steps, at steps ${f[0]?.step}, ${f[1]?.step}, ... ${f.at(-1)?.step}`);
}

// --- 3. check.mjs ------------------------------------------------------------------------
console.log('# check.mjs');
const kept = path.join(out, 'expected');
for (const [cart, script] of carts) {
  const r = node([path.join(here, 'check.mjs'), '--write', cart, script, '--expected', kept]);
  if (r.status !== 0) throw new Error(`check.mjs --write: ${r.stderr}`);
}
{
  const r = node([path.join(here, 'check.mjs'), '--expected', kept, '--out', path.join(out, 'check-ok')]);
  check(r.status === 0 && (r.stdout.match(/^ok /gm) ?? []).length === 3, `fresh kept listings: exit ${r.status}\n${r.stdout.trimEnd().replace(/^/gm, '       ')}`);
}
{
  const r = node([path.join(here, 'check.mjs')]);
  check(r.status === 0, `tools/expected/ (committed): exit ${r.status}\n${r.stdout.trimEnd().replace(/^/gm, '       ')}`);
}
{
  // Alter one hash (frame 20 of musictest) in the fresh kept listing.
  const f = path.join(kept, 'musictest.musictest.txt');
  const text = readFileSync(f, 'utf8');
  const line = text.split('\n').find((l) => / fc \d+ frame 20 hash /.test(l));
  const hash = / hash (\w+) /.exec(line)[1];
  const altered = hash.slice(0, 7) + (hash[7] === '0' ? '1' : '0');
  writeFileSync(f, text.replace(line, line.replace(hash, altered)));
  const picDir = path.join(out, 'check-fail');
  const r = node([path.join(here, 'check.mjs'), f, '--out', picDir]);
  const pic = path.join(picDir, 'musictest.musictest', 'frame-000020.png');
  let picOk = false;
  if (existsSync(pic)) {
    const { width, height, rgba } = decodePng(readFileSync(pic));
    picOk = width === 128 && height === 128 && fnv1a(rgba) === hash;
  }
  check(
    r.status === 1 && r.stdout.includes(`kept: ${line.replace(hash, altered)}`) && r.stdout.includes(`now:  ${line}`) && picOk,
    `one hash altered (frame 20: ${hash} -> ${altered}): exit ${r.status}, frame 20 named, its picture written and its hash ${hash}\n${r.stdout.trimEnd().replace(/^/gm, '       ')}`,
  );
}

// --- 4. PNGs decode and give the frame back ---------------------------------------
console.log('# PNG');
{
  const cart = 'test/carts/seedtest.rom';
  const f = frameLines(listings[cart]);
  const d = path.join(out, 'run1', path.basename(cart));
  let good = 0;
  for (const x of f.filter((x) => x.n <= 40)) {
    const file = readFileSync(path.join(d, `frame-${String(x.n).padStart(6, '0')}.png`));
    const ihdr = file.subarray(8, 33);
    const headOk =
      file.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) &&
      ihdr.toString('latin1', 4, 8) === 'IHDR' && ihdr.readUInt32BE(8) === 128 && ihdr.readUInt32BE(12) === 128 &&
      ihdr[16] === 8 && ihdr[17] === 2;
    const { rgba } = decodePng(file);
    if (headOk && fnv1a(rgba) === x.hash) good++;
  }
  check(good === 40, `seedtest.rom frames 1-40 at x1: ${good}/40 decode (signature, IHDR 128x128 8-bit RGB, CRCs, inflate) to the listing's hash`);

  const dx4 = path.join(out, 'x4');
  const l = step([cart, plain, '--out', dx4, '--frames', '7,60', '--x4']);
  const want = Object.fromEntries(frameLines(l).map((x) => [x.n, x.hash]));
  let ok4 = 0;
  for (const n of [7, 60]) {
    const { width, height, rgba } = decodePng(readFileSync(path.join(dx4, `frame-${String(n).padStart(6, '0')}.png`)));
    const small = Buffer.alloc(128 * 128 * 4);
    let blocksUniform = true;
    for (let y = 0; y < 512; y++) {
      for (let x = 0; x < 512; x++) {
        const s = (y * 512 + x) * 4;
        const d = ((y >> 2) * 128 + (x >> 2)) * 4;
        if (y % 4 === 0 && x % 4 === 0) rgba.copy(small, d, s, s + 4);
        else if (rgba.compare(small, d, d + 4, s, s + 4) !== 0) blocksUniform = false;
      }
    }
    if (width === 512 && height === 512 && blocksUniform && fnv1a(small) === want[n]) ok4++;
  }
  check(ok4 === 2, `--x4: frames 7 and 60 are 512x512, 4x4 blocks, and give the 128x128 frame's hash back`);
}

// --- 5. the seed, a bad script ---------------------------------------------------------
console.log('# seed and script errors');
{
  const a = frameLines(step(['test/carts/seedtest.rom', plain]));
  const b = frameLines(step(['test/carts/seedtest.rom', plain, '--seed', '0x20000']));
  const c = frameLines(step(['test/carts/seedtest.rom', plain, '--seed', '0x20000']));
  check(a[0].hash !== b[0].hash && JSON.stringify(b) === JSON.stringify(c), `seedtest.rom: seed 0x20000 draws ${b[0].hash}, not ${a[0].hash} (0x10000), and the same twice`);
  const bad = path.join(out, 'bad.txt');
  writeFileSync(bad, 'wait 3\njump 4\n');
  const r = node([path.join(here, 'step.mjs'), 'test/carts/inputtest.p8', bad]);
  check(r.status === 2 && r.stderr.includes("bad.txt:2: unknown command 'jump'"), `a bad script is refused: exit ${r.status}, ${r.stderr.trim()}`);
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
