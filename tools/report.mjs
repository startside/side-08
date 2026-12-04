#!/usr/bin/env node
// A page per cart putting side-08's pictures beside a person's pictures of the
// reference (Lexaloffle's embed), moment by moment. See tools/README.md.
//
//   node tools/report.mjs <cart> <script> [--out dir] [--seed bits]
//   node tools/report.mjs --all [--carts dir] [--out dir]
//
//   --out    the report's folder (default reports/<cart>/; with --all, the parent
//            of each cart's folder, default reports/)
//   --all    the three carts of phase 5 (Woodworm, Moss Moss, Prism Planet), found
//            by name in the carts folders (--carts, SIDE08_CARTS), each with its
//            script in tools/scripts/
//
// Writes <out>/index.html, <out>/side08/<moment>.png (x4), <out>/report.json and,
// for each moment the person has a picture of (<out>/embed/<moment>.png), the
// screen read from it and a picture of the pixels that differ (<out>/diff/).
// <out>/embed/ is the person's and is never written. No tool of ours loads,
// fetches or drives the embed: a person plays it and takes the pictures.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { playFiles, parseSeed, locate, cartsDirs, sha, ROOT, shownPath, seedName } from './lib/stepper.mjs';
import { parseArgs, cartStem, showFile } from './lib/cli.mjs';
import { encodePng } from './lib/png.mjs';
import { readPng, snap, align, difference, profileName } from './lib/picture.mjs';

// The three carts of phase 5: file name (as in carts:) and script.
export const CARTS = [
  { name: 'woodworm.p8.png', script: 'tools/scripts/woodworm.txt', title: 'Woodworm' },
  { name: 'moss_moss.p8.png', script: 'tools/scripts/moss_moss.txt', title: 'Moss Moss' },
  { name: 'Prism Planet.p8.png', script: 'tools/scripts/prism_planet.txt', title: 'Prism Planet' },
];

const SCALE = 4;

