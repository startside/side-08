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
//   5. A different seed draws differently (seedtest); bad scripts and flags are
//      refused; a BOM, CRLF, key \#, key \n, a press of a held button.
//   6. A listing over 64 KiB comes whole through a pipe (spawnSync).
//   7. The same inputs through tools/ and through platform/web/test/driver.mjs
//      give the same drawn steps and hashes.
//   8. check.mjs: kept listings shorter, longer, with a line added (only what
//      differs is listed), a moment moved (its picture), a missing cart (skipped;
//      exit 2 when nothing else is checked), the <cart> <script> form, a script
//      changed since (a note), a cart outside the repo (--carts, SIDE08_CARTS).
//
// Its files go to tools/out/proof/ (not committed).

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, mkdirSync, existsSync, readdirSync, mkdtempSync, copyFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng } from './lib/png.mjs';
import { fnv1a, run } from '../platform/web/test/driver.mjs';
import { createModule } from './lib/stepper.mjs';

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
const node = (args, env) => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', env: { ...process.env, SIDE08_CARTS: '', ...env } });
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
  const f = path.join(kept, 'musictest.p8--musictest.txt');
  const text = readFileSync(f, 'utf8');
  const line = text.split('\n').find((l) => / fc \d+ frame 20 hash /.test(l));
  const hash = / hash (\w+) /.exec(line)[1];
  const altered = hash.slice(0, 7) + (hash[7] === '0' ? '1' : '0');
  writeFileSync(f, text.replace(line, line.replace(hash, altered)));
  const picDir = path.join(out, 'check-fail');
  const r = node([path.join(here, 'check.mjs'), f, '--out', picDir]);
  const pic = path.join(picDir, 'musictest.p8--musictest', 'frame-000020.png');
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

// --- 5. the seed, scripts ----------------------------------------------------------------
console.log('# seed and scripts');
{
  const a = frameLines(step(['test/carts/seedtest.rom', plain]));
  const b = frameLines(step(['test/carts/seedtest.rom', plain, '--seed', '0x20000']));
  const c = frameLines(step(['test/carts/seedtest.rom', plain, '--seed', '0x20000']));
  check(a[0].hash !== b[0].hash && JSON.stringify(b) === JSON.stringify(c), `seedtest.rom: seed 0x20000 draws ${b[0].hash}, not ${a[0].hash} (0x10000), and the same twice`);

  const refused = [
    ['wait 3\njump 4\n', ":2: unknown command 'jump'"],
    ['wait 3 4\n', ':1: wait: usage'],
    ['key ab\n', ':1: key: one character'],
    ['hold 0x80\n', ':1: buttons 0x80'],
    ['moment a\nmoment a\n', ":2: moment: 'a' is already a moment"],
    ['moment frame-1\n', ":1: moment: 'frame-' names"],
    ['reset now\n', ':1: reset: usage'],
  ];
  for (const [text, want] of refused) {
    const bad = path.join(out, 'bad.txt');
    writeFileSync(bad, text);
    const r = node([path.join(here, 'step.mjs'), 'test/carts/inputtest.p8', bad]);
    check(r.status === 2 && r.stderr.includes(want), `refused, exit ${r.status}: ${JSON.stringify(text)} -> ${r.stderr.trim()}`);
  }
  for (const [flag, v] of [['--steps', '12x'], ['--seed', '0x100000000']]) {
    const r = node([path.join(here, 'step.mjs'), 'test/carts/inputtest.p8', plain, flag, v]);
    check(r.status === 2 && r.stderr.includes(flag), `refused, exit ${r.status}: ${flag} ${v} -> ${r.stderr.trim()}`);
  }
  // A BOM and CRLF are taken; \# is '#', \n is Enter ("\r"); pressing a held button warns and keeps it held.
  const good = path.join(out, 'good.txt');
  writeFileSync(good, '\uFEFFkey \\#\r\nkey \\n\r\nhold O\r\npress O 2\r\nwait 2\r\n');
  const r = node([path.join(here, 'step.mjs'), 'test/carts/inputtest.p8', good]);
  const l = r.stdout;
  check(
    r.status === 0 && l.includes('step 0 key "#"') && l.includes('step 0 key "\\r"') && r.stderr.includes('good.txt:4: press: O already held') &&
      frameLines(l).at(-1).held === 'O',
    `BOM and CRLF taken, key \\# is "#", key \\n is "\\r", press of a held O warns and O stays held`,
  );
}

