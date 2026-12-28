// World module test: run with `node tests/world.test.mjs` from the tidebreak folder.
import assert from 'node:assert/strict';
import { CFG } from '../src/config.js';
import { makeCtx, countObjects } from './stubs.mjs';
import { createWorld } from '../src/world.js';

assert.equal(typeof window, 'undefined', 'this test must run headless');
const P = CFG.PLAYER;
let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok  ${name}`); };
const build = (seed) => { const ctx = makeCtx(seed); return { ctx, world: createWorld(ctx) }; };
const inObstacle = (world, x, z, pad = 0) => world.obstacles.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + pad);

/** Highest standable ground (not inside a ruin), found by scanning heightAt. */
function findPeak(world) {
  let best = { x: 0, z: 0, y: -Infinity };
  for (let x = -60; x <= 60; x += 1) for (let z = -60; z <= 60; z += 1) {
    const y = world.heightAt(x, z);
    if (y > best.y && !inObstacle(world, x, z, P.RADIUS + 0.8)) best = { x, z, y };
  }
  return best;
}

/**
 * Coarse walkability flood-fill on a 1 m grid from (sx, sz). A cell is open when it is inside the world, not in
 * an obstacle (padded by the player radius) and not under water deeper than SWIM_DEPTH; a step is allowed when
 * the slope between the two cells is at most MAX_SLOPE in either direction. Returns reached(x, z).
 */
function flood(world, sx, sz, blocked = () => false) {
  const R = CFG.WORLD_RADIUS, S = R * 2 + 1, sea = world.seaLevel;
  const h = new Float32Array(S * S), open = new Uint8Array(S * S), seen = new Uint8Array(S * S);
  for (let iz = 0; iz < S; iz++) for (let ix = 0; ix < S; ix++) {
    const x = ix - R, z = iz - R, i = iz * S + ix;
    h[i] = world.heightAt(x, z);
    open[i] = Math.hypot(x, z) <= R && sea - h[i] <= CFG.SWIM_DEPTH && !blocked(x, z) ? 1 : 0;
  }
  for (const o of world.obstacles) {
    const pad = o.r + P.RADIUS;
    for (let z = Math.ceil(o.z - pad); z <= o.z + pad; z++) for (let x = Math.ceil(o.x - pad); x <= o.x + pad; x++) {
      if (Math.hypot(x - o.x, z - o.z) < pad && Math.abs(x) <= R && Math.abs(z) <= R) open[(z + R) * S + x + R] = 0;
    }
  }
  const start = (Math.round(sz) + R) * S + Math.round(sx) + R, queue = [start];
  assert.ok(open[start], `flood start (${sx}, ${sz}) must be standable`);
  seen[start] = 1;
  while (queue.length) {
    const i = queue.pop();
    for (const [d, run] of [[1, 1], [-1, 1], [S, 1], [-S, 1], [S + 1, Math.SQRT2], [S - 1, Math.SQRT2], [-S + 1, Math.SQRT2], [-S - 1, Math.SQRT2]]) {
      const j = i + d;
      if (j < 0 || j >= S * S || seen[j] || !open[j] || Math.abs((j % S) - (i % S)) > 1) continue;
      if (Math.abs(h[j] - h[i]) / run > P.MAX_SLOPE) continue;
      seen[j] = 1; queue.push(j);
    }
  }
  return (x, z) => seen[(Math.round(z) + R) * S + Math.round(x) + R] === 1;
}

const { ctx, world } = build(7);
const peak = findPeak(world);

check('contract shape', () => {
  for (const key of ['heightAt', 'update', 'lineOfSight', 'dispose']) assert.equal(typeof world[key], 'function', key);
  for (const key of ['obstacles', 'lootSpots', 'patrolRoutes']) assert.ok(Array.isArray(world[key]), key);
  assert.equal(world.seaLevel, CFG.SEA_START);
  assert.equal(world.extraction.r, CFG.EXTRACT.RADIUS);
  assert.ok(countObjects(ctx.scene) > 10, 'the world adds its meshes and lights to the scene');
  assert.ok(ctx.scene.fog && ctx.scene.background, 'fog and background are set');
});

check('same seed gives the same island, another seed a different one', () => {
  const same = build(7).world, other = build(8).world;
  let differs = 0;
  for (let x = -140; x <= 140; x += 7) for (let z = -140; z <= 140; z += 7) {
    assert.equal(same.heightAt(x, z), world.heightAt(x, z));
    if (Math.abs(other.heightAt(x, z) - world.heightAt(x, z)) > 0.05) differs += 1;
  }
  assert.deepEqual(same.lootSpots, world.lootSpots);
  assert.deepEqual(same.patrolRoutes, world.patrolRoutes);
  assert.deepEqual(same.obstacles, world.obstacles);
  assert.ok(differs > 200, `another seed should change the terrain (changed samples: ${differs})`);
  assert.notDeepEqual(other.lootSpots, world.lootSpots);
});

check('heights are finite inside the world and under the sea beyond the island', () => {
  for (let x = -CFG.WORLD_RADIUS; x <= CFG.WORLD_RADIUS; x += 1.5) for (let z = -CFG.WORLD_RADIUS; z <= CFG.WORLD_RADIUS; z += 1.5) {
    const r = Math.hypot(x, z);
    if (r > CFG.WORLD_RADIUS) continue;
    const h = world.heightAt(x, z);
    assert.ok(Number.isFinite(h), `finite at ${x}, ${z}`);
    const onDeck = Math.abs(x) <= 6.5 && z > 100;
    if (r > CFG.ISLAND_RADIUS && !onDeck) assert.ok(h < CFG.SEA_START, `sea floor at ${x}, ${z} is ${h}`);
  }
  assert.ok(Number.isFinite(world.heightAt(900, -900)), 'clamped far outside the grid');
});

check('island shape: peak, beach ring, plateau', () => {
  assert.ok(Math.abs(peak.y - CFG.PEAK_HEIGHT) < 1.5, `peak is ${peak.y}`);
  let beach = 0, upper = 0, land = 0;
  for (let x = -120; x <= 120; x += 2) for (let z = -120; z <= 120; z += 2) {
    const h = world.heightAt(x, z);
    if (h <= CFG.SEA_START) continue;
    land += 1;
    if (h < (CFG.SEA_START + CFG.SEA_END) / 2) beach += 1;
    if (h > CFG.SEA_END) upper += 1;
  }
  assert.ok(beach / land > 0.25, `lowland that floods by half time: ${(beach / land).toFixed(2)} of the land`);
  assert.ok(upper / land > 0.12 && upper / land < 0.45, `land left at the end: ${(upper / land).toFixed(2)}`);
});

check('loot spots: count, tiers, spread, clear of obstacles and the starting sea', () => {
  const tiers = { 1: 0, 2: 0, 3: 0 }, octants = new Set();
  for (const s of world.lootSpots) {
    tiers[s.tier] += 1;
    const h = world.heightAt(s.x, s.z);
    assert.ok(h > CFG.SEA_START + 1, `spot above the starting sea (${h})`);
    assert.ok(!inObstacle(world, s.x, s.z, 1), 'spot is clear of obstacles');
    octants.add(Math.floor(((Math.atan2(s.z, s.x) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI / 4)));
    if (s.tier === 1) assert.ok(h < (CFG.SEA_START + CFG.SEA_END) / 2, `tier 1 floods early (${h})`);
    if (s.tier === 2) assert.ok(h > 7 && h < CFG.PEAK_HEIGHT - 10, `tier 2 is mid-height (${h})`);
    if (s.tier === 3) assert.ok(h > CFG.PEAK_HEIGHT - 3, `tier 3 is at the peak (${h})`);
  }
  assert.ok(world.lootSpots.length >= 16);
  assert.deepEqual(tiers, { 1: 8, 2: 5, 3: 3 });
  assert.ok(octants.size >= 7, `spots cover ${octants.size} of 8 directions`);
  for (let i = 0; i < world.lootSpots.length; i++) for (let j = 0; j < i; j++) {
    assert.ok(Math.hypot(world.lootSpots[i].x - world.lootSpots[j].x, world.lootSpots[i].z - world.lootSpots[j].z) > 4, 'spots are apart');
  }
});

check('patrol routes: count, shape, walkable, off the dock, denser up high', () => {
  assert.ok(world.patrolRoutes.length >= CFG.SENTRY.COUNT, `routes: ${world.patrolRoutes.length}`);
  let high = 0;
  for (const route of world.patrolRoutes) {
    assert.ok(route.length >= 3 && route.length <= 6, `loop of ${route.length} points`);
    let top = -Infinity;
    route.forEach((p, i) => {
      const q = route[(i + 1) % route.length], len = Math.hypot(q.x - p.x, q.z - p.z);
      assert.ok(len > 3, 'loop points are distinct');
      assert.ok(!inObstacle(world, p.x, p.z, 0.5), 'patrol point is clear of obstacles');
      assert.ok(!(Math.abs(p.x) < 7 && p.z > 46), 'patrol point is off the dock and causeway');
      assert.ok(Math.hypot(p.x - world.spawn.x, p.z - world.spawn.z) > 30, 'no patrol on top of the spawn');
      let prev = world.heightAt(p.x, p.z);
      top = Math.max(top, prev);
      for (let k = 1; k <= Math.ceil(len); k++) {
        const t = k / Math.ceil(len), x = p.x + (q.x - p.x) * t, z = p.z + (q.z - p.z) * t, h = world.heightAt(x, z);
        assert.ok(h > CFG.SEA_START + 0.5, `route stays above the starting sea (${h})`);
        assert.ok(Math.abs(h - prev) / (len / Math.ceil(len)) < P.MAX_SLOPE, 'route is not steep');
        assert.ok(!inObstacle(world, x, z), 'route does not pass through an obstacle');
        prev = h;
      }
    });
    if (top > CFG.SEA_END) high += 1;
  }
  assert.ok(high > world.patrolRoutes.length / 2, `${high} routes are on the high ground`);
});

check('obstacles are sane circles and keep off the walkway', () => {
  assert.ok(world.obstacles.length > 100, `obstacles: ${world.obstacles.length}`);
  for (const o of world.obstacles) {
    assert.ok(Number.isFinite(o.x) && Number.isFinite(o.z) && o.r > 0.1 && o.r < 3);
    assert.ok(!(Math.abs(o.x) < 2.6 && o.z > 46), 'nothing solid on the causeway, dock or pontoon');
  }
});

check('spawn and extraction are standable decks', () => {
  const s = world.spawn, e = world.extraction;
  assert.ok(Math.abs(world.heightAt(s.x, s.z) - 1.2) < 1e-6, 'spawn is on the dock deck');
  assert.ok(world.heightAt(s.x + 8, s.z) < CFG.SEA_START, 'open water beside the dock');
  assert.equal(s.yaw, 0);
  assert.ok(s.z > 100 && e.z > s.z, 'dock on the south shore, pontoon beyond it');
  assert.ok(Math.hypot(e.x, e.z) + e.r < CFG.WORLD_RADIUS, 'extraction zone is inside the world');
  for (let a = 0; a < 6.28; a += 0.4) {
    const h = world.heightAt(e.x + Math.cos(a) * e.r * 0.98, e.z + Math.sin(a) * e.r * 0.98);
    assert.ok(h > world.seaLevel && h - world.heightAt(e.x, e.z) === 0, 'the whole zone is flat pontoon deck');
  }
  assert.ok(!inObstacle(world, s.x, s.z, P.RADIUS) && !inObstacle(world, e.x, e.z, P.RADIUS));
});

check('line of sight: blocked by the peak and by obstacles, clear over open water', () => {
  assert.equal(world.lineOfSight(peak.x - 45, 20, peak.z, peak.x + 45, 20, peak.z), false, 'through the peak');
  assert.equal(world.lineOfSight(130, 2, -60, 130, 2, 60), true, 'across open water');
  assert.equal(world.lineOfSight(-135, 1.5, 20, -128, 1.5, -40), true, 'across open water, west');
  assert.equal(world.lineOfSight(peak.x - 45, 60, peak.z, peak.x + 45, 60, peak.z), true, 'over the peak');
  const o = world.obstacles.find((c) => c.r > 0.9 && world.heightAt(c.x, c.z) > 1 && world.heightAt(c.x, c.z) < 9);
  const y = world.heightAt(o.x, o.z);
  assert.equal(world.lineOfSight(o.x - o.r - 0.3, y + 1.6, o.z, o.x + o.r + 0.3, y + 1.6, o.z), false, 'through a rock');
  assert.equal(world.lineOfSight(o.x - o.r - 0.3, y + 6, o.z, o.x + o.r + 0.3, y + 6, o.z), true, 'over a rock');
  const s = world.lootSpots.find((c) => c.tier === 1), sy = world.heightAt(s.x, s.z) + 1.5;
  assert.equal(world.lineOfSight(s.x, sy, s.z, peak.x, peak.y + 1.5, peak.z), world.lineOfSight(peak.x, peak.y + 1.5, peak.z, s.x, sy, s.z), 'symmetric');
  assert.equal(world.lineOfSight(s.x, sy, s.z, s.x, sy, s.z), true, 'a zero-length segment in the open is clear');
});

check('at low tide the whole island is walkable from the spawn', () => {
  const reach = flood(world, world.spawn.x, world.spawn.z);
  assert.ok(reach(world.extraction.x, world.extraction.z), 'spawn to pontoon');
  assert.ok(reach(peak.x, peak.z), 'spawn to peak');
  for (const s of world.lootSpots) assert.ok(reach(s.x, s.z), `spawn to tier ${s.tier} spot at ${s.x}, ${s.z}`);
  for (const route of world.patrolRoutes) for (const p of route) assert.ok(reach(p.x, p.z), 'spawn to patrol point');
});

check('two distinct routes up the peak', () => {
  const sector = (k) => (x, z) => {
    const dx = x - world.peak.x, dz = z - world.peak.z, rp = Math.hypot(dx, dz);
    let d = Math.abs(Math.atan2(dz, dx) - world.routesUp[k].angle) % (Math.PI * 2);
    if (d > Math.PI) d = Math.PI * 2 - d;
    return rp > world.peak.r + 1 && rp < world.peak.r + 14 && d < 0.85;
  };
  assert.equal(world.routesUp.length, 2);
  assert.ok(flood(world, world.spawn.x, world.spawn.z, sector(0))(peak.x, peak.z), 'peak reachable with the south ramp closed');
  assert.ok(flood(world, world.spawn.x, world.spawn.z, sector(1))(peak.x, peak.z), 'peak reachable with the north ramp closed');
  assert.ok(!flood(world, world.spawn.x, world.spawn.z, (x, z) => sector(0)(x, z) || sector(1)(x, z))(peak.x, peak.z), 'cliffs everywhere else');
});

check('the sea rises SEA_START to SEA_END over 2,400 frames and the way home never floods', () => {
  const FRAMES = 2400, e = world.extraction;
  let last = world.seaLevel;
  for (let i = 0; i <= FRAMES; i++) {
    const t01 = i / FRAMES;
    world.update(1 / 60, t01);
    assert.ok(world.seaLevel >= last - 1e-9 && world.seaLevel - last < 0.02, 'rises smoothly');
    last = world.seaLevel;
    assert.ok(Math.abs(world.seaLevel - (CFG.SEA_START + (CFG.SEA_END - CFG.SEA_START) * t01)) < 1e-9);
    assert.ok(world.heightAt(e.x, e.z) >= world.seaLevel, 'pontoon deck rides at or above the sea');
    if (i % 200 === 0) {                              // walk the centre line from the pontoon up to the plateau
      let prev = world.heightAt(e.x, e.z);
      for (let z = e.z; z >= 40; z -= 0.5) {
        const h = world.heightAt(0, z);
        assert.ok(h >= world.seaLevel, `dry at z = ${z}, t01 = ${t01.toFixed(2)}`);
        assert.ok(Math.abs(h - prev) / 0.5 < P.MAX_SLOPE, `walkable at z = ${z}, t01 = ${t01.toFixed(2)}`);
        prev = h;
      }
    }
    if (i === FRAMES / 2) {
      const dry = world.lootSpots.filter((s) => s.tier === 1 && world.heightAt(s.x, s.z) > world.seaLevel).length;
      assert.equal(dry, 0, 'the beach ring and its crates are under water by half time');
      assert.ok(flood(world, e.x, e.z)(peak.x, peak.z), 'pontoon to peak at half tide');
    }
  }
  assert.equal(world.seaLevel, CFG.SEA_END);
  world.update(0.05, 7);
  assert.equal(world.seaLevel, CFG.SEA_END, 't01 is clamped');
});

check('at full tide: pontoon to peak without swimming or climbing, lowland gone', () => {
  const e = world.extraction;
  assert.ok(world.heightAt(e.x, e.z) >= CFG.SEA_END, 'extraction deck above the final sea');
  assert.ok(world.heightAt(world.spawn.x, world.spawn.z) >= CFG.SEA_END, 'the float has lifted over the dock');
  const reach = flood(world, e.x, e.z);
  assert.ok(reach(peak.x, peak.z), 'pontoon to peak at t01 = 1');
  for (const s of world.lootSpots) {
    if (s.tier === 3) assert.ok(reach(s.x, s.z), 'relics still reachable at the end');
    if (s.tier === 1) assert.ok(world.seaLevel - world.heightAt(s.x, s.z) > CFG.LOOT.SINK_DEPTH, 'tier 1 crates are lost by the end');
  }
  let dry = 0, land = 0;
  for (let x = -120; x <= 120; x += 2) for (let z = -120; z <= 120; z += 2) {
    const h = world.heightAt(x, z);
    if (h > CFG.SEA_START) land += 1;
    if (h > world.seaLevel) dry += 1;
  }
  assert.ok(dry / land < 0.45, `dry land at the end: ${(dry / land).toFixed(2)}`);
});

check('other seeds keep every guarantee', () => {
  for (const seed of [1, 2, 3, 42, 1234, 99991]) {
    const w = build(seed).world, pk = findPeak(w);
    assert.ok(Math.abs(pk.y - CFG.PEAK_HEIGHT) < 1.5, `seed ${seed}: peak ${pk.y}`);
    assert.equal(w.patrolRoutes.length, CFG.SENTRY.COUNT, `seed ${seed}: routes`);
    assert.deepEqual([1, 2, 3].map((t) => w.lootSpots.filter((s) => s.tier === t).length), [8, 5, 3], `seed ${seed}: tiers`);
    for (const s of w.lootSpots) assert.ok(!inObstacle(w, s.x, s.z, 1) && w.heightAt(s.x, s.z) > CFG.SEA_START + 1, `seed ${seed}: spot`);
    for (const route of w.patrolRoutes) {
      assert.ok(route.length >= 3 && route.length <= 6);
      for (const p of route) assert.ok(!inObstacle(w, p.x, p.z, 0.5) && w.heightAt(p.x, p.z) > CFG.SEA_START + 0.5, `seed ${seed}: patrol point`);
    }
    for (let a = 0; a < 6.28; a += 0.05) assert.ok(w.heightAt(Math.cos(a) * 121, Math.sin(a) * 121) < CFG.SEA_START || Math.abs(Math.cos(a) * 121) < 6.5, `seed ${seed}: shore`);
    const low = flood(w, w.spawn.x, w.spawn.z);
    for (const s of w.lootSpots) assert.ok(low(s.x, s.z), `seed ${seed}: spawn to tier ${s.tier} spot`);
    w.update(1 / 60, 1);
    assert.ok(flood(w, w.extraction.x, w.extraction.z)(pk.x, pk.z), `seed ${seed}: pontoon to peak at full tide`);
    w.dispose();
  }
});

check('update is cheap enough and heightAt is fast', () => {
  let t0 = performance.now();
  for (let i = 0; i < 300; i++) world.update(1 / 60, 1);
  const perFrame = (performance.now() - t0) / 300;
  t0 = performance.now();
  let sum = 0;
  for (let i = 0; i < 1e6; i++) sum += world.heightAt((i % 300) - 150, ((i * 7) % 300) - 150);
  const perMillion = performance.now() - t0;
  assert.ok(Number.isFinite(sum));
  assert.ok(perFrame < 4, `update takes ${perFrame.toFixed(2)} ms`);
  assert.ok(perMillion < 400, `1e6 heightAt calls take ${perMillion.toFixed(0)} ms`);
  console.log(`    update ${perFrame.toFixed(3)} ms/frame, heightAt ${(perMillion / 1000).toFixed(3)} us/call`);
});

const facts = (() => {
  let meshes = 0, tris = 0;
  ctx.scene.traverse((o) => {
    if (!o.isMesh) return;
    meshes += 1;
    const g = o.geometry, n = (g.index ? g.index.count : g.attributes.position.count) / 3;
    tris += n * (o.isInstancedMesh ? o.count : 1);
  });
  return { meshes, tris: Math.round(tris), shadowLights: 0 };
})();
ctx.scene.traverse((o) => { if (o.isLight && o.castShadow) facts.shadowLights += 1; });

check('budget: few draw calls, one shadow light, 2048 shadow map', () => {
  assert.ok(facts.meshes <= 24, `meshes: ${facts.meshes}`);
  assert.ok(facts.tris < 260000, `triangles: ${facts.tris}`);
  assert.equal(facts.shadowLights, 1);
  ctx.scene.traverse((o) => { if (o.isLight && o.castShadow) assert.equal(o.shadow.mapSize.x, 2048); });
});

check('dispose leaves the scene empty', () => {
  world.dispose();
  assert.equal(countObjects(ctx.scene), 0);
  assert.equal(ctx.scene.fog, null);
  assert.equal(ctx.scene.background, null);
});

console.log(`\nworld: ${passed} checks passed`);
console.log(JSON.stringify({
  spawn: world.spawn, extraction: world.extraction, peak: { x: peak.x, z: peak.z, y: +peak.y.toFixed(2) },
  loot: [1, 2, 3].map((t) => world.lootSpots.filter((s) => s.tier === t).length), routes: world.patrolRoutes.length,
  routePoints: world.patrolRoutes.map((r) => r.length), obstacles: world.obstacles.length, ...facts
}));
