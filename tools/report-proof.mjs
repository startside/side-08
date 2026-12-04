#!/usr/bin/env node
// The report's proof (tools/report.mjs), on a repo test cart so it runs anywhere.
// Exits 1 on any failure.
//
//   node tools/report-proof.mjs        (needs make -C platform/web node)
//
//   1. A report for test/carts/inputtest.p8 with a script of three moments is
//      written; its HTML references only files that exist, and nothing outside
//      its folder (no URL, no script, no stylesheet file); every moment shows the
//      "take this picture" placeholder; each instruction is on the page.
//   2. A fake picture of the embed made from side-08's own frame (black as
//      PICO-8's 0,0,0), scaled 3x and padded with a border that is no PICO-8
//      colour, as RGBA: read at 3x where it was put, 0 pixels differ.
//   3. One with 7 pixels changed, scaled 5x and padded otherwise: exactly 7
//      differ, those 7, and the marked picture is magenta at those 7 and only there.
//   4. The moment without a picture keeps its placeholder beside the others.
//   5. A picture scaled 2.5x (not a whole number) is not aligned: side by side
//      only, said so, no difference picture; a file that is not a PNG is said
//      unreadable; a picture named for no moment is listed.
//   6. The person's pictures are still there after the report is written again.
//
// Its files go to tools/out/report-proof/ (not committed).

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng, crc32 } from './lib/png.mjs';
import { readPng, PALETTE, MARK } from './lib/picture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const out = path.join(here, 'out/report-proof');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

let failures = 0;
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures++;
};

const cart = path.join(root, 'test/carts/inputtest.p8');
const script = path.join(out, 'report-test.txt');
writeFileSync(
  script,
  `# inputtest.p8 for the report's proof: three moments
#! A note for the whole cart.
#: Wait a moment, pressing nothing.
wait 10
moment first
#: Press O once, then X three times.
press O
wait 5
press X 3
wait 4
moment second
#: Hold O for a second & see <it>.
hold O
wait 40
release
moment third
`,
);
const rep = path.join(out, 'report');
const report = () => {
  const r = spawnSync(process.execPath, [path.join(here, 'report.mjs'), cart, script, '--out', rep], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`report.mjs: exit ${r.status}\n${r.stderr}`);
  return {
    stdout: r.stdout,
    html: readFileSync(path.join(rep, 'index.html'), 'utf8'),
    json: JSON.parse(readFileSync(path.join(rep, 'report.json'), 'utf8')),
  };
};
const moment = (r, name) => r.json.moments.find((m) => m.name === name);

// PNG writer for the fake pictures: RGBA (colour type 6), as screenshots are.
function pngRgba(rgba, w, h) {
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    b.write(type, 4, 'latin1');
    data.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
    return b;
  };
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
// side-08's x4 picture folded back to the 128x128 frame.
function frameOf(file) {
  const { width, rgba } = decodePng(readFileSync(file));
  const k = width / 128;
  const f = Buffer.alloc(128 * 128 * 4);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) rgba.copy(f, (y * 128 + x) * 4, ((y * k) * width + x * k) * 4, ((y * k) * width + x * k) * 4 + 4);
  return f;
}
// The frame scaled by s (nearest; s may be fractional) and placed at (left, top)
// on a border of greys and a gradient that are no PICO-8 colour.
function fake(frame, s, left, top, right, bottom) {
  const iw = Math.round(128 * s);
  const w = left + iw + right;
  const h = top + iw + bottom;
  const img = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = (y * w + x) * 4;
      const inside = x >= left && x < left + iw && y >= top && y < top + iw;
      if (inside) {
        const sx = Math.min(127, Math.floor((x - left) / s));
        const sy = Math.min(127, Math.floor((y - top) / s));
        frame.copy(img, d, (sy * 128 + sx) * 4, (sy * 128 + sx) * 4 + 3);
      } else {
        img[d] = 60 + ((x * 3) % 40);
        img[d + 1] = 60 + ((y * 5) % 40);
        img[d + 2] = 75;
      }
      img[d + 3] = 255;
    }
  }
  return { img, w, h };
}
// As the embed draws: black is PICO-8's (0,0,0), not side-08's (2,4,8).
function asEmbed(frame) {
  const f = Buffer.from(frame);
  for (let i = 0; i < f.length; i += 4) if (f[i] === 2 && f[i + 1] === 4 && f[i + 2] === 8) f[i] = f[i + 1] = f[i + 2] = 0;
  return f;
}

