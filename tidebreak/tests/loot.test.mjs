// Run from the tidebreak folder: node tests/loot.test.mjs
import assert from 'node:assert/strict';
import { CFG } from '../src/config.js';
import { mulberry32 } from '../src/util.js';
import { createLoot } from '../src/loot.js';
import { stubWorld, stubPlayer, stubInput, makeCtx } from './stubs.mjs';

const DT = 1 / 60;
// The stub's own crates sit above the final sea level, so tide tests add three in the lowlands.
const withLowland = () => ({ lootSpots: [...stubWorld().lootSpots, { x: 100, z: 0, tier: 1 }, { x: 0, z: -95, tier: 1 }, { x: -85, z: 30, tier: 2 }] });
const T = CFG.LOOT.TIERS;
let frames = 0;
let passed = 0;

function setup(worldOverrides = {}, seed = 7) {
  const ctx = makeCtx(seed);
  const world = stubWorld(worldOverrides);
  const player = stubPlayer(0, 0);
  const input = stubInput();
  const loot = createLoot({ scene: ctx.scene, world, rng: ctx.rng, bus: ctx.bus });
  const step = (n = 1, dt = DT) => { for (let i = 0; i < n; i++) { loot.update(dt, player, input, 0); input.endFrame(); frames += 1; } };
  const stepSeconds = (s) => step(Math.round(s / DT));
  const moveTo = (x, z) => { player.position.set(x, world.heightAt(x, z), z); };
  const count = (name) => ctx.events.filter((e) => e.name === name).length;
  const last = (name) => ctx.events.filter((e) => e.name === name).at(-1);
  return { ...ctx, world, player, input, loot, step, stepSeconds, moveTo, count, last };
}

function test(name, fn) {
  fn();
  passed += 1;
  process.stdout.write(`ok  ${name}\n`);
}

function assertSceneFinite(scene, label) {
  scene.traverse((o) => {
    for (const v of [o.position.x, o.position.y, o.position.z, o.scale.x, o.scale.y, o.scale.z, o.quaternion.w]) {
      assert.ok(Number.isFinite(v), `${label}: transform of ${o.name || o.type} is not finite`);
    }
    if (o.isInstancedMesh) {
      const a = o.instanceMatrix.array;
      for (let i = 0; i < o.count * 16; i++) assert.ok(Number.isFinite(a[i]), `${label}: instance matrix not finite`);
      if (o.instanceColor) for (const v of o.instanceColor.array) assert.ok(Number.isFinite(v) && v >= 0, `${label}: instance colour bad`);
    }
  });
}

test('total matches the stub spots and tier values; nothing carried at the start', () => {
  const s = setup();
  const spots = s.world.lootSpots;
  assert.equal(s.loot.total.count, spots.length);
  assert.equal(s.loot.total.value, spots.reduce((sum, p) => sum + T[p.tier].value, 0));
  assert.equal(s.loot.total.value, 4 * 100 + 2 * 300 + 900);
  assert.equal(s.loot.remaining, spots.length);
  assert.deepEqual(s.loot.carried, { count: 0, value: 0, weight: 0 });
  assert.equal(s.loot.extracted, false);
  assert.equal(s.loot.extractProgress, 0);
});

test('no prompt when far from everything, and holding E there does nothing', () => {
  const s = setup();
  s.moveTo(0, 0);
  s.step(10);
  assert.equal(s.loot.prompt, null);
  s.input.interact = true;
  s.step(120);
  assert.equal(s.loot.prompt, null);
  assert.equal(s.events.length, 0);
  assert.equal(s.loot.carried.count, 0);
  assert.equal(s.player.carryWeight, 0);
});

test('prompt shows the right name and value in reach, per tier, and vanishes just out of reach', () => {
  const s = setup();
  for (const spot of [s.world.lootSpots[0], s.world.lootSpots[4], s.world.lootSpots[6]]) {
    s.moveTo(spot.x + CFG.LOOT.REACH - 0.1, spot.z);
    s.step(2);
    assert.ok(s.loot.prompt, 'prompt expected in reach');
    assert.equal(s.loot.prompt.text, `Hold E: ${T[spot.tier].name} (+${T[spot.tier].value})`);
    assert.equal(s.loot.prompt.progress, 0);
    s.moveTo(spot.x + CFG.LOOT.REACH + 0.1, spot.z);
    s.step(2);
    assert.equal(s.loot.prompt, null);
  }
  assert.equal(s.loot.prompt, null);
});

