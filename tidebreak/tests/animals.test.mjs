// Wildlife tests. Run from the tidebreak folder: node tests/animals.test.mjs
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { CFG } from '../src/config.js';
import { mulberry32 } from '../src/util.js';
import { createAnimals } from '../src/animals.js';
import { stubWorld, stubPlayer, makeCtx, countObjects } from './stubs.mjs';

const DT = 1 / 60;
const WATER_LIMIT = 0.3;
const GROUND = ['deer', 'rabbit', 'crab'];
const far = () => stubPlayer(0, 9999);

/** A stub world with a scatter of trees and rocks, so obstacle avoidance is really exercised. */
function forest(n = 160, seed = 3) {
  const r = mulberry32(seed), out = [];
  while (out.length < n) {
    const a = r() * Math.PI * 2, d = 12 + r() * 100, x = Math.cos(a) * d, z = Math.sin(a) * d;
    if (Math.abs(x) < 8 && z > 40) continue;
    out.push({ x, z, r: 0.3 + r() * 1.6 });
  }
  return out;
}

function build(seed = 7, overrides = {}) {
  const ctx = makeCtx(seed);
  const world = stubWorld(overrides);
  const startles = [];
  ctx.bus.on('animal-startle', (e) => startles.push({ ...e }));
  const animals = createAnimals({ scene: ctx.scene, world, rng: ctx.rng, bus: ctx.bus });
  return { ...ctx, world, animals, startles };
}

/** The rules that must hold on every frame. */
function checkFrame(world, animals, label) {
  const sea = world.seaLevel;
  for (const a of animals.list) {
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z), `${label}: ${a.kind} position is finite`);
    if (!a.alive) continue;
    const ground = world.heightAt(a.x, a.z);
    if (a.kind === 'gull') {
      assert.ok(a.y >= Math.max(ground, sea) - 1e-6, `${label}: gull above terrain and sea (y ${a.y.toFixed(2)}, floor ${Math.max(ground, sea).toFixed(2)}, ${a.state})`);
      if (a.flock) assert.ok(a.y >= Math.max(ground, sea) + 3, `${label}: flock gull keeps its height`);
      continue;
    }
    assert.ok(sea - ground <= WATER_LIMIT, `${label}: ${a.kind} in water ${(sea - ground).toFixed(2)} m deep`);
    assert.ok(!(Math.abs(a.x) < 4 && a.z > 50), `${label}: ${a.kind} on the dock line`);
    for (const o of world.obstacles) assert.ok(Math.hypot(a.x - o.x, a.z - o.z) >= o.r, `${label}: ${a.kind} inside an obstacle`);
  }
}
const of = (animals, kind) => animals.list.filter((a) => a.kind === kind);
const results = [];
function test(name, fn) { fn(); results.push(name); }

test('the expected cast exists', () => {
  const { animals } = build();
  assert.deepEqual({ ...animals.counts }, { gull: 13, crab: 10, deer: 5, rabbit: 6, fish: 4, firefly: 60 });
  for (const kind of [...GROUND, 'gull']) assert.equal(of(animals, kind).length, animals.counts[kind]);
  assert.equal(of(animals, 'gull').filter((g) => g.flock).length, 10);
  assert.equal(of(animals, 'gull').filter((g) => g.state === 'perched').length, 3);
});

test('same seed, same starting positions', () => {
  const snap = (seed) => build(seed).animals.list.map((a) => [a.kind, a.x, a.y, a.z]);
  assert.deepEqual(snap(11), snap(11));
  assert.notDeepEqual(snap(11), snap(12));
});

