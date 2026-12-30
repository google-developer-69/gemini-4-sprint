// World module test: run with `node tests/world.test.mjs` from the tidebreak folder.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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

// Layout of the first version of the world for seeds 7 and 11, captured before the realism pass.
// The look may change; where the player spawns, extracts, loots and where sentries walk may not.
const BASELINE = {"7":{"spawn":{"x":0,"z":114,"yaw":0},"extraction":{"x":0,"z":131,"r":5},"obstacles":249,"lootSpots":[{"x":94.6,"z":42,"tier":1},{"x":42.59,"z":76.72,"tier":1},{"x":-45.24,"z":79.53,"tier":1},{"x":-77.4,"z":45.92,"tier":1},{"x":-91.13,"z":-27.72,"tier":1},{"x":-48.59,"z":-91.39,"tier":1},{"x":26.15,"z":-93.15,"tier":1},{"x":72.76,"z":-43.46,"tier":1},{"x":31.56,"z":37.15,"tier":2},{"x":-42.05,"z":41.74,"tier":2},{"x":-35.15,"z":-21.59,"tier":2},{"x":6.22,"z":-68.72,"tier":2},{"x":41.2,"z":-2.09,"tier":2},{"x":4.02,"z":-9.38,"tier":3},{"x":0.62,"z":-3.41,"tier":3},{"x":-3.68,"z":-10.08,"tier":3}],"patrolRoutes":[[{"x":6.12,"z":-4.21},{"x":-1.71,"z":-1.01},{"x":-7.18,"z":-7.46},{"x":-2.73,"z":-14.66},{"x":5.49,"z":-12.66}],[{"x":-8.76,"z":-25.12},{"x":-15.79,"z":-41.76},{"x":-7.24,"z":-44.56},{"x":-3.06,"z":-26.99}],[{"x":-29.3,"z":-0.65},{"x":-35.89,"z":0.54},{"x":-39.6,"z":-7.84},{"x":-33.09,"z":-15.77},{"x":-25.1,"z":-10.29}],[{"x":30.76,"z":-15.47},{"x":39.79,"z":-13.43},{"x":36.02,"z":-0.67},{"x":25.58,"z":-6.02}],[{"x":-22.86,"z":-23.96},{"x":-27.41,"z":-15.7},{"x":-39.15,"z":-19.94},{"x":-32.69,"z":-30.74}],[{"x":38.74,"z":-6.73},{"x":48.79,"z":-10.17},{"x":51.91,"z":0.14},{"x":43.87,"z":3.79}],[{"x":43.5,"z":36.58},{"x":40.45,"z":44.1},{"x":27.59,"z":40.17},{"x":35.19,"z":30.53}],[{"x":20.74,"z":-95.78},{"x":31.66,"z":-90.73},{"x":27.32,"z":-79.25},{"x":18.07,"z":-83.24}]]},"11":{"spawn":{"x":0,"z":114,"yaw":0},"extraction":{"x":0,"z":131,"r":5},"obstacles":251,"lootSpots":[{"x":77.91,"z":37.01,"tier":1},{"x":38.74,"z":91.1,"tier":1},{"x":-33.89,"z":91.42,"tier":1},{"x":-81.5,"z":25.85,"tier":1},{"x":-87.39,"z":-21.5,"tier":1},{"x":-37.19,"z":-78.65,"tier":1},{"x":37.96,"z":-82.43,"tier":1},{"x":93.1,"z":-33.66,"tier":1},{"x":-43.84,"z":15.49,"tier":2},{"x":-39.22,"z":-47.37,"tier":2},{"x":17.71,"z":-33.06,"tier":2},{"x":69.35,"z":-7.47,"tier":2},{"x":-14.38,"z":49.71,"tier":2},{"x":2.33,"z":-4.01,"tier":3},{"x":-4.87,"z":-7.51,"tier":3},{"x":2.36,"z":-11.68,"tier":3}],"patrolRoutes":[[{"x":4.22,"z":-13.83},{"x":6.85,"z":-5.79},{"x":0.01,"z":-0.8},{"x":-6.84,"z":-5.76},{"x":-4.24,"z":-13.82}],[{"x":-9.24,"z":-24.87},{"x":-16.73,"z":-41.31},{"x":-8.26,"z":-44.35},{"x":-3.59,"z":-26.9}],[{"x":-25.29,"z":8.11},{"x":-32.41,"z":12.07},{"x":-38.14,"z":2.87},{"x":-33.56,"z":-2.64},{"x":-25.66,"z":-2.47}],[{"x":23.81,"z":-17.73},{"x":27.31,"z":-26.77},{"x":37.32,"z":-22.17},{"x":36.15,"z":-14.25}],[{"x":8.23,"z":-31.98},{"x":9.24,"z":-42.3},{"x":21.25,"z":-39.64},{"x":18.86,"z":-30.55}],[{"x":-50.49,"z":9.55},{"x":-41.45,"z":3.84},{"x":-36.27,"z":15.91},{"x":-46.64,"z":19.04}],[{"x":-25.63,"z":50.62},{"x":-17.85,"z":38.99},{"x":-11.09,"z":48.28},{"x":-15.5,"z":55.66}],[{"x":29.35,"z":-71.97},{"x":29,"z":-83.73},{"x":38.23,"z":-85.23},{"x":42.4,"z":-71.94}]]}};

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

