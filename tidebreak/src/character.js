// A parametric human built entirely in code: smooth lofted and swept forms on a real joint
// hierarchy, dressed and styled from LOOKS in config.js, and animated from a small pose description.
// Runs headless: its two small textures are data textures, so nothing here needs a canvas or a DOM.
import * as THREE from 'three';
import { CFG, PALETTE, LOOKS, normaliseLook } from './config.js';
import { clamp, lerp, damp, smoothstep, mulberry32 } from './util.js';

const P = CFG.PLAYER;
const TAU = Math.PI * 2;
const BASE_HEIGHT = 1.8;

// Half-widths and joint offsets in metres. Lengths scale with height; widths are set per body.
const BODIES = {
  male: {
    h: 1.8, shoulder: 0.2, hip: 0.09, chestW: 0.168, chestD: 0.112, waistW: 0.138, waistD: 0.1,
    hipW: 0.158, hipD: 0.112, arm: 1, leg: 1, neck: 0.056, jaw: 1, bust: 0, hand: 1
  },
  female: {
    h: 1.72, shoulder: 0.172, hip: 0.094, chestW: 0.146, chestD: 0.102, waistW: 0.116, waistD: 0.09,
    hipW: 0.166, hipD: 0.114, arm: 0.86, leg: 0.95, neck: 0.047, jaw: 0.8, bust: 0.02, hand: 0.9
  }
};

function dims(body) {
  const b = BODIES[body] || BODIES.female, k = b.h / BASE_HEIGHT;
  const L1 = 0.442 * k, L2 = 0.437 * k, ankle = 0.08 * k;
  return {
    ...b, k, L1, L2, ankle, LL: L1 + L2,
    hipY: L1 + L2 + ankle, hipStand: ankle + (L1 + L2) * 0.992,
    hipSeat: ankle + L1 * Math.cos(SEAT.THIGH) + L2 * Math.cos(SEAT.THIGH + SEAT.KNEE),
    seatFootX: L1 * Math.sin(SEAT.THIGH) + L2 * Math.sin(SEAT.THIGH + SEAT.KNEE),
    spineY: 0.1 * k, chestY: 0.14 * k, neckY: 0.339 * k, headY: 0.062 * k, shoulderY: 0.27 * k,
    upper: 0.3 * k, fore: 0.265 * k
  };
}

/**
 * Metres per step at a horizontal speed. The player paces footsteps with this and the character
 * plants its feet with it, so the two stay in step and feet do not slide.
 */
export function strideLength(speed, mode) {
  if (mode === 'swim') return 2.2;
  if (mode === 'crouch') return 0.75;
  const v = Number.isFinite(speed) ? Math.max(0, speed) : 0;
  return lerp(0.7, 1.45, smoothstep(1, P.WALK * 0.87, v)) + 0.55 * smoothstep(P.WALK * 1.08, P.SPRINT, v);
}

// ---------------------------------------------------------------------------------------------
// Geometry helpers. Everything is a loft (stacked elliptical rings with rounded caps), a tube
// swept along a path, or an ellipsoid, so silhouettes stay smooth. Each piece carries vertex
// colours and band UVs so that every bone needs only one mesh and the whole character shares one
// material: the UV picks a row of two small data textures (colour detail, and roughness and
// metalness), which is how skin, cloth, hair, leather, metal and eyes each get their own finish.

const hex = (h) => new THREE.Color(h);
const mix = (a, b, t) => a.clone().lerp(b, t);
const dark = (c, f) => c.clone().multiplyScalar(f);
const ring = (r) => [r[0], r[1], r[2] === undefined ? r[1] : r[2], r[3] || 0, r[4] || 0];
const grow = (rings, f) => rings.map(ring).map((r) => [r[0], r[1] + f, r[2] + f, r[3], r[4]]);
const LIMB = 24, TORSO = 36;                          // segments round a limb and round the trunk
const ZAX = [0, 0, 1], XAX = [1, 0, 0];

/** A smooth (cubic Hermite) ring between R[i] and R[i + 1]; R is a list of full rings. */
function hermite(R, i, t) {
  const a = R[i], b = R[i + 1], p = R[i - 1], n = R[i + 2], h = b[0] - a[0];
  const t2 = t * t, t3 = t2 * t, out = [a[0] + h * t, 0, 0, 0, 0];
  for (let c = 1; c < 5; c += 1) {
    const dlt = b[c] - a[c], cap = 3 * Math.abs(dlt);
    const ma = clamp(p ? ((b[c] - p[c]) / ((b[0] - p[0]) || 1)) * h : dlt, -cap, cap);
    const mb = clamp(n ? ((n[c] - a[c]) / ((n[0] - a[0]) || 1)) * h : dlt, -cap, cap);
    out[c] = (2 * t3 - 3 * t2 + 1) * a[c] + (t3 - 2 * t2 + t) * ma + (-2 * t3 + 3 * t2) * b[c] + (t3 - t2) * mb;
  }
  out[1] = Math.max(0, out[1]); out[2] = Math.max(0, out[2]);
  return out;
}

/** The ring at height y, on the same smooth curve the loft draws; clamps to the nearest end outside the range. */
const fullRings = new WeakMap();                       // ring stacks are read many times while fitting hair and straps
function ringAt(rings, y) {
  let R = fullRings.get(rings);
  if (!R) { R = rings.map(ring); fullRings.set(rings, R); }
  for (let i = 1; i < R.length; i += 1) {
    const a = R[i - 1], b = R[i];
    if (y >= Math.min(a[0], b[0]) && y <= Math.max(a[0], b[0])) return hermite(R, i - 1, (y - a[0]) / ((b[0] - a[0]) || 1));
  }
  const first = R[0], last = R[R.length - 1];
  const end = Math.abs(y - first[0]) < Math.abs(y - last[0]) ? first.slice() : last.slice();
  end[0] = y;
  return end;
}

/** The part of a ring stack between two heights, top first. */
function slice(rings, y0, y1) {
  const lo = Math.min(y0, y1), hi = Math.max(y0, y1);
  const mid = rings.map(ring).filter((r) => r[0] > lo + 1e-4 && r[0] < hi - 1e-4).sort((a, b) => b[0] - a[0]);
  return [ringAt(rings, hi), ...mid, ringAt(rings, lo)];
}

/** The three rings that round off the end of a stack: f is the dome height over the end radius. */
function capOf(e, f, sign) {
  const m = Math.min(e[1], e[2]) * f * sign;
  return [[e[0] + m * 0.5, e[1] * 0.866, e[2] * 0.866, e[3], e[4]], [e[0] + m * 0.866, e[1] * 0.5, e[2] * 0.5, e[3], e[4]], [e[0] + m, 0, 0, e[3], e[4]]];
}

// Columns of the plain band: one finish each (see makeMaps).
const FINISH = ['plain', 'skin', 'leather', 'metal', 'gloss', 'rubber', 'lips', 'satin'];
const FINISH_U = Object.fromEntries(FINISH.map((name, i) => [name, (i + 0.5) / FINISH.length]));

/** UV bands of the shared textures: cloth weave at the bottom, hair streaks above it, plain finishes on top. */
function bandUV(geo, kind, height) {
  const uv = geo.attributes.uv;
  const u = FINISH_U[kind] === undefined ? FINISH_U.plain : FINISH_U[kind];
  for (let i = 0; i < uv.count; i += 1) {
    if (kind === 'cloth') uv.setXY(i, uv.getX(i), 0.02 + clamp(uv.getY(i), 0, 1) * clamp((height || 0.2) * 1.1, 0.08, 0.56));
    else if (kind === 'hair') uv.setXY(i, uv.getX(i), 0.66 + clamp(uv.getY(i), 0, 1) * 0.12);
    else uv.setXY(i, u, 0.93);
  }
  return geo;
}

function paint(geo, color) {
  const n = geo.attributes.position.count, data = new Float32Array(n * 3);
  for (let i = 0; i < n; i += 1) { data[i * 3] = color.r; data[i * 3 + 1] = color.g; data[i * 3 + 2] = color.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(data, 3));
  return geo;
}

/**
 * The skin over a stack of cross-sections. Each row is { c, N, B, rN, rB, key }: a centre, two unit
 * axes and a radius along each; the first and last rows are the poles. Options as for loft().
 */
