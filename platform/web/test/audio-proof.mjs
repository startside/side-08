// The sound's proof, in Node: audio.js and worklet.js on runtime.js, with a
// clock the test hands out and a fake audio output that plays the worklet at
// exactly its context's rate.
//
//   node platform/web/test/audio-proof.mjs      (make -C platform/web audio-proof)
//
// The page (runtime.js, worklet.js as a page script, audio.js) runs in one vm
// context with side08.node.js and test/carts/musictest.p8; the worklet runs in
// another vm context (its own realm, as an AudioWorkletGlobalScope), loaded
// from the Blob or data: URL audio.js gives addModule(), so the source that
// runs is the one a browser would get. Messages between the two go through
// queues delivered by the fake output: main -> worklet before each burst of
// render quanta, worklet -> main after it. The output's clock (frames rendered
// at the context's rate) is not the page's: a ratio sets how many audio
// seconds pass per page second. Exits 1 on any failure.

import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, '..');
const root = path.resolve(web, '../..');
const createSide08 = require(path.join(web, 'dist', 'side08.node.js'));
const src = (f) => readFileSync(path.join(web, f), 'utf8');
const runtimeSrc = src('runtime.js');
const workletSrc = src('worklet.js');
const audioSrc = src('audio.js');
const MUSICTEST = new Uint8Array(readFileSync(path.join(root, 'test/carts/musictest.p8')));
const NOTE = 16 * 183; // musictest's sfx: speed 16, 183 samples a tick
const RATE = 22050;

const tick = () => new Promise((r) => setImmediate(r));

// --- the worklet's realm ---------------------------------------------------------

// A fresh AudioWorkletGlobalScope: registerProcessor, AudioWorkletProcessor
// (its port from the node being made), sampleRate, currentFrame/currentTime.
function workletScope(sampleRate) {
  const scope = { console, sampleRate, currentFrame: 0, currentTime: 0, processors: {} };
  vm.createContext(scope);
  vm.runInContext(
    `globalThis.AudioWorkletProcessor = class AudioWorkletProcessor { constructor() { this.port = globalThis.__port; } };
     globalThis.registerProcessor = function (name, cls) { processors[name] = cls; };`,
    scope,
  );
  scope.Int16Array = vm.runInContext('Int16Array', scope); // the realm's own, for structured clones
  return scope;
}

// Runs the module text behind a Blob URL or data: URL in the scope.
function runModule(scope, url, blobs) {
  let text;
  if (url.startsWith('blob:')) text = blobs.get(url);
  else if (url.startsWith('data:')) text = decodeURIComponent(url.slice(url.indexOf(',') + 1));
  if (text == null) throw new Error('addModule: not a Blob or data: URL: ' + url.slice(0, 40));
  vm.runInContext(text, scope, { filename: 'worklet module' });
}

// --- the fake output ---------------------------------------------------------------

