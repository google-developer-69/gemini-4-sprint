// Run from the tidebreak folder: node tests/enemies.test.mjs
import assert from 'node:assert/strict';
import { CFG, DIFFICULTIES, RESPAWN, difficultyById } from '../src/config.js';
import { createEnemies } from '../src/enemies.js';
import { stubWorld, stubPlayer, makeCtx, countObjects } from './stubs.mjs';

const S = CFG.SENTRY;
const N = difficultyById();                       // Normal: what createEnemies uses with no difficulty
const DETECT = S.DETECT_SECONDS * N.detectFactor;
const DT = 1 / 60;
const SEP_SLACK = 3.1;                              // separation can add up to this much speed
const FAR = 1000;
let frames = 0;
let passed = 0;

function test(name, fn) {
  fn();
  passed += 1;
  process.stdout.write(`ok  ${name}\n`);
}

/** Eight small square loops on a wide ring, so sentry 0 can be tested with nobody else nearby. */
function spreadRoutes(n = S.COUNT, radius = 80) {
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2, cx = Math.cos(a) * radius, cz = Math.sin(a) * radius;
    return [[-5, -5], [5, -5], [5, 5], [-5, 5]].map(([x, z]) => ({ x: cx + x, z: cz + z }));
  });
}

/** `difficulty` is an id, an entry of DIFFICULTIES, or omitted (the module then defaults to Normal). */
function build(overrides = {}, spread = true, difficulty) {
  const ctx = makeCtx();
  ['sentry-destroyed', 'sentry-respawn', 'bolt'].forEach((name) => ctx.bus.on(name, (data) => ctx.events.push({ name, ...data })));
  const world = stubWorld({ ...(spread ? { patrolRoutes: spreadRoutes() } : {}), ...overrides });
  const diff = typeof difficulty === 'string' ? difficultyById(difficulty) : difficulty;
  const enemies = createEnemies({ scene: ctx.scene, world, rng: ctx.rng, bus: ctx.bus, ...(diff ? { difficulty: diff } : {}) });
  return { ctx, world, enemies, events: ctx.events, diff: diff || N };
}

function step(enemies, player, n, dt = DT, each) {
  for (let i = 0; i < n; i += 1) {
    if (each) each(i);
    enemies.update(dt, player, 0);
    frames += 1;
  }
}

const ahead = (s, d) => ({ x: s.position.x - Math.sin(s.yaw) * d, z: s.position.z - Math.cos(s.yaw) * d });
const place = (player, p) => { player.position.x = p.x; player.position.z = p.z; };
const named = (events, name) => events.filter((e) => e.name === name);
const hdist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function distToRoute(route, x, z) {
  let best = Infinity;
  for (let i = 0; i < route.length; i += 1) {
    const a = route[i], b = route[(i + 1) % route.length];
    const ex = b.x - a.x, ez = b.z - a.z, l2 = ex * ex + ez * ez;
    const t = Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / l2));
    best = Math.min(best, Math.hypot(a.x + ex * t - x, a.z + ez * t - z));
  }
  return best;
}

/** Walk sentry 0 into a chase against a player standing in front of it. */
function provoke(b, player) {
  step(b.enemies, player, 30);
  place(player, ahead(b.enemies.list[0], 14));
  let n = 0;
  while (named(b.events, 'spotted').length === 0 && n < 600) { step(b.enemies, player, 1); n += 1; }
  assert.equal(named(b.events, 'spotted').length, 1, 'sentry 0 should spot the player');
  return n * DT;
}

test('COUNT sentries patrol their routes with nobody around', () => {
  const b = build({}, false);
  const player = stubPlayer(FAR, FAR);
  const { list } = b.enemies;
  assert.equal(list.length, S.COUNT);
  const travelled = list.map(() => 0);
  const prev = list.map((s) => s.position.clone());
  let worst = 0;
  step(b.enemies, player, 2000, DT, () => {
    list.forEach((s, i) => {
      travelled[i] += hdist(s.position, prev[i]);
      prev[i].copy(s.position);
      worst = Math.max(worst, distToRoute(b.world.patrolRoutes[i], s.position.x, s.position.z));
    });
  });
  list.forEach((s, i) => {
    assert.equal(s.state, 'patrol');
    assert.ok(travelled[i] > 20, `sentry ${i} only travelled ${travelled[i].toFixed(1)} m`);
    const hover = s.position.y - b.world.heightAt(s.position.x, s.position.z);
    assert.ok(hover > 1.2 && hover < 2.0, `sentry ${i} hovers at ${hover.toFixed(2)} m`);
  });
  assert.ok(worst < 3, `strayed ${worst.toFixed(2)} m from a route`);
  assert.ok(b.enemies.alertLevel < 0.01);
  assert.equal(b.events.length, 0);
});

test('fewer routes than COUNT are reused with an offset start', () => {
  const b = build({ patrolRoutes: spreadRoutes().slice(0, 3) });
  const { list } = b.enemies;
  assert.equal(list.length, S.COUNT);
  assert.ok(hdist(list[0].position, list[3].position) > 5, 'sentries sharing a route start apart');
  step(b.enemies, stubPlayer(FAR, FAR), 600);
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      assert.ok(hdist(list[i].position, list[j].position) > 0.8, `sentries ${i} and ${j} are stacked`);
    }
  }
});

test('a player standing in the cone is noticed, then spotted, once each', () => {
  const b = build();
  const player = stubPlayer(FAR, FAR);
  const seconds = provoke(b, player);
  assert.ok(seconds > DETECT * 0.5 && seconds < DETECT * 2,
    `spotted after ${seconds.toFixed(2)} s`);
  const names = b.events.map((e) => e.name);
  assert.deepEqual(names, ['suspicious', 'spotted']);
  assert.equal(b.enemies.list[0].state, 'chase');
  step(b.enemies, player, 60);
  assert.ok(b.enemies.alertLevel > 0.9, `alertLevel ${b.enemies.alertLevel.toFixed(2)}`);
  assert.equal(named(b.events, 'suspicious').length, 1);
  assert.equal(named(b.events, 'spotted').length, 1);
});

test('alertLevel sits near 0.5 while a sentry is only suspicious', () => {
  const b = build();
  const player = stubPlayer(FAR, FAR);
  step(b.enemies, player, 30);
  const s = b.enemies.list[0];
  place(player, ahead(s, 14));
  let n = 0;
  while (s.state === 'patrol' && n < 300) { step(b.enemies, player, 1); n += 1; }
  assert.equal(s.state, 'suspicious');
  place(player, { x: FAR, z: FAR });
  step(b.enemies, player, 25);
  assert.equal(s.state, 'suspicious');
  assert.ok(b.enemies.alertLevel > 0.3 && b.enemies.alertLevel < 0.6, `alertLevel ${b.enemies.alertLevel.toFixed(2)}`);
  step(b.enemies, player, 900);
  assert.equal(s.state, 'patrol');
  assert.ok(b.enemies.alertLevel < 0.05);
  assert.equal(named(b.events, 'spotted').length, 0);
});

test('a silent player directly behind is not detected', () => {
  const b = build();
  const player = stubPlayer(FAR, FAR);
  const s = b.enemies.list[0];
  step(b.enemies, player, 400, DT, () => place(player, ahead(s, -6)));
  assert.equal(b.events.length, 0);
  assert.equal(s.state, 'patrol');
  assert.equal(s.detection, 0);
});

test('crouching shortens sight; standing at the same spot is seen', () => {
  const d = S.VIEW_RANGE * S.CROUCH_RANGE_FACTOR * 1.08;
  const low = build();
  const sneaker = stubPlayer(FAR, FAR, { crouching: true });
  step(low.enemies, sneaker, 300, DT, () => place(sneaker, ahead(low.enemies.list[0], d)));
  assert.equal(low.events.length, 0);
  assert.equal(low.enemies.list[0].detection, 0);

  const high = build();
  const walker = stubPlayer(FAR, FAR);
  step(high.enemies, walker, 300, DT, () => place(walker, ahead(high.enemies.list[0], d)));
  assert.equal(named(high.events, 'suspicious').length, 1);
  assert.equal(named(high.events, 'spotted').length, 1);
});

