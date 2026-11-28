// ---------------------------------------------------------------------------
// The open world: regions, their layout, beacons and enemy placement.
//
// The map is a plus shape of five square regions. Ember is the hub in the
// middle; the other four regions sit on its sides, and the four corners are
// void. Walls with gates separate Ember from its neighbours.
//
// Design rules this file encodes:
//   * COLOR = PLACE for the world: each region has its own crystal accent and
//     backdrop tint. Enemies are always magenta and never leave their region.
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
// `color` is the region's crystal accent; `glow` tints the navy backdrop.
const REGIONS = [
  { id: 'ember',   name: 'Ember',   color: '#2fe0c0', glow: '#22345a', kind: 'drift',  cell: [1, 1], tier: 2,  count: 34 },
  { id: 'current', name: 'Current', color: '#4aa8ff', glow: '#1b3160', kind: 'weave',  cell: [0, 1], tier: 5,  count: 26, face: 'east'  },
  { id: 'bloom',   name: 'Bloom',   color: '#a98bff', glow: '#2b2b5e', kind: 'pulse',  cell: [1, 0], tier: 7,  count: 24, face: 'south' },
  { id: 'hunt',    name: 'Hunt',    color: '#ffb648', glow: '#30304c', kind: 'seek',   cell: [2, 1], tier: 9,  count: 16, face: 'west'  },
  { id: 'storm',   name: 'Storm',   color: '#d8f26a', glow: '#26364e', kind: 'charge', cell: [1, 2], tier: 11, count: 20, face: 'north' },
];

// Enemies are all one hot magenta so danger always reads at a glance against
// the cool navy and the region accents. Shape and motion tell kinds apart.
const ENEMY_COLOR = '#ff3d8b';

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

// --- polygons ----------------------------------------------------------------
// Every block is a convex polygon `pts` (clockwise on screen). x, y, w, h are
// its bounding box, used by the spatial grid and the layout rules.

function poly(pts, extra = {}) {
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { ...extra, pts, x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

function rectPoly(b, extra = {}) {
  return poly([[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]], { ...b, ...extra });
}

function rotatedRect(cx, cy, w, h, ang) {
  const c = Math.cos(ang), s = Math.sin(ang);
  return poly([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]
    .map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]));
}

// Region styles for turning a rectangle into an angular slab.
const SHAPES = {
  // tilted slab with one corner sheared off
  slab(b, rng) {
    const ang = (rng() < 0.5 ? -1 : 1) * (0.15 + rng() * 0.55);
    const p = rotatedRect(b.x + b.w / 2, b.y + b.h / 2, b.w, b.h, ang);
    const i = Math.floor(rng() * 4), a = p.pts[i], n = p.pts[(i + 1) % 4], pr = p.pts[(i + 3) % 4];
    const k = 0.25 + rng() * 0.3;
    const pts = p.pts.slice();
    pts.splice(i, 1, lerpPt(a, pr, k), lerpPt(a, n, k));
    return poly(pts);
  },
  tilt(b, rng) {
    return rotatedRect(b.x + b.w / 2, b.y + b.h / 2, b.w, b.h, (rng() - 0.5) * 0.25);
  },
  shard(b, rng) {
    return rotatedRect(b.x + b.w / 2, b.y + b.h / 2, b.w * (0.7 + rng() * 0.6), b.h, rng() * Math.PI);
  },
  chamfer(b) {
    const c = Math.min(b.w, b.h) * 0.45;
    const { x, y, w, h } = b;
    return poly([[x + c, y], [x + w - c, y], [x + w, y + c], [x + w, y + h - c], [x + w - c, y + h], [x + c, y + h], [x, y + h - c], [x, y + c]]);
  },
  diamond(b, rng) {
    return rotatedRect(b.x + b.w / 2, b.y + b.h / 2, b.w, b.h * (0.6 + rng() * 0.6), Math.PI / 4 + (rng() - 0.5) * 0.4);
  },
};
function lerpPt(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; }

