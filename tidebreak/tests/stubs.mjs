// Stand-ins so each module can be tested alone in Node. The real modules replace these at merge.
import * as THREE from 'three';
import { CFG } from '../src/config.js';
import { mulberry32, createBus } from '../src/util.js';

/** A gentle cone island: height falls from 30 at the centre to below sea level at the rim. */
export function stubWorld(overrides = {}) {
  const world = {
    seaLevel: CFG.SEA_START,
    heightAt(x, z) { return 30 - Math.hypot(x, z) * 0.27; },
    update(dt, t01) { world.seaLevel = CFG.SEA_START + (CFG.SEA_END - CFG.SEA_START) * t01; },
    obstacles: [{ x: 10, z: 10, r: 1.2 }, { x: -20, z: 5, r: 2 }],
    spawn: { x: 0, z: 95, yaw: 0 },
    extraction: { x: 0, z: 100, r: CFG.EXTRACT.RADIUS },
    lootSpots: [
      { x: 30, z: 60, tier: 1 }, { x: -40, z: 50, tier: 1 }, { x: 60, z: -20, tier: 1 }, { x: -70, z: -10, tier: 1 },
      { x: 20, z: 30, tier: 2 }, { x: -25, z: -30, tier: 2 }, { x: 5, z: -8, tier: 3 }
    ],
    patrolRoutes: Array.from({ length: CFG.SENTRY.COUNT }, (_, i) => {
      const a = (i / CFG.SENTRY.COUNT) * Math.PI * 2, r = 25 + (i % 3) * 15;
      return [0, 1, 2, 3].map((k) => ({ x: Math.cos(a + k * 0.5) * r, z: Math.sin(a + k * 0.5) * r }));
    }),
    lineOfSight() { return true; },
    dispose() {}
  };
  return Object.assign(world, overrides);
}

export function stubInput(overrides = {}) {
  return Object.assign({
    move: { x: 0, z: 0 }, lookDX: 0, lookDY: 0,
    sprint: false, crouch: false, interact: false,
    jumpPressed: false, empPressed: false, pausePressed: false, mutePressed: false,
    locked: true, isTouch: false,
    requestLock() {}, releaseLock() {}, setEnabled() {}, dispose() {},
    endFrame() { this.lookDX = 0; this.lookDY = 0; this.jumpPressed = this.empPressed = this.pausePressed = this.mutePressed = false; }
  }, overrides);
}

export function stubPlayer(x = 0, z = 0, overrides = {}) {
  const player = {
    position: new THREE.Vector3(x, 0, z), velocity: new THREE.Vector3(), yaw: 0,
    hp: CFG.PLAYER.MAX_HP, get alive() { return this.hp > 0; },
    stamina: 1, crouching: false, grounded: true, swimming: false, waterDepth: 0, noise: 0, carryWeight: 0,
    hits: [],
    damage(amount, fromX, fromZ) { this.hp = Math.max(0, this.hp - amount); this.hits.push({ amount, fromX, fromZ }); },
    update() {}, dispose() {}
  };
  return Object.assign(player, overrides);
}

export const stubCamera = () => new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 600);

/** Scene, seeded rng, bus and an event log in one call. */
export function makeCtx(seed = 7) {
  const bus = createBus();
  const events = [];
  const record = (name) => bus.on(name, (data) => events.push({ name, ...data }));
  ['step', 'jump', 'land', 'hurt', 'splash', 'suspicious', 'spotted', 'lost', 'zap', 'sentry-shorted',
    'open-start', 'pickup', 'crate-lost', 'extract-start', 'extract-cancel', 'extract-done'].forEach(record);
  return { scene: new THREE.Scene(), rng: mulberry32(seed), bus, events };
}

/** Count every object in a scene graph, to check dispose() leaves nothing behind. */
export function countObjects(scene) { let n = 0; scene.traverse(() => { n += 1; }); return n - 1; }
