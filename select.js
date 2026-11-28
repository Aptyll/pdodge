// ---------------------------------------------------------------------------
// Class select: shown when the game starts. Two cards with live, animated
// previews of each class shooting. A / D or the arrow keys switch, Enter,
// Space or a click starts. The last pick is remembered and preselected.
//
// While it is open, game.js freezes the simulation (see frame()) and the
// player is hidden; keys never reach the game or the pause menu.
// ---------------------------------------------------------------------------

(() => {
  const TEAL = '#2fe0c0', WHITE = '#eef3fb', SUB = 'rgba(200,215,240,0.72)';
  const order = Heroes.order;

  function previewHero() {
    return { x: 0, y: 0, vx: 0, vy: 0, dirX: 1, dirY: 0, hp: 3, dash: 0, cooldown: 0, hurt: 0,
             aim: -0.12, drawing: false, charge: 0, release: 99 };
  }

  const cards = order.map(id => ({ id, hero: previewHero(), t: 0, arrows: [], hover: 0, pick: 0, shots: 0 }));

  const ClassSelect = {
    active: true,
    idx: Math.max(0, order.indexOf(Heroes.id)),
    t: 0,
    fade: 0,            // 0..1 fade out after starting
    closing: false,
    last: performance.now(),
    rects: [],

    start() {
      if (this.closing) return;
      Heroes.choose(order[this.idx]);
      this.closing = true;
      if (window.Bow) Bow.mouse.down = false;
      if (window.SFX) SFX.play('spawn');
      // a fresh spawn, so the class's entrance animation plays
      if (typeof spawnHero === 'function') spawnHero();
    },

    move(d) {
      const n = (this.idx + d + order.length) % order.length;
      if (n !== this.idx && window.SFX) SFX.play('click');
      this.idx = n;
    },

    // animate one card's preview: a little looping demonstration
    animate(card, dt, selected) {
      const cls = HeroClasses[card.id], h = card.hero, bow = cls.bow;
      card.t += dt;
      const T = card.id === 'prism' ? 3.4 : 2.6;
      const ph = card.t % T;
      h.release += dt;
      h.aim = -0.12 + Math.sin(card.t * 0.7) * 0.08;
      if (card.id === 'prism') {
        // one slow, full draw and a heavy shot
        if (ph > 1.0 && ph < 1.0 + bow.drawTime + 0.45) { h.drawing = true; h.charge = Math.min(1, (ph - 1.0) / bow.drawTime); }
        else if (h.drawing) this.shoot(card, cls);
      } else {
        // three quick shots in a row, then a restless pause
        const k = Math.floor((ph - 0.6) / 0.38);
        const local = (ph - 0.6) - k * 0.38;
        if (ph > 0.6 && k < 3 && local < bow.drawTime + 0.04) { h.drawing = true; h.charge = Math.min(1, local / bow.drawTime); }
        else if (h.drawing) this.shoot(card, cls);
      }
      Heroes.update(h, dt, cls);
      for (const ar of card.arrows) {
        ar.x += ar.vx * dt; ar.life -= dt;
        ar.alpha = Math.min(1, ar.life / 0.2);
      }
      card.arrows = card.arrows.filter(ar => ar.life > 0);
      card.hover += ((selected ? 1 : 0) - card.hover) * (1 - Math.exp(-dt * 10));
    },

    shoot(card, cls) {
      const h = card.hero, full = h.charge >= 1;
      // preview arrows travel in the card's own units (the hero is drawn scaled)
      const sp = cls.id === 'prism' ? 260 : 330;
      card.arrows.push({ cls: cls.id, x: 22, y: Math.tan(h.aim) * 22, ang: 0, vx: sp, vy: 0,
                         full, alpha: 1, life: cls.id === 'prism' ? 0.55 : 0.4, stuck: 0 });
      h.drawing = false; h.charge = 0; h.release = 0;
    },

    render(c) {
      if (!this.active) return;
      const now = performance.now();
      const dt = Math.min((now - this.last) / 1000, 0.05);
      this.last = now;
      this.t += dt;
      if (this.closing) {
        this.fade = Math.min(1, this.fade + dt / 0.35);
        if (this.fade >= 1) { this.active = false; return; }
      }
      cards.forEach((cd, i) => this.animate(cd, dt, i === this.idx));

      const a = 1 - this.fade;
      c.save();
      c.globalAlpha = a;
      c.fillStyle = 'rgba(8,13,26,0.82)';
      c.fillRect(0, 0, W, H);

      // title
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = WHITE;
      c.font = `700 30px ${FONT}`;
      c.letterSpacing = '14px';
      const cardH = Math.min(500, H - 200);
      const top = Math.max(110, H / 2 - cardH / 2 + 20);
      c.fillText('CHOOSE YOUR SHARD', W / 2, top - 56);
      c.letterSpacing = '0px';

      const cw = Math.min(380, (W - 120) / 2), gap = 36;
      const x0 = W / 2 - cw - gap / 2;
      this.rects = [];
      cards.forEach((cd, i) => {
        const x = x0 + i * (cw + gap), y = top - cd.hover * 6;
        this.rects.push({ x, y: top, w: cw, h: cardH });
        this.card(c, cd, x, y, cw, cardH, i === this.idx);
      });

      c.font = `600 12px ${FONT}`;
      c.letterSpacing = '3px';
      c.fillStyle = SUB;
      c.fillText('A / D TO SWITCH  ·  ENTER OR CLICK TO BEGIN', W / 2, top + cardH + 40);
      c.letterSpacing = '0px';

      // pointer: a small diamond, since the canvas hides the system cursor
      if (window.Bow && Bow.mouse.seen) {
        const m = Bow.mouse;
        c.fillStyle = WHITE;
        c.beginPath(); c.moveTo(m.x, m.y - 6); c.lineTo(m.x + 6, m.y); c.lineTo(m.x, m.y + 6); c.lineTo(m.x - 6, m.y); c.closePath();
        c.fill();
      }
      c.restore();
    },

    card(c, cd, x, y, w, h, selected) {
      const cls = HeroClasses[cd.id];
      // panel: navy slab with a cut corner, outlined in teal when selected
      const cut = 22;
      const pts = [[x, y], [x + w - cut, y], [x + w, y + cut], [x + w, y + h], [x + cut, y + h], [x, y + h - cut]];
      c.beginPath();
      pts.forEach((p, i) => i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]));
      c.closePath();
      c.fillStyle = selected ? '#1a2a47' : '#131f36';
      c.fill();
      c.strokeStyle = selected ? TEAL : 'rgba(150,175,215,0.25)';
      c.lineWidth = selected ? 2 : 1;
      c.stroke();

      // live preview
      const pvH = Math.min(210, h * 0.42), cx = x + w / 2 - 36, cy = y + 26 + pvH / 2;
      c.save();
      c.beginPath(); c.rect(x + 2, y + 2, w - 4, pvH + 20); c.clip();
      const S = Math.min(4.2, pvH / 46);
      c.translate(cx, cy);
      c.scale(S, S);
      c.globalAlpha *= selected ? 1 : 0.55;
      for (const ar of cd.arrows) Heroes.drawArrow(c, ar);
      Heroes.draw(c, cd.hero, { cls, glow: S, scale: 1 });
      c.restore();

      // name, epithet
      let ty = y + pvH + 58;
      c.textAlign = 'left';
      c.fillStyle = WHITE;
      c.font = `700 26px ${FONT}`;
      c.letterSpacing = '6px';
      c.fillText(cls.name.toUpperCase(), x + 28, ty);
      c.letterSpacing = '0px';
      c.fillStyle = TEAL;
      c.font = `600 13px ${FONT}`;
      c.fillText(cls.epithet, x + 28, ty + 26);

      // stats as segmented bars
      ty += 58;
      c.font = `700 10px ${FONT}`;
      c.letterSpacing = '2px';
      const names = Object.keys(cls.stats);
      names.forEach((k, i) => {
        const col = i % 2, row = Math.floor(i / 2);
        const sx = x + 28 + col * ((w - 56) / 2 + 6), sy = ty + row * 28;
        c.fillStyle = SUB;
        c.fillText(k.toUpperCase(), sx, sy);
        for (let s = 0; s < 5; s++) {
          c.fillStyle = s < cls.stats[k] ? WHITE : 'rgba(200,220,255,0.12)';
          c.fillRect(sx + s * 21, sy + 9, 18, 4);
        }
      });
      c.letterSpacing = '0px';

      // traits
      ty += 72;
      c.font = `400 13px ${FONT}`;
      c.fillStyle = 'rgba(225,233,247,0.9)';
      for (const line of cls.traits) {
        c.fillText(line, x + 28, ty, w - 56);
        ty += 21;
      }
    },

    hit(mx, my) {
      return this.rects.findIndex(r => mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h);
    },
  };

  // keys: capture phase, registered before pause.js, so nothing else sees them
  window.addEventListener('keydown', (e) => {
    if (!ClassSelect.active) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat || ClassSelect.closing) return;
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') ClassSelect.move(-1);
    else if (e.code === 'ArrowRight' || e.code === 'KeyD') ClassSelect.move(1);
    else if (e.code === 'Enter' || e.code === 'Space' || e.code === 'NumpadEnter') ClassSelect.start();
  }, true);
  window.addEventListener('keyup', (e) => {
    if (ClassSelect.active) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  const cv = document.getElementById('game');
  cv.addEventListener('mousemove', (e) => {
    if (!ClassSelect.active || ClassSelect.closing) return;
    const i = ClassSelect.hit(e.clientX, e.clientY);
    if (i >= 0 && i !== ClassSelect.idx) ClassSelect.move(i - ClassSelect.idx);
  });
  cv.addEventListener('click', (e) => {
    if (!ClassSelect.active || ClassSelect.closing) return;
    const i = ClassSelect.hit(e.clientX, e.clientY);
    if (i >= 0) { ClassSelect.idx = i; ClassSelect.start(); }
  });

  window.ClassSelect = ClassSelect;
})();