// --- 6. a long listing through a pipe ---------------------------------------------------------
console.log('# a long listing through a pipe');
{
  const r = spawnSync(process.execPath, [path.join(here, 'step.mjs'), 'test/carts/musictest.p8', plain, '--steps', '3000'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 << 20,
  });
  const lines = r.stdout.trimEnd().split('\n');
  check(
    r.status === 0 && lines.at(-1) === 'end step 3000 fc 3000 frames 3000' && r.stdout.length > 65536,
    `musictest.p8 --steps 3000 through spawnSync: ${r.stdout.length} bytes, last line '${lines.at(-1)}'`,
  );
}

// --- 7. the same inputs through tools/ and through platform/web/test/driver.mjs -------------
console.log('# tools/ and driver.mjs agree');
{
  const held = (s) => (s === 11 ? 0x10 : s >= 30 && s < 50 ? 0x20 : s >= 70 && s < 73 ? 0x05 : s === 90 ? 0x30 : 0);
  const N = 120;
  let toolsScript = '';
  let driverScript = 'init\nseed 65536\nload test/carts/inputtest.p8\n';
  for (let s = 1; s <= N; s++) {
    toolsScript += `hold ${held(s)}\nwait 1\n`;
    driverScript += `buttons ${held(s)}\nstep_audio 1\nframe_drawn\nhash\n`;
  }
  const f = path.join(out, 'inputs.txt');
  writeFileSync(f, toolsScript);
  const viaTools = frameLines(step(['test/carts/inputtest.p8', f])).map((x) => `${x.step} ${x.hash}`);
  const m = await createModule([]);
  const d = run(m, driverScript, root);
  const viaDriver = [];
  for (let s = 1, i = d.indexOf('step 1'); s <= N; s++, i += 3) {
    if (d[i + 1] === 'frame_drawn 1') viaDriver.push(`${s} ${d[i + 2].slice(5)}`);
  }
  const differ = new Set(viaTools.map((x) => x.split(' ')[1])).size;
  check(
    viaTools.length === 60 && JSON.stringify(viaTools) === JSON.stringify(viaDriver),
    `inputtest.p8, 120 steps of O, X, L+U, O+X: the same ${viaTools.length} drawn steps and hashes (${differ} distinct) both ways`,
  );
}

