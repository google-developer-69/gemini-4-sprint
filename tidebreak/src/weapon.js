// The pulse pistol: hitscan shots through the crosshair, ammunition and reloads, aim assist, and
// the tracer, muzzle flash and impact sparks. Runs headless so the merge test can step it in Node.
import * as THREE from 'three';
import { CFG, PALETTE, WEAPON, difficultyById } from './config.js';
import { clamp, lerp, damp, mulberry32 } from './util.js';

const W = WEAPON;
const MAX_DT = 0.05;

// Feel. The design numbers are in WEAPON; these shape how they are applied and shown.
const BLOOM_TAU = 0.115;          // seconds: bloom falls to about 5% in 0.35 s
const BLOOM_MAX = 4;              // shots of bloom that can pile up
const CROUCH_SPREAD = 0.8;        // a crouch steadies the hip
const AIR_SPREAD = 0.012;         // radians added while off the ground
const AIM_RECOIL = 0.7;           // share of the kick felt while aiming
const RECOIL_YAW = 0.4;           // sideways kick, as a share of RECOIL_PITCH, random left or right
const DRY_INTERVAL = 0.4;         // seconds between dry clicks while the trigger is held
const CLEAR_AHEAD = 0.35;         // a shot starts this far beyond the player, measured along the aim
const CHEST = 1.2;                // height on the player the above is measured from
const STEP = 0.6;                 // metres between terrain samples along a shot
const OBSTACLE_HEIGHT = 3;        // obstacles block as cylinders this tall (the world's own rule)
const MAGNET_DEPTH = 0.5;         // a bent shot lands this share of the radius in from the centre line
const FRICTION_MARGIN = 0.35;     // friction also holds this share of the assist cone around a target
const FRICTION_EASE = 18;
const TRACER_SECONDS = 0.08, FLASH_SECONDS = 0.05, SPARK_SECONDS = 0.32;
const TRACERS = 6, SPARKS = 5, SPARK_POINTS = 10;
const TRACER_WIDTH = 0.035;
const MUZZLE_AIM_WEIGHT = 0.6;    // below this the gun is still coming up: start the tracer at the hip

const SPARK_KINDS = {
  sentry: { color: PALETTE.sentryEye, speed: 5, size: 0.1, flash: 0.32, gravity: 6 },
  weak: { color: PALETTE.suspicious, speed: 8, size: 0.14, flash: 0.6, gravity: 4 },
  ground: { color: PALETTE.sand, speed: 3, size: 0.08, flash: 0.16, gravity: 12 }
};

