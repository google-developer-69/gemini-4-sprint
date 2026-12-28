// The player: movement, collision, third-person camera and a procedural low-poly character.
// Runs headless (no window or document) so the merge test can step it in Node.
import * as THREE from 'three';
import { CFG, PALETTE } from './config.js';
import { clamp, lerp, damp, smoothstep, angleDelta, resolveCircles } from './util.js';

const P = CFG.PLAYER;

// Feel. Speeds and limits live in CFG.PLAYER; these only shape how they are reached.
const MAX_DT = 0.05;
const ACCEL = 55, FRICTION = 45;          // m/s^2 on the ground: snappy starts and stops
const AIR_ACCEL = 14, AIR_DRAG = 2;
const SWIM_ACCEL = 10, SWIM_DRAG = 6;
const COYOTE = 0.12, JUMP_BUFFER = 0.13;  // seconds
const SUBSTEP = 0.2;                      // metres per collision step, so nothing tunnels
const PROBE = P.RADIUS;                   // baseline for slope measurement
const STEP_UP = 0.6;                      // tallest ledge a single step may climb
const AIR_CLEAR = 0.3;                    // ground this far above airborne feet is a wall
const MANTLE = 1.6;                       // a swimmer can climb out onto ground this far above the feet
const FLOAT_DEPTH = 1.05;                 // feet sit this far under the surface while swimming
const SLIDE_SPEED = 7, SLIDE_ACCEL = 22;
const EXHAUST_RECOVER = 0.25, REGEN_DELAY = 0.6;
const WADE_SLOW = 0.3;
const STRIDE = { walk: 1.45, sprint: 2.0, crouch: 1.05, swim: 2.2 };
const TURN_RATE = 14;

const CAM_DIST = 4.4, CAM_SHOULDER = 0.65, CAM_RISE = 0.15;
const PITCH_MIN = -1.2, PITCH_MAX = 0.55, PITCH_START = -0.22;
const CAM_CLEAR = 0.35, CAM_MIN_FRAC = 0.12, FOV_KICK = 8;
const EYE_STAND = 1.55, EYE_CROUCH = 1.15, EYE_SWIM = 1.3;

const THIGH = 0.43, SHIN = 0.44, HIP_STAND = 0.86;

function buildCharacter() {
  const geos = [], mats = [];
  const material = (color) => {
    const m = new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.85, metalness: 0 });
    mats.push(m);
    return m;
  };
  const track = (g) => { geos.push(g); return g; };
  const box = (w, h, d) => track(new THREE.BoxGeometry(w, h, d));
  const mesh = (geo, mat, parent, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const group = (parent, x = 0, y = 0, z = 0) => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    parent.add(g);
    return g;
  };

  const light = material(PALETTE.player);
  const accent = material(PALETTE.playerAccent);

  // Built facing -Z (yaw 0). root sits at the feet, rig at the hips.
  const root = new THREE.Group();
  const rig = group(root, 0, HIP_STAND, 0);
  const torso = group(rig);
  const chest = mesh(box(0.46, 0.58, 0.26), light, torso, 0, 0.32, 0);
  mesh(box(0.48, 0.1, 0.28), accent, torso, 0, 0.05, 0);
  const head = group(torso, 0, 0.64, 0);
  mesh(box(0.3, 0.3, 0.3), light, head, 0, 0.17, 0);
  mesh(box(0.32, 0.07, 0.32), accent, head, 0, 0.24, 0);

  // Backpack: geometry is shifted so scaling grows it backwards and upwards from the back.
  const pack = group(torso, 0, 0.14, 0.13);
  const packGeo = box(0.36, 0.42, 0.2);
  packGeo.translate(0, 0.21, 0.1);
  const packBody = mesh(packGeo, accent, pack);
  const rollGeo = track(new THREE.CylinderGeometry(0.09, 0.09, 0.42, 6));
  rollGeo.rotateZ(Math.PI / 2);
  const roll = mesh(rollGeo, light, pack, 0, 0.5, 0.12);
  const pouchGeo = box(0.22, 0.2, 0.12);
  const pouch = mesh(pouchGeo, light, pack, 0, 0.14, 0.26);

  const upperArmGeo = box(0.12, 0.3, 0.12), foreArmGeo = box(0.11, 0.28, 0.11), handGeo = box(0.13, 0.1, 0.13);
  const thighGeo = box(0.17, THIGH, 0.18), shinGeo = box(0.15, 0.36, 0.16), bootGeo = box(0.17, 0.1, 0.26);

  const makeArm = (side) => {
    const shoulder = group(torso, side * 0.3, 0.55, 0);
    mesh(upperArmGeo, light, shoulder, 0, -0.15, 0);
    const elbow = group(shoulder, 0, -0.3, 0);
    mesh(foreArmGeo, light, elbow, 0, -0.14, 0);
    mesh(handGeo, accent, elbow, 0, -0.31, 0);
    return { shoulder, elbow };
  };
  const makeLeg = (side) => {
    const hip = group(rig, side * 0.12, 0, 0);
    mesh(thighGeo, accent, hip, 0, -THIGH / 2, 0);
    const knee = group(hip, 0, -THIGH, 0);
    mesh(shinGeo, accent, knee, 0, -0.18, 0);
    mesh(bootGeo, light, knee, 0, -0.39, -0.04);
    return { hip, knee };
  };

  return {
    root, rig, torso, chest, head, pack, packBody, roll, pouch,
    armL: makeArm(-1), armR: makeArm(1), legL: makeLeg(-1), legR: makeLeg(1),
    dispose() {
      for (const g of geos) g.dispose();
      for (const m of mats) m.dispose();
    }
  };
}

