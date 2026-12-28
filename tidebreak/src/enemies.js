// Sentry drones: patrol, senses, detection meter, chase, zap, search, stun and shorting out.
// Version 3: stats from the difficulty, a heavy variant, being shot and destroyed, a dodgeable
// ranged bolt, and replacements that only ever arrive where the player cannot see them.
// Headless-safe: no window or document anywhere in this file.
import * as THREE from 'three';
import { CFG, PALETTE, RESPAWN, difficultyById } from './config.js';
import { clamp, lerp, damp, angleDelta, resolveCircles } from './util.js';

const S = CFG.SENTRY;

// Tuning that is local to the sentries (everything shared lives in CFG.SENTRY and DIFFICULTIES).
const HOVER = 1.6;              // metres above the ground
const BODY_R = 0.7;             // collision radius against obstacles
const SEPARATION = 2.6;         // sentries closer than this push apart
const SEPARATION_SPEED = 3;     // m/s at full overlap
const WADE_DEPTH = 0.45;        // sentries refuse to move into water deeper than this
const CHASE_INTO_WATER = false; // true lets a chasing sentry follow the player into the sea
const SUSPICIOUS_AT = 0.35;     // meter level that turns a patrol into an investigation
const FILL_NEAR = 1.9;          // meter fill multiplier at point-blank
const FILL_FAR = 0.6;           // and at the very edge of range
const HEAR_FILL = 0.8;          // hearing fills a little slower than sight
const DRAIN = 0.45;             // meter lost per second with no stimulus
const SWIM_RANGE_FACTOR = 0.6;  // only a head above water: harder to see
const ALERT_RANGE = 1.15;       // an alerted sentry (chase, search) sees a little further
const ALERT_ANGLE = 1.6;        // and wider; the drawn cone widens to match
const ZAP_WINDUP = 0.35;
const ZAP_DODGE = 1.2;          // the zap lands if the target is within ZAP_RANGE * this at discharge
const HOLD_RANGE = 0.75;        // chase stops closing at ZAP_RANGE * this
const GRACE = 0.4;              // seconds a chaser keeps tracking after losing contact
const SEARCH_SECONDS = 5;       // looking around at the last known position
const SEARCH_TRAVEL_MAX = 6;    // give up travelling there after this long
const SUS_STOP = 5;             // an investigating sentry stops this far from the stimulus
const SUS_LEASH = 7;            // and never drifts further than this from where it started
const ARRIVE = 0.6;
const SWEEP = 0.9;              // radians each side while pausing at a waypoint
const ACCEL = 7;
const BOLT_SEGS = 5;
const BOLT_TIME = 0.12;
const SPARKS = 160;
const CONE_SEG = 10;
const CONE_RINGS = 6;
const CONE_VERTS = (CONE_SEG + 1) * (CONE_RINGS + 1);

// Version 3 tuning.
const HEAVY_SCALE = 1.45;       // heavies are this much larger
const HEAVY_HP = 2, HEAVY_DAMAGE = 1.5, HEAVY_SPEED = 0.8;
const TARGET_R = 0.75;          // body hit sphere (times HEAVY_SCALE for a heavy)
const EYE_R = 0.24;             // weak-point sphere at the front
const EYE_FORWARD = 0.6;        // how far in front of the centre the eye sphere sits
const STAGGER = 0.22;           // seconds a hit stops a sentry in its tracks
const FLASH = 0.12;             // seconds the shell flashes white when hit
const BAR_SECONDS = 3.5;        // the health bar stays this long after the last hit
const HEARD_SECONDS = 6;        // a sentry that heard a shot investigates at least this long
const HEARD_LEASH = 28;         // and travels up to this far toward it
const HEARD_SPEED = 1.5;        // at this multiple of patrol speed
const HUSK_SECONDS = 12;        // a destroyed husk lies around this long
const HUSK_FADE = 1.5;          // then shrinks away over this long
const BLAST = 0.3;              // seconds of the destruction flash
const RANGED_MIN = 4.5;         // closer than this a sentry closes in to zap instead
const RANGED_RANGE = 30;        // a sentry opens fire inside this distance
const RANGED_FACING = 0.4;      // radians: it must be looking at the player to start charging
const BOLT_CHARGE = 1.0;        // the charge-up tell before a bolt leaves
const BOLT_COOLDOWN = 3.5;      // per sentry
const BOLT_STAGGER = 0.4;       // minimum gap between any two sentries starting a charge
const BOLT_SPEED = 16;          // m/s, slow enough to strafe out of the way
const BOLT_REACH = 34;          // metres before a bolt fizzles out
const BOLT_HIT_R = 0.3;         // added to the player's radius
const BOLT_DAMAGE = 0.5;        // of the firing sentry's zap damage
const MAX_BOLTS = 4;            // bolts in the air at once, all sentries together
const RESPAWN_RETRY = 1;        // seconds between attempts when no spawn point is valid
const RESPAWN_STEP = 8;         // spawn candidates every this many metres along the routes
const RESPAWN_DRY = 0.2;        // water deeper than this over a point rules it out
const RESPAWN_EYE = 1.6;        // the player's eye height for the occlusion test
const RESPAWN_CAM_BACK = 6;     // the view cone is also tested from this far behind the player
const RESPAWN_LOS_BUDGET = 16;  // in-view candidates given an occlusion test per attempt
const DROP_SECONDS = 0.8;       // the arrival effect
const DROP_HEIGHT = 3;          // a replacement settles down from this far above its hover height
const SPARE_SLOTS = 8;          // instance slots beyond the starting count on respawning difficulties

const yawTo = (dx, dz) => Math.atan2(-dx, -dz);
const isDead = (s) => s.state === 'shorted' || s.state === 'destroyed';

function mergeGeometries(list) {
  const parts = list.map((g) => {
    if (!g.index) return g;
    const flat = g.toNonIndexed();
    g.dispose();
    return flat;
  });
  let total = 0;
  for (const g of parts) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3);
  let at = 0;
  for (const g of parts) {
    pos.set(g.attributes.position.array, at);
    at += g.attributes.position.count * 3;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.computeVertexNormals();
  return out;
}

function nearestOnRoute(route, x, z) {
  let best = { x: route[0].x, z: route[0].z, next: 0 };
  let bestD = Infinity;
  for (let i = 0; i < route.length; i += 1) {
    const a = route[i], next = (i + 1) % route.length, b = route[next];
    const ex = b.x - a.x, ez = b.z - a.z, l2 = ex * ex + ez * ez;
    const t = l2 > 1e-6 ? clamp(((x - a.x) * ex + (z - a.z) * ez) / l2, 0, 1) : 0;
    const px = a.x + ex * t, pz = a.z + ez * t;
    const d = (px - x) * (px - x) + (pz - z) * (pz - z);
    if (d < bestD) { bestD = d; best = { x: px, z: pz, next }; }
  }
  return best;
}

/** The point a fraction (0..1) of the way round a closed route, and the waypoint after it. */
function pointAlong(route, frac) {
  const n = route.length;
  if (n < 2 || !(frac > 0)) return { x: route[0].x, z: route[0].z, next: n > 1 ? 1 : 0 };
  let total = 0;
  for (let i = 0; i < n; i += 1) { const a = route[i], b = route[(i + 1) % n]; total += Math.hypot(b.x - a.x, b.z - a.z); }
  let want = (frac % 1) * total;
  for (let i = 0; i < n; i += 1) {
    const a = route[i], next = (i + 1) % n, b = route[next];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (want <= len && len > 1e-6) { const t = want / len; return { x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t), next }; }
    want -= len;
  }
  return { x: route[0].x, z: route[0].z, next: 1 };
}

