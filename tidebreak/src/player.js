// The player: movement, collision, third-person camera, and the pose that drives its character.
// Runs headless (no window or document) so the merge test can step it in Node.
import * as THREE from 'three';
import { CFG, WEAPON, SETTINGS, VEHICLES } from './config.js';
import { clamp, lerp, damp, angleDelta, resolveCircles } from './util.js';
import { createCharacter, strideLength } from './character.js';

const P = CFG.PLAYER;

// Feel. Speeds and limits live in CFG.PLAYER; these only shape how they are reached.
const MAX_DT = 0.05;
const ACCEL = 55, FRICTION = 45;          // m/s^2 on the ground: snappy starts and stops
const AIR_ACCEL = 14, AIR_DRAG = 2;
const SWIM_ACCEL = 10, SWIM_DRAG = 6;
const COYOTE = 0.12, JUMP_BUFFER = 0.13;  // seconds
const JUMP_WINDUP = 0.06;                 // anticipation crouch before the feet leave the ground
const SUBSTEP = 0.2;                      // metres per collision step, so nothing tunnels
const PROBE = P.RADIUS;                   // baseline for slope measurement
const STEP_UP = 0.6;                      // tallest ledge a single step may climb
const AIR_CLEAR = 0.3;                    // ground this far above airborne feet is a wall
const MANTLE = 1.6;                       // a swimmer can climb out onto ground this far above the feet
const FLOAT_DEPTH = 1.05;                 // feet sit this far under the surface while swimming
const SLIDE_SPEED = 7, SLIDE_ACCEL = 22;
const EXHAUST_RECOVER = 0.25, REGEN_DELAY = 0.6;
const WADE_SLOW = 0.3;
const TURN_RATE = 14;

const CAM_DIST = 4.4, CAM_SHOULDER = 0.65, CAM_RISE = 0.15;
const PITCH_MIN = -1.2, PITCH_MAX = 0.55, PITCH_START = -0.22;
const CAM_CLEAR = 0.35, CAM_MIN_FRAC = 0.12, FOV_KICK = 8;
const EYE_STAND = 1.55, EYE_CROUCH = 1.15, EYE_SWIM = 1.3;

// Gunplay. Numbers the design owns are in WEAPON; these shape the camera around them.
const AIM_DIST = 2.1, AIM_SHOULDER = 0.56, AIM_RISE = 0.1;   // the tighter over-the-shoulder camera
const AIM_EASE = 13;                      // how fast the camera and stance move in and out of the aim
const AIM_TURN_RATE = 22;                 // the body snaps to the camera heading when aiming or firing
const FIRE_FACE_SECONDS = 1.0;            // after a shot from the hip the body keeps facing the camera
const FIRE_NOISE_SECONDS = 0.25;          // a shot is as loud as a sprint for this long
const RECOIL_RECOVER = 11;                // 1/s: the kick decays back to the aim point
const RECOIL_MAX = 0.09;                  // radians of accumulated kick
const RECOIL_CALM = 0.25;                 // share of the kick kept when camera shake is off
const CLEAR_SHOULDER = 0.33;              // while aiming, hide the body if the crosshair would cross it
const AIM_CROUCH_FACTOR = 0.8;             // a crouch is already slow: aiming costs it less

// Driving. Distances per vehicle kind are in VEHICLES; these shape the chase camera around them.
const DRIVE_EYE = 1.35;                   // the camera pivots this far above the cabin floor
const DRIVE_RISE = 0.9;                   // and sits this much higher than on foot, centred, no shoulder
const DRIVE_EASE = 5;                     // 1/s: how fast the camera pulls back and returns
const DRIVE_FOLLOW_DELAY = 1.2;           // seconds without look input before the camera swings behind
const DRIVE_FOLLOW_RATE = 2.4;            // 1/s
const DRIVE_FOV_KICK = 0.75;              // share of the sprint kick shown at a vehicle's top speed