test('a swimming player is harder to see', () => {
  const b = build();
  const swimmer = stubPlayer(FAR, FAR, { swimming: true });
  step(b.enemies, swimmer, 300, DT, () => place(swimmer, ahead(b.enemies.list[0], S.VIEW_RANGE * 0.8)));
  assert.equal(b.events.length, 0);
});

test('sprinting behind a sentry is heard; out of earshot it is not', () => {
  const b = build();
  const runner = stubPlayer(FAR, FAR, { noise: 1 });
  const s = b.enemies.list[0];
  step(b.enemies, runner, 120, DT, () => place(runner, ahead(s, -8)));
  assert.ok(named(b.events, 'suspicious').length === 1, 'sprinting 8 m behind should raise suspicion');

  const c = build();
  const distant = stubPlayer(FAR, FAR, { noise: 1 });
  step(c.enemies, distant, 300, DT, () => place(distant, ahead(c.enemies.list[0], -(S.HEAR_RANGE + 3))));
  assert.equal(c.events.length, 0);

  const q = build();
  const sneaker = stubPlayer(FAR, FAR, { noise: 0.15 });
  step(q.enemies, sneaker, 300, DT, () => place(sneaker, ahead(q.enemies.list[0], -6)));
  assert.equal(q.events.length, 0, 'crouch-walking 6 m behind stays unheard');
});

test('blocked line of sight blocks sight', () => {
  const b = build({ lineOfSight: () => false });
  const player = stubPlayer(FAR, FAR);
  step(b.enemies, player, 300, DT, () => place(player, ahead(b.enemies.list[0], 10)));
  assert.equal(b.events.length, 0);
  assert.equal(b.enemies.list[0].detection, 0);
});

test('a chasing sentry closes in and zaps on its cooldown', () => {
  const b = build();
  const player = stubPlayer(FAR, FAR);
  provoke(b, player);
  const s = b.enemies.list[0];
  const start = hdist(s.position, player.position);
  assert.ok(start > S.ZAP_RANGE * 2);
  const hitTimes = [];
  let t = 0, hits = 0;
  step(b.enemies, player, 420, DT, () => {
    t += DT;
    if (player.hits.length > hits) {
      hits = player.hits.length;
      hitTimes.push(t);
      assert.ok(hdist(s.position, player.position) <= S.ZAP_RANGE * 1.25, 'zapped from too far');
    }
  });
  assert.ok(hdist(s.position, player.position) < S.ZAP_RANGE + 0.5, 'the chaser should have closed the gap');
  assert.ok(player.hits.length >= 2, `only ${player.hits.length} zaps landed`);
  for (const h of player.hits) assert.equal(h.amount, N.sentryDamage);
  assert.equal(player.hp, Math.max(0, CFG.PLAYER.MAX_HP - N.sentryDamage * player.hits.length));
  for (let i = 1; i < hitTimes.length; i += 1) {
    assert.ok(hitTimes[i] - hitTimes[i - 1] >= S.ZAP_COOLDOWN - 1e-6,
      `zaps ${(hitTimes[i] - hitTimes[i - 1]).toFixed(2)} s apart`);
  }
  assert.equal(named(b.events, 'zap').length, player.hits.length);
});

test('the zap wind-up can be dodged', () => {
  const b = build();
  const player = stubPlayer(FAR, FAR);
  provoke(b, player);
  const s = b.enemies.list[0];
  let n = 0;
  while (!s.charging && n < 600) { step(b.enemies, player, 1); n += 1; }
  assert.ok(s.charging, 'the sentry should wind up a zap');
  place(player, ahead(s, 7));
  let wind = 0;
  while (s.charging && wind < 120) { step(b.enemies, player, 1); wind += 1; }
  assert.ok(wind * DT > 0.25 && wind * DT < 0.45, `wind-up lasted ${(wind * DT).toFixed(2)} s`);
  const zaps = named(b.events, 'zap');
  assert.equal(zaps.length, 1);
  assert.equal(zaps[0].hit, false);
  assert.equal(player.hp, CFG.PLAYER.MAX_HP);
});

test('losing the player: chase, search, patrol, and one lost event', () => {
  const b = build();
  const player = stubPlayer(FAR, FAR);
  provoke(b, player);
  const s = b.enemies.list[0];
  place(player, { x: FAR, z: FAR });
  const seen = [];
  let chaseFrames = 0;
  step(b.enemies, player, 1500, DT, () => {
    if (seen[seen.length - 1] !== s.state) seen.push(s.state);
    if (s.state === 'chase') chaseFrames += 1;
  });
  assert.deepEqual(seen, ['chase', 'search', 'patrol']);
  assert.ok(Math.abs(chaseFrames * DT - S.LOSE_SECONDS) < 0.3, `chased for ${(chaseFrames * DT).toFixed(2)} s`);
  assert.equal(named(b.events, 'lost').length, 1);
  assert.equal(player.hits.length, 0);
  step(b.enemies, player, 600);
  assert.ok(distToRoute(b.world.patrolRoutes[0], s.position.x, s.position.z) < 1.5, 'back on its route');
  assert.ok(b.enemies.alertLevel < 0.05);
  assert.ok(hdist(s.position, { x: 80, z: 0 }) < 40, 'never ran off after the vanished player');
});

test('stunNear counts correctly and stunned sentries neither move nor detect', () => {
  const b = build();
  const player = stubPlayer(FAR, FAR);
  step(b.enemies, player, 30);
  const s = b.enemies.list[0];
  assert.equal(b.enemies.stunNear(s.position.x, s.position.z, 5, 3), 1);
  assert.equal(s.state, 'stunned');
  const at = s.position.clone();
  place(player, ahead(s, 6));
  player.noise = 1;
  step(b.enemies, player, 170);
  assert.equal(s.state, 'stunned');
  assert.equal(s.position.x, at.x);
  assert.equal(s.position.z, at.z);
  assert.equal(s.detection, 0);
  assert.equal(b.events.length, 0);
  assert.equal(player.hits.length, 0);
  step(b.enemies, player, 15);
  assert.notEqual(s.state, 'stunned');
  step(b.enemies, player, 240);
  assert.equal(named(b.events, 'spotted').length, 1, 'detects again after the stun wears off');

  const all = build();
  assert.equal(all.enemies.stunNear(0, 0, 500, 2), S.COUNT);
  assert.equal(all.enemies.stunNear(0, 0, 1, 2), 0);
});

test('a stun interrupts a chase and resets detection', () => {
  const b = build();
  const player = stubPlayer(FAR, FAR);
  provoke(b, player);
  const s = b.enemies.list[0];
  assert.equal(b.enemies.stunNear(s.position.x, s.position.z, CFG.EMP.RADIUS, CFG.EMP.STUN_SECONDS), 1);
  place(player, { x: FAR, z: FAR });
  step(b.enemies, player, Math.ceil(CFG.EMP.STUN_SECONDS / DT) + 5);
  assert.equal(s.state, 'patrol');
  assert.equal(s.detection, 0);
  assert.equal(player.hits.length, 0);
  step(b.enemies, player, 200);
  assert.ok(b.enemies.alertLevel < 0.05);
});

