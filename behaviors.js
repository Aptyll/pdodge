// ---------------------------------------------------------------------------
// Enemy behaviors.
//
// Design rules this file encodes:
//   * COLOR = PLACE. Enemies are drawn in the hue of the region they live in
//     (see world.js). Color tells you where you are, never what an enemy does.
//   * SHAPE + MOTION = KIND. Enemy types differ by silhouette (tail, pupil,
//     hollow core, soft body) and by how they move.
//
// A behavior is a plain object:
//   name, hint            what the kind is called and how it behaves
//   spawn(p, rng, tier)   set p.r, p.vx, p.vy (and any custom fields);
//                         tier is the home region's difficulty
//   update(p, dt, game)   optional, runs every frame before movement.
//                         game.hero = {x, y, vx, vy}
//   draw(ctx, p, color)   optional, replaces the default glowing circle
//
// To add a new enemy: add a behavior here, then give it a home region in world.js.
// ---------------------------------------------------------------------------

const TAU = Math.PI * 2;

// Enemies collide as circles of radius p.r but are drawn as angular shards.

function polyPath(ctx, x, y, r, sides, rot) {
  ctx.beginPath();
  for (let i = 0; i < sides; i++) {
    const a = rot + (i / sides) * TAU;
    const px = x + Math.cos(a) * r, py = y + Math.sin(a) * r;
    if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
  }
  ctx.closePath();
}

// Default look: a diamond with a faint halo, turned to face where it moves.
function drawShard(ctx, x, y, r, color, rot = 0) {
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.13;
  polyPath(ctx, x, y, r * 2.2, 4, rot); ctx.fill();
  ctx.globalAlpha = 1;
  polyPath(ctx, x, y, r * 1.25, 4, rot); ctx.fill();
}
const drawBlob = drawShard;

const heading = (p) => Math.atan2(p.vy, p.vx);

const Behaviors = {
  // Plain circle. Straight lines, bounces off everything.
  drift: {
    name: 'Drifter',
    hint: 'Moves in straight lines. Bounces off everything.',
    spawn(p, rng, tier) {
      const angle = rng() * TAU;
      const speed = 70 + rng() * (90 + tier * 6);
      p.r = 6 + rng() * 9;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed;
    },
    draw(ctx, p, color) { drawShard(ctx, p.x, p.y, p.r, color, heading(p)); },
  },

  // Small arrowhead with a tail. Fast, snakes along a wavy path.
  weave: {
    name: 'Weaver',
    hint: 'Fast, and never travels straight.',
    spawn(p, rng, tier) {
      const angle = rng() * TAU, speed = 170 + rng() * 60 + tier * 4;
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
      const s = Math.hypot(p.vx, p.vy) || 1, ux = p.vx / s, uy = p.vy / s;
      ctx.strokeStyle = color;
      ctx.lineCap = 'round';
      ctx.lineWidth = p.r * 0.9;
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - ux * 24, p.y - uy * 24);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = color;
      const r = p.r * 1.8;
      ctx.beginPath();
      ctx.moveTo(p.x + ux * r, p.y + uy * r);
      ctx.lineTo(p.x - ux * r * 0.6 - uy * r * 0.7, p.y - uy * r * 0.6 + ux * r * 0.7);
      ctx.lineTo(p.x - ux * r * 0.2, p.y - uy * r * 0.2);
      ctx.lineTo(p.x - ux * r * 0.6 + uy * r * 0.7, p.y - uy * r * 0.6 - ux * r * 0.7);
      ctx.closePath();
      ctx.fill();
    },
  },

  // Hexagonal soft body around a solid core. Drifts slowly, swells and shrinks.
  pulse: {
    name: 'Bloom',
    hint: 'Slow, but swells to three times its size.',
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
      const rot = p.phase * 0.3;
      ctx.fillStyle = ctx.strokeStyle = color;
      ctx.globalAlpha = 0.35;
      polyPath(ctx, p.x, p.y, p.r * 1.1, 6, rot); ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1.5;
      polyPath(ctx, p.x, p.y, p.r * 1.1 - 0.75, 6, rot); ctx.stroke();
      polyPath(ctx, p.x, p.y, p.baseR * 0.7, 4, -rot); ctx.fill();
    },
  },

  // Square shard with a pupil that watches the hero. Slowly homes in when in range.
  seek: {
    name: 'Watcher',
    hint: 'Follows you once you get close.',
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
      drawShard(ctx, p.x, p.y, p.r, color, Math.PI / 4);
      ctx.fillStyle = '#0a1120';
      polyPath(ctx, p.x + p.lookX * p.r * 0.45, p.y + p.lookY * p.r * 0.45, p.r * 0.45, 4, 0);
      ctx.fill();
    },
  },

  // Hollow diamond. Sits still, then an outer ring closes in and it lunges at
  // where the hero was. Dodge sideways.
  charge: {
    name: 'Striker',
    hint: 'Waits, winds up, then lunges. Sidestep it.',
    spawn(p, rng) {
      p.r = 10;
      p.vx = 0; p.vy = 0;
      p.mode = 'idle';            // idle -> windup -> lunge -> idle
      p.timer = rng() * 1.5;
    },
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
      const rot = p.mode === 'lunge' ? heading(p) : Math.PI / 4;
      drawShard(ctx, p.x, p.y, p.r, color, rot);
      ctx.fillStyle = '#0a1120';
      polyPath(ctx, p.x, p.y, p.r * 0.55, 4, rot); ctx.fill();
      if (p.mode === 'windup') {
        const t = p.timer / 0.7;                          // 1 -> 0
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = 1 - t * 0.6;
        polyPath(ctx, p.x, p.y, p.r * 1.3 + 6 + t * 34, 4, rot); ctx.stroke();
        ctx.globalAlpha = 1;
      }
    },
  },
};
