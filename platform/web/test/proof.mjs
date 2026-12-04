// The C side's proof (phases 1-4): every function of api.h, native and in Node.
//
//   node platform/web/test/proof.mjs
//
// Each scenario is a script of commands (driver.mjs). It runs on the native
// build (dist/side08-native, test/native.cpp) and on three wasm builds:
//   - node    side08.node.js + .wasm, built for Node;
//   - page    side08.js + side08.wasm, the page build (web, worker), its wasm
//             fetched through a stand-in for the browser's fetch() that reads dist/;
//   - single  side08.single.js, the page build with the wasm inside (base64).
// Every build must print exactly native's lines; then the scenario's checks run
// on them. Exits 1 on any failure.

import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { run } from './driver.mjs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, '..');
const root = path.resolve(web, '../..');
const dist = path.join(web, 'dist');

// --- builds ------------------------------------------------------------------

async function withDiskFetch(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) =>
    new Response(readFileSync(path.join(dist, path.basename(String(url)))), {
      headers: { 'Content-Type': 'application/wasm' },
    });
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
  }
}

const builds = [
  { name: 'node', file: 'side08.node.js' },
  { name: 'page', file: 'side08.js', diskFetch: true },
  { name: 'single', file: 'side08.single.js' },
];

async function instantiate(build) {
  const create = require(path.join(dist, build.file));
  const opts = { print: () => {}, printErr: () => {} }; // a cart's printh()
  return build.diskFetch ? withDiskFetch(() => create(opts)) : create(opts);
}

function runNative(script) {
  const out = execFileSync(path.join(dist, 'side08-native'), [], { input: script, encoding: 'utf8', cwd: root });
  return out.split('\n').filter((l) => l.startsWith('> ')).map((l) => l.slice(2));
}

// --- helpers -------------------------------------------------------------------

const value = (lines, prefix, nth = 0) => {
  const found = lines.filter((l) => l.startsWith(prefix + ' '));
  if (nth < 0) nth = found.length + nth;
  return found[nth]?.slice(prefix.length + 1);
};
const values = (lines, prefix) => lines.filter((l) => l.startsWith(prefix + ' ')).map((l) => l.slice(prefix.length + 1));

// A save's text: 64 numbers (16.16), 8 hex digits each, 8 a line.
function saveText(nums) {
  const all = [...nums, ...Array(64 - nums.length).fill(0)];
  let s = '';
  for (let r = 0; r < 8; r++) {
    s += all.slice(r * 8, r * 8 + 8).map((n) => ((n * 65536) >>> 0).toString(16).padStart(8, '0')).join('') + '\n';
  }
  return s;
}
const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/ /g, '\\s');

// The screen mode transforms of api.h, on an indexed frame (hex string).
function transform(hex, mode) {
  const src = Buffer.from(hex, 'hex');
  const outb = Buffer.alloc(128 * 128);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      let sx = x;
      let sy = y;
      const mx = x < 64 ? x : 127 - x;
      const my = y < 64 ? y : 127 - y;
      switch (mode) {
        case 1: sx = x >> 1; break;
        case 2: sy = y >> 1; break;
        case 3: sx = x >> 1; sy = y >> 1; break;
        case 5: sx = mx; break;
        case 6: sy = my; break;
        case 7: sx = mx; sy = my; break;
        case 129: sx = 127 - x; break;
        case 130: sy = 127 - y; break;
        case 131: case 134: sx = 127 - x; sy = 127 - y; break;
        case 133: sx = y; sy = 127 - x; break;
        case 135: sx = 127 - y; sy = x; break;
      }
      outb[y * 128 + x] = src[sy * 128 + sx];
    }
  }
  return outb.toString('hex');
}

// --- scenarios -------------------------------------------------------------------

const seeds = [0x10000, 0x20000];
const screenModes = [1, 2, 3, 5, 6, 7, 129, 130, 131, 133, 134, 135];
const firstSave = saveText([3, 4]);

