// Player and input tests. Run from the tidebreak folder: node tests/player.test.mjs
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CFG, WEAPON, SETTINGS, VEHICLES, DEFAULT_LOOK, normaliseLook, difficultyById } from '../src/config.js';
import { mulberry32 } from '../src/util.js';
import { createPlayer } from '../src/player.js';
import * as inputModule from '../src/input.js';
import { stubWorld, stubInput, stubCamera, makeCtx, countObjects } from './stubs.mjs';

const P = CFG.PLAYER;
const DT = 1 / 60;
let frames = 0, passed = 0;

function make(worldOverrides = {}, look, difficulty) {
  const ctx = makeCtx();
  ctx.bus.on('heal', (data) => ctx.events.push({ name: 'heal', ...data }));
  const world = stubWorld(worldOverrides);
  const input = stubInput();
  const camera = stubCamera();
  const player = createPlayer({ scene: ctx.scene, camera, world, input, bus: ctx.bus, look, difficulty });
  return { ctx, world, input, camera, player, events: ctx.events };
}

/** Step the player; every frame checks finiteness and that the camera is above ground and sea. */
function step(env, n, dt = DT, each) {
  const { player, camera, world, input } = env;
  for (let i = 0; i < n; i += 1) {
    if (each) each(i);
    player.update(dt);
    input.endFrame();
    frames += 1;
    const p = player.position, c = camera.position;
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z), 'position is finite');
    assert.ok(Number.isFinite(player.velocity.x + player.velocity.y + player.velocity.z), 'velocity is finite');
    assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.z), 'camera is finite');
    assert.ok(c.y >= world.heightAt(c.x, c.z) - 1e-6, `camera under terrain: ${c.y} < ${world.heightAt(c.x, c.z)}`);
    assert.ok(c.y >= world.seaLevel - 1e-6, `camera under the sea: ${c.y} < ${world.seaLevel}`);
    assert.ok(player.noise >= 0 && player.noise <= 1 && player.stamina >= 0 && player.stamina <= 1);
    assert.ok(Math.hypot(p.x, p.z) <= CFG.WORLD_RADIUS + 1e-6, 'inside the world radius');
  }
}

function test(name, fn) {
  fn();
  passed += 1;
  process.stdout.write(`ok  ${name}\n`);
}