test('a hold just short of the open time does not pick up; releasing resets; walking away resets', () => {
  const s = setup();
  const spot = s.world.lootSpots[6];            // the relic, 2.4 s
  s.moveTo(spot.x + 1, spot.z);
  s.input.interact = true;
  s.stepSeconds(T[3].open - 0.1);
  assert.equal(s.count('open-start'), 1);
  assert.equal(s.count('pickup'), 0);
  assert.ok(s.loot.prompt.progress > 0.9 && s.loot.prompt.progress < 1, `progress ${s.loot.prompt.progress}`);
  s.input.interact = false;
  s.step(1);
  assert.equal(s.loot.prompt.progress, 0);
  assert.equal(s.loot.carried.count, 0);
  assert.equal(s.loot.remaining, s.loot.total.count);

  // hold again, walk away mid-hold, come back still holding: progress starts over
  s.input.interact = true;
  s.stepSeconds(1.5);
  assert.equal(s.count('open-start'), 2);
  assert.ok(s.loot.prompt.progress > 0.5);
  s.moveTo(spot.x + 10, spot.z);
  s.step(1);
  assert.equal(s.loot.prompt, null);
  s.moveTo(spot.x + 1, spot.z);
  s.step(1);
  assert.ok(s.loot.prompt.progress < 0.05, 'progress restarted after walking away');
  assert.equal(s.count('open-start'), 3);
  assert.equal(s.count('pickup'), 0);
});

test('a full hold picks up: one open-start, one pickup, carried, remaining and carryWeight update', () => {
  for (const index of [0, 4, 6]) {
    const s = setup();
    const spot = s.world.lootSpots[index], def = T[spot.tier];
    s.moveTo(spot.x - 0.8, spot.z + 0.5);
    s.step(3);
    s.input.interact = true;
    let progressBefore = -1;
    const n = Math.round(def.open / DT);
    for (let i = 0; i < n - 1; i++) {
      s.step(1);
      assert.ok(s.loot.prompt.progress > progressBefore, 'progress rises while holding');
      progressBefore = s.loot.prompt.progress;
    }
    assert.equal(s.count('pickup'), 0, 'not yet');
    s.step(2);
    assert.equal(s.count('open-start'), 1);
    assert.equal(s.count('pickup'), 1);
    assert.deepEqual(s.last('open-start'), { name: 'open-start', tier: spot.tier });
    assert.deepEqual(s.last('pickup'), { name: 'pickup', tier: spot.tier, value: def.value, x: spot.x, z: spot.z });
    assert.deepEqual(s.loot.carried, { count: 1, value: def.value, weight: def.weight });
    assert.equal(s.loot.remaining, s.loot.total.count - 1);
    assert.equal(s.player.carryWeight, def.weight);
    // keep holding through the whole pickup effect: no second pickup, no prompt for the taken crate
    s.step(180);
    assert.equal(s.count('pickup'), 1);
    assert.equal(s.count('open-start'), 1);
    assert.equal(s.loot.prompt, null);
    assert.equal(s.loot.total.count, s.world.lootSpots.length, 'total is fixed for the run');
    assertSceneFinite(s.scene, 'after pickup');
  }
});

