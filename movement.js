// ---------------------------------------------------------------------------
// Environmental movement: boost pads, bumpers, springy slabs, grapple posts,
// dash orbs, water currents, wind and ice. The props themselves are placed by
// buildProps in world.js; this file is how they move the player and how they
// look.
//
// The idea that ties them together is FLOW: after a launch, a rebound or a
// grapple fling, friction almost disappears for a moment, so you keep the
// speed and can chain into the next prop. Normal running tops out around
// 430 px/s; chaining props can take you past 1,000.
//
// Controls: Shift (hold) grapples the nearest post in range, release to fling.
// ---------------------------------------------------------------------------

const MOVE = {
  padSpeed: 1050,       // a pad launches you at least this fast
  padFlow: 1.0,
  bumperMin: 760,       // rebound speed off a bumper, at least
  bumperGain: 1.08,
  springMin: 640,       // rebound speed off a springy slab, at least
  bounceFlow: 0.6,
  grappleRange: 330,
  grappleMinLen: 70,
  reel: 150,            // rope shortens this many px/s while you swing
  swingAssist: 750,     // push along the swing so it never stalls
  flingBoost: 1.1,
  flingFlow: 0.9,
  flowFriction: 0.8,    // friction while flowing (normal is TUNE.friction)
  flowBlend: 0.5,       // the last this-many seconds of flow ease back to normal friction
  runTop: 430,          // about normal running speed
  turnBrake: 1.8,       // extra acceleration when pressing against your motion
  maxSpeed: 1700,
  orbRecharge: 4,       // seconds until a used dash orb returns
  windStrength: 1200,
  iceFriction: 0.12,    // multipliers on friction and steering while on ice
  iceAccel: 0.35,
};

