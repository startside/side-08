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
  const profile = {}; // what the picture says of its colours: iCCP's name, sRGB, gAMA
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
    else if (type === 'iCCP') profile.icc = data.subarray(0, Math.max(0, data.indexOf(0))).toString('latin1');
    else if (type === 'sRGB') profile.srgb = true;
    else if (type === 'gAMA' && len === 4) profile.gamma = data.readUInt32BE(0) / 100000;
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
  return { width, height, rgba, profile };
}

// The profile as the page says it: "ICC profile 'Display P3'", "sRGB", or none said.
export function profileName(p = {}) {
  if (p.icc !== undefined) return `ICC profile '${p.icc || '(unnamed)'}'`;
  if (p.srgb) return 'sRGB';
  if (p.gamma) return `gamma ${p.gamma}`;
  return 'no colour profile given';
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

// --- finding the screen --------------------------------------------------------
//
// Where the screen is, and at what scale, is found from shapes, not colours: a
// pair of neighbouring pixels that side-08 draws in two colours should be two
// colours in the picture, and a pair it draws in one colour, one colour. That
// holds whatever colour profile the picture went through. The colours are then
// read through a colour map fitted on the picture itself (a Display-P3 screenshot
// holds other values than the sRGB palette), and only then compared.

const SAME = 30 * 30; // two picture pixels this close (squared RGB) are one colour

// side-08's neighbour pairs: [p, q, differ]. All the pairs where its colour
// changes, and the same-colour pairs next to those (a flat black screen would
// otherwise match anything black).
function framePairs(frame) {
  const diff = [];
  const near = new Uint8Array(128 * 128);
  for (let p = 0; p < 128 * 128; p++) {
    for (const q of [(p & 127) < 127 ? p + 1 : -1, p < 127 * 128 ? p + 128 : -1]) {
      if (q >= 0 && frame[p] !== frame[q]) {
        diff.push([p, q, true]);
        near[p] = near[q] = 1;
      }
    }
  }
  const same = [];
  for (let p = 0; p < 128 * 128; p++) {
    if (!near[p]) continue;
    for (const q of [(p & 127) < 127 ? p + 1 : -1, p < 127 * 128 ? p + 128 : -1]) {
      if (q >= 0 && frame[p] === frame[q]) same.push([p, q, false]);
    }
  }
  return { diff, same };
}

// Up to n of the list, spread over it.
const spread = (list, n) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.floor((i * list.length) / n)]));

