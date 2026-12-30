// Vehicle tests. Run from the tidebreak folder: node tests/vehicles.test.mjs
// Builds world + player + vehicles and steps them in the Version 4 frame order:
// world.update -> vehicles.update -> player.update -> input.endFrame.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CFG, VEHICLES, difficultyById } from '../src/config.js';
import { mulberry32 } from '../src/util.js';
import { createPlayer } from '../src/player.js';
import { createVehicles } from '../src/vehicles.js';
import { createEnemies } from '../src/enemies.js';
import { stubWorld, stubInput, stubCamera, makeCtx, countObjects } from './stubs.mjs';

const CAR = VEHICLES.CAR, BOAT = VEHICLES.BOAT, P = CFG.PLAYER;
const DT = 1 / 60;
let frames = 0, passed = 0;

const VEHICLE_EVENTS = ['vehicle-enter', 'vehicle-exit', 'vehicle-crash', 'vehicle-stall', 'vehicle-ram'];

function make(worldOverrides = {}, { withPlayer = true, withEnemies = false, seed = 7 } = {}) {
  const ctx = makeCtx(seed);
  for (const name of VEHICLE_EVENTS) ctx.bus.on(name, (data) => ctx.events.push({ name, ...data }));
  const world = stubWorld(worldOverrides);
  const input = stubInput({ enter: false, enterPressed: false, jump: false });
  const camera = stubCamera();
  const enemies = withEnemies ? createEnemies({ scene: ctx.scene, world, rng: ctx.rng, bus: ctx.bus, difficulty: difficultyById('normal') }) : undefined;
  const vehicles = createVehicles({ scene: ctx.scene, world, rng: ctx.rng, bus: ctx.bus, difficulty: difficultyById('normal'), enemies });
  const player = withPlayer ? createPlayer({ scene: ctx.scene, camera, world, input, bus: ctx.bus }) : null;
  const [car, boat] = vehicles.list;
  return { ctx, world, input, camera, player, vehicles, enemies, car, boat, events: ctx.events };
}

const finite = (v) => Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
const insideObstacle = (world, x, z, r) => world.obstacles.some((o) => Math.hypot(x - o.x, z - o.z) < o.r + r - 1e-3);

/** Step in frame order; every frame checks the invariants that must always hold. */
function step(env, n, dt = DT, each) {
  const { player, vehicles, input, world } = env;
  for (let i = 0; i < n; i += 1) {
    if (each) each(i);
    vehicles.update(dt, player, input, 0);
    if (player) player.update(dt);
    input.endFrame();
    input.enterPressed = false;
    frames += 1;
    for (const v of vehicles.list) {
      assert.ok(finite(v.position) && Number.isFinite(v.yaw + v.speed + v.pitch + v.roll), `${v.kind} state is finite`);
      assert.ok(Math.hypot(v.position.x, v.position.z) <= CFG.WORLD_RADIUS + 1e-6, `${v.kind} inside the world`);
      const R = v.kind === 'car' ? CAR.RADIUS : BOAT.RADIUS;
      assert.equal(insideObstacle(world, v.position.x, v.position.z, R), false, `${v.kind} inside an obstacle`);
      assert.ok(v.noise >= 0 && v.noise <= 1);
    }
    assert.ok(Math.abs(env.car.speed) <= CAR.MAX_SPEED * 1.2 + 1e-6 && Math.abs(env.boat.speed) <= BOAT.MAX_SPEED + 1e-6, 'speed limits');
    if (player) {
      assert.ok(finite(player.position) && finite(env.camera.position), 'player and camera are finite');
      assert.ok(player.noise >= 0 && player.noise <= 1);
      assert.equal(player.driving, vehicles.driving, 'player and vehicles agree on who drives');
    }
  }
}