// Is a circle touching a convex polygon? Returns the push-out normal and
// depth, or null.
function circlePoly(cx, cy, r, b) {
  if (cx + r < b.x || cx - r > b.x + b.w || cy + r < b.y || cy - r > b.y + b.h) return null;
  const pts = b.pts, n = pts.length;
  let inside = true, bestD = -Infinity, bnx = 0, bny = 0, cd2 = Infinity, cpx = 0, cpy = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i], c = pts[(i + 1) % n];
    const ex = c[0] - a[0], ey = c[1] - a[1], len = Math.hypot(ex, ey) || 1;
    const nx = ey / len, ny = -ex / len;                 // outward for clockwise points
    const d = (cx - a[0]) * nx + (cy - a[1]) * ny;
    if (d > 0) inside = false;
    if (d > bestD) { bestD = d; bnx = nx; bny = ny; }
    const t = Math.max(0, Math.min(1, ((cx - a[0]) * ex + (cy - a[1]) * ey) / (len * len)));
    const px = a[0] + ex * t, py = a[1] + ey * t, d2 = (cx - px) ** 2 + (cy - py) ** 2;
    if (d2 < cd2) { cd2 = d2; cpx = px; cpy = py; }
  }
  if (inside) return { nx: bnx, ny: bny, depth: r - bestD };
  if (cd2 >= r * r) return null;
  const d = Math.sqrt(cd2) || 1;
  return { nx: (cx - cpx) / d, ny: (cy - cpy) / d, depth: r - d };
}

// Make sure points run clockwise on screen (y down), so edge normals point out.
function clockwise(b) {
  let area = 0;
  const p = b.pts;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], c = p[(i + 1) % p.length];
    area += a[0] * c[1] - c[0] * a[1];
  }
  if (area < 0) p.reverse();
  return b;
}

// Crystal clusters growing out of some of a block's longer edges.
function growCrystals(b, rng) {
  b.crystals = [];
  if (b.void) return;
  const p = b.pts;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], c = p[(i + 1) % p.length];
    const ex = c[0] - a[0], ey = c[1] - a[1], len = Math.hypot(ex, ey);
    if (len < 90 || rng() > (b.pen ? 0 : 0.55)) continue;
    const nx = ey / len, ny = -ex / len;
    const at = 0.15 + rng() * 0.5, span = Math.min(0.35, 160 / len);
    const n = 3 + Math.floor(rng() * 5);
    for (let k = 0; k < n; k++) {
      const t = at + (k / n) * span + (rng() - 0.5) * 0.03;
      const size = 7 + rng() * 11 * (1 - Math.abs(k / n - 0.5));
      b.crystals.push({
        x: a[0] + ex * t, y: a[1] + ey * t,
        ang: Math.atan2(ny, nx) + (rng() - 0.5) * 1.1,
        size,
      });
    }
  }
}

// --- region detail generators ----------------------------------------------
// Each takes (rng, rect, fits) and returns blocks. `fits(block)` says whether
// a block avoids safe zones (gates, beacons, pens).

function scatterBlocks(rng, rect, n, fits, opt = {}) {
  const { minLong = 140, maxLong = 520, minThick = 50, maxThick = 100, gap = 80, shape = null } = opt;
  const out = [];
  for (let i = 0, tries = 0; i < n && tries < n * 40; tries++) {
    const long = minLong + rng() * (maxLong - minLong), thick = minThick + rng() * (maxThick - minThick);
    const horiz = rng() < 0.5;
    let b = { w: horiz ? long : thick, h: horiz ? thick : long };
    b.x = rect.x + rng() * (rect.w - b.w);
    b.y = rect.y + rng() * (rect.h - b.h);
    if (shape) b = shape(b, rng);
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
      const b = SHAPES.tilt({ x, y, w: Math.min(len, rect.x + rect.w - x), h: 44 }, rng);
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
      const b = SHAPES.shard({ x: cx + Math.cos(a) * d - s / 2, y: cy + Math.sin(a) * d - s / 2, w: s, h: s }, rng);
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
        const b = SHAPES.chamfer({ x: rect.x + (i + 1) * cell - t / 2, y: rect.y + j * cell - t / 2, w: t, h: cell + t });
        if (fits(b)) out.push(b);
      }
      if (j < n - 1 && south[id(i, j)] && rng() > 0.3) {
        const b = SHAPES.chamfer({ x: rect.x + i * cell - t / 2, y: rect.y + (j + 1) * cell - t / 2, w: cell + t, h: t });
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
    const b = SHAPES.diamond({ x: rect.x + rng() * (rect.w - s), y: rect.y + rng() * (rect.h - s), w: s, h: s }, rng);
    if (!fits(b) || out.some(o => rectsOverlap(b, o, 240))) continue;
    out.push(b);
    i++;
  }
  return out;
}

