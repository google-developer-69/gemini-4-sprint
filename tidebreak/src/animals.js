// Wildlife: gulls, crabs, a deer herd, rabbits, jumping fish and fireflies. Cosmetic only.
// Every species is drawn with a handful of InstancedMesh parts whose matrices are written each
// frame, so the whole cast costs 13 draw calls. Runs in Node (no DOM use outside a guard).
import * as THREE from 'three';
import { CFG, PALETTE } from './config.js';
import { mulberry32, clamp, lerp, smoothstep, damp, angleDelta } from './util.js';

const TAU = Math.PI * 2;

// Cast sizes.
const N_DEER = 5, N_RABBIT = 6, N_CRAB = 10, N_FLOCK = 10, N_PERCHED = 3, N_FISH = 4, N_RING = 8;
const N_FIREFLY = 60, FIREFLY_CLUSTERS = 12;

// Behaviour numbers (metres, seconds).
const DEER = { ALERT: 22, FLEE: 13, WALK: 1.3, TROT: 3.4, RUN: 10.5, WANT_DRY: 1.2, PAD: 0.8, DANGER: 0.6, MIN_DRY: 0.05, R: 0.42 };
const RABBIT = { ALERT: 11, FLEE: 6, WANT_DRY: 0.9, PAD: 0.8, DANGER: 0.45, MIN_DRY: 0.04, R: 0.16, SCALE: 1.3 };
const CRAB = { FLEE: 5.5, SAFE: 8.5, WALK: 1.5, RUN: 3.4, WANT_DRY: 0.3, PAD: 0.3, DANGER: 0.03, MIN_DRY: -0.12, R: 0.2, SCALE: 1.4 };
const GULL = { SPOOK: 9, SCALE: 1.25, PERCH_LIFT: 0.11 };
const FADE_SECONDS = 0.4;
const DOCK_HALF = 4.6, DOCK_Z = 49.4;          // the dock line, with a little margin
const STARTLE_GAP = { deer: 4, gull: 2, rabbit: 2, crab: 3 };
const REFUGE_RADII = [3, 6, 10, 16, 24, 36, 50, 70];
const REFUGE_DIRS = [0, 1, -1, 2, -2, 3, -3, 4];
const STEER = [0, 0.6, -0.6, 1.25, -1.25];
const STEER_COS = STEER.map(Math.cos), STEER_SIN = STEER.map(Math.sin);
const FLEE_ANGLES = [0, 0.45, -0.45, 0.9, -0.9, 1.5, -1.5];
const DEER_SIZE = [1.08, 0.97, 0.93, 1.0, 0.7];   // a stag, three does and a fawn

const col = (hex) => new THREE.Color(hex);
const mix = (a, b, t) => new THREE.Color(a).lerp(new THREE.Color(b), t);

// ---------------------------------------------------------------------------------------------
// Geometry: rounded primitives baked into one vertex-coloured, smooth-shaded buffer per part.

const UP = new THREE.Vector3(0, 1, 0);

function ell(rx, ry, rz, x, y, z, color, parent, seg = 12, rings = 8) {
  const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(rx, ry, rz));
  if (parent) m.premultiply(parent);
  return { geo: new THREE.SphereGeometry(1, seg, rings), m, color };
}

function tube(ax, ay, az, bx, by, bz, ra, rb, color, parent, seg = 8, open = false) {
  const d = new THREE.Vector3(bx - ax, by - ay, bz - az);
  const len = d.length();
  const q = new THREE.Quaternion().setFromUnitVectors(UP, d.normalize());
  const m = new THREE.Matrix4().compose(new THREE.Vector3((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2), q, new THREE.Vector3(1, 1, 1));
  if (parent) m.premultiply(parent);
  return { geo: new THREE.CylinderGeometry(rb, ra, len, seg, 1, open), m, color };
}

/** A colour that blends from `a` to `b` as the surface normal's Y goes from `lo` to `hi`. */
const shade = (a, b, lo, hi) => ({ a, b, lo, hi });

function bake(parts) {
  const geos = [];
  let n = 0;
  for (const p of parts) {
    let g = p.geo;
    if (g.index) { const flat = g.toNonIndexed(); g.dispose(); g = flat; }
    g.applyMatrix4(p.m);
    geos.push(g);
    n += g.attributes.position.count;
  }
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), rgb = new Float32Array(n * 3);
  let o = 0;
  for (let i = 0; i < parts.length; i++) {
    const g = geos[i], c = parts[i].color, count = g.attributes.position.count;
    const gn = g.attributes.normal.array;
    pos.set(g.attributes.position.array, o * 3);
    nor.set(gn, o * 3);
    for (let v = 0; v < count; v++) {
      const k = (o + v) * 3;
      if (c.isColor) { rgb[k] = c.r; rgb[k + 1] = c.g; rgb[k + 2] = c.b; } else {
        const t = smoothstep(c.lo, c.hi, gn[v * 3 + 1]);
        rgb[k] = lerp(c.a.r, c.b.r, t); rgb[k + 1] = lerp(c.a.g, c.b.g, t); rgb[k + 2] = lerp(c.a.b, c.b.b, t);
      }
    }
    o += count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
  return out;
}

function buildGeometries() {
  const white = col(0xffffff);
  const dark = mix(PALETTE.sentryDark, 0x000000, 0.45);

  // Deer: feet at y = 0, facing -Z, shoulder about 1 m.
  const coat = mix(PALETTE.wood, PALETTE.trunk, 0.35);
  const coatDark = mix(PALETTE.trunk, PALETTE.wood, 0.2);
  const cream = mix(PALETTE.sand, PALETTE.foam, 0.35);
  const fur = shade(cream, coat, -0.75, -0.15);
  const deerTorso = bake([
    ell(0.19, 0.22, 0.5, 0, 0.92, 0, fur, null, 14, 10),
    ell(0.2, 0.25, 0.27, 0, 0.93, -0.33, fur, null, 14, 10),
    ell(0.2, 0.24, 0.28, 0, 0.95, 0.36, fur, null, 14, 10),
    ell(0.13, 0.18, 0.2, 0, 1.03, -0.5, fur),
    ell(0.12, 0.13, 0.05, 0, 0.98, 0.62, cream, null, 10, 6)
  ]);
  // Head and neck hang from the neck base; the head is pre-pitched so it is level when the neck
  // is raised (part rotation -0.5) and points at the ground when grazing (about -2.35).
  const headFrame = new THREE.Matrix4().makeTranslation(0, 0.58, 0).multiply(new THREE.Matrix4().makeRotationX(0.5));
  const deerHead = bake([
    tube(0, -0.06, 0, 0, 0.56, 0, 0.125, 0.075, fur, null, 10),
    ell(0.075, 0.085, 0.12, 0, 0.02, -0.04, coat, headFrame, 12, 8),
    tube(0, 0, -0.1, 0, -0.02, -0.27, 0.06, 0.038, shade(cream, coat, -0.6, 0.1), headFrame, 8),
    ell(0.036, 0.03, 0.03, 0, -0.02, -0.28, dark, headFrame, 8, 6),
    ell(0.018, 0.018, 0.018, 0.066, 0.04, -0.08, dark, headFrame, 6, 4),
    ell(0.018, 0.018, 0.018, -0.066, 0.04, -0.08, dark, headFrame, 6, 4)
  ]);
  const bone = mix(PALETTE.ruin, PALETTE.sand, 0.4);
  const antlerParts = [];
  for (const s of [1, -1]) {
    antlerParts.push(
      tube(0.04 * s, 0.09, 0, 0.13 * s, 0.34, 0.06, 0.017, 0.013, bone, headFrame, 5, true),
      tube(0.09 * s, 0.22, 0.03, 0.1 * s, 0.34, -0.08, 0.012, 0.005, bone, headFrame, 5, true),
      tube(0.13 * s, 0.34, 0.06, 0.21 * s, 0.46, 0, 0.012, 0.005, bone, headFrame, 5, true),
      tube(0.13 * s, 0.34, 0.06, 0.1 * s, 0.47, 0.12, 0.012, 0.005, bone, headFrame, 5, true)
    );
  }
  const antlers = bake(antlerParts);

  // One leg, pivot at the hip, one unit long, tinted per instance (deer and rabbits share it).
  const shin = col(0xffffff).multiplyScalar(0.8);
  const hoof = col(0xffffff).multiplyScalar(0.18);
  const leg = bake([
    ell(0.1, 0.1, 0.1, 0, -0.02, 0, white, null, 8, 6),
    tube(0, 0, 0, 0, -0.46, 0, 0.1, 0.05, white, null, 7, true),
    tube(0, -0.46, 0, 0, -0.93, 0, 0.05, 0.034, shin, null, 7, true),
    tube(0, -0.93, 0, 0, -1, 0, 0.045, 0.05, hoof, null, 7)
  ]);
  // Ears and tails: a unit leaf with its base at the origin, tinted per instance.
  const bit = bake([ell(0.5, 0.5, 0.5, 0, 0.5, 0, white, null, 8, 6)]);

  // Rabbit.
  const rabbitFur = mix(PALETTE.ruin, PALETTE.trunk, 0.45);
  const rabbitCoat = shade(mix(PALETTE.ruin, PALETTE.foam, 0.5), rabbitFur, -0.7, -0.1);
  const rabbit = bake([
    ell(0.075, 0.08, 0.13, 0, 0.1, 0, rabbitCoat),
    ell(0.086, 0.096, 0.092, 0, 0.106, 0.07, rabbitCoat),
    ell(0.06, 0.066, 0.07, 0, 0.1, -0.1, rabbitCoat, null, 10, 6),
    ell(0.052, 0.056, 0.066, 0, 0.172, -0.15, rabbitCoat, null, 10, 8),
    ell(0.016, 0.014, 0.014, 0, 0.165, -0.212, dark, null, 6, 4),
    ell(0.012, 0.012, 0.012, 0.042, 0.186, -0.165, dark, null, 6, 4),
    ell(0.012, 0.012, 0.012, -0.042, 0.186, -0.165, dark, null, 6, 4)
  ]);

  // Crab.
  const shell = mix(PALETTE.boat, PALETTE.trunk, 0.18);
  const shellLight = mix(PALETTE.boat, PALETTE.sand, 0.45);
  const crabCoat = shade(shellLight, shell, -0.5, 0.2);
  const crabParts = [ell(0.15, 0.055, 0.105, 0, 0.085, 0, crabCoat, null, 14, 8)];
  for (const s of [1, -1]) {
    crabParts.push(
      tube(0.12 * s, 0.075, -0.06, 0.19 * s, 0.065, -0.15, 0.026, 0.022, shell, null, 6, true),
      ell(0.06, 0.036, 0.046, 0.2 * s, 0.068, -0.185, shellLight, null, 8, 6),
      tube(0.05 * s, 0.11, -0.08, 0.056 * s, 0.165, -0.1, 0.011, 0.009, shell, null, 4, true),
      ell(0.017, 0.017, 0.017, 0.056 * s, 0.17, -0.1, dark, null, 6, 4)
    );
  }
  const crab = bake(crabParts);
  const crabLegParts = [];
  for (const z of [-0.05, -0.005, 0.04, 0.085]) {
    crabLegParts.push(
      tube(0.1, 0.08, z, 0.24, 0.135, z * 1.6, 0.017, 0.015, shell, null, 5, true),
      tube(0.24, 0.135, z * 1.6, 0.32, 0, z * 1.9, 0.015, 0.006, shellLight, null, 5, true)
    );
  }
  const crabLegs = bake(crabLegParts);

  // Gull: body centred on the origin, facing -Z.
  const gullWhite = mix(PALETTE.foam, 0xffffff, 0.5);
  const gullGrey = mix(PALETTE.rock, PALETTE.sentry, 0.45);
  const beak = col(PALETTE.loot1);
  const beakM = new THREE.Matrix4().compose(new THREE.Vector3(0, 0.035, -0.265), new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)), new THREE.Vector3(1, 1, 1));
  const gull = bake([
    ell(0.07, 0.075, 0.19, 0, 0, 0, shade(gullWhite, gullGrey, 0.25, 0.75), null, 12, 8),
    ell(0.05, 0.05, 0.058, 0, 0.045, -0.19, gullWhite, null, 10, 6),
    { geo: new THREE.ConeGeometry(0.017, 0.075, 6), m: beakM, color: beak },
    ell(0.055, 0.012, 0.09, 0, 0, 0.24, gullWhite, null, 8, 4),
    ell(0.011, 0.011, 0.011, 0.04, 0.06, -0.21, dark, null, 5, 3),
    ell(0.011, 0.011, 0.011, -0.04, 0.06, -0.21, dark, null, 5, 3)
  ]);
  // Right wing: a thin swept planform from the root (origin) out along +X.
  const wingTip = mix(PALETTE.sentryDark, 0x000000, 0.2);
  const wp = [
    [0, -0.075, gullGrey], [0, 0.075, gullGrey],            // 0 root leading, 1 root trailing
    [0.3, -0.09, gullGrey], [0.3, 0.055, gullGrey],          // 2 mid leading, 3 mid trailing
    [0.52, -0.045, wingTip], [0.5, 0.06, gullGrey],          // 4 outer leading, 5 outer trailing
    [0.7, 0.05, wingTip]                                     // 6 tip
  ];
  const wt = [1, 3, 2, 1, 2, 0, 3, 5, 4, 3, 4, 2, 5, 6, 4];
  const wPos = new Float32Array(wt.length * 3), wNor = new Float32Array(wt.length * 3), wCol = new Float32Array(wt.length * 3);
  wt.forEach((vi, i) => {
    const [x, z, c] = wp[vi];
    wPos[i * 3] = x; wPos[i * 3 + 1] = 0.012 * Math.sin((x / 0.7) * Math.PI); wPos[i * 3 + 2] = z;
    wNor[i * 3 + 1] = 1;
    wCol[i * 3] = c.r; wCol[i * 3 + 1] = c.g; wCol[i * 3 + 2] = c.b;
  });
  const wing = new THREE.BufferGeometry();
  wing.setAttribute('position', new THREE.BufferAttribute(wPos, 3));
  wing.setAttribute('normal', new THREE.BufferAttribute(wNor, 3));
  wing.setAttribute('color', new THREE.BufferAttribute(wCol, 3));

  // Fish and its splash ring.
  const silver = mix(PALETTE.sentry, 0xffffff, 0.4);
  const fishBack = mix(PALETTE.sentry, PALETTE.seaDeep, 0.55);
  const fish = bake([
    ell(0.045, 0.08, 0.2, 0, 0, 0, shade(silver, fishBack, 0.3, 0.9), null, 10, 8),
    ell(0.008, 0.085, 0.06, 0, 0, 0.24, fishBack, null, 6, 4),
    ell(0.006, 0.05, 0.05, 0, 0.09, 0.02, fishBack, null, 6, 4)
  ]);
  const ring = new THREE.RingGeometry(0.8, 1, 24);
  ring.rotateX(-Math.PI / 2);

  return { deerTorso, deerHead, antlers, leg, bit, rabbit, crab, crabLegs, gull, wing, fish, ring };
}

