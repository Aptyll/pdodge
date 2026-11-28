// ---------------------------------------------------------------------------
// Player settings shared by the pause menu, music and sound effects.
// Loaded before every other script so anything can read it at startup.
//
//   GameSettings.music, GameSettings.sfx   volumes, 0..1
//   GameSettings.set('music', 0.5)         clamps, saves, notifies
//   GameSettings.onChange(fn)              fn(GameSettings) after each change;
//                                          returns a function that unsubscribes
// ---------------------------------------------------------------------------

(function () {
  const STORAGE_KEY = 'particleDodge.settings';
  const DEFAULTS = { music: 0.6, sfx: 0.8 };
  const listeners = new Set();

  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; } catch { saved = {}; }

  const settings = {
    set(key, value) {
      if (!(key in DEFAULTS)) return;
      const v = Math.max(0, Math.min(1, Number(value)));
      if (!Number.isFinite(v) || v === settings[key]) return;
      settings[key] = v;
      try {
        const out = {};
        for (const k in DEFAULTS) out[k] = settings[k];
        localStorage.setItem(STORAGE_KEY, JSON.stringify(out));
      } catch {}
      for (const fn of listeners) {
        try { fn(settings); } catch (err) { console.error(err); }
      }
    },
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };

  for (const k in DEFAULTS) {
    const v = Number(saved[k]);
    settings[k] = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : DEFAULTS[k];
  }

  window.GameSettings = settings;
})();
