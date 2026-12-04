// Plays an input script on side08.wasm (the Node build) and lists what it drew.
// See tools/README.md for the script format and the listing.

import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../..');
export const NODE_BUILD = path.join(ROOT, 'platform/web/dist/side08.node.js');

export const DEFAULT_SEED = 0x10000; // srand(1)
export const CANONICAL_PULL = 735; // api.h: after a step that left the frame count even

const hex32 = (n) => (n >>> 0).toString(16).padStart(8, '0');
export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);

// A path as the listing shows it: repo-relative inside the repo, else its file name.
export function shownPath(p) {
  const abs = path.resolve(p);
  const rel = path.relative(ROOT, abs);
  return rel.startsWith('..') || path.isAbsolute(rel) ? path.basename(abs) : rel;
}

// --- buttons -------------------------------------------------------------------

const BUTTONS = 'LRUDOXM'; // bits 0x1 .. 0x40, as api.h's side08_set_buttons()
const NAMES = { left: 'L', right: 'R', up: 'U', down: 'D', menu: 'M' };

export function heldName(bits) {
  let s = '';
  for (let i = 0; i < BUTTONS.length; i++) if (bits & (1 << i)) s += BUTTONS[i];
  return s || '-';
}

// "O", "LO", "left o", "0x30", "-" -> bits
function parseButtons(words, where) {
  let bits = 0;
  for (const w of words) {
    if (w === '-' || w === 'none') continue;
    if (/^(0x[0-9a-f]+|\d+)$/i.test(w)) {
      bits |= Number(w);
      continue;
    }
    const named = NAMES[w.toLowerCase()];
    if (named) {
      bits |= 1 << BUTTONS.indexOf(named);
      continue;
    }
    for (const ch of w.toUpperCase()) {
      const i = BUTTONS.indexOf(ch);
      if (i < 0) throw new Error(`${where}: unknown button '${ch}' in '${w}' (use L R U D O X M)`);
      bits |= 1 << i;
    }
  }
  return bits;
}

// --- script ----------------------------------------------------------------------

const unescape = (s = '') => s.replace(/\\(.)/g, (_, c) => ({ n: '\n', s: ' ', r: '\r', t: '\t', b: '\b' })[c] ?? c);
const KEY_NAMES = { enter: '\r', space: ' ', backspace: '\b', tab: '\t' };

// Returns a list of ops: { op, ...args, where }.
export function parseScript(text, name = 'script') {
  const ops = [];
  text.split('\n').forEach((raw, i) => {
    const where = `${name}:${i + 1}`;
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (!line) return;
    const [c, ...a] = line.split(/\s+/);
    const int = (s, what) => {
      if (s === undefined || !/^(0x[0-9a-f]+|-?\d+)$/i.test(s)) throw new Error(`${where}: ${c}: ${what} must be a number, got '${s ?? ''}'`);
      return Number(s);
    };
    const nonneg = (s, what) => {
      const n = int(s, what);
      if (n < 0) throw new Error(`${where}: ${c}: ${what} must be >= 0`);
      return n;
    };
    switch (c) {
      case 'wait':
        ops.push({ op: 'wait', n: nonneg(a[0], 'steps'), where });
        break;
      case 'at':
        ops.push({ op: 'at', n: nonneg(a[0], 'step'), where });
        break;
      case 'hold':
        if (!a.length) throw new Error(`${where}: hold: which buttons? ('-' for none)`);
        ops.push({ op: 'hold', bits: parseButtons(a, where), where });
        break;
      case 'release':
        ops.push({ op: 'release', bits: a.length ? parseButtons(a, where) : 0x7f, where });
        break;
      case 'press': {
        // press <buttons...> [steps]: the last word is the step count when it is a plain decimal
        let n = 1;
        let words = a;
        if (a.length > 1 && /^\d+$/.test(a[a.length - 1])) {
          n = Number(a[a.length - 1]);
          words = a.slice(0, -1);
        }
        if (!words.length) throw new Error(`${where}: press: which buttons?`);
        if (n < 1) throw new Error(`${where}: press: at least one step`);
        ops.push({ op: 'press', bits: parseButtons(words, where), n, where });
        break;
      }
      case 'key': {
        if (a.length !== 1) throw new Error(`${where}: key: one argument (a character, \\s for a space, or enter/space/backspace/tab)`);
        const k = KEY_NAMES[a[0]] ?? unescape(a[0]);
        ops.push({ op: 'key', key: k, where });
        break;
      }
      case 'type': // type <text>: one key per character, \s for a space
        if (a.length !== 1) throw new Error(`${where}: type: one word (\\s for a space)`);
        for (const ch of unescape(a[0])) ops.push({ op: 'key', key: ch, where });
        break;
      case 'mouse':
        ops.push({ op: 'mouse', x: int(a[0], 'x'), y: int(a[1], 'y'), b: a[2] === undefined ? 0 : int(a[2], 'buttons'), where });
        break;
      case 'moment':
        if (a.length !== 1 || !/^[\w.-]+$/.test(a[0])) throw new Error(`${where}: moment: one name of letters, digits, . _ -`);
        ops.push({ op: 'moment', name: a[0], where });
        break;
      case 'pause':
        ops.push({ op: 'pause', p: 1, where });
        break;
      case 'resume':
        ops.push({ op: 'pause', p: 0, where });
        break;
      case 'reset':
        ops.push({ op: 'reset', where });
        break;
      default:
        throw new Error(`${where}: unknown command '${c}'`);
    }
  });
  return ops;
}

