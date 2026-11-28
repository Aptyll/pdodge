// ---------------------------------------------------------------------------
// The two playable classes: how each one looks, moves and shoots.
//
// Each class is built from a strict design rule. When you change one, keep to
// its rule; the contrast between the two is what gives them personality.
//
//   PRISM, "the steady light"
//     Shape:  only rhombi (diamonds). Every part is a faceted diamond.
//     Motion: rigid. It never squashes or stretches; it turns with weight,
//             breathes slowly, and folds its wings around its core at rest.
//     Light:  lives in the core. Drawing the bow pulls light out of the core
//             and down the string into the arrow.
//
//   ARROWHEAD, "the restless spark"
//     Shape:  only triangles, and every triangle points forward.
//     Motion: never still. It stretches with speed, banks into turns, its
//             fins flutter, and when idle it hovers and glances around.
//     Light:  travels in lines: a string of light, contrails off its fins,
//             needle arrows.
//
// Public pieces:
//   HeroClasses[id]     name, tuning, bow stats, select-screen text, drawing
//   Heroes.choose(id)   applies a class (movement tuning goes onto TUNE)
//   Heroes.update(h,dt) animation state for a hero object (also used by the
//                       select screen's previews)
//   Heroes.draw(ctx,h)  draws a hero at h.x, h.y in world space
//   drawPlayer(ctx, look) the hook game.js calls; it draws game.hero
//
// The bow state lives on the hero object and is written by bow.js:
//   h.aim (radians), h.drawing (bool), h.charge (0..1), h.release (seconds
//   since the last shot).
// ---------------------------------------------------------------------------

const PLAYER_BODY = '#d6e2f7';       // game.js uses this for the death burst
const PLAYER_TRIM = '#2fe0c0';