// opts: sampleRate, burst (frames rendered at once, a multiple of 128), state
// (the context's state when made), refuseBlob (addModule refuses Blob URLs).
function makeAudio(opts) {
  const audio = {
    contexts: [],
    blobs: new Map(),
    toWorklet: [],
    toMain: [],
    proc: null,
    scope: null,
    node: null,
    renderedBlocks: 0,
    queue: [], // the worklet's queue after each burst (samples)
    frozen: false, // the audio thread stalls: nothing renders
  };
  const sampleRate = opts.sampleRate;
  const burst = opts.burst || 256;

  class FakeContext {
    constructor() {
      this.sampleRate = sampleRate;
      this.state = opts.state || 'suspended';
      this.frames = 0;
      this.destination = { kind: 'destination' };
      this.gains = [];
      this.startAudioTime = null; // the output's own clock when made (s)
      const ctx = this;
      this.audioWorklet = {
        async addModule(url) {
          await tick();
          if (opts.refuseBlob && url.startsWith('blob:')) throw new Error('refused (test)');
          audio.scope = workletScope(sampleRate);
          runModule(audio.scope, url, audio.blobs);
          audio.moduleUrl = url.slice(0, 5);
        },
      };
      audio.contexts.push(ctx);
      audio.ctx = ctx;
    }
    get currentTime() {
      return this.frames / this.sampleRate;
    }
    createGain() {
      const gn = { gain: { value: 1 }, connect: (to) => (gn.to = to) };
      this.gains.push(gn);
      return gn;
    }
    resume() {
      if (this.state !== 'closed') this.state = 'running';
      return Promise.resolve();
    }
  }

  class FakeNode {
    constructor(ctx, name, o) {
      const cls = audio.scope && audio.scope.processors[name];
      if (!cls) throw new Error('no processor ' + name);
      audio.nodeOptions = o;
      const wport = { onmessage: null, postMessage: (msg) => audio.toMain.push(structuredClone(msg)) };
      audio.scope.__port = wport;
      audio.proc = new cls();
      audio.wport = wport;
      this.port = {
        onmessage: null,
        postMessage: (msg) => {
          // a structured clone into the worklet's realm
          audio.toWorklet.push(ArrayBuffer.isView(msg) ? new audio.scope.Int16Array(msg) : structuredClone(msg));
        },
      };
      this.connect = (to) => (this.to = to);
      audio.node = this;
    }
  }

  audio.deliverToWorklet = () => {
    while (audio.toWorklet.length) audio.wport.onmessage({ data: audio.toWorklet.shift() });
  };
  audio.deliverToMain = () => {
    while (audio.toMain.length) {
      const data = audio.toMain.shift();
      if (audio.node.port.onmessage) audio.node.port.onmessage({ data });
    }
  };

  // Plays the output up to its own clock `audioSeconds` (since the start):
  // the context's frames advance only while it runs, in bursts.
  const out = [[new Float32Array(128)]];
  audio.samples = null; // set to an array to keep what was played
  audio.renderTo = (audioSeconds) => {
    const ctx = audio.ctx;
    if (!ctx || audio.frozen) return;
    if (ctx.state !== 'running') {
      ctx.startAudioTime = null;
      return;
    }
    if (ctx.startAudioTime == null) ctx.startAudioTime = audioSeconds - ctx.frames / sampleRate;
    const target = Math.floor((audioSeconds - ctx.startAudioTime) * sampleRate);
    while (ctx.frames + burst <= target) {
      if (audio.proc) audio.deliverToWorklet();
      for (let b = 0; b < burst; b += 128) {
        if (audio.proc) {
          audio.scope.currentFrame = ctx.frames;
          audio.scope.currentTime = ctx.frames / sampleRate;
          audio.proc.process([], out);
          if (audio.samples) audio.samples.push(...out[0][0]);
        }
        ctx.frames += 128;
      }
      if (audio.proc) {
        audio.queue.push(audio.proc.count);
        audio.deliverToMain();
      }
    }
  };

  audio.globals = { AudioContext: FakeContext, AudioWorkletNode: FakeNode };
  return audio;
}

// --- the page --------------------------------------------------------------------------

