// Character tests. Run from the tidebreak folder: node tests/character.test.mjs
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CFG, PALETTE, LOOKS, DEFAULT_LOOK, normaliseLook } from '../src/config.js';
import { createCharacter, strideLength } from '../src/character.js';

const P = CFG.PLAYER;
const DT = 1 / 60;
const MAX_MESHES = 40, MAX_TRIS = 70000;          // the Version 4 budget for the whole character
let passed = 0, frames = 0;

const slow = [];
function test(name, fn) {
  const t0 = Date.now();
  fn();
  passed += 1;
  if (Date.now() - t0 > 4000) slow.push(`${((Date.now() - t0) / 1000).toFixed(1)} s  ${name}`);
  process.stdout.write(`ok  ${name}\n`);
}
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: got ${a}, wanted ${b} +/- ${tol}`);
const ids = (key) => LOOKS[key].map((o) => o.id);
const meshesOf = (ch) => { const list = []; ch.group.traverse((o) => { if (o.isMesh) list.push(o); }); return list; };
const countObjects = (ch) => { let n = 0; ch.group.traverse(() => { n += 1; }); return n; };

/** World bounds of the visible meshes, optionally only those whose name passes the filter. */
function bounds(ch, filter) {
  ch.group.updateMatrixWorld(true);
  const box = new THREE.Box3(), v = new THREE.Vector3();
  for (const m of meshesOf(ch)) {
    if (!m.visible || (filter && !filter(m.name))) continue;
    const pos = m.geometry.attributes.position;
    for (let i = 0; i < pos.count; i += 1) box.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld));
  }
  return box;
}
const size = (box) => box.getSize(new THREE.Vector3());
const stats = (ch) => {
  let tris = 0, calls = 0;
  for (const m of meshesOf(ch)) { if (m.visible) calls += 1; tris += m.geometry.index.count / 3; }
  return { tris, calls, meshes: meshesOf(ch).length };
};

function assertFinite(ch, label) {
  ch.group.traverse((o) => {
    const ok = [o.position.x, o.position.y, o.position.z, o.rotation.x, o.rotation.y, o.rotation.z, o.scale.x, o.scale.y, o.scale.z].every(Number.isFinite);
    assert.ok(ok, `${label}: ${o.name || o.type} has a transform that is not finite`);
  });
}
function run(ch, n, pose, each) {
  for (let i = 0; i < n; i += 1) {
    const q = typeof pose === 'function' ? pose(i) : pose;
    ch.update(DT, q);
    frames += 1;
    if (each) each(i, q);
  }
}
const knee = (ch, side = 'L') => -ch.joints[`leg${side}`].knee.rotation.x;   // flexion in radians, 0 = straight

/** Outward-facing, closed pieces give every mesh a positive signed volume. */
function signedVolume(mesh) {
  const pos = mesh.geometry.attributes.position, idx = mesh.geometry.index.array;
  const c = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3();
  mesh.geometry.computeBoundingBox();
  mesh.geometry.boundingBox.getCenter(c);
  let vol = 0;
  for (let i = 0; i < idx.length; i += 3) {
    a.fromBufferAttribute(pos, idx[i]).sub(c); b.fromBufferAttribute(pos, idx[i + 1]).sub(c); d.fromBufferAttribute(pos, idx[i + 2]).sub(c);
    vol += a.dot(b.cross(d)) / 6;
  }
  return vol;
}

test('builds every body x hair x outfit inside the budget, facing outwards, with shadows', () => {
  let built = 0, maxTris = 0, maxCalls = 0, worst = '';
  for (const body of ids('body')) for (const hair of ids('hair')) for (const outfit of ids('outfit')) {
    const look = { body, hair, outfit, skin: ids('skin')[built % 6], hairColor: ids('hairColor')[built % 6], outfitColor: ids('outfitColor')[(built * 5) % 6] };
    const ch = createCharacter(look);
    assert.deepEqual(ch.look, { style: DEFAULT_LOOK.style, ...look });
    ch.setCarry(1);                                        // every pack part showing: the most draw calls
    run(ch, 3, {});
    const s = stats(ch), label = `${body}/${hair}/${outfit}`;
    assert.ok(s.calls <= MAX_MESHES, `${label}: ${s.calls} draw calls`);
    assert.ok(s.tris <= MAX_TRIS, `${label}: ${s.tris} triangles`);
    assert.ok(s.calls >= 17, `${label}: every body part has a mesh`);
    if (s.tris > maxTris) worst = label;
    maxTris = Math.max(maxTris, s.tris); maxCalls = Math.max(maxCalls, s.calls);
    const mats = new Set();
    for (const m of meshesOf(ch)) {
      mats.add(m.material);
      assert.equal(m.castShadow, true, `${label}: ${m.name} casts a shadow`);
      assert.equal(m.material.flatShading, false);
      const g = m.geometry;
      for (const key of ['position', 'normal', 'color', 'uv']) {
        assert.ok(g.attributes[key], `${label}: ${m.name} has ${key}`);
        assert.ok(g.attributes[key].array.every(Number.isFinite), `${label}: ${m.name} ${key} is finite`);
      }
      const nor = g.attributes.normal;
      for (let i = 0; i < nor.count; i += 97) near(Math.hypot(nor.getX(i), nor.getY(i), nor.getZ(i)), 1, 0.02, `${label}: ${m.name} unit normals`);
      assert.ok(signedVolume(m) > 0, `${label}: ${m.name} is inside out`);
    }
    assert.equal(mats.size, 1, 'one shared material');
    assertFinite(ch, label);
    const b = bounds(ch, (n) => !n.startsWith('pack'));
    assert.ok(b.min.y > -0.02 && b.min.y < 0.03, `${label}: feet on the ground, lowest point ${b.min.y}`);
    near((b.min.x + b.max.x) / 2, 0, 0.03, `${label}: centred`);
    ch.dispose();
    built += 1;
  }
  assert.equal(built, ids('body').length * ids('hair').length * ids('outfit').length);
  assert.ok(ids('hair').includes('high-ponytail') && ids('outfit').includes('runner'), 'the Version 4 options are in the list');
  const def = createCharacter();
  def.setCarry(1); run(def, 3, {});
  const ds = stats(def);
  def.dispose();
  process.stdout.write(`    ${built} looks, at most ${maxCalls} draw calls and ${maxTris} triangles (${worst}); the default look: ${ds.calls} draw calls, ${ds.tris} triangles\n`);
});

test('height is within 6% of CFG.PLAYER.HEIGHT; male and female differ in believable proportion', () => {
  const m = {};
  for (const body of ids('body')) {
    const ch = createCharacter({ body, hair: 'short', outfit: 'diver' });
    const all = bounds(ch, (n) => !n.startsWith('pack'));
    const h = all.max.y - all.min.y;
    assert.ok(Math.abs(h - P.HEIGHT) <= P.HEIGHT * 0.06, `${body} height ${h}`);
    near(ch.height, h, 0.04, `${body}: the reported height matches the mesh`);
    const head = size(bounds(ch, (n) => n === 'head'));
    const heads = h / head.y;
    assert.ok(heads > 6.6 && heads < 8, `${body} is ${heads.toFixed(2)} heads tall`);
    const chest = size(bounds(ch, (n) => n === 'chest')), pelvis = size(bounds(ch, (n) => n === 'pelvis'));
    const arms = size(bounds(ch, (n) => n.startsWith('upper')));
    const hand = bounds(ch, (n) => n.startsWith('hand')), hipY = ch.joints.hips.position.y;
    assert.ok(hand.min.y < hipY - 0.1 && hand.min.y > hipY - 0.42, `${body}: fingertips reach mid-thigh (${hand.min.y} vs hips ${hipY})`);
    near(hipY / h, 0.52, 0.03, `${body}: legs are about half the height`);
    m[body] = { h, shoulders: arms.x, chest: chest.x, hips: pelvis.x, ratio: arms.x / pelvis.x, limb: size(bounds(ch, (n) => n === 'upperL')).z, jaw: head.x };
    ch.dispose();
  }
  assert.ok(m.male.h > m.female.h + 0.03 && m.male.h < m.female.h + 0.15, `slight height difference: ${m.male.h} vs ${m.female.h}`);
  assert.ok(m.male.ratio > m.female.ratio + 0.12, `shoulder-to-hip ratio: male ${m.male.ratio.toFixed(3)}, female ${m.female.ratio.toFixed(3)}`);
  assert.ok(m.male.ratio < 1.75 && m.female.ratio > 1.1, 'no exaggeration either way');
  assert.ok(m.male.shoulders > m.female.shoulders + 0.03, 'broader shoulders');
  assert.ok(m.female.hips > m.male.hips, 'wider hips');
  assert.ok(m.male.limb > m.female.limb + 0.005, 'thicker limbs');
  process.stdout.write(`    male ${m.male.h.toFixed(3)} m, ratio ${m.male.ratio.toFixed(2)}; female ${m.female.h.toFixed(3)} m, ratio ${m.female.ratio.toFixed(2)}\n`);
});

test('every hair style has its own shape, and the right kind of shape', () => {
  const shape = {};
  for (const hair of ids('hair')) {
    const ch = createCharacter({ body: 'female', hair, outfit: 'diver' });
    const b = bounds(ch, (n) => n === 'head' || n.startsWith('hair'));
    const headTop = ch.joints.hips.position.y + 0;     // reference only
    shape[hair] = { b, s: size(b), swings: meshesOf(ch).some((m) => m.name === 'hair'), verts: meshesOf(ch).filter((m) => m.name === 'head' || m.name.startsWith('hair')).reduce((n, m) => n + m.geometry.attributes.position.count, 0), headTop };
    ch.dispose();
  }
  const list = ids('hair');
  for (let i = 0; i < list.length; i += 1) for (let j = i + 1; j < list.length; j += 1) {
    const a = shape[list[i]], b = shape[list[j]];
    const diff = Math.max(Math.abs(a.s.x - b.s.x), Math.abs(a.s.y - b.s.y), Math.abs(a.s.z - b.s.z), Math.abs(a.b.min.y - b.b.min.y), Math.abs(a.b.max.z - b.b.max.z));
    assert.ok(diff > 0.004, `${list[i]} and ${list[j]} have the same bounds`);
    assert.notEqual(a.verts, b.verts, `${list[i]} and ${list[j]} have the same mesh`);
  }
  const bald = shape.bald;
  assert.ok(shape.long.b.min.y < bald.b.min.y - 0.15, 'long hair falls well below the chin');
  assert.ok(shape.ponytail.b.max.z > bald.b.max.z + 0.04, 'the ponytail stands off the back of the head');
  assert.ok(shape.bun.b.max.y > bald.b.max.y + 0.05, 'the bun sits on top');
  assert.ok(shape.mohawk.b.max.y > shape.buzz.b.max.y + 0.02 && shape.mohawk.s.x < shape.curly.s.x, 'the mohawk is a tall narrow crest');
  assert.ok(shape.curly.s.x > shape.short.s.x + 0.02, 'curls add volume at the sides');
  assert.ok(shape.bob.b.min.y < shape.short.b.min.y - 0.02 && shape.bob.b.min.y > shape.long.b.min.y + 0.1, 'the bob ends between short and long');
  assert.ok(shape.buzz.s.y < shape.short.s.y, 'a buzz cut is closer to the scalp than short hair');
  assert.deepEqual(list.filter((h) => shape[h].swings).sort(), ['high-ponytail', 'long', 'ponytail'], 'long hair and the ponytails are the ones that sway');
  const high = shape['high-ponytail'];
  assert.ok(high.b.max.y > shape.ponytail.b.max.y + 0.03, 'the high ponytail rises above the crown before it falls');
  assert.ok(high.b.min.y < bald.b.min.y - 0.02, 'with strands and a tail that fall below the chin');
});

test('every outfit is its own silhouette, not a recolour', () => {
  const sig = {};
  for (const outfit of ids('outfit')) {
    const ch = createCharacter({ body: 'male', hair: 'bald', outfit });
    const b = bounds(ch, (n) => !n.startsWith('pack'));
    const part = (name) => size(bounds(ch, (n) => n === name));
    sig[outfit] = {
      names: meshesOf(ch).map((m) => m.name).sort().join(), verts: meshesOf(ch).reduce((n, m) => n + m.geometry.attributes.position.count, 0),
      s: size(b), chest: part('chest'), spine: part('spine'), thigh: part('thighL'), shin: part('shinL'), fore: part('foreL'), foot: part('footL'), upper: part('upperL')
    };
    // The two outfit colours both appear somewhere on the body.
    const want = LOOKS.outfitColor.find((o) => o.id === DEFAULT_LOOK.outfitColor);
    for (const hexColour of [want.primary, want.secondary]) {
      const c = new THREE.Color(hexColour);
      let found = false;
      for (const m of meshesOf(ch)) {
        const col = m.geometry.attributes.color;
        for (let i = 0; i < col.count && !found; i += 1) found = Math.abs(col.getX(i) - c.r) + Math.abs(col.getY(i) - c.g) + Math.abs(col.getZ(i) - c.b) < 1e-4;
      }
      assert.ok(found, `${outfit} uses outfit colour ${hexColour.toString(16)}`);
    }
    ch.dispose();
  }
  const list = ids('outfit');
  for (let i = 0; i < list.length; i += 1) for (let j = i + 1; j < list.length; j += 1) {
    const a = sig[list[i]], b = sig[list[j]];
    assert.notEqual(a.verts, b.verts, `${list[i]} and ${list[j]} are the same mesh`);
    let diff = 0;
    for (const key of ['s', 'chest', 'spine', 'thigh', 'shin', 'fore', 'foot', 'upper']) diff = Math.max(diff, Math.abs(a[key].x - b[key].x), Math.abs(a[key].y - b[key].y), Math.abs(a[key].z - b[key].z));
    assert.ok(diff > 0.012, `${list[i]} and ${list[j]} have the same bounds (${diff})`);
  }
  assert.ok(sig.drifter.names.includes('tailL') && sig.drifter.names.includes('tailR'), 'the drifter coat has tails');
  assert.ok(ids('outfit').filter((o) => o !== 'drifter').every((o) => !sig[o].names.includes('tail')));
  assert.ok(sig.street.chest.z > sig.diver.chest.z + 0.04, 'the hood sits behind the neck');
  assert.ok(sig.street.thigh.x > sig.diver.thigh.x + 0.02, 'joggers are looser than a wetsuit');
  assert.ok(sig.tactical.chest.z > sig.explorer.chest.z + 0.02, 'the vest is bulky');
  assert.ok(sig.islander.spine.y > sig.explorer.spine.y + 0.04, 'the tee hangs loose over the hips');
  assert.ok(sig.explorer.thigh.x > sig.drifter.thigh.x + 0.01, 'cargo pockets on the thighs');
  assert.ok(sig.tactical.shin.z > sig.drifter.shin.z + 0.01, 'knee pads and tall boots');
  assert.ok(sig.explorer.foot.x > sig.islander.foot.x + 0.005, 'boots are chunkier than sandals');
});

test('skin, hair and outfit colours come from LOOKS', () => {
  const has = (ch, name, hexColour) => {
    const c = new THREE.Color(hexColour), col = ch.group.getObjectByName(name).geometry.attributes.color;
    for (let i = 0; i < col.count; i += 1) if (Math.abs(col.getX(i) - c.r) + Math.abs(col.getY(i) - c.g) + Math.abs(col.getZ(i) - c.b) < 1e-4) return true;
    return false;
  };
  for (const skin of LOOKS.skin) for (const hc of LOOKS.hairColor) {
    const ch = createCharacter({ skin: skin.id, hairColor: hc.id, hair: 'ponytail', outfit: 'islander' });
    assert.ok(has(ch, 'head', skin.color) && has(ch, 'handL', skin.color) && has(ch, 'shinR', skin.color) && has(ch, 'foreR', skin.color), `${skin.id} skin on face, hands, bare legs and arms`);
    assert.ok(has(ch, 'head', hc.color) && has(ch, 'hair', hc.color), `${hc.id} hair`);
    ch.dispose();
  }
  for (const oc of LOOKS.outfitColor) {
    const ch = createCharacter({ outfit: 'explorer', outfitColor: oc.id });
    assert.ok(has(ch, 'chest', oc.primary) && has(ch, 'thighL', oc.secondary), `${oc.id}`);
    ch.dispose();
  }
});

test('invalid, partial and missing looks fall back through normaliseLook', () => {
  for (const bad of [undefined, null, 7, 'x', {}, { body: 'robot' }, { hair: null, outfit: 42, skin: 'green' }, { body: 'male' }]) {
    const ch = createCharacter(bad);
    assert.deepEqual(ch.look, normaliseLook(bad && typeof bad === 'object' ? bad : undefined));
    run(ch, 2, undefined);
    assertFinite(ch, 'fallback');
    ch.dispose();
  }
  const ch = createCharacter({ body: 'male', hair: 'bun' });
  ch.setLook({ outfit: 'diver' });
  assert.deepEqual(ch.look, { ...DEFAULT_LOOK, body: 'male', hair: 'bun', outfit: 'diver' }, 'a partial look changes only what it names');
  ch.setLook({ hair: 'nope' });
  assert.equal(ch.look.hair, DEFAULT_LOOK.hair, 'an unknown id falls back to the default');
  ch.setLook(null); ch.setLook(3);
  assert.equal(ch.look.body, 'male');
  ch.dispose();
});

test('setLook swaps meshes without leaking and keeps the animation going', () => {
  const ch = createCharacter(DEFAULT_LOOK);
  const baseline = countObjects(ch), baseStats = stats(ch);
  const live = new Set(), material = meshesOf(ch)[0].material;
  const watch = () => { for (const m of meshesOf(ch)) { if (!live.has(m.geometry)) { const g = m.geometry; live.add(g); g.addEventListener('dispose', () => live.delete(g)); } } };
  watch();
  const perLook = new Map();
  let k = 0;
  for (let i = 0; i < 50; i += 1) {
    const look = { body: ids('body')[i % 2], hair: ids('hair')[i % 9], outfit: ids('outfit')[i % 6], skin: ids('skin')[i % 6], hairColor: ids('hairColor')[(i * 5) % 6], outfitColor: ids('outfitColor')[i % 6] };
    ch.setLook(look);
    watch();
    run(ch, 5, { speed: 6, grounded: true });
    assert.deepEqual(ch.look, { style: DEFAULT_LOOK.style, ...look });
    assert.equal(live.size, meshesOf(ch).length, `swap ${i}: old geometries are freed`);
    assert.ok(meshesOf(ch).every((m) => m.material === material), 'the material is reused');
    const key = `${look.hair}/${look.outfit}`, n = countObjects(ch);
    if (perLook.has(key)) assert.equal(n, perLook.get(key), `${key} always builds the same number of objects`);
    perLook.set(key, n);
    assert.ok(n <= baseline + 4, `object count stays bounded: ${n}`);
    k += 1;
  }
  assert.equal(k, 50);
  ch.setLook(DEFAULT_LOOK);
  assert.equal(countObjects(ch), baseline, 'back to the first look, back to the first object count');
  assert.deepEqual(stats(ch), baseStats);

  // The pose carries across a change of look, including a change of body.
  const a = createCharacter({ body: 'female' });
  run(a, 40, { crouch: true });
  const bent = knee(a), hipFrac = a.joints.hips.position.y / a.height;
  assert.ok(bent > 1, `crouched: ${bent}`);
  a.setLook({ body: 'male', outfit: 'street', hair: 'mohawk' });
  near(knee(a), bent, 1e-9, 'joints keep their rotation through setLook');
  near(a.joints.hips.position.y / a.height, hipFrac, 0.01, 'hips keep their height in proportion');
  run(a, 1, { crouch: true });
  near(knee(a), bent, 0.08, 'and the next frame carries on from there');
  a.dispose(); ch.dispose();
  assert.equal(live.size, 0);
});

test('setCarry grows the backpack monotonically', () => {
  const ch = createCharacter();
  const measure = () => { const b = bounds(ch, (n) => n.startsWith('pack')); const s = size(b); return { vol: s.x * s.y * s.z, back: b.max.z, top: b.max.y, s }; };
  let last = null;
  const first = (ch.setCarry(0), measure());
  for (let w = 0; w <= 1.0001; w += 0.05) {
    ch.setCarry(w);
    const m = measure();
    if (last) {
      assert.ok(m.vol >= last.vol - 1e-9 && m.back >= last.back - 1e-9 && m.top >= last.top - 1e-9, `carry ${w.toFixed(2)} is not smaller than the step before`);
      assert.ok(m.vol > last.vol, `carry ${w.toFixed(2)} is bigger`);
    }
    last = m;
  }
  assert.ok(last.top > first.top + 0.08, `a full pack is taller: ${first.top} -> ${last.top}`);
  assert.ok(last.back > first.back + 0.2, `and sticks out further: ${first.back} -> ${last.back}`);
  assert.ok(first.s.y > 0.36 && first.s.y < 0.48 && first.s.z < 0.24 && first.s.x > 0.3 && first.s.x < 0.4, `empty, it is a full-size rucksack that is not yet bulging: ${first.s.toArray()}`);
  const names = (w) => { ch.setCarry(w); return meshesOf(ch).filter((m) => m.visible && m.name.startsWith('pack')).length; };
  assert.deepEqual([names(0), names(0.5), names(1)], [1, 2, 3], 'the bedroll and pouch appear as it fills');
  for (const bad of [NaN, -3, 9, undefined]) { ch.setCarry(bad); assertFinite(ch, 'bad carry'); }
  ch.setCarry(9);
  near(measure().vol, last.vol, 1e-9, 'carry is clamped to 1');
  ch.dispose();
});

test('idle: update() and update({}) breathe, shift weight and glance aside with planted feet', () => {
  for (const pose of [undefined, {}]) {
    const ch = createCharacter();
    let minYaw = 0, maxYaw = 0, minBreath = 9, maxBreath = 0, minSway = 0, maxSway = 0, maxKnee = 0, lowFoot = 9, highFoot = 0;
    const chest = ch.group.getObjectByName('chest');
    run(ch, 60 * 20, pose, (i) => {
      const yaw = ch.joints.head.rotation.y + ch.joints.neck.rotation.y;
      minYaw = Math.min(minYaw, yaw); maxYaw = Math.max(maxYaw, yaw);
      minBreath = Math.min(minBreath, chest.scale.z); maxBreath = Math.max(maxBreath, chest.scale.z);
      minSway = Math.min(minSway, ch.joints.hips.position.x); maxSway = Math.max(maxSway, ch.joints.hips.position.x);
      maxKnee = Math.max(maxKnee, knee(ch, 'L'), knee(ch, 'R'));
      if (i % 40 === 0) { const f = bounds(ch, (n) => n.startsWith('foot')); lowFoot = Math.min(lowFoot, f.min.y); highFoot = Math.max(highFoot, f.min.y); }
    });
    assert.ok(maxYaw > 0.3 && minYaw < -0.3, `looks to both sides now and then: ${minYaw}..${maxYaw}`);
    assert.ok(maxYaw < 0.9 && minYaw > -0.9, 'without craning');
    assert.ok(maxBreath - minBreath > 0.01 && maxBreath - minBreath < 0.08, 'breathing is visible but subtle');
    assert.ok(maxSway - minSway > 0.01 && maxSway - minSway < 0.06, 'weight shifts a little');
    assert.ok(maxKnee < 0.4, `legs stay relaxed, not bent: ${maxKnee}`);
    assert.ok(lowFoot > -0.012 && highFoot < 0.012, `feet stay on the ground: ${lowFoot}..${highFoot}`);
    near(bounds(ch, (n) => !n.startsWith('pack') && !n.startsWith('hair')).max.y, ch.height, 0.05, 'standing tall');
    ch.dispose();
  }
});

test('gait: limbs oppose, knees and elbows bend, feet plant without sliding, the run leans and lifts', () => {
  const sample = (speed, extra = {}) => {
    const ch = createCharacter({ body: 'male' });
    const out = { kneeMax: 0, kneeMin: 9, elbowMax: 0, elbowMin: 9, oppose: 0, n: 0, slide: [], lean: 0, hipMin: 9, hipMax: 0, footLow: 9, kneeLift: 0, counter: 0 };
    const ankle = new THREE.Vector3(), prev = { L: null, R: null };
    run(ch, 40, { speed, ...extra });
    run(ch, 240, { speed, ...extra }, () => {
      const J = ch.joints;
      out.kneeMax = Math.max(out.kneeMax, knee(ch)); out.kneeMin = Math.min(out.kneeMin, knee(ch));
      out.elbowMax = Math.max(out.elbowMax, J.armL.elbow.rotation.x); out.elbowMin = Math.min(out.elbowMin, J.armL.elbow.rotation.x);
      // left arm against left leg, and against the right arm
      const legDiff = J.legL.hip.rotation.x - J.legR.hip.rotation.x, armDiff = J.armL.shoulder.rotation.x - J.armR.shoulder.rotation.x;
      if (Math.abs(legDiff) > 0.3) { out.n += 1; if (Math.sign(legDiff) !== Math.sign(armDiff)) out.oppose += 1; }
      out.counter = Math.max(out.counter, Math.abs(J.pelvis.rotation.y - (J.spine.rotation.y + J.chest.rotation.y + J.pelvis.rotation.y)));
      out.lean += -(J.pelvis.rotation.x + J.spine.rotation.x + J.chest.rotation.x) / 240;
      out.hipMin = Math.min(out.hipMin, J.hips.position.y); out.hipMax = Math.max(out.hipMax, J.hips.position.y);
      out.kneeLift = Math.max(out.kneeLift, J.legL.hip.rotation.x + J.pelvis.rotation.x);
      ch.group.updateMatrixWorld(true);
      for (const S of ['L', 'R']) {
        J[`leg${S}`].ankle.getWorldPosition(ankle);
        // a planted foot is low, and moves back under the body at the speed the body moves forward
        if (prev[S] && ankle.y < 0.105 && prev[S].y < 0.105 && Math.abs(ankle.z) < 0.22) out.slide.push((ankle.z - prev[S].z) / DT);
        prev[S] = ankle.clone();
      }
      out.footLow = Math.min(out.footLow, bounds(ch, (n) => n.startsWith('foot')).min.y);
    });
    ch.dispose();
    out.slide.sort((a, b) => a - b);
    out.plant = out.slide[Math.floor(out.slide.length / 2)];
    return out;
  };
  const walk = sample(1.6), jog = sample(P.WALK), sprint = sample(P.SPRINT), sneak = sample(P.CROUCH, { crouch: true });
  for (const [name, g, speed] of [['walk', walk, 1.6], ['jog', jog, P.WALK], ['sprint', sprint, P.SPRINT], ['crouch-walk', sneak, P.CROUCH]]) {
    assert.ok(g.kneeMax - g.kneeMin > 0.5, `${name}: knees bend and straighten (${g.kneeMin}..${g.kneeMax})`);
    assert.ok(g.n > 40 && g.oppose / g.n > 0.9, `${name}: arms oppose legs (${g.oppose}/${g.n})`);
    assert.ok(g.slide.length > 20, `${name}: feet touch down`);
    near(g.plant, speed, speed * 0.2, `${name}: a planted foot passes under the body at walking speed`);
    assert.ok(g.footLow > -0.035, `${name}: feet do not sink into the ground (${g.footLow})`);
    assert.ok(g.hipMax - g.hipMin > 0.01 && g.hipMax - g.hipMin < 0.12, `${name}: a little vertical bob (${g.hipMax - g.hipMin})`);
    assert.ok(g.counter > 0.08, `${name}: shoulders counter-rotate against the hips (${g.counter})`);
  }
  assert.ok(jog.elbowMax > 1.1 && walk.elbowMax < 0.9, 'elbows bend into a run');
  assert.ok(jog.elbowMax - jog.elbowMin > 0.2, 'and pump');
  assert.ok(sprint.lean > jog.lean + 0.08 && jog.lean > walk.lean + 0.03, `the run leans forward: ${walk.lean} ${jog.lean} ${sprint.lean}`);
  assert.ok(sprint.kneeLift > jog.kneeLift + 0.08 && jog.kneeLift > walk.kneeLift + 0.15, `higher knee lift the faster it goes: ${walk.kneeLift} ${jog.kneeLift} ${sprint.kneeLift}`);
  assert.ok(sneak.hipMax < walk.hipMin - 0.2, 'the crouch-walk stays low');
  assert.ok(strideLength(P.SPRINT) > strideLength(P.WALK) && strideLength(P.WALK) > strideLength(1.6), 'stride grows with speed');
  near(strideLength(P.WALK), 1.45, 1e-9, 'the walk stride the footsteps are paced by');
  assert.ok(strideLength(NaN) > 0 && strideLength(-5) > 0 && strideLength(3, 'swim') > 0 && strideLength(3, 'crouch') > 0);
});

test('a jump pose sequence bends, extends, tucks, reaches and absorbs', () => {
  const jump = (speed) => {
    const ch = createCharacter();
    run(ch, 60, { speed });
    const stand = { knee: Math.max(knee(ch, 'L'), knee(ch, 'R')), hips: ch.joints.hips.position.y, top: bounds(ch, (n) => n === 'head').max.y };
    const log = { stand };
    const both = () => ({ bent: Math.max(knee(ch, 'L'), knee(ch, 'R')), straight: Math.min(knee(ch, 'L'), knee(ch, 'R')), hips: ch.joints.hips.position.y,
      arm: Math.max(ch.joints.armL.shoulder.rotation.x, ch.joints.armR.shoulder.rotation.x), armBack: Math.min(ch.joints.armL.shoulder.rotation.x, ch.joints.armR.shoulder.rotation.x),
      split: Math.abs(ch.joints.legL.hip.rotation.x - ch.joints.legR.hip.rotation.x) });
    run(ch, 4, { speed, windup: true });                  // anticipation, still on the ground
    log.wind = both();
    let vy = P.JUMP, t = 0;
    log.push = null; log.apex = null; log.reach = null; log.maxKneeRate = 0; log.armUp = -9; log.armSplit = 0;
    let prevKnee = knee(ch);
    while (true) {                                         // flight, integrated exactly as the player does
      vy -= P.GRAVITY * DT; t += DT;
      ch.update(DT, { speed, grounded: false, vy }); frames += 1;
      log.maxKneeRate = Math.max(log.maxKneeRate, Math.abs(knee(ch) - prevKnee) / DT); prevKnee = knee(ch);
      if (!log.push && t >= 0.06) log.push = both();
      if (vy > 0) { const b = both(); log.armUp = Math.max(log.armUp, b.arm); log.armSplit = Math.max(log.armSplit, b.arm - b.armBack); }
      if (!log.apex && vy <= 0) log.apex = both();
      if (vy <= -P.JUMP + P.GRAVITY * DT) { log.reach = both(); break; }
    }
    log.air = t;
    log.land = { bent: 0, drop: 0 };
    run(ch, 30, { speed }, () => {
      log.maxKneeRate = Math.max(log.maxKneeRate, Math.abs(knee(ch) - prevKnee) / DT); prevKnee = knee(ch);
      log.land.bent = Math.max(log.land.bent, knee(ch, 'L'), knee(ch, 'R')); log.land.drop = Math.max(log.land.drop, stand.hips - ch.joints.hips.position.y);
    });
    run(ch, 50, { speed });
    log.after = both();
    assertFinite(ch, 'jump');
    ch.dispose();
    return log;
  };
  const s = jump(0);
  assert.ok(s.stand.knee < 0.35, `standing: ${s.stand.knee}`);
  assert.ok(s.wind.bent > s.stand.knee + 0.4 && s.stand.hips - s.wind.hips > 0.08, `anticipation crouch: knee ${s.wind.bent}, hips down ${s.stand.hips - s.wind.hips}`);
  assert.ok(s.wind.armBack < -0.5, `arms swing back: ${s.wind.armBack}`);
  assert.ok(s.push.bent < 0.45, `push-off extends the legs fully: ${s.push.bent}`);
  assert.ok(s.armUp > 1.5 && s.push.arm > s.wind.arm + 0.5, `arms drive up through the rise: ${s.armUp}`);
  assert.ok(s.apex.arm < s.armUp - 0.3 && s.reach.arm < 1, 'and come back down for the landing');
  assert.ok(s.apex.bent > 1.3, `tuck near the apex: ${s.apex.bent}`);
  assert.ok(s.reach.bent < 0.75 && s.reach.bent < s.apex.bent - 0.6, `legs reach for the ground: ${s.reach.bent}`);
  assert.ok(s.land.bent > s.reach.bent + 0.4 && s.land.drop > 0.12, `landing absorbs: knee ${s.land.bent}, hips down ${s.land.drop}`);
  near(s.after.bent, s.stand.knee, 0.03, 'then recovers');
  near(s.after.hips, s.stand.hips, 0.01, 'to standing height');
  assert.ok(s.wind.split < 0.02 && s.apex.split < 0.02 && s.reach.split < 0.02, 'a standing jump keeps the legs together');
  assert.ok(s.maxKneeRate < 45, `no popping: the knee never snaps faster than ${s.maxKneeRate.toFixed(1)} rad/s`);
  near(s.air, (2 * P.JUMP) / P.GRAVITY, 0.03, 'airtime is what CFG.PLAYER gives');

  const r = jump(P.WALK);
  assert.ok(r.apex.split > 0.6, `a running jump leads with one leg: ${r.apex.split}`);
  assert.ok(r.push.straight < 0.4, `the trailing leg pushes off straight: ${r.push.straight}`);
  assert.ok(r.armSplit > 1, `arms split too: ${r.armSplit}`);

  // A harder landing absorbs more; a step down barely at all.
  const landing = (fallSpeed) => {
    const ch = createCharacter();
    run(ch, 30, {});
    const hips = ch.joints.hips.position.y;
    run(ch, 12, { grounded: false, vy: -fallSpeed });
    let drop = 0, bent = 0;
    run(ch, 40, {}, () => { drop = Math.max(drop, hips - ch.joints.hips.position.y); bent = Math.max(bent, knee(ch)); });
    ch.dispose();
    return { drop, bent };
  };
  const soft = landing(1.5), normal = landing(7), hard = landing(13);
  assert.ok(soft.drop < 0.04, `a small step is not a landing: ${soft.drop}`);
  assert.ok(normal.drop > soft.drop + 0.1 && hard.drop > normal.drop + 0.08, `deeper with speed: ${soft.drop} ${normal.drop} ${hard.drop}`);
  assert.ok(hard.bent > normal.bent + 0.2 && hard.drop < 0.5, 'bounded');
});

test('crouch, swim, flinch, turn lean, carry posture and death each change the pose', () => {
  const settle = (pose, n = 90) => { const ch = createCharacter({ hair: 'long', outfit: 'drifter' }); run(ch, n, pose); return ch; };
  const top = (ch) => bounds(ch, (n) => n === 'head').max.y;
  const idle = settle({});
  const crouch = settle({ crouch: true });
  assert.ok(top(crouch) < top(idle) - 0.3, 'crouching is low');
  assert.ok(knee(crouch) > 1.2);
  const swim = settle({ swim: true, speed: P.SWIM, grounded: false });
  const sb = bounds(swim, (n) => !n.startsWith('pack') && !n.startsWith('tail')), s = size(sb);
  assert.ok(s.z > 1.3 && s.z > s.y * 1.6, `swimming is horizontal: ${s.z} long, ${s.y} tall`);
  const headPos = swim.joints.head.getWorldPosition(new THREE.Vector3());
  assert.ok(headPos.z < -0.4, 'head first, facing -Z');
  let armMin = 9, armMax = -9, kickMin = 9, kickMax = -9;
  run(swim, 240, (i) => ({ swim: true, speed: P.SWIM, grounded: false, phase: i * 0.05 }), () => {
    armMin = Math.min(armMin, swim.joints.armL.shoulder.rotation.x); armMax = Math.max(armMax, swim.joints.armL.shoulder.rotation.x);
    kickMin = Math.min(kickMin, swim.joints.legL.hip.rotation.x); kickMax = Math.max(kickMax, swim.joints.legL.hip.rotation.x);
  });
  assert.ok(armMax - armMin > 2.2, `a full stroke: ${armMin}..${armMax}`);
  assert.ok(kickMax - kickMin > 0.4, 'and a kick');
  const tread = settle({ swim: true, speed: 0, grounded: false });
  assert.ok(size(bounds(tread, (n) => n === 'chest')).y > size(bounds(swim, (n) => n === 'chest')).y + 0.08, 'treading water is upright');

  const calm = settle({ speed: P.WALK });
  const twist = (ch) => Math.abs(ch.joints.chest.rotation.y);
  const hit = settle({});
  run(hit, 4, { flinch: 1, flinchSide: -1 });
  assert.ok(hit.joints.chest.rotation.y < -0.25 && hit.joints.armL.elbow.rotation.x > idle.joints.armL.elbow.rotation.x + 0.5, 'a hit twists the chest and throws the arms up');
  run(hit, 40, {});
  assert.ok(twist(hit) < 0.02, 'and it passes');

  const left = settle({ speed: P.WALK, turn: 3 }), right = settle({ speed: P.WALK, turn: -3 });
  assert.ok(left.joints.body.rotation.z > 0.08 && right.joints.body.rotation.z < -0.08, 'leans into turns');
  near(calm.joints.body.rotation.z, 0, 1e-6, 'upright when going straight');

  const loaded = settle({ carry: 1 }), light = settle({ carry: 0 });
  const lean = (ch) => -(ch.joints.pelvis.rotation.x + ch.joints.spine.rotation.x + ch.joints.chest.rotation.x);
  assert.ok(lean(loaded) > lean(light) + 0.15, 'a heavy pack bends the back');
  assert.ok(loaded.joints.hips.position.y < light.joints.hips.position.y - 0.01, 'and lowers the stance');

  const dead = settle({ dead: true }, 120);
  assert.ok(top(dead) < 0.6, `down on the ground: ${top(dead)}`);

  // Hair and coat tails trail behind a run and settle when it stops.
  const runner = settle({ speed: P.SPRINT }, 60);
  assert.ok(runner.joints.hair.rotation.x < idle.joints.hair.rotation.x - 0.2, 'long hair streams back');
  assert.ok(runner.joints.tailL.rotation.x < -0.15 || runner.joints.tailR.rotation.x < -0.15, 'coat tails fly');
  run(runner, 120, {});
  near(runner.joints.hair.rotation.x, idle.joints.hair.rotation.x, 0.03, 'hair settles');
  near(runner.joints.tailL.rotation.x, idle.joints.tailL.rotation.x, 0.03, 'tails settle');
  for (const ch of [idle, crouch, swim, tread, calm, hit, left, right, loaded, light, dead, runner]) ch.dispose();
});

test('2,000+ frames of mixed poses stay finite, bounded and smooth', () => {
  const ch = createCharacter({ hair: 'long', outfit: 'drifter' });
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  let pose = {}, worst = 0;
  const prev = new Map();
  const tracked = [ch.joints.legL.knee, ch.joints.legR.knee, ch.joints.spine, ch.joints.chest, ch.joints.armL.elbow, ch.joints.armR.elbow, ch.joints.head];
  for (let i = 0; i < 3000; i += 1) {
    if (i % 45 === 0) {
      const air = rnd() < 0.3, swim = !air && rnd() < 0.2;
      pose = { speed: rnd() * 11, grounded: !air, vy: air ? (rnd() - 0.5) * 20 : 0, crouch: rnd() < 0.25, swim, windup: rnd() < 0.15, dead: rnd() < 0.05,
        turn: (rnd() - 0.5) * 12, carry: rnd(), flinch: rnd() < 0.2 ? rnd() : 0, flinchSide: rnd() < 0.5 ? -1 : 1, sprint: rnd() };
      if (rnd() < 0.3) pose = rnd() < 0.5 ? {} : { speed: NaN, vy: Infinity, phase: NaN, stride: -1, turn: NaN, carry: NaN, flinch: NaN };
      if (i % 450 === 0) ch.setLook({ hair: ids('hair')[(i / 450) % 9], outfit: ids('outfit')[(i / 450) % 6], body: ids('body')[(i / 450) % 2] });
    }
    const dt = [DT, 0.05, 1 / 144, 0, 0.1][i % 5 === 4 ? Math.floor(rnd() * 5) : 0];
    ch.setCarry(rnd());
    ch.update(dt, pose);
    frames += 1;
    assertFinite(ch, `frame ${i}`);
    for (const j of tracked) {
      assert.ok(Math.abs(j.rotation.x) < 3.2 && Math.abs(j.rotation.y) < 1.6 && Math.abs(j.rotation.z) < 1.6, `frame ${i}: ${j.name} rotation is in range`);
      if (dt === DT && prev.has(j)) worst = Math.max(worst, Math.abs(j.rotation.x - prev.get(j)) / DT);
      prev.set(j, j.rotation.x);
    }
    assert.ok(ch.joints.legL.knee.rotation.x <= 1e-9 && ch.joints.legR.knee.rotation.x <= 1e-9, 'knees never bend backwards');
    assert.ok(ch.joints.hips.position.y > 0.1 && ch.joints.hips.position.y < 1.1);
  }
  for (const bad of [NaN, -1, Infinity, undefined, 5]) ch.update(bad, pose);
  assertFinite(ch, 'bad dt');
  // The fastest intended move is the push-off out of a full crouch, about 1 rad in the first frame.
  assert.ok(worst < 90, `even switching pose at random, nothing teleports: ${worst.toFixed(1)} rad/s`);
  ch.dispose();
});

test('one physically based material: data textures with no document, a different finish per surface, freed on dispose', () => {
  assert.equal(typeof document, 'undefined', 'this test runs with no DOM at all');
  const ch = createCharacter();
  ch.setCarry(1);
  run(ch, 200, { aim: 1 });
  const material = meshesOf(ch)[0].material, tex = material.map, surf = material.roughnessMap;
  assert.ok(material.isMeshStandardMaterial && material.vertexColors, 'a physically based material');
  assert.ok(tex && tex.isDataTexture && surf && surf.isDataTexture, 'the textures are data textures, with no canvas behind them');
  assert.equal(material.metalnessMap, surf, 'roughness and metalness share one map');
  assert.equal(material.roughness, 1); assert.equal(material.metalness, 1);
  const S = tex.image.width;
  assert.equal(tex.image.data.length, S * S * 4); assert.equal(surf.image.data.length, S * S * 4);
  const row = (v) => { let sum = 0; const y = Math.floor(v * S); for (let x = 0; x < S; x += 1) sum += tex.image.data[(y * S + x) * 4]; return sum / S; };
  assert.equal(row(0.93), 255, 'plain surfaces sample pure white, so their colours are untouched');
  assert.ok(row(0.3) < 252 && row(0.3) > 215, `cloth band is a light weave: ${row(0.3)}`);
  assert.ok(row(0.72) < 250 && row(0.72) > 200, `hair band has streaks: ${row(0.72)}`);
  // UVs stay inside their bands, and what they sample differs from surface to surface.
  const at = (u, v, c) => surf.image.data[(Math.min(S - 1, Math.floor(v * S)) * S + (Math.floor((u % 1) * S) % S)) * 4 + c] / 255;
  const rough = new Map();
  const note = (name, value) => { const r = rough.get(name) || { min: 9, max: -9 }; r.min = Math.min(r.min, value); r.max = Math.max(r.max, value); rough.set(name, r); };
  let metal = 0, glossy = 0;
  for (const m of meshesOf(ch)) {
    const uv = m.geometry.attributes.uv;
    for (let i = 0; i < uv.count; i += 1) {
      const u = uv.getX(i), v = uv.getY(i);
      assert.ok(v >= 0 && v <= 0.94 && !(v > 0.6 && v < 0.655) && !(v > 0.79 && v < 0.92), `${m.name} uv ${v}`);
      note(m.name, at(u, v, 1));
      if (at(u, v, 2) > 0.5) metal += 1;
      if (at(u, v, 1) < 0.15) glossy += 1;
    }
  }
  const all = [...rough.values()];
  assert.ok(Math.min(...all.map((r) => r.min)) < 0.15 && Math.max(...all.map((r) => r.max)) > 0.88, 'from glossy eyes to matte cloth');
  assert.ok(rough.get('head').min < 0.15 && rough.get('head').max > 0.45, 'the head has wet eyes, soft skin and hair');
  assert.ok(rough.get('gun').min < 0.4 && metal > 100, 'metal parts are metallic');
  assert.ok(glossy > 50, 'eyes and the gun glow are glossy');
  assert.ok(rough.get('hair').max - rough.get('hair').min > 0.15, 'strands of hair vary in gloss');
  assert.ok(rough.get('chest').max > 0.85 && rough.get('thighL').min < 0.6, 'cloth is rougher than skin');
  ch.setLook({ outfit: 'street' });
  assert.ok(material.map === tex && material.roughnessMap === surf, 'a new look reuses the textures');
  const other = createCharacter();
  assert.equal(meshesOf(other)[0].material.map.image.data, tex.image.data, 'characters share the pixel data');
  assert.notEqual(meshesOf(other)[0].material.map, tex, 'but own their textures');
  let freed = 0;
  tex.addEventListener('dispose', () => { freed += 1; }); surf.addEventListener('dispose', () => { freed += 1; }); material.addEventListener('dispose', () => { freed += 1; });
  ch.dispose();
  assert.equal(freed, 3);
  run(other, 2, {});
  assert.ok(meshesOf(other)[0].material.map.image.data.length > 0, 'disposing one leaves the other whole');
  other.dispose();
  // A document that cannot make a canvas changes nothing: no canvas is ever asked for.
  globalThis.document = { createElement: () => { throw new Error('character.js must not touch the DOM'); } };
  try { const plain = createCharacter(); run(plain, 2, {}); assert.ok(meshesOf(plain)[0].material.map.isDataTexture); plain.dispose(); } finally { delete globalThis.document; }
});

test('dispose frees everything and leaves nothing behind', () => {
  const scene = new THREE.Scene();
  const ch = createCharacter({ hair: 'ponytail', outfit: 'drifter' });
  scene.add(ch.group);
  ch.setCarry(1);
  run(ch, 30, { speed: 6 });
  const geos = meshesOf(ch).map((m) => m.geometry), material = meshesOf(ch)[0].material;
  let freed = 0;
  for (const g of geos) g.addEventListener('dispose', () => { freed += 1; });
  material.addEventListener('dispose', () => { freed += 1; });
  assert.ok(geos.length >= 20);
  ch.dispose();
  assert.equal(freed, geos.length + 1, 'every geometry and the material');
  assert.equal(scene.children.length, 0, 'removed from its parent');
  assert.equal(ch.group.children.length, 0, 'nothing left in the group');
  ch.dispose(); ch.update(DT, {}); ch.setLook({ body: 'male' }); ch.setCarry(1);
  assert.equal(ch.group.children.length, 0, 'and nothing comes back');
});

// ---------- the pistol ----------
const V3 = () => new THREE.Vector3();
/** Where the gun is and where it points, in the character's own space (it stands at the origin, facing -Z). */
function gunState(ch) {
  ch.group.updateMatrixWorld(true);
  const dir = V3().set(0, 0, -1).transformDirection(ch.muzzle.matrixWorld);
  return {
    muzzle: ch.muzzle.getWorldPosition(V3()), dir, pitch: Math.asin(dir.y), yaw: Math.atan2(-dir.x, -dir.z),
    right: ch.joints.armR.wrist.getWorldPosition(V3()), left: ch.joints.armL.wrist.getWorldPosition(V3()),
    head: ch.joints.head.getWorldPosition(V3())
  };
}
const hasColour = (mesh, hexColour) => {
  const c = new THREE.Color(hexColour), col = mesh.geometry.attributes.color;
  for (let i = 0; i < col.count; i += 1) if (Math.abs(col.getX(i) - c.r) + Math.abs(col.getY(i) - c.g) + Math.abs(col.getZ(i) - c.b) < 1e-4) return true;
  return false;
};

test('the pistol exists on every look, holstered at idle, inside the budget when drawn', () => {
  let n = 0;
  for (const body of ids('body')) for (const outfit of ids('outfit')) {
    const ch = createCharacter({ body, outfit, hair: ids('hair')[n % 9] });
    const label = `${body}/${outfit}`;
    const gun = ch.group.getObjectByName('gun');
    assert.ok(gun && gun.isMesh, `${label}: there is a pistol`);
    assert.ok(hasColour(gun, PALETTE.sentryDark) && hasColour(gun, PALETTE.sentryEye), `${label}: in the sentry metal with a glowing accent`);
    const s = size(bounds(ch, (name) => name === 'gun'));
    assert.ok(Math.max(s.x, s.y, s.z) > 0.14 && Math.max(s.x, s.y, s.z) < 0.24, `${label}: compact, ${Math.max(s.x, s.y, s.z)} long`);
    assert.equal(ch.muzzle.parent, gun, 'the muzzle rides on the gun');

    run(ch, 120, {});
    assert.equal(ch.gunDrawn, false, `${label}: holstered in the preview idle`);
    assert.equal(ch.aimWeight, 0);
    assert.equal(gun.parent, ch.joints.legR.hip, 'on the right thigh');
    const idle = gunState(ch);
    assert.ok(idle.dir.y < -0.95, `${label}: barrel down in the holster`);
    assert.ok(idle.muzzle.x > 0.08 && idle.muzzle.y > 0.5 && idle.muzzle.y < 0.85, `${label}: beside the right thigh: ${idle.muzzle.toArray()}`);
    // A hanging hand does not pass through the holstered gun.
    const hand = bounds(ch, (name) => name === 'handR'), g = bounds(ch, (name) => name === 'gun');
    assert.ok(!hand.intersectsBox(g) || g.min.z > hand.getCenter(V3()).z, `${label}: the hand hangs clear of the holster`);

    ch.setCarry(1);
    run(ch, 40, { aim: 1 });
    assert.equal(ch.gunDrawn, true);
    assert.equal(gun.parent, ch.joints.armR.wrist, 'in the right hand');
    const st = stats(ch);
    assert.ok(st.calls <= MAX_MESHES && st.tris <= MAX_TRIS, `${label}: ${st.calls} draw calls, ${st.tris} triangles with the gun up`);
    assertFinite(ch, label);
    ch.dispose();
    n += 1;
  }
  assert.equal(n, ids('body').length * ids('outfit').length);
});

test('aim: the gun comes up in front, two-handed standing and one-handed on the move, and goes back after a while', () => {
  for (const body of ids('body')) {
    const ch = createCharacter({ body });
    run(ch, 40, { aim: 1 });
    near(ch.aimWeight, 1, 0.01, 'the gun is fully up');
    const still = gunState(ch);
    near(still.pitch, 0, 0.01, `${body}: level`);
    near(still.yaw, 0, 0.01, `${body}: straight ahead`);
    assert.ok(still.muzzle.z < -0.55 && still.muzzle.y > still.head.y - 0.2 && still.muzzle.y < still.head.y + 0.1, `${body}: held out in front at about chin height: ${still.muzzle.toArray()}`);
    assert.ok(still.right.distanceTo(still.left) < 0.13, `${body}: two hands on the gun when standing: ${still.right.distanceTo(still.left)}`);
    assert.ok(Math.abs(still.muzzle.x) < 0.12, 'on the centre line');
    assert.ok(ch.joints.armR.elbow.rotation.x < 1.0, `arms nearly straight: ${ch.joints.armR.elbow.rotation.x}`);

    // On the move the left arm goes back to the stride and the gun stays dead level through it.
    let worstPitch = 0, worstYaw = 0, apart = 9;
    run(ch, 40, { aim: 1, speed: 3.3 });
    run(ch, 180, { aim: 1, speed: 3.3 }, () => {
      const s = gunState(ch);
      worstPitch = Math.max(worstPitch, Math.abs(s.pitch)); worstYaw = Math.max(worstYaw, Math.abs(s.yaw));
      apart = Math.min(apart, s.right.distanceTo(s.left));
    });
    assert.ok(worstPitch < 0.01 && worstYaw < 0.01, `${body}: the barrel does not swing with the stride: ${worstPitch}, ${worstYaw}`);
    assert.ok(apart > 0.3, `${body}: one-handed while moving: ${apart}`);
    const moving = gunState(ch);
    assert.ok(moving.muzzle.x > 0.1, 'held out from the right shoulder');

    // Crouched and in the air the aim still holds.
    run(ch, 40, { aim: 1, crouch: true });
    near(gunState(ch).pitch, 0, 0.01, `${body}: level in a crouch`);
    assert.ok(gunState(ch).muzzle.y < still.muzzle.y - 0.25, 'and lower');
    run(ch, 20, { aim: 1, grounded: false, vy: 3 });
    near(gunState(ch).pitch, 0, 0.02, `${body}: level in a jump`);

    // Lowered: still in the hand for a few seconds, then back in the holster.
    run(ch, 120, {});
    assert.equal(ch.gunDrawn, true, 'still in the hand two seconds later');
    assert.ok(ch.aimWeight < 0.01 && gunState(ch).dir.y < -0.7, 'hanging at the side');
    run(ch, 150, {});
    assert.equal(ch.gunDrawn, false, 'and holstered by four and a half');
    // Swimming and death drop the pose even if aim is still asked for.
    run(ch, 60, { aim: 1, swim: true, speed: 3, grounded: false });
    assert.ok(gunState(ch).muzzle.y < 1.0 || Math.abs(gunState(ch).pitch) > 0.3, 'no aim stance in the water');
    ch.dispose();
  }
});

test('aimPitch and aimYaw point the muzzle where the camera looks', () => {
  const ch = createCharacter({ body: 'male', outfit: 'tactical' });
  for (const pitch of [-1.0, -0.6, -0.25, 0, 0.25, 0.5]) {
    run(ch, 40, { aim: 1, aimPitch: pitch });
    const s = gunState(ch);
    near(s.pitch, pitch, 0.01, `pitch ${pitch}`);
    near(s.yaw, 0, 0.01, `no yaw at pitch ${pitch}`);
    if (pitch > 0) assert.ok(s.muzzle.y > s.right.y, 'looking up raises the muzzle above the hand');
    if (pitch < 0) assert.ok(s.muzzle.y < s.right.y + 0.06, 'looking down lowers it');
  }
  for (const yaw of [-0.7, 0.4]) {
    run(ch, 40, { aim: 1, aimYaw: yaw, aimPitch: 0.2, speed: 2 });
    const s = gunState(ch);
    near(s.yaw, yaw, 0.01, `yaw ${yaw}`);
    near(s.pitch, 0.2, 0.01, `pitch with yaw ${yaw}`);
    assert.ok(Math.sign(ch.joints.chest.rotation.y) === Math.sign(yaw), 'the chest turns with it');
  }
  // Out-of-range and bad values are clamped, not followed.
  run(ch, 30, { aim: 1, aimPitch: 9, aimYaw: NaN });
  assert.ok(gunState(ch).pitch <= 1.31);
  assertFinite(ch, 'bad aim');
  // The head looks along the aim too.
  run(ch, 40, { aim: 1, aimPitch: 0.5 });
  ch.group.updateMatrixWorld(true);
  const look = V3().set(0, 0, -1).transformDirection(ch.joints.head.matrixWorld);
  assert.ok(look.y > 0.2, `the head tips up with the aim: ${look.y}`);
  ch.dispose();
});

test('fire kicks the muzzle up and the hand back, then settles', () => {
  const ch = createCharacter();
  run(ch, 40, { aim: 1 });
  const rest = gunState(ch);
  run(ch, 1, { aim: 1, fire: 1 });
  const kicked = gunState(ch);
  assert.ok(kicked.pitch > 0.15 && kicked.pitch < 0.4, `muzzle flip: ${kicked.pitch}`);
  assert.ok(kicked.right.z > rest.right.z + 0.025, `the hand is driven back: ${kicked.right.z - rest.right.z}`);
  let last = kicked.pitch;
  run(ch, 12, { aim: 1 }, () => { const p = gunState(ch).pitch; assert.ok(p <= last + 1e-9, 'it only settles'); last = p; });
  run(ch, 30, { aim: 1 });
  const after = gunState(ch);
  near(after.pitch, 0, 0.005, 'back on aim');
  near(after.right.z, rest.right.z, 0.005, 'hand back out');
  // From the hip: a shot alone brings the gun into the hand.
  const hip = createCharacter();
  run(hip, 30, {});
  assert.equal(hip.gunDrawn, false);
  run(hip, 1, { fire: 1 });
  assert.equal(hip.gunDrawn, true, 'drawn by the shot');
  ch.dispose(); hip.dispose();
});

test('reload lowers the gun, takes the left hand to it, to the belt and back, then raises it again', () => {
  for (const aim of [1, 0]) {
    const ch = createCharacter({ body: 'male' });
    run(ch, 40, { aim });
    const before = gunState(ch);
    const at = (r) => { run(ch, 10, { aim, reload: r }); return gunState(ch); };
    const start = at(0.22), belt = at(0.5), back = at(0.78);
    if (aim) assert.ok(start.muzzle.z > before.muzzle.z + 0.15 && start.right.y < before.right.y - 0.1, 'the gun comes down and in from the aim');
    assert.ok(start.pitch > 0.3 && start.yaw > 0.2, `tilted up and inwards to get at the cell: ${start.pitch}, ${start.yaw}`);
    assert.ok(start.left.distanceTo(start.right) < 0.2, `the left hand comes to the gun: ${start.left.distanceTo(start.right)}`);
    assert.ok(belt.left.y < start.left.y - 0.05 && belt.left.x < -0.05, `then down to the belt for a fresh cell: ${belt.left.toArray()}`);
    assert.ok(belt.left.distanceTo(belt.right) > start.left.distanceTo(start.right) + 0.08);
    assert.ok(back.left.distanceTo(back.right) < 0.16, `and back to the gun: ${back.left.distanceTo(back.right)}`);
    near(belt.right.distanceTo(start.right), 0, 0.03, 'the gun hand holds still meanwhile');
    run(ch, 6, { aim, reload: 0.97 });
    run(ch, 40, { aim });
    const after = gunState(ch);
    near(after.pitch, before.pitch, aim ? 0.01 : 0.25, 'the gun is back where it was');
    near(after.right.distanceTo(before.right), 0, aim ? 0.01 : 0.06, 'and so is the hand');
    assert.equal(ch.gunDrawn, true);
    ch.dispose();
  }
});

test('gun poses mixed with everything else stay finite and smooth over 2,400 frames', () => {
  const ch = createCharacter({ outfit: 'drifter', hair: 'long' });
  let seed = 4242, pose = {}, worst = 0;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const tracked = [ch.joints.armL.elbow, ch.joints.armR.elbow, ch.joints.chest, ch.joints.spine, ch.joints.head];
  const prev = new Map();
  for (let i = 0; i < 2400; i += 1) {
    if (i % 40 === 0) {
      const air = rnd() < 0.2;
      pose = { speed: rnd() * 9, grounded: !air, vy: air ? (rnd() - 0.5) * 14 : 0, crouch: rnd() < 0.25, swim: !air && rnd() < 0.1, dead: rnd() < 0.04,
        aim: rnd() < 0.7 ? 1 : 0, aimPitch: (rnd() - 0.6) * 2, aimYaw: (rnd() - 0.5) * 1.5, reload: rnd() < 0.3 ? rnd() : 0, turn: (rnd() - 0.5) * 8, carry: rnd() };
      if (i % 400 === 0) ch.setLook({ body: ids('body')[(i / 400) % 2], outfit: ids('outfit')[(i / 400) % 6] });
    }
    const q = { ...pose, fire: rnd() < 0.08 ? 1 : 0 };
    if (q.reload) q.reload = Math.min(1, q.reload + (i % 40) / 90);
    ch.update(DT, q);
    frames += 1;
    assertFinite(ch, `gun frame ${i}`);
    const s = gunState(ch);
    assert.ok([s.muzzle.x, s.muzzle.y, s.muzzle.z, s.pitch, s.yaw].every(Number.isFinite), 'the muzzle is somewhere');
    assert.ok(s.muzzle.distanceTo(s.right) < 0.4, 'and the gun is in the hand or the holster, never left behind');
    for (const j of tracked) {
      if (prev.has(j)) worst = Math.max(worst, Math.abs(j.rotation.x - prev.get(j)) / DT);
      prev.set(j, j.rotation.x);
    }
    assert.ok(ch.joints.armR.elbow.rotation.x > -0.01 && ch.joints.armL.elbow.rotation.x > -0.01, 'elbows never bend backwards');
  }
  assert.ok(worst < 90, `nothing teleports: ${worst.toFixed(1)} rad/s`);
  const total = countObjects(ch);
  ch.setLook({ outfit: 'diver' }); ch.setLook({ outfit: 'drifter' });
  assert.equal(countObjects(ch), total, 'a new look keeps one gun and one muzzle');
  ch.dispose();
});

/**
 * What is seen looking in at `centre` from far outside along a direction: the first vertex of the
 * outermost face the line crosses, or -1. The same answer as a Raycaster aimed at the centre, but
 * each face is only tried for directions near it, so a fine mesh costs little.
 */
function outermost(mesh, centre) {
  mesh.updateMatrixWorld(true);
  const pos = mesh.geometry.attributes.position, idx = mesh.geometry.index.array, n = idx.length / 3;
  const P = new Float64Array(pos.count * 3), v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 1) { v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).sub(centre); P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z; }
  const mid = new Float64Array(n * 3), reach = new Float64Array(n);
  for (let t = 0; t < n; t += 1) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    let x = P[a] + P[b] + P[c], y = P[a + 1] + P[b + 1] + P[c + 1], z = P[a + 2] + P[b + 2] + P[c + 2];
    const l = Math.hypot(x, y, z) || 1;
    x /= l; y /= l; z /= l;
    mid[t * 3] = x; mid[t * 3 + 1] = y; mid[t * 3 + 2] = z;
    let least = 1;
    for (const q of [a, b, c]) { const ql = Math.hypot(P[q], P[q + 1], P[q + 2]) || 1; least = Math.min(least, (P[q] * x + P[q + 1] * y + P[q + 2] * z) / ql); }
    reach[t] = least - 1e-4;                               // cosine of the angle the face spans, seen from the centre
  }
  return (d) => {
    let best = -1, far = 0;
    for (let t = 0; t < n; t += 1) {
      if (d.x * mid[t * 3] + d.y * mid[t * 3 + 1] + d.z * mid[t * 3 + 2] < reach[t]) continue;
      const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
      const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2], e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
      const px = d.y * e2z - d.z * e2y, py = d.z * e2x - d.x * e2z, pz = d.x * e2y - d.y * e2x, det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-14) continue;
      const u = -(P[a] * px + P[a + 1] * py + P[a + 2] * pz) / det;
      if (u < -1e-9 || u > 1 + 1e-9) continue;
      const qx = -(P[a + 1] * e1z - P[a + 2] * e1y), qy = -(P[a + 2] * e1x - P[a] * e1z), qz = -(P[a] * e1y - P[a + 1] * e1x);
      const w = (d.x * qx + d.y * qy + d.z * qz) / det;
      if (w < -1e-9 || u + w > 1 + 1e-9) continue;
      const dist = (e2x * qx + e2y * qy + e2z * qz) / det;
      if (dist > far) { far = dist; best = idx[t * 3]; }
    }
    return best;
  };
}

test('the fast look-in agrees with a Raycaster', () => {
  const ch = createCharacter({ hair: 'short' });
  ch.group.updateMatrixWorld(true);
  const head = ch.group.getObjectByName('head'), centre = ch.joints.head.getWorldPosition(V3());
  centre.y += 0.1;
  const outer = outermost(head, centre), rc = new THREE.Raycaster(), dir = V3(), col = head.geometry.attributes.color;
  let same = 0, n = 0;
  for (let el = -0.6; el < 1.5; el += 0.11) for (let az = -3.1; az < 3.1; az += 0.23) {
    dir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
    rc.set(centre.clone().addScaledVector(dir, 0.6), dir.clone().negate());
    const hit = rc.intersectObject(head, false)[0], i = outer(dir);
    n += 1;
    if (hit && i >= 0 && Math.abs(col.getX(hit.face.a) - col.getX(i)) + Math.abs(col.getY(hit.face.a) - col.getY(i)) + Math.abs(col.getZ(hit.face.a) - col.getZ(i)) < 1e-6) same += 1;
  }
  assert.ok(n > 400 && same >= n - 2, `${same} of ${n} directions give the same colour`);   // an edge-on face may go either way
  ch.dispose();
});

test('every hair style has a clean hairline: no skin shows through the hair above it', () => {
  const dir = V3();
  for (const body of ids('body')) for (const hair of ids('hair')) {
    if (hair === 'bald') continue;
    for (const skinId of ['porcelain', 'ebony']) {
      const ch = createCharacter({ body, hair, skin: skinId, hairColor: skinId === 'porcelain' ? 'black' : 'blonde' });
      ch.group.updateMatrixWorld(true);
      const head = ch.group.getObjectByName('head'), col = head.geometry.attributes.color;
      const skin = new THREE.Color(LOOKS.skin.find((o) => o.id === skinId).color);
      head.geometry.computeBoundingBox();
      const box = head.geometry.boundingBox.clone().applyMatrix4(head.matrixWorld);
      const scale = ch.height / 1.8;
      const centre = ch.joints.head.getWorldPosition(V3());
      centre.y += 0.122 * 0.88 * scale;                     // the middle of the skull
      const outer = outermost(head, centre);
      const seen = (el, az) => {
        dir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
        const i = outer(dir);
        if (i < 0) return 'none';
        return Math.abs(col.getX(i) - skin.r) + Math.abs(col.getY(i) - skin.g) + Math.abs(col.getZ(i) - skin.b) < 1e-3 ? 'skin' : 'other';
      };
      const label = `${body}/${hair}/${skinId}`;
      assert.ok(box.max.y > centre.y, label);
      // Front, sides and back of the upper head: from the hairline up there is only hair.
      for (let el = 0.56; el < 1.5; el += 0.04) for (let az = -Math.PI; az < Math.PI; az += 0.05) {
        assert.notEqual(seen(el, az), 'skin', `${label}: skin shows through the hair at elevation ${el.toFixed(2)}, azimuth ${az.toFixed(2)}`);
      }
      // And below it there is a forehead: one clean edge, in a believable place.
      assert.equal(seen(0.2, 0), 'skin', `${label}: the forehead is bare above the brows`);
      let edges = 0, last = 'skin';
      for (let el = 0.2; el < 1.5; el += 0.01) { const s = seen(el, 0) === 'skin' ? 'skin' : 'hair'; if (s !== last) edges += 1; last = s; }
      assert.equal(edges, 1, `${label}: one hairline on the centre line, not patches`);
      ch.dispose();
    }
  }
});

// ---------- Version 4: the reference character, fidelity and the seated pose ----------
const colourOf = (hexColour) => new THREE.Color(hexColour);
const hasNear = (mesh, c, tol = 1e-4) => {
  const col = mesh.geometry.attributes.color;
  for (let i = 0; i < col.count; i += 1) if (Math.abs(col.getX(i) - c.r) + Math.abs(col.getY(i) - c.g) + Math.abs(col.getZ(i) - c.b) < tol) return true;
  return false;
};
const world = (o) => o.getWorldPosition(V3());

test('the default look is the reference character: teal high ponytail, orange cropped polo, harness, olive pack, shorts, wraps, sandals', () => {
  assert.deepEqual(DEFAULT_LOOK, { style: 'realistic', body: 'female', skin: 'sand', hair: 'high-ponytail', hairColor: 'teal', outfit: 'runner', outfitColor: 'ember' });
  assert.equal(LOOKS.hair.find((o) => o.id === 'high-ponytail').label, 'High ponytail');
  assert.equal(LOOKS.outfit.find((o) => o.id === 'runner').label, 'Island runner');
  for (const body of ids('body')) {
    const ch = createCharacter({ body });
    run(ch, 30, {});
    const mesh = (name) => ch.group.getObjectByName(name);
    const find = (key) => LOOKS[key].find((o) => o.id === ch.look[key]);
    const skin = colourOf(find('skin').color), teal = colourOf(find('hairColor').color), orange = colourOf(find('outfitColor').primary), black = colourOf(find('outfitColor').secondary);
    for (const name of ['head', 'hair', 'hairTip', 'hairFront']) assert.ok(mesh(name) && hasNear(mesh(name), teal), `${body}: teal hair on ${name}`);
    assert.ok(hasNear(mesh('chest'), orange) && hasNear(mesh('upperL'), orange) && hasNear(mesh('spine'), orange), `${body}: an orange top with sleeves`);
    assert.ok(hasNear(mesh('spine'), skin), `${body}: cropped, the midriff is bare`);
    assert.ok(hasNear(mesh('upperR'), skin) && hasNear(mesh('foreR'), skin), `${body}: short sleeves`);
    assert.ok(hasNear(mesh('pelvis'), black) && hasNear(mesh('thighL'), black) && hasNear(mesh('thighL'), skin) && !hasNear(mesh('shinL'), black), `${body}: black shorts over bare legs`);
    assert.ok(hasNear(mesh('footL'), skin) && hasNear(mesh('handL'), skin), `${body}: sandals and fingerless gloves leave toes and fingers bare`);
    // Dark gear: harness on the chest, wraps on both forearms, gloves on both hands, pouches on the belt.
    const isDark = (c) => c.r + c.g + c.b < 0.25 && Math.abs(c.r - skin.r) > 0.2;
    const darkShare = (name) => { const col = mesh(name).geometry.attributes.color; let n = 0; const c = new THREE.Color(); for (let i = 0; i < col.count; i += 1) { c.setRGB(col.getX(i), col.getY(i), col.getZ(i)); if (isDark(c)) n += 1; } return n / col.count; };
    for (const name of ['chest', 'foreL', 'foreR', 'handL', 'handR', 'pelvis']) assert.ok(darkShare(name) > 0.08, `${body}: dark straps, wraps, gloves or pouches on ${name} (${darkShare(name).toFixed(2)})`);
    // The pack is olive canvas: greener than it is red or blue, and neither bright nor black.
    const pc = mesh('pack').geometry.attributes.color;
    assert.ok(pc.getY(0) > pc.getZ(0) * 1.5 && pc.getX(0) > pc.getZ(0) * 1.5 && pc.getY(0) < 0.4, `${body}: an olive pack (${pc.getX(0)}, ${pc.getY(0)}, ${pc.getZ(0)})`);
    // The harness band goes right round the ribs, front and back, and the belt pouches sit in front of the hips.
    const chest = bounds(ch, (n) => n === 'chest'), pelvis = bounds(ch, (n) => n === 'pelvis');
    const diver = createCharacter({ body, outfit: 'diver', hair: 'bald' });
    run(diver, 30, {});
    // Seen from the front, something on the belt line stands well proud of the plain hip at a pouch.
    const rc = new THREE.Raycaster(), frontOf = (c2, x, y) => { c2.group.updateMatrixWorld(true); rc.set(V3().set(x, y, -1), V3().set(0, 0, 1)); const hit = rc.intersectObject(c2.group.getObjectByName('pelvis'), false)[0]; return hit ? hit.point.z : 0; };
    let proud = 0;
    for (let x = -pelvis.max.x; x <= pelvis.max.x; x += 0.01) for (let y = pelvis.min.y + 0.15; y < pelvis.max.y; y += 0.01) proud = Math.max(proud, frontOf(diver, x, y) - frontOf(ch, x, y));
    assert.ok(proud > 0.02, `${body}: pouches stand proud of the hips (${proud})`);
    assert.ok(chest.min.z < bounds(diver, (n) => n === 'chest').min.z - 0.004, `${body}: straps stand proud of the chest`);
    diver.dispose(); ch.dispose();
  }
});

test('hair sits on the head; the high ponytail ties high on the back of the crown and falls behind the neck', () => {
  for (const body of ids('body')) for (const hair of ['high-ponytail', 'ponytail', 'long']) {
    const ch = createCharacter({ body, hair });
    run(ch, 60, {});
    const label = `${body}/${hair}`, k = ch.height / 1.8;
    const bald = createCharacter({ body, hair: 'bald' });
    run(bald, 60, {});
    const skull = bounds(bald, (n) => n === 'head'), head = bounds(ch, (n) => n === 'head');
    const pivot = world(ch.joints.hair), tail = bounds(ch, (n) => n === 'hair');
    // The hair on the head hugs the skull: a few centimetres of volume and no more.
    assert.ok(head.max.y - skull.max.y > 0.004 && head.max.y - skull.max.y < 0.06, `${label}: hair adds ${head.max.y - skull.max.y} on top`);
    assert.ok(head.max.x - skull.max.x < 0.05 && head.max.z - skull.max.z < 0.09, `${label}: and stays close at the sides and back`);
    // The swaying part starts at the head, not floating off it.
    const gap = Math.max(0, tail.min.z - head.max.z, skull.min.y - tail.max.y);
    assert.ok(gap < 0.005, `${label}: the swaying hair touches the head (gap ${gap})`);
    near((tail.min.x + tail.max.x) / 2, 0, 0.02, `${label}: centred`);
    if (hair === 'high-ponytail') {
      const centre = skull.getCenter(V3()), frac = (pivot.y - skull.min.y) / (skull.max.y - skull.min.y);
      assert.ok(frac > 0.78 && frac < 1.02, `${label}: tied high, at ${frac.toFixed(2)} of the head's height`);
      assert.ok(pivot.z > centre.z + 0.04 * k && pivot.z < skull.max.z + 0.01, `${label}: at the back of the crown (z ${pivot.z})`);
      near(pivot.x, 0, 0.005, `${label}: on the centre line`);
      const all = bounds(ch, (n) => n === 'hair' || n === 'hairTip'), tipJoint = world(ch.group.getObjectByName('hairTipJoint'));
      assert.ok(all.max.y > skull.max.y + 0.01 * k && all.max.y < skull.max.y + 0.09 * k, `${label}: it rises a little above the crown`);
      assert.ok(all.max.y - all.min.y > 0.3 * k && all.max.y - all.min.y < 0.45 * k, `${label}: long: ${all.max.y - all.min.y}`);
      assert.ok(all.max.x - all.min.x > 0.09 * k && all.max.z - all.min.z > 0.1 * k, `${label}: and thick`);
      assert.ok(all.min.y < skull.min.y - 0.03 * k, `${label}: falling below the chin line, behind the neck`);
      assert.ok(all.min.z > centre.z, `${label}: all of it behind the middle of the head`);
      assert.ok(tipJoint.y < pivot.y - 0.02 * k && tipJoint.z > pivot.z + 0.05 * k, `${label}: the tail's second pivot is part-way down it`);
      // Loose strands frame the face: outside the cheeks, in front of the ears, down past the jaw.
      const strands = bounds(ch, (n) => n === 'hairFront');
      assert.ok(strands.max.x > skull.max.x - 0.012 && strands.min.x < skull.min.x + 0.012, `${label}: strands on both sides`);
      assert.ok(strands.max.z < centre.z + 0.01 && strands.min.z > skull.min.z - 0.005, `${label}: in front of the ears and not in front of the face`);
      assert.ok(strands.min.y < skull.min.y + 0.03 * k && strands.max.y > centre.y, `${label}: from the temple to below the jaw`);
      // The fringe is swept to one side: it comes lower over the left brow than the right.
      const rc = new THREE.Raycaster(), headMesh = ch.group.getObjectByName('head'), teal = colourOf(LOOKS.hairColor.find((o) => o.id === ch.look.hairColor).color);
      const lowest = (x) => {
        for (let y = centre.y; y < skull.max.y; y += 0.002) {
          rc.set(V3().set(x, y, -1), V3().set(0, 0, 1));
          const hit = rc.intersectObject(headMesh, false)[0], col = headMesh.geometry.attributes.color;
          if (hit && Math.abs(col.getX(hit.face.a) - teal.r) + Math.abs(col.getY(hit.face.a) - teal.g) + Math.abs(col.getZ(hit.face.a) - teal.b) < 0.25) return y;
        }
        return skull.max.y;
      };
      assert.ok(lowest(-0.045 * k) < lowest(0.02 * k) - 0.004 * k, `${label}: side-swept fringe (${lowest(-0.045 * k)} vs ${lowest(0.02 * k)})`);
    }
    bald.dispose(); ch.dispose();
  }
});

