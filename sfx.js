// ---------------------------------------------------------------------------
// Sound effects, synthesized at runtime with the Web Audio API.
// No audio files, so nothing to license, download or preload.
//
// Usage from game code:
//   SFX.play('dash')                         play a sound now
//   SFX.play('impact', { strength: 0.6 })    most sounds take options
//   SFX.playAt('windup', x, y, hero)         quieter and panned by distance
//                                            from a listener ({x, y})
//   SFX.names                                every sound you can play
//
// Game events played automatically (window 'pdodge:*' events from game.js):
//   dash -> dash, hit -> hit, death -> death, respawn -> spawn,
//   beacon -> goal, region (first visit) -> discover, pause / resume,
//   boost -> boost, bounce -> bounce, grapple -> grapple, fling -> fling,
//   orb -> pickup (chained orbs climb the scale).
//
// Output: if window.GameAudio (the music module) exists, sounds share its
// AudioContext and go through GameAudio.sfxBus, which applies the SFX
// volume. Otherwise this file makes its own context.
//
// Volume (own context only): read from window.GameSettings.sfx (0 to 1) when the settings
// module exists, and follows GameSettings.onChange. Without it, the volume
// is 0.8. SFX.setVolume(v) overrides it for this page load (debugging).
// The slider value is squared before it reaches the speakers, so the
// middle of a slider sounds like the middle of the range.
//
// Autoplay: browsers start audio only after a user gesture. The audio
// context is created on the first keydown / pointerdown, and sounds asked
// for before that are dropped, never queued up.
//
// Adding a sound: write a function (bus, t, opts) below and add it to
// SOUNDS. `bus.out(...)` gives you a gain node wired to the speakers and
// the shared reverb; schedule everything relative to `t`.
// ---------------------------------------------------------------------------

