// The realistic body: a sculpted, textured, skinned model (Microsoft Rocketbox "Female_Adult_04",
// MIT, see vendor/models/README.md) worn over the built-in character. The built-in character keeps
// running underneath, unseen: it still owns the pose logic, the pistol and the pack, and it is what
// the player sees until the model has loaded, or for good if loading fails.
//
// Standing, walking, running, sprinting and the still crouch play the model's own motion-captured
// clips, chosen and paced from the same pose the built-in character gets. Everything those clips do
// not cover (jumping and falling, swimming, sitting in a vehicle, dying, crouch-walking, aiming,
// reloading, flinching) is copied bone by bone from the built-in character's joints.
//
// Loading needs a browser. Importing this file, and everything in it that works on plain numbers
// or on a skeleton handed in, runs in Node too.
import * as THREE from 'three';
import { GLTFLoader } from '../vendor/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from '../vendor/addons/utils/SkeletonUtils.js';
import { clamp, smoothstep } from './util.js';

export const AVATAR_URL = 'vendor/models/rocketbox-female-adult-04.glb';

/** The clips in the model file: ground speed each was captured at (m/s) and its length (s). */
export const CLIPS = {
  idle: { speed: 0, duration: 2.667 },
  walk: { speed: 1.294, duration: 1.233 },
  run: { speed: 3.157, duration: 0.833 },
  sprint: { speed: 5.378, duration: 0.7 },
  crouch: { speed: 0, duration: 4 }
};
const GAIT = ['walk', 'run', 'sprint'];
const RATE_MIN = 0.6, RATE_MAX = 1.5;      // how far a stride clip may be slowed or hurried to match the ground

/**
 * Which bone of the model follows which joint of the built-in character, parents before children.
 * [bone, parent bone, joint path or null (hold the rest pose), layer]
 */
export const BONE_MAP = [
  ['Bip01', null, 'pelvis', 'body'],
  ['Bip01_Pelvis', 'Bip01', null, 'body'],
  ['Bip01_Spine', 'Bip01_Pelvis', null, 'body'],
  ['Bip01_L_Thigh', 'Bip01_Spine', 'legL.hip', 'body'],
  ['Bip01_L_Calf', 'Bip01_L_Thigh', 'legL.knee', 'body'],
  ['Bip01_L_Foot', 'Bip01_L_Calf', 'legL.ankle', 'body'],
  ['Bip01_R_Thigh', 'Bip01_Spine', 'legR.hip', 'body'],
  ['Bip01_R_Calf', 'Bip01_R_Thigh', 'legR.knee', 'body'],
  ['Bip01_R_Foot', 'Bip01_R_Calf', 'legR.ankle', 'body'],
  ['Bip01_Spine1', 'Bip01_Spine', 'spine', 'spine'],
  ['Bip01_Spine2', 'Bip01_Spine1', 'chest', 'spine'],
  ['Bip01_Neck', 'Bip01_Spine2', 'neck', 'head'],
  ['Bip01_Head', 'Bip01_Neck', 'head', 'head'],
  ['Bip01_L_Clavicle', 'Bip01_Neck', 'chest', 'arms'],
  ['Bip01_L_UpperArm', 'Bip01_L_Clavicle', 'armL.shoulder', 'arms'],
  ['Bip01_L_Forearm', 'Bip01_L_UpperArm', 'armL.elbow', 'arms'],
  ['Bip01_L_Hand', 'Bip01_L_Forearm', 'armL.wrist', 'arms'],
  ['Bip01_R_Clavicle', 'Bip01_Neck', 'chest', 'arms'],
  ['Bip01_R_UpperArm', 'Bip01_R_Clavicle', 'armR.shoulder', 'arms'],
  ['Bip01_R_Forearm', 'Bip01_R_UpperArm', 'armR.elbow', 'arms'],
  ['Bip01_R_Hand', 'Bip01_R_Forearm', 'armR.wrist', 'arms']
];
// Limbs that hang straight down in the built-in character's rest pose: [bone, the bone at its far end].
const STRAIGHT = [
  ['Bip01_L_UpperArm', 'Bip01_L_Forearm'], ['Bip01_L_Forearm', 'Bip01_L_Hand'],
  ['Bip01_R_UpperArm', 'Bip01_R_Forearm'], ['Bip01_R_Forearm', 'Bip01_R_Hand'],
  ['Bip01_L_Thigh', 'Bip01_L_Calf'], ['Bip01_L_Calf', 'Bip01_L_Foot'],
  ['Bip01_R_Thigh', 'Bip01_R_Calf'], ['Bip01_R_Calf', 'Bip01_R_Foot']
];
const KEEP = ['pack', 'packRoll', 'packPouch', 'gun'];   // built-in meshes that stay drawn on the model