// opts: audio (makeAudio's options, or null: no AudioContext at all), ratio
// (audio seconds per page second), pageContext (true: the page sets
// pico8_audio_context itself), noBlob (no Blob/URL.createObjectURL).
async function makePage(opts = {}) {
  const clock = { t: 1000 };
  let rafQueue = [];
  const listeners = {};
  const on = (target) => (type, fn) => ((listeners[target + type] ||= []).push(fn));
  const fire = (target, type, e = {}) => {
    const ev = { type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, target: null, ...e };
    for (const fn of listeners[target + type] || []) fn(ev);
    return ev;
  };
  const canvas = {
    tagName: 'CANVAS', width: 128, height: 128, style: {},
    addEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 512, height: 512 }),
    getContext: () => ({ createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), putImageData: () => {} }),
  };
  const document = {
    body: { tagName: 'BODY' }, documentElement: { tagName: 'HTML' }, hidden: false, readyState: 'complete',
    hasFocus: () => true, querySelector: () => canvas, getElementById: () => canvas, addEventListener: on('doc:'),
  };
  const audio = opts.audio ? makeAudio(opts.audio) : null;
  let fetches = 0;
  const context = {
    console, document, TextDecoder,
    setInterval: () => 0,
    navigator: { getGamepads: () => [] },
    performance: { now: () => clock.t },
    requestAnimationFrame: (fn) => rafQueue.push(fn),
    addEventListener: on('win:'),
    fetch: async () => {
      fetches++;
      throw new Error('no fetch in the proof');
    },
    createSide08,
    Module: { canvas, side08Cart: MUSICTEST, print: () => {}, printErr: () => {} },
    pico8_state: {},
    ...(audio ? audio.globals : {}),
  };
  if (!opts.noBlob) {
    let n = 0;
    context.Blob = class {
      constructor(parts) {
        this.text = parts.join('');
      }
    };
    context.URL = {
      createObjectURL: (b) => {
        const url = `blob:null/${++n}`;
        audio && audio.blobs.set(url, b.text);
        return url;
      },
      revokeObjectURL: () => {},
    };
  }
  context.window = context;
  vm.createContext(context);
  if (opts.pageContext && audio) context.pico8_audio_context = new audio.globals.AudioContext();
  for (const [i, s] of [runtimeSrc, workletSrc, audioSrc].entries()) vm.runInContext(s, context, { filename: ['runtime.js', 'worklet.js', 'audio.js'][i] });
  // the module's seed, so the runs are the same each time
  context.side08Hooks.beforeFirstStep.push((rt) => rt.module._side08_set_seed(0x10000));
  await context.side08Runtime.ready;

  const ratio = opts.ratio || 1;
  const t0 = clock.t;
  const page = {
    context, audio, clock,
    get rt() { return context.side08Runtime; },
    get m() { return context.side08Runtime.module; },
    get stats() { return context.side08Audio.stats(); },
    get fetches() { return fetches; },
    audioTime: () => ((clock.t - t0) / 1000) * ratio,
    // `ms` of page time with no animation frame (a hidden page): the audio plays on
    advance(ms) {
      clock.t += ms;
      if (audio) audio.renderTo(page.audioTime());
    },
    // one animation frame, `ms` after the last: the audio plays up to it, then the frame runs
    frame(ms) {
      page.advance(ms);
      const q = rafQueue;
      rafQueue = [];
      for (const fn of q) fn(clock.t);
    },
    run(seconds, hz = 60, each) {
      const n = Math.round(seconds * hz);
      for (let i = 0; i < n; i++) {
        page.frame(1000 / hz);
        if (each) each(i);
      }
    },
    fire,
    // a key pressed on the page: a gesture
    async gesture() {
      fire('win:', 'keydown', { code: 'KeyQ', key: 'q', target: document.body });
      for (let i = 0; i < 5; i++) await tick();
    },
    note: () => context.pico8_gpio[1], // musictest: stat(50) on pin 1
  };
  return page;
}

// stat(50) as the samples pulled say it should be (mod 32), against the cart's
const noteFor = (pulled) => Math.floor(pulled / NOTE) % 32;
const near = (a, b, tol = 1) => Math.min((a - b + 32) % 32, (b - a + 32) % 32) <= tol;

// --- scenarios ---------------------------------------------------------------------

const scenarios = [];
const scenario = (name, fn) => scenarios.push({ name, fn });