test('the backpack sits on the back, clear of the torso and the hair; hands end at the wrists; feet touch the ground', () => {
  for (const body of ids('body')) {
    const ch = createCharacter({ body });
    run(ch, 60, {});
    const k = ch.height / 1.8, label = body;
    const pack = bounds(ch, (n) => n === 'pack'), chestJ = world(ch.joints.chest), hipJ = world(ch.joints.hips);
    const torso = bounds(ch, (n) => n === 'chest' || n === 'spine');
    near((pack.min.x + pack.max.x) / 2, chestJ.x, 0.01, `${label}: the pack is centred on the back`);
    assert.ok(pack.min.z > chestJ.z + 0.07 * k, `${label}: all of it is behind the spine (${pack.min.z})`);
    assert.ok(torso.max.z - pack.min.z < 0.03, `${label}: it does not sink into the torso by more than a little (${torso.max.z - pack.min.z})`);
    assert.ok(pack.min.z - torso.max.z < 0.03, `${label}: nor float off it`);
    assert.ok(pack.min.y > hipJ.y - 0.02 && pack.max.y < world(ch.joints.head).y + 0.02, `${label}: from the hips to the base of the head (${pack.min.y}..${pack.max.y})`);
    assert.ok(pack.max.x - pack.min.x > 0.3 * k && pack.max.y - pack.min.y > 0.38 * k, `${label}: a large pack`);
    // Hair against the pack: the tail may brush the top of it, no more.
    const tail = bounds(ch, (n) => n === 'hair' || n === 'hairTip');
    const overlapY = Math.max(0, Math.min(tail.max.y, pack.max.y) - Math.max(tail.min.y, pack.min.y)), overlapZ = Math.max(0, Math.min(tail.max.z, pack.max.z) - Math.max(tail.min.z, pack.min.z));
    assert.ok(Math.min(overlapY, overlapZ) < 0.03, `${label}: the ponytail overlaps the pack by ${Math.min(overlapY, overlapZ)}`);
    // Hands: a mesh that starts at the wrist joint and hangs below it, with separate fingers.
    for (const S of ['L', 'R']) {
      const wrist = world(ch.joints[`arm${S}`].wrist), hand = bounds(ch, (n) => n === `hand${S}`), mesh = ch.group.getObjectByName(`hand${S}`);
      assert.ok(hand.max.y - wrist.y < 0.02 * k && hand.max.y > wrist.y - 0.005, `${label}: hand ${S} ends at the wrist (${hand.max.y} vs ${wrist.y})`);
      const len = hand.max.y - hand.min.y;
      assert.ok(len > 0.14 * k && len < 0.2 * k, `${label}: a hand's length: ${len}`);
      assert.ok(Math.hypot(hand.getCenter(V3()).x - wrist.x, hand.getCenter(V3()).z - wrist.z) < 0.05, `${label}: hanging under the wrist`);
      assert.ok(mesh.geometry.index.count / 3 > 1500, `${label}: palm, four fingers and a thumb (${mesh.geometry.index.count / 3} triangles)`);
      // Count the fingers: seen side on in the hand's own frame, a line across it below the
      // knuckles crosses several separate tubes with air between them.
      mesh.updateMatrixWorld(true);
      mesh.geometry.computeBoundingBox();
      const lb = mesh.geometry.boundingBox, rc = new THREE.Raycaster(), y = lb.min.y + 0.4 * (lb.max.y - lb.min.y) * 0.5;
      const dir = V3().set(1, 0, 0).transformDirection(mesh.matrixWorld);
      let gaps = 0, was = false;
      for (let z = lb.min.z - 0.005; z < lb.max.z + 0.005; z += 0.0005) {
        rc.set(V3().set(-0.3, y, z).applyMatrix4(mesh.matrixWorld), dir);
        const hit = rc.intersectObject(mesh, false).length > 0;
        if (hit && !was) gaps += 1;
        was = hit;
      }
      assert.ok(gaps >= 3, `${label}: separate fingers on hand ${S} (${gaps} seen side on)`);
    }
    const feet = bounds(ch, (n) => n.startsWith('foot'));
    assert.ok(Math.abs(feet.min.y) < 0.006, `${label}: soles on the ground (${feet.min.y})`);
    ch.dispose();
  }
});

