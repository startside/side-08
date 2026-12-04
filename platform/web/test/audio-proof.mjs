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
// clock: 'ms' (Date.now() to the millisecond), 'coarse' (to 100 ms), 'none' (no Date)
function workletScope(sampleRate, clock = 'ms') {
  // Date.now(): the audio thread's wall clock, the test's (wall, in ms)
  const scope = { console, sampleRate, currentFrame: 0, currentTime: 0, processors: {}, wall: 0 };
  if (clock === 'ms') scope.Date = { now: () => Math.floor(scope.wall) };
  else if (clock === 'coarse') scope.Date = { now: () => Math.floor(scope.wall / 100) * 100 };
  else scope.Date = undefined;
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
// (the context's state when made), refuseBlob (addModule refuses Blob URLs),
// baseLatency (what the context says; default the burst, as browsers roughly
// do; 0 to make audio.js measure it all).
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
      this.baseLatency = opts.baseLatency ?? burst / sampleRate;
      this.destination = { kind: 'destination' };
      this.gains = [];
      this.startAudioTime = null; // the output's own clock when made (s)
      const ctx = this;
      this.audioWorklet = {
        async addModule(url) {
          await tick();
          if (opts.refuseBlob && url.startsWith('blob:')) throw new Error('refused (test)');
          audio.scope = workletScope(sampleRate, opts.clock);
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
      const gn = {
        gain: { value: 1, target: null, setTargetAtTime: (v, at, tc) => Object.assign(gn.gain, { target: v, at, tc, value: v }) },
        connect: (to) => (gn.to = to),
      };
      this.gains.push(gn);
      return gn;
    }
    // As a browser's: the state changes when the promise resolves (a
    // microtask later), in the order the calls were made.
    resume() {
      audio.resumes = (audio.resumes || 0) + 1;
      if (audio.refuseResume) {
        audio.refuseResume = false; // once: the next gesture's is allowed
        return Promise.reject(new Error('not allowed (test)'));
      }
      if (audio.holdResume) {
        audio.holdResume = false; // once: neither runs nor fails (waits for a gesture)
        return new Promise(() => {});
      }
      return Promise.resolve().then(() => {
        if (this.state !== 'closed') this.state = 'running';
      });
    }
    suspend() {
      audio.suspends = (audio.suspends || 0) + 1;
      return Promise.resolve().then(() => {
        if (this.state !== 'closed') this.state = 'suspended';
      });
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
  }

  class FakeNode {
    constructor(ctx, name, o) {
      const cls = audio.scope && audio.scope.processors[name];
      if (!cls) throw new Error('no processor ' + name);
      audio.nodeOptions = o;
      // each node its own pair of queues, as each has its own MessageChannel
      const toMain = (audio.toMain = []);
      const toWorklet = (audio.toWorklet = []);
      const scope = audio.scope;
      audio.reports = [];
      const wport = {
        onmessage: null,
        postMessage: (msg) => {
          audio.reports.push(msg);
          toMain.push(structuredClone(msg));
        },
      };
      audio.scope.__port = wport;
      audio.proc = new cls();
      audio.wport = wport;
      this.port = {
        onmessage: null,
        postMessage: (msg) => {
          // a structured clone into the worklet's realm
          toWorklet.push(ArrayBuffer.isView(msg) ? new scope.Int16Array(msg) : structuredClone(msg));
        },
      };
      this.connect = (to) => (this.to = to);
      this.disconnect = () => (this.to = null);
      this.onprocessorerror = null;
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
  audio.renderTo = (audioSeconds, wall) => {
    const ctx = audio.ctx;
    if (!ctx || audio.frozen) return;
    if (ctx.state !== 'running') {
      ctx.startAudioTime = null;
      return;
    }
    if (ctx.startAudioTime == null) ctx.startAudioTime = audioSeconds - ctx.frames / sampleRate;
    const target = Math.floor((audioSeconds - ctx.startAudioTime) * sampleRate);
    while (ctx.frames + burst <= target) {
      if (audio.proc) {
        audio.deliverToWorklet();
        audio.scope.wall = wall;
      }
      for (let b = 0; b < burst; b += 128) {
        if (audio.proc) {
          audio.scope.currentFrame = ctx.frames;
          audio.scope.currentTime = ctx.frames / sampleRate;
          audio.proc.process([], out);
          if (audio.samples) audio.samples.push(...out[0][0]);
        }
        ctx.frames += 128;
      }
      if (audio.proc) audio.queue.push(audio.proc.count);
    }
  };

  audio.globals = { AudioContext: FakeContext, AudioWorkletNode: FakeNode };
  return audio;
}

// --- the page --------------------------------------------------------------------------

// opts: audio (makeAudio's options, or null: no AudioContext at all), ratio
// (audio seconds per page second), pageContext (true: the page sets
// pico8_audio_context itself), noBlob (no Blob/URL.createObjectURL), held
// (Module.side08Start = 'held': ready is not awaited, begin() is the test's),
// timers (a setTimeout on the page's clock, run at each frame), audioLate
// (audio.js not run: page.loadAudio() runs it).
async function makePage(opts = {}) {
  const clock = { t: 1000 };
  const timers = [];
  let rafQueue = [];
  let rafs = 0; // animation frames requested, by anyone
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
    requestAnimationFrame: (fn) => (rafs++, rafQueue.push(fn)),
    addEventListener: on('win:'),
    fetch: async () => {
      fetches++;
      throw new Error('no fetch in the proof');
    },
    createSide08,
    Module: { canvas, side08Cart: MUSICTEST, print: () => {}, printErr: () => {}, ...(opts.held ? { side08Start: 'held' } : {}) },
    pico8_state: {},
    ...(audio ? audio.globals : {}),
    ...(opts.timers ? { setTimeout: (fn, ms) => timers.push({ at: clock.t + (ms || 0), fn }) } : {}),
    ...(opts.globals || {}),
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
  if (opts.pageContext && audio) {
    context.pico8_audio_context = new audio.globals.AudioContext();
    if (opts.pageContextState) context.pico8_audio_context.state = opts.pageContextState;
  }
  if (opts.heldAfterAudio) {
    // audio.js first, then the page says 'held', then runtime.js
    vm.runInContext(workletSrc, context, { filename: 'worklet.js' });
    vm.runInContext(audioSrc, context, { filename: 'audio.js' });
    context.Module.side08Start = 'held';
    vm.runInContext(runtimeSrc, context, { filename: 'runtime.js' });
  } else {
    for (const [i, s] of [runtimeSrc, workletSrc, audioSrc].entries()) {
      if (i === 2 && opts.audioLate) break;
      vm.runInContext(s, context, { filename: ['runtime.js', 'worklet.js', 'audio.js'][i] });
    }
  }
  // the module's seed, so the runs are the same each time
  context.side08Hooks.beforeFirstStep.push((rt) => rt.module._side08_set_seed(0x10000));
  if (!opts.held && !opts.heldAfterAudio) await context.side08Runtime.ready;

  const ratio = opts.ratio || 1;
  const t0 = clock.t;
  const page = {
    context, audio, clock,
    get rt() { return context.side08Runtime; },
    get m() { return context.side08Runtime.module; },
    get stats() { return context.side08Audio.stats(); },
    get fetches() { return fetches; },
    get rafs() { return rafs; },
    loadAudio: () => vm.runInContext(audioSrc, context, { filename: 'audio.js' }),
    audioTime: () => ((clock.t - t0) / 1000) * ratio,
    // `ms` of page time with no animation frame (a hidden page): the audio plays on
    // The audio thread runs on its own: it renders as its clock passes, in
    // steps of 2 ms of page time, whatever the main thread does; the main
    // thread hears its reports when it is free, at the end.
    advance(ms, hear = true) {
      const end = clock.t + ms;
      while (clock.t < end) {
        clock.t = Math.min(end, clock.t + 2);
        if (audio) audio.renderTo(page.audioTime(), clock.t);
      }
      if (hear && audio && audio.proc) audio.deliverToMain();
    },
    // one animation frame, `ms` after the last: the audio plays up to it, then
    // the frame runs. The reports are heard before the frame's callbacks, or
    // after them (opts.hearAfterFrame: as Chrome runs an overdue animation
    // frame before the tasks queued during a stall).
    frame(ms) {
      page.advance(ms, !opts.hearAfterFrame);
      for (const tm of timers.filter((x) => x.at <= clock.t)) timers.splice(timers.indexOf(tm), 1), tm.fn();
      const q = rafQueue;
      rafQueue = [];
      for (const fn of q) fn(clock.t);
      if (opts.hearAfterFrame && audio && audio.proc) audio.deliverToMain();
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
// n within [lo - 1, hi + 1], going up mod 32 from lo to hi
const within = (n, lo, hi) => {
  const span = (hi - lo + 32) % 32;
  return span >= 30 || (n - lo + 1 + 32) % 32 <= span + 2;
};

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
    proc.minCount = Math.min(proc.minCount ?? Infinity, proc.count);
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

// The queue over ten minutes, through runtime.js's loop: small bursts at
// every display rate and clock ratio; large bursts (big hardware buffers)
// at 60 Hz and with the clocks apart.
const LONG = 600;
const queueCases = [];
for (const [sr, burst] of [[48000, 256], [44100, 1024]]) {
  for (const hs of [[60, 60], [59.94, 59.94], [60, 60.06], [50, 60], [120, 60]]) queueCases.push([sr, burst, ...hs]);
}
for (const [sr, burst] of [[48000, 2048], [48000, 4096], [48000, 8192], [96000, 2048], [96000, 8192], [44100, 8192]]) {
  for (const hs of [[60, 60], [59.94, 59.94]]) queueCases.push([sr, burst, ...hs]);
}
for (const [sr, burst, hz, stepsPerAudioSecond] of queueCases) {
  const ratio = 60 / stepsPerAudioSecond; // audio seconds per page second
  scenario(`queue: ${LONG / 60} min at ${sr} Hz (bursts of ${burst}, ${((burst * 1000) / sr).toFixed(1)} ms), a ${hz} Hz display, ${stepsPerAudioSecond} steps an audio second`, async (check) => {
    const page = await makePage({ audio: { sampleRate: sr, burst }, ratio });
    page.run(0.5, hz);
    await page.gesture();
    const startAudio = page.audioTime();
    const startPulled = page.stats.pulled;
    const startSteps = page.rt.steps;
    let notes = 0;
    let wrong = 0;
    let flaps = 0;
    let mode = null;
    let before = page.stats.pulled;
    page.run(LONG, hz, (i) => {
      const st = page.stats;
      if (i > hz && st.mode !== mode) flaps++;
      mode = st.mode;
      // the cart read stat(50) in a step of this frame: after the samples
      // pulled before the frame, before those its last step pulled
      if (i % 600 === 0) {
        notes++;
        if (!within(page.note(), noteFor(before), noteFor(st.pulled))) wrong++;
      }
      before = st.pulled;
    });
    const s = page.stats;
    const audioElapsed = page.audioTime() - startAudio;
    const steps = page.rt.steps - startSteps;
    const q = page.audio.queue.slice(Math.ceil((sr / burst) * 2)).map((n) => (n * 1000) / RATE);
    const qmin = Math.min(...q);
    const qmax = Math.max(...q);
    const burstMs = (burst * 1000) / sr;
    const between = Math.max(1000 / hz, 1000 / 60); // between two frames with a step
    check(s.mode === 'output' && s.worklet === 'blob' && s.context === 'running' && flaps === 0, `mode ${s.mode} throughout (${flaps} changes), worklet ${s.worklet}, context ${s.context}`);
    check(s.dry === 0, `dry ${s.dry}`);
    check(s.burstMs >= Math.max(burstMs, between) - 1 && s.burstMs <= burstMs + between + 1 && Math.abs(s.targetMs - Math.max(100, 2 * s.burstMs + 2000 / 60)) < 0.01,
      `burst measured ${s.burstMs.toFixed(1)} ms (the output's ${burstMs.toFixed(1)}, frames with a step ${between.toFixed(1)} apart); target ${s.targetMs.toFixed(1)} ms`);
    check(qmin >= s.targetMs - burstMs - between - 5 && qmax <= s.targetMs + 1, `the worklet's queue after each burst: ${qmin.toFixed(1)} to ${qmax.toFixed(1)} ms (mean ${(q.reduce((a, b) => a + b, 0) / q.length).toFixed(1)})`);
    const pulled = s.pulled - startPulled;
    const expected = RATE * audioElapsed;
    check(Math.abs(pulled - expected) <= (s.targetMs * RATE) / 1000 + 368, `pulled ${pulled} in ${audioElapsed.toFixed(3)} audio s (${steps} steps): 22050 x elapsed = ${expected.toFixed(0)}, off by ${(pulled - expected).toFixed(0)} (the queue: ${((s.targetMs * RATE) / 1000).toFixed(0)})`);
    check(s.discarded === page.stats.pulled - s.sent && s.overflow === 0, `sent ${s.sent}, discarded ${s.discarded} (before the gesture), overflow ${s.overflow}`);
    check(wrong === 0, `stat(50) follows the samples pulled at ${notes} checks (${wrong} off)`);
    check(page.fetches === 0, 'nothing fetched');
  });
}

scenario('queue: bursts of 8192 at 48000 with no baseLatency said: measured, dry once at most at the start, then never', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000, burst: 8192, baseLatency: 0 } });
  await page.gesture();
  page.run(5);
  const d0 = page.stats.dry;
  page.run(120);
  const s = page.stats;
  check(d0 <= 1 && s.dry === d0, `dry ${d0} in the first 5 s (before the first burst is seen), ${s.dry - d0} in the 120 s after; burst ${s.burstMs.toFixed(1)} ms, target ${s.targetMs.toFixed(1)} ms`);
  check(Math.abs(s.pulled - RATE * 125) <= (s.targetMs * RATE) / 1000 + 368, `pulled ${s.pulled} in 125 s (22050 x 125 = ${RATE * 125})`);
});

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
  check(page.context.pico8_state.sound_volume === 0 && gn.gain.target === 0 && gn.gain.tc === 0.01, `pico8ToggleSound(): sound_volume ${page.context.pico8_state.sound_volume}, gain ramped to ${gn.gain.target} (setTargetAtTime, time constant ${gn.gain.tc} s)`);
  check(Math.abs(s.pulled - a - RATE * 10) <= 2205 && s.mode === 'output' && s.dry === 0, `muted: ${s.pulled - a} pulled in 10 s, sent to the worklet (mode ${s.mode}), dry ${s.dry}`);
  check(page.note() !== n0 && near(page.note(), noteFor(s.pulled)), `stat(50) ${n0} -> ${page.note()}`);
  page.context.Module.pico8ToggleSound();
  page.run(0.1);
  check(gn.gain.target === 1, `sound on again: gain ramped to ${gn.gain.target}`);
  page.context.pico8_state.sound_volume = 128;
  page.run(0.1);
  check(gn.gain.target === 0.5, `the page sets sound_volume 128: gain ramped to ${gn.gain.target}`);
});

