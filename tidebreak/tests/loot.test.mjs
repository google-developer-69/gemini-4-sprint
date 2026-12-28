// Run from the tidebreak folder: node tests/loot.test.mjs
import assert from 'node:assert/strict';
import { CFG, DIFFICULTIES, difficultyById } from '../src/config.js';
import { mulberry32 } from '../src/util.js';
import { createLoot } from '../src/loot.js';
import { stubWorld, stubPlayer, stubInput, makeCtx } from './stubs.mjs';

const DT = 1 / 60;
// The stub's own crates sit above the final sea level, so tide tests add three in the lowlands.
const withLowland = () => ({ lootSpots: [...stubWorld().lootSpots, { x: 100, z: 0, tier: 1 }, { x: 0, z: -95, tier: 1 }, { x: -85, z: 30, tier: 2 }] });
const T = CFG.LOOT.TIERS;
let frames = 0;
let passed = 0;
const drawCalls = {};

function setup(worldOverrides = {}, seed = 7, difficulty = undefined) {
  const ctx = makeCtx(seed);
  for (const name of ['stash', 'ammo-pickup', 'med-pickup', 'loot-drop']) ctx.bus.on(name, (data) => ctx.events.push({ name, ...data }));
  const world = stubWorld(worldOverrides);
  const player = stubPlayer(0, 0);
  const input = stubInput();
  const loot = createLoot({ scene: ctx.scene, world, rng: ctx.rng, bus: ctx.bus, difficulty });
  const step = (n = 1, dt = DT) => { for (let i = 0; i < n; i++) { loot.update(dt, player, input, 0); input.endFrame(); frames += 1; } };
  const stepSeconds = (s) => step(Math.round(s / DT));
  const moveTo = (x, z) => { player.position.set(x, world.heightAt(x, z), z); };
  const count = (name) => ctx.events.filter((e) => e.name === name).length;
  const last = (name) => ctx.events.filter((e) => e.name === name).at(-1);
  const kind = (k) => loot.markers.filter((m) => m.kind === k).map((m) => ({ x: m.x, z: m.z }));
  /** Open the crate at a spot with a fresh press. */
  const grab = (spot) => {
    moveTo(spot.x, spot.z + 1);
    input.interact = false; step(1);
    input.interact = true; stepSeconds(T[spot.tier].open + 0.1);
    input.interact = false; step(1);
  };
  /** Walk to the boat and stash with a fresh press. */
  const stashTrip = () => {
    moveTo(world.extraction.x, world.extraction.z);
    input.interact = false; step(1);
    input.interact = true; stepSeconds(1.1);
    input.interact = false; step(1);
  };
  return { ...ctx, world, player, input, loot, step, stepSeconds, moveTo, count, last, kind, grab, stashTrip };
}
const PICKUP_EVENTS = ['ammo-pickup', 'med-pickup'];
const diffs = DIFFICULTIES.map((d) => d.id);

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
  assert.equal(s.loot.stashProgress, 0);
  assert.deepEqual(s.loot.stashed, { count: 0, value: 0 });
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