test('limbs and torso are smooth: finely divided, round in section, and shaded along the true surface', () => {
  // On a smooth-shaded surface the light follows the vertex normals. A coarse mesh shows as faces
  // whose own normal is far from the normals at their corners, so measure that, weighted by area
  // (the rounded ends tucked inside the joints are small). Then measure the silhouette: how far
  // the flat faces of a limb fall short of the round section they stand for.
  let report = '';
  for (const body of ids('body')) {
    const ch = createCharacter({ body });
    const a = V3(), b = V3(), c = V3(), n = V3(), vn = V3();
    for (const name of ['upperL', 'foreR', 'thighL', 'shinR']) {
      const g = ch.group.getObjectByName(name).geometry, pos = g.attributes.position, nor = g.attributes.normal, idx = g.index.array;
      let sum = 0, area = 0, faces = 0;
      for (let i = 0; i < idx.length; i += 3) {
        a.fromBufferAttribute(pos, idx[i]); b.fromBufferAttribute(pos, idx[i + 1]); c.fromBufferAttribute(pos, idx[i + 2]);
        n.subVectors(b, a).cross(vn.subVectors(c, a));
        const size = n.length() / 2;
        if (size < 1e-9) continue;                          // the slivers at a pole
        n.normalize();
        let angle = 0;
        for (let j = 0; j < 3; j += 1) angle = Math.max(angle, Math.acos(Math.min(1, n.dot(vn.fromBufferAttribute(nor, idx[i + j])))));
        sum += angle * size; area += size; faces += 1;
      }
      const mean = sum / area;
      assert.ok(mean < 0.2, `${body}/${name}: faces sit ${mean.toFixed(3)} rad from their shading normals on average`);
      assert.ok(faces > 600, `${body}/${name}: finely divided (${faces} faces)`);
      if (body === 'female') report += ` ${name} ${(mean * 180 / Math.PI).toFixed(1)}`;
    }
    // Silhouette: across the middle of each limb and of the trunk, count the corners of the section
    // and the gap between its flat faces and a true curve. Under a millimetre cannot be seen from 2 m.
    for (const [name, sides] of [['shinL', 20], ['foreL', 20], ['thighR', 20], ['spine', 30], ['chest', 30], ['pelvis', 30]]) {
      const g = ch.group.getObjectByName(name).geometry, pos = g.attributes.position;
      g.computeBoundingBox();
      const y = (g.boundingBox.min.y + g.boundingBox.max.y) / 2;
      let bestRow = null, bestGap = 9;
      const rows = new Map();
      for (let i = 0; i < pos.count; i += 1) { const key = pos.getY(i).toFixed(5); if (!rows.has(key)) rows.set(key, []); rows.get(key).push(i); }
      const distinct = (list) => new Set(list.map((i) => `${pos.getX(i).toFixed(5)},${pos.getZ(i).toFixed(5)}`)).size;
      for (const [key, list] of rows) { if (list.length >= sides && Math.abs(Number(key) - y) < bestGap && distinct(list) >= 12) { bestGap = Math.abs(Number(key) - y); bestRow = list; } }
      const corners = distinct(bestRow);
      let cx = 0, cz = 0, r = 0;
      for (const i of bestRow) { cx += pos.getX(i) / bestRow.length; cz += pos.getZ(i) / bestRow.length; }
      for (const i of bestRow) r = Math.max(r, Math.hypot(pos.getX(i) - cx, pos.getZ(i) - cz));
      const sag = r * (1 - Math.cos(Math.PI / corners));
      assert.ok(corners >= sides, `${body}/${name}: ${corners} sides round it`);
      assert.ok(sag < 0.001, `${body}/${name}: flat faces fall ${(sag * 1000).toFixed(2)} mm short of round`);
    }
    ch.dispose();
  }
  process.stdout.write(`    mean angle between a face and its shading normals, degrees:${report}\n`);
});

