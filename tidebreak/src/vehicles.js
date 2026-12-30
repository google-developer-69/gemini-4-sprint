// Vehicles: one off-road buggy and one motorboat, entered and left with F.
// Runs headless (no window or document) so the merge test can step it in Node.
//
// Frame order: vehicles.update runs BEFORE player.update. This module moves the vehicles and calls
// player.mount(vehicle) / player.dismount(x, z); player.js keeps the player on `vehicle.seat`.
//
// Fields on each list entry beyond the contract (all read-only for other modules):
//   pitch, roll      the vehicle's rotation.x and rotation.z (Euler order 'YXZ', yaw is rotation.y)
//   steer            -1..1, smoothed steering (positive = right)
//   seat             THREE.Vector3, world position of the cabin floor under the driver
//   noise            0..1 loudness right now (0 when empty or stalled)
//   cameraDistance   the chase camera distance for this kind
//   group            the THREE.Group in the scene
import * as THREE from 'three';
import { CFG, PALETTE, VEHICLES } from './config.js';
import { clamp, lerp, damp, angleDelta, resolveCircles } from './util.js';

const CAR = VEHICLES.CAR, BOAT = VEHICLES.BOAT;
const PLAYER_R = CFG.PLAYER.RADIUS;

// Feel. Speeds and limits live in VEHICLES; these only shape how they are reached.
const MAX_DT = 0.05;
const STEP = 0.35;                 // metres per collision step, so nothing tunnels
const CAR_GRAVITY = 24;            // falling off a ledge
const SLOPE_PULL = 7;              // m/s^2 of roll per unit of grade
const SLOPE_SLOW = 0.7;            // share of top speed lost at CAR.MAX_SLOPE
const WET_SLOW = 0.55;             // share of top speed lost at CAR.STALL_DEPTH
const LEDGE = 0.3;                 // a kerb this tall is driven over
const GRADE_PROBE = 1.1;           // metres ahead and behind for the grade
const CRASH_LOSS = 3;              // m/s lost in one frame that counts as a crash
const CRASH_COOLDOWN = 0.5;
const GLANCE_TURN = 0.2;           // radians a glancing hit may turn the vehicle in one frame
const RAM_KEEP = 0.35;             // share of speed kept after ramming a sentry
const RAM_COOLDOWN = 0.6;          // seconds before the same sentry can be rammed again
const RAM_REACH = 0.9;             // added to the car's radius: roughly a sentry's body
const WHEEL_R = 0.42, WHEELBASE = 2.0, TRACK = 1.6;
const MAX_STEER_ANGLE = 0.5;       // radians the front wheels turn
const BOAT_PROBE = 1.6;            // metres ahead of the boat's centre that must also be deep enough
const BOAT_KEEL = 0.28;            // hull below the waterline
const CAR_SEAT = new THREE.Vector3(0, 0.4, 0.3);     // cabin floor under the driver, vehicle space
const BOAT_SEAT = new THREE.Vector3(0, 0.06, 0.95);
const EXIT_RINGS_CAR = [1.6, 2.4, 3.4, 4.6];
const EXIT_RINGS_BOAT = [1.5, 2.3, 3.2, 4.4, 6];
const LOOT_BOAT_GAP = 1.9;         // loot.js ties its own boat this far past the zone edge
const PROMPTS = { car: 'Press F: Drive the buggy', boat: 'Press F: Take the boat', exit: 'Press F: Get out' };

const toward = (v, target, step) => (v < target ? Math.min(target, v + step) : Math.max(target, v - step));

function clearOf(obstacles, x, z, r) {
  if (!obstacles) return true;
  for (const o of obstacles) {
    const dx = x - o.x, dz = z - o.z, min = r + o.r;
    if (dx * dx + dz * dz < min * min) return false;
  }
  return true;
}

// ------------------------------------------------------------------------------------- geometry
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(1, 1, 1);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
const _e = new THREE.Euler(0, 0, 0, 'YXZ'), _c = new THREE.Color();

/** One geometry with position, normal and colour from [{ geo, color, matrix?, alpha? }]. Frees the parts. */
function mergeParts(parts, withAlpha = false) {
  const pos = [], nor = [], col = [];
  for (const part of parts) {
    const g = part.geo.index ? part.geo.toNonIndexed() : part.geo;
    if (part.matrix) g.applyMatrix4(part.matrix);
    const p = g.attributes.position, n = g.attributes.normal;
    _c.set(part.color);
    for (let i = 0; i < p.count; i += 1) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      nor.push(n.getX(i), n.getY(i), n.getZ(i));
      col.push(_c.r, _c.g, _c.b);
      if (withAlpha) col.push(part.alpha ? part.alpha[i] : 1);
    }
    if (g !== part.geo) g.dispose();
    part.geo.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, withAlpha ? 4 : 3));
  return out;
}

const at = (x, y, z, rx = 0, ry = 0, rz = 0) => new THREE.Matrix4().compose(
  new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), _s);

function box(color, w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
  return { geo: new THREE.BoxGeometry(w, h, d), color, matrix: at(x, y, z, rx, ry, rz) };
}

/** A round bar from a to b. */
function tube(color, ax, ay, az, bx, by, bz, r, segments = 8) {
  _a.set(ax, ay, az); _b.set(bx, by, bz);
  const len = _a.distanceTo(_b);
  _q.setFromUnitVectors(_up, _b.clone().sub(_a).normalize());
  const matrix = new THREE.Matrix4().compose(_a.clone().add(_b).multiplyScalar(0.5), _q, _s);
  return { geo: new THREE.CylinderGeometry(r, r, len, segments, 1), color, matrix };
}