test('two-step extraction: stash hold first, then a fresh press and the full leave hold', () => {
  const s = setup();
  const ext = s.world.extraction, hold = CFG.EXTRACT.HOLD_SECONDS;
  s.grab(s.world.lootSpots[4]);
  assert.equal(s.loot.carried.value, T[2].value);
  assert.equal(s.player.carryWeight, T[2].weight);

  // just outside the zone
  s.moveTo(ext.x + ext.r + 0.3, ext.z);
  s.input.interact = true;
  s.stepSeconds(hold + 1);
  assert.equal(s.loot.extractProgress, 0);
  assert.equal(s.loot.stashProgress, 0);
  assert.equal(s.loot.extracted, false);
  assert.equal(s.count('extract-start'), 0);
  assert.equal(s.count('stash'), 0);
  assert.equal(s.loot.prompt, null);
  s.input.interact = false; s.step(1);

  // inside while carrying: the stash prompt, then a partial hold that is released
  s.moveTo(ext.x + ext.r - 0.3, ext.z);
  s.step(2);
  assert.equal(s.loot.prompt.text, `Hold E: Stash ${T[2].value} on the boat`);
  assert.equal(s.loot.prompt.progress, 0);
  s.input.interact = true;
  s.stepSeconds(0.5);
  assert.ok(Math.abs(s.loot.stashProgress - 0.5) < 0.03, `half way, got ${s.loot.stashProgress}`);
  assert.equal(s.loot.prompt.progress, s.loot.stashProgress);
  assert.equal(s.loot.extractProgress, 0, 'extractProgress covers only the leave hold');
  assert.equal(s.count('extract-start'), 0);
  s.input.interact = false; s.step(1);
  assert.equal(s.loot.stashProgress, 0, 'releasing early resets');
  assert.equal(s.count('stash'), 0);
  assert.equal(s.loot.carried.count, 1);
  // walking out mid-hold also resets
  s.input.interact = true; s.stepSeconds(0.7);
  s.moveTo(ext.x + ext.r + 2, ext.z); s.step(1);
  assert.equal(s.loot.stashProgress, 0);
  s.moveTo(ext.x, ext.z); s.step(1);
  assert.ok(s.loot.stashProgress < 0.05);
  s.input.interact = false; s.step(1);

  // the full 1 second hold
  s.input.interact = true;
  s.stepSeconds(0.9);
  assert.equal(s.count('stash'), 0, 'not yet');
  s.stepSeconds(0.2);
  assert.equal(s.count('stash'), 1);
  assert.deepEqual(s.last('stash'), { name: 'stash', value: T[2].value, count: 1 });
  assert.deepEqual(s.loot.stashed, { count: 1, value: T[2].value });
  assert.deepEqual(s.loot.carried, { count: 0, value: 0, weight: 0 });
  assert.equal(s.player.carryWeight, 0);
  assert.equal(s.loot.stashProgress, 0);

  // still holding E from the stash: it never chains into leaving
  s.stepSeconds(hold + 1);
  assert.equal(s.count('stash'), 1);
  assert.equal(s.count('extract-start'), 0);
  assert.equal(s.loot.extracted, false);
  assert.equal(s.loot.extractProgress, 0);
  assert.equal(s.loot.prompt.text, `Hold E: Leave with ${T[2].value}`);
  assert.equal(s.loot.prompt.progress, 0);
  s.input.interact = false; s.step(1);

  // leave: partial hold, cancel, walk-out cancel
  s.input.interact = true;
  s.stepSeconds(hold / 2);
  assert.equal(s.count('extract-start'), 1);
  assert.ok(Math.abs(s.loot.extractProgress - 0.5) < 0.02, `half way, got ${s.loot.extractProgress}`);
  assert.equal(s.loot.prompt.progress, s.loot.extractProgress);
  assert.equal(s.loot.stashProgress, 0);
  s.input.interact = false; s.step(1);
  assert.equal(s.count('extract-cancel'), 1);
  assert.equal(s.loot.extractProgress, 0);
  s.step(30);
  assert.equal(s.count('extract-cancel'), 1, 'cancel is emitted once');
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
  assert.equal(s.count('stash'), 1);
  assert.equal(s.loot.prompt, null);
  assertSceneFinite(s.scene, 'after extraction');
});

test('a second trip adds to the stash, and the stack in the boat grows with tier colours', () => {
  const s = setup();
  const stack = s.scene.getObjectByName('loot-stash');
  assert.ok(stack && stack.isInstancedMesh, 'the stash stack exists');
  assert.equal(stack.parent.name, 'loot-boat', 'the stack rides in the boat');
  assert.equal(stack.count, 0);
  s.grab(s.world.lootSpots[0]);
  s.grab(s.world.lootSpots[4]);
  assert.equal(s.loot.carried.count, 2);
  s.stashTrip();
  assert.deepEqual(s.loot.stashed, { count: 2, value: T[1].value + T[2].value });
  assert.deepEqual(s.last('stash'), { name: 'stash', value: T[1].value + T[2].value, count: 2 });
  assert.equal(stack.count, 2);
  s.stepSeconds(1.5);                              // the crates land
  s.grab(s.world.lootSpots[6]);
  assert.deepEqual(s.loot.carried, { count: 1, value: T[3].value, weight: T[3].weight });
  s.stashTrip();
  assert.equal(s.count('stash'), 2);
  assert.deepEqual(s.last('stash'), { name: 'stash', value: T[3].value, count: 1 });
  assert.deepEqual(s.loot.stashed, { count: 3, value: T[1].value + T[2].value + T[3].value });
  assert.equal(s.player.carryWeight, 0);
  s.stepSeconds(1.5);
  assert.equal(stack.count, 3);
  // every stacked crate has landed inside the hull, each in its own place and its tier colour
  const m = new Float32Array(16), seen = new Set(), colours = new Set();
  for (let i = 0; i < 3; i++) {
    for (let k = 0; k < 16; k++) m[k] = stack.instanceMatrix.array[i * 16 + k];
    const [x, y, z] = [m[12], m[13], m[14]];
    assert.ok(Math.abs(x) < 0.7 && Math.abs(z) < 2 && y > 0.3 && y < 1.5, `crate ${i} sits in the boat at ${x}, ${y}, ${z}`);
    seen.add(`${x.toFixed(1)},${y.toFixed(1)},${z.toFixed(1)}`);
    colours.add([0, 1, 2].map((k) => stack.instanceColor.array[i * 3 + k].toFixed(3)).join());
  }
  assert.equal(seen.size, 3);
  assert.equal(colours.size, 3, 'three tiers, three colours');
  assertSceneFinite(s.scene, 'after two stash trips');
});