test('the face has eyes with iris, pupil and highlight, brows, lashes, a nose and lips', () => {
  for (const body of ids('body')) {
    const ch = createCharacter({ body, hair: 'bald' });
    run(ch, 10, {});
    ch.group.updateMatrixWorld(true);
    const head = ch.group.getObjectByName('head'), col = head.geometry.attributes.color, k = ch.height / 1.8;
    const skin = colourOf(LOOKS.skin.find((o) => o.id === ch.look.skin).color), box = bounds(ch, (n) => n === 'head');
    // What a viewer in front of the face sees: every face of the mesh drawn into a fine grid, nearest wins.
    const STEP = 0.0007, X0 = -0.07 * k, COLS = Math.ceil((0.14 * k) / STEP) + 1, Y0 = box.min.y, ROWS = Math.ceil((box.max.y - box.min.y) / STEP) + 1;
    const depth = new Float32Array(COLS * ROWS).fill(Infinity), first = new Int32Array(COLS * ROWS).fill(-1);
    {
      const pos = head.geometry.attributes.position, idx = head.geometry.index.array, p = [V3(), V3(), V3()];
      for (let t = 0; t < idx.length; t += 3) {
        for (let j = 0; j < 3; j += 1) p[j].fromBufferAttribute(pos, idx[t + j]).applyMatrix4(head.matrixWorld);
        const area = (p[1].x - p[0].x) * (p[2].y - p[0].y) - (p[2].x - p[0].x) * (p[1].y - p[0].y);
        if (Math.abs(area) < 1e-12) continue;
        const c0 = Math.max(0, Math.ceil((Math.min(p[0].x, p[1].x, p[2].x) - X0) / STEP)), c1 = Math.min(COLS - 1, Math.floor((Math.max(p[0].x, p[1].x, p[2].x) - X0) / STEP));
        const r0 = Math.max(0, Math.ceil((Math.min(p[0].y, p[1].y, p[2].y) - Y0) / STEP)), r1 = Math.min(ROWS - 1, Math.floor((Math.max(p[0].y, p[1].y, p[2].y) - Y0) / STEP));
        for (let r = r0; r <= r1; r += 1) for (let c = c0; c <= c1; c += 1) {
          const x = X0 + c * STEP, y = Y0 + r * STEP;
          const w0 = ((p[1].x - x) * (p[2].y - y) - (p[2].x - x) * (p[1].y - y)) / area, w1 = ((p[2].x - x) * (p[0].y - y) - (p[0].x - x) * (p[2].y - y)) / area, w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const z = w0 * p[0].z + w1 * p[1].z + w2 * p[2].z;
          if (z < depth[r * COLS + c]) { depth[r * COLS + c] = z; first[r * COLS + c] = idx[t]; }
        }
      }
    }
    const see = (x, y) => {
      const c = Math.round((x - X0) / STEP), r = Math.round((y - Y0) / STEP), i = c >= 0 && c < COLS && r >= 0 && r < ROWS ? first[r * COLS + c] : -1;
      return i < 0 ? null : { c: new THREE.Color(col.getX(i), col.getY(i), col.getZ(i)), z: depth[r * COLS + c] };
    };
    const hazel = colourOf(0x6a4a2c);
    const lum = (c) => c.r + c.g + c.b, isSkin = (c) => Math.abs(c.r - skin.r) + Math.abs(c.g - skin.g) + Math.abs(c.b - skin.b) < 0.02;
    // Scan the face and sort what is seen into features by where it is and what colour it is.
    const top = box.max.y, bottom = box.min.y, H = top - bottom;
    const seen = { white: 0, iris: 0, pupil: 0, highlight: 0, brow: 0, lash: 0, lips: 0, eyeL: 0, eyeR: 0 };
    let noseTip = Infinity, cheek = 0;
    for (let y = bottom + 0.1 * H; y < top - 0.15 * H; y += 0.0007) for (let x = -0.07 * k; x <= 0.07 * k; x += 0.0007) {
      const s = see(x, y);
      if (!s) continue;
      const f = (y - bottom) / H, c = s.c;
      if (Math.abs(x) < 0.004 * k && f > 0.3 && f < 0.5) noseTip = Math.min(noseTip, s.z);
      if (Math.abs(Math.abs(x) - 0.04 * k) < 0.002 * k && f > 0.36 && f < 0.4) cheek = s.z;
      if (isSkin(c)) continue;
      if (f > 0.42 && f < 0.6) {                            // the eye line
        if (c.r > 0.98 && c.g > 0.98 && c.b > 0.98) seen.highlight += 1;
        else if (lum(c) > 2.2 && Math.abs(c.r - c.b) < 0.25) { seen.white += 1; if (x < 0) seen.eyeL += 1; else seen.eyeR += 1; }
        else if (Math.abs(c.r - hazel.r) + Math.abs(c.g - hazel.g) + Math.abs(c.b - hazel.b) < 0.02) seen.iris += 1;
        else if (lum(c) < 0.06 && Math.abs(Math.abs(x) - 0.031 * k) < 0.0035 * k) seen.pupil += 1;
        else if (lum(c) < 0.12) seen.lash += 1;
      }
      if (f > 0.5 && f < 0.72 && lum(c) < lum(skin) * 0.8 && c.r < skin.r * 0.8) seen.brow += 1;
      if (f > 0.18 && f < 0.34 && Math.abs(x) < 0.03 * k && c.r > c.g * 1.25 && c.r > c.b * 1.2) seen.lips += 1;
    }
    for (const key of ['white', 'iris', 'pupil', 'highlight', 'brow', 'lash', 'lips']) assert.ok(seen[key] > (key === 'highlight' ? 2 : 12), `${body}: ${key} is visible from the front (${seen[key]} samples)`);
    assert.ok(seen.eyeL > 10 && seen.eyeR > 10 && Math.abs(seen.eyeL - seen.eyeR) < 0.5 * (seen.eyeL + seen.eyeR), `${body}: two eyes (${seen.eyeL}, ${seen.eyeR})`);
    assert.ok(seen.iris > seen.pupil, `${body}: an iris round each pupil`);
    assert.ok(cheek - noseTip > 0.012 * k && cheek - noseTip < 0.05 * k, `${body}: the nose stands ${cheek - noseTip} proud of the cheeks`);
    ch.dispose();
  }
});

