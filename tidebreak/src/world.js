// The island: terrain, rising sea, sky, light, props, the dock and the floating way home.
// Runs headless (no DOM). Everything is generated from the seeded rng.
import * as THREE from 'three';
import { CFG, PALETTE } from './config.js';
import { clamp, lerp, smoothstep, angleDelta } from './util.js';

const TAU = Math.PI * 2;
const SEA0 = CFG.SEA_START, SEA1 = CFG.SEA_END, RISE = SEA1 - SEA0;
const ISLE = CFG.ISLAND_RADIUS;

// Height grid: the mesh and heightAt() read the same samples and the same triangle split.
const CELL = 2, HALF = 160, N = (HALF * 2) / CELL + 1;
const SEABED = SEA0 - 10;

// Island layout (metres). South is +Z: the dock, the causeway and the pontoon run along x = 0.
const L = {
  COAST_R: ISLE * 0.9, COAST_AMP: ISLE * 0.06, SOUTH_R: ISLE * 0.915,
  PEAK_X: 0, PEAK_Z: -8, MESA_R: 14, CLIFF_LEN: 7, RAMP_LEN: 30, PEAK_BASE: SEA1 + 1.5,
  RAMP_HALF: 0.4, RAMP_FADE: 0.72,                  // angular half-width of a ramp, and where it has become cliff
  CORR_Z0: 50, CORR_Z1: 110, CORR_IN: 3.5, CORR_OUT: 10,
  CAUSEWAY_TOP: SEA1 + 2.4, CAUSEWAY_BOT: SEA0 + 0.6,
  DECK_HW: 2.6, STRIP_Z0: 52, DOCK_Z0: 104, GANG_Z0: 121, PONT_Z0: 125, PONT_Z1: 137, PONT_HW: 6,
  DOCK_Y: SEA0 + 1.2, FREEBOARD: 0.35,
  PILE_X: 2.95, PILE_R: 0.28, OBSTACLE_HEIGHT: 3
};

// Radial height profile: [distance as a fraction of the coast radius, height].
const PROFILE = [
  [0, SEA1 + 5.5], [0.24, SEA1 + 5], [0.47, SEA1 + 2.6],      // upper plateau: never floods
  [0.56, SEA1 - 1.4], [0.66, SEA1 - 2.6],                     // lower terrace: floods late
  [0.8, SEA0 + RISE * 0.38], [1, SEA0],                       // beach ring: gone by half time
  [1.08, SEA0 - 2.2], [1.3, SEABED]
];

function profile(d) {
  if (d >= 1.3) return SEABED;
  for (let i = 1; i < PROFILE.length; i++) {
    if (d <= PROFILE[i][0]) {
      const a = PROFILE[i - 1], b = PROFILE[i];
      const t = (d - a[0]) / (b[0] - a[0]);
      return lerp(a[1], b[1], 0.6 * t + 0.4 * t * t * (3 - 2 * t));
    }
  }
  return SEABED;
}

function makeNoise(seed) {
  const hash = (ix, iz) => {
    let n = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + seed) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const value = (x, z) => {
    const ix = Math.floor(x), iz = Math.floor(z);
    let fx = x - ix, fz = z - iz;
    fx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    fz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
    const a = hash(ix, iz), b = hash(ix + 1, iz), c = hash(ix, iz + 1), d = hash(ix + 1, iz + 1);
    return lerp(lerp(a, b, fx), lerp(c, d, fx), fz) * 2 - 1;
  };
  /** Three octaves, roughly in -1..1. */
  const fbm = (x, z) => (value(x, z) + value(x * 2.1 + 17.3, z * 2.1 - 9.1) * 0.5 + value(x * 4.3 - 5.7, z * 4.3 + 31.9) * 0.25) / 1.75;
  return { hash, fbm };
}

const distPointSeg = (px, pz, ax, az, bx, bz) => {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  const t = l2 > 0 ? clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1) : 0;
  return Math.hypot(px - ax - dx * t, pz - az - dz * t);
};