export function createWeapon({ scene, camera, world, player, enemies, input, bus, difficulty }) {
  const diff = difficulty || difficultyById();
  const assist = clamp(Number.isFinite(diff.aimAssist) ? diff.aimAssist : 0, 0, 1);
  const infinite = !!diff.infiniteAmmo;
  const emit = (name, data) => { if (bus) bus.emit(name, data); };
  const rng = mulberry32(0x7143);
  const H = (x, z) => world.heightAt(x, z);

  let mag = W.MAG;
  let reserve = infinite ? Infinity : Math.max(0, Math.floor(Number.isFinite(diff.startReserve) ? diff.startReserve : 0));
  let reloadT = -1;               // seconds into a reload, or -1
  let cooldown = 0, bloom = 0, spread = W.SPREAD_HIP, onTarget = false, friction = 1, disposed = false;
  const stats = { shots: 0, hits: 0, weak: 0, kills: 0 };

  // Scratch vectors: nothing is allocated per frame or per shot.
  const origin = new THREE.Vector3(), aim = new THREE.Vector3(), dir = new THREE.Vector3();
  const right = new THREE.Vector3(), up = new THREE.Vector3(), tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3();
  const hitPoint = new THREE.Vector3(), muzzlePoint = new THREE.Vector3();
  const found = { target: null, t: Infinity, weak: false };

  // ---------- effects: pooled, unlit, added to one group ----------
  const group = new THREE.Group();
  group.name = 'weapon';
  scene.add(group);
  const additive = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, toneMapped: false };
  const hot = new THREE.Color(PALETTE.sentryEye).lerp(new THREE.Color(PALETTE.foam), 0.55);
  const tracerGeo = new THREE.CylinderGeometry(1, 0.35, 1, 5, 1, true);   // thick at the hit, thin at the gun
  tracerGeo.rotateX(Math.PI / 2);                                         // length along +Z, so lookAt aims it
  const flashGeo = new THREE.IcosahedronGeometry(1, 1);
  const geometries = [tracerGeo, flashGeo], materials = [];
  const material = (make) => { const m = make(); materials.push(m); return m; };

  const tracers = [];
  for (let i = 0; i < TRACERS; i += 1) {
    const mesh = new THREE.Mesh(tracerGeo, material(() => new THREE.MeshBasicMaterial({ ...additive, color: hot, side: THREE.DoubleSide })));
    mesh.visible = false; mesh.frustumCulled = false;
    group.add(mesh);
    tracers.push({ mesh, t: 0 });
  }
  const flash = { mesh: new THREE.Mesh(flashGeo, material(() => new THREE.MeshBasicMaterial({ ...additive, color: hot }))), t: 0 };
  flash.mesh.visible = false; flash.mesh.frustumCulled = false;
  group.add(flash.mesh);

  const sparks = [];
  for (let i = 0; i < SPARKS; i += 1) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SPARK_POINTS * 3), 3));
    geometries.push(geo);
    const points = new THREE.Points(geo, material(() => new THREE.PointsMaterial({ ...additive, size: 0.1, sizeAttenuation: true })));
    const glow = new THREE.Mesh(flashGeo, material(() => new THREE.MeshBasicMaterial({ ...additive })));
    points.visible = false; glow.visible = false; points.frustumCulled = false; glow.frustumCulled = false;
    group.add(points); group.add(glow);
    sparks.push({ points, glow, t: 0, kind: SPARK_KINDS.ground, vel: new Float32Array(SPARK_POINTS * 3) });
  }
  let nextTracer = 0, nextSpark = 0;

  function showTracer(from, to) {
    const tr = tracers[nextTracer];
    nextTracer = (nextTracer + 1) % TRACERS;
    const len = from.distanceTo(to);
    if (!(len > 0.05)) return;
    tr.t = TRACER_SECONDS;
    tr.mesh.position.copy(from).add(to).multiplyScalar(0.5);
    tr.mesh.lookAt(to);
    tr.mesh.scale.set(TRACER_WIDTH, TRACER_WIDTH, len);
    tr.mesh.material.opacity = 1;
    tr.mesh.visible = true;
  }

  function showFlash(at) {
    flash.t = FLASH_SECONDS;
    flash.mesh.position.copy(at);
    flash.mesh.rotation.set(rng() * 6.28, rng() * 6.28, 0);
    flash.mesh.scale.setScalar(0.11);
    flash.mesh.material.opacity = 1;
    flash.mesh.visible = true;
  }

  /** A burst at `at`, thrown back along the shot (nx, ny, nz points from the impact to the shooter). */
  function showSpark(at, kindName, nx, ny, nz) {
    const s = sparks[nextSpark];
    nextSpark = (nextSpark + 1) % SPARKS;
    const kind = SPARK_KINDS[kindName] || SPARK_KINDS.ground;
    s.kind = kind; s.t = SPARK_SECONDS;
    const pos = s.points.geometry.attributes.position;
    for (let i = 0; i < SPARK_POINTS; i += 1) {
      pos.setXYZ(i, at.x, at.y, at.z);
      const v = kind.speed * (0.4 + 0.6 * rng());
      s.vel[i * 3] = (nx * 0.6 + (rng() - 0.5) * 1.5) * v;
      s.vel[i * 3 + 1] = (ny * 0.6 + rng() * 0.9) * v;
      s.vel[i * 3 + 2] = (nz * 0.6 + (rng() - 0.5) * 1.5) * v;
    }
    pos.needsUpdate = true;
    s.points.material.color.setHex(kind.color);
    s.points.material.size = kind.size;
    s.points.material.opacity = 1;
    s.points.visible = true;
    s.glow.material.color.setHex(kind.color);
    s.glow.material.opacity = 1;
    s.glow.position.copy(at);
    s.glow.scale.setScalar(kind.flash * 0.5);
    s.glow.visible = true;
  }

  function updateEffects(dt) {
    for (const tr of tracers) {
      if (tr.t <= 0) continue;
      tr.t -= dt;
      if (tr.t <= 0) { tr.mesh.visible = false; continue; }
      const k = tr.t / TRACER_SECONDS;
      tr.mesh.material.opacity = k;
      tr.mesh.scale.x = tr.mesh.scale.y = TRACER_WIDTH * (0.35 + 0.65 * k);
    }
    if (flash.t > 0) {
      flash.t -= dt;
      if (flash.t <= 0) flash.mesh.visible = false;
      else { const k = flash.t / FLASH_SECONDS; flash.mesh.material.opacity = k; flash.mesh.scale.setScalar(0.11 + 0.1 * (1 - k)); }
    }
    for (const s of sparks) {
      if (s.t <= 0) continue;
      s.t -= dt;
      if (s.t <= 0) { s.points.visible = false; s.glow.visible = false; continue; }
      const k = s.t / SPARK_SECONDS, pos = s.points.geometry.attributes.position, a = pos.array;
      for (let i = 0; i < SPARK_POINTS * 3; i += 3) {
        s.vel[i + 1] -= s.kind.gravity * dt;
        a[i] += s.vel[i] * dt; a[i + 1] += s.vel[i + 1] * dt; a[i + 2] += s.vel[i + 2] * dt;
      }
      pos.needsUpdate = true;
      s.points.material.opacity = k;
      const g = Math.max(0, (k - 0.6) / 0.4);                 // the glow is only the first instant
      s.glow.visible = g > 0;
      s.glow.material.opacity = g;
      s.glow.scale.setScalar(s.kind.flash * (1.2 - 0.7 * g));
    }
  }

  // ---------- geometry of a shot ----------
  /** Entry distance of a ray into a sphere, or -1. A ray that starts inside enters at 0. */
  function raySphere(o, d, c, r) {
    const ox = o.x - c.x, oy = o.y - c.y, oz = o.z - c.z;
    const b = ox * d.x + oy * d.y + oz * d.z, cc = ox * ox + oy * oy + oz * oz - r * r;
    const disc = b * b - cc;
    if (disc < 0) return -1;
    const root = Math.sqrt(disc), t1 = -b + root;
    if (t1 < 0) return -1;
    return Math.max(0, -b - root);
  }

  /** How far along the aim the shot starts: just past the player, so nothing behind them is hit. */
  function clearDistance(o, d) {
    const p = player.position;
    return Math.max(0, (p.x - o.x) * d.x + (p.y + CHEST - o.y) * d.y + (p.z - o.z) * d.z) + CLEAR_AHEAD;
  }

  /** Distance at which terrain, the sea or an obstacle stops a ray between t0 and t1, or Infinity. */
  function blockedAt(o, d, t0, t1) {
    let best = Infinity;
    const sea = Number.isFinite(world.seaLevel) ? world.seaLevel : -Infinity;
    const under = (t) => { const y = o.y + d.y * t; return y < H(o.x + d.x * t, o.z + d.z * t) || y < sea; };
    if (under(t0)) return t0;
    let prev = t0;
    for (let t = t0 + STEP; prev < t1; t += STEP) {
      const at = Math.min(t, t1);
      if (under(at)) {
        let lo = prev, hi = at;
        for (let i = 0; i < 6; i += 1) { const mid = (lo + hi) / 2; if (under(mid)) hi = mid; else lo = mid; }
        best = hi;
        break;
      }
      prev = at;
    }
    const obstacles = world.obstacles;
    const a = d.x * d.x + d.z * d.z;
    if (obstacles && a > 1e-9) {
      for (let i = 0; i < obstacles.length; i += 1) {
        const ob = obstacles[i];
        const ox = o.x - ob.x, oz = o.z - ob.z;
        const b = ox * d.x + oz * d.z, c = ox * ox + oz * oz - ob.r * ob.r;
        const disc = b * b - a * c;
        if (disc < 0) continue;
        const root = Math.sqrt(disc), exit = (-b + root) / a;
        if (exit < t0) continue;
        const enter = Math.max(t0, (-b - root) / a);
        if (enter >= best || enter > t1) continue;
        const base = H(ob.x, ob.z), top = base + OBSTACLE_HEIGHT;
        const y = o.y + d.y * enter;
        if (y <= top) { if (y >= base - 2) best = enter; continue; }
        if (d.y < 0) { const cross = (top - o.y) / d.y; if (cross <= exit && cross < best && cross <= t1) best = cross; }
      }
    }
    return best;
  }

  /** The world's own line-of-sight rule, from where the shot starts to a point on a target. */
  function sightTo(o, d, t0, t) {
    if (typeof world.lineOfSight !== 'function') return true;
    const back = Math.max(t0, t - 0.05);
    return world.lineOfSight(o.x + d.x * t0, o.y + d.y * t0, o.z + d.z * t0, o.x + d.x * back, o.y + d.y * back, o.z + d.z * back);
  }

  /** Nearest target the ray enters between t0 and tMax, into `found`. The eye counts when it is in front. */
  function castTargets(o, d, t0, tMax, list) {
    found.target = null; found.t = Infinity; found.weak = false;
    for (let i = 0; i < list.length; i += 1) {
      const tg = list[i];
      let tb = raySphere(o, d, tg.position, tg.radius);
      let te = tg.eye ? raySphere(o, d, tg.eye, tg.eyeRadius || 0) : -1;
      if (tb >= 0 && tb < t0) tb = -1;                         // the player stands between: not a hit
      if (te >= 0 && te < t0) te = -1;
      if (tb < 0 && te < 0) continue;
      const weak = te >= 0 && (tb < 0 || te <= tb + (tg.eyeRadius || 0));
      const t = tb < 0 ? te : te < 0 ? tb : Math.min(tb, te);
      if (t <= tMax && t < found.t) { found.target = tg; found.t = t; found.weak = weak; }
    }
    return found.target;
  }

  /** Angle between the ray and the nearest edge of a target (0 when the ray is on it), or Infinity. */
  function edgeAngle(o, d, tg, t0) {
    tmp.copy(tg.position).sub(o);
    const dist = tmp.length();
    if (dist < t0 || dist - tg.radius > W.RANGE || dist < 1e-3) return Infinity;
    const cos = clamp(tmp.dot(d) / dist, -1, 1);
    if (cos <= 0) return Infinity;
    return Math.max(0, Math.acos(cos) - Math.asin(clamp(tg.radius / dist, 0, 1)));
  }

  // ---------- firing ----------
  function startReload() {
    if (infinite || reloadT >= 0 || mag >= W.MAG || !(reserve > 0)) return false;
    reloadT = 0;
    emit('reload-start', { mag, reserve });
    return true;
  }

  function finishReload() {
    const take = Math.min(W.MAG - mag, reserve);
    mag += take; reserve -= take;
    reloadT = -1;
    emit('reload-done', { mag, reserve });
  }

  function currentSpread(aiming) {
    const v = player.velocity, speed = v ? Math.hypot(v.x, v.z) : 0;
    let base = aiming ? W.SPREAD_AIM : W.SPREAD_HIP * (player.crouching ? CROUCH_SPREAD : 1);
    base += W.SPREAD_MOVE * clamp(speed / CFG.PLAYER.SPRINT, 0, 1);
    if (player.grounded === false && !player.swimming) base += AIR_SPREAD;
    return base + bloom;
  }

  function muzzleInto(out) {
    const ch = player.character;
    if (ch && ch.muzzle && ch.gunDrawn !== false && !(ch.aimWeight < MUZZLE_AIM_WEIGHT)) {
      ch.muzzle.updateWorldMatrix(true, false);
      out.setFromMatrixPosition(ch.muzzle.matrixWorld);
      if (Number.isFinite(out.x + out.y + out.z)) return out;
    }
    // The gun is still coming up (or there is no body, in tests): start beside the right hip, out front.
    const yaw = Number.isFinite(player.camYaw) ? player.camYaw : 0, sin = Math.sin(yaw), cos = Math.cos(yaw);
    return out.set(player.position.x + cos * 0.28 - sin * 0.55, player.position.y + 1.32, player.position.z - sin * 0.28 - cos * 0.55);
  }

  function shoot(aiming) {
    // A point picked evenly inside the spread cone around the crosshair.
    const ang = spread * Math.sqrt(rng()), turn = rng() * Math.PI * 2;
    up.set(0, 1, 0);
    right.crossVectors(aim, up);
    if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
    right.normalize();
    up.crossVectors(right, aim).normalize();
    const off = Math.tan(ang);
    dir.copy(aim).addScaledVector(right, Math.cos(turn) * off).addScaledVector(up, Math.sin(turn) * off).normalize();

    const t0 = clearDistance(origin, dir);
    const list = enemies && typeof enemies.targets === 'function' ? enemies.targets() : [];
    let wall = Math.min(W.RANGE, blockedAt(origin, dir, t0, W.RANGE));
    let target = castTargets(origin, dir, t0, wall, list);
    if (target && !sightTo(origin, dir, t0, found.t)) target = null;

    if (!target && assist > 0) {
      // Bullet magnetism: a near miss is bent onto the closest target inside the assist cone.
      const cone = W.ASSIST_CONE * assist;
      let pick = null, least = cone;
      for (let i = 0; i < list.length; i += 1) {
        const e = edgeAngle(origin, dir, list[i], t0);
        if (e <= least) { least = e; pick = list[i]; }
      }
      if (pick) {
        tmp2.copy(pick.position).sub(origin);
        const dist = tmp2.length();
        tmp2.multiplyScalar(1 / dist);
        const full = Math.acos(clamp(tmp2.dot(dir), -1, 1)), keep = MAGNET_DEPTH * Math.asin(clamp(pick.radius / dist, 0, 1));
        if (full > 1e-6) tmp2.lerp(dir, clamp(keep / full, 0, 1)).normalize();   // stop short of the centre: a body hit
        const t0b = clearDistance(origin, tmp2);
        const wallB = Math.min(W.RANGE, blockedAt(origin, tmp2, t0b, W.RANGE));
        const tb = raySphere(origin, tmp2, pick.position, pick.radius);
        if (tb >= t0b && tb <= wallB && sightTo(origin, tmp2, t0b, tb)) {
          dir.copy(tmp2);
          wall = wallB;
          const te = pick.eye ? raySphere(origin, dir, pick.eye, pick.eyeRadius || 0) : -1;
          found.target = pick; found.t = te >= t0b && te < tb ? te : tb; found.weak = te >= t0b && te <= tb + (pick.eyeRadius || 0);
          target = pick;
        }
      }
    }

    if (!infinite) mag -= 1;
    stats.shots += 1;
    bloom = Math.min(bloom + W.SPREAD_PER_SHOT, W.SPREAD_PER_SHOT * BLOOM_MAX);
    cooldown = (cooldown > -MAX_DT ? cooldown : 0) + W.FIRE_INTERVAL;   // carry the remainder: the rate stays exact

    if (typeof player.setFiring === 'function') player.setFiring();
    if (typeof player.addRecoil === 'function') {
      const k = aiming ? AIM_RECOIL : 1;
      player.addRecoil(W.RECOIL_PITCH * k, (rng() - 0.5) * 2 * RECOIL_YAW * W.RECOIL_PITCH * k);
    }
    const px = player.position.x, pz = player.position.z;
    if (enemies && typeof enemies.hear === 'function') enemies.hear(px, pz, W.SHOT_HEAR_RANGE);
    emit('shot', { x: px, z: pz });

    muzzleInto(muzzlePoint);
    showFlash(muzzlePoint);
    if (target) {
      const weak = found.weak;
      hitPoint.copy(origin).addScaledVector(dir, found.t);
      const result = (enemies && typeof enemies.hit === 'function'
        ? enemies.hit(target.id, weak ? W.DAMAGE * W.WEAK_MULT : W.DAMAGE, { weak, fromX: px, fromZ: pz }) : null) || {};
      const killed = !!result.killed;
      stats.hits += 1; if (weak) stats.weak += 1; if (killed) stats.kills += 1;
      showSpark(hitPoint, weak ? 'weak' : 'sentry', -dir.x, -dir.y, -dir.z);
      emit('shot-hit', { weak, killed, x: hitPoint.x, y: hitPoint.y, z: hitPoint.z, id: target.id });
    } else {
      hitPoint.copy(origin).addScaledVector(dir, wall);
      if (wall < W.RANGE) showSpark(hitPoint, 'ground', -dir.x * 0.3, 0.8, -dir.z * 0.3);
      emit('shot-miss', { x: hitPoint.x, y: hitPoint.y, z: hitPoint.z });
    }
    showTracer(muzzlePoint, hitPoint);
  }

  function update(dtRaw) {
    if (disposed) return;
    const dt = clamp(Number.isFinite(dtRaw) ? dtRaw : 0, 0, MAX_DT);
    if (dt <= 0) return;
    updateEffects(dt);
    bloom *= Math.exp(-dt / BLOOM_TAU);
    if (bloom < 1e-5) bloom = 0;
    cooldown = Math.max(-1, cooldown - dt);

    const able = player.hp > 0 && !player.swimming;
    if (!able) {
      // Dead or in the water: the gun is down and nothing below runs. A reload waits where it was.
      player.aiming = false;
      onTarget = false;
      friction = 1;
      spread = currentSpread(false);
      return;
    }
    const aiming = !!input.aim;
    player.aiming = aiming;
    spread = currentSpread(aiming);

    if (reloadT >= 0) {
      reloadT += dt;
      if (reloadT >= W.RELOAD_SECONDS) finishReload();
    } else if (input.reloadPressed) startReload();
    player.reloadProgress = reloadT >= 0 ? clamp(reloadT / W.RELOAD_SECONDS, 1e-3, 1) : 0;

    if (player.aimOrigin && player.aimDir) { origin.copy(player.aimOrigin); aim.copy(player.aimDir); }
    else { camera.getWorldPosition(origin); camera.getWorldDirection(aim); }
    if (aim.lengthSq() < 1e-8) aim.set(0, 0, -1);
    aim.normalize();

    // What the bare crosshair is on, for the interface and for aim-assist friction.
    const list = enemies && typeof enemies.targets === 'function' ? enemies.targets() : [];
    const t0 = clearDistance(origin, aim);
    onTarget = false;
    let nearTarget = false;
    if (list.length) {
      if (castTargets(origin, aim, t0, W.RANGE, list)) {
        const t = found.t;
        onTarget = blockedAt(origin, aim, t0, t) >= t && sightTo(origin, aim, t0, t);
      }
      if (assist > 0) {
        nearTarget = onTarget;
        const margin = W.ASSIST_CONE * assist * FRICTION_MARGIN;
        for (let i = 0; i < list.length && !nearTarget; i += 1) {
          if (edgeAngle(origin, aim, list[i], t0) > margin) continue;
          tmp.copy(list[i].position).sub(origin);
          const dist = tmp.length();
          tmp.multiplyScalar(1 / dist);
          nearTarget = blockedAt(origin, tmp, t0, dist - list[i].radius) >= dist - list[i].radius && sightTo(origin, tmp, t0, dist - list[i].radius);
        }
      }
    }
    friction = lerp(friction, nearTarget ? 1 - W.ASSIST_FRICTION * assist : 1, damp(FRICTION_EASE, dt));
    if (friction > 0.999) friction = 1;
    player.lookScale = friction;

    if ((input.fire || input.firePressed) && cooldown <= 0 && reloadT < 0) {
      if (infinite || mag > 0) shoot(aiming);
      else if (reserve > 0) startReload();
      else { cooldown = DRY_INTERVAL; emit('dry', {}); }
      spread = currentSpread(aiming);
    }
  }

  function addAmmo(rounds) {
    if (disposed || infinite || !(rounds > 0)) return 0;
    const n = Math.floor(rounds);
    reserve += n;
    return n;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    scene.remove(group);
    group.clear();
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    if (player) { player.aiming = false; player.lookScale = 1; player.reloadProgress = 0; }
  }

  return {
    get mag() { return mag; },
    get reserve() { return reserve; },
    get reloading() { return reloadT >= 0 ? clamp(reloadT / W.RELOAD_SECONDS, 1e-3, 1) : 0; },
    get spread() { return spread; },
    get onTarget() { return onTarget; },
    get infinite() { return infinite; },
    stats,
    update, addAmmo, dispose
  };
}
