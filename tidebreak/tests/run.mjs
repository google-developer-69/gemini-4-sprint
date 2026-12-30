// Merge test: run every module's own test, then step the real modules together in Node.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

const here = dirname(fileURLToPath(import.meta.url));
let failed = 0;
for (const file of readdirSync(here).filter((f) => f.endsWith('.test.mjs')).sort()) {
  const result = spawnSync(process.execPath, [join(here, file)], { encoding: 'utf8' });
  const ok = result.status === 0;
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${file}`);
  if (!ok) console.log((result.stdout + result.stderr).trim().split('\n').slice(-25).join('\n'));
}

const { CFG, DIFFICULTIES, difficultyById, RESPAWN, WEAPON } = await import('../src/config.js');
const { createRun } = await import('../src/run.js');
const { stubInput, stubCamera, countObjects } = await import('./stubs.mjs');
const DT = 1 / 60;
const SEED = 11;

function check(name, fn) {
  try { fn(); console.log(`PASS  merge: ${name}`); }
  catch (error) { failed += 1; console.log(`FAIL  merge: ${name}\n${error.stack || error}`); }
}
const make = (id, input = stubInput(), scene = new THREE.Scene()) =>
  createRun({ scene, camera: stubCamera(), input, seed: SEED, difficulty: difficultyById(id) });
const place = (run, x, z) => { run.player.position.set(x, run.world.heightAt(x, z), z); run.player.velocity.set(0, 0, 0); };

check('an idle run ends when the clock does, with nothing banked', () => {
  const scene = new THREE.Scene();
  const run = make('normal', stubInput(), scene);
  assert.equal(run.world.lootSpots.length, run.loot.total.count);
  assert.ok(run.enemies.list.length >= 1);
  assert.ok(Object.values(run.animals.counts).reduce((a, b) => a + b, 0) >= 10, 'the island has no animals');
  let frames = 0;
  while (!run.outcome && frames < (run.difficulty.runSeconds + 5) * 60) { run.step(DT); frames += 1; }
  assert.ok(['left', 'caught', 'drowned'].includes(run.outcome), String(run.outcome));
  assert.equal(run.banked, 0);
  assert.equal(run.score, 0);
  const view = run.view(false);
  for (const key of ['timeLeft', 't01', 'hp', 'stamina', 'value', 'count', 'weight', 'alert', 'bearing', 'distance', 'waterDepth', 'mag', 'spread', 'sentries', 'kills', 'stashed']) {
    assert.ok(Number.isFinite(view[key]), `view.${key} is ${view[key]}`);
  }
  run.dispose();
  assert.equal(countObjects(scene), 0, 'dispose left objects in the scene');
});

check('each difficulty sets the clock, the sentries and the ammo', () => {
  for (const level of DIFFICULTIES) {
    const run = make(level.id);
    assert.equal(run.timeLeft, level.runSeconds, level.id);
    assert.equal(run.enemies.aliveCount, level.sentries, `${level.id} sentries`);
    assert.equal(run.enemies.list.filter((s) => s.heavy).length, level.heavies, `${level.id} heavies`);
    assert.equal(run.weapon.reserve, level.infiniteAmmo ? Infinity : level.startReserve, `${level.id} reserve`);
    assert.equal(run.weapon.mag, WEAPON.MAG);
    const view = run.view(false);
    assert.equal(view.difficultyLabel, level.label);
    assert.equal(view.markers.length > 0, level.markers, `${level.id} markers`);
    run.dispose();
  }
});

check('the easy tide is slower than the nightmare tide', () => {
  const easy = make('easy'), hard = make('nightmare');
  for (let i = 0; i < 60 * 60; i += 1) { easy.step(DT); hard.step(DT); if (easy.outcome || hard.outcome) break; }
  assert.ok(easy.world.seaLevel < hard.world.seaLevel - 0.5, `${easy.world.seaLevel} vs ${hard.world.seaLevel}`);
  easy.dispose(); hard.dispose();
});

check('standing on the spawn at the start is safe ground', () => {
  const run = make('normal');
  for (let i = 0; i < 120; i += 1) run.step(DT);
  assert.equal(run.outcome, null);
  assert.ok(run.player.waterDepth < CFG.SWIM_DEPTH, `spawn is under ${run.player.waterDepth} m of water`);
  run.dispose();
});

check('loot is stashed at the boat over two trips, then leaving banks it', () => {
  const input = stubInput();
  const run = make('easy', input);
  const stashes = [];
  run.bus.on('stash', (e) => stashes.push(e));
  const hold = (x, z, frames, done) => {
    input.interact = true;
    for (let i = 0; i < frames && !done(); i += 1) { run.enemies.stunNear(0, 0, 9999, 5); place(run, x, z); run.step(DT); }
    input.interact = false;
    place(run, x, z); run.step(DT);
  };
  const ex = run.world.extraction;
  const spots = run.world.lootSpots.filter((s) => s.tier >= 2).slice(0, 2);
  let expected = 0;
  spots.forEach((spot, trip) => {
    const before = run.loot.carried.count;
    hold(spot.x + 0.8, spot.z, 60 * 5, () => run.loot.carried.count > before);
    assert.equal(run.loot.carried.count, before + 1, `trip ${trip}: no pickup`);
    expected += CFG.LOOT.TIERS[spot.tier].value;
    hold(ex.x, ex.z, 60 * 3, () => stashes.length > trip);
    assert.equal(stashes.length, trip + 1, `trip ${trip}: nothing stashed`);
    assert.equal(run.loot.carried.value, 0);
    assert.equal(run.player.carryWeight, 0);
    assert.equal(run.outcome, null, 'stashing must not end the run');
  });
  assert.equal(run.loot.stashed.value, expected);
  hold(ex.x, ex.z, 60 * 8, () => Boolean(run.outcome));
  assert.equal(run.outcome, 'extracted');
  assert.equal(run.banked, expected);
  assert.equal(run.score, Math.round(expected * run.difficulty.scoreMult));
  run.dispose();
});

check('missing the boat keeps only the difficulty share of the stash', () => {
  for (const id of ['easy', 'nightmare']) {
    const input = stubInput();
    const run = make(id, input);
    const ex = run.world.extraction;
    const spot = run.world.lootSpots.find((s) => s.tier === 3);
    input.interact = true;
    for (let i = 0; i < 60 * 5 && run.loot.carried.count === 0; i += 1) { run.enemies.stunNear(0, 0, 9999, 5); place(run, spot.x + 0.8, spot.z); run.step(DT); }
    input.interact = false; run.step(DT);
    input.interact = true;
    for (let i = 0; i < 60 * 3 && run.loot.stashed.value === 0; i += 1) { run.enemies.stunNear(0, 0, 9999, 5); place(run, ex.x, ex.z); run.step(DT); }
    input.interact = false;
    assert.equal(run.loot.stashed.value, 900, id);
    run.elapsed = run.difficulty.runSeconds - 0.5;
    for (let i = 0; i < 120 && !run.outcome; i += 1) { place(run, ex.x, ex.z - 30); run.step(DT); }
    assert.equal(run.outcome, 'left', id);
    assert.equal(run.banked, Math.floor(900 * run.difficulty.missedBoatKeeps), id);
    run.dispose();
  }
});

check('destroying a sentry counts as a kill and scores; pickups reach the gun and the player', () => {
  const run = make('normal');
  const destroyed = [];
  run.bus.on('sentry-destroyed', (e) => destroyed.push(e));
  const target = run.enemies.targets()[0];
  let guard = 0;
  while (destroyed.length === 0 && guard < 50) { run.enemies.hit(target.id, WEAPON.DAMAGE, { weak: false, fromX: 0, fromZ: 0 }); guard += 1; }
  assert.equal(destroyed.length, 1);
  assert.equal(run.enemies.kills, 1);
  assert.equal(run.enemies.aliveCount, run.difficulty.sentries - 1);
  assert.equal(run.score, Math.round(50 * run.difficulty.scoreMult));
  const reserve = run.weapon.reserve;
  run.bus.emit('ammo-pickup', { rounds: 12, x: 0, z: 0 });
  assert.equal(run.weapon.reserve, reserve + 12);
  run.player.damage(40, 0, 0);
  const hp = run.player.hp;
  run.bus.emit('med-pickup', { hp: 35, x: 0, z: 0 });
  assert.equal(run.player.hp, hp + 35);
  run.dispose();
});

check('an EMP spends a charge and stuns nearby sentries', () => {
  const input = stubInput();
  const run = make('normal', input);
  const sentry = run.enemies.list[0];
  place(run, sentry.position.x + 3, sentry.position.z);
  let emp = null;
  run.bus.on('emp', (e) => { emp = e; });
  input.empPressed = true;
  run.step(DT);
  input.empPressed = false;
  assert.equal(run.emp, CFG.EMP.CHARGES - 1);
  assert.ok(emp && emp.count >= 1, 'the EMP stunned nobody');
  run.dispose();
});

// The person playing asked for this by name: on the hardest levels sentries keep being replaced,
// and a replacement must never appear in front of the player.
check('nightmare keeps the island populated, and no sentry ever appears in view of the player', () => {
  const run = make('nightmare');
  const level = run.difficulty;
  const arrivals = [];
  const eye = () => ({ x: run.player.position.x, y: run.player.position.y + 1.6, z: run.player.position.z });
  run.bus.on('sentry-respawn', (e) => {
    const p = eye();
    const dx = e.x - p.x, dz = e.z - p.z;
    const distance = Math.hypot(dx, dz);
    const yaw = run.player.camYaw;
    const off = Math.abs(Math.atan2(Math.sin(Math.atan2(-dx, -dz) - yaw), Math.cos(Math.atan2(-dx, -dz) - yaw)));
    const y = run.world.heightAt(e.x, e.z) + 1.6;
    const visible = off <= RESPAWN.VIEW_HALF_ANGLE && run.world.lineOfSight(p.x, p.y, p.z, e.x, y, e.z);
    arrivals.push({ distance, off, visible, depth: run.world.seaLevel - run.world.heightAt(e.x, e.z) });
  });
  // Stand on the upper plateau, keep killing whatever is alive, and step time forward.
  const home = run.world.habitats.meadow[0];
  let kills = 0;
  for (let second = 0; second < 110 && !run.outcome; second += 1) {
    place(run, home.x, home.z);
    run.player.hp = CFG.PLAYER.MAX_HP;
    if (second % 4 === 0) {
      for (const t of run.enemies.targets().slice(0, 3)) {
        for (let n = 0; n < 40; n += 1) { if (run.enemies.hit(t.id, 500, { weak: false, fromX: home.x, fromZ: home.z }).killed) { kills += 1; break; } }
      }
    }
    for (let i = 0; i < 60; i += 1) { place(run, home.x, home.z); run.player.hp = CFG.PLAYER.MAX_HP; run.step(DT); }
  }
  assert.ok(kills >= 12, `only ${kills} kills were made`);
  assert.ok(arrivals.length >= 6, `only ${arrivals.length} sentries arrived`);
  for (const a of arrivals) {
    assert.ok(a.distance >= RESPAWN.MIN_DISTANCE - 0.01, `arrived ${a.distance.toFixed(1)} m from the player`);
    assert.equal(a.visible, false, `arrived in view (${a.off.toFixed(2)} rad off the look direction, ${a.distance.toFixed(1)} m)`);
    assert.ok(a.depth <= 0.25, `arrived in ${a.depth.toFixed(2)} m of water`);
  }
  console.log(`      ${kills} kills, ${arrivals.length} arrivals, nearest ${Math.min(...arrivals.map((a) => a.distance)).toFixed(1)} m, none in view`);
  run.dispose();
});

check('easy and normal never replace destroyed sentries', () => {
  for (const id of ['easy', 'normal']) {
    const run = make(id);
    let arrivals = 0;
    run.bus.on('sentry-respawn', () => { arrivals += 1; });
    for (const t of [...run.enemies.targets()]) run.enemies.hit(t.id, 99999, { weak: false, fromX: 0, fromZ: 0 });
    assert.equal(run.enemies.aliveCount, 0, id);
    const far = run.world.spawn;
    for (let i = 0; i < 60 * 40; i += 1) { place(run, far.x, far.z); run.step(DT); }
    assert.equal(arrivals, 0, id);
    run.dispose();
  }
});

check('the chosen look reaches the player, and animals never change the outcome', () => {
  const look = { body: 'male', skin: 'umber', hair: 'mohawk', hairColor: 'teal', outfit: 'diver', outfitColor: 'reef' };
  const scene = new THREE.Scene();
  const run = createRun({ scene, camera: stubCamera(), input: stubInput(), seed: SEED, look });
  for (let i = 0; i < 600; i += 1) run.step(DT);
  assert.equal(run.outcome, null);
  assert.equal(run.loot.carried.value, 0);
  run.dispose();
  assert.equal(countObjects(scene), 0, 'dispose left objects in the scene');
});

check('the same seed builds the same island', () => {
  const a = make('hard'), b = make('hard');
  assert.deepEqual(a.world.lootSpots, b.world.lootSpots);
  assert.equal(a.world.heightAt(12.5, -33.25), b.world.heightAt(12.5, -33.25));
  a.dispose(); b.dispose();
});

// Version 4: the buggy and the boat, driven through the whole run loop.
const pressF = (run, input) => { input.enterPressed = true; run.step(DT); input.enterPressed = false; };
const beside = (run, v) => place(run, v.position.x + 1.2, v.position.z + 1.2);

check('the buggy can be entered, driven more than 30 m in 5 seconds, and left', () => {
  const input = stubInput();
  const run = make('easy', input);
  const car = run.vehicles.list.find((v) => v.kind === 'car');
  assert.ok(car, 'no buggy on the island');
  beside(run, car);
  run.step(DT);
  assert.match(String(run.view(false).prompt && run.view(false).prompt.text), /Press F: Drive the buggy/);
  pressF(run, input);
  assert.equal(run.player.driving, car, 'F did not put the player in the buggy');
  assert.equal(run.view(false).driving, 'car');
  const x0 = car.position.x, z0 = car.position.z, mag = run.weapon.mag;
  input.move.z = 1; input.fire = true; input.firePressed = true; input.interact = true;
  for (let i = 0; i < 5 * 60 && !run.outcome; i += 1) run.step(DT);
  input.move.z = 0; input.fire = false; input.firePressed = false; input.interact = false;
  const moved = Math.hypot(car.position.x - x0, car.position.z - z0);
  assert.ok(moved > 30, `the buggy only moved ${moved.toFixed(1)} m`);
  assert.equal(run.weapon.mag, mag, 'the pistol fired from the driving seat');
  assert.equal(run.loot.carried.count, 0, 'loot was picked up from the driving seat');
  assert.ok(Math.hypot(run.player.position.x - car.position.x, run.player.position.z - car.position.z) < 3, 'the driver left the buggy behind');
  for (let i = 0; i < 120; i += 1) { input.jump = true; run.step(DT); }
  input.jump = false;
  pressF(run, input);
  assert.equal(run.player.driving, null, 'F did not let the player out');
  run.dispose();
});

check('a buggy driven into deep water stalls, and the driver can still get out', () => {
  const input = stubInput();
  const run = make('easy', input);
  const car = run.vehicles.list.find((v) => v.kind === 'car');
  beside(run, car);
  run.step(DT);
  pressF(run, input);
  assert.equal(run.player.driving, car);
  let stalled = false;
  run.bus.on('vehicle-stall', (e) => { if (e.kind === 'car') stalled = true; });
  // Out to sea from the dock side of the island.
  car.yaw = Math.atan2(-(0 - car.position.x), -(400 - car.position.z));
  input.move.z = 1;
  for (let i = 0; i < 20 * 60 && !stalled && !run.outcome; i += 1) run.step(DT);
  input.move.z = 0;
  assert.ok(stalled && car.stalled, 'the buggy never stalled in the sea');
  pressF(run, input);
  assert.equal(run.player.driving, null, 'the driver was trapped in the stalled buggy');
  run.dispose();
});

check('the boat stays put on land and moves on water', () => {
  const input = stubInput();
  const run = make('easy', input);
  const boat = run.vehicles.list.find((v) => v.kind === 'boat');
  assert.ok(boat, 'no boat on the island');
  beside(run, boat);
  run.step(DT);
  pressF(run, input);
  assert.equal(run.player.driving, boat, 'F did not put the player in the boat');
  const x0 = boat.position.x, z0 = boat.position.z;
  input.move.z = 1;
  for (let i = 0; i < 4 * 60 && !run.outcome; i += 1) run.step(DT);
  const sailed = Math.hypot(boat.position.x - x0, boat.position.z - z0);
  assert.ok(sailed > 10, `the boat only moved ${sailed.toFixed(1)} m on open water`);
  // Lift it onto the middle of the island: it must not move there.
  boat.position.set(0, run.world.heightAt(0, 0), 0); boat.speed = 0;
  for (let i = 0; i < 2 * 60 && !run.outcome; i += 1) run.step(DT);
  input.move.z = 0;
  assert.ok(Math.hypot(boat.position.x, boat.position.z) < 0.5, 'the boat drove across dry land');
  run.dispose();
});

check('with nobody driving, vehicles change nothing for sentries or loot', () => {
  const a = make('normal'), b = make('normal');
  for (let i = 0; i < 20 * 60; i += 1) { a.step(DT); b.step(DT); }
  assert.equal(a.player.driving, null);
  assert.deepEqual(a.enemies.list.map((s) => [s.position.x, s.position.z, s.state]), b.enemies.list.map((s) => [s.position.x, s.position.z, s.state]));
  assert.equal(a.loot.remaining, a.loot.total.count);
  a.dispose(); b.dispose();
});

console.log(failed ? `\n${failed} FAILED` : '\nALL PASSED');
process.exit(failed ? 1 : 0);