test('undisturbed animals stay calm and near home', () => {
  const { world, animals, startles } = build(7, { obstacles: forest() });
  const player = far();
  const home = animals.list.map((a) => ({ x: a.x, z: a.z }));
  const deerStates = new Set(), rabbitStates = new Set(), crabStates = new Set();
  let moved = 0;
  for (let f = 0; f < 3600; f++) {
    animals.update(DT, player, 0);
    checkFrame(world, animals, `calm frame ${f}`);
    for (const d of of(animals, 'deer')) deerStates.add(d.state);
    for (const r of of(animals, 'rabbit')) rabbitStates.add(r.state);
    for (const c of of(animals, 'crab')) crabStates.add(c.state);
  }
  assert.equal(startles.length, 0, 'nothing is startled with the player far out at sea');
  animals.list.forEach((a, i) => {
    if (!GROUND.includes(a.kind)) return;
    const d = Math.hypot(a.x - home[i].x, a.z - home[i].z);
    assert.ok(d < 15, `${a.kind} wandered ${d.toFixed(1)} m from home`);
    if (d > 0.2) moved += 1;
  });
  assert.ok(moved >= 12, `animals move about on their own (${moved} did)`);
  assert.ok(deerStates.has('graze') && deerStates.has('look') && deerStates.has('walk'), 'deer graze, look up and stroll');
  assert.ok(rabbitStates.has('idle') && rabbitStates.has('hop'), 'rabbits sit and hop');
  assert.ok(crabStates.has('idle') && crabStates.has('scuttle'), 'crabs pause and scuttle');
  assert.deepEqual({ ...animals.counts }, { gull: 13, crab: 10, deer: 5, rabbit: 6, fish: 4, firefly: 60 });
});

/** Walks a player straight at the herd; returns how close they got before the herd bolted. */
function approachHerd(speed, noise, crouching) {
  const t = build(7, { obstacles: forest() });
  const { animals, startles } = t;
  for (let f = 0; f < 120; f++) animals.update(DT, far(), 0);
  const herd = animals.herd, c = Math.hypot(herd.cx, herd.cz);
  const ux = herd.cx / c, uz = herd.cz / c;
  const player = stubPlayer(herd.cx + ux * 60, herd.cz + uz * 60, { noise, crouching });
  const start = of(animals, 'deer').map((d) => ({ x: d.x, z: d.z }));
  let fledAt = null, frames = 0;
  while (fledAt === null && frames < 3000) {
    player.position.x -= ux * speed * DT; player.position.z -= uz * speed * DT;
    animals.update(DT, player, 0);
    checkFrame(t.world, animals, 'approach');
    frames += 1;
    if (startles.some((s) => s.kind === 'deer')) fledAt = Math.min(...of(animals, 'deer').map((d) => Math.hypot(d.x - player.position.x, d.z - player.position.z)));
  }
  return { ...t, player, fledAt, start };
}

test('deer watch, then flee together from a walking player, with one startle', () => {
  const t = approachHerd(CFG.PLAYER.WALK, 0.5, false);
  const { animals, world, player, startles, start } = t;
  assert.ok(t.fledAt !== null, 'the herd fled');
  assert.ok(t.fledAt > 9 && t.fledAt < 14.5, `flight distance about 13 m, was ${t.fledAt.toFixed(1)}`);
  let sawRun = 0;
  for (let f = 0; f < 300; f++) {
    animals.update(DT, player, 0);
    checkFrame(world, animals, 'flee');
    sawRun = Math.max(sawRun, of(animals, 'deer').filter((d) => d.state === 'run').length);
  }
  const deer = of(animals, 'deer');
  assert.equal(sawRun, 5, 'every deer ran');
  deer.forEach((d, i) => assert.ok(Math.hypot(d.x - start[i].x, d.z - start[i].z) > 8, 'each deer left its spot'));
  for (const d of deer) assert.ok(Math.hypot(d.x - player.position.x, d.z - player.position.z) > 20, 'deer end well clear of the player');
  let spread = 0;
  for (const a of deer) for (const b of deer) spread = Math.max(spread, Math.hypot(a.x - b.x, a.z - b.z));
  assert.ok(spread < 16, `the herd stays together (spread ${spread.toFixed(1)} m)`);
  assert.equal(startles.filter((s) => s.kind === 'deer').length, 1, 'one deer startle for the fright, not one per frame');
  // The player leaves; the herd calms down and drifts back to where it was grazing.
  const away = far();
  for (let f = 0; f < 4200; f++) { animals.update(DT, away, 0); checkFrame(world, animals, 'return'); }
  assert.equal(animals.herd.state, 'calm');
  deer.forEach((d, i) => assert.ok(Math.hypot(d.x - start[i].x, d.z - start[i].z) < 12, 'deer came back to their meadow'));
  assert.equal(startles.filter((s) => s.kind === 'deer').length, 1);
});