const hSpeed = (pl) => Math.hypot(pl.velocity.x, pl.velocity.z);
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: got ${a}, wanted ${b} +/- ${tol}`);
const flat = { heightAt: () => 0, spawn: { x: 0, z: 0, yaw: 0 }, obstacles: [] };
/** Shortest signed angle from a to b. */
const angle = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

test('walks in the camera forward direction at WALK speed, starting snappily', () => {
  const env = make();
  const { player, input } = env;
  const z0 = player.position.z;
  input.move.z = 1;
  step(env, 12);
  assert.ok(hSpeed(player) > P.WALK * 0.95, 'reaches walk speed within 0.2 s');
  step(env, 108);
  near(hSpeed(player), P.WALK, 0.05, 'walk speed');
  near(player.position.x, 0, 1e-6, 'no sideways drift at yaw 0');
  near(z0 - player.position.z, P.WALK * 2, 0.6, 'distance covered towards -Z');
  near(player.noise, 0.5, 0.03, 'walking noise');
  input.move.z = 0;
  step(env, 15);
  assert.ok(hSpeed(player) < 0.01, 'stops within a quarter of a second');
  step(env, 45);
  assert.ok(player.noise < 0.02, 'still is silent');
});

test('movement follows the camera after looking and strafing', () => {
  const env = make(flat);
  const { player, input } = env;
  input.lookDX = Math.PI / 2;                 // mouse to the right: turn right, now facing +X
  input.move.z = 1;
  step(env, 60);
  assert.ok(player.position.x > 5 && Math.abs(player.position.z) < 0.01, 'forward is +X after a right turn');
  near(player.camYaw, -Math.PI / 2, 1e-9, 'camera yaw');
  input.move.z = 0; input.move.x = 1;         // strafe right while facing +X: moves towards +Z
  const z0 = player.position.z;
  step(env, 60);
  assert.ok(player.position.z - z0 > 5, 'strafe right goes to the camera right');
  near(Math.cos(player.yaw - Math.atan2(-0, -1)), 1, 0.01, 'character faces its movement direction');
  input.move.x = 0; input.lookDY = 99;
  step(env, 2);
  assert.ok(player.camPitch >= -1.2 - 1e-9 && player.camPitch <= 0.55 + 1e-9, 'pitch clamps');
  input.lookDY = -99;
  step(env, 2);
  assert.ok(player.camPitch <= 0.55 + 1e-9, 'pitch clamps upward');
});

test('sprint is faster, drains stamina, locks out when empty, then regenerates', () => {
  const env = make(flat);
  const { player, input } = env;
  input.move.z = 1; input.sprint = true;
  step(env, 120);
  near(hSpeed(player), P.SPRINT, 0.05, 'sprint speed');
  near(player.stamina, 1 - P.STAMINA_DRAIN * 2, 0.02, 'stamina after 2 s');
  near(player.noise, 1, 0.03, 'sprint noise');
  assert.ok(env.camera.fov > 60.5, 'field of view kicks while sprinting');
  step(env, 240);
  assert.equal(player.stamina < 0.2, true, 'stamina ran out');
  near(hSpeed(player), P.WALK, 0.05, 'falls back to walking when exhausted');
  input.sprint = false; input.move.z = 0;
  step(env, 600);
  near(player.stamina, 1, 1e-6, 'stamina regenerates fully');
  near(env.camera.fov, 60, 0.1, 'field of view settles back');
});

test('crouch is slower and quieter; noise ordering matches the contract', () => {
  const env = make(flat);
  const { player, input } = env;
  step(env, 30);
  const still = player.noise;
  input.move.z = 1; input.crouch = true;
  step(env, 90);
  assert.equal(player.crouching, true);
  near(hSpeed(player), P.CROUCH, 0.05, 'crouch speed');
  const crouch = player.noise;
  input.crouch = false;
  step(env, 90);
  const walk = player.noise;
  input.sprint = true;
  step(env, 90);
  const sprint = player.noise;
  near(crouch, 0.15, 0.02, 'crouch noise');
  assert.ok(still < crouch && crouch < walk && walk < sprint, `noise order ${still} ${crouch} ${walk} ${sprint}`);
});

test('carryWeight = 1 slows by MAX_CARRY_SLOW', () => {
  const env = make(flat);
  const { player, input } = env;
  player.carryWeight = 1;
  input.move.z = 1;
  step(env, 120);
  near(hSpeed(player), P.WALK * (1 - P.MAX_CARRY_SLOW), 0.05, 'loaded walk speed');
  near(player.noise, 0.5, 0.03, 'a loaded walk is still a walk');
  player.carryWeight = 0.5;
  step(env, 60);
  near(hSpeed(player), P.WALK * (1 - P.MAX_CARRY_SLOW * 0.5), 0.05, 'half-loaded walk speed');
});

test('follows the ground over the stub cone and paces footsteps by distance', () => {
  const env = make();
  const { player, input, world } = env;
  input.move.z = 1;
  const z0 = player.position.z;
  step(env, 1500, DT, () => {
    assert.equal(player.grounded, true);
  });
  near(player.position.y, world.heightAt(player.position.x, player.position.z), 1e-6, 'on the ground');
  step(env, 1, DT);
  const travelled = z0 - player.position.z;
  assert.ok(travelled > 140, 'walked over the peak and down the far side');
  const steps = env.events.filter((e) => e.name === 'step');
  near(steps.length, travelled / 1.45, 3, 'one step event per stride');
  assert.ok(steps.every((e) => e.water === false && Number.isFinite(e.x) && Number.isFinite(e.z)));
  // Same distance at a different frame rate gives the same number of steps.
  const env2 = make();
  env2.input.move.z = 1;
  step(env2, 500, 0.05);
  const d2 = z0 - env2.player.position.z;
  near(env2.events.filter((e) => e.name === 'step').length, d2 / 1.45, 3, 'steps at dt 0.05');
});

test('jump leaves the ground and lands, with coyote time and buffering', () => {
  const env = make(flat);
  const { player, input, events } = env;
  step(env, 5);
  input.jumpPressed = true;
  let peak = 0, airFrames = 0;
  step(env, 80, DT, () => { peak = Math.max(peak, player.position.y); if (!player.grounded) airFrames += 1; });
  near(peak, (P.JUMP * P.JUMP) / (2 * P.GRAVITY), 0.08, 'jump height');
  assert.ok(airFrames > 25, 'was airborne');
  assert.equal(player.grounded, true);
  near(player.position.y, 0, 1e-9, 'back on the ground');
  assert.equal(events.filter((e) => e.name === 'jump').length, 1);
  assert.equal(events.filter((e) => e.name === 'land').length, 1);
  assert.ok(events.findIndex((e) => e.name === 'jump') < events.findIndex((e) => e.name === 'land'));

  // Buffer: a press a few frames before landing still jumps on touchdown.
  input.jumpPressed = true;
  let pressed = false;
  step(env, 120, DT, () => {
    if (!pressed && !player.grounded && player.velocity.y < 0 && player.position.y < 0.25) { input.jumpPressed = true; pressed = true; }
  });
  assert.equal(pressed, true);
  assert.equal(events.filter((e) => e.name === 'jump').length, 3, 'buffered jump fired');

  // Coyote: walking off a ledge still allows a jump for a moment.
  const ledge = make({ heightAt: (x, z) => (z < -3 ? 0 : 5), spawn: { x: 0, z: 0, yaw: 0 }, obstacles: [] });
  ledge.input.move.z = 1;
  let left = -1;
  step(ledge, 90, DT, (i) => {
    if (left < 0 && !ledge.player.grounded) left = i;
    if (left >= 0 && i === left + 3) ledge.input.jumpPressed = true;
  });
  assert.ok(left > 0, 'walked off the ledge');
  assert.equal(ledge.events.filter((e) => e.name === 'jump').length, 1, 'coyote jump fired');
  step(ledge, 120);
  near(ledge.player.position.y, 0, 1e-9, 'fell to the lower ground');
  assert.equal(ledge.events.filter((e) => e.name === 'land').length, 1);
});

test('obstacles are never entered and can be slid around', () => {
  const o = { x: 10, z: 10, r: 1.2 };
  const inside = (pl) => Math.hypot(pl.position.x - o.x, pl.position.z - o.z) < o.r + P.RADIUS - 1e-3;
  const head = make({ spawn: { x: 10, z: 20, yaw: 0 } });
  head.input.move.z = 1; head.input.sprint = true;
  step(head, 240, DT, () => assert.equal(inside(head.player), false, 'head-on'));
  assert.ok(head.player.position.z > o.z + o.r, 'stopped in front of it');
  const glance = make({ spawn: { x: 10.5, z: 20, yaw: 0 } });
  glance.input.move.z = 1;
  step(glance, 300, DT, () => assert.equal(inside(glance.player), false, 'glancing'));
  assert.ok(glance.player.position.z < o.z - o.r, 'slid around and carried on');
  const fast = make({ spawn: { x: 10.3, z: 20, yaw: 0 } });
  fast.input.move.z = 1; fast.input.sprint = true;
  step(fast, 100, 0.05, () => assert.equal(inside(fast.player), false, 'dt 0.05'));
});

test('cannot pass WORLD_RADIUS', () => {
  const env = make({ ...flat, spawn: { x: 0, z: 140, yaw: Math.PI } });
  env.input.move.z = 1; env.input.sprint = true;
  step(env, 300);
  near(Math.hypot(env.player.position.x, env.player.position.z), CFG.WORLD_RADIUS, 1e-3, 'stopped at the rim');
  env.input.move.x = 1;
  step(env, 120, 0.05);
  assert.ok(Math.hypot(env.player.position.x, env.player.position.z) <= CFG.WORLD_RADIUS + 1e-6);
  assert.ok(Math.abs(env.player.position.x) > 3, 'slides along the rim');
});

test('rising sea: swimming, waterDepth, splash, slower, no sprint, no jump', () => {
  const env = make();
  const { player, input, world, events } = env;
  step(env, 10);
  assert.equal(player.swimming, false);
  assert.equal(player.waterDepth, 0);
  const ground = world.heightAt(player.position.x, player.position.z);
  world.seaLevel = ground + 0.8;
  step(env, 30);
  assert.equal(player.swimming, false, 'wading, not swimming');
  near(player.waterDepth, 0.8, 1e-9, 'wading depth');
  assert.equal(events.filter((e) => e.name === 'splash').length, 1, 'splash on entering water deeper than 0.4');
  world.seaLevel = ground + 3;
  step(env, 120);
  assert.equal(player.swimming, true);
  assert.equal(player.grounded, false);
  near(player.waterDepth, 3, 1e-9, 'waterDepth');
  assert.ok(player.position.y > ground + 1.5 && player.position.y < world.seaLevel, 'floats near the surface');
  assert.equal(events.filter((e) => e.name === 'splash').length, 1, 'no repeated splash');
  input.move.x = 1; input.sprint = true; input.jumpPressed = true;   // sideways keeps the depth constant
  step(env, 120);
  near(hSpeed(player), P.SWIM, 0.1, 'swim speed, sprint ignored');
  near(player.noise, 0.7, 0.03, 'swim noise');
  near(player.stamina, 1, 1e-9, 'no stamina spent swimming');
  assert.equal(events.filter((e) => e.name === 'jump').length, 0, 'no jump while swimming');
  assert.ok(events.some((e) => e.name === 'step' && e.water === true), 'strokes are water steps');
  world.seaLevel = CFG.SEA_START;
  input.move.x = 0; input.sprint = false;
  step(env, 120);
  assert.equal(player.swimming, false);
  assert.equal(player.grounded, true);
  near(player.position.y, world.heightAt(player.position.x, player.position.z), 1e-9, 'back on the ground');
});

test('a swimmer can walk out up a beach and climb onto a low floating deck', () => {
  // Beach along +X: ground rises 0.2 per metre. A deck at x > 30 floats 0.3 above the sea.
  const world = { seaLevel: 0, obstacles: [], spawn: { x: -20, z: 0, yaw: -Math.PI / 2 } };
  world.heightAt = (x) => (x > 30 ? world.seaLevel + 0.3 : x > 20 ? -4 : Math.min(2, x * 0.2));
  const env = make(world);
  const { player, input } = env;
  step(env, 60);
  assert.equal(player.swimming, true, 'starts afloat');
  input.move.z = 1;
  step(env, 420);
  assert.equal(player.swimming, false);
  assert.equal(player.grounded, true);
  assert.ok(player.position.x > 0 && player.position.x < 20, `walked up the beach, x = ${player.position.x}`);
  near(player.position.y, world.heightAt(player.position.x), 1e-6, 'on the sand');
  step(env, 900);                                         // off the far ledge into deep water, then the deck
  assert.ok(player.position.x > 30, `climbed onto the deck, x = ${player.position.x}`);
  near(player.position.y, 0.3, 1e-6, 'standing on the deck');
  assert.equal(player.waterDepth, 0);
});

test('a steep wall and a steep slope cannot be climbed, even by jumping', () => {
  const wall = make({ heightAt: (x) => (x > 5 ? 10 : 0), spawn: { x: 0, z: 0, yaw: -Math.PI / 2 }, obstacles: [] });
  wall.input.move.z = 1; wall.input.sprint = true;
  let maxY = 0;
  step(wall, 600, DT, (i) => {
    if (i % 20 === 0) wall.input.jumpPressed = true;
    maxY = Math.max(maxY, wall.player.position.y);
    assert.ok(wall.player.position.x <= 5 + 1e-9, 'never past the wall face');
  });
  assert.ok(maxY < 1.3, `only jump height gained: ${maxY}`);
  assert.ok(wall.player.position.x > 4, 'reached the wall');

  // Sliding along the wall instead of sticking to it.
  const slide = make({ heightAt: (x) => (x > 5 ? 10 : 0), spawn: { x: 0, z: 0, yaw: -Math.PI / 2 }, obstacles: [] });
  slide.input.move.z = 1; slide.input.move.x = 1;
  slide.input.move.z = slide.input.move.x = Math.SQRT1_2;
  step(slide, 400, DT, () => assert.ok(slide.player.position.x <= 5 + 1e-9));
  assert.ok(slide.player.position.z > 10, `slid along the wall: z = ${slide.player.position.z}`);

  const steep = (x) => Math.max(0, (x - 5) * 2);            // rise/run 2 > MAX_SLOPE
  const slope = make({ heightAt: steep, spawn: { x: 0, z: 0, yaw: -Math.PI / 2 }, obstacles: [] });
  slope.input.move.z = 1; slope.input.sprint = true;
  maxY = 0;
  step(slope, 900, DT, (i) => {
    if (i % 7 === 0) slope.input.jumpPressed = true;
    maxY = Math.max(maxY, slope.player.position.y);
  });
  assert.ok(maxY < 2.6, `steep slope not climbed: ${maxY}`);
  assert.ok(slope.player.position.x < 6.5, `held at the foot: x = ${slope.player.position.x}`);

  const gentle = (x) => Math.max(0, (x - 5) * 1.0);         // under MAX_SLOPE: walkable
  const ok = make({ heightAt: gentle, spawn: { x: 0, z: 0, yaw: -Math.PI / 2 }, obstacles: [] });
  ok.input.move.z = 1;
  step(ok, 300);
  assert.ok(ok.player.position.y > 8, 'a slope under MAX_SLOPE is walkable');

  const curb = make({ heightAt: (x) => (x > 5 ? 0.45 : 0), spawn: { x: 0, z: 0, yaw: -Math.PI / 2 }, obstacles: [] });
  curb.input.move.z = 1;
  step(curb, 200);
  assert.ok(curb.player.position.x > 8 && curb.player.position.y === 0.45, 'a low ledge is stepped onto');
});

test('damage lowers hp, emits hurt, and alive goes false at zero', () => {
  const env = make(flat);
  const { player, input, events } = env;
  assert.equal(player.hp, P.MAX_HP);
  assert.equal(player.alive, true);
  player.damage(25, 0, -5);
  assert.equal(player.hp, P.MAX_HP - 25);
  assert.deepEqual(events.filter((e) => e.name === 'hurt').map((e) => e.amount), [25]);
  step(env, 5);
  assert.ok(player.position.z > 0, 'knocked away from the source');
  step(env, 30);
  player.damage(1000, 0, 0);
  assert.equal(player.hp, 0);
  assert.equal(player.alive, false);
  player.damage(10, 0, 0);
  assert.equal(events.filter((e) => e.name === 'hurt').length, 2, 'no hurt once dead');
  step(env, 30);
  const x = player.position.x, z = player.position.z;
  input.move.z = 1; input.jumpPressed = true;
  step(env, 60);
  near(Math.hypot(player.position.x - x, player.position.z - z), 0, 1e-6, 'a dead player does not move');
  assert.equal(events.filter((e) => e.name === 'jump').length, 0);
});

test('camera sits behind and to the right, and pulls in when blocked', () => {
  const env = make(flat);
  const { player, camera, world } = env;
  step(env, 60);
  const c = camera.position;
  assert.ok(c.z > 3 && c.z < 5, `behind the player: ${c.z}`);
  assert.ok(c.x > 0.4, 'over the right shoulder');
  assert.ok(c.y > 1.5, 'above the head');
  const open = Math.hypot(c.x - player.position.x, c.z - player.position.z);
  world.lineOfSight = (ax, ay, az, bx, by, bz) => Math.hypot(bx - ax, bz - az) < 1.5;   // something 1.5 m behind
  step(env, 30);
  const blocked = Math.hypot(c.x - player.position.x, c.z - player.position.z);
  assert.ok(blocked < 1.6 && blocked < open, `pulled in: ${blocked} from ${open}`);
  world.lineOfSight = () => true;
  step(env, 120);
  near(Math.hypot(c.x - player.position.x, c.z - player.position.z), open, 0.05, 'eases back out');

  // Back to a cliff: the terrain itself pulls the camera in.
  const cliff = make({ heightAt: (x, z) => (z > 2 ? 20 : 0), spawn: { x: 0, z: 0, yaw: 0 }, obstacles: [] });
  step(cliff, 60);
  assert.ok(cliff.camera.position.z < 2.01, `camera stays out of the cliff: ${cliff.camera.position.z}`);
});

test('stays finite and inside the rules with random input at dt = 0.05', () => {
  const rng = mulberry32(42);
  const env = make();
  const { player, input, world } = env;
  const inside = () => world.obstacles.some((o) => Math.hypot(player.position.x - o.x, player.position.z - o.z) < o.r + P.RADIUS - 1e-3);
  let t = 0, swamFrames = 0;
  step(env, 2400, 0.05, (i) => {
    if (i % 25 === 0) {
      input.move.x = rng.range(-1, 1); input.move.z = rng.range(-1, 1);
      input.sprint = rng() < 0.5; input.crouch = rng() < 0.2;
      player.carryWeight = rng();
    }
    if (rng() < 0.05) input.jumpPressed = true;
    input.lookDX = rng.range(-0.2, 0.2); input.lookDY = rng.range(-0.1, 0.1);
    // These check the state left by the previous frame, against the sea that frame saw.
    assert.equal(inside(), false, 'never inside an obstacle');
    if (player.grounded) near(player.position.y, world.heightAt(player.position.x, player.position.z), 1e-6, 'grounded means on the ground');
    near(player.waterDepth, Math.max(0, world.seaLevel - world.heightAt(player.position.x, player.position.z)), 1e-9, 'waterDepth');
    if (player.swimming) swamFrames += 1;
    t = Math.min(1, t + 1 / 2400);
    world.update(0.05, t);                                 // frame order: world first, then the player
  });
  assert.ok(swamFrames > 0, 'the rising tide made the player swim at some point');
  // Oversized and bad dt values are clamped or ignored, not integrated.
  const before = player.position.clone();
  player.update(5); player.update(NaN); player.update(-1); player.update(0);
  assert.ok(player.position.distanceTo(before) < 1.5 && Number.isFinite(player.position.y));
});

test('dispose removes the character and leaves the scene empty', () => {
  const env = make();
  assert.ok(countObjects(env.ctx.scene) > 10, 'character is in the scene');
  let shadowCasters = 0;
  env.ctx.scene.traverse((o) => { if (o.isMesh) { assert.equal(o.material.flatShading, false, 'the body is smooth shaded'); if (o.castShadow) shadowCasters += 1; } });
  assert.ok(shadowCasters > 10);
  env.player.carryWeight = 1;
  step(env, 120);
  env.input.sprint = true; env.input.move.z = 1;
  step(env, 60);
  env.player.dispose();
  assert.equal(countObjects(env.ctx.scene), 0);
  assert.equal(env.ctx.scene.children.length, 0);
  assert.equal(env.camera.fov, 60, 'camera field of view restored');
  env.player.dispose();
  env.player.update(DT);
});

test('backpack grows with carryWeight and the character is about HEIGHT tall', () => {
  const env = make(flat);
  const size = () => {
    let maxZ = 0, top = 0;
    env.ctx.scene.updateMatrixWorld(true);
    env.ctx.scene.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      o.geometry.computeBoundingBox();
      const b = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
      maxZ = Math.max(maxZ, b.max.z - env.player.position.z);
      top = Math.max(top, b.max.y - env.player.position.y);
    });
    return { maxZ, top };
  };
  step(env, 120);
  const empty = size();
  near(empty.top, P.HEIGHT, 0.12, 'standing height');
  env.player.carryWeight = 1;
  step(env, 240);
  const full = size();
  assert.ok(full.maxZ > empty.maxZ + 0.2, `pack sticks out further when loaded: ${empty.maxZ} -> ${full.maxZ}`);
  env.player.carryWeight = 0; env.input.crouch = true;
  step(env, 120);
  assert.ok(size().top < empty.top - 0.25, 'crouching lowers the silhouette');
});

test('look is optional, honoured, and can be changed while playing', () => {
  const plain = make(flat);
  assert.deepEqual(plain.player.character.look, DEFAULT_LOOK, 'no look means the default look');
  const wanted = { body: 'male', skin: 'umber', hair: 'mohawk', hairColor: 'teal', outfit: 'drifter', outfitColor: 'slate' };
  const env = make(flat, wanted);
  assert.deepEqual(env.player.character.look, { style: DEFAULT_LOOK.style, ...wanted });
  const names = (e) => { const n = []; e.ctx.scene.traverse((o) => { if (o.isMesh) n.push(o.name); }); return n.sort().join(); };
  assert.notEqual(names(env), names(plain), 'a drifter has coat tails the explorer does not');
  assert.ok(names(env).includes('tailL') && !names(plain).includes('tailL'));
  const odd = make(flat, { body: 'robot', hair: 7 });
  assert.deepEqual(odd.player.character.look, normaliseLook({ body: 'robot', hair: 7 }), 'bad ids fall back');
  // Changing the look mid-run keeps the player where it is and the scene tidy.
  env.input.move.z = 1;
  step(env, 60);
  const before = countObjects(env.ctx.scene), z = env.player.position.z;
  env.player.setLook({ ...wanted, outfit: 'diver', hair: 'bald' });
  assert.equal(env.player.character.look.outfit, 'diver');
  step(env, 60);
  assert.ok(env.player.position.z < z - 5, 'still walking after the change');
  env.player.setLook(wanted);
  assert.equal(countObjects(env.ctx.scene), before, 'same look, same number of objects');
  env.player.dispose();
  assert.equal(countObjects(env.ctx.scene), 0);
});

test('a jump goes through anticipation, push-off, tuck, reach and an absorbing landing', () => {
  const run = (moving) => {
    const env = make(flat);
    const { player, input, events } = env;
    const J = player.character.joints;
    const bend = () => -Math.min(J.legL.knee.rotation.x, J.legR.knee.rotation.x);   // the more bent knee, radians
    const straight = () => -Math.max(J.legL.knee.rotation.x, J.legR.knee.rotation.x);
    if (moving) { input.move.z = 1; input.sprint = true; }
    step(env, 90);
    const hipStand = J.hips.position.y, restBend = moving ? 0 : bend();
    if (!moving) assert.ok(restBend < 0.35, `standing legs are nearly straight: ${restBend}`);
    input.jumpPressed = true;
    let windFrames = 0, windDrop = 0, windArm = 0, minStraight = 9, apexBend = 0, apexY = 0, reachBend = 9;
    let landDrop = 0, landBend = 0, landed = -1, armUp = -9, spread = 0;
    step(env, 110, DT, (i) => {
      if (i === 0) return;                               // state below is the result of the previous update
      const air = !player.grounded;
      if (!air && landed < 0 && !events.some((e) => e.name === 'jump')) {
        windFrames += 1;
        windDrop = Math.max(windDrop, hipStand - J.hips.position.y);
        windArm = Math.min(windArm, J.armL.shoulder.rotation.x, J.armR.shoulder.rotation.x);
      } else if (air) {
        if (player.velocity.y > 3) { minStraight = Math.min(minStraight, straight()); armUp = Math.max(armUp, J.armL.shoulder.rotation.x, J.armR.shoulder.rotation.x); }
        if (Math.abs(player.velocity.y) < 0.6) { apexBend = Math.max(apexBend, bend()); apexY = player.position.y; }
        if (player.velocity.y < -5.5) { reachBend = Math.min(reachBend, bend()); spread = Math.max(spread, J.armR.shoulder.rotation.z); }
      } else if (events.some((e) => e.name === 'land')) {
        if (landed < 0) landed = i;
        if (i - landed < 20) { landDrop = Math.max(landDrop, hipStand - J.hips.position.y); landBend = Math.max(landBend, bend()); }
      }
    });
    assert.ok(windFrames >= 2 && windFrames * DT <= 0.085, `takeoff within 0.085 s of the press: ${windFrames} frames`);
    assert.ok(windDrop > 0.06, `anticipation lowers the hips: ${windDrop}`);
    assert.ok(windArm < (moving ? -0.3 : -0.4), `arms swing back before the jump: ${windArm}`);
    assert.ok(minStraight < 0.5, `push-off extends a leg: ${minStraight}`);
    assert.ok(armUp > 1.2, `an arm drives up at takeoff: ${armUp}`);
    assert.ok(apexY > 0.9, `reached the apex: ${apexY}`);
    assert.ok(apexBend > 1.1, `knees tuck at the apex: ${apexBend}`);
    assert.ok(reachBend < apexBend - 0.5, `legs reach for the ground on the way down: ${reachBend} from ${apexBend}`);
    assert.ok(spread > 0.4, `arms open for balance while falling: ${spread}`);
    assert.ok(landed > 0, 'landed');
    assert.ok(landDrop > 0.1 && landBend > reachBend + 0.3, `the landing is absorbed by the knees: drop ${landDrop}, bend ${landBend}`);
    step(env, 60);
    near(J.hips.position.y, hipStand, moving ? 0.08 : 0.01, 'recovers to the stance it started from');
    return { J, env };
  };
  run(false);
  const { env } = run(true);
  assert.ok(hSpeed(env.player) > P.WALK, 'a running jump keeps its speed');

  // A running jump leads with one leg; a standing jump keeps the legs together.
  const split = (moving) => {
    const e = make(flat);
    if (moving) { e.input.move.z = 1; step(e, 60); }
    e.input.jumpPressed = true;
    let most = 0;
    step(e, 50, DT, () => {
      const L = e.player.character.joints;
      if (!e.player.grounded) most = Math.max(most, Math.abs(L.legL.hip.rotation.x - L.legR.hip.rotation.x));
    });
    return most;
  };
  const standing = split(false), running = split(true);
  assert.ok(standing < 0.05, `standing jump is symmetric: ${standing}`);
  assert.ok(running > 0.5, `running jump splits the legs: ${running}`);

  // Walking off a ledge is a fall, not a jump: no tuck.
  const ledge = make({ heightAt: (x, z) => (z < -3 ? 0 : 3), spawn: { x: 0, z: 0, yaw: 0 }, obstacles: [] });
  ledge.input.move.z = 1;
  let fallBend = 0, airFrames = 0;
  step(ledge, 80, DT, () => {
    airFrames = ledge.player.grounded ? 0 : airFrames + 1;
    const L = ledge.player.character.joints;               // the running stride has blended out after 10 frames
    if (airFrames > 10) fallBend = Math.max(fallBend, -L.legL.knee.rotation.x, -L.legR.knee.rotation.x);
  });
  assert.ok(fallBend > 0.2 && fallBend < 1.0, `falling off a ledge keeps the legs loose, with no tuck: ${fallBend}`);
});

// ---------- gunplay ----------
test('aimDir is the camera forward, unit length, and aimOrigin is the camera position, every frame', () => {
  const rng = mulberry32(9);
  const env = make();
  const { player, camera, input } = env;
  const fwd = new THREE.Vector3();
  const check = () => {
    camera.updateMatrixWorld(true);
    camera.getWorldDirection(fwd);
    near(player.aimDir.length(), 1, 1e-9, 'unit length');
    near(player.aimDir.distanceTo(fwd), 0, 1e-9, 'through the crosshair');
    near(player.aimOrigin.distanceTo(camera.position), 0, 0, 'from the camera');
  };
  check();
  step(env, 600, DT, (i) => {
    if (i % 30 === 0) { input.move.x = rng.range(-1, 1); input.move.z = rng.range(-1, 1); player.aiming = rng() < 0.5; input.crouch = rng() < 0.2; }
    if (rng() < 0.05) { input.jumpPressed = true; player.addRecoil(0.02, 0.01); player.setFiring(); }
    input.lookDX = rng.range(-0.1, 0.1); input.lookDY = rng.range(-0.05, 0.05);
    check();
  });
  check();
  // Yaw 0, level: straight down -Z, as the contract defines yaw.
  const flatEnv = make(flat);
  flatEnv.player.camPitch = 0;
  step(flatEnv, 2);
  near(flatEnv.player.aimDir.distanceTo(new THREE.Vector3(0, 0, -1)), 0, 1e-9, 'yaw 0 faces -Z');
});

test('aiming tightens the camera, narrows the view, slows movement, cancels sprint and turns the body', () => {
  const env = make(flat);
  const { player, camera, input } = env;
  step(env, 60);
  const openDist = Math.hypot(camera.position.x, camera.position.z), openFov = camera.fov, openSide = camera.position.x;
  near(openFov, 60, 0.01, 'base field of view');
  input.lookDX = 1.0;                                       // look away first: the body is not facing the camera heading
  step(env, 30);
  assert.ok(Math.abs(angle(player.yaw, player.camYaw)) > 0.9, 'standing still, the body ignores the camera');
  player.aiming = true;
  step(env, 45);
  const dx = camera.position.x - player.position.x, dz = camera.position.z - player.position.z;
  assert.ok(Math.hypot(dx, dz) < openDist * 0.6, `the camera moves in: ${Math.hypot(dx, dz)} from ${openDist}`);
  const rightX = Math.cos(player.camYaw), rightZ = -Math.sin(player.camYaw);
  const side = dx * rightX + dz * rightZ;
  assert.ok(side > 0.45 && side < openSide + 0.01, `still over the right shoulder: ${side}`);
  near(camera.fov, 60 * (WEAPON.AIM_FOV / SETTINGS.fov.default), 0.3, 'field of view eases to the aim value, relative to the base');
  near(angle(player.yaw, player.camYaw), 0, 0.01, 'the body faces where the camera looks');
  assert.equal(player.character.group.visible, true);
  assert.equal(player.character.gunDrawn, true, 'the pistol is in the hand');

  // The crosshair ray passes clear of the body: wide of the right shoulder.
  const head = new THREE.Vector3(player.position.x, player.position.y + 1.3, player.position.z);
  const t = head.clone().sub(player.aimOrigin).dot(player.aimDir);
  const closest = player.aimOrigin.clone().addScaledVector(player.aimDir, t);
  assert.ok(Math.hypot(closest.x - head.x, closest.z - head.z) > 0.42, 'the character does not block the crosshair');

  input.move.z = 1; input.sprint = true;
  step(env, 60);
  near(hSpeed(player), P.WALK * WEAPON.AIM_MOVE_FACTOR, 0.05, 'aim-walk speed, sprint ignored');
  assert.equal(player.sprinting, false);
  near(player.stamina, 1, 1e-9, 'and no stamina spent');
  input.move.z = 0; input.move.x = -1;                      // strafe: the body keeps facing the aim
  step(env, 40);
  near(angle(player.yaw, player.camYaw), 0, 0.01, 'strafing while aiming does not turn the body away');
  input.sprint = false; input.move.x = 0; input.crouch = true; input.move.z = 1;
  step(env, 40);
  assert.ok(hSpeed(player) < P.CROUCH && hSpeed(player) > P.CROUCH * WEAPON.AIM_MOVE_FACTOR - 0.05, 'crouch-aim is slower than a crouch-walk');
  input.crouch = false;

  player.aiming = false; input.sprint = true;
  step(env, 90);
  near(hSpeed(player), P.SPRINT, 0.05, 'sprint is back after the aim');
  input.move.z = 0; input.sprint = false;
  step(env, 120);
  near(camera.fov, openFov, 0.1, 'field of view returns');
  near(Math.hypot(camera.position.x - player.position.x, camera.position.z - player.position.z), openDist, 0.05, 'camera returns');

  // A slower turn while zoomed: the same mouse travel turns the view less.
  const a = make(flat), b = make(flat);
  b.player.aiming = true;
  step(a, 40); step(b, 40, DT, () => { b.player.aiming = true; });
  a.input.lookDX = 0.2; b.input.lookDX = 0.2;
  step(a, 1); step(b, 1);
  assert.ok(Math.abs(b.player.camYaw) < Math.abs(a.player.camYaw) * 0.8 && Math.abs(b.player.camYaw) > 0.1, 'zoomed look is proportionally slower');

  // Aiming is dropped in the water and when dead.
  const wet = make();
  wet.player.aiming = true;
  wet.world.seaLevel = wet.world.heightAt(0, 95) + 3;
  step(wet, 120, DT, () => { wet.player.aiming = true; });
  assert.equal(wet.player.swimming, true);
  assert.ok(wet.camera.fov > 58, 'no zoom while swimming');
});

test('setFiring turns the body to the camera for about a second and is loud, briefly', () => {
  const env = make(flat);
  const { player, input } = env;
  input.lookDX = -1.4;
  step(env, 30);
  assert.ok(Math.abs(angle(player.yaw, player.camYaw)) > 1.2);
  assert.ok(player.noise < 0.02);
  player.setFiring();
  assert.equal(player.noise, 1, 'heard at once');
  step(env, 12);
  near(angle(player.yaw, player.camYaw), 0, 0.03, 'hip fire turns the body to the camera within 0.2 s');
  assert.equal(player.noise, 1, 'still loud a fifth of a second later');
  assert.equal(player.character.gunDrawn, true);
  step(env, 40);
  assert.ok(player.noise < 0.05, `then quiet again: ${player.noise}`);
  input.lookDX = 1.0;
  step(env, 10);
  near(angle(player.yaw, player.camYaw), 0, 0.2, 'still following the camera inside the second');
  step(env, 70);
  input.lookDX = 1.0;
  step(env, 20);
  assert.ok(Math.abs(angle(player.yaw, player.camYaw)) > 0.8, 'after about a second the body is its own again');
  player.hp = 0;
  player.setFiring();
  assert.ok(player.noise < 0.05, 'a dead player fires nothing');
});

test('lookScale scales one frame of look, then resets to 1', () => {
  const env = make(flat);
  const { player, input } = env;
  step(env, 5);
  assert.equal(player.lookScale, 1);
  player.lookScale = 0.25;
  input.lookDX = 0.4; input.lookDY = 0.1;
  const pitch = player.camPitch;
  step(env, 1);
  near(player.camYaw, -0.1, 1e-9, 'a quarter of the turn');
  near(player.camPitch, pitch - 0.025, 1e-9, 'and of the pitch');
  assert.equal(player.lookScale, 1, 'reset for the next frame');
  input.lookDX = 0.4;
  step(env, 1);
  near(player.camYaw, -0.5, 1e-9, 'the next frame is at full speed');
  for (const bad of [NaN, -3, 7, undefined]) {
    const before = player.camYaw;
    player.lookScale = bad; input.lookDX = 0.1;
    step(env, 1);
    assert.ok(Math.abs(player.camYaw - before) <= 0.1 + 1e-9 && Number.isFinite(player.camYaw), 'bad values never speed the look up');
    assert.equal(player.lookScale, 1);
  }
});

test('addRecoil kicks the camera and recovers to the same aim; less with shake off; nudgeAim stays', () => {
  const env = make(flat);
  const { player, camera } = env;
  step(env, 30);
  const pitch = camera.rotation.x, yaw = camera.rotation.y, base = player.camPitch;
  player.addRecoil(WEAPON.RECOIL_PITCH, 0.004);
  step(env, 1);
  assert.ok(camera.rotation.x > pitch + WEAPON.RECOIL_PITCH * 0.7, `kicks up: ${camera.rotation.x - pitch}`);
  assert.ok(camera.rotation.y > yaw + 0.002, 'and sideways');
  assert.ok(player.aimDir.y > Math.sin(pitch) + 0.005, 'the shot direction follows the kick');
  let last = camera.rotation.x;
  step(env, 20, DT, () => { assert.ok(camera.rotation.x <= last + 1e-12, 'recovers smoothly, never bounces'); last = camera.rotation.x; });
  step(env, 40);
  near(camera.rotation.x, pitch, 1e-3, 'back on the aim point');
  near(camera.rotation.y, yaw, 1e-3, 'in yaw too');
  assert.equal(player.camPitch, base, 'the aim itself never drifted');

  // Held fire: the kick settles at a small climb instead of running away.
  let peak = 0;
  step(env, 300, DT, (i) => { if (i % 10 === 0) player.addRecoil(WEAPON.RECOIL_PITCH, 0); peak = Math.max(peak, camera.rotation.x - pitch); });
  assert.ok(peak > WEAPON.RECOIL_PITCH * 0.9 && peak < WEAPON.RECOIL_PITCH * 3, `bounded climb under held fire: ${peak}`);
  for (let i = 0; i < 100; i += 1) player.addRecoil(1, 1);
  step(env, 1);
  assert.ok(camera.rotation.x - pitch < 0.1, 'and capped whatever is thrown at it');
  step(env, 90);

  player.setOptions({ shake: false });
  player.addRecoil(WEAPON.RECOIL_PITCH, 0);
  step(env, 1);
  const calm = camera.rotation.x - pitch;
  assert.ok(calm > 0 && calm < WEAPON.RECOIL_PITCH * 0.3, `shake off keeps only a hint: ${calm}`);
  player.setOptions({ shake: true });
  step(env, 60);
  for (const bad of [NaN, undefined, Infinity]) player.addRecoil(bad, bad);
  step(env, 1);
  near(camera.rotation.x, pitch, 1e-3, 'bad kicks are ignored');

  player.nudgeAim(0.05, 0.02);
  step(env, 30);
  near(player.camPitch, base + 0.02, 1e-9, 'a nudge is a real change of aim');
  near(camera.rotation.y, yaw + 0.05, 1e-3, 'in yaw as well');
  player.nudgeAim(0, 99); player.nudgeAim(NaN, NaN);
  assert.ok(player.camPitch <= 0.55 + 1e-9 && Number.isFinite(player.camYaw), 'clamped like any look');
});

test('heal raises hp up to the maximum and emits heal', () => {
  const env = make(flat);
  const { player, events } = env;
  const heals = () => events.filter((e) => e.name === 'heal').map((e) => e.amount);
  player.damage(60, 0, 0);
  player.heal(35);
  assert.equal(player.hp, P.MAX_HP - 25);
  player.heal(35);
  assert.equal(player.hp, P.MAX_HP, 'capped at the maximum');
  assert.deepEqual(heals(), [35, 25], 'reports what was actually restored');
  for (const bad of [0, -5, NaN, undefined]) player.heal(bad);
  assert.equal(heals().length, 2);
  player.damage(1000, 0, 0);
  player.heal(50);
  assert.equal(player.hp, 0, 'the dead stay dead');
  assert.equal(heals().length, 2);
});

test('setOptions changes the base field of view, live, and the aim and sprint views follow it', () => {
  const env = make(flat);
  const { player, camera, input } = env;
  step(env, 10);
  player.setOptions({ fov: 80 });
  near(camera.fov, 80, 1e-9, 'shown at once, so the settings menu previews it');
  step(env, 60);
  near(camera.fov, 80, 0.01, 'and it holds');
  player.aiming = true;
  step(env, 60);
  near(camera.fov, 80 * (WEAPON.AIM_FOV / SETTINGS.fov.default), 0.3, 'the aim zoom is relative to the base');
  player.aiming = false;
  input.move.z = 1; input.sprint = true;
  step(env, 120);
  assert.ok(camera.fov > 85, 'the sprint kick sits on top of the new base');
  input.move.z = 0; input.sprint = false;
  player.setOptions({ fov: SETTINGS.fov.default });
  step(env, 120);
  near(camera.fov, SETTINGS.fov.default, 0.1, 'back to the default');
  for (const bad of [undefined, null, {}, { fov: NaN }, { fov: -4 }, { fov: 500 }, { shake: 'yes' }]) player.setOptions(bad);
  step(env, 10);
  near(camera.fov, SETTINGS.fov.default, 0.1, 'bad options change nothing');
  player.dispose();
  assert.equal(camera.fov, 60, 'dispose puts the camera back as it found it');
});

test('difficulty.carrySlow replaces MAX_CARRY_SLOW when a difficulty is given', () => {
  for (const id of ['easy', 'normal', 'nightmare']) {
    const d = difficultyById(id);
    const env = make(flat, undefined, d);
    env.player.carryWeight = 1;
    env.input.move.z = 1;
    step(env, 120);
    near(hSpeed(env.player), P.WALK * (1 - d.carrySlow), 0.05, `${id}: loaded walk speed`);
  }
  assert.ok(difficultyById('easy').carrySlow < P.MAX_CARRY_SLOW, 'easy really is lighter');
  const odd = make(flat, undefined, { carrySlow: NaN });
  odd.player.carryWeight = 1; odd.input.move.z = 1;
  step(odd, 120);
  near(hSpeed(odd.player), P.WALK * (1 - P.MAX_CARRY_SLOW), 0.05, 'a bad value falls back');
});

// ---------- driving ----------
/** A stand-in for a vehicles.js list entry. */
const fakeVehicle = (kind, x, y, z, yaw = 0) => ({
  kind, position: new THREE.Vector3(x, y, z), seat: new THREE.Vector3(x, y + 0.4, z), yaw, speed: 0, stalled: false, steer: 0, pitch: 0, roll: 0
});

test('mount: the player rides in the seat, sits, does not walk, and the camera pulls back', () => {
  const env = make(flat);
  const { player, input, camera, events } = env;
  let pose = null;
  const draw = player.character.update;
  player.character.update = (dt, p) => { pose = p; return draw.call(player.character, dt, p); };
  step(env, 30);
  assert.equal(player.driving, null, 'on foot by default');
  assert.equal(pose.seated, 0);
  const onFoot = Math.hypot(camera.position.x - player.position.x, camera.position.z - player.position.z);

  const car = fakeVehicle('car', 8, 0, -3, 0.6);
  assert.equal(player.mount(car), true);
  assert.equal(player.driving, car);
  near(player.position.distanceTo(car.seat), 0, 0, 'in the seat at once');
  input.move.z = 1; input.move.x = 0.5; input.sprint = true; input.crouch = true; input.jumpPressed = true;
  const before = events.length;
  step(env, 120, DT, (i) => {
    // The vehicle moves itself; the player only follows.
    car.speed = 12; car.steer = 0.5; car.pitch = 0.1; car.roll = -0.05;
    car.position.x += -Math.sin(car.yaw) * car.speed * DT; car.position.z += -Math.cos(car.yaw) * car.speed * DT;
    car.seat.set(car.position.x, car.position.y + 0.4, car.position.z);
    if (i === 60) input.jumpPressed = true;
  });
  near(player.position.distanceTo(car.seat), 0, 1e-9, 'kept at the seat');
  near(player.yaw, car.yaw, 1e-9, 'facing the vehicle heading');
  near(hSpeed(player), 12, 1e-6, 'velocity is the vehicle velocity');
  assert.deepEqual([player.crouching, player.sprinting, player.swimming, player.grounded], [false, false, false, true]);
  assert.equal(events.slice(before).filter((e) => e.name === 'step' || e.name === 'jump' || e.name === 'land').length, 0, 'no footsteps or jumps from the seat');
  near(player.stamina, 1, 1e-9, 'sitting costs no stamina');
  assert.equal(pose.seated, 1, 'pose.seated = 1 while driving');
  assert.equal(pose.steer, 0.5, 'and the steering is passed on for the hands');
  assert.deepEqual([pose.crouch, pose.swim, pose.aim], [false, false, 0]);
  near(player.character.group.position.distanceTo(car.seat), 0, 1e-9, 'the body is drawn in the seat');
  near(player.character.group.rotation.y, car.yaw, 1e-9, 'turned with the vehicle');
  near(player.character.group.rotation.x, 0.1, 1e-9, 'pitched with it');
  near(player.character.group.rotation.z, -0.05, 1e-9, 'and rolled with it');
  const k = (0.3 + 0.7 * (12 / VEHICLES.CAR.MAX_SPEED)) * VEHICLES.CAR.NOISE;
  near(player.noise, k, 0.02, 'engine noise by speed when the vehicle gives none');
  car.noise = 0.9;
  step(env, 60);
  near(player.noise, 0.9, 0.01, 'or the noise the vehicle reports');
  car.speed = 0;
  step(env, 240);
  // Left alone while it was moving, the camera came round behind the vehicle; measure the pull-back along that.
  const fx = -Math.sin(car.yaw), fz = -Math.cos(car.yaw);
  const back = (camera.position.x - player.position.x) * -fx + (camera.position.z - player.position.z) * -fz;
  assert.ok(back > onFoot * 1.5, `the camera is further back than on foot: ${back} from ${onFoot}`);
  near(back, VEHICLES.CAR.CAMERA_DISTANCE * Math.cos(player.camPitch), 0.2, 'at the buggy\'s CAMERA_DISTANCE');
  near(angle(player.camYaw, car.yaw), 0, 0.05, 'behind the vehicle');
  car.cameraDistance = 6;
  step(env, 120);
  near(Math.hypot(camera.position.x - player.position.x, camera.position.z - player.position.z), 6 * Math.cos(player.camPitch), 0.2, 'a vehicle may name its own distance');

  // Aiming is off in the seat, even if the weapon left the flag up.
  player.aiming = true;
  step(env, 60);
  assert.ok(camera.fov > 58, 'no aim zoom while driving');
  player.aiming = false;

  // Damage and death work as on foot.
  player.damage(40, 0, 0);
  assert.equal(player.hp, P.MAX_HP - 40);
  step(env, 5);
  near(player.position.distanceTo(car.seat), 0, 1e-9, 'a hit does not move the driver');
  player.damage(1000, 0, 0);
  assert.equal(player.alive, false);
  step(env, 30);
  assert.equal(pose.dead, true);
  assert.equal(player.driving, car, 'still in the seat');
  const dead = make(flat);
  dead.player.hp = 0;
  assert.equal(dead.player.mount(fakeVehicle('car', 0, 0, 0)), false, 'the dead cannot mount');
  assert.equal(dead.player.driving, null);
  assert.equal(make(flat).player.mount(null), false);
});

test('dismount: back on foot at the given spot, camera and body as before; into deep water it swims', () => {
  const env = make(flat);
  const { player, input, camera } = env;
  step(env, 60);
  const onFoot = Math.hypot(camera.position.x - player.position.x, camera.position.z - player.position.z);
  const car = fakeVehicle('car', 5, 0, 5, 1.0);
  car.pitch = 0.2; car.roll = 0.1;
  player.mount(car);
  step(env, 120);
  player.dismount(3, 5);
  assert.equal(player.driving, null);
  assert.deepEqual(player.position.toArray(), [3, 0, 5]);
  near(hSpeed(player), 0, 0, 'at rest');
  assert.deepEqual([player.grounded, player.swimming], [true, false]);
  step(env, 1);
  assert.deepEqual([player.character.group.rotation.x, player.character.group.rotation.z], [0, 0], 'upright again');
  input.move.z = 1;
  step(env, 120);
  near(hSpeed(player), P.WALK, 0.05, 'walks normally');
  input.move.z = 0;
  step(env, 240);
  near(Math.hypot(camera.position.x - player.position.x, camera.position.z - player.position.z), onFoot, 0.05, 'the camera eases back to the on-foot distance');
  near(camera.fov, 60, 0.1, 'and the field of view settles');
  const here = player.position.toArray();
  player.dismount(9, 9);
  assert.deepEqual(player.position.toArray(), here, 'dismount without a vehicle does nothing');

  // In the boat: dry and not swimming whatever the sea does; over the side into deep water: swimming.
  const sea = make({ ...flat, heightAt: () => -6 });
  step(sea, 60);
  assert.equal(sea.player.swimming, true);
  assert.ok(sea.player.waterDepth > 5);
  const boat = fakeVehicle('boat', 0, 0, 0);
  boat.seat.set(0, 0.06, 0);
  sea.player.mount(boat);
  step(sea, 60);
  assert.equal(sea.player.swimming, false, 'not swimming in the boat');
  assert.equal(sea.player.waterDepth, 0, 'waterDepth is 0 in the boat');
  near(sea.player.noise, 0.3 * VEHICLES.BOAT.NOISE, 0.02, 'an idling boat is quiet');
  assert.equal(sea.events.filter((e) => e.name === 'splash').length, 0, 'no splash from sitting in a boat');
  boat.speed = VEHICLES.BOAT.MAX_SPEED;
  step(sea, 240);
  near(sea.player.noise, VEHICLES.BOAT.NOISE, 0.02, 'flat out it is medium loud');
  const fov = sea.camera.fov;
  assert.ok(fov > 60.5, 'a little speed kick in the view');
  near(Math.hypot(sea.camera.position.x, sea.camera.position.z), VEHICLES.BOAT.CAMERA_DISTANCE * Math.cos(sea.player.camPitch), 0.25, 'boat chase distance');
  boat.stalled = true; boat.speed = 0;
  step(sea, 60);
  assert.ok(sea.player.noise < 0.02, 'a dead engine is silent');
  sea.player.dismount(2, 0);
  assert.equal(sea.player.swimming, true);
  assert.equal(sea.player.grounded, false);
  assert.ok(sea.player.position.y < 0 && sea.player.position.y > -1.5, 'afloat at the surface, not on the sea bed');
  step(sea, 60);
  assert.equal(sea.player.swimming, true);
  assert.ok(sea.player.waterDepth > 5);
  // In the buggy the water counts: it can drown its driver.
  const wet = make({ ...flat, heightAt: () => -3 });
  wet.player.mount(fakeVehicle('car', 0, -3, 0));
  step(wet, 10);
  near(wet.player.waterDepth, 3, 1e-9, 'waterDepth in a sunk buggy');
  assert.equal(wet.player.swimming, false);
});

// ---------- input.js against a minimal fake DOM ----------
function fakeDom() {
  class Target {
    constructor() { this.handlers = new Map(); }
    addEventListener(type, fn) { if (!this.handlers.has(type)) this.handlers.set(type, new Set()); this.handlers.get(type).add(fn); }
    removeEventListener(type, fn) { const s = this.handlers.get(type); if (s) s.delete(fn); }
    fire(type, ev = {}) { const e = { cancelable: true, preventDefault() { e.prevented = true; }, ...ev }; for (const fn of [...(this.handlers.get(type) || [])]) fn(e); return e; }
    get listenerCount() { let n = 0; for (const s of this.handlers.values()) n += s.size; return n; }
  }
  class El extends Target {
    constructor() { super(); this.style = {}; this.children = []; this.parentElement = null; this.attrs = {}; }
    appendChild(c) { c.parentElement = this; this.children.push(c); return c; }
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((c) => c !== this); this.parentElement = null; }
    setAttribute(k, v) { this.attrs[k] = v; }
    closest() { return this.attrs.role === 'button' ? this : null; }
  }
  const win = new Target(); win.innerWidth = 800; win.innerHeight = 400;
  const doc = new Target();
  doc.body = new El(); doc.pointerLockElement = null; doc.hidden = false;
  doc.createElement = () => new El();
  doc.exitPointerLock = () => { doc.pointerLockElement = null; doc.fire('pointerlockchange'); };
  const parent = new El(); const canvas = new El(); parent.appendChild(canvas);
  canvas.requestPointerLock = () => { doc.pointerLockElement = canvas; doc.fire('pointerlockchange'); };
  return { win, doc, parent, canvas, El };
}

test('input.js: importing is safe in Node and exposes createInput', () => {
  assert.equal(typeof inputModule.createInput, 'function');
  assert.equal(typeof globalThis.document, 'undefined');
});

test('input.js: keyboard, mouse look, one-frame flags, blur, setEnabled, dispose', () => {
  const dom = fakeDom();
  globalThis.window = dom.win; globalThis.document = dom.doc;
  try {
    const input = inputModule.createInput(dom.canvas);
    const key = (code, extra) => dom.win.fire('keydown', { code, ...extra });
    assert.deepEqual({ ...input.move }, { x: 0, z: 0 });
    assert.equal(input.locked, false);

    key('KeyW'); key('KeyD');
    near(input.move.x, Math.SQRT1_2, 1e-9, 'diagonal is normalised');
    near(input.move.z, Math.SQRT1_2, 1e-9, 'diagonal is normalised');
    dom.win.fire('keyup', { code: 'KeyD' });
    assert.deepEqual({ ...input.move }, { x: 0, z: 1 });
    key('ArrowLeft'); assert.equal(input.move.x < 0, true); dom.win.fire('keyup', { code: 'ArrowLeft' });

    key('ShiftLeft'); key('KeyC'); key('KeyE');
    assert.deepEqual([input.sprint, input.crouch, input.interact], [true, true, true]);
    key('ControlLeft');
    assert.equal(input.crouch, true);
    dom.win.fire('keyup', { code: 'KeyC' });
    assert.equal(input.crouch, false, 'Ctrl is not a crouch key: Ctrl+W would close the tab');
    key('KeyC');
    assert.equal(input.crouch, true);

    assert.equal(key('Space').prevented, true, 'space does not scroll the page');
    key('KeyQ'); key('KeyM'); key('KeyP');
    assert.deepEqual([input.jumpPressed, input.empPressed, input.mutePressed, input.pausePressed], [true, true, true, true]);
    input.endFrame();
    assert.deepEqual([input.jumpPressed, input.empPressed, input.mutePressed, input.pausePressed], [false, false, false, false]);
    key('Space', { repeat: true });
    assert.equal(input.jumpPressed, false, 'key repeat is not a new press');
    assert.equal(input.interact, true, 'held keys survive endFrame');

    // Mouse look only under pointer lock.
    dom.doc.fire('mousemove', { movementX: 100, movementY: 50 });
    assert.equal(input.lookDX, 0);
    input.requestLock();
    assert.equal(input.locked, true);
    dom.doc.fire('mousemove', { movementX: 100, movementY: -50 });
    assert.ok(input.lookDX > 0.1 && input.lookDX < 0.5 && input.lookDY < 0, 'radians, sensible sensitivity');
    input.endFrame();
    assert.equal(input.lookDX, 0);

    // Escape exits pointer lock without a key event: that reads as a pause press.
    // (Pause presses within 300 ms of each other are one press, so wait that out first.)
    dom.doc.pointerLockElement = null; dom.doc.fire('pointerlockchange');
    assert.equal(input.pausePressed, false, 'a second pause inside the debounce window is ignored');
    input.requestLock();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 330);
    dom.doc.pointerLockElement = null; dom.doc.fire('pointerlockchange');
    assert.equal(input.pausePressed, true);
    input.endFrame();
    input.requestLock(); input.releaseLock();
    assert.equal(input.pausePressed, false, 'a requested release is not a pause');

    key('KeyW'); key('ShiftLeft');
    dom.win.fire('blur');
    assert.deepEqual({ ...input.move }, { x: 0, z: 0 }, 'blur releases every key');
    assert.equal(input.sprint, false);

    key('KeyW'); key('Space'); key('KeyE');
    input.setEnabled(false);
    assert.deepEqual({ ...input.move }, { x: 0, z: 0 });
    assert.deepEqual([input.sprint, input.crouch, input.interact, input.jumpPressed, input.lookDX, input.lookDY], [false, false, false, false, 0, 0]);
    key('KeyW'); key('Space');
    assert.equal(input.move.z, 0); assert.equal(input.jumpPressed, false);
    input.setEnabled(true);
    assert.equal(input.move.z, 0, 'nothing held carries over from the menu');

    input.dispose();
    assert.equal(dom.win.listenerCount + dom.doc.listenerCount + dom.canvas.listenerCount, 0, 'every listener removed');
  } finally { delete globalThis.window; delete globalThis.document; }
});

test('input.js: touch stick, look drag, buttons, dispose removes elements', () => {
  const dom = fakeDom();
  globalThis.window = dom.win; globalThis.document = dom.doc;
  try {
    const input = inputModule.createInput(dom.canvas);
    assert.equal(input.isTouch, false);
    assert.equal(dom.parent.children.length, 1, 'no touch interface before a touch');
    const touch = (type, identifier, clientX, clientY, target = dom.canvas) =>
      dom.win.fire(type, { changedTouches: [{ identifier, clientX, clientY, target }] });

    touch('touchstart', 1, 100, 300);
    assert.equal(input.isTouch, true);
    assert.equal(input.locked, true);
    assert.equal(dom.parent.children.length, 2, 'touch interface built in the parent');
    const overlay = dom.parent.children[1];
    assert.equal(overlay.style.display, 'block');
    const buttons = overlay.children.filter((c) => c.attrs.role === 'button');
    assert.equal(buttons.length, 9);
    for (const b of buttons) {
      const px = Number(/width:(\d+)px/.exec(b.style.cssText)[1]);
      assert.ok(px >= 56, 'buttons are at least 56 px');
    }
    const by = (label) => buttons.find((b) => b.textContent === label);

    touch('touchmove', 1, 100, 200);                       // thumb up: forward
    near(input.move.z, 1, 1e-9, 'stick forward');
    near(input.move.x, 0, 1e-9, 'stick forward');
    touch('touchmove', 1, 130, 200);                       // base followed the thumb; now a little right
    assert.ok(input.move.x > 0.2 && Math.hypot(input.move.x, input.move.z) <= 1 + 1e-9);

    touch('touchstart', 2, 600, 200);                      // right half: look
    touch('touchmove', 2, 640, 180);
    assert.ok(input.lookDX > 0.1 && input.lookDY < 0);
    input.endFrame();
    assert.equal(input.lookDX, 0);

    by('USE').fire('touchstart');
    assert.equal(input.interact, true, 'interact is held while pressed');
    input.endFrame();
    assert.equal(input.interact, true);
    by('USE').fire('touchend');
    assert.equal(input.interact, false);

    by('JUMP').fire('touchstart'); by('EMP').fire('touchstart');
    assert.deepEqual([input.jumpPressed, input.empPressed], [true, true]);
    input.endFrame();
    assert.deepEqual([input.jumpPressed, input.empPressed], [false, false]);

    by('RUN').fire('touchstart'); by('RUN').fire('touchend');
    assert.equal(input.sprint, true, 'sprint toggles on');
    by('CROUCH').fire('touchstart');
    assert.deepEqual([input.crouch, input.sprint], [true, false], 'crouch toggles on and cancels sprint');
    by('CROUCH').fire('touchstart');
    assert.equal(input.crouch, false);
    by('RUN').fire('touchstart');
    touch('touchend', 1, 130, 200);
    assert.deepEqual({ ...input.move }, { x: 0, z: 0 });
    assert.equal(input.sprint, false, 'releasing the stick ends the sprint toggle');

    // A touch that starts on a button or other interface element is not a stick or look touch.
    touch('touchstart', 5, 50, 50, by('JUMP'));
    touch('touchmove', 5, 50, 0, by('JUMP'));
    assert.equal(input.move.z, 0);

    input.setEnabled(false);
    assert.equal(overlay.style.display, 'none', 'hidden in menus');
    input.setEnabled(true);
    input.dispose();
    assert.equal(dom.parent.children.length, 1, 'touch interface removed');
    assert.equal(dom.win.listenerCount + dom.doc.listenerCount + dom.canvas.listenerCount, 0);
    assert.equal(buttons.reduce((n, b) => n + b.listenerCount, 0), 0, 'button listeners removed');
  } finally { delete globalThis.window; delete globalThis.document; }
});

test('input.js: fire, aim, reload, the capturing click, sensitivity, invert and aim toggle', () => {
  const dom = fakeDom();
  globalThis.window = dom.win; globalThis.document = dom.doc;
  try {
    const input = inputModule.createInput(dom.canvas);
    const idle = () => [input.fire, input.firePressed, input.aim, input.reloadPressed];
    assert.deepEqual(idle(), [false, false, false, false]);
    assert.equal(dom.canvas.fire('contextmenu').prevented, true, 'right-click on the canvas opens no menu');

    // The click that captures the pointer is not a shot.
    dom.doc.fire('mousedown', { button: 0 });
    assert.deepEqual(idle(), [false, false, false, false], 'not locked: no shot');
    dom.doc.fire('mouseup', { button: 0 });
    dom.canvas.fire('click');
    assert.equal(input.locked, true, 'the click captured the pointer');
    assert.deepEqual(idle(), [false, false, false, false], 'and fired nothing');

    dom.doc.fire('mousedown', { button: 0 });
    assert.deepEqual([input.fire, input.firePressed], [true, true]);
    input.endFrame();
    assert.deepEqual([input.fire, input.firePressed], [true, false], 'held, but pressed is one frame');
    dom.doc.fire('mouseup', { button: 0 });
    assert.equal(input.fire, false);
    // A press and release inside one frame still reads as pressed until endFrame.
    dom.doc.fire('mousedown', { button: 0 }); dom.doc.fire('mouseup', { button: 0 });
    assert.deepEqual([input.fire, input.firePressed], [false, true]);
    input.endFrame();

    dom.doc.fire('mousedown', { button: 2 });
    assert.equal(input.aim, true, 'right button aims while held');
    assert.equal(input.fire, false);
    input.endFrame();
    assert.equal(input.aim, true);
    dom.doc.fire('mouseup', { button: 2 });
    assert.equal(input.aim, false);
    dom.doc.fire('mousedown', { button: 1 });
    assert.deepEqual(idle(), [false, false, false, false], 'the middle button does nothing');

    dom.win.fire('keydown', { code: 'KeyR' });
    assert.equal(input.reloadPressed, true);
    dom.win.fire('keydown', { code: 'KeyR', repeat: true });
    input.endFrame();
    assert.equal(input.reloadPressed, false, 'one frame, and key repeat is not a press');
    dom.win.fire('keyup', { code: 'KeyR' });

    // Sensitivity and invert, applied live to the mouse.
    const look = (mx, my) => { dom.doc.fire('mousemove', { movementX: mx, movementY: my }); const out = [input.lookDX, input.lookDY]; input.endFrame(); return out; };
    const [bx, by] = look(100, 40);
    assert.ok(bx > 0 && by > 0);
    input.setOptions({ sensitivity: 2.5 });
    let [x, y] = look(100, 40);
    near(x, bx * 2.5, 1e-12, 'sensitivity multiplies the turn');
    near(y, by * 2.5, 1e-12, 'and the pitch');
    input.setOptions({ sensitivity: 0.2, invertY: true });
    [x, y] = look(100, 40);
    near(x, bx * 0.2, 1e-12, 'low sensitivity');
    near(y, -by * 0.2, 1e-12, 'inverted vertical look');
    input.setOptions({ invertY: false });
    [x, y] = look(100, 40);
    near(y, by * 0.2, 1e-12, 'a partial update keeps the other options');
    for (const bad of [undefined, null, {}, { sensitivity: NaN }, { sensitivity: 'fast' }, { invertY: 1 }]) input.setOptions(bad);
    [x, y] = look(100, 40);
    near(x, bx * 0.2, 1e-12, 'bad options change nothing');
    input.setOptions({ sensitivity: 1e9 });
    assert.ok(look(100, 0)[0] < bx * 6, 'absurd sensitivity is capped');
    input.setOptions({ sensitivity: 1 });

    // Aim as a toggle.
    input.setOptions({ aimToggle: true });
    dom.doc.fire('mousedown', { button: 2 }); dom.doc.fire('mouseup', { button: 2 });
    assert.equal(input.aim, true, 'one click turns the aim on');
    input.endFrame();
    assert.equal(input.aim, true);
    dom.doc.fire('mousedown', { button: 2 }); dom.doc.fire('mouseup', { button: 2 });
    assert.equal(input.aim, false, 'the next turns it off');
    dom.doc.fire('mousedown', { button: 2 }); dom.doc.fire('mouseup', { button: 2 });
    input.setOptions({ aimToggle: false });
    assert.equal(input.aim, false, 'switching the option off drops a latched aim');

    // Nothing sticks: blur, losing the pointer, and menus.
    input.setOptions({ aimToggle: true });
    dom.doc.fire('mousedown', { button: 2 }); dom.doc.fire('mousedown', { button: 0 });
    assert.deepEqual([input.fire, input.aim], [true, true]);
    dom.win.fire('blur');
    assert.deepEqual(idle(), [false, false, false, false], 'blur releases the trigger and the aim');
    input.setOptions({ aimToggle: false });
    dom.doc.fire('mousedown', { button: 0 }); dom.doc.fire('mousedown', { button: 2 });
    input.releaseLock();
    assert.deepEqual(idle(), [false, false, false, false], 'so does losing the pointer');
    input.requestLock();
    dom.doc.fire('mousedown', { button: 0 }); dom.doc.fire('mousedown', { button: 2 }); dom.win.fire('keydown', { code: 'KeyR' });
    assert.deepEqual(idle(), [true, true, true, true]);
    input.setEnabled(false);
    assert.deepEqual(idle(), [false, false, false, false], 'everything reads idle in a menu');
    dom.doc.fire('mousedown', { button: 0 }); dom.win.fire('keydown', { code: 'KeyR' });
    assert.deepEqual(idle(), [false, false, false, false]);
    input.setEnabled(true);
    assert.deepEqual(idle(), [false, false, false, false], 'and nothing carries over');
    input.dispose();
    assert.equal(dom.win.listenerCount + dom.doc.listenerCount + dom.canvas.listenerCount, 0, 'every listener removed');
  } finally { delete globalThis.window; delete globalThis.document; }
});

test('input.js: F enters and leaves vehicles (enterPressed, enter), Space is also a held jump', () => {
  const dom = fakeDom();
  globalThis.window = dom.win; globalThis.document = dom.doc;
  try {
    const input = inputModule.createInput(dom.canvas);
    const key = (code, extra) => dom.win.fire('keydown', { code, ...extra });
    assert.deepEqual([input.enter, input.enterPressed, input.jump], [false, false, false]);
    assert.equal(key('KeyF').prevented, true, 'F is a game key');
    assert.deepEqual([input.enter, input.enterPressed], [true, true]);
    assert.equal(input.interact, false, 'F is not the interact key');
    input.endFrame();
    assert.deepEqual([input.enter, input.enterPressed], [true, false], 'held, but pressed is one frame');
    key('KeyF', { repeat: true });
    assert.equal(input.enterPressed, false, 'key repeat is not a new press');
    dom.win.fire('keyup', { code: 'KeyF' });
    assert.equal(input.enter, false);
    key('KeyF'); dom.win.fire('keyup', { code: 'KeyF' });
    assert.deepEqual([input.enter, input.enterPressed], [false, true], 'a tap inside one frame still counts');
    input.endFrame();

    key('Space');
    assert.deepEqual([input.jump, input.jumpPressed], [true, true]);
    input.endFrame();
    assert.deepEqual([input.jump, input.jumpPressed], [true, false], 'Space held is the handbrake');
    dom.win.fire('keyup', { code: 'Space' });
    assert.equal(input.jump, false);

    key('KeyF'); key('Space');
    dom.win.fire('blur');
    assert.deepEqual([input.enter, input.enterPressed, input.jump], [false, false, false], 'blur clears them');
    key('KeyF'); key('Space');
    input.setEnabled(false);
    assert.deepEqual([input.enter, input.enterPressed, input.jump, input.jumpPressed], [false, false, false, false], 'idle in menus');
    key('KeyF');
    assert.equal(input.enterPressed, false);
    input.setEnabled(true);
    assert.deepEqual([input.enter, input.enterPressed, input.jump], [false, false, false], 'nothing carries over');

    // Touch: a DRIVE button, and JUMP is held while the thumb is down.
    dom.win.fire('touchstart', { changedTouches: [{ identifier: 1, clientX: 100, clientY: 300, target: dom.canvas }] });
    dom.win.fire('touchend', { changedTouches: [{ identifier: 1, clientX: 100, clientY: 300, target: dom.canvas }] });
    const buttons = dom.parent.children[1].children.filter((c) => c.attrs.role === 'button');
    const by = (label) => buttons.find((b) => b.textContent === label);
    assert.ok(by('DRIVE'), 'a DRIVE button on touch devices');
    assert.ok(Number(/width:(\d+)px/.exec(by('DRIVE').style.cssText)[1]) >= 56);
    by('DRIVE').fire('touchstart');
    assert.deepEqual([input.enter, input.enterPressed], [true, true]);
    input.endFrame();
    assert.deepEqual([input.enter, input.enterPressed], [true, false]);
    by('DRIVE').fire('touchend');
    assert.equal(input.enter, false);
    by('JUMP').fire('touchstart');
    input.endFrame();
    assert.deepEqual([input.jump, input.jumpPressed], [true, false]);
    by('JUMP').fire('touchend');
    assert.equal(input.jump, false);
    input.dispose();
    assert.equal(dom.win.listenerCount + dom.doc.listenerCount + dom.canvas.listenerCount, 0, 'every listener removed');
  } finally { delete globalThis.window; delete globalThis.document; }
});

test('input.js: touch FIRE, AIM and RELOAD buttons, clear of the others and of the centre', () => {
  const dom = fakeDom();
  globalThis.window = dom.win; globalThis.document = dom.doc;
  try {
    const input = inputModule.createInput(dom.canvas);
    const touch = (type, identifier, clientX, clientY, target = dom.canvas) =>
      dom.win.fire(type, { changedTouches: [{ identifier, clientX, clientY, target }] });
    touch('touchstart', 1, 100, 300); touch('touchend', 1, 100, 300);
    const overlay = dom.parent.children[1];
    const buttons = overlay.children.filter((c) => c.attrs.role === 'button');
    const by = (label) => buttons.find((b) => b.textContent === label);
    const rect = (b) => {
      const css = b.style.cssText, n = (re) => Number(re.exec(css)[1]);
      const size = n(/width:(\d+)px/), right = n(/right:calc\((\d+)px/), bottom = n(/bottom:calc\((\d+)px/);
      return { size, right, bottom, right2: right + size, top: bottom + size };
    };
    for (const label of ['FIRE', 'AIM', 'RELOAD']) assert.ok(by(label) && rect(by(label)).size >= 56, `${label} is at least 56 px`);
    assert.ok(rect(by('FIRE')).size > rect(by('JUMP')).size, 'FIRE is the big one');
    const rects = buttons.map(rect);
    for (let i = 0; i < rects.length; i += 1) for (let j = i + 1; j < rects.length; j += 1) {
      const a = rects[i], b = rects[j];
      const apart = a.right2 <= b.right || b.right2 <= a.right || a.top <= b.bottom || b.top <= a.bottom;
      assert.ok(apart, `${buttons[i].textContent} and ${buttons[j].textContent} overlap`);
    }
    // On a 390 x 844 phone and an 844 x 390 one, no button reaches the crosshair or the stick's rest spot.
    for (const [w, h] of [[390, 844], [844, 390]]) for (const r of rects) {
      const left = w - r.right2, rightEdge = w - r.right, top = h - r.top, bottom = h - r.bottom;
      assert.ok(left >= 0, 'on screen');
      const overCentre = left < w / 2 + 40 && rightEdge > w / 2 - 40 && top < h / 2 + 40 && bottom > h / 2 - 40;
      assert.equal(overCentre, false, `a button covers the crosshair at ${w}x${h}`);
      assert.ok(left >= 140 || r.bottom >= 148, 'clear of the resting stick');
    }

    // FIRE is held, and a thumb that drags on it keeps turning the camera.
    by('FIRE').fire('touchstart', { changedTouches: [{ identifier: 7, clientX: 600, clientY: 300 }] });
    assert.deepEqual([input.fire, input.firePressed], [true, true]);
    input.endFrame();
    assert.deepEqual([input.fire, input.firePressed], [true, false]);
    touch('touchmove', 7, 640, 290, by('FIRE'));
    assert.ok(input.lookDX > 0.1 && input.lookDY < 0, 'the firing thumb steers');
    input.setOptions({ sensitivity: 2, invertY: true });
    input.endFrame();
    touch('touchmove', 7, 680, 280, by('FIRE'));
    assert.ok(input.lookDX > 0.3 && input.lookDY > 0, 'touch look honours sensitivity and invert');
    input.endFrame();
    by('FIRE').fire('touchend'); touch('touchend', 7, 680, 280, by('FIRE'));
    assert.equal(input.fire, false);

    by('AIM').fire('touchstart'); by('AIM').fire('touchend');
    assert.equal(input.aim, true, 'AIM toggles on');
    input.endFrame();
    assert.equal(input.aim, true);
    by('AIM').fire('touchstart'); by('AIM').fire('touchend');
    assert.equal(input.aim, false, 'and off');

    by('RELOAD').fire('touchstart');
    assert.equal(input.reloadPressed, true);
    input.endFrame();
    assert.equal(input.reloadPressed, false);
    by('RELOAD').fire('touchend');

    // A mouse event synthesised from a tap must not fire a second shot.
    dom.doc.fire('mousedown', { button: 0 });
    assert.equal(input.fire, false);

    by('AIM').fire('touchstart'); by('FIRE').fire('touchstart');
    input.setEnabled(false);
    assert.deepEqual([input.fire, input.firePressed, input.aim], [false, false, false]);
    input.setEnabled(true);
    assert.deepEqual([input.fire, input.aim], [false, false], 'menus clear the trigger and the aim toggle');
    by('AIM').fire('touchstart');
    dom.win.fire('blur');
    assert.equal(input.aim, false, 'so does a blur');
    input.dispose();
    assert.equal(buttons.reduce((n, b) => n + b.listenerCount, 0), 0, 'button listeners removed');
  } finally { delete globalThis.window; delete globalThis.document; }
});

assert.ok(frames >= 2000, 'stepped at least 2,000 frames');
process.stdout.write(`\n${passed} tests passed, ${frames} frames stepped\n`);
