// ---------------------------------------------------------------------------
// Engine: input, hero, health, beacons, collisions, camera, rendering, HUD.
// Enemy behaviors live in behaviors.js; the map lives in world.js.
//
// Other scripts can listen for game events on window, for example
//   window.addEventListener('pdodge:region', e => playMusicFor(e.detail.id))
// Events: dash, hit {hp}, death, respawn {beacon}, beacon {id, region},
//         region {id, name, color, first}
// The current region is always in `game.region`.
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
  maxHp: 3,
  hurtTime: 1.2,        // invulnerable after a hit
  knockback: 520,
  deathTime: 1.1,       // explosion + fade before respawn
  spawnGrace: 1.5,      // invulnerable after respawning
  activeRange: 900,     // enemies further than this off screen pause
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

function emit(type, detail = {}) {
  window.dispatchEvent(new CustomEvent('pdodge:' + type, { detail }));
}

// --- input -----------------------------------------------------------------

const keys = new Set();
let dashQueued = false;
let respawnQueued = false;
const MOVE_KEYS = {
  KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down',
  KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right',
};
window.addEventListener('keydown', (e) => {
  if (MOVE_KEYS[e.code] || e.code === 'Space') e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  if (e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') dashQueued = true;
  if (e.code === 'KeyR') respawnQueued = true;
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
const hexRgb = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));

// --- save: lit beacons, the last one touched, regions visited ----------------

const SAVE_KEY = 'pdodge.save';
function loadSave() {
  try {
    const s = JSON.parse(localStorage.getItem(SAVE_KEY));
    if (s && Array.isArray(s.lit)) return s;
  } catch {}
  return { lit: [START_BEACON], at: START_BEACON, seen: [] };
}
function writeSave() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({
      lit: game.world.beacons.filter(b => b.lit).map(b => b.id),
      at: game.checkpoint.id,
      seen: [...game.seen],
    }));
  } catch {}
}

// --- game state ------------------------------------------------------------

const game = {
  state: 'play',          // play | dead
  stateTime: 0,
  world: null,
  hero: null,
  particles: [],
  fx: [],                 // square fragments / sparks
  trail: [],
  cam: { x: 0, y: 0 },
  zoom: 1,
  shake: 0,
  flash: 0,
  region: null,
  checkpoint: null,
  seen: new Set(),
  glow: [0, 0, 0],
  banner: null,           // { title, sub, color, t, big }
  learnedMove: false,
  learnedDash: false,
  hintMove: 1,
  hintDash: 1,
};

function newGame() {
  const save = loadSave();
  const world = buildWorld();
  for (const b of world.beacons) b.lit = save.lit.includes(b.id) || b.id === START_BEACON;
  game.world = world;
  game.particles = world.particles;
  game.seen = new Set(save.seen);
  game.checkpoint = world.beacons.find(b => b.id === save.at && b.lit) || world.beacons.find(b => b.id === START_BEACON);
  spawnHero();
  game.cam.x = game.hero.x;
  game.cam.y = game.hero.y;
  game.region = regionAt(game.hero.x, game.hero.y);
  game.glow = hexRgb(game.region.glow);
  enterRegion(game.region);
}

function spawnHero() {
  const b = game.checkpoint;
  game.hero = {
    x: b.x, y: b.y + 46, vx: 0, vy: 0,
    dirX: 0, dirY: 1,
    dash: 0, cooldown: 0,
    hp: TUNE.maxHp, hurt: TUNE.spawnGrace,
  };
  game.trail = [];
  game.state = 'play';
  game.stateTime = 0;
}

function enterRegion(r) {
  const first = !game.seen.has(r.id);
  game.seen.add(r.id);
  game.region = r;
  game.zone = r;          // older name, kept so add-on scripts that read it still work
  game.tier = 0;
  if (window.GameAudio && GameAudio.setArea) GameAudio.setArea(r.id);
  game.banner = { title: r.name, sub: first ? 'new region' : '', color: r.color, t: 0, big: first };
  if (first) writeSave();
  emit('region', { id: r.id, name: r.name, color: r.color, first });
}