export function align(picture, frame) {
  const { width: W, height: H, rgba } = picture;
  if (W < 128 || H < 128) return { ok: false, why: `the picture is ${W}x${H}, smaller than the 128x128 screen` };
  if ((W - 128) * (H - 128) > 25e6) return { ok: false, why: `the picture is ${W}x${H}: crop it closer to the game screen` };
  const { diff, same } = framePairs(frame);
  if (diff.length < 16) return { ok: false, why: "side-08's frame is nearly one colour: nothing to place the picture by" };
  const all = diff.concat(same);
  const pts = [];
  {
    const d = spread(diff, 160);
    const s = spread(same, 80);
    for (let i = 0; i < Math.max(d.length, s.length); i++) {
      if (i < d.length) pts.push(d[i]);
      if (i < s.length) pts.push(s[i]);
    }
  }
  // Picture pixel (x, y) as one number of RGB, to compare.
  const px = (x, y) => (y * W + x) * 4;
  const close = (a, b) => (rgba[a] - rgba[b]) ** 2 + (rgba[a + 1] - rgba[b + 1]) ** 2 + (rgba[a + 2] - rgba[b + 2]) ** 2 <= SAME;
  // How many of `pairs` the window at (ox, oy), scale k agrees with.
  // At the block centres; with `corners`, at each block's first and last
  // pixel as well (so a window off the grid by part of a block loses).
  const agree = (k, ox, oy, pairs, stopAfterMiss = Infinity, corners = false) => {
    const at = corners && k > 1 ? [0, k >> 1, k - 1] : [k >> 1];
    let ok = 0;
    let miss = 0;
    for (const [p, q, differ] of pairs) {
      for (const h of at) {
        const a = px(ox + (p & 127) * k + h, oy + (p >> 7) * k + h);
        const b = px(ox + (q & 127) * k + h, oy + (q >> 7) * k + h);
        if (close(a, b) !== differ) ok++;
        // in the search, a place that misses early is left early
        else if (++miss > stopAfterMiss || (stopAfterMiss !== Infinity && miss > 8 + (ok + miss) * 0.25)) return -1;
      }
    }
    return at.length > 1 ? ok / at.length : ok;
  };
  const inside = (k, ox, oy) => ox >= 0 && oy >= 0 && ox + 128 * k <= W && oy + 128 * k <= H;

  const kMax = Math.floor(Math.min(W, H) / 128);
  const tried = [];
  for (let k = kMax; k >= 1; k--) {
    // Coarse: every place, on the sample pairs; keep the best few hundred.
    let cands = [];
    let limit = Math.floor(pts.length * 0.3);
    for (let oy = 0; oy + 128 * k <= H; oy++) {
      for (let ox = 0; ox + 128 * k <= W; ox++) {
        const ok = agree(k, ox, oy, pts, limit);
        if (ok < 0) continue;
        cands.push({ miss: pts.length - ok, ox, oy });
        if (cands.length > 4096) {
          cands.sort((a, b) => a.miss - b.miss);
          cands = cands.slice(0, 256);
          limit = cands[cands.length - 1].miss;
        }
      }
    }
    if (!cands.length) continue;
    cands.sort((a, b) => a.miss - b.miss);
    let best = null;
    for (const c of cands.slice(0, 256)) {
      const score = agree(k, c.ox, c.oy, all, Infinity, true);
      if (!best || score > best.score) best = { ...c, score };
    }
    const r = check(k, best);
    if (r.ok) return r;
    tried.push(r.why);
  }
  return { ok: false, why: tried[0] ?? `no ${kMax > 1 ? `1x to ${kMax}x` : '1x'} placement of a 128x128 screen has side-08's shapes` };

  function check(k, best) {
    const n = 128 * 128;
    const h = k >> 1;
    const { ox, oy } = best;
    // Shapes: side-08's changes of colour, and its flat runs beside them, are in the picture.
    const dOk = agree(k, ox, oy, diff);
    const sOk = agree(k, ox, oy, same);
    const shape = (dOk + sOk) / all.length;
    if (dOk / diff.length < 0.8 || shape < 0.8) {
      return { ok: false, why: `at ${k}x, the picture has only ${Math.round((100 * dOk) / diff.length)}% of side-08's changes of colour where it has them (not a whole-number scale, smoothed, or another screen)` };
    }
    // Each k x k block one colour, where it can show: blocks next to a change.
    if (k > 1) {
      let mixed = 0;
      let edges = 0;
      for (const [p] of diff) {
        edges++;
        const bx = ox + (p & 127) * k;
        const by = oy + (p >> 7) * k;
        const c = px(bx + h, by + h);
        let uniform = true;
        for (let y = 0; y < k && uniform; y++) for (let x = 0; x < k; x++) if (!close(px(bx + x, by + y), c)) { uniform = false; break; }
        if (!uniform) mixed++;
      }
      if (mixed > 2 + edges * 0.02) {
        return { ok: false, why: `at ${k}x, ${mixed} of ${edges} blocks next to a change of colour are not one colour (smoothed, or not a whole-number scale)` };
      }
    }
    // One screen pixel is k picture pixels: some run, inside the window, is
    // narrower than 2k; else the picture is at a larger scale that isn't whole.
    let fine = false;
    for (let py = 0; py < 128 * k && !fine; py++) {
      let start = 0;
      for (let x = 1; x <= 128 * k; x++) {
        if (x === 128 * k || !close(px(ox + x, oy + py), px(ox + x - 1, oy + py))) {
          if (start > 0 && x < 128 * k && x - start < 2 * k) { fine = true; break; }
          start = x;
        }
      }
    }
    if (!fine) return { ok: false, why: `at ${k}x, no detail one screen pixel wide (a scale that is not a whole number?)` };

    // The colours: a 3x3 map in linear light, fitted on the window, pulled
    // towards no change where the frame has few colours to fit on.
    const win = (wx, wy) => {
      const out = new Float64Array(n * 3);
      for (let p = 0; p < n; p++) {
        const a = px(wx + (p & 127) * k + h, wy + (p >> 7) * k + h);
        out[p * 3] = rgba[a];
        out[p * 3 + 1] = rgba[a + 1];
        out[p * 3 + 2] = rgba[a + 2];
      }
      return out;
    };
    const colours = win(ox, oy);
    const fit = fitColours(colours, frame);
    if (!fit.ok) return { ok: false, why: `colour profile: ${fit.why}; side by side only` };
    const indices = readColours(colours, fit.m);
    let far = 0;
    for (let i = 0; i < n; i++) if (indices[i] === FAR) far++;
    if (far > n * 0.02) return { ok: false, why: `${far} of ${n} pixels are no PICO-8 colour, even through the colour map (not the game screen?)` };

    // The screen's edges: a window one screen pixel over that agrees as well,
    // or one whose edge it would give up is a band of one colour running on into
    // the border (the screen's black against a black page), can't be told from
    // this one. Its count is given too.
    const alts = [];
    for (const [dx, dy, name] of [[-1, 0, 'left'], [1, 0, 'right'], [0, -1, 'up'], [0, 1, 'down']]) {
      const ax = ox + dx * k;
      const ay = oy + dy * k;
      if (!inside(k, ax, ay)) continue;
      const score = agree(k, ax, ay, all, Infinity, true);
      // the edge the window would give up, and the strip beyond that edge
      const lose = [];
      const beyond = [];
      const bx = dx < 0 ? 128 : dx > 0 ? -1 : 0;
      const by = dy < 0 ? 128 : dy > 0 ? -1 : 0;
      for (let i = 0; i < 128; i++) {
        const sx = dx < 0 ? 127 : dx > 0 ? 0 : i;
        const sy = dy < 0 ? 127 : dy > 0 ? 0 : i;
        lose.push(px(ox + sx * k + h, oy + sy * k + h));
        const tx = dx ? bx : i;
        const ty = dy ? by : i;
        const X = ox + tx * k + h;
        const Y = oy + ty * k + h;
        beyond.push(X >= 0 && Y >= 0 && X < W && Y < H ? px(X, Y) : -1);
      }
      const band = beyond.every((a) => a >= 0) && lose.every((a) => close(a, lose[0])) && beyond.every((a) => close(a, lose[0]));
      if (score >= best.score - Math.max(2, all.length * 0.01) || band) {
        const alt = readColours(win(ax, ay), fit.m);
        let count = 0;
        for (let i = 0; i < n; i++) if (alt[i] !== frame[i]) count++;
        alts.push({ shift: name, x: ax, y: ay, count });
      }
    }
    const out = Buffer.alloc(n * 4);
    for (let i = 0; i < n; i++) {
      const c = indices[i] === FAR ? [255, 0, 255] : PALETTE[indices[i]];
      out[i * 4] = c[0];
      out[i * 4 + 1] = c[1];
      out[i * 4 + 2] = c[2];
      out[i * 4 + 3] = 255;
    }
    return { ok: true, k, x: ox, y: oy, indices, rgba: out, shape, colour: fit.note, matrix: fit.m, alts };
  }
}