test('leaving with nothing carried and nothing stashed reads sensibly and still works; a crate in reach takes priority inside the zone', () => {
  const ext = stubWorld().extraction;
  const s = setup({ lootSpots: [{ x: ext.x + 2, z: ext.z, tier: 1 }, { x: 40, z: 0, tier: 1 }] });
  s.moveTo(ext.x - 3, ext.z);                    // in the zone, 5 m from the crate
  s.step(2);
  assert.equal(s.loot.prompt.text, 'Hold E: Leave empty-handed');
  s.moveTo(ext.x + 1, ext.z);                    // in the zone and in reach of the crate
  s.step(2);
  assert.equal(s.loot.prompt.text, `Hold E: ${T[1].name} (+${T[1].value})`);
  s.input.interact = true;
  s.stepSeconds(T[1].open + 0.1);
  assert.equal(s.count('pickup'), 1);
  assert.equal(s.count('extract-start'), 0, 'the crate hold did not start an extraction');
  s.stepSeconds(CFG.EXTRACT.HOLD_SECONDS + 0.5);
  assert.equal(s.count('stash'), 0, 'still holding from the pickup: no accidental stash');
  assert.equal(s.loot.extracted, false);
  assert.equal(s.loot.prompt.text, `Hold E: Stash ${T[1].value} on the boat`);
  s.input.interact = false; s.step(1);
  s.input.interact = true; s.stepSeconds(1.1);
  assert.equal(s.count('stash'), 1);
  s.input.interact = false; s.step(1);
  assert.equal(s.loot.prompt.text, `Hold E: Leave with ${T[1].value}`);
  s.input.interact = true; s.stepSeconds(CFG.EXTRACT.HOLD_SECONDS + 0.1);
  assert.equal(s.loot.extracted, true);
  assert.deepEqual(s.last('extract-done'), { name: 'extract-done', value: T[1].value, count: 1 });

  // empty-handed all the way
  const e = setup({ lootSpots: [{ x: 40, z: 0, tier: 1 }] });
  e.moveTo(ext.x, ext.z); e.step(2);
  assert.equal(e.loot.prompt.text, 'Hold E: Leave empty-handed');
  assert.doesNotMatch(e.loot.prompt.text, /undefined|NaN/);
  e.input.interact = true; e.stepSeconds(CFG.EXTRACT.HOLD_SECONDS + 0.1);
  assert.equal(e.loot.extracted, true);
  assert.equal(e.count('stash'), 0);
  assert.deepEqual(e.last('extract-done'), { name: 'extract-done', value: 0, count: 0 });
});

test('a full run over several trips collects every crate when the sea is held low', () => {
  for (const id of diffs) {
    const s = setup(withLowland(), 21, difficultyById(id));
    const spots = s.world.lootSpots;
    let trips = 0;
    spots.forEach((spot, i) => {
      s.grab(spot);
      if (i % 3 === 2 || i === spots.length - 1) { s.stashTrip(); trips += 1; assert.equal(s.player.carryWeight, 0); }
    });
    assert.ok(trips >= 3);
    assert.equal(s.count('stash'), trips);
    assert.equal(s.count('crate-lost'), 0);
    assert.equal(s.loot.remaining, 0);
    assert.equal(s.loot.stashed.count, s.loot.total.count);
    assert.equal(s.loot.stashed.value, s.loot.total.value);
    assert.equal(s.loot.carried.count, 0);
    s.stepSeconds(2);
    assert.equal(s.scene.getObjectByName('loot-stash').count, s.loot.total.count);
    s.input.interact = true; s.stepSeconds(CFG.EXTRACT.HOLD_SECONDS + 0.1);
    assert.deepEqual(s.last('extract-done'), { name: 'extract-done', value: s.loot.total.value, count: s.loot.total.count });
    assert.equal(s.loot.markers.filter((m) => m.kind === 'crate').length, 0);
    assertSceneFinite(s.scene, `full run on ${id}`);
  }
});