const scenarios = [
  {
    name: 'no cart: step and reset do nothing',
    script: 'init\nstep\nreset\npaused\nset_paused 1\nstart_screen',
    checks: (l) => [
      [value(l, 'step') === '0' && value(l, 'reset') === '0', 'step and reset return 0 before any load'],
      [value(l, 'set_paused') === '0', 'set_paused refused without a cart'],
    ],
  },
  ...['seedtest.p8', 'memgrowtest.p8', 'reloadeachframe.p8'].flatMap((cart) =>
    seeds.map((seed) => ({
      name: `${cart} seed ${seed.toString(16)}: the seed holds through a reset`,
      script: `init\nload test/carts/${cart}\nseed ${seed}\nstep 60\nhash\nframe_count\nreset\nstep 60\nhash\nframe_count`,
      checks: (l) => [
        [value(l, 'hash', 0) === value(l, 'hash', 1), `same frame after reset + 60 steps (${value(l, 'hash', 0)})`],
        [values(l, 'frame_count').join() === '60,60', 'frame counts 60, 60'],
      ],
      key: `${cart}`,
    })),
  ),
  {
    name: 'reloadeachframe.p8: bytes that are not a cart are refused, the cart keeps running',
    script:
      'init\nload test/carts/reloadeachframe.p8\nseed 65536\nstep 30\nload_text this\\sis\\snot\\sa\\scart\nstep 30\nhash\nreset\nstep 60\nhash',
    checks: (l, all) => [
      [value(l, 'load', 1) === '0', 'the junk load returns 0'],
      [value(l, 'hash', 0) === value(all['reloadeachframe.p8 seed 10000: the seed holds through a reset'], 'hash', 0),
        'the frame is the one without the junk load'],
      [value(l, 'hash', 0) === value(l, 'hash', 1), 'reset still restarts it'],
    ],
  },
  {
    name: 'seedtest.p8: two seeds draw two frames',
    script: 'init\nload test/carts/seedtest.p8\nseed 65536\nstep 60\nhash\nseed 131072\nreset\nstep 60\nhash',
    checks: (l) => [[value(l, 'hash', 0) !== value(l, 'hash', 1), `${value(l, 'hash', 0)} vs ${value(l, 'hash', 1)}`]],
  },
  {
    name: 'inputtest.p8 (30 fps): time() and every press',
    script: `init
load test/carts/inputtest.p8
seed 65536
step 60
gpio 6
gpio 4
gpio 2
# a press on the empty step 61, released before the working step 62
buttons 0x10
step 1
buttons 0
step 1
gpio 0
# a press and release between two steps
buttons 0x10
buttons 0
step 2
gpio 0
# held over 6 steps (12 reads, under the repeat delay): one press
buttons 0x10
step 6
buttons 0
step 2
gpio 0
# X pressed on an empty step, held through the working one
buttons 0x20
step 1
step 1
buttons 0
step 2
gpio 1
# devkit mouse and keyboard: a click shorter than a step, a key
mouse 40 50 1
mouse 40 50 0
key a
step 2
gpio 10
gpio 11
gpio 12
gpio 13
hash`,
    checks: (l) => [
      [value(l, 'gpio', 0) === '6 1', 'time() == 1 in step 60'],
      [value(l, 'gpio', 1) === '4 60', 'time()*60 == 60 at the last update (step 60)'],
      [value(l, 'gpio', 2) === '2 30', '30 updates in 60 steps'],
      [value(l, 'gpio', 3) === '0 1', 'a press on an empty step is counted'],
      [value(l, 'gpio', 4) === '0 2', 'a press and release between two steps is counted'],
      [value(l, 'gpio', 5) === '0 3', 'a press held over 6 steps is counted once'],
      [value(l, 'gpio', 6) === '1 1', 'X pressed on an empty step and held is counted once'],
      [values(l, 'gpio').slice(7).join() === '10 40,11 50,12 1,13 97', 'mouse 40,50, a short click, key "a"'],
    ],
  },
  {
    name: 'inputtest.p8: the menu bit and the shell\'s pause',
    script: `init
load test/carts/inputtest.p8
step 10
buttons 0x40
step 2
paused
buttons 0
step 4
paused
buttons 0x40
step 1
buttons 0
step 3
paused
set_paused 1
set_paused 1
paused
set_paused 0
toggle_paused
toggle_paused
step 4
gpio_set 8 1
step 2
set_paused 1
paused
set_paused 1
set_paused 0`,
    checks: (l) => [
      [values(l, 'paused').slice(0, 3).join() === '1,1,0', 'the menu bit opens the pause menu once (it stays open), a second press closes it'],
      [values(l, 'set_paused').slice(0, 3).join() === '1,1,0' && value(l, 'paused', 3) === '1', 'set_paused opens, opens again without toggling, closes'],
      [values(l, 'toggle_paused').join() === '1,0', 'toggle_paused opens and closes'],
      [value(l, 'set_paused', 3) === '0' && value(l, 'paused', 4) === '0', 'opening refused once under suppressPause (0x5f30)'],
      [value(l, 'set_paused', 4) === '1', 'the next opening goes through (the refusal cleared it)'],
    ],
  },
  {
    name: 'inputtest.p8: the menu bit held for 40 steps opens the menu once',
    script: ['init', 'load test/carts/inputtest.p8', 'step 5', 'buttons 0x40',
      ...Array.from({ length: 40 }, () => 'step\npaused'), 'buttons 0', 'step 2', 'paused', 'gpio 2'].join('\n'),
    checks: (l) => {
      const p = values(l, 'paused');
      return [
        [p.length === 41 && p.slice(0, 40).every((x) => x === '1'), 'paused at every one of the 40 steps'],
        [p[40] === '1', 'still paused after the release'],
      ];
    },
  },
  {
    name: 'palglitch.p8: the menu opens between steps, the cart\'s draw state is kept',
    script: `init
load test/carts/palglitch.p8
step 5
hash
buttons 0x40
step 1
frame_drawn
hash
buttons 0
step 5
buttons 0x40
step 1
buttons 0
paused
hash
step 1
hash
frame`,
    checks: (l) => {
      const f = value(l, 'frame');
      return [
        [value(l, 'hash', 1) !== value(l, 'hash', 0) && value(l, 'frame_drawn') === '1', 'the step that opens the menu draws the menu'],
        [value(l, 'paused') === '0' && value(l, 'hash', 2) === value(l, 'hash', 0) && value(l, 'hash', 3) === value(l, 'hash', 0),
          'closed: the frames are the cart\'s, as before the menu'],
        [f.slice(0, 2) === '08' && f.slice(2 * 128 * 16, 2 * 128 * 16 + 2) === '01', 'pal(7, 8) still applies: the band is 8, below it 1'],
      ];
    },
  },
  {
    name: 'pausemenu.p8: the pause menu\'s colours, the host\'s QUIT and FULLSCREEN, the sound settings',
    script: `init
sound
menu_events
load test/carts/pausemenu.p8
poke 0x5f80 8
step 4
pixel 10 100
set_paused 1
step 2
pixel 10 100
pixel 10 10
pixel 100 70
pixel 100 50
pixel 24 48
pixel 100 44
set_paused 0
pixel 100 70
host_quit 1
set_paused 1
step 2
pixel 100 44
DOWN
DOWN
DOWN
X
menu_events
menu_events
paused
set_paused 0
host_fullscreen 1
set_paused 1
step 2
DOWN
O
pixel 100 40
DOWN
DOWN
O
menu_events
UP
UP
O
menu_events
sound
DOWN
LEFT
menu_events
sound
set_sound 1
set_volume 3
menu_events
sound
set_volume 99
sound`.replace(/^(DOWN|UP|LEFT|O|X)$/gm, (k) => `buttons ${{ DOWN: 8, UP: 4, LEFT: 1, O: 16, X: 32 }[k]}\nstep 2\nbuttons 0\nstep 2`),
    checks: (l) => {
      const px = values(l, 'pixel');
      const ev = values(l, 'menu_events');
      const snd = values(l, 'sound');
      return [
        [snd[0] === '1 8' && ev[0] === '0', 'after init: sound on, volume 8 (of 8), no event'],
        [px[0] === '10 100 8' && px[1] === '10 100 8' && px[2] === '10 10 1',
          'around the menu, the cart\'s screen with its screen palette (7 shown as 8)'],
        [px[3] === '100 70 1' && px[4] === '100 50 0', 'under the menu, darkened: 8 to dark blue, 1 to black'],
        [px[5] === '24 48 7' && px[6] !== '100 44 7', 'continue, options, reset cart: the frame from y 48'],
        [px[7] === '100 70 8', 'closed: the cart\'s screen back'],
        [px[8] === '100 44 7', 'QUIT shown when the host handles it: 4 items, the frame from y 44'],
        [ev[1] === '1' && ev[2] === '0' && value(l, 'paused') === '1', 'QUIT chosen: an event, once; the menu stays open'],
        [px[9] === '100 40 7', 'FULLSCREEN shown in OPTIONS when the host handles it: 5 items, the frame from y 40'],
        [ev[3] === '2', 'FULLSCREEN chosen: an event'],
        [ev[4] === '4' && snd[1] === '0 8', 'O on SOUND: sound off, an event'],
        [ev[5] === '4' && snd[2] === '0 7', 'left on VOLUME: one step down, an event'],
        [ev[6] === '0' && snd[3] === '1 3', 'the host\'s own set: no event'],
        [snd[4] === '1 8', 'a volume over 8 is 8'],
      ];
    },
  },
  {
    name: 'inputtest.p8: closing always closes, even when the cart pokes 0x5f30 while paused',
    script: `init
load test/carts/inputtest.p8
step 4
set_paused 1
gpio_set 8 1
poke 0x5f30 1
set_paused 0
paused
set_paused 1
poke 0x5f30 1
toggle_paused
paused
poke 0x5f30 1
set_paused 1
set_paused 1
paused
poke 0x5f30 1
buttons 0x40
step 1
paused
buttons 0
step 2
paused`,
    checks: (l) => [
      [values(l, 'set_paused').slice(0, 2).join() === '1,0' && value(l, 'paused', 0) === '0', 'set_paused(0) closes with 0x5f30 set'],
      [value(l, 'toggle_paused') === '0' && value(l, 'paused', 1) === '0', 'toggle_paused closes with 0x5f30 set'],
      [values(l, 'set_paused').slice(2).join() === '1,0,1' && value(l, 'paused', 2) === '1',
        'opening refused once by 0x5f30; set_paused(1) twice forces the pause'],
      [value(l, 'paused', 3) === '0', 'the menu bit closes it, 0x5f30 set'],
    ],
  },
  {
    name: 'inputtest.p8: load and reset drop pending input, held buttons ignored until released',
    script: `init
load test/carts/inputtest.p8
step 4
buttons 0x10
load test/carts/inputtest.p8
step 6
gpio 0
gpio 15
buttons 0
step 2
buttons 0x10
step 2
gpio 0
buttons 0
key a
mouse 10 20 1
mouse 10 20 0
reset
step 4
gpio 14
gpio 12
buttons 0x20
buttons 0
reset
step 4
gpio 1`,
    checks: (l) => [
      [values(l, 'gpio').slice(0, 2).join() === '0 0,15 0', 'O held through a load: neither btnp nor btn sees it'],
      [value(l, 'gpio', 2) === '0 1', 'released, then pressed: counted'],
      [values(l, 'gpio').slice(3, 5).join() === '14 0,12 0', 'a key and a click pending at a reset: dropped'],
      [value(l, 'gpio', 5) === '1 0', 'an X tap pending at a reset: dropped'],
    ],
  },
  {
    name: 'inputtest.p8: btn() sees a tap shorter than a step; keys queue, one a frame',
    script: `init
load test/carts/inputtest.p8
step 4
buttons 0x10
buttons 0
step 2
gpio 15
gpio 0
key a
key b
key \\r
key \\b
key \\t
step 4
gpio 14
step 8
gpio 14
gpio 16
gpio 17
gpio 18
gpio 19
gpio 20`,
    checks: (l) => [
      [values(l, 'gpio').slice(0, 2).join() === '15 1,0 1', 'a tap between two steps: btn(4) true in one update, btnp(4) once'],
      [value(l, 'gpio', 2) === '14 2', 'two working steps, two keys'],
      [values(l, 'gpio').slice(3).join() === '14 5,16 97,17 98,18 13,19 8,20 9', 'all five, in order: a b \\r \\b \\t'],
    ],
  },
  {
    name: 'inputtest.p8: keys typed in the pause menu reach the cart after it closes',
    script: `init
load test/carts/inputtest.p8
step 4
set_paused 1
key a
step 4
gpio 14
buttons 0x10
set_paused 0
key b
step 4
gpio 14
buttons 0
step 8
gpio 14
gpio 16
gpio 17
set_paused 1
step 2
key c
buttons 0x10
step 2
paused
buttons 0
step 8
gpio 14
gpio 18`,
    checks: (l) => [
      [value(l, 'gpio', 0) === '14 0', 'a key typed in the menu: not taken by the menu'],
      [value(l, 'gpio', 1) === '14 0', 'closed with O held: kept through the dropped reads'],
      [values(l, 'gpio').slice(2, 5).join() === '14 2,16 97,17 98', 'released: both reach the cart, in order'],
      [value(l, 'paused') === '0' && values(l, 'gpio').slice(5).join() === '14 3,18 99',
        'a key typed as the menu\'s own "continue" (O) closes it: reaches the cart'],
    ],
  },
  {
    name: 'inputtest.p8: the page\'s pause call wins over a menu-bit press pending',
    script: `init
load test/carts/inputtest.p8
step 4
buttons 0x40
set_paused 1
step 1
paused
buttons 0
step 1
buttons 0x40
set_paused 0
step 1
paused
buttons 0
buttons 0x40
toggle_paused
step 1
paused`,
    checks: (l) => [
      [value(l, 'paused', 0) === '1', 'press then set_paused(1): open'],
      [value(l, 'paused', 1) === '0', 'press then set_paused(0): closed'],
      [value(l, 'toggle_paused') === '1' && value(l, 'paused', 2) === '1', 'press then toggle_paused: open, as toggled'],
    ],
  },
  {
    name: 'fivekeys.p8, longkey.p8: cartdata() keys the core refuses',
    script: 'init\nload test/carts/fivekeys.p8\nstep 3\nstart_screen\nerror\noutbox\nsave_clear\nload test/carts/longkey.p8\nstep 3\nstart_screen\nerror\noutbox',
    checks: (l) => {
      const unesc = (x) => x.replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c === 's' ? ' ' : c));
      const saves = values(l, 'save').map((x) => x.split(' '));
      return [
        [value(l, 'start_screen', 0) === '1' && value(l, 'error', 0) === 'too\\smany\\scart\\sdata\\skeys\\s(max\\s4)',
          'fifth key: start_screen 1, "too many cart data keys (max 4)"'],
        [value(l, 'outbox', 0) === '4' && saves.slice(0, 4).every(([k, t], i) => k === `k${i + 1}` && unesc(t) === saveText([i + 1])),
          'k1-k4 saved as 1-4 (k4 is 4), nothing under k5'],
        [value(l, 'start_screen', 1) === '1' && value(l, 'error', 1) === 'cart\\sdata\\sid\\stoo\\slong',
          'key over 64 characters: start_screen 1, "cart data id too long"'],
        [value(l, 'outbox', 1) === '0', 'and nothing saved'],
      ];
    },
  },
  {
    name: 'menuerr.p8: a step that fails writes no save of its own',
    script: `init
load test/carts/menuerr.p8
step 3
set_paused 1
step 2
buttons 0x8
step 1
buttons 0
step 2
buttons 0x10
step 1
start_screen
error
outbox`,
    checks: (l) => {
      const unesc = (x) => x.replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c === 's' ? ' ' : c));
      const saves = values(l, 'save');
      return [
        [values(l, 'step').at(-1) === '2', 'the menu item\'s callback fails: the step returns 2'],
        [value(l, 'start_screen') === '1', 'the start screen loads in that step'],
        [/^Error\\sin\\smain\\sloop:\\s\[string\\s"--\\smenuerr:.*\]:\d+:\\sattempt\\sto\\sindex\\slocal\\s't'\\s\(a\\snil\\svalue\)$/.test(value(l, 'error')),
          `the core's message (${value(l, 'error')})`],
        [value(l, 'outbox') === '1' && saves[0].startsWith('side08_menuerr ') && unesc(saves[0].split(' ')[1]) === saveText([7]),
          'the outbox holds only the core\'s own close-write: the cart\'s 7, nothing zeroed'],
      ];
    },
  },
  {
    name: 'frame_drawn and cart_fps, at 30 and 60 fps',
    script: `init
load test/carts/inputtest.p8
cart_fps
frame_drawn
step 1
cart_fps
frame_drawn
step 1
frame_drawn
step 1
frame_drawn
set_paused 1
step 1
frame_drawn
load test/carts/seedtest.p8
step 1
cart_fps
frame_drawn
step 1
frame_drawn`,
    checks: (l) => [
      [values(l, 'cart_fps').join() === '0,30,60', 'cart_fps 0 before the code ran, 30 (_update), 60 (_update60)'],
      [values(l, 'frame_drawn').join() === '0,0,1,0,1,1,1', '30 fps: 0 on the empty steps, 1 on the working ones and paused; 60 fps: 1 every step'],
    ],
  },
  {
    name: 'noloop.p8: code that ends without a loop',
    script: `init
load test/carts/noloop.p8
step 1
gpio 0
step 1
set_paused 1
buttons 0x40
step 1
paused
toggle_paused
buttons 0
step 1
start_screen
hash`,
    checks: (l) => [
      [values(l, 'step').join() === '1,2,2,2', 'the step its code runs in returns 1, then 2'],
      [value(l, 'gpio') === '0 1', 'its code ran'],
      [value(l, 'set_paused') === '0' && value(l, 'paused') === '0' && value(l, 'toggle_paused') === '0',
        'the pause menu refused: set_paused, the menu bit, toggle_paused'],
      [value(l, 'start_screen') === '0', 'not the start screen: the last frame stays'],
    ],
  },
  {
    name: 'seedtest.rom: a raw 32 KiB ROM runs as its .p8 does',
    script: 'init\nload test/carts/seedtest.rom\nseed 65536\nstep 60\nhash\nload test/carts/seedtest.p8\nseed 65536\nstep 60\nhash',
    checks: (l) => [
      [value(l, 'load', 0) === '1', 'the ROM loads'],
      [value(l, 'hash', 0) === value(l, 'hash', 1), `same frame as seedtest.p8 (${value(l, 'hash', 0)})`],
    ],
  },
  {
    name: 'side08_ram: the whole memory, peek and poke',
    script: 'init\nload test/carts/inputtest.p8\nstep 2\npeek 24365\ngpio_set 3 77\npeek 24451\npoke 24452 88\ngpio 4',
    checks: (l) => [
      [value(l, 'peek', 0) === '24365 1', '0x5f2d: devkit mode on (bit 0)'],
      [value(l, 'peek', 1) === '24451 77' && value(l, 'gpio') === '4 88', 'ram()+0x5f80 is gpio()'],
    ],
  },
  {
    name: 'screenmodetest.p8: the frame as shown, for every screen mode',
    script: ['init', 'load test/carts/screenmodetest.p8', 'step 2', 'frame',
      ...screenModes.flatMap((m) => [`gpio_set 0 ${m}`, 'step 1', 'frame', 'hash']),
      'set_paused 1', 'step 1', 'frame', 'poke 24364 0', 'frame', 'poke 24364 135'].join('\n'),
    checks: (l) => {
      const frames = values(l, 'frame');
      return screenModes.map((m, i) => [frames[i + 1] === transform(frames[0], m), `mode ${m}`]).concat([
        [frames.slice(1).every((f) => f !== frames[0]), 'every mode changes the frame (the picture is asymmetric)'],
        [frames[1 + screenModes.indexOf(131)] === frames[1 + screenModes.indexOf(134)], '131 (flip both) and 134 (rotate 180) agree'],
        [frames[frames.length - 1] === frames[frames.length - 2] && frames[frames.length - 1] !== frames[frames.length - 3],
          'paused in mode 135: the menu is shown with no screen mode (frame_indexed equals the raw frame, as mode 0)'],
      ]);
    },
  },
  {
    name: 'musictest.p8: sound fills any count, moves only when pulled',
    script: `init
load test/carts/musictest.p8
step 120
gpio 1
gpio 3
audio 1
reset
step_audio 120
gpio 1
gpio 3
audio 1
audio 367
audio 368
audio 735
audio 8192
audio 9000
audio 0
audio -5
set_paused 1
audio 735`,
    checks: (l) => {
      const a = values(l, 'audio').map((s) => s.split(' ').map(Number));
      return [
        [values(l, 'gpio').slice(0, 2).join() === '1 0,3 0', 'no samples pulled: the music does not move (stat(50), stat(56) at 0)'],
        [Number(value(l, 'gpio', 2).split(' ')[1]) > 0 && Number(value(l, 'gpio', 3).split(' ')[1]) > 0,
          `canonical pull: it moves (stat(50) ${value(l, 'gpio', 2)}, stat(56) ${value(l, 'gpio', 3)})`],
        [[1, 367, 368, 735, 8192].every((n, i) => a[i + 1][0] === n && a[i + 1][1] > 0),
          'fills 1, 367, 368, 735, 8192 samples, each not silent'],
        [a[6][0] === 8192 && a[7][0] === 0 && a[8][0] === 0, '9000 is cut to 8192; 0 and -5 give none'],
        [a[9][0] === 735 && a[9][1] === 0, 'silence while paused'],
      ];
    },
  },
  {
    name: 'savetest.p8: saves in before the first step, out through the outbox',
    script: `init
saves_wait
load test/carts/savetest.p8
step
save_put side08_savetest ${esc(firstSave)}
saves_ready
step 1
gpio 0
gpio 1
outbox
gpio_set 8 1
step 3
outbox
save_clear
step 1
outbox
save_clear
gpio_set 8 2
step 1
outbox
save_clear
step 5
outbox
gpio_set 8 3
step 1
outbox
save_clear
reset
outbox
step 1
gpio 0
save_flush`,
    checks: (l) => {
      const saves = values(l, 'save');
      const counts = values(l, 'outbox');
      const unesc = (s) => s.replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c === 's' ? ' ' : c));
      return [
        [value(l, 'step', 0) === '-1', 'saves_wait: the step waits (-1)'],
        [values(l, 'gpio').slice(0, 2).join() === '0 3,1 4', 'the save put before the first step is what dget reads'],
        [counts[0] === '0', 'nothing written while nothing changes'],
        [counts[1] === '1' && unesc(saves[0].split(' ')[1]) === saveText([3, 4, 3]),
          'a change every frame: one entry, the latest; the text is the one put, changed where the cart changed it'],
        [counts[2] === '1' && unesc(saves[1].split(' ')[1]) === saveText([3, 4, 4]), 'the next frame\'s change'],
        [counts[3] === '1' && unesc(saves[2].split(' ')[1]) === saveText([3, 4, 4, 7]), 'dset(3, 7): written once'],
        [counts[4] === '0', 'dset(3, 7) every frame after: nothing more'],
        [counts[5] === '1' && saves[3].startsWith('side08_savetest2 ') && unesc(saves[3].split(' ')[1]) === saveText([9]),
          'a second key: its save'],
        [counts[6] === '0', 'reset: the core\'s write on close skipped, nothing changed'],
        [value(l, 'gpio', 2) === '0 3', 'after the reset the cart reads its save back'],
      ];
    },
  },
  {
    name: 'errortest.p8, syntaxerrortest.p8: the start screen, its reason',
    script: `init
load test/carts/errortest.p8
seed 65536
step 2
start_screen
gpio_set 0 1
step 1
start_screen
error
step 5
start_screen
hash
reset
start_screen
step 2
gpio_set 0 2
step 1
start_screen
error
load test/carts/syntaxerrortest.p8
step 1
start_screen
error
load test/carts/errortest.p8
start_screen
error`,
    checks: (l) => [
      [values(l, 'start_screen').join() === '0,1,1,0,2,1,0', 'running 0; runtime error 1 (stays); reset 0; shutdown 2; syntax error 1; load 0'],
      [value(l, 'step', 1) === '2', 'the step that failed returns 2'],
      [/^\[string\\s"--\\serrortest:.*\]:7:\\sattempt\\sto\\sindex\\slocal\\s't'\\s\(a\\snil\\svalue\)$/.test(value(l, 'error', 0)),
        `runtime error: the core's message, its line (${value(l, 'error', 0)})`],
      [value(l, 'error', 1) === '', '"" for a shutdown'],
      [/^\[string\\s"--\\ssyntaxerrortest:.*\]:3:\\s'\)'\\sexpected\\snear\\s'='$/.test(value(l, 'error', 2)),
        `syntax error: the core's message, its line (${value(l, 'error', 2)})`],
      [value(l, 'error', 3) === '', 'a load clears it'],
    ],
  },
];

// --- run -------------------------------------------------------------------------

let failed = 0;
let passed = 0;
function check(ok, what) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
  if (ok) passed++;
  else failed++;
}

