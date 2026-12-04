// side-08 worklet.js: the sound's AudioWorkletProcessor ("side08-sound").
//
// One file, two uses:
//   - in an AudioWorkletGlobalScope (registerProcessor exists): it registers
//     the processor;
//   - as a classic script on the page (before audio.js): it registers nothing
//     and leaves its own source in globalThis.side08WorkletSource, which
//     audio.js turns into a Blob URL (or a data: URL) for addModule(). So the
//     worklet is never fetched from a server: it loads the same way in a page
//     and in a sandboxed srcdoc frame with an opaque origin, where a fetch to
//     our server is refused.
//
// The processor never calls the wasm module (that would need threads and a
// SharedArrayBuffer, so cross-origin isolation). The main thread posts it
// samples over its MessagePort:
//   main -> worklet
//     Int16Array               mono samples at 22050 Hz, queued at the end
//     {flush: true}            drop the queue (a cart change, a reset): the
//                              dropped samples count as played
//     {idle: true}             nothing more is coming for a while (the page is
//                              hidden): the queue may run dry without counting
//   worklet -> main (every REPORT_BLOCKS blocks, and at once when it runs dry)
//     {played, time, dry, dryIdle, queued, overflow, sampleRate}
//       played   samples (22050 Hz) taken from the queue since the start, the
//                flushed ones included;
//       time     the context's time (s) at the end of the block just played;
//       dry      the times the queue ran dry while it was being fed;
//       dryIdle  the times it ran dry after {idle} or {flush} (not faults:
//                nothing more was sent); none before the first samples;
//       queued   samples left in the queue.
//
// Any context rate works (3000 Hz up): below 22050 Hz a frame moves past
// several samples, so it waits for 3 + floor(22050 / rate) of them.
// It resamples 22050 Hz to the context's rate with a 4-point cubic (Hermite)
// interpolator whose position and history carry over from block to block and
// message to message, so the block boundaries are invisible. When the queue
// holds too little it plays silence and keeps its place: the next samples
// carry on from where it stopped.

(function side08Worklet() {
  'use strict';
  const g = globalThis;
  if (typeof g.registerProcessor !== 'function') {
    g.side08WorkletSource = '(' + side08Worklet.toString() + ')();\n';
    return;
  }

  const IN_RATE = 22050;
  const CAPACITY = 1 << 17; // 5.9 s at 22050: far more than the ~100 ms kept
  const REPORT_BLOCKS = 8; // about 21 ms at 48000

  class Side08Sound extends g.AudioWorkletProcessor {
    constructor() {
      super();
      this.buf = new Float32Array(CAPACITY);
      this.head = 0; // index of x0, the sample at the read position
      this.count = 0; // samples queued from head
      this.xm1 = 0; // the sample before x0 (history)
      this.frac = 0; // position between x0 and x1, [0, 1)
      this.step = IN_RATE / g.sampleRate;
      this.played = 0;
      this.fed = false; // samples came since the start, a flush or {idle}
      this.dry = 0;
      this.dryIdle = 0;
      this.overflow = 0;
      this.blocks = 0;
      this.wasPlaying = false; // the last block played samples to its end
      this.blockLen = 128; // the last block's length (frames)
      // the samples one output frame can move past, besides the 3 read
      this.need = 3 + Math.floor(this.step);
      this.port.onmessage = (e) => this.message(e.data);
    }

    message(d) {
      if (d instanceof Int16Array) {
        let n = d.length;
        if (this.count + n > CAPACITY) {
          const lost = this.count + n - CAPACITY; // never expected: dropped,
          this.overflow += lost; // and counted as played so the main
          this.played += lost; // thread's count of the queue stays right
          n = CAPACITY - this.count;
        }
        let w = (this.head + this.count) & (CAPACITY - 1);
        for (let i = 0; i < n; i++) {
          this.buf[w] = d[i] / 32768;
          w = (w + 1) & (CAPACITY - 1);
        }
        this.count += n;
        if (n > 0) this.fed = true;
      } else if (d && d.flush) {
        this.played += this.count;
        this.head = (this.head + this.count) & (CAPACITY - 1);
        this.count = 0;
        this.xm1 = 0;
        this.frac = 0;
        this.fed = false;
        this.report();
      } else if (d && d.idle) {
        this.fed = false;
      }
    }

    report() {
      this.port.postMessage({
        played: this.played,
        time: g.currentTime + this.blockLen / g.sampleRate,
        dry: this.dry,
        dryIdle: this.dryIdle,
        queued: this.count,
        overflow: this.overflow,
        sampleRate: g.sampleRate,
      });
    }

    process(inputs, outputs) {
      const out = outputs[0];
      const ch0 = out[0];
      const n = ch0.length;
      this.blockLen = n;
      const need = this.need;
      const buf = this.buf;
      const M = CAPACITY - 1;
      const step = this.step;
      let { head, count, xm1, frac } = this;
      let ranDry = false;
      for (let i = 0; i < n; i++) {
        if (count < need) {
          // x0, x1 and x2 are read, and the step may move past floor(step)
          // + 1 samples (a context slower than 22050 Hz): silence, the place
          // kept
          ch0[i] = 0;
          ranDry = true;
          continue;
        }
        const x0 = buf[head];
        const x1 = buf[(head + 1) & M];
        const x2 = buf[(head + 2) & M];
        // Hermite (Catmull-Rom) between x0 and x1
        const c1 = 0.5 * (x1 - xm1);
        const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
        const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
        ch0[i] = ((c3 * frac + c2) * frac + c1) * frac + x0;
        frac += step;
        while (frac >= 1) {
          frac -= 1;
          xm1 = buf[head];
          head = (head + 1) & M;
          count--;
          this.played++;
        }
      }
      for (let c = 1; c < out.length; c++) out[c].set(ch0);
      this.head = head;
      this.count = count;
      this.xm1 = xm1;
      this.frac = frac;
      let now = false;
      if (ranDry) {
        if (this.fed) {
          this.dry++;
          now = true;
        } else if (this.wasPlaying) {
          this.dryIdle++;
          now = true;
        }
        this.fed = false;
        this.wasPlaying = false;
      } else {
        this.wasPlaying = true;
      }
      if (now || ++this.blocks >= REPORT_BLOCKS) {
        this.blocks = 0;
        this.report();
      }
      return true;
    }
  }

  g.registerProcessor('side08-sound', Side08Sound);
})();