// ---------------------------------------------------------------------------------------------
// Pickups

test('pickup counts match the difficulty table; no ammo boxes with infinite ammo; Normal when no difficulty is given', () => {
  for (const d of DIFFICULTIES) {
    for (const seed of [7, 8, 1234]) {
      const s = setup({}, seed, d);
      assert.equal(s.kind('ammo').length, d.infiniteAmmo ? 0 : d.ammoBoxes, `${d.id} ammo boxes, seed ${seed}`);
      assert.equal(s.kind('med').length, d.medkits, `${d.id} medkits, seed ${seed}`);
      assert.equal(s.kind('crate').length, s.world.lootSpots.length);
      assert.ok(s.loot.markers.every((m) => (m.kind === 'crate' ? m.tier >= 1 : m.tier === 0)));
    }
  }
  assert.equal(setup({}, 7, difficultyById('easy')).kind('ammo').length, 0);
  const normal = difficultyById();
  const s = setup();
  assert.equal(s.kind('ammo').length, normal.ammoBoxes);
  assert.equal(s.kind('med').length, normal.medkits);
});

test('pickups sit on dry, clear ground: off obstacles, the dock line and the zone, 6 m from crates, spread out and at different heights', () => {
  const meadow = Array.from({ length: 8 }, (_, i) => ({ x: Math.cos(i * 0.785) * 18, z: Math.sin(i * 0.785) * 18 }));
  for (const d of DIFFICULTIES) {
    for (const [seed, overrides] of [[7, {}], [31, { habitats: { meadow } }], [5, withLowland()], [77, { seaLevel: 3 }]]) {
      const s = setup(overrides, seed, d);
      const all = [...s.kind('ammo'), ...s.kind('med')];
      const sea0 = s.world.seaLevel;
      for (const p of all) {
        const h = s.world.heightAt(p.x, p.z);
        assert.ok(h > sea0 + 0.5, `${d.id}: above the starting sea (${h.toFixed(2)} vs ${sea0})`);
        assert.ok(Math.hypot(p.x, p.z) < CFG.ISLAND_RADIUS);
        assert.ok(!(Math.abs(p.x) < 4 && p.z > 50), `${d.id}: on the dock line at ${p.x}, ${p.z}`);
        assert.ok(Math.hypot(p.x - s.world.extraction.x, p.z - s.world.extraction.z) > s.world.extraction.r);
        for (const o of s.world.obstacles) assert.ok(Math.hypot(p.x - o.x, p.z - o.z) > o.r + 0.5, `${d.id}: in an obstacle`);
        for (const c of s.world.lootSpots) assert.ok(Math.hypot(p.x - c.x, p.z - c.z) >= 6, `${d.id}: within 6 m of a crate`);
      }
      for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
        assert.ok(Math.hypot(all[i].x - all[j].x, all[i].z - all[j].z) > 8, `${d.id}: two pickups bunched together`);
      }
      if (all.length >= 4) {
        const hs = all.map((p) => s.world.heightAt(p.x, p.z));
        assert.ok(Math.max(...hs) - Math.min(...hs) > 6, `${d.id}: heights vary (${Math.min(...hs).toFixed(1)}..${Math.max(...hs).toFixed(1)})`);
        const quadrants = new Set(all.map((p) => (p.x > 0 ? 1 : 0) + (p.z > 0 ? 2 : 0)));
        assert.ok(quadrants.size >= 3, `${d.id}: spread around the island (${quadrants.size} quadrants)`);
      }
    }
  }
});

