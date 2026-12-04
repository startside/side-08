// Runs a script of commands on a side-08 wasm module, as test/native.cpp does
// on the native build: same commands, same output lines (without native's "> ").
//
// A script is lines of space-separated words; '#' starts a comment line. In a
// string argument, "\n" is a newline, "\s" a space, "\r", "\t", "\b" CR, tab and
// backspace, "\\" a backslash.
//
//   init                    side08_init                      -> init <r>
//   load <path>             side08_load_cart, a file (repo-relative path)  -> load <r>
//   load_text <s>           side08_load_cart, the string's bytes           -> load <r>
//   reset                   side08_reset                     -> reset <r>
//   seed <n> / clear_seed   side08_set_seed / side08_clear_seed
//   step [n]                side08_step n times              -> step <last result>
//   step_audio [n]          the same, with the canonical sound pull (api.h)
//   buttons <n>             side08_set_buttons
//   mouse <x> <y> <b>       side08_set_mouse
//   key <s>                 side08_set_key
//   paused                  side08_is_paused                 -> paused <r>
//   set_paused <p>          side08_set_paused                -> set_paused <r>
//   toggle_paused           side08_toggle_paused             -> toggle_paused <r>
//   frame_count             side08_frame_count               -> frame_count <n>
//   hash                    side08_frame_hash                -> hash <8 hex>
//   frame                   side08_frame_indexed             -> frame <32768 hex>
//   audio <n>               side08_audio_fill                -> audio <got> <non-zero> <peak> <fnv-1a>
//   frame_drawn             side08_frame_drawn               -> frame_drawn <r>
//   cart_fps                side08_cart_fps                  -> cart_fps <n>
//   peek <a> / poke <a> <v> side08_ram()[a]                  -> peek <a> <v>
//   gpio_set <i> <v>        side08_gpio()[i] = v
//   gpio <i>                side08_gpio()[i]                 -> gpio <i> <v>
//   save_put <key> <s>      side08_save_put
//   saves_wait / saves_ready
//   save_flush              side08_save_flush                -> save_flush <n>
//   outbox                  side08_save_count/key/text       -> save <key> <text> ..., outbox <n>
//   save_clear              side08_save_clear
//   start_screen            side08_start_screen              -> start_screen <n>
//   error                   side08_error                     -> error <s>
//   host_quit <n> / host_fullscreen <n> / fullscreen <n> / joysticks <n>
//                           side08_set_host_quit, _host_fullscreen, _fullscreen, _joysticks
//   set_sound <n> / set_volume <n>  side08_set_sound / side08_set_volume
//   sound                   side08_sound, side08_volume      -> sound <on> <steps>
//   menu_events             side08_menu_events               -> menu_events <bits>
//   pixel <x> <y>           side08_frame_indexed()[y*128+x]  -> pixel <x> <y> <colour>

import { readFileSync } from 'node:fs';
import path from 'node:path';

const unescape = (s = '') => s.replace(/\\(.)/g, (_, c) => ({ n: '\n', s: ' ', r: '\r', t: '\t', b: '\b' })[c] ?? c);
const escape = (s) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/ /g, '\\s');
const hex32 = (n) => (n >>> 0).toString(16).padStart(8, '0');

export function fnv1a(bytes) {
  let h = 0x811c9dc5;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 0x01000193);
  }
  return hex32(h);
}