test('rising water shorts a sentry for good, with one event each', () => {
  const b = build({}, false);
  const player = stubPlayer(FAR, FAR);
  step(b.enemies, player, 30);
  const { list } = b.enemies;
  const heights = list.map((s) => b.world.heightAt(s.position.x, s.position.z));
  const lowest = Math.min(...heights), highest = Math.max(...heights);
  assert.ok(highest - lowest > 3);
  b.world.seaLevel = lowest + S.SHORT_DEPTH + 0.3;
  step(b.enemies, player, 1);
  const shorted = list.filter((s) => s.state === 'shorted');
  assert.ok(shorted.length >= 1 && shorted.length < S.COUNT);
  assert.equal(named(b.events, 'sentry-shorted').length, shorted.length);
  assert.equal(list[heights.indexOf(highest)].state, 'patrol');
  const husk = shorted[0];
  const hx = husk.position.x, hz = husk.position.z, hy = husk.position.y;
  step(b.enemies, player, 200);
  assert.equal(husk.state, 'shorted');
  assert.equal(husk.position.x, hx);
  assert.equal(husk.position.z, hz);
  assert.ok(husk.position.y < hy - 1, 'the husk falls');

  b.world.seaLevel = 100;
  step(b.enemies, player, 300);
  assert.ok(list.every((s) => s.state === 'shorted'));
  assert.equal(named(b.events, 'sentry-shorted').length, S.COUNT);
  assert.equal(b.enemies.stunNear(0, 0, 1000, 5), 0, 'husks cannot be stunned');
  b.world.seaLevel = 0;
  place(player, { x: husk.position.x + 3, z: husk.position.z });
  player.noise = 1;
  step(b.enemies, player, 200);
  assert.ok(list.every((s) => s.state === 'shorted'), 'shorted is permanent');
  assert.equal(named(b.events, 'sentry-shorted').length, S.COUNT);
  assert.equal(named(b.events, 'suspicious').length, 0);
  assert.ok(b.enemies.alertLevel < 0.01);
});

test('patrolling sentries do not walk into deep water', () => {
  // The last waypoint of route 0 lies out at sea: the sentry must skip it, not wade to it.
  const routes = spreadRoutes();
  routes[0] = [{ x: 96, z: -4 }, { x: 104, z: -4 }, { x: 104, z: 4 }, { x: 125, z: 0 }];
  const b = build({ patrolRoutes: routes });
  const player = stubPlayer(FAR, FAR);
  const s = b.enemies.list[0];
  let deepest = -Infinity, travelled = 0;
  const prev = s.position.clone();
  step(b.enemies, player, 2000, DT, () => {
    deepest = Math.max(deepest, b.world.seaLevel - b.world.heightAt(s.position.x, s.position.z));
    travelled += hdist(s.position, prev);
    prev.copy(s.position);
  });
  assert.equal(s.state, 'patrol');
  assert.ok(deepest < S.SHORT_DEPTH * 0.7, `waded ${deepest.toFixed(2)} m deep`);
  assert.ok(travelled > 20, 'kept patrolling the dry part of the route');
  assert.equal(named(b.events, 'sentry-shorted').length, 0);
});

test('sentries stay out of obstacles while patrolling and chasing', () => {
  const routes = spreadRoutes();
  const [a, c] = routes[0];
  const obstacles = [
    { x: (a.x + c.x) / 2, z: (a.z + c.z) / 2, r: 1.5 },          // dead centre of the first leg
    { x: 85, z: 2.4, r: 1 }, { x: 87.2, z: 5.6, r: 1.2 }, { x: 90.5, z: -1, r: 0.8 }
  ];
  const b = build({ patrolRoutes: routes, obstacles });
  const player = stubPlayer(FAR, FAR);
  const s = b.enemies.list[0];
  let worst = Infinity, biggest = 0;
  const prev = b.enemies.list.map((e) => e.position.clone());
  const check = () => {
    b.enemies.list.forEach((e, i) => {
      for (const o of obstacles) worst = Math.min(worst, hdist(e.position, o) - o.r);
      biggest = Math.max(biggest, hdist(e.position, prev[i]));
      prev[i].copy(e.position);
    });
  };
  step(b.enemies, player, 1200, DT, check);
  // Now run rings through the rocks with the sentry in pursuit.
  player.noise = 1;
  let ang = 0;
  step(b.enemies, player, 1200, DT, (i) => {
    check();
    ang += DT * 0.9;
    place(player, { x: 86 + Math.cos(ang) * 7, z: 2 + Math.sin(ang * 1.3) * 7 });
    if (i === 600) player.hp = CFG.PLAYER.MAX_HP;
  });
  assert.ok(named(b.events, 'spotted').length >= 1);
  assert.ok(worst > 0.3, `a sentry came within ${worst.toFixed(2)} m of an obstacle surface`);
  assert.ok(biggest < S.CHASE_SPEED * DT * 1.6 + 0.05, `a sentry jumped ${biggest.toFixed(3)} m in one frame`);
  assert.ok(Number.isFinite(s.position.x));
});

test('positions stay finite and steps stay small at dt = 0.05', () => {
  const b = build({}, false);
  const player = stubPlayer(30, 0, { noise: 1 });
  const { list } = b.enemies;
  const prev = list.map((s) => s.position.clone());
  let biggest = 0, ang = 0;
  step(b.enemies, player, 1200, 0.05, (i) => {
    ang += 0.02;
    place(player, { x: Math.cos(ang) * 38, z: Math.sin(ang) * 38 });
    if (i % 200 === 0) player.hp = CFG.PLAYER.MAX_HP;
    if (i === 500) b.enemies.stunNear(player.position.x, player.position.z, 20, 2);
    list.forEach((s, k) => {
      biggest = Math.max(biggest, hdist(s.position, prev[k]));
      prev[k].copy(s.position);
    });
  });
  for (const s of list) {
    assert.ok(Number.isFinite(s.position.x) && Number.isFinite(s.position.y) && Number.isFinite(s.position.z));
    assert.ok(Number.isFinite(s.yaw));
    assert.ok(Math.hypot(s.position.x, s.position.z) < CFG.WORLD_RADIUS);
  }
  assert.ok(biggest < S.CHASE_SPEED * 0.05 * 1.6 + 0.05, `a sentry jumped ${biggest.toFixed(3)} m in one frame`);
  assert.ok(named(b.events, 'spotted').length >= 1);
  assert.ok(b.enemies.alertLevel >= 0 && b.enemies.alertLevel <= 1);
  // An oversized or zero dt must not explode either.
  b.enemies.update(0.5, player, 0);
  b.enemies.update(0, player, 0);
  for (const s of list) assert.ok(Number.isFinite(s.position.x + s.position.y + s.position.z));
});

test('events fire on transitions only, never every frame', () => {
  const b = build({}, false);
  const player = stubPlayer(30, 0, { noise: 0.5 });
  let ang = 0;
  step(b.enemies, player, 2400, DT, (i) => {
    ang += DT * 0.15;
    place(player, { x: Math.cos(ang) * 40, z: Math.sin(ang) * 40 });
    if (i % 300 === 0) player.hp = CFG.PLAYER.MAX_HP;
  });
  const total = b.events.filter((e) => e.name !== 'zap').length;
  assert.ok(total > 0);
  assert.ok(total < 80, `${total} transition events in 40 s is a per-frame leak`);
  for (const e of b.events) assert.ok(Number.isFinite(e.x) && Number.isFinite(e.z), `${e.name} carries x and z`);
});

// ---------------------------------------------------------------------------------------------
// Version 3: difficulty stats, being shot, hearing shots, ranged bolts, replacement, options.

const alive = (list) => list.filter((s) => s.state !== 'destroyed' && s.state !== 'shorted');
const kill = (enemies, s, from = { x: FAR, z: FAR }) => enemies.hit(s.id, 1e6, { weak: false, fromX: from.x, fromZ: from.z });
const angleBetween = (a, b) => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d <= -Math.PI) d += Math.PI * 2; return Math.abs(d); };
const yawTo = (dx, dz) => Math.atan2(-dx, -dz);

/** A flat, obstacle-free plateau with one small route per sentry on a very wide ring. */
function flat(n, radius = 250, extra = {}) {
  return { heightAt: () => 10, obstacles: [], patrolRoutes: spreadRoutes(n, radius), ...extra };
}