check(
  readFileSync(path.join(dist, 'side08.wasm')).equals(readFileSync(path.join(dist, 'side08.node.wasm'))),
  'side08.wasm (page) and side08.node.wasm are the same bytes',
);

const nativeOut = {};
for (const s of scenarios) {
  console.log(`\n== ${s.name}`);
  const nat = runNative(s.script);
  nativeOut[s.name] = nat;
  for (const build of builds) {
    const m = await instantiate(build);
    const heapBefore = m.HEAPU8.length;
    const lines = run(m, s.script, root);
    const diff = lines.findIndex((x, i) => x !== nat[i]);
    const same = lines.length === nat.length && diff === -1;
    check(same, `${build.name}: same ${lines.length} lines as native` +
      (same ? '' : ` (first difference at line ${diff}: "${(lines[diff] ?? '').slice(0, 80)}" vs "${(nat[diff] ?? '').slice(0, 80)}")`));
    if (s.key === 'memgrowtest.p8') check(m.HEAPU8.length > heapBefore, `${build.name}: wasm memory grew (${heapBefore} -> ${m.HEAPU8.length})`);
  }
  for (const [ok, what] of s.checks(nat, nativeOut)) check(ok, what);
  const short = nat.filter((x) => !x.startsWith('frame ') && !x.startsWith('save ')).join(' | ');
  console.log(`      ${short.length > 400 ? short.slice(0, 400) + '...' : short}`);
}

console.log(`\n${passed} passed, ${failed} failed`);
console.log(failed ? 'some checks failed' : 'all checks passed');
process.exit(failed ? 1 : 0);