function shell(rows, o, height) {
  const segs = o.segs, p = o.p || 1, n = rows.length, row = segs + 1, count = n * row;
  const pos = new Float32Array(count * 3), uv = new Float32Array(count * 2), colour = new Float32Array(count * 3);
  const isFn = typeof o.col === 'function';
  for (let i = 0; i < n; i += 1) {
    const r = rows[i], c = r.c, N = r.N, B = r.B;
    for (let j = 0; j <= segs; j += 1) {
      const ang = ((j % segs) / segs) * TAU, s0 = Math.sin(ang), c0 = Math.cos(ang);
      const s = (p === 1 ? s0 : Math.sign(s0) * Math.abs(s0) ** p) * r.rB, q = (p === 1 ? c0 : Math.sign(c0) * Math.abs(c0) ** p) * r.rN;
      const v = i * row + j;
      pos[v * 3] = c[0] + B[0] * s + N[0] * q; pos[v * 3 + 1] = c[1] + B[1] * s + N[1] * q; pos[v * 3 + 2] = c[2] + B[2] * s + N[2] * q;
      uv[v * 2] = j / segs; uv[v * 2 + 1] = i / (n - 1);
      const cl = isFn ? o.col(s0, c0, r.key) : o.col;
      colour[v * 3] = cl.r; colour[v * 3 + 1] = cl.g; colour[v * 3 + 2] = cl.b;
    }
  }
  if (o.warp) for (let v = 0; v < count; v += 1) o.warp(pos, v * 3);
  const index = new Uint16Array((n - 1) * segs * 6);
  let q = 0;
  for (let i = 0; i < n - 1; i += 1) {
    for (let j = 0; j < segs; j += 1) {
      const v0 = i * row + j, v1 = v0 + 1, v2 = v0 + row + 1, v3 = v0 + row;
      index[q] = v0; index[q + 1] = v1; index[q + 2] = v2; index[q + 3] = v0; index[q + 4] = v2; index[q + 5] = v3;
      q += 6;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(colour, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.computeVertexNormals();
  // Close the seam and the poles so smooth shading shows no line or pinch.
  const nor = geo.attributes.normal;
  for (let i = 0; i < n; i += 1) {
    const v0 = i * row, v1 = v0 + segs;
    if (i === 0 || i === n - 1) {
      const c = rows[i].c, step = i === 0 ? 1 : -1;
      let x = 0, y = 0, z = 0;
      for (let m = i + step; m >= 0 && m < n; m += step) {
        x = c[0] - rows[m].c[0]; y = c[1] - rows[m].c[1]; z = c[2] - rows[m].c[2];
        if (x * x + y * y + z * z > 1e-12) break;
      }
      let l = Math.hypot(x, y, z);
      if (l < 1e-6) { x = 0; y = -step; z = 0; l = 1; }
      for (let j = 0; j <= segs; j += 1) nor.setXYZ(v0 + j, x / l, y / l, z / l);
      continue;
    }
    const x = nor.getX(v0) + nor.getX(v1), y = nor.getY(v0) + nor.getY(v1), z = nor.getZ(v0) + nor.getZ(v1);
    const l = Math.hypot(x, y, z) || 1;
    nor.setXYZ(v0, x / l, y / l, z / l); nor.setXYZ(v1, x / l, y / l, z / l);
  }
  return bandUV(geo, o.kind, height);
}

/**
 * Rings are [y, rx, rz = rx, cz = 0, cx = 0]. Options: segs, sub (smooth rings drawn per ring given),
 * p (below 1 squares the section), capA and capB (dome height as a fraction of the end radius, first
 * and last ring as given), col (a Color, or (sin, cos, y) => Color where sin is +right and cos is
 * +back), kind, warp((positions, offset) => void, to sculpt the surface before it is shaded).
 */
function loft(rings, o = {}) {
  let R = rings.map(ring);
  let capA = o.capA === undefined ? 0.5 : o.capA, capB = o.capB === undefined ? 0.5 : o.capB;
  if (R[R.length - 1][0] < R[0][0]) { R = R.slice().reverse(); const t = capA; capA = capB; capB = t; }
  const sub = o.sub || (R.length > 2 ? 2 : 1);
  if (sub > 1 && R.length > 2) {
    const S = [];
    for (let i = 0; i < R.length - 1; i += 1) for (let s = 0; s < sub; s += 1) S.push(s ? hermite(R, i, s / sub) : R[i]);
    S.push(R[R.length - 1]);
    R = S;
  }
  const a = R[0], b = R[R.length - 1];
  const all = [...capOf(a, capA, -1).reverse(), ...R, ...capOf(b, capB, 1)];
  const rows = all.map((r) => ({ c: [r[4], r[0], r[3]], N: ZAX, B: XAX, rN: r[2], rB: r[1], key: r[0] }));
  return shell(rows, { segs: o.segs || 14, p: o.p, col: o.col, kind: o.kind, warp: o.warp }, b[0] - a[0]);
}

/**
 * A tube swept along a path of [x, y, z, rN, rB = rN]. rN is the half-size towards `ref` (a vector,
 * or (point, t) => vector; the part of it square to the path is used) and rB the half-size across,
 * so a flat ribbon lies on a surface when ref is that surface's normal. Options: segs, sub, capA,
 * capB (as a fraction of the end radius), col (a Color or (sin, cos, t) => Color, t along 0..1), kind.
 */
function tube(pts, o = {}) {
  let P = pts.map((q) => [q[0], q[1], q[2], q[3], q[4] === undefined ? q[3] : q[4]]);
  const sub = o.sub || 2;
  if (sub > 1 && P.length > 2) {
    const S = [];
    for (let i = 0; i < P.length - 1; i += 1) {
      const p0 = P[Math.max(0, i - 1)], p1 = P[i], p2 = P[i + 1], p3 = P[Math.min(P.length - 1, i + 2)];
      for (let s = 0; s < sub; s += 1) {
        const t = s / sub, t2 = t * t, t3 = t2 * t;
        S.push(s ? p1.map((_, c) => 0.5 * (2 * p1[c] + (p2[c] - p0[c]) * t + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t2 + (3 * p1[c] - p0[c] - 3 * p2[c] + p3[c]) * t3)) : p1);
      }
    }
    S.push(P[P.length - 1]);
    P = S;
  }
  const n = P.length, len = [0];
  for (let i = 1; i < n; i += 1) len.push(len[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1], P[i][2] - P[i - 1][2]));
  const total = len[n - 1] || 1e-6, rows = [];
  let last = null;
  for (let i = 0; i < n; i += 1) {
    const a = P[Math.max(0, i - 1)], b = P[Math.min(n - 1, i + 1)], pt = P[i];
    let tx = b[0] - a[0], ty = b[1] - a[1], tz = b[2] - a[2];
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    const ref = typeof o.ref === 'function' ? o.ref(pt, len[i] / total) : (o.ref || [0, 0, -1]);
    const along = ref[0] * tx + ref[1] * ty + ref[2] * tz;
    let nx = ref[0] - tx * along, ny = ref[1] - ty * along, nz = ref[2] - tz * along, nl = Math.hypot(nx, ny, nz);
    if (nl < 1e-5) {
      if (last) { nx = last[0]; ny = last[1]; nz = last[2]; }
      else if (Math.abs(ty) < 0.9) { nx = -tx * ty; ny = 1 - ty * ty; nz = -tz * ty; }
      else { nx = 1 - tx * tx; ny = -ty * tx; nz = -tz * tx; }
      nl = Math.hypot(nx, ny, nz) || 1;
    }
    nx /= nl; ny /= nl; nz /= nl;
    last = [nx, ny, nz];
    rows.push({ c: [pt[0], pt[1], pt[2]], T: [tx, ty, tz], N: last, B: [ty * nz - tz * ny, tz * nx - tx * nz, tx * ny - ty * nx], rN: Math.max(1e-4, pt[3]), rB: Math.max(1e-4, pt[4]), key: len[i] / total });
  }
  const end = (r, f, sign) => [0.5, 0.866, 1].map((h, i) => {
    const m = Math.min(r.rN, r.rB) * f * h * sign, w = [0.866, 0.5, 0][i];
    return { c: [r.c[0] + r.T[0] * m, r.c[1] + r.T[1] * m, r.c[2] + r.T[2] * m], N: r.N, B: r.B, rN: r.rN * w, rB: r.rB * w, key: r.key };
  });
  const capA = o.capA === undefined ? 1 : o.capA, capB = o.capB === undefined ? 1 : o.capB;
  const all = [...end(rows[0], capA, -1).reverse(), ...rows, ...end(rows[n - 1], capB, 1)];
  const geo = shell(all, { segs: o.segs || 8, p: o.p, col: o.col, kind: o.kind }, total);
  if (o.kind === 'hair') {
    // A lock is a few centimetres round, so it takes a narrow slice of the streak texture, and each
    // lock starts somewhere else in it: strands a lock wide, not a blur of hundreds.
    const uv = geo.attributes.uv, shift = Math.abs(Math.sin(P[0][0] * 91.7 + P[0][1] * 47.3 + P[0][2] * 73.1 + n)) * 0.83;
    const span = clamp(Math.max(P[0][3], P[0][4], P[n >> 1][3], P[n >> 1][4]) * 9, 0.05, 0.4);
    for (let i = 0; i < uv.count; i += 1) uv.setX(i, shift + uv.getX(i) * span);
  }
  return geo;
}

/** An ellipsoid at (x, y, z). */
function ball(rx, ry, rz, x, y, z, color, kind, ws = 12, hs = 8) {
  const geo = new THREE.SphereGeometry(1, ws, hs);
  geo.scale(rx, ry, rz);
  geo.translate(x, y, z);
  return bandUV(paint(geo, color), kind, ry * 2);
}

/** A rounded box, w along x, h along y, d along z, centred at (x, y, z). */
function pad(w, h, d, x, y, z, color, kind) {
  const geo = loft([[-h / 2, w / 2, d / 2], [h / 2, w / 2, d / 2]], { segs: 16, p: 0.5, capA: 0.3, capB: 0.3, col: color, kind });
  geo.translate(x, y, z);
  return geo;
}

/** One indexed geometry from many; the pieces are disposed. */
function merge(pieces) {
  let verts = 0, tris = 0;
  for (const g of pieces) { verts += g.attributes.position.count; tris += g.index.count; }
  const pos = new Float32Array(verts * 3), nor = new Float32Array(verts * 3), col = new Float32Array(verts * 3);
  const uv = new Float32Array(verts * 2), index = verts > 65535 ? new Uint32Array(tris) : new Uint16Array(tris);
  let vo = 0, io = 0;
  for (const g of pieces) {
    const n = g.attributes.position.count;
    pos.set(g.attributes.position.array.subarray(0, n * 3), vo * 3);
    nor.set(g.attributes.normal.array.subarray(0, n * 3), vo * 3);
    col.set(g.attributes.color.array.subarray(0, n * 3), vo * 3);
    uv.set(g.attributes.uv.array.subarray(0, n * 2), vo * 2);
    const src = g.index.array;
    for (let i = 0; i < src.length; i += 1) index[io + i] = src[i] + vo;
    vo += n; io += src.length;
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  return geo;
}

// Roughness and metalness of each finish in the plain band, in FINISH order.
const ROUGH = [0.72, 0.52, 0.46, 0.34, 0.07, 0.92, 0.3, 0.4];
const METAL = [0, 0, 0, 0.85, 0, 0, 0, 0];
const MAP_SIZE = 256;
let mapPixels = null;

/**
 * Pixels for the two shared textures, made once: a colour map (cloth weave, hair streaks, white
 * elsewhere, so plain colours are untouched) and a surface map with roughness in green and
 * metalness in blue. Plain typed arrays, so this runs with no canvas and no DOM.
 */
function makeMaps() {
  if (mapPixels) return mapPixels;
  const S = MAP_SIZE, colour = new Uint8Array(S * S * 4), surface = new Uint8Array(S * S * 4), rng = mulberry32(977);
  const streak = Array.from({ length: S }, () => rng());
  for (let y = 0; y < S; y += 1) {
    const v = (y + 0.5) / S;
    for (let x = 0; x < S; x += 1) {
      let g = 255, rough = 0.7, metal = 0;
      if (v < 0.61) {
        const over = ((x >> 1) + (y >> 1)) % 2 === 0;
        const thread = over ? (x % 2 === 0 ? 1 : 0.55) : (y % 2 === 0 ? 0.8 : 0.3);
        const mottle = Math.sin((x / S) * TAU * 3 + 1.3) * Math.sin((y / S) * TAU * 4 + 0.4) + 0.6 * Math.sin((x / S) * TAU * 7 + (y / S) * TAU * 5);
        g = 226 + 24 * thread + 5 * mottle + 4 * (rng() - 0.5);
        rough = 0.97 - 0.1 * thread + 0.015 * mottle;
      } else if (v < 0.81) {
        const sA = streak[x], sB = streak[(x + 1) % S], sC = streak[(x + S - 1) % S], lock = 0.5 * sA + 0.25 * sB + 0.25 * sC;
        g = 208 + 44 * lock + 3 * (rng() - 0.5);
        rough = 0.62 - 0.3 * lock;                         // the lighter strands are the glossy ones
      } else {
        const column = Math.min(FINISH.length - 1, Math.floor((x / S) * FINISH.length));
        rough = ROUGH[column]; metal = METAL[column];
      }
      const i = (y * S + x) * 4, c = clamp(Math.round(g), 0, 255);
      colour[i] = c; colour[i + 1] = c; colour[i + 2] = c; colour[i + 3] = 255;
      surface[i] = 255; surface[i + 1] = clamp(Math.round(rough * 255), 0, 255); surface[i + 2] = Math.round(metal * 255); surface[i + 3] = 255;
    }
  }
  mapPixels = { colour, surface };
  return mapPixels;
}

function makeTexture(pixels, srgb) {
  const tex = new THREE.DataTexture(pixels, MAP_SIZE, MAP_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------------------------
// The body, the outfits and the hair. Returns { boneName: [geometry, ...] } plus pivots.

// The pistol: where it sits in the hand and on the thigh, and how the arms handle it.
const GUN = {
  RAKE: 0.22,                       // grip angle, radians
  HOLSTER_AFTER: 3.5,               // seconds without aiming, firing or reloading before it is put away
  MUZZLE: [0, 0.008, -0.142],       // barrel tip in gun space
  HAND: [-0.012, -0.107, -0.048],   // gun origin in the right hand's space (times hand scale)
  HOLSTER_Y: -0.12, HOLSTER_TURN: 0.8,   // down the thigh, and how far round towards the back (radians)
  REACH_ONE: 0.93, REACH_TWO: 0.9,  // share of the arm's length used when aiming with one hand, or two
  KICK_PITCH: 0.24, KICK_BACK: 0.05 // muzzle flip (radians) and slide back (metres) at the peak of a shot
};

// Sitting in a vehicle: thigh and knee angles (radians), how far the back leans, and where the
// hands go relative to each shoulder (in chest space, times body scale).
const SEAT = { THIGH: 1.4, KNEE: -0.85, LEAN: 0.16, FOOT: 0.15, SPLAY: 0.07, HAND: [0.035, -0.2, -0.36], STEER: 0.09 };

const OLIVE = 0x7b7348, IRIS = 0x6a4a2c, STEEL = 0x9a9ca3, ROSE = 0xb9494c;   // pack canvas, eyes, buckles, lips

const HEAD_CENTRE = [0.122, 0.012];                   // y, z of the hair cap centre in head space
const HEAD_SQUASH = 0.88;                             // the head is modelled a little tall, then set to 7.5 heads
function headRings(jaw) {
  return [
    [-0.018, 0.026 * jaw, 0.03, -0.05], [0, 0.05 * jaw, 0.062, -0.028], [0.035, 0.066 * (0.4 + 0.6 * jaw), 0.084, -0.012],
    [0.08, 0.076, 0.095, -0.002], [0.125, 0.08, 0.1, 0.004], [0.17, 0.076, 0.096, 0.008],
    [0.2, 0.06, 0.078, 0.008], [0.218, 0.036, 0.048, 0.008]
  ];
}

function buildParts(look, d) {
  const k = d.k, parts = {};
  const add = (bone, geo) => { (parts[bone] || (parts[bone] = [])).push(geo); return geo; };
  const find = (key) => LOOKS[key].find((o) => o.id === look[key]);
  const skin = hex(find('skin').color), hairC = hex(find('hairColor').color);
  const pri = hex(find('outfitColor').primary), sec = hex(find('outfitColor').secondary);
  const white = hex(PALETTE.player), leather = hex(PALETTE.trunk), gear = dark(hex(PALETTE.sentryDark), 0.6);
  const canvas = hex(OLIVE), steel = hex(STEEL);
  const id = look.outfit, female = look.body === 'female';

  // --- outfit description ---
  const O = {
    explorer: { top: pri, tf: 0.012, sleeve: 'rolled', sf: 0.012, hem: 0, legs: sec, lf: 0.014, shoe: 'boots', shoeCol: dark(mix(sec, leather, 0.65), 0.75) },
    islander: { top: pri, tf: 0.02, sleeve: 'short', sf: 0.02, hem: 0.075, legs: sec, lf: 0.022, shorts: -0.25, shoe: 'sandals', shoeCol: dark(leather, 0.8) },
    diver: { top: (s) => (Math.abs(s) > 0.8 ? pri : sec), tf: 0.004, sleeve: 'long', sf: 0.004, hem: 0, legs: sec, lf: 0.004, shoe: 'booties', shoeCol: dark(sec, 0.6) },
    street: { top: pri, tf: 0.024, sleeve: 'long', sf: 0.02, hem: 0.06, legs: sec, lf: 0.02, shoe: 'trainers', shoeCol: white },
    tactical: { top: mix(sec, hex(PALETTE.rock), 0.3), tf: 0.01, sleeve: 'long', sf: 0.01, hem: 0, legs: sec, lf: 0.016, shoe: 'boots', shoeCol: gear, glove: gear },
    drifter: { top: null, tf: 0.03, sleeve: 'long', sf: 0.022, hem: 0, legs: sec, lf: 0.014, shoe: 'shoes', shoeCol: dark(leather, 0.6) },
    runner: { top: pri, tf: 0.008, sleeve: 'short', sf: 0.011, hem: 0, crop: 0.08, legs: sec, lf: 0.011, shorts: -0.17, shoe: 'sandals', shoeCol: dark(leather, 0.62), glove: gear, fingerless: true }
  }[id];
  const tee = mix(sec, white, 0.72);
  if (id === 'drifter') O.top = (s, c) => (c < -0.82 ? tee : c < -0.7 ? dark(pri, 0.75) : pri);
  const armCol = (side) => (id === 'diver' ? (s) => (side * s > 0.8 ? pri : sec) : id === 'drifter' ? pri : typeof O.top === 'function' ? pri : O.top);
  const legCol = (side) => (id === 'diver' ? (s) => (side * s > 0.8 ? pri : sec) : id === 'street' ? (s) => (side * s > 0.9 ? white : sec) : O.legs);
  const hipCol = id === 'diver' ? (s) => (Math.abs(s) > 0.86 ? pri : sec) : id === 'street' ? (s) => (Math.abs(s) > 0.95 ? white : sec) : O.legs;
  const tf = O.tf, lf = O.lf, sf = O.sf;
  let holsterR = 0.11;
  /** Front surface (z, negative) of a squared loft at height y and offset x; the back surface when `back` is set. */
  const surface = (rings, p) => (y, x, back) => {
    const r = ringAt(rings, y), e = 2 / p;
    const dz = r[2] * Math.max(0, 1 - Math.min(1, Math.abs((x - r[4]) / r[1])) ** e) ** (1 / e);
    return back ? r[3] + dz : r[3] - dz;
  };
  /** Turns a piece built at the origin, facing -Z, to lie on a front surface at (x, y), `proud` metres out. */
  const mount = (geo, surf, x, y, proud) => {
    const e = 0.006, a = Math.atan2(surf(y, x + e) - surf(y, x - e), 2 * e);
    geo.rotateY(-a);
    geo.translate(x + Math.sin(a) * proud, y, surf(y, x) - Math.cos(a) * proud);
    return geo;
  };

  // --- pelvis ---
  const pelvisRings = [
    [-0.095 * k, d.hipW * 0.5, d.hipD * 0.7, 0.004], [-0.05 * k, d.hipW * 0.94, d.hipD, 0.01], [0, d.hipW, d.hipD * 1.02, 0.012],
    [0.06 * k, lerp(d.hipW, d.waistW, 0.55), lerp(d.hipD, d.waistD, 0.5), 0.006], [0.125 * k, d.waistW, d.waistD, 0]
  ];
  const pelvisG = grow(pelvisRings, lf), pelvisZ = surface(pelvisG, 0.85);
  add('pelvis', loft(pelvisG, { segs: TORSO, sub: 3, p: 0.85, col: hipCol, kind: 'cloth' }));

  // --- abdomen (on the spine joint) and chest ---
  const abdomen = [
    [0.17 * k, d.chestW * 0.97, d.chestD * 0.97], [0.1 * k, lerp(d.waistW, d.chestW, 0.55), lerp(d.waistD, d.chestD, 0.5)],
    [0.03 * k, d.waistW, d.waistD], [-0.05 * k, d.waistW * 1.01, d.waistD]
  ];
  if (O.hem) {
    abdomen.push([-0.08 * k, lerp(d.waistW, d.hipW, 0.7), lerp(d.waistD, d.hipD, 0.7), 0.006]);
    abdomen.push([-(0.08 + O.hem) * k, d.hipW + 0.008, d.hipD + 0.008, 0.011]);
  }
  if (O.crop) {
    // A cropped top: the midriff is bare between its hem and the waistband.
    add('spine', loft(abdomen, { segs: TORSO, sub: 3, p: 0.85, col: skin, kind: 'skin', capA: 0.2, capB: 0.05 }));
    const top = grow(slice(abdomen, 0.17 * k, O.crop * k), tf), hem = top[top.length - 1];
    hem[1] += 0.004; hem[2] += 0.005;
    add('spine', loft(top, { segs: TORSO, sub: 3, p: 0.85, col: O.top, kind: 'cloth', capA: 0.2, capB: 0.05 }));
    add('spine', loft([[O.crop * k + 0.016, hem[1] + 0.002, hem[2] + 0.002], [O.crop * k, hem[1] + 0.003, hem[2] + 0.003]], { segs: TORSO, p: 0.85, col: dark(pri, 0.86), kind: 'cloth', capA: 0.3, capB: 0.3 }));
  } else {
    add('spine', loft(grow(abdomen, tf), { segs: TORSO, sub: 3, p: 0.85, col: O.top, kind: 'cloth', capA: 0.2, capB: 0.05 }));
  }
  const chestRings = [
    [-0.05 * k, lerp(d.waistW, d.chestW, 0.5), lerp(d.waistD, d.chestD, 0.5), 0],
    [0.03 * k, d.chestW * 0.98, d.chestD + d.bust * 0.4, -d.bust * 0.4],
    [0.11 * k, d.chestW * 1.02, d.chestD * 1.03 + d.bust * 0.7, -0.004 - d.bust * 0.7],
    [0.19 * k, d.chestW * 1.04, d.chestD + d.bust * 0.2, -d.bust * 0.2],
    [0.25 * k, d.shoulder * 0.97, d.chestD * 0.86, 0.004], [0.295 * k, d.shoulder * 0.6, d.chestD * 0.62, 0.008],
    [0.33 * k, d.neck * 1.3, d.neck * 1.25, 0.004]
  ];
  const chestG = grow(chestRings, tf);
  add('chest', loft(chestG, { segs: TORSO, sub: 3, p: 0.85, col: O.top, kind: 'cloth', capA: 0.2, capB: 0.2 }));
  const chestZ = surface(chestG, 0.85), bellyZ = surface(grow(abdomen, tf), 0.85);
  add('chest', loft([[0.3 * k, d.neck * 1.06, d.neck * 1.06, 0.004], [0.37 * k, d.neck, d.neck, -0.004], [0.43 * k, d.neck * 0.98, d.neck, -0.012]], { segs: LIMB, sub: 3, col: skin, kind: 'skin', capA: 0, capB: 0.3 }));

  // --- arms, legs, hands, feet ---
  const ar = d.arm, lg = d.leg;
  const upper = [[0.04 * k, 0.036 * ar], [0, 0.05 * ar], [-0.09 * k, 0.046 * ar], [-0.2 * k, 0.04 * ar], [-d.upper, 0.037 * ar]];
  const fore = [[0.025 * k, 0.036 * ar], [-0.05 * k, 0.04 * ar], [-0.15 * k, 0.034 * ar], [-d.fore, 0.026 * ar]];
  const thigh = [[0.045 * k, 0.066 * lg], [0, 0.082 * lg], [-0.13 * k, 0.078 * lg], [-0.3 * k, 0.062 * lg], [-d.L1, 0.053 * lg]];
  const shin = [[0.03 * k, 0.05 * lg], [-0.03 * k, 0.052 * lg], [-0.13 * k, 0.054 * lg, 0.054 * lg, 0.008], [-0.3 * k, 0.04 * lg, 0.04 * lg, 0.003], [-d.L2, 0.034 * lg]];
  const hs = k * d.hand;
  const bare = { segs: LIMB, sub: 3, col: skin, kind: 'skin' };
  const sleeve = (col) => ({ segs: LIMB, sub: 3, col, kind: 'cloth' });

  /**
   * A hand hanging from the wrist: a palm, four fingers with a relaxed curl towards the palm and a
   * thumb. The palm faces the body (-X on the right hand). `cover` is a glove colour or null, and a
   * fingerless glove leaves the fingers bare.
   */
  const hand = (S, side, cover, fingerless) => {
    const ps = -side, bone = `hand${S}`;
    const palmCol = cover || skin, palmKind = cover ? 'leather' : 'skin';
    const digitCol = cover && !fingerless ? cover : skin, digitKind = cover && !fingerless ? 'leather' : 'skin';
    const H = (v) => v * hs;
    add(bone, loft([[H(0.008), H(0.0135), H(0.022)], [H(-0.03), H(0.0155), H(0.034), H(-0.002)], [H(-0.07), H(0.0148), H(0.041), H(-0.003)], [H(-0.099), H(0.0115), H(0.039), H(-0.003)]],
      { segs: 14, sub: 3, p: 0.8, col: palmCol, kind: palmKind, capA: 0.4, capB: 0.5 }));
    // index to little finger: z along the knuckles, length, radius
    for (const [z, L, r] of [[-0.031, 0.078, 0.0083], [-0.0105, 0.087, 0.0087], [0.0095, 0.08, 0.0082], [0.0275, 0.063, 0.0072]]) {
      const bend = [0.1, 0.34, 0.62], share = [0.42, 0.32, 0.26], pts = [[0, H(-0.092), H(z), H(r)]];
      let x = 0, y = -0.092;
      for (let j = 0; j < 3; j += 1) {
        x += Math.sin(bend[j]) * L * share[j]; y -= Math.cos(bend[j]) * L * share[j];
        pts.push([H(x) * ps, H(y), H(z * (1 - 0.03 * (j + 1))), H(r * [0.96, 0.88, 0.74][j])]);
      }
      add(bone, tube(pts, { segs: 8, sub: 3, ref: ZAX, col: digitCol, kind: digitKind, capA: 0.6, capB: 1 }));
    }
    add(bone, ball(H(0.012), H(0.024), H(0.015), H(0.005) * ps, H(-0.04), H(-0.027), palmCol, palmKind, 10, 7));
    add(bone, tube([[H(0.004) * ps, H(-0.034), H(-0.036), H(0.0118)], [H(0.011) * ps, H(-0.058), H(-0.05), H(0.0106)], [H(0.019) * ps, H(-0.082), H(-0.056), H(0.0096)], [H(0.026) * ps, H(-0.101), H(-0.055), H(0.0078)]],
      { segs: 8, sub: 3, ref: ZAX, col: digitCol, kind: digitKind, capA: 0.6, capB: 1 }));
    if (fingerless) {
      // the glove stops at the first knuckle, with a guard across the back of the hand
      add(bone, loft([[H(-0.093), H(0.0128), H(0.0405), H(-0.003)], [H(-0.106), H(0.0122), H(0.0395), H(-0.003)]], { segs: 14, p: 0.8, col: dark(cover, 0.8), kind: 'leather', capA: 0.2, capB: 0.2 }));
      add(bone, pad(H(0.008), H(0.046), H(0.056), H(-0.0145) * ps, H(-0.056), H(-0.002), dark(cover, 1.5), 'rubber'));
    }
  };

  /** A foot along -Z with its sole on the ground plane of the ankle joint. */
  const foot = (color, kind, sx = 1, sy = 1, sz = 1) => {
    const g = loft([[0, 0.03, 0.03, 0.036], [0.05, 0.04, 0.042, 0.042], [0.12, 0.044, 0.036, 0.036], [0.2, 0.047, 0.024, 0.024], [0.255, 0.036, 0.016, 0.016]],
      { segs: 16, sub: 3, col: color, kind, capA: 0.6, capB: 0.6 });
    g.rotateX(-Math.PI / 2);
    g.scale(sx * k, sy * k, sz * k);
    g.translate(0, -d.ankle, 0.065 * k);
    return g;
  };

  for (const side of [-1, 1]) {
    const S = side < 0 ? 'L' : 'R', ac = armCol(side), lc = legCol(side);
    // arms
    if (O.sleeve === 'long') {
      add(`upper${S}`, loft(grow(upper, sf), sleeve(ac)));
      add(`fore${S}`, loft(grow(fore, sf * 0.85), sleeve(ac)));
    } else {
      const end = O.sleeve === 'short' ? -0.14 * k : -0.25 * k;
      add(`upper${S}`, loft(upper, bare));
      add(`upper${S}`, loft(grow(slice(upper, 0.04 * k, end), sf), { ...sleeve(ac), capB: 0.1 }));
      add(`fore${S}`, loft(fore, bare));
      if (O.sleeve === 'rolled' || id === 'runner') {
        const r = ringAt(upper, end)[1] + sf, cuff = id === 'runner' ? 0.0045 : 0.012;
        add(`upper${S}`, loft([[end + 0.03 * k, r + 0.004], [end + 0.012 * k, r + cuff], [end - 0.008 * k, r + 0.004]], { segs: LIMB, col: dark(pri, 0.82), kind: 'cloth', capA: 0.2, capB: 0.2 }));
      }
    }
    hand(S, side, O.glove || null, !!O.fingerless);
    // legs
    if (O.shorts) {
      add(`thigh${S}`, loft(thigh, bare));
      const leg = grow(slice(thigh, 0.045 * k, O.shorts * k), lf);
      const flare = id === 'runner' ? 0.003 : 0.008;
      leg[leg.length - 1][1] += flare; leg[leg.length - 1][2] += flare;
      add(`thigh${S}`, loft(leg, { ...sleeve(lc), capB: 0.05 }));
      add(`shin${S}`, loft(shin, bare));
    } else {
      add(`thigh${S}`, loft(grow(thigh, lf), sleeve(lc)));
      add(`shin${S}`, loft(grow(shin, lf * (id === 'street' ? 0.8 : 1)), sleeve(lc)));
    }
    // feet
    const shaft = (top, extra, color, kind) => add(`shin${S}`, loft(grow(slice(shin, -d.L2 + top * k, -d.L2), lf + extra), { segs: LIMB, col: color, kind, capA: 0.15, capB: 0.3 }));
    if (O.shoe === 'boots') {
      add(`foot${S}`, foot(O.shoeCol, 'leather', 1.16, 1.1, 1.1));
      add(`foot${S}`, foot(dark(O.shoeCol, 0.6), 'rubber', 1.22, 0.26, 1.13));
      shaft(id === 'tactical' ? 0.2 : 0.15, 0.012, O.shoeCol, 'leather');
    } else if (O.shoe === 'sandals') {
      add(`foot${S}`, foot(skin, 'skin'));
      for (let t = 0; t < 5; t += 1) {
        // toes, the big one on the inside
        const r = (0.0125 - 0.0017 * t) * k;
        add(`foot${S}`, ball(r, r * 0.82, r * 1.5, -side * (0.03 - 0.0155 * t) * k, -d.ankle + r * 0.86 + 0.002 * k, -(0.193 - 0.0075 * t) * k, skin, 'skin', 8, 6));
      }
      add(`foot${S}`, foot(O.shoeCol, 'rubber', 1.12, 0.2, 1.05));
      add(`foot${S}`, pad(0.1 * k, 0.014 * k, 0.03 * k, 0, -d.ankle + 0.062 * k, -0.07 * k, sec, 'cloth'));
      add(`foot${S}`, pad(0.105 * k, 0.012 * k, 0.026 * k, 0, -d.ankle + 0.04 * k, -0.14 * k, sec, 'cloth'));
      if (id === 'runner') {
        // an ankle strap and a heel strap hold the sandal on for running
        add(`foot${S}`, loft([[0.014 * k, 0.04 * lg], [-0.01 * k, 0.041 * lg]], { segs: 16, col: sec, kind: 'cloth', capA: 0.3, capB: 0.3 }));
        add(`foot${S}`, pad(0.07 * k, 0.05 * k, 0.012 * k, 0, -d.ankle + 0.04 * k, 0.062 * k, sec, 'cloth'));
      }
    } else if (O.shoe === 'trainers') {
      add(`foot${S}`, foot(O.shoeCol, 'plain', 1.15, 1.08, 1.1));
      add(`foot${S}`, foot(pri, 'rubber', 1.22, 0.3, 1.14));
      shaft(0.05, 0.004, dark(sec, 0.75), 'cloth');
    } else if (O.shoe === 'booties') {
      add(`foot${S}`, foot(O.shoeCol, 'rubber', 1.06, 1.04, 1.04));
      shaft(0.06, 0.004, pri, 'rubber');
    } else {
      add(`foot${S}`, foot(O.shoeCol, 'leather', 1.12, 1.04, 1.1));
      add(`foot${S}`, foot(dark(O.shoeCol, 0.55), 'rubber', 1.17, 0.22, 1.13));
    }

    // --- per-side outfit details ---
    const thighR = 0.074 * lg + lf;
    if (side > 0) {
      // Thigh holster for the pistol: a shell and the strap that holds it. It sits round towards
      // the back of the leg, where a hanging hand and a swinging arm do not pass through it.
      const sr = ringAt(thigh, -0.13 * k)[1] + lf + 0.005, shell = pad(0.024, 0.15 * k, 0.074, 0, 0, 0, gear, 'leather');
      shell.rotateY(-GUN.HOLSTER_TURN);
      shell.translate((thighR + 0.008) * Math.cos(GUN.HOLSTER_TURN), -0.2 * k, (thighR + 0.008) * Math.sin(GUN.HOLSTER_TURN));
      add(`thigh${S}`, shell);
      add(`thigh${S}`, loft([[-0.118 * k, sr], [-0.142 * k, sr]], { segs: LIMB, col: gear, kind: 'leather', capA: 0.15, capB: 0.15 }));
      holsterR = thighR + 0.023;
    }
    if (id === 'explorer' || id === 'tactical') {
      const pc = dark(sec, id === 'explorer' ? 0.86 : 0.8);
      add(`thigh${S}`, pad(0.034, 0.12 * k, 0.1, side * (thighR + 0.004), -0.21 * k, 0, pc, 'cloth'));
      add(`thigh${S}`, pad(0.038, 0.03 * k, 0.106, side * (thighR + 0.005), -0.16 * k, 0, dark(pc, 0.85), 'cloth'));
    }
    if (id === 'tactical') {
      add(`shin${S}`, ball(0.052 * lg, 0.062 * k, 0.03, 0, 0.005 * k, -(0.046 * lg + lf), gear, 'rubber', 12, 8));
      add('chest', ball(0.03, 0.035, 0.1, side * d.shoulder * 0.6, 0.292 * k, 0, dark(pri, 0.8), 'cloth', 10, 7));
    }
    if (id === 'diver') {
      add(`shin${S}`, pad(0.07 * lg, 0.07 * k, 0.02, 0, 0.0, -(0.05 * lg + lf), pri, 'cloth'));
      add(`fore${S}`, loft(grow(slice(fore, -d.fore + 0.03 * k, -d.fore), sf + 0.004), { segs: LIMB, col: pri, kind: 'cloth', capA: 0.2, capB: 0.3 }));
    }
    if (id === 'street' || id === 'drifter') {
      add(`fore${S}`, loft(grow(slice(fore, -d.fore + 0.035 * k, -d.fore), sf + 0.006), { segs: LIMB, col: dark(pri, 0.8), kind: 'cloth', capA: 0.25, capB: 0.3 }));
    }
    if (id === 'street') {
      add(`shin${S}`, loft(grow(slice(shin, -d.L2 + 0.09 * k, -d.L2 + 0.04 * k), lf + 0.006), { segs: LIMB, col: dark(sec, 0.78), kind: 'cloth', capA: 0.3, capB: 0.3 }));
      add('chest', loft([[0.3 * k, 0.0045, 0.0045, chestZ(0.3 * k, 0.03) - 0.004, side * 0.03], [0.2 * k, 0.0045, 0.0045, chestZ(0.2 * k, 0.034) - 0.004, side * 0.034]], { segs: 6, col: white, capA: 0.4, capB: 0.8 }));
    }
    if (id === 'islander' && side < 0) {
      const r = ringAt(fore, -d.fore + 0.03 * k)[1];
      add(`fore${S}`, loft([[-d.fore + 0.045 * k, r + 0.004], [-d.fore + 0.03 * k, r + 0.007], [-d.fore + 0.015 * k, r + 0.004]], { segs: LIMB, col: sec, kind: 'cloth', capA: 0.3, capB: 0.3 }));
    }
    if (id === 'runner') {
      // wrist wraps: a wound band up the forearm with two raised turns, and a hem on the shorts
      add(`fore${S}`, loft(grow(slice(fore, -d.fore + 0.085 * k, -d.fore + 0.004 * k), 0.0035), { segs: LIMB, col: gear, kind: 'cloth', capA: 0.2, capB: 0.3 }));
      for (const y of [0.066, 0.03]) {
        const r = ringAt(fore, -d.fore + y * k)[1];
        add(`fore${S}`, loft([[-d.fore + (y + 0.009) * k, r + 0.0045], [-d.fore + (y - 0.009) * k, r + 0.0045]], { segs: LIMB, col: dark(gear, 1.45), kind: 'cloth', capA: 0.5, capB: 0.5 }));
      }
      const hr = ringAt(thigh, O.shorts * k)[1] + lf + 0.003;
      add(`thigh${S}`, loft([[O.shorts * k + 0.018 * k, hr + 0.0015], [O.shorts * k, hr + 0.002]], { segs: LIMB, col: dark(sec, 0.7), kind: 'cloth', capA: 0.3, capB: 0.3 }));
    }

    // --- pack straps, worn by everyone: a ribbon from under the arm, up the chest and over the shoulder ---
    {
      const x = side * d.shoulder * 0.56, out = id === 'tactical' ? 0.034 : 0.0045;
      const strapCol = id === 'runner' ? gear : dark(canvas, 0.62), strapKind = id === 'runner' ? 'leather' : 'cloth';
      let top = 0.25 * k;
      for (let y = 0.33 * k; y > 0.2 * k; y -= 0.003 * k) { if (ringAt(chestG, y)[1] > Math.abs(x) + 0.004) { top = y; break; } }
      const pts = [];
      for (const [y, f] of [[-0.035, 1.3], [0.02, 1.12], [0.09, 1.02], [0.16, 1], [0.22, 1], [0.265, 1]]) {
        if (y * k < top - 0.012 * k) pts.push([x * f, y * k, chestZ(y * k, x * f) - out, 0.0045, 0.017]);
      }
      pts.push([x, top + 0.006 + (id === 'tactical' ? 0.03 : 0), ringAt(chestG, top)[3], 0.0045, 0.017]);
      for (const y of [0.262, 0.2, 0.13]) if (y * k < top - 0.012 * k) pts.push([x, y * k, chestZ(y * k, x, true) + out, 0.0045, 0.017]);
      add('chest', tube(pts, { segs: 10, sub: 3, ref: (pt) => [0, pt[1] - 0.15 * k, pt[2]], col: strapCol, kind: strapKind, capA: 0.4, capB: 0.4 }));
      if (id === 'runner') {
        // strap adjusters, and the buckles where the chest band meets the straps
        add('chest', mount(pad(0.04, 0.03, 0.009, 0, 0, 0, steel, 'metal'), chestZ, x, 0.238 * k, 0.008));
        add('chest', mount(pad(0.034, 0.024, 0.009, 0, 0, 0, steel, 'metal'), chestZ, x * 1.06, 0.016 * k, 0.013));
      }
    }
  }

  // --- outfit details on the torso ---
  const belt = (color, buckle, kind) => {
    add('pelvis', loft([[0.08 * k, d.waistW + lf + 0.014, d.waistD + lf + 0.012, 0.003], [0.118 * k, d.waistW + lf + 0.008, d.waistD + lf + 0.008, 0]], { segs: TORSO, p: 0.85, col: color, kind, capA: 0.3, capB: 0.3 }));
    if (buckle) add('pelvis', pad(0.04, 0.034 * k, 0.012, 0, 0.099 * k, -(d.waistD + lf + 0.012), buckle, 'metal'));
  };
  const collar = (color, lift, wide) => add('chest', loft([
    [0.296 * k, d.neck + wide + 0.012, d.neck + wide + 0.01, 0.006], [(0.33 + lift * 0.5) * k, d.neck + wide, d.neck + wide, 0.004], [(0.345 + lift) * k, d.neck + wide * 0.7, d.neck + wide * 0.7, 0.002]
  ], { segs: LIMB, col: color, kind: 'cloth', capA: 0.2, capB: 0.25 }));

  if (id === 'explorer') {
    collar(dark(pri, 0.84), 0.01, 0.022);
    belt(dark(leather, 0.75), hex(PALETTE.sand), 'leather');
    add('chest', pad(0.022, 0.24 * k, 0.012, 0, 0.13 * k, chestZ(0.11 * k, 0) + 0.002, dark(pri, 0.88), 'cloth'));
    for (const side of [-1, 1]) {
      add('chest', pad(0.068, 0.062 * k, 0.016, side * d.chestW * 0.5, 0.125 * k, chestZ(0.125 * k, d.chestW * 0.5) - 0.001, dark(pri, 0.9), 'cloth'));
      add('chest', pad(0.072, 0.02 * k, 0.019, side * d.chestW * 0.5, 0.155 * k, chestZ(0.155 * k, d.chestW * 0.5) - 0.001, dark(pri, 0.76), 'cloth'));
    }
  } else if (id === 'islander') {
    add('chest', loft([[0.3 * k, d.neck + 0.03, d.neck + 0.026, 0.004], [0.322 * k, d.neck + 0.02, d.neck + 0.018, 0.004]], { segs: LIMB, col: dark(pri, 0.82), kind: 'cloth', capA: 0.2, capB: 0.3 }));
    add('pelvis', loft([[0.09 * k, d.waistW + lf + 0.01, d.waistD + lf + 0.01], [0.115 * k, d.waistW + lf + 0.008, d.waistD + lf + 0.008]], { segs: TORSO, p: 0.85, col: dark(sec, 0.8), kind: 'cloth', capA: 0.3, capB: 0.3 }));
  } else if (id === 'diver') {
    collar(pri, 0.03, 0.007);
    add('chest', loft([[0.2 * k, d.chestW * 1.04 + tf + 0.003, d.chestD + tf + 0.004 + d.bust * 0.2, -d.bust * 0.2], [0.222 * k, d.chestW * 1.0 + tf + 0.003, d.chestD * 0.95 + tf + 0.004, 0]], { segs: TORSO, p: 0.85, col: pri, kind: 'cloth', capA: 0.2, capB: 0.2 }));
    add('pelvis', loft([[0.085 * k, d.waistW + lf + 0.006, d.waistD + lf + 0.006, 0.002], [0.105 * k, d.waistW + lf + 0.004, d.waistD + lf + 0.004]], { segs: TORSO, p: 0.85, col: pri, kind: 'cloth', capA: 0.2, capB: 0.2 }));
  } else if (id === 'street') {
    // hood lying behind the neck, hem band and a front pocket
    add('chest', loft([[0.285 * k, d.neck + 0.056, d.neck + 0.05, 0.016], [0.34 * k, d.neck + 0.044, d.neck + 0.044, 0.02], [0.372 * k, d.neck + 0.026, d.neck + 0.03, 0.022]], { segs: LIMB, col: pri, kind: 'cloth', capA: 0.3, capB: 0.1 }));
    add('chest', ball(0.118, 0.075 * k, 0.07, 0, 0.292 * k, d.chestD * 0.72 + 0.034, dark(pri, 0.9), 'cloth', 16, 10));
    add('chest', ball(0.085, 0.05 * k, 0.045, 0, 0.215 * k, d.chestD + 0.036, dark(pri, 0.84), 'cloth', 14, 9));
    add('spine', loft([[-(0.08 + O.hem) * k + 0.035, d.hipW + tf + 0.012, d.hipD + tf + 0.012, 0.011], [-(0.08 + O.hem) * k, d.hipW + tf + 0.006, d.hipD + tf + 0.006, 0.011]], { segs: TORSO, p: 0.85, col: dark(pri, 0.8), kind: 'cloth', capA: 0.3, capB: 0.3 }));
    add('spine', pad(d.waistW * 1.3, 0.09 * k, 0.03, 0, -0.02 * k, bellyZ(-0.02 * k, 0) + 0.004, dark(pri, 0.88), 'cloth'));
  } else if (id === 'tactical') {
    const vest = pri;
    add('chest', loft([
      [-0.06 * k, lerp(d.waistW, d.chestW, 0.5) + 0.03, lerp(d.waistD, d.chestD, 0.5) + 0.03], [0.03 * k, d.chestW + 0.03, d.chestD + 0.034 + d.bust * 0.3, -d.bust * 0.3],
      [0.12 * k, d.chestW * 1.02 + 0.03, d.chestD * 1.03 + 0.036 + d.bust * 0.5, -0.004 - d.bust * 0.5], [0.2 * k, d.chestW * 0.96 + 0.028, d.chestD + 0.032],
      [0.262 * k, d.shoulder * 0.7, d.chestD * 0.8 + 0.022, 0.004]
    ], { segs: TORSO, p: 0.7, col: vest, kind: 'cloth', capA: 0.2, capB: 0.4 }));
    add('spine', loft([[0.16 * k, d.chestW * 0.97 + 0.03, d.chestD * 0.97 + 0.03], [0.07 * k, lerp(d.waistW, d.chestW, 0.4) + 0.03, lerp(d.waistD, d.chestD, 0.4) + 0.03], [0.0, d.waistW + 0.028, d.waistD + 0.028]], { segs: TORSO, p: 0.7, col: vest, kind: 'cloth', capA: 0.2, capB: 0.2 }));
    for (const x of [-1, 0, 1]) add('spine', pad(0.062, 0.085 * k, 0.034, x * d.waistW * 0.62, 0.06 * k, bellyZ(0.06 * k, x * d.waistW * 0.62) - 0.03, dark(pri, 0.74), 'cloth'));
    add('chest', pad(0.05, 0.075 * k, 0.03, -d.chestW * 0.5, 0.14 * k, chestZ(0.14 * k, d.chestW * 0.5) - 0.036, gear, 'rubber'));
    collar(O.top, 0.02, 0.012);
    belt(gear, null, 'leather');
    add('pelvis', pad(0.036, 0.085 * k, 0.07, d.hipW + lf + 0.012, 0.045 * k, 0.01, gear, 'leather'));
    add('pelvis', pad(0.03, 0.06 * k, 0.05, -(d.hipW + lf + 0.01), 0.05 * k, 0.0, dark(pri, 0.74), 'cloth'));
  } else if (id === 'drifter') {
    collar(dark(pri, 0.82), 0.035, 0.03);
    // the coat carries on over the hips, open at the front, and ends in two tails that move
    const skirt = [[0.125 * k, d.waistW + 0.034, d.waistD + 0.032, 0], [0.05 * k, lerp(d.hipW, d.waistW, 0.5) + 0.034, lerp(d.hipD, d.waistD, 0.5) + 0.034, 0.008], [-0.03 * k, d.hipW + 0.036, d.hipD + 0.038, 0.014]];
    add('pelvis', loft(skirt, { segs: TORSO, p: 0.85, col: (s, c) => (c < -0.62 ? sec : c < -0.5 ? dark(pri, 0.75) : pri), kind: 'cloth', capA: 0.2, capB: 0.05 }));
    for (const side of [-1, 1]) {
      const g = loft([[0.03 * k, 0.1, 0.05, 0.03], [-0.15 * k, 0.106, 0.044, 0.046], [-0.32 * k, 0.112, 0.038, 0.056], [-0.45 * k, 0.104, 0.028, 0.062]],
        { segs: 20, p: 0.7, col: (s, c, y) => (y < -0.42 * k ? dark(pri, 0.85) : pri), kind: 'cloth', capA: 0.2, capB: 0.3 });
      g.rotateY(side * 0.28);
      add(side < 0 ? 'tailL' : 'tailR', g);
    }
  } else if (id === 'runner') {
    // Cropped polo: a fold-over collar with two points, a placket with buttons. Over it a dark
    // harness: a band round the ribs and a strap across the chest, joining the pack straps.
    const cc = dark(pri, 0.9), nk = d.neck;
    add('chest', loft([[0.3 * k, nk + 0.034, nk + 0.03, 0.006], [0.326 * k, nk + 0.03, nk + 0.027, 0.005], [0.35 * k, nk + 0.015, nk + 0.015, 0.003], [0.362 * k, nk + 0.007, nk + 0.008, 0.002]],
      { segs: LIMB, sub: 3, col: cc, kind: 'cloth', capA: 0.2, capB: 0.25 }));
    for (const side of [-1, 1]) {
      const zc = 0.006 - (nk + 0.03);
      add('chest', tube([[side * 0.011, 0.333 * k, zc + 0.004, 0.0035, 0.009], [side * 0.022, 0.314 * k, zc - 0.001, 0.0035, 0.012], [side * 0.03, 0.296 * k, chestZ(0.296 * k, 0.03) - 0.004, 0.003, 0.005]],
        { segs: 8, sub: 3, ref: [0, 0.3, -1], col: cc, kind: 'cloth', capA: 0.5, capB: 0.8 }));
    }
    const pz = (y) => chestZ(y * k, 0);
    add('chest', tube([[0, 0.3 * k, pz(0.3) - 0.001, 0.003, 0.011], [0, 0.26 * k, pz(0.26) - 0.002, 0.003, 0.011], [0, 0.215 * k, pz(0.215) - 0.002, 0.003, 0.011]], { segs: 8, sub: 3, ref: [0, 0, -1], col: dark(pri, 0.88), kind: 'cloth', capA: 0.3, capB: 0.3 }));
    for (const y of [0.285, 0.25]) add('chest', ball(0.0042, 0.0042, 0.002, 0, y * k, pz(y) - 0.0052, white, 'satin', 8, 6));
    add('chest', loft(grow(slice(chestRings, 0.04 * k, 0.002 * k), tf + 0.0055), { segs: TORSO, p: 0.85, col: gear, kind: 'leather', capA: 0.25, capB: 0.25 }));
    const sx = d.shoulder * 0.56, sy = 0.2 * k, band = [];
    for (let i = -4; i <= 4; i += 1) band.push([(i / 4) * sx, sy, chestZ(sy, (i / 4) * sx) - 0.004, 0.0035, 0.0085]);
    add('chest', tube(band, { segs: 8, sub: 2, ref: [0, 0, -1], col: gear, kind: 'leather', capA: 0.3, capB: 0.3 }));
    add('chest', pad(0.026, 0.024, 0.008, 0, sy, chestZ(sy, 0) - 0.0085, steel, 'metal'));
    // Belt with a buckle and pouches at the front of each hip, one tall and one flat.
    belt(dark(leather, 0.6), steel, 'leather');
    for (const [side, w, h, depth] of [[-1, 0.06, 0.078, 0.036], [1, 0.052, 0.06, 0.03]]) {
      const x = side * d.hipW * 0.6, y = (0.1 - h * 0.42) * k;
      add('pelvis', mount(pad(w, h * k, depth, 0, 0, 0, dark(gear, 1.15), 'leather'), pelvisZ, x, y, depth * 0.42));
      add('pelvis', mount(pad(w + 0.004, h * 0.4 * k, depth + 0.004, 0, 0, 0, gear, 'leather'), pelvisZ, x, y + h * 0.32 * k, depth * 0.42));
      add('pelvis', mount(pad(0.012, 0.014, 0.006, 0, 0, 0, steel, 'metal'), pelvisZ, x, y + h * 0.1 * k, depth * 0.92 + 0.002));
    }
    add('pelvis', pad(0.03, 0.07 * k, 0.06, -(d.hipW + lf + 0.008), 0.04 * k, 0.012, dark(gear, 1.15), 'leather'));
  }

  // --- backpack: a canvas pack (scaled by carry) with a lid, strapped-down flap, side pockets and a
  // front pocket; a bedroll and a pouch appear as it fills ---
  {
    const K = (r) => r.map((v) => v * k), lidCol = dark(canvas, 0.8), strapCol = dark(leather, 0.6);
    add('pack', loft([[0, 0.118, 0.05, 0.055], [0.05, 0.146, 0.078, 0.083], [0.2, 0.152, 0.084, 0.089], [0.33, 0.142, 0.074, 0.079], [0.4, 0.112, 0.047, 0.054]].map(K),
      { segs: 24, sub: 3, p: 0.55, col: canvas, kind: 'cloth' }));
    add('pack', loft([[0.285, 0.151, 0.082, 0.091], [0.355, 0.143, 0.074, 0.083], [0.413, 0.112, 0.047, 0.056]].map(K), { segs: 24, sub: 3, p: 0.55, col: lidCol, kind: 'cloth', capA: 0.15, capB: 0.5 }));
    add('pack', pad(0.23 * k, 0.075 * k, 0.014 * k, 0, 0.268 * k, 0.174 * k, lidCol, 'cloth'));                      // the flap's front edge
    add('pack', pad(0.19 * k, 0.13 * k, 0.042 * k, 0, 0.1 * k, 0.176 * k, dark(canvas, 0.9), 'cloth'));          // front pocket
    add('pack', pad(0.198 * k, 0.042 * k, 0.046 * k, 0, 0.152 * k, 0.177 * k, dark(canvas, 0.72), 'cloth'));        // and its flap
    for (const side of [-1, 1]) {
      add('pack', pad(0.05 * k, 0.15 * k, 0.096 * k, side * 0.154 * k, 0.105 * k, 0.09 * k, dark(canvas, 0.9), 'cloth'));   // side pocket
      add('pack', pad(0.054 * k, 0.04 * k, 0.1 * k, side * 0.155 * k, 0.168 * k, 0.09 * k, dark(canvas, 0.72), 'cloth'));
      add('pack', pad(0.024 * k, 0.21 * k, 0.008 * k, side * 0.068 * k, 0.22 * k, 0.181 * k, strapCol, 'leather'));           // flap strap
      add('pack', pad(0.032 * k, 0.026 * k, 0.012 * k, side * 0.068 * k, 0.196 * k, 0.185 * k, steel, 'metal'));            // its buckle
      add('pack', pad(0.016 * k, 0.012 * k, 0.008 * k, side * 0.179 * k, 0.16 * k, 0.09 * k, steel, 'metal'));
    }
    add('pack', tube([[-0.035 * k, 0.415 * k, 0.03 * k, 0.005 * k, 0.011 * k], [-0.018 * k, 0.44 * k, 0.03 * k, 0.005 * k, 0.011 * k], [0.018 * k, 0.44 * k, 0.03 * k, 0.005 * k, 0.011 * k], [0.035 * k, 0.415 * k, 0.03 * k, 0.005 * k, 0.011 * k]],
      { segs: 8, sub: 3, ref: [0, 1, 0], col: strapCol, kind: 'leather' }));                                                  // grab handle
    const roll = loft([[-0.15 * k, 0.048 * k], [0.15 * k, 0.048 * k]], { segs: 16, col: white, kind: 'cloth', capA: 0.25, capB: 0.25 });
    roll.rotateZ(Math.PI / 2);
    add('packRoll', roll);
    for (const x of [-0.08, 0.08]) {
      const strap = loft([[-0.012 * k, 0.052 * k], [0.012 * k, 0.052 * k]], { segs: 16, col: strapCol, kind: 'leather', capA: 0.1, capB: 0.1 });
      strap.rotateZ(Math.PI / 2); strap.translate(x * k, 0, 0);
      add('packRoll', strap);
    }
    add('packPouch', pad(0.16 * k, 0.14 * k, 0.085 * k, 0, 0, 0, dark(leather, 0.85), 'cloth'));
    add('packPouch', pad(0.17 * k, 0.04 * k, 0.09 * k, 0, 0.055 * k, 0, dark(leather, 0.6), 'cloth'));
  }

  // --- pulse pistol. Gun space: barrel along -Z, sights up (+Y), grip down and raked back ---
  {
    const metal = hex(PALETTE.sentryDark), glow = hex(PALETTE.sentryEye), gun = [];
    gun.push(pad(0.03, 0.04, 0.17, 0, 0.006, -0.04, metal, 'metal'));                      // receiver
    gun.push(pad(0.024, 0.028, 0.085, 0, -0.02, -0.078, dark(metal, 0.78), 'metal'));       // emitter housing under the barrel
    gun.push(pad(0.035, 0.012, 0.062, 0, 0.012, -0.028, glow, 'gloss'));                    // charge band, proud of both sides
    gun.push(pad(0.012, 0.01, 0.105, 0, 0.031, -0.04, dark(metal, 0.7), 'metal'));          // sight rail
    gun.push(ball(0.0115, 0.0115, 0.013, 0, 0.008, -0.127, glow, 'gloss', 10, 7));          // the emitter itself
    gun.push(ball(0.007, 0.012, 0.022, 0, -0.026, -0.012, dark(metal, 0.85), 'metal', 8, 6));   // trigger guard
    const grip = pad(0.026, 0.09, 0.04, 0, 0, 0, dark(metal, 0.86), 'rubber');
    const cell = pad(0.029, 0.016, 0.043, 0, -0.046, 0, mix(glow, metal, 0.35), 'satin');   // the cell swapped on a reload
    for (const g of [grip, cell]) { g.rotateX(-GUN.RAKE); g.translate(0, -0.058, 0.032); gun.push(g); }
    for (const g of gun) { g.scale(k, k, k); add('gun', g); }
  }

  // --- head and face (built at unit scale, then scaled with the body) ---
  const H = headRings(d.jaw), head = [];
  // Soft sculpting of the face: [x, y, spread x, spread y, depth], depth positive into the head.
  const bumps = [[0, 0.008, 0.02, 0.016, -0.0014], [0, 0.029, 0.016, 0.006, 0.001]];
  for (const side of [-1, 1]) {
    bumps.push([side * 0.031, 0.118, 0.016, 0.011, 0.003]);       // eye sockets
    bumps.push([side * 0.03, 0.141, 0.024, 0.007, -0.0012]);      // brow ridge
    bumps.push([side * 0.048, 0.088, 0.02, 0.018, -0.0015]);      // cheekbones
  }
  const sculpt = (x, y, z) => {
    const w = smoothstep(0, 0.035, -z);
    if (w <= 0) return 0;
    let s = 0;
    for (const b of bumps) s += b[4] * Math.exp(-(((x - b[0]) / b[2]) ** 2) - ((y - b[1]) / b[3]) ** 2);
    return s * w;
  };
  const faceZ = (y, x) => { const r = ringAt(H, y), z = r[3] - r[2] * Math.sqrt(Math.max(0, 1 - (x / r[1]) ** 2)); return z + sculpt(x, y, z); };
  head.push(loft(H, { segs: 40, sub: 4, col: skin, kind: 'skin', capA: 0.5, capB: 0.5, warp: (p, i) => { p[i + 2] += sculpt(p[i], p[i + 1], p[i + 2]); } }));
  const eyeWhite = mix(hex(PALETTE.foam), skin, 0.1), eyeDark = dark(leather, 0.28), browCol = mix(dark(hairC, 0.7), eyeDark, look.hairColor === 'teal' ? 0.9 : look.hair === 'bald' ? 0.5 : 0.3);   // dyed hair, natural brows
  const lips = female ? dark(mix(skin, hex(ROSE), 0.6), 0.9) : dark(mix(skin, hex(PALETTE.boat), 0.26), 0.82), iris = hex(IRIS);
  const fine = female ? 1 : 0.72;                          // lashes and brows are finer or heavier
  for (const side of [-1, 1]) {
    // eye: white, iris with a darker rim, pupil and a highlight, then the lid and the lash line over it
    const EW = female ? 0.0146 : 0.0136, EH = female ? 0.0084 : 0.0072;
    const ex = side * 0.031, ey = 0.118, ez = faceZ(ey, 0.031) + 0.0025, front = ez - 0.0045;
    head.push(ball(EW, EH, 0.0045, ex, ey, ez, eyeWhite, 'gloss', 14, 9));
    head.push(ball(EH * 0.92, EH * 0.95, 0.002, ex, ey + 0.0004, front + 0.0011, dark(iris, 0.5), 'gloss', 14, 6));
    head.push(ball(EH * 0.76, EH * 0.79, 0.002, ex, ey + 0.0004, front + 0.0006, iris, 'gloss', 14, 6));
    head.push(ball(EH * 0.36, EH * 0.38, 0.0012, ex, ey + 0.0004, front - 0.0003, dark(eyeDark, 0.4), 'gloss', 10, 6));
    head.push(ball(0.0014, 0.0014, 0.0006, ex + 0.0024, ey + 0.0028, front - 0.0012, hex(0xffffff), 'gloss', 6, 4));
    const arc = (lift, out, rN, rB, flick) => {
      const pts = [];
      for (let i = 0; i <= 6; i += 1) {
        const t = i / 6, u = 2 * t - 1;
        pts.push([side * (0.031 - EW * 1.06 + EW * 2.12 * t + flick * Math.max(0, t - 0.8) * 0.02), ey + EH * Math.sqrt(Math.max(0, 1 - u * u * 0.96)) + lift + flick * Math.max(0, t - 0.7) * 0.006,
          front + 0.0034 * u * u - out, rN, rB * (0.55 + 0.6 * t)]);
      }
      return pts;
    };
    head.push(tube(arc(0.0014, 0.0011, 0.0014, 0.0016, 0), { segs: 6, sub: 2, ref: [0, 0, -1], col: dark(skin, 0.93), kind: 'skin' }));
    head.push(tube(arc(-0.0002, 0.0016, 0.001, 0.0016 * fine, fine), { segs: 6, sub: 2, ref: [0, 0, -1], col: dark(eyeDark, 0.6), kind: 'plain' }));
    // brow: an arch that thins towards the temple
    const by = 0.1385 + (female ? 0.0035 : 0), brow = [];
    for (let i = 0; i <= 5; i += 1) {
      const t = i / 5, x = 0.012 + 0.042 * t, y = by + 0.0058 * Math.sin(Math.PI * (0.12 + 0.72 * t)) - 0.0035 * t;
      brow.push([side * x, y, faceZ(y, x) - 0.0009, 0.0016, (female ? 0.003 : 0.0042) * (1 - 0.62 * t)]);
    }
    head.push(tube(brow, { segs: 6, sub: 2, ref: [0, 0, -1], col: browCol, kind: 'hair' }));
    // ear, with a shadowed hollow
    const earX = side * (ringAt(H, 0.1)[1] + 0.002);
    head.push(ball(0.008, 0.023, 0.014, earX, 0.102, 0.012, dark(skin, 0.96), 'skin', 10, 8));
    head.push(ball(0.004, 0.013, 0.008, earX + side * 0.0052, 0.104, 0.009, dark(skin, 0.7), 'skin', 8, 6));
    // nostril wing and its shadow
    const nz = faceZ(0.081, 0.0105);
    head.push(ball(0.0058, 0.005, 0.0064, side * 0.0096, 0.0822, nz - 0.0032, dark(skin, 0.97), 'skin', 10, 7));
    head.push(ball(0.0027, 0.0015, 0.003, side * 0.0054, 0.0776, faceZ(0.0776, 0) - 0.0062, dark(skin, 0.5), 'skin', 8, 5));
  }
  {
    // nose: a bridge that widens into a rounded tip
    const nj = 0.9 + 0.1 * d.jaw, N = (y, out, depth, width) => [0, y, faceZ(y, 0) - out, depth, width * nj];
    head.push(tube([N(0.13, 0.0003, 0.004, 0.0054), N(0.112, 0.003, 0.005, 0.006), N(0.094, 0.0072, 0.0066, 0.0082), N(0.084, 0.009, 0.0072, 0.0096)],
      { segs: 10, sub: 3, ref: [0, 0, -1], col: skin, kind: 'skin', capA: 0.4, capB: 0.9 }));
    // lips: a shaped upper lip, a fuller lower one, and the dark line where they meet
    const w = (female ? 0.0172 : 0.019) * (0.85 + 0.15 * d.jaw), full = female ? 1.3 : 0.8, my = 0.0435;
    const lip = (y, bow, rN, rB, out) => {
      const pts = [];
      for (let i = -4; i <= 4; i += 1) {
        const u = i / 4, x = u * w, f = Math.sqrt(Math.max(0, 1 - u * u)), yy = y + bow * (Math.cos(u * Math.PI * 2) - 1) * (Math.abs(u) < 0.5 ? 1 : 0) - 0.0012 * u * u;
        pts.push([x, yy, faceZ(yy, x) - out * (0.4 + 0.6 * f), rN * f * full + 0.0005, rB * f * full + 0.0006]);
      }
      return pts;
    };
    head.push(tube(lip(my + 0.0026 * full, -0.0005, 0.0026, 0.0028, 0.0013), { segs: 8, sub: 2, ref: [0, 0, -1], col: dark(lips, 0.9), kind: 'lips' }));
    head.push(tube(lip(my - 0.003 * full, 0, 0.0032, 0.0034, 0.0015), { segs: 8, sub: 2, ref: [0, 0, -1], col: lips, kind: 'lips' }));
    head.push(tube(lip(my, 0, 0.001, 0.0006, 0.0008).slice(1, 8), { segs: 6, sub: 2, ref: [0, 0, -1], col: dark(lips, 0.55), kind: 'plain' }));
  }

  // --- hair ---
  const sway = [], tip = [], front = [];
  let swayPivot = [0, 0, 0], tipPivot = [0, 0, 0], swayLimit = [-1.3, 1.0];
  const frontPivot = [0, 0.15, -0.03];
  const [capY, capZ] = HEAD_CENTRE;
  const lightC = mix(hairC, white, 0.08), darkC = dark(hairC, 0.88), tones = [hairC, darkC, lightC];
  // The skull exactly as lofted above, dome included, so the hair can be fitted to it. An ellipsoid
  // that only roughly matches lets the forehead show through as a skin-coloured patch at the hairline.
  const crown = H[H.length - 1];
  const skull = [...H.map(ring), ...capOf(ring(crown), 0.5, 1)];
  skull[skull.length - 1][1] = 1e-4; skull[skull.length - 1][2] = 1e-4;
  const skullTop = skull[skull.length - 1][0];
  // The skull's section at 160 heights, read off once: the hair is fitted with thousands of probes.
  const SK = 160, skY0 = skull[0][0], skStep = (skullTop - skY0) / SK, skTable = [];
  for (let i = 0; i <= SK; i += 1) skTable.push(ringAt(skull, Math.min(skullTop, skY0 + i * skStep)));
  const inSkull = (x, y, z) => {
    if (y <= skY0 || y >= skullTop) return false;
    const f = (y - skY0) / skStep, i = Math.min(SK - 1, Math.floor(f)), t = f - i, p = skTable[i], q = skTable[i + 1];
    const a = x / (lerp(p[1], q[1], t) || 1e-6), b = (z - lerp(p[3], q[3], t)) / (lerp(p[2], q[2], t) || 1e-6);
    return a * a + b * b < 1;
  };
  /** Distance from the hair centre to the scalp along a unit direction. */
  const scalp = (dx, dy, dz) => {
    let lo = 0, hi = 0.22;
    for (let i = 0; i < 14; i += 1) { const mid = (lo + hi) / 2; if (inSkull(dx * mid, capY + dy * mid, capZ + dz * mid)) lo = mid; else hi = mid; }
    return hi;
  };
  /**
   * A cap of hair `th` thick over the top of the head, reaching `reach` radians down from a crown
   * tilted back by `tilt`. Every point clears the scalp, and the rim comes down onto it, so the
   * hairline is a clean edge on the skin with nothing poking through above it.
   */
  const cap = (th, reach, tilt, color) => {
    const WS = 32, HS = 16;
    const g = new THREE.SphereGeometry(1, WS, HS, 0, TAU, 0, reach - 0.06);
    g.scale(0.082 + th, 0.116 + th, 0.1 + th);
    g.rotateX(tilt + 0.06);
    const pos = g.attributes.position, nor = g.attributes.normal, clear = clamp(th * 0.75, 0.0045, 0.007);
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), len = Math.hypot(x, y, z) || 1;
      const dx = x / len, dy = y / len, dz = z / len, row = Math.floor(i / (WS + 1));
      const s = scalp(dx, dy, dz);
      // the last rows thin down to the hairline, so the cap ends in an edge and not a brim
      const full = Math.max(len, s + clear), near = HS - row;
      const r = near === 0 ? s + 0.0025 : near < 3 ? s + clear + (full - s - clear) * (near === 1 ? 0.4 : 0.8) : full;
      pos.setXYZ(i, dx * r, dy * r, dz * r);
      nor.setXYZ(i, dx, dy, dz);
    }
    g.translate(0, capY, capZ);
    head.push(bandUV(paint(g, color), 'hair'));
  };
  /** The same cap as a function: its radius along a unit direction, or 0 outside it. */
  const capShape = (th, reach, tilt) => {
    const a = 0.082 + th, b = 0.116 + th, c = 0.1 + th, t = tilt + 0.06, ct = Math.cos(t), st = Math.sin(t), clear = clamp(th * 0.75, 0.0045, 0.007);
    return (dx, dy, dz) => {
      const y = dy * ct + dz * st, z = dz * ct - dy * st;      // back in the cap's own frame, before the tilt
      if (Math.acos(clamp(y, -1, 1)) > reach - 0.2) return 0;
      return Math.max(1 / Math.hypot(dx / a, y / b, z / c), scalp(dx, dy, dz) + clear);
    };
  };
  /** A point on the head at azimuth az (0 is the face, positive to the right) and elevation el, `lift` off the scalp or just proud of the cap. */
  const on = (az, el, lift, shape) => {
    const dx = Math.sin(az) * Math.cos(el), dy = Math.sin(el), dz = -Math.cos(az) * Math.cos(el);
    const r = Math.max(scalp(dx, dy, dz) + lift, shape ? shape(dx, dy, dz) + lift * 0.35 : 0);
    return [dx * r, capY + dy * r, capZ + dz * r];
  };
  /** One lock of hair along a path of points: a flat ribbon lying on the head, thinning to its end. */
  const strand = (points, w, t, color, out, origin) => {
    const o = origin || [0, 0, 0], last = points.length - 1;
    out.push(tube(points.map((q, i) => { const taper = 1 - 0.65 * smoothstep(0.5, 1, i / last); return [q[0] - o[0], q[1] - o[1], q[2] - o[2], t * (0.6 + 0.4 * taper), w * taper]; }),
      { segs: 6, sub: 3, ref: (pt) => [pt[0] + o[0], 0.2 * (pt[1] + o[1] - capY), pt[2] + o[2] - capZ], col: color, kind: 'hair', capA: 0.6, capB: 1 }));
  };
  /** Locks combed from the hairline to one point (a unit direction from the hair centre): the look of hair pulled back or brushed to a crown. */
  const sweep = (shape, reach, tilt, to, n) => {
    const t = tilt + 0.06, ct = Math.cos(t), st = Math.sin(t);
    for (let i = 0; i < n; i += 1) {
      const psi = ((i + 0.5) / n) * TAU, th0 = reach - 0.27 - 0.04 * ((i * 7) % 3);
      const lx = Math.sin(th0) * Math.sin(psi), ly = Math.cos(th0), lz = -Math.sin(th0) * Math.cos(psi);
      const from = [lx, ly * ct - lz * st, ly * st + lz * ct], pts = [], wide = 5.2 / n * 0.05;
      for (const f of [0, 0.25, 0.5, 0.75, 0.93]) {
        let x = lerp(from[0], to[0], f), y = lerp(from[1], to[1], f), z = lerp(from[2], to[2], f);
        const l = Math.hypot(x, y, z) || 1;
        x /= l; y /= l; z /= l;
        const r = Math.max(shape(x, y, z), scalp(x, y, z) + 0.006) + 0.0012;
        pts.push([x * r, capY + y * r, capZ + z * r, 0.0042, wide * Math.sin(Math.PI * (0.12 + 0.62 * f)) ]);
      }
      head.push(tube(pts, { segs: 6, sub: 2, ref: (pt) => [pt[0], pt[1] - capY, pt[2] - capZ], col: tones[i % 3], kind: 'hair', capA: 0.6, capB: 0.6 }));
    }
  };
  /**
   * A thick tail of hair: a core with a ring of locks winding round it, along a centre line of
   * [x, y, z, radius] lying in the YZ plane. Builds the part from u0 to u1 (0..1 along the line)
   * relative to `origin`, so a tail can be split over two pivots.
   */
  const tail = (line, u0, u1, origin, locks, out) => {
    const m = line.length - 1;
    const at = (u) => {
      const f = clamp(u, 0, 1) * m, i = Math.min(m - 1, Math.floor(f)), t = f - i, t2 = t * t, t3 = t2 * t;
      const p0 = line[Math.max(0, i - 1)], p1 = line[i], p2 = line[i + 1], p3 = line[Math.min(m, i + 2)];
      return p1.map((_, c) => 0.5 * (2 * p1[c] + (p2[c] - p0[c]) * t + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t2 + (3 * p1[c] - p0[c] - 3 * p2[c] + p3[c]) * t3));
    };
    const steps = Math.max(3, Math.round((u1 - u0) * m * 1.5));
    const us = Array.from({ length: steps + 1 }, (_, i) => lerp(u0, u1, i / steps));
    out.push(tube(us.map((u) => { const p = at(u); return [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2], p[3] * 0.95, p[3] * 0.78]; }),
      { segs: 12, sub: 2, ref: XAX, col: darkC, kind: 'hair', capA: 0.8, capB: 0.9 }));
    for (let j = 0; j < locks; j += 1) {
      const endU = 1 - 0.22 * (((j * 5) % 4) / 3), phi0 = (j / locks) * TAU, pts = [];
      for (const u of us) {
        if (u > endU + 1e-6 && pts.length >= 2) break;
        const p = at(u), a = at(u - 0.02), b = at(u + 0.02);
        let ty = b[1] - a[1], tz = b[2] - a[2];
        const tl = Math.hypot(ty, tz) || 1;
        ty /= tl; tz /= tl;
        // across the tail is X; the other way is the tangent turned a quarter turn in the YZ plane
        const phi = phi0 + 1.1 * u, R = p[3] * 0.66, cx = Math.sin(phi) * R + 0.009 * Math.sin(u * 9 + j * 2.1), cn = Math.cos(phi) * R + 0.006 * Math.sin(u * 7 + j * 1.3);
        const taper = 1 - 0.75 * smoothstep(endU - 0.3, endU, u);
        pts.push([p[0] + cx - origin[0], p[1] + cn * tz - origin[1], p[2] - cn * ty - origin[2], Math.max(0.003, p[3] * 0.4 * taper)]);
      }
      const c = tones[j % 3], end = dark(c, 0.9);
      out.push(tube(pts, { segs: 6, sub: 2, ref: XAX, col: (s, q, t) => (t > 0.8 ? end : c), kind: 'hair', capA: 0.7, capB: 1 }));
    }
  };
  const hb = (rx, ry, rz, x, y, z, color = hairC, ws = 12, hsg = 8) => head.push(ball(rx, ry, rz, x, y, z, color, 'hair', ws, hsg));
  const stubble = mix(hairC, skin, 0.35);
  const crownTo = (tilt) => [0, Math.cos(tilt + 0.06), Math.sin(tilt + 0.06)];
  switch (look.hair) {
    case 'buzz': cap(0.006, 1.7, 0.5, stubble); break;
    case 'short':
      cap(0.014, 1.75, 0.55, hairC);
      sweep(capShape(0.014, 1.75, 0.55), 1.75, 0.55, crownTo(0.55), 20);
      hb(0.074, 0.034, 0.08, 0, 0.214, -0.012);
      hb(0.07, 0.04, 0.03, 0, 0.07, 0.092);
      break;
    case 'curly': {
      cap(0.012, 1.8, 0.55, hairC);
      let made = 0;
      for (let i = 0; i < 60 && made < 20; i += 1) {
        const y = 1 - (2 * (i + 0.5)) / 60, r = Math.sqrt(1 - y * y), a = i * 2.399963;
        const dx = Math.cos(a) * r, dz = Math.sin(a) * r;
        if (y < 0.15 - 0.72 * dz) continue;               // keep the face clear, cover the back
        const size = 0.04 + 0.01 * ((i * 7) % 5) / 4;
        hb(size, size * 0.95, size, dx * 0.088, capY + y * 0.122, capZ + dz * 0.106, i % 3 === 0 ? dark(hairC, 0.86) : hairC, 12, 8);
        made += 1;
      }
      break;
    }
    case 'bob':
      cap(0.016, 1.75, 0.5, hairC);
      sweep(capShape(0.016, 1.75, 0.5), 1.75, 0.5, crownTo(0.5), 20);
      head.push(loft([[0.2, 0.07, 0.07, 0.02], [0.12, 0.098, 0.085, 0.035], [0.04, 0.105, 0.083, 0.04], [-0.03, 0.102, 0.076, 0.04], [-0.055, 0.086, 0.06, 0.04]], { segs: 24, sub: 3, col: hairC, kind: 'hair', capA: 0.3, capB: 0.5 }));
      break;
    case 'long': {
      cap(0.016, 1.75, 0.5, hairC);
      sweep(capShape(0.016, 1.75, 0.5), 1.75, 0.5, crownTo(0.5), 20);
      head.push(loft([[0.2, 0.07, 0.07, 0.02], [0.12, 0.098, 0.085, 0.035], [0.04, 0.102, 0.08, 0.042], [-0.03, 0.098, 0.066, 0.05]], { segs: 24, sub: 3, col: hairC, kind: 'hair', capA: 0.3, capB: 0.4 }));
      swayPivot = [0, -0.02, 0.07];
      const fall = [[0.02, 0.092, 0.04, 0], [-0.08, 0.106, 0.037, 0.036], [-0.17, 0.102, 0.031, 0.064], [-0.235, 0.076, 0.02, 0.074]];
      sway.push(loft(fall, { segs: 20, sub: 3, col: (s, c, y) => (y < -0.19 ? dark(hairC, 0.88) : hairC), kind: 'hair', capA: 0.4, capB: 0.6 }));
      for (let i = -3; i <= 3; i += 1) {
        // locks down the back of the fall
        const pts = [];
        for (const y of [0.01, -0.07, -0.15, -0.215 - 0.012 * (Math.abs(i) % 2)]) {
          const r = ringAt(fall, y), x = (i / 3.6) * r[1];
          pts.push([x, y, r[3] + r[2] * Math.sqrt(Math.max(0, 1 - (x / r[1]) ** 2)) + 0.001, 0.007, 0.015]);
        }
        sway.push(tube(pts, { segs: 6, sub: 3, ref: [0, 0, 1], col: tones[(i + 3) % 3], kind: 'hair', capA: 0.6, capB: 1 }));
      }
      break;
    }
    case 'ponytail': {
      cap(0.012, 1.75, 0.55, hairC);
      const to = [0, 0.166 - capY, 0.116 - capZ], tl = Math.hypot(to[1], to[2]);
      sweep(capShape(0.012, 1.75, 0.55), 1.75, 0.55, [0, to[1] / tl, to[2] / tl], 16);
      hb(0.024, 0.021, 0.024, 0, 0.166, 0.116, sec, 10, 7);
      swayPivot = [0, 0.166, 0.122];
      tail([[0, 0.01, 0.004, 0.019], [0, -0.05, 0.03, 0.032], [0, -0.15, 0.046, 0.034], [0, -0.25, 0.052, 0.026], [0, -0.31, 0.052, 0.012]], 0, 1, [0, 0, 0], 7, sway);
      break;
    }
    case 'high-ponytail': {
      // Hair drawn up to a tie high on the back of the crown, a fringe swept across the forehead,
      // loose strands by the face, and a long thick tail that arcs up and falls behind the head.
      const th = 0.02, reach = 1.78, tilt = 0.5, shape = capShape(th, reach, tilt);
      cap(th, reach, tilt, hairC);
      const to = [0, Math.sin(1.0), Math.cos(1.0)], ts = scalp(to[0], to[1], to[2]) + 0.016;
      const tie = [0, capY + to[1] * ts, capZ + to[2] * ts];
      sweep(shape, reach, tilt, to, 26);
      head.push(ball(0.027, 0.016, 0.027, tie[0], tie[1] + 0.003, tie[2] + 0.003, gear, 'cloth', 12, 8));
      const fringe = (list, w, color) => strand(list.map((q) => on(q[0], q[1], q[2], shape)), w, 0.0065, color, head);
      // Parted on the right: a fan of locks sweeps across the forehead and down to the left temple,
      // and a shorter fan falls to the right. Each lock runs between a lower and an upper guide.
      const fan = (low, high, n, w) => {
        for (let i = 0; i < n; i += 1) {
          const f = n > 1 ? i / (n - 1) : 0, j = 0.035 * Math.sin(i * 2.4);
          strand(low.map((q, c) => on(lerp(q[0], high[c][0], f) + j * (c / (low.length - 1)), lerp(q[1], high[c][1], f), lerp(q[2], high[c][2], f) + 0.0015 * (i % 2), shape)), w * (1 - 0.12 * (i % 3)), 0.0058, tones[i % 3], head);
        }
      };
      fan([[0.3, 0.98, 0.012], [-0.05, 0.72, 0.016], [-0.4, 0.48, 0.017], [-0.72, 0.27, 0.015], [-0.97, 0.03, 0.012], [-1.1, -0.26, 0.011]],
        [[0.55, 1.16, 0.012], [0.22, 1.0, 0.015], [-0.18, 0.84, 0.016], [-0.6, 0.64, 0.015], [-0.96, 0.4, 0.013], [-1.17, 0.14, 0.011]], 7, 0.0105);
      fan([[0.56, 0.96, 0.012], [0.82, 0.66, 0.016], [1.0, 0.34, 0.014], [1.09, 0.03, 0.012], [1.12, -0.22, 0.01]],
        [[0.7, 1.12, 0.012], [1.0, 0.82, 0.015], [1.17, 0.52, 0.013], [1.25, 0.24, 0.011], [1.28, 0.02, 0.01]], 4, 0.0105);
      strand([on(-1.0, 0.32, 0.012, shape), [-0.083, 0.088, -0.04], [-0.087, 0.03, -0.046], [-0.081, -0.03, -0.05], [-0.071, -0.078, -0.048]], 0.011, 0.0055, hairC, front, frontPivot);
      strand([on(-1.16, 0.2, 0.012, shape), [-0.087, 0.07, -0.02], [-0.089, 0.012, -0.024], [-0.083, -0.04, -0.027]], 0.008, 0.005, lightC, front, frontPivot);
      strand([on(1.05, 0.3, 0.012, shape), [0.084, 0.082, -0.037], [0.086, 0.022, -0.041], [0.079, -0.034, -0.043]], 0.009, 0.0055, hairC, front, frontPivot);
      strand([on(1.2, 0.18, 0.012, shape), [0.087, 0.066, -0.018], [0.088, 0.018, -0.021]], 0.007, 0.005, darkC, front, frontPivot);
      const line = [[0, 0, 0, 0.022], [0, 0.028, 0.022, 0.033], [0, 0.038, 0.052, 0.043], [0, 0.016, 0.082, 0.049], [0, -0.048, 0.098, 0.052], [0, -0.135, 0.101, 0.05], [0, -0.22, 0.093, 0.042], [0, -0.29, 0.08, 0.027]];
      const split = 4 / 7;
      tail(line, 0, split + 0.06, [0, 0, 0], 11, sway);
      tail(line, split - 0.06, 1, line[4], 11, tip);
      swayPivot = tie; tipPivot = line[4].slice(0, 3);
      swayLimit = [-1.3, 0.3];
      break;
    }
    case 'bun': {
      cap(0.012, 1.75, 0.55, hairC);
      const to = [0, 0.238 - capY, 0.03 - capZ], tl = Math.hypot(to[1], to[2]);
      sweep(capShape(0.012, 1.75, 0.55), 1.75, 0.55, [0, to[1] / tl, to[2] / tl], 16);
      hb(0.032, 0.022, 0.032, 0, 0.238, 0.03);
      hb(0.044, 0.041, 0.044, 0, 0.268, 0.032, hairC, 16, 10);
      break;
    }
    case 'mohawk':
      cap(0.005, 1.7, 0.5, stubble);
      for (let i = 0; i < 9; i += 1) {
        const a = lerp(-0.85, 1.75, i / 8), g = new THREE.SphereGeometry(1, 12, 8);
        g.scale(0.016, 0.05 - 0.012 * Math.abs(i - 4) / 4, 0.036);
        g.rotateX(a);
        g.translate(0, capY + 0.142 * Math.cos(a), capZ + 0.128 * Math.sin(a));
        head.push(bandUV(paint(g, i % 2 ? hairC : dark(hairC, 0.88)), 'hair'));
      }
      break;
    default: break;                                        // bald
  }
  for (const g of head) { g.scale(k, k * HEAD_SQUASH, k); add('head', g); }
  for (const g of front) { g.scale(k, k * HEAD_SQUASH, k); add('hairFront', g); }
  for (const g of sway) { g.scale(k, k, k); add('hair', g); }
  for (const g of tip) { g.scale(k, k, k); add('hairTip', g); }
  const inHead = (p) => [p[0] * k, p[1] * k * HEAD_SQUASH, p[2] * k];
  return {
    parts, swayPivot: inHead(swayPivot), tipPivot: [tipPivot[0] * k, tipPivot[1] * k, tipPivot[2] * k], frontPivot: inHead(frontPivot),
    swayLimit, tf, holsterR
  };
}

// ---------------------------------------------------------------------------------------------

const num = (v, fallback) => (Number.isFinite(v) ? v : fallback);
const level = (v) => (v === true ? 1 : Number.isFinite(v) ? clamp(v, 0, 1) : 0);

/**
 * createCharacter(look) -> { group, look, joints, height, setLook, update, setCarry, dispose }
 *
 * `group` has the feet at its origin and faces -Z. Place it with group.position and turn it with
 * group.rotation.y; the character never touches either.
 *
 * update(dt, pose): every pose field is optional, and {} is a relaxed idle.
 *   speed       horizontal speed, m/s
 *   phase       gait phase in radians, PI per step (integrated from speed when omitted)
 *   stride      metres per step (strideLength(speed, mode) when omitted)
 *   sprint      0..1 how far into a sprint (derived from speed when omitted)
 *   grounded    false while airborne (default true)
 *   vy          vertical velocity, m/s; drives push-off, tuck, reach and the landing
 *   windup      true or 0..1 during the jump anticipation, before the feet leave the ground
 *   crouch, swim, dead   booleans or 0..1
 *   turn        yaw rate in rad/s, positive turning left; leans into the turn
 *   carry       0..1 load on the back; heavier posture (defaults to the setCarry value)
 *   flinch      0..1 hit reaction, flinchSide -1 or +1 picks the twist direction
 *   aim         0..1 (or true): the pistol is up and pointing; two hands standing still, one on the move
 *   aimPitch    radians, positive up: where the gun points, relative to level
 *   aimYaw      radians, positive left: where the gun points, relative to the way the body faces
 *   fire        pulse: 1 on the frame of a shot kicks the arm and wrist, then it settles by itself
 *   reload      0 when not reloading, else progress 0..1: lower the gun, swap the cell, bring it back
 *   seated      0..1 (or true): sitting in a vehicle, knees bent, both hands forward on a wheel or
 *               tiller. At 1 it replaces walking, running, crouching, jumping and swimming whatever
 *               else is passed; `turn` then steers the hands. The group origin is the floor under
 *               the seat: the hips sit about 0.53 x height / 1.8 above it and the feet rest on it
 *               about 0.6 m ahead. `speed` still streams the hair.
 *
 * The pistol sits in a thigh holster until aim, fire or reload asks for it, and goes back a few
 * seconds after the last of them. `muzzle` is an Object3D at the barrel tip (use its world matrix),
 * `aimWeight` is how far up the gun is (0..1) and `gunDrawn` says whether it is in the hand.
 *
 * `setOverlay(overlay | null)` lets another body be drawn in place of the built-in meshes (see
 * avatar.js). The joints, the pose logic, the pack and the pistol carry on underneath; `overlay`,
 * `pose` (the last pose passed to update) and `disposed` are there for whoever manages one.
 */
export function createCharacter(lookIn) {
  let look = normaliseLook(lookIn);
  let d = dims(look.body);
  let disposed = false;
  // One physically based material for the whole body. Roughness and metalness are 1 here and come
  // from the surface map, so skin, cloth, hair, leather, metal and the eyes each shade differently.
  const maps = makeMaps();
  const texture = makeTexture(maps.colour, true), surfaceMap = makeTexture(maps.surface, false);
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 1, map: texture, roughnessMap: surfaceMap, metalnessMap: surfaceMap });

  const G = (parent, name) => { const g = new THREE.Group(); g.name = `${name}Joint`; parent.add(g); return g; };   // meshes own the bare names
  const group = new THREE.Group();
  group.name = 'character';
  const body = G(group, 'body'), hips = G(body, 'hips'), pelvis = G(hips, 'pelvis');
  const spine = G(pelvis, 'spine'), chest = G(spine, 'chest'), neck = G(chest, 'neck'), head = G(neck, 'head');
  const hairPivot = G(head, 'hairSway'), hairTip = G(hairPivot, 'hairTip'), hairFront = G(head, 'hairFront'), pack = G(chest, 'pack');
  const tailL = G(pelvis, 'tailL'), tailR = G(pelvis, 'tailR');
  const limb = (parent, names) => { const a = G(parent, names[0]), b = G(a, names[1]), c = G(b, names[2]); return [a, b, c]; };
  const mkArm = (S) => { const [shoulder, elbow, wrist] = limb(chest, [`shoulder${S}`, `elbow${S}`, `wrist${S}`]); return { shoulder, elbow, wrist }; };
  const mkLeg = (S) => { const [hip, knee, ankle] = limb(pelvis, [`hip${S}`, `knee${S}`, `ankle${S}`]); return { hip, knee, ankle }; };
  const armL = mkArm('L'), armR = mkArm('R'), legL = mkLeg('L'), legR = mkLeg('R');
  const ARMS = [[armL, -1], [armR, 1]], LEGS = [[legL, -1], [legR, 1]];
  const joints = { body, hips, pelvis, spine, chest, neck, head, hair: hairPivot, pack, tailL, tailR, armL, armR, legL, legR };
  const bones = {
    pelvis, spine, chest, head, hair: hairPivot, hairTip, hairFront, pack, packRoll: pack, packPouch: pack, tailL, tailR,
    upperL: armL.shoulder, foreL: armL.elbow, handL: armL.wrist, upperR: armR.shoulder, foreR: armR.elbow, handR: armR.wrist,
    thighL: legL.hip, shinL: legL.knee, footL: legL.ankle, thighR: legR.hip, shinR: legR.knee, footR: legR.ankle
  };
  bones.gun = legR.hip;
  const muzzle = new THREE.Object3D();
  muzzle.name = 'muzzle';
  let meshes = {};
  let overlay = null;     // an optional stand-in body (see setOverlay), driven after every update
  const blend = {};       // the eased blend weights of the last update, handed to the overlay
  let lastPose = {};
  let packZ = 0, holsterR = 0.11, gunInHand = false, hairMin = -1.3, hairMax = 1.0;

  // Animation state. It lives outside the meshes so a new look keeps the current motion.
  let time = 0, phase = 0, carryW = 0;
  let moveB = 0, runB = 0, sprintB = 0, crouchB = 0, airB = 0, swimB = 0, swimMoveB = 0, deadB = 0, windB = 0, carryB = 0, leanB = 0, flinchB = 0;
  let extB = 0, tuckB = 0, reachB = 0, armAirB = 0, armUpB = 0, windArmB = 0;
  let wasDown = true, jumped = false, airTime = 0, lastVy = 0, runJ = 0, lead = -1, landA = 0, landT = 10;
  let hipY = d.hipStand, hairX = 0, hairZ = 0, tipX = 0, tipZ = 0, tailXL = 0, tailXR = 0, seatB = 0, seatV = 0;
  const foot = { x: 0, y: 0, pitch: 0 };
  let gunB = 0, kickB = 0, drawHold = 0, relB = 0;
  const v0 = new THREE.Vector3(), v1 = new THREE.Vector3(), qA = new THREE.Quaternion(), qB = new THREE.Quaternion();
  const eA = new THREE.Euler(0, 0, 0, 'YXZ');
  const handR = { x: 0, y: 0, z: 0 }, handL = { x: 0, y: 0, z: 0 };

  function layout() {
    hips.position.set(0, hipY, 0);
    spine.position.set(0, d.spineY, 0);
    chest.position.set(0, d.chestY, 0);
    neck.position.set(0, d.neckY, 0);
    head.position.set(0, d.headY, -0.012 * d.k);
    for (const [arm, side] of ARMS) {
      arm.shoulder.position.set(side * d.shoulder, d.shoulderY, 0);
      arm.elbow.position.set(0, -d.upper, 0);
      arm.wrist.position.set(0, -d.fore, 0);
    }
    for (const [leg, side] of LEGS) {
      leg.hip.position.set(side * d.hip, 0, 0);
      leg.knee.position.set(0, -d.L1, 0);
      leg.ankle.position.set(0, -d.L2, 0);
    }
    tailL.position.set(-0.085, -0.04 * d.k, 0.03);
    tailR.position.set(0.085, -0.04 * d.k, 0.03);
  }

  function clearMeshes() {
    for (const name of Object.keys(meshes)) {
      const m = meshes[name];
      if (m.parent) m.parent.remove(m);
      m.geometry.dispose();
    }
    meshes = {};
  }

  function build() {
    clearMeshes();
    d = dims(look.body);
    layout();
    const built = buildParts(look, d);
    for (const name of Object.keys(built.parts)) {
      const mesh = new THREE.Mesh(merge(built.parts[name]), material);
      mesh.name = name;
      mesh.castShadow = true;
      bones[name].add(mesh);
      meshes[name] = mesh;
    }
    hairPivot.position.set(built.swayPivot[0], built.swayPivot[1], built.swayPivot[2]);
    hairTip.position.set(built.tipPivot[0], built.tipPivot[1], built.tipPivot[2]);
    hairFront.position.set(built.frontPivot[0], built.frontPivot[1], built.frontPivot[2]);
    hairMin = built.swayLimit[0]; hairMax = built.swayLimit[1];
    packZ = d.chestD + built.tf + 0.002;
    pack.position.set(0, -0.175 * d.k, packZ);
    holsterR = built.holsterR;
    meshes.gun.add(muzzle);
    muzzle.position.set(GUN.MUZZLE[0] * d.k, GUN.MUZZLE[1] * d.k, GUN.MUZZLE[2] * d.k);
    pack.quaternion.identity();
    showMeshes();
    placeGun(gunInHand);
    applyCarry();
  }

  /** With an overlay on, only the parts it asks to keep (the pack, the pistol) stay drawn. */
  function showMeshes() {
    const keep = overlay && Array.isArray(overlay.keep) ? overlay.keep : [];
    for (const name of Object.keys(meshes)) {
      if (overlay && !keep.includes(name)) meshes[name].visible = false;
      else if (!overlay) meshes[name].visible = true;
    }
  }

  /**
   * Hands the drawing of the body to `next` (or back to the built-in meshes with null). An overlay
   * is `{ keep: [mesh names], update(dt, pose, blend), placeGun(gun, inHand, joint), release() }`;
   * it is called after every update with the pose and the eased blend weights, and may move the
   * `pack` joint and re-parent the pistol. If it throws it is dropped and the built-in body returns.
   */
  function setOverlay(next) {
    if (disposed) return false;
    const old = overlay;
    overlay = next && typeof next.update === 'function' ? next : null;
    if (old && old !== overlay && typeof old.release === 'function') { try { old.release(); } catch (e) { /* already gone */ } }
    pack.position.set(0, -0.175 * d.k, packZ);
    pack.quaternion.identity();
    showMeshes();
    applyCarry();
    placeGun(gunInHand);
    return overlay !== null;
  }

  /** The one pistol mesh moves between the right hand and the thigh holster. */
  function placeGun(inHand) {
    gunInHand = inHand;
    const gun = meshes.gun;
    if (!gun) return;
    const parent = inHand ? armR.wrist : legR.hip, hs = d.k * d.hand;
    if (gun.parent !== parent) parent.add(gun);
    // Barrel along the fingers, or down the thigh with the flat of the gun against the leg.
    if (inHand) {
      gun.position.set(GUN.HAND[0] * hs, GUN.HAND[1] * hs, GUN.HAND[2] * hs);
      gun.rotation.set(-Math.PI / 2, 0, 0, 'YXZ');
    } else {
      gun.position.set(holsterR * Math.cos(GUN.HOLSTER_TURN), GUN.HOLSTER_Y * d.k, holsterR * Math.sin(GUN.HOLSTER_TURN));
      gun.rotation.set(-Math.PI / 2, -GUN.HOLSTER_TURN, 0, 'YXZ');
    }
    gun.visible = true;
    if (overlay && typeof overlay.placeGun === 'function') {
      try { overlay.placeGun(gun, inHand, parent); } catch (e) { dropOverlay(); }
    }
  }

  function dropOverlay() {
    if (!overlay) return;
    const old = overlay;
    overlay = null;
    setOverlay(null);
    if (typeof old.release === 'function') { try { old.release(); } catch (e) { /* already gone */ } }
  }

  /**
   * Two-bone reach: turns the shoulder and bends the elbow so the wrist lands on (x, y, z), given
   * relative to the shoulder in chest space, blended over the pose already set by weight w.
   */
  function reachArm(arm, x, y, z, w) {
    if (!(w > 1e-3)) return;
    const U = d.upper, F = d.fore;
    const D = clamp(Math.hypot(x, y, z), 0.3 * (U + F), 0.985 * (U + F));
    const E = Math.PI - Math.acos(clamp((U * U + F * F - D * D) / (2 * U * F), -1, 1));
    v0.set(0, -U - F * Math.cos(E), -F * Math.sin(E)).normalize();   // the wrist before the shoulder turns
    v1.set(x, y, z);
    if (v1.lengthSq() < 1e-8) return;
    v1.normalize();
    qA.setFromUnitVectors(v0, v1);
    arm.shoulder.quaternion.slerp(qA, clamp(w, 0, 1));
    arm.elbow.rotation.x = lerp(arm.elbow.rotation.x, E, clamp(w, 0, 1));
  }

  function applyCarry() {
    const w = carryW, k = d.k;
    const sx = 1 + 0.2 * w, sy = 1 + 0.16 * w, sz = 1 + 1.0 * w;
    if (meshes.pack) meshes.pack.scale.set(sx, sy, sz);
    const rollS = smoothstep(0.25, 0.55, w), pouchS = smoothstep(0.6, 0.9, w);
    if (meshes.packRoll) {
      meshes.packRoll.visible = rollS > 0.01;
      meshes.packRoll.scale.setScalar(Math.max(0.01, rollS));
      meshes.packRoll.position.set(0, 0.425 * k * sy + 0.035 * k * rollS, 0.085 * k * sz);
    }
    if (meshes.packPouch) {
      meshes.packPouch.visible = pouchS > 0.01;
      meshes.packPouch.scale.setScalar(Math.max(0.01, pouchS));
      meshes.packPouch.position.set(0, 0.28 * k * sy, 0.195 * k * sz + 0.03 * k * pouchS);
    }
  }

  function setCarry(weight01) {
    carryW = clamp(num(weight01, 0), 0, 1);
    if (!disposed) applyCarry();
  }

  function setLook(next) {
    if (disposed) return;
    look = normaliseLook({ ...look, ...(next && typeof next === 'object' ? next : {}) });
    const stand = d.hipStand;
    build();
    hipY *= d.hipStand / stand;
    hips.position.y = hipY;
  }

  /** Where one foot wants to be in the gait cycle (ph in 0..1), relative to under the hip. */
  function gaitFoot(ph, duty, Af, Ab, lift, strike) {
    if (ph < duty) {
      const s = ph / duty;
      foot.x = lerp(Af, -Ab, s); foot.y = 0;
      foot.pitch = strike * (1 - smoothstep(0, 0.25, s)) - 0.75 * smoothstep(0.6, 1, s);
    } else {
      const u = (ph - duty) / (1 - duty);
      foot.x = lerp(-Ab, Af, u * u * (3 - 2 * u));
      foot.y = lift * Math.sin(Math.PI * (u + 0.35 * u * (1 - u)));   // peaks early: the heel comes up first
      foot.pitch = lerp(-0.75, strike, smoothstep(0.3, 1, u));
    }
  }

  function update(dtRaw, pose) {
    if (disposed) return;
    const q = pose || {};
    lastPose = q;
    const dt = clamp(Number.isFinite(dtRaw) ? dtRaw : 0, 0, 0.1);
    time += dt;
    const k = d.k, LL = d.LL;
    // Sitting takes the place of every way of moving on foot, so those inputs fade out as it comes in.
    const seatT = level(q.seated), afoot = 1 - seatT;
    const speedIn = Math.max(0, num(q.speed, 0)), speed = speedIn * afoot, vy = num(q.vy, 0) * afoot;
    const swimT = level(q.swim) * afoot, crouchT = level(q.crouch) * afoot, deadT = level(q.dead), windT = level(q.windup) * afoot;
    const airborne = q.grounded === false && swimT < 0.5 && seatT < 0.5;
    const carry = clamp(num(q.carry, carryW), 0, 1);
    const turn = num(q.turn, 0), fSide = q.flinchSide < 0 ? -1 : 1;
    const mode = swimT > 0.5 ? 'swim' : crouchT > 0.5 ? 'crouch' : 'ground';
    const stride = q.stride > 0 ? q.stride : strideLength(speed, mode);
    if (Number.isFinite(q.phase)) phase = q.phase;
    else if (!airborne) phase += ((speed * dt) / stride) * Math.PI + (swimT > 0.5 ? dt * 1.6 : 0);

    // --- jump tracking: takeoff, flight and landing are read from grounded and vy ---
    if (airborne) {
      if (wasDown) {
        runJ = smoothstep(2, 5, speed);
        lead = Math.cos(phase + lerp(0, 1.05, runB)) >= 0 ? -1 : 1;   // the thigh already forward leads
      }
      if (vy > 2 && (wasDown || vy > lastVy + 3)) { jumped = true; airTime = 0; extB = 1; }   // airB eases the legs into the push
      airTime += dt; lastVy = vy;
    } else {
      if (!wasDown && swimT < 0.5) {
        const v = Math.max(0, -lastVy);
        landA = clamp(0.03 * v, 0.05, 0.4) * smoothstep(1, 3, v);
        landT = 0;
      }
      jumped = false; airTime = 0; lastVy = 0;
    }
    wasDown = !airborne;
    landT += dt;

    // --- blend weights, all eased so nothing pops ---
    const k12 = damp(12, dt);
    moveB = lerp(moveB, swimT > 0.5 ? 0 : clamp(speed / 1.4, 0, 1), k12);
    runB = lerp(runB, smoothstep(2.2, 4.4, speed), k12);
    sprintB = lerp(sprintB, Number.isFinite(q.sprint) ? clamp(q.sprint, 0, 1) : smoothstep(P.WALK * 1.08, P.SPRINT, speed), k12);
    crouchB = lerp(crouchB, crouchT, k12);
    airB = lerp(airB, airborne ? 1 : 0, damp(airborne ? 40 : 24, dt));
    armAirB = lerp(armAirB, airborne ? 1 : 0, damp(14, dt));              // arms follow the legs, a beat later
    swimB = lerp(swimB, swimT, damp(7, dt));
    swimMoveB = lerp(swimMoveB, swimT * clamp(speed / (P.SWIM * 0.6), 0, 1), damp(6, dt));
    deadB = lerp(deadB, deadT, damp(8, dt));
    windB = lerp(windB, windT, damp(45, dt));
    windArmB = lerp(windArmB, windT, damp(windT > windArmB ? 45 : 16, dt));
    // eased twice over, so sitting down starts gently: straight legs bend fast for a small drop
    seatV = lerp(seatV, seatT, damp(9, dt));
    seatB = lerp(seatB, seatV, damp(9, dt));
    if (seatB < 1e-4 && seatT === 0) { seatB = 0; seatV = 0; }
    const sit = seatB * (1 - deadB);
    carryB = lerp(carryB, carry, damp(6, dt));
    leanB = lerp(leanB, clamp(turn * 0.05, -0.28, 0.28) * clamp(speed / P.WALK, 0, 1), damp(9, dt));
    flinchB = lerp(flinchB, level(q.flinch), damp(30, dt));
    const jw = jumped ? 1 : 0, k25 = damp(25, dt);
    extB = lerp(extB, airborne ? jw * smoothstep(2.5, 5.5, vy) : 0, k25);
    tuckB = lerp(tuckB, airborne ? jw * (1 - smoothstep(1, 5, Math.abs(vy))) * smoothstep(0.05, 0.2, airTime) : 0, k25);
    reachB = lerp(reachB, airborne ? smoothstep(2, 6, -vy) : 0, k25);
    armUpB = lerp(armUpB, airborne ? jw * smoothstep(0.5, 4, vy) : 0, damp(18, dt));   // arms stay up through the rise
    const wSum = Math.max(1, extB + tuckB + reachB), wE = extB / wSum, wT = tuckB / wSum, wR = reachB / wSum, wN = 1 - wE - wT - wR;

    // --- gait ---
    const g = runB, sp = sprintB, m = moveB * (1 - swimB), ground = 1 - airB;
    const duty = lerp(lerp(0.62, 0.28, g) - 0.05 * sp, 0.6, crouchB);
    const travel = Math.min(2 * stride * duty, 1.25 * LL);
    const Af = travel * lerp(0.5, 0.34, g), Ab = travel - Af;
    const lift = lerp(lerp(0.07, 0.26, g) + 0.14 * sp, 0.09, crouchB) * k;
    const strike = 0.3 * (1 - 0.7 * g);
    // The thigh swings ahead of the foot in a run, so arms and shoulders follow the thigh, not the footfall.
    const cyc = phase / TAU, s1 = Math.sin(phase);
    const c1 = Math.cos(phase + lerp(0, 1.05, g) + 0.15 * sp - 0.28 * crouchB);
    const breath = Math.sin(time * 1.9);
    const idle = (1 - m) * ground * (1 - swimB) * (1 - deadB) * (1 - seatB);
    const sway = Math.sin(time * 0.55) * idle;
    const land = landA * (13 * landT) * Math.exp(1 - 13 * landT);
    const land01 = clamp(land / 0.3, 0, 1.2);

    const bob = m * lerp(lerp(-0.012, 0.034, g), -0.012, crouchB) * -Math.cos(2 * TAU * (cyc - duty / 2)) * k;
    let hipT = d.hipStand - (0.03 + 0.035 * g) * k * m + bob - crouchB * 0.3 * k - carryB * 0.025 - windB * 0.17 * k - land * k - flinchB * 0.04;
    hipT = lerp(hipT, d.hipStand, swimB);
    hipT = lerp(hipT, d.hipSeat, seatB);
    hipT = lerp(hipT, 0.2 * k, deadB * (1 - swimB));
    hipY = lerp(hipY, Math.max(0.18 * k, hipT), damp(35, dt));

    // --- torso ---
    const yawAmp = lerp(0.07, 0.13, g) * m * ground;
    let pelPitch = -(0.03 + 0.04 * g + 0.05 * sp) * m - 0.22 * crouchB - 0.2 * windB - 0.18 * land01 + airB * (0.12 * wT - 0.12 * runJ * wE);
    let pelYaw = -yawAmp * c1;
    let pelRoll = -0.045 * s1 * m * ground + 0.03 * sway;
    let spPitch = -(0.02 + 0.06 * g + 0.08 * sp) * m - 0.15 * carryB - 0.3 * crouchB - 0.32 * windB - 0.42 * land01
      + airB * (0.1 * wE - 0.28 * wT - 0.1 * wR) + 0.3 * flinchB;
    let spYaw = yawAmp * 0.5 * c1;
    let chPitch = -(0.02 + 0.05 * sp) * m - 0.07 * carryB - 0.14 * crouchB - 0.1 * windB - 0.15 * land01 + 0.012 * breath;
    let chYaw = (yawAmp * 0.5 + lerp(0.08, 0.2, g) * m * ground) * c1 + 0.4 * flinchB * fSide;
    let chRoll = 0.04 * s1 * m * ground - 0.02 * sway;
    if (seatB > 0) {
      // seated: leaning back a little into the seat, square to the wheel, still breathing and flinching
      pelPitch = lerp(pelPitch, SEAT.LEAN, seatB); pelYaw = lerp(pelYaw, 0, seatB); pelRoll = lerp(pelRoll, 0, seatB);
      spPitch = lerp(spPitch, -0.6 * SEAT.LEAN + 0.3 * flinchB, seatB); spYaw = lerp(spYaw, 0, seatB);
      chPitch = lerp(chPitch, -0.25 * SEAT.LEAN + 0.012 * breath, seatB);
      chYaw = lerp(chYaw, 0.4 * flinchB * fSide, seatB); chRoll = lerp(chRoll, 0, seatB);
    }
    // --- pistol state: up to aim, a kick per shot, a reload, and back to the holster when left alone ---
    const aimT = level(q.aim), fireT = level(q.fire), reloadP = clamp(num(q.reload, 0), 0, 1);
    const aimPitch = clamp(num(q.aimPitch, 0), -1.3, 1.3), aimYaw = clamp(num(q.aimYaw, 0), -1.2, 1.2);
    if (aimT > 0 || fireT > 0 || reloadP > 0) drawHold = GUN.HOLSTER_AFTER; else drawHold = Math.max(0, drawHold - dt);
    if ((drawHold > 0) !== gunInHand) placeGun(drawHold > 0);
    gunB = lerp(gunB, aimT, damp(16, dt));
    if (gunB < 1e-4) gunB = 0;
    kickB = Math.max(kickB * (1 - damp(13, dt)), fireT);
    if (kickB < 1e-4) kickB = 0;
    const able = (1 - swimB) * (1 - deadB);
    const up = gunB * able;
    const relT = reloadP > 0 ? smoothstep(0, 0.14, reloadP) * (1 - smoothstep(0.86, 1, reloadP)) : 0;
    relB = lerp(relB, relT, damp(30, dt));
    const rel = relB * able;
    {
      // A gun arm should not swing with the stride, and the chest covers what the feet have not turned yet.
      const steady = 1 - 0.8 * up;
      pelYaw *= 1 - 0.4 * up; spYaw *= steady; chYaw *= steady; chRoll *= steady;
      spYaw += 0.35 * aimYaw * up; chYaw += 0.45 * aimYaw * up;
      spPitch += (0.1 * clamp(aimPitch, -0.6, 0.6) + 0.02 * kickB) * up;
    }
    const u8 = time % 8;
    const lookYaw = 0.55 * (Math.floor(time / 8) % 2 ? 1 : -1) * smoothstep(5, 5.6, u8) * (1 - smoothstep(6.6, 7.2, u8)) * idle * (1 - crouchB) * (1 - up) * (1 - rel);
    let headPitch = -(pelPitch + spPitch + chPitch) * 0.75 - 0.2 * flinchB + 0.02 * Math.sin(time * 0.8) * idle + 0.6 * aimPitch * up - 0.25 * rel * (1 - up);
    let headYaw = -(pelYaw + spYaw + chYaw) * 0.85 + lookYaw + 0.85 * aimYaw * up;

    const psi = phase;
    pelPitch = lerp(pelPitch, 0, swimB); pelYaw = lerp(pelYaw, 0, swimB); pelRoll = lerp(pelRoll, 0, swimB);
    spPitch = lerp(spPitch, 0.1 * swimMoveB, swimB); spYaw = lerp(spYaw, 0, swimB);
    chPitch = lerp(chPitch, 0, swimB); chRoll = lerp(chRoll, 0, swimB);
    chYaw = lerp(chYaw, 0.3 * Math.sin(psi) * swimMoveB, swimB);
    headPitch = lerp(headPitch, lerp(0.15, 0.95, swimMoveB), swimB); headYaw = lerp(headYaw, 0, swimB);
    headPitch = lerp(headPitch, -0.2, deadB);

    body.rotation.z = leanB;
    hips.position.set(0.012 * sway, hipY, 0);
    hips.rotation.x = -(0.25 + 1.15 * swimMoveB) * swimB + 1.45 * deadB;
    pelvis.rotation.set(pelPitch, pelYaw, pelRoll);
    spine.rotation.set(spPitch, spYaw, 0);
    chest.rotation.set(chPitch, chYaw, chRoll);
    neck.rotation.set(headPitch * 0.45, headYaw * 0.45, 0);
    head.rotation.set(headPitch * 0.55, headYaw * 0.55, 0);
    if (meshes.chest) meshes.chest.scale.set(1 + 0.008 * breath * (1 - m * 0.5), 1, 1 + 0.02 * breath * (1 - m * 0.5));

    // --- legs: foot targets on the ground and in the air, solved with two-bone IK ---
    for (const [leg, side] of LEGS) {
      const ph = ((cyc + (side > 0 ? 0.5 : 0)) % 1 + 1) % 1;
      gaitFoot(ph, duty, Af, Ab, lift, strike);
      const gPitch = foot.pitch * m;
      const gx = foot.x * m, gy = d.ankle + foot.y * m + Math.max(0, Math.sin(-gPitch)) * 0.17 * k - hipY;
      const isLead = side === lead;
      const extX = isLead ? 0.3 * runJ : -0.03 - 0.25 * runJ, extY = -LL * (isLead ? 0.995 - 0.3 * runJ : 0.995);
      const tuckX = isLead ? 0.12 + 0.24 * runJ : 0.12 - 0.42 * runJ, tuckY = -LL * (isLead ? 0.64 - 0.04 * runJ : 0.64 + 0.06 * runJ);
      const reachX = isLead ? 0.06 + 0.22 * runJ : 0.06 - 0.1 * runJ, reachY = -LL * 0.955;
      const neutX = 0.02 + (isLead ? 0.08 : -0.08) * runJ, neutY = -LL * 0.9;
      const ax = (wE * extX + wT * tuckX + wR * reachX + wN * neutX) * k;
      const ay = wE * extY + wT * tuckY + wR * reachY + wN * neutY;
      const aPitch = wE * -0.75 + wT * -0.35 + wR * (isLead ? 0.2 : 0.08) + wN * -0.3;
      // Sitting moves the foot target out to where a seated foot rests, so the same leg solver
      // carries the leg from standing to sitting and back without a jump.
      const fx = lerp(lerp(gx, ax, airB), d.seatFootX, seatB), fy = lerp(lerp(gy, ay, airB), d.ankle - d.hipSeat, seatB), pitch = lerp(lerp(gPitch, aPitch, airB), SEAT.FOOT, seatB);

      // Reach eases into full extension while moving, so a leg never snaps straight or locks.
      const raw = Math.hypot(fx, fy), soft = 0.955 * LL, hard = 0.999 * LL;
      const eased = raw > soft ? soft + (hard - soft) * (1 - Math.exp(-(raw - soft) / (hard - soft))) : raw;
      const D = clamp(lerp(raw, eased, Math.max(m * ground, airB * (1 - wE))), 0.3 * LL, hard);   // but the push-off is a full extension
      const kneeIn = Math.acos(clamp((d.L1 * d.L1 + d.L2 * d.L2 - D * D) / (2 * d.L1 * d.L2), -1, 1));
      const knee = -(Math.PI - kneeIn);
      const th = Math.atan2(fx, -fy) + Math.acos(clamp((d.L1 * d.L1 + D * D - d.L2 * d.L2) / (2 * d.L1 * D), -1, 1));
      let hipA = th - pelPitch, kneeA = knee, ankleA = pitch - th - knee;

      const off = side > 0 ? Math.PI : 0;
      const kick = Math.sin(phase * 3 + off), tread = time * 3.2 + off;
      hipA = lerp(hipA, lerp(0.55 + 0.35 * Math.sin(tread), 0.08 + 0.3 * kick, swimMoveB), swimB);
      kneeA = lerp(kneeA, lerp(-1.0 - 0.3 * Math.cos(tread), -0.3 - 0.25 * Math.max(0, -kick), swimMoveB), swimB);
      ankleA = lerp(ankleA, lerp(-0.2, -0.7, swimMoveB), swimB);
      hipA = lerp(hipA, 0.1 + 0.08 * side, deadB); kneeA = lerp(kneeA, -0.3 - 0.1 * side, deadB); ankleA = lerp(ankleA, -0.4, deadB);

      leg.hip.rotation.set(hipA, -pelYaw * 0.8 * (1 - swimB), -pelRoll - side * (0.02 * (1 - m) + SEAT.SPLAY * sit));
      leg.knee.rotation.x = kneeA;
      leg.ankle.rotation.set(ankleA, -side * 0.1 * (1 - m) * ground, 0);
      if (side < 0) tailXL = tailTarget(tailXL, th, pelPitch, speedIn, vy, dt); else tailXR = tailTarget(tailXR, th, pelPitch, speedIn, vy, dt);
    }

    // --- arms ---
    const swing = m * lerp(0.42, 0.6, g) * (1 + 0.2 * sp) * (1 - 0.4 * carryB) * (1 - 0.4 * crouchB);
    for (const [arm, side] of ARMS) {
      const fwd = side * c1;                               // the arm opposite the forward leg is forward
      let X = swing * fwd + 0.08 * g * m + 0.25 * crouchB + 0.03 * Math.sin(time * 0.9 + side) * idle;
      let E = 0.14 + m * lerp(0.18, 1.35, g) + 0.2 * sp * m + 0.22 * g * m * fwd + 0.5 * crouchB + 0.25 * carryB;
      let Z = 0.07 + 0.04 * g * m + 0.05 * crouchB + 0.012 * breath * idle;
      const drive = side === -lead;
      const aX = lerp(lerp(lerp(0.7, drive ? 1.0 : 0.3, runJ), 0.35, reachB), lerp(2.4, drive ? 1.7 : -0.8, runJ), armUpB);
      const aE = lerp(lerp(0.9, 0.55, reachB), lerp(0.4, 1.2, runJ), armUpB);
      const aZ = lerp(lerp(0.45, 0.85, reachB), 0.15, armUpB);
      X = lerp(X, aX, armAirB); E = lerp(E, aE, armAirB); Z = lerp(Z, aZ, armAirB);
      X = lerp(X, -1.0, windArmB) + 0.5 * land01 + 0.55 * flinchB;
      E = lerp(E, 0.35, windArmB) + 0.4 * land01 + 0.9 * flinchB;
      Z = lerp(Z, 0.2, windArmB) + 0.2 * flinchB;
      const a = psi + (side > 0 ? Math.PI : 0), back = Math.max(0, -Math.sin(a));
      const crawlX = 1.55 + 1.35 * Math.cos(a), crawlZ = 0.15 + 0.75 * back, crawlE = 0.25 + 1.0 * back + 0.45 * Math.max(0, Math.sin(a));
      const scull = Math.sin(time * 2.6 + side);
      X = lerp(X, lerp(0.55 + 0.2 * scull, crawlX, swimMoveB), swimB);
      Z = lerp(Z, lerp(0.85 + 0.25 * scull, crawlZ, swimMoveB), swimB);
      E = lerp(E, lerp(0.6, crawlE, swimMoveB), swimB);
      X = lerp(X, -0.2, deadB); Z = lerp(Z, 1.0, deadB); E = lerp(E, 0.3, deadB);
      arm.shoulder.rotation.set(X, side * 0.3 * g * m * ground * (1 - swimB), side * Z);
      arm.shoulder.position.y = d.shoulderY + 0.004 * breath * (1 - m);
      arm.elbow.rotation.x = E;
      arm.wrist.rotation.set(0.1 + 0.15 * g * m, 0, 0);
      if (sit > 1e-3) {
        // both hands out to the wheel or tiller; turning lifts the outside hand and drops the inside one
        const steer = clamp(turn * 0.5, -1, 1) * SEAT.STEER * k;
        reachArm(arm, -side * SEAT.HAND[0] * k, SEAT.HAND[1] * k + side * steer, SEAT.HAND[2] * k, sit);
        arm.wrist.rotation.x = lerp(arm.wrist.rotation.x, -0.25, sit);
      }
    }

    // --- pistol arms: reach to where the gun should be, then square the wrist to the aim exactly ---
    if (up > 1e-3 || rel > 1e-3) {
      const armLen = d.upper + d.fore;
      const two = up * (1 - m) * ground;                       // both hands when standing still
      const pl = aimPitch - (hips.rotation.x + pelPitch + spPitch + chPitch);   // the aim, as the chest sees it
      const cp = Math.cos(pl), sp2 = Math.sin(pl);
      const pitchInto = (out, x, y, z) => { out.x = x; out.y = y * cp - z * sp2; out.z = y * sp2 + z * cp; };
      // right hand: out along the aim from the shoulder, drawn in to the centre line for a two-handed hold
      const reach = armLen * lerp(GUN.REACH_ONE, GUN.REACH_TWO, two) - GUN.KICK_BACK * kickB * k;
      const inX = lerp(0.03, -0.13, two) * k;
      pitchInto(handR, inX, 0.04 * k + 0.012 * kickB, -reach);
      const rx = -0.1 * k, ry = -0.2 * k, rz = -0.25 * k;      // the reload hold, low in front of the chest
      const hx = lerp(handR.x, rx, rel), hy = lerp(handR.y, ry, rel), hz = lerp(handR.z, rz, rel);
      const wR = Math.max(up, rel);
      reachArm(armR, hx, hy, hz, wR);

      // left hand: supports the grip, or goes gun, belt, gun during a reload
      const toGun = smoothstep(0.08, 0.25, reloadP) * (1 - smoothstep(0.3, 0.45, reloadP)) + smoothstep(0.55, 0.72, reloadP) * (1 - smoothstep(0.86, 0.98, reloadP));
      const toBelt = smoothstep(0.3, 0.45, reloadP) * (1 - smoothstep(0.55, 0.72, reloadP));
      const wSupport = two * (1 - rel), wSwap = rel * clamp(toGun + toBelt, 0, 1), wL = wSupport + wSwap;
      if (wL > 1e-3) {
        const across = 2 * d.shoulder;                         // from the left shoulder to the right one
        pitchInto(handL, across + inX - 0.03 * k, -0.055 * k, -reach + 0.015 * k);
        const share = toGun + toBelt > 1e-4 ? toGun / (toGun + toBelt) : 1;
        const sx = lerp(0.03 * k, across + hx - 0.035 * k, share), sy = lerp(-0.4 * k, hy - 0.06 * k, share), sz = lerp(-0.11 * k, hz + 0.03 * k, share);
        const f = wSwap / wL;
        reachArm(armL, lerp(handL.x, sx, f), lerp(handL.y, sy, f), lerp(handL.z, sz, f), wL);
      }

      // The forearm ends up wherever the reach put it; the hand makes up the difference, so the
      // barrel points along aimPitch and aimYaw whatever the stride and the torso are doing.
      qB.copy(body.quaternion).multiply(hips.quaternion).multiply(pelvis.quaternion).multiply(spine.quaternion)
        .multiply(chest.quaternion).multiply(armR.shoulder.quaternion).multiply(armR.elbow.quaternion).invert();
      eA.set(lerp(aimPitch + GUN.KICK_PITCH * kickB, 0.6, rel) + Math.PI / 2, lerp(aimYaw, 0.5, rel), 0, 'YXZ');
      qA.setFromEuler(eA);
      armR.wrist.quaternion.slerp(qB.multiply(qA), wR);
    }

    // --- hair and coat tails trail behind the motion and hang towards the ground ---
    const worldPitch = hips.rotation.x + pelPitch + spPitch + chPitch + headPitch;
    const hairT = clamp(-worldPitch - speedIn * 0.045 * (1 - swimB) + vy * 0.035 * airB + 0.07 * m * Math.sin(2 * phase), hairMin, hairMax);
    hairX = lerp(hairX, hairT, damp(9, dt));
    hairZ = lerp(hairZ, clamp(-turn * 0.04 - leanB + 0.07 * m * s1, -0.6, 0.6), damp(7, dt));
    hairPivot.rotation.set(hairX, 0, hairZ);
    // The end of a long tail follows a beat behind the rest of it and bounces with the stride;
    // loose strands by the face trail back a little and never swing forward into it.
    tipX = lerp(tipX, hairX, damp(4.5, dt)); tipZ = lerp(tipZ, hairZ, damp(4, dt));
    hairTip.rotation.set(clamp(0.9 * (tipX - hairX) + 0.05 * m * Math.sin(2 * phase - 0.9), -0.7, 0.7), 0, clamp(0.9 * (tipZ - hairZ), -0.5, 0.5));
    hairFront.rotation.set(clamp(0.3 * hairX, -0.4, 0.06) + 0.012 * Math.sin(time * 1.3) * (1 - m), 0, clamp(0.3 * hairZ, -0.15, 0.15));
    tailL.rotation.set(tailXL, 0, -0.04 - 0.05 * m);
    tailR.rotation.set(tailXR, 0, 0.04 + 0.05 * m);

    if (overlay) {
      blend.move = moveB; blend.run = runB; blend.sprint = sprintB; blend.crouch = crouchB; blend.air = airB;
      blend.swim = swimB; blend.dead = deadB; blend.seat = seatB; blend.wind = windB; blend.land = land01;
      blend.gun = up; blend.reload = rel; blend.flinch = flinchB; blend.lean = leanB; blend.hipStand = d.hipStand; blend.k = d.k;
      try { overlay.update(dt, q, blend); } catch (e) { dropOverlay(); }
    }
  }

  function tailTarget(current, thigh, pelPitch, speed, vy, dt) {
    const target = clamp(-(hips.rotation.x + pelPitch) + Math.min(0, thigh) * 0.85 - speed * 0.03 * (1 - swimB) + vy * 0.04 * airB, -1.4, 0.5);
    return lerp(current, target, damp(10, dt));
  }

  function dispose() {
    if (disposed) return;
    if (overlay && typeof overlay.release === 'function') { try { overlay.release(); } catch (e) { /* already gone */ } }
    overlay = null;
    disposed = true;
    clearMeshes();
    material.dispose();
    texture.dispose();
    surfaceMap.dispose();
    if (group.parent) group.parent.remove(group);
    group.clear();
  }

  build();
  update(0, {});

  return {
    group, joints, muzzle,
    get aimWeight() { return gunB; },
    get gunDrawn() { return gunInHand; },
    get look() { return look; },
    get height() { return d.h; },
    get overlay() { return overlay; },
    get pose() { return lastPose; },
    get disposed() { return disposed; },
    setLook, update, setCarry, setOverlay, dispose
  };
}