const PACK = { Y: 1.0, Z: 0.118 };                      // where the pack sits on the model's back (metres, feet at 0)
const GRIP = { x: 0, y: -0.012, z: -0.02 };              // nudge of the pistol in the model's hand, in the built-in hand's space
const FINGERS = ['Finger1', 'Finger11', 'Finger12', 'Finger2', 'Finger21', 'Finger22', 'Finger3', 'Finger31', 'Finger32', 'Finger4', 'Finger41', 'Finger42'];
const CURL = 0.6, CURL_SUPPORT = 0.45;                   // radians each finger joint closes: the gun hand, the hand under it

const num = (v, fallback) => (Number.isFinite(v) ? v : fallback);

/** How much of each stride clip to play at a ground speed. The four weights add up to 1. */
export function locomotionWeights(speedIn) {
  const speed = Math.max(0, num(speedIn, 0));
  const out = { idle: 0, walk: 0, run: 0, sprint: 0 };
  const stops = [['idle', 0], ['walk', CLIPS.walk.speed], ['run', CLIPS.run.speed], ['sprint', CLIPS.sprint.speed]];
  if (speed >= CLIPS.sprint.speed) { out.sprint = 1; return out; }
  for (let i = 0; i < stops.length - 1; i++) {
    const [a, va] = stops[i], [b, vb] = stops[i + 1];
    if (speed <= vb) {
      const t = clamp((speed - va) / (vb - va), 0, 1);
      // leave standing quickly: a slow shuffle reads better as a short walk than as a slide
      const e = i === 0 ? smoothstep(0, 0.6, t) : t;
      out[a] = 1 - e; out[b] = e;
      return out;
    }
  }
  return out;
}

/**
 * Strides per second for a ground speed and the stride weights in use: the blended clips' own
 * pace, hurried or slowed (within limits) so the feet cover the ground actually travelled.
 */
export function gaitFrequency(speedIn, w) {
  const speed = Math.max(0, num(speedIn, 0));
  let sum = 0, freq = 0, natural = 0;
  for (const name of GAIT) { sum += w[name]; freq += w[name] / CLIPS[name].duration; natural += w[name] * CLIPS[name].speed; }
  if (!(sum > 1e-4)) return 1 / CLIPS.walk.duration;
  freq /= sum; natural /= sum;
  return freq * clamp(speed / natural, RATE_MIN, RATE_MAX);
}

/**
 * Clip weights for a pose. `blend` holds the built-in character's eased weights (crouch, move...).
 * A still crouch takes over from the stride clips; whatever is left goes to idle so the sum is 1.
 */
export function clipWeights(speed, blend) {
  const b = blend || {};
  const w = locomotionWeights(speed);
  const still = clamp(num(b.crouch, 0), 0, 1) * (1 - clamp(num(b.move, 0), 0, 1));
  for (const name of Object.keys(w)) w[name] *= 1 - still;
  w.crouch = still;
  return w;
}

/**
 * How far each part of the body follows the built-in character's joints rather than a clip, 0..1.
 * The whole body does while airborne, swimming, dead, seated, winding up a jump or crouch-walking;
 * arms, head and (mostly) the spine also do whenever the pistol is up, reloading or on a flinch.
 */
export function layerWeights(blend) {
  const b = blend || {};
  const v = (x) => clamp(num(x, 0), 0, 1);
  const body = Math.max(v(b.air), v(b.swim), v(b.dead), v(b.seat), v(b.wind), v(b.crouch) * v(b.move));
  const gun = v(b.gun), reload = v(b.reload), flinch = v(b.flinch);
  const head = Math.max(body, gun);
  return {
    body,
    spine: Math.max(body, 0.85 * gun, 0.5 * reload, flinch),
    head,
    arms: Math.max(head, reload, flinch)
  };
}

