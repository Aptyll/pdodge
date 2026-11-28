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
  heroRadius: 11,       // the player collides as a circle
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
  if (e.code === 'Space') dashQueued = true;           // Shift is the grapple (movement.js)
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
  clock: 0,               // simulation time, drives props like wind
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
    dash: 0, cooldown: 0, flow: 0, rope: null,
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
  const r = p.r * 0.92 + TUNE.heroRadius * 0.8;          // slightly forgiving
  const dx = p.x - hero.x, dy = p.y - hero.y;
  return dx * dx + dy * dy < r * r;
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
    burst(hero.x, hero.y, 26, PLAYER_BODY, 420);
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
  const r = TUNE.heroRadius;
  const { w, h, grid } = game.world;
  hero.x += hero.vx * dt;
  hero.y += hero.vy * dt;
  // push out of any slab and slide along it
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const b of grid.query(hero.x - r, hero.y - r, hero.x + r, hero.y + r)) {
      const c = circlePoly(hero.x, hero.y, r, b);
      if (!c) continue;
      hero.x += c.nx * c.depth;
      hero.y += c.ny * c.depth;
      if (b.bouncy) Movement.spring(hero, c);
      else {
        const into = hero.vx * c.nx + hero.vy * c.ny;
        if (into < 0) { hero.vx -= into * c.nx; hero.vy -= into * c.ny; }
      }
      moved = true;
    }
    if (!moved) break;
  }
  if (hero.x < r) { hero.x = r; hero.vx = 0; }
  if (hero.x > w - r) { hero.x = w - r; hero.vx = 0; }
  if (hero.y < r) { hero.y = r; hero.vy = 0; }
  if (hero.y > h - r) { hero.y = h - r; hero.vy = 0; }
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
    const c = circlePoly(p.x, p.y, p.r, b);
    if (!c) continue;
    p.x += c.nx * c.depth;
    p.y += c.ny * c.depth;
    const dot = p.vx * c.nx + p.vy * c.ny;
    if (dot < 0) { p.vx -= 2 * dot * c.nx; p.vy -= 2 * dot * c.ny; }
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
  game.clock += dt;
  Movement.tick(dt);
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
    }
    const env = Movement.before(hero, dt, game.clock);
    if (hero.dash <= 0) Movement.integrate(hero, dt, ix, iy, env);
    hero.flow = Math.max(0, hero.flow - dt);
    moveHero(hero, dt);
    Movement.after(hero, dt);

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
  // and pull back a little at high speed so you can see where you're going
  if (game.state === 'play') {
    const tx = hero.x + hero.vx * 0.18, ty = hero.y + hero.vy * 0.18;
    const k = 1 - Math.exp(-dt * 6);
    game.cam.x = lerp(game.cam.x, tx, k);
    game.cam.y = lerp(game.cam.y, ty, k);
    const fast = clamp((Math.hypot(hero.vx, hero.vy) - 450) / 900, 0, 1);
    game.zoom = lerp(game.zoom, 1 - fast * 0.14, 1 - Math.exp(-dt * (fast > 0 ? 2 : 1.2)));
  }

  if (window.Bow) Bow.update(dt);         // bow, arrows and the class animation (bow.js)
}

// --- render ----------------------------------------------------------------

const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
const HUD_TEAL = '#2fe0c0';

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
    cx, cy,
  };
}

