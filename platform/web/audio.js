// side-08 audio.js: the sound, for runtime.js (platform/web/api.h, "Sound").
//
//   <script src="side08.js"></script>
//   <script src="runtime.js"></script>
//   <script src="worklet.js"></script>   (its source, for the AudioWorklet)
//   <script src="audio.js"></script>
//
// Classic scripts, in any order after side08.js; runtime.js calls us through
// window.side08Hooks (beforeFirstStep, afterStep, load, hidden, sound,
// suspend, resume, begin). Nothing here is fetched:
// the worklet's module is made from worklet.js's own source (a Blob URL, or a
// data: URL when the Blob URL is refused), so it loads in a sandboxed srcdoc
// frame (opaque origin) as on a page.
//
// --- The clocks -------------------------------------------------------------
// The core's music moves only by the samples pulled (side08_audio_fill), so
// the page always pulls, after each step:
//   - with a running output (an AudioContext running, the worklet loaded and
//     reporting): what the worklet's queue is missing to hold its target:
//     100 ms, or more for an output that renders in large bursts (a big
//     hardware buffer): twice the burst and two steps. The burst is measured
//     as the largest jump of the context's clock from one animation frame to
//     the next (not across a stall or a hidden page), never below the
//     context's baseLatency, decaying slowly. The worklet reports what it has played and when (the
//     context's time); between reports the played count is extrapolated by the
//     context's clock (22050 samples a second), never past what was sent. So
//     the pulls follow the audio's clock, not the steps': 22050 a second of
//     audio, whatever the step rate. When an animation frame runs several
//     steps (catch-up), each step but the last aims at the queue as it will
//     be at its own time (info.time), so the pulls are spread over them.
//   - without one (no AudioContext, none allowed yet, suspended, the worklet
//     not loaded or failed, or the audio clock stopped for 250 ms or three
//     bursts, which the music loses): 22050 samples a second
//     of the steps' time (info.time), less the time the loop dropped
//     (info.dropped: time the cart didn't run), thrown away. So the music and
//     stat(46-57) never freeze.
// Going from the output to time flushes the worklet's queue (it would play
// late). Muting is a gain (pico8_state.sound_volume / 256 on a GainNode,
// ramped); the pulls go on.
//
// --- The context --------------------------------------------------------------
// pico8_audio_context when the page set one (used as it is; resumed on a
// gesture when suspended). Otherwise ours, made at the first gesture (pointer,
// mouse, touch, key) in this document and left in pico8_audio_context. A
// closed context (given closed, or closed later) is let go at the next
// gesture, which adopts or makes another. In a
// frame the gesture must happen inside the frame: a click in the host page
// doesn't unlock the frame's audio.
//
// --- Hidden page, cart changes --------------------------------------------------
// Hidden (the page, or a framed player's canvas offscreen): no animation
// frames, no steps, no pulls; the worklet plays what it
// has (up to 100 ms) then silence, told beforehand ({idle}) so that running
// dry then is not counted as a fault (dryIdle, not dry). Back: the first step
// refills the 100 ms, one pull; the hidden time was dropped by the loop (no
// steps for it), and the music goes on from where it was.
// A trap (rt.crashed): no side08_audio_fill until load() or pico8Reset()
// restarts the cart (runtime.js's rule while crashed); the worklet is told
// {idle} and plays what it has, then silence.
// A cart (re)start (the load hook: load, reset, a cart's own reset or load):
// the queue is flushed, the old cart's sound stops at once.
//
// --- Held, suspended ------------------------------------------------------------
// Held (Module.side08Start === 'held', read whenever it matters, until
// side08Runtime.begin(cart) has made the module): no context made or
// adopted, no animation frame asked for, nothing pulled. A gesture then is
// remembered; once begun (side08Runtime.module set, seen at load, at a
// gesture or a step, or the load or beforeFirstStep hook; a suspend hook
// alone is not enough: begin() calls it before the module is made, which may
// fail) the context is made as at that gesture, which the
// browser may allow then (Chrome: the page had a gesture) or leave to the
// next gesture (suspended until one, as at the start).
// The begin hook (runtime.js calls it inside the first held begin(), before
// the module is made): the context is made (or adopted) and resumed right
// then, as at a gesture, so within the page's own gesture when begin() is
// called from one (the cover's play button: Safari may keep a context made
// outside a gesture suspended until another tap); a gesture remembered
// while held is acted on there. No context can be made then (none in this
// browser): nothing is said at the hook; a gesture says it, as without it,
// once begun. Nothing else is begun by it: no frame
// watch, nothing pulled, and a gesture after it is remembered as before,
// until the module is made. When it can't be (side08Runtime.ready
// rejects), the context made at the hook is closed, its worklet with it, and
// pico8_audio_context emptied.
// Suspended then (a suspend() made while held): nothing is made; a
// remembered gesture waits for resume, as below.
// Suspended (the suspend hook: side08Runtime.suspend()): no pulls (afterStep
// does nothing, whoever suspends: a hook, Module.print), the worklet's queue
// flushed and told {idle}, and our own animation-frame watch stops. Our own
// context (made at a gesture) is suspended (ctx.suspend()); the page's own
// pico8_audio_context is the page's: never suspended or resumed by us, only
// not fed. A gesture while suspended doesn't resume anything; it is
// remembered and acted on at resume, as if made then (the page's own
// context included: a gesture resumes it, as always). Before any suspend or
// resume hook came, pico8_state.side08_suspended is read again (a suspend()
// and resume() both made while held, before audio.js loaded, call no hook).
// Resume (the resume hook): ctx.resume() on our
// context whenever the sound was wanted running (it ran, or a gesture asked
// for it: the intent, not the state of the moment, since a context changes
// state only once suspend() or resume() resolves); refused (or not running a
// second after the latest resume()), the sound waits for the next gesture, as
// at the start, said in system_messages when the context had run. A gesture
// made while suspended, acted on at resume, makes its own ctx.resume() the
// latest: it replaces the resume hook's, so if both are refused nothing is
// said and the sound waits for the next gesture. The watch starts again.
// The queue starts empty: the first step refills its target, one pull, as
// after a hidden page; the time away was dropped by the loop
// (info.dropped), so nothing is caught up.
//
// --- What it gives --------------------------------------------------------------
//   window.side08Audio.stats(): { mode ('output' or 'time'), context (its state
//     or 'none'), sampleRate, worklet ('blob', 'data', 'loading', 'none',
//     'failed'), dry (the worklet's count of times its queue ran dry while fed:
//     0 is the goal), dryIdle, queuedMs (the worklet's queue at its last
//     report), targetMs, burstMs, pulled, sent, discarded (samples),
//     overflow, error, dryEvents }
//   dryEvents: the last DRY_EVENTS times the queue ran dry while fed, oldest
//     first, to tell what emptied it. Each: {
//       at            performance.now() when the main thread heard of it
//       audioTime     the context's time of the block that ran dry
//       mode, targetMs, burstMs   ours then
//       reportQueuedMs   the queue at the worklet's report before it
//       lastPostAgoMs    how long before the dry block the main thread last
//                        posted samples, by the context's clock: the last post
//                        made at or before the dry block's time (the report
//                        may be heard after later posts); null if none kept
//       lastPostQueueMs  the queue the main thread reckoned it held after that
//                        post (its estimate: about the target)
//       maxFrameGapMs    the longest gap between animation frames from 1 s
//                        before it was heard to 200 ms after; null until then,
//                        and null when no frame of that window is known (the
//                        page hidden then): a main thread that stalled
//       worklet       the audio thread's view (worklet.js, dryInfo):
//                     sinceFedMs (THE primary signal: how long no samples had
//                     come when it ran dry), queuedBeforeMs, lastFedSamples,
//                     and by its wall clock runMs, runMax1sMs, lateMax1sMs (an
//                     output that rendered a long run at once: a late callback
//                     catching up; null without a clock of about 1 ms) }
//     Reading them: sinceFedMs first. Near or above the queue's length:
//     nothing was sent in time, and then either maxFrameGapMs near or above
//     targetMs - burstMs (the page stalled) or a large lateMax1sMs / runMs
//     with small frame gaps (the audio thread stood still, so the queue
//     looked full, then caught up at once). A small sinceFedMs: samples were
//     coming but too few, our estimate was wrong (lastPostQueueMs against
//     queuedBeforeMs).
//   window.side08Audio.context: the AudioContext in use (or null).
// In a frame (window.parent is another window) the stats are also posted to
// the parent once a second: {side08Audio: stats}.