for (const diff of DIFFICULTIES) {
  test(`${diff.label}: the right sentries, heavies, hit points, damage and speed; no clump at the start`, () => {
    const b = build({}, false, diff);
    const { list } = b.enemies;
    assert.equal(list.length, diff.sentries);
    assert.equal(b.enemies.aliveCount, diff.sentries);
    assert.equal(b.enemies.kills, 0);
    assert.equal(list.filter((s) => s.heavy).length, diff.heavies);
    assert.equal(new Set(list.map((s) => s.id)).size, list.length, 'ids are unique');
    for (const s of list) {
      const m = s.heavy ? { hp: 2, dmg: 1.5, speed: 0.8 } : { hp: 1, dmg: 1, speed: 1 };
      assert.equal(s.maxHp, diff.sentryHp * m.hp);
      assert.equal(s.hp, s.maxHp);
      assert.ok(Math.abs(s.damage - diff.sentryDamage * m.dmg) < 1e-9);
      assert.ok(Math.abs(s.patrolSpeed - S.PATROL_SPEED * diff.sentrySpeed * m.speed) < 1e-9);
      assert.ok(Math.abs(s.chaseSpeed - S.CHASE_SPEED * diff.sentrySpeed * m.speed) < 1e-9);
      assert.equal(s.state, 'patrol');
    }
    let closest = Infinity;
    for (let i = 0; i < list.length; i += 1) for (let j = i + 1; j < list.length; j += 1) closest = Math.min(closest, hdist(list[i].position, list[j].position));
    assert.ok(closest > 4, `two sentries start ${closest.toFixed(2)} m apart`);
    // Measured, not just declared: nobody patrols faster than its difficulty allows.
    const prev = list.map((s) => s.position.clone());
    const fastest = list.map(() => 0), moved = list.map(() => 0);
    step(b.enemies, stubPlayer(FAR, FAR), 400, DT, () => list.forEach((s, i) => {
      const d = hdist(s.position, prev[i]);
      fastest[i] = Math.max(fastest[i], d / DT); moved[i] += d;
      prev[i].copy(s.position);
    }));
    list.forEach((s, i) => {
      assert.ok(fastest[i] <= s.patrolSpeed + SEP_SLACK, `sentry ${i} patrolled at ${fastest[i].toFixed(2)} m/s`);
      assert.ok(moved[i] > 3, `sentry ${i} barely moved`);
    });
    for (let i = 0; i < list.length; i += 1) for (let j = i + 1; j < list.length; j += 1) {
      assert.ok(hdist(list[i].position, list[j].position) > 0.8, `sentries ${i} and ${j} are stacked`);
    }
    b.enemies.dispose();
  });
}

test('measured damage and chase speed follow the difficulty (Easy and Nightmare)', () => {
  for (const id of ['easy', 'nightmare']) {
    const diff = difficultyById(id);
    const b = build(flat(diff.sentries, 250, { lineOfSight: (ax, ay, az, bx, by, bz) => Math.hypot(ax - bx, az - bz) < 6 || !diff.ranged }), true, diff);
    const player = stubPlayer(FAR, FAR);
    const s = b.enemies.list[0];
    place(player, ahead(s, 14));
    b.enemies.hit(s.id, 1, { fromX: player.position.x, fromZ: player.position.z });
    let fastest = 0;
    const prev = s.position.clone();
    step(b.enemies, player, 360, DT, () => { fastest = Math.max(fastest, hdist(s.position, prev) / DT); prev.copy(s.position); });
    assert.ok(player.hits.length >= 1, `${id}: no zap landed`);
    for (const h of player.hits) assert.equal(h.amount, diff.sentryDamage, `${id} zap damage`);
    const want = S.CHASE_SPEED * diff.sentrySpeed;
    assert.ok(fastest <= want + 0.05 && fastest > want * 0.9, `${id}: chased at ${fastest.toFixed(2)} m/s, expected about ${want.toFixed(2)}`);
  }
});

test('targets() lists living sentries with this frame\'s body and eye spheres, reusing its objects', () => {
  const b = build();
  const player = stubPlayer(FAR, FAR);
  step(b.enemies, player, 45);
  const { list } = b.enemies;
  const t = b.enemies.targets();
  assert.equal(t.length, list.length);
  const first = t[0];
  list.forEach((s, i) => {
    assert.equal(t[i].id, s.id);
    assert.equal(t[i].heavy, s.heavy);
    assert.ok(hdist(t[i].position, s.position) < 1e-9);
    assert.ok(Math.abs(t[i].position.y - s.position.y) < 0.3, 'the body sphere follows the hovering drone');
    const fwd = { x: -Math.sin(s.yaw), z: -Math.cos(s.yaw) };
    const along = (t[i].eye.x - s.position.x) * fwd.x + (t[i].eye.z - s.position.z) * fwd.z;
    assert.ok(along > 0.4 && along < t[i].radius + t[i].eyeRadius, 'the eye sits at the front');
    assert.ok(t[i].eyeRadius > 0 && t[i].eyeRadius < t[i].radius);
    assert.ok(s.heavy ? t[i].radius > 1 : t[i].radius < 0.9, 'a heavy is a larger target');
  });
  step(b.enemies, player, 30);
  const again = b.enemies.targets();
  assert.equal(again, t, 'the array is reused');
  assert.equal(again[0], first, 'and so are its entries');
  assert.ok(hdist(again[0].position, list[0].position) < 1e-9, 'positions are refreshed');
});

test('hit: lowers hp, turns an unaware sentry on the shooter, and a kill is reported exactly once', () => {
  const b = build();
  const player = stubPlayer(FAR, FAR);
  step(b.enemies, player, 30);
  const s = b.enemies.list[0];
  const from = ahead(s, -30); // directly behind it, far outside sight and hearing
  assert.equal(s.state, 'patrol');
  const r = b.enemies.hit(s.id, 34, { weak: false, fromX: from.x, fromZ: from.z });
  assert.deepEqual(r, { killed: false, hp: N.sentryHp - 34 });
  assert.equal(s.hp, N.sentryHp - 34);
  assert.equal(s.maxHp, N.sentryHp);
  assert.equal(s.state, 'chase');
  assert.equal(named(b.events, 'spotted').length, 1);
  const before = hdist(s.position, from);
  const at = s.position.clone();
  step(b.enemies, player, 10);
  assert.ok(hdist(s.position, at) < 0.25, 'a hit staggers the sentry for a moment');
  step(b.enemies, player, 110);
  assert.ok(hdist(s.position, from) < before - 8, 'it heads for where the shot came from');
  assert.equal(s.state, 'chase');

  assert.equal(b.enemies.hit(s.id, 34, { fromX: from.x, fromZ: from.z }).killed, false);
  assert.equal(named(b.events, 'spotted').length, 1, 'no second spotted event while already chasing');
  const last = b.enemies.hit(s.id, 34, { fromX: from.x, fromZ: from.z });
  assert.deepEqual(last, { killed: true, hp: 0 });
  assert.equal(s.state, 'destroyed');
  const gone = named(b.events, 'sentry-destroyed');
  assert.equal(gone.length, 1);
  assert.equal(gone[0].id, s.id);
  assert.equal(gone[0].heavy, false);
  assert.ok(Number.isFinite(gone[0].x) && Number.isFinite(gone[0].y) && Number.isFinite(gone[0].z));
  assert.equal(b.enemies.kills, 1);
  assert.equal(b.enemies.aliveCount, N.sentries - 1);
  assert.equal(b.enemies.targets().length, N.sentries - 1);
  assert.ok(b.enemies.targets().every((t) => t.id !== s.id));

  // Dead and unknown ids are ignored.
  assert.deepEqual(b.enemies.hit(s.id, 34, { fromX: 0, fromZ: 0 }), { killed: false, hp: 0 });
  assert.deepEqual(b.enemies.hit(987654, 34, { fromX: 0, fromZ: 0 }), { killed: false, hp: 0 });
  assert.deepEqual(b.enemies.hit(undefined, 34), { killed: false, hp: 0 });
  assert.equal(named(b.events, 'sentry-destroyed').length, 1);
  assert.equal(b.enemies.kills, 1);

  // The vision cone is gone on the very next frame; the shell drops and comes to rest.
  const top = s.position.y - b.world.heightAt(s.position.x, s.position.z);
  step(b.enemies, player, 1);
  const cones = b.ctx.scene.getObjectByName('sentry-cones');
  const col = cones.geometry.attributes.color.array, per = 77 * 4; // 11 x 7 vertices a cone, rgba
  for (let k = 3; k < per; k += 4) assert.equal(col[k], 0, 'the dead sentry\'s cone is invisible');
  let anyOther = 0;
  for (let k = per + 3; k < per * 2; k += 4) anyOther = Math.max(anyOther, col[k]);
  assert.ok(anyOther > 0, 'a living sentry still shows its cone');
  step(b.enemies, player, 300);
  const above = s.position.y - b.world.heightAt(s.position.x, s.position.z);
  assert.ok(top > 1.2 && above < 0.6, `the shell falls to the ground (now ${above.toFixed(2)} m up)`);
  assert.ok(above > 0, 'and rests on it');
  assert.ok(hdist(s.position, at) < 40);
  const rest = s.position.clone();
  step(b.enemies, player, 900);
  assert.ok(hdist(s.position, rest) < 0.2, 'the husk has stopped rolling');
  assert.equal(s.state, 'destroyed');
  assert.equal(named(b.events, 'sentry-destroyed').length, 1);
  assert.equal(b.enemies.stunNear(s.position.x, s.position.z, 3, 2), 0, 'a husk cannot be stunned');
  assert.ok(b.enemies.alertLevel < 0.05);
});