// --- 8. check.mjs: lengths, notes, missing carts, carts outside the repo -----------------
console.log('# check.mjs, more');
const checkRun = (args, env) => node([path.join(here, 'check.mjs'), ...args], env);
const show = (r) => `exit ${r.status}\n${(r.stdout + r.stderr).trimEnd().replace(/^/gm, '       ')}`;
{
  const src = path.join(kept, 'inputtest.p8--inputtest.txt');
  const text = readFileSync(src, 'utf8');
  const lines = text.trimEnd().split('\n');
  const variant = (name, ls) => {
    const f = path.join(out, 'variants', name);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, ls.join('\n') + '\n');
    return f;
  };
  // Shorter: the last 10 frames dropped.
  const frameIdx = lines.map((l, i) => (/ fc \d+ frame \d+ hash /.test(l) ? i : -1)).filter((i) => i >= 0);
  const drop = new Set(frameIdx.slice(-10));
  let r = checkRun([variant('shorter.txt', lines.filter((_, i) => !drop.has(i))), '--out', path.join(out, 'variants-out')]);
  check(r.status === 1 && /FAIL .*: 10 frames only now \(/.test(r.stdout), `kept listing 10 frames shorter: ${show(r)}`);
  // Longer: a frame 55 that the replay doesn't draw.
  const longer = [...lines.slice(0, -1), 'step 99 fc 99 frame 55 hash 00000000 held -', lines.at(-1)];
  r = checkRun([variant('longer.txt', longer)]);
  check(r.status === 1 && /FAIL .*: 1 frames only kept \(/.test(r.stdout), `kept listing one frame longer: ${show(r)}`);
  // A line added in the middle: that line only, not every line after it.
  const mid = frameIdx[20];
  const inserted = [...lines.slice(0, mid), 'step 40 print "x"', ...lines.slice(mid)];
  r = checkRun([variant('inserted.txt', inserted)]);
  check(r.status === 1 && /FAIL .*: 1 other lines differ \(/.test(r.stdout) && r.stdout.includes('- step 40 print "x"'), `one line added mid-listing: ${show(r)}`);
  // A moment's hash moved: its picture is written.
  const mline = lines.find((l) => / moment play /.test(l));
  const moved = lines.map((l) => (l === mline ? l.replace(/hash \w+/, 'hash 00000000') : l));
  const mout = path.join(out, 'moment-out');
  r = checkRun([variant('moment.txt', moved), '--out', mout]);
  check(r.status === 1 && existsSync(path.join(mout, 'moment', 'moment-play.png')), `a moment's hash moved: moment-play.png written; ${show(r)}`);
  // A missing cart: skipped; nothing else to check -> 2; with one that passes -> 0.
  const missing = variant('missing.txt', lines.map((l) => l.replace('# cart test/carts/inputtest.p8', '# cart test/carts/not-there.p8')));
  r = checkRun([missing]);
  check(r.status === 2 && r.stdout.includes('skip ') && r.stdout.includes('cart not there: test/carts/not-there.p8'), `missing cart alone: ${show(r)}`);
  r = checkRun([missing, src]);
  check(r.status === 0 && r.stdout.includes('skip ') && r.stdout.includes('1 ok, 0 failed, 1 skipped'), `missing cart beside one that passes: ${show(r)}`);
  // The <cart> <script> form.
  r = checkRun(['test/carts/seedtest.rom', 'tools/scripts/seedtest.txt']);
  check(r.status === 0 && r.stdout.startsWith('ok '), `the <cart> <script> form: ${show(r)}`);
  // The script changed since: a note; a comment only -> still ok; a step more -> fails.
  const sdir = path.join(out, 'scripts');
  mkdirSync(sdir, { recursive: true });
  const script = path.join(sdir, 'changing.txt');
  const exp2 = path.join(out, 'expected2');
  writeFileSync(script, 'wait 20\nmoment a\n');
  checkRun(['--write', 'test/carts/seedtest.rom', script, '--expected', exp2]);
  writeFileSync(script, 'wait 20\nmoment a\n# a comment\n');
  r = checkRun(['--expected', exp2]);
  check(r.status === 0 && r.stdout.includes('note: the script tools/out/proof/scripts/changing.txt changed since it was kept'), `script changed, a comment only: ${show(r)}`);
  writeFileSync(script, 'wait 20\nmoment a\nwait 2\n');
  r = checkRun(['--expected', exp2, '--out', path.join(out, 'changing-out')]);
  check(r.status === 1 && r.stdout.includes('changed since it was kept') && r.stdout.includes('2 frames only now'), `script changed, two steps more: ${show(r)}`);
}
{
  // A cart outside the repo: named carts:<name>, found again through --carts or SIDE08_CARTS.
  const outside = mkdtempSync(path.join(tmpdir(), 'side08-proof-'));
  try {
    copyFileSync(path.join(root, 'test/carts/inputtest.p8'), path.join(outside, 'elsewhere.p8'));
    copyFileSync(path.join(root, 'tools/scripts/inputtest.txt'), path.join(outside, 'elsewhere.txt'));
    const exp3 = path.join(out, 'expected3');
    const cart = path.join(outside, 'elsewhere.p8');
    const script = path.join(outside, 'elsewhere.txt');
    let r = checkRun(['--write', cart, script, '--expected', exp3]);
    check(r.status === 2 && r.stderr.includes('pass --carts'), `--write of a cart outside the repo without --carts is refused: ${show(r)}`);
    r = checkRun(['--write', cart, script, '--expected', exp3, '--carts', outside]);
    const keptFile = path.join(exp3, 'elsewhere.p8--elsewhere.txt');
    const header = existsSync(keptFile) ? readFileSync(keptFile, 'utf8').split('\n').slice(1, 3) : [];
    check(r.status === 0 && header[0]?.startsWith('# cart carts:elsewhere.p8 sha256 ') && header[1]?.startsWith('# script carts:elsewhere.txt '), `with --carts: ${header.join(' | ')}`);
    r = checkRun(['--expected', exp3]);
    check(r.status === 2 && r.stdout.includes('skip ') && r.stdout.includes('carts:elsewhere.p8'), `replayed without the carts folder: ${show(r)}`);
    r = checkRun(['--expected', exp3], { SIDE08_CARTS: outside });
    check(r.status === 0 && r.stdout.startsWith('ok '), `replayed with SIDE08_CARTS=${outside}: ${show(r)}`);
    r = checkRun(['--expected', exp3, '--carts', realpathSync(outside)]);
    check(r.status === 0 && r.stdout.startsWith('ok '), `replayed with --carts ${realpathSync(outside)} (symlinks resolved)`);
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exitCode = failures ? 1 : 0;