scenario('the pause menu\'s SOUND and VOLUME: the gain follows them, one state with pico8ToggleSound', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(1);
  const gn = page.audio.ctx.gains[0];
  const st = page.context.pico8_state;
  const btn = page.context.pico8_buttons;
  const press = (...bits) => {
    for (const b of bits) {
      btn[0] = b;
      page.run(0.1);
      btn[0] = 0;
      page.run(0.1);
    }
  };
  // the menu, OPTIONS, down to VOLUME, left: 7 steps of 8
  press(0x40, 8, 0x10, 8, 1);
  check(st.side08_volume === 7 && st.sound_volume === 224 && gn.gain.target === 0.875, `VOLUME left: sound_volume ${st.sound_volume}, gain ramped to ${gn.gain.target}`);
  // up to SOUND, O: off
  press(4, 0x10);
  check(st.side08_sound === 0 && st.sound_volume === 0 && gn.gain.target === 0, `SOUND off: gain ramped to ${gn.gain.target}`);
  page.context.Module.pico8ToggleSound();
  page.run(0.1);
  check(st.side08_sound === 1 && page.m._side08_sound() === 1 && gn.gain.target === 0.875, `pico8ToggleSound(): on, at the menu's volume: gain ${gn.gain.target}; the menu's SOUND on (${page.m._side08_sound()})`);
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
  check(page.audio.toWorklet.some((m) => m && m.flush), 'to time: the worklet is told to flush (what it holds would play late)');
  page.audio.frozen = false;
  page.audio.deliverToWorklet();
  check(page.audio.proc.count === 0, `unfrozen: the worklet's queue flushed (${page.audio.proc.count})`);
  page.run(3);
  const s2 = page.stats;
  const q = page.audio.queue.slice(-200).map((n) => (n * 1000) / RATE);
  check(s2.mode === 'output' && Math.min(...q) >= 75, `back: mode ${s2.mode}, queue ${Math.min(...q).toFixed(1)} to ${Math.max(...q).toFixed(1)} ms`);
  check(s2.dry === 0, `dry ${s2.dry}: the freeze itself is not counted (nothing played; flushed)`);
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

// A wasm trap as runtime.js tells one: a RuntimeError (by constructor name, any realm).
class RuntimeError extends Error {}

// Counts side08_audio_fill calls made while rt.crashed.
function countFills(page) {
  const m = page.m;
  const real = m._side08_audio_fill;
  const c = { all: 0, crashed: 0 };
  m._side08_audio_fill = (n) => {
    c.all++;
    if (page.rt.crashed) c.crashed++;
    return real(n);
  };
  return c;
}

scenario('a trap (rt.crashed) with the output running: no side08_audio_fill while crashed, the worklet told idle; reset plays again', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(3);
  const fills = countFills(page);
  const m = page.m;
  const real = m._side08_step;
  m._side08_step = () => {
    throw new RuntimeError('unreachable (test)');
  };
  page.run(0.1);
  m._side08_step = real;
  check(page.rt.crashed === true, 'the step trapped: rt.crashed');
  const a = page.stats.pulled;
  page.run(3);
  let s = page.stats;
  check(fills.crashed === 0 && s.pulled === a, `crashed 3 s: side08_audio_fill called ${fills.crashed} times, nothing pulled`);
  check(s.dry === 0 && s.dryIdle === 1 && s.queuedMs < 1, `the worklet played out its queue, told idle: dry ${s.dry}, dryIdle ${s.dryIdle}, queue ${s.queuedMs.toFixed(1)} ms`);
  page.context.Module.pico8Reset();
  page.run(2);
  s = page.stats;
  const q = page.audio.queue.slice(-100).map((n) => (n * 1000) / RATE);
  check(!page.rt.crashed && s.mode === 'output' && s.dry === 0 && Math.min(...q) >= 75 && fills.all > 0, `pico8Reset(): pulling again (mode ${s.mode}, queue ${Math.min(...q).toFixed(1)} to ${Math.max(...q).toFixed(1)} ms, dry ${s.dry})`);
});

