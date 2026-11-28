// ---------------------------------------------------------------------------
// Zones, particle behaviors and the level recipe.
//
// Design rules this file encodes:
//   * COLOR = PLACE. Every zone has exactly one hue and every particle in the
//     zone is drawn in it. Color tells you where you are, never what a
//     particle does.
//   * SHAPE + MOTION = KIND. Particle types differ by silhouette (tail,
//     pupil, hollow core, soft body) and by how they move.
//   * Each zone introduces one new kind, shown in an in-world intro scene,
//     then mixes it with everything met before.
//
// A behavior is a plain object:
//   name, hint            shown in the intro scene for the kind
//   stage(p, rng)         optional, tweak the particle staged for the intro scene
//   density               how many of these a "unit" of difficulty spawns
//   spawn(p, rng, level)  set p.r, p.vx, p.vy (and any custom fields)
//   update(p, dt, game)   optional, runs every frame before movement.
//                         game.hero = {x, y, vx, vy}
//   draw(ctx, p, color)   optional, replaces the default glowing circle
//   sounds                optional, { mode: sfxName }: played (positionally)
//                         when p.mode changes to that mode. See sfx.js.
//
// To add a new enemy: add a behavior here, then add a zone that introduces it.
// ---------------------------------------------------------------------------

const TAU = Math.PI * 2;

// Default look: solid circle with a soft halo.
function drawBlob(ctx, x, y, r, color) {
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.14;
  ctx.beginPath(); ctx.arc(x, y, r * 2.1, 0, TAU); ctx.fill();
  ctx.globalAlpha = 1;
  ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
}

const Behaviors = {
  // Plain circle. Straight lines, bounces off everything.
  drift: {
    name: 'Drifter',
    hint: 'Moves in straight lines. Bounces off everything.',
    density: 3,
    spawn(p, rng, level) {
      const angle = rng() * TAU;
      const speed = 70 + rng() * (90 + level * 6);
      p.r = 6 + rng() * 9;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed;
    },
  },

  // Small circle with a tail. Fast, snakes along a wavy path.
  weave: {
    name: 'Weaver',
    hint: 'Fast, and never travels straight.',
    density: 1.2,
    spawn(p, rng, level) {
      const angle = rng() * TAU, speed = 170 + rng() * 60 + level * 4;
      p.r = 5;
      p.phase = rng() * TAU;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed;
    },
    update(p, dt) {
      p.phase += dt * 5;
      const turn = Math.cos(p.phase) * 3.2 * dt;         // rotate the heading
      const c = Math.cos(turn), s = Math.sin(turn);
      const vx = p.vx * c - p.vy * s;
      p.vy = p.vx * s + p.vy * c;
      p.vx = vx;
    },
    draw(ctx, p, color) {
      const s = Math.hypot(p.vx, p.vy) || 1;
      ctx.strokeStyle = color;
      ctx.lineCap = 'round';
      ctx.lineWidth = p.r * 1.2;
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - (p.vx / s) * 22, p.y - (p.vy / s) * 22);
      ctx.stroke();
      drawBlob(ctx, p.x, p.y, p.r, color);
    },
  },

  // Soft body around a solid core. Drifts slowly, swells and shrinks.
  pulse: {
    name: 'Bloom',
    hint: 'Slow, but swells to three times its size.',
    density: 1,
    spawn(p, rng) {
      const angle = rng() * TAU, speed = 30 + rng() * 40;
      p.baseR = 9 + rng() * 5;
      p.r = p.baseR;
      p.phase = rng() * TAU;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed;
    },
    update(p, dt) {
      p.phase += dt * 1.6;
      const swell = Math.max(0, Math.sin(p.phase));      // rests small, then blooms
      p.r = p.baseR * (1 + swell * swell * 1.8);
    },
    draw(ctx, p, color) {
      ctx.fillStyle = ctx.strokeStyle = color;
      ctx.globalAlpha = 0.45;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r - 0.75, 0, TAU); ctx.stroke();
      ctx.beginPath(); ctx.arc(p.x, p.y, p.baseR * 0.55, 0, TAU); ctx.fill();
    },
  },

  // Circle with a pupil that watches the hero. Slowly homes in when in range.
  seek: {
    name: 'Watcher',
    hint: 'Follows you once you get close.',
    density: 0.6,
    spawn(p, rng) {
      const angle = rng() * TAU;
      p.r = 9;
      p.lookX = 1; p.lookY = 0;
      p.vx = Math.cos(angle) * 60;
      p.vy = Math.sin(angle) * 60;
    },
    update(p, dt, game) {
      const dx = game.hero.x - p.x, dy = game.hero.y - p.y;
      const d = Math.hypot(dx, dy) || 1;
      p.lookX = dx / d; p.lookY = dy / d;
      if (d > 520) return;
      p.vx += p.lookX * 260 * dt;
      p.vy += p.lookY * 260 * dt;
      const s = Math.hypot(p.vx, p.vy), max = 175;
      if (s > max) { p.vx *= max / s; p.vy *= max / s; }
    },
    draw(ctx, p, color) {
      drawBlob(ctx, p.x, p.y, p.r, color);
      ctx.fillStyle = '#000000';
      ctx.globalAlpha = 0.8;
      ctx.beginPath();
      ctx.arc(p.x + p.lookX * p.r * 0.4, p.y + p.lookY * p.r * 0.4, p.r * 0.38, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 1;
    },
  },

  // Hollow ring. Sits still, then an outer ring closes in and it lunges at
  // where the hero was. Dodge sideways.
  charge: {
    name: 'Striker',
    hint: 'Waits, winds up, then lunges. Sidestep it.',
    density: 0.6,
    spawn(p, rng) {
      p.r = 10;
      p.vx = 0; p.vy = 0;
      p.mode = 'idle';            // idle -> windup -> lunge -> idle
      p.timer = rng() * 1.5;
    },
    stage(p) { p.timer = 0; },   // in its intro, wind up straight away
    sounds: { windup: 'windup' },
    update(p, dt, game) {
      p.timer -= dt;
      if (p.mode === 'idle') {
        const brake = Math.exp(-4 * dt);
        p.vx *= brake; p.vy *= brake;
        const d = Math.hypot(game.hero.x - p.x, game.hero.y - p.y);
        if (p.timer <= 0 && d < 420) { p.mode = 'windup'; p.timer = 0.7; }
      } else if (p.mode === 'windup') {
        p.vx = 0; p.vy = 0;
        if (p.timer <= 0) {
          const dx = game.hero.x - p.x, dy = game.hero.y - p.y;
          const d = Math.hypot(dx, dy) || 1;
          p.vx = (dx / d) * 620; p.vy = (dy / d) * 620;
          p.mode = 'lunge'; p.timer = 0.55;
        }
      } else if (p.timer <= 0) {
        p.mode = 'idle'; p.timer = 1.2;
      }
    },
    draw(ctx, p, color) {
      drawBlob(ctx, p.x, p.y, p.r, color);
      ctx.fillStyle = '#08080b';
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 0.45, 0, TAU); ctx.fill();
      if (p.mode === 'windup') {
        const t = p.timer / 0.7;                          // 1 -> 0
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = 1 - t * 0.6;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r + 4 + t * 30, 0, TAU); ctx.stroke();
        ctx.globalAlpha = 1;
      }
    },
  },
};