// The resampler alone: a sine at 22050 Hz, posted in chunks of every size,
// played at the context's rate in render quanta.
function resample(outRate, freq, seconds, chunks) {
  const scope = workletScope(outRate);
  vm.runInContext(workletSrc, scope);
  const toMain = [];
  scope.__port = { postMessage: (m) => toMain.push(m) };
  const proc = new scope.processors['side08-sound']();
  const I16 = scope.Int16Array;
  const nIn = Math.ceil(seconds * RATE) + 8;
  const amp = 16000;
  const input = new I16(nIn);
  for (let i = 0; i < nIn; i++) input[i] = Math.round(amp * Math.sin((2 * Math.PI * freq * i) / RATE));
  let at = 0;
  let c = 0;
  const feed = () => {
    // chunks of every size, posted whenever the queue is under 100 ms
    while (at < nIn && proc.count < 2205) {
      const k = Math.min(chunks[c++ % chunks.length], nIn - at);
      proc.port.onmessage({ data: input.slice(at, at + k) });
      at += k;
    }
  };
  const nOut = Math.floor((seconds * outRate) / 128) * 128;
  const y = new Float32Array(nOut);
  const out = [[new Float32Array(128)]];
  for (let b = 0; b < nOut; b += 128) {
    feed();
    scope.currentFrame = b;
    scope.currentTime = b / outRate;
    proc.process([], out);
    y.set(out[0][0], b);
  }
  return { y, amp: amp / 32768, proc, toMain };
}

for (const [outRate, freq] of [[48000, 440], [48000, 1000], [48000, 3000], [44100, 440], [44100, 3000]]) {
  scenario(`resampler: a ${freq} Hz sine at 22050 Hz played at ${outRate}: its frequency kept, no step at block boundaries`, async (check) => {
    const seconds = 10;
    const { y, amp, proc } = resample(outRate, freq, seconds, [1, 367, 368, 2205, 5, 735, 8192, 2]);
    // zero crossings (rising) over the whole run
    let rising = 0;
    let first = -1;
    let last = -1;
    for (let i = 1; i < y.length; i++) {
      if (y[i - 1] < 0 && y[i] >= 0) {
        if (first < 0) first = i;
        last = i;
        rising++;
      }
    }
    const measured = ((rising - 1) * outRate) / (last - first);
    check(Math.abs(measured - freq) / freq < 1e-4, `frequency ${measured.toFixed(3)} Hz (${rising} rising zero crossings)`);
    // against the ideal sine at the output's rate (skip the first samples: no history yet)
    let err = 0;
    for (let n = 8; n < y.length; n++) err = Math.max(err, Math.abs(y[n] - amp * Math.sin((2 * Math.PI * freq * n) / outRate)));
    const errBound = freq <= 1000 ? 2e-3 : 1.5e-2;
    check(err < errBound, `max error against the ideal sine ${err.toExponential(2)} (bound ${errBound}, amplitude ${amp.toFixed(3)})`);
    // the step from one sample to the next: at block boundaries no larger than inside blocks
    const slope = amp * Math.sin(Math.min(Math.PI / 2, (Math.PI * freq) / outRate)) * 2; // the largest step of the ideal sine
    let inner = 0;
    let edge = 0;
    for (let n = 8; n < y.length; n++) {
      const d = Math.abs(y[n] - y[n - 1]);
      if (n % 128 === 0) edge = Math.max(edge, d);
      else inner = Math.max(inner, d);
    }
    check(edge <= Math.max(inner, slope) * 1.001 && inner <= slope + 2 * err, `largest step: at block edges ${edge.toFixed(5)}, inside ${inner.toFixed(5)}, the sine's own ${slope.toFixed(5)}`);
    check(Math.abs(proc.played - (y.length * RATE) / outRate) <= 1 && proc.dry === 0,
      `played ${proc.played} input samples for ${y.length} output samples (${((y.length * RATE) / outRate).toFixed(1)} exact); dry ${proc.dry}`);
  });
}