test('a heavy takes twice the shots; stunned sentries can be shot; the tide\'s victims are not kills', () => {
  const b = build();
  const player = stubPlayer(FAR, FAR);
  const light = b.enemies.list.find((s) => !s.heavy), heavy = b.enemies.list.find((s) => s.heavy);
  const shots = (s) => { let n = 0; for (;;) { n += 1; if (b.enemies.hit(s.id, 34, { fromX: FAR, fromZ: FAR }).killed) return n; assert.ok(n < 50); } };
  const a = shots(light), h = shots(heavy);
  assert.equal(a, Math.ceil(N.sentryHp / 34));
  assert.equal(h, Math.ceil(N.sentryHp * 2 / 34));
  assert.equal(h, a * 2);
  assert.equal(named(b.events, 'sentry-destroyed').filter((e) => e.heavy).length, 1);

  const s = alive(b.enemies.list)[0];
  assert.equal(b.enemies.stunNear(s.position.x, s.position.z, 3, 4), 1);
  assert.deepEqual(b.enemies.hit(s.id, 10, { fromX: FAR, fromZ: FAR }), { killed: false, hp: N.sentryHp - 10 });
  assert.equal(s.state, 'stunned', 'a hit does not wake a stunned sentry');
  assert.ok(b.enemies.targets().some((t) => t.id === s.id));
  assert.equal(kill(b.enemies, s).killed, true);
  assert.equal(b.enemies.kills, 3);

  b.world.seaLevel = 100;
  step(b.enemies, player, 2);
  assert.equal(b.enemies.aliveCount, 0);
  assert.equal(b.enemies.targets().length, 0);
  assert.equal(b.enemies.kills, 3, 'shorted sentries are not kills');
  assert.equal(named(b.events, 'sentry-destroyed').length, 3);
  const wet = b.enemies.list.find((e) => e.state === 'shorted');
  assert.deepEqual(b.enemies.hit(wet.id, 500, { fromX: 0, fromZ: 0 }), { killed: false, hp: 0 });
  assert.equal(wet.state, 'shorted');
});

test('hear: sentries inside the radius investigate the sound, those outside carry on', () => {
  const b = build();
  const player = stubPlayer(FAR, FAR);
  step(b.enemies, player, 30);
  const { list } = b.enemies;
  const s = list[0];
  const src = ahead(s, -20); // behind it
  const n = b.enemies.hear(src.x, src.z, 26);
  const inside = list.filter((e) => hdist(e.position, src) <= 26);
  assert.equal(n, inside.length);
  assert.ok(inside.includes(s) && inside.length < list.length);
  for (const e of list) assert.equal(e.state, inside.includes(e) ? 'suspicious' : 'patrol');
  assert.equal(named(b.events, 'suspicious').length, inside.length);
  const before = hdist(s.position, src);
  step(b.enemies, player, 240);
  assert.equal(s.state, 'suspicious', 'still investigating four seconds later');
  assert.ok(hdist(s.position, src) < before - 6, 'and it has moved toward the sound');
  assert.ok(b.enemies.alertLevel > 0.3 && b.enemies.alertLevel < 0.6);
  for (const e of list) if (!inside.includes(e)) assert.equal(e.state, 'patrol');
  b.enemies.hear(src.x, src.z, 26);
  assert.equal(named(b.events, 'suspicious').length, inside.length, 'hearing more shots does not repeat the event');
  step(b.enemies, player, 1200);
  assert.equal(s.state, 'patrol', 'with nothing found it goes back to its route');
  assert.equal(named(b.events, 'spotted').length, 0);
  assert.equal(b.enemies.hear(FAR, FAR, 10), 0);
});

/** Shoot sentry 0 from 20 m in front of it, then keep 20 m away until `until()` is true. */
function duel(b, player, until, maxFrames, each) {
  const s = b.enemies.list[0];
  place(player, ahead(s, 20));
  player.position.y = b.world.heightAt(player.position.x, player.position.z); // stand on the ground
  b.enemies.hit(s.id, 1, { fromX: player.position.x, fromZ: player.position.z });
  let n = 0;
  while (!until() && n < maxFrames) {
    const d = hdist(player.position, s.position) || 1;
    place(player, { x: s.position.x + (player.position.x - s.position.x) / d * 20, z: s.position.z + (player.position.z - s.position.z) / d * 20 });
    if (each) each(n);
    step(b.enemies, player, 1);
    n += 1;
  }
  return n;
}

test('Hard: a chasing sentry 20 m away fires a bolt after a one-second tell; standing still is hit for half zap damage', () => {
  const hard = difficultyById('hard');
  const b = build(flat(hard.sentries), true, hard);
  const player = stubPlayer(FAR, FAR);
  const s = b.enemies.list[0];
  let tell = 0;
  const waited = duel(b, player, () => named(b.events, 'bolt').length > 0, 600, () => { if (s.chargeT > 0) tell += 1; });
  assert.equal(named(b.events, 'bolt').length, 1, 'a bolt is fired');
  assert.ok(tell * DT > 0.9 && tell * DT < 1.15, `the charge-up tell lasted ${(tell * DT).toFixed(2)} s`);
  assert.ok(waited * DT < 2, 'it opens fire promptly');
  assert.equal(player.hits.length, 0, 'nothing has landed yet');
  assert.equal(b.enemies.boltsInAir, 1);
  const bolt = named(b.events, 'bolt')[0];
  assert.ok(hdist(bolt, s.position) < 1, 'the event carries the firing sentry\'s position');
  let flight = 0;
  while (player.hits.length === 0 && flight < 200) { step(b.enemies, player, 1); flight += 1; }
  assert.equal(player.hits.length, 1, 'the bolt reaches a player who stands still');
  assert.equal(player.hits[0].amount, hard.sentryDamage / 2);
  const seconds = flight * DT;
  assert.ok(seconds > 0.9 && seconds < 1.5, `20 m took ${seconds.toFixed(2)} s: the bolt should fly at about 16 m/s`);
  assert.equal(b.enemies.boltsInAir, 0);
  assert.equal(named(b.events, 'zap').length, 0);
});

