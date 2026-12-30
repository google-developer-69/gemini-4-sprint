// Realistic-body tests. Run from the tidebreak folder: node tests/avatar.test.mjs
// Nothing here needs a browser: the model file is read straight off disk (its skeleton and clips,
// not its pictures) and worn by a real built-in character.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { DEFAULT_LOOK, LOOKS, normaliseLook } from '../src/config.js';
import { createCharacter } from '../src/character.js';
import {
  AVATAR_URL, CLIPS, BONE_MAP, locomotionWeights, gaitFrequency, clipWeights, layerWeights,
  createAvatarBody, loadAvatar, useAvatar, avatarState
} from '../src/avatar.js';

const here = dirname(fileURLToPath(import.meta.url));
const MODEL = join(here, '..', AVATAR_URL);
const DT = 1 / 60;
let passed = 0, frames = 0;
function test(name, fn) { fn(); passed += 1; process.stdout.write(`ok  ${name}\n`); }
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: got ${a}, wanted ${b} +/- ${tol}`);

// ---- a small reader for the parts of the .glb these tests need ----
function readModel(file) {
  const buf = readFileSync(file);
  assert.equal(buf.readUInt32LE(0), 0x46546c67, 'a binary glTF file');
  const jsonLength = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLength).toString('utf8'));
  const bin = buf.subarray(20 + jsonLength + 8);
  const floats = (index) => {
    const acc = gltf.accessors[index], view = gltf.bufferViews[acc.bufferView];
    const size = { SCALAR: 1, VEC3: 3, VEC4: 4 }[acc.type];
    const out = new Float32Array(acc.count * size);
    for (let i = 0; i < out.length; i++) out[i] = bin.readFloatLE(view.byteOffset + (acc.byteOffset || 0) + i * 4);
    return out;
  };
  const joints = new Set(gltf.skins[0].joints);
  const objects = gltf.nodes.map((n, i) => {
    const o = joints.has(i) ? new THREE.Bone() : new THREE.Object3D();
    o.name = n.name;
    if (n.translation) o.position.fromArray(n.translation);
    if (n.rotation) o.quaternion.fromArray(n.rotation);
    return o;
  });
  gltf.nodes.forEach((n, i) => { for (const c of n.children || []) objects[i].add(objects[c]); });
  const scene = new THREE.Group();
  for (const i of gltf.scenes[0].nodes) if (!gltf.nodes[i].mesh && gltf.nodes[i].mesh !== 0) scene.add(objects[i]);
  // one skinned triangle stands in for the body
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0], 3));
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(12).fill(0), 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial());
  scene.add(mesh);
  scene.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(gltf.skins[0].joints.map((i) => objects[i])));
  const animations = gltf.animations.map((a) => new THREE.AnimationClip(a.name, -1, a.channels.map((ch) => {
    const s = a.samplers[ch.sampler], name = gltf.nodes[ch.target.node].name;
    return ch.target.path === 'rotation'
      ? new THREE.QuaternionKeyframeTrack(`${name}.quaternion`, floats(s.input), floats(s.output))
      : new THREE.VectorKeyframeTrack(`${name}.position`, floats(s.input), floats(s.output));
  })));
  return { gltf, scene, animations };
}
const model = readModel(MODEL);

const finite = (body) => {
  for (const name of Object.keys(body.bones)) {
    const b = body.bones[name];
    for (const v of [...b.quaternion.toArray(), ...b.position.toArray()]) assert.ok(Number.isFinite(v), `${name} is finite`);
  }
};
const dirOf = (a, b) => b.getWorldPosition(new THREE.Vector3()).sub(a.getWorldPosition(new THREE.Vector3())).normalize();
function run(ch, n, pose) { for (let i = 0; i < n; i++) { ch.update(DT, pose); frames += 1; } }
function wear() {
  const ch = createCharacter(DEFAULT_LOOK);
  const body = createAvatarBody(ch, model);
  assert.equal(ch.setOverlay(body), true);
  return { ch, body };
}

test('the look has a style, realistic by default, and old saved looks pick it up', () => {
  assert.deepEqual(LOOKS.style.map((o) => o.id), ['realistic', 'custom']);
  assert.equal(Object.keys(LOOKS)[0], 'style', 'the style row comes first on the customise screen');
  assert.equal(DEFAULT_LOOK.style, 'realistic');
  assert.equal(normaliseLook({ body: 'male', hair: 'bun' }).style, 'realistic');
  assert.equal(normaliseLook({ style: 'custom' }).style, 'custom');
  assert.equal(normaliseLook({ style: 'photo' }).style, 'realistic');
});

test('the model file is small, and has every bone and clip the code names', () => {
  assert.ok(statSync(MODEL).size < 15 * 1024 * 1024, 'under the 15 MB download budget');
  const names = new Set(model.gltf.nodes.map((n) => n.name));
  for (const [bone, parent] of BONE_MAP) {
    assert.ok(names.has(bone), `bone ${bone}`);
    if (parent) assert.ok(names.has(parent), `bone ${parent}`);
  }
  for (const name of Object.keys(CLIPS)) {
    const clip = model.animations.find((c) => c.name === name);
    assert.ok(clip, `clip ${name}`);
    near(clip.duration, CLIPS[name].duration, 0.002, `${name} lasts as long as the code says`);
  }
  const tris = model.gltf.meshes[0].primitives.reduce((n, p) => n + model.gltf.accessors[p.indices].count / 3, 0);
  assert.ok(tris > 5000 && tris < 20000, `a real sculpt, well inside the character budget: ${tris} triangles`);
  assert.match(model.gltf.asset.copyright, /Microsoft/);
});

test('bone map: parents come first, and every joint exists on the built-in character', () => {
  const ch = createCharacter(DEFAULT_LOOK);
  const seen = new Set();
  for (const [bone, parent, path, layer] of BONE_MAP) {
    if (parent) assert.ok(seen.has(parent), `${parent} comes before ${bone}`);
    assert.ok(!seen.has(bone), `${bone} is mapped once`);
    seen.add(bone);
    assert.ok(['body', 'spine', 'head', 'arms'].includes(layer));
    if (path) assert.ok(path.split('.').reduce((o, k) => o && o[k], ch.joints) instanceof THREE.Object3D, `joint ${path}`);
  }
  for (const side of ['L', 'R']) for (const part of ['Thigh', 'Calf', 'Foot', 'UpperArm', 'Forearm', 'Hand']) assert.ok(seen.has(`Bip01_${side}_${part}`));
  ch.dispose();
});

test('stride clips: weights add up to 1, each clip owns its own speed, standing is idle', () => {
  assert.deepEqual(locomotionWeights(0), { idle: 1, walk: 0, run: 0, sprint: 0 });
  for (const name of ['walk', 'run', 'sprint']) near(locomotionWeights(CLIPS[name].speed)[name], 1, 1e-9, `${name} at its own speed`);
  assert.equal(locomotionWeights(9.6).sprint, 1, 'faster than the fastest clip is still the sprint clip');
  let last = locomotionWeights(0);
  for (let v = 0; v <= 11; v += 0.05) {
    const w = locomotionWeights(v), sum = w.idle + w.walk + w.run + w.sprint;
    near(sum, 1, 1e-9, `sum at ${v}`);
    for (const k of Object.keys(w)) { assert.ok(w[k] >= 0 && w[k] <= 1); assert.ok(Math.abs(w[k] - last[k]) < 0.2, `${k} does not jump at ${v}`); }
    assert.ok(Object.values(w).filter((x) => x > 0).length <= 2, 'never more than two clips at once');
    last = w;
  }
  for (const bad of [NaN, undefined, -3, Infinity]) near(Object.values(locomotionWeights(bad)).reduce((a, b) => a + b, 0), 1, 1e-9, `bad speed ${bad}`);
});

test('stride pace: a clip at its own speed plays at its own pace, and the feet keep up with the ground within limits', () => {
  for (const name of ['walk', 'run', 'sprint']) near(gaitFrequency(CLIPS[name].speed, locomotionWeights(CLIPS[name].speed)), 1 / CLIPS[name].duration, 1e-6, name);
  // the game's own speeds: 6 m/s is the sprint clip a little hurried, with no sliding at all
  const f6 = gaitFrequency(6, locomotionWeights(6));
  near(f6 * CLIPS.sprint.duration, 6 / CLIPS.sprint.speed, 1e-6, 'at 6 m/s the clip is sped up by exactly the speed ratio');
  const f96 = gaitFrequency(9.6, locomotionWeights(9.6));
  near(f96 * CLIPS.sprint.duration, 1.5, 1e-6, 'a full sprint is capped at one and a half times the clip');
  assert.ok(gaitFrequency(0.2, locomotionWeights(0.2)) >= 0.6 / CLIPS.walk.duration - 1e-9, 'a shuffle is never slower than 0.6 of the walk');
  assert.ok(Number.isFinite(gaitFrequency(0, locomotionWeights(0))));
});

test('clip and layer weights follow the pose', () => {
  const still = clipWeights(0, { crouch: 1, move: 0 });
  near(still.crouch, 1, 1e-9, 'a still crouch is the crouch clip');
  near(still.idle, 0, 1e-9, 'and nothing else');
  const moving = clipWeights(3, { crouch: 1, move: 1 });
  near(moving.crouch, 0, 1e-9, 'a moving crouch leaves the still clip');
  for (const [v, b] of [[0, {}], [2, { crouch: 0.4, move: 0.6 }], [7, { crouch: 1, move: 1 }], [0, undefined]]) {
    near(Object.values(clipWeights(v, b)).reduce((a, c) => a + c, 0), 1, 1e-9, 'clip weights add up to 1');
  }
  assert.deepEqual(layerWeights({}), { body: 0, spine: 0, head: 0, arms: 0 });
  assert.deepEqual(layerWeights(undefined), { body: 0, spine: 0, head: 0, arms: 0 });
  for (const key of ['air', 'swim', 'dead', 'seat', 'wind']) {
    assert.deepEqual(layerWeights({ [key]: 1 }), { body: 1, spine: 1, head: 1, arms: 1 }, `${key} takes the whole body`);
  }
  assert.equal(layerWeights({ crouch: 1, move: 1 }).body, 1, 'so does a crouch-walk');
  assert.equal(layerWeights({ crouch: 1, move: 0 }).body, 0, 'but not a still crouch');
  const aim = layerWeights({ gun: 1 });
  assert.equal(aim.body, 0, 'aiming leaves the legs to the clips');
  assert.equal(aim.arms, 1); assert.equal(aim.head, 1);
  assert.ok(aim.spine > 0.5 && aim.spine < 1);
  assert.equal(layerWeights({ reload: 1 }).arms, 1);
  const odd = layerWeights({ air: 7, gun: -2, flinch: NaN });
  for (const k of Object.keys(odd)) assert.ok(odd[k] >= 0 && odd[k] <= 1);
  for (const k of ['spine', 'head', 'arms']) for (const b of [{ air: 0.3, gun: 0.2 }, { flinch: 0.5 }, { reload: 0.4, seat: 0.1 }]) assert.ok(layerWeights(b)[k] >= layerWeights(b).body);
});

test('wearing the model hides the built-in body but keeps the pack and the pistol', () => {
  const { ch, body } = wear();
  const visible = [];
  ch.group.traverse((o) => { if (o.isMesh && !o.isSkinnedMesh && o.visible) visible.push(o.name); });
  for (const name of visible) assert.ok(body.keep.includes(name), `${name} should be hidden`);
  assert.ok(visible.includes('pack') && visible.includes('gun'));
  assert.equal(body.root.parent, ch.group);
  assert.equal(ch.overlay, body);
  ch.setLook({ outfit: 'drifter', hair: 'long' });          // a rebuild must not bring the old body back
  ch.group.traverse((o) => { if (o.isMesh && !o.isSkinnedMesh && o.visible) assert.ok(body.keep.includes(o.name), `${o.name} after setLook`); });
  ch.setOverlay(null);
  assert.equal(ch.overlay, null);
  assert.equal(body.root.parent, null, 'the model leaves the character');
  ch.group.traverse((o) => { if (o.isMesh && !['packRoll', 'packPouch'].includes(o.name)) assert.ok(o.visible, `${o.name} is back`); });
  const gun = ch.group.getObjectByName('gun');
  assert.ok(gun.parent === ch.joints.legR.hip || gun.parent === ch.joints.armR.wrist, 'the pistol is back on the built-in body');
  ch.dispose();
});

test('every state runs without a bad number, and the pistol rides in the model\'s hand', () => {
  const { ch, body } = wear();
  const states = [
    {}, { speed: 1.3, grounded: true }, { speed: 6, grounded: true }, { speed: 9.6, sprint: 1, grounded: true },
    { speed: 6, grounded: false, vy: 6 }, { speed: 6, grounded: false, vy: -8 }, { crouch: true }, { crouch: true, speed: 3 },
    { swim: true, speed: 0 }, { swim: true, speed: 3.2 }, { seated: 1, turn: 1.2, speed: 12 }, { aim: 1, aimPitch: 0.4, aimYaw: -0.5 },
    { aim: 1, speed: 6, aimPitch: -0.6, aimYaw: 0.8, fire: 1 }, { reload: 0.5 }, { flinch: 1, flinchSide: -1 }, { windup: true }, { dead: true },
    { speed: NaN, vy: Infinity, aimPitch: NaN, turn: NaN }
  ];
  for (const pose of states) {
    run(ch, 45, pose);
    finite(body);
    const sum = Object.values(body.weights.clips).reduce((a, b) => a + b, 0);
    near(sum, 1, 1e-6, 'clip weights');
  }
  run(ch, 30, { aim: 1 });
  const gun = ch.group.getObjectByName('gun');
  assert.equal(gun.parent, body.bones.Bip01_R_Hand, 'aiming: the pistol is in the right hand');
  assert.equal(ch.gunDrawn, true);
  const muzzle = ch.muzzle.getWorldPosition(new THREE.Vector3()), hand = body.bones.Bip01_R_Hand.getWorldPosition(new THREE.Vector3());
  assert.ok(muzzle.distanceTo(hand) < 0.35, 'the muzzle is a pistol\'s length from the hand');
  run(ch, 60 * 5, {});
  assert.equal(gun.parent, body.bones.Bip01_R_Thigh, 'left alone it goes back to the thigh');
  assert.ok(gun.visible);
  ch.dispose();
  assert.equal(body.root.parent, null);
});

test('standing still the model plays its own clip; in the air it copies the built-in joints', () => {
  const { ch, body } = wear();
  run(ch, 90, {});
  assert.deepEqual(body.weights.layers, { body: 0, spine: 0, head: 0, arms: 0 });
  ch.group.updateMatrixWorld(true);
  const head = body.bones.Bip01_Head.getWorldPosition(new THREE.Vector3()), foot = body.bones.Bip01_L_Foot.getWorldPosition(new THREE.Vector3());
  assert.ok(head.y > 1.5 && head.y < 1.75, `standing tall: head at ${head.y}`);
  assert.ok(foot.y > 0.03 && foot.y < 0.15, `feet on the ground: ankle at ${foot.y}`);
  const nose = body.bones.Bip01_MNose.getWorldPosition(new THREE.Vector3());
  assert.ok(nose.z < head.z - 0.05, 'the model faces -Z like every character');
  const lHand = body.bones.Bip01_L_Hand.getWorldPosition(new THREE.Vector3());
  assert.ok(lHand.x < -0.1, 'its left hand is on the character\'s left (-X)');

  const j = ch.joints, b = body.bones;
  const pairs = [
    [j.legL.hip, j.legL.knee, b.Bip01_L_Thigh, b.Bip01_L_Calf], [j.legR.knee, j.legR.ankle, b.Bip01_R_Calf, b.Bip01_R_Foot],
    [j.armL.shoulder, j.armL.elbow, b.Bip01_L_UpperArm, b.Bip01_L_Forearm], [j.armR.elbow, j.armR.wrist, b.Bip01_R_Forearm, b.Bip01_R_Hand]
  ];
  for (const pose of [{ speed: 6, grounded: false, vy: 5 }, { swim: true, speed: 3.2 }, { seated: 1, turn: -1 }, { dead: true }]) {
    run(ch, 120, pose);
    near(body.weights.layers.body, 1, 1e-3, 'the whole body follows the joints');
    ch.group.updateMatrixWorld(true);
    for (const [ja, jb, ba, bb] of pairs) {
      const angle = dirOf(ja, jb).angleTo(dirOf(ba, bb));
      assert.ok(angle < 0.02, `${ba.name} points where its joint does (${angle.toFixed(3)} rad, pose ${JSON.stringify(pose)})`);
    }
    // the hips are where the built-in ones are, give or take the difference in leg length
    const hips = j.pelvis.getWorldPosition(new THREE.Vector3());
    const mid = b.Bip01_L_Thigh.getWorldPosition(new THREE.Vector3()).add(b.Bip01_R_Thigh.getWorldPosition(new THREE.Vector3())).multiplyScalar(0.5);
    assert.ok(hips.distanceTo(mid) < 0.08, `hips within 8 cm of the built-in hips (${hips.distanceTo(mid).toFixed(3)})`);
  }
  // aiming: arms follow the joints, legs stay with the clip
  run(ch, 120, { aim: 1, aimPitch: 0.2, aimYaw: 0.3 });
  ch.group.updateMatrixWorld(true);
  assert.ok(dirOf(j.armR.elbow, j.armR.wrist).angleTo(dirOf(b.Bip01_R_Forearm, b.Bip01_R_Hand)) < 0.02, 'the gun arm points where the built-in one does');
  near(body.weights.layers.body, 0, 1e-3, 'the legs stay with the clip');
  ch.dispose();
});

test('the pack sits on the model\'s back in every state', () => {
  const { ch, body } = wear();
  for (const pose of [{}, { speed: 6 }, { swim: true, speed: 3 }, { seated: 1 }, { crouch: true }]) {
    run(ch, 60, pose);
    ch.group.updateMatrixWorld(true);
    const pack = ch.joints.pack.getWorldPosition(new THREE.Vector3()), spine = body.bones.Bip01_Spine2.getWorldPosition(new THREE.Vector3());
    assert.ok(pack.distanceTo(spine) < 0.45, `pack within reach of the upper spine (${pack.distanceTo(spine).toFixed(2)} m)`);
  }
  ch.setOverlay(null);
  assert.deepEqual(ch.joints.pack.quaternion.toArray(), [0, 0, 0, 1], 'taking the model off puts the pack back');
  ch.dispose();
});

test('an overlay that throws is dropped and the built-in body comes back', () => {
  const ch = createCharacter(DEFAULT_LOOK);
  let released = 0;
  ch.setOverlay({ keep: [], update() { throw new Error('boom'); }, release() { released += 1; } });
  assert.doesNotThrow(() => run(ch, 3, { speed: 4 }));
  assert.equal(ch.overlay, null);
  assert.equal(released, 1);
  ch.group.traverse((o) => { if (o.isMesh && !['packRoll', 'packPouch'].includes(o.name)) assert.ok(o.visible, `${o.name} is drawn again`); });
  ch.setOverlay({ keep: ['gun'], update() {}, placeGun() { throw new Error('bang'); } });
  assert.equal(ch.overlay, null, 'a failing placeGun drops it too');
  assert.equal(ch.setOverlay({ nothing: true }), false, 'something that is not an overlay is refused');
  ch.dispose();
  assert.equal(ch.setOverlay({ update() {} }), false, 'a disposed character takes no overlay');
});

await (async () => {
  // No server and no DOM here: loading must fail quietly and leave the built-in body alone.
  const ch = createCharacter(DEFAULT_LOOK);
  useAvatar(ch, true);
  const template = await loadAvatar();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(template, null);
  assert.equal(avatarState.status, 'failed');
  assert.equal(ch.overlay, null);
  run(ch, 10, { speed: 6 });
  ch.group.traverse((o) => { if (o.isMesh && !['packRoll', 'packPouch'].includes(o.name)) assert.ok(o.visible); });
  useAvatar(ch, false);
  useAvatar(null, true);
  ch.dispose();
  passed += 1;
  process.stdout.write('ok  a model that cannot be loaded leaves the built-in body in place, without an error\n');
})();

assert.ok(frames >= 1500, 'stepped at least 1,500 frames');
process.stdout.write(`\n${passed} tests passed, ${frames} frames stepped\n`);