scenario('a trap in an afterStep hook before ours: the step\'s sound is not pulled; load() plays again', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(2);
  const fills = countFills(page);
  let armed = true;
  page.context.side08Hooks.afterStep.unshift(() => {
    if (armed) {
      armed = false;
      throw new RuntimeError('unreachable in a hook (test)');
    }
  });
  page.run(2);
  check(page.rt.crashed === true && fills.crashed === 0, `the hook trapped: rt.crashed; side08_audio_fill while crashed: ${fills.crashed}`);
  check(page.stats.dry === 0 && page.stats.dryIdle === 1, `dry ${page.stats.dry}, dryIdle ${page.stats.dryIdle}`);
  await page.rt.load(MUSICTEST);
  page.run(2);
  check(!page.rt.crashed && page.stats.mode === 'output' && page.stats.dry === 0 && fills.all > 0, `load(): mode ${page.stats.mode}, dry ${page.stats.dry}`);
});

scenario("offscreen (hidden 'offscreen'): idle as hidden; back in view, one refill, no burst", async (check) => {
  const observers = [];
  class FakeIO {
    constructor(cb) {
      this.cb = cb;
      this.targets = new Set();
      observers.push(this);
    }
    observe(t) {
      this.targets.add(t);
    }
    unobserve(t) {
      this.targets.delete(t);
    }
  }
  const page = await makePage({ audio: { sampleRate: 48000 }, globals: { IntersectionObserver: FakeIO } });
  const canvas = page.context.Module.canvas;
  const show = (inView) => observers.forEach((io) => io.targets.has(canvas) && io.cb([{ target: canvas, isIntersecting: inView }], io));
  show(true);
  await page.gesture();
  page.run(3);
  const n0 = page.note();
  const a = page.stats.pulled;
  show(false); // runtime.js: hidden('offscreen')
  page.advance(10000); // Chrome gives an offscreen frame no animation frames
  let s = page.stats;
  check(s.pulled === a && page.note() === n0, `offscreen 10 s: nothing pulled, stat(50) stays ${n0}`);
  check(s.dry === 0 && s.dryIdle === 1, `the queue drained, told idle: dry ${s.dry}, dryIdle ${s.dryIdle}`);
  page.frame(1000 / 60); // the first frame back runs before the observer reports
  show(true);
  const back = page.stats.pulled - a;
  check(back <= 2205 + 368, `back: ${back} pulled in the first frame (not 10 s)`);
  page.run(3);
  s = page.stats;
  const q = page.audio.queue.slice(-300).map((n) => (n * 1000) / RATE);
  check(s.dry === 0 && Math.min(...q) >= 75, `then the queue ${Math.min(...q).toFixed(1)} to ${Math.max(...q).toFixed(1)} ms, dry ${s.dry}`);
});