check('layout is unchanged from the first version for seeds 7 and 11', () => {
  for (const seed of [7, 11]) {
    const w = seed === 7 ? world : build(seed).world, was = BASELINE[seed];
    assert.deepEqual(w.spawn, was.spawn, `seed ${seed}: spawn`);
    assert.deepEqual(w.extraction, was.extraction, `seed ${seed}: extraction`);
    assert.deepEqual(w.lootSpots, was.lootSpots, `seed ${seed}: loot spots`);
    assert.deepEqual(w.patrolRoutes, was.patrolRoutes, `seed ${seed}: patrol routes`);
    assert.equal(w.obstacles.length, was.obstacles, `seed ${seed}: obstacle count`);
    if (w !== world) w.dispose();
  }
});

/** Habitat guarantees from the version 2 contract, for any world at low tide. */
function checkHabitats(w, label) {
  const hb = w.habitats;
  assert.ok(hb && Array.isArray(hb.shore) && Array.isArray(hb.meadow) && Array.isArray(hb.perches), `${label}: habitats shape`);
  assert.ok(hb.shore.length >= 8, `${label}: shore points ${hb.shore.length}`);
  assert.ok(hb.meadow.length >= 8, `${label}: meadow points ${hb.meadow.length}`);
  assert.ok(hb.perches.length >= 6, `${label}: perches ${hb.perches.length}`);
  for (const p of hb.shore) {
    const h = w.heightAt(p.x, p.z);
    assert.ok(h > CFG.SEA_START + 0.3 && h < CFG.SEA_START + 3, `${label}: shore point on the beach band, dry at the start (${h})`);
    assert.ok(Math.hypot(p.x, p.z) < CFG.ISLAND_RADIUS + 8 && !(Math.abs(p.x) < 7 && p.z > 46), `${label}: shore point on the island, off the walkway`);
    assert.ok(!inObstacle(w, p.x, p.z, 0.5), `${label}: shore point clear of obstacles`);
  }
  for (const p of hb.meadow) {
    const h = w.heightAt(p.x, p.z);
    assert.ok(h > CFG.SEA_END + 0.5 && h < CFG.PEAK_HEIGHT - 8, `${label}: meadow point on the upper plateau, never floods (${h})`);
    assert.ok(!inObstacle(w, p.x, p.z, 1.5), `${label}: meadow point clear of obstacles`);
    assert.ok(!(Math.abs(p.x) < 7 && p.z > 46), `${label}: meadow point off the walkway`);
  }
  for (const p of hb.perches) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z), `${label}: perch is finite`);
    assert.ok(p.y > w.heightAt(p.x, p.z) - 0.01 && p.y < CFG.PEAK_HEIGHT + 12, `${label}: perch height ${p.y} is above the ground`);
    assert.ok(inObstacle(w, p.x, p.z, 0.05), `${label}: perch sits on something solid`);
  }
  const spread = new Set(hb.shore.map((p) => Math.floor(((Math.atan2(p.z, p.x) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI / 2))));
  assert.ok(spread.size >= 3, `${label}: shore points on ${spread.size} of 4 sides`);
}