test('the same seed gives the same pickups, another seed gives others, and creation takes exactly one value from the shared rng', () => {
  for (const d of [undefined, ...DIFFICULTIES]) {
    const a = setup({}, 42, d), b = setup({}, 42, d), c = setup({}, 43, d);
    assert.deepEqual(a.kind('ammo'), b.kind('ammo'));
    assert.deepEqual(a.kind('med'), b.kind('med'));
    assert.notDeepEqual(a.kind('med'), c.kind('med'));
    const reference = mulberry32(42);
    reference();                                   // the one value loot takes
    assert.equal(a.rng(), reference(), 'the shared sequence continues exactly one value on');
  }
  // and the same holds for a world with more to place around
  const ctx = makeCtx(9);
  createLoot({ scene: ctx.scene, world: stubWorld(withLowland()), rng: ctx.rng, bus: ctx.bus, difficulty: difficultyById('nightmare') });
  const reference = mulberry32(9); reference();
  assert.equal(ctx.rng(), reference());
});

test('walking onto an ammo box collects it once with 12 rounds; just outside the radius does not', () => {
  const s = setup();
  const boxes = s.kind('ammo');
  const before = s.loot.markers.length;
  const p = boxes[0];
  s.moveTo(p.x + 2.2, p.z); s.step(30);
  assert.equal(s.count('ammo-pickup'), 0);
  assert.equal(s.loot.prompt, null, 'pickups need no prompt');
  s.moveTo(p.x + 1.2, p.z); s.step(1);
  assert.equal(s.count('ammo-pickup'), 1);
  assert.deepEqual(s.last('ammo-pickup'), { name: 'ammo-pickup', rounds: 12, x: p.x, z: p.z });
  assert.equal(s.loot.markers.length, before - 1);
  assert.equal(s.kind('ammo').length, boxes.length - 1);
  assert.ok(!s.kind('ammo').some((m) => m.x === p.x && m.z === p.z));
  s.step(120);
  assert.equal(s.count('ammo-pickup'), 1, 'collected only once');
  assert.equal(s.count('med-pickup'), 0);
  assertSceneFinite(s.scene, 'after ammo pickup');
  // every box on the island can be walked onto
  for (const q of boxes.slice(1)) { s.moveTo(q.x, q.z); s.step(2); }
  assert.equal(s.count('ammo-pickup'), boxes.length);
  assert.equal(s.kind('ammo').length, 0);
});

test('a medkit is left alone at full health and taken when hurt, with 35 hp', () => {
  const s = setup();
  const kits = s.kind('med');
  const p = kits[0];
  s.moveTo(p.x, p.z);
  s.step(120);
  assert.equal(s.count('med-pickup'), 0, 'full health: it stays');
  assert.equal(s.kind('med').length, kits.length);
  s.player.hp = CFG.PLAYER.MAX_HP - 1;
  s.step(1);
  assert.equal(s.count('med-pickup'), 1);
  assert.deepEqual(s.last('med-pickup'), { name: 'med-pickup', hp: 35, x: p.x, z: p.z });
  assert.equal(s.kind('med').length, kits.length - 1);
  s.step(60);
  assert.equal(s.count('med-pickup'), 1);
  // healed again by the coordinator: the next one waits
  s.player.hp = CFG.PLAYER.MAX_HP;
  s.moveTo(kits[1].x, kits[1].z); s.step(30);
  assert.equal(s.count('med-pickup'), 1);
});

test('a dead player collects nothing', () => {
  const s = setup();
  s.player.hp = 0;
  for (const p of [...s.kind('ammo'), ...s.kind('med')]) { s.moveTo(p.x, p.z); s.step(5); }
  assert.equal(s.events.length, 0);
  assert.equal(s.kind('ammo').length + s.kind('med').length, difficultyById().ammoBoxes + difficultyById().medkits);
});

test('pickups under the tide vanish with no event', () => {
  const s = setup();
  const all = [...s.kind('ammo'), ...s.kind('med')].map((p) => ({ ...p, h: s.world.heightAt(p.x, p.z) })).sort((a, b) => a.h - b.h);
  const lowest = all[0];
  s.world.seaLevel = lowest.h + CFG.LOOT.SINK_DEPTH - 0.02;
  s.step(10);
  assert.equal(s.kind('ammo').length + s.kind('med').length, all.length, 'submerged but still there');
  s.world.seaLevel = lowest.h + CFG.LOOT.SINK_DEPTH + 0.02;
  s.step(2);
  const left = [...s.kind('ammo'), ...s.kind('med')];
  assert.ok(!left.some((m) => m.x === lowest.x && m.z === lowest.z), 'the lowest pickup is gone');
  assert.equal(left.length, all.filter((p) => s.world.seaLevel - p.h <= CFG.LOOT.SINK_DEPTH).length);
  s.world.seaLevel = 100; s.step(5);
  assert.equal(s.kind('ammo').length + s.kind('med').length, 0);
  assert.equal(PICKUP_EVENTS.reduce((n, name) => n + s.count(name), 0), 0, 'no pickup events from the tide');
  s.world.seaLevel = 0; s.moveTo(lowest.x, lowest.z); s.step(10);
  assert.equal(PICKUP_EVENTS.reduce((n, name) => n + s.count(name), 0), 0, 'and they do not come back');
  assertSceneFinite(s.scene, 'after pickups drowned');
});