// Telling a dry apart: the lead's Chrome had 44100 Hz, bursts of ~23 ms, a 100 ms target.
const fmt = (e) => JSON.stringify(e, (k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toFixed(1)) : v));

for (const hearAfterFrame of [false, true]) {
  scenario(`diagnosis: a main-thread stall (one 150 ms frame) empties a 100 ms queue; dryEvents says the page stalled (reports heard ${hearAfterFrame ? 'after' : 'before'} the next frame's callbacks)`, async (check) => {
    const page = await makePage({ audio: { sampleRate: 44100, burst: 1024 }, hearAfterFrame });
    await page.gesture();
    page.run(5);
    check(page.stats.dry === 0 && page.stats.dryEvents.length === 0, 'no dry before, no events');
    page.frame(90); // 90 ms: covered
    page.run(1);
    check(page.stats.dry === 0, `one 90 ms frame: dry ${page.stats.dry}`);
    page.frame(150);
    page.run(1);
    const s = page.stats;
    const e = s.dryEvents[0];
    console.log('      event: ' + fmt(e));
    check(s.dry === 1 && s.dryEvents.length === 1, `dry ${s.dry}, ${s.dryEvents.length} event`);
    check(e.worklet.sinceFedMs >= e.targetMs - e.burstMs - 20, `the primary signal: no samples for ${e.worklet.sinceFedMs.toFixed(1)} ms when it ran dry`);
    check(e.maxFrameGapMs >= 149 && e.lastPostAgoMs >= e.targetMs - e.burstMs - 20 && e.worklet.runMs <= 30 && e.worklet.lateMax1sMs <= 5 && e.mode === 'output',
      `the page stalled: frame gap ${e.maxFrameGapMs.toFixed(1)} ms, the last post before the dry ${e.lastPostAgoMs.toFixed(1)} ms before it, the audio thread on time (run ${e.worklet.runMs.toFixed(1)} ms, late ${e.worklet.lateMax1sMs} ms)`);
    check(e.lastPostQueueMs >= 95, `our estimate at that post was right: ${e.lastPostQueueMs.toFixed(1)} ms`);
    check(!('sinceStepMs' in e), 'no sinceStepMs (it said when the report was heard, not the dry)');
  });
}

scenario('diagnosis: a late audio callback (120 ms) catching up empties it; dryEvents says the audio thread; the burst learned, a second one is covered', async (check) => {
  const page = await makePage({ audio: { sampleRate: 44100, burst: 1024 } });
  await page.gesture();
  page.run(5);
  const hiccup = () => {
    page.audio.frozen = true;
    page.run(0.12); // the frames go on; the audio thread renders nothing
    page.audio.frozen = false; // then renders the 120 ms at once
  };
  hiccup();
  page.run(1);
  let s = page.stats;
  const e = s.dryEvents[0];
  console.log('      event: ' + fmt(e));
  check(s.dry === 1 && e && e.maxFrameGapMs < 20 && e.worklet.runMs >= 90 && e.worklet.lateMax1sMs >= 90,
    `dry ${s.dry}: frames on time (gap ${e && e.maxFrameGapMs.toFixed(1)} ms), the audio thread late ${e && e.worklet.lateMax1sMs} ms and rendering a run of ${e && e.worklet.runMs.toFixed(1)} ms`);
  check(s.burstMs >= 100, `burst learned from the clock's jump: ${s.burstMs.toFixed(1)} ms, target ${s.targetMs.toFixed(1)} ms`);
  page.run(3);
  hiccup();
  page.run(1);
  s = page.stats;
  check(s.dry === 1, `the same hiccup 4 s later: dry ${s.dry} (target then ${s.targetMs.toFixed(1)} ms)`);
  page.run(3);
  page.frame(600); // a page stall, 4 s after the last hiccup
  page.run(1);
  s = page.stats;
  const e2 = s.dryEvents[1];
  check(s.dry === 2 && e2.worklet.lateMax1sMs < 10 && e2.worklet.runMax1sMs < 30, `a page stall 4 s later: its event's late ${e2.worklet.lateMax1sMs.toFixed(1)} ms, longest run ${e2.worklet.runMax1sMs.toFixed(1)} ms (the hiccup is out of the 1-2 s buckets)`);
  const withInfo = page.audio.reports.filter((r) => r.dryInfo).length;
  check(withInfo === s.dry, `dryInfo sent on ${withInfo} of ${page.audio.reports.length} reports: only those of a dry`);
});

for (const clock of ['none', 'coarse']) {
  scenario(`diagnosis: the worklet without a 1 ms clock (${clock === 'none' ? 'no Date' : 'Date.now() to 100 ms'}): runMs, runMax1sMs, lateMax1sMs null, the rest there`, async (check) => {
    const page = await makePage({ audio: { sampleRate: 44100, burst: 1024, clock } });
    await page.gesture();
    page.run(5);
    page.audio.frozen = true;
    page.run(0.12);
    page.audio.frozen = false;
    page.run(1);
    const e = page.stats.dryEvents[0];
    console.log('      event: ' + fmt(e));
    check(page.stats.dry === 1 && e.worklet.runMs === null && e.worklet.runMax1sMs === null && e.worklet.lateMax1sMs === null && e.worklet.sinceFedMs > 0 && e.maxFrameGapMs < 20,
      `dry ${page.stats.dry}: run ${e.worklet.runMs}, late ${e.worklet.lateMax1sMs}; sinceFed ${e.worklet.sinceFedMs.toFixed(1)} ms, frame gap ${e.maxFrameGapMs.toFixed(1)} ms`);
  });
}

scenario('diagnosis: hidden just after a dry, back 5 s later: its frame gap from the frames before (not 0)', async (check) => {
  const page = await makePage({ audio: { sampleRate: 44100, burst: 1024 } });
  await page.gesture();
  page.run(3);
  page.frame(300);
  page.frame(1000 / 60); // the report heard
  check(page.stats.dryEvents.length === 1 && page.stats.dryEvents[0].maxFrameGapMs === null, 'heard; its gap not yet filled (200 ms after)');
  page.context.document.hidden = true;
  page.fire('doc:', 'visibilitychange');
  page.advance(5000);
  page.context.document.hidden = false;
  page.fire('doc:', 'visibilitychange');
  page.run(1);
  const e = page.stats.dryEvents[0];
  check(e.maxFrameGapMs >= 299, `filled at the hide: ${e.maxFrameGapMs}`);
});

scenario('diagnosis: dryEvents keeps the last 8', async (check) => {
  const page = await makePage({ audio: { sampleRate: 44100, burst: 1024 } });
  await page.gesture();
  page.run(2);
  for (let i = 0; i < 10; i++) {
    page.frame(400); // a stall the target can't cover, each time
    page.run(0.5);
  }
  const s = page.stats;
  check(s.dry === 10 && s.dryEvents.length === 8 && s.dryEvents.every((e) => e.maxFrameGapMs >= 399), `dry ${s.dry}, ${s.dryEvents.length} events kept, each with its 400 ms frame gap`);
});