test('the nearest of two crates in reach is the one opened', () => {
  const s = setup({ lootSpots: [{ x: 10, z: 0, tier: 1 }, { x: 11.5, z: 0, tier: 2 }] });
  s.moveTo(11.2, 0);                             // 1.2 from the supply crate, 0.3 from the tech case
  s.step(2);
  assert.equal(s.loot.prompt.text, `Hold E: ${T[2].name} (+${T[2].value})`);
  s.input.interact = true;
  s.stepSeconds(T[2].open + 0.1);
  assert.equal(s.count('pickup'), 1);
  assert.equal(s.last('pickup').tier, 2);
  assert.equal(s.last('pickup').x, 11.5);
  assert.equal(s.loot.carried.value, T[2].value);
  // the other crate is still there and needs a fresh press
  s.step(120);
  assert.equal(s.count('pickup'), 1, 'holding through does not chain into the next crate');
  assert.equal(s.loot.prompt.text, `Hold E: ${T[1].name} (+${T[1].value})`);
  s.input.interact = false; s.step(1);
  s.input.interact = true; s.stepSeconds(T[1].open + 0.1);
  assert.equal(s.count('pickup'), 2);
  assert.equal(s.last('pickup').tier, 1);
  assert.equal(s.loot.remaining, 0);
});

test('carryWeight never exceeds 1, even after taking everything', () => {
  const spots = Array.from({ length: 6 }, (_, i) => ({ x: i * 8, z: 20, tier: 3 }));
  const s = setup({ lootSpots: spots });
  assert.ok(spots.length * T[3].weight > 1, 'the test needs more weight than the cap');
  for (const spot of spots) {
    s.moveTo(spot.x, spot.z + 1);
    s.input.interact = false; s.step(1);
    s.input.interact = true;
    for (let i = 0; i < Math.round(T[3].open / DT) + 2; i++) {
      s.step(1);
      assert.ok(s.player.carryWeight <= 1 && s.loot.carried.weight <= 1);
    }
  }
  assert.equal(s.loot.carried.count, spots.length);
  assert.equal(s.loot.carried.value, spots.length * T[3].value);
  assert.equal(s.loot.carried.weight, 1);
  assert.equal(s.player.carryWeight, 1);
  assert.equal(s.loot.remaining, 0);
});

test('a crate is lost exactly once when the sea passes its base plus SINK_DEPTH, and cannot be opened after', () => {
  const s = setup();
  const spot = s.world.lootSpots[3];             // (-70, -10): the lowest crate in the stub
  const base = s.world.heightAt(spot.x, spot.z);
  const before = s.loot.remaining;
  s.world.seaLevel = base + CFG.LOOT.SINK_DEPTH - 0.02;
  s.step(30);
  assert.equal(s.count('crate-lost'), 0, 'submerged but not yet lost');
  assert.equal(s.loot.remaining, before);
  s.moveTo(spot.x + 1, spot.z);
  s.step(1);
  assert.ok(s.loot.prompt, 'a submerged crate can still be opened');
  s.moveTo(0, 0);

  s.world.seaLevel = base + CFG.LOOT.SINK_DEPTH + 0.02;
  s.step(1);
  assert.equal(s.count('crate-lost'), 1);
  assert.deepEqual(s.last('crate-lost'), { name: 'crate-lost', tier: spot.tier, x: spot.x, z: spot.z });
  assert.equal(s.loot.remaining, before - 1);
  s.step(300);                                   // through and past the sink animation
  assert.equal(s.count('crate-lost'), 1, 'lost only once');

  s.moveTo(spot.x + 0.5, spot.z);
  s.input.interact = true;
  s.step(120);
  assert.equal(s.loot.prompt, null);
  assert.equal(s.count('open-start'), 0);
  assert.equal(s.count('pickup'), 0);
  assert.equal(s.loot.carried.count, 0);
  assert.equal(s.loot.remaining, before - 1);

  // the sea falling back does not bring it back; a flood takes the rest
  s.world.seaLevel = 0; s.step(5);
  assert.equal(s.loot.remaining, before - 1);
  s.world.seaLevel = 100; s.step(200);
  assert.equal(s.loot.remaining, 0);
  assert.equal(s.count('crate-lost'), before);
  assert.equal(s.loot.total.count, before, 'total is unchanged by losses');
  assertSceneFinite(s.scene, 'after flood');
});

test('a crate that sinks mid-hold is lost, not picked up', () => {
  const s = setup();
  const spot = s.world.lootSpots[3];
  const base = s.world.heightAt(spot.x, spot.z);
  s.moveTo(spot.x + 1, spot.z);
  s.input.interact = true;
  s.step(10);
  s.world.seaLevel = base + CFG.LOOT.SINK_DEPTH + 0.5;
  s.step(120);
  assert.equal(s.count('pickup'), 0);
  assert.equal(s.count('crate-lost'), 1);
  assert.equal(s.loot.prompt, null);
});

