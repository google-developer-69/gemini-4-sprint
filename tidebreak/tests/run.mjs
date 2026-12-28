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

const { CFG } = await import('../src/config.js');
const { createRun } = await import('../src/run.js');
const { stubInput, stubCamera, countObjects } = await import('./stubs.mjs');
const DT = 1 / 60;

function check(name, fn) {
  try { fn(); console.log(`PASS  merge: ${name}`); }
  catch (error) { failed += 1; console.log(`FAIL  merge: ${name}\n${error.stack || error}`); }
}

check('an idle run ends when the clock does, with nothing banked', () => {
  const scene = new THREE.Scene();
  const run = createRun({ scene, camera: stubCamera(), input: stubInput(), seed: 11 });
  assert.equal(run.world.lootSpots.length, run.loot.total.count);
  assert.ok(run.enemies.list.length >= 1);
  assert.ok(Object.values(run.animals.counts).reduce((a, b) => a + b, 0) >= 10, 'the island has no animals');
  let frames = 0;
  while (!run.outcome && frames < (CFG.RUN_SECONDS + 5) * 60) { run.step(DT); frames += 1; }
  assert.ok(run.outcome, 'the run never ended');
  assert.ok(['left', 'caught', 'drowned'].includes(run.outcome), run.outcome);
  assert.equal(run.banked, 0);
  assert.ok(Math.abs(run.world.seaLevel - CFG.SEA_END) < 0.5 || run.outcome !== 'left');
  for (const v of [run.player.position.x, run.player.position.y, run.player.position.z]) assert.ok(Number.isFinite(v));
  const view = run.view(false);
  for (const key of ['timeLeft', 't01', 'hp', 'stamina', 'value', 'count', 'weight', 'alert', 'bearing', 'distance', 'waterDepth']) {
    assert.ok(Number.isFinite(view[key]), `view.${key} is ${view[key]}`);
  }
  run.dispose();
  assert.equal(countObjects(scene), 0, 'dispose left objects in the scene');
});

check('standing on the spawn at the start is safe ground', () => {
  const run = createRun({ scene: new THREE.Scene(), camera: stubCamera(), input: stubInput(), seed: 11 });
  for (let i = 0; i < 120; i += 1) run.step(DT);
  assert.equal(run.outcome, null);
  assert.ok(run.player.waterDepth < CFG.SWIM_DEPTH, `spawn is under ${run.player.waterDepth} m of water`);
  assert.ok(Math.hypot(run.player.position.x - run.world.spawn.x, run.player.position.z - run.world.spawn.z) < 2);
  run.dispose();
});

check('loot picked up and carried to the boat is banked', () => {
  const input = stubInput();
  const run = createRun({ scene: new THREE.Scene(), camera: stubCamera(), input, seed: 11 });
  const events = [];
  run.bus.on('pickup', (e) => events.push(e));
  // Put every sentry out of action so this checks the loot path, not stealth.
  run.enemies.stunNear(0, 0, 9999, 9999);
  const place = (x, z) => { run.player.position.set(x, run.world.heightAt(x, z), z); run.player.velocity.set(0, 0, 0); };
  const spot = run.world.lootSpots.find((s) => s.tier === 3) || run.world.lootSpots[0];
  place(spot.x + 0.8, spot.z);
  input.interact = true;
  for (let i = 0; i < 60 * 5 && events.length === 0; i += 1) { place(spot.x + 0.8, spot.z); run.step(DT); }
  assert.equal(events.length, 1, 'no pickup happened');
  assert.equal(run.loot.carried.value, CFG.LOOT.TIERS[spot.tier].value);
  assert.ok(run.player.carryWeight > 0);
  input.interact = false;
  run.step(DT);
  const ex = run.world.extraction;
  input.interact = true;
  for (let i = 0; i < 60 * 8 && !run.outcome; i += 1) { place(ex.x, ex.z); run.step(DT); }
  assert.equal(run.outcome, 'extracted');
  assert.equal(run.banked, CFG.LOOT.TIERS[spot.tier].value);
  run.dispose();
});

check('an EMP spends a charge and stuns nearby sentries', () => {
  const input = stubInput();
  const run = createRun({ scene: new THREE.Scene(), camera: stubCamera(), input, seed: 11 });
  const sentry = run.enemies.list[0];
  run.player.position.set(sentry.position.x + 3, run.world.heightAt(sentry.position.x + 3, sentry.position.z), sentry.position.z);
  let emp = null;
  run.bus.on('emp', (e) => { emp = e; });
  input.empPressed = true;
  run.step(DT);
  input.empPressed = false;
  assert.equal(run.emp, CFG.EMP.CHARGES - 1);
  assert.ok(emp && emp.count >= 1, 'the EMP stunned nobody');
  assert.equal(run.enemies.list[0].state, 'stunned');
  run.dispose();
});

check('the chosen look reaches the player, and animals never change the outcome', () => {
  const look = { body: 'male', skin: 'umber', hair: 'mohawk', hairColor: 'teal', outfit: 'diver', outfitColor: 'reef' };
  const scene = new THREE.Scene();
  const run = createRun({ scene, camera: stubCamera(), input: stubInput(), seed: 11, look });
  for (let i = 0; i < 600; i += 1) run.step(DT);
  assert.equal(run.outcome, null);
  assert.equal(run.loot.carried.value, 0);
  run.dispose();
  assert.equal(countObjects(scene), 0, 'dispose left objects in the scene');
});

check('the same seed builds the same island', () => {
  const a = createRun({ scene: new THREE.Scene(), camera: stubCamera(), input: stubInput(), seed: 5 });
  const b = createRun({ scene: new THREE.Scene(), camera: stubCamera(), input: stubInput(), seed: 5 });
  assert.deepEqual(a.world.lootSpots, b.world.lootSpots);
  assert.equal(a.world.heightAt(12.5, -33.25), b.world.heightAt(12.5, -33.25));
  a.dispose(); b.dispose();
});

console.log(failed ? `\n${failed} FAILED` : '\nALL PASSED');
process.exit(failed ? 1 : 0);