scenario('a crashed step, then load(): the first step pulls one step\'s worth, not the time stopped', async (check) => {
  const page = await makePage({ audio: null });
  page.run(2);
  const m = page.m;
  const real = m._side08_step;
  m._side08_step = () => {
    throw new Error('trap (test)');
  };
  page.run(0.1);
  m._side08_step = real;
  page.run(5); // crashed: no steps
  const a = page.stats.pulled;
  check(page.context.pico8_state.system_messages.some((x) => /step failed/.test(x)) && page.stats.pulled === a, 'the step failed; nothing pulled since');
  await page.rt.load(MUSICTEST);
  page.frame(1000 / 60);
  const first = page.stats.pulled - a;
  check(first <= 368, `after load(): ${first} pulled in the first frame (5 s would be ${RATE * 5})`);
  const b = page.stats.pulled;
  page.run(2);
  check(Math.abs(page.stats.pulled - b - RATE * 2) <= 368, `then ${page.stats.pulled - b} in 2 s`);
});

scenario('a closed context: the page\'s, given closed, is not used; ours closed later: by time, then a new one at the next gesture', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000, state: 'running' }, pageContext: true, pageContextState: 'closed' });
  const given = page.context.pico8_audio_context;
  page.run(1);
  check(page.context.side08Audio.context === null && page.stats.mode === 'time', `given closed: not adopted (mode ${page.stats.mode})`);
  await page.gesture();
  page.run(3);
  const ours = page.context.pico8_audio_context;
  check(ours !== given && page.audio.contexts.length === 2 && page.stats.mode === 'output' && page.stats.dry === 0, `a gesture: a new context of ours (${page.audio.contexts.length} made), mode ${page.stats.mode}, dry ${page.stats.dry}`);
  await ours.close();
  const a = page.stats.pulled;
  page.run(2);
  let s = page.stats;
  check(s.mode === 'time' && s.context === 'closed' && Math.abs(s.pulled - a - RATE * 2) <= 368, `closed: mode ${s.mode}, ${s.pulled - a} pulled in 2 s, by time`);
  await page.gesture();
  page.run(3);
  s = page.stats;
  check(page.audio.contexts.length === 3 && page.context.pico8_audio_context === page.audio.ctx && s.mode === 'output' && s.context === 'running' && s.dry === 0 && s.worklet === 'blob',
    `the next gesture: another context (${page.audio.contexts.length} made), mode ${s.mode}, worklet ${s.worklet}, dry ${s.dry}`);
});

scenario('the worklet fails (processorerror): by time from then on', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(2);
  page.audio.node.onprocessorerror({ message: 'boom (test)' });
  const a = page.stats.pulled;
  page.run(2);
  const s = page.stats;
  check(s.worklet === 'failed' && s.mode === 'time' && Math.abs(s.pulled - a - RATE * 2) <= 368 && /stopped/.test(s.error), `worklet ${s.worklet}, mode ${s.mode}, ${s.pulled - a} pulled in 2 s, error "${s.error}"`);
});

for (const outRate of [3000, 8000, 96000]) {
  scenario(`resampler: a context at ${outRate} Hz: the queue never counts below 0, a 440 Hz sine keeps its frequency`, async (check) => {
    const { y, proc } = resample(outRate, 440, 10, [1, 367, 2205, 7]);
    let rising = 0, first = -1, last = -1;
    for (let i = 1; i < y.length; i++) if (y[i - 1] < 0 && y[i] >= 0) { if (first < 0) first = i; last = i; rising++; }
    const measured = ((rising - 1) * outRate) / (last - first);
    check(Math.abs(measured - 440) / 440 < 1e-3 && proc.count >= 0 && proc.minCount >= 0 && proc.dry === 0, `${measured.toFixed(3)} Hz; the queue's least ${proc.minCount}; dry ${proc.dry}; waits for ${proc.need} samples`);
  });
}

scenario('worklet: overflow counted as played; the report\'s time from the block\'s own length', async (check) => {
  const scope = workletScope(48000);
  vm.runInContext(workletSrc, scope);
  const reports = [];
  scope.__port = { postMessage: (m) => reports.push(m) };
  const proc = new scope.processors['side08-sound']();
  const total = (1 << 17) + 5000;
  proc.port.onmessage({ data: new scope.Int16Array(total) });
  check(proc.overflow === 5000 && proc.played + proc.count === total, `${total} posted: overflow ${proc.overflow}, played ${proc.played} + queued ${proc.count} = ${proc.played + proc.count}`);
  scope.currentFrame = 4800;
  scope.currentTime = 0.1;
  proc.port.onmessage({ data: { flush: true } });
  const out = [[new Float32Array(256)]];
  for (let i = 0; i < 8; i++) proc.process([], out); // the 8th block reports
  const r = reports[reports.length - 1];
  check(Math.abs(r.time - (0.1 + 256 / 48000)) < 1e-9, `a 256-frame block reports time ${r.time.toFixed(6)} (0.1 + 256/48000)`);
});

// side08Runtime.suspend() / resume() (the suspend and resume hooks).
scenario('suspend: the context suspended, the queue flushed, no frames and no samples; resume: the context resumed, a fresh queue, no burst', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(3);
  const ctx = page.audio.ctx;
  const n0 = page.note();
  const a = page.stats.pulled;
  const sent0 = page.stats.sent;
  const fills = countFills(page);
  page.rt.suspend();
  await tick(); // the context's state changes once suspend() resolves
  page.audio.deliverToWorklet();
  check(ctx.state === 'suspended' && page.audio.suspends === 1, `suspend(): ctx.suspend() called (${page.audio.suspends}), the context ${ctx.state}`);
  check(page.audio.proc.count === 0 && page.audio.proc.played === sent0, `the worklet's queue flushed (${page.audio.proc.count}), all ${sent0} sent counted played`);
  const r0 = page.rafs;
  page.run(5); // the page's animation frames would come; none is asked for
  check(page.rafs === r0, `suspended 5 s: ${page.rafs - r0} animation frames requested (runtime.js and audio.js)`);
  check(page.stats.pulled === a && page.stats.sent === sent0 && fills.all === 0 && page.note() === n0, `no samples asked: ${page.stats.pulled - a} pulled, side08_audio_fill called ${fills.all} times, stat(50) stays ${n0}`);
  await page.gesture();
  check(ctx.state === 'suspended' && page.audio.contexts.length === 1, `a gesture while suspended: the context stays ${ctx.state}`);
  const d0 = page.stats;
  check(d0.dry === 0 && d0.mode === 'time', `dry ${d0.dry}, mode ${d0.mode}`);
  page.rt.resume();
  for (let i = 0; i < 5; i++) await tick();
  check(ctx.state === 'running' && page.audio.resumes >= 2, `resume(): ctx.resume(), the context ${ctx.state}`);
  check(page.rafs > r0, `resume(): animation frames asked for again (${page.rafs - r0})`);
  page.frame(1000 / 60);
  page.frame(1000 / 60);
  const back = page.stats.pulled - a;
  check(back <= 2205 + 368, `back: ${back} pulled in the first frames (100 ms of queue at most, not the 5 s away)`);
  const b = page.stats.pulled;
  page.run(3);
  const s = page.stats;
  const q = page.audio.queue.slice(-300).map((n) => (n * 1000) / RATE);
  check(s.mode === 'output' && s.dry === 0 && Math.min(...q) >= 75, `then mode ${s.mode}, the queue ${Math.min(...q).toFixed(1)} to ${Math.max(...q).toFixed(1)} ms, dry ${s.dry}`);
  check(Math.abs(s.pulled - b - RATE * 3) <= 368, `${s.pulled - b} pulled over the 3 s after (by the audio's clock)`);
  check(!page.context.pico8_state.system_messages.some((x) => /could not resume/.test(x)), 'nothing said: the sound resumed');
});