// The script's words for the person: `#! text` lines are notes for the whole
// cart; `#: text` lines say how to reach the next `moment` from the one before.
export function readNotes(text) {
  const notes = [];
  const moments = [];
  let pending = [];
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const t = raw.trim();
    if (t.startsWith('#!')) notes.push(t.slice(2).trim());
    else if (t.startsWith('#:')) pending.push(t.slice(2).trim());
    else {
      const m = /^moment\s+(\S+)/.exec(t.replace(/(^|\s)#.*$/, '').trim());
      if (m) {
        moments.push({ name: m[1], say: pending.join(' ') });
        pending = [];
      }
    }
  }
  return { notes, moments };
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// A relative URL for a file under the report's folder.
const url = (rel) => rel.split('/').map(encodeURIComponent).join('/');

const CSS = `
body{font:15px/1.45 -apple-system,system-ui,sans-serif;margin:24px;background:#16161c;color:#e6e6ea;max-width:1700px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:18px;margin:0 0 6px}
.meta,.note{color:#a8a8b4;font-size:13px}.meta code{color:#d0d0da}
section{border-top:1px solid #33333d;padding:18px 0}
.say{background:#24242e;border-left:3px solid #6b8cff;padding:8px 12px;margin:8px 0 12px;max-width:1100px}
.row{display:flex;flex-wrap:wrap;gap:18px;align-items:flex-start}
figure{margin:0}figcaption{font-size:13px;color:#a8a8b4;margin-top:4px;max-width:512px}
img{image-rendering:pixelated;image-rendering:crisp-edges;display:block;background:#000}
.x4{width:512px;height:512px}.given{max-width:512px;max-height:512px}
.hole{width:512px;height:512px;box-sizing:border-box;border:2px dashed #6b6b7a;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;color:#c8c8d2;padding:24px}
.hole b{font-size:20px;color:#fff;margin-bottom:8px}
.count{font-size:17px;font-weight:600}.zero{color:#6fe08a}.some{color:#ff7ab8}.warn{color:#ffcf5c}
ol{margin:6px 0 0 18px;padding:0}li{margin:2px 0}
`;

async function reportOne(cartPath, scriptPath, outDir, opt = {}) {
  const scriptBytes = readFileSync(scriptPath);
  const scriptText = scriptBytes.toString('utf8');
  const cartBytes = readFileSync(cartPath);
  const { notes, moments: said } = readNotes(scriptText);
  const title = opt.title ?? cartStem(cartPath);

  // side08/ and diff/ are this tool's, remade each time; only in a folder it
  // made itself or wrote a report in before (its report.json).
  if (existsSync(outDir)) {
    const ours = existsSync(path.join(outDir, 'report.json')) || readdirSync(outDir).every((e) => e === 'embed' || e.startsWith('.'));
    if (!ours) throw new Error(`${showFile(outDir)} holds other files and no report.json: not a report folder; give another --out`);
  }
  mkdirSync(outDir, { recursive: true });
  for (const d of ['side08', 'diff']) rmSync(path.join(outDir, d), { recursive: true, force: true });
  mkdirSync(path.join(outDir, 'side08'), { recursive: true });
  const embedDir = path.join(outDir, 'embed');

  const frames = new Map();
  const { lines } = await playFiles(cartPath, scriptPath, {
    seed: opt.seed,
    warn: (w) => process.stderr.write(`warning: ${w}\n`),
    onMoment: ({ name, step, n, hash, rgba }) => frames.set(name, { step, n, hash, rgba: rgba() }),
  });
  const problems = lines.filter((l) => / (start_screen [12]|result 2)/.test(l));

  const out = [];
  for (const { name, say } of said) {
    const f = frames.get(name);
    if (!f) throw new Error(`moment ${name}: not reached`);
    const m = { name, say, step: f.step, frame: f.n, hash: f.hash, side08: `side08/${name}.png` };
    writeFileSync(path.join(outDir, m.side08), encodePng(f.rgba, 128, 128, SCALE));
    const given = path.join(embedDir, `${name}.png`);
    if (!existsSync(given)) {
      m.status = 'missing';
    } else {
      m.embed = `embed/${name}.png`;
      let pic;
      try {
        pic = readPng(readFileSync(given));
      } catch (e) {
        m.status = 'unreadable';
        m.why = e.message;
      }
      if (pic) {
        m.embedSize = `${pic.width}x${pic.height}`;
        m.profile = profileName(pic.profile);
        const frameIdx = snap(f.rgba);
        const a = align(pic, frameIdx);
        if (!a.ok) {
          m.status = 'unaligned';
          m.why = a.why;
        } else {
          mkdirSync(path.join(outDir, 'diff'), { recursive: true });
          const d = difference(f.rgba, frameIdx, a.indices);
          m.status = 'compared';
          m.found = { scale: a.k, x: a.x, y: a.y };
          m.count = d.count;
          m.colour = a.colour;
          // Windows one screen pixel over that can't be told from this one.
          m.ambiguous = a.alts.map((x) => ({ shift: x.shift, count: x.count }));
          m.read = `diff/${name}-embed.png`;
          m.diff = `diff/${name}.png`;
          m.differ = d.at.slice(0, 2000).map((i) => [i & 127, i >> 7]);
          writeFileSync(path.join(outDir, m.read), encodePng(a.rgba, 128, 128, SCALE));
          writeFileSync(path.join(outDir, m.diff), encodePng(d.rgba, 128, 128, SCALE));
        }
      }
    }
    out.push(m);
  }
  // Pictures in embed/ that no moment names: listed, so a misnamed file is seen.
  const stray = existsSync(embedDir)
    ? readdirSync(embedDir).filter((f) => !f.startsWith('.') && !said.some((s) => `${s.name}.png` === f))
    : [];

  const info = {
    cart: shownPath(cartPath),
    cartSha: sha(cartBytes),
    script: shownPath(scriptPath),
    scriptSha: sha(scriptBytes),
    seed: seedName(opt.seed === undefined ? 0x10000 : opt.seed),
    title,
    notes,
    problems,
    stray,
    moments: out,
  };
  writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(info, null, 2) + '\n');
  writeFileSync(path.join(outDir, 'index.html'), page(info));
  return info;
}

function page(r) {
  const taken = r.moments.filter((m) => m.status !== 'missing').length;
  const parts = [];
  parts.push(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(r.title)}: side-08 and the embed</title><style>${CSS}</style></head><body>`);
  parts.push(`<h1>${esc(r.title)}: side-08 beside the embed</h1>`);
  parts.push(
    `<p class="meta">cart <code>${esc(r.cart)}</code> sha256 <code>${esc(r.cartSha)}</code> · script <code>${esc(r.script)}</code> sha256 <code>${esc(r.scriptSha)}</code> · seed <code>${esc(r.seed)}</code> · ${taken} of ${r.moments.length} pictures of the embed</p>`,
  );
  if (r.problems.length) {
    parts.push(`<p class="warn">side-08 reported: ${r.problems.map((l) => `<code>${esc(l)}</code>`).join('<br>')}</p>`);
  }
  parts.push(`<section><h2>How to take the pictures</h2><ol>
<li>Open the cart's page on the BBS in a private window (or a fresh browser profile) and start it in the embed. A reload doesn't clear what a cart saves in the browser: a private window starts it as new, as side-08 does.</li>
<li>For each moment below, in order, do what its box says, then take a picture of the game screen. The keys: <b>O</b> is Z, C or N; <b>X</b> is X, V or M; arrows move; Enter (or P) is the pause menu.</li>
<li>A screenshot is fine (on a Mac, Cmd-Shift-4, then drag around the game screen). Take the whole game screen and some of the page around it: the border is how its edges are found. It is read when the screen is at a whole-number scale and not smoothed; its colours are read through a map fitted on the picture, so a Display P3 screenshot is fine. Otherwise the two are shown side by side only.</li>
<li>Save each as PNG at <code>embed/&lt;moment&gt;.png</code> in this report's folder (the names are below), then run the report again: <code>node tools/report.mjs …</code>. Pictures already there are kept.</li>
</ol>${r.notes.length ? `<p>${r.notes.map(esc).join('<br>')}</p>` : ''}
<p class="note">Both players seed their random numbers from the clock, and a person can't press on the same frame twice: stars, particles and anything timed will differ even where the players agree. Look at what is drawn, not only the count.</p></section>`);
  if (r.stray.length) parts.push(`<p class="warn">In embed/ but no moment has that name: ${r.stray.map((s) => `<code>${esc(s)}</code>`).join(', ')}</p>`);

  for (const m of r.moments) {
    parts.push(`<section id="${esc(m.name)}"><h2>${esc(m.name)}</h2>`);
    parts.push(`<div class="say">${m.say ? esc(m.say) : '<span class="warn">No instruction in the script for this moment.</span>'}</div>`);
    parts.push('<div class="row">');
    parts.push(`<figure><img class="x4" src="${url(m.side08)}" alt="side-08 at ${esc(m.name)}"><figcaption>side-08 (step ${m.step}, frame ${m.frame}, hash ${esc(m.hash)}), 4x</figcaption></figure>`);
    if (m.status === 'missing') {
      parts.push(`<figure><div class="hole"><b>Take this picture</b>the embed at this moment, saved as<br><code>embed/${esc(m.name)}.png</code></div><figcaption>the embed: no picture yet</figcaption></figure>`);
    } else if (m.status === 'unreadable') {
      parts.push(`<figure><div class="hole"><b>Can't read the picture</b><code>embed/${esc(m.name)}.png</code><br>${esc(m.why)}</div><figcaption>the embed</figcaption></figure>`);
    } else {
      parts.push(`<figure><img class="given" src="${url(m.embed)}" alt="the embed at ${esc(m.name)}"><figcaption>the embed, as taken (${esc(m.embedSize)}, ${esc(m.profile)})</figcaption></figure>`);
    }
    if (m.status === 'compared') {
      parts.push(`<figure><img class="x4" src="${url(m.read)}" alt="the embed's screen as read"><figcaption>the embed's screen as read: ${m.found.scale}x at (${m.found.x}, ${m.found.y}) in the picture, colours ${esc(m.colour)}; 4x</figcaption></figure>`);
      parts.push(`<figure><img class="x4" src="${url(m.diff)}" alt="pixels that differ"><figcaption><span class="count ${m.count ? 'some' : 'zero'}">${m.count} of 16384 pixels differ</span><br>magenta: a pixel whose PICO-8 colour differs; grey: side-08's frame where they agree</figcaption></figure>`);
    }
    parts.push('</div>');
    if (m.status === 'compared' && m.ambiguous.length) {
      parts.push(`<p class="warn">Edge ambiguous: the screen's edge can't be told from the border here, so the screen may sit one pixel over. The count one screen pixel over: ${m.ambiguous.map((a) => `${esc(a.shift)} ${a.count}`).join(', ')} (as placed: ${m.count}). Take the picture again with more of the page around the game screen.</p>`);
    }
    if (m.status === 'unaligned') {
      parts.push(`<p class="warn">Not compared pixel by pixel: the 128x128 screen couldn't be found reliably in the picture (${esc(m.why)}). Side by side only.</p>`);
    }
    parts.push('</section>');
  }
  parts.push('</body></html>\n');
  return parts.join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2), ['all']);
  const seed = parseSeed(args.seed);
  if (args.all) {
    if (args._.length) throw new Error('--all takes no cart or script');
    const dirs = cartsDirs(args.carts);
    if (!dirs.length) throw new Error('--all: say where the carts are: --carts <dir> or SIDE08_CARTS');
    const base = path.resolve(args.out ?? path.join(ROOT, 'reports'));
    let missing = 0;
    for (const c of CARTS) {
      const found = locate(`carts:${c.name}`, null, dirs);
      if (!found) {
        process.stderr.write(`skip ${c.title}: ${c.name} not found in ${dirs.join(', ')}\n`);
        missing++;
        continue;
      }
      const outDir = path.join(base, cartStem(c.name).toLowerCase().replace(/[^a-z0-9]+/g, '_'));
      const r = await reportOne(found.file, path.join(ROOT, c.script), outDir, { seed, title: c.title });
      summary(r, outDir);
    }
    return missing === CARTS.length ? 2 : 0;
  }
  if (args._.length !== 2) {
    process.stderr.write('usage: node tools/report.mjs <cart> <script> [--out dir] [--seed bits]\n       node tools/report.mjs --all [--carts dir] [--out dir]\n');
    return 2;
  }
  const [cartPath, scriptPath] = args._;
  const known = CARTS.find((c) => c.name === path.basename(cartPath));
  const outDir = path.resolve(args.out ?? path.join(ROOT, 'reports', cartStem(cartPath).toLowerCase().replace(/[^a-z0-9]+/g, '_')));
  const r = await reportOne(cartPath, scriptPath, outDir, { seed, title: known?.title });
  summary(r, outDir);
  return 0;
}

function summary(r, outDir) {
  process.stdout.write(`${r.title}: ${showFile(path.join(outDir, 'index.html'))}\n`);
  for (const m of r.moments) {
    const what =
      m.status === 'compared' ? `${m.count} pixels differ (embed read at ${m.found.scale}x, ${m.found.x},${m.found.y}; colours ${m.colour})${m.ambiguous.length ? `; EDGE AMBIGUOUS, one pixel over: ${m.ambiguous.map((a) => `${a.shift} ${a.count}`).join(', ')}` : ''}`
      : m.status === 'missing' ? 'no picture of the embed yet'
      : `${m.status}: ${m.why}`;
    process.stdout.write(`  ${m.name.padEnd(16)} ${what}\n`);
  }
  for (const p of r.problems) process.stdout.write(`  side-08: ${p}\n`);
  for (const s of r.stray) process.stdout.write(`  embed/${s}: no moment has that name\n`);
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    process.stderr.write(`report: ${e.message}\n`);
    process.exitCode = 2;
  },
);