test('a crouching, silent player gets closer than a sprinting one', () => {
  const sneak = approachHerd(CFG.PLAYER.CROUCH, 0, true).fledAt;
  const walk = approachHerd(CFG.PLAYER.WALK, 0.5, false).fledAt;
  const sprint = approachHerd(CFG.PLAYER.SPRINT, 1, false).fledAt;
  assert.ok(sneak !== null && walk !== null && sprint !== null);
  assert.ok(sneak < 8, `sneaking gets within 8 m (${sneak.toFixed(1)})`);
  assert.ok(sprint > 16, `sprinting spooks them beyond 16 m (${sprint.toFixed(1)})`);
  assert.ok(sneak < walk && walk < sprint, `sneak ${sneak.toFixed(1)} < walk ${walk.toFixed(1)} < sprint ${sprint.toFixed(1)}`);
});

test('rabbits freeze, then bolt in zigzags', () => {
  const { world, animals, startles } = build(7, { obstacles: forest() });
  const rabbit = of(animals, 'rabbit')[0];
  const sx = rabbit.x, sz = rabbit.z;
  const player = stubPlayer(sx + 30, sz, { noise: 0.5 });
  const states = new Set(), headings = [];
  for (let f = 0; f < 900; f++) {
    if (player.position.x - rabbit.x > 1 && f < 500) player.position.x -= 4 * DT;
    const bx = rabbit.x, bz = rabbit.z;
    animals.update(DT, player, 0);
    checkFrame(world, animals, 'rabbit');
    states.add(rabbit.state);
    if (rabbit.state === 'bolt' && Math.hypot(rabbit.x - bx, rabbit.z - bz) > 1e-4) headings.push(Math.atan2(rabbit.z - bz, rabbit.x - bx));
  }
  assert.ok(states.has('freeze') && states.has('bolt'), 'it froze and then bolted');
  assert.ok(Math.hypot(rabbit.x - player.position.x, rabbit.z - player.position.z) > 12, 'it got away');
  const spreadH = Math.max(...headings) - Math.min(...headings);
  assert.ok(spreadH > 0.8, `the escape zigzags (heading range ${spreadH.toFixed(2)} rad)`);
  assert.ok(startles.filter((s) => s.kind === 'rabbit').length >= 1);
  assert.ok(startles.length < 12, 'startles are events, not a stream');
});