test('Hard: sidestepping dodges the bolt, and it fizzles out at the end of its range', () => {
  const hard = difficultyById('hard');
  const b = build(flat(hard.sentries), true, hard);
  const player = stubPlayer(FAR, FAR);
  const s = b.enemies.list[0];
  duel(b, player, () => named(b.events, 'bolt').length > 0, 600);
  const dx = player.position.x - s.position.x, dz = player.position.z - s.position.z, d = Math.hypot(dx, dz);
  place(player, { x: player.position.x - dz / d * 3, z: player.position.z + dx / d * 3 }); // three metres to the side
  const flee = { x: dx / d, z: dz / d };
  let maxAir = 0;
  step(b.enemies, player, 150, DT, () => {
    // Keep backing away so the sentry never gets close enough to zap.
    place(player, { x: player.position.x + flee.x * 9 * DT, z: player.position.z + flee.z * 9 * DT });
    maxAir = Math.max(maxAir, b.enemies.boltsInAir);
  });
  assert.equal(player.hits.length, 0, 'a strafing player is missed');
  assert.equal(maxAir, 1);
  assert.equal(b.enemies.boltsInAir, 0, 'the bolt expired after its range');
  assert.equal(named(b.events, 'bolt').length, 1, 'and the cooldown held');
});

test('Hard: a bolt is stopped by blocked line of sight, and a sentry with no line of sight never fires', () => {
  const hard = difficultyById('hard');
  let wall = false;
  const b = build(flat(hard.sentries, 250, { lineOfSight: () => !wall }), true, hard);
  const player = stubPlayer(FAR, FAR);
  duel(b, player, () => named(b.events, 'bolt').length > 0, 600);
  assert.equal(b.enemies.boltsInAir, 1);
  wall = true;
  step(b.enemies, player, 1);
  assert.equal(b.enemies.boltsInAir, 0, 'the bolt dies at the wall');
  step(b.enemies, player, 300);
  assert.equal(player.hits.length, 0);
  assert.equal(named(b.events, 'bolt').length, 1);

  const c = build(flat(hard.sentries, 250, { lineOfSight: () => false }), true, hard);
  const hidden = stubPlayer(FAR, FAR);
  duel(c, hidden, () => false, 600);
  assert.equal(named(c.events, 'bolt').length, 0);
  assert.equal(hidden.hits.length, 0);
});

test('ranged fire: Easy and Normal never fire; Hard keeps its cooldown; Nightmare never has more than a few bolts in flight', () => {
  for (const id of ['easy', 'normal']) {
    const diff = difficultyById(id);
    const b = build(flat(diff.sentries), true, diff);
    const player = stubPlayer(FAR, FAR);
    duel(b, player, () => false, 900);
    assert.equal(b.enemies.list[0].state, 'chase');
    assert.equal(named(b.events, 'bolt').length, 0, `${id} fired a bolt`);
    assert.equal(b.enemies.boltsInAir, 0);
  }

  const hard = difficultyById('hard');
  const h = build(flat(hard.sentries), true, hard);
  const runner = stubPlayer(FAR, FAR);
  const times = [];
  let seen = 0;
  duel(h, runner, () => false, 1200, (n) => {
    runner.hp = CFG.PLAYER.MAX_HP;
    const count = named(h.events, 'bolt').length;
    if (count > seen) { seen = count; times.push(n * DT); }
  });
  assert.ok(times.length >= 3, `only ${times.length} bolts in 20 s`);
  for (let i = 1; i < times.length; i += 1) assert.ok(times[i] - times[i - 1] >= 3.5, `bolts ${(times[i] - times[i - 1]).toFixed(2)} s apart`);

  // Every Nightmare sentry provoked at once, all with a clear shot.
  const night = difficultyById('nightmare');
  const n = build(flat(night.sentries, 14), true, night);
  const target = stubPlayer(32, 0);
  target.position.y = 10;
  for (const s of n.enemies.list) n.enemies.hit(s.id, 1, { fromX: 32, fromZ: 0 });
  let most = 0;
  step(n.enemies, target, 900, DT, () => {
    target.hp = CFG.PLAYER.MAX_HP;
    place(target, { x: target.position.x + 7 * DT, z: 0 }); // back away so it stays a firefight
    most = Math.max(most, n.enemies.boltsInAir);
  });
  assert.ok(named(n.events, 'bolt').length >= 4, `only ${named(n.events, 'bolt').length} bolts from a whole pack`);
  assert.ok(most >= 2 && most <= 4, `${most} bolts in the air at once`);
});

// ---- replacement: never where the player can see it ----

/** Eight routes low on the island and six higher up, so there is always somewhere to arrive. */
const islandRoutes = () => [...spreadRoutes(8, 80), ...spreadRoutes(6, 36)];

/** What the contract demands of a spawn, checked independently of the module's own helper. */
function assertHiddenSpawn(e, player, world, stats) {
  const dx = e.x - player.position.x, dz = e.z - player.position.z, d = Math.hypot(dx, dz);
  assert.ok(d >= RESPAWN.MIN_DISTANCE, `a sentry arrived ${d.toFixed(1)} m from the player`);
  const yaw = Number.isFinite(player.camYaw) ? player.camYaw : player.yaw;
  const off = angleBetween(yaw, yawTo(dx, dz));
  const outside = off > RESPAWN.VIEW_HALF_ANGLE;
  const y = world.heightAt(e.x, e.z) + 1.6;
  const blocked = !world.lineOfSight(player.position.x, player.position.y + 1.6, player.position.z, e.x, y, e.z);
  assert.ok(outside || blocked, `a sentry arrived in plain view: ${off.toFixed(2)} rad off the view direction at ${d.toFixed(1)} m`);
  const depth = world.seaLevel - world.heightAt(e.x, e.z);
  assert.ok(depth <= 0.2, `a sentry arrived in ${depth.toFixed(2)} m of water`);
  let onRoute = Infinity;
  for (const r of world.patrolRoutes) onRoute = Math.min(onRoute, distToRoute(r, e.x, e.z));
  assert.ok(onRoute < 0.01, 'a sentry arrived off the patrol routes');
  stats.count += 1;
  stats.minDist = Math.min(stats.minDist, d);
  stats.minOff = Math.min(stats.minOff, outside ? off : Infinity);
  if (!outside) stats.occludedOnly += 1; else if (blocked) stats.both += 1; else stats.coneOnly += 1;
}
const newStats = () => ({ count: 0, minDist: Infinity, minOff: Infinity, occludedOnly: 0, coneOnly: 0, both: 0 });
const report = [];

/** A long run: the player roams and looks around while sentries are destroyed again and again. */
function siege(label, diffId, overrides, frames, opts = {}) {
  const diff = difficultyById(diffId);
  const b = build({ patrolRoutes: islandRoutes(), ...overrides }, true, diff);
  const player = stubPlayer(0, 50, { camYaw: 0 });
  const stats = newStats();
  const ids = new Set(b.enemies.list.map((s) => s.id));
  let top = Math.max(...ids);
  b.ctx.bus.on('sentry-respawn', (e) => {
    assertHiddenSpawn(e, player, b.world, stats);
    const fresh = b.enemies.list.filter((s) => !ids.has(s.id));
    assert.equal(fresh.length, 1, 'exactly one new sentry per event');
    const s = fresh[0];
    assert.ok(s.id > top, 'ids are never reused');
    top = s.id; ids.add(s.id);
    assert.equal(s.state, 'patrol');
    assert.equal(s.detection, 0);
    assert.equal(s.hp, s.maxHp);
    assert.ok(hdist(s.position, e) < 1e-6);
  });
  let t = 0, killed = 0, most = 0;
  step(b.enemies, player, frames, DT, (i) => {
    t += DT;
    const r = 52 + 22 * Math.sin(t * 0.13), a = t * 0.05 + 0.6 * Math.sin(t * 0.31);
    place(player, { x: Math.cos(a) * r, z: Math.sin(a) * r });
    player.position.y = b.world.heightAt(player.position.x, player.position.z);
    player.camYaw = opts.yaw ? opts.yaw(t, player) : t * 0.4 + Math.sin(t * 0.9);
    player.hp = CFG.PLAYER.MAX_HP;
    player.noise = 0.5;
    if (opts.each) opts.each(i, b, player);
    if (opts.killEvery && i % opts.killEvery === 0) {
      const living = alive(b.enemies.list);
      if (living.length > (opts.keep || 0)) { kill(b.enemies, living[(i / opts.killEvery) % living.length | 0], player.position); killed += 1; }
    }
    most = Math.max(most, b.enemies.list.length);
    assert.ok(b.enemies.aliveCount <= diff.sentries, 'never more sentries than the difficulty starts with');
  });
  assert.equal(named(b.events, 'sentry-respawn').length, stats.count);
  assert.equal(b.enemies.kills, killed);
  assert.equal(b.enemies.targets().length, b.enemies.aliveCount);
  for (const s of b.enemies.list) assert.ok(Number.isFinite(s.position.x + s.position.y + s.position.z));
  report.push(`${label}: ${stats.count} arrivals checked, nearest ${stats.minDist.toFixed(1)} m, ` +
    `${stats.coneOnly + stats.both} outside the view cone (closest to its edge ${Number.isFinite(stats.minOff) ? stats.minOff.toFixed(2) : '-'} rad), ` +
    `${stats.occludedOnly} inside the cone but hidden, ${killed} kills, list peaked at ${most} slots`);
  return { b, stats, killed, player };
}

