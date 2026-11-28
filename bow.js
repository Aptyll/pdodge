// ---------------------------------------------------------------------------
// The bow: aim with the mouse, hold the left button to draw, release to fire.
// Arrows destroy enemies, stop on slabs, and fade after a while. Destroyed
// enemies come back at their home spot after FALLEN_TIME, while off screen.
//
// Each class's numbers live in player.js (HeroClasses[id].bow):
//   drawTime   seconds to a full draw
//   minSpeed / maxSpeed   arrow speed at no draw / full draw
//   life       seconds an arrow flies before dropping
//   pierceFull extra enemies a fully drawn arrow passes through
//   cooldown   seconds after a shot before the next draw can start
//   drawMove   movement acceleration multiplier while drawing
//   radius     arrow hit radius
//
// game.js calls Bow.update(dt) at the end of update(), Bow.drawWorld(ctx)
// before the fragments, and Bow.drawHud(ctx, off) after the HUD.
// Events: shoot {cls, charge}, kill {type}
// ---------------------------------------------------------------------------

(() => {
  const FALLEN_TIME = 40;
  const STUCK_TIME = 2.5;
  const MAGENTA = '#ff3d8b';

  const mouse = { x: 0, y: 0, down: false, seen: false };
  canvas.addEventListener('mousemove', (e) => { mouse.x = e.clientX; mouse.y = e.clientY; mouse.seen = true; });
  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    mouse.x = e.clientX; mouse.y = e.clientY; mouse.seen = true;
    mouse.down = true;
  });
  window.addEventListener('mouseup', (e) => { if (e.button === 0) mouse.down = false; });
  window.addEventListener('blur', () => { mouse.down = false; });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  const sfx = (name, opts) => { if (window.SFX) SFX.play(name, opts); };

  const Bow = {
    mouse,
    arrows: [],
    fallen: [],
    off: { x: 0, y: 0 },
    shots: 0,
    hint: 1,
    world: null,
    baseAccel: null,

    get cls() { return Heroes.current; },

    // world position under the mouse (uses the camera from the last frame)
    mouseWorld() {
      const z = game.zoom || 1;
      return { x: (mouse.x - this.off.x) / z, y: (mouse.y - this.off.y) / z };
    },

    update(dt) {
      const hero = game.hero, cls = this.cls, bow = cls.bow;
      if (this.world !== game.world) {
        // a new world: remember where every enemy lives
        this.world = game.world;
        this.arrows = [];
        this.fallen = [];
        for (const p of game.particles) if (!p.home) p.home = { x: p.x, y: p.y };
      }
      for (const p of game.particles) if (!p.home) p.home = { x: p.x, y: p.y };

      if (hero.release === undefined) {
        hero.drawing = false; hero.charge = 0; hero.release = 99; hero.fireCd = 0;
      }
      const m = this.mouseWorld();
      if (mouse.seen) hero.aim = Math.atan2(m.y - hero.y, m.x - hero.x);
      else if (hero.aim === undefined) hero.aim = Math.atan2(hero.dirY, hero.dirX);
      hero.release += dt;
      hero.fireCd = Math.max(0, hero.fireCd - dt);

      if (game.state === 'play') {
        if (mouse.down && !hero.drawing && hero.fireCd <= 0) {
          hero.drawing = true;
          hero.charge = 0;
        }
        if (hero.drawing) {
          const before = hero.charge;
          hero.charge = Math.min(1, hero.charge + dt / bow.drawTime);
          if (before < 1 && hero.charge >= 1 && bow.drawTime > 0.4) sfx('ready');   // only slow draws get a 'ready' cue
          if (!mouse.down) this.fire(hero);
        }
      } else {
        hero.drawing = false;
      }

      // drawing slows the Prism down: scale its acceleration (and so its top speed)
      if (this.baseAccel === null || !hero.drawing) this.baseAccel = TUNE.accel;
      TUNE.accel = hero.drawing ? this.baseAccel * bow.drawMove : this.baseAccel;

      Heroes.update(hero, dt);
      this.updateArrows(dt);
      this.updateFallen(dt);
      this.hint = Math.max(0, this.hint - (this.shots > 0 ? dt * 2 : 0));
    },

    fire(hero) {
      const cls = this.cls, bow = cls.bow, ch = hero.charge;
      const speed = bow.minSpeed + (bow.maxSpeed - bow.minSpeed) * ch;
      const ang = hero.aim, ca = Math.cos(ang), sa = Math.sin(ang);
      const full = ch >= 1;
      this.arrows.push({
        cls: cls.id, x: hero.x + ca * 18, y: hero.y + sa * 18, px: hero.x, py: hero.y,
        vx: ca * speed, vy: sa * speed, ang,
        life: bow.life * (0.6 + 0.4 * ch), full, pierce: full ? bow.pierceFull : 0,
        hit: new Set(), stuck: 0, alpha: 1, r: bow.radius,
      });
      hero.drawing = false;
      hero.charge = 0;
      hero.release = 0;
      hero.fireCd = bow.cooldown;
      this.shots++;
      if (cls.id === 'prism' && full) game.shake = Math.max(game.shake, 0.25);
      sfx('shoot', { pitch: cls.id === 'arrowhead' ? 1.35 : 0.8 + ch * 0.3 });
      emit('shoot', { cls: cls.id, charge: ch });
    },

    updateArrows(dt) {
      const grid = game.world.grid;
      for (const ar of this.arrows) {
        if (ar.stuck > 0) {
          ar.stuck -= dt;
          ar.alpha = Math.min(1, ar.stuck / 0.6);
          continue;
        }
        ar.px = ar.x; ar.py = ar.y;
        ar.x += ar.vx * dt;
        ar.y += ar.vy * dt;
        ar.life -= dt;
        if (ar.life < 0.15) ar.alpha = Math.max(0, ar.life / 0.15);

        // enemies: test the whole segment this step so fast arrows can't skip one
        for (const p of game.particles) {
          if (ar.hit.has(p)) continue;
          if (Math.abs(p.x - ar.x) > 60 || Math.abs(p.y - ar.y) > 60) continue;
          if (segDist(p.x, p.y, ar.px, ar.py, ar.x, ar.y) < p.r + ar.r) {
            ar.hit.add(p);
            this.kill(p, ar);
            if (ar.pierce-- <= 0) { ar.life = 0; break; }
          }
        }
        if (ar.life <= 0) continue;

        // slabs and the world edge: the arrow sticks where it hit
        const { w, h } = game.world;
        let blocked = ar.x < 0 || ar.y < 0 || ar.x > w || ar.y > h;
        if (!blocked) {
          for (const b of grid.query(ar.x - 3, ar.y - 3, ar.x + 3, ar.y + 3)) {
            if (circlePoly(ar.x, ar.y, 1.5, b)) { blocked = true; break; }
          }
        }
        if (blocked) {
          // back up to just outside the surface, with the tip slightly in
          for (let i = 0; i < 6; i++) {
            const mx = (ar.px + ar.x) / 2, my = (ar.py + ar.y) / 2;
            let inside = mx < 0 || my < 0 || mx > w || my > h;
            if (!inside) for (const b of grid.query(mx - 3, my - 3, mx + 3, my + 3)) if (circlePoly(mx, my, 1.5, b)) { inside = true; break; }
            if (inside) { ar.x = mx; ar.y = my; } else { ar.px = mx; ar.py = my; }
          }
          ar.stuck = STUCK_TIME;
          ar.vx = ar.vy = 0;
          ar.alpha = 1;
          burst(ar.x, ar.y, 3, ar.cls === 'prism' ? '#2fe0c0' : '#eef3fb', 120);
          if (window.SFX) SFX.playAt('impact', ar.x, ar.y, game.hero, { strength: 0.15 });
        }
      }
      this.arrows = this.arrows.filter(ar => (ar.stuck > 0) || ar.life > 0);
    },

    kill(p, ar) {
      const i = game.particles.indexOf(p);
      if (i < 0) return;
      game.particles.splice(i, 1);
      burst(p.x, p.y, 12, MAGENTA, 320);
      burst(p.x, p.y, 4, '#ffffff', 200);
      game.shake = Math.max(game.shake, 0.2);
      this.fallen.push({ p, t: 0 });
      sfx('kill');
      emit('kill', { type: p.type });
    },

    updateFallen(dt) {
      const z = game.zoom || 1, margin = 120;
      const vx0 = -this.off.x / z - margin, vy0 = -this.off.y / z - margin;
      const vx1 = vx0 + W / z + margin * 2, vy1 = vy0 + H / z + margin * 2;
      for (const f of this.fallen) {
        f.t += dt;
        if (f.t < FALLEN_TIME) continue;
        const { x, y } = f.p.home;
        if (x > vx0 && x < vx1 && y > vy0 && y < vy1) continue;    // only come back unseen
        f.p.x = x; f.p.y = y;
        game.particles.push(f.p);
        f.done = true;
      }
      this.fallen = this.fallen.filter(f => !f.done);
    },

    drawWorld(c) {
      for (const ar of this.arrows) Heroes.drawArrow(c, ar);
    },

    drawHud(c, off) {
      this.off = off;
      const hero = game.hero;
      if (game.state !== 'play' || !mouse.seen || (window.ClassSelect && ClassSelect.active)) return;
      const z = game.zoom || 1;
      const hx = hero.x * z + off.x, hy = hero.y * z + off.y;
      const t = performance.now() / 1000;
      // dotted guide while drawing, as long as the arrow's reach; teal when full
      if (hero.drawing) {
        const bow = this.cls.bow;
        const reach = bow.maxSpeed * bow.life * z;
        const dx = mouse.x - hx, dy = mouse.y - hy, d = Math.hypot(dx, dy) || 1;
        const len = Math.min(d, reach);
        c.save();
        const full = hero.charge >= 1;
        c.strokeStyle = full ? 'rgba(47,224,192,0.8)' : `rgba(238,243,251,${0.15 + hero.charge * 0.3})`;
        c.lineWidth = 1;
        if (!full) c.setLineDash([3, 6]);
        c.beginPath();
        c.moveTo(hx + dx / d * 26, hy + dy / d * 26);
        c.lineTo(hx + dx / d * len, hy + dy / d * len);
        c.stroke();
        c.restore();
      }
      Heroes.reticle(c, mouse.x, mouse.y, hero, t);

      // first-time hint under the hero, gone after the first shot
      if (this.hint > 0.02) {
        c.save();
        c.globalAlpha = this.hint * 0.85;
        c.font = `600 12px ${FONT}`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillStyle = '#eef3fb';
        c.fillText('HOLD LEFT CLICK TO DRAW, RELEASE TO SHOOT', hx, hy + 190);
        c.restore();
      }
    },
  };

  function segDist(px, py, ax, ay, bx, by) {
    const ex = bx - ax, ey = by - ay, l2 = ex * ex + ey * ey || 1;
    const t = Math.max(0, Math.min(1, ((px - ax) * ex + (py - ay) * ey) / l2));
    return Math.hypot(px - (ax + ex * t), py - (ay + ey * t));
  }

  window.Bow = Bow;
})();