const DETAIL = {
  ember:   (rng, rect, fits) => scatterBlocks(rng, rect, 24, fits, { minLong: 220, maxLong: 620, minThick: 90, maxThick: 200, gap: 110, shape: SHAPES.slab }),
  current: riverBanks,
  bloom:   stoneClusters,
  hunt:    maze,
  storm:   pillars,
};

// --- movement props ----------------------------------------------------------
// Things in the world that move you. Every prop has a center (cx, cy) and a
// bounding box (x, y, w, h) for the grid. Types:
//   pad      boost pad: launches you along `ang`
//   bumper   round spring: you rebound off it, faster
//   post     grapple post: hold Shift near it to swing, release to fling
//   orb      dash orb: touching it recharges your dash
//   current  water lane (axis-aligned box) pushing along `ang`
//   wind     circular gust zone whose direction turns slowly
//   ice      slick patch (polygon): almost no friction
// The mix differs per region so each place moves differently.

const PROP_MIX = {
  ember:   { pad: 9, post: 5, bumper: 4, orb: 6, ice: 2 },
  current: { pad: 6, post: 3, orb: 6, current: true },
  bloom:   { pad: 4, bumper: 16, orb: 6 },
  hunt:    { pad: 8, post: 14, orb: 8 },
  storm:   { pad: 4, post: 10, orb: 6, ice: 6, wind: 5 },
};

function boxAround(p, rx, ry = rx) {
  return Object.assign(p, { x: p.cx - rx, y: p.cy - ry, w: rx * 2, h: ry * 2 });
}