// ---------------------------------------------------------------------------------------------

export function createAnimals({ scene, world, rng, bus }) {
  const H = (x, z) => world.heightAt(x, z);
  const rr = mulberry32(Math.floor(rng() * 4294967296) >>> 0);   // runtime choices, kept off the shared rng
  const MAX_R2 = (CFG.WORLD_RADIUS - 2) * (CFG.WORLD_RADIUS - 2);
  const habitats = world.habitats || {};
  const validPts = (list) => (Array.isArray(list) ? list.filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.z)) : []);
  const shorePts = validPts(habitats.shore), meadowPts = validPts(habitats.meadow);
  const perchPts = validPts(habitats.perches).filter((p) => Number.isFinite(p.y));

  // ---- obstacle lookup grid ------------------------------------------------------------------
  const CELL = 8, grid = new Map();
  const cellKey = (ix, iz) => (ix + 512) * 2048 + (iz + 512);
  for (const o of world.obstacles || []) {
    const pad = o.r + 1.2;
    const x0 = Math.floor((o.x - pad) / CELL), x1 = Math.floor((o.x + pad) / CELL);
    const z0 = Math.floor((o.z - pad) / CELL), z1 = Math.floor((o.z + pad) / CELL);
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
      const k = cellKey(ix, iz);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(o);
    }
  }
  function obstacleAt(x, z, r) {
    const cell = grid.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!cell) return null;
    for (let i = 0; i < cell.length; i++) {
      const o = cell[i], dx = x - o.x, dz = z - o.z, min = o.r + r;
      if (dx * dx + dz * dz < min * min) return o;
    }
    return null;
  }
  const onDock = (x, z) => Math.abs(x) < DOCK_HALF && z > DOCK_Z;

  function spotOk(x, z, r, minDry) {
    if (onDock(x, z) || x * x + z * z > MAX_R2 || obstacleAt(x, z, r)) return false;
    return H(x, z) - world.seaLevel >= minDry;
  }
  function slopeAt(x, z) {
    const e = 1.5;
    return Math.hypot(H(x + e, z) - H(x - e, z), H(x, z + e) - H(x, z - e)) / (2 * e);
  }
  function pathOk(x0, z0, x1, z1, minDry) {
    const d = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.ceil(d / 2));
    const sea = world.seaLevel;
    for (let i = 1; i < n; i++) {
      const t = i / n, x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
      if (onDock(x, z) || H(x, z) - sea < minDry) return false;
    }
    return true;
  }
  const refuge = { x: 0, z: 0 };
  /** Nearest reachable spot at least `needDry` above the sea, searched uphill first. */
  function findRefuge(x, z, needDry, pathDry, r) {
    const e = 1.5;
    const base = Math.atan2(H(x, z + e) - H(x, z - e), H(x + e, z) - H(x - e, z));
    for (let ri = 0; ri < REFUGE_RADII.length; ri++) {
      const rad = REFUGE_RADII[ri];
      for (let di = 0; di < 8; di++) {
        const a = base + REFUGE_DIRS[di] * (Math.PI / 4);
        const cx = x + Math.cos(a) * rad, cz = z + Math.sin(a) * rad;
        if (!spotOk(cx, cz, r + 0.15, needDry)) continue;
        if (pathDry > -100 && !pathOk(x, z, cx, cz, pathDry)) continue;
        refuge.x = cx; refuge.z = cz;
        return refuge;
      }
    }
    return null;
  }
  /** Keeps an animal's home above the tide. Returns false when there is nowhere left to go. */
  function ensureDry(a) {
    const sea = world.seaLevel;
    if (H(a.hx, a.hz) - sea >= a.wantDry) return true;
    const here = H(a.x, a.z) - sea;
    const ref = findRefuge(a.x, a.z, a.wantDry + a.pad, Math.min(a.minDry, here) - 0.05, a.r);
    if (!ref) return false;
    a.hx = ref.x; a.hz = ref.z;
    return true;
  }
  /** One step along (dx, dz), steering round obstacles, the dock and water. */
  function moveStep(a, dx, dz, dist) {
    const sea = world.seaLevel;
    for (let i = 0; i < 5; i++) {
      let ux = dx, uz = dz;
      if (i) { ux = dx * STEER_COS[i] - dz * STEER_SIN[i]; uz = dx * STEER_SIN[i] + dz * STEER_COS[i]; }
      let nx = a.x + ux * dist, nz = a.z + uz * dist;
      const o = obstacleAt(nx, nz, a.r);
      if (o) {
        const ex = nx - o.x, ez = nz - o.z, d = Math.hypot(ex, ez);
        if (d < 1e-4) continue;
        const k = (o.r + a.r + 0.02) / d;
        nx = o.x + ex * k; nz = o.z + ez * k;
        if (obstacleAt(nx, nz, a.r)) continue;
      }
      if (onDock(nx, nz) || nx * nx + nz * nz > MAX_R2) continue;
      const h = H(nx, nz);
      if (h - sea < a.minDry && h <= a.gy) continue;
      a.x = nx; a.z = nz; a.gy = h;
      return true;
    }
    return false;
  }

  // ---- deterministic placement ---------------------------------------------------------------
  function sampleSpots(n, hMin, hMax, minSep, maxSlope, r, taken = []) {
    const out = [];
    const bands = [[hMin, hMax, maxSlope], [hMin * 0.5, hMax + 8, maxSlope * 1.6], [0.4, 1e9, 1e9]];
    for (const [lo, hi, sl] of bands) {
      for (let tries = 0; tries < 500 && out.length < n; tries++) {
        const a = rng() * TAU, d = Math.sqrt(rng()) * CFG.ISLAND_RADIUS * 1.05;
        const x = Math.cos(a) * d, z = Math.sin(a) * d;
        if (Math.abs(x) < 7 && z > 44) continue;
        const h = H(x, z);
        if (!(h >= lo && h <= hi) || h - world.seaLevel < 0.3) continue;
        if (obstacleAt(x, z, r + 0.4) || x * x + z * z > MAX_R2) continue;
        if (slopeAt(x, z) > sl) continue;
        let clear = true;
        for (const p of out) if (Math.hypot(p.x - x, p.z - z) < minSep) { clear = false; break; }
        if (clear) for (const p of taken) if (Math.hypot(p.x - x, p.z - z) < minSep) { clear = false; break; }
        if (clear) out.push({ x, z });
      }
      if (out.length >= n) break;
    }
    return out;
  }
  function shuffled(list) {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  /** A valid point near `p` (jittered), or `p` itself, or null. */
  function near(p, jitter, r, minDry) {
    for (let i = 0; i < 6; i++) {
      const a = rng() * TAU, d = rng() * jitter;
      const x = p.x + Math.cos(a) * d, z = p.z + Math.sin(a) * d;
      if (spotOk(x, z, r + 0.3, minDry)) return { x, z };
    }
    return spotOk(p.x, p.z, r, minDry) ? { x: p.x, z: p.z } : null;
  }

  const ground = (kind, p, spec, extra) => Object.assign({
    kind, alive: true, fade: 1, x: p.x, z: p.z, gy: H(p.x, p.z), y: H(p.x, p.z), hx: p.x, hz: p.z, ox: p.x, oz: p.z,
    yaw: rng() * TAU, state: 'idle', timer: 0, chk: rng() * 0.25, pd: 1e9,
    wantDry: spec.WANT_DRY, pad: spec.PAD, minDry: spec.MIN_DRY, danger: spec.DANGER, r: spec.R
  }, extra);

  // Deer herd.
  const herd = { cx: 0, cz: 0, ox: 0, oz: 0, state: 'calm', t: 0, calmT: 0, chk: 0, chooseT: 0, away: 0, wantDry: DEER.WANT_DRY, pad: DEER.PAD, minDry: DEER.MIN_DRY, r: 1, x: 0, z: 0, hx: 0, hz: 0 };
  const deer = [];
  {
    let centre = null;
    for (const p of shuffled(meadowPts)) if (spotOk(p.x, p.z, 1, DEER.WANT_DRY + 1)) { centre = { x: p.x, z: p.z }; break; }
    if (!centre) centre = sampleSpots(1, CFG.SEA_END + 3, CFG.SEA_END + 13, 0, 0.4, 1.5)[0] || null;
    if (centre) {
      herd.cx = herd.ox = centre.x; herd.cz = herd.oz = centre.z;
      for (let i = 0; i < N_DEER; i++) {
        const slotA = (i / N_DEER) * TAU + rng() * 0.8, slotR = 2.2 + rng() * 3.2;
        const d = ground('deer', centre, DEER, {
          slotA, slotR, state: 'graze', timer: 2 + rng() * 6, speed: 0, gait: rng() * TAU, amp: 0, run: 0,
          neck: -2.3, headYaw: 0, pitch: 0, lift: 0, slope: 0, delay: 0, arrived: true, wx: 0, wz: 0, walkT: 0,
          earT: rng() * 4, ear: 0, tail: 0, pace: 0.94 + rng() * 0.12, size: DEER_SIZE[i % DEER_SIZE.length], index: i
        });
        deer.push(d);
      }
      assignSlots(true);
    }
  }
  function assignSlots(snap) {
    for (const d of deer) {
      let k = 1, placed = false;
      for (let t = 0; t < 3 && !placed; t++, k *= 0.5) {
        const x = herd.cx + Math.cos(d.slotA) * d.slotR * k, z = herd.cz + Math.sin(d.slotA) * d.slotR * k;
        if (spotOk(x, z, d.r + 0.3, DEER.WANT_DRY)) { d.hx = x; d.hz = z; placed = true; }
      }
      if (!placed) { d.hx = herd.cx; d.hz = herd.cz; }
      if (snap) { d.x = d.hx; d.z = d.hz; d.gy = d.y = H(d.x, d.z); d.ox = d.x; d.oz = d.z; }
    }
  }

  // Rabbits: most on the meadow, a couple lower down on the terrace.
  const rabbits = [];
  {
    const spots = [];
    const pool = shuffled(meadowPts);
    for (let i = 0; i < pool.length && spots.length < 4; i++) {
      const p = near(pool[i], 5, RABBIT.R, RABBIT.WANT_DRY);
      if (p && Math.hypot(p.x - herd.cx, p.z - herd.cz) > 6) spots.push(p);
    }
    if (spots.length < 4) spots.push(...sampleSpots(4 - spots.length, CFG.SEA_END + 2.5, CFG.SEA_END + 13, 7, 0.5, 0.5, spots));
    spots.push(...sampleSpots(N_RABBIT - spots.length, CFG.SEA_END - 2.8, CFG.SEA_END - 0.2, 7, 0.5, 0.5, spots));
    for (const p of spots.slice(0, N_RABBIT)) {
      rabbits.push(ground('rabbit', p, RABBIT, {
        timer: 1 + rng() * 4, hopU: -1, hopDur: 0.25, hopLen: 0.4, hopH: 0.1, pause: 0, dirx: 0, dirz: -1, tx: p.x, tz: p.z,
        zig: rng() < 0.5 ? 1 : -1, zigT: 0, boltT: 0, pitch: 0, lift: 0, sit: 0, ear: 0, earT: rng() * 3, fast: false, size: 0.9 + rng() * 0.25
      }));
    }
  }

  // Crabs on the beach.
  const crabs = [];
  {
    const spots = [];
    const pool = shuffled(shorePts);
    for (let i = 0; i < N_CRAB && pool.length; i++) {
      const p = near(pool[i % pool.length], 4, CRAB.R, 0.25);
      if (p) spots.push(p);
    }
    if (spots.length < N_CRAB) spots.push(...sampleSpots(N_CRAB - spots.length, 0.5, 3.2, 3, 0.8, 0.4, spots));
    for (const p of spots.slice(0, N_CRAB)) {
      crabs.push(ground('crab', p, CRAB, {
        timer: rng() * 2.5, tx: p.x, tz: p.z, burst: 0, speed: 0, legs: rng() * TAU, scatter: 0, size: 0.8 + rng() * 0.45
      }));
    }
  }

  // Gulls: perches first, then the flock.
  const perches = [];
  {
    const pool = shuffled(perchPts);
    for (let i = 0; i < pool.length && perches.length < N_PERCHED + 3; i++) perches.push({ x: pool[i].x, y: pool[i].y, z: pool[i].z, ground: false, taken: false });
    if (perches.length < N_PERCHED) {
      for (const p of sampleSpots(N_PERCHED - perches.length, 2.5, 6.5, 12, 0.9, 0.5)) perches.push({ x: p.x, y: H(p.x, p.z), z: p.z, ground: true, taken: false });
    }
  }
  let shoreRadius = 0;
  if (shorePts.length) { for (const p of shorePts) shoreRadius += Math.hypot(p.x, p.z); shoreRadius /= shorePts.length; } else {
    let sum = 0;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * TAU; let r = CFG.ISLAND_RADIUS + 10;
      while (r > 20 && H(Math.cos(a) * r, Math.sin(a) * r) < 1) r -= 4;
      sum += r;
    }
    shoreRadius = sum / 16;
  }
  shoreRadius = clamp(shoreRadius, 30, CFG.ISLAND_RADIUS + 5);
  const flock = { ang: Math.PI / 2 + (rng() - 0.5) * 0.8, cx: 0, cz: 0 };
  flock.cx = Math.cos(flock.ang) * shoreRadius; flock.cz = Math.sin(flock.ang) * shoreRadius;
  const gulls = [];
  for (let i = 0; i < N_FLOCK; i++) {
    const rad = 8 + rng() * 11, th = rng() * TAU, oa = rng() * TAU, od = rng() * 20;
    const g = {
      kind: 'gull', alive: true, flock: true, state: 'fly', x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0,
      th, rad, dir: rng() < 0.5 ? 1 : -1, v: 8 + rng() * 2.5, alt: 11 + rng() * 11, ox: Math.cos(oa) * od, oz: Math.sin(oa) * od,
      bob: rng() * TAU, flapT: rng() * 6, flapLeft: 0, flap: 0, wing: rng() * TAU, fold: 0, t: 0
    };
    g.x = flock.cx + g.ox + Math.cos(th) * rad; g.z = flock.cz + g.oz + Math.sin(th) * rad;
    g.y = Math.max(H(g.x, g.z), world.seaLevel) + g.alt;
    gulls.push(g);
  }
  for (let i = 0; i < N_PERCHED && i < perches.length; i++) {
    const p = perches[i];
    p.taken = true;
    gulls.push({
      kind: 'gull', alive: true, flock: false, state: 'perched', x: p.x, y: p.y, z: p.z, yaw: rng() * TAU, pitch: 0, roll: 0,
      perch: i, th: 0, rad: 8, dir: 1, v: 0, cx: 0, cz: 0, y0: 0, yT: 0, t: 0, dur: 10, x0: 0, z0: 0, retry: 0,
      bob: rng() * TAU, flapT: 0, flapLeft: 0, flap: 0, wing: rng() * TAU, fold: 1, look: rng() * TAU
    });
  }

  // Fish and splash rings.
  const fish = [];
  for (let i = 0; i < N_FISH; i++) fish.push({ active: false, t: 0, dur: 0.8, x0: 0, z0: 0, dx: 1, dz: 0, len: 2, h: 0.9, x: 0, y: -50, z: 0 });
  const rings = [];
  for (let i = 0; i < N_RING; i++) rings.push({ t: -1, x: 0, z: 0 });
  let fishTimer = 1.5 + rng() * 2, ringNext = 0;

  // Fireflies over the meadow.
  const flies = [];
  {
    let centres = shuffled(meadowPts).slice(0, FIREFLY_CLUSTERS).map((p) => ({ x: p.x, z: p.z }));
    if (centres.length < 3) centres = centres.concat(sampleSpots(FIREFLY_CLUSTERS - centres.length, CFG.SEA_END + 2.5, CFG.SEA_END + 14, 6, 0.6, 0.3, centres));
    if (!centres.length && deer.length) centres = [{ x: herd.cx, z: herd.cz }];
    for (let i = 0; i < N_FIREFLY && centres.length; i++) {
      const c = centres[i % centres.length], a = rng() * TAU, d = rng() * 6;
      const x = c.x + Math.cos(a) * d, z = c.z + Math.sin(a) * d;
      flies.push({ x, y: H(x, z) + 0.7 + rng() * 1.6, z, a: rng() * TAU, b: rng() * TAU, c: rng() * TAU, s: 0.6 + rng() * 0.8, tw: 1.4 + rng() * 2 });
    }
  }

  // ---- meshes --------------------------------------------------------------------------------
  const group = new THREE.Group();
  group.name = 'animals';
  const geo = buildGeometries();
  const matBody = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0 });
  const matWing = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0, side: THREE.DoubleSide });
  const matFish = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.15 });
  const matRing = new THREE.MeshBasicMaterial({ color: PALETTE.foam, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  let flyTexture = null;
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const c2d = canvas.getContext && canvas.getContext('2d');
    if (c2d) {
      const grad = c2d.createRadialGradient(16, 16, 0, 16, 16, 16);
      grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.3, 'rgba(255,255,255,0.55)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
      c2d.fillStyle = grad; c2d.fillRect(0, 0, 32, 32);
      flyTexture = new THREE.CanvasTexture(canvas);
    }
  }
  const matFly = new THREE.PointsMaterial({ size: 0.34, sizeAttenuation: true, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, map: flyTexture });

  const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
  function inst(geometry, material, count, shadow) {
    const m = new THREE.InstancedMesh(geometry, material, Math.max(1, count));
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.frustumCulled = false; m.castShadow = shadow; m.receiveShadow = false;
    for (let i = 0; i < m.count; i++) m.setMatrixAt(i, ZERO);
    group.add(m);
    return m;
  }
  const mDeerTorso = inst(geo.deerTorso, matBody, deer.length, true);
  const mDeerHead = inst(geo.deerHead, matBody, deer.length, true);
  const mAntlers = inst(geo.antlers, matBody, 1, false);
  const mLegs = inst(geo.leg, matBody, deer.length * 4 + rabbits.length * 4, true);
  const mBits = inst(geo.bit, matBody, deer.length * 3 + rabbits.length * 3, false);
  const mRabbit = inst(geo.rabbit, matBody, rabbits.length, true);
  const mCrab = inst(geo.crab, matBody, crabs.length, true);
  const mCrabLegs = inst(geo.crabLegs, matBody, crabs.length * 2, false);
  const mGull = inst(geo.gull, matBody, gulls.length, true);
  const mWings = inst(geo.wing, matWing, gulls.length * 2, false);
  const mFish = inst(geo.fish, matFish, N_FISH, false);
  const mRing = inst(geo.ring, matRing, N_RING, false);
  {
    const deerLeg = mix(PALETTE.wood, PALETTE.trunk, 0.5), deerEar = mix(PALETTE.wood, PALETTE.trunk, 0.3), deerTail = mix(PALETTE.sand, PALETTE.foam, 0.5);
    const rabLeg = mix(PALETTE.ruin, PALETTE.trunk, 0.4), rabEar = mix(PALETTE.ruin, PALETTE.trunk, 0.5), rabTail = mix(PALETTE.foam, 0xffffff, 0.5);
    for (let i = 0; i < mLegs.count; i++) mLegs.setColorAt(i, i < deer.length * 4 ? deerLeg : rabLeg);
    for (let i = 0; i < mBits.count; i++) {
      const isDeer = i < deer.length * 3, tail = (isDeer ? i : i - deer.length * 3) % 3 === 2;
      mBits.setColorAt(i, isDeer ? (tail ? deerTail : deerEar) : (tail ? rabTail : rabEar));
    }
    const black = col(0x000000);
    for (let i = 0; i < N_RING; i++) mRing.setColorAt(i, black);
  }
  const flyPos = new Float32Array(Math.max(1, flies.length) * 3), flyCol = new Float32Array(Math.max(1, flies.length) * 3);
  for (let i = 0; i < flies.length; i++) { flyPos[i * 3] = flies[i].x; flyPos[i * 3 + 1] = flies[i].y; flyPos[i * 3 + 2] = flies[i].z; }
  const flyGeo = new THREE.BufferGeometry();
  flyGeo.setAttribute('position', new THREE.BufferAttribute(flyPos, 3).setUsage(THREE.DynamicDrawUsage));
  flyGeo.setAttribute('color', new THREE.BufferAttribute(flyCol, 3).setUsage(THREE.DynamicDrawUsage));
  const mFlies = new THREE.Points(flyGeo, matFly);
  mFlies.frustumCulled = false; mFlies.visible = false;
  group.add(mFlies);
  const flyColor = mix(PALETTE.loot1, PALETTE.leafWarm, 0.45);
  scene.add(group);

  const counts = { gull: gulls.length, crab: crabs.length, deer: deer.length, rabbit: rabbits.length, fish: N_FISH, firefly: flies.length };
  const list = [...deer, ...rabbits, ...crabs, ...gulls];

  // ---- matrix helpers ------------------------------------------------------------------------
  const _base = new THREE.Matrix4(), _neck = new THREE.Matrix4(), _m = new THREE.Matrix4();
  const _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
  function compose(out, x, y, z, rx, ry, rz, sx, sy, sz, parent) {
    _e.set(rx, ry, rz); _q.setFromEuler(_e); _p.set(x, y, z); _s.set(sx, sy, sz);
    out.compose(_p, _q, _s);
    if (parent) out.premultiply(parent);
    return out;
  }
  function put(mesh, index, x, y, z, rx, ry, rz, sx, sy, sz, parent) {
    mesh.setMatrixAt(index, compose(_m, x, y, z, rx, ry, rz, sx, sy, sz, parent));
  }

  // ---- shared behaviour ----------------------------------------------------------------------
  let time = 0, glow = 0;
  const lastStartle = { deer: -1e9, gull: -1e9, rabbit: -1e9, crab: -1e9 };
  function startle(kind, x, z) {
    if (time - lastStartle[kind] < STARTLE_GAP[kind]) return;
    lastStartle[kind] = time;
    bus.emit('animal-startle', { kind, x, z });
  }
  /** Tide bookkeeping common to ground animals. Returns false while the animal is fading out. */
  function tideCheck(a, dt) {
    if (a.fade < 1) {
      a.fade -= dt / FADE_SECONDS;
      if (a.fade <= 0) { a.fade = 0; a.alive = false; counts[a.kind] -= 1; }
      return false;
    }
    const dry = a.gy - world.seaLevel;
    if (dry < a.minDry - 0.05) { a.fade = 0.999; return false; }
    if (a.kind !== 'deer') {
      a.chk -= dt;
      if (a.chk <= 0) { a.chk = 0.25; ensureDry(a); }
    }
    return true;
  }
  const yawOf = (dx, dz) => Math.atan2(-dx, -dz);

  // ---- deer ----------------------------------------------------------------------------------
  const DEER_LEG = [[0.12, 0.8, -0.36, 0, 0], [-0.12, 0.8, -0.36, Math.PI, 0.45], [0.13, 0.82, 0.38, Math.PI, Math.PI * 0.9], [-0.13, 0.82, 0.38, 0, Math.PI * 0.9 + 0.45]];

  function chooseFlee(px, pz) {
    let ax = herd.cx - px, az = herd.cz - pz;
    const d = Math.hypot(ax, az) || 1;
    ax /= d; az /= d;
    const hc = H(herd.cx, herd.cz);
    let best = -1e9, bx = 0, bz = 0, found = false;
    for (const dist of [30, 18, 10]) {
      for (let i = 0; i < FLEE_ANGLES.length; i++) {
        const c = Math.cos(FLEE_ANGLES[i]), s = Math.sin(FLEE_ANGLES[i]);
        const tx = herd.cx + (ax * c - az * s) * dist, tz = herd.cz + (ax * s + az * c) * dist;
        if (!spotOk(tx, tz, 1.2, DEER.WANT_DRY + 0.3)) continue;
        if (!pathOk(herd.cx, herd.cz, tx, tz, 0.4)) continue;
        const score = c * 10 - Math.abs(H(tx, tz) - hc) * 0.5 - slopeAt(tx, tz) * 4;
        if (score > best) { best = score; bx = tx; bz = tz; found = true; }
      }
      if (found) break;
    }
    herd.chooseT = 0;
    if (!found) return false;
    herd.cx = bx; herd.cz = bz;
    assignSlots(false);
    return true;
  }
  function startFlee(px, pz, x, z) {
    herd.state = 'flee'; herd.t = 0; herd.calmT = 0;
    chooseFlee(px, pz);
    for (const d of deer) { d.delay = rr() * 0.3; d.arrived = false; }
    startle('deer', x, z);
  }
  function herdTide() {
    herd.x = herd.hx = herd.cx; herd.z = herd.hz = herd.cz;
    if (ensureDry(herd) && (herd.hx !== herd.cx || herd.hz !== herd.cz)) { herd.cx = herd.hx; herd.cz = herd.hz; }
    if (H(herd.ox, herd.oz) - world.seaLevel < DEER.WANT_DRY) { herd.ox = herd.cx; herd.oz = herd.cz; }
    let redo = false;
    for (const d of deer) if (d.alive && H(d.hx, d.hz) - world.seaLevel < DEER.WANT_DRY) redo = true;
    if (redo) assignSlots(false);
  }

  function updateDeer(dt, px, pz, k) {
    if (!counts.deer) return;
    let dMin = 1e9, nx = herd.cx, nz = herd.cz;
    for (const d of deer) {
      if (!d.alive) continue;
      d.pd = Math.hypot(d.x - px, d.z - pz);
      if (d.pd < dMin) { dMin = d.pd; nx = d.x; nz = d.z; }
    }
    const alertD = DEER.ALERT * k, fleeD = DEER.FLEE * k;
    herd.t += dt; herd.chooseT += dt;
    herd.chk -= dt;
    if (herd.chk <= 0) { herd.chk = 0.5; herdTide(); }
    if (herd.state === 'calm') {
      herd.calmT += dt;
      if (dMin < fleeD) startFlee(px, pz, nx, nz);
      else if (dMin < alertD) { herd.state = 'alert'; herd.t = 0; herd.away = 0; }
      else if (herd.calmT > 14 && (herd.cx !== herd.ox || herd.cz !== herd.oz) && Math.hypot(px - herd.ox, pz - herd.oz) > 45 && spotOk(herd.ox, herd.oz, 1, DEER.WANT_DRY)) {
        herd.cx = herd.ox; herd.cz = herd.oz;
        assignSlots(false);
        for (const d of deer) { d.state = 'walk'; d.wx = d.hx; d.wz = d.hz; d.walkT = 40; }
      }
    } else if (herd.state === 'alert') {
      if (dMin < fleeD || (herd.t > 5 && dMin < alertD * 0.7)) startFlee(px, pz, nx, nz);
      else if (dMin > alertD * 1.15) { herd.away += dt; if (herd.away > 2.5) { herd.state = 'calm'; herd.calmT = 0; } } else herd.away = 0;
    } else {
      let settled = true;
      for (const d of deer) if (d.alive && !d.arrived) settled = false;
      const pc = Math.hypot(px - herd.cx, pz - herd.cz);
      if (herd.chooseT > 1.2 && (pc < fleeD * 1.1 || (settled && dMin < fleeD))) {
        if (chooseFlee(px, pz)) for (const d of deer) d.arrived = false;
      } else if (settled && dMin >= fleeD) { herd.state = 'alert'; herd.t = 0; herd.away = 0; }
    }

    const sea = world.seaLevel;
    for (let i = 0; i < deer.length; i++) {
      const a = deer[i];
      if (!a.alive) continue;
      if (!tideCheck(a, dt)) { drawDeer(a, i); continue; }
      const dh = Math.hypot(a.hx - a.x, a.hz - a.z);
      let tx = 0, tz = 0, spd = 0, neckT = -0.5, headYawT = 0, tailT = 0, watch = false;
      if (herd.state === 'flee') {
        tailT = 1;
        if (a.delay > 0) { a.delay -= dt; watch = true; } else if (!a.arrived) {
          if (dh < 1.4) a.arrived = true; else { tx = a.hx; tz = a.hz; spd = DEER.RUN * a.pace; neckT = -0.85; }
        } else watch = true;
        a.state = spd > 0 ? 'run' : 'look';
      } else if (a.gy - sea < a.danger && dh > 1) {
        tx = a.hx; tz = a.hz; spd = DEER.TROT; a.state = 'walk'; a.wx = a.hx; a.wz = a.hz; a.walkT = 20;
      } else if (herd.state === 'alert') {
        a.state = 'look'; watch = true; a.timer = Math.max(a.timer, 1);
      } else if (a.state === 'walk') {
        a.walkT -= dt;
        const dw = Math.hypot(a.wx - a.x, a.wz - a.z);
        if (dw < 0.5 || a.walkT <= 0) { a.state = 'graze'; a.timer = 3 + rr() * 6; } else { tx = a.wx; tz = a.wz; spd = dw > 7 ? DEER.TROT : DEER.WALK; neckT = -0.75; }
      } else {
        a.timer -= dt;
        if (a.state === 'graze') neckT = -2.35 + Math.sin(time * 2.3 + i * 1.7) * 0.07;
        else if (a.state === 'look') headYawT = Math.sin(time * 0.6 + i * 2.1) * 0.7;
        else a.state = 'graze';
        if (a.timer <= 0) {
          const roll = rr();
          if (roll < 0.3) { a.state = 'look'; a.timer = 1.5 + rr() * 3; } else if (roll < 0.62) {
            const an = rr() * TAU, dd = 1.5 + rr() * 3.5;
            const wx = a.hx + Math.cos(an) * dd, wz = a.hz + Math.sin(an) * dd;
            if (spotOk(wx, wz, a.r + 0.3, DEER.WANT_DRY)) { a.state = 'walk'; a.wx = wx; a.wz = wz; a.walkT = 9; } else a.timer = 1;
          } else { a.state = 'graze'; a.timer = 4 + rr() * 7; }
        }
      }
      if (watch) {
        const want = angleDelta(a.yaw, yawOf(px - a.x, pz - a.z));
        headYawT = clamp(want, -1.1, 1.1);
        if (Math.abs(want) > 1.1) a.yaw += Math.sign(want) * Math.min(Math.abs(want) - 1.1, 1.6 * dt);
        neckT = -0.42;
      }
      a.speed = lerp(a.speed, spd, damp(spd > a.speed ? 4.5 : 9, dt));
      let moved = 0;
      if (spd > 0 && a.speed > 0.02) {
        const ddx = tx - a.x, ddz = tz - a.z, dd = Math.hypot(ddx, ddz) || 1;
        const step = Math.min(a.speed * dt, dd), bx = a.x, bz = a.z;
        if (moveStep(a, ddx / dd, ddz / dd, step)) {
          moved = Math.hypot(a.x - bx, a.z - bz);
          if (moved > 1e-5) {
            a.yaw += angleDelta(a.yaw, yawOf(a.x - bx, a.z - bz)) * damp(9, dt);
            const fx = -Math.sin(a.yaw), fz = -Math.cos(a.yaw);
            a.slope = Math.atan2(H(a.x + fx * 0.45, a.z + fz * 0.45) - H(a.x - fx * 0.45, a.z - fz * 0.45), 0.9);
          }
        } else {
          a.speed = 0;
          if (herd.state === 'flee') a.arrived = true; else { a.state = 'graze'; a.timer = 2 + rr() * 3; }
        }
      } else if (spd === 0) a.speed = Math.min(a.speed, 0.5);
      // Gait: the cycle advances with distance covered, so hooves do not slide.
      const sp = dt > 0 ? moved / dt : 0;
      a.gait += (moved / (1 + 0.24 * sp)) * TAU;
      a.run = lerp(a.run, smoothstep(4.5, 7.5, sp), damp(8, dt));
      a.amp = lerp(a.amp, sp < 0.05 ? 0 : lerp(0.28 + 0.06 * Math.min(sp, 4), 0.82, a.run), damp(10, dt));
      a.lift = a.run * 0.24 * Math.max(0, Math.sin(a.gait + 1));
      a.pitch = lerp(a.pitch, clamp(a.slope, -0.5, 0.5) + (a.state === 'graze' ? -0.05 : 0), damp(6, dt)) ;
      a.neck = lerp(a.neck, neckT, damp(a.state === 'graze' ? 2.6 : 7, dt));
      a.headYaw = lerp(a.headYaw, headYawT, damp(5, dt));
      a.tail = lerp(a.tail, tailT, damp(8, dt));
      a.earT -= dt;
      if (a.earT <= 0) { a.earT = 1.2 + rr() * 4; a.ear = 1; }
      a.ear = Math.max(0, a.ear - dt * 5);
      a.y = a.gy;
      drawDeer(a, i);
    }
  }
  function drawDeer(a, i) {
    const s = a.size * a.fade;
    const bound = a.run * 0.13 * Math.cos(a.gait + 1);
    compose(_base, a.x, a.y + a.lift, a.z, a.pitch + bound, a.yaw, 0, s, s, s);
    mDeerTorso.setMatrixAt(i, _base);
    compose(_neck, 0, 1.02, -0.5, a.neck - bound * 0.7, a.headYaw, 0, 1, 1, 1, _base);
    mDeerHead.setMatrixAt(i, _neck);
    if (i === 0) mAntlers.setMatrixAt(0, _neck);
    for (let l = 0; l < 4; l++) {
      const L = DEER_LEG[l];
      const ang = a.amp * Math.sin(a.gait + lerp(L[3], L[4], a.run));
      put(mLegs, i * 4 + l, L[0], L[1], L[2], ang - bound, 0, 0, 0.8, L[1], 0.8, _base);
    }
    const flick = a.ear * Math.sin(a.ear * 9) * 0.5;
    put(mBits, i * 3, 0.07, 0.645, 0.069, 0.75, 0, -0.65 - flick, 0.07, 0.17, 0.03, _neck);
    put(mBits, i * 3 + 1, -0.07, 0.645, 0.069, 0.75, 0, 0.65 + flick * 0.6, 0.07, 0.17, 0.03, _neck);
    put(mBits, i * 3 + 2, 0, 1.0, 0.6, lerp(Math.PI - 0.3, 0.7, a.tail), 0, Math.sin(time * 7 + i) * 0.25 * (0.3 + a.ear + a.tail), 0.055, 0.17, 0.04, _base);
  }

  // ---- rabbits -------------------------------------------------------------------------------
  function startHop(a, dx, dz, len, dur, h) {
    const d = Math.hypot(dx, dz) || 1;
    a.dirx = dx / d; a.dirz = dz / d; a.hopLen = len; a.hopDur = dur; a.hopH = h; a.hopU = 0;
  }
  function updateRabbits(dt, px, pz, k) {
    const alertR = RABBIT.ALERT * k, fleeR = RABBIT.FLEE * k, sea = world.seaLevel;
    const legBase = deer.length * 4, bitBase = deer.length * 3;
    for (let i = 0; i < rabbits.length; i++) {
      const a = rabbits[i];
      if (!a.alive) continue;
      if (tideCheck(a, dt)) {
        const d = a.pd = Math.hypot(a.x - px, a.z - pz);
        const dh = Math.hypot(a.hx - a.x, a.hz - a.z);
        if (a.state !== 'bolt') {
          if (d < fleeR || (a.state === 'freeze' && a.timer > 3.5 && d < alertR * 0.7)) {
            a.state = 'bolt'; a.boltT = 0; a.zigT = 0.25 + rr() * 0.3; a.zig = rr() < 0.5 ? 1 : -1;
            startle('rabbit', a.x, a.z);
          } else if (d < alertR) {
            if (a.state !== 'freeze' && a.hopU < 0) { a.state = 'freeze'; a.timer = 0; }
          } else if (a.state === 'freeze' && d > alertR * 1.2) { a.state = 'idle'; a.timer = 1 + rr() * 2; }
        }
        let pitchT = 0, earT = 0.25;
        if (a.state === 'bolt') {
          a.boltT += dt; a.zigT -= dt; earT = 1.15;
          if (a.zigT <= 0) { a.zig = -a.zig; a.zigT = 0.3 + rr() * 0.3; }
          if ((d > 20 || a.boltT > 5) && a.boltT > 1 && a.hopU < 0) { a.state = 'idle'; a.timer = 2.5 + rr() * 3; a.sit = 1; } else if (a.hopU < 0) {
            const ax = a.x - px, az = a.z - pz, c = Math.cos(a.zig * 0.65), s = Math.sin(a.zig * 0.65);
            startHop(a, ax * c - az * s, ax * s + az * c, 1.0, 0.115, 0.2);
          }
        } else if (a.gy - sea < a.danger && dh > 0.8) {
          a.state = 'hop'; a.tx = a.hx; a.tz = a.hz; a.fast = true;
          if (a.hopU < 0) startHop(a, a.hx - a.x, a.hz - a.z, Math.min(0.7, dh), 0.16, 0.14);
        } else if (a.state === 'freeze') {
          a.timer += dt; pitchT = 0.6; earT = -0.05;
          a.yaw += angleDelta(a.yaw, yawOf(px - a.x, pz - a.z) + 1.1) * damp(1.5, dt);
        } else if (a.state === 'hop') {
          if (a.hopU < 0) {
            a.pause -= dt;
            const dt2 = Math.hypot(a.tx - a.x, a.tz - a.z);
            if (dt2 < 0.35) { a.state = 'idle'; a.timer = 1.5 + rr() * 4.5; a.sit = rr() < 0.35 ? 1 : 0; a.fast = false; } else if (a.pause <= 0) {
              if (a.fast) startHop(a, a.tx - a.x, a.tz - a.z, Math.min(0.6, dt2), 0.2, 0.14);
              else startHop(a, a.tx - a.x, a.tz - a.z, Math.min(0.42, dt2), 0.26, 0.11);
            }
          }
        } else {
          a.timer -= dt; pitchT = a.sit * 0.5; earT = a.sit ? 0 : 0.25;
          if (a.timer <= 0) {
            a.sit = 0;
            if (dh > 6) {
              if (Math.hypot(px - a.hx, pz - a.hz) > 16) { a.state = 'hop'; a.tx = a.hx; a.tz = a.hz; a.fast = true; a.pause = 0; } else a.timer = 2;
            } else {
              const an = rr() * TAU, dd = 0.8 + rr() * 3.6;
              const tx = a.hx + Math.cos(an) * dd, tz = a.hz + Math.sin(an) * dd;
              if (spotOk(tx, tz, a.r + 0.2, 0.3) && Math.hypot(tx - px, tz - pz) > alertR) { a.state = 'hop'; a.tx = tx; a.tz = tz; a.fast = false; a.pause = 0; } else a.timer = 0.8;
            }
          }
        }
        if (a.hopU >= 0) {
          const du = Math.min(dt / a.hopDur, 1 - a.hopU);
          a.hopU += du;
          if (!moveStep(a, a.dirx, a.dirz, a.hopLen * du)) {
            if (a.state === 'bolt') { a.zig = -a.zig; a.zigT = 0.3; } else { a.tx = a.x; a.tz = a.z; }
          }
          a.yaw += angleDelta(a.yaw, yawOf(a.dirx, a.dirz)) * damp(16, dt);
          const u = a.hopU, hs = a.hopH / 0.2;
          a.lift = a.hopH * 4 * u * (1 - u);
          a.pitch = 0.5 * hs * (1 - 2 * u);
          if (a.hopU >= 1) { a.hopU = -1; a.lift = 0; a.pause = a.state === 'bolt' || a.fast ? 0.02 : 0.1 + rr() * 0.4; }
        } else {
          a.lift = 0;
          a.pitch = lerp(a.pitch, pitchT, damp(7, dt));
        }
        a.earT -= dt;
        if (a.earT <= 0) { a.earT = 1 + rr() * 3; a.twitch = 1; }
        a.twitch = Math.max(0, (a.twitch || 0) - dt * 6);
        a.ear = lerp(a.ear, earT, damp(9, dt));
        a.y = a.gy;
      }
      const s = RABBIT.SCALE * a.size * a.fade;
      compose(_base, a.x, a.y + a.lift * RABBIT.SCALE, a.z, a.pitch, a.yaw, 0, s, s, s);
      mRabbit.setMatrixAt(i, _base);
      const air = a.hopU >= 0 ? Math.sin(Math.PI * a.hopU) : 0;
      const lb = legBase + i * 4;
      put(mLegs, lb, 0.04, 0.075, -0.1, 0.7 * air - a.pitch * 0.6, 0, 0, 0.3, 0.075, 0.3, _base);
      put(mLegs, lb + 1, -0.04, 0.075, -0.1, 0.7 * air - a.pitch * 0.6, 0, 0, 0.3, 0.075, 0.3, _base);
      put(mLegs, lb + 2, 0.062, 0.085, 0.085, -1.0 * air - a.pitch * 0.8, 0, 0, 0.55, 0.085 + 0.05 * air, 0.55, _base);
      put(mLegs, lb + 3, -0.062, 0.085, 0.085, -1.0 * air - a.pitch * 0.8, 0, 0, 0.55, 0.085 + 0.05 * air, 0.55, _base);
      const bb = bitBase + i * 3, tw = (a.twitch || 0) * 0.35;
      put(mBits, bb, 0.022, 0.212, -0.135, a.ear + air * 0.5, 0, -0.16 - tw, 0.03, 0.13, 0.018, _base);
      put(mBits, bb + 1, -0.022, 0.212, -0.135, a.ear + air * 0.5, 0, 0.16, 0.03, 0.13, 0.018, _base);
      put(mBits, bb + 2, 0, 0.085, 0.15, 1.2, 0, 0, 0.05, 0.055, 0.05, _base);
    }
  }

  // ---- crabs ---------------------------------------------------------------------------------
  function updateCrabs(dt, px, pz, crouch) {
    const fleeR = CRAB.FLEE * (crouch ? 0.8 : 1), sea = world.seaLevel;
    for (let i = 0; i < crabs.length; i++) {
      const a = crabs[i];
      if (!a.alive) continue;
      if (tideCheck(a, dt)) {
        const d = a.pd = Math.hypot(a.x - px, a.z - pz);
        const dh = Math.hypot(a.hx - a.x, a.hz - a.z);
        let dx = 0, dz = 0, spd = 0;
        if (a.state !== 'flee' && d < fleeR) {
          a.state = 'flee'; a.scatter = (rr() - 0.5) * 1.0;
          startle('crab', a.x, a.z);
        }
        if (a.state === 'flee') {
          if (d > CRAB.SAFE) { a.state = 'idle'; a.timer = 1.5 + rr() * 2.5; } else {
            const ax = (a.x - px) / (d || 1), az = (a.z - pz) / (d || 1), c = Math.cos(a.scatter), s = Math.sin(a.scatter);
            dx = ax * c - az * s; dz = ax * s + az * c; spd = CRAB.RUN;
          }
        } else if (a.gy - sea < a.danger && dh > 0.3) {
          dx = (a.hx - a.x) / dh; dz = (a.hz - a.z) / dh; spd = 2.4; a.state = 'scuttle'; a.burst = 0.3; a.tx = a.hx; a.tz = a.hz;
        } else if (a.state === 'scuttle') {
          a.burst -= dt;
          const dt2 = Math.hypot(a.tx - a.x, a.tz - a.z);
          if (a.burst <= 0 || dt2 < 0.12) { a.state = 'idle'; a.timer = 0.4 + rr() * 2.6; } else { dx = (a.tx - a.x) / dt2; dz = (a.tz - a.z) / dt2; spd = CRAB.WALK; }
        } else {
          a.state = 'idle';
          a.timer -= dt;
          if (a.timer <= 0) {
            let tx, tz;
            if (dh > 3) { tx = a.x + ((a.hx - a.x) / dh) * Math.min(dh, 3.5); tz = a.z + ((a.hz - a.z) / dh) * Math.min(dh, 3.5); } else {
              const an = rr() * TAU, dd = 0.5 + rr() * 2.3;
              tx = a.hx + Math.cos(an) * dd; tz = a.hz + Math.sin(an) * dd;
            }
            if (Math.hypot(tx - px, tz - pz) > CRAB.SAFE && spotOk(tx, tz, a.r + 0.1, 0.02)) { a.state = 'scuttle'; a.tx = tx; a.tz = tz; a.burst = 0.5 + rr() * 2.2; } else a.timer = 0.6 + rr();
          }
        }
        a.speed = spd;
        if (spd > 0) {
          const bx = a.x, bz = a.z;
          if (moveStep(a, dx, dz, spd * dt)) {
            const mx = a.x - bx, mz = a.z - bz, moved = Math.hypot(mx, mz);
            a.legs += moved * 24;
            if (moved > 1e-5) {
              // Sideways: the body sits at right angles to the direction of travel.
              const y1 = yawOf(mx, mz) + Math.PI / 2, y2 = y1 - Math.PI;
              const d1 = angleDelta(a.yaw, y1), d2 = angleDelta(a.yaw, y2);
              a.yaw += (Math.abs(d1) < Math.abs(d2) ? d1 : d2) * damp(10, dt);
            }
          } else if (a.state === 'scuttle') { a.state = 'idle'; a.timer = 0.5 + rr(); } else a.scatter = -a.scatter;
        }
        a.y = a.gy;
      }
      const s = CRAB.SCALE * a.size * a.fade;
      compose(_base, a.x, a.y + 0.006 * Math.sin(a.legs), a.z, 0, a.yaw, 0, s, s, s);
      mCrab.setMatrixAt(i, _base);
      const c = Math.cos(a.legs), sn = Math.sin(a.legs);
      put(mCrabLegs, i * 2, 0, 0, 0, 0, 0.2 * c, 0.14 * sn, 1, 1, 1, _base);
      put(mCrabLegs, i * 2 + 1, 0, 0, 0, 0, Math.PI - 0.2 * c, -0.14 * sn, 1, 1, 1, _base);
    }
  }

  // ---- gulls ---------------------------------------------------------------------------------
  function startCircle(g, awayX, awayZ) {
    const d = Math.hypot(awayX, awayZ);
    let ax, az;
    if (d > 1e-3 && d < 60) { ax = awayX / d; az = awayZ / d; } else { const a = rr() * TAU; ax = Math.cos(a); az = Math.sin(a); }
    g.rad = 7 + rr() * 3; g.dir = rr() < 0.5 ? 1 : -1;
    g.cx = g.x + ax * g.rad; g.cz = g.z + az * g.rad;
    g.th = Math.atan2(g.z - g.cz, g.x - g.cx);
    g.y0 = g.y; g.yT = Math.max(g.y, world.seaLevel) + 9 + rr() * 4;
    g.t = 0; g.dur = 10 + rr() * 7; g.state = 'circle'; g.retry = 0;
    if (g.perch >= 0 && perches[g.perch]) perches[g.perch].taken = false;
  }
  function pickPerch(g, px, pz, spook) {
    const sea = world.seaLevel;
    let best = -1, bestD = 1e9;
    for (let i = 0; i < perches.length; i++) {
      const p = perches[i];
      if (p.taken) continue;
      if (p.ground) {
        if (p.y < sea + 0.6 || H(p.x, p.z) < sea + 0.6) {
          const ref = findRefuge(p.x, p.z, 1.6, -1000, 0.4);
          if (!ref) continue;
          p.x = ref.x; p.z = ref.z;
        }
        p.y = H(p.x, p.z);
      } else if (p.y < sea + 0.5) continue;
      if (Math.hypot(p.x - px, p.z - pz) < spook * 1.6) continue;
      const d = Math.hypot(p.x - g.x, p.z - g.z) + (i === g.perch ? -6 : 0);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }
  function updateGulls(dt, px, pz, t01, k) {
    const sea = world.seaLevel, spook = GULL.SPOOK * k;
    flock.ang += 0.03 * dt;
    const fr = shoreRadius * (1 - 0.22 * t01);
    flock.cx = Math.cos(flock.ang) * fr; flock.cz = Math.sin(flock.ang) * fr;
    for (let i = 0; i < gulls.length; i++) {
      const g = gulls[i];
      let flapT = 0, foldT = 0, glide = 0.14 + 0.04 * Math.sin(time * 1.3 + i);
      if (g.flock) {
        g.th += (g.dir * g.v / g.rad) * dt;
        const nx = flock.cx + g.ox + Math.cos(g.th) * g.rad, nz = flock.cz + g.oz + Math.sin(g.th) * g.rad;
        const vx = nx - g.x, vz = nz - g.z;
        g.x = nx; g.z = nz;
        if (vx * vx + vz * vz > 1e-10) g.yaw += angleDelta(g.yaw, yawOf(vx, vz)) * damp(10, dt);
        g.bob += dt * 0.5;
        const floor = Math.max(H(g.x, g.z), sea);
        const target = floor + g.alt + Math.sin(g.bob) * 1.4;
        const by = g.y;
        g.y = Math.max(lerp(g.y, target, damp(0.9, dt)), floor + 4.5);
        g.roll = lerp(g.roll, -g.dir * Math.min(0.55, (g.v * g.v) / (g.rad * 14)), damp(3, dt));
        g.pitch = lerp(g.pitch, clamp((g.y - by) / Math.max(dt, 1e-3) * 0.08, -0.3, 0.3), damp(3, dt));
        g.flapT -= dt;
        if (g.flapT <= 0) { g.flapT = 3 + rr() * 7; g.flapLeft = 0.8 + rr() * 1.4; }
        if (g.flapLeft > 0) { g.flapLeft -= dt; flapT = 1; }
      } else if (g.state === 'perched') {
        const p = perches[g.perch];
        foldT = 1;
        g.look += dt;
        g.yaw += Math.sin(g.look * 0.7) * 0.25 * dt;
        g.pitch = lerp(g.pitch, 0.32, damp(5, dt)); g.roll = lerp(g.roll, 0, damp(5, dt));
        const d = Math.hypot(g.x - px, g.z - pz);
        if (d < spook) { startCircle(g, g.x - px, g.z - pz); startle('gull', g.x, g.z); flapT = 1; foldT = 0; } else if (p.y < sea + 0.25) { startCircle(g, 0, 0); flapT = 1; foldT = 0; }
      } else if (g.state === 'circle') {
        g.t += dt;
        const ramp = smoothstep(0, 2.2, g.t);
        g.v = 3 + 6 * ramp;
        g.th += (g.dir * g.v / g.rad) * dt;
        const nx = g.cx + Math.cos(g.th) * g.rad, nz = g.cz + Math.sin(g.th) * g.rad;
        const vx = nx - g.x, vz = nz - g.z;
        g.x = nx; g.z = nz;
        if (vx * vx + vz * vz > 1e-10) g.yaw += angleDelta(g.yaw, yawOf(vx, vz)) * damp(12, dt);
        const floor = Math.max(H(g.x, g.z), sea) + 4 * Math.min(1, g.t / 2.5);
        g.y = Math.max(lerp(g.y0, g.yT, smoothstep(0, 3.5, g.t)), floor);
        g.roll = lerp(g.roll, -g.dir * 0.45 * ramp, damp(3, dt));
        g.pitch = lerp(g.pitch, g.t < 3 ? 0.3 : 0, damp(4, dt));
        flapT = g.t < 4 || Math.sin(g.t * 0.9 + i) > 0.55 ? 1 : 0;
        if (g.t > g.dur) {
          g.retry -= dt;
          if (g.retry <= 0) {
            g.retry = 2;
            const pi = pickPerch(g, px, pz, spook);
            if (pi >= 0) {
              const p = perches[pi];
              p.taken = true; g.perch = pi; g.state = 'land'; g.t = 0;
              g.x0 = g.x; g.y0 = g.y; g.z0 = g.z;
              g.dur = clamp(Math.hypot(p.x - g.x, p.y - g.y, p.z - g.z) / 4.5, 1.2, 7);
            }
          }
        }
      } else {
        const p = perches[g.perch];
        g.t += dt;
        const s = Math.min(1, g.t / g.dur), e = 1 - (1 - s) * (1 - s);
        const nx = lerp(g.x0, p.x, e), nz = lerp(g.z0, p.z, e);
        const vx = nx - g.x, vz = nz - g.z;
        g.x = nx; g.z = nz;
        if (vx * vx + vz * vz > 1e-10) g.yaw += angleDelta(g.yaw, yawOf(vx, vz)) * damp(8, dt);
        g.y = Math.max(lerp(g.y0, p.y, e), Math.max(H(g.x, g.z), sea) + 0.4 * (1 - s));
        g.roll = lerp(g.roll, 0, damp(4, dt));
        g.pitch = lerp(g.pitch, s > 0.6 ? 0.45 : -0.12, damp(4, dt));
        flapT = s > 0.55 ? 1 : 0; glide = 0.3;
        const d = Math.hypot(p.x - px, p.z - pz);
        if (d < spook || p.y < sea + 0.3) { startCircle(g, g.x - px, g.z - pz); if (d < spook) startle('gull', g.x, g.z); } else if (s >= 1) { g.state = 'perched'; g.x = p.x; g.y = p.y; g.z = p.z; }
      }
      g.flap = lerp(g.flap, flapT, damp(6, dt));
      g.fold = lerp(g.fold, foldT, damp(7, dt));
      g.wing += dt * (g.flock ? 17 : 21);
      const wingA = lerp(glide, 0.12 + 0.62 * Math.sin(g.wing), g.flap) * (1 - g.fold) - 0.25 * g.fold;
      const foldA = 1.35 * g.fold, ws = lerp(1, 0.55, g.fold) ;
      const s = GULL.SCALE;
      compose(_base, g.x, g.y + GULL.PERCH_LIFT * g.fold, g.z, g.pitch, g.yaw, g.roll, s, s, s);
      mGull.setMatrixAt(i, _base);
      put(mWings, i * 2, 0.05, 0.03, -0.03, 0, -foldA, wingA, ws, 1, 1, _base);
      put(mWings, i * 2 + 1, -0.05, 0.03, -0.03, 0, foldA, -wingA, -ws, 1, 1, _base);
    }
  }

  // ---- fish ----------------------------------------------------------------------------------
  function addRing(x, z) {
    const r = rings[ringNext];
    ringNext = (ringNext + 1) % N_RING;
    r.t = 0; r.x = x; r.z = z;
  }
  function launchFish(px, pz) {
    const f = fish.find((q) => !q.active);
    if (!f) return;
    const sea = world.seaLevel;
    const bearing = Math.atan2(pz, px);
    const a = (Number.isFinite(bearing) ? bearing : 0) + (rr() - 0.5) * 2.6;
    const ca = Math.cos(a), sa = Math.sin(a);
    let r = 16;
    while (r < CFG.WORLD_RADIUS && H(ca * r, sa * r) > sea - 1.2) r += 6;
    r += 3 + rr() * 16;
    const x0 = ca * r, z0 = sa * r, an = rr() * TAU, len = 1.5 + rr() * 1.2;
    const x1 = x0 + Math.cos(an) * len, z1 = z0 + Math.sin(an) * len;
    if (r > CFG.WORLD_RADIUS + 20 || (Math.abs(x0) < 9 && z0 > 40) || H(x0, z0) > sea - 1 || H(x1, z1) > sea - 1) return;
    f.active = true; f.t = 0; f.dur = 0.7 + rr() * 0.25; f.x0 = x0; f.z0 = z0; f.dx = Math.cos(an); f.dz = Math.sin(an); f.len = len; f.h = 0.65 + rr() * 0.5;
    addRing(x0, z0);
  }
  function updateFish(dt, px, pz) {
    const sea = world.seaLevel;
    fishTimer -= dt;
    if (fishTimer <= 0) { fishTimer = 1.4 + rr() * 3.4; launchFish(px, pz); }
    for (let i = 0; i < N_FISH; i++) {
      const f = fish[i];
      if (!f.active) { mFish.setMatrixAt(i, ZERO); continue; }
      f.t += dt;
      const u = f.t / f.dur;
      if (u >= 1) { f.active = false; f.y = -50; addRing(f.x0 + f.dx * f.len, f.z0 + f.dz * f.len); mFish.setMatrixAt(i, ZERO); continue; }
      f.x = f.x0 + f.dx * f.len * u; f.z = f.z0 + f.dz * f.len * u;
      f.y = sea - 0.08 + f.h * 4 * u * (1 - u);
      const pitch = Math.atan2(f.h * 4 * (1 - 2 * u), f.len);
      put(mFish, i, f.x, f.y, f.z, pitch, yawOf(f.dx, f.dz), Math.sin(u * 9) * 0.25, 1.3, 1.3, 1.3, null);
    }
    for (let i = 0; i < N_RING; i++) {
      const r = rings[i];
      if (r.t < 0) continue;
      r.t += dt;
      const u = r.t / 1.1;
      if (u >= 1) { r.t = -1; mRing.setMatrixAt(i, ZERO); continue; }
      const s = 0.25 + 1.5 * u, f = (1 - u) * (1 - u) * 0.8;
      put(mRing, i, r.x, sea + 0.1, r.z, 0, 0, 0, s, 1, s, null);
      mRing.setColorAt(i, _c.setRGB(f, f, f));
    }
    mFish.instanceMatrix.needsUpdate = true;
    mRing.instanceMatrix.needsUpdate = true;
    if (mRing.instanceColor) mRing.instanceColor.needsUpdate = true;
  }

  // ---- fireflies -----------------------------------------------------------------------------
  function updateFlies(t01) {
    glow = flies.length ? smoothstep(0.45, 0.72, t01) : 0;
    mFlies.visible = glow > 0.01;
    if (!mFlies.visible) return;
    for (let i = 0; i < flies.length; i++) {
      const f = flies[i], t = time * f.s, k = i * 3;
      flyPos[k] = f.x + Math.sin(t * 0.31 + f.a) * 1.8 + Math.sin(t * 0.13 + f.b) * 1.3;
      flyPos[k + 1] = f.y + Math.sin(t * 0.4 + f.c) * 0.55;
      flyPos[k + 2] = f.z + Math.cos(t * 0.27 + f.b) * 1.8 + Math.sin(t * 0.11 + f.a) * 1.3;
      const tw = glow * Math.max(0, 0.45 + 0.55 * Math.sin(time * f.tw + f.c * 3));
      flyCol[k] = flyColor.r * tw; flyCol[k + 1] = flyColor.g * tw; flyCol[k + 2] = flyColor.b * tw;
    }
    flyGeo.attributes.position.needsUpdate = true;
    flyGeo.attributes.color.needsUpdate = true;
  }

  // ---- frame ---------------------------------------------------------------------------------
  let disposed = false;
  function update(dt, player, t01) {
    if (disposed) return;
    dt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.05);
    const tt = clamp(Number.isFinite(t01) ? t01 : 0, 0, 1);
    time += dt;
    const pos = player && player.position;
    const px = pos && Number.isFinite(pos.x) ? pos.x : 1e6, pz = pos && Number.isFinite(pos.z) ? pos.z : 1e6;
    const noise = clamp((player && player.noise) || 0, 0, 1), crouch = !!(player && player.crouching);
    const kDeer = (0.55 + 0.9 * noise) * (crouch ? 0.8 : 1);
    const kSmall = (0.7 + 0.6 * noise) * (crouch ? 0.8 : 1);
    updateDeer(dt, px, pz, kDeer);
    updateRabbits(dt, px, pz, kSmall);
    updateCrabs(dt, px, pz, crouch);
    updateGulls(dt, px, pz, tt, kSmall);
    updateFish(dt, px, pz);
    updateFlies(tt);
    mDeerTorso.instanceMatrix.needsUpdate = true; mDeerHead.instanceMatrix.needsUpdate = true; mAntlers.instanceMatrix.needsUpdate = true;
    mLegs.instanceMatrix.needsUpdate = true; mBits.instanceMatrix.needsUpdate = true; mRabbit.instanceMatrix.needsUpdate = true;
    mCrab.instanceMatrix.needsUpdate = true; mCrabLegs.instanceMatrix.needsUpdate = true;
    mGull.instanceMatrix.needsUpdate = true; mWings.instanceMatrix.needsUpdate = true;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    scene.remove(group);
    for (const child of [...group.children]) { group.remove(child); if (child.dispose) child.dispose(); }
    for (const g of Object.values(geo)) g.dispose();
    flyGeo.dispose();
    for (const m of [matBody, matWing, matFish, matRing, matFly]) m.dispose();
    if (flyTexture) flyTexture.dispose();
  }

  update(0, null, 0);   // write the first pose so nothing sits at the origin before frame one

  return {
    update, dispose, counts,
    /** Read-only views for tests and debugging; not part of the contract. */
    list, herd, perches, fish,
    get glow() { return glow; }
  };
}