function test(name, fn) {
  fn();
  passed += 1;
  process.stdout.write(`ok  ${name}\n`);
}

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: got ${a}, wanted ${b} +/- ${tol}`);
const named = (env, name) => env.events.filter((e) => e.name === name);
const flatDist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const putPlayer = (env, x, z) => {
  env.player.position.set(x, env.world.heightAt(x, z), z);
  env.player.velocity.set(0, 0, 0);
};
const pressF = (env) => { env.input.enterPressed = true; step(env, 1); };
/** Put the player beside a vehicle and get in. */
const board = (env, v) => {
  putPlayer(env, v.position.x + 1.2, v.position.z);
  step(env, 1);
  pressF(env);
  assert.equal(env.vehicles.driving, v, `boarded the ${v.kind}`);
};
/** Move a parked vehicle (tests only): position, heading, at rest. */
const park = (env, v, x, z, yaw = 0) => {
  v.position.set(x, v.kind === 'car' ? env.world.heightAt(x, z) : env.world.seaLevel, z);
  v.yaw = yaw; v.speed = 0;
};
const flatWorld = (extra = {}) => ({ heightAt: () => 4, spawn: { x: 0, z: 0, yaw: 0 }, extraction: { x: 0, z: 40, r: 5 }, obstacles: [], ...extra });
/** Land at height 3 for z < 0, a beach falling 0.25 per metre to deep water. Sea level 0. */
const beach = (extra = {}) => ({
  heightAt: (x, z) => (z < 0 ? 3 : Math.max(-8, 3 - z * 0.25)),
  spawn: { x: 0, z: -20, yaw: 0 }, extraction: { x: 0, z: 2, r: 5 }, obstacles: [], ...extra
});

test('one buggy on dry ground facing inland and one boat afloat beside, not on, the extraction zone', () => {
  const env = make({}, { withPlayer: false });
  const { world, car, boat, vehicles } = env;
  assert.equal(vehicles.list.length, 2);
  assert.deepEqual(vehicles.list.map((v) => v.kind), ['car', 'boat']);
  assert.notEqual(car.id, boat.id);
  for (const v of vehicles.list) {
    assert.ok(v.position.isVector3 && v.seat.isVector3);
    assert.deepEqual([v.speed, v.occupied, v.stalled], [0, false, false]);
  }
  assert.equal(vehicles.driving, null);
  assert.equal(vehicles.prompt, null);

  const ground = world.heightAt(car.position.x, car.position.z);
  assert.ok(ground > world.seaLevel + 0.8, `the buggy is parked on dry ground: ${ground}`);
  near(car.position.y, ground, 1e-9, 'sitting on the ground');
  assert.ok(flatDist(car.position, world.spawn) < 30 && flatDist(car.position, world.spawn) > 3, 'near the dock, not on the spawn point');
  const fx = -Math.sin(car.yaw), fz = -Math.cos(car.yaw), d = Math.hypot(car.position.x, car.position.z);
  assert.ok((fx * -car.position.x + fz * -car.position.z) / d > 0.95, 'facing inland');

  const depth = world.seaLevel - world.heightAt(boat.position.x, boat.position.z);
  assert.ok(depth >= BOAT.MIN_DEPTH, `the boat has water under it: ${depth}`);
  near(boat.position.y, world.seaLevel, 0.1, 'floating at sea level');
  const fromZone = flatDist(boat.position, world.extraction);
  assert.ok(fromZone > world.extraction.r + 1, `not on the extraction spot: ${fromZone}`);
  assert.ok(fromZone < world.extraction.r + 25, `but close to it: ${fromZone}`);
});

test('same world, same places; and nothing is drawn from the shared random stream', () => {
  const a = make({}, { withPlayer: false, seed: 7 }), b = make({}, { withPlayer: false, seed: 7 }), c = make({}, { withPlayer: false, seed: 99 });
  for (let i = 0; i < 2; i += 1) {
    assert.deepEqual(a.vehicles.list[i].position.toArray(), b.vehicles.list[i].position.toArray());
    assert.equal(a.vehicles.list[i].yaw, b.vehicles.list[i].yaw);
    assert.deepEqual(a.vehicles.list[i].position.toArray(), c.vehicles.list[i].position.toArray(), 'placement comes from the world, not the rng');
  }
  const rngA = mulberry32(5), rngB = mulberry32(5);
  createVehicles({ scene: new THREE.Scene(), world: stubWorld(), rng: rngA, bus: null }).dispose();
  assert.equal(rngA(), rngB(), 'the seeded stream other modules share is untouched');
});

test('F enters within ENTER_RADIUS and not beyond it; the prompt says what F will do', () => {
  const env = make(flatWorld());
  const { car, vehicles, player, events } = env;
  let seated = -1;
  const draw = player.character.update;
  player.character.update = (dt, pose) => { seated = pose ? pose.seated : -1; return draw.call(player.character, dt, pose); };

  putPlayer(env, car.position.x + CAR.ENTER_RADIUS + 0.4, car.position.z);
  step(env, 2);
  assert.equal(vehicles.prompt, null, 'no prompt out of reach');
  assert.equal(seated, 0, 'on foot the seated pose is 0');
  pressF(env);
  assert.equal(vehicles.driving, null, 'F does nothing beyond the radius');
  assert.equal(player.driving, null);
  assert.equal(named(env, 'vehicle-enter').length, 0);

  putPlayer(env, car.position.x + CAR.ENTER_RADIUS - 0.3, car.position.z);
  step(env, 2);
  assert.deepEqual({ ...vehicles.prompt }, { text: 'Press F: Drive the buggy', progress: 0 });
  assert.equal(vehicles.driving, null, 'being near is not enough');
  pressF(env);
  assert.equal(vehicles.driving, car);
  assert.equal(player.driving, car);
  assert.equal(car.occupied, true);
  assert.deepEqual(named(env, 'vehicle-enter').map((e) => e.kind), ['car']);
  assert.equal(vehicles.prompt.text, 'Press F: Get out');
  assert.equal(seated, 1, 'the character is told to sit');
  near(player.position.distanceTo(car.seat), 0, 1e-9, 'the player is at the seat');
  near(player.yaw, car.yaw, 1e-9, 'facing the way the buggy faces');
  step(env, 30);
  assert.equal(vehicles.driving, car, 'holding nothing keeps the seat');

  pressF(env);
  assert.equal(vehicles.driving, null);
  assert.equal(player.driving, null);
  assert.equal(car.occupied, false);
  assert.deepEqual(named(env, 'vehicle-exit').map((e) => e.kind), ['car']);
  step(env, 2);
  assert.equal(seated, 0, 'standing again');
  assert.equal(events.filter((e) => e.name.startsWith('vehicle-')).length, 2);

  // A dead player cannot get in.
  player.hp = 0;
  pressF(env);
  assert.equal(vehicles.driving, null);
  assert.equal(vehicles.prompt, null);
});

test('five seconds of full throttle carries the buggy more than 30 m; the player and camera ride along', () => {
  const env = make(flatWorld());
  const { car, player, input, camera } = env;
  board(env, car);
  const start = car.position.clone(), yaw0 = car.yaw;
  input.move.z = 1;
  step(env, 300);
  const run = flatDist(car.position, start);
  assert.ok(run > 30, `moved ${run} m in 5 s`);
  assert.ok(run > 60, `on flat open ground it is properly quick: ${run}`);
  near(car.speed, CAR.MAX_SPEED, 0.01, 'top speed on the flat');
  near(car.yaw, yaw0, 1e-9, 'no steering, no turn');
  const fx = -Math.sin(yaw0), fz = -Math.cos(yaw0);
  near((car.position.x - start.x) * fx + (car.position.z - start.z) * fz, run, 1e-6, 'straight along its heading');
  near(player.position.distanceTo(car.seat), 0, 1e-9, 'the player stays in the seat');
  near(Math.hypot(player.velocity.x, player.velocity.z), CAR.MAX_SPEED, 0.01, 'and reports the vehicle speed');
  near(player.noise, CAR.NOISE, 0.03, 'a buggy flat out is as loud as a sprint');
  const back = (camera.position.x - player.position.x) * -fx + (camera.position.z - player.position.z) * -fz;
  assert.ok(back > CAR.CAMERA_DISTANCE * 0.8 && back < CAR.CAMERA_DISTANCE * 1.15, `chase camera pulled back to about CAMERA_DISTANCE: ${back}`);
  assert.equal(player.swimming, false);
  assert.equal(player.grounded, true);

  // Letting go coasts to a stop; reverse is slower; the handbrake (jump) stops it fast.
  input.move.z = 0;
  step(env, 60 * 10);
  assert.equal(car.speed, 0, 'coasts to rest');
  assert.ok(player.noise < CAR.NOISE * 0.5 && player.noise > 0, 'idling is quieter, not silent');
  input.move.z = -1;
  step(env, 180);
  near(car.speed, -CAR.REVERSE_SPEED, 0.01, 'reverse speed');
  input.move.z = 1;
  step(env, 240);
  input.move.z = 0; input.jump = true;
  const z = car.position.clone();
  step(env, 90);
  assert.equal(car.speed, 0, 'handbrake');
  assert.ok(flatDist(car.position, z) < CAR.MAX_SPEED * 0.8, 'and it stopped short');
  input.jump = false;

  // On the stub island, uphill from the beach, it still makes the distance.
  const hill = make();
  board(hill, hill.car);
  const from = hill.car.position.clone();
  hill.input.move.z = 1;
  step(hill, 300);
  assert.ok(flatDist(hill.car.position, from) > 30, `uphill: ${flatDist(hill.car.position, from)}`);
  near(hill.car.position.y, hill.world.heightAt(hill.car.position.x, hill.car.position.z), 1e-6, 'following the ground');
  assert.ok(hill.car.pitch > 0.15, `nose up on the climb: ${hill.car.pitch}`);
  assert.ok(hill.car.speed < CAR.MAX_SPEED - 1, 'slower on a slope');
});

test('steering turns the way the stick points, forwards and in reverse; mouse look still orbits the camera', () => {
  const env = make(flatWorld());
  const { car, input, player } = env;
  park(env, car, 0, 0, 0);
  board(env, car);
  input.move.z = 1; input.move.x = 1;
  step(env, 90);
  assert.ok(car.yaw < -0.5, `right stick turns right (yaw falls): ${car.yaw}`);
  assert.ok(car.position.x > 1, 'and the buggy goes to the right of where it faced');
  assert.ok(car.steer > 0.9);
  input.move.x = -1;
  const yaw = car.yaw;
  step(env, 60);
  assert.ok(car.yaw > yaw + 0.3, 'left stick turns left');
  input.move.x = 0; input.move.z = 0;
  step(env, 600);
  const rest = car.yaw;
  input.move.x = 1;
  step(env, 60);
  near(car.yaw, rest, 1e-9, 'standing still, the wheel alone turns nothing');

  const cam = player.camYaw;
  input.move.x = 0; input.lookDX = 0.5;
  step(env, 1);
  near(player.camYaw, cam - 0.5, 1e-9, 'the mouse orbits the camera');
  near(car.yaw, rest, 1e-9, 'without steering the buggy');
  // Left alone while driving, the camera swings back behind the vehicle.
  input.move.z = 1; input.move.x = 0.4;
  step(env, 300);
  const off = Math.atan2(Math.sin(player.camYaw - car.yaw), Math.cos(player.camYaw - car.yaw));
  assert.ok(Math.abs(off) < 0.6, `camera trails the turn: ${off}`);
});

test('the buggy cannot pass through an obstacle or climb a wall, and a hard hit is a crash', () => {
  const rock = { x: 0, z: -30, r: 2 };
  const env = make(flatWorld({ obstacles: [rock] }));
  const { car, input } = env;
  park(env, car, 0, 0, 0);
  board(env, car);
  input.move.z = 1;
  step(env, 300, DT, () => {
    assert.ok(Math.hypot(car.position.x - rock.x, car.position.z - rock.z) >= rock.r + CAR.RADIUS - 1e-3, 'never inside the rock');
  });
  assert.ok(car.position.z > rock.z + rock.r, `stopped on the near side: z = ${car.position.z}`);
  assert.ok(car.position.z < rock.z + rock.r + CAR.RADIUS + 0.5, 'right up against it');
  const crashes = named(env, 'vehicle-crash');
  assert.ok(crashes.length >= 1 && crashes[0].kind === 'car' && crashes[0].speed > 10, 'the first hit was a crash at speed');
  assert.ok(crashes.length < 5, 'grinding against it is not a stream of crashes');

  // A glancing line slides past instead of sticking, still without entering.
  const glance = make(flatWorld({ obstacles: [rock] }));
  park(glance, glance.car, 2.6, 0, 0);
  board(glance, glance.car);
  glance.input.move.z = 1;
  step(glance, 300, 0.05);
  assert.ok(glance.car.position.z < rock.z - rock.r, `got past: z = ${glance.car.position.z}`);

  // A wall of ground (rise over run far above MAX_SLOPE) and a too-steep ramp both hold it.
  const wall = make(flatWorld({ heightAt: (x, z) => (z < -25 ? 14 : 4) }));
  park(wall, wall.car, 0, 0, 0);
  board(wall, wall.car);
  wall.input.move.z = 1;
  step(wall, 300, 0.05, () => assert.ok(wall.car.position.z > -25, 'never past the wall face'));
  near(wall.car.position.y, 4, 1e-6, 'still on the low ground');
  const ramp = make(flatWorld({ heightAt: (x, z) => 4 + Math.max(0, -z - 20) * (CAR.MAX_SLOPE + 0.35) }));
  park(ramp, ramp.car, 0, 0, 0);
  board(ramp, ramp.car);
  ramp.input.move.z = 1;
  step(ramp, 600);
  assert.ok(ramp.car.position.y < 6, `a slope over MAX_SLOPE is not climbed: y = ${ramp.car.position.y}`);
  const easy = make(flatWorld({ heightAt: (x, z) => 4 + Math.max(0, -z - 20) * (CAR.MAX_SLOPE - 0.25) }));
  park(easy, easy.car, 0, 0, 0);
  board(easy, easy.car);
  easy.input.move.z = 1;
  step(easy, 600);
  assert.ok(easy.car.position.y > 12, `a slope under MAX_SLOPE is: y = ${easy.car.position.y}`);

  // The rim of the world holds it too.
  const rim = make(flatWorld());
  park(rim, rim.car, 0, CFG.WORLD_RADIUS - 20, Math.PI);
  board(rim, rim.car);
  rim.input.move.z = 1;
  step(rim, 300);
  assert.ok(Math.hypot(rim.car.position.x, rim.car.position.z) <= CFG.WORLD_RADIUS - CAR.RADIUS + 1e-6);
});

test('water deeper than STALL_DEPTH stalls the buggy for good, and the player can still get out', () => {
  const env = make(beach());
  const { car, input, player, world, vehicles } = env;
  park(env, car, 0, -10, Math.PI);                         // on the land, facing the sea (+Z)
  park(env, env.boat, 80, 80, 0);                          // the boat is elsewhere for this one
  board(env, car);
  input.move.z = 1;
  step(env, 400);
  const depth = world.seaLevel - world.heightAt(car.position.x, car.position.z);
  assert.equal(car.stalled, true);
  assert.ok(depth > CAR.STALL_DEPTH, `it died in water deeper than STALL_DEPTH: ${depth}`);
  assert.deepEqual(named(env, 'vehicle-stall').map((e) => e.kind), ['car'], 'one stall event');
  step(env, 240);
  assert.equal(car.speed, 0, 'it has rolled to a stop');
  const dead = car.position.clone();
  for (const z of [1, -1]) { input.move.z = z; step(env, 180); }
  near(flatDist(car.position, dead), 0, 1e-9, 'no throttle, forwards or back, moves a stalled buggy');
  assert.equal(player.driving, car, 'still sitting in it');
  assert.ok(player.noise < 0.02, 'a dead engine is silent');
  assert.ok(player.waterDepth > CAR.STALL_DEPTH, 'the driver is in that water too');
  input.move.z = 0;

  assert.equal(vehicles.prompt.text, 'Press F: Get out');
  pressF(env);
  assert.equal(vehicles.driving, null, 'the player got out');
  assert.equal(player.driving, null);
  assert.equal(car.occupied, false);
  assert.ok(flatDist(player.position, car.position) < 5, 'beside the buggy');
  assert.ok(world.seaLevel - world.heightAt(player.position.x, player.position.z) < CFG.SWIM_DEPTH, 'on the shallow side');
  input.move.z = 1;                                        // and can walk away
  const at = player.position.clone();
  step(env, 120);
  assert.ok(flatDist(player.position, at) > 3, 'on foot again');
  assert.equal(car.stalled, true, 'stalled for the rest of the run');
  input.move.z = 0;
  putPlayer(env, car.position.x, car.position.z - 2.5);
  step(env, 2);
  assert.equal(vehicles.prompt, null, 'a flooded buggy offers nothing');
  pressF(env);
  assert.equal(vehicles.driving, null);

  // The tide takes a parked buggy too.
  const tide = make();
  const ground = tide.world.heightAt(tide.car.position.x, tide.car.position.z);
  tide.world.seaLevel = ground + CAR.STALL_DEPTH - 0.05;
  step(tide, 5);
  assert.equal(tide.car.stalled, false, 'wading depth is survivable');
  tide.world.seaLevel = ground + CAR.STALL_DEPTH + 0.05;
  step(tide, 5);
  assert.equal(tide.car.stalled, true);
  assert.equal(named(tide, 'vehicle-stall').length, 1);
  // Shallow water only slows it.
  const wade = make(flatWorld());
  wade.world.seaLevel = 4 + CAR.STALL_DEPTH * 0.8;
  park(wade, wade.car, 0, 0, 0);
  board(wade, wade.car);
  wade.input.move.z = 1;
  step(wade, 300);
  assert.equal(wade.car.stalled, false);
  assert.ok(wade.car.speed > 3 && wade.car.speed < CAR.MAX_SPEED * 0.7, `wading is slow going: ${wade.car.speed}`);
  // A swimmer cannot climb into the buggy.
  const swim = make(flatWorld());
  swim.world.seaLevel = 4 + CFG.SWIM_DEPTH + 0.6;
  putPlayer(swim, swim.car.position.x + 1.5, swim.car.position.z);
  step(swim, 30);
  assert.equal(swim.player.swimming, true);
  pressF(swim);
  assert.equal(swim.vehicles.driving, null);
});

test('the boat moves in deep water, rides the sea, and keeps the player dry', () => {
  const env = make(beach());
  const { boat, input, player, world, vehicles } = env;
  park(env, boat, 0, 40, Math.PI);                         // 7 m of water, bow out to sea
  putPlayer(env, 1.5, 40);
  step(env, 30);
  assert.equal(player.swimming, true, 'the player swims up to it');
  assert.equal(vehicles.prompt.text, 'Press F: Take the boat');
  putPlayer(env, BOAT.ENTER_RADIUS + 0.5, 40);
  step(env, 1);
  assert.equal(vehicles.prompt, null, 'out of reach');
  pressF(env);
  assert.equal(vehicles.driving, null);
  putPlayer(env, BOAT.ENTER_RADIUS - 0.5, 40);
  pressF(env);
  assert.equal(vehicles.driving, boat);
  assert.deepEqual(named(env, 'vehicle-enter').map((e) => e.kind), ['boat']);

  const start = boat.position.clone();
  input.move.z = 1;
  step(env, 300);
  const run = flatDist(boat.position, start);
  assert.ok(run > 30, `the boat made ${run} m in 5 s`);
  near(boat.speed, BOAT.MAX_SPEED, 0.01, 'top speed');
  near(boat.position.y, world.seaLevel, 0.08, 'on the surface');
  assert.equal(player.swimming, false, 'not swimming in the boat');
  assert.equal(player.waterDepth, 0, 'and no water depth');
  near(player.noise, BOAT.NOISE, 0.03, 'a boat is medium loud');
  near(player.position.distanceTo(boat.seat), 0, 1e-9, 'in the seat');
  const fx = -Math.sin(boat.yaw), fz = -Math.cos(boat.yaw);
  const back = (env.camera.position.x - player.position.x) * -fx + (env.camera.position.z - player.position.z) * -fz;
  assert.ok(back > BOAT.CAMERA_DISTANCE * 0.8 && back < BOAT.CAMERA_DISTANCE * 1.15, `boat chase distance: ${back}`);
  assert.equal(boat.wake.visible, true, 'it leaves a wake');
  input.move.x = 1;
  const yaw = boat.yaw;
  step(env, 60);
  assert.ok(boat.yaw < yaw - 0.4, 'the tiller turns it');
  assert.ok(boat.roll < -0.05, 'and it leans into the turn');

  // It rises with the tide.
  input.move.x = 0; input.move.z = 0;
  step(env, 900);
  assert.equal(boat.speed, 0);
  assert.equal(boat.wake.visible, false);
  world.seaLevel = 5;
  step(env, 5);
  near(boat.position.y, 5, 0.08, 'floats up with the sea');
  assert.ok(player.position.y > 4.9, 'and the player with it');
});

test('the boat beaches where the water is under MIN_DEPTH and does not move on land', () => {
  const env = make(beach());
  const { boat, input, world } = env;
  park(env, boat, 0, 40, 0);                               // bow towards the shore (-Z)
  board(env, boat);
  input.move.z = 1;
  const depthAt = (v) => world.seaLevel - world.heightAt(v.position.x, v.position.z);
  step(env, 600, DT, () => assert.ok(depthAt(boat) >= BOAT.MIN_DEPTH - 1e-6, 'never in water too shallow to float'));
  assert.equal(boat.speed, 0, 'beached');
  // MIN_DEPTH of water is at z = 14 on this beach; the bow reaches it first.
  assert.ok(boat.position.z < 16.5 && boat.position.z >= 14, `stopped at the shallows: z = ${boat.position.z}`);
  assert.ok(named(env, 'vehicle-crash').some((e) => e.kind === 'boat'), 'running aground at speed is a crash');
  input.move.z = -1;                                       // and it can back off again
  step(env, 240);
  assert.ok(boat.position.z > 20, 'reverses off the beach');
  input.move.z = 0;

  // Getting out near the shore puts the player on ground they can stand on.
  park(env, boat, 0, 15, 0);
  step(env, 2);
  pressF(env);
  assert.equal(env.vehicles.driving, null);
  assert.deepEqual(named(env, 'vehicle-exit').map((e) => e.kind), ['boat']);
  const p = env.player.position;
  assert.ok(world.seaLevel - world.heightAt(p.x, p.z) < CFG.SWIM_DEPTH, 'shallow water or land');
  assert.ok(flatDist(p, boat.position) <= 6 + 1e-6, 'beside the boat');
  step(env, 30);
  assert.equal(env.player.swimming, false);

  // Out at sea there is nowhere to stand: the player goes over the side and swims.
  park(env, boat, 0, 60, 0);
  putPlayer(env, 1, 60);
  pressF(env);
  assert.equal(env.vehicles.driving, boat);
  pressF(env);
  assert.equal(env.vehicles.driving, null);
  assert.ok(flatDist(env.player.position, boat.position) < 3);
  step(env, 20);
  assert.equal(env.player.swimming, true);

  // On land: full throttle, both ways, for five seconds each. It does not move.
  const dry = make(flatWorld());
  park(dry, dry.boat, 10, 10, 0.7);
  board(dry, dry.boat);
  const at = dry.boat.position.clone();
  for (const z of [1, -1]) { dry.input.move.z = z; dry.input.move.x = 0.5; step(dry, 300); }
  near(flatDist(dry.boat.position, at), 0, 1e-9, 'a boat on land stays where it is');
  assert.equal(dry.boat.speed, 0);
  near(dry.boat.yaw, 0.7, 1e-9, 'and does not even turn');
  assert.ok(dry.boat.position.y >= 4, 'resting on the ground, not under it');
  assert.ok(dry.player.noise < 0.02, 'no engine note either');
  pressF(dry);
  assert.equal(dry.vehicles.driving, null, 'the player can still get out');
  // The tide floats it off.
  dry.world.seaLevel = 4 + BOAT.MIN_DEPTH + 0.5;
  putPlayer(dry, 11, 10);
  pressF(dry);
  dry.input.move.z = 1; dry.input.move.x = 0;
  step(dry, 120);
  assert.ok(flatDist(dry.boat.position, at) > 5, 'afloat, it goes');
});

test('getting out puts the player on a clear spot beside the vehicle', () => {
  // Hemmed in on the driver's side and behind: the exit must pick somewhere that is actually free.
  const obstacles = [{ x: -2.6, z: 0, r: 1.0 }, { x: -2.2, z: 2.2, r: 1.0 }, { x: -2.2, z: -2.2, r: 1.0 }, { x: 0, z: 3.4, r: 1.2 }];
  const env = make(flatWorld({ obstacles }));
  const { car, player, world } = env;
  park(env, car, 0, 0, 0);
  board(env, car);
  step(env, 10);
  pressF(env);
  assert.equal(player.driving, null);
  const p = player.position;
  for (const o of obstacles) assert.ok(Math.hypot(p.x - o.x, p.z - o.z) >= o.r + P.RADIUS, `clear of the obstacle at ${o.x}, ${o.z}`);
  assert.ok(flatDist(p, car.position) < 5 && flatDist(p, car.position) > 1, 'beside the buggy, not inside it');
  near(p.y, world.heightAt(p.x, p.z), 1e-9, 'standing on the ground');
  assert.equal(player.grounded, true);
  near(Math.hypot(player.velocity.x, player.velocity.z), 0, 1e-9, 'at rest');

  // In the open it is the driver's side (left of the heading).
  const open = make(flatWorld());
  park(open, open.car, 0, 0, 0);
  board(open, open.car);
  pressF(open);
  assert.ok(open.player.position.x < -1 && Math.abs(open.player.position.z) < 0.5, 'steps out to the left');
  // Getting out while moving leaves the buggy to roll to a stop on its own.
  board(open, open.car);
  open.input.move.z = 1;
  step(open, 120);
  open.input.move.z = 0;
  pressF(open);
  const there = open.player.position.clone();
  open.input.move.z = 0;
  step(open, 240);
  assert.equal(open.car.speed, 0, 'the empty buggy stops');
  assert.ok(flatDist(open.player.position, there) < 1e-6, 'and does not drag the player along');
  // Beside a cliff the exit does not put the player on top of it.
  const cliff = make(flatWorld({ heightAt: (x) => (x < -1.2 ? 30 : 4) }));
  park(cliff, cliff.car, 0.5, 0, 0);
  board(cliff, cliff.car);
  pressF(cliff);
  near(cliff.player.position.y, 4, 1e-9, 'out on the level side');
});

test('ramming at or above RAM_SPEED damages a sentry and costs most of the speed; a nudge does nothing', () => {
  const env = make(flatWorld({ patrolRoutes: stubWorld().patrolRoutes }), { withEnemies: true });
  const { car, input, enemies, world } = env;
  const sentry = enemies.list.find((s) => !s.heavy);
  const hp0 = sentry.hp;
  const stand = (z) => { sentry.position.x = 0; sentry.position.z = z; sentry.position.y = world.heightAt(0, z) + 1.6; };
  park(env, car, 0, 0, 0);
  for (const other of enemies.list) if (other !== sentry) other.position.set(500, 0, 500);
  board(env, car);

  // Slow first: under RAM_SPEED the buggy rolls through without hurting it.
  stand(-6);
  input.move.z = 0.3;
  let top = 0;
  step(env, 200, DT, () => { top = Math.max(top, car.speed); input.move.z = car.speed > CAR.RAM_SPEED - 2 ? 0 : 0.3; });
  assert.ok(top < CAR.RAM_SPEED && top > CAR.RAM_SPEED - 3 && car.position.z < -8, `went through slowly: top ${top}, z ${car.position.z}`);
  assert.equal(sentry.hp, hp0, 'no damage below RAM_SPEED');
  assert.equal(named(env, 'vehicle-ram').length, 0);

  stand(car.position.z - 40);
  input.move.z = 1;
  let before = 0, hitFrame = -1;
  step(env, 240, DT, (i) => { if (hitFrame < 0) { if (named(env, 'vehicle-ram').length) hitFrame = i; else before = car.speed; } });
  const rams = named(env, 'vehicle-ram');
  assert.equal(rams.length, 1, 'one ram, not one per frame');
  assert.ok(rams[0].speed >= CAR.RAM_SPEED && Math.abs(rams[0].speed - before) < 0.5, `reported the impact speed: ${rams[0].speed}`);
  assert.ok(sentry.hp <= Math.max(0, hp0 - CAR.RAM_DAMAGE) + 1e-9, `the sentry took RAM_DAMAGE: ${hp0} -> ${sentry.hp}`);
  assert.equal(rams[0].killed, sentry.hp <= 0);
  assert.equal(sentry.state, 'destroyed', 'RAM_DAMAGE is more than a normal sentry has');
  assert.equal(enemies.kills, 1, 'and it counts as the player\'s kill');
  // A heavy survives one ram, is hurt, and knows where it came from.
  const again = make(flatWorld({ patrolRoutes: stubWorld().patrolRoutes }), { withEnemies: true });
  again.ctx.bus.on('spotted', (data) => again.events.push({ name: 'spotted', ...data }));
  for (const other of again.enemies.list) other.position.set(500, 0, 500);
  const heavy = again.enemies.list.find((s) => s.heavy) || again.enemies.list[0];
  park(again, again.car, 0, 0, 0);
  board(again, again.car);
  heavy.position.set(0, 4 + 1.8, -40);
  again.input.move.z = 1;
  step(again, 200);
  assert.ok(named(again, 'vehicle-ram').length >= 1);
  assert.ok(heavy.hp < heavy.maxHp, 'a heavy is hurt too');
  assert.ok(heavy.hp <= 0 || heavy.state === 'chase', `a survivor comes after the driver: ${heavy.state}`);
});

test('ramming costs most of the speed on impact', () => {
  const env = make(flatWorld({ patrolRoutes: stubWorld().patrolRoutes }), { withEnemies: true });
  const { car, input, enemies } = env;
  for (const other of enemies.list) other.position.set(500, 0, 500);
  enemies.list[0].position.set(0, 4 + 1.6, -40);
  park(env, car, 0, 0, 0);
  board(env, car);
  input.move.z = 1;
  let last = 0, after = -1;
  for (let i = 0; i < 240 && after < 0; i += 1) {
    last = car.speed;
    step(env, 1);
    if (named(env, 'vehicle-ram').length) after = car.speed;
  }
  assert.ok(after >= 0, 'hit it');
  assert.ok(after < last * 0.5, `lost most of its speed: ${last} -> ${after}`);
});

test('dying at the wheel ends the driving but not the seat; damage is taken normally', () => {
  const env = make(flatWorld());
  const { car, input, player, vehicles } = env;
  board(env, car);
  input.move.z = 1;
  step(env, 120);
  player.damage(30, 0, 0);
  assert.equal(player.hp, P.MAX_HP - 30, 'takes damage in the seat');
  assert.deepEqual(named(env, 'hurt').map((e) => e.amount), [30]);
  step(env, 10);
  near(player.position.distanceTo(car.seat), 0, 1e-9, 'a hit does not knock the driver out of the buggy');
  player.damage(1000, 0, 0);
  assert.equal(player.alive, false);
  step(env, 600);
  assert.equal(car.speed, 0, 'no hands on the wheel: it rolls to a stop even with the stick held');
  assert.equal(vehicles.driving, car);
  assert.equal(vehicles.prompt, null);
  pressF(env);
  assert.equal(vehicles.driving, car, 'the dead do not get out');
});

test('nobody driving: vehicles sit still and the player behaves exactly as without them', () => {
  const script = (env) => {
    const rng = mulberry32(21);
    const trail = [];
    step(env, 900, DT, (i) => {
      if (i % 30 === 0) { env.input.move.x = rng.range(-1, 1); env.input.move.z = rng.range(-1, 1); env.input.sprint = rng() < 0.4; }
      if (rng() < 0.03) env.input.jumpPressed = true;
      env.input.lookDX = rng.range(-0.05, 0.05);
      trail.push(env.player.position.x, env.player.position.y, env.player.position.z, env.player.noise, env.camera.position.x);
    });
    return trail;
  };
  const withVehicles = make();
  const car0 = withVehicles.car.position.clone(), boat0 = withVehicles.boat.position.clone();
  const a = script(withVehicles);
  // The same player alone, stepped the same way.
  const ctx = makeCtx(7), world = stubWorld(), input = stubInput({ enter: false, enterPressed: false, jump: false }), camera = stubCamera();
  const player = createPlayer({ scene: ctx.scene, camera, world, input, bus: ctx.bus });
  const alone = { ctx, world, input, camera, player, vehicles: { list: [], update() {}, driving: null }, car: { speed: 0 }, boat: { speed: 0 }, events: ctx.events };
  const b = script(alone);
  assert.deepEqual(a, b, 'the player is not changed by vehicles it never enters');
  near(flatDist(withVehicles.car.position, car0), 0, 1e-9, 'the buggy has not moved');
  near(flatDist(withVehicles.boat.position, boat0), 0, 1e-9, 'nor the boat');
  assert.equal(withVehicles.events.filter((e) => e.name.startsWith('vehicle-')).length, 0, 'and no vehicle events');
  assert.equal(withVehicles.player.driving, null);
});

test('stays inside the rules with random driving at dt = 0.05 while the tide comes in', () => {
  const rng = mulberry32(1234);
  const env = make();
  const { input, world, player, vehicles, boat } = env;
  let t = 0, drove = { car: 0, boat: 0 }, boatMoved = false;
  const boat0 = boat.position.clone();
  step(env, 2600, 0.05, (i) => {
    if (i % 20 === 0) { input.move.x = rng.range(-1, 1); input.move.z = rng() < 0.75 ? 1 : rng.range(-1, 1); input.jump = rng() < 0.08; }
    input.lookDX = rng.range(-0.1, 0.1);
    if (rng() < 0.004) input.enterPressed = true;
    // Now and then walk the player over to a vehicle so there is something to enter.
    if (!vehicles.driving && player.alive && i % 300 === 150) {
      const v = vehicles.list[rng() < 0.5 ? 0 : 1];
      player.position.set(v.position.x + 1, world.heightAt(v.position.x + 1, v.position.z), v.position.z);
      input.enterPressed = true;
    }
    if (vehicles.driving) drove[vehicles.driving.kind] += 1;
    if (flatDist(boat.position, boat0) > 1) boatMoved = true;
    if (boatMoved) assert.ok(world.seaLevel - world.heightAt(boat.position.x, boat.position.z) >= BOAT.MIN_DEPTH - 1e-6, 'the boat only ever moves through deep enough water');
    const c = env.camera.position;
    assert.ok(c.y >= world.heightAt(c.x, c.z) - 1e-6 && c.y >= world.seaLevel - 1e-6, 'camera above ground and sea');
    t = Math.min(1, t + 1 / 2600);
    world.update(0.05, t);
  });
  assert.ok(drove.car > 100 && drove.boat > 100, `both were driven: ${JSON.stringify(drove)}`);
  assert.equal(env.car.stalled, true, 'the full tide took the buggy');
  // Bad dt values are ignored or clamped.
  const before = env.boat.position.clone();
  for (const bad of [NaN, -1, 0, 5]) vehicles.update(bad, player, input, 1);
  assert.ok(env.boat.position.distanceTo(before) < 1.5);
  // A stand-in player without mount/dismount (as other tests use) does not break it.
  const loose = make(flatWorld(), { withPlayer: false });
  const dummy = { position: new THREE.Vector3(loose.car.position.x + 1, 4, loose.car.position.z), hp: 100, alive: true, swimming: false };
  loose.input.enterPressed = true;
  loose.vehicles.update(DT, dummy, loose.input, 0);
  assert.equal(loose.vehicles.driving, loose.car);
  loose.vehicles.update(DT, null, null, 0);
  loose.vehicles.update(DT, undefined, undefined, 0);
});

test('each vehicle is under 12 draw calls and 15k triangles, uses standard materials, and animates', () => {
  const env = make(flatWorld());
  for (const v of env.vehicles.list) {
    let calls = 0, tris = 0, standard = 0;
    v.group.traverse((o) => {
      if (!o.isMesh) return;
      calls += 1;
      tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
      if (o.material.isMeshStandardMaterial) { standard += 1; assert.equal(o.material.flatShading, false); }
    });
    assert.ok(calls < 12, `${v.kind}: ${calls} draw calls`);
    assert.ok(tris < 15000 && tris > 300, `${v.kind}: ${tris} triangles`);
    assert.ok(standard >= 2, `${v.kind} is built with MeshStandardMaterial`);
  }
  const { car, input } = env;
  assert.equal(car.wheels.length, 4);
  park(env, car, 0, 0, 0);
  board(env, car);
  assert.equal(car.lights.visible, true, 'headlights on with a driver');
  input.move.z = 1; input.move.x = 1;
  step(env, 30);
  const front = car.wheels.filter((w) => w.userData.front), rear = car.wheels.filter((w) => !w.userData.front);
  assert.equal(front.length, 2);
  assert.ok(front.every((w) => w.rotation.y < -0.3), 'front wheels steer');
  assert.ok(rear.every((w) => w.rotation.y === 0), 'rear wheels do not');
  assert.ok(car.wheels.every((w) => Math.abs(w.rotation.x) > 1), 'all four spin');
  near(car.group.position.distanceTo(car.position), 0, 1e-9, 'the model is where the vehicle is');
  near(car.group.rotation.y, car.yaw, 1e-9, 'and faces its heading');
});

test('dispose removes everything it added to the scene', () => {
  const ctx = makeCtx();
  const world = stubWorld();
  const marker = new THREE.Object3D();
  ctx.scene.add(marker);
  const before = countObjects(ctx.scene);
  const vehicles = createVehicles({ scene: ctx.scene, world, rng: ctx.rng, bus: ctx.bus });
  assert.ok(countObjects(ctx.scene) > before + 8, 'vehicles are in the scene');
  const geometries = new Set(), materials = new Set();
  ctx.scene.traverse((o) => { if (o.isMesh) { geometries.add(o.geometry); materials.add(o.material); } });
  let freed = 0;
  for (const g of geometries) g.addEventListener('dispose', () => { freed += 1; });
  for (const m of materials) m.addEventListener('dispose', () => { freed += 1; });
  const input = stubInput({ enterPressed: false });
  for (let i = 0; i < 30; i += 1) vehicles.update(DT, null, input, 0);
  vehicles.dispose();
  assert.equal(countObjects(ctx.scene), before, 'the scene is as it was');
  assert.equal(ctx.scene.children.length, 1);
  assert.equal(freed, geometries.size + materials.size, 'every geometry and material freed');
  assert.equal(vehicles.driving, null);
  assert.equal(vehicles.prompt, null);
  vehicles.dispose();
  vehicles.update(DT, null, input, 0);

  // With a driver aboard, and with the player in the same scene.
  const env = make(flatWorld());
  board(env, env.car);
  env.vehicles.dispose();
  env.player.dispose();
  assert.equal(countObjects(env.ctx.scene), 0);
});

// ---------- the real island, when world.js loads (another owner may be mid-edit) ----------
let createWorld = null;
try { ({ createWorld } = await import('../src/world.js')); } catch (error) { process.stdout.write(`skip  real-island checks: world.js did not load (${error.message})\n`); }
if (createWorld) {
  const real = (seed) => {
    const ctx = makeCtx(seed);
    for (const name of VEHICLE_EVENTS) ctx.bus.on(name, (data) => ctx.events.push({ name, ...data }));
    const world = createWorld({ scene: ctx.scene, rng: ctx.rng, bus: ctx.bus });
    const input = stubInput({ enter: false, enterPressed: false, jump: false });
    const camera = stubCamera();
    const vehicles = createVehicles({ scene: ctx.scene, world, rng: ctx.rng, bus: ctx.bus });
    const player = createPlayer({ scene: ctx.scene, camera, world, input, bus: ctx.bus });
    const [car, boat] = vehicles.list;
    return { ctx, world, input, camera, player, vehicles, car, boat, events: ctx.events };
  };

  test('real island: same seed, same places; buggy by the dock on dry ground, boat beside the pontoon', () => {
    const a = real(7), b = real(7);
    for (let i = 0; i < 2; i += 1) {
      assert.deepEqual(a.vehicles.list[i].position.toArray(), b.vehicles.list[i].position.toArray());
      assert.equal(a.vehicles.list[i].yaw, b.vehicles.list[i].yaw);
    }
    for (const seed of [7, 11, 3]) {
      const { world, car, boat } = seed === 7 ? a : real(seed);
      const ext = world.extraction;
      assert.ok(world.heightAt(car.position.x, car.position.z) > world.seaLevel + 0.8, `seed ${seed}: dry`);
      assert.ok(flatDist(car.position, world.spawn) < 30, `seed ${seed}: near the dock: ${flatDist(car.position, world.spawn)}`);
      assert.ok(Math.abs(car.position.x - world.spawn.x) > 3, 'off the boardwalk');
      assert.ok(world.seaLevel - world.heightAt(boat.position.x, boat.position.z) >= BOAT.MIN_DEPTH + 0.3, `seed ${seed}: afloat`);
      const d = flatDist(boat.position, ext);
      assert.ok(d > ext.r + 1 && d < ext.r + 8, `seed ${seed}: a few metres from the extraction spot: ${d}`);
      // loot.js ties its own boat on the seaward side of the zone.
      const len = Math.hypot(ext.x, ext.z);
      assert.ok(Math.hypot(boat.position.x - (ext.x + (ext.x / len) * (ext.r + 1.9)), boat.position.z - (ext.z + (ext.z / len) * (ext.r + 1.9))) > 5, 'clear of the extraction boat');
    }
  });

  test('real island: walk to the buggy, drive five seconds inland for more than 30 m; take the boat out and back', () => {
    for (const seed of [7, 11]) {
      const env = real(seed);
      const { world, car, boat, player, input, vehicles } = env;
      putPlayer(env, car.position.x + 1.5, car.position.z);
      step(env, 2);
      assert.equal(vehicles.prompt.text, 'Press F: Drive the buggy');
      pressF(env);
      assert.equal(vehicles.driving, car);
      const from = car.position.clone();
      input.move.z = 1;
      step(env, 300);
      assert.ok(flatDist(car.position, from) > 30, `seed ${seed}: drove ${flatDist(car.position, from)} m`);
      assert.equal(car.stalled, false);
      input.move.z = 0;
      step(env, 200);
      pressF(env);
      assert.equal(player.driving, null);

      // From the pontoon edge nearest the boat, F takes the boat.
      const ext = world.extraction;
      const ux = (boat.position.x - ext.x), uz = (boat.position.z - ext.z), ul = Math.hypot(ux, uz);
      let reach = 0;
      for (let d = 0; d < ul; d += 0.1) { if (world.heightAt(ext.x + (ux / ul) * d, ext.z + (uz / ul) * d) > world.seaLevel) reach = d; }
      putPlayer(env, ext.x + (ux / ul) * (reach - 0.3), ext.z + (uz / ul) * (reach - 0.3));
      step(env, 2);
      assert.ok(vehicles.prompt && vehicles.prompt.text === 'Press F: Take the boat', `seed ${seed}: the boat is in reach of the pontoon edge`);
      pressF(env);
      assert.equal(vehicles.driving, boat);
      const moored = boat.position.clone();
      input.move.z = 1;
      step(env, 300);
      assert.ok(flatDist(boat.position, moored) > 20, `seed ${seed}: the boat left its mooring: ${flatDist(boat.position, moored)}`);
      assert.equal(player.swimming, false);
      input.move.z = 0;
      // Back at the mooring, getting out lands the player on the pontoon.
      park(env, boat, moored.x, moored.z, boat.yaw);
      step(env, 2);
      pressF(env);
      const p = player.position;
      assert.ok(world.heightAt(p.x, p.z) > world.seaLevel, `seed ${seed}: stepped onto the pontoon`);
      step(env, 20);
      assert.equal(player.swimming, false);
    }
  });
}

assert.ok(frames >= 2000, 'stepped at least 2,000 frames');
process.stdout.write(`\n${passed} tests passed, ${frames} frames stepped\n`);