check('habitats: shore, meadow and perches for the animals', () => {
  checkHabitats(world, 'seed 7');
  assert.deepEqual(build(7).world.habitats, world.habitats, 'same seed, same habitats');
});

check('nothing solid on a route, a loot spot, a habitat point or the walkway', () => {
  for (const seed of [7, 11, 5]) {
    const w = seed === 7 ? world : build(seed).world;
    for (const route of w.patrolRoutes) route.forEach((p, i) => {
      const q = route[(i + 1) % route.length], n = Math.ceil(Math.hypot(q.x - p.x, q.z - p.z) * 4);
      for (let k = 0; k <= n; k++) assert.ok(!inObstacle(w, p.x + (q.x - p.x) * k / n, p.z + (q.z - p.z) * k / n), `seed ${seed}: route segment is open`);
    });
    for (const s of w.lootSpots) assert.ok(!inObstacle(w, s.x, s.z, 1), `seed ${seed}: loot spot is open`);
    for (const p of [...w.habitats.shore, ...w.habitats.meadow]) assert.ok(!inObstacle(w, p.x, p.z, 0.5), `seed ${seed}: habitat point is open`);
    for (let z = 46; z <= 137; z += 0.25) for (let x = -2.5; x <= 2.5; x += 0.25) assert.ok(!inObstacle(w, x, z), `seed ${seed}: walkway cell ${x}, ${z} is open`);
    for (let z = 125.5; z <= 136.5; z += 0.25) for (let x = -5.5; x <= 5.5; x += 0.25) assert.ok(!inObstacle(w, x, z), `seed ${seed}: pontoon cell ${x}, ${z} is open`);
    if (w !== world) w.dispose();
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
    checkHabitats(w, `seed ${seed}`);
    for (const p of [...w.habitats.shore, ...w.habitats.meadow]) assert.ok(low(p.x, p.z), `seed ${seed}: habitat point reachable on foot`);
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
  assert.ok(perFrame < 1, `update takes ${perFrame.toFixed(2)} ms`);
  assert.ok(perMillion < 400, `1e6 heightAt calls take ${perMillion.toFixed(0)} ms`);
  console.log(`    update ${perFrame.toFixed(3)} ms/frame, heightAt ${(perMillion / 1000).toFixed(3)} us/call`);
});

/** What one frame costs: every mesh or point cloud is a draw call; shadow casters are drawn once more into the shadow map. */
function sceneFacts(scene) {
  const f = { drawCalls: 0, tris: 0, casters: 0, casterTris: 0, shadowLights: 0, lights: 0, textures: 0 };
  scene.traverse((o) => {
    if (o.isLight) { f.lights += 1; if (o.castShadow) f.shadowLights += 1; }
    if (!o.isMesh && !o.isPoints) return;
    f.drawCalls += 1;
    const g = o.geometry, n = o.isPoints ? 0 : (g.index ? g.index.count : g.attributes.position.count) / 3, t = n * (o.isInstancedMesh ? o.count : 1);
    f.tris += t;
    if (o.castShadow) { f.casters += 1; f.casterTris += t; }
    for (const key of ['map', 'normalMap']) if (o.material[key]) { f.textures += 1; assert.ok(o.material[key].isDataTexture, 'textures are data textures, not canvases'); }
    for (const name of ['position', 'normal', 'color']) {
      const a = g.attributes[name];
      if (a) for (let i = 0; i < a.array.length; i += 97) assert.ok(Number.isFinite(a.array[i]), `${name} attribute is finite`);
    }
  });
  f.tris = Math.round(f.tris); f.casterTris = Math.round(f.casterTris);
  return f;
}
const facts = sceneFacts(ctx.scene);

check('budget: at most 60 draw calls and 300k triangles, one shadow light, 2048 shadow map', () => {
  assert.ok(facts.drawCalls <= 60, `draw calls: ${facts.drawCalls}`);
  assert.ok(facts.tris <= 300000, `triangles: ${facts.tris}`);
  // Version 4: trees and boulders are split by quarter of the island so the shadow box draws only the quarters it touches.
  assert.ok(facts.casters <= 32 && facts.casterTris <= 150000, `shadow pass: ${facts.casters} casters, ${facts.casterTris} triangles`);
  assert.equal(facts.shadowLights, 1);
  assert.ok(facts.lights >= 2 && facts.lights <= 4, `lights: ${facts.lights}`);
  ctx.scene.traverse((o) => { if (o.isLight && o.castShadow) assert.equal(o.shadow.mapSize.x, 2048); });
  for (const seed of [11, 3]) {                       // the budget holds for other islands too
    const other = build(seed), f = sceneFacts(other.ctx.scene);
    assert.ok(f.drawCalls <= 60 && f.tris <= 300000 && f.shadowLights === 1, `seed ${seed}: ${f.drawCalls} draw calls, ${f.tris} triangles`);
    other.world.dispose();
  }
});

check('builds in Node with no document or window, textures included', () => {
  assert.equal(typeof document, 'undefined');
  assert.equal(typeof window, 'undefined');
  assert.ok(facts.textures >= 4, `procedural textures in use: ${facts.textures}`);
});

check('the light keeps shaded faces readable from dusk to blue hour', () => {
  const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const levels = (w, scene, t01) => {
    w.update(0, t01);
    let sun = 0, ambient = 0;
    scene.traverse((o) => {
      if (o.isHemisphereLight) ambient += o.intensity * (lum(o.color) + lum(o.groundColor)) / 2;
      else if (o.isDirectionalLight && o.castShadow) sun += o.intensity * lum(o.color);
      else if (o.isDirectionalLight) ambient += o.intensity * lum(o.color) * 0.5;
    });
    return { sun, ambient };
  };
  const fresh = build(7);
  for (const t01 of [0, 0.5, 1]) {
    const l = levels(fresh.world, fresh.ctx.scene, t01);
    assert.ok(l.ambient / Math.PI > 0.22, `t01 ${t01}: a face turned from the sun still gets ${(l.ambient / Math.PI).toFixed(2)} of its colour`);
    assert.ok((l.sun + l.ambient) / Math.PI < 1.25, `t01 ${t01}: sunlit faces are not blown out (${((l.sun + l.ambient) / Math.PI).toFixed(2)})`);
    assert.ok(l.sun > l.ambient * 0.5, `t01 ${t01}: the sun still shapes the scene`);
  }
  fresh.world.dispose();
});

/**
 * Everything gameplay reads from the world, reduced to one hash. Numbers are rounded to 1e-6 so the last bit of a
 * sine on another machine cannot change it; anything larger does.
 */
function gameplayChecksum(w) {
  const r6 = (v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v);
  const parts = [];
  const push = (label, value) => parts.push(label + ':' + JSON.stringify(value, (k, v) => r6(v)));
  const seaAt = {}, decks = {};
  for (const t01 of [0, 0.5, 1]) {
    w.update(0, t01);
    seaAt[t01] = w.seaLevel;
    decks[t01] = [[0, 114], [0, 131], [0, 123], [0, 80], [0, 60], [2, 100], [-5.5, 130], [5.9, 136.5]].map(([x, z]) => r6(w.heightAt(x, z)));
  }
  w.update(0, 0);
  const heights = [];
  for (let x = -150; x <= 150; x += 2.5) for (let z = -150; z <= 150; z += 2.5) heights.push(r6(w.heightAt(x, z)));
  for (let i = 0; i < 4000; i++) heights.push(r6(w.heightAt(Math.sin(i * 12.9898) * 140, Math.cos(i * 78.233) * 140)));
  push('heights', heights);
  push('obstacles', w.obstacles); push('spawn', w.spawn); push('extraction', w.extraction);
  push('lootSpots', w.lootSpots); push('patrolRoutes', w.patrolRoutes); push('habitats', w.habitats);
  push('sea', seaAt); push('decks', decks); push('peak', w.peak); push('routesUp', w.routesUp);
  const sight = [];
  const pts = [...w.lootSpots, ...w.patrolRoutes.map((route) => route[0]), w.spawn, w.extraction, w.peak, ...w.habitats.meadow];
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j += 3) {
    const a = pts[i], b = pts[j];
    sight.push(w.lineOfSight(a.x, w.heightAt(a.x, a.z) + 1.6, a.z, b.x, w.heightAt(b.x, b.z) + 1.6, b.z) ? 1 : 0);
  }
  for (let i = 0; i < 400; i++) {
    const ax = Math.sin(i * 3.7) * 110, az = Math.cos(i * 5.3) * 110, bx = Math.sin(i * 9.1 + 1) * 110, bz = Math.cos(i * 2.9 + 2) * 110;
    sight.push(w.lineOfSight(ax, w.heightAt(ax, az) + 1.2, az, bx, w.heightAt(bx, bz) + 2.2, bz) ? 1 : 0);
  }
  push('sight', sight.join(''));
  return { hash: createHash('sha256').update(parts.join('\n')).digest('hex'), sightClear: sight.filter(Boolean).length, sightTotal: sight.length };
}