// Runs `script` (a string) on module `m`; `root` resolves load paths. Returns
// the output lines.
export function run(m, script, root) {
  const lines = [];
  const out = (s) => lines.push(s);
  const heap = () => m.HEAPU8; // read again after every call (api.h)

  const withBytes = (bytes, fn) => {
    const ptr = m._side08_alloc(bytes.length);
    heap().set(bytes, ptr);
    const r = fn(ptr, bytes.length);
    m._side08_free(ptr);
    return r;
  };
  const withString = (s, fn) => {
    const n = m.lengthBytesUTF8(s) + 1;
    const ptr = m._side08_alloc(n);
    m.stringToUTF8(s, ptr, n);
    const r = fn(ptr);
    m._side08_free(ptr);
    return r;
  };
  const step = (audio) => {
    const r = m._side08_step();
    if (audio && r > 0 && m._side08_frame_count() % 2 === 0) m._side08_audio_fill(735);
    return r;
  };

  for (const raw of script.split('\n')) {
    const t = raw.trim().split(/\s+/).filter(Boolean);
    if (!t.length || t[0].startsWith('#')) continue;
    const [c, a1, a2, a3] = t;
    const num = (s) => Number(s);
    switch (c) {
      case 'init': out(`init ${m._side08_init()}`); break;
      case 'load': {
        const bytes = new Uint8Array(readFileSync(path.resolve(root, a1)));
        out(`load ${withBytes(bytes, (p, n) => m._side08_load_cart(p, n))}`);
        break;
      }
      case 'load_text': {
        const bytes = new TextEncoder().encode(unescape(a1));
        out(`load ${withBytes(bytes, (p, n) => m._side08_load_cart(p, n))}`);
        break;
      }
      case 'reset': out(`reset ${m._side08_reset()}`); break;
      case 'seed': m._side08_set_seed(num(a1) >>> 0); break;
      case 'clear_seed': m._side08_clear_seed(); break;
      case 'step':
      case 'step_audio': {
        const n = a1 === undefined ? 1 : num(a1);
        let r = 0;
        for (let i = 0; i < n; i++) r = step(c === 'step_audio');
        out(`step ${r}`);
        break;
      }
      case 'buttons': m._side08_set_buttons(num(a1)); break;
      case 'mouse': m._side08_set_mouse(num(a1), num(a2), num(a3)); break;
      case 'key': withString(unescape(a1), (p) => m._side08_set_key(p)); break;
      case 'paused': out(`paused ${m._side08_is_paused()}`); break;
      case 'set_paused': out(`set_paused ${m._side08_set_paused(num(a1))}`); break;
      case 'toggle_paused': out(`toggle_paused ${m._side08_toggle_paused()}`); break;
      case 'frame_count': out(`frame_count ${m._side08_frame_count()}`); break;
      case 'hash': {
        const h = hex32(m._side08_frame_hash());
        const p = m._side08_frame_rgba();
        const js = fnv1a(heap().subarray(p, p + 128 * 128 * 4));
        if (js !== h) throw new Error(`frame hash in C ${h} differs from JS ${js}`);
        out(`hash ${h}`);
        break;
      }
      case 'frame': {
        const p = m._side08_frame_indexed();
        out(`frame ${Buffer.from(heap().subarray(p, p + 128 * 128)).toString('hex')}`);
        break;
      }
      case 'audio': {
        const n = num(a1);
        const p = m._side08_audio_fill(n);
        const got = Math.max(0, Math.min(n, m._side08_audio_max()));
        const samples = new Int16Array(heap().buffer, p, got);
        let nonzero = 0;
        let peak = 0;
        for (const s of samples) {
          if (s !== 0) nonzero++;
          peak = Math.max(peak, Math.abs(s));
        }
        out(`audio ${got} ${nonzero} ${peak} ${fnv1a(heap().subarray(p, p + got * 2))}`);
        break;
      }
      case 'frame_drawn': out(`frame_drawn ${m._side08_frame_drawn()}`); break;
      case 'cart_fps': out(`cart_fps ${m._side08_cart_fps()}`); break;
      case 'peek': out(`peek ${a1} ${heap()[m._side08_ram() + num(a1)]}`); break;
      case 'poke': heap()[m._side08_ram() + num(a1)] = num(a2); break;
      case 'gpio_set': heap()[m._side08_gpio() + num(a1)] = num(a2); break;
      case 'gpio': out(`gpio ${a1} ${heap()[m._side08_gpio() + num(a1)]}`); break;
      case 'save_put':
        withString(unescape(a1), (k) => withString(unescape(a2), (v) => m._side08_save_put(k, v)));
        break;
      case 'saves_wait': m._side08_saves_wait(); break;
      case 'saves_ready': m._side08_saves_ready(); break;
      case 'save_flush': out(`save_flush ${m._side08_save_flush()}`); break;
      case 'outbox': {
        const n = m._side08_save_count();
        for (let i = 0; i < n; i++) {
          out(`save ${escape(m.UTF8ToString(m._side08_save_key(i)))} ${escape(m.UTF8ToString(m._side08_save_text(i)))}`);
        }
        out(`outbox ${n}`);
        break;
      }
      case 'save_clear': m._side08_save_clear(); break;
      case 'host_quit': m._side08_set_host_quit(num(a1)); break;
      case 'host_fullscreen': m._side08_set_host_fullscreen(num(a1)); break;
      case 'fullscreen': m._side08_set_fullscreen(num(a1)); break;
      case 'joysticks': m._side08_set_joysticks(num(a1)); break;
      case 'set_sound': m._side08_set_sound(num(a1)); break;
      case 'set_volume': m._side08_set_volume(num(a1)); break;
      case 'sound': out(`sound ${m._side08_sound()} ${m._side08_volume()}`); break;
      case 'menu_events': out(`menu_events ${m._side08_menu_events()}`); break;
      case 'pixel': {
        const p = m._side08_frame_indexed();
        out(`pixel ${a1} ${a2} ${heap()[p + num(a2) * 128 + num(a1)]}`);
        break;
      }
      case 'start_screen': out(`start_screen ${m._side08_start_screen()}`); break;
      case 'error': out(`error ${escape(m.UTF8ToString(m._side08_error()))}`); break;
      default: throw new Error(`unknown command: ${c}`);
    }
  }
  return lines;
}