// One hue per zone. `glow` is the same hue, almost black, used to tint the
// background. `introduces` is the particle kind this zone teaches.
const ZONES = [
  { name: 'Ember',   color: '#ff4d5e', glow: '#1e1013', introduces: 'drift'  },
  { name: 'Current', color: '#3dd6f5', glow: '#0d1a1f', introduces: 'weave'  },
  { name: 'Bloom',   color: '#a66bff', glow: '#161020', introduces: 'pulse'  },
  { name: 'Hunt',    color: '#ff9f43', glow: '#1f160d', introduces: 'seek'   },
  { name: 'Storm',   color: '#ffe14d', glow: '#1c1a0c', introduces: 'charge' },
];
const LEVELS_PER_ZONE = 3;

// What a level contains. Layout itself is generated from a seed in game.js,
// so the same level number is always the same world.
function levelSpec(level) {
  const zoneIndex = Math.floor((level - 1) / LEVELS_PER_ZONE);
  const tier = (level - 1) % LEVELS_PER_ZONE;
  const loop = Math.floor(zoneIndex / ZONES.length);    // after the last zone, cycle
  const zone = ZONES[zoneIndex % ZONES.length];
  const unlocked = (loop > 0 ? ZONES : ZONES.slice(0, zoneIndex + 1)).map(z => z.introduces);

  const enemies = unlocked.map((type) => {
    // the zone's own kind dominates; older kinds are a supporting cast
    const unit = type === zone.introduces
      ? 8 + tier * 3 + zoneIndex
      : 2 + tier + Math.floor(zoneIndex / 2);
    return { type, count: Math.round(unit * Behaviors[type].density) };
  });

  return {
    zone, tier, tiers: LEVELS_PER_ZONE,
    intro: tier === 0 && loop === 0 ? zone.introduces : null,
    width: 2000 + level * 150,
    height: 1300 + level * 90,
    blocks: 10 + level * 2,
    enemies,
  };
}
