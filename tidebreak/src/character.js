// A parametric human built entirely in code: smooth lofted forms on a real joint hierarchy,
// dressed and styled from LOOKS in config.js, and animated from a small pose description.
// Runs headless: with no `document` the cloth and hair texture is skipped and plain colour is used.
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
    hipW: 0.166, hipD: 0.114, arm: 0.86, leg: 0.95, neck: 0.047, jaw: 0.86, bust: 0.02, hand: 0.9
  }
};

function dims(body) {
  const b = BODIES[body] || BODIES.female, k = b.h / BASE_HEIGHT;
  const L1 = 0.442 * k, L2 = 0.437 * k, ankle = 0.08 * k;
  return {
    ...b, k, L1, L2, ankle, LL: L1 + L2,
    hipY: L1 + L2 + ankle, hipStand: ankle + (L1 + L2) * 0.992,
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
// Geometry helpers. Everything is a loft (stacked elliptical rings with rounded caps) or an
// ellipsoid, so silhouettes stay smooth. Each piece carries vertex colours and band UVs so that
// every bone needs only one mesh and the whole character shares one material.

const hex = (h) => new THREE.Color(h);
const mix = (a, b, t) => a.clone().lerp(b, t);
const dark = (c, f) => c.clone().multiplyScalar(f);
const ring = (r) => [r[0], r[1], r[2] === undefined ? r[1] : r[2], r[3] || 0, r[4] || 0];
const grow = (rings, f) => rings.map(ring).map((r) => [r[0], r[1] + f, r[2] + f, r[3], r[4]]);

/** The ring at height y, interpolated; clamps to the nearest end outside the range. */
function ringAt(rings, y) {
  const R = rings.map(ring);
  for (let i = 1; i < R.length; i += 1) {
    const a = R[i - 1], b = R[i];
    if (y >= Math.min(a[0], b[0]) && y <= Math.max(a[0], b[0])) {
      const t = (y - a[0]) / ((b[0] - a[0]) || 1);
      return a.map((v, n) => lerp(v, b[n], t));
    }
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

/** UV bands of the shared texture: cloth weave at the bottom, hair streaks above it, white on top. */
function bandUV(geo, kind, height) {
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i += 1) {
    if (kind === 'cloth') uv.setXY(i, uv.getX(i), 0.02 + clamp(uv.getY(i), 0, 1) * clamp((height || 0.2) * 1.1, 0.08, 0.56));
    else if (kind === 'hair') uv.setXY(i, uv.getX(i), 0.66 + clamp(uv.getY(i), 0, 1) * 0.12);
    else uv.setXY(i, 0.5, 0.93);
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
 * Rings are [y, rx, rz = rx, cz = 0, cx = 0]. Options: segs, p (below 1 squares the section),
 * capA and capB (dome height as a fraction of the end radius, first and last ring as given),
 * col (a Color, or (sin, cos, y) => Color where sin is +right and cos is +back), kind.
 */
function loft(rings, o = {}) {
  const segs = o.segs || 12, p = o.p || 1;
  let R = rings.map(ring);
  let capA = o.capA === undefined ? 0.5 : o.capA, capB = o.capB === undefined ? 0.5 : o.capB;
  if (R[R.length - 1][0] < R[0][0]) { R = R.slice().reverse(); const t = capA; capA = capB; capB = t; }
  const a = R[0], b = R[R.length - 1], ma = Math.min(a[1], a[2]), mb = Math.min(b[1], b[2]);
  const height = b[0] - a[0];
  R = [
    [a[0] - capA * ma, 0, 0, a[3], a[4]], [a[0] - capA * ma * 0.5, a[1] * 0.74, a[2] * 0.74, a[3], a[4]],
    ...R,
    [b[0] + capB * mb * 0.5, b[1] * 0.74, b[2] * 0.74, b[3], b[4]], [b[0] + capB * mb, 0, 0, b[3], b[4]]
  ];
  const n = R.length, row = segs + 1, count = n * row;
  const pos = new Float32Array(count * 3), uv = new Float32Array(count * 2), colour = new Float32Array(count * 3);
  const isFn = typeof o.col === 'function';
  for (let i = 0; i < n; i += 1) {
    const r = R[i];
    for (let j = 0; j <= segs; j += 1) {
      const ang = (j / segs) * TAU, s0 = Math.sin(ang), c0 = Math.cos(ang);
      const s = p === 1 ? s0 : Math.sign(s0) * Math.abs(s0) ** p, c = p === 1 ? c0 : Math.sign(c0) * Math.abs(c0) ** p;
      const v = i * row + j;
      pos[v * 3] = r[4] + r[1] * s; pos[v * 3 + 1] = r[0]; pos[v * 3 + 2] = r[3] + r[2] * c;
      uv[v * 2] = j / segs; uv[v * 2 + 1] = i / (n - 1);
      const cl = isFn ? o.col(s0, c0, r[0]) : o.col;
      colour[v * 3] = cl.r; colour[v * 3 + 1] = cl.g; colour[v * 3 + 2] = cl.b;
    }
  }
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
    if (i === 0 || i === n - 1) { for (let j = 0; j <= segs; j += 1) nor.setXYZ(v0 + j, 0, i === 0 ? -1 : 1, 0); continue; }
    const x = nor.getX(v0) + nor.getX(v1), y = nor.getY(v0) + nor.getY(v1), z = nor.getZ(v0) + nor.getZ(v1);
    const l = Math.hypot(x, y, z) || 1;
    nor.setXYZ(v0, x / l, y / l, z / l); nor.setXYZ(v1, x / l, y / l, z / l);
  }
  return bandUV(geo, o.kind, height);
}

/** An ellipsoid at (x, y, z). */
function ball(rx, ry, rz, x, y, z, color, kind, ws = 10, hs = 7) {
  const geo = new THREE.SphereGeometry(1, ws, hs);
  geo.scale(rx, ry, rz);
  geo.translate(x, y, z);
  return bandUV(paint(geo, color), kind, ry * 2);
}

/** A rounded box, w along x, h along y, d along z, centred at (x, y, z). */
function pad(w, h, d, x, y, z, color, kind) {
  const geo = loft([[-h / 2, w / 2, d / 2], [h / 2, w / 2, d / 2]], { segs: 12, p: 0.5, capA: 0.3, capB: 0.3, col: color, kind });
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

/** Cloth weave, hair streaks and plain white in three bands. Null where there is no DOM. */
function makeTexture() {
  if (typeof document === 'undefined') return null;
  const S = 256, canvas = document.createElement('canvas');
  canvas.width = S; canvas.height = S;
  const ctx = canvas.getContext && canvas.getContext('2d');
  if (!ctx) return null;
  const img = ctx.createImageData(S, S), data = img.data, rng = mulberry32(977);
  const streak = Array.from({ length: S }, () => rng());
  for (let y = 0; y < S; y += 1) {
    const v = 1 - (y + 0.5) / S;                      // flipY: the canvas bottom is v = 0
    for (let x = 0; x < S; x += 1) {
      let g = 255;
      if (v < 0.61) {
        const over = ((x >> 1) + (y >> 1)) % 2 === 0;
        const thread = over ? (x % 2 === 0 ? 1 : 0.55) : (y % 2 === 0 ? 0.8 : 0.3);
        const mottle = Math.sin((x / S) * TAU * 3 + 1.3) * Math.sin((y / S) * TAU * 4 + 0.4) + 0.6 * Math.sin((x / S) * TAU * 7 + (y / S) * TAU * 5);
        g = 226 + 24 * thread + 5 * mottle + 4 * (rng() - 0.5);
      } else if (v < 0.81) {
        const sA = streak[x], sB = streak[(x + 1) % S], sC = streak[(x + S - 1) % S];
        g = 208 + 44 * (0.5 * sA + 0.25 * sB + 0.25 * sC) + 3 * (rng() - 0.5);
      }
      const i = (y * S + x) * 4, c = clamp(Math.round(g), 0, 255);
      data[i] = c; data[i + 1] = c; data[i + 2] = c; data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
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
  const canvas = hex(PALETTE.wood);
  const id = look.outfit;

  // --- outfit description ---
  const O = {
    explorer: { top: pri, tf: 0.012, sleeve: 'rolled', sf: 0.012, hem: 0, legs: sec, lf: 0.014, shoe: 'boots', shoeCol: dark(mix(sec, leather, 0.65), 0.75) },
    islander: { top: pri, tf: 0.02, sleeve: 'short', sf: 0.02, hem: 0.075, legs: sec, lf: 0.022, shorts: true, shoe: 'sandals', shoeCol: dark(leather, 0.8) },
    diver: { top: (s) => (Math.abs(s) > 0.8 ? pri : sec), tf: 0.004, sleeve: 'long', sf: 0.004, hem: 0, legs: sec, lf: 0.004, shoe: 'booties', shoeCol: dark(sec, 0.6) },
    street: { top: pri, tf: 0.024, sleeve: 'long', sf: 0.02, hem: 0.06, legs: sec, lf: 0.02, shoe: 'trainers', shoeCol: white },
    tactical: { top: mix(sec, hex(PALETTE.rock), 0.3), tf: 0.01, sleeve: 'long', sf: 0.01, hem: 0, legs: sec, lf: 0.016, shoe: 'boots', shoeCol: gear, glove: gear },
    drifter: { top: null, tf: 0.03, sleeve: 'long', sf: 0.022, hem: 0, legs: sec, lf: 0.014, shoe: 'shoes', shoeCol: dark(leather, 0.6) }
  }[id];
  const tee = mix(sec, white, 0.72);
  if (id === 'drifter') O.top = (s, c) => (c < -0.82 ? tee : c < -0.7 ? dark(pri, 0.75) : pri);
  const armCol = (side) => (id === 'diver' ? (s) => (side * s > 0.8 ? pri : sec) : id === 'drifter' ? pri : typeof O.top === 'function' ? pri : O.top);
  const legCol = (side) => (id === 'diver' ? (s) => (side * s > 0.8 ? pri : sec) : id === 'street' ? (s) => (side * s > 0.9 ? white : sec) : O.legs);
  const hipCol = id === 'diver' ? (s) => (Math.abs(s) > 0.86 ? pri : sec) : id === 'street' ? (s) => (Math.abs(s) > 0.95 ? white : sec) : O.legs;
  const tf = O.tf, lf = O.lf, sf = O.sf;
  let holsterR = 0.11;
  /** Front surface (z, negative) of a squared loft at height y and offset x. */
  const surface = (rings, p) => (y, x) => {
    const r = ringAt(rings, y), e = 2 / p;
    return r[3] - r[2] * Math.max(0, 1 - Math.min(1, Math.abs(x / r[1])) ** e) ** (1 / e);
  };

  // --- pelvis ---
  const pelvisRings = [
    [-0.095 * k, d.hipW * 0.5, d.hipD * 0.7, 0.004], [-0.05 * k, d.hipW * 0.94, d.hipD, 0.01], [0, d.hipW, d.hipD * 1.02, 0.012],
    [0.06 * k, lerp(d.hipW, d.waistW, 0.55), lerp(d.hipD, d.waistD, 0.5), 0.006], [0.125 * k, d.waistW, d.waistD, 0]
  ];
  add('pelvis', loft(grow(pelvisRings, lf), { segs: 16, p: 0.85, col: hipCol, kind: 'cloth' }));

  // --- abdomen (on the spine joint) and chest ---
  const abdomen = [
    [0.17 * k, d.chestW * 0.97, d.chestD * 0.97], [0.1 * k, lerp(d.waistW, d.chestW, 0.55), lerp(d.waistD, d.chestD, 0.5)],
    [0.03 * k, d.waistW, d.waistD], [-0.05 * k, d.waistW * 1.01, d.waistD]
  ];
  if (O.hem) {
    abdomen.push([-0.08 * k, lerp(d.waistW, d.hipW, 0.7), lerp(d.waistD, d.hipD, 0.7), 0.006]);
    abdomen.push([-(0.08 + O.hem) * k, d.hipW + 0.008, d.hipD + 0.008, 0.011]);
  }
  add('spine', loft(grow(abdomen, tf), { segs: 16, p: 0.85, col: O.top, kind: 'cloth', capA: 0.2, capB: 0.05 }));
  const chestRings = [
    [-0.05 * k, lerp(d.waistW, d.chestW, 0.5), lerp(d.waistD, d.chestD, 0.5), 0],
    [0.03 * k, d.chestW * 0.98, d.chestD + d.bust * 0.4, -d.bust * 0.4],
    [0.11 * k, d.chestW * 1.02, d.chestD * 1.03 + d.bust * 0.7, -0.004 - d.bust * 0.7],
    [0.19 * k, d.chestW * 1.04, d.chestD + d.bust * 0.2, -d.bust * 0.2],
    [0.25 * k, d.shoulder * 0.97, d.chestD * 0.86, 0.004], [0.295 * k, d.shoulder * 0.6, d.chestD * 0.62, 0.008],
    [0.33 * k, d.neck * 1.3, d.neck * 1.25, 0.004]
  ];
  add('chest', loft(grow(chestRings, tf), { segs: 16, p: 0.85, col: O.top, kind: 'cloth', capA: 0.2, capB: 0.2 }));
  const chestZ = surface(grow(chestRings, tf), 0.85), bellyZ = surface(grow(abdomen, tf), 0.85);
  add('chest', loft([[0.3 * k, d.neck * 1.06, d.neck * 1.06, 0.004], [0.37 * k, d.neck, d.neck, -0.004], [0.43 * k, d.neck * 0.98, d.neck, -0.012]], { col: skin, capA: 0, capB: 0.3 }));

  // --- arms, legs, hands, feet ---
  const ar = d.arm, lg = d.leg;
  const upper = [[0.04 * k, 0.036 * ar], [0, 0.05 * ar], [-0.09 * k, 0.046 * ar], [-0.2 * k, 0.04 * ar], [-d.upper, 0.037 * ar]];
  const fore = [[0.025 * k, 0.036 * ar], [-0.05 * k, 0.04 * ar], [-0.15 * k, 0.034 * ar], [-d.fore, 0.026 * ar]];
  const thigh = [[0.045 * k, 0.066 * lg], [0, 0.082 * lg], [-0.13 * k, 0.078 * lg], [-0.3 * k, 0.062 * lg], [-d.L1, 0.053 * lg]];
  const shin = [[0.03 * k, 0.05 * lg], [-0.03 * k, 0.052 * lg], [-0.13 * k, 0.054 * lg, 0.054 * lg, 0.008], [-0.3 * k, 0.04 * lg, 0.04 * lg, 0.003], [-d.L2, 0.034 * lg]];
  const hs = k * d.hand;
  const hand = [[0.006 * hs, 0.014 * hs, 0.024 * hs], [-0.045 * hs, 0.016 * hs, 0.04 * hs], [-0.09 * hs, 0.015 * hs, 0.042 * hs, -0.002], [-0.14 * hs, 0.012 * hs, 0.034 * hs, -0.01], [-0.175 * hs, 0.008 * hs, 0.02 * hs, -0.018]];

  /** A foot along -Z with its sole on the ground plane of the ankle joint. */
  const foot = (color, kind, sx = 1, sy = 1, sz = 1) => {
    const g = loft([[0, 0.03, 0.03, 0.036], [0.05, 0.04, 0.042, 0.042], [0.12, 0.044, 0.036, 0.036], [0.2, 0.047, 0.024, 0.024], [0.255, 0.036, 0.016, 0.016]],
      { col: color, kind, capA: 0.6, capB: 0.6 });
    g.rotateX(-Math.PI / 2);
    g.scale(sx * k, sy * k, sz * k);
    g.translate(0, -d.ankle, 0.065 * k);
    return g;
  };

  for (const side of [-1, 1]) {
    const S = side < 0 ? 'L' : 'R', ac = armCol(side), lc = legCol(side);
    // arms
    if (O.sleeve === 'long') {
      add(`upper${S}`, loft(grow(upper, sf), { col: ac, kind: 'cloth' }));
      add(`fore${S}`, loft(grow(fore, sf * 0.85), { col: ac, kind: 'cloth' }));
    } else {
      const end = O.sleeve === 'short' ? -0.14 * k : -0.25 * k;
      add(`upper${S}`, loft(upper, { col: skin }));
      add(`upper${S}`, loft(grow(slice(upper, 0.04 * k, end), sf), { col: ac, kind: 'cloth', capB: 0.1 }));
      add(`fore${S}`, loft(fore, { col: skin }));
      if (O.sleeve === 'rolled') {
        const r = ringAt(upper, end)[1] + sf;
        add(`upper${S}`, loft([[end + 0.03 * k, r + 0.004], [end + 0.012 * k, r + 0.012], [end - 0.008 * k, r + 0.004]], { col: dark(pri, 0.82), kind: 'cloth', capA: 0.2, capB: 0.2 }));
      }
    }
    add(`hand${S}`, loft(hand, { col: O.glove || skin, segs: 10 }));
    add(`hand${S}`, ball(0.011 * hs, 0.03 * hs, 0.012 * hs, 0, -0.07 * hs, -0.042 * hs, O.glove || skin, 'plain', 8, 6));
    // legs
    if (O.shorts) {
      add(`thigh${S}`, loft(thigh, { col: skin }));
      const leg = grow(slice(thigh, 0.045 * k, -0.25 * k), lf);
      leg[leg.length - 1][1] += 0.008; leg[leg.length - 1][2] += 0.008;
      add(`thigh${S}`, loft(leg, { col: lc, kind: 'cloth', capB: 0.05 }));
      add(`shin${S}`, loft(shin, { col: skin }));
    } else {
      add(`thigh${S}`, loft(grow(thigh, lf), { col: lc, kind: 'cloth' }));
      add(`shin${S}`, loft(grow(shin, lf * (id === 'street' ? 0.8 : 1)), { col: lc, kind: 'cloth' }));
    }
    // feet
    const shaft = (top, extra, color) => add(`shin${S}`, loft(grow(slice(shin, -d.L2 + top * k, -d.L2), lf + extra), { col: color, capA: 0.15, capB: 0.3 }));
    if (O.shoe === 'boots') {
      add(`foot${S}`, foot(O.shoeCol, 'plain', 1.16, 1.1, 1.1));
      add(`foot${S}`, foot(dark(O.shoeCol, 0.6), 'plain', 1.22, 0.26, 1.13));
      shaft(id === 'tactical' ? 0.2 : 0.15, 0.012, O.shoeCol);
    } else if (O.shoe === 'sandals') {
      add(`foot${S}`, foot(skin, 'plain'));
      add(`foot${S}`, foot(O.shoeCol, 'plain', 1.12, 0.2, 1.05));
      add(`foot${S}`, pad(0.1 * k, 0.014 * k, 0.03 * k, 0, -d.ankle + 0.062 * k, -0.07 * k, sec, 'cloth'));
      add(`foot${S}`, pad(0.105 * k, 0.012 * k, 0.026 * k, 0, -d.ankle + 0.04 * k, -0.14 * k, sec, 'cloth'));
    } else if (O.shoe === 'trainers') {
      add(`foot${S}`, foot(O.shoeCol, 'plain', 1.15, 1.08, 1.1));
      add(`foot${S}`, foot(pri, 'plain', 1.22, 0.3, 1.14));
      shaft(0.05, 0.004, dark(sec, 0.75));
    } else if (O.shoe === 'booties') {
      add(`foot${S}`, foot(O.shoeCol, 'plain', 1.06, 1.04, 1.04));
      shaft(0.06, 0.004, pri);
    } else {
      add(`foot${S}`, foot(O.shoeCol, 'plain', 1.12, 1.04, 1.1));
      add(`foot${S}`, foot(dark(O.shoeCol, 0.55), 'plain', 1.17, 0.22, 1.13));
    }

    // --- per-side outfit details ---
    const thighR = 0.074 * lg + lf;
    if (side > 0) {
      // Thigh holster for the pistol: a shell and the strap that holds it. It sits round towards
      // the back of the leg, where a hanging hand and a swinging arm do not pass through it.
      const sr = ringAt(thigh, -0.13 * k)[1] + lf + 0.005, shell = pad(0.024, 0.15 * k, 0.074, 0, 0, 0, gear, 'plain');
      shell.rotateY(-GUN.HOLSTER_TURN);
      shell.translate((thighR + 0.008) * Math.cos(GUN.HOLSTER_TURN), -0.2 * k, (thighR + 0.008) * Math.sin(GUN.HOLSTER_TURN));
      add(`thigh${S}`, shell);
      add(`thigh${S}`, loft([[-0.118 * k, sr], [-0.142 * k, sr]], { col: gear, capA: 0.15, capB: 0.15 }));
      holsterR = thighR + 0.023;
    }
    if (id === 'explorer' || id === 'tactical') {
      const pc = dark(sec, id === 'explorer' ? 0.86 : 0.8);
      add(`thigh${S}`, pad(0.034, 0.12 * k, 0.1, side * (thighR + 0.004), -0.21 * k, 0, pc, 'cloth'));
      add(`thigh${S}`, pad(0.038, 0.03 * k, 0.106, side * (thighR + 0.005), -0.16 * k, 0, dark(pc, 0.85), 'cloth'));
    }
    if (id === 'tactical') {
      add(`shin${S}`, ball(0.052 * lg, 0.062 * k, 0.03, 0, 0.005 * k, -(0.046 * lg + lf), gear, 'plain', 10, 7));
      add('chest', ball(0.03, 0.035, 0.1, side * d.shoulder * 0.6, 0.292 * k, 0, dark(pri, 0.8), 'cloth', 8, 6));
    }
    if (id === 'diver') {
      add(`shin${S}`, pad(0.07 * lg, 0.07 * k, 0.02, 0, 0.0, -(0.05 * lg + lf), pri, 'cloth'));
      add(`fore${S}`, loft(grow(slice(fore, -d.fore + 0.03 * k, -d.fore), sf + 0.004), { col: pri, kind: 'cloth', capA: 0.2, capB: 0.3 }));
    }
    if (id === 'street' || id === 'drifter') {
      add(`fore${S}`, loft(grow(slice(fore, -d.fore + 0.035 * k, -d.fore), sf + 0.006), { col: dark(pri, 0.8), kind: 'cloth', capA: 0.25, capB: 0.3 }));
    }
    if (id === 'street') {
      add(`shin${S}`, loft(grow(slice(shin, -d.L2 + 0.09 * k, -d.L2 + 0.04 * k), lf + 0.006), { col: dark(sec, 0.78), kind: 'cloth', capA: 0.3, capB: 0.3 }));
      add('chest', loft([[0.3 * k, 0.0045, 0.0045, chestZ(0.3 * k, 0.03) - 0.004, side * 0.03], [0.2 * k, 0.0045, 0.0045, chestZ(0.2 * k, 0.034) - 0.004, side * 0.034]], { segs: 6, col: white, capA: 0.4, capB: 0.8 }));
    }
    if (id === 'islander' && side < 0) {
      const r = ringAt(fore, -d.fore + 0.03 * k)[1];
      add(`fore${S}`, loft([[-d.fore + 0.045 * k, r + 0.004], [-d.fore + 0.03 * k, r + 0.007], [-d.fore + 0.015 * k, r + 0.004]], { col: sec, kind: 'cloth', capA: 0.3, capB: 0.3 }));
    }
    // pack straps, worn by everyone
    for (const y of [0.07, 0.13, 0.19, 0.245]) {
      add('chest', pad(0.036, 0.075 * k, 0.014, side * d.shoulder * 0.6, y * k, chestZ(y * k, d.shoulder * 0.6) - 0.002, dark(canvas, 0.62), 'cloth'));
    }
    add('chest', ball(0.021, 0.026, d.chestD * 0.78 + tf, side * d.shoulder * 0.6, 0.285 * k + tf, 0.006, dark(canvas, 0.62), 'cloth', 8, 6));
  }

  // --- outfit details on the torso ---
  const belt = (color, buckle) => {
    add('pelvis', loft([[0.08 * k, d.waistW + lf + 0.014, d.waistD + lf + 0.012, 0.003], [0.118 * k, d.waistW + lf + 0.008, d.waistD + lf + 0.008, 0]], { segs: 16, p: 0.85, col: color, capA: 0.3, capB: 0.3 }));
    if (buckle) add('pelvis', pad(0.04, 0.034 * k, 0.012, 0, 0.099 * k, -(d.waistD + lf + 0.012), buckle, 'plain'));
  };
  const collar = (color, lift, wide) => add('chest', loft([
    [0.296 * k, d.neck + wide + 0.012, d.neck + wide + 0.01, 0.006], [(0.33 + lift * 0.5) * k, d.neck + wide, d.neck + wide, 0.004], [(0.345 + lift) * k, d.neck + wide * 0.7, d.neck + wide * 0.7, 0.002]
  ], { segs: 14, col: color, kind: 'cloth', capA: 0.2, capB: 0.25 }));

  if (id === 'explorer') {
    collar(dark(pri, 0.84), 0.01, 0.022);
    belt(dark(leather, 0.75), hex(PALETTE.sand));
    add('chest', pad(0.022, 0.24 * k, 0.012, 0, 0.13 * k, chestZ(0.11 * k, 0) + 0.002, dark(pri, 0.88), 'cloth'));
    for (const side of [-1, 1]) {
      add('chest', pad(0.068, 0.062 * k, 0.016, side * d.chestW * 0.5, 0.125 * k, chestZ(0.125 * k, d.chestW * 0.5) - 0.001, dark(pri, 0.9), 'cloth'));
      add('chest', pad(0.072, 0.02 * k, 0.019, side * d.chestW * 0.5, 0.155 * k, chestZ(0.155 * k, d.chestW * 0.5) - 0.001, dark(pri, 0.76), 'cloth'));
    }
  } else if (id === 'islander') {
    add('chest', loft([[0.3 * k, d.neck + 0.03, d.neck + 0.026, 0.004], [0.322 * k, d.neck + 0.02, d.neck + 0.018, 0.004]], { segs: 14, col: dark(pri, 0.82), kind: 'cloth', capA: 0.2, capB: 0.3 }));
    add('pelvis', loft([[0.09 * k, d.waistW + lf + 0.01, d.waistD + lf + 0.01], [0.115 * k, d.waistW + lf + 0.008, d.waistD + lf + 0.008]], { segs: 16, p: 0.85, col: dark(sec, 0.8), kind: 'cloth', capA: 0.3, capB: 0.3 }));
  } else if (id === 'diver') {
    collar(pri, 0.03, 0.007);
    add('chest', loft([[0.2 * k, d.chestW * 1.04 + tf + 0.003, d.chestD + tf + 0.004 + d.bust * 0.2, -d.bust * 0.2], [0.222 * k, d.chestW * 1.0 + tf + 0.003, d.chestD * 0.95 + tf + 0.004, 0]], { segs: 16, p: 0.85, col: pri, kind: 'cloth', capA: 0.2, capB: 0.2 }));
    add('pelvis', loft([[0.085 * k, d.waistW + lf + 0.006, d.waistD + lf + 0.006, 0.002], [0.105 * k, d.waistW + lf + 0.004, d.waistD + lf + 0.004]], { segs: 16, p: 0.85, col: pri, kind: 'cloth', capA: 0.2, capB: 0.2 }));
  } else if (id === 'street') {
    // hood lying behind the neck, hem band and a front pocket
    add('chest', loft([[0.285 * k, d.neck + 0.056, d.neck + 0.05, 0.016], [0.34 * k, d.neck + 0.044, d.neck + 0.044, 0.02], [0.372 * k, d.neck + 0.026, d.neck + 0.03, 0.022]], { segs: 14, col: pri, kind: 'cloth', capA: 0.3, capB: 0.1 }));
    add('chest', ball(0.118, 0.075 * k, 0.07, 0, 0.292 * k, d.chestD * 0.72 + 0.034, dark(pri, 0.9), 'cloth', 12, 8));
    add('chest', ball(0.085, 0.05 * k, 0.045, 0, 0.215 * k, d.chestD + 0.036, dark(pri, 0.84), 'cloth', 10, 7));
    add('spine', loft([[-(0.08 + O.hem) * k + 0.035, d.hipW + tf + 0.012, d.hipD + tf + 0.012, 0.011], [-(0.08 + O.hem) * k, d.hipW + tf + 0.006, d.hipD + tf + 0.006, 0.011]], { segs: 16, p: 0.85, col: dark(pri, 0.8), kind: 'cloth', capA: 0.3, capB: 0.3 }));
    add('spine', pad(d.waistW * 1.3, 0.09 * k, 0.03, 0, -0.02 * k, bellyZ(-0.02 * k, 0) + 0.004, dark(pri, 0.88), 'cloth'));
  } else if (id === 'tactical') {
    const vest = pri;
    add('chest', loft([
      [-0.06 * k, lerp(d.waistW, d.chestW, 0.5) + 0.03, lerp(d.waistD, d.chestD, 0.5) + 0.03], [0.03 * k, d.chestW + 0.03, d.chestD + 0.034 + d.bust * 0.3, -d.bust * 0.3],
      [0.12 * k, d.chestW * 1.02 + 0.03, d.chestD * 1.03 + 0.036 + d.bust * 0.5, -0.004 - d.bust * 0.5], [0.2 * k, d.chestW * 0.96 + 0.028, d.chestD + 0.032],
      [0.262 * k, d.shoulder * 0.7, d.chestD * 0.8 + 0.022, 0.004]
    ], { segs: 16, p: 0.7, col: vest, kind: 'cloth', capA: 0.2, capB: 0.4 }));
    add('spine', loft([[0.16 * k, d.chestW * 0.97 + 0.03, d.chestD * 0.97 + 0.03], [0.07 * k, lerp(d.waistW, d.chestW, 0.4) + 0.03, lerp(d.waistD, d.chestD, 0.4) + 0.03], [0.0, d.waistW + 0.028, d.waistD + 0.028]], { segs: 16, p: 0.7, col: vest, kind: 'cloth', capA: 0.2, capB: 0.2 }));
    for (const x of [-1, 0, 1]) add('spine', pad(0.062, 0.085 * k, 0.034, x * d.waistW * 0.62, 0.06 * k, bellyZ(0.06 * k, x * d.waistW * 0.62) - 0.03, dark(pri, 0.74), 'cloth'));
    add('chest', pad(0.05, 0.075 * k, 0.03, -d.chestW * 0.5, 0.14 * k, chestZ(0.14 * k, d.chestW * 0.5) - 0.036, gear, 'plain'));
    collar(O.top, 0.02, 0.012);
    belt(gear, null);
    add('pelvis', pad(0.036, 0.085 * k, 0.07, d.hipW + lf + 0.012, 0.045 * k, 0.01, gear, 'plain'));
    add('pelvis', pad(0.03, 0.06 * k, 0.05, -(d.hipW + lf + 0.01), 0.05 * k, 0.0, dark(pri, 0.74), 'cloth'));
  } else if (id === 'drifter') {
    collar(dark(pri, 0.82), 0.035, 0.03);
    // the coat carries on over the hips, open at the front, and ends in two tails that move
    const skirt = [[0.125 * k, d.waistW + 0.034, d.waistD + 0.032, 0], [0.05 * k, lerp(d.hipW, d.waistW, 0.5) + 0.034, lerp(d.hipD, d.waistD, 0.5) + 0.034, 0.008], [-0.03 * k, d.hipW + 0.036, d.hipD + 0.038, 0.014]];
    add('pelvis', loft(skirt, { segs: 16, p: 0.85, col: (s, c) => (c < -0.62 ? sec : c < -0.5 ? dark(pri, 0.75) : pri), kind: 'cloth', capA: 0.2, capB: 0.05 }));
    for (const side of [-1, 1]) {
      const g = loft([[0.03 * k, 0.1, 0.05, 0.03], [-0.15 * k, 0.106, 0.044, 0.046], [-0.32 * k, 0.112, 0.038, 0.056], [-0.45 * k, 0.104, 0.028, 0.062]],
        { segs: 14, p: 0.7, col: (s, c, y) => (y < -0.42 * k ? dark(pri, 0.85) : pri), kind: 'cloth', capA: 0.2, capB: 0.3 });
      g.rotateY(side * 0.28);
      add(side < 0 ? 'tailL' : 'tailR', g);
    }
  }

  // --- backpack: pack body (scaled by carry), a bedroll and a pouch that appear as it fills ---
  add('pack', loft([[0, 0.105, 0.045, 0.05], [0.04, 0.125, 0.07, 0.072], [0.2, 0.128, 0.075, 0.077], [0.3, 0.115, 0.06, 0.063], [0.33, 0.09, 0.04, 0.045]].map((r) => r.map((v) => v * k)),
    { segs: 14, p: 0.6, col: canvas, kind: 'cloth' }));
  add('pack', pad(0.2 * k, 0.1 * k, 0.03 * k, 0, 0.275 * k, 0.118 * k, dark(canvas, 0.72), 'cloth'));
  add('pack', pad(0.15 * k, 0.12 * k, 0.05 * k, 0, 0.1 * k, 0.15 * k, dark(canvas, 0.82), 'cloth'));
  const roll = loft([[-0.14 * k, 0.046 * k], [0.14 * k, 0.046 * k]], { segs: 12, col: white, kind: 'cloth', capA: 0.25, capB: 0.25 });
  roll.rotateZ(Math.PI / 2);
  add('packRoll', roll);
  for (const x of [-0.075, 0.075]) {
    const strap = loft([[-0.012 * k, 0.05 * k], [0.012 * k, 0.05 * k]], { segs: 12, col: dark(leather, 0.7), capA: 0.1, capB: 0.1 });
    strap.rotateZ(Math.PI / 2); strap.translate(x * k, 0, 0);
    add('packRoll', strap);
  }
  add('packPouch', pad(0.16 * k, 0.14 * k, 0.085 * k, 0, 0, 0, dark(leather, 0.85), 'cloth'));
  add('packPouch', pad(0.17 * k, 0.04 * k, 0.09 * k, 0, 0.055 * k, 0, dark(leather, 0.6), 'cloth'));

  // --- pulse pistol. Gun space: barrel along -Z, sights up (+Y), grip down and raked back ---
  {
    const metal = hex(PALETTE.sentryDark), glow = hex(PALETTE.sentryEye), gun = [];
    gun.push(pad(0.03, 0.04, 0.17, 0, 0.006, -0.04, metal, 'plain'));                      // receiver
    gun.push(pad(0.024, 0.028, 0.085, 0, -0.02, -0.078, dark(metal, 0.78), 'plain'));       // emitter housing under the barrel
    gun.push(pad(0.035, 0.012, 0.062, 0, 0.012, -0.028, glow, 'plain'));                    // charge band, proud of both sides
    gun.push(pad(0.012, 0.01, 0.105, 0, 0.031, -0.04, dark(metal, 0.7), 'plain'));          // sight rail
    gun.push(ball(0.0115, 0.0115, 0.013, 0, 0.008, -0.127, glow, 'plain', 10, 7));          // the emitter itself
    gun.push(ball(0.007, 0.012, 0.022, 0, -0.026, -0.012, dark(metal, 0.85), 'plain', 8, 6));   // trigger guard
    const grip = pad(0.026, 0.09, 0.04, 0, 0, 0, dark(metal, 0.86), 'plain');
    const cell = pad(0.029, 0.016, 0.043, 0, -0.046, 0, mix(glow, metal, 0.35), 'plain');   // the cell swapped on a reload
    for (const g of [grip, cell]) { g.rotateX(-GUN.RAKE); g.translate(0, -0.058, 0.032); gun.push(g); }
    for (const g of gun) { g.scale(k, k, k); add('gun', g); }
  }

  // --- head and face (built at unit scale, then scaled with the body) ---
  const H = headRings(d.jaw), head = [];
  const faceZ = (y, x) => { const r = ringAt(H, y); return r[3] - r[2] * Math.sqrt(Math.max(0, 1 - (x / r[1]) ** 2)); };
  head.push(loft(H, { segs: 18, col: skin, capA: 0.5, capB: 0.5 }));
  const eyeWhite = hex(PALETTE.foam), eyeDark = dark(leather, 0.28), browCol = mix(dark(hairC, 0.7), eyeDark, look.hair === 'bald' ? 0.5 : 0.3);
  const lips = dark(mix(skin, hex(PALETTE.boat), look.body === 'female' ? 0.42 : 0.26), 0.82);
  for (const side of [-1, 1]) {
    const ex = side * 0.031, ez = faceZ(0.118, 0.031);
    head.push(ball(0.0135, 0.0085, 0.006, ex, 0.118, ez + 0.003, eyeWhite, 'plain', 8, 6));
    head.push(ball(0.0068, 0.0076, 0.004, ex, 0.118, ez - 0.0015, eyeDark, 'plain', 8, 6));
    const brow = pad(0.032, 0.0065, 0.012, 0, 0, 0, browCol, 'plain');
    brow.rotateZ(-side * 0.12);
    brow.translate(side * 0.032, 0.139 + (look.body === 'female' ? 0.002 : 0), faceZ(0.139, 0.032) + 0.001);
    head.push(brow);
    head.push(ball(0.008, 0.023, 0.014, side * (ringAt(H, 0.1)[1] + 0.002), 0.102, 0.012, dark(skin, 0.96), 'plain', 8, 6));
  }
  head.push(ball(0.0115 * (0.9 + 0.1 * d.jaw), 0.024, 0.017, 0, 0.088, faceZ(0.088, 0) - 0.003, dark(skin, 0.97), 'plain', 8, 6));
  head.push(pad(0.036 * (0.85 + 0.15 * d.jaw), 0.0062, 0.008, 0, 0.042, faceZ(0.042, 0) + 0.0015, lips, 'plain'));

  // --- hair ---
  const sway = [];
  let swayPivot = [0, 0, 0];
  const [capY, capZ] = HEAD_CENTRE;
  // The skull exactly as lofted above, dome included, so the hair can be fitted to it. An ellipsoid
  // that only roughly matches lets the forehead show through as a skin-coloured patch at the hairline.
  const crown = H[H.length - 1], dome = 0.5 * Math.min(crown[1], crown[2]);
  const skull = [...H, [crown[0] + dome * 0.5, crown[1] * 0.74, crown[2] * 0.74, crown[3]], [crown[0] + dome, 1e-4, 1e-4, crown[3]]].map(ring);
  const inSkull = (x, y, z) => {
    if (y <= skull[0][0] || y >= crown[0] + dome) return false;
    const r = ringAt(skull, y), a = x / r[1], b = (z - r[3]) / r[2];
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
    const WS = 20, HS = 10;
    const g = new THREE.SphereGeometry(1, WS, HS, 0, TAU, 0, reach - 0.06);
    g.scale(0.082 + th, 0.116 + th, 0.1 + th);
    g.rotateX(tilt + 0.06);
    const pos = g.attributes.position, nor = g.attributes.normal, clear = clamp(th * 0.75, 0.0045, 0.007);
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), len = Math.hypot(x, y, z) || 1;
      const dx = x / len, dy = y / len, dz = z / len, row = Math.floor(i / (WS + 1));
      const s = scalp(dx, dy, dz);
      const r = row === HS ? s + 0.0025 : Math.max(len, s + clear);
      pos.setXYZ(i, dx * r, dy * r, dz * r);
      nor.setXYZ(i, dx, dy, dz);
    }
    g.translate(0, capY, capZ);
    head.push(bandUV(paint(g, color), 'hair'));
  };
  const hb = (rx, ry, rz, x, y, z, color = hairC, ws = 10, hsg = 7) => head.push(ball(rx, ry, rz, x, y, z, color, 'hair', ws, hsg));
  const stubble = mix(hairC, skin, 0.35);
  switch (look.hair) {
    case 'buzz': cap(0.006, 1.7, 0.5, stubble); break;
    case 'short':
      cap(0.014, 1.75, 0.55, hairC);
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
        hb(size, size * 0.95, size, dx * 0.088, capY + y * 0.122, capZ + dz * 0.106, i % 3 === 0 ? dark(hairC, 0.86) : hairC, 8, 6);
        made += 1;
      }
      break;
    }
    case 'bob':
      cap(0.016, 1.75, 0.5, hairC);
      head.push(loft([[0.2, 0.07, 0.07, 0.02], [0.12, 0.098, 0.085, 0.035], [0.04, 0.105, 0.083, 0.04], [-0.03, 0.102, 0.076, 0.04], [-0.055, 0.086, 0.06, 0.04]], { segs: 16, col: hairC, kind: 'hair', capA: 0.3, capB: 0.5 }));
      break;
    case 'long':
      cap(0.016, 1.75, 0.5, hairC);
      head.push(loft([[0.2, 0.07, 0.07, 0.02], [0.12, 0.098, 0.085, 0.035], [0.04, 0.102, 0.08, 0.042], [-0.03, 0.098, 0.066, 0.05]], { segs: 16, col: hairC, kind: 'hair', capA: 0.3, capB: 0.4 }));
      swayPivot = [0, -0.02, 0.07];
      sway.push(loft([[0.02, 0.092, 0.04, 0], [-0.08, 0.106, 0.037, 0.036], [-0.17, 0.102, 0.031, 0.064], [-0.235, 0.076, 0.02, 0.074]], { segs: 14, col: (s, c, y) => (y < -0.19 ? dark(hairC, 0.88) : hairC), kind: 'hair', capA: 0.4, capB: 0.6 }));
      break;
    case 'ponytail':
      cap(0.012, 1.75, 0.55, hairC);
      hb(0.024, 0.021, 0.024, 0, 0.166, 0.116, sec, 8, 6);
      swayPivot = [0, 0.166, 0.122];
      sway.push(loft([[0.01, 0.02, 0.02, 0.004], [-0.05, 0.035, 0.03, 0.03], [-0.15, 0.037, 0.03, 0.046], [-0.25, 0.027, 0.022, 0.052], [-0.31, 0.01, 0.01, 0.052]], { segs: 12, col: (s, c, y) => (y < -0.2 ? dark(hairC, 0.88) : hairC), kind: 'hair', capA: 0.4, capB: 0.8 }));
      break;
    case 'bun':
      cap(0.012, 1.75, 0.55, hairC);
      hb(0.032, 0.022, 0.032, 0, 0.238, 0.03);
      hb(0.044, 0.041, 0.044, 0, 0.268, 0.032, hairC, 12, 8);
      break;
    case 'mohawk':
      cap(0.005, 1.7, 0.5, stubble);
      for (let i = 0; i < 9; i += 1) {
        const a = lerp(-0.85, 1.75, i / 8), g = new THREE.SphereGeometry(1, 8, 6);
        g.scale(0.016, 0.05 - 0.012 * Math.abs(i - 4) / 4, 0.036);
        g.rotateX(a);
        g.translate(0, capY + 0.142 * Math.cos(a), capZ + 0.128 * Math.sin(a));
        head.push(bandUV(paint(g, i % 2 ? hairC : dark(hairC, 0.88)), 'hair'));
      }
      break;
    default: break;                                        // bald
  }
  for (const g of head) { g.scale(k, k * HEAD_SQUASH, k); add('head', g); }
  for (const g of sway) { g.scale(k, k, k); add('hair', g); }
  return { parts, swayPivot: [swayPivot[0] * k, swayPivot[1] * k * HEAD_SQUASH, swayPivot[2] * k], tf, holsterR };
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
 *
 * The pistol sits in a thigh holster until aim, fire or reload asks for it, and goes back a few
 * seconds after the last of them. `muzzle` is an Object3D at the barrel tip (use its world matrix),
 * `aimWeight` is how far up the gun is (0..1) and `gunDrawn` says whether it is in the hand.
 */
export function createCharacter(lookIn) {
  let look = normaliseLook(lookIn);
  let d = dims(look.body);
  let disposed = false;
  const texture = makeTexture();
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0, map: texture });

  const G = (parent, name) => { const g = new THREE.Group(); g.name = `${name}Joint`; parent.add(g); return g; };   // meshes own the bare names
  const group = new THREE.Group();
  group.name = 'character';
  const body = G(group, 'body'), hips = G(body, 'hips'), pelvis = G(hips, 'pelvis');
  const spine = G(pelvis, 'spine'), chest = G(spine, 'chest'), neck = G(chest, 'neck'), head = G(neck, 'head');
  const hairPivot = G(head, 'hairSway'), pack = G(chest, 'pack');
  const tailL = G(pelvis, 'tailL'), tailR = G(pelvis, 'tailR');
  const limb = (parent, names) => { const a = G(parent, names[0]), b = G(a, names[1]), c = G(b, names[2]); return [a, b, c]; };
  const mkArm = (S) => { const [shoulder, elbow, wrist] = limb(chest, [`shoulder${S}`, `elbow${S}`, `wrist${S}`]); return { shoulder, elbow, wrist }; };
  const mkLeg = (S) => { const [hip, knee, ankle] = limb(pelvis, [`hip${S}`, `knee${S}`, `ankle${S}`]); return { hip, knee, ankle }; };
  const armL = mkArm('L'), armR = mkArm('R'), legL = mkLeg('L'), legR = mkLeg('R');
  const ARMS = [[armL, -1], [armR, 1]], LEGS = [[legL, -1], [legR, 1]];
  const joints = { body, hips, pelvis, spine, chest, neck, head, hair: hairPivot, pack, tailL, tailR, armL, armR, legL, legR };
  const bones = {
    pelvis, spine, chest, head, hair: hairPivot, pack, packRoll: pack, packPouch: pack, tailL, tailR,
    upperL: armL.shoulder, foreL: armL.elbow, handL: armL.wrist, upperR: armR.shoulder, foreR: armR.elbow, handR: armR.wrist,
    thighL: legL.hip, shinL: legL.knee, footL: legL.ankle, thighR: legR.hip, shinR: legR.knee, footR: legR.ankle
  };
  bones.gun = legR.hip;
  const muzzle = new THREE.Object3D();
  muzzle.name = 'muzzle';
  let meshes = {};
  let packZ = 0, holsterR = 0.11, gunInHand = false;

  // Animation state. It lives outside the meshes so a new look keeps the current motion.
  let time = 0, phase = 0, carryW = 0;
  let moveB = 0, runB = 0, sprintB = 0, crouchB = 0, airB = 0, swimB = 0, swimMoveB = 0, deadB = 0, windB = 0, carryB = 0, leanB = 0, flinchB = 0;
  let extB = 0, tuckB = 0, reachB = 0, armAirB = 0, armUpB = 0, windArmB = 0;
  let wasDown = true, jumped = false, airTime = 0, lastVy = 0, runJ = 0, lead = -1, landA = 0, landT = 10;
  let hipY = d.hipStand, hairX = 0, hairZ = 0, tailXL = 0, tailXR = 0;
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
    packZ = d.chestD + built.tf + 0.002;
    pack.position.set(0, -0.14 * d.k, packZ);
    holsterR = built.holsterR;
    meshes.gun.add(muzzle);
    muzzle.position.set(GUN.MUZZLE[0] * d.k, GUN.MUZZLE[1] * d.k, GUN.MUZZLE[2] * d.k);
    placeGun(gunInHand);
    applyCarry();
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
    const sx = 1 + 0.22 * w, sy = 1 + 0.38 * w, sz = 1 + 1.25 * w;
    if (meshes.pack) meshes.pack.scale.set(sx, sy, sz);
    const rollS = smoothstep(0.25, 0.55, w), pouchS = smoothstep(0.6, 0.9, w);
    if (meshes.packRoll) {
      meshes.packRoll.visible = rollS > 0.01;
      meshes.packRoll.scale.setScalar(Math.max(0.01, rollS));
      meshes.packRoll.position.set(0, 0.345 * k * sy + 0.03 * k * rollS, 0.07 * k * sz);
    }
    if (meshes.packPouch) {
      meshes.packPouch.visible = pouchS > 0.01;
      meshes.packPouch.scale.setScalar(Math.max(0.01, pouchS));
      meshes.packPouch.position.set(0, 0.2 * k * sy, 0.175 * k * sz + 0.03 * k * pouchS);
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
    const dt = clamp(Number.isFinite(dtRaw) ? dtRaw : 0, 0, 0.1);
    time += dt;
    const k = d.k, LL = d.LL;
    const speed = Math.max(0, num(q.speed, 0)), vy = num(q.vy, 0);
    const swimT = level(q.swim), crouchT = level(q.crouch), deadT = level(q.dead);
    const airborne = q.grounded === false && swimT < 0.5;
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
    windB = lerp(windB, level(q.windup), damp(45, dt));
    windArmB = lerp(windArmB, level(q.windup), damp(level(q.windup) > windArmB ? 45 : 16, dt));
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
    const idle = (1 - m) * ground * (1 - swimB) * (1 - deadB);
    const sway = Math.sin(time * 0.55) * idle;
    const land = landA * (13 * landT) * Math.exp(1 - 13 * landT);
    const land01 = clamp(land / 0.3, 0, 1.2);

    const bob = m * lerp(lerp(-0.012, 0.034, g), -0.012, crouchB) * -Math.cos(2 * TAU * (cyc - duty / 2)) * k;
    let hipT = d.hipStand - (0.03 + 0.035 * g) * k * m + bob - crouchB * 0.3 * k - carryB * 0.025 - windB * 0.17 * k - land * k - flinchB * 0.04;
    hipT = lerp(hipT, d.hipStand, swimB);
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
      const fx = lerp(gx, ax, airB), fy = lerp(gy, ay, airB), pitch = lerp(gPitch, aPitch, airB);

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

      leg.hip.rotation.set(hipA, -pelYaw * 0.8 * (1 - swimB), -pelRoll - side * 0.02 * (1 - m));
      leg.knee.rotation.x = kneeA;
      leg.ankle.rotation.set(ankleA, -side * 0.1 * (1 - m) * ground, 0);
      if (side < 0) tailXL = tailTarget(tailXL, th, pelPitch, speed, vy, dt); else tailXR = tailTarget(tailXR, th, pelPitch, speed, vy, dt);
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
    const hairT = clamp(-worldPitch - speed * 0.045 * (1 - swimB) + vy * 0.035 * airB + 0.07 * m * Math.sin(2 * phase), -1.3, 1.0);
    hairX = lerp(hairX, hairT, damp(9, dt));
    hairZ = lerp(hairZ, clamp(-turn * 0.04 - leanB + 0.07 * m * s1, -0.6, 0.6), damp(7, dt));
    hairPivot.rotation.set(hairX, 0, hairZ);
    tailL.rotation.set(tailXL, 0, -0.04 - 0.05 * m);
    tailR.rotation.set(tailXR, 0, 0.04 + 0.05 * m);
  }

  function tailTarget(current, thigh, pelPitch, speed, vy, dt) {
    const target = clamp(-(hips.rotation.x + pelPitch) + Math.min(0, thigh) * 0.85 - speed * 0.03 * (1 - swimB) + vy * 0.04 * airB, -1.4, 0.5);
    return lerp(current, target, damp(10, dt));
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearMeshes();
    material.dispose();
    if (texture) texture.dispose();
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
    setLook, update, setCarry, dispose
  };
}