// Stable pseudo-random number for a grid cell, for the parallax layers.
function hash2(i, j, seed) {
  let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(seed, 982451653)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function fillPoly(pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
}

// Big faint shapes that drift slower than the world, for depth.
const PARALLAX = [
  { depth: 0.25, cell: 520, seed: 1, chance: 0.55, color: 'rgba(5,10,24,0.32)', min: 60, max: 210, kind: 'diamond' },
  { depth: 0.5, cell: 1100, seed: 2, chance: 0.5, color: 'rgba(150,180,235,0.035)', min: 300, max: 800, kind: 'slab' },
  { depth: 0.7, cell: 900, seed: 3, chance: 0.4, color: 'rgba(4,8,20,0.28)', min: 200, max: 520, kind: 'slab' },
];

function drawBackground(off) {
  const [r, g0, b] = game.glow.map(Math.round);
  const g = ctx.createRadialGradient(W / 2, H * 0.45, 0, W / 2, H * 0.45, Math.max(W, H) * 0.75);
  g.addColorStop(0, `rgb(${r},${g0},${b})`);
  g.addColorStop(1, '#0f172b');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  const z = game.zoom;
  for (const L of PARALLAX) {
    const lx = off.cx * L.depth, ly = off.cy * L.depth;
    const hw = W / 2 / z + L.max, hh = H / 2 / z + L.max;
    ctx.fillStyle = L.color;
    for (let i = Math.floor((lx - hw) / L.cell); i <= Math.floor((lx + hw) / L.cell); i++) {
      for (let j = Math.floor((ly - hh) / L.cell); j <= Math.floor((ly + hh) / L.cell); j++) {
        if (hash2(i, j, L.seed) > L.chance) continue;
        const px = (i + hash2(i, j, L.seed + 10)) * L.cell, py = (j + hash2(i, j, L.seed + 20)) * L.cell;
        const size = L.min + hash2(i, j, L.seed + 30) * (L.max - L.min);
        const sx = W / 2 + (px - lx) * z, sy = H / 2 + (py - ly) * z;
        ctx.save();
        ctx.translate(sx, sy);
        if (L.kind === 'diamond') {
          ctx.rotate(Math.PI / 4);
          ctx.fillRect(-size / 2 * z, -size / 2 * z, size * z, size * z);
        } else {
          ctx.rotate((hash2(i, j, L.seed + 40) - 0.5) * 1.6);
          ctx.fillRect(-size / 2 * z, -size / 5 * z, size * z, size / 2.5 * z);
        }
        ctx.restore();
      }
    }
  }
}

function drawSlab(b) {
  if (b.void) {
    fillPoly(b.pts);
    ctx.fillStyle = '#070b16';
    ctx.fill();
    return;
  }
  if (!b.accent) {
    const r = regionAt(b.x + b.w / 2, b.y + b.h / 2) || REGIONS[0];
    b.accent = r.color;
  }
  fillPoly(b.pts);
  ctx.fillStyle = '#0a1120';
  ctx.fill();
  ctx.strokeStyle = b.pen || b.bouncy ? b.accent : 'rgba(140,175,235,0.12)';
  ctx.globalAlpha = b.pen ? 0.45 : 1;
  ctx.lineWidth = b.bouncy ? 3 : 1.5;
  ctx.stroke();
  ctx.globalAlpha = 1;

  // crystals along the edges
  ctx.fillStyle = b.accent;
  b.crystals.forEach((c, k) => {
    const cos = Math.cos(c.ang), sin = Math.sin(c.ang), base = c.size * 0.38;
    ctx.globalAlpha = k % 3 === 0 ? 0.55 : 0.95;
    ctx.beginPath();
    ctx.moveTo(c.x + cos * c.size, c.y + sin * c.size);
    ctx.lineTo(c.x - sin * base, c.y + cos * base);
    ctx.lineTo(c.x + sin * base, c.y - cos * base);
    ctx.closePath();
    ctx.fill();
  });
  ctx.globalAlpha = 1;
}

function drawBeacon(b, t) {
  const color = b.region.color;
  ctx.save();
  ctx.translate(b.x, b.y);
  // the safe ring
  ctx.strokeStyle = b.lit ? color : 'rgba(200,220,255,0.5)';
  ctx.globalAlpha = b.lit ? 0.3 : 0.14;
  ctx.setLineDash([4, 14]);
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(0, 0, BEACON_RING, 0, TAU); ctx.stroke();
  ctx.setLineDash([]);
  if (b.lit) {
    const pulse = 0.5 + 0.5 * Math.sin(t * 2.5);
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 110);
    glow.addColorStop(0, color);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = 0.16 + pulse * 0.08;
    ctx.fillStyle = glow;
    ctx.fillRect(-110, -110, 220, 220);
  }
  // the beacon itself: a tall crystal, hollow until lit
  ctx.globalAlpha = 1;
  const bob = b.lit ? Math.sin(t * 2) * 3 : 0;
  ctx.beginPath();
  ctx.moveTo(0, -26 + bob); ctx.lineTo(10, 0 + bob); ctx.lineTo(0, 14 + bob); ctx.lineTo(-10, 0 + bob);
  ctx.closePath();
  ctx.lineWidth = 2;
  if (b.lit) { ctx.fillStyle = color; ctx.fill(); }
  ctx.strokeStyle = b.lit ? '#ffffff' : 'rgba(200,220,255,0.5)';
  ctx.stroke();
  if (b === game.checkpoint) {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(0, -40 + bob); ctx.lineTo(4, -35 + bob); ctx.lineTo(0, -30 + bob); ctx.lineTo(-4, -35 + bob);
    ctx.closePath();
    ctx.fill();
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

  const t = performance.now() / 1000, view = { x0: vx0, y0: vy0, x1: vx1, y1: vy1 };
  Movement.drawGround(ctx, view, game.clock);
  for (const b of grid.query(vx0 - 30, vy0 - 30, vx1 + 30, vy1 + 30)) drawSlab(b);
  Movement.drawObjects(ctx, view, t, hero);

  for (const b of beacons) if (onScreen(b.x, b.y, 200)) drawBeacon(b, t);

  // enemies
  for (const p of game.particles) {
    if (!onScreen(p.x, p.y, 70)) continue;
    if (p.behavior.draw) p.behavior.draw(ctx, p, p.color);
    else drawShard(ctx, p.x, p.y, p.r, p.color);
  }

  // dash trail: fading teal sparks (the classes in player.js draw their own)
  ctx.fillStyle = HUD_TEAL;
  if (!window.Heroes) for (const tr of game.trail) {
    const s = 3 + (tr.life / 0.3) * 6;
    ctx.globalAlpha = (tr.life / 0.3) * 0.5;
    ctx.save();
    ctx.translate(tr.x, tr.y);
    ctx.rotate(Math.PI / 4);
    ctx.fillRect(-s / 2, -s / 2, s, s);
    ctx.restore();
  }
  ctx.globalAlpha = 1;

  // the player blinks while invulnerable
  const blink = hero.hurt > 0 && Math.floor(hero.hurt * 14) % 2 === 0;
  if (game.state === 'play' && !blink) {
    const speed = Math.hypot(hero.vx, hero.vy);
    if (speed > 20) hero.face = Math.atan2(hero.vy, hero.vx);
    else if (hero.face === undefined) hero.face = Math.atan2(hero.dirY, hero.dirX);
    drawPlayer(ctx, {
      x: hero.x, y: hero.y, angle: hero.face,
      speed01: Math.min(speed / TUNE.dashSpeed, 1),
      dashing: hero.dash > 0,
      ready01: 1 - hero.cooldown / TUNE.dashCooldown,
      time: t,
      accent: game.region.color,
    });
  }

  if (window.Bow) Bow.drawWorld(ctx);     // arrows

  // fragments
  for (const f of game.fx) {
    ctx.save();
    ctx.translate(f.x, f.y);
    ctx.rotate(f.rot);
    ctx.globalAlpha = clamp(f.life * 2, 0, 1);
    ctx.fillStyle = f.color;
    ctx.beginPath();
    ctx.moveTo(f.size * 0.7, 0); ctx.lineTo(-f.size * 0.4, -f.size * 0.4); ctx.lineTo(-f.size * 0.4, f.size * 0.4);
    ctx.closePath();
    ctx.fill();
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
  roundRect(x, y, w, h, 4);
  if (pressed) { ctx.fillStyle = '#ffffff'; ctx.fill(); }
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = ctx.strokeStyle = pressed ? '#0f172b' : '#ffffff';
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

// a small arrow with speed lines behind it
function dashIcon(cx, cy) {
  ctx.beginPath();
  ctx.moveTo(cx + 18, cy); ctx.lineTo(cx + 8, cy - 6); ctx.lineTo(cx + 8, cy + 6);
  ctx.closePath();
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx - 20, cy - 4); ctx.lineTo(cx + 2, cy - 4);
  ctx.moveTo(cx - 12, cy);     ctx.lineTo(cx + 4, cy);
  ctx.moveTo(cx - 20, cy + 4); ctx.lineTo(cx + 2, cy + 4);
  ctx.stroke();
}

function diamondAt(x, y, s) {
  ctx.beginPath();
  ctx.moveTo(x, y - s); ctx.lineTo(x + s, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s, y);
  ctx.closePath();
}

function drawMinimap() {
  const size = 156, m = 20, x0 = W - size - m, y0 = H - size - m;
  const s = size / game.world.w, cell = REGION_SIZE * s;
  ctx.save();
  for (const r of REGIONS) {
    const rx = x0 + r.cell[0] * cell, ry = y0 + r.cell[1] * cell;
    const seen = game.seen.has(r.id);
    ctx.fillStyle = 'rgba(8,13,26,0.85)';
    ctx.fillRect(rx, ry, cell, cell);
    if (seen) {
      ctx.globalAlpha = 0.16;
      ctx.fillStyle = r.color;
      ctx.fillRect(rx, ry, cell, cell);
    }
    ctx.globalAlpha = seen ? 0.6 : 0.15;
    ctx.strokeStyle = seen ? r.color : '#c8dcff';
    ctx.lineWidth = 1;
    ctx.strokeRect(rx + 0.5, ry + 0.5, cell - 1, cell - 1);
    ctx.globalAlpha = 1;
  }
  for (const b of game.world.beacons) {
    if (!b.lit && !game.seen.has(b.region.id)) continue;
    diamondAt(x0 + b.x * s, y0 + b.y * s, 3);
    if (b.lit) { ctx.fillStyle = b.region.color; ctx.fill(); }
    else { ctx.strokeStyle = 'rgba(200,220,255,0.6)'; ctx.lineWidth = 1; ctx.stroke(); }
  }
  const hero = game.hero;
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = '#ffffff';
  ctx.shadowBlur = 6;
  diamondAt(x0 + hero.x * s, y0 + hero.y * s, 3);
  ctx.fill();
  ctx.restore();
}

// Health and dash energy, bottom center: segmented bars with labels.
function drawBars() {
  const hero = game.hero;
  const seg = 78, gap = 6, n = TUNE.maxHp, barW = n * seg + (n - 1) * gap;
  const x0 = W / 2 - barW / 2 - 20, y0 = H - 54;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `700 13px ${FONT}`;

  // health
  ctx.fillStyle = '#ffffff';
  diamondAt(x0 - 16, y0, 5);
  ctx.fill();
  for (let i = 0; i < n; i++) {
    const full = game.state === 'play' && i < hero.hp;
    ctx.fillStyle = full ? '#ffffff' : 'rgba(200,220,255,0.12)';
    ctx.fillRect(x0 + i * (seg + gap), y0 - 4, seg, 8);
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillText(`${game.state === 'play' ? hero.hp : 0} / ${n}`, x0 + barW + 12, y0);

  // dash energy
  const ready = game.state === 'play' ? 1 - hero.cooldown / TUNE.dashCooldown : 0;
  const y1 = y0 + 22;
  ctx.fillStyle = HUD_TEAL;
  ctx.beginPath();
  ctx.moveTo(x0 - 16, y1 - 5); ctx.lineTo(x0 - 11, y1 + 3); ctx.lineTo(x0 - 21, y1 + 3);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(47,224,192,0.15)';
  ctx.fillRect(x0, y1 - 3, barW, 6);
  ctx.fillStyle = HUD_TEAL;
  ctx.fillRect(x0, y1 - 3, barW * ready, 6);
  ctx.fillText(ready >= 1 ? 'DASH' : '…', x0 + barW + 12, y1);

  // ability key
  const kx = x0 + barW + 66, ky = y0 - 12, ks = 34;
  ctx.globalAlpha = 0.35 + 0.65 * ready;
  ctx.fillStyle = HUD_TEAL;
  ctx.fillRect(kx, ky, ks, ks);
  ctx.fillStyle = ctx.strokeStyle = '#0f172b';
  dashIcon(kx + ks / 2 - 1, ky + ks / 2);
  ctx.globalAlpha = 1;
  ctx.fillStyle = 'rgba(200,220,255,0.75)';
  ctx.font = `700 9px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.fillText('SPACE', kx + ks / 2, ky + ks + 9);

  // grapple key: lit when a post is in reach or you're swinging
  const gx = kx + ks + 12, live = game.state === 'play' && (hero.rope || Movement.target);
  ctx.globalAlpha = live ? 1 : 0.35;
  ctx.fillStyle = HUD_TEAL;
  ctx.fillRect(gx, ky, ks, ks);
  ctx.strokeStyle = ctx.fillStyle = '#0f172b';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(gx + 9, ky + 25); ctx.lineTo(gx + 23, ky + 11);
  ctx.stroke();
  diamondAt(gx + 24, ky + 10, 4);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = 'rgba(200,220,255,0.75)';
  ctx.fillText('SHIFT', gx + ks / 2, ky + ks + 9);
}

// Region and beacon count, top center.
function drawTopBar() {
  const r = game.region, beacons = game.world.beacons;
  const lit = beacons.filter(b => b.lit).length;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `700 13px ${FONT}`;
  const y = 22, label = r.name.toUpperCase(), count = `${lit} / ${beacons.length}`;
  ctx.letterSpacing = '2px';
  const w1 = ctx.measureText(label).width, w2 = ctx.measureText(count).width;
  const total = 16 + w1 + 40 + 16 + w2;
  let x = W / 2 - total / 2;
  ctx.fillStyle = r.color;
  diamondAt(x + 5, y, 5);
  ctx.fill();
  ctx.fillText(label, x + 16, y);
  x += 16 + w1 + 40;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(x + 5, y - 8); ctx.lineTo(x + 10, y); ctx.lineTo(x + 5, y + 5); ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
  ctx.fillText(count, x + 16, y);
  ctx.letterSpacing = '0px';
}

function drawHud(off) {
  const hero = game.hero;
  const hsx = hero.x * game.zoom + off.x, hsy = hero.y * game.zoom + off.y;

  // --- big region / beacon banner ---
  const bn = game.banner;
  if (bn && bn.t < 3.2) {
    const a = clamp(bn.t / 0.4, 0, 1) * clamp((3.2 - bn.t) / 0.8, 0, 1);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = a;
    ctx.fillStyle = bn.color;
    ctx.font = `700 ${bn.big ? 30 : 17}px ${FONT}`;
    ctx.letterSpacing = bn.big ? '14px' : '6px';
    ctx.fillText(bn.title.toUpperCase(), W / 2, H * 0.2);
    ctx.letterSpacing = '0px';
    if (bn.sub) {
      ctx.fillStyle = 'rgba(210,225,255,0.75)';
      ctx.font = `400 13px ${FONT}`;
      ctx.fillText(bn.sub, W / 2, H * 0.2 + 32);
    }
    ctx.globalAlpha = 1;
  }

  drawTopBar();
  drawBars();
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
    ctx.fillStyle = `rgba(220,240,255,${game.flash * 0.3})`;
    ctx.fillRect(0, 0, W, H);
  }
  // magenta edge when hurt or dying
  const hurtA = game.state === 'dead' ? 1 : hero.hp < TUNE.maxHp ? clamp(hero.hurt - (TUNE.hurtTime - 0.5), 0, 0.5) * 2 : 0;
  if (hurtA > 0) {
    const g2 = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.75);
    g2.addColorStop(0, 'rgba(255,61,139,0)');
    g2.addColorStop(1, `rgba(255,61,139,${hurtA * 0.3})`);
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, W, H);
  }
  // fade to black and back around a respawn
  if (game.state === 'dead') {
    const a = clamp((game.stateTime - (TUNE.deathTime - 0.35)) / 0.35, 0, 1);
    if (a > 0) { ctx.fillStyle = `rgba(6,10,20,${a})`; ctx.fillRect(0, 0, W, H); }
  } else if (game.stateTime < 0.3) {
    ctx.fillStyle = `rgba(6,10,20,${1 - game.stateTime / 0.3})`;
    ctx.fillRect(0, 0, W, H);
  }
}

function render() {
  const off = cameraOffset();
  drawBackground(off);
  drawWorld(off);
  drawHud(off);
  if (window.Bow) Bow.drawHud(ctx, off);                // reticle and aim guide
  if (window.ClassSelect) ClassSelect.render(ctx);      // class select overlay
}

// --- main loop -------------------------------------------------------------

newGame();
let last = performance.now();
function frame(now) {
  let dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  // pause.js freezes the simulation; rendering continues under the menu
  if (window.PauseMenu && PauseMenu.paused) dt = 0;
  if (window.ClassSelect && ClassSelect.active) dt = 0;   // frozen behind the class select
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