scenario('resampler: dry plays silence and keeps its place; counted once; the next samples carry on', async (check) => {
  const scope = workletScope(48000);
  vm.runInContext(workletSrc, scope);
  const reports = [];
  scope.__port = { postMessage: (m) => reports.push(m) };
  const proc = new scope.processors['side08-sound']();
  const out = [[new Float32Array(128)]];
  const block = () => {
    proc.process([], out);
    return Array.from(out[0][0]);
  };
  check(block().every((v) => v === 0) && proc.dry === 0, 'silence before any samples, not counted');
  proc.port.onmessage({ data: new scope.Int16Array(40).fill(16384) });
  const b1 = block();
  check(b1.slice(0, 80).some((v) => v > 0.4) && b1[127] === 0 && proc.dry === 1, `40 samples (87 at 48000) then silence: dry ${proc.dry}`);
  block();
  block();
  check(proc.dry === 1, `stays dry, counted once: ${proc.dry}`);
  const before = proc.played;
  proc.port.onmessage({ data: new scope.Int16Array(1000).fill(-16384) });
  const b2 = block();
  check(b2[0] > 0.4 && b2[127] < -0.4 && Math.abs(proc.played - before - (128 * 22050) / 48000) < 1, `carries on with the new samples (played +${proc.played - before})`);
  proc.port.onmessage({ data: { idle: true } });
  for (let i = 0; i < 20; i++) block();
  check(proc.dry === 1 && proc.dryIdle === 1, `dry after {idle}: dry ${proc.dry}, dryIdle ${proc.dryIdle}`);
  proc.port.onmessage({ data: new scope.Int16Array(1000).fill(100) });
  block();
  proc.port.onmessage({ data: { flush: true } });
  check(proc.count === 0 && block().every((v) => v === 0), 'flush: the queue dropped, silence at once');
  const r = reports[reports.length - 1];
  check(r.played === 40 + 1000 + 1000 && r.queued === 0, `flushed samples count as played: ${r.played}`);
});

// The queue over ten minutes, through runtime.js's loop.
const LONG = 600;
for (const [sr, burst] of [[48000, 256], [44100, 1024]]) {
  for (const [hz, stepsPerAudioSecond] of [[60, 60], [59.94, 59.94], [60, 60.06], [50, 60], [120, 60]]) {
    const ratio = 60 / stepsPerAudioSecond; // audio seconds per page second
    scenario(`queue: ${LONG / 60} min at ${sr} Hz (bursts of ${burst}), a ${hz} Hz display, ${stepsPerAudioSecond} steps an audio second`, async (check) => {
      const page = await makePage({ audio: { sampleRate: sr, burst }, ratio });
      page.run(0.5, hz);
      await page.gesture();
      const startAudio = page.audioTime();
      const startPulled = page.stats.pulled;
      const startSteps = page.rt.steps;
      let notes = 0;
      let wrong = 0;
      page.run(LONG, hz, (i) => {
        if (i % 600 === 0) {
          notes++;
          if (!near(page.note(), noteFor(page.stats.pulled))) wrong++;
        }
      });
      const s = page.stats;
      const audioElapsed = page.audioTime() - startAudio;
      const steps = page.rt.steps - startSteps;
      const q = page.audio.queue.slice(Math.ceil((sr / burst) * 2)).map((n) => (n * 1000) / RATE);
      const qmin = Math.min(...q);
      const qmax = Math.max(...q);
      check(s.mode === 'output' && s.worklet === 'blob' && s.context === 'running', `mode ${s.mode}, worklet ${s.worklet}, context ${s.context}`);
      check(s.dry === 0, `dry ${s.dry}`);
      check(qmin >= 100 - (burst * 1000) / sr - 1000 / 60 - 5 && qmax <= 101, `the worklet's queue after each burst: ${qmin.toFixed(1)} to ${qmax.toFixed(1)} ms (mean ${(q.reduce((a, b) => a + b, 0) / q.length).toFixed(1)})`);
      const pulled = s.pulled - startPulled;
      const expected = RATE * audioElapsed;
      check(Math.abs(pulled - expected) <= 2205 + 368, `pulled ${pulled} in ${audioElapsed.toFixed(3)} audio s (${steps} steps): 22050 x elapsed = ${expected.toFixed(0)}, off by ${(pulled - expected).toFixed(0)}`);
      check(s.discarded === page.stats.pulled - s.sent && s.overflow === 0, `sent ${s.sent}, discarded ${s.discarded} (before the gesture), overflow ${s.overflow}`);
      check(wrong === 0, `stat(50) follows the samples pulled at ${notes} checks (${wrong} off)`);
      check(page.fetches === 0, 'nothing fetched');
    });
  }
}

