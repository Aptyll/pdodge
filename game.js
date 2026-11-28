// ---------------------------------------------------------------------------
// Engine: input, hero, world generation, collisions, camera, rendering, HUD.
// Enemy behaviors and level recipes live in behaviors.js.
// ---------------------------------------------------------------------------

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');

const TUNE = {
  heroSize: 22,
  accel: 3200,
  friction: 7.5,        // higher = snappier stop; top speed = accel / friction
  dashSpeed: 1150,
  dashTime: 0.16,
  dashCooldown: 0.85,
  deathTime: 0.45,
  winTime: 0.6,
  safeRadius: 320,      // no particles spawn this close to the start
  timeBase: 6,          // seconds on the clock regardless of distance
  timeSlack: 2.2,       // x the straight-line travel time to the exit
};

let W = 0, H = 0;
function resize() {
  const dpr = window.devicePixelRatio || 1;
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', resize);
resize();

// --- input -----------------------------------------------------------------

const keys = new Set();
let dashQueued = false;
let restartQueued = false;
let anyKeyQueued = false;
const MOVE_KEYS = {
  KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down',
  KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right',
};
window.addEventListener('keydown', (e) => {
  if (MOVE_KEYS[e.code] || e.code === 'Space') e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  anyKeyQueued = true;
  if (e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') dashQueued = true;
  if (e.code === 'KeyR') restartQueued = true;
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

function held(dir) {
  for (const code in MOVE_KEYS) if (MOVE_KEYS[code] === dir && keys.has(code)) return true;
  return false;
}

// --- helpers ---------------------------------------------------------------

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;

function loadBests() {
  try { return JSON.parse(localStorage.getItem('particleDodge.best')) || {}; } catch { return {}; }
}
function saveBests() {
  try { localStorage.setItem('particleDodge.best', JSON.stringify(bests)); } catch {}
}
const bests = loadBests();

// --- game state ------------------------------------------------------------

const game = {
  level: 1,
  state: 'play',          // play | dead | win
  stateTime: 0,
  time: 0,                // run timer for the current level
  started: false,         // timer starts on first input
  world: null,
  hero: null,
  particles: [],
  fx: [],                 // square fragments / sparks
  trail: [],
  cam: { x: 0, y: 0 },
  zoom: 1,
  intro: null,
  shake: 0,
  flash: 0,
  newBest: 0,
  learnedMove: false,
  learnedDash: false,
  hintMove: 1,
  hintDash: 1,
};

function circleHitsRect(cx, cy, r, b) {
  const nx = clamp(cx, b.x, b.x + b.w), ny = clamp(cy, b.y, b.y + b.h);
  const dx = cx - nx, dy = cy - ny;
  return dx * dx + dy * dy < r * r;
}

function buildLevel(level) {
  const spec = levelSpec(level);
  const rng = mulberry32(level * 7919 + 13);
  const w = spec.width, h = spec.height;
  const margin = 140;

  // Start and exit on opposite sides, random heights.
  const flip = rng() < 0.5;
  const start = { x: flip ? w - margin : margin, y: margin + rng() * (h - margin * 2) };
  const exit = { x: flip ? margin : w - margin, y: margin + rng() * (h - margin * 2) };

  const blocks = [];
  for (let i = 0, tries = 0; i < spec.blocks && tries < 400; tries++) {
    const long = 140 + rng() * 380, thick = 50 + rng() * 50;
    const horiz = rng() < 0.5;
    const b = { w: horiz ? long : thick, h: horiz ? thick : long };
    b.x = rng() * (w - b.w);
    b.y = rng() * (h - b.h);
    if (circleHitsRect(start.x, start.y, 150, b) || circleHitsRect(exit.x, exit.y, 150, b)) continue;
    // keep corridors open: blocks must not sit too close to each other
    const gap = 70;
    if (blocks.some(o => b.x < o.x + o.w + gap && b.x + b.w + gap > o.x &&
                         b.y < o.y + o.h + gap && b.y + b.h + gap > o.y)) continue;
    blocks.push(b);
    i++;
  }

  const particles = [];
  for (const group of spec.enemies) {
    const behavior = Behaviors[group.type];
    for (let i = 0, tries = 0; i < group.count && tries < group.count * 30; tries++) {
      const p = { type: group.type, behavior, x: 0, y: 0, vx: 0, vy: 0, r: 8 };
      behavior.spawn(p, rng, level);
      p.x = p.r + rng() * (w - p.r * 2);
      p.y = p.r + rng() * (h - p.r * 2);
      if (Math.hypot(p.x - start.x, p.y - start.y) < TUNE.safeRadius) continue;
      if (blocks.some(b => circleHitsRect(p.x, p.y, p.r + 2, b))) continue;
      particles.push(p);
      i++;
    }
  }

  game.world = { w, h, start, exit, blocks };
  game.zone = spec.zone;
  game.tier = spec.tier;
  game.tiers = spec.tiers;
  // the clock: generous multiple of the straight-line trip to the exit
  const topSpeed = TUNE.accel / TUNE.friction;
  game.budget = TUNE.timeBase + TUNE.timeSlack * Math.hypot(exit.x - start.x, exit.y - start.y) / topSpeed;
  game.particles = particles;
  game.hero = {
    x: start.x, y: start.y, vx: 0, vy: 0,
    dirX: flip ? -1 : 1, dirY: 0,
    dash: 0, cooldown: 0,
  };
  game.trail = [];
  game.time = 0;
  game.started = false;
  game.state = 'play';
  game.stateTime = 0;
  game.cam.x = start.x;
  game.cam.y = start.y;
  game.zoom = 1;
  game.intro = null;
  if (spec.intro && !seenIntros.has(level)) {
    seenIntros.add(level);
    startIntro(spec.intro);
  }
  if (game.state === 'play') SFX.play('spawn');
}

// Cinematic intro for a new particle kind: a ~2 second scripted scene in the
// real level in which one particle of that kind kills the real hero.
//
// Script (times in INTRO):
//   0.00  letterbox + zoom in on the hero; name and description appear
//   ~1.1  the featured particle, running its real behavior, hits the hero
//         and the hero explodes
//   +0.65 fade out, world rewound to the level's starting state
//   +0.15 fade in, control handed to the player
//
// The featured particle is staged automatically: candidates are placed around
// the hero, aimed at it, and simulated ahead of time with the kind's own
// update(); the one that lands its hit closest to INTRO.hitAt is used. So any
// new behavior gets a working scene without hand-authoring.
const seenIntros = new Set();
const INTRO = { zoom: 1.7, hitAt: 1.1, afterHit: 0.65, fadeOut: 0.15, fadeIn: 0.2, maxRun: 2.2 };

function particleHitsHero(p, hero) {
  const half = TUNE.heroSize / 2;
  const nx = clamp(p.x, hero.x - half, hero.x + half);
  const ny = clamp(p.y, hero.y - half, hero.y + half);
  const dx = p.x - nx, dy = p.y - ny;
  return dx * dx + dy * dy < p.r * p.r * 0.85;         // slightly forgiving
}

// Seconds until p would hit a stationary hero, or null if it never does.
function simulateHit(p, hero, maxTime) {
  const c = { ...p }, view = { hero }, step = 1 / 120;
  for (let t = 0; t < maxTime; t += step) {
    if (c.behavior.update) c.behavior.update(c, step, view);
    moveParticle(c, step);
    if (particleHitsHero(c, hero)) return t;
  }
  return null;
}

function stageFeatured(type) {
  const behavior = Behaviors[type], hero = game.hero;
  const { w, h, blocks } = game.world;
  const rng = mulberry32(game.level * 31 + 7);
  let best = null;
  for (let i = 0; i < 300; i++) {
    const p = { type, behavior, x: 0, y: 0, vx: 0, vy: 0, r: 8 };
    behavior.spawn(p, rng, game.level);
    const ang = rng() * TAU, dist = 45 + rng() * 300;
    p.x = hero.x + Math.cos(ang) * dist;
    p.y = hero.y + Math.sin(ang) * dist;
    const speed = Math.hypot(p.vx, p.vy);               // keep its speed, aim it at the hero
    p.vx = -Math.cos(ang) * speed;
    p.vy = -Math.sin(ang) * speed;
    if (behavior.stage) behavior.stage(p, rng);
    if (p.x < p.r + 10 || p.x > w - p.r - 10 || p.y < p.r + 10 || p.y > h - p.r - 10) continue;
    if (blocks.some(b => circleHitsRect(p.x, p.y, p.r + 2, b))) continue;
    if (particleHitsHero(p, hero)) continue;
    const t = simulateHit(p, hero, INTRO.hitAt + 0.5);
    if (t === null || t < 0.6) continue;
    const score = Math.abs(t - INTRO.hitAt);
    if (!best || score < best.score) best = { p, score };
  }
  return best && best.p;
}

function startIntro(type) {
  const snapshot = game.particles.map(p => ({ ...p }));
  const target = stageFeatured(type);
  if (!target) return;                                  // could not stage a hit: skip the scene
  game.particles.push(target);
  game.intro = { target, snapshot, phase: 'run', t: 0, time: 0, dim: 0, fade: 0, heroDead: false };
  game.state = 'intro';
  game.stateTime = 0;
}

function endIntroWorld() {
  const it = game.intro, { start } = game.world;
  game.particles.length = it.snapshot.length;           // drop the featured particle
  game.particles.forEach((p, i) => Object.assign(p, it.snapshot[i]));
  game.cam.x = start.x; game.cam.y = start.y;
  game.zoom = 1;
  it.dim = 0;
}

function updateIntro(dt) {
  const it = game.intro, tg = it.target, hero = game.hero;
  it.t += dt;
  it.time += dt;

  if (it.phase === 'run' || it.phase === 'dead') {
    for (const p of game.particles) {
      if (p.behavior.update) p.behavior.update(p, dt, game);
      moveParticle(p, dt);
    }
  }
  updateFx(dt);

  // camera: push in on the hero, leaning toward the incoming particle
  const e = Math.min(it.time / 0.35, 1), ease = e * e * (3 - 2 * e);
  if (it.phase === 'run' || it.phase === 'dead') {
    const lean = it.phase === 'run' ? 0.5 : 0;
    const fx = hero.x + (tg.x - hero.x) * lean, fy = hero.y + (tg.y - hero.y) * lean;
    const k = 1 - Math.exp(-dt * 8);
    game.cam.x = lerp(game.cam.x, fx, k);
    game.cam.y = lerp(game.cam.y, fy, k);
    game.zoom = lerp(1, INTRO.zoom, ease);
    it.dim = ease;
  }

  if (it.phase === 'run') {
    if (particleHitsHero(tg, hero)) {
      explodeHero(game.zone.color);
      it.heroDead = true;
      it.phase = 'dead'; it.t = 0;
    } else if (it.t > INTRO.maxRun) {
      it.phase = 'out'; it.t = 0;
    }
  } else if (it.phase === 'dead') {
    if (it.t > INTRO.afterHit) { it.phase = 'out'; it.t = 0; }
  } else if (it.phase === 'out') {
    it.fade = Math.min(it.t / INTRO.fadeOut, 1);
    if (it.fade >= 1) { endIntroWorld(); it.heroDead = false; it.phase = 'back'; it.t = 0; }
  } else {
    it.fade = 1 - Math.min(it.t / INTRO.fadeIn, 1);
    if (it.fade <= 0) { game.state = 'play'; game.stateTime = 0; game.intro = null; }
  }
  anyKeyQueued = false;
  dashQueued = false;
}

function updateFx(dt) {
  for (const f of game.fx) {
    f.x += f.vx * dt; f.y += f.vy * dt;
    f.vx *= Math.exp(-3 * dt); f.vy *= Math.exp(-3 * dt);
    f.rot += f.spin * dt;
    f.life -= dt;
  }
  game.fx = game.fx.filter(f => f.life > 0);
}

function explodeHero(color) {
  const hero = game.hero;
  game.shake = 1;
  SFX.play('death');
  burst(hero.x, hero.y, 26, '#ffffff', 420);
  burst(hero.x, hero.y, 8, color, 260);
}

function die(color) {
  game.state = 'dead';
  game.stateTime = 0;
  explodeHero(color);
}

function burst(x, y, n, color, speed) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * TAU, s = speed * (0.3 + Math.random());
    game.fx.push({
      x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
      size: 3 + Math.random() * 6, rot: Math.random() * TAU, spin: (Math.random() - 0.5) * 14,
      life: 0.5 + Math.random() * 0.5, max: 1, color,
    });
  }
}

// --- update ----------------------------------------------------------------

function moveHero(hero, dt) {
  const half = TUNE.heroSize / 2;
  const { w, h, blocks } = game.world;
  const speed = Math.hypot(hero.vx, hero.vy);
  let bumped = false;

  hero.x += hero.vx * dt;
  for (const b of blocks) {
    if (hero.x + half > b.x && hero.x - half < b.x + b.w && hero.y + half > b.y && hero.y - half < b.y + b.h) {
      hero.x = hero.vx > 0 ? b.x - half : b.x + b.w + half;
      hero.vx = 0;
      bumped = true;
    }
  }
  hero.y += hero.vy * dt;
  for (const b of blocks) {
    if (hero.x + half > b.x && hero.x - half < b.x + b.w && hero.y + half > b.y && hero.y - half < b.y + b.h) {
      hero.y = hero.vy > 0 ? b.y - half : b.y + b.h + half;
      hero.vy = 0;
      bumped = true;
    }
  }
  if (hero.x < half) { hero.x = half; hero.vx = 0; }
  if (hero.x > w - half) { hero.x = w - half; hero.vx = 0; }
  if (hero.y < half) { hero.y = half; hero.vy = 0; }
  if (hero.y > h - half) { hero.y = h - half; hero.vy = 0; }
  if (bumped && speed > 450) SFX.play('impact', { strength: Math.min(speed / TUNE.dashSpeed, 1) });
}

function moveParticle(p, dt, world = game.world) {
  const { w, h, blocks } = world;
  p.x += p.vx * dt;
  p.y += p.vy * dt;
  if (p.x < p.r) { p.x = p.r; p.vx = Math.abs(p.vx); }
  if (p.x > w - p.r) { p.x = w - p.r; p.vx = -Math.abs(p.vx); }
  if (p.y < p.r) { p.y = p.r; p.vy = Math.abs(p.vy); }
  if (p.y > h - p.r) { p.y = h - p.r; p.vy = -Math.abs(p.vy); }
  for (const b of blocks) {
    const nx = clamp(p.x, b.x, b.x + b.w), ny = clamp(p.y, b.y, b.y + b.h);
    let dx = p.x - nx, dy = p.y - ny;
    const d2 = dx * dx + dy * dy;
    if (d2 >= p.r * p.r) continue;
    let d = Math.sqrt(d2);
    if (d < 0.0001) {
      // center is inside the block: push out through the nearest face
      const l = p.x - b.x, r = b.x + b.w - p.x, t = p.y - b.y, bt = b.y + b.h - p.y;
      const m = Math.min(l, r, t, bt);
      if (m === l) { dx = -1; dy = 0; p.x = b.x - p.r; }
      else if (m === r) { dx = 1; dy = 0; p.x = b.x + b.w + p.r; }
      else if (m === t) { dx = 0; dy = -1; p.y = b.y - p.r; }
      else { dx = 0; dy = 1; p.y = b.y + b.h + p.r; }
    } else {
      dx /= d; dy /= d;
      p.x = nx + dx * p.r;
      p.y = ny + dy * p.r;
    }
    const dot = p.vx * dx + p.vy * dy;
    if (dot < 0) { p.vx -= 2 * dot * dx; p.vy -= 2 * dot * dy; }
  }
}

// Play a particle's mode sound (behavior.sounds[mode]) when its mode changes,
// e.g. the Striker's wind-up. Positional, relative to the hero.
function particleSfx(p) {
  if (p.sfxMode === p.mode) return;
  p.sfxMode = p.mode;
  const name = p.behavior.sounds && p.behavior.sounds[p.mode];
  if (name && game.state === 'play') SFX.playAt(name, p.x, p.y, game.hero);
}

function update(dt) {
  const hero = game.hero;
  game.stateTime += dt;
  game.shake = Math.max(0, game.shake - dt * 3);
  game.flash = Math.max(0, game.flash - dt * 2.5);
  game.newBest = Math.max(0, game.newBest - dt);
  game.hintMove = lerp(game.hintMove, game.learnedMove ? 0 : 1, 1 - Math.exp(-dt * 5));
  game.hintDash = lerp(game.hintDash, game.learnedDash ? 0 : 1, 1 - Math.exp(-dt * 5));

  if (restartQueued) {
    restartQueued = false;
    buildLevel(game.level);
    return;
  }

  if (game.state === 'intro') {
    updateIntro(dt);
    return;
  }
  anyKeyQueued = false;

  if (game.state === 'play') {
    let ix = (held('right') ? 1 : 0) - (held('left') ? 1 : 0);
    let iy = (held('down') ? 1 : 0) - (held('up') ? 1 : 0);
    if (ix || iy) {
      const l = Math.hypot(ix, iy);
      ix /= l; iy /= l;
      hero.dirX = ix; hero.dirY = iy;
      game.started = true;
      game.learnedMove = true;
    }

    const cooling = hero.cooldown > 0;
    hero.cooldown = Math.max(0, hero.cooldown - dt);
    if (cooling && hero.cooldown <= 0) SFX.play('ready');
    if (dashQueued && hero.cooldown <= 0 && hero.dash <= 0) {
      hero.dash = TUNE.dashTime;
      hero.cooldown = TUNE.dashCooldown;
      hero.vx = hero.dirX * TUNE.dashSpeed;
      hero.vy = hero.dirY * TUNE.dashSpeed;
      game.started = true;
      game.learnedDash = true;
      SFX.play('dash');
    }
    dashQueued = false;

    if (hero.dash > 0) {
      hero.dash -= dt;
      game.trail.push({ x: hero.x, y: hero.y, life: 0.3 });
      if (hero.dash <= 0) {
        // keep some momentum coming out of a dash
        hero.vx *= 0.5; hero.vy *= 0.5;
      }
    } else {
      hero.vx += ix * TUNE.accel * dt;
      hero.vy += iy * TUNE.accel * dt;
      const f = Math.exp(-TUNE.friction * dt);
      hero.vx *= f; hero.vy *= f;
    }
    moveHero(hero, dt);
    if (game.started) game.time += dt;
    if (game.time >= game.budget) die('#ffffff');      // out of time
  }

  // particles keep moving in every state so the world never freezes
  for (const p of game.particles) {
    if (p.behavior.update) p.behavior.update(p, dt, game);
    moveParticle(p, dt);
    particleSfx(p);
  }

  if (game.state === 'play') {
    const half = TUNE.heroSize / 2;
    if (hero.dash <= 0) {
      for (const p of game.particles) {
        if (particleHitsHero(p, hero)) {
          die(game.zone.color);
          break;
        }
      }
    }
    const ex = game.world.exit;
    if (game.state === 'play' && Math.abs(hero.x - ex.x) < 30 && Math.abs(hero.y - ex.y) < 30) {
      game.state = 'win';
      game.stateTime = 0;
      game.flash = 1;
      const prev = bests[game.level];
      const root = [0, 2, 4, 7, 9][ZONES.indexOf(game.zone) % 5] || 0;   // one key per zone
      SFX.play('goal', { root });
      if (prev === undefined || game.time < prev) {
        bests[game.level] = game.time;
        saveBests();
        game.newBest = 1.2;
        if (prev !== undefined) SFX.play('best', { root });  // only when an old record falls
      }
      burst(ex.x, ex.y, 40, '#ffffff', 520);
    }
  } else if (game.state === 'dead' && game.stateTime > TUNE.deathTime) {
    buildLevel(game.level);
  } else if (game.state === 'win' && game.stateTime > TUNE.winTime) {
    game.level++;
    buildLevel(game.level);
  }

  for (const t of game.trail) t.life -= dt;
  game.trail = game.trail.filter(t => t.life > 0);
  updateFx(dt);

  // camera: ease toward a point slightly ahead of the hero
  const tx = hero.x + hero.vx * 0.18, ty = hero.y + hero.vy * 0.18;
  const k = 1 - Math.exp(-dt * 6);
  game.cam.x = lerp(game.cam.x, tx, k);
  game.cam.y = lerp(game.cam.y, ty, k);
}

// --- render ----------------------------------------------------------------

function cameraOffset() {
  const { w, h } = game.world;
  const z = game.zoom, pad = 90;
  const hw = W / 2 / z, hh = H / 2 / z;
  let cx = game.cam.x, cy = game.cam.y;
  cx = w + pad * 2 <= hw * 2 ? w / 2 : clamp(cx, hw - pad, w - hw + pad);
  cy = h + pad * 2 <= hh * 2 ? h / 2 : clamp(cy, hh - pad, h - hh + pad);
  const s = game.shake * game.shake * 14;
  return {
    x: W / 2 - cx * z + (Math.random() - 0.5) * s,
    y: H / 2 - cy * z + (Math.random() - 0.5) * s,
  };
}

function drawBackground(off) {
  const g = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.max(W, H) * 0.7);
  g.addColorStop(0, game.zone.glow);
  g.addColorStop(0.6, '#08080b');
  g.addColorStop(1, '#000000');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // faint dot grid gives a sense of speed
  const step = 80;
  ctx.fillStyle = 'rgba(255,255,255,0.07)';
  const { w, h } = game.world;
  const z = game.zoom;
  const x0 = Math.max(0, Math.floor(-off.x / z / step) * step);
  const y0 = Math.max(0, Math.floor(-off.y / z / step) * step);
  for (let x = x0; x <= Math.min(w, (-off.x + W) / z); x += step) {
    for (let y = y0; y <= Math.min(h, (-off.y + H) / z); y += step) {
      ctx.fillRect(x * z + off.x - 1, y * z + off.y - 1, 2, 2);
    }
  }
}

function drawWorld(off) {
  const { w, h, blocks, exit } = game.world;
  const hero = game.hero;
  const z = game.zoom;
  ctx.save();
  ctx.translate(off.x, off.y);
  ctx.scale(z, z);

  // world edge
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, w, h);

  // blocks
  for (const b of blocks) {
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.lineWidth = 1;
    ctx.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1);
  }

  // exit: a hero-shaped socket with a soft glow
  const t = performance.now() / 1000;
  const pulse = 0.5 + 0.5 * Math.sin(t * 3);
  const glow = ctx.createRadialGradient(exit.x, exit.y, 0, exit.x, exit.y, 120);
  glow.addColorStop(0, `rgba(255,255,255,${0.16 + pulse * 0.06})`);
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(exit.x - 120, exit.y - 120, 240, 240);
  ctx.strokeStyle = '#ffffff';
  for (let i = 0; i < 3; i++) {
    const phase = (t * 0.6 + i / 3) % 1;
    const s = TUNE.heroSize + 4 + (1 - phase) * 46;
    ctx.globalAlpha = phase * 0.9;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(exit.x - s / 2, exit.y - s / 2, s, s);
  }
  ctx.globalAlpha = 1;
  ctx.lineWidth = 2;
  const es = TUNE.heroSize + 6;
  ctx.strokeRect(exit.x - es / 2, exit.y - es / 2, es, es);

  // particles
  for (const p of game.particles) {
    const sx = p.x * z + off.x, sy = p.y * z + off.y;
    if (sx < -70 || sx > W + 70 || sy < -70 || sy > H + 70) continue;
    drawParticle(p, game.zone.color);
  }

  // dash trail
  const size = TUNE.heroSize;
  for (const tr of game.trail) {
    ctx.globalAlpha = (tr.life / 0.3) * 0.35;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(tr.x - size / 2, tr.y - size / 2, size, size);
  }
  ctx.globalAlpha = 1;

  // hero: the fill level is the dash meter
  if (game.state === 'play' || (game.state === 'intro' && !game.intro.heroDead)) {
    const speed = Math.hypot(hero.vx, hero.vy);
    const stretch = 1 + Math.min(speed / TUNE.dashSpeed, 1) * 0.55;
    ctx.save();
    ctx.translate(hero.x, hero.y);
    if (speed > 20) ctx.rotate(Math.atan2(hero.vy, hero.vx));
    const sw = size * stretch, sh = size / stretch;
    const ready = 1 - hero.cooldown / TUNE.dashCooldown;
    ctx.shadowColor = 'rgba(255,255,255,0.8)';
    ctx.shadowBlur = hero.dash > 0 ? 28 : 12 * ready;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.strokeRect(-sw / 2 + 1, -sh / 2 + 1, sw - 2, sh - 2);
    ctx.fillStyle = '#ffffff';
    if (hero.dash > 0 || ready >= 1) {
      ctx.fillRect(-sw / 2, -sh / 2, sw, sh);
    } else {
      const inner = ready;                       // refills from the center
      ctx.globalAlpha = 0.85;
      ctx.fillRect(-sw / 2 * inner, -sh / 2 * inner, sw * inner, sh * inner);
    }
    ctx.restore();
  }

  // fragments
  for (const f of game.fx) {
    ctx.save();
    ctx.translate(f.x, f.y);
    ctx.rotate(f.rot);
    ctx.globalAlpha = clamp(f.life * 2, 0, 1);
    ctx.fillStyle = f.color;
    ctx.fillRect(-f.size / 2, -f.size / 2, f.size, f.size);
    ctx.restore();
  }
  ctx.restore();
}