test('perched gulls take off when approached and settle again later', () => {
  const { world, animals, startles } = build();
  const gull = of(animals, 'gull').find((g) => g.state === 'perched');
  const px = gull.x, py = gull.y, pz = gull.z;
  const player = stubPlayer(px + 40, pz, { noise: 0.5 });
  let top = py, tookOffAt = null;
  for (let f = 0; f < 900; f++) {
    if (player.position.x > px + 3) player.position.x -= CFG.PLAYER.WALK * DT;
    animals.update(DT, player, 0);
    checkFrame(world, animals, 'gull approach');
    if (tookOffAt === null && gull.state !== 'perched') tookOffAt = Math.hypot(player.position.x - px, player.position.z - pz);
    top = Math.max(top, gull.y);
  }
  assert.ok(tookOffAt !== null && tookOffAt > 7 && tookOffAt < 11, `took off at about 9 m (${tookOffAt})`);
  assert.ok(top > py + 6, `it climbed (${(top - py).toFixed(1)} m)`);
  assert.equal(startles.filter((s) => s.kind === 'gull').length, 1, 'one gull startle');
  assert.notEqual(gull.state, 'perched', 'it stays up while the player stands there');
  const away = far();
  let jump = 0;
  for (let f = 0; f < 3000 && gull.state !== 'perched'; f++) {
    const bx = gull.x, by = gull.y, bz = gull.z;
    animals.update(DT, away, 0);
    checkFrame(world, animals, 'gull settle');
    jump = Math.max(jump, Math.hypot(gull.x - bx, gull.y - by, gull.z - bz));
  }
  assert.equal(gull.state, 'perched', 'it settled again');
  assert.ok(jump < 0.6, `it flew down rather than teleporting (largest frame step ${jump.toFixed(2)} m)`);
  assert.ok(Math.abs(gull.y - world.heightAt(gull.x, gull.z)) < 1e-6, 'it is standing on its perch');
});

test('crabs dart away from the player', () => {
  const { world, animals, startles } = build();
  const crab = of(animals, 'crab')[0];
  const player = stubPlayer(crab.x + 0.5, crab.z + 0.5, { noise: 0 });
  for (let f = 0; f < 360; f++) { animals.update(DT, player, 0); checkFrame(world, animals, 'crab flee'); }
  for (const c of of(animals, 'crab')) {
    const d = Math.hypot(c.x - player.position.x, c.z - player.position.z);
    assert.ok(d > 5, `crab keeps ${d.toFixed(1)} m from the player`);
  }
  assert.ok(startles.some((s) => s.kind === 'crab'));
});

test('the rising tide pushes animals uphill and never drowns them', () => {
  const { world, animals, startles } = build(7, { obstacles: forest() });
  const player = far();
  const crabs = of(animals, 'crab'), rabbits = of(animals, 'rabbit');
  const startH = crabs.map((c) => world.heightAt(c.x, c.z));
  let maxDepth = -Infinity, maxStep = 0, fishSeen = 0;
  const frames = 4200;
  for (let f = 0; f < frames; f++) {
    const t01 = f / (frames - 1);
    world.update(DT, t01);
    const before = animals.list.map((a) => (a.kind === 'gull' ? null : [a.x, a.z]));
    animals.update(DT, player, t01);
    checkFrame(world, animals, `tide frame ${f}`);
    animals.list.forEach((a, i) => { if (before[i] && a.alive) maxStep = Math.max(maxStep, Math.hypot(a.x - before[i][0], a.z - before[i][1])); });
    for (const c of crabs) maxDepth = Math.max(maxDepth, world.seaLevel - world.heightAt(c.x, c.z));
    for (const fi of animals.fish) {
      if (!fi.active) continue;
      fishSeen += 1;
      assert.ok(fi.y >= world.seaLevel - 0.1 && fi.y < world.seaLevel + 1.4, 'a jumping fish arcs just above the surface');
      assert.ok(world.seaLevel - world.heightAt(fi.x0, fi.z0) >= 1, 'fish jump in open water');
    }
  }
  assert.equal(world.seaLevel, CFG.SEA_END);
  assert.ok(maxDepth <= WATER_LIMIT, `crabs were never deeper than ${WATER_LIMIT} m (max ${maxDepth.toFixed(2)})`);
  assert.equal(animals.counts.crab, 10, 'every crab kept ahead of the tide');
  assert.equal(animals.counts.rabbit, 6, 'every rabbit reached higher ground');
  assert.equal(animals.counts.deer, 5);
  crabs.forEach((c, i) => {
    const h = world.heightAt(c.x, c.z);
    assert.ok(h > startH[i] + 6, 'crab moved up the beach');
    assert.ok(h - world.seaLevel < 3, `crab stays near the waterline (${(h - world.seaLevel).toFixed(2)} m above it)`);
  });
  for (const r of rabbits) assert.ok(world.heightAt(r.x, r.z) > CFG.SEA_END + 0.3, 'terrace rabbits moved up');
  assert.ok(maxStep < 0.3, `no ground animal teleported (largest frame step ${maxStep.toFixed(2)} m)`);
  assert.ok(fishSeen > 0, 'fish jumped');
  assert.equal(startles.length, 0, 'the tide is not a fright');
});