const pathOf = (joints, path) => path.split('.').reduce((o, key) => (o ? o[key] : undefined), joints);

/**
 * Builds the stand-in body for one character from a loaded model
 * (`template` is `{ scene, animations }`, as GLTFLoader returns). The result is an overlay for
 * `character.setOverlay`: `{ isAvatar, keep, root, update(dt, pose, blend), placeGun(), release() }`.
 */
export function createAvatarBody(character, template) {
  const joints = character.joints;
  const root = new THREE.Group();
  root.name = 'avatar';
  root.rotation.y = Math.PI;                             // the model faces +Z, the game's characters face -Z
  const model = cloneSkinned(template.scene);
  root.add(model);

  const bones = {};
  const skinned = [];
  model.traverse((o) => {
    if (o.name && !o.isMesh && !bones[o.name]) bones[o.name] = o;   // the rig's root is a plain node, not a skin joint
    if (o.isSkinnedMesh) { o.frustumCulled = false; o.castShadow = true; o.receiveShadow = true; skinned.push(o); }
  });
  const chain = BONE_MAP.map(([name, parent, path, layer]) => {
    const bone = bones[name];
    if (!bone) throw new Error(`avatar: the model has no bone ${name}`);
    const joint = path ? pathOf(joints, path) : null;
    if (path && !joint) throw new Error(`avatar: the character has no joint ${path}`);
    return { name, bone, joint, layer, parent: -1, parentName: parent, rest: bone.quaternion.clone(), offset: new THREE.Quaternion(), world: new THREE.Quaternion() };
  });
  chain.forEach((c) => { c.parent = c.parentName ? chain.findIndex((p) => p.name === c.parentName) : -1; });
  const byName = Object.fromEntries(chain.map((c) => [c.name, c]));
  const rootBone = bones.Bip01;

  const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3();
  const qA = new THREE.Quaternion(), qB = new THREE.Quaternion(), qC = new THREE.Quaternion();
  const mA = new THREE.Matrix4();
  const DOWN = new THREE.Vector3(0, -1, 0), ONE = new THREE.Vector3(1, 1, 1);

  // --- clips ---
  const mixer = new THREE.AnimationMixer(model);
  const actions = {};
  for (const name of Object.keys(CLIPS)) {
    const clip = THREE.AnimationClip.findByName(template.animations, name);
    if (!clip) throw new Error(`avatar: the model has no clip ${name}`);
    const action = mixer.clipAction(clip);
    action.setLoop(THREE.LoopRepeat, Infinity);
    action.enabled = true;
    action.setEffectiveWeight(name === 'idle' ? 1 : 0);
    if (GAIT.includes(name)) action.timeScale = 0;       // stride clips are scrubbed by hand, in step with each other
    action.play();
    actions[name] = action;
  }
  // --- reference pose: the model standing at ease (the first frame of its idle clip) with its
  // limbs then straightened the way the built-in character rests, measured before it joins the
  // character, so "world" here is the character's own space ---
  mixer.update(0);
  for (const c of chain) c.rest.copy(c.bone.quaternion);
  root.updateMatrixWorld(true);
  const flat = { L: bones.Bip01_L_Foot.getWorldQuaternion(new THREE.Quaternion()), R: bones.Bip01_R_Foot.getWorldQuaternion(new THREE.Quaternion()) };
  for (const [name, endName] of STRAIGHT) {
    const bone = bones[name], end = bones[endName];
    root.updateMatrixWorld(true);
    vA.setFromMatrixPosition(bone.matrixWorld);
    vB.setFromMatrixPosition(end.matrixWorld).sub(vA).normalize();
    qA.setFromUnitVectors(vB, DOWN);
    bone.getWorldQuaternion(qB).premultiply(qA);
    bone.parent.getWorldQuaternion(qC).invert();
    bone.quaternion.copy(qC.multiply(qB));
  }
  root.updateMatrixWorld(true);
  for (const c of chain) c.bone.getWorldQuaternion(c.offset);
  byName.Bip01_L_Foot.offset.copy(flat.L);                // feet stay flat on the ground, as modelled
  byName.Bip01_R_Foot.offset.copy(flat.R);
  const hipMid = new THREE.Vector3().setFromMatrixPosition(bones.Bip01_L_Thigh.matrixWorld)
    .add(vA.setFromMatrixPosition(bones.Bip01_R_Thigh.matrixWorld)).multiplyScalar(0.5);
  const hipHeight = hipMid.y;
  const rootFromHips = new THREE.Vector3().setFromMatrixPosition(rootBone.matrixWorld).sub(hipMid);
  // the pack rides on the upper spine
  const packOnSpine = new THREE.Matrix4().copy(bones.Bip01_Spine2.matrixWorld).invert()
    .multiply(mA.compose(vA.set(0, PACK.Y, PACK.Z), qA.identity(), ONE));
  for (const c of chain) c.bone.quaternion.copy(c.rest);
  root.updateMatrixWorld(true);

  let cycle = 0, time = 0, gunBone = null, released = false;
  const fingersOf = (side) => FINGERS.map((f) => bones[`Bip01_${side}_${f}`]).filter(Boolean);
  const fingers = fingersOf('R'), fingersL = fingersOf('L');
  const lids = [['Bip01_LEyeBlinkTop', -0.0105, 0.0026], ['Bip01_REyeBlinkTop', -0.0105, 0.0026], ['Bip01_LEyeBlinkBottom', 0.0035, -0.001], ['Bip01_REyeBlinkBottom', 0.0035, -0.001]]
    .filter(([name]) => bones[name]).map(([name, dx, dy]) => ({ bone: bones[name], rest: bones[name].position.clone(), dx, dy }));
  const weights = { clips: null, layers: null };

  character.group.add(root);

  function update(dt, pose, blend) {
    if (released) return;
    const q = pose || {}, b = blend || {};
    time += dt;
    const seated = clamp(num(b.seat, 0), 0, 1);
    const speed = Math.max(0, num(q.speed, 0)) * (1 - seated);
    const w = clipWeights(speed, b), layers = layerWeights(b);
    weights.clips = w; weights.layers = layers;

    // --- clips: stride clips share one cycle so their feet land together ---
    cycle = (cycle + dt * gaitFrequency(speed, w)) % 1;
    for (const name of Object.keys(actions)) {
      const action = actions[name];
      action.setEffectiveWeight(w[name] || 0);
      if (GAIT.includes(name)) action.time = cycle * CLIPS[name].duration;
    }
    mixer.update(dt);
    root.rotation.z = -num(b.lean, 0) * (1 - layers.body);

    // --- joints: each mapped bone turns towards its joint's world orientation ---
    root.updateWorldMatrix(true, false);
    root.getWorldQuaternion(qA);
    for (const c of chain) {
      const parentWorld = c.parent < 0 ? qA : chain[c.parent].world;
      const weight = layers[c.layer];
      if (weight > 1e-3) {
        if (c.joint) {
          c.joint.getWorldQuaternion(qB).multiply(c.offset);
          qC.copy(parentWorld).invert().multiply(qB);
        } else qC.copy(c.rest);
        c.bone.quaternion.slerp(qC, weight);
      }
      c.world.copy(parentWorld).multiply(c.bone.quaternion);
    }
    if (layers.body > 1e-3) {
      // the hips: where the built-in ones are, scaled about the feet for this model's leg length
      const scale = hipHeight / Math.max(0.3, num(b.hipStand, hipHeight));
      character.group.getWorldPosition(vA);
      joints.pelvis.getWorldPosition(vB).sub(vA).multiplyScalar(scale).add(vA);
      joints.pelvis.getWorldQuaternion(qB);
      vB.add(vC.copy(rootFromHips).applyQuaternion(qB));
      root.worldToLocal(vB);
      rootBone.position.lerp(vB, layers.body);
    }

    // --- the gun hand closes round the grip ---
    // (the clips set the fingers every frame, so these turns never build up)
    if (gunBone === bones.Bip01_R_Hand) {
      qB.setFromAxisAngle(vA.set(0, 0, 1), CURL);
      for (const bone of fingers) bone.quaternion.multiply(qB);
      const support = clamp(num(b.gun, 0), 0, 1) * (1 - clamp(num(b.move, 0), 0, 1));
      if (support > 1e-3) {
        qB.setFromAxisAngle(vA, CURL_SUPPORT * support);
        for (const bone of fingersL) bone.quaternion.multiply(qB);
      }
    }

    // --- a blink every few seconds ---
    const u = time % 4.2, lid = (1 - layers.body * num(b.dead, 0)) * smoothstep(0, 0.07, u) * (1 - smoothstep(0.09, 0.2, u));
    const shut = Math.max(lid, clamp(num(b.dead, 0), 0, 1));
    for (const l of lids) l.bone.position.set(l.rest.x + l.dx * shut, l.rest.y + l.dy * shut, l.rest.z);

    // --- the pack follows the model's back ---
    root.updateMatrixWorld(true);
    joints.chest.updateWorldMatrix(true, false);
    mA.copy(joints.chest.matrixWorld).invert().multiply(bones.Bip01_Spine2.matrixWorld).multiply(packOnSpine);
    mA.decompose(joints.pack.position, joints.pack.quaternion, vC);
  }

  /** The pistol moves from the built-in hand or thigh to the same place on the model's. */
  function placeGun(gun, inHand, joint) {
    if (released) return;
    const c = inHand ? byName.Bip01_R_Hand : byName.Bip01_R_Thigh;
    if (joint !== c.joint) return;
    qA.copy(c.offset).invert();
    if (inHand) gun.position.x += GRIP.x, gun.position.y += GRIP.y, gun.position.z += GRIP.z;
    gun.position.applyQuaternion(qA);
    gun.quaternion.premultiply(qA);
    c.bone.add(gun);
    gunBone = c.bone;
  }

  function release() {
    if (released) return;
    released = true;
    mixer.stopAllAction();
    mixer.uncacheRoot(model);
    if (root.parent) root.parent.remove(root);
    for (const mesh of skinned) mesh.skeleton.dispose();
  }

  return {
    isAvatar: true, keep: KEEP, root, bones, mixer, weights,
    get triangles() { return skinned.reduce((n, m) => n + (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3, 0); },
    update, placeGun, release
  };
}

// ---------------------------------------------------------------------------------------------
// Loading and switching. One download and one parse serve every character that wears the model.

export const avatarState = { status: 'idle', error: null };   // idle | loading | ready | failed
let templatePromise = null;
const wanted = new WeakMap();

function prepare(gltf) {
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (m.map) m.map.anisotropy = 4;
      if (m.name === 'hair') { m.alphaToCoverage = true; m.shadowSide = THREE.DoubleSide; }
    }
  });
  return gltf;
}