scenario('resume refused: said in system_messages; the next gesture resumes the sound', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(2);
  const ctx = page.audio.ctx;
  page.rt.suspend();
  page.run(1);
  page.audio.refuseResume = true;
  page.rt.resume();
  for (let i = 0; i < 5; i++) await tick();
  const msgs = page.context.pico8_state.system_messages;
  check(ctx.state === 'suspended' && msgs.some((x) => /could not resume.*next gesture/.test(x)), `resume() refused: the context ${ctx.state}; said: "${msgs.find((x) => /could not resume/.test(x))}"`);
  page.run(1);
  check(page.stats.mode === 'time' && page.stats.dry === 0, `the cart runs, the sound by time (mode ${page.stats.mode})`);
  await page.gesture();
  page.run(2);
  check(ctx.state === 'running' && page.stats.mode === 'output' && page.stats.dry === 0, `the next gesture: the context ${ctx.state}, mode ${page.stats.mode}, dry ${page.stats.dry}`);
});

scenario('held (Module.side08Start = \'held\'): no context, no animation frame until begin(); a gesture while held makes the context at begin()', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 }, held: true });
  for (let i = 0; i < 5; i++) await tick();
  check(page.rafs === 0 && page.audio.contexts.length === 0, `held: ${page.rafs} animation frames requested, ${page.audio.contexts.length} contexts`);
  await page.gesture(); // the cover's play button, before its handler calls begin()
  page.advance(1000);
  check(page.rafs === 0 && page.audio.contexts.length === 0 && page.context.side08Audio.context === null, `a gesture while held: ${page.audio.contexts.length} contexts made, ${page.rafs} frames requested`);
  await page.rt.begin(MUSICTEST);
  for (let i = 0; i < 5; i++) await tick();
  check(page.audio.contexts.length === 1 && page.audio.ctx.state === 'running', `begin(): the context made for the gesture held back (${page.audio.contexts.length}), ${page.audio.ctx && page.audio.ctx.state}`);
  check(page.rafs > 0, `begin(): animation frames (${page.rafs})`);
  page.run(3);
  const s = page.stats;
  check(s.mode === 'output' && s.dry === 0 && s.pulled > RATE * 2, `then mode ${s.mode}, ${s.pulled} pulled, dry ${s.dry}`);
});

scenario('held, suspended before begin(): no frame and no samples until resume()', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 }, held: true });
  page.rt.suspend();
  await page.gesture();
  await page.rt.begin(MUSICTEST);
  for (let i = 0; i < 5; i++) await tick();
  page.run(2);
  check(page.rafs === 0 && page.audio.contexts.length === 0 && page.stats.pulled === 0, `begun suspended: ${page.rafs} frames requested, ${page.audio.contexts.length} contexts, ${page.stats.pulled} pulled`);
  page.rt.resume();
  for (let i = 0; i < 5; i++) await tick();
  check(page.audio.contexts.length === 1 && page.audio.ctx.state === 'running', `resume(): the context made for the gesture held back, ${page.audio.ctx && page.audio.ctx.state}`);
  page.run(3);
  const s = page.stats;
  check(page.rafs > 0 && s.mode === 'output' && s.dry === 0 && s.pulled > RATE * 2, `then frames (${page.rafs}), mode ${s.mode}, ${s.pulled} pulled, dry ${s.dry}`);
});

// The context's state changes only once suspend() or resume() resolves: the
// intent (running wanted) decides, not the state read at the moment.
scenario('suspend() then resume() back to back (the context still running at resume): the sound comes back', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(2);
  const ctx = page.audio.ctx;
  page.rt.suspend();
  page.rt.resume();
  for (let i = 0; i < 5; i++) await tick();
  check(ctx.state === 'running' && page.audio.suspends === 1 && page.audio.resumes >= 2, `the context ${ctx.state} (suspend() ${page.audio.suspends}, resume() ${page.audio.resumes} calls)`);
  page.run(2);
  const s = page.stats;
  check(s.mode === 'output' && s.dry === 0, `then mode ${s.mode}, dry ${s.dry}`);
});

scenario('suspend, resume, suspend, resume while the first resume() is pending: the sound comes back', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(2);
  const ctx = page.audio.ctx;
  page.rt.suspend();
  await tick();
  check(ctx.state === 'suspended', `suspended: the context ${ctx.state}`);
  page.rt.resume(); // its resume() pending
  page.rt.suspend(); // the state still 'suspended' here
  page.rt.resume();
  for (let i = 0; i < 5; i++) await tick();
  check(ctx.state === 'running', `the context ${ctx.state} (suspend() ${page.audio.suspends}, resume() ${page.audio.resumes} calls)`);
  page.run(2);
  check(page.stats.mode === 'output' && page.stats.dry === 0, `then mode ${page.stats.mode}, dry ${page.stats.dry}`);
});

scenario('a suspend() from an afterStep hook before audio.js\'s: that step pulls nothing, the worklet stays idle and flushed', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(2);
  let now = false;
  page.context.side08Hooks.afterStep.unshift(() => {
    if (now) {
      now = false;
      page.rt.suspend();
    }
  });
  const fills = countFills(page);
  const a = page.stats.pulled;
  const sent0 = page.stats.sent;
  now = true;
  page.frame(1000 / 60);
  await tick();
  page.audio.deliverToWorklet();
  check(fills.all === 0 && page.stats.pulled === a && page.stats.sent === sent0, `the step that suspended: side08_audio_fill called ${fills.all} times, ${page.stats.pulled - a} pulled`);
  check(page.audio.proc.count === 0 && page.stats.mode === 'time', `the worklet's queue ${page.audio.proc.count}, mode ${page.stats.mode}`);
  page.run(2);
  check(fills.all === 0 && page.stats.dry === 0, `suspended 2 s: ${fills.all} fills, dry ${page.stats.dry}`);
  page.rt.resume();
  for (let i = 0; i < 5; i++) await tick();
  page.run(2);
  check(page.stats.mode === 'output' && page.stats.dry === 0, `resumed: mode ${page.stats.mode}, dry ${page.stats.dry}`);
});

scenario('held: audio.js loaded after begin(): a gesture makes the context, the sound plays', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 }, held: true, audioLate: true });
  await page.rt.begin(MUSICTEST);
  page.run(0.5);
  page.loadAudio();
  await page.gesture();
  check(page.audio.contexts.length === 1, `a gesture: ${page.audio.contexts.length} context made`);
  page.run(2);
  const s = page.stats;
  check(page.audio.ctx && page.audio.ctx.state === 'running' && s.mode === 'output' && s.dry === 0, `the context ${page.audio.ctx && page.audio.ctx.state}, mode ${s.mode}, dry ${s.dry}`);
});