test('animals cut off by the sea fade out instead of standing under water', () => {
  // A low islet that goes completely under.
  const t = build(5, { heightAt: (x, z) => 3.2 - Math.hypot(x, z) * 0.12, obstacles: [] });
  const { world, animals } = t;
  assert.ok(animals.counts.deer > 0 && animals.counts.crab > 0 && animals.counts.rabbit > 0);
  const frames = 3600;
  for (let f = 0; f < frames; f++) {
    const t01 = f / (frames - 1);
    world.update(DT, t01);
    animals.update(DT, far(), t01);
    checkFrame(world, animals, `islet frame ${f}`);
  }
  assert.equal(animals.counts.deer + animals.counts.crab + animals.counts.rabbit, 0, 'no ground animal is left on a drowned islet');
  for (const g of of(animals, 'gull')) assert.notEqual(g.state, 'perched', 'gulls left their flooded perches');
  assert.equal(animals.counts.gull, 13);
});

test('fireflies come out as the light goes', () => {
  const { scene, animals } = build();
  let points = null;
  scene.traverse((o) => { if (o.isPoints) points = o; });
  assert.ok(points, 'fireflies are one Points object');
  animals.update(DT, far(), 0.2);
  assert.equal(points.visible, false);
  assert.equal(animals.glow, 0);
  animals.update(DT, far(), 0.45);
  assert.equal(points.visible, false, 'still dark at 0.45');
  animals.update(DT, far(), 0.6);
  assert.ok(points.visible && animals.glow > 0.1 && animals.glow < 1, 'fading in');
  animals.update(DT, far(), 0.9);
  assert.ok(points.visible && animals.glow === 1);
  const colours = points.geometry.attributes.color.array;
  assert.ok(colours.some((v) => v > 0.2), 'some fireflies are lit');
  assert.equal(points.material.blending, 2, 'additive');
});

test('large time steps and a rampaging player stay finite and legal', () => {
  const { world, animals, startles } = build(21, { obstacles: forest(220, 9) });
  const player = stubPlayer(0, 90, { noise: 1 });
  const frames = 3200;
  for (let f = 0; f < frames; f++) {
    const t01 = f / (frames - 1), a = f * 0.011, r = 18 + 85 * (0.5 + 0.5 * Math.sin(f * 0.0031));
    player.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
    player.noise = f % 600 < 300 ? 1 : 0.15; player.crouching = player.noise < 0.5;
    world.update(0.05, t01);
    animals.update(0.05, player, t01);
    checkFrame(world, animals, `dt 0.05 frame ${f}`);
  }
  assert.ok(startles.length > 3, 'the chase frightened things');
  assert.ok(startles.length < frames / 20, `startles stay occasional (${startles.length})`);
  for (const s of startles) assert.ok(['deer', 'rabbit', 'crab', 'gull'].includes(s.kind) && Number.isFinite(s.x) && Number.isFinite(s.z));
  animals.update(0, player, 1); animals.update(1, player, 1); animals.update(NaN, player, undefined);
  animals.update(DT, null, 0.5); animals.update(DT, {}, 0.5);
  checkFrame(world, animals, 'odd inputs');
});

