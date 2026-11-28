// ---------------------------------------------------------------------------
// Pause menu: Esc (or the button in the corner) freezes the game and opens a
// menu with Resume, Restart (or Respawn) and volume sliders.
//
// While paused, game.js skips update() entirely (see frame()), so the
// simulation, any timers and input all stop; only rendering continues behind
// the menu. Keys pressed while paused never reach the game.
//
// The menu knows nothing about levels. Everything game specific goes through
// the hooks below, so a different game structure (e.g. an open world) only
// has to replace them:
//
//   PauseMenu.paused             true while the menu is open
//   PauseMenu.pause() / resume() / toggle() / restart()
//   PauseMenu.hooks.restart()    what Restart does
//   PauseMenu.hooks.restartLabel() text for that button and its help line
//   PauseMenu.hooks.status()     one line of text under PAUSED ('' hides it)
//   PauseMenu.hooks.accent()     CSS color for the title and sliders
//   PauseMenu.hooks.onPause() / onResume()
//   window events 'pdodge:pause' and 'pdodge:resume'
// ---------------------------------------------------------------------------

(function () {
  const css = `
  .pd-pause-btn {
    position: fixed; top: 14px; right: 14px; width: 36px; height: 36px;
    border: 1.5px solid rgba(255,255,255,0.5); border-radius: 8px;
    background: rgba(0,0,0,0.25); cursor: pointer; opacity: 0.45;
    display: flex; align-items: center; justify-content: center; gap: 4px;
    transition: opacity 0.15s; padding: 0; z-index: 10;
  }
  .pd-pause-btn:hover, .pd-pause-btn:focus-visible { opacity: 1; outline: none; }
  .pd-pause-btn span { width: 3px; height: 12px; background: #fff; border-radius: 1px; }
  .pd-pause-btn[hidden] { display: none; }

  .pd-pause {
    position: fixed; inset: 0; z-index: 20;
    display: flex; align-items: center; justify-content: center;
    background: rgba(0,0,0,0.55);
    -webkit-backdrop-filter: blur(4px); backdrop-filter: blur(4px);
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #fff;
    opacity: 0; visibility: hidden; transition: opacity 0.14s, visibility 0s 0.14s;
    --accent: #ffffff;
  }
  .pd-pause.open { opacity: 1; visibility: visible; transition: opacity 0.14s; }
  .pd-panel {
    width: min(340px, calc(100vw - 32px)); padding: 28px 28px 22px;
    border: 1px solid rgba(255,255,255,0.14); border-radius: 14px;
    background: rgba(8,8,11,0.82); box-shadow: 0 20px 60px rgba(0,0,0,0.6);
    transform: translateY(6px) scale(0.98); transition: transform 0.14s;
  }
  .pd-pause.open .pd-panel { transform: none; }
  .pd-title {
    margin: 0; text-align: center; font-weight: 600; font-size: 13px;
    letter-spacing: 6px; text-indent: 6px; color: var(--accent);
  }
  .pd-sub {
    margin: 8px 0 22px; text-align: center; font-weight: 300; font-size: 14px;
    color: rgba(255,255,255,0.7);
  }
  .pd-btn {
    display: flex; justify-content: space-between; align-items: center;
    width: 100%; margin: 0 0 8px; padding: 12px 14px;
    border: 1.5px solid rgba(255,255,255,0.22); border-radius: 8px;
    background: transparent; color: #fff; font: inherit; font-size: 15px;
    cursor: pointer; text-align: left;
  }
  .pd-btn:hover, .pd-btn:focus-visible { border-color: #fff; outline: none; }
  .pd-btn:focus-visible { background: #fff; color: #000; }
  .pd-btn:focus-visible kbd { color: rgba(0,0,0,0.55); border-color: rgba(0,0,0,0.3); }
  .pd-pause kbd {
    font: inherit; font-size: 11px; letter-spacing: 1px; color: rgba(255,255,255,0.55);
    border: 1px solid rgba(255,255,255,0.25); border-radius: 4px; padding: 1px 6px;
  }
  .pd-section {
    margin: 20px 0 10px; font-size: 11px; font-weight: 600; letter-spacing: 3px;
    color: rgba(255,255,255,0.45);
  }
  .pd-row { display: grid; grid-template-columns: 1fr auto; row-gap: 6px; margin-bottom: 14px; }
  .pd-row label { font-size: 14px; }
  .pd-row output { font-size: 13px; color: rgba(255,255,255,0.6); font-variant-numeric: tabular-nums; }
  .pd-row input { grid-column: 1 / -1; }
  .pd-pause input[type=range] {
    -webkit-appearance: none; appearance: none; width: 100%; height: 22px;
    margin: 0; background: transparent; cursor: pointer;
  }
  .pd-pause input[type=range]:focus { outline: none; }
  .pd-pause input[type=range]::-webkit-slider-runnable-track {
    height: 4px; border-radius: 2px;
    background: linear-gradient(to right, var(--accent) var(--fill, 50%), rgba(255,255,255,0.18) var(--fill, 50%));
  }
  .pd-pause input[type=range]::-moz-range-track { height: 4px; border-radius: 2px; background: rgba(255,255,255,0.18); }
  .pd-pause input[type=range]::-moz-range-progress { height: 4px; border-radius: 2px; background: var(--accent); }
  .pd-pause input[type=range]::-webkit-slider-thumb {
    -webkit-appearance: none; width: 14px; height: 14px; margin-top: -5px;
    border: 0; border-radius: 3px; background: #fff;
  }
  .pd-pause input[type=range]::-moz-range-thumb { width: 14px; height: 14px; border: 0; border-radius: 3px; background: #fff; }
  .pd-pause input[type=range]:focus-visible::-webkit-slider-thumb { box-shadow: 0 0 0 4px rgba(255,255,255,0.3); }
  .pd-pause input[type=range]:focus-visible::-moz-range-thumb { box-shadow: 0 0 0 4px rgba(255,255,255,0.3); }
  .pd-help {
    display: grid; grid-template-columns: auto 1fr; gap: 6px 12px; align-items: center;
    margin-top: 18px; padding-top: 16px; border-top: 1px solid rgba(255,255,255,0.1);
    font-size: 12px; color: rgba(255,255,255,0.55);
  }
  .pd-help kbd { justify-self: start; }
  `;

  const html = `
  <div class="pd-panel" role="dialog" aria-modal="true" aria-labelledby="pd-title">
    <h2 class="pd-title" id="pd-title">PAUSED</h2>
    <p class="pd-sub" data-sub></p>
    <button class="pd-btn" data-action="resume" type="button">Resume <kbd>ESC</kbd></button>
    <button class="pd-btn" data-action="restart" type="button"><span data-restart-label>Restart</span> <kbd>R</kbd></button>
    <div class="pd-section">VOLUME</div>
    <div class="pd-row">
      <label for="pd-music">Music</label><output data-out="music"></output>
      <input id="pd-music" type="range" min="0" max="100" step="5" data-setting="music">
    </div>
    <div class="pd-row">
      <label for="pd-sfx">Sound effects</label><output data-out="sfx"></output>
      <input id="pd-sfx" type="range" min="0" max="100" step="5" data-setting="sfx">
    </div>
    <div class="pd-help">
      <kbd>WASD / ARROWS</kbd><span>Move</span>
      <kbd>SPACE</kbd><span>Dash</span>
      <kbd>SHIFT (HOLD)</kbd><span>Grapple a post</span>
      <kbd>R</kbd><span data-restart-label>Restart</span>
      <kbd>ESC</kbd><span>Pause</span>
    </div>
  </div>`;

  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  const button = document.createElement('button');
  button.className = 'pd-pause-btn';
  button.type = 'button';
  button.title = 'Pause (Esc)';
  button.setAttribute('aria-label', 'Pause');
  button.innerHTML = '<span></span><span></span>';
  document.body.appendChild(button);

  const overlay = document.createElement('div');
  overlay.className = 'pd-pause';
  overlay.innerHTML = html;
  overlay.setAttribute('aria-hidden', 'true');
  document.body.appendChild(overlay);

  const sub = overlay.querySelector('[data-sub]');
  const sliders = [...overlay.querySelectorAll('input[data-setting]')];
  const settings = window.GameSettings;

  // Glue between the menu and the game. It feature-detects so it works with
  // both the level-based game and the open-world rework (no levels; R queues
  // a respawn at the last beacon). Once one structure is settled, these can
  // be trimmed to just that one.
  const isOpenWorld = () => typeof buildLevel !== 'function' && typeof respawnQueued !== 'undefined';
  const hooks = {
    restart() {
      if (isOpenWorld()) respawnQueued = true;          // applied on the first frame after resume
      else buildLevel(game.level);
    },
    restartLabel() { return isOpenWorld() ? 'Respawn at beacon' : 'Restart level'; },
    status() {
      if (isOpenWorld()) return game.region ? game.region.name : '';
      const parts = [`Level ${game.level}`];
      if (game.zone) parts.push(`${game.zone.name} ${game.tier + 1}/${game.tiers}`);
      if (typeof bests !== 'undefined' && bests[game.level] !== undefined) parts.push(`Best ${bests[game.level].toFixed(2)}s`);
      return parts.join('  ·  ');
    },
    accent() { return game.zone ? game.zone.color : '#ffffff'; },
    onPause() { game.shake = 0; },               // a frozen screen shake would jitter under the menu
    onResume() { dashQueued = false; },          // drop a dash queued just before pausing
  };

  function callHook(name, fallback) {
    try { return hooks[name] ? hooks[name]() : fallback; } catch (err) { console.error(err); return fallback; }
  }

  const menu = {
    hooks,
    paused: false,
    pause() {
      if (menu.paused) return;
      menu.paused = true;
      callHook('onPause');
      refresh();
      overlay.classList.add('open');
      overlay.setAttribute('aria-hidden', 'false');
      button.hidden = true;
      overlay.querySelector('[data-action="resume"]').focus({ preventScroll: true });
      window.dispatchEvent(new Event('pdodge:pause'));
    },
    resume() {
      if (!menu.paused) return;
      menu.paused = false;
      overlay.classList.remove('open');
      overlay.setAttribute('aria-hidden', 'true');
      button.hidden = false;
      if (document.activeElement && overlay.contains(document.activeElement)) document.activeElement.blur();
      callHook('onResume');                    // e.g. drop input queued just before pausing
      window.dispatchEvent(new Event('pdodge:resume'));
    },
    toggle() { menu.paused ? menu.resume() : menu.pause(); },
    restart() {
      callHook('restart');
      menu.resume();
    },
  };
  window.PauseMenu = menu;

  function refresh() {
    overlay.style.setProperty('--accent', callHook('accent', '#ffffff'));
    const status = callHook('status', '');
    sub.textContent = status;
    sub.style.visibility = status ? 'visible' : 'hidden';
    const label = callHook('restartLabel', 'Restart');
    for (const el of overlay.querySelectorAll('[data-restart-label]')) el.textContent = label;
    for (const s of sliders) showSlider(s);
  }

  function showSlider(input) {
    const key = input.dataset.setting;
    const pct = Math.round((settings ? settings[key] : 1) * 100);
    input.value = pct;
    input.style.setProperty('--fill', pct + '%');
    overlay.querySelector(`[data-out="${key}"]`).textContent = pct + '%';
  }

  for (const input of sliders) {
    input.addEventListener('input', () => {
      if (settings) settings.set(input.dataset.setting, input.value / 100);
      showSlider(input);
    });
  }

  overlay.addEventListener('click', (e) => {
    const action = e.target.closest('[data-action]');
    if (action) menu[action.dataset.action]();
    else if (e.target === overlay) menu.resume();         // click outside the panel
  });
  button.addEventListener('click', () => { menu.pause(); });

  // Up/Down walk the menu; Left/Right are left to the sliders.
  function moveFocus(dir) {
    const items = [...overlay.querySelectorAll('.pd-btn, input[type=range]')];
    const i = items.indexOf(document.activeElement);
    const next = i < 0 ? 0 : (i + dir + items.length) % items.length;
    items[next].focus({ preventScroll: true });
  }

  // Capture phase on window runs before game.js's keydown listener, so while
  // the menu is open the game never sees a key.
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' || e.code === 'KeyP') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) menu.toggle();
      return;
    }
    if (!menu.paused) return;
    e.stopImmediatePropagation();
    if (e.repeat && e.code === 'KeyR') { e.preventDefault(); return; }
    switch (e.code) {
      case 'ArrowUp': case 'KeyW': e.preventDefault(); moveFocus(-1); break;
      case 'ArrowDown': case 'KeyS': case 'Tab':
        e.preventDefault(); moveFocus(e.code === 'Tab' && e.shiftKey ? -1 : 1); break;
      case 'KeyR': e.preventDefault(); menu.restart(); break;
      // Space is dash: don't let a mashed dash "click" the focused Resume button.
      // Enter still activates buttons.
      case 'Space': e.preventDefault(); break;
      case 'ArrowLeft': case 'ArrowRight': case 'KeyA': case 'KeyD': {
        const el = document.activeElement;
        if (el && el.type === 'range') {
          if (e.code === 'KeyA' || e.code === 'KeyD') {
            e.preventDefault();
            el.value = Number(el.value) + (e.code === 'KeyD' ? 5 : -5);
            el.dispatchEvent(new Event('input'));
          }
        } else e.preventDefault();
        break;
      }
    }
  }, true);

  // Some browsers activate a focused button on Space keyup, so block that too.
  window.addEventListener('keyup', (e) => {
    if (menu.paused && e.code === 'Space') e.preventDefault();
  }, true);

  // Pause automatically when the tab or window loses focus.
  document.addEventListener('visibilitychange', () => { if (document.hidden) menu.pause(); });
  window.addEventListener('blur', () => menu.pause());
})();