export function createPlayer({ scene, camera, world, input, bus, look, difficulty }) {
  const character = createCharacter(look);
  scene.add(character.group);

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
    // Gunplay. `aiming`, `lookScale` and `reloadProgress` are written by weapon.js every frame.
    aimOrigin: new THREE.Vector3(),
    aimDir: new THREE.Vector3(0, 0, -1),
    aiming: false,
    lookScale: 1,
    reloadProgress: 0,
    // The vehicle being driven, or null. Set through mount() and dismount() by vehicles.js.
    driving: null,
    character,
    setLook(next) { character.setLook(next); },
    update, damage, heal, addRecoil, nudgeAim, setOptions, setFiring, mount, dismount, dispose
  };
  const carrySlow = difficulty && Number.isFinite(difficulty.carrySlow) ? clamp(difficulty.carrySlow, 0, 0.95) : P.MAX_CARRY_SLOW;

  // Movement state
  let coyote = 0, jumpBuffer = 0, windup = 0, exhausted = false, regenDelay = 0;
  let strideAcc = 0, stepOffset = 0, sliding = false;
  let inWater = (world.seaLevel - position.y) > 0.4 && player.waterDepth > 0.4;
  const grad = { x: 0, z: 0 };

  // Animation state
  let time = 0, phase = 0, flinch = 0, flinchSide = 1, yawRate = 0, packW = 0;
  const pose = {};

  // Camera state
  const originalFov = camera.fov;
  let baseFov = camera.fov, shake = true;
  let aimB = 0, fireFace = 0, fireNoise = 0, firePulse = 0, recoilP = 0, recoilY = 0;
  const pivot = new THREE.Vector3();
  const camGoal = new THREE.Vector3();
  let camReady = false, camFrac = 1, eyeH = EYE_STAND, disposed = false;
  let driveB = 0, driveDist = CAM_DIST, driveKick = 0, lookIdle = 0;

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
    // Aim-assist friction is good for one frame; a zoomed view turns proportionally slower.
    const aimNow = alive && !!player.aiming && !player.swimming && !player.driving;
    aimB = lerp(aimB, aimNow ? 1 : 0, damp(AIM_EASE, dt));
    if (aimB < 1e-4) aimB = 0;
    const lookMul = clamp(Number.isFinite(player.lookScale) ? player.lookScale : 1, 0, 1) * lerp(1, aimFov() / baseFov, aimB);
    player.lookScale = 1;
    player.camYaw -= ldx * lookMul;
    if (Math.abs(player.camYaw) > 1e4) player.camYaw %= Math.PI * 2;
    player.camPitch = clamp(player.camPitch - ldy * lookMul, PITCH_MIN, PITCH_MAX);
    {
      const k = 1 - damp(RECOIL_RECOVER, dt);
      recoilP *= k; recoilY *= k;
      if (Math.abs(recoilP) < 1e-6) recoilP = 0;
      if (Math.abs(recoilY) < 1e-6) recoilY = 0;
    }
    if (fireFace > 0) fireFace = Math.max(0, fireFace - dt);
    const facingCamera = aimNow || (fireFace > 0 && alive && !player.swimming);
    if (player.driving) { driveUpdate(dt, alive, ldx, ldy); return; }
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
    const carryMul = 1 - carrySlow * carry;
    player.crouching = alive && !!input.crouch && !player.swimming;
    const sprinting = alive && !!input.sprint && moving && mz > -0.2 && !player.crouching &&
      !player.swimming && !exhausted && player.stamina > 0 && !aimNow;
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
    if (aimNow) maxSpeed *= player.crouching ? Math.max(WEAPON.AIM_MOVE_FACTOR, AIM_CROUCH_FACTOR) : WEAPON.AIM_MOVE_FACTOR;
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
    const launch = () => {
      velocity.y = P.JUMP * (1 - 0.12 * carry);
      player.grounded = false;
      coyote = 0; windup = 0; jumped = true;
      emit('jump', { x: position.x, z: position.z });
    };
    if (windup > 0) {
      // Committed: a short crouch, then the push-off. Water or death cancels it.
      if (!alive || player.swimming) windup = 0;
      else { windup -= dt; if (windup < dt * 0.5) launch(); }
    } else if (jumpBuffer > 0 && coyote > 0 && alive && !player.swimming) {
      jumpBuffer = 0;
      if (player.grounded && !sliding) windup = JUMP_WINDUP; else launch();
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
    const stride = strideLength(hSpeed, player.swimming ? 'swim' : player.crouching ? 'crouch' : 'ground');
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
    if (fireNoise > 0) { fireNoise -= dt; player.noise = 1; }

    // --- facing: the way it moves, or the way the camera looks while the gun is up ---
    if (facingCamera) {
      const turn = angleDelta(player.yaw, player.camYaw) * damp(AIM_TURN_RATE, dt);
      player.yaw += turn;
      yawRate = turn / dt;
    } else if (moving) {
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

    animate(dt, hSpeed, walkEff, sprintEff, carry, alive, stride, facingCamera);
    updateCamera(dt, sprintEff, walkEff, hSpeed);
  }

  /** A frame in the driver's seat: no locomotion of its own, the vehicle carries the player. */
  function driveUpdate(dt, alive, ldx, ldy) {
    const v = player.driving;
    const K = v.kind === 'boat' ? VEHICLES.BOAT : VEHICLES.CAR;
    const seat = v.seat || v.position;
    const vyaw = Number.isFinite(v.yaw) ? v.yaw : player.yaw;
    const speed = Number.isFinite(v.speed) ? v.speed : 0;
    const frac = clamp(Math.abs(speed) / K.MAX_SPEED, 0, 1);
    if (seat && Number.isFinite(seat.x + seat.y + seat.z)) position.copy(seat);
    velocity.set(-Math.sin(vyaw) * speed, 0, -Math.cos(vyaw) * speed);
    yawRate = angleDelta(player.yaw, vyaw) / dt;
    player.yaw = vyaw;
    player.crouching = false; player.sprinting = false; player.swimming = false; player.grounded = true;
    // Dry in the boat. In the buggy the water is as deep as it is around the buggy.
    player.waterDepth = v.kind === 'boat' ? 0 : Math.max(0, world.seaLevel - H(position.x, position.z));
    inWater = false; sliding = false;
    windup = 0; jumpBuffer = 0; coyote = 0;

    regenDelay -= dt;
    if (regenDelay <= 0) player.stamina = Math.min(1, player.stamina + P.STAMINA_REGEN * dt);
    if (player.stamina >= EXHAUST_RECOVER) exhausted = false;

    // As loud as the vehicle says it is (silent when stalled), or its kind's noise by speed.
    const noiseTarget = Number.isFinite(v.noise) ? v.noise : (v.stalled ? 0 : K.NOISE * (0.3 + 0.7 * frac));
    player.noise = clamp(lerp(player.noise, noiseTarget, damp(12, dt)), 0, 1);
    if (fireNoise > 0) fireNoise -= dt;

    // Mouse look orbits freely; left alone while moving, the camera swings back behind the vehicle.
    lookIdle = Math.abs(ldx) + Math.abs(ldy) > 1e-5 ? 0 : lookIdle + dt;
    if (alive && lookIdle > DRIVE_FOLLOW_DELAY && Math.abs(speed) > 1.5) {
      player.camYaw += angleDelta(player.camYaw, vyaw) * damp(DRIVE_FOLLOW_RATE, dt);
    }
    driveDist = Number.isFinite(v.cameraDistance) ? v.cameraDistance : K.CAMERA_DISTANCE;
    driveKick = frac * DRIVE_FOV_KICK;

    stepOffset = 0;
    if (flinch > 0) flinch = Math.max(0, flinch - dt);
    animate(dt, 0, P.WALK, P.SPRINT, clamp(player.carryWeight || 0, 0, 1), alive, strideLength(0), false);
    updateCamera(dt, P.SPRINT, P.WALK, 0);
  }

  /** Take the driver's seat of `vehicle` ({ kind, position, yaw, speed, seat?, noise?, pitch?, roll? }). */
  function mount(vehicle) {
    if (disposed || !vehicle || player.hp <= 0) return false;
    player.driving = vehicle;
    player.aiming = false;
    windup = 0; jumpBuffer = 0; coyote = 0; sliding = false; stepOffset = 0; lookIdle = 0; inWater = false;
    velocity.set(0, 0, 0);
    player.crouching = false; player.sprinting = false; player.swimming = false; player.grounded = true;
    character.group.rotation.order = 'YXZ';
    const seat = vehicle.seat || vehicle.position;
    if (seat && Number.isFinite(seat.x + seat.y + seat.z)) position.copy(seat);
    return true;
  }

  /** Leave the vehicle and stand (or float) at (x, z). Does nothing when not driving. */
  function dismount(x, z) {
    const v = player.driving;
    if (disposed || !v) return;
    player.driving = null;
    driveKick = 0;
    character.group.rotation.x = 0; character.group.rotation.z = 0;
    const nx = Number.isFinite(x) ? x : position.x, nz = Number.isFinite(z) ? z : position.z;
    const gh = H(nx, nz), depth = Math.max(0, world.seaLevel - gh), deep = depth > CFG.SWIM_DEPTH;
    position.set(nx, deep ? Math.max(gh, world.seaLevel - FLOAT_DEPTH) : gh, nz);
    velocity.set(0, 0, 0);
    player.swimming = deep; player.grounded = !deep; player.waterDepth = depth;
    stepOffset = 0;
    if (Number.isFinite(v.yaw)) player.yaw = v.yaw;
  }

  function aimFov() { return baseFov * (WEAPON.AIM_FOV / SETTINGS.fov.default); }

  function animate(dt, hSpeed, walkEff, sprintEff, carry, alive, stride, gunUp) {
    packW = lerp(packW, carry, damp(6, dt));
    character.group.position.set(position.x, position.y + stepOffset, position.z);
    character.group.rotation.y = player.yaw;
    const drive = player.driving;
    if (drive) {
      // Lean with the vehicle (its rotation.x and rotation.z in 'YXZ' order).
      character.group.rotation.x = Number.isFinite(drive.pitch) ? drive.pitch : 0;
      character.group.rotation.z = Number.isFinite(drive.roll) ? drive.roll : 0;
    }
    character.setCarry(packW);
    pose.speed = hSpeed;
    pose.phase = phase;
    pose.stride = stride;
    pose.sprint = player.swimming ? 0 : clamp((hSpeed - walkEff) / Math.max(0.01, sprintEff - walkEff), 0, 1);
    pose.grounded = player.grounded || player.swimming;
    pose.vy = velocity.y;
    pose.windup = windup > 0;
    pose.crouch = player.crouching;
    pose.swim = player.swimming;
    pose.dead = !alive;
    pose.turn = yawRate;
    pose.carry = packW;
    pose.flinch = flinch / 0.3;
    pose.flinchSide = flinchSide;
    // The body turns towards the camera heading over a few frames; the chest covers the rest at once.
    pose.aim = gunUp ? 1 : 0;
    pose.aimPitch = player.camPitch + recoilP;
    pose.aimYaw = gunUp ? angleDelta(player.yaw, player.camYaw + recoilY) : 0;
    pose.fire = firePulse;
    pose.reload = Number.isFinite(player.reloadProgress) ? player.reloadProgress : 0;
    // Seated at the wheel or tiller; `steer` is -1..1 (positive = right) for the hands.
    pose.seated = drive ? 1 : 0;
    pose.steer = drive && Number.isFinite(drive.steer) ? drive.steer : 0;
    firePulse = 0;
    character.update(dt, pose);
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
    const eyeTarget = player.driving ? DRIVE_EYE : player.swimming ? EYE_SWIM : player.crouching ? EYE_CROUCH : EYE_STAND;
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

    const yaw = player.camYaw + recoilY, pitch = clamp(player.camPitch + recoilP, PITCH_MIN, PITCH_MAX + RECOIL_MAX);
    const sinY = Math.sin(yaw), cosY = Math.cos(yaw), sinP = Math.sin(pitch), cosP = Math.cos(pitch);
    // Driving pulls the camera back to the vehicle's chase distance, centred behind it.
    driveB = lerp(driveB, player.driving ? 1 : 0, damp(DRIVE_EASE, dt));
    if (driveB < 1e-4) driveB = 0;
    const dist = lerp(lerp(CAM_DIST, AIM_DIST, aimB), driveDist, driveB);
    const shoulder = lerp(lerp(CAM_SHOULDER, AIM_SHOULDER, aimB), 0, driveB);
    const rise = lerp(lerp(CAM_RISE, AIM_RISE, aimB), DRIVE_RISE, driveB);
    camGoal.set(
      pivot.x + cosY * shoulder + sinY * cosP * dist,
      pivot.y + rise - sinP * dist,
      pivot.z - sinY * shoulder + cosY * cosP * dist
    );

    const frac = clearFraction(pivot, camGoal);
    camFrac = frac < camFrac ? frac : lerp(camFrac, frac, damp(4, dt));

    let cx = lerp(pivot.x, camGoal.x, camFrac), cy = lerp(pivot.y, camGoal.y, camFrac), cz = lerp(pivot.z, camGoal.z, camFrac);
    const floor = Math.max(H(cx, cz), world.seaLevel) + CAM_CLEAR;
    if (cy < floor) cy = floor;
    if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz)) camera.position.set(cx, cy, cz);
    camera.rotation.set(pitch, yaw, 0, 'YXZ');

    // The shot leaves the camera through the crosshair: exactly this frame's view, after smoothing.
    player.aimOrigin.copy(camera.position);
    player.aimDir.set(-sinY * cosP, sinP, -cosY * cosP);

    // Too close to see past the character: hide it instead of filling the screen. While aiming it
    // must also stay clear of the crosshair, which a camera squeezed against a wall cannot promise.
    character.group.visible = camFrac * dist > 0.9 && (aimB < 0.5 || camFrac * shoulder > CLEAR_SHOULDER);

    const kick = player.driving ? driveKick : player.sprinting ? clamp((hSpeed - walkEff) / Math.max(0.01, sprintEff - walkEff), 0, 1) : 0;
    const want = lerp(baseFov + FOV_KICK * kick, aimFov(), aimB);
    const fov = lerp(camera.fov, want, damp(aimB > 0.02 ? AIM_EASE : 6, dt));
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

  /** Raises hp up to the maximum. Emits `heal { amount }` with what was actually restored. */
  function heal(amount) {
    if (disposed || !(amount > 0) || player.hp <= 0) return;
    const before = player.hp;
    player.hp = Math.min(P.MAX_HP, player.hp + amount);
    emit('heal', { amount: player.hp - before });
  }

  /** Camera kick in radians (pitch up, yaw left). It decays back, so the aim point is not lost. */
  function addRecoil(pitch, yaw) {
    if (disposed) return;
    const k = shake ? 1 : RECOIL_CALM;
    if (Number.isFinite(pitch)) recoilP = clamp(recoilP + pitch * k, -RECOIL_MAX, RECOIL_MAX);
    if (Number.isFinite(yaw)) recoilY = clamp(recoilY + yaw * k, -RECOIL_MAX, RECOIL_MAX);
  }

  /** A small permanent pull on the camera angles (aim assist). */
  function nudgeAim(dyaw, dpitch) {
    if (disposed) return;
    if (Number.isFinite(dyaw)) player.camYaw += dyaw;
    if (Number.isFinite(dpitch)) player.camPitch = clamp(player.camPitch + dpitch, PITCH_MIN, PITCH_MAX);
  }

  /** Base field of view in degrees, and whether camera kick is shown in full. */
  function setOptions(options) {
    if (disposed) return;
    const o = options || {};
    if (Number.isFinite(o.fov) && o.fov > 1 && o.fov < 179) {
      // Move the live view by the same amount, so a change in the menu shows at once.
      const shift = o.fov - baseFov;
      baseFov = o.fov;
      if (shift !== 0) { camera.fov = clamp(camera.fov + shift, 1, 179); camera.updateProjectionMatrix(); }
    }
    if (typeof o.shake === 'boolean') shake = o.shake;
  }

  /** Called by weapon.js on every shot: face the camera heading for a while, and be heard. */
  function setFiring() {
    if (disposed || player.hp <= 0) return;
    fireFace = FIRE_FACE_SECONDS;
    fireNoise = FIRE_NOISE_SECONDS;
    firePulse = 1;
    player.noise = 1;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    scene.remove(character.group);
    character.dispose();
    if (camera.fov !== originalFov) { camera.fov = originalFov; camera.updateProjectionMatrix(); }
  }

  // Place the model and camera before the first frame so nothing renders at the origin.
  animate(1 / 60, 0, P.WALK, P.SPRINT, 0, true, strideLength(0), false);
  updateCamera(1 / 60, P.SPRINT, P.WALK, 0);

  return player;
}