test('extraction: nothing outside the zone; fills over HOLD_SECONDS; cancel resets; done once and for good', () => {
  const s = setup();
  const ext = s.world.extraction, hold = CFG.EXTRACT.HOLD_SECONDS;
  // carry something first
  const spot = s.world.lootSpots[4];
  s.moveTo(spot.x, spot.z + 1);
  s.input.interact = true; s.stepSeconds(T[2].open + 0.1);
  s.input.interact = false; s.step(1);
  assert.equal(s.loot.carried.value, T[2].value);

  // just outside the zone
  s.moveTo(ext.x + ext.r + 0.3, ext.z);
  s.input.interact = true;
  s.stepSeconds(hold + 1);
  assert.equal(s.loot.extractProgress, 0);
  assert.equal(s.loot.extracted, false);
  assert.equal(s.count('extract-start'), 0);
  assert.equal(s.loot.prompt, null);
  s.input.interact = false; s.step(1);

  // inside: prompt, then a partial hold
  s.moveTo(ext.x + ext.r - 0.3, ext.z);
  s.step(2);
  assert.equal(s.loot.prompt.text, `Hold E: Extract with ${T[2].value}`);
  assert.equal(s.loot.prompt.progress, 0);
  s.input.interact = true;
  s.stepSeconds(hold / 2);
  assert.equal(s.count('extract-start'), 1);
  assert.ok(Math.abs(s.loot.extractProgress - 0.5) < 0.02, `half way, got ${s.loot.extractProgress}`);
  assert.equal(s.loot.prompt.progress, s.loot.extractProgress);
  assert.equal(s.loot.extracted, false);

  // release early
  s.input.interact = false; s.step(1);
  assert.equal(s.count('extract-cancel'), 1);
  assert.equal(s.loot.extractProgress, 0);
  s.step(30);
  assert.equal(s.count('extract-cancel'), 1, 'cancel is emitted once');

  // walking out of the zone mid-hold also cancels
  s.input.interact = true; s.stepSeconds(1);
  assert.equal(s.count('extract-start'), 2);
  s.moveTo(ext.x + ext.r + 2, ext.z); s.step(1);
  assert.equal(s.count('extract-cancel'), 2);
  assert.equal(s.loot.extractProgress, 0);
  s.input.interact = false; s.step(1);

  // the full hold
  s.moveTo(ext.x, ext.z);
  s.input.interact = true;
  s.stepSeconds(hold - 0.1);
  assert.equal(s.loot.extracted, false);
  assert.equal(s.count('extract-done'), 0);
  s.stepSeconds(0.2);
  assert.equal(s.loot.extracted, true);
  assert.equal(s.loot.extractProgress, 1);
  assert.equal(s.count('extract-start'), 3);
  assert.equal(s.count('extract-done'), 1);
  assert.deepEqual(s.last('extract-done'), { name: 'extract-done', value: T[2].value, count: 1 });

  // stays extracted whatever happens next
  s.step(200);
  s.input.interact = false; s.step(10);
  s.moveTo(50, 50); s.step(10);
  s.moveTo(ext.x, ext.z); s.input.interact = true; s.stepSeconds(hold + 1);
  assert.equal(s.loot.extracted, true);
  assert.equal(s.count('extract-done'), 1);
  assert.equal(s.count('extract-cancel'), 2);
  assert.equal(s.loot.prompt, null);
  assertSceneFinite(s.scene, 'after extraction');
});