/** Merge coloured parts into one flat, non-indexed geometry with a colour attribute. */
function mergeParts(parts) {
  const flat = parts.map((p) => {
    const g = p.geo.index ? p.geo.toNonIndexed() : p.geo;
    if (g !== p.geo) p.geo.dispose();
    g.computeVertexNormals();
    return g;
  });
  const total = flat.reduce((n, g) => n + g.attributes.position.count, 0);
  const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), col = new Float32Array(total * 3);
  let o = 0;
  flat.forEach((g, i) => {
    pos.set(g.attributes.position.array, o * 3);
    nor.set(g.attributes.normal.array, o * 3);
    const c = parts[i].color, n = g.attributes.position.count;
    for (let k = 0; k < n; k++) { col[(o + k) * 3] = c.r; col[(o + k) * 3 + 1] = c.g; col[(o + k) * 3 + 2] = c.b; }
    o += n;
    g.dispose();
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return out;
}

export function createWorld({ scene, rng, bus }) {
  void bus; // the world emits nothing
  const col = (hex) => new THREE.Color(hex);
  const mix = (a, b, t) => col(a).lerp(col(b), t);
  const noise = makeNoise(Math.floor(rng() * 0x7fffffff));
  const coastPhase = [rng() * TAU, rng() * TAU, rng() * TAU];
  const noiseOff = [rng() * 500, rng() * 500];
  const ramp1 = Math.PI / 2 + rng.range(-0.45, 0.45);            // south ramp: faces the dock side
  const ramp2 = ramp1 + Math.PI + rng.range(-0.55, 0.55);         // north ramp: the back way
  const rampAngle = (px, pz) => {
    const a = Math.atan2(pz, px);
    return Math.min(Math.abs(angleDelta(a, ramp1)), Math.abs(angleDelta(a, ramp2)));
  };

  // ---------------------------------------------------------------- heightfield
  function rawHeight(x, z) {
    const r = Math.hypot(x, z), th = Math.atan2(z, x);
    let R = L.COAST_R + L.COAST_AMP * (Math.sin(th * 2 + coastPhase[0]) * 0.5 + Math.sin(th * 3 + coastPhase[1]) * 0.3 + Math.sin(th * 5 + coastPhase[2]) * 0.2);
    const south = angleDelta(th, Math.PI / 2) / 0.45;
    R = lerp(R, L.SOUTH_R, Math.exp(-south * south));           // the south shore is pinned so the dock always fits
    const d = r / R;
    const amp = d < 0.75 ? 0.95 : d < 1 ? lerp(0.95, 0.3, (d - 0.75) / 0.25) : lerp(0.3, 0.5, clamp((d - 1) / 0.1, 0, 1));
    let h = profile(d) + amp * noise.fbm(x / 38 + noiseOff[0], z / 38 + noiseOff[1]);

    // The peak: a flat-topped mesa with cliffs all round except two ramps.
    const px = x - L.PEAK_X, pz = z - L.PEAK_Z, rp = Math.hypot(px, pz);
    if (rp < L.MESA_R + L.RAMP_LEN + 1) {
      const onRamp = 1 - smoothstep(L.RAMP_HALF, L.RAMP_FADE, rampAngle(px, pz));
      const t = clamp((rp - L.MESA_R) / lerp(L.CLIFF_LEN, L.RAMP_LEN, onRamp), 0, 1);
      const e = 0.75 * t + 0.25 * t * t * (3 - 2 * t);
      const bump = 0.35 * noise.fbm(x / 11 + noiseOff[1], z / 11 + noiseOff[0]);
      h = Math.max(h, lerp(CFG.PEAK_HEIGHT - 0.35, L.PEAK_BASE, e) + bump);
    }

    // The causeway: a straight embankment from the upper plateau down to the dock.
    if (z > L.CORR_Z0 - 8 && Math.abs(x) < L.CORR_OUT) {
      const wx = 1 - smoothstep(L.CORR_IN, L.CORR_OUT, Math.abs(x));
      const wz = smoothstep(L.CORR_Z0 - 6, L.CORR_Z0, z) * (1 - smoothstep(L.CORR_Z1, L.CORR_Z1 + 5, z));
      const grade = lerp(L.CAUSEWAY_TOP, L.CAUSEWAY_BOT, clamp((z - L.CORR_Z0) / (L.CORR_Z1 - L.CORR_Z0), 0, 1));
      h = lerp(h, grade, wx * wz);
    }
    return Math.max(h, SEABED);
  }

  const H = new Float32Array(N * N);
  for (let iz = 0; iz < N; iz++) for (let ix = 0; ix < N; ix++) H[iz * N + ix] = rawHeight(-HALF + ix * CELL, -HALF + iz * CELL);

  /** Bare ground: the exact surface of the terrain mesh. */
  function terrainAt(x, z) {
    let gx = (x + HALF) / CELL, gz = (z + HALF) / CELL;
    if (gx < 0) gx = 0; else if (gx > N - 1.001) gx = N - 1.001;
    if (gz < 0) gz = 0; else if (gz > N - 1.001) gz = N - 1.001;
    const ix = gx | 0, iz = gz | 0, fx = gx - ix, fz = gz - iz, i = iz * N + ix;
    const b = H[i + 1], c = H[i + N];
    if (fx + fz <= 1) { const a = H[i]; return a + (b - a) * fx + (c - a) * fz; }
    const d = H[i + N + 1];
    return d + (c - d) * (1 - fx) + (b - d) * (1 - fz);
  }
  const slopeAt = (x, z) => Math.hypot(terrainAt(x + 1.5, z) - terrainAt(x - 1.5, z), terrainAt(x, z + 1.5) - terrainAt(x, z - 1.5)) / 3;

  let sea = SEA0;

  /** Ground the player stands on: terrain, or the dock, floating boardwalk and pontoon above it. */
  function heightAt(x, z) {
    let h = terrainAt(x, z);
    if (z > L.STRIP_Z0 && z < L.PONT_Z1 && x > -L.PONT_HW && x < L.PONT_HW) {
      const float = sea + L.FREEBOARD;
      let deck = -Infinity;
      if (z >= L.PONT_Z0) deck = float;                                        // pontoon
      else if (x >= -L.DECK_HW && x <= L.DECK_HW) {
        if (z < L.DOCK_Z0) deck = float;                                       // floating boardwalk
        else {
          const fixed = float > L.DOCK_Y ? float : L.DOCK_Y;                   // dock, once the float lifts over it
          deck = z <= L.GANG_Z0 ? fixed : lerp(fixed, float, (z - L.GANG_Z0) / (L.PONT_Z0 - L.GANG_Z0)); // gangway
        }
      }
      if (deck > h) h = deck;
    }
    return h;
  }

  const spawn = { x: 0, z: 114, yaw: 0 };
  const extraction = { x: 0, z: (L.PONT_Z0 + L.PONT_Z1) / 2, r: CFG.EXTRACT.RADIUS };
  const inCorridor = (x, z, margin) => Math.abs(x) < margin && z > L.CORR_Z0 - margin;
  const peakDist = (x, z) => Math.hypot(x - L.PEAK_X, z - L.PEAK_Z);
  const onRampZone = (x, z) => peakDist(x, z) < L.MESA_R + L.RAMP_LEN + 4 && rampAngle(x - L.PEAK_X, z - L.PEAK_Z) < L.RAMP_FADE;

  // ---------------------------------------------------------------- loot spots
  const lootSpots = [];
  const spotOk = (x, z, lo, hi, gap) => {
    const h = terrainAt(x, z);
    if (h < lo || h > hi || slopeAt(x, z) > 0.35 || inCorridor(x, z, 14)) return false;
    if (peakDist(x, z) < L.MESA_R + L.CLIFF_LEN + 4 || onRampZone(x, z)) return false;
    return lootSpots.every((s) => Math.hypot(s.x - x, s.z - z) >= gap);
  };
  const scanSpot = (th0, lo, hi, gap) => {
    for (let k = 0; k < 60; k++) {
      const th = th0 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.06;
      const c = Math.cos(th), s = Math.sin(th), found = [];
      for (let r = 24; r <= ISLE; r += 0.75) if (spotOk(c * r, s * r, lo, hi, gap)) found.push(r);
      if (found.length) { const r = found[Math.floor(rng() * found.length)]; return { x: c * r, z: s * r }; }
    }
    return null;
  };
  const addSpot = (tier, th, lo, hi) => {
    const p = scanSpot(th, lo, hi, 12) || scanSpot(th, lo, hi, 5) || scanSpot(th + 1, SEA0 + 1.3, CFG.PEAK_HEIGHT, 3);
    if (p) lootSpots.push({ x: Math.round(p.x * 100) / 100, z: Math.round(p.z * 100) / 100, tier });
  };
  for (let i = 0; i < 8; i++) addSpot(1, (i + 0.5 + rng.range(-0.3, 0.3)) * (TAU / 8), SEA0 + 1.3, SEA0 + RISE * 0.42);
  const t2Off = rng() * TAU;
  for (let i = 0; i < 5; i++) {
    const th = t2Off + (i + rng.range(-0.2, 0.2)) * (TAU / 5);
    if (i % 2) addSpot(2, th, SEA1 - 3.2, SEA1 - 0.8); else addSpot(2, th, SEA1 + 1.6, SEA1 + 5.4);
  }
  const t3Off = rng() * TAU;
  for (let i = 0; i < 3; i++) {
    const a = t3Off + i * (TAU / 3) + rng.range(-0.25, 0.25), r = rng.range(4.2, 5.4);
    lootSpots.push({ x: Math.round((L.PEAK_X + Math.cos(a) * r) * 100) / 100, z: Math.round((L.PEAK_Z + Math.sin(a) * r) * 100) / 100, tier: 3 });
  }

  // ---------------------------------------------------------------- patrol routes
  const patrolRoutes = [];
  const routeGround = (x, z, h) => h > SEA0 + 0.8 && !inCorridor(x, z, 9) && Math.hypot(x, z) < ISLE;
  const pointOk = (p) => routeGround(p.x, p.z, terrainAt(p.x, p.z) - 0.2) && slopeAt(p.x, p.z) < 0.9 && Math.hypot(p.x - spawn.x, p.z - spawn.z) > 34;
  const segOk = (a, b) => {
    const len = Math.hypot(b.x - a.x, b.z - a.z), n = Math.max(1, Math.ceil(len));
    let prev = terrainAt(a.x, a.z);
    for (let i = 1; i <= n; i++) {
      const x = lerp(a.x, b.x, i / n), z = lerp(a.z, b.z, i / n), h = terrainAt(x, z);
      if (!routeGround(x, z, h) || Math.abs(h - prev) / (len / n) > 1) return false;
      prev = h;
    }
    return true;
  };
  const loopOk = (pts) => pts.every((p, i) => pointOk(p) && segOk(p, pts[(i + 1) % pts.length]) && pts.every((q, j) => j === i || Math.hypot(p.x - q.x, p.z - q.z) > 3));
  const addLoop = (pts) => {
    if (patrolRoutes.length >= CFG.SENTRY.COUNT || !loopOk(pts)) return false;
    patrolRoutes.push(pts.map((p) => ({ x: Math.round(p.x * 100) / 100, z: Math.round(p.z * 100) / 100 })));
    return true;
  };
  const ringLoop = (cx, cz, rad, n, jitter) => {
    for (let attempt = 0; attempt < 30; attempt++) {
      const rot = rng() * TAU, rr = rad * (1 - attempt * 0.015), pts = [];
      for (let i = 0; i < n; i++) {
        const a = rot + (i + rng.range(-0.2, 0.2) * jitter) * (TAU / n), r = rr * (1 + rng.range(-0.18, 0.12) * jitter);
        pts.push({ x: cx + Math.cos(a) * r, z: cz + Math.sin(a) * r });
      }
      if (addLoop(pts)) return true;
    }
    return false;
  };
  const tier2 = lootSpots.filter((s) => s.tier === 2), tier1 = lootSpots.filter((s) => s.tier === 1);
  ringLoop(L.PEAK_X, L.PEAK_Z, 7.2, 5, 0);                                     // round the ruins and the relics
  {                                                                            // up and down the north ramp
    const dx = Math.cos(ramp2), dz = Math.sin(ramp2);
    const at = (rp, off) => ({ x: L.PEAK_X + dx * rp - dz * off, z: L.PEAK_Z + dz * rp + dx * off });
    addLoop([at(L.MESA_R + 5, -3), at(L.MESA_R + 23, -4.5), at(L.MESA_R + 23, 4.5), at(L.MESA_R + 5, 3)]);
  }
  for (const side of [1, -1]) {                                                // the plateau under the cliffs
    const a = ramp1 + side * Math.PI / 2, r = L.MESA_R + L.CLIFF_LEN + 12;
    ringLoop(L.PEAK_X + Math.cos(a) * r, L.PEAK_Z + Math.sin(a) * r, 8, 4 + (side > 0 ? 1 : 0), 1);
  }
  [...tier2].sort((a, b) => terrainAt(b.x, b.z) - terrainAt(a.x, a.z)).slice(0, 3).forEach((s) => {
    const a = rng() * TAU;
    ringLoop(s.x + Math.cos(a) * 4, s.z + Math.sin(a) * 4, 8, 4, 1);
  });
  [...tier1].sort((a, b) => a.z - b.z).forEach((s) => ringLoop(s.x * 0.94, s.z * 0.94, 9, 3 + Math.floor(rng() * 2), 1));
  for (let i = 0; i < 80 && patrolRoutes.length < CFG.SENTRY.COUNT; i++) {     // top up on the plateau, then on the mesa
    const a = rng() * TAU, r = rng.range(26, 46);
    if (i < 60) ringLoop(L.PEAK_X + Math.cos(a) * r, L.PEAK_Z + Math.sin(a) * r, 7, 4, 1);
    else ringLoop(L.PEAK_X, L.PEAK_Z, rng.range(4, 9), 4, 0);
  }

  // ---------------------------------------------------------------- obstacles and prop placement
  const obstacles = [];
  const clearOf = (x, z, r, lootGap, routeGap, propGap) => {
    for (const s of lootSpots) if (Math.hypot(s.x - x, s.z - z) < r + lootGap) return false;
    for (const route of patrolRoutes) {
      for (let i = 0; i < route.length; i++) {
        const a = route[i], b = route[(i + 1) % route.length];
        if (distPointSeg(x, z, a.x, a.z, b.x, b.z) < r + routeGap) return false;
      }
    }
    for (const o of obstacles) if (Math.hypot(o.x - x, o.z - z) < r + o.r + propGap) return false;
    return true;
  };
  /** Open ground for a free-standing prop: off the causeway, the ramps and the mesa, with room to walk round it. */
  const canPlace = (x, z, r) => Math.hypot(x, z) < ISLE && !inCorridor(x, z, L.CORR_OUT + 2 + r) && !onRampZone(x, z) &&
    peakDist(x, z) > L.MESA_R + 1 && clearOf(x, z, r, 3, 2.2, 1.2);
  const addObstacle = (x, z, r) => obstacles.push({ x, z, r });
  const scatter = (count, accept, place) => {
    for (let i = 0, made = 0; i < count * 30 && made < count; i++) {
      const r = ISLE * Math.sqrt(rng()), a = rng() * TAU, x = Math.cos(a) * r, z = Math.sin(a) * r;
      const h = terrainAt(x, z);
      if (accept(x, z, h) && place(x, z, h) !== false) made++;
    }
  };

  const pillars = [], walls = [], pines = [], palms = [], rocks = [], tufts = [], bushes = [], piles = [];

  // Peak ruins: a broken ring of pillars, wall stubs on the cliff edge, a plinth in the middle.
  const addWall = (cx, cz, along, len, h, lootGap) => {
    const tx = Math.cos(along), tz = Math.sin(along), n = Math.max(2, Math.ceil((len - 1.4) / 1.2) + 1), chain = [];
    for (let i = 0; i < n; i++) {
      const s = lerp(-len / 2 + 0.7, len / 2 - 0.7, i / (n - 1));
      chain.push({ x: cx + tx * s, z: cz + tz * s, r: 0.7 });
    }
    if (!chain.every((c) => clearOf(c.x, c.z, c.r, lootGap, 1.2, 0.2))) return false;
    chain.forEach((c) => addObstacle(c.x, c.z, c.r));
    walls.push({ x: cx, y: terrainAt(cx, cz) - 0.4, z: cz, ry: -along, sx: len, sy: h + 0.4, sz: 0.9, tint: rng.range(0.82, 1) });
    return true;
  };
  {
    addObstacle(L.PEAK_X, L.PEAK_Z, 1);
    pillars.push({ x: L.PEAK_X, y: terrainAt(L.PEAK_X, L.PEAK_Z) - 0.3, z: L.PEAK_Z, ry: rng() * TAU, sx: 1.5, sy: 1.3, sz: 1.5, tint: 0.9 });
    pillars.push({ x: L.PEAK_X, y: terrainAt(L.PEAK_X, L.PEAK_Z) + 0.9, z: L.PEAK_Z, ry: rng() * TAU, sx: 0.8, sy: rng.range(1.6, 2.6), sz: 0.8, tint: 1 });
    const rot = rng() * TAU;
    for (let i = 0; i < 10; i++) {
      const a = rot + i * (TAU / 10), x = L.PEAK_X + Math.cos(a) * 11, z = L.PEAK_Z + Math.sin(a) * 11;
      const gate = Math.min(Math.abs(angleDelta(a, ramp1)), Math.abs(angleDelta(a, ramp2))) < 0.36;
      const broken = rng() < 0.4, height = broken ? rng.range(1.2, 2.6) : rng.range(4.2, 6.2), missing = rng() < 0.12;
      if (gate || missing || !clearOf(x, z, 0.8, 1.6, 1.2, 0.3)) continue;
      addObstacle(x, z, 0.8);
      pillars.push({ x, y: terrainAt(x, z) - 0.4, z, ry: rng() * TAU, sx: 1, sy: height + 0.4, sz: 1, tint: rng.range(0.85, 1) });
    }
    for (const side of [1, -1]) for (const off of [-0.38, 0.38]) {
      const a = ramp1 + side * Math.PI / 2 + off, len = rng.range(4.4, 5.8), h = rng.range(1.6, 3.2);
      if (Math.min(Math.abs(angleDelta(a, ramp1)), Math.abs(angleDelta(a, ramp2))) < 0.85) continue;
      addWall(L.PEAK_X + Math.cos(a) * 12.9, L.PEAK_Z + Math.sin(a) * 12.9, a + Math.PI / 2, len, h, 1.6);
    }
  }
  // A wall stub near each mid-tier crate: cover for sneaking.
  tier2.forEach((s) => {
    for (let k = 0; k < 8; k++) {
      const a = rng() * TAU, d = rng.range(2.8, 4), x = s.x + Math.cos(a) * d, z = s.z + Math.sin(a) * d;
      if (slopeAt(x, z) < 0.4 && !inCorridor(x, z, 14) && addWall(x, z, a + Math.PI / 2 + rng.range(-0.4, 0.4), rng.range(3.4, 4.8), rng.range(1.4, 2.2), 1.5)) break;
    }
  });

  // Guide piles: tall posts each side of the causeway and at the pontoon corners. The floats ride up them.
  const addPile = (x, z, top) => {
    const base = Math.min(terrainAt(x, z), SEA0) - 1.5;
    piles.push({ x, y: base, z, ry: rng() * TAU, sx: 1, sy: top - base, sz: 1, top });
    addObstacle(x, z, L.PILE_R);
  };
  for (let z = L.STRIP_Z0 + 4; z <= L.GANG_Z0; z += 8) for (const side of [-1, 1]) addPile(side * L.PILE_X, z, SEA1 + 2.6);
  for (const z of [L.PONT_Z0 + 1.2, L.PONT_Z1 - 1.2]) for (const side of [-1, 1]) addPile(side * (L.PONT_HW + 0.35), z, SEA1 + 3);

  scatter(72, (x, z, h) => h > SEA1 - 4.5 && h < CFG.PEAK_HEIGHT - 12 && slopeAt(x, z) < 0.6, (x, z, h) => {
    const s = rng.range(0.8, 1.4), r = 0.45 * s;
    if (!canPlace(x, z, r)) return false;
    addObstacle(x, z, r);
    pines.push({ x, y: h - 0.2, z, ry: rng() * TAU, s, ph: rng() * TAU, tint: rng.range(0.82, 1.08) });
  });
  scatter(58, (x, z, h) => h > SEA0 + 1.2 && h < SEA1 - 2.2 && slopeAt(x, z) < 0.5, (x, z, h) => {
    const s = rng.range(0.8, 1.3), r = 0.4 * s;
    if (!canPlace(x, z, r)) return false;
    addObstacle(x, z, r);
    palms.push({ x, y: h - 0.2, z, ry: rng() * TAU, s, ph: rng() * TAU, tint: rng.range(0.85, 1.1) });
  });
  scatter(54, (x, z, h) => h > SEA0 - 1.2 && h < CFG.PEAK_HEIGHT - 10 && slopeAt(x, z) < 0.9, (x, z, h) => {
    const s = rng.range(0.8, 2.1), r = 0.82 * s;
    if (!canPlace(x, z, r)) return false;
    addObstacle(x, z, r);
    rocks.push({ x, y: h + 0.15 * s, z, ry: rng() * TAU, sx: s, sy: s * rng.range(0.6, 1), sz: s * rng.range(0.8, 1.1), tint: rng.range(0.78, 1.05) });
  });
  const softGround = (x, z, h) => h > SEA0 + RISE * 0.42 && slopeAt(x, z) < 0.7 && !inCorridor(x, z, 3.6) && peakDist(x, z) > L.MESA_R + 1;
  scatter(520, softGround, (x, z, h) => { tufts.push({ x, y: h - 0.05, z, ry: rng() * TAU, sx: rng.range(0.8, 1.5), sy: rng.range(0.7, 1.6), sz: rng.range(0.8, 1.5), tint: rng.range(0.8, 1.15) }); });
  scatter(110, softGround, (x, z, h) => { const s = rng.range(0.6, 1.25); bushes.push({ x, y: h + 0.1 * s, z, ry: rng() * TAU, sx: s, sy: s * rng.range(0.65, 0.9), sz: s, tint: rng.range(0.8, 1.1) }); });

  const obN = obstacles.length;
  const obX = new Float32Array(obN), obZ = new Float32Array(obN), obR = new Float32Array(obN), obTop = new Float32Array(obN);
  obstacles.forEach((o, i) => { obX[i] = o.x; obZ[i] = o.z; obR[i] = o.r; obTop[i] = terrainAt(o.x, o.z) + L.OBSTACLE_HEIGHT; });

  function lineOfSight(ax, ay, az, bx, by, bz) {
    const dx = bx - ax, dy = by - ay, dz = bz - az, len2 = dx * dx + dz * dz;
    const n = Math.ceil(Math.sqrt(len2) / 1.5);
    for (let i = 1; i < n; i++) {
      const t = i / n;
      if (ay + dy * t < terrainAt(ax + dx * t, az + dz * t) - 0.05) return false;
    }
    if (len2 < 1e-6) return true;
    for (let k = 0; k < obN; k++) {
      const ox = obX[k] - ax, oz = obZ[k] - az, r2 = obR[k] * obR[k];
      const tc = (ox * dx + oz * dz) / len2, tn = tc < 0 ? 0 : tc > 1 ? 1 : tc;
      const nx = dx * tn - ox, nz = dz * tn - oz;
      if (nx * nx + nz * nz >= r2) continue;
      const qx = dx * tc - ox, qz = dz * tc - oz;
      const half = Math.sqrt(Math.max(0, r2 - qx * qx - qz * qz) / len2);
      const y0 = ay + dy * Math.max(0, tc - half), y1 = ay + dy * Math.min(1, tc + half);
      if ((y0 < y1 ? y0 : y1) < obTop[k]) return false;
    }
    return true;
  }

  // ---------------------------------------------------------------- scene objects
  const added = [], geometries = [], materials = [];
  const keepG = (g) => { geometries.push(g); return g; };
  const keepM = (m) => { materials.push(m); return m; };
  const add = (o) => { scene.add(o); added.push(o); return o; };
  const lambert = (opts = {}) => keepM(new THREE.MeshLambertMaterial({ flatShading: true, vertexColors: true, ...opts }));
  const dummy = new THREE.Object3D();
  const tintColor = new THREE.Color();
  const instanced = (geo, mat, items, shadows) => {
    const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, items.length));
    mesh.count = items.length;
    items.forEach((it, i) => {
      dummy.position.set(it.x, it.y, it.z);
      dummy.rotation.set(0, it.ry, 0);
      dummy.scale.set(it.sx ?? it.s, it.sy ?? it.s, it.sz ?? it.s);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, tintColor.setScalar(it.tint ?? 1));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = shadows; mesh.receiveShadow = true;
    mesh.frustumCulled = false;                      // instances span the island: one cheap draw, never culled wrongly
    return add(mesh);
  };

  // Sky, sun, fog, lights.
  const azimuth = new THREE.Vector3(-0.86, 0, -0.51).normalize();
  const sunDir = azimuth.clone().multiplyScalar(Math.cos(0.19)).setY(Math.sin(0.19));
  const prevFog = scene.fog, prevBackground = scene.background;
  const fogDay = col(PALETTE.fog), fogNight = mix(PALETTE.fog, PALETTE.skyTop, 0.62);
  scene.fog = new THREE.Fog(fogDay.clone(), 70, 340);
  scene.background = fogDay.clone();

  const skyGeo = keepG(new THREE.SphereGeometry(380, 24, 14));
  {
    const p = skyGeo.attributes.position, c = new Float32Array(p.count * 3), v = new THREE.Vector3(), out = new THREE.Color();
    const top = col(PALETTE.skyTop), horizon = col(PALETTE.skyHorizon), sunC = col(PALETTE.sun);
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).normalize();
      if (v.y >= 0) out.copy(horizon).lerp(top, Math.pow(smoothstep(0, 0.6, v.y), 0.8));
      else out.copy(horizon).lerp(fogDay, smoothstep(0, -0.12, v.y));
      const glow = Math.pow(Math.max(0, v.dot(sunDir)), 5) * (1 - smoothstep(0.05, 0.6, v.y));
      out.lerp(sunC, glow * 0.65);
      c[i * 3] = out.r; c[i * 3 + 1] = out.g; c[i * 3 + 2] = out.b;
    }
    skyGeo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  }
  const skyMat = keepM(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false, depthTest: false }));
  const sky = add(new THREE.Mesh(skyGeo, skyMat));
  sky.renderOrder = -10; sky.frustumCulled = false;

  const sunMat = keepM(new THREE.MeshBasicMaterial({ color: PALETTE.sun, fog: false, transparent: true, depthWrite: false }));
  const haloMat = keepM(new THREE.MeshBasicMaterial({ color: PALETTE.sun, fog: false, transparent: true, opacity: 0.22, depthWrite: false, blending: THREE.AdditiveBlending }));
  const sun = add(new THREE.Mesh(keepG(new THREE.CircleGeometry(20, 20)), sunMat));
  const halo = add(new THREE.Mesh(keepG(new THREE.CircleGeometry(58, 24)), haloMat));
  sun.renderOrder = -9; halo.renderOrder = -8;
  const placeSun = (drop) => {
    sun.position.copy(sunDir).multiplyScalar(350); sun.position.y *= 1 - drop; sun.lookAt(0, 0, 0);
    halo.position.copy(sun.position).multiplyScalar(1.01); halo.lookAt(0, 0, 0);
  };
  placeSun(0);

  const hemiDay = mix(PALETTE.skyTop, PALETTE.skyHorizon, 0.55), hemiNight = mix(PALETTE.skyTop, PALETTE.skyHorizon, 0.18);
  const hemi = add(new THREE.HemisphereLight(hemiDay.clone(), mix(PALETTE.grassDark, PALETTE.seaDeep, 0.5), 0.62));
  const sunDay = col(PALETTE.sun), sunNight = mix(PALETTE.sun, PALETTE.skyHorizon, 0.8);
  const light = add(new THREE.DirectionalLight(sunDay.clone(), 1.45));
  light.position.copy(azimuth).multiplyScalar(Math.cos(0.5)).setY(Math.sin(0.5)).multiplyScalar(230);
  light.castShadow = true;
  light.shadow.mapSize.set(2048, 2048);
  const reach = ISLE + 18;                           // the ortho frustum just covers the island and the pontoon
  Object.assign(light.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 40, far: 420 });
  light.shadow.camera.updateProjectionMatrix();
  light.shadow.bias = -0.0006; light.shadow.normalBias = 0.5;

  // Terrain mesh: two flat triangles per cell, coloured by height and slope.
  const uniforms = { uSea: { value: SEA0 }, uTime: { value: 0 }, uFoam: { value: col(PALETTE.foam) }, uDeep: { value: col(PALETTE.seaDeep) } };
  {
    const cells = (N - 1) * (N - 1);
    const pos = new Float32Array(cells * 18), nor = new Float32Array(cells * 18), cl = new Float32Array(cells * 18);
    const sand = col(PALETTE.sand), grass = col(PALETTE.grass), grassDark = col(PALETTE.grassDark), rock = col(PALETTE.rock), cliff = col(PALETTE.cliff);
    const deep = col(PALETTE.seaDeep), mesa = mix(PALETTE.rock, PALETTE.ruin, 0.5), trail = mix(PALETTE.sand, PALETTE.trunk, 0.45), out = new THREE.Color();
    const sandTop = SEA0 + RISE * 0.41;
    let o = 0;
    const tri = (x0, y0, z0, x1, y1, z1, x2, y2, z2, id) => {
      const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0, vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
      const cx = (x0 + x1 + x2) / 3, cy = (y0 + y1 + y2) / 3, cz = (z0 + z1 + z2) / 3;
      const slope = Math.hypot(nx, nz) / Math.max(ny, 1e-4), patch = noise.fbm(cx / 14 + 40, cz / 14 - 70);
      if (cy < SEA0 - 0.2) out.copy(sand).lerp(deep, clamp((SEA0 - cy) / 9, 0, 1) * 0.55);
      else if (slope > 1.5) out.copy(cliff);
      else if (slope > 0.85) out.copy(rock);
      else if (cy < sandTop + patch * 0.9) out.copy(sand);
      else if (peakDist(cx, cz) < L.MESA_R + 1.5 && cy > CFG.PEAK_HEIGHT - 3) out.copy(mesa);
      else out.copy(grass).lerp(grassDark, clamp(smoothstep(SEA1 - 5, SEA1 + 4, cy) * 0.7 + patch * 0.4, 0, 1));
      if (Math.abs(cx) < 3.2 && cz > L.CORR_Z0 - 2 && cz < L.CORR_Z1 + 2 && cy > SEA0 - 0.2) out.lerp(trail, 0.65);
      out.multiplyScalar(0.93 + 0.14 * noise.hash(id, 7919));
      const xs = [x0, y0, z0, x1, y1, z1, x2, y2, z2];
      for (let k = 0; k < 3; k++) {
        pos[o] = xs[k * 3]; pos[o + 1] = xs[k * 3 + 1]; pos[o + 2] = xs[k * 3 + 2];
        nor[o] = nx; nor[o + 1] = ny; nor[o + 2] = nz;
        cl[o] = out.r; cl[o + 1] = out.g; cl[o + 2] = out.b;
        o += 3;
      }
    };
    for (let iz = 0; iz < N - 1; iz++) for (let ix = 0; ix < N - 1; ix++) {
      const i = iz * N + ix, a = H[i], b = H[i + 1], c = H[i + N], d = H[i + N + 1];
      if (a <= SEABED + 0.05 && b <= SEABED + 0.05 && c <= SEABED + 0.05 && d <= SEABED + 0.05) continue; // flat sea floor: the big plane covers it
      const x0 = -HALF + ix * CELL, z0 = -HALF + iz * CELL, x1 = x0 + CELL, z1 = z0 + CELL;
      tri(x0, a, z0, x0, c, z1, x1, b, z0, i * 2);
      tri(x1, b, z0, x0, c, z1, x1, d, z1, i * 2 + 1);
    }
    const geo = keepG(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.BufferAttribute(pos.slice(0, o), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor.slice(0, o), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(cl.slice(0, o), 3));
    const mat = lambert();
    // The tide on the land itself: a moving foam line at the waterline, wet sand just above it, depth tint below.
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vTidePos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTidePos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vTidePos;\nuniform float uSea;\nuniform float uTime;\nuniform vec3 uFoam;\nuniform vec3 uDeep;')
        .replace('#include <color_fragment>', `#include <color_fragment>
        float tideLap = sin(vTidePos.x * 0.33 + uTime * 1.3) * 0.07 + sin(vTidePos.z * 0.27 - uTime * 1.05) * 0.07;
        float tideD = vTidePos.y - uSea + tideLap;
        diffuseColor.rgb *= mix(0.66, 1.0, smoothstep(0.1, 0.95, tideD));
        diffuseColor.rgb = mix(diffuseColor.rgb, uDeep, clamp(-tideD / 5.0, 0.0, 1.0) * 0.8);
        float tideFoam = smoothstep(-0.12, -0.04, tideD) * (1.0 - smoothstep(0.12, 0.24, tideD));
        diffuseColor.rgb = mix(diffuseColor.rgb, uFoam, tideFoam * 0.9);`);
    };
    const terrain = add(new THREE.Mesh(geo, mat));
    terrain.castShadow = true; terrain.receiveShadow = true;
  }
  const floor = add(new THREE.Mesh(keepG(new THREE.PlaneGeometry(2400, 2400).rotateX(-Math.PI / 2)), keepM(new THREE.MeshBasicMaterial({ color: PALETTE.seaDeep }))));
  floor.position.y = SEABED - 0.05;

  // The sea: one low-poly sheet, waved on the CPU so it needs no custom shader.
  const WATER_SEG = 72, WATER_SIZE = 720;
  const waterGeo = keepG(new THREE.PlaneGeometry(WATER_SIZE, WATER_SIZE, WATER_SEG, WATER_SEG).rotateX(-Math.PI / 2));
  const waterPos = waterGeo.attributes.position;
  waterPos.setUsage(THREE.DynamicDrawUsage);
  const seaDay = col(PALETTE.sea), seaNight = mix(PALETTE.sea, PALETTE.seaDeep, 0.5);
  const waterMat = keepM(new THREE.MeshPhongMaterial({ color: seaDay.clone(), specular: mix(PALETTE.sun, PALETTE.seaDeep, 0.45), shininess: 46, flatShading: true, transparent: true, opacity: 0.8 }));
  const water = add(new THREE.Mesh(waterGeo, waterMat));
  water.renderOrder = -1; water.receiveShadow = true; water.frustumCulled = false;
  const waveSea = (time, amp) => {
    const a = waterPos.array;
    for (let i = 0; i < a.length; i += 3) {
      const x = a[i], z = a[i + 2];
      a[i + 1] = amp * (Math.sin(x * 0.047 + time * 0.9) * 0.6 + Math.sin(z * 0.061 - time * 1.15 + x * 0.021) * 0.4);
    }
    waterPos.needsUpdate = true;
  };

  // Trees: one merged, vertex-coloured geometry per kind.
  const leaf = col(PALETTE.leaf), leafDark = mix(PALETTE.leaf, PALETTE.grassDark, 0.6), leafWarm = col(PALETTE.leafWarm), trunk = col(PALETTE.trunk);
  const at = (geo, x, y, z, rx = 0, rz = 0) => geo.rotateX(rx).rotateZ(rz).translate(x, y, z);
  const pineGeo = keepG(mergeParts([
    { geo: at(new THREE.CylinderGeometry(0.2, 0.32, 2.4, 5), 0, 1.2, 0), color: trunk },
    { geo: at(new THREE.ConeGeometry(2, 2.6, 6), 0, 3, 0), color: leafDark },
    { geo: at(new THREE.ConeGeometry(1.55, 2.3, 6), 0, 4.5, 0), color: leaf },
    { geo: at(new THREE.ConeGeometry(1.05, 2.1, 6), 0, 5.9, 0), color: mix(PALETTE.leaf, PALETTE.leafWarm, 0.3) }
  ]));
  const palmGeo = keepG(mergeParts([
    { geo: at(new THREE.CylinderGeometry(0.16, 0.3, 4.6, 5), 0.35, 2.3, 0, 0, -0.15), color: trunk },
    { geo: at(new THREE.IcosahedronGeometry(1.9, 0).scale(1, 0.62, 1), 0.7, 5, 0), color: leafWarm },
    { geo: at(new THREE.IcosahedronGeometry(1.25, 0).scale(1, 0.6, 1), -0.5, 4.3, 0.8), color: mix(PALETTE.leafWarm, PALETTE.leaf, 0.5) }
  ]));
  const treeMat = lambert();
  const pineMesh = instanced(pineGeo, treeMat, pines, true), palmMesh = instanced(palmGeo, treeMat, palms, true);
  const sway = (mesh, items, time) => {
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      dummy.position.set(it.x, it.y, it.z);
      dummy.rotation.set(Math.sin(time * 0.9 + it.ph) * 0.028, it.ry, Math.cos(time * 0.7 + it.ph) * 0.028);
      dummy.scale.setScalar(it.s);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };

  // Rocks, grass, bushes.
  const rockGeo = keepG(new THREE.IcosahedronGeometry(1, 0));
  {
    const p = rockGeo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const k = 0.8 + 0.38 * noise.hash(Math.round(p.getX(i) * 50) + Math.round(p.getZ(i) * 50) * 131, Math.round(p.getY(i) * 50));
      p.setXYZ(i, p.getX(i) * k, p.getY(i) * k, p.getZ(i) * k);
    }
    rockGeo.computeVertexNormals();
  }
  const plainMat = keepM(new THREE.MeshLambertMaterial({ flatShading: true }));    // tinted per instance
  const rockMat = keepM(new THREE.MeshLambertMaterial({ flatShading: true, color: PALETTE.rock }));
  instanced(rockGeo, rockMat, rocks, true);
  const blade = (x, z, lean, turn) => at(new THREE.ConeGeometry(0.11, 0.75, 3), 0, 0.37, 0, lean, 0).rotateY(turn).translate(x, 0, z);
  const tuftGeo = keepG(mergeParts([
    { geo: blade(0, 0, 0.1, 0), color: col(PALETTE.grass) },
    { geo: blade(0.16, 0.05, 0.4, 1.2), color: col(PALETTE.leafWarm) },
    { geo: blade(-0.13, 0.1, 0.45, 3.4), color: col(PALETTE.grassDark) },
    { geo: blade(0.02, -0.16, 0.35, 5), color: col(PALETTE.grass) }
  ]));
  instanced(tuftGeo, lambert(), tufts, false);
  const bushMat = keepM(new THREE.MeshLambertMaterial({ flatShading: true, color: mix(PALETTE.leaf, PALETTE.grassDark, 0.4) }));
  instanced(keepG(new THREE.IcosahedronGeometry(0.8, 0)), bushMat, bushes, false);

  // Ruins.
  const ruinMat = keepM(new THREE.MeshLambertMaterial({ flatShading: true, color: PALETTE.ruin }));
  instanced(keepG(new THREE.CylinderGeometry(0.62, 0.74, 1, 7).translate(0, 0.5, 0)), ruinMat, pillars, true);
  instanced(keepG(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)), ruinMat, walls, true);

  // Dock, gangway, floating boardwalk and pontoon.
  const wood = col(PALETTE.wood), woodDark = mix(PALETTE.wood, PALETTE.trunk, 0.6), woodPale = mix(PALETTE.wood, PALETTE.sand, 0.3);
  const plankTone = (i) => (i % 3 === 0 ? woodPale : i % 3 === 1 ? wood : mix(PALETTE.wood, PALETTE.trunk, 0.3));
  const planks = (z0, z1, step, halfWidth, topY) => {
    const parts = [];
    for (let z = z0 + step / 2, i = 0; z < z1; z += step, i++) {
      parts.push({ geo: new THREE.BoxGeometry(halfWidth * 2 + (i % 2 ? 0.1 : -0.06), 0.14, step * 0.86).translate(0, topY - 0.07, z), color: plankTone(i) });
    }
    for (const side of [-1, 1]) parts.push({ geo: new THREE.BoxGeometry(0.3, 0.26, z1 - z0).translate(side * (halfWidth - 0.5), topY - 0.27, (z0 + z1) / 2), color: woodDark });
    return parts;
  };
  const woodMat = lambert();
  const dock = add(new THREE.Mesh(keepG(mergeParts(planks(L.DOCK_Z0, L.GANG_Z0, 0.5, L.DECK_HW, L.DOCK_Y))), woodMat));
  dock.castShadow = true; dock.receiveShadow = true;
  const GANG_LEN = L.PONT_Z0 - L.GANG_Z0;
  const gangway = add(new THREE.Mesh(keepG(mergeParts(planks(0, GANG_LEN, 0.5, L.DECK_HW - 0.5, 0))), woodMat));
  gangway.position.set(0, L.DOCK_Y, L.GANG_Z0);
  gangway.castShadow = true; gangway.receiveShadow = true;

  const pontMidZ = (L.PONT_Z0 + L.PONT_Z1) / 2, pontLen = L.PONT_Z1 - L.PONT_Z0, barrel = col(PALETTE.boat);
  const floatParts = planks(L.STRIP_Z0, L.GANG_Z0, 0.75, L.DECK_HW, 0);
  for (let x = -L.PONT_HW + 0.5, i = 0; x < L.PONT_HW; x += 1, i++) {
    floatParts.push({ geo: new THREE.BoxGeometry(0.9, 0.16, pontLen).translate(x, -0.08, pontMidZ), color: plankTone(i) });
  }
  floatParts.push({ geo: new THREE.BoxGeometry(L.PONT_HW * 2 - 0.4, 0.3, pontLen - 0.4).translate(0, -0.3, pontMidZ), color: woodDark });
  for (const sx of [-1, 1]) for (const sz of [-1, 0, 1]) {
    floatParts.push({ geo: new THREE.CylinderGeometry(0.55, 0.55, 1.6, 7).rotateZ(Math.PI / 2).translate(sx * (L.PONT_HW - 0.3), -0.42, pontMidZ + sz * (pontLen / 2 - 1.6)), color: barrel });
  }
  for (let z = L.STRIP_Z0 + 8; z < L.GANG_Z0; z += 8) for (const side of [-1, 1]) {
    floatParts.push({ geo: new THREE.CylinderGeometry(0.42, 0.42, 1.2, 6).rotateX(Math.PI / 2).translate(side * (L.DECK_HW - 0.2), -0.36, z), color: barrel });
  }
  const floatDeck = add(new THREE.Mesh(keepG(mergeParts(floatParts)), woodMat));
  floatDeck.castShadow = true; floatDeck.receiveShadow = true; floatDeck.frustumCulled = false;

  plainMat.color.copy(woodDark);
  instanced(keepG(new THREE.CylinderGeometry(0.22, L.PILE_R, 1, 6).translate(0, 0.5, 0)), plainMat, piles, true);
  const lanternMat = keepM(new THREE.MeshBasicMaterial({ color: PALETTE.beacon }));    // the lit way home
  instanced(keepG(new THREE.BoxGeometry(0.34, 0.34, 0.34)), lanternMat, piles.map((p) => ({ x: p.x, y: p.top + 0.17, z: p.z, ry: p.ry, s: 1 })), false);

  const setTide = () => {
    const float = sea + L.FREEBOARD, head = Math.max(L.DOCK_Y, float), drop = head - float;
    water.position.y = sea;
    uniforms.uSea.value = sea;
    floatDeck.position.y = float;
    gangway.position.y = head;
    gangway.rotation.x = Math.atan2(drop, GANG_LEN);
    gangway.scale.z = Math.hypot(GANG_LEN, drop) / GANG_LEN;
  };
  setTide();
  waveSea(0, 0.1);

  // ---------------------------------------------------------------- per-frame
  let time = 0, frame = 0;
  const world = {
    heightAt, lineOfSight, obstacles, spawn, extraction, lootSpots, patrolRoutes,
    seaLevel: sea,
    /** Extras, not in the contract: where the summit is and where its two ramps start. */
    peak: { x: L.PEAK_X, z: L.PEAK_Z, y: terrainAt(L.PEAK_X, L.PEAK_Z), r: L.MESA_R },
    routesUp: [ramp1, ramp2].map((a) => ({ angle: a, x: L.PEAK_X + Math.cos(a) * (L.MESA_R + L.RAMP_LEN), z: L.PEAK_Z + Math.sin(a) * (L.MESA_R + L.RAMP_LEN) })),
    update(dt, t01) {
      const t = Number.isFinite(t01) ? clamp(t01, 0, 1) : 0;
      time += Number.isFinite(dt) ? dt : 0;
      frame++;
      sea = SEA0 + RISE * t;
      world.seaLevel = sea;
      setTide();
      uniforms.uTime.value = time;
      waveSea(time, 0.1 + 0.08 * t);
      if (frame & 1) sway(pineMesh, pines, time); else sway(palmMesh, palms, time);

      const night = smoothstep(0.1, 1, t);            // dusk slides toward night as the clock runs down
      light.intensity = lerp(1.45, 0.85, night);
      light.color.copy(sunDay).lerp(sunNight, night);
      hemi.intensity = lerp(0.62, 0.44, night);
      hemi.color.copy(hemiDay).lerp(hemiNight, night);
      scene.fog.color.copy(fogDay).lerp(fogNight, night);
      if (scene.background && scene.background.isColor) scene.background.copy(scene.fog.color);
      skyMat.color.setScalar(lerp(1, 0.62, night));
      waterMat.color.copy(seaDay).lerp(seaNight, night);
      sunMat.opacity = lerp(1, 0.8, night);
      placeSun(0.75 * night);
    },
    dispose() {
      for (const o of added) { scene.remove(o); if (o.isInstancedMesh) o.dispose(); if (o.isLight && o.shadow && o.shadow.map) o.shadow.dispose(); }
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      added.length = geometries.length = materials.length = 0;
      scene.fog = prevFog ?? null;
      scene.background = prevBackground ?? null;
    }
  };
  return world;
}
