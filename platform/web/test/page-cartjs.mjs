// A .p8.png's 32,768-byte ROM, and a script that sets it as an official export
// does (_cartname, _cartdat), for runtime.js's _cartdat path.
//
//   node platform/web/test/page-cartjs.mjs <cart.p8.png> <out.js> [name]
//
// Writes `var _cartname = [...]; var _cartdat = [...];` to out.js. No packages:
// the PNG is decoded here (node:zlib for the inflate). The ROM is the image's
// first 32,768 pixels, each pixel one byte in the two low bits of its channels,
// A R G B from the high bits down (PICO-8's .p8.png layout).

import { inflateSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function romFromPng(buf) {
  const b = Buffer.from(buf);
  if (b.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let off = 8;
  let w = 0;
  let h = 0;
  const idat = [];
  while (off < b.length) {
    const len = b.readUInt32BE(off);
    const type = b.toString('latin1', off + 4, off + 8);
    const data = b.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 6 || data[12] !== 0) throw new Error('expected 8-bit RGBA, not interlaced');
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * 4;
  const px = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? px[y * stride + x - 4] : 0;
      const up = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= 4 && y > 0 ? px[(y - 1) * stride + x - 4] : 0;
      let v = src[x];
      if (f === 1) v += a;
      else if (f === 2) v += up;
      else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) {
        const p = a + up - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
      } else if (f !== 0) throw new Error(`PNG filter ${f}`);
      px[y * stride + x] = v & 255;
    }
  }
  if (w * h < 0x8000) throw new Error('image too small for a ROM');
  const rom = new Uint8Array(0x8000);
  for (let i = 0; i < 0x8000; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], bl = px[i * 4 + 2], a = px[i * 4 + 3];
    rom[i] = ((a & 3) << 6) | ((r & 3) << 4) | ((g & 3) << 2) | (bl & 3);
  }
  return rom;
}

export function cartScript(rom, name) {
  return `var _cartname = ${JSON.stringify([name])};\nvar _cartdat = [${Array.from(rom).join(',')}];\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [input, output, name] = process.argv.slice(2);
  if (!input || !output) {
    console.error('usage: node page-cartjs.mjs <cart.p8.png> <out.js> [name]');
    process.exit(2);
  }
  const rom = romFromPng(readFileSync(input));
  writeFileSync(output, cartScript(rom, name || path.basename(input)));
  console.log(`${output}: _cartdat of ${rom.length} bytes`);
}