// --- the module ------------------------------------------------------------------

export async function createModule(printed) {
  if (!existsSync(NODE_BUILD)) {
    throw new Error(`${path.relative(process.cwd(), NODE_BUILD)} is missing: make -C platform/web node`);
  }
  const create = require(NODE_BUILD);
  // api.h: a print handler must not call side08_*: queue the text.
  return create({ print: (s) => printed.push(['print', s]), printErr: (s) => printed.push(['printerr', s]) });
}

// --- play ----------------------------------------------------------------------------

// Plays `ops` on `cartBytes`. Options:
//   seed       raw 16.16 bits, or null for the core's clock seeding (not reproducible)
//   steps      at least this many steps in all (after the script)
//   onFrame    ({ n, step, fc, hash, held, line, rgba }) for each drawn frame;
//              rgba() copies the frame out (65,536 bytes)
//   onMoment   ({ name, n, step, hash, rgba })
//   header     lines (without '# ') to put at the top
// Returns { lines, frames, steps }.
export async function play(cartBytes, ops, opt = {}) {
  const printed = [];
  const m = await createModule(printed);
  const lines = (opt.header ?? []).map((l) => `# ${l}`);
  const out = (s) => lines.push(s);

  const heap = () => m.HEAPU8; // read again after every call (api.h)
  const rgba = () => {
    const p = m._side08_frame_rgba();
    return Buffer.from(heap().subarray(p, p + 128 * 128 * 4));
  };
  const withString = (s, fn) => {
    const n = m.lengthBytesUTF8(s) + 1;
    const p = m._side08_alloc(n);
    m.stringToUTF8(s, p, n);
    const r = fn(p);
    m._side08_free(p);
    return r;
  };

  if (m._side08_init() !== 1) throw new Error('side08_init failed');
  if (opt.seed === null) m._side08_clear_seed();
  else m._side08_set_seed((opt.seed ?? DEFAULT_SEED) >>> 0);

  {
    const p = m._side08_alloc(cartBytes.length);
    heap().set(cartBytes, p);
    const r = m._side08_load_cart(p, cartBytes.length);
    m._side08_free(p);
    if (r !== 1) throw new Error('side08_load_cart: not a cart');
  }

  let step = 0; // steps made (the listing's step numbers are 1-based: step s is the s-th)
  let drawn = 0; // drawn frames since the run started
  let held = 0;
  let lastHash = null;
  // What the listing reports when it changes.
  const state = { paused: 0, start: 0, fps: 0, result: 1 };

  const drainPrinted = () => {
    for (const [kind, s] of printed.splice(0)) out(`step ${step} ${kind} ${JSON.stringify(s)}`);
  };
  const report = () => {
    drainPrinted();
    const paused = m._side08_is_paused();
    if (paused !== state.paused) out(`step ${step} paused ${(state.paused = paused)}`);
    const start = m._side08_start_screen();
    if (start !== state.start) {
      state.start = start;
      const why = start === 1 ? ` error ${JSON.stringify(m.UTF8ToString(m._side08_error()))}` : start === 2 ? ' shutdown' : '';
      out(`step ${step} start_screen ${start}${why}`);
    }
    const fps = m._side08_cart_fps();
    if (fps !== state.fps && fps !== 0) out(`step ${step} fps ${(state.fps = fps)}`);
  };
  const setHeld = (bits) => {
    held = bits;
    m._side08_set_buttons(held);
  };
  const doStep = () => {
    const r = m._side08_step();
    step++;
    // api.h's canonical schedule: so stat(46-57) and the frames are reproducible
    if (r > 0 && m._side08_frame_count() % 2 === 0) m._side08_audio_fill(CANONICAL_PULL);
    if (r !== state.result) out(`step ${step} result ${(state.result = r)}`);
    if (m._side08_frame_drawn() === 1) {
      drawn++;
      const hash = hex32(m._side08_frame_hash());
      lastHash = hash;
      const fc = m._side08_frame_count();
      const line = `step ${step} fc ${fc} frame ${drawn} hash ${hash} held ${heldName(held)}`;
      out(line);
      opt.onFrame?.({ n: drawn, step, fc, hash, held, line, rgba });
    }
    report();
  };

  report();
  for (const o of ops) {
    switch (o.op) {
      case 'wait':
        for (let i = 0; i < o.n; i++) doStep();
        break;
      case 'at':
        if (step > o.n) throw new Error(`${o.where}: at ${o.n}: already at step ${step}`);
        while (step < o.n) doStep();
        break;
      case 'hold':
        setHeld(o.bits);
        break;
      case 'release':
        setHeld(held & ~o.bits);
        break;
      case 'press': {
        const before = held;
        setHeld(held | o.bits);
        for (let i = 0; i < o.n; i++) doStep();
        setHeld(before & ~o.bits);
        break;
      }
      case 'key':
        withString(o.key, (p) => m._side08_set_key(p));
        out(`step ${step} key ${JSON.stringify(o.key)}`);
        break;
      case 'mouse':
        m._side08_set_mouse(o.x, o.y, o.b);
        out(`step ${step} mouse ${o.x} ${o.y} ${o.b}`);
        break;
      case 'moment': {
        const hash = hex32(m._side08_frame_hash());
        out(`step ${step} moment ${o.name} frame ${drawn} hash ${hash}`);
        opt.onMoment?.({ name: o.name, n: drawn, step, hash, rgba });
        break;
      }
      case 'pause':
        out(`step ${step} set_paused ${o.p} -> ${m._side08_set_paused(o.p)}`);
        report();
        break;
      case 'reset':
        out(`step ${step} reset ${m._side08_reset()}`);
        state.fps = 0;
        report();
        break;
    }
  }
  while (step < (opt.steps ?? 0)) doStep();
  drainPrinted();
  out(`end step ${step} fc ${m._side08_frame_count()} frames ${drawn}`);
  return { lines, frames: drawn, steps: step, lastHash };
}