test('Nightmare, open sightlines: every replacement arrives far away and outside the view cone', () => {
  const { stats, b } = siege('Nightmare, lineOfSight always true', 'nightmare', {}, 12000, { killEvery: 150, keep: 2 });
  assert.ok(stats.count >= 25, `only ${stats.count} replacements arrived in 200 s`);
  assert.equal(stats.occludedOnly, 0, 'with nothing to hide behind, only the view cone can allow a spawn');
  assert.ok(stats.minOff > RESPAWN.VIEW_HALF_ANGLE);
  b.enemies.dispose();
});

test('Nightmare, a ridge that hides part of the island: arrivals are outside the cone or behind the ridge', () => {
  // The peak blocks any sightline that passes within 22 m of the island's centre.
  const ridge = (ax, ay, az, bx, by, bz) => {
    const ex = bx - ax, ez = bz - az, l2 = ex * ex + ez * ez;
    const t = l2 > 1e-9 ? Math.max(0, Math.min(1, (-ax * ex - az * ez) / l2)) : 0;
    return Math.hypot(ax + ex * t, az + ez * t) >= 22;
  };
  // The player mostly watches the middle of the island, so what is in view is largely what is hidden.
  const yaw = (t, p) => yawTo(-p.position.x, -p.position.z) + 0.5 * Math.sin(t * 0.7);
  const { stats, b } = siege('Nightmare, ridge blocks sightlines', 'nightmare', { lineOfSight: ridge }, 12000, { killEvery: 150, keep: 2, yaw });
  assert.ok(stats.count >= 25, `only ${stats.count} replacements arrived in 200 s`);
  assert.ok(stats.occludedOnly >= 3, `only ${stats.occludedOnly} arrivals used the ridge for cover`);
  b.enemies.dispose();
});

test('Nightmare: the island refills to minAlive within a bounded time, one arrival per respawnSeconds', () => {
  const night = difficultyById('nightmare');
  const b = build({ patrolRoutes: islandRoutes() }, true, night);
  const player = stubPlayer(0, 60, { camYaw: 0 }); // on the south shore looking north across the island
  const stats = newStats();
  b.ctx.bus.on('sentry-respawn', (e) => assertHiddenSpawn(e, player, b.world, stats));
  const doomed = alive(b.enemies.list).slice(0, night.sentries - night.minAlive + 4);
  for (const s of doomed) kill(b.enemies, s);
  assert.equal(b.enemies.aliveCount, night.minAlive - 4);
  step(b.enemies, player, Math.round((night.respawnSeconds - 0.5) / DT), DT, () => { player.hp = CFG.PLAYER.MAX_HP; });
  assert.equal(stats.count, 0, 'the first replacement waits respawnSeconds');
  const times = [];
  let t = night.respawnSeconds - 0.5;
  const limit = 4 * night.respawnSeconds + 3;
  while (b.enemies.aliveCount < night.minAlive && t < limit + 10) {
    step(b.enemies, player, 1); t += DT; player.hp = CFG.PLAYER.MAX_HP;
    if (stats.count > times.length) times.push(t);
  }
  assert.ok(b.enemies.aliveCount >= night.minAlive, 'never refilled');
  assert.ok(t <= limit, `took ${t.toFixed(1)} s to replace four sentries`);
  assert.equal(stats.count, 4);
  for (let i = 1; i < times.length; i += 1) assert.ok(times[i] - times[i - 1] >= night.respawnSeconds - 0.05, 'arrivals are paced');
  step(b.enemies, player, 1200, DT, () => { player.hp = CFG.PLAYER.MAX_HP; });
  assert.equal(stats.count, 4, 'no more arrive once minAlive is met');
  assert.ok(b.enemies.aliveCount >= night.minAlive);
  report.push(`Nightmare refill: four replacements at ${times.map((x) => x.toFixed(1)).join(', ')} s, nearest ${stats.minDist.toFixed(1)} m`);
});

test('no valid spawn point means no spawn, however long the wait; the rule is never relaxed', () => {
  const night = difficultyById('nightmare');
  const wipe = (b) => { for (const s of alive(b.enemies.list)) kill(b.enemies, s); };

  // 1. Every route is within MIN_DISTANCE of the player.
  const near = build({ patrolRoutes: spreadRoutes(8, 26) }, true, night);
  const centre = stubPlayer(0, 0, { camYaw: 0 });
  wipe(near);
  let turn = 0;
  step(near.enemies, centre, 3600, DT, () => { turn += DT; centre.camYaw = turn * 2; });
  assert.equal(named(near.events, 'sentry-respawn').length, 0);
  assert.equal(near.enemies.aliveCount, 0);

  // 2. Far enough, but the whole island is in front of the player with open sightlines.
  const watched = build({ patrolRoutes: islandRoutes() }, true, night);
  const boat = stubPlayer(200, 0, { camYaw: Math.PI / 2 }); // yaw PI/2 faces -X: toward the island
  wipe(watched);
  step(watched.enemies, boat, 3600);
  assert.equal(named(watched.events, 'sentry-respawn').length, 0, 'nothing arrives while the player watches the island');
  assert.equal(watched.enemies.aliveCount, 0);
  // ...and the moment they look away, the wait ends (so it really was the view that held it back).
  boat.camYaw = -Math.PI / 2;
  step(watched.enemies, boat, 90);
  assert.equal(named(watched.events, 'sentry-respawn').length, 1);
  boat.camYaw = Math.PI / 2;
  step(watched.enemies, boat, 1800);
  assert.equal(named(watched.events, 'sentry-respawn').length, 1);

  // 3. Same, with camYaw undefined: player.yaw is used instead.
  const legacy = build({ patrolRoutes: islandRoutes() }, true, night);
  const old = stubPlayer(200, 0, { yaw: Math.PI / 2 });
  wipe(legacy);
  step(legacy.enemies, old, 1800);
  assert.equal(named(legacy.events, 'sentry-respawn').length, 0);
  old.yaw = -Math.PI / 2;
  step(legacy.enemies, old, 90);
  assert.equal(named(legacy.events, 'sentry-respawn').length, 1);

  // 4. The sea has taken every route.
  const flooded = build({ patrolRoutes: islandRoutes() }, true, night);
  const swimmer = stubPlayer(FAR, FAR, { camYaw: 0 });
  flooded.world.seaLevel = 28;
  step(flooded.enemies, swimmer, 3600);
  assert.equal(flooded.enemies.aliveCount, 0);
  assert.equal(named(flooded.events, 'sentry-shorted').length, night.sentries);
  assert.equal(named(flooded.events, 'sentry-respawn').length, 0, 'nothing arrives on a drowned island');
  assert.equal(flooded.enemies.kills, 0);
});