// sRGB's curve (Display P3 uses the same one).
const toLin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toEnc = (v) => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)));
const LIN = Array.from({ length: 256 }, (_, v) => toLin(v));
const PAL_LIN = PALETTE.map((c, i) => (i === 0 ? [0, 0, 0] : c.map(toLin)));

// A 3x3 matrix m, picture (linear) -> palette (linear), by least squares over the
// distinct (picture colour, side-08 colour) pairs of the window, each counted
// once, twice refitted without the pairs it misses (real differences), with a
// pull towards no change. Poor when the pairs it keeps still miss.
function fitColours(colours, frame) {
  const pairs = new Map();
  for (let i = 0; i < frame.length; i++) {
    const key = `${colours[i * 3]},${colours[i * 3 + 1]},${colours[i * 3 + 2]},${frame[i]}`;
    pairs.set(key, (pairs.get(key) ?? 0) + 1);
  }
  let list = [...pairs].map(([key, count]) => {
    const [r, g, b, idx] = key.split(',').map(Number);
    return { e: [LIN[r], LIN[g], LIN[b]], t: PAL_LIN[idx], count };
  });
  const total = frame.length;
  let m = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const err = (p) => {
    const o = [0, 1, 2].map((r) => m[r][0] * p.e[0] + m[r][1] * p.e[1] + m[r][2] * p.e[2]);
    return Math.hypot(...o.map((v, i) => toEnc(Math.max(0, v)) - toEnc(p.t[i])));
  };
  let use = list;
  for (let round = 0; round < 3; round++) {
    const lambda = 0.02;
    // normal equations per output row: (E'E + lambda I) m_r = E't_r + lambda I_r
    const A = [[lambda, 0, 0], [0, lambda, 0], [0, 0, lambda]];
    const B = [[lambda, 0, 0], [0, lambda, 0], [0, 0, lambda]]; // B[r] = rhs for row r
    for (const p of use) {
      const w = Math.sqrt(p.count);
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) A[i][j] += w * p.e[i] * p.e[j];
        for (let r = 0; r < 3; r++) B[r][i] += w * p.e[i] * p.t[r];
      }
    }
    const inv = invert3(A);
    if (!inv) return { ok: false, why: 'the colour map could not be fitted' };
    m = B.map((rhs) => [0, 1, 2].map((j) => inv[j][0] * rhs[0] + inv[j][1] * rhs[1] + inv[j][2] * rhs[2]));
    use = list.filter((p) => err(p) <= 24);
  }
  const kept = use.reduce((s, p) => s + p.count, 0);
  const offDiag = Math.max(...[0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => Math.abs(m[r][c] - (r === c ? 1 : 0)))));
  if (kept < total * 0.7) {
    return { ok: false, why: `the picture's colours map onto side-08's for only ${Math.round((100 * kept) / total)}% of the screen` };
  }
  if (offDiag > 0.45) return { ok: false, why: 'the picture\'s colours are far from any profile of the palette' };
  const note =
    offDiag < 0.02 ? 'read as sRGB'
    : `read through a fitted colour map (largest change ${offDiag.toFixed(2)}; a Display P3 screenshot gives about 0.2)`;
  return { ok: true, m, note };
}

