// The island: terrain, rising sea, sky, light, trees, undergrowth, ruins, the dock and the floating way home.
// Runs headless (no DOM): geometry, vertex colours and data textures are all generated from the seeded rng.
import * as THREE from 'three';
import { CFG, PALETTE } from './config.js';
import { clamp, lerp, smoothstep, angleDelta, mulberry32 } from './util.js';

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

// ------------------------------------------------------------------------------------------------
// Geometry helpers. Everything is built in code, smooth-shaded, and merged into one vertex-coloured
// geometry per kind of prop so each kind is a single instanced draw.
const UP = new THREE.Vector3(0, 1, 0);
const OPAQUE_U = 0.5, OPAQUE_V = 0.97;             // a texel that is solid white in every prop texture
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();

/** Scale, then rotate (Z, then X, then Y), then move a geometry. Normals follow. */
function xf(geo, px = 0, py = 0, pz = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
  return geo.applyMatrix4(_m.compose(_p.set(px, py, pz), _q.setFromEuler(_e.set(rx, ry, rz, 'YXZ')), _s.set(sx, sy, sz)));
}

function geoFrom(pos, nor, uv) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  if (nor) g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  if (uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  return g;
}

/** Non-indexed geometry with normals averaged over every vertex that shares a position. */
function smoothNormals(geo) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (g !== geo) geo.dispose();
  const p = g.attributes.position.array, n = new Float32Array(p.length), acc = new Map();
  const key = (i) => `${Math.round(p[i] * 2000)},${Math.round(p[i + 1] * 2000)},${Math.round(p[i + 2] * 2000)}`;
  for (let i = 0; i < p.length; i += 9) {
    const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
    const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (let k = 0; k < 9; k += 3) {
      const id = key(i + k);
      let a = acc.get(id);
      if (!a) acc.set(id, a = [0, 0, 0]);
      a[0] += nx; a[1] += ny; a[2] += nz;
    }
  }
  for (let i = 0; i < p.length; i += 3) {
    const a = acc.get(key(i)), l = Math.hypot(a[0], a[1], a[2]) || 1;
    n[i] = a[0] / l; n[i + 1] = a[1] / l; n[i + 2] = a[2] / l;
  }
  g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
  return g;
}

/** A lumpy unit ball: the base of canopies, bushes, rocks and stones. */
function blob(detail, jitter, seed) {
  const g = new THREE.IcosahedronGeometry(1, detail), p = g.attributes.position;
  const a = seed * 12.9898, b = seed * 78.233, c = seed * 37.719;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 1 + jitter * 0.5 * (Math.sin(x * 3.1 + a) * Math.sin(y * 2.7 + b) + Math.sin(z * 3.4 + c) * Math.sin(x * 2.2 + b) + 0.4 * Math.sin(y * 5.3 + c));
    p.setXYZ(i, x * k, y * k, z * k);
  }
  return smoothNormals(g);
}

/** A round tube along a polyline, with a radius per point: trunks, branches, logs, ropes, vines. */
function tube(pts, radii, sides, caps = false) {
  const n = pts.length, pos = [], nor = [], rings = [];
  const T = new THREE.Vector3(), B = new THREE.Vector3(), Nn = new THREE.Vector3();
  const D = new THREE.Vector3(pts[n - 1][0] - pts[0][0], pts[n - 1][1] - pts[0][1], pts[n - 1][2] - pts[0][2]).normalize();
  const ref = Math.abs(D.z) < 0.8 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
  const ends = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    T.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
    B.crossVectors(T, ref);
    if (B.lengthSq() < 1e-6) B.set(0, 1, 0);
    B.normalize();
    Nn.crossVectors(B, T).normalize();
    const ring = [];
    for (let k = 0; k < sides; k++) {
      const an = (k / sides) * TAU, c = Math.cos(an), s = Math.sin(an);
      const nx = Nn.x * c + B.x * s, ny = Nn.y * c + B.y * s, nz = Nn.z * c + B.z * s;
      ring.push([pts[i][0] + nx * radii[i], pts[i][1] + ny * radii[i], pts[i][2] + nz * radii[i], nx, ny, nz]);
    }
    rings.push(ring);
    if (i === 0 || i === n - 1) ends.push([T.x, T.y, T.z]);
  }
  const put = (v) => { pos.push(v[0], v[1], v[2]); nor.push(v[3], v[4], v[5]); };
  for (let i = 0; i < n - 1; i++) for (let k = 0; k < sides; k++) {
    const a = rings[i][k], b = rings[i][(k + 1) % sides], c = rings[i + 1][k], d = rings[i + 1][(k + 1) % sides];
    put(a); put(b); put(c); put(b); put(d); put(c);
  }
  if (caps) {
    for (const end of [0, 1]) {
      const i = end ? n - 1 : 0, sg = end ? 1 : -1, t = ends[end];
      const flat = (v) => [v[0], v[1], v[2], t[0] * sg, t[1] * sg, t[2] * sg];
      const centre = flat([pts[i][0], pts[i][1], pts[i][2]]);
      for (let k = 0; k < sides; k++) {
        const a = flat(rings[i][k]), b = flat(rings[i][(k + 1) % sides]);
        put(centre); if (end) { put(a); put(b); } else { put(b); put(a); }
      }
    }
  }
  return geoFrom(pos, nor);
}

/**
 * A leaf strip growing along +X from the origin: palm and fern fronds (textured with a feathered alpha mask)
 * and grass blades (tapered, untextured). `vee` folds it along the spine, `arch` and `droop` bend it.
 */
function frond(len, w, arch, droop, segs, o = {}) {
  const vee = o.vee ?? 0, taper = o.taper ?? 0, v0 = o.v0 ?? 0, v1 = o.v1 ?? 0.9, pos = [], uv = [], st = [];
  for (let i = 0; i <= segs; i++) {
    const s = i / segs;
    st.push({ x: len * (s - 0.12 * s * s), y: len * (arch * s - droop * s * s), hw: w * (1 - taper * s), v: lerp(v0, v1, s) });
  }
  const P = (a, side, u) => {
    pos.push(a.x, a.y - Math.abs(side) * vee * a.hw, side * a.hw);
    uv.push(o.opaque ? OPAQUE_U : u, o.opaque ? OPAQUE_V : a.v);
  };
  for (let i = 0; i < segs; i++) {
    const a = st[i], b = st[i + 1];
    if (vee) {
      P(a, 0, 0.5); P(b, 1, 1); P(b, 0, 0.5); P(a, 0, 0.5); P(a, 1, 1); P(b, 1, 1);
      P(a, 0, 0.5); P(b, 0, 0.5); P(b, -1, 0); P(a, 0, 0.5); P(b, -1, 0); P(a, -1, 0);
    } else {
      P(a, -1, 0); P(a, 1, 1); P(b, 1, 1); P(a, -1, 0); P(b, 1, 1); P(b, -1, 0);
    }
  }
  return smoothNormals(geoFrom(pos, null, uv));
}

/**
 * Merge parts into one non-indexed geometry with position, normal, colour and uv.
 * part = { geo, color: THREE.Color | (position, normal, out) => void, uv: keep the part's own uv, up: 0..1 bend normals upward }
 */
function mergeParts(parts) {
  let total = 0;
  const flat = parts.map((p) => {
    const g = p.geo.index ? p.geo.toNonIndexed() : p.geo;
    if (g !== p.geo) p.geo.dispose();
    if (!g.attributes.normal) g.computeVertexNormals();
    total += g.attributes.position.count;
    return g;
  });
  const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), col = new Float32Array(total * 3), uv = new Float32Array(total * 2);
  const P = new THREE.Vector3(), Nv = new THREE.Vector3(), out = new THREE.Color();
  let o = 0;
  flat.forEach((g, i) => {
    const part = parts[i], n = g.attributes.position.count, gp = g.attributes.position, gn = g.attributes.normal;
    const gu = part.uv ? g.attributes.uv : null;
    for (let k = 0; k < n; k++, o++) {
      P.fromBufferAttribute(gp, k); Nv.fromBufferAttribute(gn, k);
      if (part.up) Nv.lerp(UP, part.up).normalize();
      if (typeof part.color === 'function') part.color(P, Nv, out); else out.copy(part.color);
      pos[o * 3] = P.x; pos[o * 3 + 1] = P.y; pos[o * 3 + 2] = P.z;
      nor[o * 3] = Nv.x; nor[o * 3 + 1] = Nv.y; nor[o * 3 + 2] = Nv.z;
      col[o * 3] = out.r; col[o * 3 + 1] = out.g; col[o * 3 + 2] = out.b;
      uv[o * 2] = gu ? gu.getX(k) : OPAQUE_U; uv[o * 2 + 1] = gu ? gu.getY(k) : OPAQUE_V;
    }
    g.dispose();
  });
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(col, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return merged;
}

// ------------------------------------------------------------------------------------------------
// Procedural textures. They are plain DataTextures, so they need no canvas and no DOM: the same code
// runs in the browser and in Node.