test('Easy and Normal never replace a sentry', () => {
  for (const id of ['easy', 'normal']) {
    const diff = difficultyById(id);
    const b = build({ patrolRoutes: islandRoutes() }, true, diff);
    const player = stubPlayer(FAR, FAR, { camYaw: 0 });
    for (const s of alive(b.enemies.list)) kill(b.enemies, s);
    step(b.enemies, player, 3600);
    assert.equal(named(b.events, 'sentry-respawn').length, 0);
    assert.equal(b.enemies.aliveCount, 0);
    assert.equal(b.enemies.kills, diff.sentries);
    assert.equal(b.enemies.list.length, diff.sentries);
  }
});

test('Hard: sentries lost to the tide are replaced on the same terms, on ground that is still dry', () => {
  const hard = difficultyById('hard');
  let rise = null;
  const { b, stats } = siege('Hard, tide shorts the lowland sentries', 'hard', {}, 6000, {
    each: (i, ctx) => { if (i === 0) { ctx.world.seaLevel = 11.5; rise = ctx.enemies.aliveCount; } }
  });
  assert.equal(rise, hard.sentries);
  const shorted = named(b.events, 'sentry-shorted').length;
  assert.ok(shorted >= 8, `${shorted} sentries shorted`);
  assert.ok(hard.sentries - shorted < hard.minAlive, 'the tide took the island below minAlive');
  assert.equal(b.enemies.kills, 0);
  assert.equal(stats.count, hard.minAlive - (hard.sentries - shorted), 'exactly the shortfall was replaced');
  assert.ok(b.enemies.aliveCount >= hard.minAlive);
  for (const e of named(b.events, 'sentry-respawn')) assert.ok(Math.hypot(e.x, e.z) < 60, 'replacements arrive on the high routes');
});

test('canSpawnAt on hand-picked points', () => {
  // Anything west of x = -50 is hidden behind a ridge; everything else is in the open.
  const b = build({ patrolRoutes: islandRoutes(), lineOfSight: (ax, ay, az, bx) => !(bx < -50) }, true, 'nightmare');
  const can = b.enemies.canSpawnAt;
  const player = stubPlayer(0, 0, { camYaw: 0 }); // at the centre, looking toward -Z
  assert.equal(can(0, -60, player), false, 'in front and visible');
  assert.equal(can(-55, -60, player), true, 'in front but hidden by the ridge');
  assert.equal(can(30, -60, player), false, 'in front, off to the side, visible');
  assert.equal(can(0, 60, player), true, 'behind');
  assert.equal(can(60, 30, player), true, 'behind and to the side');
  assert.equal(can(0, 30, player), false, 'behind but too close');
  assert.equal(can(0, RESPAWN.MIN_DISTANCE - 0.5, player), false, 'just inside the minimum distance');
  assert.equal(can(0, RESPAWN.MIN_DISTANCE + 0.5, player), true, 'just outside it');
  assert.equal(can(0, 115, player), false, 'behind, far, but under water');
  // The edge of the cone: 1.25 rad either side of the view direction.
  const at = (ang, d) => [-Math.sin(ang) * d, -Math.cos(ang) * d];
  assert.equal(can(...at(-(RESPAWN.VIEW_HALF_ANGLE - 0.05), 60), player), false, 'just inside the cone, in the open');
  assert.equal(can(...at(RESPAWN.VIEW_HALF_ANGLE - 0.05, 60), player), true, 'just inside the cone on the ridge side: hidden');
  assert.equal(can(...at(-(RESPAWN.VIEW_HALF_ANGLE + 0.2), 60), player), true, 'clearly outside the cone, in the open');
  // Turning round swaps front and back.
  player.camYaw = Math.PI;
  assert.equal(can(0, 60, player), false);
  assert.equal(can(0, -60, player), true);
  // No camYaw: yaw decides.
  const plain = stubPlayer(0, 0, { yaw: Math.PI });
  assert.equal(can(0, 60, plain), false);
  assert.equal(can(0, -60, plain), true);
  // The tide: (0, 60) stands 13.8 m high.
  player.camYaw = 0;
  b.world.seaLevel = 13.9;
  assert.equal(can(0, 60, player), true, '0.1 m of water is still dry enough');
  b.world.seaLevel = 14.1;
  assert.equal(can(0, 60, player), false, '0.3 m of water is not');
  b.world.seaLevel = 0;
  // Nothing to check against: refuse.
  assert.equal(can(0, 60, null), false);
  assert.equal(can(NaN, 60, player), false);
  assert.equal(named(b.events, 'sentry-respawn').length, 0, 'the helper is pure');
});

test('setOptions hides and shows the vision cones', () => {
  const b = build();
  const cones = b.ctx.scene.getObjectByName('sentry-cones');
  assert.equal(cones.visible, true);
  b.enemies.setOptions({ cones: false });
  assert.equal(cones.visible, false);
  step(b.enemies, stubPlayer(FAR, FAR), 5);
  assert.equal(cones.visible, false);
  b.enemies.setOptions({});
  b.enemies.setOptions();
  assert.equal(cones.visible, false);
  b.enemies.setOptions({ cones: true });
  assert.equal(cones.visible, true);
});

test('Nightmare at dt = 0.05 with shooting, stuns and replacements: finite, bounded, inside the draw-call budget', () => {
  const night = difficultyById('nightmare');
  const b = build({ patrolRoutes: islandRoutes() }, true, night);
  const player = stubPlayer(40, 0, { noise: 1, camYaw: 0 });
  const stats = newStats();
  b.ctx.bus.on('sentry-respawn', (e) => assertHiddenSpawn(e, player, b.world, stats));
  let ang = 0, most = 0;
  step(b.enemies, player, 2400, 0.05, (i) => {
    ang += 0.012;
    place(player, { x: Math.cos(ang) * 55, z: Math.sin(ang) * 55 });
    player.camYaw = ang * 3;
    player.hp = CFG.PLAYER.MAX_HP;
    if (i % 40 === 0) { const t = b.enemies.targets(); if (t.length > 3) b.enemies.hit(t[i % t.length].id, 400, { weak: true, fromX: player.position.x, fromZ: player.position.z }); }
    if (i % 25 === 0) b.enemies.hear(player.position.x, player.position.z, 48);
    if (i === 700) b.enemies.stunNear(player.position.x, player.position.z, 30, 2);
    most = Math.max(most, b.enemies.boltsInAir);
    for (const s of b.enemies.list) {
      assert.ok(Number.isFinite(s.position.x) && Number.isFinite(s.position.y) && Number.isFinite(s.position.z) && Number.isFinite(s.yaw));
      assert.ok(Math.hypot(s.position.x, s.position.z) < CFG.WORLD_RADIUS);
    }
  });
  assert.ok(stats.count >= 5, `${stats.count} replacements`);
  assert.ok(b.enemies.kills >= 10);
  assert.ok(most <= 4);
  let draws = 0, lights = 0;
  b.ctx.scene.traverse((o) => { if (o.isMesh) draws += 1; if (o.isLight) lights += 1; });
  assert.ok(draws <= 16, `${draws} draw calls`);
  assert.equal(lights, 0);
  report.push(`Nightmare at dt 0.05: ${stats.count} arrivals checked, nearest ${stats.minDist.toFixed(1)} m, ${draws} draw calls`);
  b.enemies.dispose();
  assert.equal(countObjects(b.ctx.scene), 0);
  assert.deepEqual(b.enemies.hit(1, 10, {}), { killed: false, hp: 0 });
  assert.equal(b.enemies.hear(0, 0, 100), 0);
});

test('dispose leaves the scene empty', () => {
  const b = build();
  const player = stubPlayer(FAR, FAR);
  assert.ok(countObjects(b.ctx.scene) > 0);
  step(b.enemies, player, 60);
  b.enemies.dispose();
  assert.equal(b.ctx.scene.children.length, 0);
  assert.equal(countObjects(b.ctx.scene), 0);
  b.enemies.dispose();
  b.enemies.update(DT, player, 0);
});

process.stdout.write(`\nReplacement rule, measured:\n${report.map((r) => `  ${r}`).join('\n')}\n`);
process.stdout.write(`\n${passed} tests passed, ${frames} frames stepped\n`);