(function () {
  'use strict';

  const g = globalThis;
  const RATE = 22050;
  const STEP_MS = 1000 / 60;
  const MIN_TARGET_MS = 100;
  const MIN_STALL_MS = 250;
  const MIN_GRACE_S = 0.5;
  const MAX_BURST_S = 0.5; // a burst measured longer is taken as this
  const BURST_FRAME_MS = 50; // a frame later than this (a stall) measures no burst
  const BURST_DECAY = 0.998; // per animation frame: a half-life of about 6 s at 60 Hz
  const MAX_PULL = RATE; // per step: a second at most, whatever happens

  const hooks = (g.side08Hooks = g.side08Hooks || {});
  for (const k of ['beforeFirstStep', 'afterStep', 'hidden', 'sound', 'load', 'suspend', 'resume', 'begin']) if (!Array.isArray(hooks[k])) hooks[k] = [];

  // Held until side08Runtime.begin(cart): Module.side08Start read each time,
  // as it may be set after us; begun once a hook from begin() on came, or the
  // module is seen made (audio.js loaded after begin()).
  let begun = false;
  const heldNow = () => {
    if (begun) return false;
    const r = g.side08Runtime;
    return !!(g.Module && g.Module.side08Start === 'held') && !(r && r.module);
  };
  let suspended = !!(g.pico8_state && g.pico8_state.side08_suspended); // a suspend() made before we loaded
  let hookSeen = false; // a suspend or resume hook came: suspended is ours from then
  // Before any hook, what runtime.js says now (a suspend() then resume()
  // made while held call no hook).
  const isSuspended = () => {
    if (!hookSeen && suspended && !(g.pico8_state && g.pico8_state.side08_suspended)) suspended = false;
    return suspended;
  };
  let ran = false; // our context was seen running
  let resumeSeq = 0; // resume() calls made on our context: the latest is checked
  let gestured = false; // a gesture came while held or suspended: acted on once begun and running
  let ours = false; // ctx was made here (not the page's pico8_audio_context)
  let wanted = false; // our context is wanted running (it ran, or a gesture resumed it)

  let ctx = null; // the AudioContext
  let gain = null;
  let node = null; // the AudioWorkletNode, once its module loaded
  let nodeTime = 0; // ctx.currentTime when the node was made
  let worklet = 'none';
  let error = '';
  let said = false;

  let sent = 0; // samples posted to the worklet
  let floor = 0; // played at least: everything sent before the last flush
  let base = 0; // sent before this node: its worklet counts from 0
  let rep = null; // the worklet's last report
  let pulled = 0;
  let discarded = 0;
  let live = false; // pulling for the output (else by time)
  let lastTime = null; // info.time of the last step
  let carry = 0; // fraction of a sample owed (by time)
  let ctxSeen = -1; // ctx.currentTime as last seen by a step
  let ctxSeenAt = 0; // the step time it was first seen at
  let volume = -1;
  let idled = false; // {idle} posted since the last samples
  // diagnosis of a dry queue (stats().dryEvents)
  const DRY_EVENTS = 8;
  const dryEvents = [];
  let dryHeard = 0; // the worklet's dry count last heard
  const POSTS = 32; // about half a second of posts
  const posts = []; // {ct, queueMs} of the last posts, oldest first
  const gaps = []; // [performance.now(), ms since the frame before], 3 s of them
  let lastWatch = null;
  let noContext = false; // the browser has no AudioContext
  let burst = 0; // s: the most the audio clock moves at once (the output's buffer)
  let frameNow = null; // performance.now() of the last step's animation frame
  let frameCt = -1; // ctx.currentTime then

  // The output's burst sets the queue: 100 ms, or two bursts and two steps.
  const targetS = () => Math.max(MIN_TARGET_MS / 1000, 2 * burst + (2 * STEP_MS) / 1000);
  const stallMs = () => Math.max(MIN_STALL_MS, 3000 * burst);

  const say = (msg) => {
    const st = g.pico8_state;
    if (st && Array.isArray(st.system_messages)) st.system_messages.push(msg);
  };
  const fail = (what, e) => {
    error = what + ': ' + String(e && e.message ? e.message : e);
    if (!said) {
      said = true;
      console.warn('side08 audio: ' + error + '; the sound is pulled by time, not heard');
      say('side08 audio: ' + error);
    }
  };

  // --- the context and the worklet ---
  function setup(c) {
    ctx = c;
    side08Audio.context = c;
    try {
      gain = c.createGain();
      gain.connect(c.destination);
      volume = -1;
      syncVolume();
    } catch (e) {
      fail('gain', e);
      return;
    }
    burst = Math.min(MAX_BURST_S, Math.max(0, Number(c.baseLatency) || 0));
    worklet = 'loading';
    loadModule(c)
      .then((kind) => {
        if (ctx !== c) return; // dropped meanwhile (closed)
        const n = new g.AudioWorkletNode(c, 'side08-sound', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
        dryHeard = 0;
        posts.length = 0; // their times are another context's
        n.port.onmessage = (e) => {
          if (node !== n) return;
          const prev = rep;
          rep = e.data;
          if (rep.dry > dryHeard) {
            dryHeard = rep.dry;
            heardDry(rep, prev);
          }
        };
        n.onprocessorerror = (e) => {
          if (node !== n) return;
          node = null;
          rep = null;
          floor = sent;
          worklet = 'failed';
          fail('the worklet stopped', e && e.message ? e : 'processorerror');
        };
        n.connect(gain);
        base = floor = sent;
        node = n;
        nodeTime = c.currentTime;
        worklet = kind;
      })
      .catch((e) => {
        if (ctx !== c) return;
        worklet = 'failed';
        fail('the worklet', e);
      });
  }

  async function loadModule(c) {
    const src = g.side08WorkletSource;
    if (typeof src !== 'string') throw new Error('worklet.js was not loaded (its source is inlined, not fetched)');
    if (!c.audioWorklet) throw new Error('no AudioWorklet (not a secure context?)');
    let first;
    if (typeof g.Blob === 'function' && g.URL && typeof g.URL.createObjectURL === 'function') {
      let url = null;
      try {
        url = g.URL.createObjectURL(new g.Blob([src], { type: 'text/javascript' }));
        await c.audioWorklet.addModule(url);
        return 'blob';
      } catch (e) {
        first = e;
      } finally {
        if (url) g.URL.revokeObjectURL(url);
      }
    }
    try {
      await c.audioWorklet.addModule('data:text/javascript;charset=utf-8,' + encodeURIComponent(src));
      return 'data';
    } catch (e) {
      throw first || e;
    }
  }

  // The page's context, when it set one (not a closed one).
  function adopt() {
    if (ctx) return;
    const pc = g.pico8_audio_context;
    if (pc && typeof pc.createGain === 'function' && pc.state !== 'closed') setup(pc);
  }

  // A closed context is let go: the next gesture adopts or makes another.
  function drop() {
    if (node) {
      try {
        node.disconnect();
      } catch (e) {
        // closed with its context
      }
    }
    ctx = null;
    ours = false;
    wanted = false;
    ran = false; // the next context has not run
    gain = null;
    node = null;
    rep = null;
    worklet = 'none';
    floor = sent;
    live = false;
    frameCt = -1;
    side08Audio.context = null;
  }

  // A gesture in this document: make the context (or adopt the page's), resume it.
  // Held or suspended: remembered, not acted on (no context made or resumed).
  function gesture() {
    if (heldNow() || isSuspended()) {
      gestured = true;
      return;
    }
    gestured = false; // acted on now (markBegun() doesn't act on it again)
    markBegun();
    unlock();
  }

  // The context made (or adopted) and resumed: at a gesture, or at the begin
  // hook (held, the module not made yet). atBegin: no context can be made
  // (none in this browser, or the constructor throws): nothing said, nothing
  // given up; a gesture says it, as without the begin hook (a remembered one
  // once begun, a later one), so it is said at most once, and never for a
  // module that failed.
  function unlock(atBegin) {
    if (ctx && ctx.state === 'closed') drop();
    adopt();
    if (!ctx && !noContext) {
      const AC = g.AudioContext || g.webkitAudioContext;
      if (typeof AC !== 'function') {
        if (atBegin) return;
        noContext = true;
        fail('no AudioContext', 'this browser has none');
      } else {
        try {
          const c = new AC();
          g.pico8_audio_context = c;
          setup(c);
          ours = true;
        } catch (e) {
          if (atBegin) return;
          noContext = true;
          fail('AudioContext', e);
        }
      }
    }
    gestured = false;
    if (ours && ctx && ctx.state !== 'closed') wanted = true; // asked for at a gesture
    if (ctx && ctx.state !== 'running' && ctx.state !== 'closed' && typeof ctx.resume === 'function') {
      resumeSeq++; // the latest: an earlier one's refusal is not said
      try {
        const p = ctx.resume();
        if (p && p.catch) p.catch(() => {});
      } catch (e) {
        // not allowed yet: the next gesture tries again
      }
    }
  }

  function syncVolume() {
    const st = g.pico8_state;
    const v = st && st.sound_volume != null ? Number(st.sound_volume) : 256;
    if (v === volume || !gain) return;
    const level = Math.max(0, Math.min(1, (v || 0) / 256));
    // a ramp (10 ms time constant), not a step: no click; the first set at once
    if (volume >= 0 && typeof gain.gain.setTargetAtTime === 'function') gain.gain.setTargetAtTime(level, ctx.currentTime, 0.01);
    else gain.gain.value = level;
    volume = v;
  }

  // --- the queue ---
  function played() {
    let p = floor;
    if (rep) p = Math.max(p, base + rep.played + Math.max(0, ctx.currentTime - rep.time) * RATE);
    return Math.min(p, sent);
  }

  // Whether the output runs: the context running, the worklet reporting, the
  // audio clock moving.
  function outputRuns(t) {
    if (!ctx || !node || ctx.state !== 'running') return false;
    const ct = ctx.currentTime;
    if (ct !== ctxSeen) {
      ctxSeen = ct;
      ctxSeenAt = t;
    } else if (t - ctxSeenAt > stallMs()) {
      return false; // the audio clock stopped
    }
    if (rep) return ct - rep.time < stallMs() / 1000;
    return ct - nodeTime < Math.max(MIN_GRACE_S, 3 * burst);
  }

  // The burst: how far the context's clock moves from one animation frame to
  // the next (the output renders its buffer at once, the clock jumps by it).
  // Frames later than BURST_FRAME_MS (a stall, a hidden page) are not
  // measured: the clock moved because the page didn't. The largest jump is
  // kept, decaying slowly; never below the context's baseLatency.
  function measureBurst() {
    const now = g.performance.now();
    if (now === frameNow) return; // another step of the same frame
    const ct = ctx && ctx.state === 'running' ? ctx.currentTime : -1;
    if (ct >= 0 && frameCt >= 0 && frameNow != null && now - frameNow <= BURST_FRAME_MS) {
      const base = Math.max(0, Number(ctx.baseLatency) || 0);
      burst = Math.min(MAX_BURST_S, Math.max(ct - frameCt, burst * BURST_DECAY, base));
    }
    frameNow = now;
    frameCt = ct;
  }

  // After a trap the module is not to be called (runtime.js: rt.crashed):
  // no side08_audio_fill; the worklet plays what it has, then silence.
  const crashed = () => !!(g.side08Runtime && g.side08Runtime.crashed);
  function idle() {
    if (node && !idled) node.port.postMessage({ idle: true });
    idled = true;
  }

  function pull(n, post) {
    const m = g.side08Runtime && g.side08Runtime.module;
    if (!m || n <= 0 || crashed()) return;
    const max = m._side08_audio_max();
    while (n > 0) {
      const k = Math.min(n, max);
      const ptr = m._side08_audio_fill(k);
      if (post) {
        // copied out of the heap at once (api.h): valid until the next call
        const a = new Int16Array(m.HEAPU8.buffer, ptr, k).slice();
        node.port.postMessage(a, [a.buffer]);
        idled = false;
        sent += k;
      } else {
        discarded += k;
      }
      pulled += k;
      n -= k;
    }
  }

  function heardDry(r, prev) {
    const now = g.performance.now();
    const w = r.dryInfo || {};
    // the last post at or before the dry block, not the last one made
    let post = null;
    if (w.time != null) for (const p of posts) if (p.ct <= w.time) post = p;
    dryEvents.push({
      at: now,
      audioTime: w.time,
      mode: live ? 'output' : 'time',
      targetMs: targetS() * 1000,
      burstMs: burst * 1000,
      reportQueuedMs: prev ? (prev.queued * 1000) / RATE : null,
      lastPostAgoMs: post ? (w.time - post.ct) * 1000 : null,
      lastPostQueueMs: post ? post.queueMs : null,
      maxFrameGapMs: null,
      worklet: w,
    });
    if (dryEvents.length > DRY_EVENTS) dryEvents.shift();
  }

  // An event's frame gap from the frames known: null when none is.
  function fillGap(ev) {
    let max = null;
    for (const [at, gap] of gaps) if (at >= ev.at - 1000 && at <= ev.at + 200) max = Math.max(max ?? 0, gap);
    ev.maxFrameGapMs = max;
    ev.gapFilled = true;
  }

  // Once a frame (the watcher): the frame gaps, and the events' gap filled in.
  function watchFrames(now) {
    if (lastWatch != null) gaps.push([now, now - lastWatch]);
    lastWatch = now;
    for (const ev of dryEvents) if (!ev.gapFilled && now - ev.at >= 200) fillGap(ev);
    while (gaps.length && now - gaps[0][0] > 3000) gaps.shift();
  }

  function afterStep(rt, result, info) {
    markBegun(); // audio.js loaded after begin(): the steps say so
    // suspended within this step (a hook before this one, Module.print, a
    // 'cart' load): nothing pulled, the worklet stays idle
    if (isSuspended()) return;
    startWatch(); // a no-op but when a suspend copied at load was let go
    if (ours && ctx && ctx.state === 'running') ran = true;
    // a hook before this one trapped: the step's sound is not pulled
    if (crashed()) {
      idle();
      return;
    }
    adopt();
    syncVolume();
    const t = info && typeof info.time === 'number' ? info.time : g.performance.now();
    const dropped = (info && info.dropped) || 0;
    const elapsed = lastTime == null ? STEP_MS : Math.max(0, t - lastTime - dropped);
    lastTime = t;

    measureBurst();
    const runs = outputRuns(t);
    if (runs !== live) {
      live = runs;
      carry = 0;
      // to time: what the worklet holds would play late, after the music
      // the time pulls move on; dropped
      if (!runs) flush();
    }
    if (live) {
      // In a catch-up frame (several steps), each step but the last aims at
      // the queue as it will be at its own time (info.time), so the pulls are
      // spread over the steps; the last aims at the full TARGET.
      const lag = Math.max(0, g.performance.now() - t - STEP_MS);
      const est = played();
      const want = Math.floor(est + targetS() * RATE - (lag * RATE) / 1000 - sent);
      pull(Math.min(want, MAX_PULL), true);
      if (want > 0) {
        posts.push({ ct: ctx.currentTime, queueMs: ((sent - est) * 1000) / RATE });
        if (posts.length > POSTS) posts.shift();
      }
    } else {
      carry += (elapsed * RATE) / 1000;
      const n = Math.floor(carry);
      carry -= n;
      pull(Math.min(n, MAX_PULL), false);
    }
  }

  function flush() {
    if (node) node.port.postMessage({ flush: true });
    floor = sent;
  }

  function stats() {
    return {
      mode: live ? 'output' : 'time',
      context: ctx ? ctx.state : 'none',
      sampleRate: ctx ? ctx.sampleRate : 0,
      worklet,
      dry: rep ? rep.dry : 0,
      dryIdle: rep ? rep.dryIdle : 0,
      queuedMs: rep ? (rep.queued * 1000) / RATE : 0,
      targetMs: targetS() * 1000,
      burstMs: burst * 1000,
      pulled,
      sent,
      discarded,
      overflow: rep ? rep.overflow : 0,
      error,
      dryEvents: dryEvents.map(({ gapFilled, ...e }) => ({ ...e, worklet: { ...e.worklet } })),
    };
  }

  const side08Audio = (g.side08Audio = { stats, context: null, flush });

  hooks.afterStep.push(afterStep);
  hooks.load.push(() => {
    flush();
    // a new start: the time since the last step (a crash, a long wait) is not owed
    lastTime = null;
    carry = 0;
  });
  // Hidden, for any reason: 'visibilitychange', 'pagehide', 'offscreen' (no
  // animation frames for a framed player out of view).
  hooks.hidden.push(() => {
    idle();
    // no frames while hidden: not a stall; the events waiting get the
    // frames known now
    for (const ev of dryEvents) if (!ev.gapFilled) fillGap(ev);
    lastWatch = null;
  });
  hooks.sound.push(() => syncVolume());

  if (typeof g.addEventListener === 'function') {
    for (const type of ['pointerdown', 'mousedown', 'touchstart', 'touchend', 'keydown', 'click']) {
      g.addEventListener(type, gesture, { capture: true, passive: true });
    }
  }
  if (!heldNow()) adopt();

  // A trap stops the steps, so no afterStep says it: watched once a frame,
  // from the start (held: from begin()), not while suspended.
  // One loop at a time: each has its number; a frame of an older one (asked
  // for before a stop, where cancelAnimationFrame is missing) ends it.
  let watching = false;
  let watchId = 0;
  let watchGen = 0;
  const watchLoop = (gen) => {
    const watch = () => {
      if (gen !== watchGen) return;
      if (heldNow()) {
        stopWatch(); // held set after we loaded: from begin() on
        return;
      }
      watchId = g.requestAnimationFrame(watch); // first: nothing below can stop it
      if (crashed()) idle();
      watchFrames(g.performance.now());
    };
    return watch;
  };
  function startWatch() {
    if (watching || heldNow() || isSuspended() || typeof g.requestAnimationFrame !== 'function') return;
    watching = true;
    watchId = g.requestAnimationFrame(watchLoop(++watchGen));
  }
  function stopWatch() {
    if (!watching) return;
    watching = false;
    watchGen++;
    if (watchId && typeof g.cancelAnimationFrame === 'function') g.cancelAnimationFrame(watchId);
    watchId = 0;
  }

  // Begun (held: the module seen made, or the load or beforeFirstStep hook).
  // Once; not before anything is begun, not while still held.
  function markBegun() {
    if (begun) return;
    const r = g.side08Runtime;
    if (g.Module && g.Module.side08Start === 'held' && !(r && r.module)) return; // the module not made (yet, or ever)
    begun = true;
    adopt();
    startWatch();
    if (gestured && !isSuspended()) gesture();
  }
  // (held may be set after us: listened for whatever it says now; once the
  // first step began, runtime.js warns of a late beforeFirstStep hook: not then)
  if (hooks.beforeFirstStep.push === Array.prototype.push) hooks.beforeFirstStep.push(() => markBegun());
  hooks.load.push(() => markBegun());

  // Held: begin() was called, maybe within a gesture: the context now, inside
  // that call; the rest (the watch, the pulls) once the module is made.
  hooks.begin.push((rt) => {
    // suspended (the suspend hook comes just after this one): a remembered
    // gesture waits for resume
    if (begun || isSuspended() || (g.pico8_state && g.pico8_state.side08_suspended)) return;
    const had = ctx;
    unlock(true);
    const c = ctx;
    if (!c || c === had || !ours || !rt || !rt.ready || typeof rt.ready.then !== 'function') return;
    // made here: closed (its worklet with it) when the module can't be made,
    // since nothing will ever play on it
    rt.ready.then(
      () => {},
      () => {
        if (ctx !== c) return; // let go already
        drop();
        if (g.pico8_audio_context === c) g.pico8_audio_context = null;
        try {
          const p = c.close();
          if (p && p.catch) p.catch(() => {});
        } catch (e) {
          // already closed
        }
      },
    );
  });

  hooks.suspend.push(() => {
    hookSeen = true;
    const was = suspended;
    suspended = true; // no context made, no frame asked for (the module may not be made yet: not begun)
    if (was) return;
    stopWatch();
    // no frames while suspended: not a stall
    for (const ev of dryEvents) if (!ev.gapFilled) fillGap(ev);
    lastWatch = null;
    flush(); // what it holds is not played after resume: it starts fresh
    idle();
    live = false;
    carry = 0;
    if (!ours) return; // the page's context: the page's, left as it is
    if (ctx && ctx.state === 'running') wanted = ran = true;
    if (ctx && ctx.state !== 'closed' && typeof ctx.suspend === 'function') {
      try {
        const p = ctx.suspend();
        if (p && p.catch) p.catch(() => {});
      } catch (e) {
        // already closing: let go at the next gesture
      }
    }
  });

  hooks.resume.push(() => {
    hookSeen = true;
    if (!suspended) return;
    suspended = false;
    ctxSeen = -1; // the audio clock stood still while suspended: not a stall
    frameCt = -1;
    markBegun(); // when the module is made by now
    const c = ctx;
    // Always resumed when wanted: its state may still be the one before a
    // suspend() or resume() not yet resolved.
    if (c && ours && wanted && c.state !== 'closed' && typeof c.resume === 'function') {
      const seq = ++resumeSeq;
      let told = false;
      // said for the latest resume() only, of a context that ran
      const refused = (why) => {
        if (told || seq !== resumeSeq || !ran || ctx !== c || suspended || c.state === 'running') return;
        told = true;
        say('side08 audio: the sound could not resume (' + why + '); it comes back at the next gesture');
      };
      let p = null;
      try {
        p = c.resume();
      } catch (e) {
        refused(String(e && e.message ? e.message : e));
      }
      if (p && p.then) {
        p.then(
          () => {},
          (e) => refused(String(e && e.message ? e.message : e)),
        );
        // A resume() that neither runs nor fails (waiting for a gesture).
        if (typeof g.setTimeout === 'function') g.setTimeout(() => refused('not running a second later'), 1000);
      }
    }
    // A gesture made while suspended: acted on now, as if made now (its
    // resume() is then the latest, when the context reads not running).
    if (gestured) gesture();
    startWatch();
  });
  startWatch();

  if (g.parent && g.parent !== g && typeof g.setInterval === 'function') {
    g.setInterval(() => {
      try {
        g.parent.postMessage({ side08Audio: stats() }, '*');
      } catch (e) {
        // the parent is gone
      }
    }, 1000);
  }
})();