const Movement = {
  grappleHeld: false,
  learnedGrapple: false,
  target: null,         // the post you'd grab if you pressed Shift now

  accentOf(p) {
    if (!p.accent) p.accent = (regionAt(p.cx, p.cy) || REGIONS[0]).color;
    return p.accent;
  },

  near(x, y, r) {
    return game.world.propGrid.query(x - r, y - r, x + r, y + r);
  },

  // Before the hero's velocity is integrated: zone forces, ice, grapple
  // attach/release. Returns multipliers for friction and steering.
  before(hero, dt, t) {
    const env = { friction: 1, accel: 1 };
    const r = TUNE.heroRadius;
    for (const p of this.near(hero.x, hero.y, r)) {
      if (p.type === 'current') {
        if (Math.abs(hero.x - p.cx) < p.w / 2 && Math.abs(hero.y - p.cy) < p.h / 2) {
          hero.vx += Math.cos(p.ang) * p.strength * dt;
          hero.vy += Math.sin(p.ang) * p.strength * dt;
        }
      } else if (p.type === 'wind') {
        const d = Math.hypot(hero.x - p.cx, hero.y - p.cy);
        if (d < p.r) {
          const g = this.gust(p, t) * (1 - d / p.r) * MOVE.windStrength;
          const a = this.windAngle(p, t);
          hero.vx += Math.cos(a) * g * dt;
          hero.vy += Math.sin(a) * g * dt;
        }
      } else if (p.type === 'ice') {
        if (circlePoly(hero.x, hero.y, 0.01, p)) {
          env.friction = MOVE.iceFriction;
          env.accel = MOVE.iceAccel;
        }
      }
    }

    // grapple
    this.target = null;
    if (!hero.rope) {
      let best = null, bestD = MOVE.grappleRange;
      for (const p of this.near(hero.x, hero.y, MOVE.grappleRange)) {
        if (p.type !== 'post') continue;
        const d = Math.hypot(p.cx - hero.x, p.cy - hero.y);
        if (d < bestD) { best = p; bestD = d; }
      }
      this.target = best;
      if (this.grappleHeld && best && hero.dash <= 0) {
        hero.rope = { post: best, len: Math.max(MOVE.grappleMinLen, bestD) };
        this.learnedGrapple = true;
        emit('grapple');
      }
    } else if (!this.grappleHeld || hero.dash > 0) {
      this.release(hero);
    }
    return env;
  },

  release(hero) {
    if (!hero.rope) return;
    hero.rope = null;
    hero.vx *= MOVE.flingBoost;
    hero.vy *= MOVE.flingBoost;
    hero.flow = Math.max(hero.flow, MOVE.flingFlow);
    emit('fling', { speed: Math.hypot(hero.vx, hero.vy) });
  },

  // A springy slab: rebound instead of sliding. Called from moveHero.
  spring(hero, c) {
    const into = hero.vx * c.nx + hero.vy * c.ny;
    if (into >= 0) return;
    hero.vx -= 2 * into * c.nx;
    hero.vy -= 2 * into * c.ny;
    this.atLeast(hero, MOVE.springMin);
    hero.flow = Math.max(hero.flow, MOVE.bounceFlow);
    emit('bounce', { strength: Math.min(1, -into / 900) });
  },

  atLeast(hero, speed) {
    const s = Math.hypot(hero.vx, hero.vy);
    if (s < 1) return;
    if (s < speed) { hero.vx *= speed / s; hero.vy *= speed / s; }
  },

  // After the hero has moved: rope, pads, bumpers, orbs.
  after(hero, dt) {
    const r = TUNE.heroRadius;
    if (hero.rope) {
      const p = hero.rope.post;
      let dx = hero.x - p.cx, dy = hero.y - p.cy;
      const d = Math.hypot(dx, dy) || 1;
      dx /= d; dy /= d;
      hero.rope.len = Math.max(MOVE.grappleMinLen, hero.rope.len - MOVE.reel * dt);
      if (d > hero.rope.len) {
        hero.x = p.cx + dx * hero.rope.len;
        hero.y = p.cy + dy * hero.rope.len;
        const out = hero.vx * dx + hero.vy * dy;
        if (out > 0) { hero.vx -= out * dx; hero.vy -= out * dy; }
      }
      // keep the swing going in whichever way it already turns
      const tx = -dy, ty = dx, along = hero.vx * tx + hero.vy * ty;
      const sgn = along >= 0 ? 1 : -1;
      hero.vx += tx * sgn * MOVE.swingAssist * dt;
      hero.vy += ty * sgn * MOVE.swingAssist * dt;
    }

    for (const p of this.near(hero.x, hero.y, r + 60)) {
      if (p.type === 'pad') {
        if (p.t > 0) continue;
        const dx = hero.x - p.cx, dy = hero.y - p.cy;
        const c = Math.cos(p.ang), s = Math.sin(p.ang);
        const lx = dx * c + dy * s, ly = -dx * s + dy * c;
        if (Math.abs(lx) > 42 + r || Math.abs(ly) > 28 + r) continue;
        const along = hero.vx * c + hero.vy * s, side = -hero.vx * s + hero.vy * c;
        const speed = Math.max(along, MOVE.padSpeed);
        hero.vx = c * speed - s * side * 0.4;
        hero.vy = s * speed + c * side * 0.4;
        hero.dash = 0;
        hero.flow = Math.max(hero.flow, MOVE.padFlow);
        p.t = 0.35;
        emit('boost', { x: p.cx, y: p.cy });
      } else if (p.type === 'bumper') {
        let dx = hero.x - p.cx, dy = hero.y - p.cy;
        const d = Math.hypot(dx, dy) || 1, min = p.r + r;
        if (d >= min) continue;
        dx /= d; dy /= d;
        hero.x = p.cx + dx * min; hero.y = p.cy + dy * min;
        const into = hero.vx * dx + hero.vy * dy;
        if (into < 0) { hero.vx -= 2 * into * dx; hero.vy -= 2 * into * dy; }
        const s = Math.hypot(hero.vx, hero.vy);
        if (s < 1) { hero.vx = dx * MOVE.bumperMin; hero.vy = dy * MOVE.bumperMin; }
        else this.atLeast(hero, Math.max(MOVE.bumperMin, s * MOVE.bumperGain));
        hero.flow = Math.max(hero.flow, MOVE.bounceFlow);
        p.hit = 0.3;
        emit('bounce', { strength: 1, x: p.cx, y: p.cy });
      } else if (p.type === 'orb') {
        if (p.t > 0 || hero.cooldown <= 0) continue;
        if (Math.hypot(hero.x - p.cx, hero.y - p.cy) > 26) continue;
        hero.cooldown = 0;
        p.t = MOVE.orbRecharge;
        burst(p.cx, p.cy, 10, this.accentOf(p), 220);
        emit('orb', { x: p.cx, y: p.cy });
      }
    }
  },

  // Friction and steering for this frame, given the environment.
  //
  // Normal running is the original crisp model: acceleration against strong
  // friction. Only while FLOWING (after a pad, rebound or fling, or while
  // swinging) does friction drop, and it blends back to normal over the last
  // part of the flow instead of stopping you dead. Pressing against your
  // motion brakes harder, so turnarounds feel sharp.
  integrate(hero, dt, ix, iy, env) {
    let ax = ix * TUNE.accel * env.accel, ay = iy * TUNE.accel * env.accel;
    const sp = Math.hypot(hero.vx, hero.vy);
    const flowing = hero.flow > 0 || hero.rope;
    if (sp > 1 && (ax || ay)) {
      const along = (ax * hero.vx + ay * hero.vy) / sp;
      if (along < 0) { ax *= MOVE.turnBrake; ay *= MOVE.turnBrake; }
      // while flowing, input steers and brakes but never adds speed
      else if (flowing && sp > MOVE.runTop) { ax -= along * hero.vx / sp; ay -= along * hero.vy / sp; }
    }
    hero.vx += ax * dt;
    hero.vy += ay * dt;
    const normal = TUNE.friction * env.friction;
    let fr = normal;
    if (hero.rope) fr = Math.min(normal, MOVE.flowFriction);
    else if (hero.flow > 0) {
      const k = Math.min(1, hero.flow / MOVE.flowBlend);   // 1 while flowing, easing to 0 at the end
      fr = Math.min(normal, lerp(normal, MOVE.flowFriction, k));
    }
    const f = Math.exp(-fr * dt);
    hero.vx *= f; hero.vy *= f;
    const s = Math.hypot(hero.vx, hero.vy);
    if (s > MOVE.maxSpeed) { hero.vx *= MOVE.maxSpeed / s; hero.vy *= MOVE.maxSpeed / s; }
  },

  tick(dt) {
    for (const p of game.world.props) {
      if (p.t > 0) p.t = Math.max(0, p.t - dt);
      if (p.hit > 0) p.hit = Math.max(0, p.hit - dt);
    }
  },

  gust(p, t) {
    const g = Math.sin(t * 0.8 + p.phase);
    return Math.max(0, g) ** 1.5;
  },
  windAngle(p, t) { return p.phase * 3 + t * p.turn; },

  // --- drawing --------------------------------------------------------------

  // Ground layer, under the slabs: currents, wind, ice.
  drawGround(ctx, view, t) {
    for (const p of game.world.propGrid.query(view.x0, view.y0, view.x1, view.y1)) {
      const accent = this.accentOf(p);
      if (p.type === 'current') {
        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.06;
        ctx.fillRect(p.x, p.y, p.w, p.h);
        ctx.globalAlpha = 0.3;
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2;
        const dir = Math.cos(p.ang) >= 0 ? 1 : -1;
        const x0 = Math.max(p.x, view.x0 - 60), x1 = Math.min(p.x + p.w, view.x1 + 60);
        ctx.beginPath();
        for (let k = 0; k < 7; k++) {
          const y = p.y + 18 + (k / 6) * (p.h - 36), span = 260, off = ((t * 340 * dir + k * 97) % span + span) % span;
          for (let x = Math.floor((x0 - p.x) / span) * span + p.x + off; x < x1; x += span) {
            if (x < p.x || x + 46 > p.x + p.w) continue;
            ctx.moveTo(x, y); ctx.lineTo(x + 46 * dir, y);
          }
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
      } else if (p.type === 'wind') {
        const g = this.gust(p, t), a = this.windAngle(p, t);
        const c = Math.cos(a), s = Math.sin(a);
        ctx.strokeStyle = '#dbe8ff';
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = 0.08;
        ctx.setLineDash([3, 12]);
        ctx.beginPath(); ctx.arc(p.cx, p.cy, p.r, 0, TAU); ctx.stroke();
        ctx.setLineDash([]);
        if (g > 0.02) {
          ctx.globalAlpha = 0.35 * g;
          ctx.beginPath();
          for (let k = 0; k < 46; k++) {
            const h1 = hash2(k, 7, p.phase * 1000 | 0), h2 = hash2(k, 9, p.phase * 1000 | 0);
            const span = p.r * 2;
            const u = ((h1 * span + t * 520) % span) - p.r, v = (h2 - 0.5) * span;
            if (u * u + v * v > p.r * p.r * 0.9) continue;
            const x = p.cx + u * c - v * s, y = p.cy + u * s + v * c;
            ctx.moveTo(x, y); ctx.lineTo(x - c * 34 * g, y - s * 34 * g);
          }
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      } else if (p.type === 'ice') {
        fillPoly(p.pts);
        ctx.fillStyle = '#cfeaff';
        ctx.globalAlpha = 0.09;
        ctx.fill();
        ctx.strokeStyle = '#cfeaff';
        ctx.globalAlpha = 0.28;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        // two glints so it reads as slick
        ctx.globalAlpha = 0.18;
        ctx.beginPath();
        ctx.moveTo(p.cx - 60, p.cy + 10); ctx.lineTo(p.cx + 10, p.cy - 40);
        ctx.moveTo(p.cx - 20, p.cy + 30); ctx.lineTo(p.cx + 30, p.cy - 6);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }
  },

  // Object layer, above the slabs: pads, bumpers, posts, orbs, the rope.
  drawObjects(ctx, view, t, hero) {
    for (const p of game.world.propGrid.query(view.x0 - 80, view.y0 - 80, view.x1 + 80, view.y1 + 80)) {
      const accent = this.accentOf(p);
      if (p.type === 'pad') {
        ctx.save();
        ctx.translate(p.cx, p.cy);
        ctx.rotate(p.ang);
        const hot = p.t > 0 ? p.t / 0.35 : 0;
        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.14 + hot * 0.4;
        roundRect(-42, -28, 84, 56, 6);
        ctx.fill();
        ctx.strokeStyle = accent;
        ctx.globalAlpha = 0.8;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.lineWidth = 3;
        ctx.lineJoin = 'round';
        for (let k = 0; k < 3; k++) {
          const ph = (t * 1.6 + k / 3) % 1, x = -26 + ph * 46;
          ctx.globalAlpha = Math.sin(ph * Math.PI) * 0.95;
          ctx.beginPath();
          ctx.moveTo(x - 8, -12); ctx.lineTo(x + 4, 0); ctx.lineTo(x - 8, 12);
          ctx.stroke();
        }
        ctx.restore();
      } else if (p.type === 'bumper') {
        const k = 1 + (p.hit / 0.3) * 0.18;
        ctx.fillStyle = '#0a1120';
        polyPath(ctx, p.cx, p.cy, p.r * k, 8, Math.PI / 8);
        ctx.fill();
        ctx.strokeStyle = p.hit > 0 ? '#ffffff' : accent;
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.35 + (p.hit / 0.3) * 0.6;
        polyPath(ctx, p.cx, p.cy, p.r * 0.5 * k, 8, Math.PI / 8 + t * 0.5);
        ctx.fill();
        ctx.globalAlpha = 1;
      } else if (p.type === 'post') {
        const targeted = p === this.target && !hero.rope, held = hero.rope && hero.rope.post === p;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        diamondAt(p.cx, p.cy, 8);
        ctx.fillStyle = held ? '#ffffff' : '#0a1120';
        ctx.fill();
        ctx.stroke();
        ctx.globalAlpha = targeted ? 0.6 + 0.3 * Math.sin(t * 8) : 0.25;
        ctx.beginPath(); ctx.arc(p.cx, p.cy, 16, 0, TAU); ctx.stroke();
        ctx.globalAlpha = 1;
        if (targeted && !this.learnedGrapple) {
          ctx.font = `700 10px ${FONT}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = '#ffffff';
          ctx.fillText('HOLD SHIFT', p.cx, p.cy - 30);
        }
      } else if (p.type === 'orb') {
        if (p.t > 0) {
          ctx.strokeStyle = accent;
          ctx.globalAlpha = 0.3;
          ctx.lineWidth = 1;
          diamondAt(p.cx, p.cy, 8 * (1 - p.t / MOVE.orbRecharge));
          ctx.stroke();
          ctx.globalAlpha = 1;
          continue;
        }
        const pulse = 0.5 + 0.5 * Math.sin(t * 4 + p.cx);
        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.18 + pulse * 0.12;
        diamondAt(p.cx, p.cy, 18);
        ctx.fill();
        ctx.globalAlpha = 1;
        diamondAt(p.cx, p.cy, 8);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        diamondAt(p.cx, p.cy, 3);
        ctx.fill();
      }
    }

    if (hero.rope && game.state === 'play') {
      ctx.strokeStyle = '#ffffff';
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(hero.x, hero.y);
      ctx.lineTo(hero.rope.post.cx, hero.rope.post.cy);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  },
};

window.addEventListener('keydown', (e) => {
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') Movement.grappleHeld = true;
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') Movement.grappleHeld = false;
});
window.addEventListener('blur', () => { Movement.grappleHeld = false; });