function buildProps(rng, { hitsBlock, safe, pens }) {
  const props = [];
  const clearOf = (x, y, r, avoidSafe = 0) =>
    !hitsBlock(x, y, r) &&
    !pens.some(pn => circleHitsRect(x, y, r + 60, pn.box)) &&
    !safe.some(z => Math.hypot(x - z.x, y - z.y) < z.r * avoidSafe) &&
    !props.some(o => o.type !== 'current' && o.type !== 'wind' && Math.hypot(x - o.cx, y - o.cy) < r + 90);
  // how far you can travel from (x, y) along `ang` before hitting a slab
  const clearRun = (x, y, ang, max) => {
    const c = Math.cos(ang), s = Math.sin(ang);
    for (let d = 30; d <= max; d += 30) if (hitsBlock(x + c * d, y + s * d, 16)) return d;
    return max;
  };
  function place(R, r, avoidSafe, make) {
    for (let tries = 0; tries < 200; tries++) {
      const x = R.x + 150 + rng() * (R.w - 300), y = R.y + 150 + rng() * (R.h - 300);
      if (!clearOf(x, y, r, avoidSafe)) continue;
      const p = make(x, y);
      if (p) { props.push(p); return p; }
    }
    return null;
  }
  for (const r of REGIONS) {
    const R = regionRect(r), mix = PROP_MIX[r.id];

    // water lanes between Current's river banks, alternating direction
    if (mix.current) {
      const rows = 6, band = 210;
      for (let i = 0; i < rows - 1; i++) {
        const cy = R.y + (i + 1) * R.h / rows;
        const ang = i % 2 ? Math.PI : 0;
        props.push(boxAround({ type: 'current', cx: R.x + R.w / 2, cy, ang, strength: 1500 }, R.w / 2 - 20, band / 2));
      }
    }

    for (let i = 0; i < (mix.pad || 0); i++) {
      place(R, 50, 0.6, (x, y) => {
        // a pad must launch you into open space, never straight into a wall
        let options = [0, 1, 2, 3, 4, 5, 6, 7].map(k => k * Math.PI / 4 + rng() * 0.6);
        if (r.id === 'hunt') options = [0, 1, 2, 3].map(k => k * Math.PI / 2);
        if (r.id === 'current') {
          const lane = props.find(p => p.type === 'current' && Math.abs(y - p.cy) < p.h / 2);
          if (!lane) return null;
          options = [lane.ang];
        }
        const need = r.id === 'hunt' ? 420 : 650;
        const good = options.filter(a => clearRun(x, y, a, need) >= need);
        if (!good.length) return null;
        const ang = good[Math.floor(rng() * good.length)];
        return boxAround({ type: 'pad', cx: x, cy: y, ang, t: 0 }, 50);
      });
    }
    for (let i = 0; i < (mix.post || 0); i++) {
      place(R, 40, 0.5, (x, y) => boxAround({ type: 'post', cx: x, cy: y }, 16));
    }
    for (let i = 0; i < (mix.bumper || 0); i++) {
      const rad = 28 + rng() * 22;
      place(R, rad + 30, 0.7, (x, y) => boxAround({ type: 'bumper', cx: x, cy: y, r: rad, hit: 0 }, rad));
    }
    for (let i = 0; i < (mix.orb || 0); i++) {
      place(R, 30, 0.4, (x, y) => boxAround({ type: 'orb', cx: x, cy: y, t: 0 }, 14));
    }
    for (let i = 0; i < (mix.ice || 0); i++) {
      const pw = 300 + rng() * 380, ph = 160 + rng() * 160;
      for (let tries = 0; tries < 60; tries++) {
        const x = R.x + 400 + rng() * (R.w - 800), y = R.y + 400 + rng() * (R.h - 800);
        if (safe.some(z => Math.hypot(x - z.x, y - z.y) < z.r)) continue;
        const shape = clockwise(rotatedRect(x, y, pw, ph, rng() * Math.PI));
        props.push(Object.assign(shape, { type: 'ice', cx: x, cy: y }));
        break;
      }
    }
    for (let i = 0; i < (mix.wind || 0); i++) {
      const rad = 480 + rng() * 260;
      const x = R.x + rad * 0.6 + rng() * (R.w - rad * 1.2), y = R.y + rad * 0.6 + rng() * (R.h - rad * 1.2);
      props.push(boxAround({ type: 'wind', cx: x, cy: y, r: rad, phase: rng() * TAU, turn: (rng() < 0.5 ? -1 : 1) * (0.12 + rng() * 0.1) }, rad));
    }
  }

  // a pad next to the starting beacon, so the first thing you try is a
  // launch; it points down the longest open run nearby
  const start = BEACON_SPOTS.ember[0], E = regionRect(REGIONS[0]);
  const sx = E.x + start[0] * REGION_SIZE, sy = E.y + start[1] * REGION_SIZE;
  let best = null;
  for (let k = 0; k < 16; k++) {
    const ang = k * Math.PI / 8, px = sx + Math.cos(ang) * 230, py = sy + Math.sin(ang) * 230;
    if (hitsBlock(px, py, 60)) continue;
    const run = clearRun(px, py, ang, 1800);
    if (!best || run > best.run) best = { ang, px, py, run };
  }
  props.push(boxAround({ type: 'pad', cx: best.px, cy: best.py, ang: best.ang, t: 0 }, 50));
  return props;
}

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
    const detail = DETAIL[r.id](rng, inner, fits);
    // Bloom's stones are springy: you rebound off them instead of sliding
    if (r.id === 'bloom') for (const b of detail) b.bouncy = rng() < 0.55;
    blocks.push(...detail);
  }

  // everything becomes a clockwise polygon with crystals on it
  for (let i = 0; i < blocks.length; i++) {
    if (!blocks[i].pts) blocks[i] = rectPoly(blocks[i]);
    clockwise(blocks[i]);
    growCrystals(blocks[i], rng);
  }

  const grid = makeGrid(blocks);
  const hitsBlock = (x, y, r) => grid.query(x - r, y - r, x + r, y + r).some(b => circlePoly(x, y, r, b));

  // enemies: each lives inside its region (or pen) and is drawn in its color
  function spawn(r, bounds, avoidSafe) {
    const behavior = Behaviors[r.kind];
    for (let tries = 0; tries < 60; tries++) {
      const p = { type: r.kind, behavior, region: r, color: ENEMY_COLOR, bounds, x: 0, y: 0, vx: 0, vy: 0, r: 8 };
      behavior.spawn(p, rng, r.tier);
      p.x = bounds.x + p.r + rng() * (bounds.w - p.r * 2);
      p.y = bounds.y + p.r + rng() * (bounds.h - p.r * 2);
      if (avoidSafe && safe.some(z => Math.hypot(p.x - z.x, p.y - z.y) < z.r + 60)) continue;
      if (avoidSafe && pens.some(pn => circleHitsRect(p.x, p.y, p.r + 40, pn.box))) continue;
      if (hitsBlock(p.x, p.y, p.r + 2)) continue;
      p.home = { x: p.x, y: p.y };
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

  const props = buildProps(rng, { hitsBlock, safe, pens, blocks });
  const propGrid = makeGrid(props);

  return { w: WORLD_SIZE, h: WORLD_SIZE, blocks, grid, beacons, gates, pens, particles, props, propGrid };
}
