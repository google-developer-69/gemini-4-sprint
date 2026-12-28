// Sentry drones: patrol, senses, detection meter, chase, zap, search, stun and shorting out.
// Headless-safe: no window or document anywhere in this file.
import * as THREE from 'three';
import { CFG, PALETTE } from './config.js';
import { clamp, lerp, damp, angleDelta, resolveCircles } from './util.js';

const S = CFG.SENTRY;

// Tuning that is local to the sentries (everything shared lives in CFG.SENTRY).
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
const SPARKS = 64;
const CONE_SEG = 10;
const CONE_RINGS = 6;
const CONE_VERTS = (CONE_SEG + 1) * (CONE_RINGS + 1);

const yawTo = (dx, dz) => Math.atan2(-dx, -dz);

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

export function createEnemies({ scene, world, rng, bus }) {
  const group = new THREE.Group();
  group.name = 'sentries';
  scene.add(group);

  const colors = {
    body: new THREE.Color(PALETTE.sentry),
    husk: new THREE.Color(PALETTE.sentryDark).multiplyScalar(0.55),
    dark: new THREE.Color(PALETTE.sentryDark),
    patrol: new THREE.Color(PALETTE.sentryEye),
    suspicious: new THREE.Color(PALETTE.suspicious),
    alert: new THREE.Color(PALETTE.alert),
    hot: new THREE.Color(PALETTE.foam)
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
  const eyeGeo = new THREE.IcosahedronGeometry(0.19, 0);
  const gaugeGeo = new THREE.CylinderGeometry(1, 1, 1, 6).translate(0, 0.5, 0);
  const capGeo = new THREE.OctahedronGeometry(0.3, 0);
  const boltGeo = new THREE.BoxGeometry(1, 1, 1);
  const sparkGeo = new THREE.TetrahedronGeometry(0.12, 0);

  const count = S.COUNT;
  const white = 0xffffff; // multiplied by per-instance PALETTE colours
  const bodyMat = new THREE.MeshStandardMaterial({ color: white, flatShading: true, roughness: 0.55, metalness: 0.25 });
  const darkMat = new THREE.MeshStandardMaterial({ color: PALETTE.sentryDark, flatShading: true, roughness: 0.8, metalness: 0.2 });
  const eyeMat = new THREE.MeshBasicMaterial({ color: white });
  const gaugeBgMat = new THREE.MeshBasicMaterial({ color: PALETTE.sentryDark, transparent: true, opacity: 0.55, depthWrite: false });
  const gaugeMat = new THREE.MeshBasicMaterial({ color: white });
  const boltMat = new THREE.MeshBasicMaterial({ color: PALETTE.foam });
  const sparkMat = new THREE.MeshBasicMaterial({ color: PALETTE.sun });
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
  const bodyMesh = instanced(bodyGeo, bodyMat, count, true);
  const darkMesh = instanced(darkGeo, darkMat, count, true);
  const eyeMesh = instanced(eyeGeo, eyeMat, count, false);
  const gaugeBgMesh = instanced(gaugeGeo, gaugeBgMat, count, false);
  const gaugeMesh = instanced(gaugeGeo, gaugeMat, count, false);
  const capMesh = instanced(capGeo, gaugeMat, count, false);
  const boltMesh = instanced(boltGeo, boltMat, count * BOLT_SEGS, false);
  const sparkMesh = instanced(sparkGeo, sparkMat, SPARKS, false);

  // All vision cones live in one mesh that is re-draped over the terrain every frame.
  const coneGeo = new THREE.BufferGeometry();
  const conePos = new Float32Array(count * CONE_VERTS * 3);
  const coneCol = new Float32Array(count * CONE_VERTS * 4);
  const coneIdx = [];
  for (let i = 0; i < count; i += 1) {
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
  coneMesh.frustumCulled = false;
  coneMesh.renderOrder = 2;
  group.add(coneMesh);

  // ---- sentries ----
  const fallback = [{ x: 6, z: 0 }, { x: 0, z: 6 }, { x: -6, z: 0 }, { x: 0, z: -6 }];
  const routes = (world.patrolRoutes || []).filter((r) => r && r.length > 0);
  if (routes.length === 0) routes.push(fallback);

  const list = [];
  for (let i = 0; i < count; i += 1) {
    const route = routes[i % routes.length];
    const lap = Math.floor(i / routes.length);
    const start = (lap * Math.max(1, Math.floor(route.length / 2))) % route.length;
    const wp = (start + 1) % route.length;
    const p = route[start], q = route[wp];
    list.push({
      position: new THREE.Vector3(p.x, world.heightAt(p.x, p.z) + HOVER, p.z),
      state: 'patrol',
      yaw: route.length > 1 ? yawTo(q.x - p.x, q.z - p.z) : rng() * Math.PI * 2,
      detection: 0,
      charging: false,
      route, wp, ret: null,
      vx: 0, vz: 0, vy: 0,
      pauseT: 0, pauseLen: 1, sweepT: 0, baseYaw: 0,
      legT: 0, legMax: 30,
      lastX: p.x, lastZ: p.z, originX: p.x, originZ: p.z,
      lostT: 0, searchT: 0, lookT: 0, arrived: false,
      stunT: 0, zapCd: 0, windT: 0, aimX: 0, aimY: 0, aimZ: 0,
      side: i % 2 === 0 ? 1 : -1,
      // visuals
      phase: rng() * Math.PI * 2, col: colors.patrol.clone(), bodyCol: colors.body.clone(),
      coneR: S.VIEW_RANGE, coneHalf: S.VIEW_HALF_ANGLE, gauge: 0, droop: 0, lean: 0, roll: 0,
      boltT: 0, boltTo: new THREE.Vector3(), sparkT: 0
    });
  }

  const sparks = [];
  for (let i = 0; i < SPARKS; i += 1) sparks.push({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0 });
  let sparkNext = 0;

  // Visual-only randomness, kept apart from the seeded simulation rng.
  let vseed = 0x9e3779b9;
  const vrand = () => { vseed = (Math.imul(vseed, 1664525) + 1013904223) >>> 0; return vseed / 4294967296; };

  const emitSparks = (x, y, z, n, power) => {
    for (let i = 0; i < n; i += 1) {
      const sp = sparks[sparkNext];
      sparkNext = (sparkNext + 1) % SPARKS;
      const a = vrand() * Math.PI * 2, h = power * (0.4 + vrand() * 0.6);
      sp.x = x; sp.y = y; sp.z = z;
      sp.vx = Math.cos(a) * h; sp.vz = Math.sin(a) * h; sp.vy = power * (0.5 + vrand());
      sp.life = 0.35 + vrand() * 0.45;
    }
  };

  const depthAt = (x, z) => world.seaLevel - world.heightAt(x, z);
  const here = (s) => ({ x: s.position.x, z: s.position.z });

  const startLeg = (s) => {
    const t = s.route[s.wp];
    s.legT = 0;
    s.legMax = Math.hypot(t.x - s.position.x, t.z - s.position.z) / S.PATROL_SPEED * 2.5 + 4;
  };
  const advance = (s) => { s.wp = (s.wp + 1) % s.route.length; startLeg(s); };
  startLegAll();
  function startLegAll() { for (const s of list) startLeg(s); }

  const toPatrol = (s) => {
    s.state = 'patrol';
    s.detection = 0;
    s.pauseT = 0;
    s.windT = 0;
    s.charging = false;
    const n = nearestOnRoute(s.route, s.position.x, s.position.z);
    s.ret = { x: n.x, z: n.z };
    s.wp = n.next;
    s.legT = 0;
    s.legMax = Math.hypot(n.x - s.position.x, n.z - s.position.z) / S.PATROL_SPEED * 2.5 + 6;
  };

  // ---- senses ----
  const sn = { any: false, seen: false, d: 0, f: 0 };
  const viewRange = (s, player) => {
    const alerted = s.state === 'chase' || s.state === 'search';
    return S.VIEW_RANGE * (player && player.crouching ? S.CROUCH_RANGE_FACTOR : 1)
      * (player && player.swimming ? SWIM_RANGE_FACTOR : 1) * (alerted ? ALERT_RANGE : 1);
  };
  const viewHalf = (s) => S.VIEW_HALF_ANGLE * (s.state === 'chase' || s.state === 'search' ? ALERT_ANGLE : 1);

  const sense = (s, player) => {
    sn.any = false; sn.seen = false; sn.f = 0;
    const px = player.position.x, pz = player.position.z;
    const dx = px - s.position.x, dz = pz - s.position.z;
    const d = Math.hypot(dx, dz);
    sn.d = d;
    if (!(player.hp > 0)) return sn;
    const range = viewRange(s, player);
    if (d <= range && (d < 0.05 || Math.abs(angleDelta(s.yaw, yawTo(dx, dz))) <= viewHalf(s))) {
      const chest = player.position.y + (player.swimming ? 1.5 : player.crouching ? 0.7 : 1.2);
      if (world.lineOfSight(s.position.x, s.position.y, s.position.z, px, chest, pz)) {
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
  const sepX = new Float32Array(count), sepZ = new Float32Array(count);
  const computeSeparation = () => {
    sepX.fill(0); sepZ.fill(0);
    for (let i = 0; i < count; i += 1) {
      const a = list[i];
      if (a.state === 'shorted') continue;
      for (let j = i + 1; j < count; j += 1) {
        const b = list[j];
        if (b.state === 'shorted') continue;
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
    const k = damp(ACCEL, dt);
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
    if (sn.any) s.detection = Math.min(1, s.detection + sn.f * scale / S.DETECT_SECONDS * dt);
    else s.detection = Math.max(0, s.detection - DRAIN * dt);
  };

  const short = (s) => {
    s.state = 'shorted';
    s.detection = 0; s.windT = 0; s.charging = false; s.boltT = 0;
    s.vx = 0; s.vz = 0; s.vy = 0;
    s.sparkT = 1.6;
    emitSparks(s.position.x, s.position.y, s.position.z, 16, 5);
    bus.emit('sentry-shorted', here(s));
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
    if (hit) player.damage(S.ZAP_DAMAGE, s.position.x, s.position.z);
  };

  // ---- per-state behaviour ----
  const patrol = (s, i, player, dt) => {
    meter(s, dt, 1);
    if (sn.any && s.detection >= SUSPICIOUS_AT) {
      s.state = 'suspicious';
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
    move(s, i, target.x, target.z, blocked ? 0 : S.PATROL_SPEED * align, dt, false);
  };

  const suspicious = (s, i, player, dt) => {
    meter(s, dt, 1);
    if (sn.any) { s.lastX = player.position.x; s.lastZ = player.position.z; }
    if (s.detection >= 1) {
      s.state = 'chase';
      s.lostT = 0;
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
    move(s, i, s.lastX, s.lastZ, d > SUS_STOP && leash < SUS_LEASH ? S.PATROL_SPEED * 0.75 : 0, dt, false);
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
    } else if (s.zapCd <= 0 && sn.any && sn.d <= S.ZAP_RANGE) {
      s.windT = ZAP_WINDUP;
      s.charging = true;
      s.aimX = player.position.x; s.aimZ = player.position.z;
    }
    if (s.lostT >= S.LOSE_SECONDS) {
      s.state = 'search';
      s.detection = 0.5;
      s.searchT = 0; s.lookT = 0; s.arrived = false;
      s.windT = 0; s.charging = false;
      bus.emit('lost', here(s));
      move(s, i, 0, 0, 0, dt, false);
      return;
    }
    const dx = s.lastX - s.position.x, dz = s.lastZ - s.position.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.3) turn(s, yawTo(dx, dz), 7, dt);
    else if (!sn.any) s.yaw += 1.5 * dt;
    const hold = sn.any ? S.ZAP_RANGE * HOLD_RANGE : 0.4;
    let speed = Math.min(S.CHASE_SPEED, Math.max(0, d - hold) * 5);
    if (s.windT > 0) speed *= 0.2;
    move(s, i, s.lastX, s.lastZ, speed, dt, CHASE_INTO_WATER);
  };

  const search = (s, i, player, dt) => {
    if (sn.any) {
      s.detection = Math.min(1, s.detection + sn.f * 1.5 / S.DETECT_SECONDS * dt);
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
    move(s, i, s.lastX, s.lastZ, S.PATROL_SPEED * 1.6, dt, false);
  };

  // ---- visuals ----
  const mtx = new THREE.Matrix4(), mtx2 = new THREE.Matrix4();
  const quat = new THREE.Quaternion(), quat2 = new THREE.Quaternion();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const vPos = new THREE.Vector3(), vScale = new THREE.Vector3(), vA = new THREE.Vector3(), vB = new THREE.Vector3();
  const vDir = new THREE.Vector3(), zAxis = new THREE.Vector3(0, 0, 1), one = new THREE.Vector3(1, 1, 1);
  const tmpCol = new THREE.Color();
  const zero = new THREE.Matrix4().makeScale(0, 0, 0);
  let clock = 0;

  const draw = (dt, player) => {
    clock += dt;
    const sea = world.seaLevel;
    for (let i = 0; i < count; i += 1) {
      const s = list[i];
      const stunned = s.state === 'stunned', dead = s.state === 'shorted';
      const flicker = stunned ? (Math.sin(clock * 37 + s.phase) * Math.sin(clock * 11.3 + s.phase * 2) > 0.1 ? 1 : 0) : 1;

      // state colour
      let target = colors.patrol;
      if (s.state === 'chase') target = colors.alert;
      else if (s.state === 'suspicious' || s.state === 'search') target = colors.suspicious;
      else if (stunned) target = flicker ? colors.patrol : colors.dark;
      else if (dead) target = colors.husk;
      s.col.lerp(target, stunned ? 1 : damp(12, dt));
      s.bodyCol.lerp(dead ? colors.husk : colors.body, damp(3, dt));

      // body
      const speed = Math.hypot(s.vx, s.vz);
      s.droop = lerp(s.droop, stunned ? 1 : 0, damp(6, dt));
      s.lean = lerp(s.lean, dead ? 0.35 : clamp(speed / S.CHASE_SPEED, 0, 1) * 0.3 + s.droop * 0.5, damp(6, dt));
      s.roll = lerp(s.roll, dead ? 1.1 : s.droop * 0.3 * Math.sin(clock * 3 + s.phase), damp(4, dt));
      const bob = dead ? 0 : Math.sin(clock * 2.1 + s.phase) * 0.12 * (1 - s.droop);
      euler.set(-s.lean, s.yaw, s.roll);
      quat.setFromEuler(euler);
      vPos.set(s.position.x, s.position.y + bob - s.droop * 0.7, s.position.z);
      mtx.compose(vPos, quat, one);
      bodyMesh.setMatrixAt(i, mtx);
      darkMesh.setMatrixAt(i, mtx);
      bodyMesh.setColorAt(i, s.bodyCol);

      // eye: flares white while charging a zap
      const charge = s.windT > 0 ? 1 - s.windT / ZAP_WINDUP : 0;
      const eyeS = dead ? 0.7 : 1 + charge * 1.3 + (s.state === 'chase' ? 0.15 * Math.sin(clock * 14) : 0);
      vA.set(0, 0, -0.55).applyQuaternion(quat).add(vPos);
      vScale.setScalar(eyeS);
      mtx2.compose(vA, quat, vScale);
      eyeMesh.setMatrixAt(i, mtx2);
      tmpCol.copy(s.col).lerp(colors.hot, charge);
      eyeMesh.setColorAt(i, tmpCol);

      // detection gauge above the drone
      const show = !stunned && !dead && (s.detection > 0.01 || s.state !== 'patrol');
      s.gauge = lerp(s.gauge, show ? 1 : 0, damp(10, dt));
      if (s.gauge < 0.02) {
        gaugeBgMesh.setMatrixAt(i, zero); gaugeMesh.setMatrixAt(i, zero); capMesh.setMatrixAt(i, zero);
      } else {
        const g = s.gauge;
        vA.set(vPos.x, vPos.y + 1.15, vPos.z);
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

      // zap bolt
      const bBase = i * BOLT_SEGS;
      if (s.boltT > 0) {
        s.boltT -= dt;
        vA.set(0, 0, -0.6).applyQuaternion(quat).add(vPos);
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

      // sparks: a burst while shorting out, a trickle while stunned
      if (s.sparkT > 0) {
        s.sparkT -= dt;
        if (vrand() < dt * 28) emitSparks(vPos.x, vPos.y, vPos.z, 1, 3.5);
      } else if (stunned && vrand() < dt * 6) emitSparks(vPos.x, vPos.y, vPos.z, 1, 2.2);

      // vision cone draped on the ground (or the sea surface)
      const wantR = stunned || dead ? 0 : viewRange(s, player);
      s.coneR = lerp(s.coneR, wantR, damp(8, dt));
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

    for (let i = 0; i < SPARKS; i += 1) {
      const sp = sparks[i];
      if (sp.life <= 0) { sparkMesh.setMatrixAt(i, zero); continue; }
      sp.life -= dt;
      sp.vy -= 14 * dt;
      sp.x += sp.vx * dt; sp.y += sp.vy * dt; sp.z += sp.vz * dt;
      vPos.set(sp.x, sp.y, sp.z);
      vScale.setScalar(clamp(sp.life * 3, 0, 1));
      euler.set(sp.life * 20, sp.life * 13, 0);
      mtx2.compose(vPos, quat2.setFromEuler(euler), vScale);
      sparkMesh.setMatrixAt(i, mtx2);
    }

    for (const mesh of [bodyMesh, darkMesh, eyeMesh, gaugeBgMesh, gaugeMesh, capMesh, boltMesh, sparkMesh]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    coneGeo.attributes.position.needsUpdate = true;
    coneGeo.attributes.color.needsUpdate = true;
  };

  // ---- public ----
  let disposed = false;
  const api = {
    list,
    alertLevel: 0,

    update(dt, player) {
      if (disposed || !(dt > 0)) return;
      dt = Math.min(dt, 0.05);
      computeSeparation();
      let alert = 0;
      for (let i = 0; i < count; i += 1) {
        const s = list[i];
        if (s.state === 'shorted') {
          const floor = world.heightAt(s.position.x, s.position.z) + 0.3;
          if (s.position.y > floor) {
            s.vy -= 12 * dt;
            s.position.y = Math.max(floor, s.position.y + s.vy * dt);
          }
          continue;
        }
        if (depthAt(s.position.x, s.position.z) > S.SHORT_DEPTH) { short(s); continue; }
        if (s.state === 'stunned') {
          s.stunT -= dt;
          s.vx = 0; s.vz = 0;
          if (s.stunT <= 0) toPatrol(s);
          continue;
        }
        sense(s, player);
        if (s.state === 'patrol') patrol(s, i, player, dt);
        else if (s.state === 'suspicious') suspicious(s, i, player, dt);
        else if (s.state === 'chase') chase(s, i, player, dt);
        else search(s, i, player, dt);

        const hover = world.heightAt(s.position.x, s.position.z) + HOVER;
        s.position.y = lerp(s.position.y, hover, damp(6, dt));
        if (s.state === 'chase') alert = 1;
        else if (s.state === 'search') alert = Math.max(alert, 0.6);
        else if (s.state === 'suspicious') alert = Math.max(alert, 0.5);
      }
      api.alertLevel = clamp(lerp(api.alertLevel, alert, damp(alert > api.alertLevel ? 5 : 1.6, dt)), 0, 1);
      if (Math.abs(api.alertLevel - alert) < 0.002) api.alertLevel = alert;
      draw(dt, player);
    },

    stunNear(x, z, radius, seconds) {
      let n = 0;
      for (const s of list) {
        if (s.state === 'shorted') continue;
        if (Math.hypot(s.position.x - x, s.position.z - z) > radius) continue;
        s.state = 'stunned';
        s.stunT = Math.max(s.stunT, seconds);
        s.detection = 0;
        s.windT = 0; s.charging = false;
        s.vx = 0; s.vz = 0;
        n += 1;
      }
      return n;
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      scene.remove(group);
      for (const mesh of [bodyMesh, darkMesh, eyeMesh, gaugeBgMesh, gaugeMesh, capMesh, boltMesh, sparkMesh]) {
        group.remove(mesh);
        mesh.dispose();
      }
      group.remove(coneMesh);
      for (const g of [bodyGeo, darkGeo, eyeGeo, gaugeGeo, capGeo, boltGeo, sparkGeo, coneGeo]) g.dispose();
      for (const m of [bodyMat, darkMat, eyeMat, gaugeBgMat, gaugeMat, boltMat, sparkMat, coneMat]) m.dispose();
    }
  };

  // Give every instance a colour and a matrix before the first frame is drawn.
  for (let i = 0; i < count; i += 1) {
    bodyMesh.setColorAt(i, colors.body);
    eyeMesh.setColorAt(i, colors.patrol);
    gaugeMesh.setColorAt(i, colors.patrol);
    capMesh.setColorAt(i, colors.patrol);
  }
  draw(1e-4, null);

  return api;
}
