// ---------------------------------------------------------------------------
// Audio: one shared Web Audio graph, plus original background music that is
// synthesized in code (no audio files, nothing to license).
//
// Output chain
//   music players -> musicBus -> muffle (lowpass) -> duck -> musicVol -+
//                                                     sfxBus (sfxVol) -+-> limiter -> speakers
//
// Music is chosen by an AREA KEY, not by level number, so it keeps working if
// the game moves to an open world. Each area has its own song; changing area
// crossfades between them. Within a song, INTENSITY (0, 1, 2) adds layers.
//
// Public API (window.GameAudio):
//   ctx                 the AudioContext, or null until the first key/pointer press
//   sfxBus              GainNode for sound effects (follows the SFX volume), or null
//   onUnlock(fn)        run fn(GameAudio) once audio is running (immediately if it is)
//   setArea(key)        pick the song for an area ('ember', 'current', ...); crossfades
//   setIntensity(n)     0..2, more layers at higher values
//   setMuted(bool)      silence everything (music and SFX)
//   setPaused(bool)     duck and muffle the music (also driven by pdodge:pause/resume)
//   songs               the song table; add entries to give new areas their own music
//   renderPreview(key, intensity, seconds)  offline render to an AudioBuffer (testing)
//
// Volumes come from window.GameSettings (music, sfx: 0..1) when it exists, and
// fall back to music 0.6 / sfx 0.8 otherwise.
//
// Until something calls setArea / setIntensity, the module follows the current
// game on its own: area = game.zone.name, intensity = game.tier. It also reacts
// to game.state: muffled during an intro scene, a short dip on death.
// ---------------------------------------------------------------------------