(() => {
  const TEAL = '#2fe0c0', TEAL_HI = '#b8fff0', WHITE = '#eef3fb', WHITE_DK = '#c6d2e8';
  const SLATE = '#8fa3c7', SLATE_HI = '#b6c5e2', SLATE_DK = '#5d7196', DEAD = '#2a3550', CRACK = '#101829';
  const DEG = Math.PI / 180, PI = Math.PI, TWO_PI = PI * 2;

  // --- small helpers (kept local so they don't clash with game.js) ---------
  const cl = (v, a, b) => Math.max(a, Math.min(b, v));
  const mix = (a, b, t) => a + (b - a) * t;
  const ease = (v, target, rate, dt) => v + (target - v) * (1 - Math.exp(-rate * dt));
  const wrap = (d) => { while (d > PI) d -= TWO_PI; while (d < -PI) d += TWO_PI; return d; };
  const turnTo = (a, target, rate, dt) => a + wrap(target - a) * (1 - Math.exp(-rate * dt));
  const outCubic = (t) => 1 - Math.pow(1 - t, 3);
  const outBack = (t) => { const c = 1.9; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };

  function shape(c, pts) {
    c.beginPath();
    c.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
    c.closePath();
  }
  function fill(c, pts, color) { shape(c, pts); c.fillStyle = color; c.fill(); }
  // rhombus around (cx, cy) along angle `ang`: [front, left, back, right]
  function rhombus(cx, cy, ang, hl, hw) {
    const ca = Math.cos(ang), sa = Math.sin(ang);
    return [[cx + ca * hl, cy + sa * hl], [cx + sa * hw, cy - ca * hw],
            [cx - ca * hl, cy - sa * hl], [cx - sa * hw, cy + ca * hw]];
  }
  const glow = (c, color, blur) => { c.shadowColor = color; c.shadowBlur = blur; };
  const noGlow = (c) => { c.shadowBlur = 0; };

  // Shared animation state, created the first time a hero is animated.
  function animOf(h) {
    if (!h.anim) {
      h.anim = {
        t: Math.random() * 10, face: h.aim ?? Math.atan2(h.dirY || 1, h.dirX || 0),
        heading: 0, bank: 0, idle: 0, open: 0.7, sx: 1, recoil: 0, flash: 0,
        glint: 1.5, look: 0, lookT: 1.5, spawn: 0, lastHp: h.hp, lastRelease: 99,
        ghosts: [], gt: 0, trails: [[], []], fullT: 0,
      };
    }
    return h.anim;
  }

  // Pieces that fly off: pushed into game.fx, which game.js moves and draws.
  function shards(x, y, n, color, speed, size, life) {
    if (typeof game === 'undefined' || typeof burst !== 'function') return;
    const before = game.fx.length;
    burst(x, y, n, color, speed);
    for (let i = before; i < game.fx.length; i++) {
      game.fx[i].size = size * (0.6 + Math.random() * 0.6);
      game.fx[i].life = life * (0.6 + Math.random() * 0.6);
    }
  }

  // =========================================================================
  // PRISM
  // =========================================================================
  const prism = {
    id: 'prism',
    name: 'Prism',
    epithet: 'The steady light',
    rule: 'Only diamonds. Never bends. Light lives in its core.',
    traits: [
      'Slow, heavy draw. A full charge pierces through 3 foes.',
      'Plants its feet while drawing, so it moves slower.',
      'Long dash, slower to recharge.',
    ],
    stats: { Speed: 3, Draw: 2, Power: 5, Range: 5 },
    tune: { accel: 3000, friction: 7.5, dashSpeed: 1250, dashTime: 0.17, dashCooldown: 0.95 },
    bow: {
      drawTime: 0.6, minSpeed: 650, maxSpeed: 1500, life: 0.95,
      pierceFull: 2, cooldown: 0.22, drawMove: 0.55, radius: 4,
    },

    update(h, a, dt, speed) {
      const drawing = h.drawing;
      // turns with weight toward where it aims
      a.face = turnTo(a.face, h.aim ?? a.face, drawing ? 14 : 8, dt);
      // wings: slow breathing; fold around the core at rest; sweep back with
      // speed; brace open at full draw; flare wide in a dash
      let open = 0.72 + Math.sin(a.t * 1.7) * 0.06;
      if (a.idle > 2.5) open = 0.3 + Math.sin(a.t * 1.1) * 0.03;
      if (speed > 40) open -= Math.min(speed / 450, 1) * 0.3;
      if (drawing) open = 0.55 + outCubic(h.charge) * 0.45;
      if (h.dash > 0) open = 1.3;
      a.open = ease(a.open, open, h.dash > 0 ? 30 : 7, dt);
      // a glint sweeps across the core every few seconds
      a.glint -= dt;
      if (a.glint < -0.4) a.glint = 2.5 + Math.random() * 2.5;
      // dash: diamond afterimages, evenly spaced (a step, not a smear)
      a.gt -= dt;
      if (h.dash > 0 && a.gt <= 0) {
        a.ghosts.push({ x: h.x, y: h.y, face: a.face, life: 0.32 });
        a.gt = 0.04;
      }
      if (h.dash <= 0) a.gt = 0;
      for (const g of a.ghosts) g.life -= dt;
      a.ghosts = a.ghosts.filter(g => g.life > 0);
    },

    wing(c, side, open, hp, a) {
      // side -1 = top wing, +1 = bottom wing
      const phi = (180 - 55 * open) * DEG * side;
      const rx = -1, ry = side * 3.5, hl = 8, hw = 3.4 + Math.max(0, open - 1) * 2;
      const cx = rx + Math.cos(phi) * hl, cy = ry + Math.sin(phi) * hl;
      const p = rhombus(cx, cy, phi, hl, hw);
      const broken = hp <= (side < 0 ? 2 : 1);
      fill(c, p, broken ? SLATE_DK : SLATE);
      fill(c, [p[0], p[1], p[2]], broken ? SLATE : SLATE_HI);     // lit facet
      if (broken) {
        // a crack across the wing
        const m = (u, v, t) => [mix(u[0], v[0], t), mix(u[1], v[1], t)];
        const q1 = m(p[1], p[0], 0.35), q2 = m(p[0], p[2], 0.45), q3 = m(p[3], p[2], 0.55);
        c.beginPath(); c.moveTo(q1[0], q1[1]); c.lineTo(q2[0], q2[1]); c.lineTo(q3[0], q3[1]);
        c.strokeStyle = CRACK; c.lineWidth = 0.9; c.stroke();
      }
    },

    body(c, h, a, g) {
      const ch = h.drawing ? outCubic(h.charge) : 0;
      const hp = h.hp ?? 3;
      c.save();
      c.rotate(a.face);
      c.translate(-a.recoil * 5, 0);

      this.wing(c, -1, a.open, hp, a);
      this.wing(c, 1, a.open, hp, a);

      // core: a faceted white diamond
      const core = rhombus(3, 0, 0, 9, 9);
      glow(c, WHITE, (9 + ch * 8 + (h.dash > 0 ? 14 : 0)) * g);
      fill(c, core, WHITE_DK);
      noGlow(c);
      fill(c, [core[0], core[1], core[2]], WHITE);
      // the glint
      if (a.glint < 0) {
        const p = -a.glint / 0.4;
        c.save();
        shape(c, core); c.clip();
        c.strokeStyle = 'rgba(255,255,255,0.95)';
        c.lineWidth = 2.2;
        const gx = mix(-8, 14, p);
        c.beginPath(); c.moveTo(gx - 4, -10); c.lineTo(gx + 4, 10); c.stroke();
        c.restore();
      }
      // the heart of light: pulses; flickers when badly hurt; swells with the draw
      let pulse = 0.5 + 0.5 * Math.sin(a.t * 2.2);
      if (hp <= 1) pulse *= Math.sin(a.t * 23) > 0.2 ? 1 : 0.15;
      const r = 3 + pulse * 0.6 + ch * 1.8;
      glow(c, TEAL, (6 + pulse * 4 + ch * 14) * g);
      fill(c, rhombus(3, 0, 0, r, r), a.flash > 0.4 ? WHITE : TEAL);
      noGlow(c);

      this.bowShape(c, h, a, g, ch);
      c.restore();
    },

    bowShape(c, h, a, g, ch) {
      const vib = h.release < 0.45 ? Math.sin(h.release * 70) * 3 * Math.exp(-h.release * 9) : 0;
      const k = ch * 2.5;
      const up = [[20, -1.5], [17, -9 + k * 0.4], [12 + k * 0.6, -15 + k * 0.6]];
      const dn = up.map(p => [p[0], -p[1]]);
      // limbs: two kinked crystal shards
      glow(c, TEAL, (5 + ch * 8) * g);
      for (const L of [up, dn]) {
        const pts = [[L[0][0] + 1.5, L[0][1]], [L[1][0] + 1.8, L[1][1]], L[2], [L[1][0] - 1.2, L[1][1]], [L[0][0] - 1.5, L[0][1]]];
        fill(c, pts, TEAL);
      }
      noGlow(c);
      for (const L of [up, dn]) fill(c, [[L[0][0] + 1.5, L[0][1]], [L[1][0] + 1.8, L[1][1]], L[2]], TEAL_HI);
      fill(c, rhombus(20, 0, 0, 2, 2.4), WHITE);
      // string, pulled back by the draw; it twangs after a shot
      const sx = up[2][0] - 8 * ch + vib;
      c.beginPath();
      c.moveTo(up[2][0], up[2][1]); c.lineTo(sx, 0); c.lineTo(dn[2][0], dn[2][1]);
      c.strokeStyle = ch > 0 ? `rgba(184,255,240,${0.6 + ch * 0.4})` : 'rgba(238,243,251,0.6)';
      c.lineWidth = 0.9;
      c.stroke();
      if (ch > 0) {
        // light gathers from the core, down the string, into the arrow
        c.globalAlpha = ch;
        for (let i = 0; i < 3; i++) {
          const p = (a.t * 2.4 + i / 3) % 1;
          for (const tip of [up[2], dn[2]]) {
            fill(c, rhombus(mix(tip[0], sx, p), mix(tip[1], 0, p), 0, 1.3, 0.9), TEAL_HI);
          }
        }
        c.globalAlpha = 1;
        c.save();
        c.translate(sx + 17, 0);
        prism.arrowShape(c, g, ch >= 1);
        c.restore();
        if (h.charge >= 1) {
          const s = 4.5 + Math.sin(a.fullT * 14) * 1.2;
          c.strokeStyle = WHITE; c.lineWidth = 1.1;
          shape(c, rhombus(sx + 21, 0, 0, s, s)); c.stroke();
        }
      }
    },

    // arrow drawn with its tip at the origin, pointing +x
    arrowShape(c, g, full) {
      const L = full ? 17 : 14;
      glow(c, TEAL, (full ? 10 : 6) * g);
      const p = [[0, 0], [-L * 0.4, -2.6], [-L, 0], [-L * 0.4, 2.6]];
      fill(c, p, TEAL);
      noGlow(c);
      fill(c, [p[0], p[1], p[2]], TEAL_HI);
      if (full) { c.strokeStyle = WHITE; c.lineWidth = 0.7; shape(c, p); c.stroke(); }
    },

    arrowTrail(c, ar) {
      // a line of small diamonds left behind, spaced along the path
      const n = ar.full ? 6 : 3;
      for (let i = 1; i <= n; i++) {
        c.globalAlpha = (1 - i / (n + 1)) * 0.7 * ar.alpha;
        fill(c, rhombus(-12 - i * 9, 0, 0, 2, 1.1), i % 2 ? TEAL : TEAL_HI);
      }
      c.globalAlpha = 1;
    },

    ghosts(c, h, a) {
      for (const gh of a.ghosts) {
        c.save();
        c.translate(gh.x, gh.y);
        c.rotate(gh.face);
        c.globalAlpha = (gh.life / 0.32) * 0.55;
        c.strokeStyle = TEAL; c.lineWidth = 1.3;
        shape(c, rhombus(3, 0, 0, 9, 9)); c.stroke();
        c.restore();
      }
      c.globalAlpha = 1;
    },

    reticle(c, x, y, h, t) {
      // a diamond that closes in and fills as the draw charges
      const ch = h.drawing ? h.charge : 0;
      const s = 10 - ch * 4;
      c.save();
      c.translate(x, y);
      c.strokeStyle = h.charge >= 1 && h.drawing ? TEAL : WHITE;
      c.lineWidth = 1.6;
      shape(c, rhombus(0, 0, 0, s, s)); c.stroke();
      if (ch > 0) { c.globalAlpha = ch; fill(c, rhombus(0, 0, 0, s * ch * 0.6, s * ch * 0.6), TEAL); }
      c.globalAlpha = 1;
      fill(c, rhombus(0, 0, 0, 1.6, 1.6), WHITE);
      c.restore();
    },

    onHurt(h, a) {
      // a chip breaks off the wing that cracked
      const side = h.hp === 2 ? -1 : 1;
      const ang = a.face + side * 125 * DEG;
      shards(h.x + Math.cos(ang) * 10, h.y + Math.sin(ang) * 10, 4, SLATE_HI, 220, 6, 0.7);
    },
    onDeath(h, a) {
      shards(h.x, h.y, 10, SLATE, 380, 8, 1.0);
      shards(h.x, h.y, 8, TEAL, 300, 6, 0.9);
    },

    hpUnder(c, h) {
      // three small segments under the hero, like the HUD bar
      const hp = h.hp ?? 3;
      for (let i = 0; i < 3; i++) {
        c.fillStyle = i < hp ? 'rgba(238,243,251,0.9)' : 'rgba(16,24,41,0.8)';
        c.fillRect(-10.5 + i * 7.5, 19, 6, 2.4);
      }
    },
  };

  // =========================================================================
  // ARROWHEAD
  // =========================================================================
  const arrowhead = {
    id: 'arrowhead',
    name: 'Arrowhead',
    epithet: 'The restless spark',
    rule: 'Only triangles, all pointing forward. Never still. Light travels in lines.',
    traits: [
      'Quick draw, rapid needle shots, short range.',
      'Full speed while drawing. Fastest dash recharge.',
      'Loses a fin with each hit.',
    ],
    stats: { Speed: 5, Draw: 5, Power: 2, Range: 2 },
    tune: { accel: 3700, friction: 7.5, dashSpeed: 1200, dashTime: 0.14, dashCooldown: 0.6 },
    bow: {
      drawTime: 0.22, minSpeed: 1050, maxSpeed: 1750, life: 0.42,
      pierceFull: 0, cooldown: 0.09, drawMove: 1, radius: 3,
    },

    update(h, a, dt, speed) {
      // glances around now and then when nothing is happening
      a.lookT -= dt;
      if (a.lookT <= 0) {
        a.look = a.look ? 0 : (Math.random() < 0.5 ? -1 : 1) * (0.3 + Math.random() * 0.3);
        a.lookT = a.look ? 0.3 + Math.random() * 0.2 : 1.2 + Math.random() * 2.2;
      }
      let target;
      if (h.drawing || h.release < 0.25) target = h.aim;
      else if (speed > 60) target = Math.atan2(h.vy, h.vx);
      else target = (h.aim ?? a.face) + a.look;
      a.face = turnTo(a.face, target, 24, dt);
      // stretch with speed (the only class allowed to deform)
      const s = 1 + Math.min(speed / 1200, 1) * 0.3 + (h.dash > 0 ? 0.4 : 0);
      a.sx = ease(a.sx, s, 18, dt);
      // contrails off the fin tips
      const live = speed > 230;
      for (const side of [0, 1]) {
        const tr = a.trails[side];
        for (const p of tr) p.life -= dt;
        while (tr.length && tr[0].life <= 0) tr.shift();
        if (live) {
          const lx = -11 * a.sx, ly = (side ? 11 : -11) / Math.sqrt(a.sx);
          const ca = Math.cos(a.face), sa = Math.sin(a.face);
          tr.push({ x: h.x + lx * ca - ly * sa, y: h.y + lx * sa + ly * ca, life: h.dash > 0 ? 0.32 : 0.2 });
        }
      }
    },

    body(c, h, a, g) {
      const hp = h.hp ?? 3;
      const ch = h.drawing ? outCubic(h.charge) : 0;
      // contrails (world space)
      c.lineWidth = 1;
      for (const tr of a.trails) {
        for (let i = 1; i < tr.length; i++) {
          c.strokeStyle = `rgba(184,255,240,${Math.min(tr[i].life * 3, 0.55)})`;
          c.beginPath(); c.moveTo(tr[i - 1].x - h.x, tr[i - 1].y - h.y); c.lineTo(tr[i].x - h.x, tr[i].y - h.y); c.stroke();
        }
      }

      // the bow floats around the body and follows the aim, not the body
      this.bowShape(c, h, a, g, ch);

      c.save();
      c.rotate(a.face);
      const still = Math.hypot(h.vx, h.vy) < 60;
      c.translate(-a.recoil * 4, Math.sin(a.t * 5.3) * (still ? 0.8 : 0.3));
      c.scale(a.sx, 1 / Math.sqrt(a.sx));

      // fins: bank into turns (inside fin tucks in) and flutter
      const fl = still ? 1.4 : 0.5;
      const fins = [
        { side: -1, len: 1 + a.bank * 0.3, f: Math.sin(a.t * 11) * fl, alive: hp >= 2 },
        { side: 1, len: 1 - a.bank * 0.3, f: Math.sin(a.t * 13 + 1) * fl, alive: hp >= 3 },
      ];
      for (const fn of fins) {
        const s = fn.side, L = fn.len;
        const root = [-1, s * 5.5], tip = [-12 * L, s * (12 + fn.f) * L], inner = [-6, s * 1.5], mid = [-5, s * 4];
        if (fn.alive) {
          fill(c, [root, tip, mid], SLATE_HI);
          fill(c, [mid, tip, inner], SLATE);
        } else {
          shape(c, [root, tip, inner]);
          c.fillStyle = DEAD; c.fill();
          c.strokeStyle = SLATE_DK; c.lineWidth = 0.7; c.stroke();
        }
      }
      // nose: two triangles, lit facet on top
      const flick = hp <= 1 && Math.sin(a.t * 19) < -0.3;
      glow(c, WHITE, (7 + (h.dash > 0 ? 12 : 0)) * g);
      fill(c, [[13, 0], [-1, -5.5], [2, 0]], flick ? SLATE : WHITE);
      noGlow(c);
      fill(c, [[13, 0], [2, 0], [-1, 5.5]], flick ? SLATE_DK : WHITE_DK);
      // core: a forward-pointing triangle that brightens with the draw
      const r = 2.4 + ch * 1.4;
      glow(c, TEAL, (6 + ch * 10) * g);
      fill(c, [[r * 0.9, 0], [-r, -r * 0.9], [-r, r * 0.9]].map(p => [p[0] - 2, p[1]]), a.flash > 0.4 ? WHITE : TEAL);
      noGlow(c);
      c.restore();
    },

    bowShape(c, h, a, g, ch) {
      const vib = h.release < 0.35 ? Math.sin(h.release * 90) * 2.5 * Math.exp(-h.release * 12) : 0;
      const active = h.drawing || h.release < 0.3;
      a.bowA = ease(a.bowA ?? 0.5, active ? 1 : 0.45, 12, 1 / 60);
      c.save();
      c.rotate(h.aim ?? a.face);
      c.translate(-a.recoil * 3, 0);
      const bob = Math.sin(a.t * 4) * 0.8;
      const x = 14 - ch * 1, y = 13 + ch * 3 + bob;
      c.globalAlpha = a.bowA;
      glow(c, TEAL, (7 + ch * 8) * g);
      const flare = h.drawing && h.charge >= 1 ? 1.35 : 1;
      for (const s of [-1, 1]) {
        // tip shards point forward and out
        const p = [[x + 3.5 * flare, s * (y - 2)], [x - 2 * flare, s * (y + 3 * flare)], [x - 1, s * (y - 3)]];
        fill(c, p, TEAL);
      }
      noGlow(c);
      // the string of light
      const sx = x - 12 * ch + vib;
      c.beginPath();
      c.moveTo(x, -y); c.lineTo(sx, 0); c.lineTo(x, y);
      c.strokeStyle = ch > 0 ? TEAL_HI : 'rgba(47,224,192,0.8)';
      c.lineWidth = ch > 0 ? 1.1 : 0.8;
      glow(c, TEAL, 4 * g);
      c.stroke();
      noGlow(c);
      c.globalAlpha = 1;
      if (ch > 0) {
        c.save();
        c.translate(sx + 19, 0);
        arrowhead.arrowShape(c, g);
        c.restore();
        if (h.charge >= 1) {
          // two tiny sparks race up the string when it's ready
          const p = (a.fullT * 3) % 1;
          for (const s of [-1, 1]) fill(c, [[mix(sx, x, p) + 2, s * mix(0, y, p)], [mix(sx, x, p) - 1.5, s * mix(0, y, p) - 1.5], [mix(sx, x, p) - 1.5, s * mix(0, y, p) + 1.5]], WHITE);
        }
      }
      c.restore();
    },

    arrowShape(c, g) {
      c.strokeStyle = WHITE;
      c.lineWidth = 1.3;
      c.beginPath(); c.moveTo(-18, 0); c.lineTo(-4, 0); c.stroke();
      glow(c, TEAL, 6 * g);
      fill(c, [[0, 0], [-5.5, -2.4], [-5.5, 2.4]], TEAL);
      noGlow(c);
      // fletching: two small back-swept triangles, still pointing forward
      fill(c, [[-15, 0], [-19, -2.6], [-18, 0]], SLATE_HI);
      fill(c, [[-15, 0], [-18, 0], [-19, 2.6]], SLATE);
    },

    arrowTrail(c, ar) {
      // a thin streak of light
      const len = 34 * ar.alpha;
      const gr = c.createLinearGradient(-18 - len, 0, -18, 0);
      gr.addColorStop(0, 'rgba(184,255,240,0)');
      gr.addColorStop(1, 'rgba(238,243,251,0.75)');
      c.strokeStyle = gr; c.lineWidth = 1;
      c.beginPath(); c.moveTo(-18 - len, 0); c.lineTo(-18, 0); c.stroke();
    },

    ghosts() {},

    reticle(c, x, y, h, t) {
      // three triangles that close in on the target as the draw charges
      const ch = h.drawing ? h.charge : 0;
      const d = 11 - ch * 5;
      c.save();
      c.translate(x, y);
      const col = h.drawing && h.charge >= 1 ? TEAL : WHITE;
      for (let i = 0; i < 3; i++) {
        const an = -PI / 2 + i * TWO_PI / 3 + (h.drawing ? 0 : Math.sin(t * 2) * 0.08);
        c.save();
        c.rotate(an);
        fill(c, [[d - 4, 0], [d + 2, -3], [d + 2, 3]], col);   // pointing in at the target
        c.restore();
      }
      fill(c, [[1.6, 0], [-1.2, -1.3], [-1.2, 1.3]].map(p => [p[0], p[1]]), WHITE);
      c.restore();
    },

    onHurt(h, a) {
      // the fin that went dark flies off
      const side = h.hp === 2 ? -1 : 1;
      const ang = a.face + side * 140 * DEG;
      shards(h.x + Math.cos(ang) * 9, h.y + Math.sin(ang) * 9, 3, SLATE_HI, 260, 9, 0.8);
    },
    onDeath(h, a) {
      shards(h.x, h.y, 12, WHITE, 420, 7, 0.9);
      shards(h.x, h.y, 6, TEAL, 320, 5, 0.8);
    },

    hpUnder() {},          // health is shown by the fins themselves
  };

  const HeroClasses = { prism, arrowhead };
  const ORDER = ['prism', 'arrowhead'];
  const STORE = 'pdodge.class';
  let baseTune = null;

  const Heroes = {
    classes: HeroClasses,
    order: ORDER,
    id: (() => { try { const s = localStorage.getItem(STORE); return HeroClasses[s] ? s : 'prism'; } catch { return 'prism'; } })(),
    get current() { return HeroClasses[this.id]; },

    choose(id) {
      if (!HeroClasses[id]) return;
      this.id = id;
      try { localStorage.setItem(STORE, id); } catch {}
      if (typeof TUNE !== 'undefined') {
        if (!baseTune) baseTune = { ...TUNE };
        Object.assign(TUNE, baseTune, HeroClasses[id].tune);
      }
      if (typeof game !== 'undefined' && game.hero) delete game.hero.anim;
    },

    update(h, dt, cls) {
      cls = cls || this.current;
      const a = animOf(h);
      a.t += dt;
      a.spawn = Math.min(1, a.spawn + dt / 0.35);
      const speed = Math.hypot(h.vx || 0, h.vy || 0);
      a.idle = speed > 40 || h.drawing ? 0 : a.idle + dt;
      if (speed > 60) {
        const hd = Math.atan2(h.vy, h.vx);
        const rate = wrap(hd - a.heading) / Math.max(dt, 1e-4);
        a.heading = hd;
        a.bank = ease(a.bank, cl(rate * 0.06, -1, 1), 10, dt);
      } else {
        a.bank = ease(a.bank, 0, 6, dt);
      }
      if ((h.release ?? 99) < a.lastRelease) a.recoil = 1;
      a.lastRelease = h.release ?? 99;
      a.recoil = ease(a.recoil, 0, 12, dt);
      a.fullT = h.drawing && h.charge >= 1 ? a.fullT + dt : 0;
      a.flash = Math.max(0, a.flash - dt * 3);
      if (h.hp < a.lastHp) {
        a.flash = 1;
        if (h.hp > 0) cls.onHurt(h, a);
        else cls.onDeath(h, a);
      }
      a.lastHp = h.hp;
      cls.update(h, a, dt, speed);
    },

    // g scales glow blur (the select screen draws at a bigger scale)
    draw(c, h, opt = {}) {
      const cls = opt.cls || this.current, a = animOf(h), g = opt.glow || 1;
      cls.ghosts(c, h, a);
      c.save();
      c.translate(h.x, h.y);
      const s = outBack(a.spawn) * (opt.scale ?? 1.12);   // a touch bigger than the 22px hitbox reads better
      c.scale(s, s);
      if (opt.hp !== false) cls.hpUnder(c, h);
      cls.body(c, h, a, g);
      c.restore();
    },

    drawArrow(c, ar) {
      const cls = HeroClasses[ar.cls] || this.current;
      c.save();
      c.translate(ar.x, ar.y);
      c.rotate(ar.ang);
      c.globalAlpha = ar.alpha;
      if (!ar.stuck) cls.arrowTrail(c, ar);
      c.globalAlpha = ar.alpha;
      if (cls === prism) prism.arrowShape(c, 1, ar.full);
      else arrowhead.arrowShape(c, 1);
      c.restore();
      c.globalAlpha = 1;
    },

    reticle(c, x, y, h, t) { this.current.reticle(c, x, y, h, t); },
  };

  window.HeroClasses = HeroClasses;
  window.Heroes = Heroes;
})();

// The hook game.js calls each frame. `look` is ignored except for position:
// the class reads the full hero state (hp, bow) from game.hero.
function drawPlayer(c, look) {
  const h = game.hero;
  if (!h || (window.ClassSelect && ClassSelect.active)) return;
  Heroes.draw(c, h);
}