// ---------------------------------------------------------------------------------------------
// Drops

test('sentry-destroyed drops with the difficulty probability, always for heavies, medkits only on Easy, 6 rounds of ammo', () => {
  const N = 4000;
  for (const d of DIFFICULTIES) {
    const s = setup({}, 3, d);
    s.player.hp = 0;                               // nobody collects during the trial
    const r = mulberry32(5);
    for (let i = 0; i < N; i++) {
      const x = r.range(30, 60), z = r.range(-60, -30);
      const before = s.count('loot-drop');
      s.bus.emit('sentry-destroyed', { x, y: s.world.heightAt(x, z) + 1.6, z, heavy: false, id: i });
      if (s.count('loot-drop') > before) {
        const drop = s.last('loot-drop');
        assert.equal(drop.x, x); assert.equal(drop.z, z);
      }
      if (i % 40 === 0) s.step(1);
    }
    const drops = s.events.filter((e) => e.name === 'loot-drop');
    const rate = drops.length / N;
    assert.ok(Math.abs(rate - d.dropChance) < 0.035, `${d.id}: drop rate ${rate.toFixed(3)} vs ${d.dropChance}`);
    const meds = drops.filter((e) => e.kind === 'med').length / drops.length;
    if (d.infiniteAmmo) assert.equal(meds, 1, 'Easy drops only medkits');
    else assert.ok(Math.abs(meds - 0.25) < 0.05, `${d.id}: medkit share ${meds.toFixed(3)}`);
    for (const e of drops) assert.equal(e.amount, e.kind === 'ammo' ? 6 : 35);
    assert.ok(drops.every((e) => e.kind === 'ammo' || e.kind === 'med'));

    const h = setup({}, 4, d);
    h.player.hp = 0;
    for (let i = 0; i < 300; i++) h.bus.emit('sentry-destroyed', { x: 40 + (i % 10), y: 20, z: -40, heavy: true, id: i });
    assert.equal(h.count('loot-drop'), 300, `${d.id}: a heavy always drops`);
    if (d.infiniteAmmo) assert.ok(h.events.every((e) => e.kind === 'med'));
    h.step(60);
    assertSceneFinite(h.scene, `drops on ${d.id}`);
    assert.equal(PICKUP_EVENTS.reduce((n, name) => n + h.count(name), 0), 0);
  }
});