function drawParticle(p, color) {
  if (p.behavior.draw) p.behavior.draw(ctx, p, color);
  else drawBlob(ctx, p.x, p.y, p.r, color);
}

function drawIntro(off) {
  const it = game.intro, tg = it.target, a = it.dim, z = game.zoom;
  const color = game.zone.color;

  if (a > 0) {
    // spotlight on the scene
    const g = ctx.createRadialGradient(W / 2, H / 2, 110, W / 2, H / 2, Math.max(W, H) * 0.55);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, `rgba(0,0,0,${0.85 * a})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // viewfinder corners track the featured particle
    const tx = tg.x * z + off.x, ty = tg.y * z + off.y;
    const d = tg.r * z + 16, c = 8;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.globalAlpha = 0.8 * a;
    ctx.beginPath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.moveTo(tx + sx * d, ty + sy * (d - c));
      ctx.lineTo(tx + sx * d, ty + sy * d);
      ctx.lineTo(tx + sx * (d - c), ty + sy * d);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;

    // letterbox bars
    const bar = Math.max(84, H * 0.14) * a;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, W, bar);
    ctx.fillRect(0, H - bar, W, bar);

    // name + description in the lower bar
    const ta = clamp((it.time - 0.1) / 0.25, 0, 1);
    if (ta > 0) {
      const b = tg.behavior, mid = H - bar / 2;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.globalAlpha = ta;
      ctx.fillStyle = color;
      ctx.font = '600 12px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.letterSpacing = '5px';
      ctx.fillText((b.name || tg.type).toUpperCase(), W / 2, mid - 13);
      ctx.letterSpacing = '0px';
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.font = '300 16px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.fillText(b.hint || '', W / 2, mid + 11);
      ctx.globalAlpha = 1;
    }
  }

  if (it.fade > 0) {
    ctx.fillStyle = `rgba(0,0,0,${it.fade})`;
    ctx.fillRect(0, 0, W, H);
  }
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawKey(x, y, w, h, pressed, alpha, icon) {
  ctx.globalAlpha = alpha * (pressed ? 1 : 0.55);
  roundRect(x, y, w, h, 6);
  if (pressed) { ctx.fillStyle = '#ffffff'; ctx.fill(); }
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = ctx.strokeStyle = pressed ? '#000000' : '#ffffff';
  icon(x + w / 2, y + h / 2);
  ctx.globalAlpha = 1;
}

function arrowIcon(angle) {
  return (cx, cy) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(6, 0); ctx.lineTo(-4, -6); ctx.lineTo(-4, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };
}

function dashIcon(cx, cy) {
  // a small square with speed lines behind it
  ctx.fillRect(cx + 8, cy - 5, 10, 10);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx - 20, cy - 4); ctx.lineTo(cx + 2, cy - 4);
  ctx.moveTo(cx - 12, cy);     ctx.lineTo(cx + 2, cy);
  ctx.moveTo(cx - 20, cy + 4); ctx.lineTo(cx + 2, cy + 4);
  ctx.stroke();
}

function drawHud(off) {
  const hero = game.hero, exit = game.world.exit;

  // --- timer: a bar above the hero, like a health bar ---
  // It starts full and drains over the level's time budget. Empty = you
  // explode.
  const left = clamp(1 - game.time / game.budget, 0, 1);
  const hsx = hero.x + off.x, hsy = hero.y + off.y;
  if (game.state === 'play') {
    const bw = TUNE.heroSize, bh = 2, bx0 = hsx - bw / 2, by0 = hsy - TUNE.heroSize / 2 - 12;
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    ctx.fillRect(bx0, by0, bw, bh);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(bx0, by0, bw * left, bh);
  }

  // --- progress through the zone: one square per level, in the zone hue ---
  const n = game.tiers, s = 6, gapx = 6;
  for (let i = 0; i < n; i++) {
    const x = W / 2 - (n * (s + gapx) - gapx) / 2 + i * (s + gapx);
    ctx.globalAlpha = i === game.tier ? 1 : i < game.tier ? 0.45 : 0.18;
    ctx.fillStyle = game.zone.color;
    ctx.fillRect(x, H - 22, s, s);
  }
  ctx.globalAlpha = 1;

  // --- exit pointer ---
  // a small compass arrow orbiting the hero; fades out as the exit gets close
  const exDist = Math.hypot(exit.x - hero.x, exit.y - hero.y);
  const near = clamp((exDist - 140) / 120, 0, 1);
  if (game.state === 'play' && near > 0) {
    const ang = Math.atan2(exit.y - hero.y, exit.x - hero.x);
    ctx.save();
    ctx.translate(hsx + Math.cos(ang) * 44, hsy + Math.sin(ang) * 44);
    ctx.rotate(ang);
    ctx.globalAlpha = 0.8 * near;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(8, 0); ctx.lineTo(-5, -6); ctx.lineTo(-2, 0); ctx.lineTo(-5, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // --- control hints: keycaps near the hero that fade once used ---
  if (game.state === 'play' && (game.hintMove > 0.02 || game.hintDash > 0.02)) {
    const hx = hero.x + off.x, hy = hero.y + off.y + 70;
    const k = 28, g = 5;
    const a = game.hintMove;
    if (a > 0.02) {
      drawKey(hx - k / 2, hy, k, k, held('up'), a, arrowIcon(-Math.PI / 2));
      drawKey(hx - k / 2 - k - g, hy + k + g, k, k, held('left'), a, arrowIcon(Math.PI));
      drawKey(hx - k / 2, hy + k + g, k, k, held('down'), a, arrowIcon(Math.PI / 2));
      drawKey(hx + k / 2 + g, hy + k + g, k, k, held('right'), a, arrowIcon(0));
    }
    if (game.hintDash > 0.02) {
      const bw = k * 3 + g * 2 + 40;
      drawKey(hx - bw / 2, hy + (k + g) * 2 + 6, bw, k - 4, keys.has('Space'), game.hintDash, dashIcon);
    }
  }

  // --- flash on reaching the exit ---
  if (game.flash > 0) {
    ctx.fillStyle = `rgba(255,255,255,${game.flash * 0.35})`;
    ctx.fillRect(0, 0, W, H);
  }
  // --- red vignette on death ---
  if (game.state === 'dead') {
    const a = 1 - game.stateTime / TUNE.deathTime;
    const g2 = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.75);
    g2.addColorStop(0, 'rgba(255,77,94,0)');
    g2.addColorStop(1, `rgba(255,77,94,${a * 0.35})`);
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, W, H);
  }
}

function render() {
  const off = cameraOffset();
  drawBackground(off);
  drawWorld(off);
  drawHud(off);
  if (game.state === 'intro') drawIntro(off);
}

// --- main loop -------------------------------------------------------------

buildLevel(game.level);
let last = performance.now();
function frame(now) {
  let dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  // fixed sub-steps keep collisions solid at low frame rates
  while (dt > 0) {
    const step = Math.min(dt, 1 / 120);
    update(step);
    dt -= step;
  }
  render();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