function buggyBodyGeometry() {
  const paint = PALETTE.playerAccent, frame = PALETTE.sentryDark, metal = PALETTE.rock, seat = PALETTE.trunk;
  const parts = [
    box(frame, 1.15, 0.1, 2.5, 0, 0.36, 0),                          // floor pan
    box(paint, 0.95, 0.3, 0.85, 0, 0.62, -1.02, 0.16),               // nose
    box(paint, 0.2, 0.3, 1.25, -0.56, 0.58, 0.05),                   // side pods
    box(paint, 0.2, 0.3, 1.25, 0.56, 0.58, 0.05),
    box(paint, 1.0, 0.16, 0.5, 0, 0.82, -0.52, -0.5),                // dash cowl
    box(metal, 0.8, 0.42, 0.62, 0, 0.7, 1.0),                        // engine
    box(frame, 0.5, 0.12, 0.3, 0, 0.98, 1.0),                        // air box
    box(seat, 0.56, 0.12, 0.5, 0, 0.66, 0.34),                       // seat cushion
    box(seat, 0.56, 0.62, 0.12, 0, 0.98, 0.64, 0.14),                // seat back
    tube(metal, -0.6, 0.46, -1.5, 0.6, 0.46, -1.5, 0.05),            // front bumper
    tube(metal, -0.6, 0.46, -1.5, -0.45, 0.5, -1.2, 0.04),
    tube(metal, 0.6, 0.46, -1.5, 0.45, 0.5, -1.2, 0.04),
    tube(metal, -0.5, 0.5, 1.42, 0.5, 0.5, 1.42, 0.05),              // rear bumper
    tube(metal, 0.25, 0.6, 1.3, 0.25, 0.7, 1.6, 0.05),               // exhaust
    tube(frame, 0, 0.6, -0.75, 0, 0.98, -0.3, 0.03),                 // steering column
    { geo: new THREE.TorusGeometry(0.17, 0.028, 6, 16), color: frame, matrix: at(0, 1.0, -0.28, -0.7) }
  ];
  // Roll cage: two hoops, roof rails, a windscreen bar and rear braces.
  for (const sx of [-1, 1]) {
    const x0 = sx * 0.56, x1 = sx * 0.5;
    parts.push(
      tube(frame, x0, 0.4, -0.55, x1, 1.58, -0.12, 0.045),           // front pillar
      tube(frame, x0, 0.4, 0.78, x1, 1.58, 0.62, 0.045),             // rear pillar
      tube(frame, x1, 1.58, -0.12, x1, 1.58, 0.62, 0.045),           // roof rail
      tube(frame, x1, 1.58, 0.62, sx * 0.4, 0.86, 1.3, 0.04),        // rear brace
      tube(frame, x0, 0.72, -0.4, x0, 0.72, 0.7, 0.035)              // door bar
    );
    // Suspension arms out to each wheel.
    for (const z of [-WHEELBASE / 2, WHEELBASE / 2]) {
      parts.push(tube(metal, sx * 0.45, 0.44, z - 0.14, sx * (TRACK / 2 - 0.12), WHEEL_R, z, 0.035, 6));
      parts.push(tube(metal, sx * 0.45, 0.44, z + 0.14, sx * (TRACK / 2 - 0.12), WHEEL_R, z, 0.035, 6));
    }
  }
  parts.push(
    tube(frame, -0.5, 1.58, -0.12, 0.5, 1.58, -0.12, 0.045),
    tube(frame, -0.5, 1.58, 0.62, 0.5, 1.58, 0.62, 0.045),
    tube(frame, -0.5, 1.58, -0.12, 0.5, 1.58, 0.62, 0.03)            // roof diagonal
  );
  return mergeParts(parts);
}

function wheelGeometry() {
  const side = Math.PI / 2;
  return mergeParts([
    { geo: new THREE.CylinderGeometry(WHEEL_R, WHEEL_R, 0.3, 22, 1), color: PALETTE.sentryDark, matrix: at(0, 0, 0, 0, 0, side) },
    { geo: new THREE.TorusGeometry(WHEEL_R - 0.05, 0.07, 8, 22), color: PALETTE.sentryDark, matrix: at(0.1, 0, 0, 0, side, 0) },
    { geo: new THREE.TorusGeometry(WHEEL_R - 0.05, 0.07, 8, 22), color: PALETTE.sentryDark, matrix: at(-0.1, 0, 0, 0, side, 0) },
    { geo: new THREE.CylinderGeometry(0.2, 0.2, 0.32, 10, 1), color: PALETTE.sentry, matrix: at(0, 0, 0, 0, 0, side) },
    box(PALETTE.rock, 0.34, 0.07, 0.34, 0, 0, 0),                    // spokes, so the spin can be seen
    box(PALETTE.rock, 0.34, 0.34, 0.07, 0, 0, 0)
  ]);
}

function buggyLightGeometry() {
  const lamp = (color, x, y, z, r) => ({ geo: new THREE.SphereGeometry(r, 10, 8), color, matrix: at(x, y, z) });
  return mergeParts([
    lamp(PALETTE.sun, -0.32, 0.74, -1.46, 0.1), lamp(PALETTE.sun, 0.32, 0.74, -1.46, 0.1),
    lamp(PALETTE.sun, -0.3, 1.62, -0.16, 0.07), lamp(PALETTE.sun, 0.3, 1.62, -0.16, 0.07),
    box(PALETTE.alert, 0.12, 0.08, 0.04, -0.4, 0.62, 1.44), box(PALETTE.alert, 0.12, 0.08, 0.04, 0.4, 0.62, 1.44)
  ]);
}