/** Resolves with the loaded model, or with null if it cannot be had. Never rejects. */
export function loadAvatar(url = AVATAR_URL) {
  if (!templatePromise) {
    avatarState.status = 'loading';
    templatePromise = new Promise((resolve, reject) => {
      try { new GLTFLoader().load(url, resolve, undefined, reject); } catch (error) { reject(error); }
    }).then((gltf) => {
      prepare(gltf);
      avatarState.status = 'ready';
      return gltf;
    }).catch((error) => {
      avatarState.status = 'failed';
      avatarState.error = String((error && error.message) || error);
      return null;
    });
  }
  return templatePromise;
}

/**
 * Puts the realistic body on a character (`on` true) or takes it off again. Safe to call often.
 * The model arrives later; until then, and if it never arrives, the built-in body stays.
 */
export function useAvatar(character, on) {
  if (!character || typeof character.setOverlay !== 'function') return;
  const has = () => !!(character.overlay && character.overlay.isAvatar);
  wanted.set(character, !!on);
  if (!on) { if (has()) character.setOverlay(null); return; }
  if (has()) return;
  loadAvatar().then((template) => {
    if (!template || !wanted.get(character) || character.disposed || has()) return;
    try {
      if (character.setOverlay(createAvatarBody(character, template))) character.update(0, character.pose);
    } catch (error) {
      avatarState.error = String((error && error.message) || error);
      try { character.setOverlay(null); } catch (e) { /* the built-in body is still there */ }
    }
  });
}
