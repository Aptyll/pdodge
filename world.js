// ---------------------------------------------------------------------------
// The open world: regions, their layout, beacons and enemy placement.
//
// The map is a plus shape of five square regions. Ember is the hub in the
// middle; the other four regions sit on its sides, and the four corners are
// void. Walls with gates separate Ember from its neighbours.
//
// Design rules this file encodes:
//   * COLOR = PLACE. Every region has one hue. Enemies are drawn in the hue of
//     the region they live in, and they never leave it.
//   * Each region is home to one enemy kind (see behaviors.js).
//   * Just inside each gate of an outer region there is a walled "pen"
//     holding a couple of that region's enemies, so you can watch how they move from
//     safety before you meet them in the open. This replaces intro scenes.
//   * Beacons are checkpoints. Enemies cannot enter a beacon's ring.
//
// The big structure (where regions, gates, beacons and pens are) is authored
// below. The smaller detail inside each region (blocks, enemy positions) is
// generated from a fixed seed in a style that suits the region, so the world
// is the same every time you play.
// ---------------------------------------------------------------------------

const REGION_SIZE = 3200;
const WORLD_CELLS = 3;
const WORLD_SIZE = REGION_SIZE * WORLD_CELLS;
const BORDER_WALL = 60;
const GATE_WIDTH = 380;
const BEACON_RING = 150;      // enemies bounce off this circle around a beacon

// `face` is the side of the region that touches Ember. `tier` scales enemy
// speed the way the old level number did.
const REGIONS = [
  { id: 'ember',   name: 'Ember',   color: '#ff4d5e', glow: '#1e1013', kind: 'drift',  cell: [1, 1], tier: 2,  count: 34 },
  { id: 'current', name: 'Current', color: '#3dd6f5', glow: '#0d1a1f', kind: 'weave',  cell: [0, 1], tier: 5,  count: 26, face: 'east'  },
  { id: 'bloom',   name: 'Bloom',   color: '#a66bff', glow: '#161020', kind: 'pulse',  cell: [1, 0], tier: 7,  count: 24, face: 'south' },
  { id: 'hunt',    name: 'Hunt',    color: '#ff9f43', glow: '#1f160d', kind: 'seek',   cell: [2, 1], tier: 9,  count: 16, face: 'west'  },
  { id: 'storm',   name: 'Storm',   color: '#ffe14d', glow: '#1c1a0c', kind: 'charge', cell: [1, 2], tier: 11, count: 20, face: 'north' },
];

// Beacon positions as fractions of their region. The first Ember beacon is
// where a new game starts.
const BEACON_SPOTS = {
  ember:   [[0.5, 0.5]],
  current: [[0.62, 0.5], [0.18, 0.22]],
  bloom:   [[0.5, 0.6], [0.24, 0.16]],
  hunt:    [[0.42, 0.52], [0.84, 0.84]],
  storm:   [[0.5, 0.42], [0.78, 0.84]],
};
const START_BEACON = 'ember-0';

function regionRect(r) {
  return { x: r.cell[0] * REGION_SIZE, y: r.cell[1] * REGION_SIZE, w: REGION_SIZE, h: REGION_SIZE };
}

// Region-local coordinates measured from the side that faces Ember:
// `along` runs along that side (0..1), `depth` is distance into the region.
function fromFace(region, along, depth) {
  const R = regionRect(region), S = REGION_SIZE;
  switch (region.face) {
    case 'east':  return { x: R.x + S - depth, y: R.y + along * S };
    case 'west':  return { x: R.x + depth,     y: R.y + along * S };
    case 'south': return { x: R.x + along * S, y: R.y + S - depth };
    case 'north': return { x: R.x + along * S, y: R.y + depth };
  }
}

function regionAt(x, y) {
  const cx = Math.floor(x / REGION_SIZE), cy = Math.floor(y / REGION_SIZE);
  return REGIONS.find(r => r.cell[0] === cx && r.cell[1] === cy) || null;
}