test('seated: sits with knees bent and hands forward, eases in and out, and wins over every way of moving on foot', () => {
  for (const body of ids('body')) {
    const ch = createCharacter({ body });
    const J = ch.joints, k = ch.height / 1.8;
    run(ch, 60, {});
    const stand = { hips: J.hips.position.y, knee: knee(ch), wrist: world(J.armL.wrist) };
    // Easing in: nothing snaps.
    let worst = 0, prev = knee(ch), prevHip = J.hips.position.y, worstHip = 0;
    run(ch, 90, { seated: 1 }, () => { worst = Math.max(worst, Math.abs(knee(ch) - prev) / DT); prev = knee(ch); worstHip = Math.max(worstHip, Math.abs(J.hips.position.y - prevHip) / DT); prevHip = J.hips.position.y; });
    assert.ok(worst < 15 && worstHip < 6, `${body}: sitting down is eased (${worst.toFixed(1)} rad/s at the knee, ${worstHip.toFixed(1)} m/s at the hips)`);
    ch.group.updateMatrixWorld(true);
    const hips = world(J.hips), head = world(J.head), feet = bounds(ch, (n) => n.startsWith('foot'));
    assert.ok(stand.hips - hips.y > 0.3 * k && hips.y > 0.4 * k && hips.y < 0.65 * k, `${body}: the hips are at seat height (${hips.y})`);
    for (const S of ['L', 'R']) {
      const leg = J[`leg${S}`], arm = J[`arm${S}`], side = S === 'L' ? -1 : 1;
      assert.ok(knee(ch, S) > 0.6 && knee(ch, S) < 1.6, `${body}: knee ${S} is bent (${knee(ch, S)})`);
      const kneeP = world(leg.knee), ankle = world(leg.ankle), wrist = world(arm.wrist), shoulder = world(arm.shoulder), elbow = arm.elbow.rotation.x;
      assert.ok(kneeP.z < hips.z - 0.3 * k && Math.abs(kneeP.y - hips.y) < 0.2 * k, `${body}: thigh ${S} points forward (${kneeP.toArray()})`);
      assert.ok(ankle.z < kneeP.z - 0.05 && ankle.y < kneeP.y - 0.25 * k, `${body}: shin ${S} drops to the floor ahead of the knee`);
      assert.ok(wrist.z < shoulder.z - 0.25 * k && wrist.z < hips.z - 0.3 * k, `${body}: hand ${S} reaches forward (${wrist.z})`);
      assert.ok(wrist.y > hips.y + 0.12 * k && wrist.y < shoulder.y - 0.05 * k, `${body}: at wheel height, between lap and shoulder (${wrist.y})`);
      assert.ok(side * wrist.x > 0.05 * k && side * wrist.x < 0.3 * k, `${body}: on its own side of the wheel (${wrist.x})`);
      assert.ok(elbow > 0.4 && elbow < 2.2, `${body}: elbow ${S} bent, not locked (${elbow})`);
    }
    near(world(J.armL.wrist).y, world(J.armR.wrist).y, 0.01, `${body}: hands level when going straight`);
    assert.ok(Math.abs(feet.min.y) < 0.05 && feet.max.z < hips.z - 0.35 * k, `${body}: feet rest on the floor ahead of the seat (${feet.min.y}, ${feet.max.z})`);
    assert.ok(head.y > hips.y + 0.5 * k && Math.abs(head.z - hips.z) < 0.2 * k, `${body}: sitting upright`);
    assertFinite(ch, `${body} seated`);
    const sat = { knee: knee(ch), hip: J.legL.hip.rotation.x, hips: hips.y, elbow: J.armL.elbow.rotation.x, spine: J.spine.rotation.x, wrist: world(J.armR.wrist) };

    // Whatever else is passed, a seated character stays seated and its legs do not cycle.
    let kMin = 9, kMax = -9, hMin = 9, hMax = -9;
    run(ch, 240, (i) => ({ seated: 1, speed: 9, sprint: 1, crouch: true, swim: i % 2 === 0, grounded: false, vy: 6, windup: true, phase: i * 0.3, stride: 1.2 }), () => {
      kMin = Math.min(kMin, knee(ch, 'L'), knee(ch, 'R')); kMax = Math.max(kMax, knee(ch, 'L'), knee(ch, 'R'));
      hMin = Math.min(hMin, J.hips.position.y); hMax = Math.max(hMax, J.hips.position.y);
    });
    assert.ok(kMax - kMin < 0.01 && hMax - hMin < 0.005, `${body}: no gait, crouch, jump or swim leaks into the seat (knee ${kMin}..${kMax}, hips ${hMin}..${hMax})`);
    near(knee(ch), sat.knee, 0.01, `${body}: same knee`); near(J.legL.hip.rotation.x, sat.hip, 0.01, `${body}: same thigh`);
    near(J.hips.position.y, sat.hips, 0.005, `${body}: same seat height`); near(J.armL.elbow.rotation.x, sat.elbow, 0.02, `${body}: same arms`);
    near(J.spine.rotation.x, sat.spine, 0.01, `${body}: same back`);
    near(J.hips.rotation.x, 0, 1e-3, `${body}: not tipped over as a swimmer is`);
    assert.ok(J.hair.rotation.x < -0.2, `${body}: the hair streams back at speed (${J.hair.rotation.x})`);

    // Steering moves the hands opposite ways; a hit still shows; aiming still works from the seat.
    run(ch, 40, { seated: 1, turn: 2 });
    assert.ok(world(J.armR.wrist).y > world(J.armL.wrist).y + 0.05 * k, `${body}: turning left raises the right hand`);
    run(ch, 40, { seated: 1, turn: -2 });
    assert.ok(world(J.armL.wrist).y > world(J.armR.wrist).y + 0.05 * k, `${body}: and turning right raises the left`);
    run(ch, 40, { seated: 1 });
    run(ch, 4, { seated: 1, flinch: 1, flinchSide: 1 });
    assert.ok(J.chest.rotation.y > 0.2, `${body}: a hit twists the chest in the seat too`);
    run(ch, 40, { seated: 1, aim: 1 });
    near(gunState(ch).pitch, 0, 0.02, `${body}: the pistol can be levelled from the seat`);
    run(ch, 300, { seated: 1 });

    // Half-way is half-way, and a missing, false or bad value means standing.
    const half = createCharacter({ body });
    run(half, 90, { seated: 0.5 });
    assert.ok(half.joints.hips.position.y < stand.hips - 0.1 * k && half.joints.hips.position.y > sat.hips + 0.1 * k, `${body}: seated 0.5 is between standing and sitting`);
    for (const bad of [undefined, false, NaN, null, 'yes', -2]) {
      const c2 = createCharacter({ body });
      run(c2, 60, { seated: bad });
      near(c2.joints.hips.position.y, stand.hips, 0.004, `${body}: seated ${String(bad)} stands`);
      near(knee(c2), stand.knee, 0.01, `${body}: seated ${String(bad)} keeps straight legs`);
      c2.dispose();
    }
    const yes = createCharacter({ body });
    run(yes, 90, { seated: true });
    near(yes.joints.hips.position.y, sat.hips, 0.005, `${body}: seated true is fully seated`);
    run(yes, 120, { seated: 1, dead: true });
    assert.ok(bounds(yes, (n) => n === 'head').max.y < 0.7, `${body}: death still wins over the seat`);
    yes.dispose(); half.dispose();

    // Standing up again returns exactly to the idle pose.
    worst = 0; prev = knee(ch);
    run(ch, 120, {}, () => { worst = Math.max(worst, Math.abs(knee(ch) - prev) / DT); prev = knee(ch); });
    assert.ok(worst < 15, `${body}: standing up is eased (${worst.toFixed(1)} rad/s)`);
    near(J.hips.position.y, stand.hips, 0.012, `${body}: back to standing height`);
    near(knee(ch), stand.knee, 0.03, `${body}: legs straight again`);
    assert.ok(world(J.armL.wrist).distanceTo(stand.wrist) < 0.04, `${body}: arms back at the sides`);
    ch.dispose();
  }
});