// Pinned before the version 4 rendering pass: the look may change, nothing gameplay reads may.
const GAMEPLAY_CHECKSUM_SEED_7 = '273429ea23c0b850f1fc05a9513811fdda122cc04c1d906101ae0da229bfafd4';

check('version 4: everything gameplay reads for seed 7 matches the pinned checksum', () => {
  const fresh = build(7), sum = gameplayChecksum(fresh.world);
  assert.ok(sum.sightClear > 50 && sum.sightTotal - sum.sightClear > 50, `line of sight queries are a real mix (${sum.sightClear} clear of ${sum.sightTotal})`);
  assert.equal(sum.hash, GAMEPLAY_CHECKSUM_SEED_7, 'heightAt, obstacles, spawn, extraction, loot, routes, habitats, sea, peak, routesUp or lineOfSight changed');
  assert.equal(gameplayChecksum(build(7).world).hash, sum.hash, 'the same seed builds the same island');
  fresh.world.dispose();
});

check('dispose leaves the scene empty, and a rebuild after it is complete', () => {
  world.dispose();
  assert.equal(countObjects(ctx.scene), 0);
  assert.equal(ctx.scene.fog, null);
  assert.equal(ctx.scene.background, null);
  const again = build(7);
  again.world.update(0, 1);                         // the same tide as the first build by now: the near grass depends on it
  const f = sceneFacts(again.ctx.scene);
  assert.equal(f.drawCalls, facts.drawCalls, 'same draw calls on a rebuild');
  assert.equal(f.tris, facts.tris, 'same triangles on a rebuild');
  assert.equal(f.textures, facts.textures, 'shared textures survive a dispose');
  again.world.dispose();
  assert.equal(countObjects(again.ctx.scene), 0);
});

console.log(`\nworld: ${passed} checks passed`);
console.log(JSON.stringify({
  spawn: world.spawn, extraction: world.extraction, peak: { x: peak.x, z: peak.z, y: +peak.y.toFixed(2) },
  loot: [1, 2, 3].map((t) => world.lootSpots.filter((s) => s.tier === t).length), routes: world.patrolRoutes.length,
  routePoints: world.patrolRoutes.map((r) => r.length), obstacles: world.obstacles.length,
  habitats: { shore: world.habitats.shore.length, meadow: world.habitats.meadow.length, perches: world.habitats.perches.length }, ...facts
}));