function rectsOverlap(a, b, gap = 0) {
  return a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;
}

function circleHitsRect(cx, cy, r, b) {
  const nx = Math.max(b.x, Math.min(cx, b.x + b.w)), ny = Math.max(b.y, Math.min(cy, b.y + b.h));
  const dx = cx - nx, dy = cy - ny;
  return dx * dx + dy * dy < r * r;
}

// --- region detail generators ----------------------------------------------
// Each takes (rng, rect, fits) and returns blocks. `fits(block)` says whether
// a block avoids safe zones (gates, beacons, pens).

function scatterBlocks(rng, rect, n, fits, opt = {}) {
  const { minLong = 140, maxLong = 520, minThick = 50, maxThick = 100, gap = 80 } = opt;
  const out = [];
  for (let i = 0, tries = 0; i < n && tries < n * 40; tries++) {
    const long = minLong + rng() * (maxLong - minLong), thick = minThick + rng() * (maxThick - minThick);
    const horiz = rng() < 0.5;
    const b = { w: horiz ? long : thick, h: horiz ? thick : long };
    b.x = rect.x + rng() * (rect.w - b.w);
    b.y = rect.y + rng() * (rect.h - b.h);
    if (!fits(b) || out.some(o => rectsOverlap(b, o, gap))) continue;
    out.push(b);
    i++;
  }
  return out;
}

// Current: long river banks with breaks in them, running across the region.
function riverBanks(rng, rect, fits) {
  const out = [], rows = 6;
  for (let i = 0; i < rows; i++) {
    const y = rect.y + (i + 0.5) * rect.h / rows + (rng() - 0.5) * 120;
    let x = rect.x + rng() * 300;
    while (x < rect.x + rect.w - 200) {
      const len = 420 + rng() * 700;
      const b = { x, y, w: Math.min(len, rect.x + rect.w - x), h: 44 };
      if (fits(b)) out.push(b);
      x += len + 240 + rng() * 260;
    }
  }
  return out;
}

// Bloom: clusters of small square stones.
function stoneClusters(rng, rect, fits) {
  const out = [];
  for (let c = 0; c < 16; c++) {
    const cx = rect.x + 250 + rng() * (rect.w - 500), cy = rect.y + 250 + rng() * (rect.h - 500);
    const n = 3 + Math.floor(rng() * 3);
    for (let i = 0, tries = 0; i < n && tries < 40; tries++) {
      const s = 50 + rng() * 70, a = rng() * TAU, d = rng() * 200;
      const b = { x: cx + Math.cos(a) * d - s / 2, y: cy + Math.sin(a) * d - s / 2, w: s, h: s };
      if (!fits(b) || out.some(o => rectsOverlap(b, o, 46))) continue;
      out.push(b);
      i++;
    }
  }
  return out;
}

// Hunt: a loose maze. Recursive backtracker on a coarse grid, then some
// extra walls knocked out so there are loops and you can't get cornered.
function maze(rng, rect, fits) {
  const n = 9, cell = rect.w / n, t = 40;
  const id = (i, j) => j * n + i;
  // walls[k] for the east edge of cell k and the south edge of cell k
  const east = new Array(n * n).fill(true), south = new Array(n * n).fill(true);
  const seen = new Array(n * n).fill(false);
  const stack = [[Math.floor(rng() * n), Math.floor(rng() * n)]];
  seen[id(...stack[0])] = true;
  while (stack.length) {
    const [i, j] = stack[stack.length - 1];
    const opts = [[1, 0], [-1, 0], [0, 1], [0, -1]]
      .map(([di, dj]) => [i + di, j + dj, di, dj])
      .filter(([a, b]) => a >= 0 && b >= 0 && a < n && b < n && !seen[id(a, b)]);
    if (!opts.length) { stack.pop(); continue; }
    const [a, b, di, dj] = opts[Math.floor(rng() * opts.length)];
    if (di === 1) east[id(i, j)] = false;
    if (di === -1) east[id(a, b)] = false;
    if (dj === 1) south[id(i, j)] = false;
    if (dj === -1) south[id(a, b)] = false;
    seen[id(a, b)] = true;
    stack.push([a, b]);
  }
  const out = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      if (i < n - 1 && east[id(i, j)] && rng() > 0.3) {
        const b = { x: rect.x + (i + 1) * cell - t / 2, y: rect.y + j * cell - t / 2, w: t, h: cell + t };
        if (fits(b)) out.push(b);
      }
      if (j < n - 1 && south[id(i, j)] && rng() > 0.3) {
        const b = { x: rect.x + i * cell - t / 2, y: rect.y + (j + 1) * cell - t / 2, w: cell + t, h: t };
        if (fits(b)) out.push(b);
      }
    }
  }
  return out;
}