// The same ten minutes with a fixed 367 or 368 samples a step: the plan's warning, shown.
scenario('control: a fixed number of samples a step (367.5 on average) against a 48000 Hz output running 0.1% fast drifts', async (check) => {
  // no runtime: the arithmetic of two clocks, 60 steps a page second, the output 1.001 x
  const sr = 48000;
  let queue = 2205;
  let dryAt = -1;
  for (let step = 0; step < 60 * LONG; step++) {
    queue += step % 2 ? 368 : 367;
    queue -= (RATE / 60) * 1.001;
    if (queue < 0 && dryAt < 0) dryAt = step / 60;
  }
  check(dryAt > 0, `the queue runs dry after ${dryAt.toFixed(1)} s and stays dry (ends at ${queue.toFixed(0)} samples): pulling by the queue is needed`);
});

scenario('no output (no AudioContext at all): pulls go on by the steps\' time, discarded; stat(50) advances', async (check) => {
  const page = await makePage({ audio: null });
  page.run(60);
  await page.gesture(); // no AudioContext: said once, still by time
  page.run(60, 50);
  const s = page.stats;
  const seconds = (page.clock.t - 1000) / 1000;
  check(s.mode === 'time' && s.context === 'none' && /no AudioContext/.test(s.error), `mode ${s.mode}, context ${s.context}, error "${s.error}"`);
  check(s.sent === 0 && s.discarded === s.pulled, `all ${s.pulled} discarded`);
  check(Math.abs(s.pulled - RATE * seconds) <= 368, `pulled ${s.pulled} in ${seconds.toFixed(3)} s: 22050 x elapsed = ${(RATE * seconds).toFixed(0)}`);
  check(near(page.note(), noteFor(s.pulled)), `stat(50) = ${page.note()}, as ${s.pulled} samples say (${noteFor(s.pulled)})`);
  check(page.context.pico8_state.system_messages.some((m) => /no AudioContext/.test(m)), 'said in system_messages');
});

scenario('no output yet (the page\'s context suspended until a gesture): by time, then by the queue', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000, state: 'suspended' }, pageContext: true });
  const pc = page.context.pico8_audio_context;
  page.run(10);
  let s = page.stats;
  check(s.mode === 'time' && s.context === 'suspended' && s.worklet === 'blob', `before a gesture: mode ${s.mode}, context ${s.context}, worklet ${s.worklet}`);
  check(Math.abs(s.discarded - RATE * 10) <= 368 && s.sent === 0, `discarded ${s.discarded} in 10 s`);
  check(near(page.note(), noteFor(s.pulled)), `stat(50) = ${page.note()} advances (${noteFor(s.pulled)})`);
  await page.gesture();
  page.run(10);
  s = page.stats;
  check(page.context.side08Audio.context === pc && page.audio.contexts.length === 1, 'the page\'s pico8_audio_context, not a new one');
  check(s.mode === 'output' && s.context === 'running' && s.dry === 0, `after a gesture: mode ${s.mode}, context ${s.context}, dry ${s.dry}`);
  check(Math.abs(s.pulled - RATE * 20) <= 2205 + 368, `pulled ${s.pulled} in 20 s, across both`);
});

scenario('the context is ours when the page has none, made at the first gesture, as pico8_audio_context', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000, state: 'suspended' } });
  page.run(1);
  check(page.audio.contexts.length === 0 && page.context.pico8_audio_context === undefined, 'no context before a gesture');
  await page.gesture();
  page.run(1);
  check(page.audio.contexts.length === 1 && page.context.pico8_audio_context === page.audio.ctx, 'one context, made at the gesture, in pico8_audio_context');
  check(page.audio.nodeOptions.outputChannelCount[0] === 1 && page.audio.node.to === page.audio.ctx.gains[0] && page.audio.ctx.gains[0].to === page.audio.ctx.destination, 'mono worklet -> gain -> destination');
  await page.gesture();
  check(page.audio.contexts.length === 1, 'a second gesture makes no other');
});

