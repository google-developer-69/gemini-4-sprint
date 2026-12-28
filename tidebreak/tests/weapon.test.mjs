// Weapon tests. Run from the tidebreak folder: node tests/weapon.test.mjs
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CFG, WEAPON, DIFFICULTIES, difficultyById } from '../src/config.js';
import { createWeapon } from '../src/weapon.js';
import { createPlayer } from '../src/player.js';
import { stubWorld, stubInput, stubPlayer, stubCamera, makeCtx, countObjects } from './stubs.mjs';

const W = WEAPON;
const DT = 1 / 60;
let frames = 0, passed = 0;

function test(name, fn) {
  fn();
  passed += 1;
  process.stdout.write(`ok  ${name}\n`);
}
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: got ${a}, wanted ${b} +/- ${tol}`);

const EVENTS = ['shot', 'shot-hit', 'shot-miss', 'dry', 'reload-start', 'reload-done'];
const CAM = [0.6, 1.7, 4.4];                               // the camera: behind and right of a player at the origin
const NO_ASSIST = { ...difficultyById('nightmare'), startReserve: 36 };
const EASY = difficultyById('easy');
const ENDLESS = { ...NO_ASSIST, infiniteAmmo: true };       // no assist and no reloads: for counting shots

/** A sentry stand-in. `eyeTo` is the direction the eye faces: +1 towards the camera, -1 away. */
function sentry(id, x, y, z, eyeTo = -1, hp = 1000) {
  return { id, position: new THREE.Vector3(x, y, z), radius: 0.75, eye: new THREE.Vector3(x, y, z + 0.6 * eyeTo), eyeRadius: 0.24, heavy: false, hp };
}

/** The Version 3 enemies API, as the contract describes it, recording every call. */
function fakeEnemies(list) {
  const live = [];
  const enemies = {
    all: list, hits: [], heard: [],
    targets() { live.length = 0; for (const s of list) if (s.hp > 0) live.push(s); return live; },
    hit(id, damage, info) {
      const s = list.find((e) => e.id === id);
      enemies.hits.push({ id, damage, ...info });
      if (!s || s.hp <= 0) return { killed: false, hp: 0 };
      s.hp = Math.max(0, s.hp - damage);
      return { killed: s.hp <= 0, hp: s.hp };
    },
    hear(x, z, radius) { enemies.heard.push({ x, z, radius }); return 0; }
  };
  return enemies;
}

function make({ difficulty = NO_ASSIST, world: worldOverrides = {}, targets = [] } = {}) {
  const ctx = makeCtx();
  const events = [];
  for (const name of EVENTS) ctx.bus.on(name, (data) => events.push({ name, ...data }));
  const world = stubWorld({ heightAt: () => 0, obstacles: [], ...worldOverrides });
  const input = stubInput({ fire: false, firePressed: false, aim: false, reloadPressed: false });
  const player = stubPlayer(0, 0, {
    aimOrigin: new THREE.Vector3(...CAM), aimDir: new THREE.Vector3(0, 0, -1), camYaw: 0,
    aiming: false, lookScale: 1, fired: 0, recoil: [],
    setFiring() { this.fired += 1; }, addRecoil(pitch, yaw) { this.recoil.push({ pitch, yaw }); }
  });
  const enemies = fakeEnemies(targets);
  const camera = stubCamera();
  const weapon = createWeapon({ scene: ctx.scene, camera, world, player, enemies, input, bus: ctx.bus, difficulty });
  const count = (name) => events.filter((e) => e.name === name).length;
  return { ctx, world, input, player, enemies, weapon, events, count, camera };
}

function step(env, n, each, dt = DT) {
  for (let i = 0; i < n; i += 1) {
    if (each) each(i);
    env.weapon.update(dt);
    env.input.firePressed = false; env.input.reloadPressed = false;
    frames += 1;
    assert.ok(Number.isFinite(env.weapon.spread) && env.weapon.spread >= 0, 'spread is finite');
    assert.ok(env.weapon.reloading >= 0 && env.weapon.reloading <= 1);
    assert.ok(env.weapon.mag >= 0 && env.weapon.mag <= W.MAG && env.weapon.reserve >= 0);
  }
}
/** One trigger pull, then let the gun settle. */
function tap(env, settle = 30) {
  env.input.fire = true; env.input.firePressed = true;
  step(env, 1);
  env.input.fire = false;
  step(env, settle);
}
/** Point the crosshair `yaw` radians to the left and `pitch` up from straight ahead (-Z). */
function aimAt(env, yaw, pitch = 0) {
  env.player.aimDir.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
}
const angular = (s) => Math.asin(s.radius / Math.hypot(s.position.x - CAM[0], s.position.y - CAM[1], s.position.z - CAM[2]));

test('a centred shot hits the body for DAMAGE and reports it', () => {
  const s = sentry(7, CAM[0], CAM[1], -20);
  const env = make({ targets: [s] });
  env.input.aim = true;
  tap(env);
  assert.equal(env.enemies.hits.length, 1);
  const h = env.enemies.hits[0];
  assert.deepEqual([h.id, h.damage, h.weak, h.fromX, h.fromZ], [7, W.DAMAGE, false, 0, 0]);
  assert.equal(s.hp, 1000 - W.DAMAGE);
  const e = env.events.find((x) => x.name === 'shot-hit');
  assert.deepEqual([e.weak, e.killed], [false, false]);
  near(e.z, -20 + 0.75, 0.02, 'the impact is on the near face of the sphere');
  assert.equal(env.count('shot-miss'), 0);
  assert.equal(env.player.fired, 1, 'the player is told it fired');
  assert.equal(env.player.recoil.length, 1);
  assert.ok(env.player.recoil[0].pitch > 0 && env.player.recoil[0].pitch <= W.RECOIL_PITCH && Math.abs(env.player.recoil[0].yaw) < W.RECOIL_PITCH);
  assert.equal(env.player.aiming, true, 'weapon.js writes player.aiming from the input');
  env.input.aim = false;
  step(env, 1);
  assert.equal(env.player.aiming, false);
});

test('an eye hit is a weak hit for DAMAGE * WEAK_MULT, and only from the front', () => {
  const front = sentry(1, CAM[0], CAM[1], -20, +1);
  const env = make({ targets: [front] });
  env.input.aim = true;
  tap(env);
  assert.deepEqual([env.enemies.hits[0].damage, env.enemies.hits[0].weak], [W.DAMAGE * W.WEAK_MULT, true]);
  assert.equal(env.events.find((x) => x.name === 'shot-hit').weak, true);
  const back = make({ targets: [sentry(2, CAM[0], CAM[1], -20, -1)] });
  back.input.aim = true;
  tap(back);
  assert.deepEqual([back.enemies.hits[0].damage, back.enemies.hits[0].weak], [W.DAMAGE, false], 'the eye is shielded from behind');
});

test('a kill is reported, and a destroyed sentry is not a target any more', () => {
  const s = sentry(3, CAM[0], CAM[1], -15, -1, W.DAMAGE * 2);
  const env = make({ targets: [s] });
  env.input.aim = true;
  tap(env); tap(env);
  assert.deepEqual(env.events.filter((x) => x.name === 'shot-hit').map((x) => x.killed), [false, true]);
  assert.equal(env.weapon.stats.kills, 1);
  tap(env);
  assert.equal(env.enemies.hits.length, 2, 'the third shot passes through where it was');
  assert.equal(env.count('shot-miss'), 1);
  assert.equal(env.weapon.onTarget, false);
});

test('terrain, obstacles, the world line of sight and the sea all stop a shot', () => {
  const s = () => sentry(1, CAM[0], CAM[1], -30);
  const ridge = make({ targets: [s()], world: { heightAt: (x, z) => (z < -10 && z > -14 ? 8 : 0) } });
  ridge.input.aim = true;
  tap(ridge);
  assert.equal(ridge.enemies.hits.length, 0, 'a ridge in the way');
  near(ridge.events.find((x) => x.name === 'shot-miss').z, -10, 0.05, 'the shot ends on the ridge');
  assert.equal(ridge.weapon.onTarget, false);

  const trunk = make({ targets: [s()], world: { obstacles: [{ x: CAM[0], z: -12, r: 1 }] } });
  trunk.input.aim = true;
  tap(trunk);
  assert.equal(trunk.enemies.hits.length, 0, 'an obstacle in the way');
  near(trunk.events.find((x) => x.name === 'shot-miss').z, -11, 0.05, 'the shot ends on the obstacle');
  assert.equal(trunk.weapon.onTarget, false);

  // An obstacle is 3 m tall: a shot over the top of it still lands.
  const high = sentry(2, CAM[0], 9, -30);
  const over = make({ targets: [high], world: { obstacles: [{ x: CAM[0], z: -12, r: 1 }] } });
  over.input.aim = true;
  aimAt(over, 0, Math.atan2(9 - CAM[1], 30 + CAM[2]));
  tap(over);
  assert.equal(over.enemies.hits.length, 1, 'over the top of a low obstacle');

  const fog = make({ targets: [s()], world: { lineOfSight: () => false } });
  fog.input.aim = true;
  tap(fog);
  assert.equal(fog.enemies.hits.length, 0, 'the world says there is no line of sight');
  assert.equal(fog.weapon.onTarget, false);

  const sunk = make({ targets: [sentry(4, CAM[0], -3, -20)], world: { heightAt: () => -10 } });
  sunk.world.seaLevel = 0;
  sunk.input.aim = true;
  aimAt(sunk, 0, Math.atan2(-3 - CAM[1], 20 + CAM[2]));
  tap(sunk);
  assert.equal(sunk.enemies.hits.length, 0, 'a shot stops at the water');
  near(sunk.events.find((x) => x.name === 'shot-miss').y, 0, 0.05, 'on the surface');

  const clear = make({ targets: [s()] });
  clear.input.aim = true;
  tap(clear);
  assert.equal(clear.enemies.hits.length, 1, 'and with nothing in the way it lands');
  assert.equal(clear.weapon.onTarget, true);
});

test('range: nothing past RANGE is hit, and nothing between the camera and the player', () => {
  const far = make({ targets: [sentry(1, CAM[0], CAM[1], CAM[2] - W.RANGE - 2)], difficulty: EASY });
  far.input.aim = true;
  tap(far);
  assert.equal(far.enemies.hits.length, 0, 'beyond range, even with full aim assist');
  assert.equal(far.weapon.onTarget, false);
  const edge = make({ targets: [sentry(1, CAM[0], CAM[1], CAM[2] - W.RANGE + 2)] });
  edge.input.aim = true;
  tap(edge);
  assert.equal(edge.enemies.hits.length, 1, 'just inside range');

  const behind = make({ targets: [sentry(1, CAM[0], CAM[1], 2.5)], difficulty: EASY });   // between the camera and the player
  behind.input.aim = true;
  step(behind, 5);
  assert.equal(behind.weapon.onTarget, false);
  tap(behind);
  assert.equal(behind.enemies.hits.length, 0, 'the shot starts at the player, not at the camera');
  const rear = make({ targets: [sentry(1, CAM[0], CAM[1], 30)], difficulty: EASY });       // behind the camera
  tap(rear);
  assert.equal(rear.enemies.hits.length, 0);
});

test('fire rate is FIRE_INTERVAL while the trigger is held, at any frame rate', () => {
  for (const dt of [DT, 0.05, 1 / 144]) {
    const env = make({ difficulty: EASY });
    env.input.fire = true;
    const seconds = 10, n = Math.round(seconds / dt);
    step(env, n, null, dt);
    near(env.count('shot'), seconds / W.FIRE_INTERVAL, 1.5, `shots in ${seconds} s at dt ${dt.toFixed(4)}`);
  }
  // A single quick tap between frames still fires exactly once.
  const env = make();
  tap(env, 60);
  assert.equal(env.count('shot'), 1);
});

test('magazine, automatic reload, a partial last magazine, then dry', () => {
  const env = make({ difficulty: { ...NO_ASSIST, startReserve: 17 } });
  assert.deepEqual([env.weapon.mag, env.weapon.reserve, env.weapon.reloading], [W.MAG, 17, 0]);
  env.input.fire = true;
  let seen = W.MAG;
  step(env, 150, () => {
    if (env.count('reload-start') > 0) return;
    assert.ok(env.weapon.mag === seen || env.weapon.mag === seen - 1, 'counts down one round at a time');
    seen = env.weapon.mag;
  });
  assert.equal(seen, 0, 'to empty');
  // 12 shots, an automatic reload, and firing again.
  assert.equal(env.count('reload-start'), 1, 'firing on empty starts the reload');
  const first = env.events.findIndex((e) => e.name === 'reload-start');
  assert.equal(env.events.slice(0, first).filter((e) => e.name === 'shot').length, W.MAG, 'a full magazine before the reload');

  // Time the reload exactly on a fresh gun.
  const timed = make({ difficulty: { ...NO_ASSIST, startReserve: 17 } });
  timed.input.fire = true;
  let started = -1, done = -1, shotsDuring = 0, progress = [];
  step(timed, 500, (i) => {
    if (started < 0 && timed.weapon.reloading > 0) started = i;
    if (started >= 0 && done < 0) {
      if (timed.weapon.reloading === 0) done = i; else progress.push(timed.weapon.reloading);
    }
  });
  near((done - started) * DT, W.RELOAD_SECONDS, 2 * DT, 'reload time');
  assert.ok(progress.every((p, i) => p > 0 && p <= 1 && (i === 0 || p >= progress[i - 1])), 'progress rises from 0 to 1');
  assert.ok(progress[progress.length - 1] > 0.97);
  const a = timed.events.findIndex((e) => e.name === 'reload-start'), b = timed.events.findIndex((e) => e.name === 'reload-done');
  shotsDuring = timed.events.slice(a, b).filter((e) => e.name === 'shot').length;
  assert.equal(shotsDuring, 0, 'no shots during a reload, trigger held');
  assert.deepEqual([timed.events[b].mag, timed.events[b].reserve], [W.MAG, 5], 'a full magazine moved from the reserve');

  // Run it dry: 12 + 12 + 5 shots, two reloads, then clicks.
  step(timed, 900);
  assert.equal(timed.count('shot'), W.MAG * 2 + 5);
  assert.equal(timed.count('reload-done'), 2);
  const last = timed.events.filter((e) => e.name === 'reload-done')[1];
  assert.deepEqual([last.mag, last.reserve], [5, 0], 'the last magazine is a partial one');
  assert.deepEqual([timed.weapon.mag, timed.weapon.reserve, timed.weapon.reloading], [0, 0, 0]);
  const dry = timed.count('dry');
  assert.ok(dry >= 3, `dry clicks while the trigger is held on an empty gun: ${dry}`);
  assert.ok(dry < 60, 'but not every frame');
  const shots = timed.count('shot');
  timed.input.fire = false;
  step(timed, 30);
  timed.input.reloadPressed = true;
  step(timed, 1);
  assert.equal(timed.weapon.reloading, 0, 'nothing to reload with');
  tap(timed);
  assert.equal(timed.count('shot'), shots, 'no shot from an empty gun');
  assert.equal(timed.count('dry'), dry + 1, 'a pull on empty is one dry click');

  // Ammunition found later goes to the reserve; the next pull reloads.
  assert.equal(timed.weapon.addAmmo(7), 7);
  assert.deepEqual([timed.weapon.mag, timed.weapon.reserve], [0, 7]);
  tap(timed, 100);
  assert.deepEqual([timed.weapon.mag, timed.weapon.reserve], [7, 0]);
  tap(timed);
  assert.equal(timed.count('shot'), shots + 1);
  for (const bad of [0, -5, NaN, undefined]) assert.equal(timed.weapon.addAmmo(bad), 0);
  assert.equal(timed.weapon.addAmmo(2.9), 2, 'whole rounds only');
  assert.equal(timed.weapon.reserve, 2);
});

test('R reloads only when it is useful', () => {
  const env = make({ difficulty: { ...NO_ASSIST, startReserve: 3 } });
  env.input.reloadPressed = true;
  step(env, 2);
  assert.equal(env.count('reload-start'), 0, 'a full magazine does not reload');
  tap(env); tap(env);
  assert.equal(env.weapon.mag, W.MAG - 2);
  env.input.reloadPressed = true;
  step(env, 1);
  assert.ok(env.weapon.reloading > 0, 'R starts a reload');
  assert.equal(env.player.reloadProgress, env.weapon.reloading, 'the player is given the progress for its pose');
  env.input.reloadPressed = true;                            // pressing again mid-reload changes nothing
  env.input.fire = true; env.input.firePressed = true;       // and neither does the trigger
  step(env, 45);
  assert.equal(env.count('reload-start'), 1);
  assert.equal(env.count('shot'), 2);
  env.input.fire = false;
  step(env, 60);
  assert.deepEqual([env.weapon.mag, env.weapon.reserve, env.weapon.reloading], [W.MAG, 1, 0], 'only the missing rounds are taken');
  assert.equal(env.player.reloadProgress, 0);
  tap(env);
  env.input.reloadPressed = true;
  step(env, 100);
  assert.deepEqual([env.weapon.mag, env.weapon.reserve], [W.MAG, 0]);
  tap(env);
  env.input.reloadPressed = true;
  step(env, 5);
  assert.equal(env.weapon.reloading, 0, 'no reserve, no reload');
});

test('infinite ammo never reloads and never runs out over 500 shots', () => {
  const env = make({ difficulty: EASY });
  assert.equal(env.weapon.reserve, Infinity);
  env.input.fire = true;
  let i = 0;
  while (env.count('shot') < 500 && i < 20000) { step(env, 10, () => { if (i % 50 === 0) env.input.reloadPressed = true; }); i += 10; }
  assert.equal(env.count('shot'), 500);
  assert.equal(env.count('reload-start') + env.count('dry'), 0);
  assert.deepEqual([env.weapon.mag, env.weapon.reserve, env.weapon.reloading], [W.MAG, Infinity, 0]);
  assert.equal(env.weapon.addAmmo(12), 0, 'nothing to add to');
  assert.equal(env.weapon.reserve, Infinity);
});

test('aim assist: magnetism bends a near miss, within the cone only, never through terrain', () => {
  const target = () => sentry(1, CAM[0], CAM[1], -30);
  const rho = angular(target());
  const shot = (assist, offset, world) => {
    const env = make({ targets: [target()], difficulty: { ...NO_ASSIST, aimAssist: assist }, world });
    env.input.aim = true;
    aimAt(env, offset);
    let hits = 0;
    for (let i = 0; i < 12; i += 1) { tap(env, 25); }
    hits = env.enemies.hits.length;
    assert.equal(env.weapon.onTarget, false, 'the bare crosshair is off the target either way');
    return { hits, env };
  };
  const justOutside = rho + 0.02;
  assert.equal(shot(0, justOutside).hits, 0, 'no assist: a near miss is a miss');
  const helped = shot(1, justOutside);
  assert.equal(helped.hits, 12, 'full assist: the same shot lands');
  assert.ok(helped.env.enemies.hits.every((h) => h.damage === W.DAMAGE && h.weak === false), 'a bent shot is a body hit');
  assert.equal(shot(1, -justOutside).hits, 12, 'on either side');
  assert.equal(shot(1, rho + W.ASSIST_CONE + 0.02).hits, 0, 'not beyond the cone');
  assert.equal(shot(0.45, rho + W.ASSIST_CONE * 0.45 + 0.02).hits, 0, 'the cone scales with the difficulty');
  assert.equal(shot(0.45, rho + W.ASSIST_CONE * 0.45 - 0.02).hits, 12);
  assert.equal(shot(1, justOutside, { heightAt: (x, z) => (z < -10 && z > -14 ? 8 : 0) }).hits, 0, 'never through terrain');
  assert.equal(shot(1, justOutside, { obstacles: [{ x: CAM[0] - 0.5, z: -12, r: 1.5 }] }).hits, 0, 'never through an obstacle');
  assert.equal(shot(1, justOutside, { lineOfSight: () => false }).hits, 0, 'never without line of sight');
  // Beyond range the assist does nothing either.
  const far = make({ targets: [sentry(1, CAM[0], CAM[1], CAM[2] - W.RANGE - 3)], difficulty: EASY });
  far.input.aim = true;
  aimAt(far, 0.02);
  for (let i = 0; i < 6; i += 1) tap(far, 25);
  assert.equal(far.enemies.hits.length, 0);
  // With two targets in the cone the closer one to the shot is chosen.
  const two = make({ targets: [sentry(1, CAM[0] - 2.2, CAM[1], -30), sentry(2, CAM[0] + 3.4, CAM[1], -30)], difficulty: EASY });
  two.input.aim = true;
  for (let i = 0; i < 6; i += 1) tap(two, 25);
  assert.ok(two.enemies.hits.length === 6 && two.enemies.hits.every((h) => h.id === 1), 'the nearer edge wins');
});

test('aim assist: friction slows the look on a target, and not at all without assist', () => {
  const on = (assist, offset = 0, world) => {
    const env = make({ targets: [sentry(1, CAM[0], CAM[1], -30)], difficulty: { ...NO_ASSIST, aimAssist: assist }, world });
    aimAt(env, offset);
    step(env, 40);
    return env;
  };
  const full = on(1);
  assert.equal(full.weapon.onTarget, true);
  near(full.player.lookScale, 1 - W.ASSIST_FRICTION, 0.01, 'full friction on target');
  near(on(0.45).player.lookScale, 1 - W.ASSIST_FRICTION * 0.45, 0.01, 'scaled friction');
  const none = on(0);
  assert.equal(none.weapon.onTarget, true, 'onTarget does not depend on assist');
  assert.equal(none.player.lookScale, 1, 'no friction without assist');
  const rho = angular(sentry(1, CAM[0], CAM[1], -30));
  near(on(1, rho + 0.01).player.lookScale, 1 - W.ASSIST_FRICTION, 0.01, 'friction holds just off the edge too');
  assert.equal(on(1, rho + 0.01).weapon.onTarget, false);
  assert.equal(on(1, rho + W.ASSIST_CONE).player.lookScale, 1, 'and lets go further out');
  assert.equal(on(1, 0, { heightAt: (x, z) => (z < -10 && z > -14 ? 8 : 0) }).player.lookScale, 1, 'no friction through a ridge');
  // It eases in and out rather than snapping.
  const env = on(1, 0.5);
  aimAt(env, 0);
  step(env, 1);
  assert.ok(env.player.lookScale < 1 && env.player.lookScale > 1 - W.ASSIST_FRICTION + 0.05, `eases in: ${env.player.lookScale}`);
  step(env, 40);
  aimAt(env, 0.5);
  step(env, 40);
  assert.equal(env.player.lookScale, 1, 'and releases completely');
});

test('spread: hip against aimed, moving against still, bloom and recovery', () => {
  const env = make();
  step(env, 5);
  near(env.weapon.spread, W.SPREAD_HIP, 1e-9, 'from the hip, standing');
  env.input.aim = true;
  step(env, 5);
  near(env.weapon.spread, W.SPREAD_AIM, 1e-9, 'aimed, standing');
  env.player.velocity.set(CFG.PLAYER.SPRINT, 0, 0);
  step(env, 5);
  near(env.weapon.spread, W.SPREAD_AIM + W.SPREAD_MOVE, 1e-9, 'aimed at full run speed');
  env.player.velocity.set(CFG.PLAYER.WALK, 0, 0);
  step(env, 5);
  const walking = env.weapon.spread;
  assert.ok(walking > W.SPREAD_AIM + 0.005 && walking < W.SPREAD_AIM + W.SPREAD_MOVE, 'scaled by speed');
  env.input.aim = false;
  step(env, 5);
  assert.ok(env.weapon.spread > walking + 0.02, 'hip and moving is the widest');
  env.player.velocity.set(0, 0, 0);
  env.player.crouching = true;
  step(env, 5);
  assert.ok(env.weapon.spread < W.SPREAD_HIP, 'a crouch steadies the hip');
  env.player.crouching = false; env.player.grounded = false;
  step(env, 5);
  assert.ok(env.weapon.spread > W.SPREAD_HIP, 'jumping does the opposite');
  env.player.grounded = true;

  // Bloom: each shot adds SPREAD_PER_SHOT, held fire piles it up to a cap, and it is gone in about 0.35 s.
  env.input.aim = true;
  step(env, 5);
  env.input.fire = true; env.input.firePressed = true;
  step(env, 1);
  near(env.weapon.spread, W.SPREAD_AIM + W.SPREAD_PER_SHOT, 1e-9, 'one shot of bloom');
  let peak = 0;
  step(env, 120, () => { peak = Math.max(peak, env.weapon.spread); });
  assert.ok(peak > W.SPREAD_AIM + W.SPREAD_PER_SHOT * 1.1 && peak < W.SPREAD_AIM + W.SPREAD_PER_SHOT * 4.001, `held fire blooms, within a cap: ${peak}`);
  env.input.fire = false;
  step(env, Math.round(0.35 / DT));
  assert.ok(env.weapon.spread < W.SPREAD_AIM + W.SPREAD_PER_SHOT * 0.12, `recovered after 0.35 s: ${env.weapon.spread}`);
  step(env, 60);
  near(env.weapon.spread, W.SPREAD_AIM, 1e-4, 'and fully soon after');
});

test('statistically, shots land inside the spread they were fired with', () => {
  const sample = (aim, n) => {
    const env = make({ difficulty: ENDLESS });
    env.input.aim = aim;
    aimAt(env, 0.3, 0.2);                                    // up and away, so nothing but range ends the shot
    for (let i = 0; i < n; i += 1) tap(env, 40);             // bloom has gone before each shot
    const o = new THREE.Vector3(...CAM), d = new THREE.Vector3();
    const angles = env.events.filter((e) => e.name === 'shot-miss').map((e) => {
      d.set(e.x, e.y, e.z).sub(o);
      near(d.length(), W.RANGE, 1e-6, 'a miss ends at RANGE');
      return Math.acos(Math.min(1, d.normalize().dot(env.player.aimDir)));
    });
    assert.equal(angles.length, n);
    return { max: Math.max(...angles), mean: angles.reduce((a, b) => a + b, 0) / n, angles };
  };
  const aimed = sample(true, 300);
  assert.ok(aimed.max <= W.SPREAD_AIM + 1e-4, `every aimed shot is inside SPREAD_AIM: ${aimed.max}`);
  near(aimed.mean, (2 / 3) * W.SPREAD_AIM, 0.12 * W.SPREAD_AIM, 'spread evenly over the disc, not bunched or ringed');
  assert.ok(aimed.max > 0.85 * W.SPREAD_AIM, 'and it uses the whole of it');
  const hip = sample(false, 300);
  assert.ok(hip.max <= W.SPREAD_HIP + 1e-4 && hip.max > W.SPREAD_AIM * 3, `hip shots scatter more: ${hip.max}`);
  near(hip.mean, (2 / 3) * W.SPREAD_HIP, 0.12 * W.SPREAD_HIP, 'hip mean');
  // At 25 m an aimed shot always lands on a sentry's body; from the hip some miss.
  const count = (aim) => {
    const env = make({ targets: [sentry(1, CAM[0], CAM[1], CAM[2] - 25, -1, 1e6)], difficulty: ENDLESS });
    env.input.aim = aim;
    for (let i = 0; i < 150; i += 1) tap(env, 40);
    return env.enemies.hits.length;
  };
  assert.equal(count(true), 150);
  const fromHip = count(false);
  assert.ok(fromHip < 150 && fromHip > 75, `from the hip at 25 m: ${fromHip} of 150`);
});

test('every shot is heard once, announced once, and kicks once', () => {
  const env = make({ targets: [sentry(1, CAM[0], CAM[1], -20)] });
  env.player.position.set(3, 0, -2);
  env.player.aimOrigin.set(3 + CAM[0], CAM[1], -2 + CAM[2]);
  env.input.fire = true;
  step(env, 200);
  const shots = env.count('shot');
  assert.equal(shots, W.MAG, 'a magazine');
  assert.equal(env.enemies.heard.length, shots);
  assert.ok(env.enemies.heard.every((h) => h.x === 3 && h.z === -2 && h.radius === W.SHOT_HEAR_RANGE), 'heard from where the player stands');
  assert.ok(env.events.filter((e) => e.name === 'shot').every((e) => e.x === 3 && e.z === -2));
  assert.equal(env.player.fired, shots);
  assert.equal(env.player.recoil.length, shots);
  assert.equal(env.count('shot-hit') + env.count('shot-miss'), shots, 'each shot is a hit or a miss');
  assert.equal(env.weapon.stats.shots, shots);
  assert.equal(env.weapon.stats.hits, env.count('shot-hit'));
});

test('no shooting while swimming or dead; the gun comes down', () => {
  const env = make({ targets: [sentry(1, CAM[0], CAM[1], -20)], difficulty: EASY });
  env.input.fire = true; env.input.aim = true;
  env.player.swimming = true;
  step(env, 120);
  assert.equal(env.count('shot'), 0, 'swimming');
  assert.deepEqual([env.player.aiming, env.weapon.onTarget], [false, false]);
  env.player.swimming = false;
  step(env, 30);
  assert.ok(env.count('shot') >= 2, 'out of the water it works again');
  assert.equal(env.player.aiming, true);
  const before = env.count('shot');
  env.player.hp = 0;
  step(env, 120);
  assert.equal(env.count('shot'), before, 'dead');
  assert.equal(env.player.aiming, false);
  // Bad frame times are ignored or clamped.
  env.player.hp = 100;
  for (const bad of [NaN, -1, 0, Infinity]) env.weapon.update(bad);
  env.weapon.update(5);
  assert.ok(env.count('shot') <= before + 1);
});

test('tracer, muzzle flash and spark appear for a shot, fade, and are pooled', () => {
  const env = make({ targets: [sentry(1, CAM[0], CAM[1], -20, +1)] });
  const group = env.ctx.scene.children.find((c) => c.name === 'weapon');
  const total = countObjects(env.ctx.scene);
  const visible = () => group.children.filter((c) => c.visible);
  assert.equal(visible().length, 0, 'nothing shows before a shot');
  let lights = 0;
  env.ctx.scene.traverse((o) => { if (o.isLight) lights += 1; });
  assert.equal(lights, 0, 'no lights');
  env.input.aim = true; env.input.fire = true; env.input.firePressed = true;
  step(env, 1);
  env.input.fire = false;
  const shown = visible();
  assert.ok(shown.length >= 3, `tracer, flash and spark: ${shown.length}`);
  assert.ok(shown.some((c) => c.isPoints), 'spark particles');
  const tracer = shown.find((c) => c.isMesh && c.scale.z > 5);
  assert.ok(tracer, 'a tracer');
  const hit = env.events.find((e) => e.name === 'shot-hit');
  const a = new THREE.Vector3(0, 0, -0.5).applyMatrix4(tracer.matrix.compose(tracer.position, tracer.quaternion, tracer.scale));
  const b = new THREE.Vector3(0, 0, 0.5).applyMatrix4(tracer.matrix);
  near(b.distanceTo(new THREE.Vector3(hit.x, hit.y, hit.z)), 0, 1e-6, 'the tracer ends at the impact');
  assert.ok(a.distanceTo(env.player.position) < 1.6 && a.y > 1, `and starts at the gun: ${a.toArray()}`);
  const weakColour = shown.find((c) => c.isPoints).material.color.getHex();
  step(env, Math.ceil(0.1 / DT));
  assert.ok(!visible().some((c) => c.isMesh && c.scale.z > 5), 'the tracer has gone after 0.1 s');
  step(env, 30);
  assert.equal(visible().length, 0, 'everything has faded');

  // Ground and body impacts look different from a weak-point hit.
  const ground = make();
  ground.input.aim = true;
  aimAt(ground, 0, -0.3);
  ground.input.fire = true; ground.input.firePressed = true;
  step(ground, 1);
  const gg = ground.ctx.scene.children.find((c) => c.name === 'weapon');
  const groundColour = gg.children.find((c) => c.visible && c.isPoints).material.color.getHex();
  near(ground.events.find((e) => e.name === 'shot-miss').y, 0, 0.02, 'a miss into the ground ends on it');
  const body = make({ targets: [sentry(1, CAM[0], CAM[1], -20, -1)] });
  body.input.aim = true; body.input.fire = true; body.input.firePressed = true;
  step(body, 1);
  const bodyColour = body.ctx.scene.children.find((c) => c.name === 'weapon').children.find((c) => c.visible && c.isPoints).material.color.getHex();
  assert.equal(new Set([weakColour, groundColour, bodyColour]).size, 3, 'three kinds of impact');

  // Hundreds of shots later the scene holds exactly what it did at the start.
  env.input.fire = true;
  for (let i = 0; i < 120; i += 1) { step(env, 30); env.weapon.addAmmo(12); }
  assert.ok(env.count('shot') > 150);
  assert.equal(countObjects(env.ctx.scene), total, 'effects are pooled, not created per shot');
});

test('dispose leaves the scene empty and frees what it made', () => {
  const env = make({ targets: [sentry(1, CAM[0], CAM[1], -20)] });
  env.input.fire = true;
  step(env, 60);
  const group = env.ctx.scene.children.find((c) => c.name === 'weapon');
  const owned = new Set();
  group.traverse((o) => { if (o.geometry) owned.add(o.geometry); if (o.material) owned.add(o.material); });
  let freed = 0;
  for (const r of owned) r.addEventListener('dispose', () => { freed += 1; });
  assert.ok(owned.size >= 10);
  env.player.aiming = true; env.player.lookScale = 0.4;
  env.weapon.dispose();
  assert.equal(countObjects(env.ctx.scene), 0);
  assert.equal(env.ctx.scene.children.length, 0);
  assert.equal(freed, owned.size, 'every geometry and material');
  assert.deepEqual([env.player.aiming, env.player.lookScale], [false, 1], 'the player is left in a neutral state');
  const shots = env.count('shot');
  env.weapon.dispose(); env.weapon.update(DT);
  assert.equal(env.count('shot'), shots, 'and it is inert');
});

test('difficulty: ammunition and assist come from DIFFICULTIES, and normal is the default', () => {
  for (const d of DIFFICULTIES) {
    const env = make({ difficulty: d });
    assert.equal(env.weapon.mag, W.MAG, `${d.id}: starts with a full magazine`);
    assert.equal(env.weapon.reserve, d.infiniteAmmo ? Infinity : d.startReserve, `${d.id}: reserve`);
    env.weapon.dispose();
  }
  const ctx = makeCtx();
  const plain = createWeapon({ scene: ctx.scene, camera: stubCamera(), world: stubWorld(), player: stubPlayer(), enemies: fakeEnemies([]), input: stubInput(), bus: ctx.bus });
  assert.equal(plain.reserve, difficultyById().startReserve);
  // With a player that has no aimOrigin (a bare stand-in), the camera itself is used.
  plain.update(DT); frames += 1;
  assert.equal(plain.onTarget, false);
  plain.dispose();
});

test('with the real player: the shot goes through the crosshair, the body turns, the tracer leaves the muzzle', () => {
  const ctx = makeCtx();
  const events = [];
  for (const name of EVENTS) ctx.bus.on(name, (data) => events.push({ name, ...data }));
  const world = stubWorld({ heightAt: () => 0, obstacles: [], spawn: { x: 0, z: 0, yaw: 0 } });
  const input = stubInput({ fire: false, firePressed: false, aim: false, reloadPressed: false });
  const camera = stubCamera();
  const player = createPlayer({ scene: ctx.scene, camera, world, input, bus: ctx.bus, difficulty: NO_ASSIST });
  const s = sentry(1, 0, 0, 0, -1, 1e6);
  const enemies = fakeEnemies([s]);
  const weapon = createWeapon({ scene: ctx.scene, camera, world, player, enemies, input, bus: ctx.bus, difficulty: NO_ASSIST });
  const frame = (n, each) => {
    for (let i = 0; i < n; i += 1) {
      if (each) each(i);
      player.update(DT); weapon.update(DT);
      input.endFrame(); input.firePressed = false; input.reloadPressed = false;
      frames += 1;
    }
  };
  // Look 1.2 rad to the right and a little up, aim, and put a sentry 25 m along the crosshair.
  input.lookDX = 1.2; input.lookDY = -0.25;
  frame(1);
  input.aim = true;
  frame(40);
  assert.equal(player.aiming, true);
  s.position.copy(player.aimOrigin).addScaledVector(player.aimDir, 25);
  s.eye.copy(s.position).addScaledVector(player.aimDir, 0.6);
  frame(2);
  assert.equal(weapon.onTarget, true, 'the crosshair is on it');
  near(Math.cos(player.yaw - player.camYaw), 1, 1e-3, 'the body faces the camera heading while aiming');
  assert.ok(player.character.gunDrawn && player.character.aimWeight > 0.95, 'the pistol is up');
  const noise = player.noise, pitch = camera.rotation.x;
  input.fire = true; input.firePressed = true;
  frame(1);
  input.fire = false;
  assert.equal(enemies.hits.length, 1, 'hit through the crosshair at 25 m');
  assert.ok(player.noise === 1 && noise < 0.1, 'a shot is loud');
  frame(1);
  assert.ok(camera.rotation.x > pitch + W.RECOIL_PITCH * 0.3, 'the camera kicks up');
  // The tracer that was drawn starts at the gun's muzzle, near the right hand.
  const group = ctx.scene.children.find((c) => c.name === 'weapon');
  const tracer = group.children.find((c) => c.isMesh && c.scale.z > 5);
  const start = new THREE.Vector3(0, 0, -0.5).applyMatrix4(new THREE.Matrix4().compose(tracer.position, tracer.quaternion, tracer.scale));
  const hand = player.character.joints.armR.wrist.getWorldPosition(new THREE.Vector3());
  assert.ok(start.distanceTo(hand) < 0.45, `tracer starts ${start.distanceTo(hand).toFixed(2)} m from the gun hand`);
  frame(60);
  near(camera.rotation.x, pitch, 2e-3, 'and the aim comes back to where it was');

  // Hip fire: no aim button, the gun still comes up and the body still turns to the camera.
  input.aim = false;
  frame(300);
  assert.equal(player.character.gunDrawn, false, 'holstered again after a few idle seconds');
  input.lookDX = -2.0;
  frame(1);
  assert.ok(Math.abs(Math.cos(player.yaw - player.camYaw)) < 0.9, 'standing still, the body does not follow the camera');
  input.fire = true;
  frame(30);
  near(Math.cos(player.yaw - player.camYaw), 1, 0.01, 'firing from the hip turns the body to the camera');
  assert.equal(player.character.gunDrawn, true);
  input.fire = false;
  // A reload shows on the body and ends by itself.
  input.reloadPressed = true;
  frame(1);
  assert.ok(weapon.reloading > 0);
  frame(30);
  assert.ok(player.reloadProgress > 0.3 && player.reloadProgress < 0.4);
  frame(70);
  assert.deepEqual([weapon.reloading, player.reloadProgress, weapon.mag], [0, 0, W.MAG]);
  // Swimming puts the gun away.
  input.aim = true;
  world.seaLevel = 5;
  frame(60);
  assert.equal(player.swimming, true);
  assert.equal(player.aiming, false);
  const shots = events.filter((e) => e.name === 'shot').length;
  input.fire = true;
  frame(60);
  assert.equal(events.filter((e) => e.name === 'shot').length, shots);
  weapon.dispose(); player.dispose();
  assert.equal(countObjects(ctx.scene), 0);
});

assert.ok(frames >= 2000, 'stepped at least 2,000 frames');
process.stdout.write(`\n${passed} tests passed, ${frames} frames stepped\n`);