// Storm: wide open ground with scattered pillars to break line of sight.
function pillars(rng, rect, fits) {
  const out = [];
  for (let i = 0, tries = 0; i < 34 && tries < 1500; tries++) {
    const s = 60 + rng() * 60;
    const b = { x: rect.x + rng() * (rect.w - s), y: rect.y + rng() * (rect.h - s), w: s, h: s };
    if (!fits(b) || out.some(o => rectsOverlap(b, o, 240))) continue;
    out.push(b);
    i++;
  }
  return out;
}

const DETAIL = {
  ember:   (rng, rect, fits) => scatterBlocks(rng, rect, 26, fits),
  current: riverBanks,
  bloom:   stoneClusters,
  hunt:    maze,
  storm:   pillars,
};

// --- spatial grid so collision only checks nearby blocks --------------------

function makeGrid(blocks, size = 256) {
  const cells = new Map();
  for (const b of blocks) {
    for (let i = Math.floor(b.x / size); i <= Math.floor((b.x + b.w) / size); i++) {
      for (let j = Math.floor(b.y / size); j <= Math.floor((b.y + b.h) / size); j++) {
        const k = i * 4096 + j;
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(b);
      }
    }
  }
  let stamp = 0;
  return {
    // blocks touching the box [x0,x1] x [y0,y1], each once
    query(x0, y0, x1, y1) {
      stamp++;
      const out = [];
      for (let i = Math.floor(x0 / size); i <= Math.floor(x1 / size); i++) {
        for (let j = Math.floor(y0 / size); j <= Math.floor(y1 / size); j++) {
          const list = cells.get(i * 4096 + j);
          if (!list) continue;
          for (const b of list) if (b.stamp !== stamp) { b.stamp = stamp; out.push(b); }
        }
      }
      return out;
    },
  };
}

// --- build -----------------------------------------------------------------

