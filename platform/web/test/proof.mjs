// Phase 1's proof: the core steps a cart in WebAssembly as it does natively.
//
//   node platform/web/test/proof.mjs [steps]
//
// Three wasm builds play the same sequences as dist/side08-native
// (test/native.cpp), and every hash must equal native's:
//   - side08.node.js + .wasm, built for Node;
//   - side08.js + side08.wasm, the page build (web, worker), its wasm fetched
//     through a stand-in for the browser's fetch() that reads dist/;
//   - side08.single.js, the page build with the wasm inside (base64).
// The page builds run in Node unchanged: nothing in them needs a browser before
// a canvas or a sound is asked for, which this API doesn't do yet.
//
// Sequences, each with two seeds (srand(1), srand(2)):
//   - before any load, step and reset return 0;
//   - load, seed, N steps, hash; reset, N steps, hash: equal to native's, the
//     two hashes equal (the seed holds through the reset), frame counts N;
//     the two seeds draw two frames;
//   - memgrowtest.p8: the same, and the wasm memory grew;
//   - reloadeachframe.p8 "junk": N/2 steps, bytes that are not a cart are
//     loaded (refused, 0), N/2 steps: the frame is the one without the junk load,
//     the old cart kept running; reset still restarts it.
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
const carts = path.join(root, 'test/carts');

const steps = Number(process.argv[2] ?? 60);
const seeds = [0x10000, 0x20000];
const notACart = new TextEncoder().encode('this is not a cart, neither .p8 nor .p8.png\0');

const cases = [
  { cart: 'seedtest.p8' },
  { cart: 'memgrowtest.p8', grows: true },
  { cart: 'reloadeachframe.p8' },
  { cart: 'reloadeachframe.p8', junk: true },
];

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

// The page build fetches side08.wasm by URL; Node's fetch() can't read files.
async function withDiskFetch(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const name = path.basename(String(url));
    return new Response(readFileSync(path.join(dist, name)), {
      headers: { 'Content-Type': 'application/wasm' },
    });
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
  }
}

const builds = [
  { label: 'node  ', file: 'side08.node.js' },
  { label: 'page  ', file: 'side08.js', diskFetch: true },
  { label: 'single', file: 'side08.single.js' },
];

async function instantiate(build) {
  const create = require(path.join(dist, build.file));
  return build.diskFetch ? withDiskFetch(() => create()) : create();
}

async function runWasm(build, c, cartBytes, seed) {
  const m = await instantiate(build);
  if (!m._side08_init()) throw new Error('side08_init failed');
  const heapBefore = m.HEAPU8.length;

  const load = (bytes) => {
    const ptr = m._side08_alloc(bytes.length);
    m.HEAPU8.set(bytes, ptr);
    const ok = m._side08_load_cart(ptr, bytes.length);
    m._side08_free(ptr);
    return ok;
  };
  // A fresh view on every read: memory may have grown in the call before.
  const frame = () => {
    const c = hex(m._side08_frame_hash());
    const p = m._side08_frame_rgba();
    const js = fnv1a(m.HEAPU8.subarray(p, p + 128 * 128 * 4));
    if (js !== c) throw new Error(`hash in C ${c} differs from hash in JS ${js}`);
    return c;
  };

  const stepBeforeLoad = m._side08_step();
  const resetBeforeLoad = m._side08_reset();
  if (!load(cartBytes)) throw new Error('cart did not load');
  m._side08_set_seed(seed);
  let junkLoad = -1;
  if (c.junk) {
    for (let i = 0; i < Math.floor(steps / 2); i++) m._side08_step();
    junkLoad = load(notACart);
    for (let i = Math.floor(steps / 2); i < steps; i++) m._side08_step();
  } else {
    for (let i = 0; i < steps; i++) m._side08_step();
  }
  const hash = frame();
  const frames = m._side08_frame_count();

  const reset = m._side08_reset();
  for (let i = 0; i < steps; i++) m._side08_step();
  const resetHash = frame();
  const resetFrames = m._side08_frame_count();

  return {
    seed, steps, stepBeforeLoad, resetBeforeLoad, junkLoad, hash, frames, reset, resetHash, resetFrames,
    heapBefore, heapAfter: m.HEAPU8.length,
  };
}

function runNative(c, seed) {
  const args = [path.join(carts, c.cart), String(seed), String(steps)];
  if (c.junk) args.push('junk');
  const out = execFileSync(path.join(dist, 'side08-native'), args, { encoding: 'utf8' });
  // The last line: a cart's printh() writes to stdout too.
  return JSON.parse(out.trim().split('\n').pop());
}

let failed = 0;
function check(ok, what) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
  if (!ok) failed++;
}

const same = readFileSync(path.join(dist, 'side08.wasm')).equals(readFileSync(path.join(dist, 'side08.node.wasm')));
check(same, 'side08.wasm (page) and side08.node.wasm are the same bytes');

const plainHash = {}; // 'cart build' -> seed -> hash, without the junk load

for (const c of cases) {
  const name = `${c.cart}${c.junk ? ' junk' : ''}`;
  const cartBytes = new Uint8Array(readFileSync(path.join(carts, c.cart)));
  console.log(`\n== ${name} (${cartBytes.length} bytes), ${steps} steps`);

  const native = {};
  for (const seed of seeds) {
    native[seed] = runNative(c, seed);
    console.log('native', JSON.stringify(native[seed]));
  }

  for (const build of builds) {
    const results = {};
    for (const seed of seeds) {
      results[seed] = await runWasm(build, c, cartBytes, seed);
      const { heapBefore, heapAfter, ...shown } = results[seed];
      console.log(build.label, JSON.stringify(shown), `heap ${heapBefore} -> ${heapAfter}`);
    }
    const b = build.label.trim();
    for (const seed of seeds) {
      const w = results[seed];
      const n = native[seed];
      const s = `${b} ${name} seed ${hex(seed)}`;
      check(w.stepBeforeLoad === 0 && w.resetBeforeLoad === 0 && n.stepBeforeLoad === 0 && n.resetBeforeLoad === 0,
        `${s}: before any load, step and reset return 0`);
      check(w.hash === n.hash, `${s}: hash after ${steps} steps equals native's (${w.hash})`);
      check(w.reset === 1 && w.resetHash === n.resetHash, `${s}: hash after reset + ${steps} steps equals native's (${w.resetHash})`);
      check(w.resetHash === w.hash, `${s}: the seed holds through the reset (same frame after reset + ${steps} steps)`);
      check(w.frames === steps && w.resetFrames === steps, `${s}: frame counts ${w.frames}, ${w.resetFrames} after reset`);
      if (c.grows) check(w.heapAfter > w.heapBefore, `${s}: wasm memory grew (${w.heapBefore} -> ${w.heapAfter} bytes)`);
      if (c.junk) {
        check(w.junkLoad === 0 && n.junkLoad === 0, `${s}: loading bytes that are not a cart returns 0`);
        check(w.hash === plainHash[`${c.cart} ${b}`]?.[seed], `${s}: the old cart kept running (same frame as without the junk load)`);
      } else {
        (plainHash[`${c.cart} ${b}`] ??= {})[seed] = w.hash;
      }
    }
    if (!c.junk) {
      check(results[seeds[0]].hash !== results[seeds[1]].hash,
        `${b} ${name}: two seeds draw two frames (${results[seeds[0]].hash} vs ${results[seeds[1]].hash})`);
    }
  }
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
