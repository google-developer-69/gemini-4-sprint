// Run from the tidebreak folder: node tests/enemies.test.mjs
import assert from 'node:assert/strict';
import { CFG } from '../src/config.js';
import { createEnemies } from '../src/enemies.js';
import { stubWorld, stubPlayer, makeCtx, countObjects } from './stubs.mjs';

const S = CFG.SENTRY;
const DT = 1 / 60;
const FAR = 1000;
let frames = 0;
let passed = 0;

function test(name, fn) {
  fn();
  passed += 1;
  process.stdout.write(`ok  ${name}\n`);
}

/** Eight small square loops on a wide ring, so sentry 0 can be tested with nobody else nearby. */
function spreadRoutes() {
  return Array.from({ length: S.COUNT }, (_, i) => {
    const a = (i / S.COUNT) * Math.PI * 2, cx = Math.cos(a) * 80, cz = Math.sin(a) * 80;
    return [[-5, -5], [5, -5], [5, 5], [-5, 5]].map(([x, z]) => ({ x: cx + x, z: cz + z }));
  });
}

function build(overrides = {}, spread = true) {
  const ctx = makeCtx();
  const world = stubWorld({ ...(spread ? { patrolRoutes: spreadRoutes() } : {}), ...overrides });
  const enemies = createEnemies({ scene: ctx.scene, world, rng: ctx.rng, bus: ctx.bus });
  return { ctx, world, enemies, events: ctx.events };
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
  assert.ok(seconds > S.DETECT_SECONDS * 0.5 && seconds < S.DETECT_SECONDS * 2,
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
  for (const h of player.hits) assert.equal(h.amount, S.ZAP_DAMAGE);
  assert.equal(player.hp, Math.max(0, CFG.PLAYER.MAX_HP - S.ZAP_DAMAGE * player.hits.length));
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

process.stdout.write(`\n${passed} tests passed, ${frames} frames stepped\n`);
