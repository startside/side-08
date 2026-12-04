// Small helpers shared by the tools' command lines.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { encodePng } from './png.mjs';

// argv -> { _: [positional], name: value | true }. Flags in `bool` take no value.
export function parseArgs(argv, bool = []) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=', 2);
      if (v !== undefined) args[k] = v;
      else if (bool.includes(k)) args[k] = true;
      else if (i + 1 < argv.length) args[k] = argv[++i];
      else throw new Error(`--${k}: needs a value`);
    } else args._.push(a);
  }
  return args;
}

// "1,5,10-20" -> predicate on frame numbers; "all" -> every frame.
export function parseFrameList(s) {
  if (s === undefined) return () => false;
  if (s === 'all') return () => true;
  const parts = s.split(',').map((p) => {
    const m = /^(\d+)(?:-(\d+))?$/.exec(p.trim());
    if (!m) throw new Error(`--frames: '${p}' is not a number or a range a-b`);
    return [Number(m[1]), Number(m[2] ?? m[1])];
  });
  return (n) => parts.some(([a, b]) => n >= a && n <= b);
}

export function parseScale(args) {
  const scale = args.x4 ? 4 : Number(args.scale ?? 1);
  if (!Number.isInteger(scale) || scale < 1 || scale > 16) throw new Error('--scale: an integer 1-16');
  return scale;
}

export function writePicture(dir, name, rgba, scale) {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.png`);
  writeFileSync(file, encodePng(rgba, 128, 128, scale));
  return file;
}

export const frameName = (n) => `frame-${String(n).padStart(6, '0')}`;

// A cart file's stem: woodworm.p8.png -> woodworm
export const cartStem = (p) => path.basename(p).replace(/(\.p8\.png|\.p8|\.png|\.rom|\.bin)$/i, '');

// A path for messages: relative to the working directory when under it, else absolute.
export function showFile(f) {
  const rel = path.relative(process.cwd(), f);
  return rel.startsWith('..') || path.isAbsolute(rel) ? path.resolve(f) : rel;
}
