// Pictures for the report (tools/report.mjs): reading a person's PNG of the
// embed, finding the 128x128 screen in it, and marking what differs from
// side-08's frame. Node's zlib only.

import { inflateSync } from 'node:zlib';
import { crc32 } from './png.mjs';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Any non-interlaced PNG a screenshot tool writes: grey, RGB, palette, grey+alpha,
// RGBA; 8 or 16 bits (palette and grey also 1, 2, 4). Returns { width, height, rgba }.
export function readPng(file) {
  const buf = Buffer.from(file);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG');
  let pos = 8;
  let ihdr = null;
  let plte = null;
  let trns = null;
  const idat = [];
  for (;;) {
    if (pos + 12 > buf.length) throw new Error('PNG: truncated');
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    if (pos + 12 + len > buf.length) throw new Error('PNG: truncated');
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (buf.readUInt32BE(pos + 8 + len) !== crc32(buf.subarray(pos + 4, pos + 8 + len))) {
      throw new Error(`PNG: bad CRC in ${type}`);
    }
    pos += 12 + len;
    if (type === 'IHDR') ihdr = data;
    else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  if (!ihdr) throw new Error('PNG: no IHDR');
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const [depth, ctype, , , interlace] = ihdr.subarray(8);
  if (interlace !== 0) throw new Error('PNG: interlaced pictures are not read; save it again without interlacing');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!channels || ![1, 2, 4, 8, 16].includes(depth)) throw new Error(`PNG: unsupported colour type ${ctype}, depth ${depth}`);
  if (ctype === 3 && !plte) throw new Error('PNG: palette picture without PLTE');
  if (width * height > 40e6) throw new Error(`PNG: ${width}x${height} is too large`);
  const bitsPerPixel = channels * depth;
  const bpp = Math.max(1, bitsPerPixel >> 3); // filter distance in bytes
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length < (stride + 1) * height) throw new Error('PNG: image data too short');
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = px.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? px.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? out[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= bpp ? prev[i - bpp] : 0;
      let v;
      switch (f) {
        case 0: v = 0; break;
        case 1: v = a; break;
        case 2: v = b; break;
        case 3: v = (a + b) >> 1; break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          v = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          break;
        }
        default: throw new Error(`PNG: bad filter ${f}`);
      }
      out[i] = (src[i] + v) & 0xff;
    }
  }
  // sample s of row y (8-bit, or the high byte of 16)
  const sample = (row, s) => {
    if (depth === 8) return px[row + s];
    if (depth === 16) return px[row + s * 2];
    const bit = s * depth;
    const v = (px[row + (bit >> 3)] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
    return ctype === 3 ? v : Math.round((v * 255) / ((1 << depth) - 1));
  };
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    for (let x = 0; x < width; x++) {
      const d = (y * width + x) * 4;
      const s = x * channels;
      if (ctype === 3) {
        const i = sample(row, s);
        rgba[d] = plte[i * 3];
        rgba[d + 1] = plte[i * 3 + 1];
        rgba[d + 2] = plte[i * 3 + 2];
        rgba[d + 3] = trns && i < trns.length ? trns[i] : 255;
      } else if (ctype === 0 || ctype === 4) {
        const g = sample(row, s);
        rgba[d] = rgba[d + 1] = rgba[d + 2] = g;
        rgba[d + 3] = ctype === 4 ? sample(row, s + 1) : 255;
      } else {
        rgba[d] = sample(row, s);
        rgba[d + 1] = sample(row, s + 1);
        rgba[d + 2] = sample(row, s + 2);
        rgba[d + 3] = ctype === 6 ? sample(row, s + 3) : 255;
      }
    }
  }
  return { width, height, rgba };
}

// The 32 colours of the screen palette: side-08's values (source/hostVmShared.h),
// whose black is (2,4,8) where PICO-8's is (0,0,0): both snap to colour 0.
export const PALETTE = [
  [2, 4, 8], [29, 43, 83], [126, 37, 83], [0, 135, 81], [171, 82, 54], [95, 87, 79], [194, 195, 199], [255, 241, 232],
  [255, 0, 77], [255, 163, 0], [255, 236, 39], [0, 228, 54], [41, 173, 255], [131, 118, 156], [255, 119, 168], [255, 204, 170],
  [41, 24, 20], [17, 29, 53], [66, 33, 54], [18, 83, 89], [116, 47, 41], [73, 51, 59], [162, 136, 121], [243, 239, 125],
  [190, 18, 80], [255, 108, 36], [168, 231, 46], [0, 181, 67], [6, 90, 181], [117, 70, 101], [255, 110, 89], [255, 157, 129],
];
export const FAR = 255; // a pixel no palette colour is near
const NEAR = 48 * 48; // squared RGB distance still called that colour

