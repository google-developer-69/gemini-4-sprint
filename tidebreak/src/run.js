// One run of the game: builds the four simulation modules and steps them in the contract's frame
// order. No DOM and no renderer in here, so the whole run can be stepped in Node by the merge test.
import * as THREE from 'three';
import { CFG } from './config.js';
import { mulberry32, createBus, clamp, angleDelta } from './util.js';
import { createWorld } from './world.js';
import { createPlayer } from './player.js';
import { createEnemies } from './enemies.js';
import { createLoot } from './loot.js';
import { createAnimals } from './animals.js';

const DROWN_TICK = 0.5;
const heading = (x, z) => Math.atan2(x, -z); // 0 faces -Z, positive turns right

export function createRun({ scene, camera, input, seed, look }) {
  const bus = createBus();
  const rng = mulberry32(seed);
  const world = createWorld({ scene, rng, bus });
  const player = createPlayer({ scene, camera, world, input, bus, look });
  const enemies = createEnemies({ scene, world, rng, bus });
  const loot = createLoot({ scene, world, rng, bus });
  const animals = createAnimals({ scene, world, rng, bus }); // cosmetic: never affects the run
  const forward = new THREE.Vector3();
  let drownClock = 0;
  let lastHurtBy = 'sentry';

  const run = {
    seed, bus, world, player, enemies, loot, animals,
    elapsed: 0,
    emp: CFG.EMP.CHARGES,
    outcome: null, // 'extracted' | 'caught' | 'drowned' | 'left'
    get t01() { return clamp(run.elapsed / CFG.RUN_SECONDS, 0, 1); },
    get timeLeft() { return Math.max(0, CFG.RUN_SECONDS - run.elapsed); },
    /** Loot value that counts: only what leaves on the boat. */
    get banked() { return run.outcome === 'extracted' ? loot.carried.value : 0; },

    step(dt) {
      if (run.outcome) return run.outcome;
      run.elapsed += dt;
      const t01 = run.t01;
      world.update(dt, t01);
      player.update(dt);
      enemies.update(dt, player, t01);
      loot.update(dt, player, input, t01);
      animals.update(dt, player, t01);

      if (input.empPressed && run.emp > 0) {
        run.emp -= 1;
        const count = enemies.stunNear(player.position.x, player.position.z, CFG.EMP.RADIUS, CFG.EMP.STUN_SECONDS);
        bus.emit('emp', { count, x: player.position.x, z: player.position.z });
      }

      // Deep water is cold: it drains health in ticks so the hurt feedback is a beat, not a buzz.
      if (player.alive && player.waterDepth > CFG.DROWN_DEPTH) {
        drownClock += dt;
        if (drownClock >= DROWN_TICK) {
          drownClock -= DROWN_TICK;
          const hpBefore = player.hp;
          player.damage(CFG.DROWN_DPS * DROWN_TICK, player.position.x, player.position.z);
          if (player.hp < hpBefore) lastHurtBy = 'water';
        }
      } else {
        drownClock = 0;
      }

      if (loot.extracted) run.outcome = 'extracted';
      else if (!player.alive) run.outcome = lastHurtBy === 'water' ? 'drowned' : 'caught';
      else if (run.elapsed >= CFG.RUN_SECONDS) run.outcome = 'left';
      return run.outcome;
    },

    /** Everything the interface needs for one frame. */
    view(touch) {
      camera.getWorldDirection(forward);
      const dx = world.extraction.x - player.position.x;
      const dz = world.extraction.z - player.position.z;
      return {
        timeLeft: run.timeLeft, t01: run.t01,
        hp: player.hp, maxHp: CFG.PLAYER.MAX_HP, stamina: player.stamina,
        value: loot.carried.value, count: loot.carried.count, weight: loot.carried.weight,
        alert: enemies.alertLevel, prompt: loot.prompt, extractProgress: loot.extractProgress,
        empCharges: run.emp,
        bearing: angleDelta(heading(forward.x, forward.z), heading(dx, dz)),
        distance: Math.hypot(dx, dz),
        swimming: player.swimming, waterDepth: player.waterDepth, touch: Boolean(touch)
      };
    },

    dispose() {
      animals.dispose(); loot.dispose(); enemies.dispose(); player.dispose(); world.dispose();
      bus.clear();
    }
  };

  bus.on('zap', () => { lastHurtBy = 'sentry'; });
  return run;
}