export function createEnemies({ scene, world, rng, bus, difficulty }) {
  const D = difficulty || difficultyById();
  const DETECT = S.DETECT_SECONDS * (D.detectFactor > 0 ? D.detectFactor : 1);
  const SPEED = D.sentrySpeed > 0 ? D.sentrySpeed : 1;
  const startCount = Math.max(0, Math.floor(Number.isFinite(D.sentries) ? D.sentries : S.COUNT));
  const heavyCount = clamp(Math.floor(D.heavies || 0), 0, startCount);
  const minAlive = Math.max(0, Math.floor(D.minAlive || 0));
  const respawns = minAlive > 0 && D.respawnSeconds > 0;
  const CAP = Math.max(1, startCount + (respawns ? SPARE_SLOTS : 0));

  const group = new THREE.Group();
  group.name = 'sentries';
  scene.add(group);

  const colors = {
    body: new THREE.Color(PALETTE.sentry),
    heavy: new THREE.Color(PALETTE.sentry).lerp(new THREE.Color(PALETTE.sentryDark), 0.4),
    husk: new THREE.Color(PALETTE.sentryDark).multiplyScalar(0.55),
    dark: new THREE.Color(PALETTE.sentryDark),
    patrol: new THREE.Color(PALETTE.sentryEye),
    suspicious: new THREE.Color(PALETTE.suspicious),
    alert: new THREE.Color(PALETTE.alert),
    hot: new THREE.Color(PALETTE.foam),
    spark: new THREE.Color(PALETTE.sun),
    healthy: new THREE.Color(PALETTE.beacon)
  };

  // ---- shared geometry and materials (one draw call per part for all sentries) ----
  const bodyGeo = mergeGeometries([
    new THREE.IcosahedronGeometry(0.58, 0).scale(1, 0.62, 1),
    new THREE.CylinderGeometry(0.2, 0.3, 0.24, 6).translate(0, 0.4, 0)
  ]);
  const darkGeo = mergeGeometries([
    new THREE.TorusGeometry(0.8, 0.09, 4, 8).rotateX(Math.PI / 2),
    new THREE.ConeGeometry(0.26, 0.46, 5).rotateX(Math.PI).translate(0, -0.5, 0),
    new THREE.CylinderGeometry(0.03, 0.03, 0.6, 4).translate(0.2, 0.72, 0.15),
    new THREE.CylinderGeometry(0.27, 0.27, 0.16, 6).rotateX(Math.PI / 2).translate(0, 0, -0.44)
  ]);
  // Heavy armour: a dark carapace, side pods, a brow plate and two rear fins.
  const armourGeo = mergeGeometries([
    new THREE.IcosahedronGeometry(0.66, 0).scale(1.08, 0.46, 1.08).translate(0, 0.17, 0.04),
    new THREE.BoxGeometry(0.24, 0.36, 0.78).translate(0.9, -0.02, 0.02),
    new THREE.BoxGeometry(0.24, 0.36, 0.78).translate(-0.9, -0.02, 0.02),
    new THREE.BoxGeometry(0.74, 0.14, 0.22).translate(0, 0.2, -0.52),
    new THREE.ConeGeometry(0.14, 0.56, 4).translate(0.32, 0.56, 0.36),
    new THREE.ConeGeometry(0.14, 0.56, 4).translate(-0.32, 0.56, 0.36),
    new THREE.BoxGeometry(0.5, 0.2, 0.2).translate(0, -0.3, 0.5)
  ]);
  const eyeGeo = new THREE.IcosahedronGeometry(0.19, 0);
  const gaugeGeo = new THREE.CylinderGeometry(1, 1, 1, 6).translate(0, 0.5, 0);
  const capGeo = new THREE.OctahedronGeometry(0.3, 0);
  const boltGeo = new THREE.BoxGeometry(1, 1, 1);
  const sparkGeo = new THREE.TetrahedronGeometry(0.12, 0);
  const barGeo = new THREE.BoxGeometry(1, 1, 1).translate(0.5, 0, 0);
  const glowGeo = new THREE.IcosahedronGeometry(1, 1);

  const white = 0xffffff; // multiplied by per-instance PALETTE colours
  const bodyMat = new THREE.MeshStandardMaterial({ color: white, flatShading: true, roughness: 0.55, metalness: 0.25 });
  const darkMat = new THREE.MeshStandardMaterial({ color: PALETTE.sentryDark, flatShading: true, roughness: 0.8, metalness: 0.2 });
  const eyeMat = new THREE.MeshBasicMaterial({ color: white });
  const gaugeBgMat = new THREE.MeshBasicMaterial({ color: PALETTE.sentryDark, transparent: true, opacity: 0.55, depthWrite: false });
  const gaugeMat = new THREE.MeshBasicMaterial({ color: white });
  const boltMat = new THREE.MeshBasicMaterial({ color: PALETTE.foam });
  const sparkMat = new THREE.MeshBasicMaterial({ color: white });
  const barMat = new THREE.MeshBasicMaterial({ color: white });
  const glowMat = new THREE.MeshBasicMaterial({
    color: white, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending
  });
  const coneMat = new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, opacity: 0.34, depthWrite: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
  });

  const instanced = (geo, mat, n, shadow) => {
    const mesh = new THREE.InstancedMesh(geo, mat, n);
    mesh.frustumCulled = false;
    mesh.castShadow = shadow;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    group.add(mesh);
    return mesh;
  };
  const bodyMesh = instanced(bodyGeo, bodyMat, CAP, true);
  const darkMesh = instanced(darkGeo, darkMat, CAP, true);
  const armourMesh = instanced(armourGeo, darkMat, CAP, true);
  const eyeMesh = instanced(eyeGeo, eyeMat, CAP, false);
  const gaugeBgMesh = instanced(gaugeGeo, gaugeBgMat, CAP, false);
  const gaugeMesh = instanced(gaugeGeo, gaugeMat, CAP, false);
  const capMesh = instanced(capGeo, gaugeMat, CAP, false);
  const boltMesh = instanced(boltGeo, boltMat, CAP * BOLT_SEGS, false);
  const sparkMesh = instanced(sparkGeo, sparkMat, SPARKS, false);
  const barMesh = instanced(barGeo, barMat, CAP * 2, false);        // background, then fill
  const glowMesh = instanced(glowGeo, glowMat, CAP + MAX_BOLTS, false); // one per sentry, then bolts
  glowMesh.renderOrder = 3;
  const meshes = [bodyMesh, darkMesh, armourMesh, eyeMesh, gaugeBgMesh, gaugeMesh, capMesh, boltMesh, sparkMesh, barMesh, glowMesh];

  // All vision cones live in one mesh that is re-draped over the terrain every frame.
  const coneGeo = new THREE.BufferGeometry();
  const conePos = new Float32Array(CAP * CONE_VERTS * 3);
  const coneCol = new Float32Array(CAP * CONE_VERTS * 4);
  const coneIdx = [];
  for (let i = 0; i < CAP; i += 1) {
    const base = i * CONE_VERTS;
    for (let j = 0; j < CONE_RINGS; j += 1) {
      for (let k = 0; k < CONE_SEG; k += 1) {
        const a = base + j * (CONE_SEG + 1) + k, b = a + 1, c = a + CONE_SEG + 1, d = c + 1;
        coneIdx.push(a, c, b, b, c, d);
      }
    }
  }
  coneGeo.setAttribute('position', new THREE.BufferAttribute(conePos, 3).setUsage(THREE.DynamicDrawUsage));
  coneGeo.setAttribute('color', new THREE.BufferAttribute(coneCol, 4).setUsage(THREE.DynamicDrawUsage));
  coneGeo.setIndex(coneIdx);
  const coneMesh = new THREE.Mesh(coneGeo, coneMat);
  coneMesh.name = 'sentry-cones';
  coneMesh.frustumCulled = false;
  coneMesh.renderOrder = 2;
  group.add(coneMesh);

  // ---- sentries ----
  const fallback = [{ x: 6, z: 0 }, { x: 0, z: 6 }, { x: -6, z: 0 }, { x: 0, z: -6 }];
  const routes = (world.patrolRoutes || []).filter((r) => r && r.length > 0);
  if (routes.length === 0) routes.push(fallback);

  let nextId = 1;
  const makeSentry = (index, x, z, route, wp, heavy, yaw) => {
    const scale = heavy ? HEAVY_SCALE : 1;
    const maxHp = Math.max(1, (D.sentryHp > 0 ? D.sentryHp : 100) * (heavy ? HEAVY_HP : 1));
    const id = nextId;
    nextId += 1;
    return {
      id, heavy, hp: maxHp, maxHp,
      damage: (Number.isFinite(D.sentryDamage) ? D.sentryDamage : S.ZAP_DAMAGE) * (heavy ? HEAVY_DAMAGE : 1),
      patrolSpeed: S.PATROL_SPEED * SPEED * (heavy ? HEAVY_SPEED : 1),
      chaseSpeed: S.CHASE_SPEED * SPEED * (heavy ? HEAVY_SPEED : 1),
      scale, hover: HOVER + (heavy ? 0.2 : 0), radius: TARGET_R * scale, eyeRadius: EYE_R * scale,
      position: new THREE.Vector3(x, world.heightAt(x, z) + HOVER + (heavy ? 0.2 : 0), z),
      state: 'patrol',
      yaw,
      detection: 0,
      charging: false,
      route, wp, ret: null,
      vx: 0, vz: 0, vy: 0,
      pauseT: 0, pauseLen: 1, sweepT: 0, baseYaw: 0,
      legT: 0, legMax: 30,
      lastX: x, lastZ: z, originX: x, originZ: z,
      lostT: 0, searchT: 0, lookT: 0, arrived: false,
      stunT: 0, zapCd: 0, windT: 0, aimX: 0, aimY: 0, aimZ: 0,
      side: index % 2 === 0 ? 1 : -1,
      // version 3 state
      investT: 0, leash: SUS_LEASH, susSpeed: 0.75,
      staggerT: 0, flashT: 0, barT: 0, barFrac: 1,
      wake: false, wakeX: 0, wakeZ: 0,
      chargeT: 0, boltCd: 0,
      deadT: 0, gone: false, spin: 0, blastT: 0, dropT: 0, offY: 0,
      // visuals
      phase: rng() * Math.PI * 2, col: colors.patrol.clone(), bodyCol: (heavy ? colors.heavy : colors.body).clone(),
      coneR: S.VIEW_RANGE, coneHalf: S.VIEW_HALF_ANGLE, gauge: 0, droop: 0, lean: 0, roll: 0,
      boltT: 0, boltTo: new THREE.Vector3(), sparkT: 0
    };
  };

  // Sentries that share a route start evenly spaced around it, so they never travel as a clump.
  const sharers = routes.map(() => 0);
  for (let i = 0; i < startCount; i += 1) sharers[i % routes.length] += 1;
  const list = [];
  for (let i = 0; i < startCount; i += 1) {
    const r = i % routes.length, route = routes[r];
    const lap = Math.floor(i / routes.length);
    const p = pointAlong(route, lap / sharers[r]);
    const q = route[p.next];
    const yaw = route.length > 1 && Math.hypot(q.x - p.x, q.z - p.z) > 1e-3 ? yawTo(q.x - p.x, q.z - p.z) : rng() * Math.PI * 2;
    // The last `heavies` sentries are the heavy ones.
    list.push(makeSentry(i, p.x, p.z, route, p.next, i >= startCount - heavyCount, yaw));
  }

  // Spawn candidates for replacements: every route point and points along every route segment.
  const candidates = [];
  if (respawns) {
    for (const route of routes) {
      for (let i = 0; i < route.length; i += 1) {
        const a = route[i], next = (i + 1) % route.length, b = route[next];
        const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / RESPAWN_STEP));
        for (let k = 0; k < n; k += 1) {
          const x = lerp(a.x, b.x, k / n), z = lerp(a.z, b.z, k / n);
          let clear = true;
          for (const o of world.obstacles || []) if (Math.hypot(x - o.x, z - o.z) < o.r + BODY_R + 0.2) { clear = false; break; }
          if (clear) candidates.push({ x, z, route, next, score: 0, tried: 0 });
        }
      }
    }
  }

  const sparks = [];
  for (let i = 0; i < SPARKS; i += 1) sparks.push({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, size: 1, debris: false, col: colors.spark });
  let sparkNext = 0;

  const bolts = [];
  for (let i = 0; i < MAX_BOLTS; i += 1) bolts.push({ life: 0, x: 0, y: 0, z: 0, dx: 0, dy: 0, dz: 0, damage: 0, ox: 0, oz: 0 });
  let boltsLive = 0;
  let boltStagger = 0;

  // Visual-only randomness, kept apart from the seeded simulation rng.
  let vseed = 0x9e3779b9;
  const vrand = () => { vseed = (Math.imul(vseed, 1664525) + 1013904223) >>> 0; return vseed / 4294967296; };

  const emitSparks = (x, y, z, n, power, col = colors.spark, size = 1, debris = false) => {
    for (let i = 0; i < n; i += 1) {
      const sp = sparks[sparkNext];
      sparkNext = (sparkNext + 1) % SPARKS;
      const a = vrand() * Math.PI * 2, h = power * (0.4 + vrand() * 0.6);
      sp.x = x; sp.y = y; sp.z = z;
      sp.vx = Math.cos(a) * h; sp.vz = Math.sin(a) * h; sp.vy = power * (0.5 + vrand());
      sp.life = debris ? 0.9 + vrand() * 0.8 : 0.35 + vrand() * 0.45;
      sp.size = size * (debris ? 0.7 + vrand() * 0.8 : 1);
      sp.debris = debris;
      sp.col = col;
    }
  };

  const depthAt = (x, z) => world.seaLevel - world.heightAt(x, z);
  const here = (s) => ({ x: s.position.x, z: s.position.z });

  const startLeg = (s) => {
    const t = s.route[s.wp];
    s.legT = 0;
    s.legMax = Math.hypot(t.x - s.position.x, t.z - s.position.z) / s.patrolSpeed * 2.5 + 4;
  };
  const advance = (s) => { s.wp = (s.wp + 1) % s.route.length; startLeg(s); };
  for (const s of list) startLeg(s);

  const toPatrol = (s) => {
    s.state = 'patrol';
    s.detection = 0;
    s.pauseT = 0;
    s.windT = 0;
    s.charging = false;
    s.chargeT = 0;
    s.investT = 0;
    const n = nearestOnRoute(s.route, s.position.x, s.position.z);
    s.ret = { x: n.x, z: n.z };
    s.wp = n.next;
    s.legT = 0;
    s.legMax = Math.hypot(n.x - s.position.x, n.z - s.position.z) / s.patrolSpeed * 2.5 + 6;
  };

  const toSearch = (s) => {
    s.state = 'search';
    s.detection = 0.5;
    s.searchT = 0; s.lookT = 0; s.arrived = false;
    s.windT = 0; s.charging = false; s.chargeT = 0;
  };

  // ---- senses ----
  const sn = { any: false, seen: false, d: 0, f: 0 };
  const viewRange = (s, player) => {
    const alerted = s.state === 'chase' || s.state === 'search';
    return S.VIEW_RANGE * (player && player.crouching ? S.CROUCH_RANGE_FACTOR : 1)
      * (player && player.swimming ? SWIM_RANGE_FACTOR : 1) * (alerted ? ALERT_RANGE : 1);
  };
  const viewHalf = (s) => S.VIEW_HALF_ANGLE * (s.state === 'chase' || s.state === 'search' ? ALERT_ANGLE : 1);
  const chestOf = (player) => player.position.y + (player.swimming ? 1.5 : player.crouching ? 0.7 : 1.2);

  const sense = (s, player) => {
    sn.any = false; sn.seen = false; sn.f = 0;
    const px = player.position.x, pz = player.position.z;
    const dx = px - s.position.x, dz = pz - s.position.z;
    const d = Math.hypot(dx, dz);
    sn.d = d;
    if (!(player.hp > 0)) return sn;
    const range = viewRange(s, player);
    if (d <= range && (d < 0.05 || Math.abs(angleDelta(s.yaw, yawTo(dx, dz))) <= viewHalf(s))) {
      if (world.lineOfSight(s.position.x, s.position.y, s.position.z, px, chestOf(player), pz)) {
        sn.any = true; sn.seen = true;
        sn.f = lerp(FILL_NEAR, FILL_FAR, d / range);
      }
    }
    const hear = S.HEAR_RANGE * clamp(player.noise || 0, 0, 1);
    if (hear > 0 && d <= hear) {
      sn.any = true;
      sn.f = Math.max(sn.f, HEAR_FILL * lerp(FILL_NEAR, FILL_FAR, d / hear));
    }
    return sn;
  };

  // ---- movement ----
  const sepX = new Float32Array(CAP), sepZ = new Float32Array(CAP);
  const computeSeparation = () => {
    sepX.fill(0); sepZ.fill(0);
    const count = list.length;
    for (let i = 0; i < count; i += 1) {
      const a = list[i];
      if (isDead(a)) continue;
      for (let j = i + 1; j < count; j += 1) {
        const b = list[j];
        if (isDead(b)) continue;
        let dx = a.position.x - b.position.x, dz = a.position.z - b.position.z;
        const d2 = dx * dx + dz * dz;
        if (d2 >= SEPARATION * SEPARATION) continue;
        let d = Math.sqrt(d2);
        if (d < 1e-3) { dx = Math.cos(i * 2.4); dz = Math.sin(i * 2.4); d = 1; }
        const push = (1 - Math.min(d, SEPARATION) / SEPARATION) * SEPARATION_SPEED;
        sepX[i] += dx / d * push; sepZ[i] += dz / d * push;
        sepX[j] -= dx / d * push; sepZ[j] -= dz / d * push;
      }
    }
  };

  /** Steer toward (tx, tz) at up to `speed`, around obstacles, out of deep water. */
  const move = (s, i, tx, tz, speed, dt, wet) => {
    if (s.staggerT > 0) speed = 0;
    const x = s.position.x, z = s.position.z;
    let dx = tx - x, dz = tz - z;
    const d = Math.hypot(dx, dz);
    let wantVX = 0, wantVZ = 0;
    if (speed > 0 && d > 1e-3) {
      dx /= d; dz /= d;
      const look = 1.2 + speed * 0.6;
      let ax = 0, az = 0;
      const obstacles = world.obstacles;
      for (let k = 0; k < obstacles.length; k += 1) {
        const o = obstacles[k];
        const ox = o.x - x, oz = o.z - z;
        const along = ox * dx + oz * dz;
        if (along < -o.r || along > look + o.r || along - o.r > d) continue;
        const lat = -ox * dz + oz * dx;
        const clear = o.r + BODY_R + 0.45;
        if (Math.abs(lat) >= clear) continue;
        const w = (1 - Math.abs(lat) / clear) * (1 - 0.6 * clamp(along / (look + o.r), 0, 1));
        const side = Math.abs(lat) < 0.15 ? s.side : (lat > 0 ? -1 : 1);
        ax += -dz * side * w; az += dx * side * w;
      }
      dx += ax * 1.7; dz += az * 1.7;
      const n = Math.hypot(dx, dz) || 1;
      const sp = Math.min(speed, d * 4);
      wantVX = dx / n * sp; wantVZ = dz / n * sp;
    }
    const k = damp(s.staggerT > 0 ? ACCEL * 4 : ACCEL, dt);
    s.vx = lerp(s.vx, wantVX, k);
    s.vz = lerp(s.vz, wantVZ, k);
    let nx = x + (s.vx + sepX[i]) * dt, nz = z + (s.vz + sepZ[i]) * dt;
    if (!wet) {
      const now = depthAt(x, z);
      const bad = (cx, cz) => { const dep = depthAt(cx, cz); return dep > WADE_DEPTH && dep > now + 1e-4; };
      if (bad(nx, nz)) {
        if (!bad(nx, z)) { nz = z; s.vz = 0; }
        else if (!bad(x, nz)) { nx = x; s.vx = 0; }
        else { nx = x; nz = z; s.vx = 0; s.vz = 0; }
      }
    }
    const r = resolveCircles(nx, nz, BODY_R, world.obstacles);
    if (Number.isFinite(r.x) && Number.isFinite(r.z)) { s.position.x = r.x; s.position.z = r.z; }
  };

  const turn = (s, want, rate, dt) => {
    const delta = angleDelta(s.yaw, want);
    s.yaw += clamp(delta * damp(10, dt), -rate * dt, rate * dt);
  };

  const meter = (s, dt, scale) => {
    if (sn.any) s.detection = Math.min(1, s.detection + sn.f * scale / DETECT * dt);
    else s.detection = Math.max(0, s.detection - DRAIN * dt);
  };

  const quiet = (s) => {
    s.detection = 0; s.windT = 0; s.charging = false; s.chargeT = 0; s.boltT = 0;
    s.investT = 0; s.barT = 0; s.coneR = 0;
  };

  const short = (s) => {
    s.state = 'shorted';
    quiet(s);
    s.vx = 0; s.vz = 0; s.vy = 0;
    s.deadT = 0;
    s.sparkT = 1.6;
    emitSparks(s.position.x, s.position.y, s.position.z, 16, 5);
    bus.emit('sentry-shorted', here(s));
  };

  let kills = 0;
  const destroy = (s, fromX, fromZ) => {
    s.state = 'destroyed';
    s.hp = 0;
    quiet(s);
    s.deadT = 0; s.gone = false;
    s.blastT = BLAST;
    s.sparkT = 0.5;
    // Knocked away from the shooter, then it drops and rolls.
    let kx = s.position.x - (Number.isFinite(fromX) ? fromX : s.position.x);
    let kz = s.position.z - (Number.isFinite(fromZ) ? fromZ : s.position.z);
    const kd = Math.hypot(kx, kz);
    if (kd > 1e-3) { kx /= kd; kz /= kd; } else { kx = -Math.sin(s.yaw); kz = -Math.cos(s.yaw); }
    s.vx = s.vx * 0.5 + kx * 3.2; s.vz = s.vz * 0.5 + kz * 3.2; s.vy = 3;
    const y = s.position.y + s.offY;
    emitSparks(s.position.x, y, s.position.z, 18, 6.5);
    emitSparks(s.position.x, y, s.position.z, s.heavy ? 12 : 8, 4.5, colors.dark, 2.4 * s.scale, true);
    emitSparks(s.position.x, y, s.position.z, 4, 4, s.heavy ? colors.heavy : colors.body, 2 * s.scale, true);
    kills += 1;
    bus.emit('sentry-destroyed', { x: s.position.x, y: s.position.y, z: s.position.z, heavy: s.heavy, id: s.id });
  };

  const discharge = (s, player) => {
    s.windT = 0;
    s.charging = false;
    s.zapCd = S.ZAP_COOLDOWN;
    const px = player.position.x, pz = player.position.z;
    const d = Math.hypot(px - s.position.x, pz - s.position.z);
    const chest = player.position.y + (player.crouching ? 0.7 : 1.2);
    const hit = player.hp > 0 && d <= S.ZAP_RANGE * ZAP_DODGE
      && world.lineOfSight(s.position.x, s.position.y, s.position.z, px, chest, pz);
    if (hit) s.boltTo.set(px, s.position.y - 0.4, pz);
    else s.boltTo.set(s.aimX, s.position.y - 0.4, s.aimZ);
    s.boltT = BOLT_TIME;
    bus.emit('zap', { x: s.position.x, z: s.position.z, hit });
    if (hit) player.damage(s.damage, s.position.x, s.position.z);
  };

  // ---- ranged attack ----
  const canShoot = (s, player) => {
    if (!(player.hp > 0)) return false;
    const d = Math.hypot(player.position.x - s.position.x, player.position.z - s.position.z);
    if (d < RANGED_MIN * 0.6 || d > RANGED_RANGE * 1.1) return false;
    return world.lineOfSight(s.position.x, s.position.y, s.position.z, player.position.x, chestOf(player), player.position.z);
  };

  const fireBolt = (s, player) => {
    let b = null;
    for (const c of bolts) if (c.life <= 0) { b = c; break; }
    if (!b) { s.boltCd = 0.5; return; }
    const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw);
    const ox = s.position.x + fx * EYE_FORWARD * s.scale, oy = s.position.y, oz = s.position.z + fz * EYE_FORWARD * s.scale;
    let dx = player.position.x - ox, dy = chestOf(player) - oy, dz = player.position.z - oz;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-3) { s.boltCd = 0.5; return; }
    dx /= len; dy /= len; dz /= len;
    b.x = ox; b.y = oy; b.z = oz; b.dx = dx; b.dy = dy; b.dz = dz;
    b.life = BOLT_REACH / BOLT_SPEED;
    b.damage = s.damage * BOLT_DAMAGE;
    b.ox = s.position.x; b.oz = s.position.z;
    s.boltCd = BOLT_COOLDOWN;
    emitSparks(ox, oy, oz, 4, 2.5, colors.alert);
    bus.emit('bolt', { x: s.position.x, z: s.position.z });
  };

  const ranged = (s, player, dt) => {
    s.boltCd = Math.max(0, s.boltCd - dt);
    if (s.chargeT > 0) {
      s.chargeT -= dt;
      if (s.chargeT <= 0) {
        s.chargeT = 0;
        if (canShoot(s, player)) fireBolt(s, player); else s.boltCd = 1;
      }
      return;
    }
    if (s.boltCd > 0 || boltStagger > 0 || s.windT > 0 || s.staggerT > 0 || boltsLive >= MAX_BOLTS) return;
    if (sn.d <= RANGED_MIN || sn.d > RANGED_RANGE) return;
    const dx = player.position.x - s.position.x, dz = player.position.z - s.position.z;
    if (Math.abs(angleDelta(s.yaw, yawTo(dx, dz))) > RANGED_FACING) return;
    if (!canShoot(s, player)) return;
    s.chargeT = BOLT_CHARGE;
    boltStagger = BOLT_STAGGER;
  };

  const updateBolts = (dt, player) => {
    boltStagger = Math.max(0, boltStagger - dt);
    boltsLive = 0;
    for (const b of bolts) {
      if (b.life <= 0) continue;
      const step = BOLT_SPEED * Math.min(dt, b.life);
      const nx = b.x + b.dx * step, ny = b.y + b.dy * step, nz = b.z + b.dz * step;
      b.life -= dt;
      let dead = b.life <= 0;
      // Terrain, obstacles and the sea stop a bolt.
      if (!world.lineOfSight(b.x, b.y, b.z, nx, ny, nz) || ny < world.heightAt(nx, nz) + 0.05 || ny < world.seaLevel) {
        emitSparks(b.x, b.y, b.z, 5, 3, colors.alert);
        b.life = 0;
        continue;
      }
      if (player && player.hp > 0) {
        // Closest approach of this step's segment to the player's upright body.
        const px = player.position.x, pz = player.position.z;
        const hx = b.dx * step, hz = b.dz * step, h2 = hx * hx + hz * hz;
        const t = h2 > 1e-9 ? clamp(((px - b.x) * hx + (pz - b.z) * hz) / h2, 0, 1) : 0;
        const cx = b.x + hx * t, cz = b.z + hz * t, cy = b.y + b.dy * step * t;
        const top = player.position.y + (player.crouching ? 1.3 : 2.0);
        if (Math.hypot(cx - px, cz - pz) <= CFG.PLAYER.RADIUS + BOLT_HIT_R && cy >= player.position.y - 0.3 && cy <= top) {
          emitSparks(cx, cy, cz, 8, 3.5, colors.alert);
          b.life = 0;
          player.damage(b.damage, b.ox, b.oz);
          continue;
        }
      }
      b.x = nx; b.y = ny; b.z = nz;
      if (dead) { emitSparks(nx, ny, nz, 3, 2, colors.alert); b.life = 0; continue; }
      boltsLive += 1;
    }
  };

  // ---- per-state behaviour ----
  const patrol = (s, i, player, dt) => {
    meter(s, dt, 1);
    if (sn.any && s.detection >= SUSPICIOUS_AT) {
      s.state = 'suspicious';
      s.investT = 0; s.leash = SUS_LEASH; s.susSpeed = 0.75;
      s.lastX = player.position.x; s.lastZ = player.position.z;
      s.originX = s.position.x; s.originZ = s.position.z;
      bus.emit('suspicious', here(s));
      move(s, i, 0, 0, 0, dt, false);
      return;
    }
    if (s.pauseT > 0) {
      s.pauseT -= dt;
      s.sweepT += dt;
      turn(s, s.baseYaw + Math.sin(s.sweepT / s.pauseLen * Math.PI * 2) * SWEEP, 2.2, dt);
      move(s, i, 0, 0, 0, dt, false);
      if (s.pauseT <= 0) advance(s);
      return;
    }
    let target = s.ret || s.route[s.wp];
    let blocked = false;
    if (!s.ret && depthAt(target.x, target.z) > WADE_DEPTH) {
      advance(s);
      target = s.route[s.wp];
      blocked = depthAt(target.x, target.z) > WADE_DEPTH;
    }
    const dx = target.x - s.position.x, dz = target.z - s.position.z;
    const d = Math.hypot(dx, dz);
    s.legT += dt;
    if (d < ARRIVE) {
      if (s.ret) { s.ret = null; startLeg(s); }
      else {
        s.pauseLen = s.pauseT = 1.1 + rng() * 1.1;
        s.sweepT = 0;
        s.baseYaw = s.yaw;
      }
      move(s, i, 0, 0, 0, dt, false);
      return;
    }
    if (s.legT > s.legMax) {
      if (s.ret) { s.ret = null; startLeg(s); } else advance(s);
    }
    const want = yawTo(dx, dz);
    turn(s, want, 2.6, dt);
    const align = clamp(Math.cos(angleDelta(s.yaw, want)), 0.15, 1);
    move(s, i, target.x, target.z, blocked ? 0 : s.patrolSpeed * align, dt, false);
  };

  const suspicious = (s, i, player, dt) => {
    meter(s, dt, 1);
    if (s.investT > 0) {
      // Something was heard (a gunshot): keep investigating even with nothing in view.
      s.investT -= dt;
      if (s.detection < 0.4) s.detection = 0.4;
    }
    if (sn.any) { s.lastX = player.position.x; s.lastZ = player.position.z; }
    if (s.detection >= 1) {
      s.state = 'chase';
      s.lostT = 0;
      s.investT = 0;
      bus.emit('spotted', here(s));
    } else if (s.detection <= 0) {
      toPatrol(s);
      move(s, i, 0, 0, 0, dt, false);
      return;
    }
    const dx = s.lastX - s.position.x, dz = s.lastZ - s.position.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.2) turn(s, yawTo(dx, dz), 4, dt);
    const leash = Math.hypot(s.position.x - s.originX, s.position.z - s.originZ);
    move(s, i, s.lastX, s.lastZ, d > SUS_STOP && leash < s.leash ? s.patrolSpeed * s.susSpeed : 0, dt, false);
  };

  const chase = (s, i, player, dt) => {
    s.detection = 1;
    if (sn.any) {
      s.lostT = 0;
      s.lastX = player.position.x; s.lastZ = player.position.z;
    } else {
      s.lostT += dt;
      if (s.lostT < GRACE && player.hp > 0 && sn.d < S.VIEW_RANGE * 1.5) {
        s.lastX = player.position.x; s.lastZ = player.position.z;
      }
    }
    s.zapCd = Math.max(0, s.zapCd - dt);
    if (s.windT > 0) {
      s.windT -= dt;
      if (s.windT <= 0) discharge(s, player);
    } else if (s.zapCd <= 0 && sn.any && sn.d <= S.ZAP_RANGE && s.chargeT <= 0) {
      s.windT = ZAP_WINDUP;
      s.charging = true;
      s.aimX = player.position.x; s.aimZ = player.position.z;
    }
    if (D.ranged) ranged(s, player, dt);
    if (s.lostT >= S.LOSE_SECONDS && s.chargeT <= 0) {
      toSearch(s);
      bus.emit('lost', here(s));
      move(s, i, 0, 0, 0, dt, false);
      return;
    }
    const dx = s.lastX - s.position.x, dz = s.lastZ - s.position.z;
    const d = Math.hypot(dx, dz);
    if (s.chargeT > 0) {
      // Charging a bolt: track the player so the tell reads, but the shot itself flies straight.
      turn(s, yawTo(player.position.x - s.position.x, player.position.z - s.position.z), 7, dt);
    } else if (d > 0.3) turn(s, yawTo(dx, dz), 7, dt);
    else if (!sn.any) s.yaw += 1.5 * dt;
    const hold = sn.any ? S.ZAP_RANGE * HOLD_RANGE : 0.4;
    let speed = Math.min(s.chaseSpeed, Math.max(0, d - hold) * 5);
    if (s.windT > 0) speed *= 0.2;
    if (s.chargeT > 0) speed *= 0.25;
    move(s, i, s.lastX, s.lastZ, speed, dt, CHASE_INTO_WATER);
  };

  const search = (s, i, player, dt) => {
    if (sn.any) {
      s.detection = Math.min(1, s.detection + sn.f * 1.5 / DETECT * dt);
      s.lastX = player.position.x; s.lastZ = player.position.z;
    } else {
      s.detection = Math.max(0.3, s.detection - 0.1 * dt);
    }
    if (s.detection >= 1) {
      s.state = 'chase';
      s.lostT = 0;
      bus.emit('spotted', here(s));
      move(s, i, 0, 0, 0, dt, false);
      return;
    }
    s.searchT += dt;
    const dx = s.lastX - s.position.x, dz = s.lastZ - s.position.z;
    const d = Math.hypot(dx, dz);
    if (!s.arrived && (d < 1.5 || s.searchT > SEARCH_TRAVEL_MAX)) {
      s.arrived = true; s.lookT = 0; s.baseYaw = s.yaw;
    }
    if (s.arrived) {
      s.lookT += dt;
      if (sn.any && d > 0.3) turn(s, yawTo(dx, dz), 4, dt);
      else turn(s, s.baseYaw + Math.sin(s.lookT * 1.6) * 1.4, 2.6, dt);
      move(s, i, 0, 0, 0, dt, false);
      if (s.lookT >= SEARCH_SECONDS) toPatrol(s);
      return;
    }
    turn(s, yawTo(dx, dz), 4, dt);
    move(s, i, s.lastX, s.lastZ, s.patrolSpeed * 1.6, dt, false);
  };

  /** A destroyed shell drops, bounces, rolls to a stop, lies there, then shrinks away. */
  const tumble = (s, dt) => {
    s.deadT += dt;
    if (s.gone) return;
    if (s.deadT > HUSK_SECONDS + HUSK_FADE) { s.gone = true; s.vx = 0; s.vz = 0; s.vy = 0; return; }
    const floor = world.heightAt(s.position.x, s.position.z) + 0.38 * s.scale;
    s.vy -= 16 * dt;
    let y = s.position.y + s.vy * dt;
    if (y <= floor) {
      y = floor;
      s.vy = s.vy < -3 ? -s.vy * 0.32 : 0;
      const f = Math.exp(-2.2 * dt);
      s.vx *= f; s.vz *= f;
    }
    const sp = Math.hypot(s.vx, s.vz);
    if (sp > 0.02) {
      const r = resolveCircles(s.position.x + s.vx * dt, s.position.z + s.vz * dt, BODY_R, world.obstacles);
      if (Number.isFinite(r.x) && Number.isFinite(r.z)) { s.position.x = r.x; s.position.z = r.z; }
      s.spin += sp * dt / (0.45 * s.scale);
    }
    s.position.y = y;
  };

  // ---- replacement ----
  const viewYaw = (player) => (Number.isFinite(player.camYaw) ? player.camYaw : player.yaw);

  /**
   * 0: not allowed. 1: allowed, outside the player's view cone. 2: inside the view cone, so
   * allowed only if the terrain or an obstacle hides it (see `occluded`).
   */
  const spawnClass = (x, z, player) => {
    if (!player || !player.position || !Number.isFinite(x) || !Number.isFinite(z)) return 0;
    if (!(depthAt(x, z) <= RESPAWN_DRY)) return 0;
    const px = player.position.x, pz = player.position.z;
    const dx = x - px, dz = z - pz;
    if (!(Math.hypot(dx, dz) >= RESPAWN.MIN_DISTANCE)) return 0;
    const yaw = viewYaw(player);
    if (!Number.isFinite(yaw)) return 2;
    if (Math.abs(angleDelta(yaw, yawTo(dx, dz))) <= RESPAWN.VIEW_HALF_ANGLE) return 2;
    // The camera sits behind the player: the point must also be outside the cone seen from there.
    const bx = dx - Math.sin(yaw) * RESPAWN_CAM_BACK, bz = dz - Math.cos(yaw) * RESPAWN_CAM_BACK;
    if (Math.abs(angleDelta(yaw, yawTo(bx, bz))) <= RESPAWN.VIEW_HALF_ANGLE) return 2;
    return 1;
  };

  /** True when the player's eye cannot see the spot, neither where the drone will hover nor where it drops in from. */
  const occluded = (x, z, player) => {
    const ex = player.position.x, ey = player.position.y + RESPAWN_EYE, ez = player.position.z;
    const y = world.heightAt(x, z) + HOVER;
    if (world.lineOfSight(ex, ey, ez, x, y, z)) return false;
    return !world.lineOfSight(ex, ey, ez, x, y + DROP_HEIGHT, z);
  };

  const canSpawnAt = (x, z, player) => {
    const c = spawnClass(x, z, player);
    return c === 1 || (c === 2 && occluded(x, z, player));
  };

  const aliveCount = () => { let n = 0; for (const s of list) if (!isDead(s)) n += 1; return n; };

  const freeSlot = () => {
    for (let i = 0; i < list.length; i += 1) if (list[i].gone) return i;
    if (list.length < CAP) return list.length;
    let best = -1, age = -1;
    for (let i = 0; i < list.length; i += 1) if (isDead(list[i]) && list[i].deadT > age) { age = list[i].deadT; best = i; }
    return best;
  };

  let spawnStamp = 0;
  const trySpawn = (player) => {
    if (!player) return false;
    const slot = freeSlot();
    if (slot < 0) return false;
    // Score every candidate by its distance to the nearest living sentry (farther is better).
    spawnStamp += 1;
    let best = null, bestScore = -1;
    for (const c of candidates) {
      c.cls = spawnClass(c.x, c.z, player);
      if (c.cls === 0) continue;
      let near = Infinity;
      for (const s of list) {
        if (isDead(s)) continue;
        const d = (s.position.x - c.x) * (s.position.x - c.x) + (s.position.z - c.z) * (s.position.z - c.z);
        if (d < near) near = d;
      }
      c.score = Math.min(near, 1e9);
      if (c.cls === 1 && c.score > bestScore) { bestScore = c.score; best = c; }
    }
    // In-view candidates that would be better still need the (dearer) occlusion test.
    for (let n = 0; n < RESPAWN_LOS_BUDGET; n += 1) {
      let pick = null;
      for (const c of candidates) {
        if (c.cls !== 2 || c.tried === spawnStamp || c.score <= bestScore) continue;
        if (!pick || c.score > pick.score) pick = c;
      }
      if (!pick) break;
      pick.tried = spawnStamp;
      if (occluded(pick.x, pick.z, player)) { best = pick; bestScore = pick.score; break; }
    }
    if (!best || !canSpawnAt(best.x, best.z, player)) return false;

    let heavies = 0, alive = 0;
    for (const s of list) if (!isDead(s)) { alive += 1; if (s.heavy) heavies += 1; }
    const heavy = startCount > 0 && heavies / (alive + 1) < heavyCount / startCount;
    const q = best.route[best.next];
    const yaw = Math.hypot(q.x - best.x, q.z - best.z) > 1e-3 ? yawTo(q.x - best.x, q.z - best.z) : rng() * Math.PI * 2;
    const s = makeSentry(slot, best.x, best.z, best.route, best.next, heavy, yaw);
    s.dropT = DROP_SECONDS;
    s.coneR = 0;
    list[slot] = s;
    startLeg(s);
    emitSparks(best.x, s.position.y + DROP_HEIGHT, best.z, 8, 3, colors.patrol);
    bus.emit('sentry-respawn', { x: best.x, z: best.z });
    return true;
  };

  let respawnT = 0;
  const respawnTick = (dt, player) => {
    if (!respawns) return;
    if (aliveCount() >= minAlive) { respawnT = 0; return; }
    respawnT += dt;
    if (respawnT < D.respawnSeconds) return;
    respawnT = trySpawn(player) ? 0 : D.respawnSeconds - RESPAWN_RETRY;
  };

  // ---- visuals ----
  const mtx = new THREE.Matrix4(), mtx2 = new THREE.Matrix4();
  const quat = new THREE.Quaternion(), quat2 = new THREE.Quaternion();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const vPos = new THREE.Vector3(), vScale = new THREE.Vector3(), vA = new THREE.Vector3(), vB = new THREE.Vector3();
  const vDir = new THREE.Vector3(), zAxis = new THREE.Vector3(0, 0, 1);
  const tmpCol = new THREE.Color();
  const zero = new THREE.Matrix4().makeScale(0, 0, 0);
  let clock = 0;

  const hideSlot = (i) => {
    for (const mesh of [bodyMesh, darkMesh, armourMesh, eyeMesh, gaugeBgMesh, gaugeMesh, capMesh, glowMesh]) mesh.setMatrixAt(i, zero);
    barMesh.setMatrixAt(i * 2, zero); barMesh.setMatrixAt(i * 2 + 1, zero);
    for (let k = 0; k < BOLT_SEGS; k += 1) boltMesh.setMatrixAt(i * BOLT_SEGS + k, zero);
    const p0 = i * CONE_VERTS * 3, c0 = i * CONE_VERTS * 4;
    conePos.fill(0, p0, p0 + CONE_VERTS * 3);
    coneCol.fill(0, c0, c0 + CONE_VERTS * 4);
  };

  const draw = (dt, player) => {
    clock += dt;
    const sea = world.seaLevel;
    for (let i = 0; i < CAP; i += 1) {
      const s = list[i];
      if (!s || s.gone) { hideSlot(i); continue; }
      const stunned = s.state === 'stunned', wrecked = s.state === 'destroyed', dead = isDead(s);
      const flicker = stunned ? (Math.sin(clock * 37 + s.phase) * Math.sin(clock * 11.3 + s.phase * 2) > 0.1 ? 1 : 0) : 1;
      const sc = s.scale;

      // state colour
      let target = colors.patrol;
      if (s.state === 'chase') target = colors.alert;
      else if (s.state === 'suspicious' || s.state === 'search') target = colors.suspicious;
      else if (stunned) target = flicker ? colors.patrol : colors.dark;
      else if (dead) target = colors.husk;
      s.col.lerp(target, stunned ? 1 : damp(12, dt));
      s.bodyCol.lerp(dead ? colors.husk : (s.heavy ? colors.heavy : colors.body), damp(wrecked ? 5 : 3, dt));

      // body
      const speed = Math.hypot(s.vx, s.vz);
      if (s.flashT > 0) s.flashT -= dt;
      const flash = clamp(s.flashT / FLASH, 0, 1);
      const drop = clamp(s.dropT / DROP_SECONDS, 0, 1);
      const fade = wrecked ? clamp((HUSK_SECONDS + HUSK_FADE - s.deadT) / HUSK_FADE, 0, 1) : 1;
      const size = sc * (1 - 0.7 * drop) * fade;
      s.droop = lerp(s.droop, stunned ? 1 : 0, damp(6, dt));
      const reel = s.staggerT > 0 && !dead ? -0.35 : 0;
      s.lean = lerp(s.lean, dead ? 0.35 : clamp(speed / S.CHASE_SPEED, 0, 1) * 0.3 + s.droop * 0.5 + reel, damp(reel ? 20 : 6, dt));
      s.roll = lerp(s.roll, dead ? 1.1 : s.droop * 0.3 * Math.sin(clock * 3 + s.phase), damp(4, dt));
      const bob = dead ? 0 : Math.sin(clock * 2.1 + s.phase) * 0.12 * (1 - s.droop);
      s.offY = wrecked ? 0 : bob - s.droop * 0.7 + drop * drop * DROP_HEIGHT;
      euler.set(-s.lean - (wrecked ? s.spin : 0), s.yaw, s.roll);
      quat.setFromEuler(euler);
      vPos.set(s.position.x, s.position.y + s.offY, s.position.z);
      vScale.setScalar(size);
      mtx.compose(vPos, quat, vScale);
      bodyMesh.setMatrixAt(i, mtx);
      darkMesh.setMatrixAt(i, mtx);
      armourMesh.setMatrixAt(i, s.heavy ? mtx : zero);
      tmpCol.copy(s.bodyCol).lerp(colors.hot, flash);
      bodyMesh.setColorAt(i, tmpCol);

      // eye: flares white while charging a zap, and swells through the bolt charge-up
      const zapCharge = s.windT > 0 ? 1 - s.windT / ZAP_WINDUP : 0;
      const boltCharge = s.chargeT > 0 ? 1 - s.chargeT / BOLT_CHARGE : 0;
      const charge = Math.max(zapCharge, boltCharge);
      const eyeS = wrecked ? 0 : (dead ? 0.7 : 1 + charge * 1.3 + (s.state === 'chase' ? 0.15 * Math.sin(clock * 14) : 0)) * size;
      vA.set(0, 0, -0.55 * size).applyQuaternion(quat).add(vPos);
      vScale.setScalar(eyeS);
      mtx2.compose(vA, quat, vScale);
      eyeMesh.setMatrixAt(i, mtx2);
      tmpCol.copy(s.col).lerp(colors.hot, Math.max(charge, flash));
      eyeMesh.setColorAt(i, tmpCol);

      // glow: destruction flash, arrival shimmer, or the growing bolt charge at the eye
      if (s.blastT > 0) {
        s.blastT -= dt;
        const k = 1 - clamp(s.blastT / BLAST, 0, 1);
        vScale.setScalar((0.6 + 2.6 * k) * sc);
        mtx2.compose(vPos, quat2.identity(), vScale);
        glowMesh.setMatrixAt(i, mtx2);
        tmpCol.copy(colors.hot).lerp(colors.alert, k).multiplyScalar(1 - k * k);
        glowMesh.setColorAt(i, tmpCol);
      } else if (drop > 0) {
        vScale.setScalar(1.5 * drop * sc);
        mtx2.compose(vPos, quat2.identity(), vScale);
        glowMesh.setMatrixAt(i, mtx2);
        tmpCol.copy(colors.patrol).multiplyScalar(0.7 * drop);
        glowMesh.setColorAt(i, tmpCol);
      } else if (boltCharge > 0) {
        const pulse = 1 + 0.18 * Math.sin(clock * 34);
        vA.set(0, 0, -0.7 * size).applyQuaternion(quat).add(vPos);
        vScale.setScalar((0.12 + 0.5 * boltCharge) * sc * pulse);
        mtx2.compose(vA, quat2.identity(), vScale);
        glowMesh.setMatrixAt(i, mtx2);
        tmpCol.copy(colors.alert).lerp(colors.hot, boltCharge * boltCharge);
        glowMesh.setColorAt(i, tmpCol);
      } else glowMesh.setMatrixAt(i, zero);

      // detection gauge above the drone
      const show = !stunned && !dead && (s.detection > 0.01 || s.state !== 'patrol');
      s.gauge = lerp(s.gauge, show ? 1 : 0, damp(dead ? 30 : 10, dt));
      if (s.gauge < 0.02) {
        gaugeBgMesh.setMatrixAt(i, zero); gaugeMesh.setMatrixAt(i, zero); capMesh.setMatrixAt(i, zero);
      } else {
        const g = s.gauge;
        vA.set(vPos.x, vPos.y + 1.15 * sc, vPos.z);
        vScale.set(0.13 * g, 1.3 * g, 0.13 * g);
        mtx2.compose(vA, quat2.identity(), vScale);
        gaugeBgMesh.setMatrixAt(i, mtx2);
        vScale.set(0.2 * g, 1.3 * g * Math.max(0.02, s.detection), 0.2 * g);
        mtx2.compose(vA, quat2, vScale);
        gaugeMesh.setMatrixAt(i, mtx2);
        gaugeMesh.setColorAt(i, s.col);
        const alerted = s.state !== 'patrol';
        const pulse = s.state === 'chase' ? 1.25 + 0.3 * Math.sin(clock * 12) : 1;
        vA.y += 1.3 * g + 0.42;
        vScale.setScalar(alerted ? g * pulse : 0);
        euler.set(0, clock * 2.5, 0);
        mtx2.compose(vA, quat2.setFromEuler(euler), vScale);
        capMesh.setMatrixAt(i, mtx2);
        capMesh.setColorAt(i, s.col);
      }

      // health bar: shown for a few seconds after a hit, turned to face the player
      if (s.barT > 0 && !dead) {
        s.barT -= dt;
        s.barFrac = lerp(s.barFrac, clamp(s.hp / s.maxHp, 0, 1), damp(14, dt));
        const pop = clamp(s.barT * 4, 0, 1);
        const w = 1.3 * sc, face = player && player.position
          ? yawTo(player.position.x - s.position.x, player.position.z - s.position.z) : s.yaw;
        const rx = Math.cos(face), rz = -Math.sin(face), fx = -Math.sin(face), fz = -Math.cos(face);
        const by = vPos.y + 0.98 * sc;
        euler.set(0, face, 0);
        quat2.setFromEuler(euler);
        vA.set(vPos.x - rx * (w / 2 + 0.05), by, vPos.z - rz * (w / 2 + 0.05));
        vScale.set(w + 0.1, 0.2 * pop, 0.05);
        mtx2.compose(vA, quat2, vScale);
        barMesh.setMatrixAt(i * 2, mtx2);
        barMesh.setColorAt(i * 2, colors.dark);
        vA.set(vPos.x - rx * w / 2 + fx * 0.04, by, vPos.z - rz * w / 2 + fz * 0.04);
        vScale.set(Math.max(0.001, w * s.barFrac), 0.11 * pop, 0.05);
        mtx2.compose(vA, quat2, vScale);
        barMesh.setMatrixAt(i * 2 + 1, mtx2);
        if (s.barFrac > 0.5) tmpCol.copy(colors.suspicious).lerp(colors.healthy, (s.barFrac - 0.5) * 2);
        else tmpCol.copy(colors.alert).lerp(colors.suspicious, s.barFrac * 2);
        barMesh.setColorAt(i * 2 + 1, tmpCol);
      } else {
        barMesh.setMatrixAt(i * 2, zero); barMesh.setMatrixAt(i * 2 + 1, zero);
      }

      // zap bolt
      const bBase = i * BOLT_SEGS;
      if (s.boltT > 0) {
        s.boltT -= dt;
        vA.set(0, 0, -0.6 * sc).applyQuaternion(quat).add(vPos);
        let fx = vA.x, fy = vA.y, fz = vA.z;
        for (let k = 1; k <= BOLT_SEGS; k += 1) {
          const t = k / BOLT_SEGS, j = k === BOLT_SEGS ? 0 : 0.35;
          const tx = lerp(vA.x, s.boltTo.x, t) + (vrand() - 0.5) * j;
          const ty = lerp(vA.y, s.boltTo.y, t) + (vrand() - 0.5) * j;
          const tz = lerp(vA.z, s.boltTo.z, t) + (vrand() - 0.5) * j;
          vDir.set(tx - fx, ty - fy, tz - fz);
          const len = vDir.length();
          if (len > 1e-4) {
            quat2.setFromUnitVectors(zAxis, vDir.multiplyScalar(1 / len));
            vB.set((fx + tx) / 2, (fy + ty) / 2, (fz + tz) / 2);
            vScale.set(0.09, 0.09, len);
            mtx2.compose(vB, quat2, vScale);
            boltMesh.setMatrixAt(bBase + k - 1, mtx2);
          } else boltMesh.setMatrixAt(bBase + k - 1, zero);
          fx = tx; fy = ty; fz = tz;
        }
      } else {
        for (let k = 0; k < BOLT_SEGS; k += 1) boltMesh.setMatrixAt(bBase + k, zero);
      }

      // sparks: a burst while shorting out or breaking up, a trickle while stunned
      if (s.sparkT > 0) {
        s.sparkT -= dt;
        if (vrand() < dt * 28) emitSparks(vPos.x, vPos.y, vPos.z, 1, 3.5);
      } else if (stunned && vrand() < dt * 6) emitSparks(vPos.x, vPos.y, vPos.z, 1, 2.2);

      // vision cone draped on the ground (or the sea surface); gone the instant a sentry dies
      const wantR = stunned || dead ? 0 : viewRange(s, player);
      s.coneR = dead ? 0 : lerp(s.coneR, wantR, damp(8, dt));
      s.coneHalf = lerp(s.coneHalf, viewHalf(s), damp(8, dt));
      const vis = clamp(s.coneR / 2, 0, 1) * (1 + 0.5 * s.detection);
      let pi = i * CONE_VERTS * 3, ci = i * CONE_VERTS * 4;
      for (let j = 0; j <= CONE_RINGS; j += 1) {
        const rr = s.coneR * j / CONE_RINGS;
        const alpha = Math.min(1, vis * (1 - 0.7 * j / CONE_RINGS));
        for (let k = 0; k <= CONE_SEG; k += 1) {
          const ang = s.yaw + lerp(-s.coneHalf, s.coneHalf, k / CONE_SEG);
          const x = s.position.x - Math.sin(ang) * rr, z = s.position.z - Math.cos(ang) * rr;
          conePos[pi] = x; conePos[pi + 1] = Math.max(world.heightAt(x, z), sea) + 0.15; conePos[pi + 2] = z;
          coneCol[ci] = s.col.r; coneCol[ci + 1] = s.col.g; coneCol[ci + 2] = s.col.b; coneCol[ci + 3] = alpha;
          pi += 3; ci += 4;
        }
      }
    }

    // bolts in flight: a stretched, pulsing glow
    for (let i = 0; i < MAX_BOLTS; i += 1) {
      const b = bolts[i];
      if (b.life <= 0) { glowMesh.setMatrixAt(CAP + i, zero); continue; }
      vDir.set(b.dx, b.dy, b.dz);
      quat2.setFromUnitVectors(zAxis, vDir);
      vPos.set(b.x, b.y, b.z);
      const pulse = 1 + 0.2 * Math.sin(clock * 40 + i);
      vScale.set(0.3 * pulse, 0.3 * pulse, 0.95);
      mtx2.compose(vPos, quat2, vScale);
      glowMesh.setMatrixAt(CAP + i, mtx2);
      tmpCol.copy(colors.alert).lerp(colors.hot, 0.35);
      glowMesh.setColorAt(CAP + i, tmpCol);
      if (vrand() < dt * 22) emitSparks(b.x, b.y, b.z, 1, 0.8, colors.alert);
    }

    for (let i = 0; i < SPARKS; i += 1) {
      const sp = sparks[i];
      if (sp.life <= 0) { sparkMesh.setMatrixAt(i, zero); continue; }
      sp.life -= dt;
      sp.vy -= 14 * dt;
      sp.x += sp.vx * dt; sp.y += sp.vy * dt; sp.z += sp.vz * dt;
      if (sp.debris) {
        const floor = world.heightAt(sp.x, sp.z) + 0.08;
        if (sp.y < floor) { sp.y = floor; sp.vy = Math.abs(sp.vy) * 0.35; sp.vx *= 0.6; sp.vz *= 0.6; }
      }
      vPos.set(sp.x, sp.y, sp.z);
      vScale.setScalar(clamp(sp.life * 3, 0, 1) * sp.size);
      euler.set(sp.life * 20, sp.life * 13, 0);
      mtx2.compose(vPos, quat2.setFromEuler(euler), vScale);
      sparkMesh.setMatrixAt(i, mtx2);
      sparkMesh.setColorAt(i, sp.col);
    }

    for (const mesh of meshes) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    coneGeo.attributes.position.needsUpdate = true;
    coneGeo.attributes.color.needsUpdate = true;
  };

  // ---- public ----
  let disposed = false;
  let lastPlayer = null;
  const targetList = [], targetPool = [];
  const NO_HIT = Object.freeze({ killed: false, hp: 0 });

  const api = {
    list,
    alertLevel: 0,
    get aliveCount() { return aliveCount(); },
    get kills() { return kills; },
    /** Ranged bolts currently in flight (never more than a few). */
    get boltsInAir() { let n = 0; for (const b of bolts) if (b.life > 0) n += 1; return n; },

    update(dt, player) {
      if (disposed || !(dt > 0)) return;
      dt = Math.min(dt, 0.05);
      lastPlayer = player;
      computeSeparation();
      let alert = 0;
      for (let i = 0; i < list.length; i += 1) {
        const s = list[i];
        if (s.state === 'destroyed') { tumble(s, dt); continue; }
        if (s.state === 'shorted') {
          s.deadT += dt;
          const floor = world.heightAt(s.position.x, s.position.z) + 0.3;
          if (s.position.y > floor) {
            s.vy -= 12 * dt;
            s.position.y = Math.max(floor, s.position.y + s.vy * dt);
          }
          continue;
        }
        if (depthAt(s.position.x, s.position.z) > S.SHORT_DEPTH) { short(s); continue; }
        if (s.staggerT > 0) s.staggerT -= dt;
        if (s.dropT > 0) s.dropT -= dt;
        if (s.state === 'stunned') {
          s.stunT -= dt;
          s.vx = 0; s.vz = 0;
          if (s.stunT <= 0) {
            if (s.wake) {
              // Shot while stunned: it comes round knowing roughly where from.
              s.wake = false;
              toSearch(s);
              s.lastX = s.wakeX; s.lastZ = s.wakeZ;
            } else toPatrol(s);
          }
          continue;
        }
        sense(s, player);
        if (s.state === 'patrol') patrol(s, i, player, dt);
        else if (s.state === 'suspicious') suspicious(s, i, player, dt);
        else if (s.state === 'chase') chase(s, i, player, dt);
        else search(s, i, player, dt);

        const hover = world.heightAt(s.position.x, s.position.z) + s.hover;
        s.position.y = lerp(s.position.y, hover, damp(6, dt));
        if (s.state === 'chase') alert = 1;
        else if (s.state === 'search') alert = Math.max(alert, 0.6);
        else if (s.state === 'suspicious') alert = Math.max(alert, 0.5);
      }
      updateBolts(dt, player);
      respawnTick(dt, player);
      api.alertLevel = clamp(lerp(api.alertLevel, alert, damp(alert > api.alertLevel ? 5 : 1.6, dt)), 0, 1);
      if (Math.abs(api.alertLevel - alert) < 0.002) api.alertLevel = alert;
      draw(dt, player);
    },

    stunNear(x, z, radius, seconds) {
      let n = 0;
      for (const s of list) {
        if (isDead(s)) continue;
        if (Math.hypot(s.position.x - x, s.position.z - z) > radius) continue;
        s.state = 'stunned';
        s.stunT = Math.max(s.stunT, seconds);
        s.detection = 0;
        s.windT = 0; s.charging = false; s.chargeT = 0; s.investT = 0;
        s.wake = false;
        s.vx = 0; s.vz = 0;
        n += 1;
      }
      return n;
    },

    /** Live, hittable sentries. The array and its entries are reused between calls. */
    targets() {
      targetList.length = 0;
      let k = 0;
      for (const s of list) {
        if (isDead(s)) continue;
        let t = targetPool[k];
        if (!t) {
          t = { id: 0, position: new THREE.Vector3(), radius: 0, eye: new THREE.Vector3(), eyeRadius: 0, heavy: false };
          targetPool[k] = t;
        }
        k += 1;
        const y = s.position.y + s.offY, f = EYE_FORWARD * s.scale;
        t.id = s.id;
        t.position.set(s.position.x, y, s.position.z);
        t.radius = s.radius;
        t.eye.set(s.position.x - Math.sin(s.yaw) * f, y, s.position.z - Math.cos(s.yaw) * f);
        t.eyeRadius = s.eyeRadius;
        t.heavy = s.heavy;
        targetList.push(t);
      }
      return targetList;
    },

    /** Damage a sentry. `info = { weak, fromX, fromZ }`. Unknown or dead ids are ignored. */
    hit(id, damage, info) {
      if (disposed) return NO_HIT;
      let s = null;
      for (const e of list) if (e.id === id) { s = e; break; }
      if (!s || isDead(s)) return NO_HIT;
      if (!(damage > 0)) return { killed: false, hp: s.hp };
      let fromX = info && Number.isFinite(info.fromX) ? info.fromX : NaN;
      let fromZ = info && Number.isFinite(info.fromZ) ? info.fromZ : NaN;
      if (!Number.isFinite(fromX) || !Number.isFinite(fromZ)) {
        fromX = lastPlayer && lastPlayer.position ? lastPlayer.position.x : s.position.x;
        fromZ = lastPlayer && lastPlayer.position ? lastPlayer.position.z : s.position.z;
      }
      s.hp = Math.max(0, s.hp - damage);
      s.flashT = FLASH;
      s.barT = BAR_SECONDS;
      if (s.hp <= 0) {
        destroy(s, fromX, fromZ);
        return { killed: true, hp: 0 };
      }
      s.staggerT = STAGGER;
      emitSparks(s.position.x, s.position.y + s.offY, s.position.z, info && info.weak ? 6 : 3, 3);
      if (info && info.weak) s.chargeT = 0; // an eye hit breaks a bolt charge-up
      if (s.state === 'stunned') {
        s.wake = true; s.wakeX = fromX; s.wakeZ = fromZ;
      } else {
        const was = s.state;
        s.state = 'chase';
        s.detection = 1;
        s.lostT = 0;
        s.investT = 0;
        s.pauseT = 0;
        s.lastX = fromX; s.lastZ = fromZ;
        if (was !== 'chase') bus.emit('spotted', here(s));
      }
      return { killed: false, hp: s.hp };
    },

    /** A loud noise (a gunshot) at (x, z): patrolling sentries within `radius` come to look. */
    hear(x, z, radius) {
      if (disposed || !Number.isFinite(x) || !Number.isFinite(z) || !(radius > 0)) return 0;
      let n = 0;
      for (const s of list) {
        if (s.state !== 'patrol' && s.state !== 'suspicious') continue;
        if (Math.hypot(s.position.x - x, s.position.z - z) > radius) continue;
        const fresh = s.state === 'patrol';
        if (fresh) {
          s.state = 'suspicious';
          s.originX = s.position.x; s.originZ = s.position.z;
          s.pauseT = 0;
        }
        s.lastX = x; s.lastZ = z;
        s.detection = Math.max(s.detection, 0.6);
        s.investT = HEARD_SECONDS;
        s.leash = HEARD_LEASH;
        s.susSpeed = HEARD_SPEED;
        if (fresh) bus.emit('suspicious', here(s));
        n += 1;
      }
      return n;
    },

    /**
     * True when a replacement may appear at (x, z) right now: dry ground, at least
     * RESPAWN.MIN_DISTANCE from the player, and out of the player's sight (outside the view cone
     * around camYaw, or hidden from the player's eye by terrain or obstacles).
     */
    canSpawnAt,

    setOptions(options) {
      if (options && typeof options.cones === 'boolean') coneMesh.visible = options.cones;
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      scene.remove(group);
      for (const mesh of meshes) {
        group.remove(mesh);
        mesh.dispose();
      }
      group.remove(coneMesh);
      for (const g of [bodyGeo, darkGeo, armourGeo, eyeGeo, gaugeGeo, capGeo, boltGeo, sparkGeo, barGeo, glowGeo, coneGeo]) g.dispose();
      for (const m of [bodyMat, darkMat, eyeMat, gaugeBgMat, gaugeMat, boltMat, sparkMat, barMat, glowMat, coneMat]) m.dispose();
      targetList.length = 0;
      targetPool.length = 0;
    }
  };

  // Give every instance a colour and a matrix before the first frame is drawn.
  for (let i = 0; i < CAP; i += 1) {
    bodyMesh.setColorAt(i, colors.body);
    eyeMesh.setColorAt(i, colors.patrol);
    gaugeMesh.setColorAt(i, colors.patrol);
    capMesh.setColorAt(i, colors.patrol);
    barMesh.setColorAt(i * 2, colors.dark);
    barMesh.setColorAt(i * 2 + 1, colors.healthy);
  }
  for (let i = 0; i < CAP + MAX_BOLTS; i += 1) glowMesh.setColorAt(i, colors.alert);
  for (let i = 0; i < SPARKS; i += 1) sparkMesh.setColorAt(i, colors.spark);
  draw(1e-4, null);

  return api;
}