// rgba -> Uint8Array of palette indices (FAR when none is within NEAR).
export function snap(rgba, n = rgba.length / 4) {
  const out = new Uint8Array(n);
  const cache = new Map();
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const key = (r << 16) | (g << 8) | b;
    let v = cache.get(key);
    if (v === undefined) {
      let best = Infinity;
      v = FAR;
      for (let c = 0; c < 32; c++) {
        const [pr, pg, pb] = PALETTE[c];
        const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
        if (d < best) {
          best = d;
          v = c;
        }
      }
      if (best > NEAR) v = FAR;
      cache.set(key, v);
    }
    out[i] = v;
  }
  return out;
}

// Sample points of the 128x128 grid for the coarse search: spread, plus the
// pixels where side-08's frame changes colour (they place the picture best).
// The pixels on both sides of a change come first: few places match them all,
// so the search leaves most places after a few points.
function samplePoints(frame) {
  const pts = [];
  const edges = [];
  for (let i = 0; i < 128 * 128; i++) {
    const x = i & 127;
    if (x < 127 && frame[i] !== frame[i + 1]) edges.push(i);
  }
  const step = Math.max(1, Math.floor(edges.length / 120));
  for (let i = 0; i < edges.length; i += step) pts.push(edges[i], edges[i] + 1);
  for (let y = 4; y < 128; y += 11) for (let x = 4; x < 128; x += 11) pts.push(y * 128 + x);
  return pts;
}

