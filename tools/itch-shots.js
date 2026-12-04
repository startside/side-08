// The reference pictures for report.mjs, from the author's own PICO-8 export on itch.io (the user, December 4, 2026),
// never from Lexaloffle's site. Run in the browser, on the export's own page (the game frame's address,
// html-classic.itch.zone/html/<id>/.../index.html, opened as the page):
//
//   1. paste this file into the console;
//   2. await itchShots(`<the text of tools/scripts/<cart>.txt>`)
//   3. click COPY SHOTS (top left): the clipboard holds one "<moment> <base64 png>" line per moment;
//   4. in a shell: pbpaste | while read -r m d; do [ -n "$m" ] && echo "$d" | base64 -D > reports/<cart>/embed/$m.png; done
//   5. node tools/report.mjs <cart> tools/scripts/<cart>.txt
//
// The script's steps are 1/60 s; the clock starts on the cart's first frame (the boot logo cleared). Buttons go through
// pico8_buttons[0] (M is the pause bit, 64). Pictures are the canvas, 128x128. Timing is by the wall clock, so moments
// that animate (stars, random sawdust) differ by a few pixels from side-08's; a cart that saves needs a page origin
// with no saves of it (html-classic.itch.zone is shared by every itch game).

(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  const F = (n) => (n * 1000) / 60;
  const canvas = () => document.getElementById('canvas');
  const BIT = { L: 1, R: 2, U: 4, D: 8, O: 16, X: 32, M: 64 };
  const shots = {};

  const logoLit = () => {
    const c = canvas();
    if (!c || c.width !== 128) return -1;
    const t = document.createElement('canvas');
    t.width = 128; t.height = 128;
    const x = t.getContext('2d');
    x.drawImage(c, 0, 0);
    const d = x.getImageData(0, 0, 40, 9).data;
    let n = 0;
    for (let k = 0; k < d.length; k += 4) if (d[k] > 200 && d[k + 1] > 200 && d[k + 2] > 200) n++;
    return n;
  };

  const parse = (text) => text.split(/\r?\n/)
    .map((l) => l.replace(/(^|\s)#.*$/, '').trim()).filter(Boolean)
    .map((l) => l.split(/\s+/)).map(([op, a, b]) => [op, /^\d+$/.test(a) ? +a : a, b === undefined ? undefined : +b]);

  window.itchShots = async (scriptText) => {
    const steps = parse(scriptText);
    p8_create_audio_context();
    p8_run_cart();
    let seen = false, t0 = 0;
    for (let i = 0; i < 1200 && !t0; i++) {
      await raf();
      const n = logoLit();
      if (n > 20) seen = true; else if (seen && n === 0) t0 = performance.now();
    }
    if (!t0) throw new Error('no boot screen seen');
    let held = 0;
    const log = [];
    for (const [op, a, b] of steps) {
      if (op === 'at') { const w = t0 + F(a) - performance.now(); if (w > 0) await sleep(w); }
      else if (op === 'wait') await sleep(F(a));
      else if (op === 'hold') { held |= BIT[a]; pico8_buttons[0] = held; }
      else if (op === 'release') { held = 0; pico8_buttons[0] = 0; }
      else if (op === 'press') { pico8_buttons[0] = held | BIT[a]; await sleep(F(b || 2)); pico8_buttons[0] = held; }
      else if (op === 'moment') {
        await raf();
        shots[a] = canvas().toDataURL('image/png');
        log.push([a, Math.round(performance.now() - t0)]);
      } else throw new Error('step not handled here: ' + op);
    }
    let b = document.getElementById('itch-shots-copy');
    if (!b) {
      b = document.createElement('button');
      b.id = 'itch-shots-copy';
      b.style.cssText = 'position:fixed;top:10px;left:10px;z-index:99999;font-size:24px;padding:12px';
      document.body.appendChild(b);
    }
    b.textContent = 'COPY SHOTS';
    b.onclick = async () => {
      const t = Object.entries(shots).map(([k, v]) => k + ' ' + v.split(',')[1]).join('\n') + '\n';
      await navigator.clipboard.writeText(t);
      b.textContent = 'COPIED ' + t.length;
    };
    return log;
  };
})();