scenario('the worklet\'s module: a data: URL when the Blob URL is refused, or when there is no Blob', async (check) => {
  for (const [opts, want] of [[{ audio: { sampleRate: 48000, refuseBlob: true } }, 'data'], [{ audio: { sampleRate: 48000 }, noBlob: true }, 'data'], [{ audio: { sampleRate: 48000 } }, 'blob']]) {
    const page = await makePage(opts);
    await page.gesture();
    page.run(5);
    const s = page.stats;
    check(s.worklet === want && page.audio.moduleUrl === (want === 'blob' ? 'blob:' : 'data:') && s.mode === 'output' && s.dry === 0, `${opts.noBlob ? 'no Blob' : opts.audio.refuseBlob ? 'Blob refused' : 'Blob'}: worklet ${s.worklet}, mode ${s.mode}, dry ${s.dry}`);
  }
});

scenario('mute: a gain of 0; the pulls go on and stat(50) advances', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(2);
  const gn = page.audio.ctx.gains[0];
  check(gn.gain.value === 1, `gain ${gn.gain.value} at sound_volume 256`);
  page.context.Module.pico8ToggleSound();
  const a = page.stats.pulled;
  const n0 = page.note();
  page.run(10);
  const s = page.stats;
  check(page.context.pico8_state.sound_volume === 0 && gn.gain.value === 0, `pico8ToggleSound(): sound_volume ${page.context.pico8_state.sound_volume}, gain ${gn.gain.value}`);
  check(Math.abs(s.pulled - a - RATE * 10) <= 2205 && s.mode === 'output' && s.dry === 0, `muted: ${s.pulled - a} pulled in 10 s, sent to the worklet (mode ${s.mode}), dry ${s.dry}`);
  check(page.note() !== n0 && near(page.note(), noteFor(s.pulled)), `stat(50) ${n0} -> ${page.note()}`);
  page.context.Module.pico8ToggleSound();
  page.run(0.1);
  check(gn.gain.value === 1, `sound on again: gain ${gn.gain.value}`);
  page.context.pico8_state.sound_volume = 128;
  page.run(0.1);
  check(gn.gain.value === 0.5, `the page sets sound_volume 128: gain ${gn.gain.value}`);
});

scenario('a stall (a 5 s frame): no burst of pulls for it; the queue recovers', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(5);
  const a = page.stats.pulled;
  const dry0 = page.stats.dry;
  page.frame(5000);
  const inStall = page.stats.pulled - a;
  check(inStall <= 2205 + 368, `pulled ${inStall} for the stalled frame (8 steps at most; 5 s would be ${RATE * 5})`);
  check(page.stats.dry === dry0 + 1, `the main thread stalled 5 s: the worklet ran dry once (${page.stats.dry}), as it would in a browser`);
  page.run(3);
  const q = page.audio.queue.slice(-Math.ceil((48000 / 256) * 2)).map((n) => (n * 1000) / RATE);
  check(Math.min(...q) >= 75 && page.stats.dry === dry0 + 1, `then the queue holds ${Math.min(...q).toFixed(1)} to ${Math.max(...q).toFixed(1)} ms, no other dry`);
});

scenario('a stall without output: no burst of pulls for the dropped time', async (check) => {
  const page = await makePage({ audio: null });
  page.run(2);
  const a = page.stats.pulled;
  page.frame(5000);
  const inStall = page.stats.pulled - a;
  check(inStall <= Math.ceil(8 * 367.5) + 1, `pulled ${inStall} for the 5 s frame (8 steps of 367.5 at most)`);
  const b = page.stats.pulled;
  page.run(2);
  check(Math.abs(page.stats.pulled - b - RATE * 2) <= 368, `then ${page.stats.pulled - b} in 2 s`);
});