// Finds side-08's 128x128 screen in the person's picture: an integer scale k and
// an offset, where every k x k block is one colour of the palette. `frame` is
// side-08's frame as palette indices; it chooses among places that pass.
// Returns { ok: true, k, x, y, indices, rgba } or { ok: false, why }.
export function align(picture, frame) {
  const { width: W, height: H, rgba } = picture;
  if (W < 128 || H < 128) return { ok: false, why: `the picture is ${W}x${H}, smaller than the 128x128 screen` };
  const idx = snap(rgba, W * H);
  const pts = samplePoints(frame);
  const maxMiss = Math.floor(pts.length * 0.4);
  const kMax = Math.floor(Math.min(W, H) / 128);
  if ((W - 128) * (H - 128) > 25e6) {
    return { ok: false, why: `the picture is ${W}x${H}: crop it closer to the game screen` };
  }
  const tried = [];
  for (let k = kMax; k >= 1; k--) {
    const half = k >> 1;
    // Coarse: the places whose sample points match best (a flat frame matches
    // in many places)...
    let cands = [];
    let limit = maxMiss;
    for (let oy = 0; oy + 128 * k <= H; oy++) {
      for (let ox = 0; ox + 128 * k <= W; ox++) {
        let miss = 0;
        for (const p of pts) {
          const v = idx[(oy + (p >> 7) * k + half) * W + ox + (p & 127) * k + half];
          if (v !== frame[p] && ++miss > limit) break;
        }
        if (miss <= limit) {
          cands.push({ miss, ox, oy });
          if (cands.length > 4096) {
            cands.sort((a, b) => a.miss - b.miss);
            cands = cands.slice(0, 256);
            limit = cands[cands.length - 1].miss;
          }
        }
      }
    }
    if (!cands.length) continue;
    cands.sort((a, b) => a.miss - b.miss);
    // ...then, of those, the one whose block centres and block edges (all of
    // each k x k block, so a place off the grid loses) match the frame most.
    let best = null;
    for (const c of cands.slice(0, 256)) {
      let score = 0;
      for (let p = 0; p < 128 * 128; p++) {
        const bx = c.ox + (p & 127) * k;
        const by = c.oy + (p >> 7) * k;
        const want = frame[p];
        if (idx[(by + half) * W + bx + half] === want) score += 2;
        if (k > 1 && idx[by * W + bx] === want && idx[(by + k - 1) * W + bx + k - 1] === want) score++;
      }
      if (!best || score > best.score) best = { ...c, score };
    }
    // The whole screen at that place: each block one colour, near the palette.
    const indices = new Uint8Array(128 * 128);
    let mixed = 0;
    let far = 0;
    let same = 0;
    for (let py = 0; py < 128; py++) {
      for (let px = 0; px < 128; px++) {
        const bx = best.ox + px * k;
        const by = best.oy + py * k;
        const v = idx[(by + half) * W + bx + half];
        let uniform = true;
        for (let y = 0; y < k && uniform; y++) for (let x = 0; x < k; x++) if (idx[(by + y) * W + bx + x] !== v) { uniform = false; break; }
        if (!uniform) mixed++;
        if (v === FAR) far++;
        if (v === frame[py * 128 + px]) same++;
        indices[py * 128 + px] = v;
      }
    }
    const n = 128 * 128;
    // Blocks next to a change of colour: where a wrong scale shows (a flat
    // screen has few, and a wrong scale mixes about half of them).
    let edges = 0;
    for (let i = 0; i < n; i++) {
      if (((i & 127) < 127 && indices[i] !== indices[i + 1]) || (i < n - 128 && indices[i] !== indices[i + 128])) edges++;
    }
    // One screen pixel is k picture pixels: some run of one colour along a row,
    // inside the screen, is shorter than 2k. When none is, the picture is at a
    // larger scale that is not a whole number (or has no one-pixel detail).
    let fine = 0;
    for (let py = 0; py < 128 * k && !fine; py++) {
      const row = (best.oy + py) * W + best.ox;
      let start = 0;
      for (let x = 1; x <= 128 * k; x++) {
        if (x === 128 * k || idx[row + x] !== idx[row + x - 1]) {
          if (start > 0 && x < 128 * k && x - start < 2 * k) { fine++; break; }
          start = x;
        }
      }
    }
    const why =
      !fine ? `at ${k}x, no detail one screen pixel wide (a scale that is not a whole number?)`
      : k > 1 && mixed > Math.min(n * 0.005, 2 + edges * 0.02) ? `at ${k}x, ${mixed} of ${n} blocks are not one colour, of ${edges} next to a change (smoothed, or not a whole-number scale?)`
      : far > n * 0.02 ? `${far} of ${n} pixels are no PICO-8 colour (a colour profile, or not the game screen?)`
      : same < n * 0.5 ? `the best place found matches side-08 in only ${same} of ${n} pixels`
      : null;
    if (!why) {
      const out = Buffer.alloc(n * 4);
      for (let i = 0; i < n; i++) {
        const c = indices[i] === FAR ? [255, 0, 255] : PALETTE[indices[i]];
        out[i * 4] = c[0];
        out[i * 4 + 1] = c[1];
        out[i * 4 + 2] = c[2];
        out[i * 4 + 3] = 255;
      }
      return { ok: true, k, x: best.ox, y: best.oy, indices, rgba: out };
    }
    tried.push(why);
  }
  return {
    ok: false,
    why: tried.length ? tried[0] : `no ${kMax > 1 ? `1x to ${kMax}x` : '1x'} placement of a 128x128 screen resembles side-08's frame`,
  };
}

// The pixels that differ (by palette colour), and a picture marking them:
// side-08's frame dimmed to grey, each differing pixel magenta.
export const MARK = [255, 0, 255];
export function difference(frameRgba, frameIdx, embedIdx) {
  const n = 128 * 128;
  const rgba = Buffer.alloc(n * 4);
  const at = [];
  for (let i = 0; i < n; i++) {
    const d = i * 4;
    if (frameIdx[i] !== embedIdx[i]) {
      at.push(i);
      [rgba[d], rgba[d + 1], rgba[d + 2]] = MARK;
    } else {
      const g = Math.round((frameRgba[d] * 0.3 + frameRgba[d + 1] * 0.59 + frameRgba[d + 2] * 0.11) * 0.35);
      rgba[d] = rgba[d + 1] = rgba[d + 2] = g;
    }
    rgba[d + 3] = 255;
  }
  return { count: at.length, at, rgba };
}