test('extraction prompt makes sense with nothing carried; a crate in reach takes priority inside the zone', () => {
  const ext = stubWorld().extraction;
  const s = setup({ lootSpots: [{ x: ext.x + 2, z: ext.z, tier: 1 }, { x: 40, z: 0, tier: 1 }] });
  s.moveTo(ext.x - 3, ext.z);                    // in the zone, 5 m from the crate
  s.step(2);
  assert.match(s.loot.prompt.text, /^Hold E: /);
  assert.doesNotMatch(s.loot.prompt.text, /Extract with|undefined|NaN/);
  s.moveTo(ext.x + 1, ext.z);                    // in the zone and in reach of the crate
  s.step(2);
  assert.equal(s.loot.prompt.text, `Hold E: ${T[1].name} (+${T[1].value})`);
  s.input.interact = true;
  s.stepSeconds(T[1].open + 0.1);
  assert.equal(s.count('pickup'), 1);
  assert.equal(s.count('extract-start'), 0, 'the crate hold did not start an extraction');
  s.stepSeconds(CFG.EXTRACT.HOLD_SECONDS + 0.5);
  assert.equal(s.loot.extracted, false, 'still holding from the pickup: no accidental extraction');
  assert.equal(s.loot.prompt.text, `Hold E: Extract with ${T[1].value}`);
  s.input.interact = false; s.step(1);
  s.input.interact = true; s.stepSeconds(CFG.EXTRACT.HOLD_SECONDS + 0.1);
  assert.equal(s.loot.extracted, true);
  assert.deepEqual(s.last('extract-done'), { name: 'extract-done', value: T[1].value, count: 1 });
});

test('the boat and the ring follow world.seaLevel', () => {
  const s = setup();
  const boat = s.scene.getObjectByName('loot-boat');
  const ring = s.scene.getObjectByName('loot-ring');
  const beacon = s.scene.getObjectByName('loot-beacon');
  assert.ok(boat && ring && beacon, 'boat, ring and beacon exist in the scene');
  const ext = s.world.extraction;
  const deck = s.world.heightAt(ext.x, ext.z);
  const boatDist = Math.hypot(boat.position.x - ext.x, boat.position.z - ext.z);
  assert.ok(boatDist > ext.r && boatDist < ext.r + 5, `boat moored beside the zone, ${boatDist.toFixed(2)} m from its centre`);
  assert.ok(Math.hypot(boat.position.x, boat.position.z) > Math.hypot(ext.x, ext.z), 'boat is on the seaward side');
  assert.equal(ring.position.x, ext.x);
  assert.equal(ring.position.z, ext.z);
  for (const sea of [0, 2, 4.5, 7, 11, 6]) {
    s.world.seaLevel = sea;
    for (let i = 0; i < 90; i++) {
      s.step(1);
      assert.ok(Math.abs(boat.position.y - sea) < 0.3, `boat rides the sea at ${sea}: y ${boat.position.y}`);
      const surface = Math.max(deck, sea);
      assert.ok(ring.position.y >= surface && ring.position.y - surface < 0.2, `ring sits on the deck at sea ${sea}`);
      assert.ok(Math.abs(beacon.position.y - surface) < 0.2);
    }
  }
  assert.ok(beacon.scale.y > 60, 'the beacon column is tall');
});

test('2,400-frame soak with varied input and a rising tide keeps every invariant', () => {
  const s = setup(withLowland(), 11);
  const r = mulberry32(99);
  const spots = s.world.lootSpots, ext = s.world.extraction;
  const N = 2400;
  let lastProgress = 0;
  for (let i = 0; i < N; i++) {
    const t01 = i / N;
    s.world.update(DT, t01);
    if (i % 90 === 0) {
      const pick = r();
      if (pick < 0.6) { const sp = r.pick(spots); s.moveTo(sp.x + r.range(-2, 2), sp.z + r.range(-2, 2)); }
      else if (pick < 0.8) s.moveTo(r.range(-80, 80), r.range(-80, 80));
      else s.moveTo(ext.x + r.range(-6, 6), ext.z + r.range(-6, 6));
    }
    if (i % 25 === 0) s.input.interact = r() < 0.7 && i < N - 400;
    s.loot.update(DT, s.player, s.input, t01);
    s.input.endFrame();
    frames += 1;

    const lost = s.count('crate-lost'), taken = s.count('pickup');
    assert.equal(s.loot.remaining, s.loot.total.count - lost - taken);
    assert.equal(s.loot.carried.count, taken);
    assert.ok(s.loot.carried.weight >= 0 && s.loot.carried.weight <= 1);
    assert.equal(s.player.carryWeight, s.loot.carried.weight);
    assert.ok(s.loot.extractProgress >= 0 && s.loot.extractProgress <= 1);
    if (s.loot.prompt) {
      assert.equal(typeof s.loot.prompt.text, 'string');
      assert.ok(s.loot.prompt.progress >= 0 && s.loot.prompt.progress <= 1);
    }
    if (s.loot.extracted) assert.equal(s.loot.extractProgress, 1);
    lastProgress = s.loot.extractProgress;
    if (i % 200 === 0) assertSceneFinite(s.scene, `soak frame ${i}`);
  }
  assert.ok(Number.isFinite(lastProgress));
  assert.ok(s.count('pickup') > 0, 'the soak picked something up');
  assert.ok(s.count('crate-lost') > 0, 'the tide took something');
  assert.equal(s.loot.carried.value, s.events.filter((e) => e.name === 'pickup').reduce((sum, e) => sum + e.value, 0));
  assert.ok(s.count('extract-done') <= 1);
  assertSceneFinite(s.scene, 'soak end');
});