scenario('the audio stalls (no render for 1 s): pulls by time meanwhile, by the queue after', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(3);
  page.audio.frozen = true;
  const a = page.stats.pulled;
  page.run(1);
  const s1 = page.stats;
  check(s1.mode === 'time' && Math.abs(s1.pulled - a - RATE * 0.75) <= 368, `audio frozen 1 s: mode ${s1.mode} after 250 ms, ${s1.pulled - a} pulled (22050 x 0.75 = 16538), discarded`);
  page.audio.frozen = false;
  page.run(3);
  const s2 = page.stats;
  const q = page.audio.queue.slice(-200).map((n) => (n * 1000) / RATE);
  check(s2.mode === 'output' && Math.min(...q) >= 75, `back: mode ${s2.mode}, queue ${Math.min(...q).toFixed(1)} to ${Math.max(...q).toFixed(1)} ms; dry ${s2.dry} (the freeze itself: none counted, told idle)`);
});

scenario('hidden page: no steps, the queue drains to silence (not counted as dry); back: one refill, no burst', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(5);
  const n0 = page.note();
  const a = page.stats.pulled;
  page.context.document.hidden = true;
  page.fire('doc:', 'visibilitychange');
  page.advance(10000); // no animation frames while hidden
  const s1 = page.stats;
  check(s1.pulled === a && page.note() === n0, `hidden 10 s: nothing pulled, stat(50) stays ${page.note()}`);
  check(s1.dry === 0 && s1.dryIdle === 1 && s1.queuedMs < 1, `the queue drained (${s1.queuedMs.toFixed(1)} ms): dry ${s1.dry}, dryIdle ${s1.dryIdle}`);
  page.context.document.hidden = false;
  page.fire('doc:', 'visibilitychange');
  page.frame(1000 / 60);
  const back = page.stats.pulled - a;
  check(back <= 2205 + 368, `back: ${back} pulled in the first frame (100 ms of queue, not 10 s)`);
  page.run(3);
  const s2 = page.stats;
  const q = page.audio.queue.slice(-300).map((n) => (n * 1000) / RATE);
  check(s2.dry === 0 && Math.min(...q) >= 75, `then the queue ${Math.min(...q).toFixed(1)} to ${Math.max(...q).toFixed(1)} ms, dry ${s2.dry}`);
  check(Math.abs(s2.pulled - a - RATE * 3) <= 2205 + 368, `${s2.pulled - a} pulled over the 3 s after (by the audio's clock)`);
});

scenario('a cart change or reset flushes the queue: the old sound stops at once', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(5);
  const sentBefore = page.stats.sent;
  page.context.Module.pico8Reset();
  page.audio.deliverToWorklet();
  check(page.audio.proc.count === 0 && page.audio.proc.played === sentBefore, `pico8Reset(): the worklet's queue ${page.audio.proc.count}, all ${sentBefore} sent counted played`);
  page.run(0.5);
  check(page.note() <= 4 && page.stats.dry === 0, `the cart restarted, its music from the start: stat(50) ${page.note()}; dry ${page.stats.dry}`);
  const q = page.audio.queue.slice(-50).map((n) => (n * 1000) / RATE);
  check(Math.min(...q) >= 75, `queue ${Math.min(...q).toFixed(1)} ms`);
  const sent2 = page.stats.sent;
  const ok = await page.rt.load(MUSICTEST);
  page.audio.deliverToWorklet();
  check(ok && page.audio.proc.count === 0 && page.audio.proc.played === sent2, `load(): flushed too (queue ${page.audio.proc.count})`);
  page.run(2);
  check(page.stats.dry === 0, `dry ${page.stats.dry}`);
});

// --- run ---------------------------------------------------------------------------

const only = process.argv[2];
let failed = 0;
let checks = 0;
for (const { name, fn } of scenarios) {
  if (only && !name.includes(only)) continue;
  const lines = [];
  let ok = true;
  const check = (cond, msg) => {
    checks++;
    lines.push(`    ${cond ? 'ok  ' : 'FAIL'} ${msg}`);
    if (!cond) ok = false;
  };
  const t = Date.now();
  try {
    await fn(check);
  } catch (e) {
    ok = false;
    lines.push(`    FAIL threw: ${e && e.stack ? e.stack : e}`);
  }
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
  for (const l of lines) console.log(l);
}
console.log(failed ? `\n${failed} scenario(s) failed (${checks} checks)` : `\nall scenarios passed (${checks} checks)`);
process.exit(failed ? 1 : 0);