/** Smooth lofted hull, open on top, bow towards -Z, waterline at y = 0. */
function hullGeometry() {
  const N = 14, RING = 9, floor = 0.05;
  const pos = [], index = [];
  const rings = [];
  for (let i = 0; i <= N; i += 1) {
    const t = i / N;                                               // 0 at the stern, 1 at the bow
    const z = lerp(2.1, -2.5, t);
    const taper = t < 0.4 ? 1 : Math.pow(Math.cos(((t - 0.4) / 0.6) * Math.PI / 2), 0.7);
    const b = Math.max(0.03, 0.85 * taper);
    const sheer = 0.5 + 0.24 * t * t;
    const keel = -BOAT_KEEL + 0.4 * Math.pow(Math.max(0, (t - 0.6) / 0.4), 2);
    const inFloor = Math.max(floor, keel + 0.08);
    const ring = [
      [-b, sheer], [-b * 0.8, 0.0 + (keel + BOAT_KEEL) * 0.6], [0, keel], [b * 0.8, 0.0 + (keel + BOAT_KEEL) * 0.6], [b, sheer],
      [b * 0.9, sheer - 0.03], [b * 0.68, inFloor], [-b * 0.68, inFloor], [-b * 0.9, sheer - 0.03]
    ];
    rings.push(ring);
    for (const [x, y] of ring) pos.push(x, y, z);
  }
  for (let i = 0; i < N; i += 1) for (let j = 0; j < RING; j += 1) {
    const a = i * RING + j, b = i * RING + ((j + 1) % RING), c = a + RING, d = b + RING;
    index.push(a, c, b, b, c, d);
  }
  // The transom: its own vertices so the edge stays crisp. Outside faces +Z, inside faces -Z.
  const base = pos.length / 3, z0 = 2.1;
  for (const [x, y] of rings[0]) pos.push(x, y, z0);
  index.push(base, base + 1, base + 2, base, base + 2, base + 3, base, base + 3, base + 4);
  const inner = pos.length / 3;
  for (const [x, y] of rings[0]) pos.push(x, y, z0 - 0.02);
  index.push(inner + 8, inner + 6, inner + 7, inner + 8, inner + 5, inner + 6);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

function boatBodyGeometry() {
  const hull = PALETTE.player, trim = PALETTE.boat, wood = PALETTE.wood, dark = PALETTE.sentryDark;
  const parts = [
    { geo: hullGeometry(), color: hull },
    box(wood, 1.3, 0.07, 0.36, 0, 0.44, 1.12),                       // helm bench
    box(wood, 1.05, 0.07, 0.3, 0, 0.46, -0.7),                       // forward thwart
    box(wood, 1.12, 0.04, 2.6, 0, 0.07, 0.6),                        // sole boards
    box(dark, 0.5, 0.32, 0.3, 0, 0.5, 0.12),                         // console
    box(trim, 0.52, 0.05, 0.34, 0, 0.68, 0.12),
    tube(dark, 0, 0.62, 0.2, 0, 0.86, 0.36, 0.025),                  // wheel post
    { geo: new THREE.TorusGeometry(0.15, 0.025, 6, 14), color: dark, matrix: at(0, 0.88, 0.38, -0.9) },
    tube(dark, -0.3, 0.74, -2.0, 0.3, 0.74, -2.0, 0.03)              // bow rail
  ];
  // Rub rail along both gunwales, following the sheer.
  let prev = null;
  for (let i = 0; i <= 14; i += 1) {
    const t = i / 14, z = lerp(2.1, -2.5, t);
    const taper = t < 0.4 ? 1 : Math.pow(Math.cos(((t - 0.4) / 0.6) * Math.PI / 2), 0.7);
    const b = Math.max(0.03, 0.85 * taper) + 0.01, y = 0.5 + 0.24 * t * t;
    if (prev) for (const sx of [-1, 1]) parts.push(tube(trim, sx * prev.b, prev.y, prev.z, sx * b, y, z, 0.04, 6));
    prev = { b, y, z };
  }
  return mergeParts(parts);
}

/** Outboard motor, pivot at its clamp on the transom. */
function motorGeometry() {
  const dark = PALETTE.sentryDark, metal = PALETTE.rock, trim = PALETTE.boat;
  return mergeParts([
    { geo: new THREE.CapsuleGeometry(0.17, 0.26, 4, 10), color: dark, matrix: at(0, 0.36, 0.2, Math.PI / 2 - 0.25) },
    box(trim, 0.36, 0.05, 0.5, 0, 0.3, 0.2, -0.25),
    box(metal, 0.2, 0.2, 0.14, 0, 0.08, 0.03),                       // clamp
    tube(metal, 0, 0.2, 0.2, 0, -0.62, 0.26, 0.06),                  // leg
    box(metal, 0.3, 0.03, 0.34, 0, -0.42, 0.3),                      // anti-ventilation plate
    box(metal, 0.04, 0.24, 0.2, 0, -0.72, 0.28),                     // skeg
    { geo: new THREE.CylinderGeometry(0.07, 0.03, 0.2, 8), color: dark, matrix: at(0, -0.6, 0.4, Math.PI / 2) },
    box(dark, 0.3, 0.03, 0.06, 0, -0.6, 0.46, 0, 0, 0.5),
    box(dark, 0.03, 0.3, 0.06, 0, -0.6, 0.46, 0, 0, 0.5),
    tube(dark, 0, 0.42, 0.05, 0, 0.5, -0.55, 0.025)                  // tiller
  ]);
}

/** A flat V of foam behind the stern, fading to nothing at its tail (alpha in the colour attribute). */
function wakeGeometry() {
  const pos = [], nor = [], col = [];
  _c.set(PALETTE.foam);
  const quad = (pts, alphas) => {
    for (const k of [0, 1, 2, 0, 2, 3]) {
      pos.push(pts[k][0], 0.03, pts[k][1]); nor.push(0, 1, 0); col.push(_c.r, _c.g, _c.b, alphas[k]);
    }
  };
  // Winding is counter-clockwise seen from above, so the faces look up.
  quad([[-0.45, 2.0], [-0.55, 6.5], [0.55, 6.5], [0.45, 2.0]], [0.9, 0, 0, 0.9]);        // prop wash
  quad([[-0.85, 0.4], [-3.4, 9.5], [-2.2, 9.5], [-0.6, 1.6]], [0.75, 0, 0, 0.75]);       // port arm
  quad([[0.6, 1.6], [2.2, 9.5], [3.4, 9.5], [0.85, 0.4]], [0.75, 0, 0, 0.75]);           // starboard arm
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  return g;
}

// ------------------------------------------------------------------------------------- factory
// `rng` and `difficulty` are accepted for the common factory shape; placement reads only the world,
// so this module draws nothing from the shared random stream.
export function createVehicles({ scene, world, bus, enemies }) {
  const H = (x, z) => world.heightAt(x, z);
  const emit = (name, data) => { if (bus) bus.emit(name, data); };
  const geometries = [], materials = [];
  const keepG = (g) => { geometries.push(g); return g; };
  const keepM = (m) => { materials.push(m); return m; };
  let disposed = false, time = 0;

  const root = new THREE.Group();
  root.name = 'vehicles';
  scene.add(root);

  // ---------- where they start: decided by the world alone, so the same seed gives the same places
  function placeCar() {
    const sp = world.spawn || { x: 0, z: 0, yaw: 0 };
    const yaw = sp.yaw || 0, fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const sea = world.seaLevel;
    const ok = (x, z, dry) => {
      const h = H(x, z);
      if (!(h >= sea + dry) || Math.hypot(x, z) > CFG.ISLAND_RADIUS) return false;
      for (const [ox, oz] of [[1.6, 0], [-1.6, 0], [0, 1.6], [0, -1.6]]) {
        const hp = H(x + ox, z + oz);
        if (hp < sea + dry - 0.4 || Math.abs(hp - h) > 0.6) return false;
      }
      return clearOf(world.obstacles, x, z, CAR.RADIUS + 0.6);
    };
    // Inland from the spawn point, a few metres to one side of the way in.
    for (const dry of [2.4, 1.4, 0.9]) {
      for (let along = 4; along <= 70; along += 2) for (const side of [5.5, -5.5, 8, -8, 11, -11]) {
        const x = sp.x + fx * along + rx * side, z = sp.z + fz * along + rz * side;
        if (ok(x, z, dry)) return { x, z };
      }
    }
    for (let d = 6; d <= 90; d += 2) for (let k = 0; k < 16; k += 1) {
      const a = (k / 16) * Math.PI * 2, x = sp.x + Math.cos(a) * d, z = sp.z + Math.sin(a) * d;
      if (ok(x, z, 0.5)) return { x, z };
    }
    return { x: sp.x + fx * 6 + rx * 4, z: sp.z + fz * 6 + rz * 4 };
  }

  function placeBoat() {
    const ext = world.extraction || { x: 0, z: 0, r: CFG.EXTRACT.RADIUS };
    const extR = ext.r || CFG.EXTRACT.RADIUS, sea = world.seaLevel;
    // loot.js ties its own boat on the seaward side of the zone: keep clear of it.
    let ox = ext.x, oz = ext.z;
    const ol = Math.hypot(ox, oz);
    if (ol > 1e-3) { ox /= ol; oz /= ol; } else { ox = 0; oz = 1; }
    const lootX = ext.x + ox * (extR + LOOT_BOAT_GAP), lootZ = ext.z + oz * (extR + LOOT_BOAT_GAP);
    const deep = (x, z, need) => sea - H(x, z) >= need;
    for (let d = extR + 2.5; d <= extR + 60; d += 0.5) for (let k = 0; k < 16; k += 1) {
      const a = (k / 16) * Math.PI * 2, ux = Math.cos(a), uz = Math.sin(a);
      const x = ext.x + ux * d, z = ext.z + uz * d;
      if (Math.hypot(x, z) > CFG.WORLD_RADIUS - 16 || Math.hypot(x - lootX, z - lootZ) < 5.5) continue;
      // Moored stern-to: the transom towards the zone, the bow and a clear lane pointing away from it.
      let fits = deep(x, z, BOAT.MIN_DEPTH + 0.4) && clearOf(world.obstacles, x, z, BOAT.RADIUS + 0.2);
      for (const along of [-2.4, 0, 2.4]) for (const across of [-1.1, 1.1]) {
        if (!fits) break;
        fits = deep(x + ux * along - uz * across, z + uz * along + ux * across, BOAT.MIN_DEPTH + 0.1);
      }
      for (const ahead of [3, 6, 9, 12]) {
        if (!fits) break;
        fits = deep(x + ux * ahead, z + uz * ahead, BOAT.MIN_DEPTH + 0.4) && clearOf(world.obstacles, x + ux * ahead, z + uz * ahead, BOAT.RADIUS + 0.2);
      }
      if (fits) return { x, z, yaw: Math.atan2(-ux, -uz) };
    }
    return { x: ext.x + ox * (extR + 12), z: ext.z + oz * (extR + 12), yaw: Math.atan2(-ox, -oz) };
  }

  // ---------- build
  const bodyMat = keepM(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.25 }));
  const wheelMat = keepM(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.05 }));
  const lightMat = keepM(new THREE.MeshBasicMaterial({ vertexColors: true }));
  const hullMat = keepM(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.05 }));
  const wakeMat = keepM(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));

  function makeVehicle(id, kind, x, z, yaw) {
    const K = kind === 'car' ? CAR : BOAT;
    const group = new THREE.Group();
    group.name = `vehicle-${id}`;
    group.rotation.order = 'YXZ';
    root.add(group);
    const v = {
      id, kind,
      position: new THREE.Vector3(x, 0, z),
      yaw, speed: 0, occupied: false, stalled: false,
      pitch: 0, roll: 0, steer: 0, noise: 0,
      seat: new THREE.Vector3(),
      cameraDistance: K.CAMERA_DISTANCE,
      group,
      vy: 0, crashT: 0, spin: 0, wheels: null, motor: null, wake: null, lights: null, rammed: new Map()
    };
    return v;
  }

  const carAt = placeCar();
  const car = makeVehicle('buggy', 'car', carAt.x, carAt.z, Math.atan2(carAt.x, carAt.z));   // facing the island's centre
  {
    const body = new THREE.Mesh(keepG(buggyBodyGeometry()), bodyMat);
    body.castShadow = true;
    const lights = new THREE.Mesh(keepG(buggyLightGeometry()), lightMat);
    car.group.add(body, lights);
    car.lights = lights;
    const wheelGeo = keepG(wheelGeometry());
    car.wheels = [];
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const wheel = new THREE.Mesh(wheelGeo, wheelMat);
      wheel.castShadow = true;
      wheel.rotation.order = 'YXZ';
      wheel.position.set(sx * TRACK / 2, WHEEL_R, sz * WHEELBASE / 2);
      wheel.userData.front = sz < 0;
      car.group.add(wheel);
      car.wheels.push(wheel);
    }
    car.position.y = H(car.position.x, car.position.z);
  }

  const boatAt = placeBoat();
  const boat = makeVehicle('motorboat', 'boat', boatAt.x, boatAt.z, boatAt.yaw);
  {
    const body = new THREE.Mesh(keepG(boatBodyGeometry()), hullMat);
    body.castShadow = true;
    const motor = new THREE.Mesh(keepG(motorGeometry()), bodyMat);
    motor.position.set(0, 0.46, 2.12);
    const wake = new THREE.Mesh(keepG(wakeGeometry()), wakeMat);
    wake.visible = false;
    wake.renderOrder = 2;
    boat.group.add(body, motor, wake);
    boat.motor = motor; boat.wake = wake;
    boat.position.y = Math.max(world.seaLevel, H(boat.position.x, boat.position.z) + BOAT_KEEL);
  }

  const list = [car, boat];
  for (const v of list) syncVisual(v, 0);

  // ---------- shared
  function syncVisual(v, dt) {
    const g = v.group;
    g.position.copy(v.position);
    g.rotation.set(v.pitch, v.yaw, v.roll);
    const local = v.kind === 'car' ? CAR_SEAT : BOAT_SEAT;
    _e.set(v.pitch, v.yaw, v.roll);
    v.seat.copy(local).applyEuler(_e).add(v.position);
    if (v.kind === 'car') {
      v.spin -= (v.speed / WHEEL_R) * dt;
      if (Math.abs(v.spin) > 1e4) v.spin %= Math.PI * 2;
      for (const w of v.wheels) w.rotation.set(v.spin, w.userData.front ? -v.steer * MAX_STEER_ANGLE : 0, 0);
      v.lights.visible = v.occupied && !v.stalled;
    } else {
      v.motor.rotation.y = v.steer * 0.55;
      const k = clamp(Math.abs(v.speed) / BOAT.MAX_SPEED, 0, 1);
      v.wake.visible = k > 0.03 && v.speed > 0;
      // The wake lies on the water whatever the hull is doing.
      v.wake.rotation.set(-v.pitch, 0, -v.roll);
      v.wake.scale.set(0.5 + 0.3 * k, 1, 0.2 + 0.35 * k);
      wakeMat.opacity = k * 0.26; // a faint trail: at full strength it read as a solid white wedge
    }
  }

  function crash(v, speedBefore) {
    if (v.crashT > 0) return;
    v.crashT = CRASH_COOLDOWN;
    emit('vehicle-crash', { kind: v.kind, speed: speedBefore, x: v.position.x, z: v.position.z });
  }

  const inRim = (x, z, r) => Math.hypot(x, z) <= CFG.WORLD_RADIUS - r;

  /** Drive `want` metres along the heading in short steps. Returns the speed left afterwards. */
  function advance(v, s, want, tryStep) {
    if (!(Math.abs(want) > 1e-7)) return s;
    const n = clamp(Math.ceil(Math.abs(want) / STEP), 1, 8);
    const fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw);
    for (let i = 0; i < n; i += 1) {
      const px = v.position.x, pz = v.position.z;
      const made = tryStep(v, (fx * want) / n, (fz * want) / n);
      if (made >= 0.98) continue;
      const before = Math.abs(s);
      if (made < 0.15) s = 0;                                          // square on: stopped dead
      else {
        // A glancing hit: keep most of the speed and turn along whatever was hit.
        const dx = v.position.x - px, dz = v.position.z - pz, dir = s >= 0 ? 1 : -1;
        if (Math.hypot(dx, dz) > 1e-5) v.yaw += clamp(angleDelta(v.yaw, Math.atan2(-dx * dir, -dz * dir)), -GLANCE_TURN, GLANCE_TURN);
        s *= 0.5 + 0.5 * made;
      }
      if (before - Math.abs(s) > CRASH_LOSS) crash(v, before);
      break;
    }
    return s;
  }

  // ---------- the buggy
  /** One collision step. Returns the share of it that was made, 0..1. */
  function tryCar(v, sx, sz) {
    const x = v.position.x, z = v.position.z, step = Math.hypot(sx, sz);
    if (step < 1e-9) return 1;
    let nx = x + sx, nz = z + sz;
    if (!inRim(nx, nz, CAR.RADIUS)) return 0;
    const onGround = v.position.y <= H(x, z) + 0.05;
    const check = (px, pz) => {
      const hn = H(px, pz);
      if (!onGround) return hn <= v.position.y + LEDGE;                 // in the air: only a wall stops it
      if (hn - v.position.y > step * CAR.MAX_SLOPE + LEDGE) return false;
      const ux = sx / step, uz = sz / step;
      return (H(px + ux * GRADE_PROBE, pz + uz * GRADE_PROBE) - hn) / GRADE_PROBE <= CAR.MAX_SLOPE;
    };
    if (!check(nx, nz)) return 0;
    const obstacles = world.obstacles;
    if (obstacles && obstacles.length) {
      const wx = nx, wz = nz;
      let r = resolveCircles(nx, nz, CAR.RADIUS, obstacles);
      r = resolveCircles(r.x, r.z, CAR.RADIUS, obstacles);
      nx = r.x; nz = r.z;
      if (nx !== wx || nz !== wz) {
        if (!clearOf(obstacles, nx, nz, CAR.RADIUS - 1e-4) || !inRim(nx, nz, CAR.RADIUS) || !check(nx, nz)) return 0;
      }
    }
    if (!Number.isFinite(nx) || !Number.isFinite(nz)) return 0;
    v.position.x = nx; v.position.z = nz;
    return clamp(((nx - x) * sx + (nz - z) * sz) / (step * step), 0, 1);
  }

  function ram(v, fx, fz) {
    if (!enemies || Math.abs(v.speed) < CAR.RAM_SPEED) return;
    const targets = typeof enemies.targets === 'function' ? enemies.targets() : enemies.list;
    if (!targets) return;
    const dir = v.speed >= 0 ? 1 : -1;
    for (const t of targets) {
      if (!t || !t.position || t.state === 'shorted' || t.state === 'destroyed') continue;
      const dx = t.position.x - v.position.x, dz = t.position.z - v.position.z;
      const reach = CAR.RADIUS + (Number.isFinite(t.radius) ? t.radius : RAM_REACH);
      if (dx * dx + dz * dz > reach * reach) continue;
      const dy = t.position.y - v.position.y;
      if (dy < -1 || dy > 3.4) continue;
      if ((dx * fx + dz * fz) * dir < 0) continue;                      // already behind the bumper
      if ((v.rammed.get(t.id) || 0) > time) continue;
      v.rammed.set(t.id, time + RAM_COOLDOWN);
      const speed = Math.abs(v.speed);
      const result = enemies.hit(t.id, CAR.RAM_DAMAGE, { weak: false, fromX: v.position.x, fromZ: v.position.z });
      emit('vehicle-ram', { speed, x: t.position.x, z: t.position.z, killed: !!(result && result.killed) });
      v.speed *= RAM_KEEP;
      return;
    }
  }

  function stepCar(v, dt, throttle, steerIn, brake) {
    const sea = world.seaLevel;
    const p = v.position;
    const depth = Math.max(0, sea - H(p.x, p.z));
    if (!v.stalled && depth > CAR.STALL_DEPTH) {
      v.stalled = true;
      emit('vehicle-stall', { kind: v.kind, x: p.x, z: p.z });
    }
    const live = v.occupied && !v.stalled;
    if (!live) throttle = 0;
    if (!v.occupied) { steerIn = 0; brake = true; }

    let fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw);
    const grade = (H(p.x + fx * GRADE_PROBE, p.z + fz * GRADE_PROBE) - H(p.x - fx * GRADE_PROBE, p.z - fz * GRADE_PROBE)) / (GRADE_PROBE * 2);
    const heading = Math.abs(throttle) > 0.05 ? Math.sign(throttle) : (v.speed >= 0 ? 1 : -1);
    const wet = clamp(depth / CAR.STALL_DEPTH, 0, 1);
    const mul = (1 - SLOPE_SLOW * clamp((grade * heading) / CAR.MAX_SLOPE, 0, 1)) * (1 - WET_SLOW * wet);
    const over = CAR.BRAKE * (0.5 + 1.5 * wet);                       // water drags a fast car down hard
    const top = CAR.MAX_SPEED * mul, back = CAR.REVERSE_SPEED * mul;

    let s = v.speed;
    if (brake) s = toward(s, 0, CAR.BRAKE * 0.7 * dt);
    else if (throttle > 0.05) {
      if (s < 0) s = toward(s, 0, CAR.BRAKE * dt);
      else s = s > top ? toward(s, top, over * dt) : Math.min(top, s + CAR.ACCEL * throttle * dt);
    } else if (throttle < -0.05) {
      if (s > 0) s = toward(s, 0, CAR.BRAKE * dt);
      else s = s < -back ? toward(s, -back, over * dt) : Math.max(-back, s + CAR.ACCEL * throttle * dt);
    } else s = toward(s, 0, (v.stalled ? CAR.BRAKE * 2 : CAR.DRAG + CAR.BRAKE * wet) * dt);   // a drowned engine stops it quickly
    if (live && !brake) {
      const pull = -SLOPE_PULL * grade;
      if (Math.abs(throttle) > 0.05 || Math.abs(pull) > CAR.DRAG || Math.abs(s) > 0.2) s += pull * dt;
    }

    v.steer = lerp(v.steer, clamp(steerIn, -1, 1), damp(9, dt));
    if (Math.abs(v.steer) < 1e-4) v.steer = 0;
    const sp = Math.abs(s);
    const grip = clamp(sp / 3.5, 0, 1) * lerp(1, 0.6, clamp((sp - 8) / Math.max(1, CAR.MAX_SPEED - 8), 0, 1));
    v.yaw -= v.steer * CAR.TURN_RATE * grip * (s >= 0 ? 1 : -1) * (brake ? 1.25 : 1) * dt;
    if (Math.abs(v.yaw) > 1e4) v.yaw %= Math.PI * 2;
    fx = -Math.sin(v.yaw); fz = -Math.cos(v.yaw);

    v.speed = advance(v, s, s * dt, tryCar);
    s = v.speed;
    fx = -Math.sin(v.yaw); fz = -Math.cos(v.yaw);
    ram(v, fx, fz);

    // Height: on the ground, or falling to it.
    const gh = H(p.x, p.z);
    if (p.y > gh + 0.02) {
      v.vy -= CAR_GRAVITY * dt;
      p.y += v.vy * dt;
      if (p.y <= gh) { p.y = gh; v.vy = 0; }
    } else { p.y = gh; v.vy = 0; }
    if (!Number.isFinite(p.y)) { p.y = gh; v.vy = 0; }

    // Tilt with the ground under the wheels.
    const rx = Math.cos(v.yaw), rz = -Math.sin(v.yaw), hw = WHEELBASE / 2, ht = TRACK / 2;
    const pitch = Math.atan2(H(p.x + fx * hw, p.z + fz * hw) - H(p.x - fx * hw, p.z - fz * hw), WHEELBASE);
    const roll = Math.atan2(H(p.x + rx * ht, p.z + rz * ht) - H(p.x - rx * ht, p.z - rz * ht), TRACK);
    const k = damp(10, dt);
    v.pitch = lerp(v.pitch, clamp(pitch, -0.7, 0.7), k);
    v.roll = lerp(v.roll, clamp(roll, -0.6, 0.6), k);
    v.noise = live ? clamp(CAR.NOISE * (0.3 + 0.7 * clamp(Math.abs(s) / CAR.MAX_SPEED, 0, 1)), 0, 1) : 0;
  }

  // ---------- the motorboat
  function tryBoat(v, sx, sz) {
    const x = v.position.x, z = v.position.z, step = Math.hypot(sx, sz);
    if (step < 1e-9) return 1;
    const sea = world.seaLevel, ux = sx / step, uz = sz / step;
    const floats = (px, pz) => sea - H(px, pz) >= BOAT.MIN_DEPTH && sea - H(px + ux * BOAT_PROBE, pz + uz * BOAT_PROBE) >= BOAT.MIN_DEPTH;
    let nx = x + sx, nz = z + sz;
    if (!inRim(nx, nz, BOAT.RADIUS) || !floats(nx, nz)) return 0;
    const obstacles = world.obstacles;
    if (obstacles && obstacles.length) {
      const wx = nx, wz = nz;
      let r = resolveCircles(nx, nz, BOAT.RADIUS, obstacles);
      r = resolveCircles(r.x, r.z, BOAT.RADIUS, obstacles);
      nx = r.x; nz = r.z;
      if (nx !== wx || nz !== wz) {
        if (!clearOf(obstacles, nx, nz, BOAT.RADIUS - 1e-4) || !inRim(nx, nz, BOAT.RADIUS) || !floats(nx, nz)) return 0;
      }
    }
    if (!Number.isFinite(nx) || !Number.isFinite(nz)) return 0;
    v.position.x = nx; v.position.z = nz;
    return clamp(((nx - x) * sx + (nz - z) * sz) / (step * step), 0, 1);
  }

  function stepBoat(v, dt, throttle, steerIn, brake) {
    const sea = world.seaLevel, p = v.position;
    const afloat = sea - H(p.x, p.z) >= BOAT.MIN_DEPTH;
    const live = v.occupied && afloat;
    if (!live) throttle = 0;
    if (!v.occupied) steerIn = 0;

    let s = v.speed;
    if (!afloat) s = 0;                                               // aground: it does not move at all
    else if (brake) s = toward(s, 0, (BOAT.ACCEL * 1.5 + BOAT.DRAG) * dt);
    else if (throttle > 0.05) s = s < 0 ? toward(s, 0, (BOAT.ACCEL * 1.5 + BOAT.DRAG) * dt) : Math.min(BOAT.MAX_SPEED, s + BOAT.ACCEL * throttle * dt);
    else if (throttle < -0.05) s = s > 0 ? toward(s, 0, (BOAT.ACCEL * 1.5 + BOAT.DRAG) * dt) : Math.max(-BOAT.REVERSE_SPEED, s + BOAT.ACCEL * throttle * dt);
    else s = toward(s, 0, BOAT.DRAG * dt);

    v.steer = lerp(v.steer, clamp(steerIn, -1, 1), damp(6, dt));
    if (Math.abs(v.steer) < 1e-4) v.steer = 0;
    if (afloat) {
      // A boat steers with its thrust: some turn at a crawl under power, full turn once planing.
      let rate = BOAT.TURN_RATE * clamp(Math.abs(s) / 4, 0, 1);
      if (Math.abs(throttle) > 0.05) rate = Math.max(rate, BOAT.TURN_RATE * 0.35);
      const dir = s < -0.05 || (Math.abs(s) <= 0.05 && throttle < 0) ? -1 : 1;
      v.yaw -= v.steer * rate * dir * dt;
      if (Math.abs(v.yaw) > 1e4) v.yaw %= Math.PI * 2;
    }
    s = advance(v, s, s * dt, tryBoat);
    v.speed = s;

    const gh = H(p.x, p.z), k = clamp(Math.abs(s) / BOAT.MAX_SPEED, 0, 1);
    const still = sea - gh >= BOAT.MIN_DEPTH;
    const bob = still ? Math.sin(time * 1.7 + 0.6) * 0.05 : 0;
    p.y = Math.max(sea + bob, gh + BOAT_KEEL);
    const sway = still ? 1 : 0;
    const e = damp(5, dt);
    v.pitch = lerp(v.pitch, sway * Math.sin(time * 0.9 + 1.1) * 0.025 + 0.07 * (s > 0 ? k : 0), e);
    v.roll = lerp(v.roll, sway * Math.sin(time * 1.15) * 0.04 - v.steer * k * 0.22, e);
    v.noise = live ? clamp(BOAT.NOISE * (0.3 + 0.7 * k), 0, 1) : 0;
  }

  // ---------- getting in and out
  function canEnter(v, player) {
    if (v.occupied || v.stalled) return false;
    if (v.kind === 'car' && player.swimming) return false;
    const R = v.kind === 'car' ? CAR.ENTER_RADIUS : BOAT.ENTER_RADIUS;
    const dx = player.position.x - v.position.x, dz = player.position.z - v.position.z;
    return dx * dx + dz * dz <= R * R;
  }

  /** The nearest clear spot beside a vehicle: dry or shallow if there is one, else anything clear. */
  function exitSpot(v) {
    const sea = world.seaLevel, rings = v.kind === 'car' ? EXIT_RINGS_CAR : EXIT_RINGS_BOAT;
    const maxRise = v.kind === 'car' ? 1.2 : 1.6;
    let wet = null, wetDepth = Infinity;
    for (const d of rings) {
      // Driver's side first (left), then alternating round to the far side.
      for (let k = 0; k < 12; k += 1) {
        const off = Math.ceil(k / 2) * (Math.PI / 6) * (k % 2 ? 1 : -1);
        const a = v.yaw + Math.PI / 2 + off;
        const x = v.position.x - Math.sin(a) * d, z = v.position.z - Math.cos(a) * d;
        if (!inRim(x, z, 0) || !clearOf(world.obstacles, x, z, PLAYER_R + 0.05)) continue;
        const h = H(x, z);
        if (h - v.position.y > maxRise) continue;                       // not up a cliff
        if (sea - h < CFG.SWIM_DEPTH) return { x, z };
        if (sea - h < wetDepth - 0.05) { wet = { x, z }; wetDepth = sea - h; }   // else the shallowest there is
      }
    }
    return wet || { x: v.position.x, z: v.position.z };
  }

  let driving = null, prompt = null;
  const promptOut = { text: '', progress: 0 };
  const setPrompt = (text) => { promptOut.text = text; promptOut.progress = 0; prompt = promptOut; };

  function enter(v, player) {
    v.occupied = true;
    driving = v;
    if (typeof player.mount === 'function') player.mount(v);
    emit('vehicle-enter', { kind: v.kind });
  }

  function leave(player) {
    const v = driving;
    const spot = exitSpot(v);
    v.occupied = false;
    driving = null;
    if (player && typeof player.dismount === 'function') player.dismount(spot.x, spot.z);
    emit('vehicle-exit', { kind: v.kind });
  }

  function update(dtRaw, player, input) {
    if (disposed) return;
    const dt = clamp(Number.isFinite(dtRaw) ? dtRaw : 0, 0, MAX_DT);
    if (dt <= 0) return;
    time += dt;
    prompt = null;

    const alive = !!player && (player.alive !== undefined ? !!player.alive : player.hp > 0);
    const pressed = !!(input && input.enterPressed);
    // Something else took the player out of the seat (a new run, a teleport): let go of the vehicle.
    if (driving && player && player.driving !== undefined && player.driving !== driving) { driving.occupied = false; driving = null; }

    if (driving) {
      if (alive) {
        if (pressed) leave(player);
        else setPrompt(PROMPTS.exit);
      }
    } else if (alive && player.position && !player.driving) {
      let best = null, bestD = Infinity;
      for (const v of list) {
        if (!canEnter(v, player)) continue;
        const dx = player.position.x - v.position.x, dz = player.position.z - v.position.z, d = dx * dx + dz * dz;
        if (d < bestD) { best = v; bestD = d; }
      }
      if (best) {
        if (pressed) { enter(best, player); setPrompt(PROMPTS.exit); }
        else setPrompt(PROMPTS[best.kind]);
      }
    }

    for (const v of list) {
      if (v.crashT > 0) v.crashT -= dt;
      let throttle = 0, steer = 0, brake = false;
      if (v === driving && alive && input) {
        const move = input.move;
        if (move) {
          throttle = Number.isFinite(move.z) ? clamp(move.z, -1, 1) : 0;
          steer = Number.isFinite(move.x) ? clamp(move.x, -1, 1) : 0;
        }
        brake = !!(input.jump || input.jumpPressed);
      }
      if (v.kind === 'car') stepCar(v, dt, throttle, steer, brake);
      else stepBoat(v, dt, throttle, steer, brake);
      syncVisual(v, dt);
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    scene.remove(root);
    root.clear();
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    geometries.length = 0; materials.length = 0;
    for (const v of list) { v.occupied = false; v.rammed.clear(); }
    driving = null; prompt = null;
  }

  return {
    list,
    get driving() { return driving; },
    get prompt() { return prompt; },
    update, dispose
  };
}
