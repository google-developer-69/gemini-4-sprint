// Loot crates, the hold-to-open interaction, ammo and medkit pickups, sentry drops, stash trips
// and the extraction point at the boat.
// Runs headless (no DOM). Everything repeated is instanced: 20 draw calls in total, no lights.
import * as THREE from 'three';
import { CFG, PALETTE, difficultyById } from './config.js';
import { mulberry32, clamp, smoothstep, dist2, resolveCircles } from './util.js';

// Visual tuning per tier (gameplay numbers live in CFG.LOOT.TIERS).
const LOOK = {
  1: { color: PALETTE.loot1, lidY: 0.7, glowY: 0.45, glowR: 1.0, glow: 0.4, colH: 13, colW: 1.0, col: 0.5, burst: 14 },
  2: { color: PALETTE.loot2, lidY: 0.42, glowY: 0.35, glowR: 1.2, glow: 0.55, colH: 21, colW: 1.35, col: 0.75, burst: 22 },
  3: { color: PALETTE.loot3, lidY: 1.5, glowY: 1.5, glowR: 1.6, glow: 0.85, colH: 34, colW: 1.9, col: 1.0, burst: 34 }
};

const IDLE = 0, OPENED = 1, SINKING = 2, GONE = 3;
const OPEN_ANIM = 1.2;        // seconds of pickup effect
const SINK_ANIM = 1.6;        // seconds of sink effect
const PARTICLES = 160;
const BEACON_HEIGHT = 120;
const BOAT_GAP = 1.9;         // metres between the zone edge and the boat's centre line
const DONE_EPS = 1e-9;        // lets a hold of exactly N frames complete despite rounding

// Stash trips: a short hold in the zone moves everything carried onto the boat.
const STASH_SECONDS = 1;
const STASH_FLY = 0.62;       // seconds a crate takes to arc into the boat
const STASH_STAGGER = 0.08;   // delay between crates leaving the backpack
const STASH_CELLS = [[-0.27, 0.42], [0.27, 0.42], [-0.27, 0], [0.27, 0], [-0.27, 1.3], [0.27, 1.3], [-0.27, -0.92], [0.27, -0.92]];
const STASH_SCALE = { 1: 0.9, 2: 1, 3: 1.12 };

// Ammo boxes, medkits and sentry drops.
const PICK_OFF = 0, PICK_LIVE = 1, PICK_POP = 2;
const PICK_RADIUS = 1.6;      // walking this close collects
const PICK_POP_ANIM = 0.32;
const PICK_HOVER = 0.42, PICK_SCALE = 1.25, PICK_TILT = 0.32;
const AMMO_BOX_ROUNDS = 12, AMMO_DROP_ROUNDS = 6, MED_HP = 35, MED_DROP_SHARE = 0.25;
const DROP_POOL = 12, DROP_LIFE = 45, DROP_BLINK = 6, DROP_ARC = 0.45;
const CRATE_CLEAR = 6.5;      // pickups keep this far from crates
const DOCK_HALF_WIDTH = 4.5, DOCK_FROM_Z = 50;
const DRY_MARGIN = 2;         // placed pickups start at least this far above the sea