// --- files ---------------------------------------------------------------------------

export function parseSeed(s) {
  if (s === undefined) return DEFAULT_SEED;
  if (s === 'clock') return null;
  if (!/^(0x[0-9a-f]+|\d+)$/i.test(s)) throw new Error(`--seed: raw 16.16 bits (0x10000 is srand(1)) or 'clock', got '${s}'`);
  return Number(s) >>> 0;
}

export const seedName = (seed) => (seed === null ? 'clock' : `0x${hex32(seed)}`);

// Plays the cart file with the script file; the listing's header names both.
export async function playFiles(cartPath, scriptPath, opt = {}) {
  const cart = new Uint8Array(readFileSync(cartPath));
  const scriptText = readFileSync(scriptPath, 'utf8');
  const ops = parseScript(scriptText, shownPath(scriptPath));
  const seed = opt.seed === undefined ? DEFAULT_SEED : opt.seed;
  const header = [
    'side-08 step listing',
    `cart ${shownPath(cartPath)} sha256 ${sha(cart)}`,
    `script ${shownPath(scriptPath)} sha256 ${sha(Buffer.from(scriptText))}`,
    `seed ${seedName(seed)}${opt.steps ? ` steps ${opt.steps}` : ''}`,
  ];
  return play(cart, ops, { ...opt, seed, header });
}