test('habitats from the world are used when present', () => {
  const h = (x, z) => 30 - Math.hypot(x, z) * 0.27;
  const ringOf = (n, r, off = 0) => Array.from({ length: n }, (_, i) => { const a = off + (i / n) * Math.PI * 2; return { x: Math.cos(a) * r, z: Math.sin(a) * r }; });
  const habitats = {
    shore: ringOf(8, 104, 0.3),
    meadow: ringOf(8, 40, 0.2),
    perches: ringOf(6, 70, 0.9).map((p) => ({ ...p, y: h(p.x, p.z) + 2.5 }))
  };
  const { animals } = build(7, { habitats });
  const nearest = (a, pts) => Math.min(...pts.map((p) => Math.hypot(a.x - p.x, a.z - p.z)));
  for (const c of of(animals, 'crab')) assert.ok(nearest(c, habitats.shore) <= 4.01, 'crab starts at a shore point');
  assert.ok(habitats.meadow.some((p) => p.x === animals.herd.cx && p.z === animals.herd.cz), 'the herd grazes on a meadow point');
  for (const d of of(animals, 'deer')) assert.ok(nearest(d, habitats.meadow) < 6, 'deer start around it');
  assert.ok(of(animals, 'rabbit').filter((r) => nearest(r, habitats.meadow) <= 5.01).length >= 4, 'rabbits use the meadow');
  const perched = of(animals, 'gull').filter((g) => g.state === 'perched');
  assert.equal(perched.length, 3);
  for (const g of perched) assert.ok(habitats.perches.some((p) => p.x === g.x && p.z === g.z && p.y === g.y), 'gull sits on a supplied perch');
  assert.deepEqual({ ...animals.counts }, { gull: 13, crab: 10, deer: 5, rabbit: 6, fish: 4, firefly: 60 });
  // Broken habitat data falls back to sampling instead of throwing.
  const odd = build(7, { habitats: { shore: [], meadow: [{ x: NaN, z: 0 }], perches: null } });
  assert.equal(odd.animals.counts.deer, 5);
});

test('draw calls and triangles are inside the budget', () => {
  const { scene } = build();
  let calls = 0, tris = 0;
  scene.traverse((o) => {
    if (o.isLight) assert.fail('animals add no lights');
    if (!(o.isMesh || o.isPoints || o.isLine)) return;
    calls += 1;
    if (o.isMesh) {
      const g = o.geometry, n = (g.index ? g.index.count : g.attributes.position.count) / 3;
      tris += n * (o.isInstancedMesh ? o.count : 1);
    }
  });
  assert.ok(calls <= 14, `draw calls ${calls} <= 14`);
  assert.ok(tris <= 40000, `triangles ${tris} <= 40000`);
  results.push(`  (${calls} draw calls, ${tris} triangles)`);
});

test('update is cheap', () => {
  const { world, animals } = build(7, { obstacles: forest(400, 4) });
  const player = stubPlayer(0, 60, { noise: 0.5 });
  for (let f = 0; f < 300; f++) animals.update(DT, player, 0);
  const frames = 3000, t0 = performance.now();
  for (let f = 0; f < frames; f++) {
    const t01 = f / (frames - 1), a = f * 0.004;
    player.position.set(Math.cos(a) * 60, 0, Math.sin(a) * 60);
    world.update(DT, t01);
    animals.update(DT, player, t01);
  }
  const ms = (performance.now() - t0) / frames;
  assert.ok(ms < 0.5, `update costs ${ms.toFixed(4)} ms a frame, budget 0.5`);
  results.push(`  (${ms.toFixed(4)} ms per frame)`);
});

test('dispose leaves the scene empty', () => {
  const { scene, animals } = build();
  assert.ok(countObjects(scene) > 0);
  animals.update(DT, far(), 0.8);
  animals.dispose();
  assert.equal(countObjects(scene), 0);
  animals.update(DT, far(), 0.9);
  animals.dispose();
  assert.equal(countObjects(scene), 0);
});

for (const r of results) console.log(r.startsWith('  ') ? r : `ok  ${r}`);
console.log(`animals: ${results.filter((r) => !r.startsWith('  ')).length} tests passed`);