scenario('the page\'s own pico8_audio_context: never suspended or resumed by audio.js; nothing pulled while suspended', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 }, pageContext: true, pageContextState: 'running' });
  const pc = page.context.pico8_audio_context;
  page.run(2);
  check(page.context.side08Audio.context === pc && page.stats.mode === 'output', `the page's context adopted, mode ${page.stats.mode}`);
  const fills = countFills(page);
  const a = page.stats.pulled;
  page.rt.suspend();
  for (let i = 0; i < 5; i++) await tick();
  page.run(2);
  check(pc.state === 'running' && !page.audio.suspends, `suspend(): the page's context ${pc.state}, suspend() called ${page.audio.suspends || 0} times`);
  check(fills.all === 0 && page.stats.pulled === a && page.audio.proc.count === 0, `suspended 2 s: ${fills.all} fills, ${page.stats.pulled - a} pulled, the worklet's queue ${page.audio.proc.count}`);
  const r = page.audio.resumes || 0;
  page.rt.resume();
  for (let i = 0; i < 5; i++) await tick();
  page.run(2);
  check((page.audio.resumes || 0) === r && pc.state === 'running', `resume(): resume() called ${(page.audio.resumes || 0) - r} times, the context ${pc.state}`);
  check(page.stats.mode === 'output' && page.stats.dry === 0 && page.stats.pulled > a, `live again: mode ${page.stats.mode}, dry ${page.stats.dry}`);
});

scenario('a resume() that neither runs nor fails: said a second later; the next gesture resumes the sound', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 }, timers: true });
  await page.gesture();
  page.run(2);
  const ctx = page.audio.ctx;
  page.rt.suspend();
  await tick();
  page.audio.holdResume = true;
  page.rt.resume();
  page.run(0.5);
  const msgs = page.context.pico8_state.system_messages;
  check(!msgs.some((x) => /could not resume/.test(x)), 'half a second: nothing said yet');
  page.run(0.7);
  check(ctx.state === 'suspended' && msgs.some((x) => /not running a second later.*next gesture/.test(x)), `a second later: the context ${ctx.state}; said: "${msgs.find((x) => /could not resume/.test(x))}"`);
  await page.gesture();
  page.run(2);
  check(ctx.state === 'running' && page.stats.mode === 'output' && page.stats.dry === 0, `the next gesture: the context ${ctx.state}, mode ${page.stats.mode}`);
});

scenario('held set after audio.js ran (audio.js first): its frame watch stops, no context at a gesture until begin()', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 }, heldAfterAudio: true });
  page.run(0.5); // the one frame audio.js asked for when it loaded, before 'held' was set
  const r0 = page.rafs;
  page.run(1);
  check(r0 <= 1 && page.rafs === r0, `held: ${r0} frame asked for at load, then ${page.rafs - r0}`);
  await page.gesture();
  check(page.audio.contexts.length === 0, `a gesture while held: ${page.audio.contexts.length} contexts`);
  await page.rt.begin(MUSICTEST);
  for (let i = 0; i < 5; i++) await tick();
  page.run(2);
  check(page.audio.contexts.length === 1 && page.audio.ctx.state === 'running' && page.stats.mode === 'output', `begin(): the context made (${page.audio.contexts.length}), mode ${page.stats.mode}`);
});

scenario('held: suspend(), audio.js loaded, resume() (no hook: none was paired), then begin(): not left suspended', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 }, held: true, audioLate: true });
  page.rt.suspend();
  page.loadAudio(); // pico8_state.side08_suspended is 1 now
  page.rt.resume(); // held: no suspend hook was called, so no resume hook
  await page.gesture();
  await page.rt.begin(MUSICTEST);
  for (let i = 0; i < 5; i++) await tick();
  page.run(2);
  const s = page.stats;
  check(page.audio.contexts.length === 1 && page.audio.ctx.state === 'running' && s.mode === 'output' && s.pulled > RATE, `begun: the context made (${page.audio.contexts.length}), mode ${s.mode}, ${s.pulled} pulled`);
});

scenario('suspend() and resume() within one frame, no cancelAnimationFrame: one frame watch, not two', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(1);
  let r = page.rafs;
  page.run(1);
  const before = page.rafs - r;
  page.rt.suspend();
  page.rt.resume();
  for (let i = 0; i < 5; i++) await tick();
  page.run(0.1);
  r = page.rafs;
  page.run(1);
  const after = page.rafs - r;
  check(after === before, `frames asked for in 1 s: ${before} before, ${after} after (runtime.js's loop and audio.js's watch)`);
});

scenario('held, suspended before begin(), the module fails: not begun; resume() makes no context, asks for no frame', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 }, held: true, globals: { createSide08: () => Promise.reject(new Error('no wasm (test)')) } });
  page.rt.suspend();
  await page.gesture();
  let err = null;
  await page.rt.begin(MUSICTEST).catch((e) => (err = e));
  for (let i = 0; i < 5; i++) await tick();
  page.rt.resume();
  for (let i = 0; i < 5; i++) await tick();
  page.run(1);
  await page.gesture();
  page.run(1);
  check(err && page.audio.contexts.length === 0 && page.rafs === 0, `begin() rejected (${err && err.message}); ${page.audio.contexts.length} contexts, ${page.rafs} frames asked for`);
});

scenario('a gesture made while suspended, then resume() refused: the gesture is acted on, the sound comes back, nothing said', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(2);
  const ctx = page.audio.ctx;
  page.rt.suspend();
  await tick();
  await page.gesture(); // remembered
  page.audio.refuseResume = true; // the resume hook's resume() is refused
  page.rt.resume();
  for (let i = 0; i < 5; i++) await tick();
  page.run(1);
  const msgs = page.context.pico8_state.system_messages;
  check(ctx.state === 'running' && page.stats.mode === 'output' && !msgs.some((x) => /could not resume/.test(x)), `the context ${ctx.state}, mode ${page.stats.mode}; said: ${msgs.filter((x) => /could not resume/.test(x)).length}`);
});

scenario('could not resume: not said for a context that never ran', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  page.audio.refuseResume = true; // the first gesture's resume() is refused
  await page.gesture();
  page.run(1);
  const ctx = page.audio.ctx;
  check(ctx.state === 'suspended', `the context never ran: ${ctx.state}`);
  page.rt.suspend();
  await tick();
  page.audio.refuseResume = true;
  page.rt.resume();
  for (let i = 0; i < 5; i++) await tick();
  const msgs = page.context.pico8_state.system_messages;
  check(!msgs.some((x) => /could not resume/.test(x)), `said: ${msgs.filter((x) => /could not resume/.test(x)).length}`);
  await page.gesture();
  page.run(1);
  check(ctx.state === 'running' && page.stats.mode === 'output', `the next gesture: the context ${ctx.state}`);
});

scenario('could not resume: the one-second check is the latest resume()\'s', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 }, timers: true });
  await page.gesture();
  page.run(2);
  page.rt.suspend();
  await tick();
  page.audio.holdResume = true;
  page.rt.resume(); // never settles
  page.run(0.6);
  page.rt.suspend();
  await tick();
  page.audio.holdResume = true;
  page.rt.resume(); // never settles either
  page.run(0.6); // 1.2 s after the first, 0.6 s after the latest
  const msgs = page.context.pico8_state.system_messages;
  const said = () => msgs.filter((x) => /could not resume/.test(x)).length;
  check(said() === 0, `0.6 s after the latest resume(): said ${said()}`);
  page.run(0.6);
  check(said() === 1, `1.2 s after it: said ${said()}`);
});