test('a drop lands where the sentry fell, can be collected once landed, and expires after 45 s', () => {
  const s = setup({ lootSpots: [{ x: -60, z: 0, tier: 1 }] }, 12);
  const base = s.loot.markers.length;
  const dropAt = (x, z, wanted) => {
    for (let i = 0; i < 200; i++) {
      s.bus.emit('sentry-destroyed', { x, y: s.world.heightAt(x, z) + 1.5, z, heavy: true, id: i });
      if (s.last('loot-drop').kind === wanted) return;
      s.world.seaLevel = 100; s.step(1); s.world.seaLevel = 0;   // wash the unwanted one away quietly
    }
    assert.fail(`no ${wanted} drop in 200 tries`);
  };
  s.moveTo(0, -50);
  s.world.seaLevel = 100; s.step(1); s.world.seaLevel = 0;       // clear the placed pickups and the crate
  assert.equal(s.loot.markers.length, 0);
  assert.ok(base > 0);

  dropAt(44, -44, 'ammo');
  s.moveTo(44, -44);
  s.step(1);
  assert.equal(s.count('ammo-pickup'), 0, 'not collectable while it is still in the air');
  s.moveTo(0, -50);
  s.stepSeconds(0.6);
  assert.deepEqual(s.loot.markers.map((m) => ({ ...m })), [{ x: 44, z: -44, kind: 'ammo', tier: 0 }]);
  s.moveTo(44.5, -44.5); s.step(1);
  assert.equal(s.count('ammo-pickup'), 1);
  assert.deepEqual(s.last('ammo-pickup'), { name: 'ammo-pickup', rounds: 6, x: 44, z: -44 });
  assert.equal(s.loot.markers.length, 0);
  s.step(60);
  assert.equal(s.count('ammo-pickup'), 1);

  dropAt(-30, -40, 'med');
  s.moveTo(-30, -40); s.stepSeconds(1);
  assert.equal(s.count('med-pickup'), 0, 'full health');
  s.player.hp = 40; s.step(1);
  assert.deepEqual(s.last('med-pickup'), { name: 'med-pickup', hp: 35, x: -30, z: -40 });
  s.player.hp = CFG.PLAYER.MAX_HP;

  // expiry
  s.moveTo(0, -50);
  dropAt(20, -60, 'ammo');
  const events = s.events.length;
  s.stepSeconds(44.5);
  assert.equal(s.loot.markers.length, 1, 'still there at 44.5 s');
  assertSceneFinite(s.scene, 'blinking drop');
  s.stepSeconds(0.7);
  assert.equal(s.loot.markers.length, 0, 'gone after 45 s');
  s.moveTo(20, -60); s.step(30);
  assert.equal(s.events.length, events, 'expiry is silent and final');

  // a drop inside an obstacle is pushed out to where the player can reach it
  s.moveTo(0, -50);
  const o = s.world.obstacles[1];
  s.bus.emit('sentry-destroyed', { x: o.x + 0.2, y: 30, z: o.z, heavy: true, id: 900 });
  const d = s.last('loot-drop');
  assert.ok(Math.hypot(d.x - o.x, d.z - o.z) >= o.r + 0.55, 'pushed out of the obstacle');

  // bad payloads are ignored
  const n = s.count('loot-drop');
  s.bus.emit('sentry-destroyed', { x: NaN, y: 0, z: 0, heavy: true });
  s.bus.emit('sentry-destroyed', {});
  assert.equal(s.count('loot-drop'), n);
});

test('after dispose() further sentry-destroyed events do nothing', () => {
  const s = setup({}, 7, difficultyById('easy'));
  s.bus.emit('sentry-destroyed', { x: 40, y: 20, z: -40, heavy: true, id: 1 });
  assert.equal(s.count('loot-drop'), 1);
  s.step(10);
  s.loot.dispose();
  for (let i = 0; i < 50; i++) s.bus.emit('sentry-destroyed', { x: 40, y: 20, z: -40, heavy: true, id: i });
  assert.equal(s.count('loot-drop'), 1);
  assert.equal(s.scene.children.length, 0);
  assert.equal(s.loot.markers.length, 0);
});

