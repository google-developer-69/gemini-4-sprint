// Loot crates, the hold-to-open interaction and the extraction point at the boat.
// Runs headless (no DOM). Everything repeated is instanced: about 14 draw calls in total.
import * as THREE from 'three';
import { CFG, PALETTE } from './config.js';
import { mulberry32, clamp, smoothstep, dist2 } from './util.js';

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

export function createLoot({ scene, world, rng, bus }) {
  const T = CFG.LOOT.TIERS;
  const REACH2 = CFG.LOOT.REACH * CFG.LOOT.REACH;
  // Own random stream for effects, so particle counts never shift the shared sequence.
  const fx = mulberry32(Math.floor((rng ? rng() : 0.5) * 4294967296));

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
  const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _m = new THREE.Matrix4(), _c = new THREE.Color();
  const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
  const tierColor = { 1: new THREE.Color(LOOK[1].color), 2: new THREE.Color(LOOK[2].color), 3: new THREE.Color(LOOK[3].color) };
  const foamColor = new THREE.Color(PALETTE.foam), beaconColor = new THREE.Color(PALETTE.beacon);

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

  // ---------- state ----------
  const carried = { count: 0, value: 0, weight: 0 };
  const promptObj = { text: '', progress: 0 };
  let prompt = null;
  let time = 0;
  let holdTarget = null, holdProgress = 0, opening = false, needRelease = false;
  let extractProgress = 0, extracting = false, extracted = false, doneT = 0;
  let extractText = '', extractTextValue = -1;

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

    if (extracted) doneT += dt;
    const flash = extracted ? Math.max(0, 1 - doneT / 1.2) : 0;
    const p = extracted ? 1 : extractProgress;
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
    if (inZone && want) {
      if (!extracting) { extracting = true; bus.emit('extract-start', {}); }
      extractProgress = Math.min(1, extractProgress + dt / CFG.EXTRACT.HOLD_SECONDS);
      if (extractProgress >= 1 - DONE_EPS) {
        extractProgress = 1; extracting = false; extracted = true; doneT = 0;
        const deck = Math.max(world.heightAt(ext.x, ext.z), sea);
        for (let i = 0; i < 70; i++) {
          const a = fx() * Math.PI * 2, r = extR * (0.3 + 0.7 * fx());
          spawn(ext.x + Math.cos(a) * r, deck + 0.1, ext.z + Math.sin(a) * r, Math.cos(a) * 1.2, 4 + fx() * 6, Math.sin(a) * 1.2, 0.9 + fx() * 0.8, 3, 0.1 + fx() * 0.14, beaconColor);
        }
        bus.emit('extract-done', { value: carried.value, count: carried.count });
      }
    } else if (!extracted) {
      if (extracting) { extracting = false; bus.emit('extract-cancel', {}); }
      extractProgress = 0;
    }

    // prompt
    if (extracted || !alive) prompt = null;
    else if (target && !opened) { promptObj.text = target.text; promptObj.progress = holdProgress; prompt = promptObj; }
    else if (inZone) {
      if (extractTextValue !== carried.value) {
        extractTextValue = carried.value;
        extractText = carried.count > 0 ? `Hold E: Extract with ${carried.value}` : 'Hold E: Leave empty-handed';
      }
      promptObj.text = extractText; promptObj.progress = extractProgress; prompt = promptObj;
    } else prompt = null;

    player.carryWeight = carried.weight;

    // visuals
    for (const c of crates) if (c.state !== GONE) drawCrate(c, dt, sea);
    for (const mesh of instanced) {
      if (mesh === partMesh) continue;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    updateParticles(dt);
    drawExtraction(dt, sea, inZone);
  }

  // first frame's transforms, so the scene is correct before the first update
  for (const c of crates) drawCrate(c, 0, world.seaLevel);
  drawExtraction(0, world.seaLevel, false);

  function dispose() {
    scene.remove(root);
    root.clear();
    boat.clear();
    for (const mesh of instanced) mesh.dispose();
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    instanced.length = geometries.length = materials.length = 0;
    crates.length = 0;
    holdTarget = null; prompt = null;
  }

  return {
    update,
    carried,
    total,
    get remaining() { return remaining; },
    get prompt() { return prompt; },
    get extractProgress() { return extractProgress; },
    get extracted() { return extracted; },
    dispose
  };
}