test('every pose, seated included, keeps every vertex of every look finite and near the body', () => {
  const poses = {
    idle: {}, walk: { speed: 1.6 }, run: { speed: P.WALK }, sprint: { speed: P.SPRINT, sprint: 1 }, windup: { windup: true }, jump: { grounded: false, vy: 5, speed: 4 },
    fall: { grounded: false, vy: -9 }, crouch: { crouch: true, speed: P.CROUCH }, swim: { swim: true, speed: P.SWIM, grounded: false }, tread: { swim: true },
    aim: { aim: 1, aimPitch: 0.4, aimYaw: -0.5 }, fire: { aim: 1, fire: 1 }, reload: { aim: 1, reload: 0.5 }, flinch: { flinch: 1, flinchSide: -1 },
    dead: { dead: true }, carry: { carry: 1, speed: 3 }, seated: { seated: 1 }, driving: { seated: 1, speed: 19, turn: 1.5 }, seatedAim: { seated: 1, aim: 1, aimYaw: 0.6 }
  };
  const v = V3();
  let checked = 0;
  for (const body of ids('body')) for (const [li, look] of [{}, { hair: 'long', outfit: 'drifter' }, { hair: 'ponytail', outfit: 'tactical' }, { hair: 'curly', outfit: 'street' }].entries()) {
    const ch = createCharacter({ body, ...look });
    for (const [name, pose] of Object.entries(poses)) {
      ch.setCarry(name === 'carry' ? 1 : 0.3);
      run(ch, 45, pose);
      ch.group.updateMatrixWorld(true);
      const label = `${body}/${li}/${name}`;
      assertFinite(ch, label);
      for (const m of meshesOf(ch)) {
        assert.ok(m.matrixWorld.elements.every(Number.isFinite), `${label}: ${m.name} has a finite world matrix`);
        const pos = m.geometry.attributes.position;
        for (let i = 0; i < pos.count; i += 1) {
          v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
          assert.ok(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z), `${label}: ${m.name} vertex ${i} is not finite`);
          assert.ok(Math.abs(v.x) < 1.6 && v.y > -1.2 && v.y < 3 && Math.abs(v.z) < 2.6, `${label}: ${m.name} vertex ${i} has flown off to ${v.toArray()}`);
        }
        checked += pos.count;
      }
    }
    ch.dispose();
  }
  process.stdout.write(`    ${checked} vertex positions checked\n`);
});