test('markers list exactly the collectable things, shrink as they go, and reuse one array and its objects', () => {
  const s = setup(withLowland());
  const d = difficultyById();
  const markers = s.loot.markers;
  const first = markers[0];
  const expectCount = (n, why) => { assert.equal(s.loot.markers, markers, 'same array object'); assert.equal(markers.length, n, why); };
  let n = s.world.lootSpots.length + d.ammoBoxes + d.medkits;
  expectCount(n, 'at the start');
  for (const spot of s.world.lootSpots) assert.ok(markers.some((m) => m.kind === 'crate' && m.x === spot.x && m.z === spot.z && m.tier === spot.tier));
  s.step(5);
  expectCount(n, 'unchanged by idle frames');
  assert.equal(markers[0], first, 'marker objects are reused');

  s.grab(s.world.lootSpots[4]); n -= 1;
  expectCount(n, 'a crate was opened');
  assert.ok(!markers.some((m) => m.x === s.world.lootSpots[4].x && m.z === s.world.lootSpots[4].z));

  const box = s.kind('ammo')[0];
  s.moveTo(box.x, box.z); s.step(1); n -= 1;
  expectCount(n, 'an ammo box was collected');

  s.moveTo(0, -50);
  s.bus.emit('sentry-destroyed', { x: 44, y: 22, z: -44, heavy: true, id: 1 });
  s.step(1);
  expectCount(n, 'a drop in the air is not collectable yet');
  s.stepSeconds(0.6); n += 1;
  expectCount(n, 'the drop landed');
  s.stepSeconds(45); n -= 1;
  expectCount(n, 'the drop expired');

  // the tide takes the lowland crates and any low pickups
  const sea = 5;
  s.world.seaLevel = sea; s.step(2);
  const dryCrates = s.world.lootSpots.filter((p, i) => i !== 4 && sea - s.world.heightAt(p.x, p.z) <= CFG.LOOT.SINK_DEPTH).length;
  assert.ok(dryCrates < s.world.lootSpots.length - 1, 'the test floods at least one crate');
  assert.equal(s.kind('crate').length, dryCrates);
  assert.equal(s.count('crate-lost'), s.world.lootSpots.length - 1 - dryCrates);
  for (const m of markers) assert.ok(sea - s.world.heightAt(m.x, m.z) <= CFG.LOOT.SINK_DEPTH, 'nothing drowned is listed');
  assert.equal(s.loot.markers, markers);
  for (const m of markers) assert.deepEqual(Object.keys(m).sort(), ['kind', 'tier', 'x', 'z']);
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
    if (i % 140 === 70) s.bus.emit('sentry-destroyed', { x: r.range(-70, 70), y: 20, z: r.range(-70, 70), heavy: r() < 0.5, id: i });
    if (i % 300 === 0) s.player.hp = r() < 0.5 ? CFG.PLAYER.MAX_HP : 40;
    s.loot.update(DT, s.player, s.input, t01);
    s.input.endFrame();
    frames += 1;

    const lost = s.count('crate-lost'), taken = s.count('pickup');
    assert.equal(s.loot.remaining, s.loot.total.count - lost - taken);
    assert.equal(s.loot.carried.count + s.loot.stashed.count, taken);
    assert.ok(s.loot.stashProgress >= 0 && s.loot.stashProgress <= 1);
    assert.equal(s.loot.markers.filter((m) => m.kind === 'crate').length, s.loot.remaining);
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
  assert.equal(s.loot.carried.value + s.loot.stashed.value, s.events.filter((e) => e.name === 'pickup').reduce((sum, e) => sum + e.value, 0));
  assert.equal(s.loot.stashed.value, s.events.filter((e) => e.name === 'stash').reduce((sum, e) => sum + e.value, 0));
  assert.ok(s.count('loot-drop') > 0, 'the soak dropped something');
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
  s.step(Math.ceil(1 / 0.05) + 1, 0.05);
  assert.deepEqual(s.loot.stashed, { count: 1, value: T[3].value });
  for (let i = 0; i < 30; i++) { s.step(1, 0.05); assertSceneFinite(s.scene, `stash flight at dt 0.05, frame ${i}`); }
  assert.equal(s.loot.extracted, false);
  s.input.interact = false; s.step(1, 0.05);
  s.bus.emit('sentry-destroyed', { x: 30, y: 25, z: -30, heavy: true, id: 1 });
  s.input.interact = true;
  s.step(Math.ceil(CFG.EXTRACT.HOLD_SECONDS / 0.05) + 1, 0.05);
  assert.equal(s.loot.extracted, true);
  assert.deepEqual(s.last('extract-done'), { name: 'extract-done', value: T[3].value, count: 1 });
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

test('draw calls stay inside the budget on every difficulty and nothing casts light', () => {
  for (const d of DIFFICULTIES) {
    const s = setup(withLowland(), 7, d);
    s.grab(s.world.lootSpots[0]); s.stashTrip();
    s.bus.emit('sentry-destroyed', { x: 40, y: 20, z: -40, heavy: true, id: 1 });
    s.step(30);
    let meshes = 0, lights = 0;
    s.scene.traverse((o) => { if (o.isMesh && o.visible) meshes += 1; if (o.isLight) lights += 1; });
    assert.ok(meshes <= 22, `${meshes} meshes on ${d.id}`);
    assert.equal(lights, 0);
    drawCalls[d.id] = meshes;
  }
});

test('dispose() leaves the scene empty, twice over', () => {
  const s = setup();
  s.moveTo(s.world.lootSpots[0].x, s.world.lootSpots[0].z + 1);
  s.input.interact = true; s.step(60);
  s.stashTrip();
  s.bus.emit('sentry-destroyed', { x: 40, y: 20, z: -40, heavy: true, id: 1 });
  s.step(30);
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

assert.ok(frames >= 3000, `stepped ${frames} frames`);
process.stdout.write(`\nloot: ${passed} tests passed, ${frames} frames stepped, draw calls ${JSON.stringify(drawCalls)}\n`);