scenario('held: begin() called inside a click: the context made and resumed within the begin() call, before the module is made; nothing pulled until the steps', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 }, held: true });
  const seen = {};
  let ready = null;
  // the cover's play button: the page's own click handler calls begin()
  page.context.addEventListener('click', () => {
    seen.before = page.audio.contexts.length;
    ready = page.rt.begin(MUSICTEST);
    seen.after = page.audio.contexts.length;
    seen.resumes = page.audio.resumes || 0;
    seen.module = page.rt.module;
    seen.ours = page.context.side08Audio.context === page.audio.ctx && page.context.pico8_audio_context === page.audio.ctx;
  });
  page.fire('win:', 'click', { target: page.context.document.body });
  check(seen.before === 0 && seen.after === 1 && seen.resumes === 1, `within begin(): ${seen.before} contexts before, ${seen.after} after, resume() called ${seen.resumes} time(s)`);
  check(seen.module === null && seen.ours, `the module not made yet (rt.module ${seen.module === null ? 'null' : 'set'}); the context is ours, as pico8_audio_context`);
  check(page.rafs === 0, `no animation frame asked for by then (${page.rafs})`);
  await ready;
  for (let i = 0; i < 5; i++) await tick();
  const fills = countFills(page);
  check(page.audio.ctx.state === 'running' && page.stats.pulled === 0 && fills.all === 0, `begun, no step yet: the context ${page.audio.ctx.state}, ${page.stats.pulled} pulled`);
  page.run(3);
  const s = page.stats;
  check(page.audio.contexts.length === 1 && s.mode === 'output' && s.dry === 0 && s.pulled > RATE * 2 && fills.all > 0, `then: ${page.audio.contexts.length} context, mode ${s.mode}, ${s.pulled} pulled, dry ${s.dry}`);
});

scenario('held, the begin hook while the module fails: the context made, nothing pulled, no frame asked for', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 }, held: true, globals: { createSide08: () => Promise.reject(new Error('no wasm (test)')) } });
  let err = null;
  await page.gesture();
  await page.rt.begin(MUSICTEST).catch((e) => (err = e));
  for (let i = 0; i < 5; i++) await tick();
  page.run(1);
  check(err && page.audio.contexts.length === 1 && page.rafs === 0 && page.stats.pulled === 0, `begin() rejected (${err && err.message}); ${page.audio.contexts.length} context made at begin(), ${page.rafs} frames asked for, ${page.stats.pulled} pulled`);
});

scenario('held, the module fails after the begin hook made the context: the context closed, its worklet disconnected, none made again', async (check) => {
  for (const delay of [0, 20]) {
    // delay: ticks before the factory rejects (20: the worklet loaded by then)
    const factory = async () => {
      for (let i = 0; i < delay; i++) await tick();
      throw new Error('no wasm (test)');
    };
    const page = await makePage({ audio: { sampleRate: 48000 }, held: true, globals: { createSide08: factory } });
    let err = null;
    page.context.addEventListener('click', () => page.rt.begin(MUSICTEST).catch((e) => (err = e)));
    page.fire('win:', 'click', { target: page.context.document.body });
    const ctx = page.audio.ctx;
    const node = () => page.audio.node;
    for (let i = 0; i < delay + 10; i++) await tick();
    const hadNode = !!node();
    check(err && ctx && ctx.state === 'closed', `delay ${delay}: begin() rejected (${err && err.message}); the context made at begin() is ${ctx && ctx.state}`);
    check(page.context.side08Audio.context === null && page.context.pico8_audio_context === null && page.stats.context === 'none' && (!hadNode || node().to === null), `delay ${delay}: let go (side08Audio.context, pico8_audio_context null), the worklet ${hadNode ? (node().to === null ? 'disconnected' : 'still connected') : 'never made'}`);
    await page.gesture();
    page.run(1);
    check(page.audio.contexts.length === 1 && page.rafs === 0 && page.stats.pulled === 0, `delay ${delay}: a gesture after: no context made again (${page.audio.contexts.length}), ${page.rafs} frames, ${page.stats.pulled} pulled`);
  }
});

scenario('a closed context let go: the next one has not run, so its refused resume is not said', async (check) => {
  const page = await makePage({ audio: { sampleRate: 48000 } });
  await page.gesture();
  page.run(2);
  const first = page.audio.ctx;
  check(first.state === 'running', `the first context ran (${first.state})`);
  await first.close();
  page.run(0.5);
  page.audio.refuseResume = true; // the new context's first resume() is refused: it never runs
  await page.gesture(); // the closed one let go, another made
  page.run(0.5);
  const second = page.audio.ctx;
  check(second !== first && second.state === 'suspended', `a new context (${page.audio.contexts.length} made), ${second.state}`);
  page.rt.suspend();
  await tick();
  page.audio.refuseResume = true;
  page.rt.resume();
  for (let i = 0; i < 5; i++) await tick();
  const msgs = page.context.pico8_state.system_messages;
  check(!msgs.some((x) => /could not resume/.test(x)), `said: ${msgs.filter((x) => /could not resume/.test(x)).length} (the context that ran was let go)`);
  await page.gesture();
  page.run(1);
  check(second.state === 'running' && page.stats.mode === 'output', `the next gesture: the context ${second.state}, mode ${page.stats.mode}`);
});

scenario('held, no AudioContext in this browser: nothing said at the begin hook; said once, at a gesture, as before (never for a module that failed)', async (check) => {
  const said = (page) => page.context.pico8_state.system_messages.filter((x) => /no AudioContext/.test(x)).length;
  // no gesture before begin(): said at the first gesture after, once
  const a = await makePage({ audio: null, held: true });
  await a.rt.begin(MUSICTEST);
  a.run(1);
  check(said(a) === 0 && a.context.pico8_state.system_messages.length === 0, `begun, no gesture: nothing said (${JSON.stringify(a.context.pico8_state.system_messages)})`);
  await a.gesture();
  await a.gesture();
  a.run(1);
  check(said(a) === 1 && a.stats.mode === 'time' && a.stats.pulled > RATE, `gestures: said once (${said(a)}), the sound by time (${a.stats.pulled} pulled)`);
  // a gesture remembered while held: said once begun (the module made), not inside begin()
  const b = await makePage({ audio: null, held: true });
  await b.gesture();
  const r = b.rt.begin(MUSICTEST);
  const inside = said(b);
  await r;
  b.run(0.5);
  check(inside === 0 && said(b) === 1, `the remembered gesture: not said inside begin() (${inside}), said once begun (${said(b)})`);
  // the module fails: only its own error said
  const c = await makePage({ audio: null, held: true, globals: { createSide08: () => Promise.reject(new Error('no wasm (test)')) } });
  await c.gesture();
  await c.rt.begin(MUSICTEST).catch(() => {});
  for (let i = 0; i < 5; i++) await tick();
  await c.gesture();
  const msgs = c.context.pico8_state.system_messages;
  check(said(c) === 0 && msgs.length === 1 && /no wasm/.test(msgs[0]), `the module failed: said ${JSON.stringify(msgs)}`);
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