test('strand groups sway: the tail tip lags and whips, loose strands trail and never swing into the face', () => {
  const ch = createCharacter();
  const tip = ch.group.getObjectByName('hairTipJoint'), front = ch.group.getObjectByName('hairFrontJoint');
  assert.ok(tip && front && tip.parent === ch.joints.hair && front.parent === ch.joints.head, 'the tail tip hangs off the tail, the strands off the head');
  assert.ok(ch.group.getObjectByName('hairTip').parent === tip && ch.group.getObjectByName('hairFront').parent === front);
  run(ch, 120, {});
  near(tip.rotation.x, 0, 0.01, 'at rest the tail hangs in one line');
  const rest = ch.joints.hair.rotation.x;
  let lag = 0, frontMax = -9, frontMin = 9, tipMin = 9, tipMax = -9;
  run(ch, 30, { speed: P.SPRINT }, () => { lag = Math.max(lag, tip.rotation.x); });
  assert.ok(ch.joints.hair.rotation.x < rest - 0.2, 'the tail streams back in a sprint');
  assert.ok(lag > 0.05, `and its tip follows a beat behind (${lag})`);
  run(ch, 240, { speed: P.SPRINT }, () => {
    frontMax = Math.max(frontMax, front.rotation.x); frontMin = Math.min(frontMin, front.rotation.x);
    tipMin = Math.min(tipMin, tip.rotation.x); tipMax = Math.max(tipMax, tip.rotation.x);
  });
  assert.ok(tipMax - tipMin > 0.04, `the tip bounces with the stride (${tipMin}..${tipMax})`);
  assert.ok(frontMin < -0.05 && frontMax <= 0.08, `strands trail back and never forward into the face (${frontMin}..${frontMax})`);
  // Looking down or crouching cannot fold the tail through the skull.
  run(ch, 90, { crouch: true, aim: 1, aimPitch: -1 });
  assert.ok(ch.joints.hair.rotation.x <= 0.3 + 1e-9, `the tail is stopped by the head (${ch.joints.hair.rotation.x})`);
  run(ch, 200, {});
  near(ch.joints.hair.rotation.x, rest, 0.03, 'the tail settles');
  near(tip.rotation.x, 0, 0.02, 'and so does its tip');
  near(front.rotation.x, 0.3 * rest, 0.03, 'and the strands');
  ch.dispose();
});

assert.ok(frames >= 2000, 'stepped at least 2,000 frames');
if (process.env.TEST_TIMES) process.stdout.write(`\nslowest:\n${slow.join('\n')}\n`);
process.stdout.write(`\n${passed} tests passed, ${frames} frames stepped\n`);