function buildWorld() {
  const S = REGION_SIZE, rng = mulberry32(20261128);
  const blocks = [], beacons = [], pens = [], safe = [], particles = [];

  // corners are void
  for (const [cx, cy] of [[0, 0], [2, 0], [0, 2], [2, 2]]) {
    blocks.push({ x: cx * S, y: cy * S, w: S, h: S, void: true });
  }

  // Ember's border walls, two gates per side at 30% and 70% along
  const ember = REGIONS[0], E = regionRect(ember), gates = [];
  const half = BORDER_WALL / 2;
  for (const side of ['west', 'east', 'north', 'south']) {
    const vertical = side === 'west' || side === 'east';
    const fixed = side === 'west' ? E.x : side === 'east' ? E.x + S : side === 'north' ? E.y : E.y + S;
    const start = vertical ? E.y : E.x;
    const openings = [0.3, 0.7].map(f => start + f * S);
    let cur = start;
    for (const o of [...openings, start + S + GATE_WIDTH / 2]) {
      const end = o - GATE_WIDTH / 2;
      if (end > cur) {
        blocks.push(vertical
          ? { x: fixed - half, y: cur, w: BORDER_WALL, h: end - cur }
          : { x: cur, y: fixed - half, w: end - cur, h: BORDER_WALL });
      }
      cur = o + GATE_WIDTH / 2;
    }
    for (const o of openings) {
      const g = vertical ? { x: fixed, y: o } : { x: o, y: fixed };
      gates.push(g);
      safe.push({ x: g.x, y: g.y, r: 320 });
    }
  }

  // beacons
  for (const r of REGIONS) {
    const R = regionRect(r);
    BEACON_SPOTS[r.id].forEach(([fx, fy], i) => {
      const b = { id: `${r.id}-${i}`, region: r, x: R.x + fx * S, y: R.y + fy * S, lit: false };
      beacons.push(b);
      safe.push({ x: b.x, y: b.y, r: 300 });
    });
  }

  // a pen just inside each gate of an outer region, right in view as you
  // walk through
  for (const r of REGIONS) {
    if (!r.face) continue;
    for (const along of [0.3, 0.7]) {
      const c = fromFace(r, along, 560), inner = 280, t = 24;
      const box = { x: c.x - inner / 2, y: c.y - inner / 2, w: inner, h: inner };
      blocks.push(
        { x: box.x - t, y: box.y - t, w: inner + t * 2, h: t, pen: true },
        { x: box.x - t, y: box.y + inner, w: inner + t * 2, h: t, pen: true },
        { x: box.x - t, y: box.y, w: t, h: inner, pen: true },
        { x: box.x + inner, y: box.y, w: t, h: inner, pen: true },
      );
      pens.push({ region: r, box });
    }
  }

  const fits = (b) => {
    if (safe.some(z => circleHitsRect(z.x, z.y, z.r, b))) return false;
    if (pens.some(p => rectsOverlap(b, p.box, 160))) return false;
    return true;
  };

  // region detail
  for (const r of REGIONS) {
    const R = regionRect(r), pad = 90;
    const inner = { x: R.x + pad, y: R.y + pad, w: R.w - pad * 2, h: R.h - pad * 2 };
    blocks.push(...DETAIL[r.id](rng, inner, fits));
  }

  const grid = makeGrid(blocks);
  const hitsBlock = (x, y, r) => grid.query(x - r, y - r, x + r, y + r).some(b => circleHitsRect(x, y, r, b));

  // enemies: each lives inside its region (or pen) and is drawn in its color
  function spawn(r, bounds, avoidSafe) {
    const behavior = Behaviors[r.kind];
    for (let tries = 0; tries < 60; tries++) {
      const p = { type: r.kind, behavior, region: r, color: r.color, bounds, x: 0, y: 0, vx: 0, vy: 0, r: 8 };
      behavior.spawn(p, rng, r.tier);
      p.x = bounds.x + p.r + rng() * (bounds.w - p.r * 2);
      p.y = bounds.y + p.r + rng() * (bounds.h - p.r * 2);
      if (avoidSafe && safe.some(z => Math.hypot(p.x - z.x, p.y - z.y) < z.r + 60)) continue;
      if (avoidSafe && pens.some(pn => circleHitsRect(p.x, p.y, p.r + 40, pn.box))) continue;
      if (hitsBlock(p.x, p.y, p.r + 2)) continue;
      return p;
    }
    return null;
  }
  for (const r of REGIONS) {
    const R = regionRect(r);
    for (let i = 0; i < r.count; i++) {
      const p = spawn(r, R, true);
      if (p) particles.push(p);
    }
  }
  for (const pn of pens) {
    for (let i = 0; i < 2; i++) {
      const p = spawn(pn.region, pn.box, false);
      if (p) particles.push(p);
    }
  }

  return { w: WORLD_SIZE, h: WORLD_SIZE, blocks, grid, beacons, gates, pens, particles };
}