/** Value noise that tiles on the unit square for any whole-number frequency. Roughly -1..1. */
function tileNoise(seed) {
  const h = (ix, iy, f) => {
    let n = (Math.imul(((ix % f) + f) % f, 374761393) + Math.imul(((iy % f) + f) % f, 668265263) + Math.imul(f, 40503) + seed) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  return (u, v, f) => {
    const x = u * f, y = v * f, ix = Math.floor(x), iy = Math.floor(y);
    let fx = x - ix, fy = y - iy;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
    return lerp(lerp(h(ix, iy, f), h(ix + 1, iy, f), fx), lerp(h(ix, iy + 1, f), h(ix + 1, iy + 1, f), fx), fy) * 2 - 1;
  };
}

/** RGBA8 texture filled by fill(u, v, out) with out = [r, g, b, a] in 0..1. */
function dataTexture(w, h, fill, repeat = true) {
  const data = new Uint8Array(w * h * 4), out = [1, 1, 1, 1];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    fill((x + 0.5) / w, (y + 0.5) / h, out);
    const i = (y * w + x) * 4;
    for (let k = 0; k < 4; k++) data[i + k] = Math.round(clamp(out[k], 0, 1) * 255);
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  if (repeat) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Fine ground grain: multiplies the terrain colour, mean close to 0.87. */
function makeGrainTexture() {
  const n = tileNoise(9173);
  return dataTexture(256, 256, (u, v, out) => {
    const speck = n(u, v, 128);
    let g = 0.87 + 0.07 * n(u, v, 6) + 0.06 * n(u, v, 23) + 0.05 * n(u, v, 61) + (speck > 0.62 ? 0.07 : speck < -0.66 ? -0.11 : 0);
    g = clamp(g, 0.55, 1);
    out[0] = g; out[1] = g; out[2] = g; out[3] = 1;
  });
}

/** Wood grain: streaks along u, for planks. */
function makeWoodTexture() {
  const n = tileNoise(4441);
  return dataTexture(128, 128, (u, v, out) => {
    const streak = n(u * 0.06, v, 40) * 0.6 + n(u * 0.1, v, 90) * 0.4, wave = n(u, v, 4);
    const knot = Math.max(0, 1 - Math.hypot((u - 0.31) * 3.2, (v - 0.42) * 14)) + Math.max(0, 1 - Math.hypot((u - 0.78) * 3.2, (v - 0.8) * 14));
    const g = v > 0.94 ? 1 : clamp(0.88 + 0.085 * streak * (0.6 + 0.4 * n(u, v, 3)) + 0.04 * wave - 0.22 * knot * knot, 0.5, 1);
    out[0] = g; out[1] = g; out[2] = g; out[3] = 1;
  });
}

/** Feathered frond mask: u across the leaf, v from stem to tip. The band above v = 0.94 is solid. */
function makeFrondTexture() {
  return dataTexture(64, 256, (u, v, out) => {
    const a = Math.abs(u - 0.5) * 2;
    let alpha = 1, tone = 1;
    if (v < 0.93) {
      const env = 0.08 + 0.92 * Math.pow(Math.sin(Math.PI * clamp(v / 0.93, 0, 1) * 0.94 + 0.1), 0.55);
      const comb = (((v * 30 - a * 1.5) % 1) + 1) % 1;
      alpha = a < 0.09 ? 1 : a > env ? 0 : comb < 0.64 ? 1 : 0;
      tone = a < 0.09 ? 1 : 0.78 + 0.22 * (comb < 0.64 ? 1 - comb : 0.5) - 0.1 * a;
    }
    out[0] = tone; out[1] = tone; out[2] = tone; out[3] = alpha;
  }, false);
}

/** Small ripples for the sea: a tangent-space normal map from tiling noise. */
function makeRippleTexture() {
  const n = tileNoise(2203), S = 128;
  const hgt = (u, v) => n(u, v, 5) * 0.5 + n(u, v, 11) * 0.3 + n(u, v, 23) * 0.2;
  return dataTexture(S, S, (u, v, out) => {
    const e = 1 / S, dx = (hgt(u + e, v) - hgt(u - e, v)) * 3.2, dy = (hgt(u, v + e) - hgt(u, v - e)) * 3.2;
    const l = Math.hypot(dx, dy, 1);
    out[0] = 0.5 - 0.5 * dx / l; out[1] = 0.5 - 0.5 * dy / l; out[2] = 0.5 + 0.5 / l; out[3] = 1;
  });
}

/** A soft round glow for the lanterns: white, fading to nothing at the rim. */
function makeGlowTexture() {
  return dataTexture(64, 64, (u, v, out) => {
    const d = clamp(1 - Math.hypot(u - 0.5, v - 0.5) * 2, 0, 1);
    out[0] = 1; out[1] = 1; out[2] = 1; out[3] = d * d * (0.35 + 0.65 * d);
  }, false);
}

/**
 * Four bands of tiling noise for the shaders, each centred on 0.5: r broad, g medium, b fine grain, a speckle.
 * The sky's clouds, the ground's detail and bumps, the foam and the leaf mottling all read it at different scales.
 */
function makeDetailTexture() {
  const n = tileNoise(7331);
  return dataTexture(256, 256, (u, v, out) => {
    out[0] = 0.5 + 0.5 * (n(u, v, 4) * 0.55 + n(u, v, 9) * 0.3 + n(u, v, 19) * 0.15);
    out[1] = 0.5 + 0.5 * (n(u, v, 16) * 0.5 + n(u, v, 33) * 0.3 + n(u, v, 67) * 0.2);
    out[2] = 0.5 + 0.5 * (n(u, v, 64) * 0.6 + n(u, v, 128) * 0.4);
    out[3] = 0.5 + 0.5 * (n(u + 0.37, v + 0.11, 97) * 0.55 + n(u, v, 128) * 0.45);
  });
}

/** The prop textures do not depend on the seed, so they are drawn once and reused by every run (dispose only frees the GPU copy). */
let sharedTextures = null;
function propTextures() {
  if (!sharedTextures) sharedTextures = { grainTex: makeGrainTexture(), woodTex: makeWoodTexture(), frondTex: makeFrondTexture(), rippleTex: makeRippleTexture(), glowTex: makeGlowTexture(), detailTex: makeDetailTexture() };
  return sharedTextures;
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


  // ---------------------------------------------------------------- dressing: plants and props that block nothing
  // Everything from here on draws from its own generator, so the gameplay layout above (and the random
  // numbers handed on to the other modules) is identical to the first version for a given seed.
  const vr = mulberry32((Math.floor(noiseOff[0] * 7919) ^ 0x51ed270b) >>> 0);
  const nearRoute = (x, z, gap) => {
    for (const route of patrolRoutes) {
      for (let i = 0; i < route.length; i++) {
        const a = route[i], b = route[(i + 1) % route.length];
        if (distPointSeg(x, z, a.x, a.z, b.x, b.z) < gap) return true;
      }
    }
    return false;
  };
  const nearLoot = (x, z, gap) => lootSpots.some((s) => Math.hypot(s.x - x, s.z - z) < gap);
  const GRID = 8, gridKey = (gx, gz) => gx * 4096 + gz, obGrid = new Map();     // obstacles bucketed so the thousands of placement tests stay cheap
  for (let k = 0; k < obN; k++) {
    const key = gridKey(Math.floor(obX[k] / GRID), Math.floor(obZ[k] / GRID));
    if (!obGrid.has(key)) obGrid.set(key, []);
    obGrid.get(key).push(k);
  }
  /** True when (x, z) is within pad of any obstacle. pad + the largest obstacle radius must stay under GRID. */
  const inObstacle = (x, z, pad) => {
    const gx = Math.floor(x / GRID), gz = Math.floor(z / GRID);
    for (let ix = gx - 1; ix <= gx + 1; ix++) for (let iz = gz - 1; iz <= gz + 1; iz++) {
      const cell = obGrid.get(gridKey(ix, iz));
      if (cell) for (const k of cell) if (Math.hypot(obX[k] - x, obZ[k] - z) < obR[k] + pad) return true;
    }
    return false;
  };
  const onRampPath = (x, z) => peakDist(x, z) < L.MESA_R + L.RAMP_LEN + 3 && rampAngle(x - L.PEAK_X, z - L.PEAK_Z) < 0.2;
  /** Soft ground that is not a path: off the causeway, the ramp centre lines, the patrol loops and the crates. */
  const offPath = (x, z) => !inCorridor(x, z, 3.8) && !onRampPath(x, z) && !nearRoute(x, z, 1.3) && !nearLoot(x, z, 1.6);
  const sprinkle = (count, place) => {
    for (let i = 0, made = 0; i < count * 40 && made < count; i++) {
      const r = (ISLE + 4) * Math.sqrt(vr()), a = vr() * TAU, x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (place(x, z, terrainAt(x, z)) !== false) made++;
    }
  };
  const patchAt = (x, z, scale, ox) => noise.fbm(x / scale + ox, z / scale - ox * 0.7);

  // Trees by habitat. The trunks are the obstacles placed above; only their species is chosen here.
  const palmsA = [], palmsB = [], snags = [], broadA = [], broadB = [], conifers = [];
  palms.forEach((p, i) => {
    const k = noise.hash(i, 3301), out = Math.atan2(p.z, p.x);
    if (k < 0.1) { snags.push({ ...p, s: p.s * 0.95, tint: 1 }); return; }
    // Coconut palms lean out over the beach, toward the sea.
    (k < 0.56 ? palmsA : palmsB).push({ ...p, ry: -out + (p.ry - Math.PI) * 0.28, s: p.s * (0.92 + 0.3 * noise.hash(i, 77)) });
  });
  pines.forEach((p, i) => {
    const k = noise.hash(i, 5701), k2 = noise.hash(i, 911), high = peakDist(p.x, p.z) < 46;
    const warm = 0.9 + 0.2 * noise.hash(i, 1433);
    if (high ? k < 0.78 : k < 0.1) conifers.push({ ...p, s: p.s * (0.95 + 0.35 * k2), col: [0.96, 1, 1.04] });
    else (k2 < 0.5 ? broadA : broadB).push({ ...p, s: p.s * (1 + 0.25 * k2), col: [warm, 1, 1.9 - warm * 0.95] });
  });
  const trees = [...broadA, ...broadB, ...conifers];
  const nearTree = (x, z, gap) => trees.some((t) => Math.hypot(t.x - x, t.z - z) < gap);

  // Boulders come in groups: each solid rock gets a few small stones beside it.
  const stones = [], grassA = [], grassTall = [], ferns = [], reeds = [], shrubs = [], logs = [], rubble = [];
  rocks.forEach((rk) => {
    const n = 1 + Math.floor(vr() * 2.4);
    for (let j = 0; j < n; j++) {
      const a = vr() * TAU, d = 0.82 * rk.sx + vr.range(0.25, 1.1), x = rk.x + Math.cos(a) * d, z = rk.z + Math.sin(a) * d, s = vr.range(0.2, 0.42);
      if (!offPath(x, z) || inObstacle(x, z, 0.1)) continue;
      stones.push({ x, y: terrainAt(x, z) + s * 0.25, z, ry: vr() * TAU, sx: s * vr.range(0.9, 1.3), sy: s * vr.range(0.6, 0.9), sz: s, tint: rk.tint * vr.range(0.9, 1.1) });
    }
  });
  sprinkle(46, (x, z, h) => {                                                   // pebbles on the beach and the scree
    const scree = peakDist(x, z) < L.MESA_R + L.CLIFF_LEN + 6 && peakDist(x, z) > L.MESA_R + 2;
    if (!(scree || (h > SEA0 - 0.3 && h < SEA0 + 2.2)) || slopeAt(x, z) > 1.1 || !offPath(x, z) || inObstacle(x, z, 0.2)) return false;
    const s = vr.range(0.14, 0.36);
    stones.push({ x, y: h + s * 0.2, z, ry: vr() * TAU, sx: s * vr.range(0.9, 1.4), sy: s * vr.range(0.55, 0.85), sz: s, tint: vr.range(0.8, 1.08) });
  });
  const meadow = (x, z, h) => h > SEA0 + RISE * 0.36 && slopeAt(x, z) < 0.7 && peakDist(x, z) > L.MESA_R + 1 && offPath(x, z);
  tufts.forEach((t) => { if (offPath(t.x, t.z)) grassA.push({ ...t, sx: t.sx * 1.15, sz: t.sz * 1.15 }); });
  sprinkle(430, (x, z, h) => {
    if (!meadow(x, z, h) || patchAt(x, z, 9, 60) < -0.25) return false;
    grassA.push({ x, y: h - 0.04, z, ry: vr() * TAU, sx: vr.range(0.9, 1.6), sy: vr.range(0.7, 1.5), sz: vr.range(0.9, 1.6), tint: vr.range(0.82, 1.14) });
  });
  sprinkle(210, (x, z, h) => {                                                  // tall grass in drifts; pale dune grass on the upper beach
    const dune = h > SEA0 + 1.6 && h < SEA0 + RISE * 0.42;
    if (!(dune || meadow(x, z, h)) || slopeAt(x, z) > 0.6 || !offPath(x, z) || inObstacle(x, z, 0.1)) return false;
    if (patchAt(x, z, 13, 120) < (dune ? 0.12 : 0.05)) return false;
    const t = vr.range(0.85, 1.12);
    grassTall.push({ x, y: h - 0.05, z, ry: vr() * TAU, sx: vr.range(0.8, 1.3), sy: vr.range(0.75, 1.35), sz: vr.range(0.8, 1.3), col: dune ? [1.5 * t, 1.25 * t, 0.8 * t] : [t, t, t] });
  });
  sprinkle(190, (x, z, h) => {                                                  // ferns in the shade of the trees and in damp hollows
    if (!meadow(x, z, h) || inObstacle(x, z, 0.15)) return false;
    if (!nearTree(x, z, 5.5) && patchAt(x, z, 11, 200) < 0.28) return false;
    const s = vr.range(0.75, 1.35);
    ferns.push({ x, y: h - 0.03, z, ry: vr() * TAU, sx: s, sy: s * vr.range(0.8, 1.1), sz: s, tint: vr.range(0.82, 1.12) });
  });
  sprinkle(120, (x, z, h) => {                                                  // reeds at the waterline
    if (h < SEA0 + 0.1 || h > SEA0 + 1.5 || slopeAt(x, z) > 0.4 || inCorridor(x, z, 11) || !offPath(x, z) || inObstacle(x, z, 0.1)) return false;
    if (patchAt(x, z, 10, 310) < 0.08) return false;
    const s = vr.range(0.8, 1.3);
    reeds.push({ x, y: h - 0.05, z, ry: vr() * TAU, sx: s, sy: s * vr.range(0.85, 1.25), sz: s, tint: vr.range(0.85, 1.1) });
  });
  sprinkle(70, (x, z, h) => {                                                   // flowering shrubs in the meadows
    if (!meadow(x, z, h) || inObstacle(x, z, 0.5) || nearRoute(x, z, 1.9) || patchAt(x, z, 17, 420) < 0.02) return false;
    const s = vr.range(0.6, 1.05);
    shrubs.push({ x, y: h + 0.12 * s, z, ry: vr() * TAU, sx: s, sy: s * vr.range(0.75, 0.95), sz: s, tint: vr.range(0.85, 1.1) });
  });
  const bushItems = bushes.filter((b) => offPath(b.x, b.z) && !nearRoute(b.x, b.z, 1.8));
  sprinkle(9, (x, z, h) => {                                                    // fallen logs under the trees
    if (!meadow(x, z, h) || slopeAt(x, z) > 0.3 || inObstacle(x, z, 1.7) || nearRoute(x, z, 2.6) || nearLoot(x, z, 3) || inCorridor(x, z, 6)) return false;
    logs.push({ x, y: h + 0.14, z, ry: vr() * TAU, rz: vr.range(-0.05, 0.05), sx: vr.range(0.8, 1.25), sy: 1, sz: 1, tint: vr.range(0.85, 1.05) });
  });
  sprinkle(9, (x, z, h) => {                                                    // bleached driftwood on the sand
    if (h < SEA0 + 0.35 || h > SEA0 + 1.9 || slopeAt(x, z) > 0.3 || inObstacle(x, z, 1.7) || nearRoute(x, z, 2.6) || nearLoot(x, z, 3) || inCorridor(x, z, 12)) return false;
    const t = vr.range(1.5, 1.9);
    logs.push({ x, y: h + 0.1, z, ry: vr() * TAU, rz: vr.range(-0.12, 0.12), rx: vr.range(-0.1, 0.1), sx: vr.range(0.6, 1), sy: 0.8, sz: 0.8, col: [t, t * 0.96, t * 0.9] });
  });
  // Fallen blocks round the ruins.
  for (let i = 0; i < 150 && rubble.length < 26; i++) {
    const w = i % 3 === 2 && walls.length ? walls[Math.floor(vr() * walls.length)] : null;
    const a = vr() * TAU, d = w ? vr.range(1.2, 2.6) : vr.range(3, 13.2);
    const x = (w ? w.x : L.PEAK_X) + Math.cos(a) * d, z = (w ? w.z : L.PEAK_Z) + Math.sin(a) * d, s = vr.range(0.28, 0.5);
    if (inObstacle(x, z, s + 0.25) || nearRoute(x, z, s + 1) || nearLoot(x, z, s + 1.5) || onRampZone(x, z) && peakDist(x, z) > L.MESA_R - 1 || slopeAt(x, z) > 0.5) continue;
    rubble.push({ x, y: terrainAt(x, z) + s * 0.18, z, rx: vr.range(-0.35, 0.35), ry: vr() * TAU, rz: vr.range(-0.35, 0.35), sx: s * vr.range(1, 1.7), sy: s, sz: s * vr.range(0.8, 1.2), tint: vr.range(0.8, 1) });
  }

  // ---------------------------------------------------------------- habitats for the animals
  const habitats = { shore: [], meadow: [], perches: [] };
  const apart = (list, x, z, gap) => list.every((p) => Math.hypot(p.x - x, p.z - z) >= gap);
  const round2 = (v) => Math.round(v * 100) / 100;
  const shoreOk = (x, z) => { const h = terrainAt(x, z); return h > SEA0 + 0.55 && h < SEA0 + 2.3 && slopeAt(x, z) < 0.4 && !inCorridor(x, z, 14) && !inObstacle(x, z, 1.5); };
  for (let k = 0; k < 14; k++) {                                                // one point per sector of the beach ring
    const a = (k + 0.5) * (TAU / 14) + vr.range(-0.1, 0.1), c = Math.cos(a), s = Math.sin(a);
    for (let r = ISLE + 6; r > 50; r -= 0.5) {
      if (shoreOk(c * r, s * r) && apart(habitats.shore, c * r, s * r, 10)) { habitats.shore.push({ x: round2(c * r), z: round2(s * r) }); break; }
    }
  }
  for (let i = 0; i < 4000 && habitats.shore.length < 10; i++) {
    const a = vr() * TAU, r = vr.range(60, ISLE + 4), x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (shoreOk(x, z) && apart(habitats.shore, x, z, 6)) habitats.shore.push({ x: round2(x), z: round2(z) });
  }
  const meadowOk = (x, z) => terrainAt(x, z) > SEA1 + 1.2 && slopeAt(x, z) < 0.3 && peakDist(x, z) > L.MESA_R + L.CLIFF_LEN + 4 &&
    !onRampZone(x, z) && !inCorridor(x, z, 9) && !inObstacle(x, z, 2.5) && !nearLoot(x, z, 3);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < 4000 && habitats.meadow.length < 12; i++) {
      const a = vr() * TAU, r = vr.range(L.MESA_R + L.CLIFF_LEN + 5, 62), x = L.PEAK_X + Math.cos(a) * r, z = L.PEAK_Z + Math.sin(a) * r;
      if (meadowOk(x, z) && apart(habitats.meadow, x, z, pass ? 4 : 11)) habitats.meadow.push({ x: round2(x), z: round2(z) });
    }
  }

  // ---------------------------------------------------------------- scene objects
  const added = [], geometries = [], materials = [], textures = [];
  const keepG = (g) => { geometries.push(g); return g; };
  const keepM = (m) => { materials.push(m); return m; };
  const keepT = (t) => { textures.push(t); return t; };
  const add = (o) => { scene.add(o); added.push(o); return o; };
  const dummy = new THREE.Object3D();
  const tintColor = new THREE.Color();
  const fillInstances = (mesh, items) => {
    mesh.count = items.length;
    items.forEach((it, i) => {
      dummy.position.set(it.x, it.y, it.z);
      dummy.rotation.set(it.rx ?? 0, it.ry ?? 0, it.rz ?? 0, 'YXZ');
      dummy.scale.set(it.sx ?? it.s ?? 1, it.sy ?? it.s ?? 1, it.sz ?? it.s ?? 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      const t = it.tint ?? 1;
      if (it.col) tintColor.setRGB(it.col[0] * t, it.col[1] * t, it.col[2] * t); else tintColor.setScalar(t);
      mesh.setColorAt(i, tintColor);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  };
  /**
   * One instanced draw per kind of prop, never frustum culled (each kind spans the island). Two cheap cullers work on
   * the instance order instead: shadow casters are sorted so those near the shadow box come first and only those are
   * drawn into the shadow map; small scenery is sorted by distance from the eye and only the near part is drawn.
   */
  const casters = [], scenery = [];
  /** Each instance's place, matrix and colour, kept so the order can be changed by copying 19 numbers an instance. */
  const sortable = (mesh, items) => ({
    mesh, near: items.length,
    items: items.map((it, i) => ({ x: it.x, z: it.z, m: mesh.instanceMatrix.array.slice(i * 16, i * 16 + 16), c: mesh.instanceColor.array.slice(i * 3, i * 3 + 3) }))
  });
  const instanced = (geo, mat, items, shadows, far = false) => {
    const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, items.length));
    fillInstances(mesh, items);
    mesh.castShadow = shadows; mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    if (shadows && items.length > 6) {
      const entry = sortable(mesh, items);
      casters.push(entry);
      mesh.onBeforeShadow = () => { mesh.count = entry.near; };
      mesh.onAfterShadow = () => { mesh.count = entry.items.length; };
    } else if (far && items.length > 12) scenery.push(sortable(mesh, items));
    return add(mesh);
  };
  /** Put the instances within `radius` of (cx, cz) first; returns how many there are. */
  const nearFirst = (entry, cx, cz, radius) => {
    const r2 = radius * radius, list = entry.items, n = list.length, M = entry.mesh.instanceMatrix.array, C = entry.mesh.instanceColor.array;
    let a = 0, b = n - 1;
    while (a <= b) {                                                             // partition in place: near ones to the front
      const it = list[a];
      if ((it.x - cx) * (it.x - cx) + (it.z - cz) * (it.z - cz) <= r2) a++;
      else { list[a] = list[b]; list[b] = it; b--; }
    }
    for (let i = 0; i < n; i++) { M.set(list[i].m, i * 16); C.set(list[i].c, i * 3); }
    entry.mesh.instanceMatrix.needsUpdate = true;
    entry.mesh.instanceColor.needsUpdate = true;
    return a;
  };

  const uniforms = {
    uSea: { value: SEA0 }, uTime: { value: 0 }, uAmp: { value: 0.16 }, uFoam: { value: col(PALETTE.foam) }, uDeep: { value: col(PALETTE.seaDeep) },
    uShallow: { value: mix(PALETTE.sea, PALETTE.sand, 0.3) }, uHeightMap: { value: null }, uRing: { value: new THREE.Vector2(14.5, 18.5) }, uFarRing: { value: new THREE.Vector2(1e5, 1e6) }, uLod: { value: 1 }
  };
  const { grainTex, woodTex, frondTex, rippleTex, glowTex, detailTex } = propTextures();
  [grainTex, woodTex, frondTex, rippleTex, glowTex, detailTex].forEach(keepT);
  // The swell, shared by the sea (which moves with it) and the ground (which is wetted by it), so they agree on the waterline.
  const WAVE_GLSL = `
    float tbWave(vec2 p) {
      return sin(p.x * 0.047 + uTime * 0.9) * 0.6 + sin(p.y * 0.061 - uTime * 1.15 + p.x * 0.021) * 0.4 + sin(p.x * 0.171 - p.y * 0.132 + uTime * 1.7) * 0.2;
    }`;

  /**
   * Foliage: the vertex shader bends each instance in the wind, more the higher up; leaves keep their own normals on
   * both faces, are mottled by the detail noise so a canopy is not one flat tone, and let the low sun glow through
   * when it is behind them. `ring` shrinks instances to nothing toward a radius round the eye: 'near' for the short
   * grass, 'far' for small scenery that is not worth drawing across the whole island.
   */
  const foliage = (swayAmount, opts = {}) => {
    const { ring = false, glow = 0.5, plain = false, ...rest } = opts;
    const mat = keepM(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, ...rest }));
    const uSway = { value: swayAmount }, uGlow = { value: glow };
    mat.onBeforeCompile = (shader) => {
      for (const k of ['uTime', 'uDetail', 'uSunLight', 'uSunCol', 'uEye', 'uRing', 'uFarRing', 'uLod']) shader.uniforms[k] = uniforms[k];
      shader.uniforms.uSway = uSway; shader.uniforms.uGlow = uGlow;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uSway;\nuniform vec3 uEye;\nuniform vec2 uRing;\nuniform vec2 uFarRing;\nvarying vec3 vLeafPos;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
        vLeafPos = transformed;
        float swH = max(transformed.y, 0.0);
        float swP = 0.0;
        #ifdef USE_INSTANCING
          swP = instanceMatrix[3][0] * 0.37 + instanceMatrix[3][2] * 0.23;
          ${ring ? `transformed *= 1.0 - smoothstep(${ring === 'near' ? 'uRing.x, uRing.y' : 'uFarRing.x, uFarRing.y'}, distance(vec2(instanceMatrix[3][0], instanceMatrix[3][2]), uEye.xz));` : ''}
        #endif
        float swA = uSway * swH * swH;
        transformed.x += (sin(uTime * 1.13 + swP) + 0.4 * sin(uTime * 2.7 + swP * 1.7 + transformed.y)) * swA;
        transformed.z += (cos(uTime * 0.87 + swP * 1.3) + 0.4 * sin(uTime * 2.3 + swP + transformed.x)) * swA;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uDetail;\nuniform vec3 uSunLight;\nuniform vec3 uSunCol;\nuniform float uGlow;\nuniform float uLod;\nvarying vec3 vLeafPos;')
        .replace('#include <color_fragment>', plain ? '#include <color_fragment>' : `#include <color_fragment>
        float lfLeaf = 0.0;
        if (uLod > 0.5) {
          float lfA = texture2D(uDetail, vLeafPos.xy * 0.23 + vLeafPos.z * 0.31).g;
          float lfB = texture2D(uDetail, vLeafPos.zy * 0.9 + vLeafPos.x * 0.57).b;
          lfLeaf = smoothstep(0.0, 0.06, vColor.g - vColor.r);                           // green parts only: not bark, not blossom
          diffuseColor.rgb *= mix(0.9 + 0.2 * lfB, (0.72 + 0.56 * lfA) * (0.86 + 0.28 * lfB), lfLeaf);
        }`)
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n#ifdef DOUBLE_SIDED\n\tnormal *= faceDirection;\n#endif')
        .replace('#include <opaque_fragment>', plain ? '#include <opaque_fragment>' : `if (lfLeaf > 0.0) {
          float lfBack = pow(saturate(dot(normalize(vViewPosition), -normalize(mat3(viewMatrix) * uSunLight))), 3.0);
          outgoingLight += diffuseColor.rgb * uSunCol * (lfBack * uGlow * lfLeaf);
        }
        #include <opaque_fragment>`);
    };
    return mat;
  };
  const solidMat = keepM(new THREE.MeshLambertMaterial({ vertexColors: true }));      // rocks, ruins, bushes, posts: tinted per instance
  const treeMat = foliage(0.0022), palmMat = foliage(0.0026, { map: frondTex, alphaTest: 0.4 });
  const grassMat = foliage(0.06, { ring: 'far' }), fernMat = foliage(0.1, { ring: 'far', map: frondTex, alphaTest: 0.4 });
  const smallMat = foliage(0, { ring: 'far', glow: 0.25, side: THREE.FrontSide });   // bushes, shrubs, stones, rubble

  // ---------------------------------------------------------------- sky, sun, clouds, stars, fog, lights
  const azimuth = new THREE.Vector3(-0.86, 0, -0.51).normalize();
  const sunDir = azimuth.clone().multiplyScalar(Math.cos(0.19)).setY(Math.sin(0.19));
  const prevFog = scene.fog, prevBackground = scene.background;
  const fogDay = col(PALETTE.fog), WHITE = col(0xffffff);
  const duskTint = new THREE.Color(0.4, 0.5, 0.86), tint = new THREE.Color(1, 1, 1);   // blue hour: what the whole sky is multiplied by at the end
  scene.fog = new THREE.Fog(fogDay.clone(), 80, 360);
  scene.background = fogDay.clone();

  // The sky is drawn per pixel, so the gradient has no vertex banding: a warm horizon toward the sun and a cool
  // one away from it, a rose belt, a dark zenith, a haze band that is exactly the fog colour, drifting streaks of
  // cloud lit from the sun's side, and the sun itself: a disc far brighter than white, with a halo.
  const skyTop = col(PALETTE.skyTop), skyWarm = col(PALETTE.skyHorizon), skyCool = mix(PALETTE.skyHorizon, PALETTE.skyTop, 0.55);
  const skyRose = mix(PALETTE.skyHorizon, PALETTE.boat, 0.35).lerp(skyTop, 0.25);
  const sunCore = mix(PALETTE.sun, 0xffffff, 0.55), sunEdge = col(PALETTE.sun), sunHaze = mix(PALETTE.sun, PALETTE.skyHorizon, 0.6);
  Object.assign(uniforms, {
    uSkyTop: { value: skyTop }, uSkyWarm: { value: skyWarm }, uSkyCool: { value: skyCool }, uSkyRose: { value: skyRose }, uSkyFog: { value: fogDay },
    uSunCol: { value: sunEdge }, uSunCore: { value: sunCore }, uSunHaze: { value: sunHaze }, uSunDir: { value: sunDir.clone() }, uSunFade: { value: 1 },
    uAzimuth: { value: new THREE.Vector2(azimuth.x, azimuth.z) }, uTint: { value: tint },
    uCloudLit: { value: mix(PALETTE.sun, PALETTE.skyHorizon, 0.45) }, uCloudShade: { value: mix(PALETTE.skyTop, PALETTE.fog, 0.55) },
    uDetail: { value: detailTex }, uSunLight: { value: new THREE.Vector3(0, 1, 0) }, uEye: { value: new THREE.Vector3() }
  });
  // The same gradient, shared with the sea so the water reflects the sky that is really there.
  const SKY_GLSL = `
    uniform vec3 uSkyTop; uniform vec3 uSkyWarm; uniform vec3 uSkyCool; uniform vec3 uSkyRose; uniform vec3 uSkyFog;
    uniform vec3 uSunCol; uniform vec3 uSunDir; uniform vec2 uAzimuth; uniform vec3 uTint;
    vec3 tbSky(vec3 dir) {
      float el = max(dir.y, 0.0);
      float toSun = dot(normalize(dir.xz + vec2(1e-5)), uAzimuth) * 0.5 + 0.5;
      vec3 c = mix(uSkyCool, uSkyWarm, smoothstep(0.1, 0.95, toSun));
      c = mix(c, uSkyRose, smoothstep(0.03, 0.26, el) * (1.0 - smoothstep(0.2, 0.5, el)) * 0.7);
      c = mix(c, uSkyTop, pow(smoothstep(0.08, 0.72, el), 0.8));
      float d = max(dot(dir, uSunDir), 0.0);
      float d4 = d * d * d * d;
      c = mix(c, uSunCol, min(1.0, pow(d4, 6.0) * 0.7 + d4 * 0.3 * (1.0 - smoothstep(0.1, 0.7, el))));
      return c;
    }`;
  const skyGeo = keepG(new THREE.SphereGeometry(380, 32, 16));
  const skyMat = keepM(new THREE.ShaderMaterial({
    uniforms: Object.fromEntries(['uSkyTop', 'uSkyWarm', 'uSkyCool', 'uSkyRose', 'uSkyFog', 'uSunCol', 'uSunCore', 'uSunHaze', 'uSunDir', 'uSunFade', 'uAzimuth', 'uTint', 'uCloudLit', 'uCloudShade', 'uDetail', 'uTime'].map((k) => [k, uniforms[k]])),
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      ${SKY_GLSL}
      uniform vec3 uSunCore; uniform vec3 uSunHaze; uniform float uSunFade;
      uniform vec3 uCloudLit; uniform vec3 uCloudShade;
      uniform sampler2D uDetail; uniform float uTime;
      varying vec3 vDir;
      void main() {
        vec3 dir = normalize(vDir);
        vec3 c = tbSky(dir);
        float d = clamp(dot(dir, uSunDir), -1.0, 1.0);

        // Clouds: long streaks on a flat ceiling, thinning toward the zenith and gone at the horizon.
        float lift = max(dir.y, 0.0);
        vec2 cuv = dir.xz / (lift + 0.14);
        cuv = vec2(cuv.x * 0.8 + cuv.y * 0.6, cuv.y * 0.8 - cuv.x * 0.6);          // streaks lie across the wind
        float n1 = texture2D(uDetail, cuv * vec2(0.024, 0.046) + uTime * vec2(0.0009, 0.0003)).r;
        float n2 = texture2D(uDetail, cuv * vec2(0.061, 0.118) - uTime * vec2(0.0005, 0.0011)).g;
        float n3 = texture2D(uDetail, cuv * vec2(0.21, 0.37) + uTime * vec2(0.0016, 0.0007)).g;
        float dens = n1 * 0.62 + n2 * 0.28 + n3 * 0.1;
        float cover = smoothstep(0.54, 0.72, dens) * smoothstep(0.015, 0.13, dir.y) * (1.0 - 0.85 * smoothstep(0.3, 0.8, dir.y));
        float toSun = dot(normalize(dir.xz + vec2(1e-5)), uAzimuth) * 0.5 + 0.5;
        vec3 cloud = mix(uCloudShade, uCloudLit, 0.2 + 0.8 * smoothstep(0.2, 0.95, toSun));
        cloud = mix(cloud, uCloudShade, smoothstep(0.66, 0.84, dens) * 0.35);                 // thick middles are darker
        cloud = mix(c, cloud, 0.75);                                                          // thin enough to take the sky's colour
        cloud += uSunCol * pow(max(d, 0.0), 10.0) * (1.0 - smoothstep(0.55, 0.75, dens)) * 0.9;   // thin edges near the sun glow
        c = mix(c, cloud, cover * 0.8);

        c = mix(c, uSkyFog, 1.0 - smoothstep(-0.01, 0.09, dir.y));               // the horizon band is exactly the fog colour
        c *= uTint;

        // The sun: a soft-edged disc with limb darkening, a tight glow and a wide haze. Brighter than white on purpose.
        float ang = sqrt(max(0.0, 2.0 - 2.0 * d));                                 // the angle from the sun, near enough
        float disc = 1.0 - smoothstep(0.0215, 0.0265, ang);
        float limb = 0.72 + 0.28 * sqrt(max(0.0, 1.0 - (ang * ang) / (0.0265 * 0.0265)));
        float sink = uSunFade * (0.3 + 0.7 * smoothstep(-0.02, 0.07, dir.y));
        c += uSunCore * disc * limb * 3.2 * sink;
        c += uSunCol * exp(-ang * 26.0) * 0.55 * sink + uSunHaze * exp(-ang * 6.5) * 0.2 * sink;

        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        gl_FragColor.rgb += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;   // no banding
      }`,
    side: THREE.BackSide, fog: false, depthWrite: false
  }));
  const sky = add(new THREE.Mesh(skyGeo, skyMat));
  sky.renderOrder = 10; sky.frustumCulled = false;    // after every solid thing, depth-tested: only the sky that shows is shaded
  const placeSun = (drop) => uniforms.uSunDir.value.set(sunDir.x, sunDir.y * (1 - drop), sunDir.z).normalize();
  placeSun(0);

  const starGeo = keepG(new THREE.BufferGeometry());
  {
    const sr = mulberry32(4711), pos = [], c = [];
    for (let i = 0; i < 520; i++) {
      const y = sr.range(0.1, 1), a = sr() * TAU, h = Math.sqrt(1 - y * y), b = sr.range(0.45, 1), warm = sr();
      pos.push(Math.cos(a) * h * 370, y * 370, Math.sin(a) * h * 370);
      c.push(b * (warm > 0.8 ? 1 : 0.86), b * 0.92, b * (warm > 0.8 ? 0.8 : 1));
    }
    starGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(c), 3));
  }
  const starMat = keepM(new THREE.PointsMaterial({ size: 1.7, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0, fog: false, depthWrite: false }));
  const stars = add(new THREE.Points(starGeo, starMat));
  stars.renderOrder = -9.5; stars.frustumCulled = false; stars.visible = false;

  // Light levels. three r170 divides diffuse light by pi, so these are about three times the old "1 = full" numbers.
  // Ground in sun gets sun + sky + fill; a face turned away still gets sky + fill, a little over half of that.
  const LIGHT = { SUN: [2.3, 0.9], SKY: [1.5, 1.45], FILL: [0.55, 0.8], ELEVATION: [0.5, 0.38] };
  const hemiDay = mix(PALETTE.skyHorizon, 0xffffff, 0.5), hemiNight = new THREE.Color(0.52, 0.63, 0.95);
  const groundDay = mix(PALETTE.sand, PALETTE.grassDark, 0.5).multiplyScalar(0.62), groundNight = mix(PALETTE.seaDeep, PALETTE.grassDark, 0.5).multiplyScalar(0.8);
  const hemi = add(new THREE.HemisphereLight(hemiDay.clone(), groundDay.clone(), LIGHT.SKY[0]));
  const sunDay = col(PALETTE.sun), sunNight = mix(PALETTE.sun, PALETTE.boat, 0.55);
  const light = add(new THREE.DirectionalLight(sunDay.clone(), LIGHT.SUN[0]));
  add(light.target);
  light.castShadow = true;
  light.shadow.mapSize.set(2048, 2048);
  // The shadow map covers the whole island (and the pontoon) when the view is from far off or there is no camera,
  // and a box of SHADOW.NEAR metres ahead of the eye when the camera is on the ground: twice the detail where it
  // is looked at. The box moves in whole texels, so shadows do not shimmer as it follows.
  const SHADOW = { FAR: ISLE + 18, NEAR: 52, AHEAD: 36, DISTANCE: 230, HIGH_EYE: 14, CAST: 20, RESORT: 6, SCENERY: [86, 100] };
  const eye = { seen: false, pos: new THREE.Vector3(spawn.x, SEA0 + 3, spawn.z), dir: new THREE.Vector3(0, 0, -1) };
  const lightDir = new THREE.Vector3(), lightRight = new THREE.Vector3(), lightUp = new THREE.Vector3(), focus = new THREE.Vector3();
  let shadowHalf = 0, localView = null;
  const sortedAt = { x: Infinity, z: Infinity, ex: Infinity, ez: Infinity };
  const terrainShadow = { rows: null, start: 0, count: Infinity };
  const aimSun = (elevation) => {
    lightDir.copy(azimuth).multiplyScalar(Math.cos(elevation)).setY(Math.sin(elevation));
    uniforms.uSunLight.value.copy(lightDir);
    const local = eye.seen && eye.pos.y - Math.max(terrainAt(eye.pos.x, eye.pos.z), sea) < SHADOW.HIGH_EYE;
    const half = local ? SHADOW.NEAR : SHADOW.FAR;
    if (half !== shadowHalf) {
      shadowHalf = half;
      Object.assign(light.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 40, far: 420 });
      light.shadow.camera.updateProjectionMatrix();
      light.shadow.bias = local ? -0.0004 : -0.0006;
      light.shadow.normalBias = local ? 0.16 : 0.34;
    }
    if (local) {
      const flat = Math.hypot(eye.dir.x, eye.dir.z) || 1;
      focus.set(eye.pos.x + (eye.dir.x / flat) * SHADOW.AHEAD, 0, eye.pos.z + (eye.dir.z / flat) * SHADOW.AHEAD);
      const out = Math.hypot(focus.x, focus.z), most = ISLE - SHADOW.NEAR * 0.45;
      if (out > most) focus.multiplyScalar(most / out);                         // keep the box over land, not open sea
      focus.y = clamp(terrainAt(focus.x, focus.z), SEA0, SEA1 + 6);
      lightRight.crossVectors(UP, lightDir).normalize();
      lightUp.crossVectors(lightDir, lightRight);
      const texel = (half * 2) / light.shadow.mapSize.x, a = focus.dot(lightRight), b = focus.dot(lightUp);
      focus.addScaledVector(lightRight, Math.round(a / texel) * texel - a).addScaledVector(lightUp, Math.round(b / texel) * texel - b);
    } else focus.set(0, 0, 0);
    // Which instances the shadow map and the view need. Re-sorted only when the box or the eye has moved a few metres.
    const changed = local !== localView;
    localView = local;
    if (changed || (local && Math.hypot(focus.x - sortedAt.x, focus.z - sortedAt.z) > SHADOW.RESORT)) {
      sortedAt.x = focus.x; sortedAt.z = focus.z;
      const radius = half * 1.2 + SHADOW.CAST + SHADOW.RESORT;
      for (const c of casters) c.near = local ? nearFirst(c, focus.x, focus.z, radius) : c.items.length;
      if (terrainShadow.rows) {
        const span = half * 1.42 + SHADOW.CAST * 2 + SHADOW.RESORT, rows = terrainShadow.rows;
        const r0 = local ? clamp(Math.floor((focus.z - span + HALF) / CELL), 0, N - 1) : 0, r1 = local ? clamp(Math.ceil((focus.z + span + HALF) / CELL), 0, N - 1) : N - 1;
        terrainShadow.start = rows[r0]; terrainShadow.count = rows[r1] - rows[r0];
      }
    }
    if (changed || (local && Math.hypot(eye.pos.x - sortedAt.ex, eye.pos.z - sortedAt.ez) > SHADOW.RESORT)) {
      sortedAt.ex = eye.pos.x; sortedAt.ez = eye.pos.z;
      for (const c of scenery) c.mesh.count = local ? nearFirst(c, eye.pos.x, eye.pos.z, SHADOW.SCENERY[1] + SHADOW.RESORT) : c.items.length;
      uniforms.uFarRing.value.set(local ? SHADOW.SCENERY[0] : 1e5, local ? SHADOW.SCENERY[1] : 1e6);
    }
    light.target.position.copy(focus);
    light.position.copy(focus).addScaledVector(lightDir, SHADOW.DISTANCE);
  };
  light.shadow.radius = 2.2;                         // used by PCFShadowMap; PCFSoftShadowMap has its own fixed filter
  // Fill from the side away from the sun: cool sky bounce, so shaded faces keep their form. No shadows.
  const fillDay = mix(PALETTE.skyTop, 0xffffff, 0.55), fillNight = new THREE.Color(0.5, 0.62, 1);
  const fill = add(new THREE.DirectionalLight(fillDay.clone(), LIGHT.FILL[0]));
  fill.position.copy(azimuth).multiplyScalar(-Math.cos(0.7)).setY(Math.sin(0.7)).multiplyScalar(200);
  aimSun(LIGHT.ELEVATION[0]);

  // ---------------------------------------------------------------- terrain
  // One vertex per height sample and the same triangle split heightAt() uses, so what you see is what you stand on.
  // Normals are smoothed across the grid; colour is blended per vertex from height, slope, hollows and noise.
  {
    const pos = new Float32Array(N * N * 3), nor = new Float32Array(N * N * 3), cl = new Float32Array(N * N * 3), uv = new Float32Array(N * N * 2);
    const clGrass = new Float32Array(N * N * 3), clRock = new Float32Array(N * N * 3), blend = new Float32Array(N * N * 2);
    const sand = col(PALETTE.sand), wetSand = mix(PALETTE.sand, PALETTE.trunk, 0.4), wrack = mix(PALETTE.trunk, PALETTE.grassDark, 0.45), paleSand = mix(PALETTE.sand, PALETTE.foam, 0.35);
    const grass = col(PALETTE.grass), grassDark = col(PALETTE.grassDark), dry = mix(PALETTE.leafWarm, PALETTE.sand, 0.35), moss = mix(PALETTE.grassDark, PALETTE.leaf, 0.5).multiplyScalar(0.8);
    const dirt = mix(PALETTE.trunk, PALETTE.sand, 0.42), rock = col(PALETTE.rock), cliff = col(PALETTE.cliff), warmRock = mix(PALETTE.rock, PALETTE.ruin, 0.55);
    const scree = mix(PALETTE.rock, PALETTE.sand, 0.4), paving = mix(PALETTE.rock, PALETTE.ruin, 0.6), deep = col(PALETTE.seaDeep);
    const out = new THREE.Color(), g = new THREE.Color(), rk = new THREE.Color();
    const sandTop = SEA0 + RISE * 0.41;
    const at = (ix, iz) => H[clamp(iz, 0, N - 1) * N + clamp(ix, 0, N - 1)];
    for (let iz = 0; iz < N; iz++) for (let ix = 0; ix < N; ix++) {
      const i = iz * N + ix, x = -HALF + ix * CELL, z = -HALF + iz * CELL, h = H[i];
      const gx = (at(ix + 1, iz) - at(ix - 1, iz)) / (2 * CELL), gz = (at(ix, iz + 1) - at(ix, iz - 1)) / (2 * CELL);
      const nl = Math.hypot(gx, 1, gz), slope = Math.hypot(gx, gz);
      const hollow = clamp((at(ix + 1, iz) + at(ix - 1, iz) + at(ix, iz + 1) + at(ix, iz - 1) - 4 * h) * 0.9, -1, 1);
      pos[i * 3] = x; pos[i * 3 + 1] = h; pos[i * 3 + 2] = z;
      nor[i * 3] = -gx / nl; nor[i * 3 + 1] = 1 / nl; nor[i * 3 + 2] = -gz / nl;
      uv[i * 2] = x / 6.5; uv[i * 2 + 1] = z / 6.5;

      const patch = noise.fbm(x / 14 + 40, z / 14 - 70), fine = noise.fbm(x / 5.3 - 11, z / 5.3 + 23), broad = noise.fbm(x / 46 + 9, z / 46 + 77);
      const pd = peakDist(x, z);
      // Three layers per vertex (bare ground, grass, rock) and how much of the last two: the fragment shader
      // blends them with noise, so the borders are ragged at the scale of a footstep, not of a 2 m grid cell.
      let wGrass = 0, wRock = 0;
      if (h < SEA0 - 0.2) {
        out.copy(sand).lerp(deep, clamp((SEA0 - h) / 9, 0, 1) * 0.55);
        g.copy(out); rk.copy(out);
      } else {
        // Sand: darker and damp by the water, a line of wrack where the last tide stopped, pale and dry higher up.
        out.copy(wetSand).lerp(sand, smoothstep(SEA0 + 0.1, SEA0 + 1.3, h)).lerp(paleSand, smoothstep(SEA0 + 1.6, SEA0 + 3.4, h) * 0.5);
        const line = SEA0 + 1.05 + patch * 0.35;
        out.lerp(wrack, (1 - smoothstep(0.08, 0.34, Math.abs(h - line))) * 0.5);
        out.multiplyScalar(1 + 0.06 * fine);
        // Grass: tone drifts between lush, dark and dry; it thins to dirt on slopes and gathers moss in hollows.
        const edge = sandTop + patch * 0.9;
        g.copy(grass).lerp(grassDark, clamp(smoothstep(SEA1 - 5, SEA1 + 4, h) * 0.55 + patch * 0.5 + 0.08, 0, 1));
        g.lerp(dry, clamp(broad * 1.1 + fine * 0.45 + 0.05, 0, 1) * 0.6);
        g.lerp(moss, clamp(hollow * 1.6 + fine * 0.2, 0, 1) * 0.65);
        g.lerp(dirt, smoothstep(0.4, 0.82, slope) * 0.85);
        g.multiplyScalar(1 + 0.09 * fine);
        wGrass = smoothstep(edge - 0.7, edge + 0.8, h + fine * 0.5);
        // The summit: old paving with moss in the joints.
        if (pd < L.MESA_R + 2.5 && h > CFG.PEAK_HEIGHT - 3) {
          const k = (0.82 - 0.4 * clamp(fine + 0.3, 0, 1)) * (1 - smoothstep(L.MESA_R - 1, L.MESA_R + 2.5, pd));
          out.lerp(paving, k); g.lerp(paving, k); wGrass *= 1 - k;
        }
        // Scree at the foot of the cliffs.
        const foot = pd - (L.MESA_R + L.CLIFF_LEN);
        if (foot > -2 && foot < 7 && rampAngle(x - L.PEAK_X, z - L.PEAK_Z) > L.RAMP_FADE - 0.1) {
          const k = (1 - smoothstep(1, 7, foot)) * clamp(0.5 + fine * 0.8, 0, 1) * 0.7;
          out.lerp(scree, k); g.lerp(scree, k); wGrass *= 1 - k;
        }
        // Bare rock on steep faces, banded like strata on the cliffs.
        rk.copy(rock).lerp(warmRock, clamp(broad + 0.4, 0, 1) * 0.5).lerp(cliff, smoothstep(1.1, 2.1, slope));
        rk.multiplyScalar(0.9 + 0.13 * Math.sin(h * 1.9 + patch * 4) + 0.06 * fine);
        wRock = smoothstep(0.72, 1.12, slope);
        // Worn paths: the causeway and the two ramps.
        let path = 0;
        if (z > L.CORR_Z0 - 4 && z < L.CORR_Z1 + 2) path = (1 - smoothstep(1.8, 4, Math.abs(x))) * 0.7 * smoothstep(L.CORR_Z0 - 4, L.CORR_Z0, z);
        if (path > 0) { out.lerp(dirt, path); g.lerp(dirt, path); rk.lerp(dirt, path); wGrass *= 1 - path; }
        if (pd > L.MESA_R - 2 && pd < L.MESA_R + L.RAMP_LEN + 4) {
          const k = (1 - smoothstep(0.1, 0.3, rampAngle(x - L.PEAK_X, z - L.PEAK_Z))) * 0.6 * (1 - smoothstep(L.MESA_R + L.RAMP_LEN - 2, L.MESA_R + L.RAMP_LEN + 4, pd));
          out.lerp(dirt, k); g.lerp(dirt, k); rk.lerp(dirt, k); wGrass *= 1 - k;
        }
      }
      cl[i * 3] = out.r; cl[i * 3 + 1] = out.g; cl[i * 3 + 2] = out.b;
      clGrass[i * 3] = g.r; clGrass[i * 3 + 1] = g.g; clGrass[i * 3 + 2] = g.b;
      clRock[i * 3] = rk.r; clRock[i * 3 + 1] = rk.g; clRock[i * 3 + 2] = rk.b;
      blend[i * 2] = wGrass; blend[i * 2 + 1] = wRock;
    }
    const index = new Uint32Array((N - 1) * (N - 1) * 6);
    let o = 0;
    const cut = SEA0 - 4;                                                       // deeper than this the sea hides the floor: the big plane covers it
    const rowStart = new Uint32Array(N);
    for (let iz = 0; iz < N - 1; iz++) for (let ix = 0; ix < N - 1; ix++) {
      const i = iz * N + ix;
      if (ix === 0) rowStart[iz] = o;
      if (H[i] < cut && H[i + 1] < cut && H[i + N] < cut && H[i + N + 1] < cut) continue;
      index[o++] = i; index[o++] = i + N; index[o++] = i + 1;
      index[o++] = i + 1; index[o++] = i + N; index[o++] = i + N + 1;
    }
    const geo = keepG(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(cl, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('aGrass', new THREE.BufferAttribute(clGrass, 3));
    geo.setAttribute('aRock', new THREE.BufferAttribute(clRock, 3));
    geo.setAttribute('aBlend', new THREE.BufferAttribute(blend, 2));
    geo.setIndex(new THREE.BufferAttribute(index.slice(0, o), 1));
    const mat = keepM(new THREE.MeshLambertMaterial({ vertexColors: true, map: grainTex }));
    // Per pixel: the three layers blended through noise, each with its own grain (rippled, speckled sand; mottled,
    // bladed grass; cracked, banded rock), small bumps in the shading normal, then the tide on the land itself:
    // damp sand above the waterline, moving light on the bed in the shallows, depth tint below.
    mat.onBeforeCompile = (shader) => {
      for (const k of ['uSea', 'uTime', 'uAmp', 'uDeep', 'uDetail', 'uLod']) shader.uniforms[k] = uniforms[k];
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 aGrass;\nattribute vec3 aRock;\nattribute vec2 aBlend;\nvarying vec3 vTidePos;\nvarying vec3 vGrass;\nvarying vec3 vRock;\nvarying vec2 vBlend;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTidePos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvGrass = aGrass;\nvRock = aRock;\nvBlend = aBlend;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
        varying vec3 vTidePos; varying vec3 vGrass; varying vec3 vRock; varying vec2 vBlend;
        uniform float uSea; uniform float uTime; uniform float uAmp; uniform float uLod; uniform vec3 uDeep; uniform sampler2D uDetail;
        ${WAVE_GLSL}`)
        .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 tbP = vTidePos.xz;
        #ifdef USE_MAP
          diffuseColor.rgb *= 0.58 + 0.5 * texture2D(map, tbP * 0.0083).r;
        #endif
        float tbGrain = diffuseColor.r / max(vColor.r, 1e-4);                           // what the maps did to the colour
        float tbBumpH = 0.0, tbBumpAmt = 0.0, tbDamp = 0.0, tbCaust = 0.0;
        if (uLod > 0.5) {
          vec2 tbC = tbP * 0.23;                                                       // light dancing on the bed in the shallows
          tbCaust = smoothstep(0.36, 0.52, min(texture2D(uDetail, tbC + uTime * vec2(0.021, 0.013)).g, texture2D(uDetail, tbC * 1.31 - uTime * vec2(0.017, 0.019) + 0.5).g));
          vec4 tbMid = texture2D(uDetail, tbP * 0.137 + 0.37);
          vec4 tbFine = texture2D(uDetail, tbP * 0.71 + 0.11);
          vec4 tbBroad = texture2D(uDetail, tbP * 0.021);
          float tbEdgeG = clamp(vBlend.x * (1.0 - vBlend.x) * 6.0, 0.0, 1.0), tbEdgeR = clamp(vBlend.y * (1.0 - vBlend.y) * 6.0, 0.0, 1.0);
          float tbWG = smoothstep(0.3, 0.7, vBlend.x + ((tbMid.g - 0.5) * 0.9 + (tbFine.b - 0.5) * 0.5) * tbEdgeG);
          float tbWR = smoothstep(0.3, 0.7, vBlend.y + ((tbMid.r - 0.5) * 0.9 + (tbFine.g - 0.5) * 0.4) * tbEdgeR);
          float tbRipple = sin((tbP.x * 0.81 + tbP.y * 0.59) * 5.2 + tbMid.r * 9.0) * 0.5 + 0.5;
          vec3 tbSandC = vColor.rgb * (0.9 + 0.2 * tbFine.b) * (0.965 + 0.07 * tbRipple) * (1.0 + 0.22 * smoothstep(0.7, 0.82, tbFine.a));
          float tbBlades = texture2D(uDetail, tbP * vec2(1.9, 0.83) + 0.53).b;
          vec3 tbGrassC = vGrass * (0.74 + 0.52 * tbMid.g) * (0.82 + 0.36 * tbBlades);
          tbGrassC = mix(tbGrassC, tbGrassC * vec3(1.22, 1.08, 0.62), smoothstep(0.52, 0.72, tbBroad.r) * 0.55);   // drier drifts
          float tbCrack = smoothstep(0.4, 0.26, tbFine.g) * 0.5 + smoothstep(0.42, 0.3, tbMid.b) * 0.3;
          vec3 tbRockC = vRock * (0.74 + 0.5 * tbMid.r) * (1.0 - tbCrack * 0.55) * (0.94 + 0.12 * tbFine.b);
          diffuseColor.rgb = mix(mix(tbSandC, tbGrassC, tbWG), tbRockC, tbWR) * tbGrain;
          tbBumpH = tbMid.g + tbMid.b * 0.22 + tbBroad.g * 0.6;
          tbBumpAmt = mix(mix(0.5, 0.95, tbWG), 1.7, tbWR);
          tbDamp = (tbMid.g - 0.5) * 0.3;
        } else {
          diffuseColor.rgb = mix(mix(vColor.rgb, vGrass, vBlend.x), vRock, vBlend.y) * tbGrain;
        }
        float tideD = vTidePos.y - uSea - tbWave(tbP) * uAmp;
        diffuseColor.rgb *= mix(0.62, 1.0, smoothstep(0.03, 0.75, tideD + tbDamp));               // damp where the sea has just been
        if (tideD < 0.0) {
          float tbUnder = min(-tideD, 6.0);
          diffuseColor.rgb *= 1.0 + tbCaust * exp(-tbUnder * 0.55) * 0.45;
          diffuseColor.rgb = mix(diffuseColor.rgb, uDeep, clamp(tbUnder / 5.0, 0.0, 1.0) * 0.8);
        }`)
        .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
        if (tbBumpAmt > 0.0) {                                                        // small bumps, from the slope of the noise across the screen
          vec3 tbSx = dFdx(-vViewPosition), tbSy = dFdy(-vViewPosition);
          vec3 tbR1 = cross(tbSy, normal), tbR2 = cross(normal, tbSx);
          float tbDet = dot(tbSx, tbR1);
          vec3 tbGrad = sign(tbDet) * (dFdx(tbBumpH) * tbR1 + dFdy(tbBumpH) * tbR2);
          float tbFar = 1.0 / (1.0 + dot(vViewPosition, vViewPosition) * 0.0012);     // no sparkle in the distance
          normal = normalize(abs(tbDet) * normal - tbGrad * (tbBumpAmt * 0.16 * tbFar));
        }`);
    };
    const terrain = add(new THREE.Mesh(geo, mat));
    terrain.castShadow = true; terrain.receiveShadow = true;
    // Into the shadow map go only the rows of ground the shadow box can see.
    rowStart[N - 1] = o;
    terrainShadow.rows = rowStart;
    terrain.onBeforeShadow = () => geo.setDrawRange(terrainShadow.start, terrainShadow.count);
    terrain.onAfterShadow = () => geo.setDrawRange(0, Infinity);
  }
  const floor = add(new THREE.Mesh(keepG(new THREE.PlaneGeometry(2400, 2400).rotateX(-Math.PI / 2)), keepM(new THREE.MeshBasicMaterial({ color: PALETTE.seaDeep }))));
  floor.position.y = SEABED - 0.05;

  // ---------------------------------------------------------------- the sea
  // One sheet, finer near the island. Waves move in the vertex shader; the fragment shader reads the island's
  // height map to find the depth under each pixel: clear and pale in the shallows, foam where the water meets
  // the land, opaque and dark out deep, and the sky's colour at grazing angles. Small ripples are a normal map.
  {
    const hData = new Uint16Array(N * N);
    for (let i = 0; i < N * N; i++) hData[i] = THREE.DataUtils.toHalfFloat(H[i]);
    const heightTex = keepT(new THREE.DataTexture(hData, N, N, THREE.RedFormat, THREE.HalfFloatType));
    heightTex.magFilter = heightTex.minFilter = THREE.LinearFilter;
    heightTex.needsUpdate = true;
    uniforms.uHeightMap.value = heightTex;
  }
  const WATER_SEG = 72, WATER_SIZE = 600;
  const waterGeo = keepG(new THREE.PlaneGeometry(WATER_SIZE, WATER_SIZE, WATER_SEG, WATER_SEG).rotateX(-Math.PI / 2));
  {
    const p = waterGeo.attributes.position, uvA = waterGeo.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i), k = 1 + 0.9 * (x * x + z * z) / (300 * 300);       // stretch the outer cells out to the fog
      p.setXYZ(i, x * k, 0, z * k);
      uvA.setXY(i, (x * k) / 17, (z * k) / 17);
    }
  }
  const seaDay = col(PALETTE.sea), seaNight = mix(PALETTE.sea, PALETTE.seaDeep, 0.6), shallowDay = mix(PALETTE.sea, PALETTE.sand, 0.3), shallowNight = mix(PALETTE.sea, PALETTE.skyTop, 0.35);
  uniforms.uRipple = { value: rippleTex };
  const waterMat = keepM(new THREE.MeshPhongMaterial({ color: seaDay.clone(), specular: 0x000000, shininess: 30, transparent: true, opacity: 0.96 }));
  waterMat.onBeforeCompile = (shader) => {
    for (const k of ['uSea', 'uTime', 'uAmp', 'uFoam', 'uShallow', 'uDeep', 'uHeightMap', 'uRipple', 'uDetail', 'uSkyTop', 'uSkyWarm', 'uSkyCool', 'uSkyRose', 'uSkyFog', 'uSunCol', 'uSunDir', 'uAzimuth', 'uTint', 'uSunFade', 'uLod']) shader.uniforms[k] = uniforms[k];
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
      uniform float uTime;
      uniform float uAmp;
      varying vec3 vWPos;
      varying vec2 vSlope;
      ${WAVE_GLSL}
      vec2 tbSlope(vec2 p) {
        float a = cos(p.x * 0.047 + uTime * 0.9) * 0.6;
        float b = cos(p.y * 0.061 - uTime * 1.15 + p.x * 0.021) * 0.4;
        float c = cos(p.x * 0.171 - p.y * 0.132 + uTime * 1.7) * 0.2;
        return vec2(a * 0.047 + b * 0.021 + c * 0.171, b * 0.061 - c * 0.132);
      }`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
      vSlope = tbSlope(position.xz) * uAmp;
      objectNormal = normalize(vec3(-vSlope.x, 1.0, -vSlope.y));`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
      transformed.y += tbWave(position.xz) * uAmp;
      vWPos = transformed;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
      uniform sampler2D uHeightMap; uniform sampler2D uRipple; uniform sampler2D uDetail;
      uniform float uSea; uniform float uTime; uniform float uSunFade; uniform float uLod;
      uniform vec3 uShallow; uniform vec3 uDeep; uniform vec3 uFoam;
      varying vec3 vWPos; varying vec2 vSlope;
      ${SKY_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
      // Depth of water under this pixel, from the island's height map: the colour, the clarity and the foam all hang on it.
      vec2 tbUv = ((vWPos.xz + ${HALF.toFixed(1)}) / ${CELL.toFixed(1)} + 0.5) / ${N.toFixed(1)};
      float tbDepth = uSea + vWPos.y - texture2D(uHeightMap, tbUv).r;
      float tbD = max(tbDepth, 0.0);
      vec3 tbBody = mix(diffuseColor.rgb, uDeep, smoothstep(2.5, 9.0, tbD) * 0.55);
      tbBody = mix(tbBody, uShallow, exp(-tbD * 0.7) * 0.8);
      // Foam: a broken lace line where the water meets the land, and bands of surf that roll in over the last metre and a half.
      vec2 tbF = vWPos.xz * 0.21;
      float tbN = texture2D(uDetail, tbF + uTime * vec2(0.013, -0.009)).g;
      if (uLod > 0.5) tbN = tbN * 0.6 + texture2D(uDetail, tbF * 2.9 - uTime * vec2(0.021, 0.012)).b * 0.4;
      float tbLace = (1.0 - smoothstep(0.015, 0.045 + 0.11 * tbN, tbD)) * smoothstep(0.4, 0.62, tbN + 0.1);
      float tbRoll = sin(tbD * 5.6 - uTime * 1.3 + tbN * 6.0) * 0.5 + 0.5;
      float tbSurf = (1.0 - smoothstep(0.12, 0.8, tbD)) * smoothstep(0.84, 1.04, tbRoll * (0.5 + tbN));
      float tbFoam = clamp(tbLace * 0.8 + tbSurf * 0.4, 0.0, 1.0) * smoothstep(-0.02, 0.02, tbDepth);
      diffuseColor.rgb = mix(tbBody, uFoam, tbFoam);
      // Clear at the very edge (no hard line where the sheet cuts the beach), then thickening quickly with depth.
      float tbSoft = smoothstep(0.0, 0.22, tbD);
      diffuseColor.a = max(tbSoft * mix(0.5, opacity, 1.0 - exp(-tbD * 0.85)), tbFoam * 0.92);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
      // Ripples: three scrolling layers of one normal map over the swell, calmer with distance so the far sea does not sparkle.
      float tbDist = length(vViewPosition);
      vec2 tbR = texture2D(uRipple, vWPos.xz * 0.058 + uTime * vec2(0.021, 0.013)).xy - 0.5;
      if (uLod > 0.5) tbR += (texture2D(uRipple, vWPos.xz * 0.147 + uTime * vec2(-0.017, 0.027)).xy - 0.5) * 0.7 + (texture2D(uRipple, vWPos.xz * 0.017 - uTime * vec2(0.006, 0.004)).xy - 0.5) * 1.3;
      else tbR *= 2.2;
      tbR *= 2.0;
      vec3 tbNW = normalize(vec3(-vSlope.x - tbR.x * 0.2 / (1.0 + tbDist * 0.02), 1.0, -vSlope.y - tbR.y * 0.2 / (1.0 + tbDist * 0.02)));
      normal = normalize(mat3(viewMatrix) * tbNW);`)
      .replace('#include <opaque_fragment>', `// Fresnel: face-on you look into the water, at a glancing angle it mirrors the sky, the sun's glow and its glitter.
      vec3 tbView = normalize(vViewPosition);
      float tbFres = 0.02 + 0.98 * pow(1.0 - saturate(dot(tbView, normal)), 5.0);
      vec3 tbRefl = reflect(-normalize(cameraPosition - vec3(vWPos.x, vWPos.y + uSea, vWPos.z)), tbNW);
      tbRefl.y = abs(tbRefl.y) + 0.02;
      tbRefl = normalize(tbRefl);
      vec3 tbSkyC = mix(tbSky(tbRefl), uSkyFog, 1.0 - smoothstep(0.0, 0.12, tbRefl.y)) * uTint;
      float tbSun = max(dot(tbRefl, uSunDir), 0.0);
      float tbSun8 = pow(tbSun, 8.0);
      tbSkyC += uSunCol * (pow(tbSun8, 60.0) * 5.0 + pow(tbSun8, 6.0) * 0.28) * uSunFade * uTint;
      float tbMirror = tbFres * (1.0 - tbFoam);
      outgoingLight = mix(outgoingLight, tbSkyC, tbMirror);
      diffuseColor.a = mix(diffuseColor.a, 1.0, tbMirror * tbSoft);
      #include <opaque_fragment>`);
  };
  const water = add(new THREE.Mesh(waterGeo, waterMat));
  water.renderOrder = -1; water.receiveShadow = true; water.frustumCulled = false;
  // The sea is drawn every frame, so it is where the world learns where the eye is (for the shadow box and the grass).
  water.onBeforeRender = (renderer, scn, camera) => {
    if (!camera.isPerspectiveCamera) return;
    eye.seen = true;
    eye.pos.setFromMatrixPosition(camera.matrixWorld);
    camera.getWorldDirection(eye.dir);
  };

  // ---------------------------------------------------------------- trees
  const leaf = col(PALETTE.leaf), leafDark = mix(PALETTE.leaf, PALETTE.grassDark, 0.6).multiplyScalar(0.82), leafWarm = col(PALETTE.leafWarm), leafMid = mix(PALETTE.leaf, PALETTE.leafWarm, 0.45);
  const bark = col(PALETTE.trunk), barkDark = mix(PALETTE.trunk, PALETTE.sentryDark, 0.35), palmBark = mix(PALETTE.trunk, PALETTE.ruin, 0.42), deadWood = mix(PALETTE.ruin, PALETTE.trunk, 0.35);
  const mossGreen = mix(PALETTE.grassDark, PALETTE.leafWarm, 0.3).multiplyScalar(0.85);
  /** Leaf mass colour: darker underneath and inside, lighter and warmer on top. */
  const canopy = (base, tip, cy, half) => (p, n, out) => {
    const lift = smoothstep(-0.9, 0.9, n.y) * 0.6 + smoothstep(cy - half, cy + half, p.y) * 0.4;
    out.copy(base).multiplyScalar(0.55 + 0.5 * lift).lerp(tip, 0.3 * lift * lift);
  };
  const barkTone = (base, dark) => (p, n, out) => out.copy(base).lerp(dark, 0.5 + 0.5 * Math.sin(p.y * 11 + n.x * 3 + n.z * 2)).multiplyScalar(0.85 + 0.15 * smoothstep(-1, 1, n.y + n.x));

  const buildPalm = (height, lean, count, seed) => {
    const r = mulberry32(seed), parts = [], pts = [], rad = [];
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      pts.push([lean * Math.pow(t, 1.7), height * t - 0.3, 0.22 * Math.sin(t * 2.6)]);
      rad.push(0.15 + 0.2 * Math.pow(1 - t, 2.5));
    }
    parts.push({ geo: tube(pts, rad, 7), color: (p, n, out) => out.copy(palmBark).multiplyScalar(0.8 + 0.2 * Math.sin(p.y * 9.5) + 0.06 * n.x) });
    const top = pts[8], palmGreen = mix(PALETTE.leaf, PALETTE.leafWarm, 0.35), palmYoung = mix(PALETTE.leafWarm, PALETTE.grass, 0.4), palmTip = mix(PALETTE.leafWarm, PALETTE.sand, 0.4);
    parts.push({ geo: xf(blob(1, 0.12, seed), top[0], top[1] - 0.02, top[2], 0, 0, 0, 0.3, 0.38, 0.3), color: barkTone(palmBark, bark) });
    for (let k = 0; k < count; k++) {
      const upright = k % 3 === 0, len = r.range(2.9, 3.7), az = (k / count) * TAU + r.range(-0.22, 0.22);
      const geo = xf(frond(len, 0.52, upright ? r.range(0.68, 0.85) : r.range(0.34, 0.5), upright ? 0.7 : r.range(0.8, 0.98), 5, { vee: 0.42 }), top[0], top[1] + 0.12, top[2], 0, az, 0);
      const base = upright ? palmYoung : palmGreen, tone = r.range(0.85, 1.08);
      parts.push({ geo, uv: true, color: (p, n, out) => { const d = Math.hypot(p.x - top[0], p.z - top[2]) / len; out.copy(base).lerp(palmTip, d * d * 0.55).multiplyScalar(tone * (0.72 + 0.28 * smoothstep(-0.5, 0.9, n.y))); } });
    }
    for (let k = 0; k < 3; k++) {
      const a = k * 2.1 + r(), nut = mix(PALETTE.trunk, PALETTE.leafWarm, 0.25 + 0.2 * k);
      parts.push({ geo: xf(blob(0, 0.05, seed + k), top[0] + Math.cos(a) * 0.3, top[1] - 0.3, top[2] + Math.sin(a) * 0.3, 0, 0, 0, 0.17, 0.2, 0.17), color: (p, n, out) => out.copy(nut).multiplyScalar(0.75 + 0.25 * n.y) });
    }
    return keepG(mergeParts(parts));
  };

  const buildBroadleaf = (seed, tall) => {
    const r = mulberry32(seed), parts = [], th = tall ? 4.5 : 3.3;
    parts.push({ geo: tube([[0, -0.45, 0], [0.02, 0.25, 0], [0.1, th * 0.36, 0.05], [0.24, th * 0.72, -0.08], [0.3, th + 0.3, 0]], [0.5, 0.36, 0.29, 0.24, 0.17], 8), color: barkTone(bark, barkDark) });
    const masses = [], arms = tall ? 3 : 4, tones = [leafDark, leaf, leafMid, leaf, leafDark, leafMid, leaf];
    for (let k = 0; k < arms; k++) {
      const az = (k / arms) * TAU + r.range(-0.4, 0.4), reachOut = tall ? r.range(1, 1.5) : r.range(1.7, 2.4), rise = r.range(0.7, 1.5);
      const sx = 0.22, sy = th * r.range(0.62, 0.8), ex = 0.3 + Math.cos(az) * reachOut, ey = th + rise, ez = Math.sin(az) * reachOut;
      parts.push({ geo: tube([[sx, sy, 0], [lerp(sx, ex, 0.5), lerp(sy, ey, 0.5) + 0.25, ez * 0.5], [ex, ey, ez]], [0.15, 0.11, 0.06], 5), color: barkTone(bark, barkDark) });
      masses.push({ x: ex, y: ey + 0.45, z: ez, r: r.range(1.35, 1.8) });
    }
    masses.push({ x: 0.3 + r.range(-0.3, 0.3), y: th + (tall ? 2.9 : 2.1), z: r.range(-0.3, 0.3), r: tall ? 1.7 : 2.05 });
    masses.push({ x: 0.3, y: th + (tall ? 1.3 : 0.9), z: 0, r: tall ? 1.65 : 1.8 });
    if (tall) masses.push({ x: 0.2 + r.range(-0.4, 0.4), y: th + 4.1, z: r.range(-0.4, 0.4), r: 1.15 });
    const cy = th + (tall ? 2.2 : 1.5), half = tall ? 3 : 2.3;
    masses.forEach((m, k) => {
      const geo = xf(blob(1, 0.2, seed + k * 1.7), m.x, m.y, m.z, r.range(-0.2, 0.2), r() * TAU, r.range(-0.2, 0.2), m.r, m.r * r.range(0.66, 0.8), m.r);
      parts.push({ geo, color: canopy(tones[(k + (tall ? 2 : 0)) % tones.length], leafWarm, cy, half) });
    });
    return keepG(mergeParts(parts));
  };

  const buildConifer = (seed) => {
    const r = mulberry32(seed), parts = [], pine = mix(PALETTE.grassDark, PALETTE.seaDeep, 0.3), pineTip = mix(PALETTE.leaf, PALETTE.grass, 0.4);
    parts.push({ geo: tube([[0, -0.4, 0], [0.03, 2.4, 0.02], [0, 5.4, 0], [0, 8.6, 0]], [0.3, 0.22, 0.13, 0.03], 6), color: barkTone(barkDark, bark) });
    const tiers = 7;
    for (let k = 0; k < tiers; k++) {
      const t = k / (tiers - 1), rad = lerp(2.05, 0.42, Math.pow(t, 0.85)), hgt = lerp(2.3, 1.3, t), y = lerp(3, 8.3, t), geo = new THREE.ConeGeometry(rad, hgt, 10, 1, true);
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        if (p.getY(i) > 0) continue;
        const odd = Math.round(Math.atan2(p.getZ(i), p.getX(i)) / (TAU / 10) + 20) % 2 === 1, kk = odd ? 0.66 : 1.14;
        p.setXYZ(i, p.getX(i) * kk, p.getY(i) + (odd ? 0.16 : -0.14) * hgt, p.getZ(i) * kk);
      }
      geo.computeVertexNormals();
      xf(geo, r.range(-0.06, 0.06), y, r.range(-0.06, 0.06), 0, r() * TAU, 0);
      parts.push({ geo, color: (q, n, out) => { const edge = clamp(Math.hypot(q.x, q.z) / rad, 0, 1); out.copy(pine).lerp(pineTip, edge * edge * 0.75).multiplyScalar(0.62 + 0.38 * edge + 0.12 * t); } });
    }
    return keepG(mergeParts(parts));
  };

  const buildSnag = () => {
    const tone = (p, n, out) => out.copy(deadWood).multiplyScalar(0.78 + 0.16 * Math.sin(p.y * 6 + n.x * 2) + 0.1 * n.y);
    return keepG(mergeParts([
      { geo: tube([[0, -0.4, 0], [0.12, 1.3, 0.08], [0.05, 2.7, -0.14], [0.36, 4.1, 0.06], [0.3, 4.9, 0.1]], [0.34, 0.25, 0.19, 0.1, 0.03], 7), color: tone },
      { geo: tube([[0.07, 2.3, -0.1], [-0.6, 3, -0.5], [-1.1, 3.9, -0.6]], [0.11, 0.07, 0.02], 5), color: tone },
      { geo: tube([[0.2, 3.2, -0.05], [0.9, 3.7, 0.5], [1.2, 4.5, 0.9]], [0.09, 0.06, 0.02], 5), color: tone },
      { geo: tube([[0.1, 1.6, 0.05], [0.5, 1.9, -0.5], [0.6, 2.1, -0.9]], [0.07, 0.05, 0.02], 5), color: tone }
    ]));
  };
  instanced(buildPalm(6.4, 1.7, 11, 101), palmMat, palmsA, true);
  instanced(buildPalm(7.6, 2.6, 12, 202), palmMat, palmsB, true);
  instanced(buildBroadleaf(303, false), treeMat, broadA, true);
  instanced(buildBroadleaf(404, true), treeMat, broadB, true);
  instanced(buildConifer(505), treeMat, conifers, true);
  instanced(buildSnag(), solidMat, snags, true);

  // ---------------------------------------------------------------- rocks and undergrowth
  const rockTone = (mossy) => (p, n, out) => {
    out.copy(col(PALETTE.rock)).lerp(col(PALETTE.cliff), clamp(0.35 - p.y * 0.5 + 0.3 * Math.sin(p.x * 5 + p.z * 4), 0, 1)).multiplyScalar(0.88 + 0.14 * Math.sin(p.y * 9 + p.x * 6));
    out.lerp(mossGreen, mossy * smoothstep(0.45, 0.9, n.y) * (0.6 + 0.4 * Math.sin(p.x * 3.3 + p.z * 2.1)));
  };
  const rockGeo = keepG(mergeParts([{ geo: blob(3, 0.3, 7.7), color: rockTone(0.75) }]));
  instanced(rockGeo, solidMat, rocks, true);
  let ROCK_TOP = 0;                                                             // height of the boulder's crown above its centre, per unit of scale
  { const p = rockGeo.attributes.position; for (let i = 0; i < p.count; i++) if (Math.hypot(p.getX(i), p.getZ(i)) < 0.25 && p.getY(i) > ROCK_TOP) ROCK_TOP = p.getY(i); }
  // Perches: lantern roofs on the piles, the crowns of the biggest boulders, the broken tops of the tall pillars.
  const PILLAR_TOP = 0.824, LANTERN_TOP = 0.52;
  piles.slice(-4).concat(piles.slice(0, piles.length - 4).filter((p, i) => i % 5 === 2)).forEach((p) => habitats.perches.push({ x: p.x, y: p.top + LANTERN_TOP, z: p.z, kind: 'pile' }));
  [...rocks].filter((rk) => rk.sy > 0.95 && terrainAt(rk.x, rk.z) > SEA0 + 0.4).sort((a, b) => b.sy - a.sy).slice(0, 5)
    .forEach((rk) => habitats.perches.push({ x: rk.x, y: rk.y + rk.sy * ROCK_TOP, z: rk.z, kind: 'rock' }));
  pillars.filter((p) => p.sy > 4).slice(0, 4).forEach((p) => habitats.perches.push({ x: p.x, y: p.y + p.sy * PILLAR_TOP, z: p.z, kind: 'ruin' }));

  instanced(keepG(mergeParts([{ geo: blob(1, 0.3, 3.1), color: rockTone(0.2) }])), smallMat, stones, false, true);

  const bladeTone = (base, tip, top) => (p, n, out) => out.copy(base).lerp(tip, smoothstep(0.05, top, p.y));
  const clump = (count, lenLo, lenHi, width, segs, spread, seed, tones) => {
    const r = mulberry32(seed), parts = [];
    for (let k = 0; k < count; k++) {
      const len = r.range(lenLo, lenHi), az = r() * TAU, off = r.range(0, spread), tone = tones[k % tones.length];
      const geo = xf(frond(len, width * r.range(0.8, 1.2), 0.12, r.range(0.25, 0.5), segs, { taper: 0.88, opaque: true }), Math.cos(az) * off, 0, -Math.sin(az) * off, 0, az + r.range(-0.6, 0.6), r.range(1.0, 1.42));
      parts.push({ geo, color: bladeTone(tone[0], tone[1], lenHi * 0.85), up: 0.72 });
    }
    return parts;
  };
  const gBase = mix(PALETTE.grassDark, PALETTE.trunk, 0.25), gTones = [[gBase, col(PALETTE.grass)], [gBase, leafWarm], [col(PALETTE.grassDark), col(PALETTE.grass)]];
  // Short grass is too dense to place over the whole island, so it lives in a ring round the eye: clumps on a fixed
  // jittered grid (the same blade is always in the same place), refilled as the eye moves and faded at the rim.
  const GRASS = { STEP: 0.72, BUILD: 23, MOVE: 3, MAX: 2700, ROWS: 5 };
  const blades = (count, seed) => {
    const r = mulberry32(seed), pos = [], colr = [], base = gBase, tipA = col(PALETTE.grass), tipB = mix(PALETTE.grass, PALETTE.leafWarm, 0.4), c = new THREE.Color();
    for (let k = 0; k < count; k++) {                                            // one thin triangle a blade: many blades for few triangles
      const az = r() * TAU, off = 0.5 * Math.sqrt(r()), len = r.range(0.16, 0.44), w = r.range(0.012, 0.02), lean = r.range(0.05, 0.22) * len, face = r() * TAU, la = r() * TAU;
      const bx = Math.cos(az) * off, bz = Math.sin(az) * off, wx = Math.cos(face) * w, wz = Math.sin(face) * w, tip = k % 3 === 1 ? tipB : tipA, shade = r.range(0.85, 1.1);
      pos.push(bx - wx, -0.03, bz - wz, bx + wx, -0.03, bz + wz, bx + Math.cos(la) * lean, len, bz + Math.sin(la) * lean);
      c.copy(base).multiplyScalar(0.74 * shade); colr.push(c.r, c.g, c.b, c.r, c.g, c.b);
      c.copy(base).lerp(tip, 0.95).multiplyScalar(shade * 1.12); colr.push(c.r, c.g, c.b);
    }
    const g = new THREE.BufferGeometry(), n = pos.length / 3, nor = new Float32Array(n * 3), uv = new Float32Array(n * 2);
    for (let k = 0; k < n; k++) { nor[k * 3 + 1] = 1; uv[k * 2] = OPAQUE_U; uv[k * 2 + 1] = OPAQUE_V; }   // lit like the ground it grows from
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colr), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.3, 0), 1);
    return keepG(g);
  };
  const nearGrass = add(new THREE.InstancedMesh(blades(18, 17), foliage(0.16, { ring: 'near', plain: true }), GRASS.MAX));
  nearGrass.receiveShadow = true; nearGrass.frustumCulled = false; nearGrass.count = 0;
  nearGrass.setColorAt(0, tintColor.setScalar(1));
  // A refill is spread over several frames (GRASS.ROWS grid rows each) into the instance arrays, which are only sent
  // to the GPU, with the new count, when the last row is done: no frame pays for the whole ring.
  const grassAt = { x: Infinity, z: Infinity, sea: Infinity, lod: 1 };
  const grassJob = { active: false, cx: 0, cz: 0, j: 0, j1: 0, i0: 0, i1: 0, n: 0, lod: 1, sea: 0 };
  const sandTopG = SEA0 + RISE * 0.41;
  const startGrass = (cx, cz, lod) => {
    const S = GRASS.STEP;
    Object.assign(grassJob, { active: true, cx, cz, lod, sea, n: 0, j: Math.floor((cz - GRASS.BUILD) / S), j1: Math.ceil((cz + GRASS.BUILD) / S), i0: Math.floor((cx - GRASS.BUILD) / S), i1: Math.ceil((cx + GRASS.BUILD) / S) });
    grassAt.x = cx; grassAt.z = cz; grassAt.sea = sea; grassAt.lod = lod;
  };
  const stepGrass = (rows) => {
    const job = grassJob, S = GRASS.STEP, R2 = GRASS.BUILD * GRASS.BUILD, M = nearGrass.instanceMatrix.array, C = nearGrass.instanceColor.array, cx = job.cx, cz = job.cz;
    for (let row = 0; row < rows && job.j <= job.j1; row++, job.j++) {
      const j = job.j;
      for (let i = job.i0; i <= job.i1 && job.n < GRASS.MAX; i++) {
        if (!job.lod && (((i + 2 * j) % 3) + 3) % 3 !== 0) continue;
        const k1 = noise.hash(i, j), k2 = noise.hash(i + 7919, j - 104729), x = (i + k1) * S, z = (j + k2) * S;
        if ((x - cx) * (x - cx) + (z - cz) * (z - cz) > R2 || x * x + z * z > ISLE * ISLE) continue;
        const h = terrainAt(x, z);
        if (h < job.sea + 0.3 || h < sandTopG - 1.2 || inCorridor(x, z, 3.3)) continue;
        const pd = peakDist(x, z);
        if (pd < L.MESA_R + L.RAMP_LEN + 3) {                                     // paving, cliff, scree and the worn middle of the ramps
          const ra = rampAngle(x - L.PEAK_X, z - L.PEAK_Z);
          if (ra < 0.2 || (pd < L.MESA_R + L.CLIFF_LEN + 1.5 && !(pd > L.MESA_R + 1 && ra < L.RAMP_FADE))) continue;
        }
        const patch = noise.fbm(x / 14 + 40, z / 14 - 70), k3 = noise.hash(i - 31337, j + 271);
        if (smoothstep(sandTopG + patch * 0.9 - 0.7, sandTopG + patch * 0.9 + 0.8, h + (k3 - 0.5) * 0.5) < 0.55 + 0.3 * k2) continue;   // thins out toward the sand
        if (slopeAt(x, z) > 0.62 || inObstacle(x, z, 0.02) || nearLoot(x, z, 1.1)) continue;
        const s = 0.8 + 0.55 * k3, sy = s * (0.75 + 0.6 * clamp(0.5 + patch, 0, 1)), dry = clamp(patch * 0.9 + (k2 - 0.5) * 0.4, 0, 1) * 0.5;
        const co = Math.cos(k1 * TAU) * s, si = Math.sin(k1 * TAU) * s, o = job.n * 16, t = 0.82 + 0.3 * k2;
        M[o] = co; M[o + 1] = 0; M[o + 2] = -si; M[o + 3] = 0; M[o + 4] = 0; M[o + 5] = sy; M[o + 6] = 0; M[o + 7] = 0;
        M[o + 8] = si; M[o + 9] = 0; M[o + 10] = co; M[o + 11] = 0; M[o + 12] = x; M[o + 13] = h; M[o + 14] = z; M[o + 15] = 1;
        C[job.n * 3] = t * (1 + 0.28 * dry); C[job.n * 3 + 1] = t * (1 + 0.1 * dry); C[job.n * 3 + 2] = t * (1 - 0.2 * dry);
        job.n += 1;
      }
    }
    if (job.j > job.j1) {
      job.active = false;
      nearGrass.count = job.n;
      nearGrass.instanceMatrix.needsUpdate = true;
      nearGrass.instanceColor.needsUpdate = true;
    }
  };
  void grassA;                                                                    // the old sparse tufts: their places are still drawn from the generator, but the ring replaces them
  const seedTone = mix(PALETTE.sand, PALETTE.leafWarm, 0.5);
  instanced(keepG(mergeParts(clump(9, 1, 1.5, 0.045, 3, 0.22, 12, [[gBase, leafMid], [col(PALETTE.grassDark), seedTone], [gBase, col(PALETTE.grass)]]))), grassMat, grassTall, false, true);
  {
    const r = mulberry32(13), parts = [], fernDark = mix(PALETTE.grassDark, PALETTE.seaDeep, 0.15), fernLight = mix(PALETTE.leaf, PALETTE.leafWarm, 0.5);
    for (let k = 0; k < 8; k++) {
      const len = r.range(0.85, 1.25), az = (k / 8) * TAU + r.range(-0.3, 0.3), inner = k % 2 === 1;
      const geo = xf(frond(len, 0.21, 0.5, r.range(0.7, 0.95), 3), 0, 0.05, 0, 0, az, inner ? r.range(0.75, 1) : r.range(0.3, 0.55));
      parts.push({ geo, uv: true, up: 0.35, color: (p, n, out) => out.copy(fernDark).lerp(fernLight, clamp(Math.hypot(p.x, p.z) / len, 0, 1) * (inner ? 1 : 0.7)) });
    }
    instanced(keepG(mergeParts(parts)), fernMat, ferns, false, true);
  }
  {
    const r = mulberry32(14), reedGreen = mix(PALETTE.leafWarm, PALETTE.grassDark, 0.4), reedPale = mix(PALETTE.leafWarm, PALETTE.sand, 0.45), head = mix(PALETTE.trunk, PALETTE.sentryDark, 0.2);
    const parts = clump(8, 1.2, 1.9, 0.028, 2, 0.2, 15, [[reedGreen, reedPale], [col(PALETTE.grassDark), reedGreen]]).map((p) => ({ ...p, up: 0.55 }));
    for (let k = 0; k < 3; k++) {
      const a = r() * TAU, d = r.range(0.03, 0.16), top = r.range(1.25, 1.7);
      parts.push({ geo: tube([[Math.cos(a) * d, 0, Math.sin(a) * d], [Math.cos(a) * d * 1.3, top, Math.sin(a) * d * 1.3]], [0.014, 0.011], 3), color: reedPale, up: 0.5 });
      parts.push({ geo: tube([[Math.cos(a) * d * 1.3, top - 0.02, Math.sin(a) * d * 1.3], [Math.cos(a) * d * 1.33, top + 0.24, Math.sin(a) * d * 1.33]], [0.036, 0.03], 4), color: head, up: 0.3 });
    }
    instanced(keepG(mergeParts(parts)), grassMat, reeds, false, true);
  }
  const bushTone = (base) => (p, n, out) => out.copy(base).multiplyScalar(0.55 + 0.5 * smoothstep(-0.8, 0.9, n.y)).lerp(leafWarm, 0.22 * smoothstep(0.3, 1, n.y));
  instanced(keepG(mergeParts([
    { geo: xf(blob(1, 0.24, 21), 0, 0.1, 0, 0, 0, 0, 0.82, 0.66, 0.8), color: bushTone(mix(PALETTE.leaf, PALETTE.grassDark, 0.45)) },
    { geo: xf(blob(0, 0.2, 22), 0.55, -0.08, 0.2, 0, 1, 0, 0.5, 0.42, 0.52), color: bushTone(leafDark) },
    { geo: xf(blob(0, 0.2, 23), -0.42, -0.1, -0.38, 0, 2, 0, 0.46, 0.4, 0.44), color: bushTone(mix(PALETTE.leaf, PALETTE.leafWarm, 0.3)) }
  ])), smallMat, bushItems, false, true);
  {
    const r = mulberry32(31), petals = [col(PALETTE.foam), mix(PALETTE.boat, PALETTE.foam, 0.25), mix(PALETTE.loot3, PALETTE.foam, 0.45), mix(PALETTE.suspicious, PALETTE.foam, 0.3)];
    const parts = [
      { geo: xf(blob(1, 0.26, 32), 0, 0.05, 0, 0, 0, 0, 0.74, 0.6, 0.72), color: bushTone(mix(PALETTE.leaf, PALETTE.grass, 0.4)) },
      { geo: xf(blob(0, 0.2, 33), 0.42, -0.06, -0.3, 0, 0.6, 0, 0.44, 0.38, 0.44), color: bushTone(leafDark) }
    ];
    for (let k = 0; k < 11; k++) {                                              // blossoms scattered over the top of the bush
      const a = r() * TAU, up = r.range(0.25, 1), h = Math.sqrt(1 - up * up), petal = petals[k % 2 === 0 ? 1 : (k % petals.length)];
      parts.push({ geo: xf(new THREE.OctahedronGeometry(1, 0), Math.cos(a) * h * 0.76, 0.05 + up * 0.62, Math.sin(a) * h * 0.74, r(), r() * TAU, 0, 0.075, 0.05, 0.075), color: petal, up: 0.8 });
    }
    instanced(keepG(mergeParts(parts)), smallMat, shrubs, false, true);
  }
  {
    const logTone = (p, n, out) => out.copy(bark).lerp(barkDark, 0.5 + 0.5 * Math.sin(p.x * 7 + n.z * 4)).lerp(mossGreen, smoothstep(0.35, 0.9, n.y) * (0.45 + 0.3 * Math.sin(p.x * 2.3)));
    instanced(keepG(mergeParts([
      { geo: tube([[-1.6, 0.02, 0.05], [-0.6, 0.06, -0.04], [0.5, 0.03, 0.03], [1.6, 0, -0.05]], [0.25, 0.23, 0.21, 0.19], 8, true), color: logTone },
      { geo: tube([[0.3, 0.1, 0], [0.5, 0.42, 0.22], [0.56, 0.62, 0.4]], [0.07, 0.05, 0.03], 5, true), color: logTone }
    ])), solidMat, logs, true);
  }

  // ---------------------------------------------------------------- ruins
  const ruin = col(PALETTE.ruin), ruinDark = mix(PALETTE.ruin, PALETTE.cliff, 0.5), vine = mix(PALETTE.leaf, PALETTE.grassDark, 0.5);
  const stone = (seed) => (p, n, out) => {
    const streak = Math.sin(Math.atan2(p.z, p.x) * 5 + seed) * 0.5 + 0.5;
    out.copy(ruin).lerp(ruinDark, 0.18 + 0.3 * streak * (1 - smoothstep(0.3, 1, p.y)) + (Math.abs(((p.y * 5) % 1) - 0.5) > 0.44 ? 0.3 : 0));
    out.lerp(mossGreen, (1 - smoothstep(0.02, 0.16, p.y)) * 0.55 + smoothstep(0.75, 1, n.y) * 0.3);
  };
  {
    const shaft = new THREE.CylinderGeometry(0.6, 0.72, 1, 14, 10).translate(0, 0.5, 0), p = shaft.attributes.position;
    for (let i = 0; i < p.count; i++) {                                         // a slanted, chipped break instead of a flat top
      if (p.getY(i) < 0.99) continue;
      const a = Math.atan2(p.getZ(i), p.getX(i));
      p.setY(i, 1 - 0.1 * (1 + Math.cos(a - 0.7)) - 0.04 * Math.sin(a * 3));
    }
    shaft.computeVertexNormals();
    const spiral = (phase, turns, top) => { const pts = [], rad = []; for (let i = 0; i <= 12; i++) { const t = i / 12, a = phase + t * turns * TAU, rr = lerp(0.74, 0.66, t * top); pts.push([Math.cos(a) * rr, t * top, Math.sin(a) * rr]); rad.push(0.03 * (1 - t * 0.6)); } return tube(pts, rad, 4); };
    instanced(keepG(mergeParts([
      { geo: shaft, color: stone(1.3) },
      { geo: new THREE.CylinderGeometry(0.8, 0.86, 0.09, 14).translate(0, 0.045, 0), color: stone(4.1) },
      { geo: spiral(0.4, 0.8, 0.62), color: vine, up: 0.4 },
      { geo: spiral(3.3, 0.55, 0.42), color: mix(PALETTE.leaf, PALETTE.leafWarm, 0.3), up: 0.4 }
    ])), solidMat, pillars, true);

    // A wall of coursed blocks with a stepped, broken top. Unit box: x and z from -0.5 to 0.5, y from 0 to 1.
    const r = mulberry32(61), parts = [], tops = [1, 0.94, 0.72, 0.8, 0.52, 0.62, 0.34], cols = tops.length, course = 0.24;
    for (let c = 0; c < cols; c++) {
      for (let y0 = 0, row = 0; y0 < tops[c] - 0.02; y0 += course, row++) {
        const y1 = Math.min(tops[c], y0 + course), shift = row % 2 ? 0.5 / cols : 0, w = 1 / cols, tone = r.range(0.84, 1.06), sink = r.range(0, 0.03);
        const x0 = clamp(-0.5 + c * w - shift, -0.5, 0.5), x1 = clamp(-0.5 + (c + 1) * w - shift + (c === cols - 1 ? shift : 0), -0.5, 0.5);
        const block = ruin.clone().lerp(ruinDark, r.range(0, 0.45)).multiplyScalar(tone);
        parts.push({ geo: new THREE.BoxGeometry(x1 - x0, y1 - y0, 1 - sink * 2).translate((x0 + x1) / 2, (y0 + y1) / 2, 0), color: (p, n, out) => out.copy(block).lerp(mossGreen, n.y > 0.9 && p.y > tops[c] - 0.03 ? 0.5 : (1 - smoothstep(0.02, 0.2, p.y)) * 0.4) });
      }
    }
    for (const side of [1, -1]) {                                               // ivy hanging down each face
      const pts = [], rad = [];
      for (let i = 0; i <= 8; i++) { const t = i / 8; pts.push([lerp(-0.42, 0.1, t) * side, tops[side > 0 ? 1 : 5] - 0.02 - t * 0.5 + 0.06 * Math.sin(t * 9), side * 0.53]); rad.push(0.012 + 0.012 * Math.sin(t * Math.PI)); }
      parts.push({ geo: xf(tube(pts, rad, 4), 0, 0, 0, 0, 0, 0, 1, 1, 1), color: vine, up: 0.4 });
    }
    instanced(keepG(mergeParts(parts)), solidMat, walls, true);
    instanced(keepG(mergeParts([{ geo: new THREE.BoxGeometry(1, 1, 1), color: (p, n, out) => out.copy(ruin).lerp(ruinDark, 0.25 + 0.25 * Math.sin(p.x * 9 + p.z * 7)).lerp(mossGreen, n.y > 0.9 ? 0.35 : 0) }])), solidMat, rubble, false);
  }

  // ---------------------------------------------------------------- dock, gangway, floating boardwalk and pontoon
  const wood = col(PALETTE.wood), woodDark = mix(PALETTE.wood, PALETTE.trunk, 0.6), woodPale = mix(PALETTE.wood, PALETTE.sand, 0.3), rope = mix(PALETTE.sand, PALETTE.wood, 0.35);
  const plankTone = (i) => (i % 3 === 0 ? woodPale : i % 3 === 1 ? wood : mix(PALETTE.wood, PALETTE.trunk, 0.3)).clone().multiplyScalar(0.92 + 0.14 * noise.hash(i, 4409));
  const planks = (z0, z1, step, halfWidth, topY) => {
    const parts = [];
    for (let z = z0 + step / 2, i = 0; z < z1; z += step, i++) {
      const skew = (noise.hash(i, 733) - 0.5) * 0.14;
      parts.push({ geo: new THREE.BoxGeometry(halfWidth * 2 + (i % 2 ? 0.1 : -0.06), 0.14, step * 0.88).translate(skew, topY - 0.07, z), color: plankTone(i), uv: true });
    }
    for (const side of [-1, 1]) parts.push({ geo: new THREE.BoxGeometry(0.3, 0.26, z1 - z0).translate(side * (halfWidth - 0.5), topY - 0.27, (z0 + z1) / 2), color: woodDark });
    return parts;
  };
  const woodMat = keepM(new THREE.MeshLambertMaterial({ vertexColors: true, map: woodTex }));
  const dock = add(new THREE.Mesh(keepG(mergeParts(planks(L.DOCK_Z0, L.GANG_Z0, 0.5, L.DECK_HW, L.DOCK_Y))), woodMat));
  dock.castShadow = true; dock.receiveShadow = true;
  const GANG_LEN = L.PONT_Z0 - L.GANG_Z0;
  const gangway = add(new THREE.Mesh(keepG(mergeParts(planks(0, GANG_LEN, 0.5, L.DECK_HW - 0.5, 0))), woodMat));
  gangway.position.set(0, L.DOCK_Y, L.GANG_Z0);
  gangway.castShadow = true; gangway.receiveShadow = true;

  const pontMidZ = (L.PONT_Z0 + L.PONT_Z1) / 2, pontLen = L.PONT_Z1 - L.PONT_Z0, barrel = col(PALETTE.boat), barrelDark = mix(PALETTE.boat, PALETTE.trunk, 0.5);
  const floatParts = planks(L.STRIP_Z0, L.GANG_Z0, 0.75, L.DECK_HW, 0);
  for (let x = -L.PONT_HW + 0.5, i = 0; x < L.PONT_HW; x += 1, i++) {           // pontoon boards run the long way
    floatParts.push({ geo: new THREE.BoxGeometry(pontLen, 0.16, 0.9).rotateY(Math.PI / 2).translate(x, -0.08, pontMidZ), color: plankTone(i + 5), uv: true });
  }
  floatParts.push({ geo: new THREE.BoxGeometry(L.PONT_HW * 2 - 0.4, 0.3, pontLen - 0.4).translate(0, -0.3, pontMidZ), color: woodDark });
  const drum = (p, n, out) => out.copy(barrel).lerp(barrelDark, Math.abs(((p.z + p.x) * 2.5) % 1 - 0.5) > 0.4 ? 0.7 : 0.08);
  for (const sx of [-1, 1]) for (const sz of [-1, 0, 1]) {
    floatParts.push({ geo: new THREE.CylinderGeometry(0.55, 0.55, 1.6, 12).rotateZ(Math.PI / 2).translate(sx * (L.PONT_HW - 0.3), -0.42, pontMidZ + sz * (pontLen / 2 - 1.6)), color: drum });
  }
  for (let z = L.STRIP_Z0 + 8; z < L.GANG_Z0; z += 8) for (const side of [-1, 1]) {
    floatParts.push({ geo: new THREE.CylinderGeometry(0.42, 0.42, 1.2, 10).rotateX(Math.PI / 2).translate(side * (L.DECK_HW - 0.2), -0.36, z), color: drum });
  }
  // Rope rail along the boardwalk, mooring bollards and a toe rail on the pontoon.
  const railX = L.DECK_HW - 0.14, railZ0 = L.STRIP_Z0 + 2, railZ1 = L.DOCK_Z0 - 2;
  for (const side of [-1, 1]) {
    for (let z = railZ0; z <= railZ1 + 0.01; z += 4) {
      floatParts.push({ geo: new THREE.CylinderGeometry(0.055, 0.07, 0.66, 6).translate(side * railX, 0.33, z), color: woodDark });
      if (z + 4 <= railZ1 + 0.01) floatParts.push({ geo: tube([[side * railX, 0.56, z], [side * railX, 0.4, z + 1.3], [side * railX, 0.36, z + 2], [side * railX, 0.4, z + 2.7], [side * railX, 0.56, z + 4]], [0.024, 0.024, 0.024, 0.024, 0.024], 4), color: rope });
    }
    for (const k of [-1, 0, 1]) {
      const bx = side * (L.PONT_HW - 0.42), bz = pontMidZ + k * (pontLen / 2 - 0.8);
      floatParts.push({ geo: new THREE.CylinderGeometry(0.1, 0.13, 0.4, 8).translate(bx, 0.2, bz), color: woodDark });
      floatParts.push({ geo: new THREE.CylinderGeometry(0.17, 0.15, 0.07, 8).translate(bx, 0.42, bz), color: mix(PALETTE.sentryDark, PALETTE.wood, 0.3) });
      floatParts.push({ geo: new THREE.TorusGeometry(0.16, 0.03, 4, 10).rotateX(Math.PI / 2).translate(bx, 0.12, bz), color: rope });
    }
    floatParts.push({ geo: new THREE.BoxGeometry(0.16, 0.1, pontLen - 0.3).translate(side * (L.PONT_HW - 0.1), 0.05, pontMidZ), color: woodDark });
  }
  const floatDeck = add(new THREE.Mesh(keepG(mergeParts(floatParts)), woodMat));
  floatDeck.castShadow = true; floatDeck.receiveShadow = true; floatDeck.frustumCulled = false;

  // Guide piles: tarred and weed-stained low down, rope lashings higher up, a lantern on every one.
  {
    const tar = mix(PALETTE.trunk, PALETTE.sentryDark, 0.55), weed = mix(PALETTE.grassDark, PALETTE.seaDeep, 0.4);
    const pileTone = (p, n, out) => out.copy(woodDark).lerp(tar, 1 - smoothstep(0.12, 0.3, p.y)).lerp(weed, (1 - smoothstep(0.08, 0.2, p.y)) * 0.5).multiplyScalar(0.86 + 0.14 * Math.sin(Math.atan2(p.z, p.x) * 6 + p.y * 40));
    const parts = [{ geo: new THREE.CylinderGeometry(0.22, L.PILE_R, 1, 10, 6).translate(0, 0.5, 0), color: pileTone }];
    for (const y of [0.42, 0.44, 0.78]) parts.push({ geo: new THREE.CylinderGeometry(0.262, 0.266, 0.014, 10, 1, true).translate(0, y, 0), color: rope });
    instanced(keepG(mergeParts(parts)), solidMat, piles, true);
  }
  const beacon = col(PALETTE.beacon), iron = mix(PALETTE.sentryDark, PALETTE.trunk, 0.4);
  const lanternGeo = keepG(mergeParts([
    { geo: new THREE.CylinderGeometry(0.3, 0.26, 0.07, 10).translate(0, 0.035, 0), color: iron },
    { geo: new THREE.BoxGeometry(0.2, 0.27, 0.2).translate(0, 0.21, 0), color: mix(PALETTE.beacon, 0xffffff, 0.35) },
    ...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => ({ geo: new THREE.BoxGeometry(0.035, 0.29, 0.035).translate(a * 0.115, 0.21, b * 0.115), color: iron })),
    { geo: new THREE.ConeGeometry(0.23, 0.16, 4).rotateY(Math.PI / 4).translate(0, 0.43, 0), color: iron }
  ]));
  const lanternMat = keepM(new THREE.MeshBasicMaterial({ vertexColors: true }));                 // the lit way home: unlit, so it glows at dusk
  const lanternItems = piles.map((p) => ({ x: p.x, y: p.top, z: p.z, ry: p.ry }));
  instanced(lanternGeo, lanternMat, lanternItems, false).receiveShadow = false;
  // One soft halo per lantern, all in a single draw: camera-facing points with a round falloff.
  const glowGeo = keepG(new THREE.BufferGeometry());
  glowGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(lanternItems.flatMap((p) => [p.x, p.y + 0.22, p.z])), 3));
  const glowMat = keepM(new THREE.PointsMaterial({ color: beacon, map: glowTex, size: 2.6, sizeAttenuation: true, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
  const glow = add(new THREE.Points(glowGeo, glowMat));
  glow.frustumCulled = false;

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

  // ---------------------------------------------------------------- per-frame
  let time = 0;
  const world = {
    heightAt, lineOfSight, obstacles, spawn, extraction, lootSpots, patrolRoutes, habitats,
    seaLevel: sea,
    /** Extras, not in the contract: where the summit is and where its two ramps start. */
    peak: { x: L.PEAK_X, z: L.PEAK_Z, y: terrainAt(L.PEAK_X, L.PEAK_Z), r: L.MESA_R },
    routesUp: [ramp1, ramp2].map((a) => ({ angle: a, x: L.PEAK_X + Math.cos(a) * (L.MESA_R + L.RAMP_LEN), z: L.PEAK_Z + Math.sin(a) * (L.MESA_R + L.RAMP_LEN) })),
    update(dt, t01) {
      const t = Number.isFinite(t01) ? clamp(t01, 0, 1) : 0;
      time += Number.isFinite(dt) ? dt : 0;
      sea = SEA0 + RISE * t;
      world.seaLevel = sea;
      setTide();
      uniforms.uTime.value = time;                    // drives the waves, the foam, the clouds and the wind in the leaves
      uniforms.uEye.value.copy(eye.pos);
      // Low detail: main.js turns the shadow light off on its lowest setting, and the world then also drops the
      // per-pixel ground, leaf and water detail and two thirds of the near grass, so that setting costs no more than it did.
      const lod = light.castShadow ? 1 : 0;
      uniforms.uLod.value = lod;
      if (!grassJob.active && (lod !== grassAt.lod || Math.hypot(eye.pos.x - grassAt.x, eye.pos.z - grassAt.z) > GRASS.MOVE || Math.abs(sea - grassAt.sea) > 0.25)) startGrass(eye.pos.x, eye.pos.z, lod);
      if (grassJob.active) stepGrass(eye.seen ? GRASS.ROWS : Infinity);              // with no camera (tests) the ring is filled at once
      uniforms.uAmp.value = 0.16 + 0.12 * t;

      const night = smoothstep(0.08, 1, t);           // warm dusk slides toward blue hour as the clock runs down
      tint.copy(WHITE).lerp(duskTint, night);
      scene.fog.color.copy(fogDay).multiply(tint);
      if (scene.background && scene.background.isColor) scene.background.copy(scene.fog.color);
      light.intensity = lerp(LIGHT.SUN[0], LIGHT.SUN[1], night);
      light.color.copy(sunDay).lerp(sunNight, night);
      aimSun(lerp(LIGHT.ELEVATION[0], LIGHT.ELEVATION[1], night));
      hemi.intensity = lerp(LIGHT.SKY[0], LIGHT.SKY[1], night);
      hemi.color.copy(hemiDay).lerp(hemiNight, night);
      hemi.groundColor.copy(groundDay).lerp(groundNight, night);
      fill.intensity = lerp(LIGHT.FILL[0], LIGHT.FILL[1], night);
      fill.color.copy(fillDay).lerp(fillNight, night);
      waterMat.color.copy(seaDay).lerp(seaNight, night);
      uniforms.uShallow.value.copy(shallowDay).lerp(shallowNight, night);
      uniforms.uSunFade.value = lerp(1, 0.7, night);
      placeSun(0.92 * night);
      starMat.opacity = smoothstep(0.38, 1, t) * 0.9;
      stars.visible = starMat.opacity > 0.01;
      glowMat.opacity = 0.55 + 0.1 * Math.sin(time * 2.2);
    },
    dispose() {
      for (const o of added) { scene.remove(o); if (o.isInstancedMesh) o.dispose(); if (o.isLight && o.shadow && o.shadow.map) o.shadow.dispose(); }
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      for (const t of textures) t.dispose();
      added.length = geometries.length = materials.length = textures.length = 0;
      scene.fog = prevFog ?? null;
      scene.background = prevBackground ?? null;
    }
  };
  world.update(0, 0);
  return world;
}
