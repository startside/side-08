// Phase 1's proof: the core steps a cart in WebAssembly as it does natively.
//
//   node platform/web/test/proof.mjs [cart] [steps]
//
// For each build (dist/side08.js + .wasm, then dist/side08.single.js) and each
// seed: load the cart, set the seed, step, hash the frame; reset, step, hash;
// one more step, hash. The same sequence runs in dist/side08-native
// (test/native.cpp); every hash must be equal. Two seeds must give two frames.
// Exits 1 on any failure.

import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, '..');
const root = path.resolve(web, '../..');
const dist = path.join(web, 'dist');

const cartPath = path.resolve(process.argv[2] ?? path.join(root, 'test/carts/seedtest.p8'));
const steps = Number(process.argv[3] ?? 60);
const seeds = [0x10000, 0x20000]; // srand(1), srand(2)

const hex = (n) => (n >>> 0).toString(16).padStart(8, '0');

// FNV-1a over the RGBA bytes read from the module's memory, computed here in
// JavaScript: checks the frame the page would draw, not only the C helper.
function fnv1a(bytes) {
  let h = 0x811c9dc5;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 0x01000193);
  }
  return hex(h);
}

async function runWasm(file, cartBytes, seed) {
  const createSide08 = require(file);
  const m = await createSide08();
  if (!m._side08_init()) throw new Error('side08_init failed');

  const ptr = m._side08_alloc(cartBytes.length);
  m.HEAPU8.set(cartBytes, ptr);
  const loaded = m._side08_load_cart(ptr, cartBytes.length);
  m._side08_free(ptr);
  if (!loaded) throw new Error('cart did not load');

  const frame = () => {
    const p = m._side08_frame_rgba();
    const js = fnv1a(m.HEAPU8.subarray(p, p + 128 * 128 * 4));
    const c = hex(m._side08_frame_hash());
    if (js !== c) throw new Error(`hash in C ${c} differs from hash in JS ${js}`);
    return c;
  };

  m._side08_set_seed(seed);
  for (let i = 0; i < steps; i++) m._side08_step();
  const hash = frame();
  const frames = m._side08_frame_count();

  m._side08_reset();
  for (let i = 0; i < steps; i++) m._side08_step();
  const resetHash = frame();
  const resetFrames = m._side08_frame_count();

  m._side08_step();
  const resetPlusOneHash = frame();

  return { seed, steps, hash, frames, resetHash, resetFrames, resetPlusOneHash };
}

function runNative(seed) {
  const out = execFileSync(path.join(dist, 'side08-native'), [cartPath, String(seed), String(steps)], {
    encoding: 'utf8',
  });
  // The last line: a cart's printh() writes to stdout too.
  return JSON.parse(out.trim().split('\n').pop());
}

let failed = 0;
function check(ok, what) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
  if (!ok) failed++;
}

const cartBytes = new Uint8Array(readFileSync(cartPath));
console.log(`cart ${path.relative(root, cartPath)} (${cartBytes.length} bytes), ${steps} steps\n`);

const native = {};
for (const seed of seeds) {
  native[seed] = runNative(seed);
  console.log('native        ', JSON.stringify(native[seed]));
}

for (const [label, file] of [
  ['side08.js    ', path.join(dist, 'side08.js')],
  ['side08.single', path.join(dist, 'side08.single.js')],
]) {
  const results = {};
  for (const seed of seeds) {
    results[seed] = await runWasm(file, cartBytes, seed);
    console.log(label, JSON.stringify(results[seed]));
  }
  for (const seed of seeds) {
    const w = results[seed];
    const n = native[seed];
    const s = `seed ${hex(seed)}`;
    check(w.hash === n.hash, `${label.trim()} ${s}: hash after ${steps} steps equals native's (${w.hash})`);
    check(w.resetHash === n.resetHash, `${label.trim()} ${s}: hash after reset + ${steps} steps equals native's (${w.resetHash})`);
    check(w.resetPlusOneHash === n.resetPlusOneHash, `${label.trim()} ${s}: hash after reset + ${steps + 1} steps equals native's (${w.resetPlusOneHash})`);
    check(w.resetPlusOneHash === w.hash, `${label.trim()} ${s}: the seed holds through the reset (reset + ${steps + 1} steps draws the first run's frame)`);
    check(w.frames === steps && w.resetFrames === steps - 1, `${label.trim()} ${s}: frame counts ${w.frames}, ${w.resetFrames} after reset`);
  }
  check(results[seeds[0]].hash !== results[seeds[1]].hash, `${label.trim()}: two seeds draw two frames (${results[seeds[0]].hash} vs ${results[seeds[1]].hash})`);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