/** Merge simple parts into one flat-shaded, vertex-coloured geometry. parts: [{ geo, color, pos, rot, scale }] */
function mergeParts(parts) {
  const positions = [], colors = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  const p = new THREE.Vector3(), s = new THREE.Vector3(), c = new THREE.Color(), v = new THREE.Vector3();
  for (const part of parts) {
    const flat = part.geo.index ? part.geo.toNonIndexed() : part.geo;
    const rot = part.rot || [0, 0, 0], pos = part.pos || [0, 0, 0], scale = part.scale || [1, 1, 1];
    e.set(rot[0], rot[1], rot[2]);
    m.compose(p.set(pos[0], pos[1], pos[2]), q.setFromEuler(e), s.set(scale[0], scale[1], scale[2]));
    c.setHex(part.color);
    const src = flat.getAttribute('position');
    for (let i = 0; i < src.count; i++) {
      v.fromBufferAttribute(src, i).applyMatrix4(m);
      positions.push(v.x, v.y, v.z);
      colors.push(c.r, c.g, c.b);
    }
    if (flat !== part.geo) flat.dispose();
    part.geo.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

/** Open cylinder standing on y = 0 with height 1, fading to nothing at the top (for additive light columns). */
function columnGeometry(rTop, rBottom, falloff) {
  const geo = new THREE.CylinderGeometry(rTop, rBottom, 1, 6, 5, true);
  geo.translate(0, 0.5, 0);
  const pos = geo.getAttribute('position');
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const k = Math.pow(1 - clamp(pos.getY(i), 0, 1), falloff);
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = k;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

/** Boxes with face shading baked into vertex colours (for an unlit, instance-tinted material). parts: [w, h, d, y, tint] */
function bakedBoxes(parts) {
  const positions = [], colors = [];
  for (const [w, h, d, y, tint] of parts) {
    const indexed = new THREE.BoxGeometry(w, h, d);
    const flat = indexed.toNonIndexed();
    const pos = flat.getAttribute('position'), nor = flat.getAttribute('normal');
    for (let i = 0; i < pos.count; i++) {
      const ny = nor.getY(i);
      const shade = (ny > 0.5 ? 1 : ny < -0.5 ? 0.5 : Math.abs(nor.getX(i)) > 0.5 ? 0.8 : 0.64) * tint;
      positions.push(pos.getX(i), pos.getY(i) + y, pos.getZ(i));
      colors.push(shade, shade, shade);
    }
    flat.dispose(); indexed.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return geo;
}

function hullGeometry() {
  const half = 2.4;
  const geo = new THREE.BoxGeometry(1.7, 0.85, half * 2, 2, 1, 4);
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const zf = pos.getZ(i) / half, y = pos.getY(i);
    let x = pos.getX(i) * (1 - 0.86 * zf * zf);
    if (y < 0) x *= 0.5;
    pos.setXYZ(i, x, y + (y > 0 ? 0.32 : 0.2) * zf * zf, pos.getZ(i));
  }
  return geo;
}

export function createLoot({ scene, world, rng, bus, difficulty }) {
  const T = CFG.LOOT.TIERS;
  const REACH2 = CFG.LOOT.REACH * CFG.LOOT.REACH;
  const diff = difficulty || difficultyById();
  // One value from the shared sequence seeds two private streams (effects and drops; pickup
  // placement), so nothing here ever shifts what other modules see.
  const seed = Math.floor((rng ? rng() : 0.5) * 4294967296) >>> 0;
  const fx = mulberry32(seed);
  const placeRng = mulberry32((seed ^ 0x9e3779b9) >>> 0);

  const root = new THREE.Group();
  root.name = 'loot-root';
  scene.add(root);
  const geometries = [], materials = [], instanced = [];
  const keepG = (g) => { geometries.push(g); return g; };
  const keepM = (m) => { materials.push(m); return m; };

  // ---------- crates ----------
  const spots = world.lootSpots || [];
  const perTier = { 1: 0, 2: 0, 3: 0 };
  for (const s of spots) if (T[s.tier]) perTier[s.tier] += 1;

  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  const bodyGeo = {
    1: mergeParts([
      { geo: box(1.1, 0.7, 0.8), color: PALETTE.wood, pos: [0, 0.35, 0] },
      { geo: box(0.14, 0.74, 0.84), color: PALETTE.loot1, pos: [-0.36, 0.35, 0] },
      { geo: box(0.14, 0.74, 0.84), color: PALETTE.loot1, pos: [0.36, 0.35, 0] },
      { geo: box(1.14, 0.1, 0.84), color: PALETTE.trunk, pos: [0, 0.05, 0] }
    ]),
    2: mergeParts([
      { geo: box(1.3, 0.36, 0.72), color: PALETTE.sentryDark, pos: [0, 0.24, 0] },
      { geo: box(1.34, 0.07, 0.76), color: PALETTE.loot2, pos: [0, 0.3, 0] },
      { geo: box(0.16, 0.08, 0.6), color: PALETTE.sentry, pos: [-0.5, 0.03, 0] },
      { geo: box(0.16, 0.08, 0.6), color: PALETTE.sentry, pos: [0.5, 0.03, 0] }
    ]),
    3: mergeParts([
      { geo: new THREE.CylinderGeometry(0.46, 0.62, 0.5, 6), color: PALETTE.ruin, pos: [0, 0.25, 0] },
      { geo: new THREE.CylinderGeometry(0.3, 0.4, 0.2, 6), color: PALETTE.cliff, pos: [0, 0.6, 0] },
      { geo: new THREE.CylinderGeometry(0.2, 0.2, 0.05, 6), color: PALETTE.loot3, pos: [0, 0.72, 0] }
    ])
  };
  const lidGeo = {
    1: mergeParts([
      { geo: box(1.18, 0.14, 0.88), color: PALETTE.loot1, pos: [0, 0.07, 0] },
      { geo: box(0.3, 0.06, 0.3), color: PALETTE.wood, pos: [0, 0.17, 0] }
    ]),
    2: mergeParts([
      { geo: box(1.3, 0.1, 0.72), color: PALETTE.loot2, pos: [0, 0.05, 0] },
      { geo: box(0.44, 0.08, 0.1), color: PALETTE.sentry, pos: [0, 0.14, 0] }
    ]),
    3: mergeParts([
      { geo: new THREE.OctahedronGeometry(0.42), color: PALETTE.loot3, scale: [1, 1.45, 1] },
      { geo: new THREE.TorusGeometry(0.66, 0.045, 4, 8), color: PALETTE.loot3, rot: [Math.PI / 2 - 0.35, 0, 0] }
    ])
  };

  const bodies = {}, lids = {};
  for (const tier of [1, 2, 3]) {
    const n = Math.max(1, perTier[tier]);
    const bodyMat = keepM(new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.85, metalness: tier === 2 ? 0.3 : 0 }));
    const lidMat = keepM(new THREE.MeshStandardMaterial({
      vertexColors: true, flatShading: true, roughness: 0.5,
      emissive: LOOK[tier].color, emissiveIntensity: tier === 3 ? 0.9 : 0.45
    }));
    bodies[tier] = new THREE.InstancedMesh(keepG(bodyGeo[tier]), bodyMat, n);
    lids[tier] = new THREE.InstancedMesh(keepG(lidGeo[tier]), lidMat, n);
    bodies[tier].castShadow = true;
    for (const mesh of [bodies[tier], lids[tier]]) {
      mesh.frustumCulled = false;
      mesh.count = perTier[tier];
      instanced.push(mesh);
      root.add(mesh);
    }
  }

  const additive = (extra = {}) => keepM(new THREE.MeshBasicMaterial({
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, ...extra
  }));
  const crateCount = spots.filter((s) => T[s.tier]).length;
  const glowMesh = new THREE.InstancedMesh(keepG(new THREE.IcosahedronGeometry(1, 1)), additive({ opacity: 0.3 }), Math.max(1, crateCount));
  const colMesh = new THREE.InstancedMesh(keepG(columnGeometry(0.07, 0.17, 1.6)), additive({ opacity: 0.7, vertexColors: true, side: THREE.DoubleSide }), Math.max(1, crateCount));
  for (const mesh of [glowMesh, colMesh]) {
    mesh.frustumCulled = false; mesh.count = crateCount; mesh.renderOrder = 2;
    instanced.push(mesh); root.add(mesh);
  }

  const UP = new THREE.Vector3(0, 1, 0), AXIS_X = new THREE.Vector3(1, 0, 0);
  const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _v = new THREE.Vector3();
  const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _c = new THREE.Color();
  const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
  const tierColor = { 1: new THREE.Color(LOOK[1].color), 2: new THREE.Color(LOOK[2].color), 3: new THREE.Color(LOOK[3].color) };
  const foamColor = new THREE.Color(PALETTE.foam), beaconColor = new THREE.Color(PALETTE.beacon);
  const ammoColor = new THREE.Color(PALETTE.sentryEye);

  const crates = [];
  const slotCursor = { 1: 0, 2: 0, 3: 0 };
  const total = { count: 0, value: 0 };
  for (const s of spots) {
    const def = T[s.tier];
    if (!def) continue;
    const y = world.heightAt(s.x, s.z);
    const e = 0.6;
    const sx = clamp((world.heightAt(s.x + e, s.z) - world.heightAt(s.x - e, s.z)) / (2 * e), -0.5, 0.5);
    const sz = clamp((world.heightAt(s.x, s.z + e) - world.heightAt(s.x, s.z - e)) / (2 * e), -0.5, 0.5);
    const quat = new THREE.Quaternion().setFromUnitVectors(UP, _v.set(-sx, 1, -sz).normalize());
    quat.multiply(_q.setFromAxisAngle(UP, fx() * Math.PI * 2));
    crates.push({
      tier: s.tier, def, look: LOOK[s.tier], x: s.x, y: y - 0.04, baseY: y, z: s.z,
      slot: slotCursor[s.tier]++, idx: crates.length, quat,
      state: IDLE, t: 0, phase: fx() * Math.PI * 2, spin: fx() * Math.PI * 2, bubbleT: 0,
      lidPos: new THREE.Vector3(), lidVel: new THREE.Vector3(), lidQuat: new THREE.Quaternion(),
      lidAxis: new THREE.Vector3(1, 0, 0), lidSpin: 0,
      text: `Hold E: ${def.name} (+${def.value})`
    });
    total.count += 1;
    total.value += def.value;
  }
  let remaining = total.count;

  // ---------- particles (one pooled InstancedMesh) ----------
  const partMesh = new THREE.InstancedMesh(keepG(new THREE.TetrahedronGeometry(1)), additive({ opacity: 0.95 }), PARTICLES);
  partMesh.frustumCulled = false; partMesh.renderOrder = 3;
  instanced.push(partMesh); root.add(partMesh);
  const parts = [];
  for (let i = 0; i < PARTICLES; i++) {
    parts.push({ on: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1, g: 0, size: 0.1, ceil: Infinity, spin: 0 });
    partMesh.setMatrixAt(i, ZERO);
    partMesh.setColorAt(i, foamColor);
  }
  let partCursor = 0, partsLive = 0;

  function spawn(x, y, z, vx, vy, vz, life, g, size, color, ceil = Infinity) {
    const i = partCursor;
    partCursor = (partCursor + 1) % PARTICLES;
    const p = parts[i];
    if (!p.on) partsLive += 1;
    p.on = true; p.x = x; p.y = y; p.z = z; p.vx = vx; p.vy = vy; p.vz = vz;
    p.life = p.max = life; p.g = g; p.size = size; p.ceil = ceil; p.spin = fx() * 6;
    partMesh.setColorAt(i, color);
    partMesh.instanceColor.needsUpdate = true;
  }

  function burst(x, y, z, color, count, speed) {
    for (let i = 0; i < count; i++) {
      const a = fx() * Math.PI * 2, up = 0.35 + fx() * 0.65, out = Math.sqrt(1 - up * up * 0.6) * speed * (0.5 + fx() * 0.7);
      spawn(x, y, z, Math.cos(a) * out, up * speed * 1.25, Math.sin(a) * out, 0.55 + fx() * 0.5, 11, 0.09 + fx() * 0.11, color);
    }
  }

  function updateParticles(dt) {
    if (partsLive === 0) return;
    for (let i = 0; i < PARTICLES; i++) {
      const p = parts[i];
      if (!p.on) continue;
      p.life -= dt;
      p.vy -= p.g * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      if (p.life <= 0 || p.y > p.ceil) {
        p.on = false; partsLive -= 1;
        partMesh.setMatrixAt(i, ZERO);
        continue;
      }
      const k = p.life / p.max, sc = p.size * Math.min(1, k * 2.2);
      _q.setFromAxisAngle(UP, p.spin + k * 9);
      partMesh.setMatrixAt(i, _m.compose(_p.set(p.x, p.y, p.z), _q, _s.set(sc, sc, sc)));
    }
    partMesh.instanceMatrix.needsUpdate = true;
  }

  // ---------- extraction: boat, beacon column, deck ring ----------
  const ext = world.extraction || { x: 0, z: 0, r: CFG.EXTRACT.RADIUS };
  const extR = ext.r || CFG.EXTRACT.RADIUS;
  let outX = ext.x, outZ = ext.z;
  const outLen = Math.hypot(outX, outZ);
  if (outLen > 1e-3) { outX /= outLen; outZ /= outLen; } else { outX = 0; outZ = 1; }

  const boat = new THREE.Group();
  boat.name = 'loot-boat';
  boat.rotation.order = 'YXZ';
  boat.position.set(ext.x + outX * (extR + BOAT_GAP), world.seaLevel, ext.z + outZ * (extR + BOAT_GAP));
  boat.rotation.y = Math.atan2(-outZ, outX);   // length along the pontoon edge, local -X faces the zone
  const boatGeo = keepG(mergeParts([
    { geo: hullGeometry(), color: PALETTE.boat },
    { geo: box(1.16, 0.06, 3.3), color: PALETTE.wood, pos: [0, 0.44, 0] },
    { geo: box(1.5, 0.1, 0.34), color: PALETTE.wood, pos: [0, 0.56, 0.9] },
    { geo: box(1.5, 0.1, 0.34), color: PALETTE.wood, pos: [0, 0.56, -0.5] },
    { geo: box(0.5, 0.5, 0.6), color: PALETTE.wood, pos: [0, 0.7, -1.55] },
    { geo: new THREE.CylinderGeometry(0.05, 0.07, 2.1, 5), color: PALETTE.trunk, pos: [0, 1.5, 0.2] },
    { geo: box(BOAT_GAP, 0.05, 0.05), color: PALETTE.trunk, pos: [-0.5 - BOAT_GAP / 2, 0.5, 1.2], rot: [0, 0, -0.12] }
  ]));
  const boatMesh = new THREE.Mesh(boatGeo, keepM(new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.8 })));
  boatMesh.castShadow = true;
  const lantern = new THREE.Mesh(keepG(new THREE.OctahedronGeometry(0.2)), keepM(new THREE.MeshBasicMaterial({ color: PALETTE.beacon, fog: false })));
  lantern.position.set(0, 2.7, 0.2);
  boat.add(boatMesh, lantern);
  root.add(boat);

  const beaconMat = additive({ color: PALETTE.beacon, opacity: 0.5, vertexColors: true, side: THREE.DoubleSide });
  const beacon = new THREE.Mesh(keepG(columnGeometry(0.35, 0.8, 0.9)), beaconMat);
  beacon.name = 'loot-beacon'; beacon.renderOrder = 2; beacon.frustumCulled = false;
  const ringGeo = keepG(new THREE.RingGeometry(extR - 0.32, extR, 48));
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = additive({ color: PALETTE.beacon, opacity: 0.6, side: THREE.DoubleSide });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.name = 'loot-ring'; ring.renderOrder = 2;
  const fillGeo = keepG(new THREE.CircleGeometry(extR, 48));
  fillGeo.rotateX(-Math.PI / 2);
  const fillMat = additive({ color: PALETTE.beacon, opacity: 0.22, side: THREE.DoubleSide });
  const fill = new THREE.Mesh(fillGeo, fillMat);
  fill.name = 'loot-ring-fill'; fill.renderOrder = 2; fill.visible = false;
  root.add(beacon, ring, fill);

  // ---------- stashed crates: one instanced mesh inside the boat, tinted per tier ----------
  const stashMesh = new THREE.InstancedMesh(
    keepG(bakedBoxes([[0.42, 0.28, 0.34, 0.14, 1], [0.45, 0.07, 0.37, 0.14, 0.3], [0.12, 0.03, 0.37, 0.285, 0.3]])),
    keepM(new THREE.MeshBasicMaterial({ vertexColors: true })), Math.max(1, crateCount));
  stashMesh.name = 'loot-stash'; stashMesh.frustumCulled = false; stashMesh.count = 0;
  for (let i = 0; i < Math.max(1, crateCount); i++) { stashMesh.setMatrixAt(i, ZERO); stashMesh.setColorAt(i, foamColor); }
  instanced.push(stashMesh);
  boat.add(stashMesh);
  const stashItems = [];
  for (let i = 0; i < crateCount; i++) {
    stashItems.push({ tier: 1, t: 0, landed: true, sx: 0, sy: 0, sz: 0, tx: 0, ty: 0, tz: 0, yaw: 0, scale: 1 });
  }
  let stashN = 0, stashFlying = 0;

  // ---------- pickups: ammo boxes, medkits and sentry drops ----------
  const obstacles = world.obstacles || [];
  const noAmmo = !!diff.infiniteAmmo;
  const dropChance = Number.isFinite(diff.dropChance) ? diff.dropChance : 0;
  const wantAmmo = noAmmo ? 0 : Math.max(0, Math.floor(diff.ammoBoxes || 0));
  const wantMed = Math.max(0, Math.floor(diff.medkits || 0));

  /** Dry, walkable, clear of obstacles, crates, the dock line and the extraction zone. Returns the height or NaN. */
  function pickupGround(x, z, sea0) {
    const lim = CFG.ISLAND_RADIUS - 2;
    if (!Number.isFinite(x) || !Number.isFinite(z) || x * x + z * z > lim * lim) return NaN;
    if (Math.abs(x) < DOCK_HALF_WIDTH && z > DOCK_FROM_Z) return NaN;
    if (dist2(x, z, ext.x, ext.z) < (extR + 3) * (extR + 3)) return NaN;
    const h = world.heightAt(x, z);
    if (!(h > sea0 + DRY_MARGIN)) return NaN;
    const e = 0.8;
    const gx = (world.heightAt(x + e, z) - world.heightAt(x - e, z)) / (2 * e);
    const gz = (world.heightAt(x, z + e) - world.heightAt(x, z - e)) / (2 * e);
    if (!(Math.hypot(gx, gz) < CFG.PLAYER.MAX_SLOPE * 0.5)) return NaN;
    for (const o of obstacles) if (dist2(x, z, o.x, o.z) < (o.r + 0.9) * (o.r + 0.9)) return NaN;
    for (const c of crates) if (dist2(x, z, c.x, c.z) < CRATE_CLEAR * CRATE_CLEAR) return NaN;
    return h;
  }

  /** Up to `need` spots spread around the island and across heights, from meadows, patrol routes and sampled ground. */
  function placePickups(need) {
    const chosen = [];
    if (need <= 0) return chosen;
    const sea0 = Math.max(CFG.SEA_START, world.seaLevel);
    const cands = [];
    const consider = (x, z) => { const h = pickupGround(x, z, sea0); if (Number.isFinite(h)) cands.push({ x, z, h, d: Infinity }); };
    const meadow = (world.habitats && world.habitats.meadow) || [];
    for (const m of meadow) consider(m.x + placeRng.range(-1.5, 1.5), m.z + placeRng.range(-1.5, 1.5));
    for (const route of world.patrolRoutes || []) {
      for (const pt of route) {
        const a = placeRng() * Math.PI * 2, r = placeRng.range(2.5, 6);
        consider(pt.x + Math.cos(a) * r, pt.z + Math.sin(a) * r);
      }
    }
    for (let i = 0; i < 180; i++) {
      const a = placeRng() * Math.PI * 2, r = (CFG.ISLAND_RADIUS - 2) * Math.sqrt(placeRng());
      consider(Math.cos(a) * r, Math.sin(a) * r);
    }
    // Farthest-point selection (distance plus height difference), leaning away from ground the tide takes.
    const span = Math.max(1, CFG.SEA_END - sea0);
    let next = cands.length ? cands[Math.floor(placeRng() * cands.length)] : null;
    while (next && chosen.length < need) {
      chosen.push(next);
      cands.splice(cands.indexOf(next), 1);
      let bestScore = 0, best = null;
      for (const c of cands) {
        c.d = Math.min(c.d, Math.hypot(c.x - next.x, c.z - next.z) + 4 * Math.abs(c.h - next.h));
        const score = c.d * (0.55 + 0.45 * clamp((c.h - sea0) / span, 0, 1)) * (0.8 + 0.2 * placeRng());
        if (score > bestScore) { bestScore = score; best = c; }
      }
      next = bestScore > 4 ? best : null;          // never stack two pickups on one spot
    }
    return chosen;
  }

  const placedSpots = placePickups(wantAmmo + wantMed);
  const placedKinds = new Array(wantAmmo + wantMed).fill(wantAmmo > 0 ? 'ammo' : 'med');
  for (let j = 0; j < wantMed; j++) placedKinds[Math.floor((j + 0.5) * placedKinds.length / wantMed)] = 'med';

  const picks = [];
  let nAmmo = 0, nMed = 0;
  const newPick = (drop) => ({
    kind: 'ammo', state: PICK_OFF, drop, x: 0, z: 0, baseY: 0, fromY: 0, age: 0, t: 0, amount: 0,
    phase: fx() * Math.PI * 2, slotA: 0, slotM: 0, idx: picks.length
  });
  placedSpots.forEach((s, i) => {
    const p = newPick(false);
    p.kind = placedKinds[i]; p.state = PICK_LIVE; p.x = s.x; p.z = s.z; p.baseY = s.h;
    if (p.kind === 'ammo') { p.slotA = nAmmo++; p.amount = AMMO_BOX_ROUNDS; } else { p.slotM = nMed++; p.amount = MED_HP; }
    picks.push(p);
  });
  for (let j = 0; j < DROP_POOL; j++) {
    const p = newPick(true);
    p.slotA = nAmmo + j; p.slotM = nMed + j;
    picks.push(p);
  }

  const ammoCap = noAmmo ? 1 : nAmmo + DROP_POOL, medCap = nMed + DROP_POOL;
  const caseMat = keepM(new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.7, metalness: 0.1 }));
  const cellMat = keepM(new THREE.MeshBasicMaterial({ vertexColors: true }));
  const cellX = [-0.255, -0.085, 0.085, 0.255];
  const ammoCaseGeo = keepG(mergeParts([
    { geo: box(0.78, 0.26, 0.44), color: PALETTE.sentryDark, pos: [0, 0.13, 0] },
    { geo: box(0.82, 0.05, 0.48), color: PALETTE.sentry, pos: [0, 0.27, 0] },
    { geo: box(0.06, 0.2, 0.5), color: PALETTE.sentry, pos: [-0.39, 0.13, 0] },
    { geo: box(0.06, 0.2, 0.5), color: PALETTE.sentry, pos: [0.39, 0.13, 0] }
  ]));
  const ammoGlowGeo = keepG(mergeParts([
    ...cellX.map((x) => ({ geo: box(0.11, 0.07, 0.32), color: PALETTE.sentryEye, pos: [x, 0.315, 0] })),
    ...cellX.map((x) => ({ geo: box(0.11, 0.13, 0.03), color: PALETTE.sentryEye, pos: [x, 0.13, 0.225] })),
    ...cellX.map((x) => ({ geo: box(0.11, 0.13, 0.03), color: PALETTE.sentryEye, pos: [x, 0.13, -0.225] }))
  ]));
  const medCaseGeo = keepG(mergeParts([
    { geo: box(0.62, 0.42, 0.5), color: PALETTE.foam, pos: [0, 0.21, 0] },
    { geo: box(0.66, 0.05, 0.54), color: PALETTE.sentry, pos: [0, 0.3, 0] },
    { geo: box(0.2, 0.06, 0.08), color: PALETTE.sentryDark, pos: [0, 0.45, 0] }
  ]));
  const medGlowGeo = keepG(mergeParts([
    { geo: box(0.4, 0.03, 0.13), color: PALETTE.beacon, pos: [0, 0.43, 0] },
    { geo: box(0.13, 0.03, 0.4), color: PALETTE.beacon, pos: [0, 0.43, 0] },
    { geo: box(0.32, 0.1, 0.03), color: PALETTE.beacon, pos: [0, 0.16, 0.255] },
    { geo: box(0.1, 0.26, 0.03), color: PALETTE.beacon, pos: [0, 0.16, 0.255] },
    { geo: box(0.32, 0.1, 0.03), color: PALETTE.beacon, pos: [0, 0.16, -0.255] },
    { geo: box(0.1, 0.26, 0.03), color: PALETTE.beacon, pos: [0, 0.16, -0.255] }
  ]));
  const ammoMeshes = [new THREE.InstancedMesh(ammoCaseGeo, caseMat, ammoCap), new THREE.InstancedMesh(ammoGlowGeo, cellMat, ammoCap)];
  const medMeshes = [new THREE.InstancedMesh(medCaseGeo, caseMat, medCap), new THREE.InstancedMesh(medGlowGeo, cellMat, medCap)];
  const pickCol = new THREE.InstancedMesh(keepG(columnGeometry(0.04, 0.13, 1.4)), additive({ opacity: 0.6, vertexColors: true, side: THREE.DoubleSide }), picks.length);
  pickCol.renderOrder = 2;
  for (const mesh of [...ammoMeshes, ...medMeshes, pickCol]) {
    mesh.frustumCulled = false;
    for (let i = 0; i < mesh.count; i++) mesh.setMatrixAt(i, ZERO);
    instanced.push(mesh); root.add(mesh);
  }
  ammoMeshes[0].name = 'loot-ammo'; medMeshes[0].name = 'loot-med'; pickCol.name = 'loot-pickup-columns';
  ammoMeshes[0].castShadow = medMeshes[0].castShadow = true;
  if (noAmmo) ammoMeshes[0].visible = ammoMeshes[1].visible = false;
  for (let i = 0; i < picks.length; i++) pickCol.setColorAt(i, foamColor);

  // ---------- state ----------
  const carried = { count: 0, value: 0, weight: 0 };
  const stashed = { count: 0, value: 0 };
  const carriedTiers = [];
  const markers = [], markerPool = [];
  for (let i = 0; i < crates.length + picks.length; i++) markerPool.push({ x: 0, z: 0, kind: 'crate', tier: 0 });
  let stashProgress = 0, stashFlash = 0, disposed = false;
  let stashText = '', stashTextValue = -1, leaveText = '', leaveTextValue = -1;
  const promptObj = { text: '', progress: 0 };
  let prompt = null;
  let time = 0;
  let holdTarget = null, holdProgress = 0, opening = false, needRelease = false;
  let extractProgress = 0, extracting = false, extracted = false, doneT = 0;
  
  function lidRest(c, out) {
    if (c.tier === 3) return out.set(c.x, c.y + c.look.lidY, c.z);
    return out.set(0, c.look.lidY, 0).applyQuaternion(c.quat).add(_v.set(c.x, c.y, c.z));
  }

  function pickup(c) {
    c.state = OPENED; c.t = 0;
    lidRest(c, c.lidPos);
    c.lidQuat.copy(c.tier === 3 ? _q.setFromAxisAngle(UP, c.spin) : c.quat);
    c.lidVel.set((fx() - 0.5) * 3.2, 5.2 + c.tier * 0.9, (fx() - 0.5) * 3.2);
    c.lidAxis.set(fx() - 0.5, (fx() - 0.5) * 0.4, fx() - 0.5);
    if (c.lidAxis.lengthSq() < 1e-4) c.lidAxis.set(1, 0, 0);
    c.lidAxis.normalize();
    c.lidSpin = 8 + fx() * 7;
    carried.count += 1;
    carried.value += c.def.value;
    carried.weight = Math.min(1, carried.weight + c.def.weight);
    carriedTiers.push(c.tier);
    remaining -= 1;
    burst(c.x, c.y + c.look.glowY, c.z, tierColor[c.tier], c.look.burst, 3.2 + c.tier * 0.9);
    holdTarget = null; holdProgress = 0; opening = false; needRelease = true;
    bus.emit('pickup', { tier: c.tier, value: c.def.value, x: c.x, z: c.z });
  }

  function lose(c, sea) {
    c.state = SINKING; c.t = 0; c.bubbleT = 0;
    remaining -= 1;
    if (holdTarget === c) { holdTarget = null; holdProgress = 0; opening = false; }
    for (let i = 0; i < 10; i++) bubble(c, sea);
    bus.emit('crate-lost', { tier: c.tier, x: c.x, z: c.z });
  }

  function bubble(c, sea) {
    spawn(c.x + (fx() - 0.5) * 0.9, c.y + 0.2 + fx() * 0.5, c.z + (fx() - 0.5) * 0.9,
      (fx() - 0.5) * 0.4, 1.2 + fx() * 1.6, (fx() - 0.5) * 0.4, 0.7 + fx() * 0.7, 0, 0.06 + fx() * 0.07, foamColor, sea + 0.08);
  }

  function hide(c) {
    bodies[c.tier].setMatrixAt(c.slot, ZERO);
    lids[c.tier].setMatrixAt(c.slot, ZERO);
    glowMesh.setMatrixAt(c.idx, ZERO);
    colMesh.setMatrixAt(c.idx, ZERO);
  }

  /** Write one crate's four instances for this frame. */
  function drawCrate(c, dt, sea) {
    const look = c.look;
    const pulse = 0.85 + 0.15 * Math.sin(time * 2.2 + c.phase);
    let bodyScale = 1, drop = 0, colK = look.col * pulse, glowK = look.glow, colH = look.colH, colW = look.colW, glowR = look.glowR;
    let lidScale = 1;

    if (c.state === IDLE) {
      const hold = c === holdTarget ? holdProgress : 0;
      const wet = clamp((sea - c.baseY) / CFG.LOOT.SINK_DEPTH, 0, 1);
      if (wet > 0) {                                   // going under: the column dims and flickers
        const dim = (1 - 0.8 * wet) * (0.72 + 0.28 * Math.sin(time * 9 + c.phase));
        colK *= dim; glowK *= 0.45 + 0.55 * dim;
      }
      colK *= 1 + hold * 0.9; glowK *= 1 + hold * 1.2; glowR *= 1 + hold * 0.25;
      if (c.tier === 3) {
        c.spin += dt * (0.7 + hold * 7);
        c.lidPos.set(c.x, c.y + look.lidY + 0.12 * Math.sin(time * 1.4 + c.phase) + hold * 0.3, c.z);
        c.lidQuat.setFromAxisAngle(UP, c.spin);
      } else {
        const rattle = hold > 0 ? Math.sin(time * 41) * hold : 0;
        c.lidPos.set(0, look.lidY + hold * 0.07 + Math.abs(rattle) * 0.03, 0).applyQuaternion(c.quat);
        c.lidPos.x += c.x; c.lidPos.y += c.y; c.lidPos.z += c.z;
        c.lidQuat.copy(c.quat).multiply(_q.setFromAxisAngle(AXIS_X, rattle * 0.07));
      }
      _q2.copy(c.quat);
    } else if (c.state === OPENED) {
      c.t += dt;
      const t = c.t;
      bodyScale = t < 0.09 ? 1 + 0.28 * (t / 0.09) : 1.28 * (1 - smoothstep(0.09, 0.42, t));
      const k = clamp(t / 0.38, 0, 1);
      colH *= (1 - k) * (1 - k); colW *= 1 + 3.5 * k; colK *= 1.6 * (1 - k);
      glowR *= 1 + 1.8 * k; glowK *= 2.2 * (1 - clamp(t / 0.5, 0, 1));
      // the lid (or the relic itself) pops off and tumbles
      c.lidVel.y -= 16 * dt;
      c.lidPos.addScaledVector(c.lidVel, dt);
      const floor = c.baseY + 0.1;
      if (c.lidPos.y < floor) { c.lidPos.y = floor; c.lidVel.y = Math.abs(c.lidVel.y) * 0.35; c.lidVel.x *= 0.6; c.lidVel.z *= 0.6; c.lidSpin *= 0.5; }
      c.lidQuat.premultiply(_q.setFromAxisAngle(c.lidAxis, c.lidSpin * dt)).normalize();
      lidScale = 1 - smoothstep(0.55, OPEN_ANIM, t);
      _q2.copy(c.quat);
      if (t >= OPEN_ANIM) { c.state = GONE; hide(c); return; }
    } else if (c.state === SINKING) {
      c.t += dt;
      const k = clamp(c.t / SINK_ANIM, 0, 1);
      drop = 1.4 * k * k;
      bodyScale = lidScale = 1 - smoothstep(0.55, 1, k);
      const fade = 1 - clamp(c.t / 0.35, 0, 1);
      colK *= 0.2 * fade; colH *= fade; glowK *= 0.3 * (1 - k);
      _q2.copy(c.quat).multiply(_q.setFromAxisAngle(AXIS_X, 0.7 * k));
      if (c.tier === 3) {
        c.spin += dt * 0.4;
        c.lidPos.set(c.x, c.y + 0.9 + (look.lidY - 0.9) * (1 - smoothstep(0, 0.45, k)) - drop, c.z);
        c.lidQuat.setFromAxisAngle(UP, c.spin).multiply(_q.setFromAxisAngle(AXIS_X, 0.9 * k));
      } else {
        c.lidPos.set(0, look.lidY, 0).applyQuaternion(_q2);
        c.lidPos.x += c.x; c.lidPos.y += c.y - drop; c.lidPos.z += c.z;
        c.lidQuat.copy(_q2);
      }
      c.bubbleT -= dt;
      if (c.bubbleT <= 0 && k < 0.85) { c.bubbleT = 0.09; bubble(c, sea); bubble(c, sea); }
      if (c.t >= SINK_ANIM) { c.state = GONE; hide(c); return; }
    }

    bodies[c.tier].setMatrixAt(c.slot, _m.compose(_p.set(c.x, c.y - drop, c.z), _q2, _s.set(bodyScale, bodyScale, bodyScale)));
    lids[c.tier].setMatrixAt(c.slot, _m.compose(c.lidPos, c.lidQuat, _s.set(lidScale, lidScale, lidScale)));
    _q.identity();
    glowMesh.setMatrixAt(c.idx, _m.compose(_p.set(c.x, c.y + look.glowY - drop, c.z), _q, _s.set(glowR, glowR, glowR)));
    glowMesh.setColorAt(c.idx, _c.copy(tierColor[c.tier]).multiplyScalar(Math.max(0, glowK)));
    colMesh.setMatrixAt(c.idx, _m.compose(_p.set(c.x, c.y, c.z), _q, _s.set(colW, Math.max(colH, 1e-4), colW)));
    colMesh.setColorAt(c.idx, _c.copy(tierColor[c.tier]).multiplyScalar(Math.max(0, colK)));
  }

  function drawExtraction(dt, sea, inZone) {
    const deck = Math.max(world.heightAt(ext.x, ext.z), sea);
    const bob = Math.sin(time * 1.3) * 0.07;
    boat.position.y = sea + 0.16 + bob;
    boat.rotation.x = Math.sin(time * 0.9 + 1.1) * 0.035;
    boat.rotation.z = Math.sin(time * 1.15) * 0.06;
    lantern.rotation.y = time * 1.5;
    boat.updateMatrix();

    if (extracted) doneT += dt;
    stashFlash = Math.max(0, stashFlash - dt / 0.6);
    const flash = (extracted ? Math.max(0, 1 - doneT / 1.2) : 0) + 0.45 * stashFlash;
    const p = extracted ? 1 : Math.max(extractProgress, stashProgress);
    const pulse = 0.5 + 0.5 * Math.sin(time * 3);

    ring.position.set(ext.x, deck + 0.07, ext.z);
    const rs = 1 + 0.025 * pulse + flash * 0.5;
    ring.scale.set(rs, 1, rs);
    ringMat.opacity = clamp((inZone ? 0.7 : 0.4) + 0.25 * pulse + p * 0.3 + flash, 0, 1);

    fill.visible = p > 0.001;
    fill.position.set(ext.x, deck + 0.05, ext.z);
    const fs = Math.max(p, 0.001);
    fill.scale.set(fs, 1, fs);
    fillMat.opacity = 0.2 + 0.25 * p + 0.4 * flash;

    beacon.position.set(ext.x, deck, ext.z);
    const bw = 1 + 0.12 * pulse + p * 1.4 + flash * 3;
    beacon.scale.set(bw, BEACON_HEIGHT, bw);
    beaconMat.opacity = clamp(0.42 + 0.12 * pulse + p * 0.3 + flash * 0.4, 0, 1);
  }

  // ---------- stash trips ----------
  function doStash(px, py, pz) {
    boat.updateMatrix();
    _m2.copy(boat.matrix).invert();
    for (let i = 0; i < carriedTiers.length && stashN < stashItems.length; i++) {
      const item = stashItems[stashN], k = stashN, cell = STASH_CELLS[k % STASH_CELLS.length], layer = Math.floor(k / STASH_CELLS.length);
      _v.set(px + (fx() - 0.5) * 0.5, py + 1.1 + fx() * 0.3, pz + (fx() - 0.5) * 0.5).applyMatrix4(_m2);
      item.tier = carriedTiers[i]; item.t = -i * STASH_STAGGER; item.landed = false;
      item.sx = _v.x; item.sy = _v.y; item.sz = _v.z;
      const inward = Math.max(0.4, 1 - 0.12 * layer);
      item.tx = cell[0] * inward + (fx() - 0.5) * 0.04; item.ty = 0.47 + layer * 0.3; item.tz = cell[1] + (fx() - 0.5) * 0.05;
      item.yaw = (fx() - 0.5) * 0.5; item.scale = STASH_SCALE[item.tier] || 1;
      stashMesh.setMatrixAt(k, ZERO);
      stashMesh.setColorAt(k, tierColor[item.tier] || foamColor);
      stashN += 1; stashFlying += 1;
    }
    stashMesh.count = stashN;
    stashMesh.instanceMatrix.needsUpdate = true;
    stashMesh.instanceColor.needsUpdate = true;
    const moved = { value: carried.value, count: carried.count };
    stashed.count += carried.count; stashed.value += carried.value;
    carried.count = 0; carried.value = 0; carried.weight = 0;
    carriedTiers.length = 0;
    burst(px, py + 1, pz, beaconColor, 18, 3);
    stashProgress = 0; stashFlash = 1; needRelease = true;
    bus.emit('stash', moved);
  }

  function updateStash(dt) {
    if (stashFlying === 0) return;
    for (let i = 0; i < stashN; i++) {
      const it = stashItems[i];
      if (it.landed) continue;
      it.t += dt;
      if (it.t < 0) continue;
      const k = clamp(it.t / STASH_FLY, 0, 1), e = k * k * (3 - 2 * k);
      _p.set(it.sx + (it.tx - it.sx) * e, it.sy + (it.ty - it.sy) * e + 1.8 * 4 * k * (1 - k), it.sz + (it.tz - it.sz) * e);
      _q.setFromAxisAngle(UP, it.yaw + (1 - k) * 6).multiply(_q2.setFromAxisAngle(AXIS_X, (1 - k) * 2.2));
      const sc = it.scale * (0.6 + 0.4 * k);
      stashMesh.setMatrixAt(i, _m.compose(_p, _q, _s.set(sc, sc, sc)));
      if (k >= 1) {
        it.landed = true; stashFlying -= 1;
        _v.set(it.tx, it.ty + 0.2, it.tz).applyMatrix4(boat.matrix);
        burst(_v.x, _v.y, _v.z, tierColor[it.tier] || beaconColor, 6, 1.8);
      }
    }
    stashMesh.instanceMatrix.needsUpdate = true;
  }

  // ---------- pickups and drops ----------
  function pickOff(p) {
    p.state = PICK_OFF;
    if (p.kind === 'ammo') { ammoMeshes[0].setMatrixAt(p.slotA, ZERO); ammoMeshes[1].setMatrixAt(p.slotA, ZERO); }
    else { medMeshes[0].setMatrixAt(p.slotM, ZERO); medMeshes[1].setMatrixAt(p.slotM, ZERO); }
    pickCol.setMatrixAt(p.idx, ZERO);
  }

  function drawPick(p) {
    const ammo = p.kind === 'ammo', pair = ammo ? ammoMeshes : medMeshes, slot = ammo ? p.slotA : p.slotM;
    let y = p.baseY + PICK_HOVER + 0.09 * Math.sin(time * 2.1 + p.phase);
    let s = PICK_SCALE, colK = 0.5 + 0.18 * Math.sin(time * 3.2 + p.phase), colH = p.drop ? 2.4 : 3.4;
    let spin = time * 0.9 + p.phase;
    if (p.state === PICK_POP) {
      const k = clamp(p.t / PICK_POP_ANIM, 0, 1);
      y += 1.1 * k; s *= (1 + 0.7 * Math.sin(k * Math.PI)) * (1 - k * k); colK *= 2 * (1 - k); colH *= 1 + 1.5 * k; spin += k * 6;
    } else if (p.drop) {
      if (p.age < DROP_ARC) {
        const k = p.age / DROP_ARC;
        y = p.fromY + (y - p.fromY) * k + 1.3 * 4 * k * (1 - k); s *= 0.35 + 0.65 * k; spin += (1 - k) * 7; colK *= k;
      }
      const left = DROP_LIFE - p.age;
      if (left < DROP_BLINK && Math.sin(time * (left < 2 ? 30 : 14)) < -0.15) { s = 0; colK = 0; }
    }
    _q.setFromAxisAngle(UP, spin).multiply(_q2.setFromAxisAngle(AXIS_X, PICK_TILT));
    _m.compose(_p.set(p.x, y, p.z), _q, _s.set(s, s, s));
    pair[0].setMatrixAt(slot, _m); pair[1].setMatrixAt(slot, _m);
    _q.identity();
    pickCol.setMatrixAt(p.idx, _m.compose(_p.set(p.x, p.baseY, p.z), _q, _s.set(1, Math.max(colH, 1e-4), 1)));
    pickCol.setColorAt(p.idx, _c.copy(ammo ? ammoColor : beaconColor).multiplyScalar(Math.max(0, colK)));
  }

  function collect(p) {
    p.state = PICK_POP; p.t = 0;
    burst(p.x, p.baseY + PICK_HOVER + 0.2, p.z, p.kind === 'ammo' ? ammoColor : beaconColor, 10, 2.6);
    if (p.kind === 'ammo') bus.emit('ammo-pickup', { rounds: p.amount, x: p.x, z: p.z });
    else bus.emit('med-pickup', { hp: p.amount, x: p.x, z: p.z });
  }

  function updatePickups(dt, player, active, sea, px, pz) {
    let hurt = !(player.hp >= CFG.PLAYER.MAX_HP);
    const r2 = PICK_RADIUS * PICK_RADIUS;
    for (const p of picks) {
      if (p.state === PICK_OFF) continue;
      if (p.state === PICK_POP) {
        p.t += dt;
        if (p.t >= PICK_POP_ANIM) pickOff(p); else drawPick(p);
        continue;
      }
      p.age += dt;
      if (sea - p.baseY > CFG.LOOT.SINK_DEPTH || (p.drop && p.age >= DROP_LIFE)) { pickOff(p); continue; }
      if (active && (!p.drop || p.age >= DROP_ARC) && (p.kind === 'ammo' || hurt) && dist2(px, pz, p.x, p.z) <= r2) {
        if (p.kind === 'med') hurt = false;          // one medkit a frame: the heal lands after this update
        collect(p);
      }
      drawPick(p);
    }
  }

  function onSentryDestroyed(e) {
    if (disposed || !e || !Number.isFinite(e.x) || !Number.isFinite(e.z)) return;
    const roll = fx();
    if (!e.heavy && !(roll < dropChance)) return;
    const kind = noAmmo || fx() < MED_DROP_SHARE ? 'med' : 'ammo';
    const at = resolveCircles(e.x, e.z, 0.6, obstacles);
    const ground = world.heightAt(at.x, at.z);
    if (!Number.isFinite(at.x) || !Number.isFinite(at.z) || !Number.isFinite(ground)) return;
    let slot = null;
    for (const p of picks) if (p.drop && p.state === PICK_OFF) { slot = p; break; }
    if (!slot) {                                     // pool full: the oldest drop gives way
      for (const p of picks) if (p.drop && p.state === PICK_LIVE && (!slot || p.age > slot.age)) slot = p;
      if (!slot) return;
      pickOff(slot);
    }
    slot.kind = kind; slot.state = PICK_LIVE; slot.x = at.x; slot.z = at.z; slot.baseY = ground;
    slot.fromY = Math.max(ground + 0.3, Number.isFinite(e.y) ? e.y : ground + 1.2);
    slot.age = 0; slot.t = 0; slot.amount = kind === 'ammo' ? AMMO_DROP_ROUNDS : MED_HP;
    bus.emit('loot-drop', { kind, amount: slot.amount, x: slot.x, z: slot.z });
  }
  const offDestroyed = bus.on('sentry-destroyed', onSentryDestroyed);

  function refreshMarkers() {
    let n = 0;
    for (const c of crates) {
      if (c.state !== IDLE) continue;
      const m = markerPool[n];
      m.x = c.x; m.z = c.z; m.kind = 'crate'; m.tier = c.tier;
      markers[n++] = m;
    }
    for (const p of picks) {
      if (p.state !== PICK_LIVE || (p.drop && p.age < DROP_ARC)) continue;
      const m = markerPool[n];
      m.x = p.x; m.z = p.z; m.kind = p.kind === 'ammo' ? 'ammo' : 'med'; m.tier = 0;
      markers[n++] = m;
    }
    markers.length = n;
  }

  function update(dt, player, input, t01) {
    dt = dt > 0 ? Math.min(dt, 0.1) : 0;
    time += dt;
    const sea = world.seaLevel;
    const px = player.position.x, pz = player.position.z;
    const alive = player.alive !== false;
    const active = alive && !extracted;

    // sinking, and the nearest crate in reach
    let target = null, best = REACH2;
    for (const c of crates) {
      if (c.state !== IDLE) continue;
      if (sea - c.baseY > CFG.LOOT.SINK_DEPTH) { lose(c, sea); continue; }
      if (!active) continue;
      const d2 = dist2(px, pz, c.x, c.z);
      if (d2 <= best) { best = d2; target = c; }
    }

    const held = active && !!(input && input.interact);
    if (!held) needRelease = false;                    // a finished hold needs a fresh press
    const want = held && !needRelease;

    if (target !== holdTarget) { holdTarget = target; holdProgress = 0; opening = false; }
    let opened = false;
    if (target) {
      if (want) {
        if (!opening) { opening = true; bus.emit('open-start', { tier: target.tier }); }
        holdProgress = Math.min(1, holdProgress + dt / target.def.open);
        if (holdProgress >= 1 - DONE_EPS) { pickup(target); opened = true; }
      } else { opening = false; holdProgress = 0; }
    }

    const inZone = active && !target && dist2(px, pz, ext.x, ext.z) <= extR * extR;
    // Carrying something: the hold stashes it. Hands empty: the hold leaves the island.
    const stashMode = inZone && carried.count > 0;
    let stashedNow = false;
    if (stashMode && want) {
      stashProgress = Math.min(1, stashProgress + dt / STASH_SECONDS);
      if (stashProgress >= 1 - DONE_EPS) {
        const py = Number.isFinite(player.position.y) ? player.position.y : world.heightAt(px, pz);
        doStash(px, py, pz);
        stashedNow = true;
      }
    } else stashProgress = 0;

    if (inZone && !stashMode && !stashedNow && want) {
      if (!extracting) { extracting = true; bus.emit('extract-start', {}); }
      extractProgress = Math.min(1, extractProgress + dt / CFG.EXTRACT.HOLD_SECONDS);
      if (extractProgress >= 1 - DONE_EPS) {
        extractProgress = 1; extracting = false; extracted = true; doneT = 0;
        const deck = Math.max(world.heightAt(ext.x, ext.z), sea);
        for (let i = 0; i < 70; i++) {
          const a = fx() * Math.PI * 2, r = extR * (0.3 + 0.7 * fx());
          spawn(ext.x + Math.cos(a) * r, deck + 0.1, ext.z + Math.sin(a) * r, Math.cos(a) * 1.2, 4 + fx() * 6, Math.sin(a) * 1.2, 0.9 + fx() * 0.8, 3, 0.1 + fx() * 0.14, beaconColor);
        }
        bus.emit('extract-done', { value: stashed.value, count: stashed.count });
      }
    } else if (!extracted) {
      if (extracting) { extracting = false; bus.emit('extract-cancel', {}); }
      extractProgress = 0;
    }

    // prompt
    if (extracted || !alive) prompt = null;
    else if (target && !opened) { promptObj.text = target.text; promptObj.progress = holdProgress; prompt = promptObj; }
    else if (inZone && carried.count > 0) {
      if (stashTextValue !== carried.value) { stashTextValue = carried.value; stashText = `Hold E: Stash ${carried.value} on the boat`; }
      promptObj.text = stashText; promptObj.progress = stashProgress; prompt = promptObj;
    } else if (inZone) {
      if (leaveTextValue !== stashed.value) {
        leaveTextValue = stashed.value;
        leaveText = stashed.count > 0 ? `Hold E: Leave with ${stashed.value}` : 'Hold E: Leave empty-handed';
      }
      promptObj.text = leaveText; promptObj.progress = extractProgress; prompt = promptObj;
    } else prompt = null;

    player.carryWeight = carried.weight;
    updatePickups(dt, player, active, sea, px, pz);

    // visuals
    for (const c of crates) if (c.state !== GONE) drawCrate(c, dt, sea);
    for (const mesh of instanced) {
      if (mesh === partMesh || mesh === stashMesh) continue;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    drawExtraction(dt, sea, inZone);
    updateStash(dt);
    updateParticles(dt);
    refreshMarkers();
  }

  // first frame's transforms, so the scene is correct before the first update
  for (const c of crates) drawCrate(c, 0, world.seaLevel);
  for (const p of picks) if (p.state === PICK_LIVE) drawPick(p);
  drawExtraction(0, world.seaLevel, false);
  refreshMarkers();

  function dispose() {
    disposed = true;
    offDestroyed();
    scene.remove(root);
    root.clear();
    boat.clear();
    for (const mesh of instanced) mesh.dispose();
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    instanced.length = geometries.length = materials.length = 0;
    crates.length = 0; picks.length = 0; markers.length = 0; stashItems.length = 0;
    stashN = stashFlying = 0;
    holdTarget = null; prompt = null;
  }

  return {
    update,
    carried,
    stashed,
    markers,
    total,
    get remaining() { return remaining; },
    get prompt() { return prompt; },
    get extractProgress() { return extractProgress; },
    get stashProgress() { return stashProgress; },
    get extracted() { return extracted; },
    dispose
  };
}