function invert3(a) {
  const [[a0, a1, a2], [b0, b1, b2], [c0, c1, c2]] = a;
  const det = a0 * (b1 * c2 - b2 * c1) - a1 * (b0 * c2 - b2 * c0) + a2 * (b0 * c1 - b1 * c0);
  if (Math.abs(det) < 1e-12) return null;
  const d = 1 / det;
  return [
    [(b1 * c2 - b2 * c1) * d, (a2 * c1 - a1 * c2) * d, (a1 * b2 - a2 * b1) * d],
    [(b2 * c0 - b0 * c2) * d, (a0 * c2 - a2 * c0) * d, (a2 * b0 - a0 * b2) * d],
    [(b0 * c1 - b1 * c0) * d, (a1 * c0 - a0 * c1) * d, (a0 * b1 - a1 * b0) * d],
  ];
}

// The window's colours through the map, as palette indices (FAR: none near).
function readColours(colours, m) {
  const n = colours.length / 3;
  const rgba = Buffer.alloc(n * 4);
  const cache = new Map();
  for (let i = 0; i < n; i++) {
    const key = colours[i * 3] * 65536 + colours[i * 3 + 1] * 256 + colours[i * 3 + 2];
    let c = cache.get(key);
    if (!c) {
      const e = [LIN[colours[i * 3]], LIN[colours[i * 3 + 1]], LIN[colours[i * 3 + 2]]];
      c = [0, 1, 2].map((r) => toEnc(Math.max(0, m[r][0] * e[0] + m[r][1] * e[1] + m[r][2] * e[2])));
      cache.set(key, c);
    }
    rgba[i * 4] = c[0];
    rgba[i * 4 + 1] = c[1];
    rgba[i * 4 + 2] = c[2];
  }
  return snap(rgba, n);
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