export function createPlayer({ scene, camera, world, input, bus }) {
  const model = buildCharacter();
  scene.add(model.root);

  const H = (x, z) => world.heightAt(x, z);
  const emit = (name, data) => { if (bus) bus.emit(name, data); };
  const spawn = world.spawn || { x: 0, z: 0, yaw: 0 };

  const position = new THREE.Vector3(spawn.x, H(spawn.x, spawn.z), spawn.z);
  const velocity = new THREE.Vector3();

  const player = {
    position, velocity,
    yaw: spawn.yaw || 0,
    hp: P.MAX_HP,
    get alive() { return this.hp > 0; },
    stamina: 1,
    crouching: false, grounded: true, swimming: false,
    waterDepth: Math.max(0, world.seaLevel - position.y),
    noise: 0,
    carryWeight: 0,
    camYaw: spawn.yaw || 0,
    camPitch: PITCH_START,
    sprinting: false,
    update, damage, dispose
  };

  // Movement state
  let coyote = 0, jumpBuffer = 0, exhausted = false, regenDelay = 0;
  let strideAcc = 0, stepOffset = 0, sliding = false;
  let inWater = (world.seaLevel - position.y) > 0.4 && player.waterDepth > 0.4;
  const grad = { x: 0, z: 0 };

  // Animation state
  let time = 0, phase = 0, flinch = 0, flinchSide = 1, yawRate = 0;
  let moveB = 0, sprintB = 0, crouchB = 0, airB = 0, swimB = 0, swimMoveB = 0, deadB = 0;
  let lean = 0, hipY = HIP_STAND, packW = 0;

  // Camera state
  const baseFov = camera.fov;
  const pivot = new THREE.Vector3();
  const camGoal = new THREE.Vector3();
  let camReady = false, camFrac = 1, eyeH = EYE_STAND, disposed = false;

  /** Unit uphill direction at (x, z) into grad. Returns false on flat ground. */
  function uphill(x, z) {
    const gx = H(x + PROBE, z) - H(x - PROBE, z), gz = H(x, z + PROBE) - H(x, z - PROBE);
    const m = Math.hypot(gx, gz);
    if (!(m > 1e-6)) { grad.x = 0; grad.z = 0; return false; }
    grad.x = gx / m; grad.z = gz / m;
    return true;
  }

  /** True on ground too steep to stand on: steep above and below, so ledge tops and wall bases do not count. */
  function tooSteepHere(x, z, h) {
    if (!uphill(x, z)) return false;
    const up = (H(x + grad.x * PROBE, z + grad.z * PROBE) - h) / PROBE;
    if (up <= P.MAX_SLOPE) return false;
    const down = (h - H(x - grad.x * PROBE, z - grad.z * PROBE)) / PROBE;
    return down > P.MAX_SLOPE;
  }

  /** One collision step. Slides along steep ground, obstacles and the world rim. */
  function tryMove(sx, sz) {
    const x = position.x, z = position.z;
    const curH = H(x, z);
    let nx = x + sx, nz = z + sz;
    let hn = H(nx, nz);
    const limit = player.grounded ? curH + STEP_UP : position.y + (player.swimming ? MANTLE : AIR_CLEAR);

    if (player.grounded) {
      if (uphill(nx, nz)) {
        const up = (H(nx + grad.x * PROBE, nz + grad.z * PROBE) - hn) / PROBE;
        const dot = sx * grad.x + sz * grad.z;
        if (up > P.MAX_SLOPE && dot > 0) {
          nx = x + sx - grad.x * dot; nz = z + sz - grad.z * dot;
          hn = H(nx, nz);
        }
      }
    } else if (hn > limit && uphill(nx, nz)) {
      const dot = sx * grad.x + sz * grad.z;
      if (dot > 0) {
        nx = x + sx - grad.x * dot; nz = z + sz - grad.z * dot;
        hn = H(nx, nz);
      }
    }
    if (hn > limit) return;

    const obstacles = world.obstacles;
    if (obstacles && obstacles.length) {
      const ox = nx, oz = nz;
      let r = resolveCircles(nx, nz, P.RADIUS, obstacles);
      r = resolveCircles(r.x, r.z, P.RADIUS, obstacles);
      nx = r.x; nz = r.z;
      if (nx !== ox || nz !== oz) {
        // Still overlapping after two passes means a pinch between obstacles: stay put.
        for (const o of obstacles) {
          const dx = nx - o.x, dz = nz - o.z, min = P.RADIUS + o.r - 1e-4;
          if (dx * dx + dz * dz < min * min) return;
        }
        if (H(nx, nz) > limit) return;
      }
    }

    const rr = Math.hypot(nx, nz);
    if (rr > CFG.WORLD_RADIUS) { const k = CFG.WORLD_RADIUS / rr; nx *= k; nz *= k; }
    if (!Number.isFinite(nx) || !Number.isFinite(nz)) return;
    position.x = nx; position.z = nz;
  }

  /** Hide sudden height changes (ledges, climbing out of water) from the model and camera. */
  function smoothStep(dy, moved) {
    if (Math.abs(dy) > P.MAX_SLOPE * moved * 1.3 + 0.04) stepOffset = clamp(stepOffset - dy, -1.7, 0.7);
  }

  function update(dtRaw) {
    if (disposed) return;
    const dt = clamp(Number.isFinite(dtRaw) ? dtRaw : 0, 0, MAX_DT);
    if (dt <= 0) return;
    time += dt;
    const alive = player.hp > 0;

    // --- look ---
    const ldx = Number.isFinite(input.lookDX) ? input.lookDX : 0;
    const ldy = Number.isFinite(input.lookDY) ? input.lookDY : 0;
    player.camYaw -= ldx;
    if (Math.abs(player.camYaw) > 1e4) player.camYaw %= Math.PI * 2;
    player.camPitch = clamp(player.camPitch - ldy, PITCH_MIN, PITCH_MAX);
    const sinY = Math.sin(player.camYaw), cosY = Math.cos(player.camYaw);

    // --- wish direction, camera-relative ---
    let mx = 0, mz = 0;
    if (alive && input.move) {
      mx = Number.isFinite(input.move.x) ? input.move.x : 0;
      mz = Number.isFinite(input.move.z) ? input.move.z : 0;
      const ml = Math.hypot(mx, mz);
      if (ml > 1) { mx /= ml; mz /= ml; }
    }
    const moveLen = Math.hypot(mx, mz);
    const moving = moveLen > 0.05;
    const wx = -sinY * mz + cosY * mx, wz = -cosY * mz - sinY * mx;

    // --- stance, sprint, stamina ---
    const carry = clamp(player.carryWeight || 0, 0, 1);
    const carryMul = 1 - P.MAX_CARRY_SLOW * carry;
    player.crouching = alive && !!input.crouch && !player.swimming;
    const sprinting = alive && !!input.sprint && moving && mz > -0.2 && !player.crouching &&
      !player.swimming && !exhausted && player.stamina > 0;
    if (sprinting) {
      player.stamina = Math.max(0, player.stamina - P.STAMINA_DRAIN * dt);
      regenDelay = REGEN_DELAY;
      if (player.stamina <= 0) exhausted = true;
    } else {
      regenDelay -= dt;
      if (regenDelay <= 0) player.stamina = Math.min(1, player.stamina + P.STAMINA_REGEN * dt);
      if (player.stamina >= EXHAUST_RECOVER) exhausted = false;
    }
    player.sprinting = sprinting;

    let maxSpeed = player.swimming ? P.SWIM : player.crouching ? P.CROUCH : sprinting ? P.SPRINT : P.WALK;
    maxSpeed *= carryMul;
    if (!player.swimming && player.grounded && player.waterDepth > 0) {
      maxSpeed *= 1 - WADE_SLOW * clamp(player.waterDepth / CFG.SWIM_DEPTH, 0, 1);
    }

    // --- horizontal velocity ---
    sliding = player.grounded && tooSteepHere(position.x, position.z, H(position.x, position.z));
    let tvx = wx * maxSpeed, tvz = wz * maxSpeed, rate;
    if (sliding) {
      tvx = -grad.x * SLIDE_SPEED + wx * 1.5; tvz = -grad.z * SLIDE_SPEED + wz * 1.5; rate = SLIDE_ACCEL;
    } else if (player.grounded) rate = moving ? ACCEL : FRICTION;
    else if (player.swimming) rate = moving ? SWIM_ACCEL : SWIM_DRAG;
    else rate = moving ? AIR_ACCEL : AIR_DRAG;
    {
      const ex = tvx - velocity.x, ez = tvz - velocity.z, el = Math.hypot(ex, ez), maxStep = rate * dt;
      if (el <= maxStep || el < 1e-9) { velocity.x = tvx; velocity.z = tvz; }
      else { velocity.x += (ex / el) * maxStep; velocity.z += (ez / el) * maxStep; }
    }

    // --- jump (coyote time and input buffering) ---
    coyote = player.grounded && !sliding ? COYOTE : coyote - dt;
    jumpBuffer = alive && input.jumpPressed ? JUMP_BUFFER : jumpBuffer - dt;
    let jumped = false;
    if (jumpBuffer > 0 && coyote > 0 && alive && !player.swimming) {
      velocity.y = P.JUMP * (1 - 0.12 * carry);
      player.grounded = false;
      coyote = 0; jumpBuffer = 0; jumped = true;
      emit('jump', { x: position.x, z: position.z });
    }

    // --- horizontal move with collision ---
    const x0 = position.x, z0 = position.z;
    const preSpeed = Math.hypot(velocity.x, velocity.z);
    const want = preSpeed * dt;
    if (want > 1e-7) {
      const n = clamp(Math.ceil(want / SUBSTEP), 1, 12);
      const sx = (velocity.x * dt) / n, sz = (velocity.z * dt) / n;
      for (let i = 0; i < n; i += 1) tryMove(sx, sz);
    }
    const moved = Math.hypot(position.x - x0, position.z - z0);
    {
      // Velocity is what actually happened, so nothing builds up against a wall.
      let ax = (position.x - x0) / dt, az = (position.z - z0) / dt;
      const al = Math.hypot(ax, az);
      if (al > preSpeed && al > 1e-9) { ax *= preSpeed / al; az *= preSpeed / al; }
      velocity.x = ax; velocity.z = az;
    }

    // --- vertical: ground following, gravity, swimming ---
    const gh = H(position.x, position.z);
    const sea = world.seaLevel;
    const depth = Math.max(0, sea - gh);
    const floatY = sea - FLOAT_DEPTH;
    const wasSwimming = player.swimming;
    const canSwim = depth > (wasSwimming ? CFG.SWIM_DEPTH - 0.1 : CFG.SWIM_DEPTH);
    let landed = false, landSpeed = 0;

    if (canSwim && (wasSwimming || (player.grounded && !jumped) || position.y <= floatY + 0.02)) {
      player.swimming = true;
      player.grounded = false;
      velocity.y = 0;
      const bob = Math.sin(time * 2.1) * 0.04;
      position.y = Math.max(gh, lerp(position.y, floatY + bob, damp(6, dt)));
    } else {
      player.swimming = false;
      if (wasSwimming) {
        velocity.y = 0;
        if (position.y <= gh + 0.1) {
          smoothStep(gh - position.y, moved);
          position.y = gh;
          player.grounded = true;
        }
      }
      if (player.grounded) {
        const dy = gh - position.y;
        if (dy >= -(0.3 + moved * 1.6)) {
          smoothStep(dy, moved);
          position.y = gh;
          velocity.y = 0;
        } else {
          player.grounded = false;
        }
      }
      if (!player.grounded) {
        velocity.y -= P.GRAVITY * dt;
        position.y += velocity.y * dt;
        if (position.y <= gh) {
          position.y = gh;
          if (velocity.y <= 0) {
            landSpeed = -velocity.y;
            velocity.y = 0;
            player.grounded = true;
            landed = !wasSwimming;
          }
        }
      }
    }
    if (!Number.isFinite(position.y)) { position.y = gh; velocity.y = 0; }
    player.waterDepth = depth;
    if (landed) emit('land', { x: position.x, z: position.z, speed: landSpeed });

    // --- water entry ---
    {
      const threshold = inWater ? 0.3 : 0.4;
      const nowIn = sea - position.y > threshold && depth > threshold;
      if (nowIn && !inWater) emit('splash', { x: position.x, z: position.z });
      inWater = nowIn;
    }

    // --- footsteps and strokes, paced by distance ---
    const hSpeed = Math.hypot(velocity.x, velocity.z);
    const walkEff = P.WALK * carryMul, sprintEff = P.SPRINT * carryMul;
    const stride = player.swimming ? STRIDE.swim : player.crouching ? STRIDE.crouch
      : hSpeed > walkEff * 1.15 ? STRIDE.sprint : STRIDE.walk;
    if (player.grounded || player.swimming) {
      strideAcc += moved;
      phase += (moved / stride) * Math.PI;
      let guard = 0;
      while (strideAcc >= stride && guard < 4) {
        strideAcc -= stride; guard += 1;
        emit('step', { x: position.x, z: position.z, water: player.swimming || depth > 0.05 });
      }
    }
    if (player.swimming) phase += dt * 1.6;

    // --- noise ---
    let noiseTarget;
    if (player.swimming) noiseTarget = 0.2 + 0.5 * clamp(hSpeed / (P.SWIM * carryMul), 0, 1);
    else if (!player.grounded) noiseTarget = 0.1;
    else if (player.crouching) noiseTarget = 0.15 * clamp(hSpeed / (P.CROUCH * carryMul), 0, 1);
    else if (hSpeed <= walkEff) noiseTarget = 0.5 * (hSpeed / walkEff);
    else noiseTarget = lerp(0.5, 1, clamp((hSpeed - walkEff) / Math.max(0.01, sprintEff - walkEff), 0, 1));
    player.noise = clamp(lerp(player.noise, noiseTarget, damp(12, dt)), 0, 1);
    if (landed) player.noise = Math.max(player.noise, player.crouching ? 0.25 : 0.6);

    // --- facing ---
    if (moving) {
      const target = Math.atan2(-wx, -wz);
      const turn = angleDelta(player.yaw, target) * damp(TURN_RATE, dt);
      player.yaw += turn;
      yawRate = turn / dt;
    } else {
      yawRate = 0;
    }
    if (Math.abs(player.yaw) > 1e4) player.yaw %= Math.PI * 2;

    stepOffset *= 1 - damp(14, dt);
    if (flinch > 0) flinch = Math.max(0, flinch - dt);

    animate(dt, hSpeed, walkEff, sprintEff, carry, alive);
    updateCamera(dt, sprintEff, walkEff, hSpeed);
  }

  function animate(dt, hSpeed, walkEff, sprintEff, carry, alive) {
    const k = damp(12, dt);
    const afloat = player.swimming;
    const airborne = !player.grounded && !afloat;
    moveB = lerp(moveB, afloat ? 0 : clamp(hSpeed / (walkEff * 0.85), 0, 1), k);
    sprintB = lerp(sprintB, afloat ? 0 : clamp((hSpeed - walkEff) / Math.max(0.01, sprintEff - walkEff), 0, 1), k);
    crouchB = lerp(crouchB, player.crouching ? 1 : 0, k);
    airB = lerp(airB, airborne ? 1 : 0, damp(16, dt));
    swimB = lerp(swimB, afloat ? 1 : 0, damp(7, dt));
    swimMoveB = lerp(swimMoveB, afloat ? clamp(hSpeed / (P.SWIM * 0.6), 0, 1) : 0, damp(6, dt));
    deadB = lerp(deadB, alive ? 0 : 1, damp(8, dt));
    packW = lerp(packW, carry, damp(6, dt));
    lean = lerp(lean, clamp(yawRate * 0.05, -0.28, 0.28) * clamp(hSpeed / P.WALK, 0, 1), damp(9, dt));

    const s = Math.sin(phase), c = Math.cos(phase);
    const amp = lerp(0.55, 0.95, sprintB) * moveB * lerp(1, 0.6, crouchB);
    const fallB = clamp(-velocity.y / 8, 0, 1);
    const breath = Math.sin(time * 2.2);
    const f = flinch / 0.3;

    // Ground locomotion
    let thighL = s * amp, thighR = -s * amp;
    let kneeL = -amp * 1.3 * Math.max(0, c) - 0.08 * moveB, kneeR = -amp * 1.3 * Math.max(0, -c) - 0.08 * moveB;
    let armL = -s * amp * 0.8, armR = s * amp * 0.8;
    let elbow = 0.12 + 0.25 * moveB + 1.0 * sprintB;
    let torsoLean = -(0.05 * moveB + 0.2 * sprintB + 0.16 * packW);
    let spread = 0.06 + 0.02 * breath * (1 - moveB);

    // Crouch
    thighL += 0.95 * crouchB; thighR += 0.95 * crouchB;
    kneeL -= 1.5 * crouchB; kneeR -= 1.5 * crouchB;
    torsoLean -= 0.42 * crouchB;
    armL += 0.3 * crouchB; armR += 0.3 * crouchB;
    elbow += 0.55 * crouchB;

    // Planted feet set the hip height, which gives the walk its bob and the crouch its drop.
    const extL = THIGH * Math.cos(thighL) + SHIN * Math.cos(thighL + kneeL);
    const extR = THIGH * Math.cos(thighR) + SHIN * Math.cos(thighR + kneeR);
    let hipTarget = clamp(Math.max(extL, extR), 0.3, HIP_STAND + 0.01);

    // Jump and fall
    thighL = lerp(thighL, 0.75, airB); thighR = lerp(thighR, -0.15, airB);
    kneeL = lerp(kneeL, -1.1, airB); kneeR = lerp(kneeR, -0.45, airB);
    armL = lerp(armL, -0.3 + 0.5 * fallB, airB); armR = lerp(armR, -0.3 + 0.5 * fallB, airB);
    spread += airB * (0.45 + 0.8 * fallB);

    // Swim: prone crawl when moving, upright treading when still
    const flutter = Math.sin(phase * 2) * 0.35;
    const tread = Math.sin(time * 3.2);
    thighL = lerp(thighL, lerp(0.25 * tread, flutter, swimMoveB), swimB);
    thighR = lerp(thighR, lerp(-0.25 * tread, -flutter, swimMoveB), swimB);
    kneeL = lerp(kneeL, -0.35, swimB); kneeR = lerp(kneeR, -0.35, swimB);
    armL = lerp(armL, lerp(0.5, 2.6 + 0.8 * s, swimMoveB), swimB);
    armR = lerp(armR, lerp(0.5, 2.6 - 0.8 * s, swimMoveB), swimB);
    spread = lerp(spread, lerp(0.9 + 0.3 * tread, 0.15, swimMoveB), swimB);
    elbow = lerp(elbow, 0.3, swimB);
    torsoLean = lerp(torsoLean, 0, swimB);
    const prone = -(0.3 + 0.95 * swimMoveB) * swimB;

    hipTarget = lerp(hipTarget, HIP_STAND, Math.max(airB, swimB));
    hipTarget = lerp(hipTarget, 0.22, deadB * (1 - swimB));
    hipY = lerp(hipY, hipTarget, damp(22, dt));

    const m = model;
    m.root.position.set(position.x, position.y + stepOffset, position.z);
    m.root.rotation.y = player.yaw;
    m.rig.position.y = hipY;
    m.rig.rotation.x = prone + 1.45 * deadB;
    m.rig.rotation.z = lean;
    m.torso.rotation.x = torsoLean + 0.35 * f;
    m.torso.rotation.y = 0.4 * f * flinchSide + s * amp * 0.12;
    m.chest.scale.y = 1 + 0.02 * breath * (1 - moveB);
    m.head.rotation.x = -torsoLean * 0.7 + 0.85 * swimMoveB * swimB - 0.25 * f;
    m.legL.hip.rotation.x = thighL; m.legR.hip.rotation.x = thighR;
    m.legL.knee.rotation.x = kneeL; m.legR.knee.rotation.x = kneeR;
    m.armL.shoulder.rotation.x = armL; m.armR.shoulder.rotation.x = armR;
    m.armL.shoulder.rotation.z = -spread; m.armR.shoulder.rotation.z = spread;
    m.armL.elbow.rotation.x = elbow; m.armR.elbow.rotation.x = elbow;

    m.packBody.scale.set(1 + 0.35 * packW, 1 + 0.45 * packW, 1 + 1.5 * packW);
    const rollS = smoothstep(0.25, 0.55, packW), pouchS = smoothstep(0.6, 0.9, packW);
    m.roll.visible = rollS > 0.01; m.pouch.visible = pouchS > 0.01;
    m.roll.scale.setScalar(Math.max(0.01, rollS));
    m.roll.position.set(0, 0.42 * (1 + 0.45 * packW) + 0.08, 0.1 * (1 + 1.5 * packW));
    m.pouch.scale.setScalar(Math.max(0.01, pouchS));
    m.pouch.position.set(0, 0.16, 0.2 * (1 + 1.5 * packW) + 0.05);
  }

  /** Fraction of the way from the head to the wanted camera spot that is clear. */
  function clearFraction(o, d) {
    const N = 10;
    let frac = 1;
    for (let i = 1; i <= N; i += 1) {
      const t = i / N;
      const px = lerp(o.x, d.x, t), py = lerp(o.y, d.y, t), pz = lerp(o.z, d.z, t);
      if (py < H(px, pz) + 0.2) {
        let lo = (i - 1) / N, hi = t;
        for (let b = 0; b < 4; b += 1) {
          const mid = (lo + hi) / 2;
          const qy = lerp(o.y, d.y, mid);
          if (qy < H(lerp(o.x, d.x, mid), lerp(o.z, d.z, mid)) + 0.2) hi = mid; else lo = mid;
        }
        frac = lo;
        break;
      }
    }
    if (typeof world.lineOfSight === 'function') {
      const clear = (t) => world.lineOfSight(o.x, o.y, o.z, lerp(o.x, d.x, t), lerp(o.y, d.y, t), lerp(o.z, d.z, t));
      if (frac > CAM_MIN_FRAC && !clear(frac)) {
        let lo = 0, hi = frac;
        for (let b = 0; b < 5; b += 1) { const mid = (lo + hi) / 2; if (clear(mid)) lo = mid; else hi = mid; }
        frac = lo;
      }
    }
    return frac < 1 ? Math.max(CAM_MIN_FRAC, frac - 0.05) : 1;
  }

  function updateCamera(dt, sprintEff, walkEff, hSpeed) {
    const eyeTarget = player.swimming ? EYE_SWIM : player.crouching ? EYE_CROUCH : EYE_STAND;
    const tx = position.x, tz = position.z;
    if (!camReady || Math.hypot(pivot.x - tx, pivot.z - tz) > 6) {
      eyeH = eyeTarget;
      pivot.set(tx, position.y + eyeH, tz);
      camFrac = 1;
      camReady = true;
    } else {
      eyeH = lerp(eyeH, eyeTarget, damp(9, dt));
      const kh = damp(30, dt);
      pivot.x = lerp(pivot.x, tx, kh); pivot.z = lerp(pivot.z, tz, kh);
      pivot.y = lerp(pivot.y, position.y + eyeH, damp(12, dt));
    }
    // The head must itself be above ground and sea, or every ray from it starts blocked.
    pivot.y = Math.max(pivot.y, H(pivot.x, pivot.z) + 0.4, world.seaLevel + 0.25);

    const yaw = player.camYaw, pitch = player.camPitch;
    const sinY = Math.sin(yaw), cosY = Math.cos(yaw), sinP = Math.sin(pitch), cosP = Math.cos(pitch);
    camGoal.set(
      pivot.x + cosY * CAM_SHOULDER + sinY * cosP * CAM_DIST,
      pivot.y + CAM_RISE - sinP * CAM_DIST,
      pivot.z - sinY * CAM_SHOULDER + cosY * cosP * CAM_DIST
    );

    const frac = clearFraction(pivot, camGoal);
    camFrac = frac < camFrac ? frac : lerp(camFrac, frac, damp(4, dt));

    let cx = lerp(pivot.x, camGoal.x, camFrac), cy = lerp(pivot.y, camGoal.y, camFrac), cz = lerp(pivot.z, camGoal.z, camFrac);
    const floor = Math.max(H(cx, cz), world.seaLevel) + CAM_CLEAR;
    if (cy < floor) cy = floor;
    if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz)) camera.position.set(cx, cy, cz);
    camera.rotation.set(pitch, yaw, 0, 'YXZ');

    // Too close to see past the character: hide it instead of filling the screen.
    model.root.visible = camFrac * CAM_DIST > 0.9;

    const kick = player.sprinting ? clamp((hSpeed - walkEff) / Math.max(0.01, sprintEff - walkEff), 0, 1) : 0;
    const fov = lerp(camera.fov, baseFov + FOV_KICK * kick, damp(6, dt));
    if (Math.abs(fov - camera.fov) > 0.005) { camera.fov = fov; camera.updateProjectionMatrix(); }
  }

  function damage(amount, fromX, fromZ) {
    if (disposed || !(amount > 0) || player.hp <= 0) return;
    player.hp = Math.max(0, player.hp - amount);
    flinch = 0.3;
    if (Number.isFinite(fromX) && Number.isFinite(fromZ)) {
      const dx = position.x - fromX, dz = position.z - fromZ, d = Math.hypot(dx, dz);
      if (d > 1e-4) {
        velocity.x += (dx / d) * 3; velocity.z += (dz / d) * 3;
        // Which side the hit came from, relative to the facing, picks the twist direction.
        const side = dx * Math.cos(player.yaw) - dz * Math.sin(player.yaw);
        flinchSide = side >= 0 ? 1 : -1;
      }
    }
    emit('hurt', { amount });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    scene.remove(model.root);
    model.dispose();
    if (camera.fov !== baseFov) { camera.fov = baseFov; camera.updateProjectionMatrix(); }
  }

  // Place the model and camera before the first frame so nothing renders at the origin.
  animate(1 / 60, 0, P.WALK, P.SPRINT, 0, true);
  updateCamera(1 / 60, P.SPRINT, P.WALK, 0);

  return player;
}