function particleHitsHero(p, hero) {
  const half = TUNE.heroSize / 2;
  const nx = clamp(p.x, hero.x - half, hero.x + half);
  const ny = clamp(p.y, hero.y - half, hero.y + half);
  const dx = p.x - nx, dy = p.y - ny;
  return dx * dx + dy * dy < p.r * p.r * 0.85;         // slightly forgiving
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

function hurtHero(p) {
  const hero = game.hero;
  hero.hp--;
  hero.hurt = TUNE.hurtTime;
  burst(hero.x, hero.y, 10, p.color, 280);
  if (hero.hp <= 0) {
    game.state = 'dead';
    game.stateTime = 0;
    game.shake = 1;
    burst(hero.x, hero.y, 26, '#ffffff', 420);
    burst(hero.x, hero.y, 8, p.color, 260);
    emit('death');
    return;
  }
  // knock the hero away from what hit it
  const dx = hero.x - p.x, dy = hero.y - p.y, d = Math.hypot(dx, dy) || 1;
  hero.vx = (dx / d) * TUNE.knockback;
  hero.vy = (dy / d) * TUNE.knockback;
  hero.dash = 0;
  game.shake = 0.6;
  emit('hit', { hp: hero.hp });
}

function lightBeacon(b) {
  const first = !b.lit;
  b.lit = true;
  game.checkpoint = b;
  game.hero.hp = TUNE.maxHp;
  if (first) {
    burst(b.x, b.y, 36, b.region.color, 420);
    burst(b.x, b.y, 20, '#ffffff', 300);
    game.flash = 0.6;
    game.banner = { title: 'Beacon lit', sub: 'you will return here if you fall', color: '#ffffff', t: 0, big: false };
    emit('beacon', { id: b.id, region: b.region.id });
  }
  writeSave();
}

// --- update ----------------------------------------------------------------

function moveHero(hero, dt) {
  const half = TUNE.heroSize / 2;
  const { w, h, grid } = game.world;
  const reach = half + Math.max(Math.abs(hero.vx), Math.abs(hero.vy)) * dt + 2;
  const near = grid.query(hero.x - reach, hero.y - reach, hero.x + reach, hero.y + reach);

  hero.x += hero.vx * dt;
  for (const b of near) {
    if (hero.x + half > b.x && hero.x - half < b.x + b.w && hero.y + half > b.y && hero.y - half < b.y + b.h) {
      hero.x = hero.vx > 0 ? b.x - half : b.x + b.w + half;
      hero.vx = 0;
    }
  }
  hero.y += hero.vy * dt;
  for (const b of near) {
    if (hero.x + half > b.x && hero.x - half < b.x + b.w && hero.y + half > b.y && hero.y - half < b.y + b.h) {
      hero.y = hero.vy > 0 ? b.y - half : b.y + b.h + half;
      hero.vy = 0;
    }
  }
  if (hero.x < half) { hero.x = half; hero.vx = 0; }
  if (hero.x > w - half) { hero.x = w - half; hero.vx = 0; }
  if (hero.y < half) { hero.y = half; hero.vy = 0; }
  if (hero.y > h - half) { hero.y = h - half; hero.vy = 0; }
}

function moveParticle(p, dt) {
  const { grid, beacons } = game.world, bd = p.bounds;
  p.x += p.vx * dt;
  p.y += p.vy * dt;
  // enemies never leave their home region (or pen)
  if (p.x < bd.x + p.r) { p.x = bd.x + p.r; p.vx = Math.abs(p.vx); }
  if (p.x > bd.x + bd.w - p.r) { p.x = bd.x + bd.w - p.r; p.vx = -Math.abs(p.vx); }
  if (p.y < bd.y + p.r) { p.y = bd.y + p.r; p.vy = Math.abs(p.vy); }
  if (p.y > bd.y + bd.h - p.r) { p.y = bd.y + bd.h - p.r; p.vy = -Math.abs(p.vy); }
  for (const b of grid.query(p.x - p.r, p.y - p.r, p.x + p.r, p.y + p.r)) {
    const nx = clamp(p.x, b.x, b.x + b.w), ny = clamp(p.y, b.y, b.y + b.h);
    let dx = p.x - nx, dy = p.y - ny;
    const d2 = dx * dx + dy * dy;
    if (d2 >= p.r * p.r) continue;
    const d = Math.sqrt(d2);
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
  // beacon rings are safe ground
  for (const b of beacons) {
    let dx = p.x - b.x, dy = p.y - b.y;
    const min = BEACON_RING + p.r, d2 = dx * dx + dy * dy;
    if (d2 >= min * min) continue;
    const d = Math.sqrt(d2) || 1;
    dx /= d; dy /= d;
    p.x = b.x + dx * min; p.y = b.y + dy * min;
    const dot = p.vx * dx + p.vy * dy;
    if (dot < 0) { p.vx -= 2 * dot * dx; p.vy -= 2 * dot * dy; }
  }
}

function particleActive(p) {
  const hw = W / 2 / game.zoom + TUNE.activeRange, hh = H / 2 / game.zoom + TUNE.activeRange;
  return Math.abs(p.x - game.cam.x) < hw && Math.abs(p.y - game.cam.y) < hh;
}

function update(dt) {
  const hero = game.hero;
  game.stateTime += dt;
  game.shake = Math.max(0, game.shake - dt * 3);
  game.flash = Math.max(0, game.flash - dt * 2.5);
  if (game.banner) game.banner.t += dt;
  game.hintMove = lerp(game.hintMove, game.learnedMove ? 0 : 1, 1 - Math.exp(-dt * 5));
  game.hintDash = lerp(game.hintDash, game.learnedDash ? 0 : 1, 1 - Math.exp(-dt * 5));

  if (respawnQueued) {
    respawnQueued = false;
    if (game.state === 'play') { spawnHero(); emit('respawn', { beacon: game.checkpoint.id }); }
  }

  if (game.state === 'play') {
    let ix = (held('right') ? 1 : 0) - (held('left') ? 1 : 0);
    let iy = (held('down') ? 1 : 0) - (held('up') ? 1 : 0);
    if (ix || iy) {
      const l = Math.hypot(ix, iy);
      ix /= l; iy /= l;
      hero.dirX = ix; hero.dirY = iy;
      game.learnedMove = true;
    }

    hero.cooldown = Math.max(0, hero.cooldown - dt);
    hero.hurt = Math.max(0, hero.hurt - dt);
    if (dashQueued && hero.cooldown <= 0 && hero.dash <= 0) {
      hero.dash = TUNE.dashTime;
      hero.cooldown = TUNE.dashCooldown;
      hero.vx = hero.dirX * TUNE.dashSpeed;
      hero.vy = hero.dirY * TUNE.dashSpeed;
      game.learnedDash = true;
      emit('dash');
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

    const r = regionAt(hero.x, hero.y);
    if (r && r !== game.region) enterRegion(r);

    for (const b of game.world.beacons) {
      if (Math.abs(hero.x - b.x) < 34 && Math.abs(hero.y - b.y) < 34 && (b !== game.checkpoint || hero.hp < TUNE.maxHp || !b.lit)) {
        lightBeacon(b);
      }
    }
  } else {
    dashQueued = false;
  }

  // enemies near the camera keep moving in every state; far ones wait
  for (const p of game.particles) {
    if (!particleActive(p)) continue;
    if (p.behavior.update) p.behavior.update(p, dt, game);
    moveParticle(p, dt);
  }

  if (game.state === 'play') {
    if (hero.dash <= 0 && hero.hurt <= 0) {
      for (const p of game.particles) {
        if (Math.abs(p.x - hero.x) < 60 && Math.abs(p.y - hero.y) < 60 && particleHitsHero(p, hero)) {
          hurtHero(p);
          break;
        }
      }
    }
  } else if (game.state === 'dead' && game.stateTime > TUNE.deathTime) {
    spawnHero();
    game.cam.x = game.hero.x;
    game.cam.y = game.hero.y;
    emit('respawn', { beacon: game.checkpoint.id });
  }

  for (const t of game.trail) t.life -= dt;
  game.trail = game.trail.filter(t => t.life > 0);
  updateFx(dt);

  // background tint eases toward the region the hero is in
  const target = hexRgb(game.region.glow), kg = 1 - Math.exp(-dt * 2);
  game.glow = game.glow.map((c, i) => lerp(c, target[i], kg));

  // camera: ease toward a point slightly ahead of the hero
  if (game.state === 'play') {
    const tx = hero.x + hero.vx * 0.18, ty = hero.y + hero.vy * 0.18;
    const k = 1 - Math.exp(-dt * 6);
    game.cam.x = lerp(game.cam.x, tx, k);
    game.cam.y = lerp(game.cam.y, ty, k);
  }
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
  const [r, g0, b] = game.glow.map(Math.round);
  const g = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.max(W, H) * 0.7);
  g.addColorStop(0, `rgb(${r},${g0},${b})`);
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

function drawBeacon(b, t) {
  const color = b.region.color;
  ctx.save();
  ctx.translate(b.x, b.y);
  // the safe ring
  ctx.strokeStyle = b.lit ? color : 'rgba(255,255,255,0.4)';
  ctx.globalAlpha = b.lit ? 0.22 : 0.12;
  ctx.setLineDash([6, 10]);
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(0, 0, BEACON_RING, 0, TAU); ctx.stroke();
  ctx.setLineDash([]);
  if (b.lit) {
    const pulse = 0.5 + 0.5 * Math.sin(t * 2.5);
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 90);
    glow.addColorStop(0, `rgba(255,255,255,${0.14 + pulse * 0.06})`);
    glow.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.globalAlpha = 1;
    ctx.fillStyle = glow;
    ctx.fillRect(-90, -90, 180, 180);
  }
  // the beacon itself: a diamond, hollow until lit
  ctx.rotate(Math.PI / 4 + (b.lit ? t * 0.6 : 0));
  ctx.globalAlpha = 1;
  ctx.lineWidth = 2;
  ctx.strokeStyle = b.lit ? '#ffffff' : 'rgba(255,255,255,0.45)';
  ctx.strokeRect(-11, -11, 22, 22);
  if (b.lit) {
    ctx.fillStyle = color;
    ctx.fillRect(-6, -6, 12, 12);
  }
  if (b === game.checkpoint) {
    ctx.globalAlpha = 0.6;
    ctx.strokeRect(-18, -18, 36, 36);
  }
  ctx.restore();
}

function drawWorld(off) {
  const { grid, beacons } = game.world;
  const hero = game.hero;
  const z = game.zoom;
  const vx0 = -off.x / z, vy0 = -off.y / z, vx1 = vx0 + W / z, vy1 = vy0 + H / z;
  const onScreen = (x, y, m) => x > vx0 - m && x < vx1 + m && y > vy0 - m && y < vy1 + m;
  ctx.save();
  ctx.translate(off.x, off.y);
  ctx.scale(z, z);

  // world edge
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, game.world.w, game.world.h);

  // blocks
  for (const b of grid.query(vx0, vy0, vx1, vy1)) {
    if (b.void) {
      ctx.fillStyle = '#000000';
      ctx.fillRect(b.x, b.y, b.w, b.h);
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 2;
      ctx.strokeRect(b.x, b.y, b.w, b.h);
      continue;
    }
    ctx.fillStyle = b.pen ? 'rgba(255,255,255,0.1)' : 'rgba(255,255,255,0.05)';
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.lineWidth = 1;
    ctx.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1);
  }

  const t = performance.now() / 1000;
  for (const b of beacons) if (onScreen(b.x, b.y, 200)) drawBeacon(b, t);

  // enemies
  for (const p of game.particles) {
    if (!onScreen(p.x, p.y, 70)) continue;
    if (p.behavior.draw) p.behavior.draw(ctx, p, p.color);
    else drawBlob(ctx, p.x, p.y, p.r, p.color);
  }

  // dash trail
  const size = TUNE.heroSize;
  for (const tr of game.trail) {
    ctx.globalAlpha = (tr.life / 0.3) * 0.35;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(tr.x - size / 2, tr.y - size / 2, size, size);
  }
  ctx.globalAlpha = 1;

  // hero: the fill level is the dash meter; it blinks while invulnerable
  const blink = hero.hurt > 0 && Math.floor(hero.hurt * 14) % 2 === 0;
  if (game.state === 'play' && !blink) {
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

const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

function drawMinimap() {
  const size = 168, m = 18, x0 = W - size - m, y0 = H - size - m;
  const s = size / game.world.w, cell = REGION_SIZE * s;
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.85)';
  for (const r of REGIONS) ctx.fillRect(x0 + r.cell[0] * cell - 4, y0 + r.cell[1] * cell - 4, cell + 8, cell + 8);
  for (const r of REGIONS) {
    const rx = x0 + r.cell[0] * cell, ry = y0 + r.cell[1] * cell;
    const seen = game.seen.has(r.id);
    ctx.globalAlpha = seen ? 0.22 : 0.06;
    ctx.fillStyle = seen ? r.color : '#ffffff';
    ctx.fillRect(rx, ry, cell, cell);
    ctx.globalAlpha = seen ? 0.5 : 0.15;
    ctx.strokeStyle = seen ? r.color : '#ffffff';
    ctx.lineWidth = 1;
    ctx.strokeRect(rx + 0.5, ry + 0.5, cell - 1, cell - 1);
  }
  ctx.globalAlpha = 1;
  for (const b of game.world.beacons) {
    if (!b.lit && !game.seen.has(b.region.id)) continue;
    const bx = x0 + b.x * s, by = y0 + b.y * s;
    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate(Math.PI / 4);
    if (b.lit) { ctx.fillStyle = '#ffffff'; ctx.fillRect(-2.5, -2.5, 5, 5); }
    else { ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.strokeRect(-2.5, -2.5, 5, 5); }
    ctx.restore();
  }
  const hero = game.hero;
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = '#ffffff';
  ctx.shadowBlur = 6;
  ctx.fillRect(x0 + hero.x * s - 2, y0 + hero.y * s - 2, 4, 4);
  ctx.restore();
}

function drawHud(off) {
  const hero = game.hero;
  const hsx = hero.x + off.x, hsy = hero.y + off.y;

  // --- health: three pips above the hero ---
  if (game.state === 'play') {
    const n = TUNE.maxHp, s = 5, gap = 4, total = n * s + (n - 1) * gap;
    for (let i = 0; i < n; i++) {
      const x = hsx - total / 2 + i * (s + gap), y = hsy - TUNE.heroSize / 2 - 14;
      if (i < hero.hp) { ctx.fillStyle = '#ffffff'; ctx.fillRect(x, y, s, s); }
      else { ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, s - 1, s - 1); }
    }
  }

  // --- region / beacon banner, top center ---
  const bn = game.banner;
  if (bn && bn.t < 3.2) {
    const a = clamp(bn.t / 0.4, 0, 1) * clamp((3.2 - bn.t) / 0.8, 0, 1);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = a;
    ctx.fillStyle = bn.color;
    ctx.font = `600 ${bn.big ? 22 : 15}px ${FONT}`;
    ctx.letterSpacing = bn.big ? '10px' : '6px';
    ctx.fillText(bn.title.toUpperCase(), W / 2, 58);
    ctx.letterSpacing = '0px';
    if (bn.sub) {
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.font = `300 13px ${FONT}`;
      ctx.fillText(bn.sub, W / 2, 86);
    }
    ctx.globalAlpha = 1;
  }

  drawMinimap();

  // --- control hints: keycaps near the hero that fade once used ---
  if (game.state === 'play' && (game.hintMove > 0.02 || game.hintDash > 0.02)) {
    const hx = hsx, hy = hsy + 70;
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

  if (game.flash > 0) {
    ctx.fillStyle = `rgba(255,255,255,${game.flash * 0.35})`;
    ctx.fillRect(0, 0, W, H);
  }
  // red edge when hurt or dying
  const hurtA = game.state === 'dead' ? 1 : hero.hp < TUNE.maxHp ? clamp(hero.hurt - (TUNE.hurtTime - 0.5), 0, 0.5) * 2 : 0;
  if (hurtA > 0) {
    const g2 = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.75);
    g2.addColorStop(0, 'rgba(255,77,94,0)');
    g2.addColorStop(1, `rgba(255,77,94,${hurtA * 0.35})`);
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, W, H);
  }
  // fade to black and back around a respawn
  if (game.state === 'dead') {
    const a = clamp((game.stateTime - (TUNE.deathTime - 0.35)) / 0.35, 0, 1);
    if (a > 0) { ctx.fillStyle = `rgba(0,0,0,${a})`; ctx.fillRect(0, 0, W, H); }
  } else if (game.stateTime < 0.3) {
    ctx.fillStyle = `rgba(0,0,0,${1 - game.stateTime / 0.3})`;
    ctx.fillRect(0, 0, W, H);
  }
}

function render() {
  const off = cameraOffset();
  drawBackground(off);
  drawWorld(off);
  drawHud(off);
}

// --- main loop -------------------------------------------------------------

newGame();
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