// 1. The report, no pictures yet.
let r = report();
check(existsSync(path.join(rep, 'index.html')) && r.json.moments.length === 3, 'a report of 3 moments is written');
const refs = [...r.html.matchAll(/\b(?:src|href)="([^"]*)"/g)].map((m) => decodeURIComponent(m[1]));
check(refs.length >= 3 && refs.every((f) => !/^[a-z]+:|^\/|\.\./i.test(f) && existsSync(path.join(rep, f))), `the HTML's ${refs.length} references are files in its folder that exist`);
check(!/<script|<link|@import|url\(/i.test(r.html), 'no script, stylesheet file or CSS url(): nothing to fetch');
check((r.html.match(/Take this picture/g) ?? []).length === 3 && r.json.moments.every((m) => m.status === 'missing'), 'every moment shows the "take this picture" placeholder');
check(
  r.html.includes('Wait a moment, pressing nothing.') && r.html.includes('Press O once, then X three times.') && r.html.includes('see &lt;it&gt;.') && r.html.includes('A note for the whole cart.'),
  'the instructions and the note are on the page, escaped',
);
const side = (n) => frameOf(path.join(rep, 'side08', `${n}.png`));
const f1 = side('first');
const f2 = side('second');
check(!f1.equals(f2), 'the two first moments differ (so the pictures place them)');

// 2. Exact copy at 3x, padded.
mkdirSync(path.join(rep, 'embed'), { recursive: true });
{
  const { img, w, h } = fake(asEmbed(f1), 3, 37, 21, 50, 64);
  writeFileSync(path.join(rep, 'embed/first.png'), pngRgba(img, w, h));
}
// 3. Seven pixels changed, 5x.
const changed = [[0, 0], [127, 127], [64, 64], [10, 100], [100, 10], [31, 77], [77, 31]];
{
  const f = asEmbed(f2);
  for (const [x, y] of changed) {
    const i = (y * 128 + x) * 4;
    const was = PALETTE.findIndex((c) => c[0] === f2[i] && c[1] === f2[i + 1] && c[2] === f2[i + 2]);
    const c = PALETTE[was === 8 ? 12 : 8];
    [f[i], f[i + 1], f[i + 2]] = c;
  }
  const { img, w, h } = fake(f, 5, 3, 90, 12, 7);
  writeFileSync(path.join(rep, 'embed/second.png'), pngRgba(img, w, h));
}
r = report();
{
  const m = moment(r, 'first');
  check(m.status === 'compared' && m.count === 0, `the exact copy: compared, ${m.count} pixels differ`);
  check(m.found && m.found.scale === 3 && m.found.x === 37 && m.found.y === 21, `read at 3x where it was put (${JSON.stringify(m.found)})`);
  check(r.html.includes('0 of 16384 pixels differ'), 'the page says 0 of 16384 pixels differ');
  const read = frameOf(path.join(rep, m.read));
  check(read.equals(f1), "the embed's screen as read is side-08's frame");
}
{
  const m = moment(r, 'second');
  const want = changed.map(([x, y]) => `${x},${y}`).sort();
  const got = (m.differ ?? []).map(([x, y]) => `${x},${y}`).sort();
  check(m.status === 'compared' && m.count === 7 && JSON.stringify(got) === JSON.stringify(want), `7 pixels changed at 5x: ${m.count} differ, the same 7`);
  check(m.found && m.found.scale === 5 && m.found.x === 3 && m.found.y === 90, `read at 5x where it was put (${JSON.stringify(m.found)})`);
  const d = frameOf(path.join(rep, m.diff));
  let marked = [];
  for (let i = 0; i < 128 * 128; i++) if (d[i * 4] === MARK[0] && d[i * 4 + 1] === MARK[1] && d[i * 4 + 2] === MARK[2]) marked.push(`${i & 127},${i >> 7}`);
  check(JSON.stringify(marked.sort()) === JSON.stringify(want), `the marked picture is magenta at exactly those 7 (${marked.length})`);
  check(r.html.includes('7 of 16384 pixels differ'), 'the page says 7 of 16384 pixels differ');
}
// 4. The third, without a picture.
check(moment(r, 'third').status === 'missing' && (r.html.match(/Take this picture/g) ?? []).length === 1, 'the moment without a picture keeps its placeholder');

// 5. Not alignable, not readable, misnamed.
{
  const { img, w, h } = fake(asEmbed(side('third')), 2.5, 10, 10, 10, 10);
  writeFileSync(path.join(rep, 'embed/third.png'), pngRgba(img, w, h));
  writeFileSync(path.join(rep, 'embed/second.png'), 'not a picture');
  writeFileSync(path.join(rep, 'embed/fourth.png'), pngRgba(img, w, h));
}
r = report();
{
  const m = moment(r, 'third');
  check(m.status === 'unaligned' && !m.diff && !existsSync(path.join(rep, 'diff/third.png')), `2.5x: not aligned (${m.why})`);
  check(r.html.includes('Side by side only') && r.html.includes('src="embed/third.png"'), 'the page says so and shows the picture beside side-08');
  const s = moment(r, 'second');
  check(s.status === 'unreadable' && r.html.includes("Can't read the picture"), `a file that is not a PNG: unreadable (${s.why})`);
  check(r.json.stray.includes('fourth.png') && r.stdout.includes('embed/fourth.png'), 'a picture named for no moment is listed');
  check(moment(r, 'first').count === 0, 'the first is still compared');
}

// 6. The person's pictures stay.
check(['first', 'second', 'third', 'fourth'].every((n) => existsSync(path.join(rep, 'embed', `${n}.png`))), "the person's pictures are still in embed/ after three reports");
// The reader reads what the tests wrote (RGBA) and what png.mjs writes (RGB).
{
  const a = readPng(readFileSync(path.join(rep, 'embed/first.png')));
  const b = readPng(readFileSync(path.join(rep, 'side08/first.png')));
  check(a.width === 37 + 384 + 50 && b.width === 512 && b.rgba.equals(decodePng(readFileSync(path.join(rep, 'side08/first.png'))).rgba), 'readPng reads RGBA and RGB PNGs as png.mjs does');
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exitCode = failures ? 1 : 0;