const SFX = (() => {
  const DEFAULT_VOLUME = 0.8;
  let ctx = null;            // the live AudioContext, created on first gesture
  let bus = null;            // { ac, master, out(...), noise }
  let gestured = false;
  let override = null;       // SFX.setVolume value, if any
  const lastPlayed = {};

  const clamp01 = (v) => Math.max(0, Math.min(1, v));

  function settingsVolume() {
    if (override !== null) return override;
    const gs = window.GameSettings;
    const v = gs && typeof gs.sfx === 'number' ? gs.sfx : DEFAULT_VOLUME;
    return clamp01(v);
  }

  // --- the mixing graph ----------------------------------------------------
  //   sound voices -> dry ------------------------\
  //               \-> reverb send -> convolver ----> master -> limiter -> out
  function makeBus(ac, destination) {
    const master = ac.createGain();
    const limiter = ac.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.15;
    master.connect(limiter);
    limiter.connect(destination);

    const dry = ac.createGain();
    dry.connect(master);

    // short, dark synthetic room: decaying stereo noise as the impulse
    const verb = ac.createConvolver();
    const len = Math.floor(ac.sampleRate * 1.1);
    const ir = ac.createBuffer(2, len, ac.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        lp += (Math.random() * 2 - 1 - lp) * 0.35;        // soften the highs
        d[i] = lp * Math.pow(1 - i / len, 3);
      }
    }
    verb.buffer = ir;
    const verbIn = ac.createGain();
    verbIn.connect(verb);
    verb.connect(master);

    // one second of white noise, shared by every noisy sound
    const noise = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const nd = noise.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

    // A voice output: gain -> optional pan -> dry + reverb send.
    function out({ gain = 1, pan = 0, wet = 0.15 } = {}) {
      const g = ac.createGain();
      g.gain.value = gain;
      let node = g;
      if (pan && ac.createStereoPanner) {
        const p = ac.createStereoPanner();
        p.pan.value = Math.max(-1, Math.min(1, pan));
        g.connect(p);
        node = p;
      }
      node.connect(dry);
      if (wet > 0) {
        const s = ac.createGain();
        s.gain.value = wet;
        node.connect(s);
        s.connect(verbIn);
      }
      return g;
    }

    return { ac, master, out, noise };
  }

  // --- building blocks -----------------------------------------------------

  // Attack to `peak`, then an exponential-ish fall to silence by t + a + d.
  function env(param, t, a, peak, d) {
    param.setValueAtTime(0.0001, t);
    param.linearRampToValueAtTime(peak, t + a);
    param.exponentialRampToValueAtTime(0.0001, t + a + d);
  }

  // Oscillator with its own envelope. `f` is a number or [from, to] for an
  // exponential glide over `glide` seconds (default: whole sound).
  function tone(b, dest, t, { type = 'sine', f = 440, a = 0.005, d = 0.2, peak = 0.5, glide, detune = 0 }) {
    const o = b.ac.createOscillator();
    const g = b.ac.createGain();
    o.type = type;
    o.detune.value = detune;
    if (Array.isArray(f)) {
      o.frequency.setValueAtTime(f[0], t);
      o.frequency.exponentialRampToValueAtTime(f[1], t + (glide || a + d));
    } else {
      o.frequency.setValueAtTime(f, t);
    }
    env(g.gain, t, a, peak, d);
    o.connect(g);
    g.connect(dest);
    o.start(t);
    o.stop(t + a + d + 0.05);
    return o;
  }

  // Filtered noise burst. `freq` is a number or an array of [time, value]
  // points (times relative to t) for the filter cutoff / center.
  function hiss(b, dest, t, { filter = 'lowpass', freq = 2000, q = 0.8, a = 0.005, d = 0.2, peak = 0.5 }) {
    const src = b.ac.createBufferSource();
    src.buffer = b.noise;
    src.loop = true;
    const fl = b.ac.createBiquadFilter();
    fl.type = filter;
    fl.Q.value = q;
    if (Array.isArray(freq)) {
      fl.frequency.setValueAtTime(freq[0][1], t);
      for (const [dt, v] of freq.slice(1)) fl.frequency.exponentialRampToValueAtTime(v, t + dt);
    } else {
      fl.frequency.value = freq;
    }
    const g = b.ac.createGain();
    env(g.gain, t, a, peak, d);
    src.connect(fl);
    fl.connect(g);
    g.connect(dest);
    src.start(t, Math.random() * 0.5);
    src.stop(t + a + d + 0.05);
  }

  const semis = (base, n) => base * Math.pow(2, n / 12);
  const jitter = (amount) => 1 + (Math.random() * 2 - 1) * amount;

  // --- the sounds ----------------------------------------------------------
  // Each is (bus, t, opts). Common opts: gain (0..1+), pan (-1..1).

  const SOUNDS = {
    // Hero dash: an airy whoosh with a quick downward chirp underneath.
    dash(b, t, o) {
      const k = jitter(0.05) * (o.pitch || 1);
      const dst = b.out({ gain: o.gain ?? 1, pan: o.pan, wet: 0.12 });
      hiss(b, dst, t, { filter: 'bandpass', q: 1.1, a: 0.012, d: 0.22, peak: 0.8,
        freq: [[0, 700 * k], [0.06, 3400 * k], [0.24, 900 * k]] });
      tone(b, dst, t, { type: 'sine', f: [560 * k, 170 * k], a: 0.004, d: 0.12, peak: 0.32 });
    },

    // Dash cooldown finished: a tiny, quiet glint.
    ready(b, t, o) {
      const dst = b.out({ gain: (o.gain ?? 1) * 0.5, pan: o.pan, wet: 0.25 });
      tone(b, dst, t, { f: 1760, a: 0.002, d: 0.07, peak: 0.22 });
      tone(b, dst, t + 0.01, { f: 2637, a: 0.002, d: 0.05, peak: 0.1 });
    },

    // Hero destroyed: crunchy noise burst, falling growl and a sub thump.
    death(b, t, o) {
      const k = jitter(0.06) * (o.pitch || 1);
      const dst = b.out({ gain: o.gain ?? 1, pan: o.pan, wet: 0.25 });
      hiss(b, dst, t, { filter: 'lowpass', q: 1.5, a: 0.003, d: 0.5, peak: 0.7,
        freq: [[0, 5000 * k], [0.5, 180]] });
      const growl = b.ac.createBiquadFilter();
      growl.type = 'lowpass';
      growl.frequency.value = 1600;
      growl.connect(dst);
      tone(b, growl, t, { type: 'sawtooth', f: [320 * k, 36], a: 0.003, d: 0.45, peak: 0.32 });
      tone(b, growl, t, { type: 'square', f: [330 * k, 38], a: 0.003, d: 0.4, peak: 0.12, detune: 25 });
      tone(b, dst, t, { type: 'sine', f: [95, 30], a: 0.002, d: 0.35, peak: 0.6 });
    },

    // Taking damage without dying (for a future health system): a short
    // bright crack, lighter than death.
    hit(b, t, o) {
      const k = jitter(0.05) * (o.pitch || 1);
      const dst = b.out({ gain: o.gain ?? 1, pan: o.pan, wet: 0.18 });
      hiss(b, dst, t, { filter: 'highpass', freq: 1200, a: 0.002, d: 0.08, peak: 0.45 });
      tone(b, dst, t, { type: 'triangle', f: [900 * k, 260 * k], a: 0.002, d: 0.14, peak: 0.35 });
      tone(b, dst, t, { type: 'sine', f: [160, 70], a: 0.002, d: 0.12, peak: 0.4 });
    },

    // Hitting a wall or any solid thing. opts.strength 0..1 scales body and
    // brightness, so a full-speed dash into a wall sounds heavier than a nudge.
    impact(b, t, o) {
      const s = clamp01(o.strength ?? 1);
      const dst = b.out({ gain: (o.gain ?? 1) * (0.35 + s * 0.65), pan: o.pan, wet: 0.1 });
      tone(b, dst, t, { type: 'sine', f: [150 * jitter(0.08), 55], a: 0.002, d: 0.09 + s * 0.06, peak: 0.6 });
      hiss(b, dst, t, { filter: 'lowpass', freq: 500 + s * 1500, a: 0.001, d: 0.05, peak: 0.3 });
    },

    // Bouncing off something springy (pads, bumpers): a rubbery boing.
    bounce(b, t, o) {
      const k = jitter(0.04) * (o.pitch || 1);
      const dst = b.out({ gain: o.gain ?? 1, pan: o.pan, wet: 0.2 });
      const o1 = tone(b, dst, t, { type: 'triangle', f: [180 * k, 520 * k], glide: 0.09, a: 0.004, d: 0.22, peak: 0.4 });
      // a little wobble on the way up
      const lfo = b.ac.createOscillator();
      const lg = b.ac.createGain();
      lfo.frequency.value = 22;
      lg.gain.value = 30;
      lfo.connect(lg);
      lg.connect(o1.frequency);
      lfo.start(t);
      lfo.stop(t + 0.3);
    },

    // Boost / speed pad / launch: a rising sweep with a swell of air.
    boost(b, t, o) {
      const k = o.pitch || 1;
      const dst = b.out({ gain: o.gain ?? 1, pan: o.pan, wet: 0.22 });
      hiss(b, dst, t, { filter: 'bandpass', q: 2, a: 0.08, d: 0.3, peak: 0.35,
        freq: [[0, 500 * k], [0.35, 5000 * k]] });
      tone(b, dst, t, { type: 'sawtooth', f: [220 * k, 880 * k], glide: 0.3, a: 0.04, d: 0.3, peak: 0.08 });
      tone(b, dst, t, { type: 'sine', f: [220 * k, 880 * k], glide: 0.3, a: 0.04, d: 0.3, peak: 0.2 });
    },

    // Grapple rope catches a post: a taut, springy thwip.
    grapple(b, t, o) {
      const k = jitter(0.04) * (o.pitch || 1);
      const dst = b.out({ gain: o.gain ?? 1, pan: o.pan, wet: 0.15 });
      hiss(b, dst, t, { filter: 'bandpass', q: 3, a: 0.003, d: 0.07, peak: 0.35,
        freq: [[0, 1500 * k], [0.07, 5000 * k]] });
      tone(b, dst, t + 0.02, { type: 'triangle', f: [420 * k, 640 * k], glide: 0.03, a: 0.002, d: 0.16, peak: 0.28 });
      tone(b, dst, t + 0.02, { type: 'sine', f: 1280 * k, a: 0.001, d: 0.06, peak: 0.08 });
    },

    // Letting go of the rope: a whoosh that grows with exit speed.
    // opts.strength 0..1.
    fling(b, t, o) {
      const s = clamp01(o.strength ?? 0.7);
      const dst = b.out({ gain: (o.gain ?? 1) * (0.45 + s * 0.55), pan: o.pan, wet: 0.2 });
      hiss(b, dst, t, { filter: 'bandpass', q: 1.4, a: 0.03, d: 0.3 + s * 0.15, peak: 0.6,
        freq: [[0, 500], [0.12, 2200 + s * 2400], [0.45, 700]] });
      tone(b, dst, t, { type: 'sine', f: [300, 520 + s * 300], glide: 0.12, a: 0.01, d: 0.22, peak: 0.14 });
    },

    // Collecting something: two quick rising notes. opts.step (0, 1, 2...)
    // raises the pitch, so chained pickups climb a scale.
    pickup(b, t, o) {
      const scale = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];
      const n = scale[Math.min(o.step || 0, scale.length - 1)];
      const base = semis(784, n);                          // G5 upward
      const dst = b.out({ gain: o.gain ?? 1, pan: o.pan, wet: 0.3 });
      tone(b, dst, t, { type: 'square', f: base, a: 0.002, d: 0.07, peak: 0.1 });
      tone(b, dst, t, { type: 'sine', f: base, a: 0.002, d: 0.08, peak: 0.25 });
      tone(b, dst, t + 0.06, { type: 'square', f: base * 1.5, a: 0.002, d: 0.16, peak: 0.09 });
      tone(b, dst, t + 0.06, { type: 'sine', f: base * 1.5, a: 0.002, d: 0.2, peak: 0.25 });
    },

    // Firing a weapon / projectile: a short zap.
    shoot(b, t, o) {
      const k = jitter(0.06) * (o.pitch || 1);
      const dst = b.out({ gain: (o.gain ?? 1) * 0.8, pan: o.pan, wet: 0.12 });
      tone(b, dst, t, { type: 'square', f: [1400 * k, 300 * k], a: 0.001, d: 0.09, peak: 0.16 });
      hiss(b, dst, t, { filter: 'highpass', freq: 3000, a: 0.001, d: 0.04, peak: 0.2 });
    },

    // An enemy destroyed: a crisp pop with a little sparkle.
    kill(b, t, o) {
      const k = jitter(0.08) * (o.pitch || 1);
      const dst = b.out({ gain: o.gain ?? 1, pan: o.pan, wet: 0.25 });
      hiss(b, dst, t, { filter: 'bandpass', q: 1.2, a: 0.001, d: 0.12, peak: 0.5,
        freq: [[0, 3000 * k], [0.12, 600 * k]] });
      tone(b, dst, t, { type: 'triangle', f: [620 * k, 1240 * k], glide: 0.05, a: 0.001, d: 0.12, peak: 0.3 });
    },

    // Reaching a goal (lighting a beacon): a bright rising arpeggio.
    // opts.root shifts it by semitones, e.g. one key per region.
    goal(b, t, o) {
      const root = semis(523.25, o.root || 0);             // C5
      const dst = b.out({ gain: o.gain ?? 1, pan: o.pan, wet: 0.35 });
      [0, 4, 7, 12].forEach((n, i) => {
        const at = t + i * 0.06;
        tone(b, dst, at, { type: 'triangle', f: semis(root, n), a: 0.004, d: 0.45 - i * 0.05, peak: 0.28 });
        tone(b, dst, at, { type: 'sine', f: semis(root, n + 12), a: 0.004, d: 0.3, peak: 0.08 });
      });
      hiss(b, dst, t, { filter: 'highpass', freq: 7000, a: 0.05, d: 0.4, peak: 0.08 });
    },

    // Something special on top of `goal` (records, rare finds): a sparkle.
    best(b, t, o) {
      const root = semis(523.25, o.root || 0);
      const dst = b.out({ gain: o.gain ?? 1, pan: o.pan, wet: 0.45 });
      [19, 24, 28, 31].forEach((n, i) => {
        tone(b, dst, t + 0.26 + i * 0.05, { f: semis(root, n), a: 0.002, d: 0.35, peak: 0.12 });
      });
    },

    // Entering a region for the first time: a slow, wide open chord.
    discover(b, t, o) {
      const root = semis(261.63, o.root || 0);             // C4
      const dst = b.out({ gain: (o.gain ?? 1) * 0.8, pan: o.pan, wet: 0.55 });
      [0, 7, 12, 16, 19].forEach((n, i) => {
        tone(b, dst, t + i * 0.04, { type: 'triangle', f: semis(root, n), a: 0.25, d: 1.3, peak: 0.12 });
      });
      hiss(b, dst, t, { filter: 'bandpass', q: 0.7, a: 0.4, d: 0.9, peak: 0.05,
        freq: [[0, 800], [1.2, 4000]] });
    },

    // Hero (re)appears: a soft upward swell.
    spawn(b, t, o) {
      const dst = b.out({ gain: (o.gain ?? 1) * 0.7, pan: o.pan, wet: 0.3 });
      tone(b, dst, t, { f: [140, 280], a: 0.16, d: 0.18, peak: 0.28 });
      tone(b, dst, t + 0.18, { f: 1046.5, a: 0.003, d: 0.12, peak: 0.08 });
    },

    // An enemy telegraphing an attack (the Striker's wind-up): a rising,
    // tightening buzz that lasts opts.dur seconds (default 0.7).
    windup(b, t, o) {
      const dur = o.dur || 0.7;
      const dst = b.out({ gain: o.gain ?? 1, pan: o.pan, wet: 0.15 });
      const fl = b.ac.createBiquadFilter();
      fl.type = 'lowpass';
      fl.Q.value = 6;
      fl.frequency.setValueAtTime(300, t);
      fl.frequency.exponentialRampToValueAtTime(2600, t + dur);
      fl.connect(dst);
      const o1 = b.ac.createOscillator();
      const g = b.ac.createGain();
      o1.type = 'sawtooth';
      o1.frequency.setValueAtTime(80, t);
      o1.frequency.exponentialRampToValueAtTime(320, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.13, t + dur * 0.85);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.04);
      o1.connect(g);
      g.connect(fl);
      o1.start(t);
      o1.stop(t + dur + 0.1);
    },

    // Menu open / close (wired to the pause menu's events).
    pause(b, t, o) {
      const dst = b.out({ gain: (o.gain ?? 1) * 0.6, wet: 0.2 });
      tone(b, dst, t, { type: 'triangle', f: 660, a: 0.003, d: 0.08, peak: 0.25 });
      tone(b, dst, t + 0.06, { type: 'triangle', f: 440, a: 0.003, d: 0.12, peak: 0.25 });
    },
    resume(b, t, o) {
      const dst = b.out({ gain: (o.gain ?? 1) * 0.6, wet: 0.2 });
      tone(b, dst, t, { type: 'triangle', f: 440, a: 0.003, d: 0.08, peak: 0.25 });
      tone(b, dst, t + 0.06, { type: 'triangle', f: 660, a: 0.003, d: 0.12, peak: 0.25 });
    },

    // Menu navigation: a short tick.
    click(b, t, o) {
      const dst = b.out({ gain: (o.gain ?? 1) * 0.5, wet: 0.05 });
      tone(b, dst, t, { type: 'square', f: 1200, a: 0.001, d: 0.03, peak: 0.3 });
    },
  };

  // Minimum seconds between two plays of the same sound, so a pile of
  // simultaneous events (twenty Strikers winding up) does not clip or blare.
  const MIN_GAP = { bounce: 0.06, boost: 0.08, grapple: 0.08, fling: 0.08, impact: 0.08, windup: 0.09, ready: 0.1, click: 0.03, kill: 0.03, pickup: 0.03, shoot: 0.04 };

  // --- context lifecycle ---------------------------------------------------

  // When the music module (audio.js, window.GameAudio) is present it owns
  // the one AudioContext and an sfxBus gain that already follows the SFX
  // volume setting, so we plug into that. Otherwise we run our own context.
  function shared() { return window.GameAudio; }

  function adoptShared() {
    const ga = shared();
    if (!ga || !ga.ctx || ctx === ga.ctx) return;
    ctx = ga.ctx;
    bus = makeBus(ctx, ga.sfxBus || ctx.destination);
    applyVolume();
  }

  function applyVolume() {
    if (!bus) return;
    const ga = shared();
    // the shared sfxBus applies the volume itself; do not apply it twice
    const v = ga && ga.ctx === ctx && ga.sfxBus ? 1 : settingsVolume() ** 2;
    bus.master.gain.setTargetAtTime(v, ctx.currentTime, 0.02);
  }

  function unlock() {
    gestured = true;
    if (shared()) { adoptShared(); return; }           // audio.js unlocks the context
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
      bus = makeBus(ctx, ctx.destination);
      bus.master.gain.value = settingsVolume() ** 2;
    }
    if (ctx.state === 'suspended') ctx.resume();
  }
  // Capture phase, so the context exists before the game's own key handler
  // can ask for a sound in response to the same press.
  for (const type of ['keydown', 'pointerdown']) {
    window.addEventListener(type, unlock, { capture: true, passive: true });
  }

  // Follow the settings module (from the pause menu) whenever it exists.
  function hookSettings() {
    const gs = window.GameSettings;
    if (gs && typeof gs.onChange === 'function' && !hookSettings.done) {
      hookSettings.done = true;
      gs.onChange(applyVolume);
    }
  }
  hookSettings();
  window.addEventListener('load', () => {
    hookSettings();
    const ga = shared();
    if (ga && typeof ga.onUnlock === 'function') ga.onUnlock(adoptShared);
  });

  // --- game events ---------------------------------------------------------
  // The game announces what happens as window events ('pdodge:<type>',
  // details in e.detail), so sound stays out of the game code. Anything
  // without an event (wall impacts, enemy telegraphs) calls SFX.play directly.
  const regionRoot = (id) => {
    let h = 0;
    for (const ch of String(id || '')) h = (h * 31 + ch.charCodeAt(0)) | 0;
    return [0, 2, 4, 7, 9][Math.abs(h) % 5];             // one key per region
  };
  const on = (type, fn) => window.addEventListener('pdodge:' + type, (e) => fn(e.detail || {}));
  // (through api.play, so anything that wraps SFX.play sees these too)
  on('dash', () => api.play('dash'));
  on('hit', (d) => api.play('hit', { pitch: 1 + Math.max(0, 3 - (d.hp ?? 2)) * 0.1 }));  // tenser as hp drops
  on('death', () => api.play('death'));
  on('respawn', () => api.play('spawn'));
  on('beacon', (d) => api.play('goal', { root: regionRoot(d.region) }));
  on('region', (d) => { if (d.first) api.play('discover', { root: regionRoot(d.id) }); });
  // movement interactions
  on('boost', () => api.play('boost'));
  on('bounce', (d) => {
    const k = clamp01(d.strength ?? 1);
    if (k < 0.08) return;                                // grazing a springy slab
    api.play('bounce', { gain: 0.45 + k * 0.55, pitch: 0.9 + k * 0.2 });
  });
  on('grapple', () => api.play('grapple'));
  on('fling', (d) => api.play('fling', { strength: clamp01((d.speed || 0) / 1600) }));
  // dash orbs: chained grabs climb the pickup scale, resetting after a pause
  let orbStep = 0, orbAt = -Infinity;
  on('orb', () => {
    const now = performance.now();
    orbStep = now - orbAt < 2500 ? orbStep + 1 : 0;
    orbAt = now;
    api.play('pickup', { step: orbStep });
  });
  on('pause', () => api.play('pause'));
  on('resume', () => api.play('resume'));

  // --- public API ----------------------------------------------------------

  function play(name, opts = {}) {
    const fn = SOUNDS[name];
    if (!fn) { console.warn(`SFX: unknown sound "${name}"`); return; }
    if (!gestured) return;
    adoptShared();
    if (!ctx || ctx.state === 'closed') return;
    if (settingsVolume() <= 0) return;
    const now = ctx.currentTime;
    const gap = MIN_GAP[name] || 0;
    if (gap && lastPlayed[name] !== undefined && now - lastPlayed[name] < gap) return;
    lastPlayed[name] = now;
    try {
      fn(bus, now + 0.005, opts);
    } catch (err) {
      console.warn(`SFX: "${name}" failed`, err);
    }
  }

  // Positional play: fades with distance from the listener and pans left /
  // right by horizontal offset. `range` is the distance at which it is silent.
  function playAt(name, x, y, listener, opts = {}) {
    const range = opts.range || 900;
    const dx = x - listener.x, dy = y - listener.y;
    const near = 1 - Math.min(Math.hypot(dx, dy) / range, 1);
    const gain = near * near * (opts.gain ?? 1);
    if (gain < 0.02) return;
    play(name, { ...opts, gain, pan: Math.max(-1, Math.min(1, dx / 700)) * 0.8 });
  }

  // Render one sound to an AudioBuffer without touching the speakers.
  // Used by tests and handy for checking levels in the console.
  function render(name, opts = {}, seconds = 1.5) {
    const rate = 44100;
    const off = new OfflineAudioContext(2, Math.ceil(rate * seconds), rate);
    const b = makeBus(off, off.destination);
    b.master.gain.value = 1;
    SOUNDS[name](b, 0.01, opts);
    return off.startRendering();
  }

  const api = {
    play,
    playAt,
    render,
    unlock,
    names: Object.keys(SOUNDS),
    setVolume(v) { override = v === null ? null : clamp01(v); applyVolume(); },
    get volume() { return settingsVolume(); },
    get context() { return ctx; },
  };
  window.SFX = api;           // a top-level const is not a window property
  return api;
})();