const GameAudio = (() => {
  const LOOKAHEAD = 0.15;      // seconds of notes scheduled ahead of the clock
  const TICK_MS = 25;
  const XFADE = 1.6;           // seconds for a crossfade between area songs

  // --- music theory helpers -------------------------------------------------

  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

  // scale degree (any integer, may be negative) -> midi note
  function degree(song, d) {
    const n = song.scale.length;
    const oct = Math.floor(d / n);
    return song.root + oct * 12 + song.scale[((d % n) + n) % n];
  }

  // chord tones for the chord built on scale degree `d`: root, 3rd, 5th, then
  // the same an octave up, and so on
  function chordTone(song, d, i) {
    const oct = Math.floor(i / 3);
    return degree(song, d + (i % 3) * 2 + oct * 7);
  }

  // --- songs ----------------------------------------------------------------
  //
  // Every song is a 4 bar loop of 16th-note steps (64 steps).
  //   prog      scale degree of the chord in each bar
  //   bass      one char per step: R root, F fifth, O octave, '.' rest
  //   arp       one entry per step: index into the chord tones, -1 rest
  //   lead      [step 0..63, scale degree, length in steps]
  //   drums     one char per step: x hit, '.' rest (the pattern repeats each bar)
  //   minTier   intensity at which a part joins in
  //
  // All melodies here are original.

  const songs = {
    // Warm and hopeful. A natural minor, Am F C G.
    ember: {
      bpm: 92, root: 57, scale: [0, 2, 3, 5, 7, 8, 10], prog: [0, 5, 2, 6],
      pad:  { cutoff: 1100, level: 1 },
      bass: { pattern: 'R.......R...F...', wave: 'triangle', cutoff: 500, level: 1 },
      arp:  { pattern: [0, -1, 1, -1, 2, -1, 3, -1, 2, -1, 1, -1, 2, -1, 3, -1], inst: 'pluck', octave: 0, level: 0.8, minTier: 0 },
      lead: {
        inst: 'pluck', wave: 'square', octave: 1, level: 0.55, minTier: 1,
        notes: [[0, 4, 4], [4, 3, 2], [6, 2, 2], [8, 4, 6], [14, 5, 2],
                [16, 5, 4], [20, 4, 2], [22, 2, 2], [24, 0, 8],
                [32, 2, 4], [36, 4, 2], [38, 6, 2], [40, 7, 6], [46, 6, 2],
                [48, 6, 4], [52, 5, 2], [54, 4, 2], [56, 3, 4], [60, 1, 4]],
      },
      drums: {
        kick:  { pattern: 'x.......x.x.....', minTier: 1, level: 0.9 },
        hat:   { pattern: '..x...x...x...x.', minTier: 2, level: 0.6 },
      },
    },

    // Flowing water. D dorian, Dm G Dm C. Rippling 16th arp with echo.
    current: {
      bpm: 108, root: 50, scale: [0, 2, 3, 5, 7, 9, 10], prog: [0, 3, 0, 6],
      pad:  { cutoff: 1400, level: 0.8 },
      bass: { pattern: 'R..R..R.R..F..O.', wave: 'sawtooth', cutoff: 380, level: 0.9 },
      arp:  { pattern: [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 5, 3, 2, 1], inst: 'pluck', octave: 1, level: 0.5, delay: 0.45, minTier: 0 },
      lead: {
        inst: 'bell', octave: 1, level: 0.5, minTier: 1,
        notes: [[0, 7, 3], [3, 4, 3], [6, 2, 6],
                [16, 5, 3], [19, 3, 3], [22, 8, 6],
                [32, 7, 3], [35, 9, 3], [38, 11, 6],
                [48, 6, 3], [51, 8, 3], [54, 10, 4], [60, 9, 4]],
      },
      drums: {
        kick:  { pattern: 'x.....x...x.....', minTier: 1, level: 0.8 },
        hat:   { pattern: '..x...x...x...xx', minTier: 1, level: 0.5 },
        shaker:{ pattern: 'xxxxxxxxxxxxxxxx', minTier: 2, level: 0.25 },
      },
    },

    // Dreamy and slow. F lydian, F G F C. Bells and wide pads.
    bloom: {
      bpm: 80, root: 53, scale: [0, 2, 4, 6, 7, 9, 11], prog: [0, 1, 0, 4],
      pad:  { cutoff: 1800, level: 1.1, attack: 1.2 },
      bass: { pattern: 'R...............', wave: 'sine', cutoff: 300, level: 1 },
      arp:  { pattern: [0, -1, 2, -1, 3, -1, 4, -1, 5, -1, 4, -1, 3, -1, 2, -1], inst: 'bell', octave: 1, level: 0.35, delay: 0.35, minTier: 1 },
      lead: {
        inst: 'bell', octave: 1, level: 0.6, minTier: 0,
        notes: [[0, 4, 8], [8, 3, 4], [12, 2, 4],
                [16, 1, 8], [24, 5, 8],
                [32, 7, 6], [38, 6, 2], [40, 4, 8],
                [48, 4, 4], [52, 6, 4], [56, 8, 8]],
      },
      drums: {
        kick:  { pattern: 'x.......x.......', minTier: 2, level: 0.6 },
        hat:   { pattern: '....x.......x...', minTier: 2, level: 0.35 },
      },
    },

    // Tense, something is following you. E phrygian, Em F Em D. Pulsing bass.
    hunt: {
      bpm: 116, root: 52, scale: [0, 1, 3, 5, 7, 8, 10], prog: [0, 1, 0, 6],
      pad:  { cutoff: 700, level: 0.9 },
      bass: { pattern: 'R.R.R.R.R.R.F.R.', wave: 'sawtooth', cutoff: 420, len: 1, level: 1 },
      arp:  { pattern: [0, -1, -1, 0, -1, -1, 2, -1, 0, -1, -1, 0, -1, -1, 1, -1], inst: 'pluck', wave: 'square', octave: 1, level: 0.4, delay: 0.3, minTier: 1 },
      lead: {
        inst: 'pluck', wave: 'sawtooth', octave: 0, level: 0.45, minTier: 2,
        notes: [[0, 7, 2], [4, 8, 2], [8, 7, 2], [14, 4, 2],
                [16, 8, 6], [24, 7, 2], [28, 5, 4],
                [32, 7, 2], [36, 8, 2], [40, 10, 4], [46, 9, 2],
                [48, 8, 4], [52, 7, 4], [56, 6, 8]],
      },
      drums: {
        kick:  { pattern: 'x..x....x..x....', minTier: 1, level: 0.9 },
        hat:   { pattern: 'x.x.x.x.x.x.x.x.', minTier: 0, level: 0.35 },
        snare: { pattern: '............x...', minTier: 2, level: 0.6 },
      },
    },

    // Driving. C# harmonic minor, i VI iv V. Four on the floor.
    storm: {
      bpm: 132, root: 49, scale: [0, 2, 3, 5, 7, 8, 11], prog: [0, 5, 3, 4],
      pad:  { cutoff: 1300, level: 0.8 },
      bass: { pattern: 'RRORRRORRRORRFOR', wave: 'sawtooth', cutoff: 600, len: 1, level: 0.75 },
      arp:  { pattern: [0, 2, 3, 2, 0, 2, 3, 4, 0, 2, 3, 2, 0, 2, 4, 3], inst: 'pluck', octave: 1, level: 0.35, delay: 0.25, minTier: 1 },
      lead: {
        inst: 'pluck', wave: 'sawtooth', octave: 1, level: 0.5, minTier: 0,
        notes: [[0, 0, 2], [2, 2, 2], [4, 4, 2], [6, 7, 4], [10, 6, 2], [12, 4, 4],
                [16, 5, 2], [18, 7, 2], [20, 9, 4], [24, 7, 4], [28, 4, 4],
                [32, 3, 2], [34, 5, 2], [36, 7, 4], [40, 8, 2], [42, 7, 2], [44, 5, 4],
                [48, 4, 4], [52, 6, 4], [56, 8, 4], [60, 6, 4]],
      },
      drums: {
        kick:  { pattern: 'x...x...x...x...', minTier: 0, level: 1 },
        hat:   { pattern: '..x...x...x...x.', minTier: 1, level: 0.55 },
        snare: { pattern: '....x.......x...', minTier: 1, level: 0.7 },
        shaker:{ pattern: 'xxxxxxxxxxxxxxxx', minTier: 2, level: 0.22 },
      },
    },
  };

  // Unknown area keys get a stable pick from the table, so a new area is never
  // silent before someone writes it a song.
  function songFor(key) {
    if (songs[key]) return key;
    const names = Object.keys(songs);
    let h = 0;
    for (const ch of String(key)) h = (h * 31 + ch.charCodeAt(0)) | 0;
    return names[Math.abs(h) % names.length];
  }

  // --- instruments ----------------------------------------------------------
  // Each takes an "engine" e = { ac, noise, reverb } and a destination bus
  // { dry, delay } belonging to one song player.

  function sendTo(e, bus, node, rev, del) {
    node.connect(bus.dry);
    if (rev > 0) { const g = e.ac.createGain(); g.gain.value = rev; node.connect(g); g.connect(e.reverb); }
    if (del > 0) { const g = e.ac.createGain(); g.gain.value = del; node.connect(g); g.connect(bus.delay); }
  }

  function pad(e, bus, t, freq, dur, vel, o) {
    const ac = e.ac, attack = o.attack || 0.5;
    const f = ac.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = o.cutoff || 1200; f.Q.value = 0.5;
    const g = ac.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vel * 0.035, t + attack);
    g.gain.setValueAtTime(vel * 0.035, t + dur);
    g.gain.linearRampToValueAtTime(0, t + dur + 0.9);
    for (const det of [-9, 9]) {
      const osc = ac.createOscillator();
      osc.type = 'sawtooth'; osc.frequency.value = freq; osc.detune.value = det;
      osc.connect(f);
      osc.start(t); osc.stop(t + dur + 1);
    }
    f.connect(g);
    sendTo(e, bus, g, 0.5, 0);
  }

  function pluck(e, bus, t, freq, dur, vel, o) {
    const ac = e.ac, decay = o.decay || Math.max(0.18, dur);
    const osc = ac.createOscillator();
    osc.type = o.wave || 'triangle'; osc.frequency.value = freq;
    const f = ac.createBiquadFilter();
    f.type = 'lowpass'; f.Q.value = 2;
    f.frequency.setValueAtTime(Math.min(freq * 8, 12000), t);
    f.frequency.exponentialRampToValueAtTime(Math.max(freq * 1.5, 200), t + decay);
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vel * 0.11, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay + 0.1);
    osc.connect(f); f.connect(g);
    osc.start(t); osc.stop(t + decay + 0.15);
    sendTo(e, bus, g, 0.25, o.delay || 0);
  }

  // two-operator FM bell
  function bell(e, bus, t, freq, dur, vel, o) {
    const ac = e.ac, decay = 1.2 + dur * 0.5;
    const car = ac.createOscillator(), mod = ac.createOscillator(), mg = ac.createGain();
    car.type = mod.type = 'sine';
    car.frequency.value = freq; mod.frequency.value = freq * 3.5;
    mg.gain.setValueAtTime(freq * 2.2, t);
    mg.gain.exponentialRampToValueAtTime(freq * 0.1, t + decay);
    mod.connect(mg); mg.connect(car.frequency);
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vel * 0.09, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    car.connect(g);
    car.start(t); mod.start(t); car.stop(t + decay + 0.05); mod.stop(t + decay + 0.05);
    sendTo(e, bus, g, 0.45, o.delay || 0.2);
  }

  function bass(e, bus, t, freq, dur, vel, o) {
    const ac = e.ac;
    const osc = ac.createOscillator(), sub = ac.createOscillator();
    osc.type = o.wave || 'sawtooth'; osc.frequency.value = freq;
    sub.type = 'sine'; sub.frequency.value = freq / 2;
    const f = ac.createBiquadFilter();
    f.type = 'lowpass'; f.Q.value = 3;
    const cut = o.cutoff || 500;
    f.frequency.setValueAtTime(cut * 2.5, t);
    f.frequency.exponentialRampToValueAtTime(cut, t + 0.12);
    const g = ac.createGain(), sg = ac.createGain();
    sg.gain.value = 0.6;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vel * 0.16, t + 0.01);
    g.gain.exponentialRampToValueAtTime(vel * 0.09, t + 0.12);
    g.gain.setValueAtTime(vel * 0.09, t + dur);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.08);
    osc.connect(f); sub.connect(sg); sg.connect(f); f.connect(g);
    osc.start(t); sub.start(t); osc.stop(t + dur + 0.1); sub.stop(t + dur + 0.1);
    sendTo(e, bus, g, 0, 0);
  }

  function kick(e, bus, t, vel) {
    const ac = e.ac, osc = ac.createOscillator(), g = ac.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    g.gain.setValueAtTime(vel * 0.5, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    osc.connect(g); osc.start(t); osc.stop(t + 0.4);
    sendTo(e, bus, g, 0, 0);
  }

  function noiseHit(e, bus, t, vel, type, freq, decay, rev) {
    const ac = e.ac, src = ac.createBufferSource();
    src.buffer = e.noise;
    const f = ac.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = type === 'bandpass' ? 0.8 : 0.7;
    const g = ac.createGain();
    g.gain.setValueAtTime(vel, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    src.connect(f); f.connect(g);
    src.start(t, Math.random() * 0.5); src.stop(t + decay + 0.02);
    sendTo(e, bus, g, rev, 0);
  }

  const hat    = (e, bus, t, vel) => noiseHit(e, bus, t, vel * 0.12, 'highpass', 7500, 0.05, 0.1);
  const shaker = (e, bus, t, vel) => noiseHit(e, bus, t, vel * 0.08, 'highpass', 9000, 0.03, 0);
  function snare(e, bus, t, vel) {
    noiseHit(e, bus, t, vel * 0.22, 'bandpass', 1900, 0.16, 0.3);
    const ac = e.ac, osc = ac.createOscillator(), g = ac.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(200, t);
    osc.frequency.exponentialRampToValueAtTime(120, t + 0.08);
    g.gain.setValueAtTime(vel * 0.18, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
    osc.connect(g); osc.start(t); osc.stop(t + 0.12);
    sendTo(e, bus, g, 0.2, 0);
  }

  const INSTRUMENTS = { pluck, bell };
  const DRUMS = { kick, hat, shaker, snare };

  // --- the sequencer --------------------------------------------------------

  function stepLength(song) { return 60 / song.bpm / 4; }

  // Schedule everything that starts on `step` (0..63) of `song` at time t.
  function scheduleStep(e, bus, song, step, t, tier) {
    const sl = stepLength(song);
    const bar = step >> 4, s = step & 15;
    const chord = song.prog[bar];

    // pad: whole-bar chord
    if (s === 0) {
      for (let i = 0; i < 3; i++) {
        pad(e, bus, t, mtof(chordTone(song, chord, i)), sl * 16, song.pad.level, song.pad);
      }
    }

    // bass
    const bp = song.bass.pattern, ch = bp[s];
    if (ch !== '.') {
      let len = 1;
      while (s + len < 16 && bp[s + len] === '.') len++;
      if (song.bass.len) len = Math.min(len, song.bass.len);
      const base = degree(song, chord) - 12;
      const midi = ch === 'F' ? base + (degree(song, chord + 4) - degree(song, chord)) : ch === 'O' ? base + 12 : base;
      bass(e, bus, t, mtof(midi), sl * len * 0.9, song.bass.level, song.bass);
    }

    // arpeggio
    const arp = song.arp;
    if (tier >= arp.minTier && arp.pattern[s] >= 0) {
      const midi = chordTone(song, chord, arp.pattern[s]) + 12 * arp.octave;
      const vel = arp.level * (s % 4 === 0 ? 1 : 0.75);
      INSTRUMENTS[arp.inst](e, bus, t, mtof(midi), sl * 1.5, vel, arp);
    }

    // lead melody
    const lead = song.lead;
    if (tier >= lead.minTier) {
      for (const [at, d, len] of lead.notes) {
        if (at !== step) continue;
        const midi = degree(song, d) + 12 * lead.octave;
        INSTRUMENTS[lead.inst](e, bus, t, mtof(midi), sl * len, lead.level, lead);
      }
    }

    // drums
    for (const name in song.drums) {
      const d = song.drums[name];
      if (tier < d.minTier || d.pattern[s] !== 'x') continue;
      const accent = s % 4 === 0 ? 1 : 0.7;
      DRUMS[name](e, bus, t, d.level * accent);
    }
  }

  // --- graph construction ---------------------------------------------------

  function makeNoise(ac) {
    const buf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  function makeImpulse(ac, seconds) {
    const len = Math.floor(ac.sampleRate * seconds);
    const buf = ac.createBuffer(2, len, ac.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    }
    return buf;
  }

  // Shared parts of a music graph, used live and for offline previews.
  function buildEngine(ac, out) {
    const musicBus = ac.createGain();
    musicBus.gain.value = 0.9;
    const reverb = ac.createGain();
    const conv = ac.createConvolver();
    conv.buffer = makeImpulse(ac, 2.4);
    const revOut = ac.createGain();
    revOut.gain.value = 0.32;
    reverb.connect(conv); conv.connect(revOut); revOut.connect(musicBus);
    musicBus.connect(out);
    return { ac, noise: makeNoise(ac), reverb, musicBus };
  }

  // A player = one song with its own fader and tempo-synced echo, so two can
  // overlap during a crossfade.
  function makePlayer(e, key, startTime) {
    const ac = e.ac, song = songs[key];
    const fader = ac.createGain();
    fader.gain.value = 0;
    fader.connect(e.musicBus);
    const dry = ac.createGain();
    dry.connect(fader);
    const delay = ac.createGain();
    const dl = ac.createDelay(2);
    dl.delayTime.value = stepLength(song) * 3;          // dotted eighth
    const fb = ac.createGain(); fb.gain.value = 0.38;
    const damp = ac.createBiquadFilter(); damp.type = 'lowpass'; damp.frequency.value = 2600;
    delay.connect(dl); dl.connect(damp); damp.connect(fb); fb.connect(dl);
    const wet = ac.createGain(); wet.gain.value = 0.5;
    damp.connect(wet); wet.connect(fader);
    return { key, song, fader, bus: { dry, delay }, step: 0, next: startTime, stopAt: Infinity };
  }

  // --- live state -----------------------------------------------------------

  const settings = () => {
    const s = window.GameSettings;
    const num = (v, d) => (typeof v === 'number' && isFinite(v) ? Math.max(0, Math.min(1, v)) : d);
    return { music: num(s && s.music, 0.6), sfx: num(s && s.sfx, 0.8) };
  };
  const curve = (v) => v * v;   // perceptual volume curve

  let ac = null, engine = null, nodes = null, timer = null;
  let players = [];
  let areaKey = null, areaManual = false;
  let intensity = 0, intensityManual = false;
  let muted = false, paused = false, inIntro = false, lastState = null;
  const unlockFns = [];

  function applyVolumes() {
    if (!ac) return;
    const s = settings(), t = ac.currentTime;
    nodes.musicVol.gain.setTargetAtTime(curve(s.music), t, 0.05);
    nodes.sfxVol.gain.setTargetAtTime(curve(s.sfx), t, 0.05);
    nodes.master.gain.setTargetAtTime(muted ? 0 : 1, t, 0.05);
  }

  function applyMuffle() {
    if (!ac) return;
    const t = ac.currentTime;
    const cutoff = paused ? 450 : inIntro ? 900 : 20000;
    const duck = paused ? 0.35 : inIntro ? 0.6 : 1;
    nodes.muffle.frequency.setTargetAtTime(cutoff, t, 0.12);
    nodes.duck.gain.setTargetAtTime(duck, t, 0.12);
  }

  function deathDip() {
    if (!ac || paused) return;
    const t = ac.currentTime;
    nodes.muffle.frequency.cancelScheduledValues(t);
    nodes.muffle.frequency.setTargetAtTime(380, t, 0.02);
    nodes.muffle.frequency.setTargetAtTime(inIntro ? 900 : 20000, t + 0.35, 0.25);
  }

  function build() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return false;
    ac = new Ctx();
    const limiter = ac.createDynamicsCompressor();
    limiter.threshold.value = -6; limiter.knee.value = 6; limiter.ratio.value = 12;
    limiter.attack.value = 0.003; limiter.release.value = 0.2;
    const master = ac.createGain();
    master.connect(limiter); limiter.connect(ac.destination);
    const musicVol = ac.createGain(); musicVol.connect(master);
    const duck = ac.createGain(); duck.connect(musicVol);
    const muffle = ac.createBiquadFilter();
    muffle.type = 'lowpass'; muffle.frequency.value = 20000; muffle.Q.value = 0.7;
    muffle.connect(duck);
    const sfxVol = ac.createGain(); sfxVol.connect(master);
    nodes = { master, musicVol, duck, muffle, sfxVol };
    engine = buildEngine(ac, muffle);
    applyVolumes();
    applyMuffle();
    return true;
  }

  function startArea(key, fade) {
    const t = ac.currentTime + 0.05;
    for (const p of players) {
      if (p.stopAt !== Infinity) continue;
      p.fader.gain.cancelScheduledValues(t);
      p.fader.gain.setValueAtTime(p.fader.gain.value, t);
      p.fader.gain.linearRampToValueAtTime(0, t + fade);
      p.stopAt = t + fade;
    }
    const p = makePlayer(engine, songFor(key), t);
    p.fader.gain.setValueAtTime(0, t);
    p.fader.gain.linearRampToValueAtTime(1, t + fade);
    players.push(p);
  }

  // Follow the running game unless the game drives us explicitly.
  function pollGame() {
    if (typeof game === 'undefined' || !game) return;
    if (!areaManual && game.zone && game.zone.name) {
      const k = game.zone.name.toLowerCase();
      if (k !== areaKey) setAreaInternal(k);
    }
    if (!intensityManual && typeof game.tier === 'number') intensity = Math.max(0, Math.min(2, game.tier));
    const st = game.state;
    if (st !== lastState) {
      const wasIntro = inIntro;
      inIntro = st === 'intro';
      if (st === 'dead' && lastState !== null) deathDip();
      if (wasIntro !== inIntro) applyMuffle();
      lastState = st;
    }
  }

  function tick() {
    if (!ac || ac.state !== 'running') return;
    pollGame();
    if (window.PauseMenu && !!window.PauseMenu.paused !== paused) setPaused(!!window.PauseMenu.paused);
    const horizon = ac.currentTime + LOOKAHEAD;
    for (const p of players) {
      // after a long stall (tab throttling), skip ahead instead of bursting notes
      if (p.next < ac.currentTime - 0.25) p.next = ac.currentTime + 0.02;
      while (p.next < horizon && p.next < p.stopAt) {
        scheduleStep(engine, p.bus, p.song, p.step, p.next, intensity);
        p.step = (p.step + 1) % 64;
        p.next += stepLength(p.song);
      }
    }
    // let faded-out players finish their tails, then drop them
    players = players.filter(p => {
      if (ac.currentTime < p.stopAt + 3) return true;
      p.fader.disconnect();
      return false;
    });
  }

  function setAreaInternal(key) {
    areaKey = key;
    if (!ac) return;
    const current = players.find(p => p.stopAt === Infinity);
    if (current && current.key === songFor(key)) return;
    startArea(key, current ? XFADE : 0.8);
  }

  function unlock() {
    if (!ac && !build()) return;
    if (ac.state !== 'running') ac.resume();
    if (!timer) {
      timer = setInterval(tick, TICK_MS);
      if (typeof game !== 'undefined' && game) pollGame();
      if (!players.length && areaKey) startArea(areaKey, 0.8);
      if (window.PauseMenu && window.PauseMenu.paused) setPaused(true);
      while (unlockFns.length) {
        try { unlockFns.shift()(api); } catch (err) { console.error(err); }
      }
    }
  }

  function setPaused(v) {
    paused = !!v;
    applyMuffle();
  }

  // Browsers only allow audio after a user gesture.
  for (const ev of ['keydown', 'pointerdown', 'mousedown', 'touchstart']) {
    window.addEventListener(ev, unlock, { capture: true, passive: true });
  }
  document.addEventListener('visibilitychange', () => {
    if (!ac) return;
    if (document.hidden) ac.suspend(); else ac.resume();
  });
  window.addEventListener('pdodge:pause', () => setPaused(true));
  window.addEventListener('pdodge:resume', () => setPaused(false));
  if (window.GameSettings && typeof window.GameSettings.onChange === 'function') {
    window.GameSettings.onChange(applyVolumes);
  }

  // Offline render of one area's song, for previews and tests.
  async function renderPreview(key, tier = 2, seconds = 20, sampleRate = 44100) {
    const oac = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate);
    const limiter = oac.createDynamicsCompressor();
    limiter.threshold.value = -6; limiter.knee.value = 6; limiter.ratio.value = 12;
    limiter.attack.value = 0.003; limiter.release.value = 0.2;
    limiter.connect(oac.destination);
    const e = buildEngine(oac, limiter);
    const p = makePlayer(e, songFor(key), 0.05);
    p.fader.gain.value = 1;
    while (p.next < seconds - 0.5) {
      scheduleStep(e, p.bus, p.song, p.step, p.next, tier);
      p.step = (p.step + 1) % 64;
      p.next += stepLength(p.song);
    }
    return oac.startRendering();
  }

  const api = {
    get ctx() { return ac; },
    get sfxBus() { return nodes ? nodes.sfxVol : null; },
    get area() { return areaKey; },
    get intensity() { return intensity; },
    get muted() { return muted; },
    get paused() { return paused; },
    songs,
    onUnlock(fn) {
      if (timer) fn(api); else unlockFns.push(fn);
    },
    setArea(key) { areaManual = true; setAreaInternal(String(key)); },
    setIntensity(n) { intensityManual = true; intensity = Math.max(0, Math.min(2, n | 0)); },
    setMuted(v) { muted = !!v; applyVolumes(); },
    setPaused,
    refreshVolumes: applyVolumes,
    unlock,
    renderPreview,
  };
  return api;
})();
window.GameAudio = GameAudio;