test('values stay finite and correct with dt = 0.05, and with odd dt values', () => {
  const s = setup(withLowland());
  const spot = s.world.lootSpots[6];
  s.moveTo(spot.x + 1, spot.z);
  s.input.interact = true;
  s.step(Math.ceil(T[3].open / 0.05) + 1, 0.05);
  assert.equal(s.count('pickup'), 1);
  assert.equal(s.loot.carried.value, T[3].value);
  s.input.interact = false;
  for (let i = 0; i < 400; i++) {
    s.world.update(0.05, i / 400);
    s.step(1, 0.05);
    if (i % 40 === 0) assertSceneFinite(s.scene, `dt 0.05 frame ${i}`);
  }
  assert.ok(s.count('crate-lost') > 0);
  for (const dt of [0, -1, NaN, 5]) { s.step(3, dt); assertSceneFinite(s.scene, `dt ${dt}`); }
  const ext = s.world.extraction;
  s.moveTo(ext.x, ext.z);
  s.input.interact = true;
  s.step(Math.ceil(CFG.EXTRACT.HOLD_SECONDS / 0.05) + 1, 0.05);
  assert.equal(s.loot.extracted, true);
  assert.ok(Number.isFinite(s.loot.carried.value) && Number.isFinite(s.loot.carried.weight) && Number.isFinite(s.player.carryWeight));
  s.step(60, 0.05);
  assertSceneFinite(s.scene, 'dt 0.05 end');
});

test('a dead player gets no prompt and cannot open or extract', () => {
  const s = setup();
  const spot = s.world.lootSpots[0];
  s.moveTo(spot.x, spot.z + 1);
  s.player.hp = 0;
  s.input.interact = true;
  s.step(120);
  assert.equal(s.loot.prompt, null);
  assert.equal(s.events.length, 0);
});

test('draw calls stay small and nothing casts light', () => {
  const s = setup();
  let meshes = 0, lights = 0;
  s.scene.traverse((o) => { if (o.isMesh) meshes += 1; if (o.isLight) lights += 1; });
  assert.ok(meshes <= 16, `${meshes} meshes`);
  assert.equal(lights, 0);
});

test('dispose() leaves the scene empty, twice over', () => {
  const s = setup();
  s.moveTo(s.world.lootSpots[0].x, s.world.lootSpots[0].z + 1);
  s.input.interact = true; s.step(60);
  assert.ok(s.scene.children.length > 0);
  s.loot.dispose();
  assert.equal(s.scene.children.length, 0);
  s.loot.dispose();
  assert.equal(s.scene.children.length, 0);
  // a fresh run builds cleanly on the same scene
  const again = createLoot({ scene: s.scene, world: s.world, rng: s.rng, bus: s.bus });
  assert.equal(again.remaining, s.world.lootSpots.length);
  again.dispose();
  assert.equal(s.scene.children.length, 0);
});

assert.ok(frames >= 2000, `stepped ${frames} frames`);
process.stdout.write(`\nloot: ${passed} tests passed, ${frames} frames stepped\n`);
