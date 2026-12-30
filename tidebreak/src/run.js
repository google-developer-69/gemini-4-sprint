// One run of the game: builds the simulation modules and steps them in the contract's frame
// order. No DOM and no renderer in here, so the whole run can be stepped in Node by the merge test.
import * as THREE from 'three';
import { CFG, difficultyById } from './config.js';
import { mulberry32, createBus, clamp, angleDelta } from './util.js';
import { createWorld } from './world.js';
import { createPlayer } from './player.js';
import { createEnemies } from './enemies.js';
import { createLoot } from './loot.js';
import { createAnimals } from './animals.js';
import { createWeapon } from './weapon.js';
import { createVehicles } from './vehicles.js';

const DROWN_TICK = 0.5;
const KILL_SCORE = 50;
const heading = (x, z) => Math.atan2(x, -z); // 0 faces -Z, positive turns right

export function createRun({ scene, camera, input, seed, look, difficulty, settings }) {
  const level = difficulty || difficultyById();
  const bus = createBus();
  const rng = mulberry32(seed);
  const world = createWorld({ scene, rng, bus });
  const player = createPlayer({ scene, camera, world, input, bus, look, difficulty: level });
  const enemies = createEnemies({ scene, world, rng, bus, difficulty: level });
  const loot = createLoot({ scene, world, rng, bus, difficulty: level });
  const animals = createAnimals({ scene, world, rng, bus }); // cosmetic: never affects the run
  const weapon = createWeapon({ scene, camera, world, player, enemies, input, bus, difficulty: level });
  const vehicles = createVehicles({ scene, world, rng, bus, difficulty: level, enemies });
  // Loot cannot be opened, stashed or left with from a driver's seat.
  const noHands = Object.create(input, { interact: { value: false } });
  const forward = new THREE.Vector3();
  const markerPool = [];
  const markerView = [];
  let drownClock = 0;
  let driveClock = 0;
  let lastHurtBy = 'sentry';

  const run = {
    seed, bus, world, player, enemies, loot, animals, weapon, vehicles,
    difficulty: level,
    elapsed: 0,
    emp: CFG.EMP.CHARGES,
    outcome: null, // 'extracted' | 'caught' | 'drowned' | 'left'
    get t01() { return clamp(run.elapsed / level.runSeconds, 0, 1); },
    get timeLeft() { return Math.max(0, level.runSeconds - run.elapsed); },
    /** Loot value that counts. Stashed loot is safe if you leave on the boat; miss it and only
     *  the difficulty's share survives. Loot still in the pack never counts. */
    get banked() {
      const stashed = loot.stashed ? loot.stashed.value : 0;
      if (run.outcome === 'extracted') return stashed;
      return Math.floor(stashed * level.missedBoatKeeps);
    },
    get score() { return Math.round((run.banked + enemies.kills * KILL_SCORE) * level.scoreMult); },

    applySettings(next) {
      if (!next) return;
      if (player.setOptions) player.setOptions({ fov: next.fov, shake: next.shake });
      if (enemies.setOptions) enemies.setOptions({ cones: next.cones });
    },

    step(dt) {
      if (run.outcome) return run.outcome;
      run.elapsed += dt;
      const t01 = run.t01;
      world.update(dt, t01);
      vehicles.update(dt, player, input, t01);
      player.update(dt);
      const driving = Boolean(player.driving);
      driveClock = driving ? driveClock + dt : 0;
      if (!driving) weapon.update(dt);
      enemies.update(dt, player, t01);
      loot.update(dt, player, driving ? noHands : input, t01);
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
      else if (run.elapsed >= level.runSeconds) run.outcome = 'left';
      return run.outcome;
    },

    /** Everything the interface needs for one frame. */
    view(touch) {
      camera.getWorldDirection(forward);
      const look0 = heading(forward.x, forward.z);
      const px = player.position.x, pz = player.position.z;
      const dx = world.extraction.x - px;
      const dz = world.extraction.z - pz;

      markerView.length = 0;
      if (level.markers && loot.markers) {
        for (let i = 0; i < loot.markers.length; i += 1) {
          const m = loot.markers[i];
          const out = markerPool[i] || (markerPool[i] = { bearing: 0, distance: 0, kind: '', tier: 0 });
          out.bearing = angleDelta(look0, heading(m.x - px, m.z - pz));
          out.distance = Math.hypot(m.x - px, m.z - pz);
          out.kind = m.kind;
          out.tier = m.tier;
          markerView.push(out);
        }
      }

      return {
        timeLeft: run.timeLeft, t01: run.t01,
        hp: player.hp, maxHp: CFG.PLAYER.MAX_HP, stamina: player.stamina,
        value: loot.carried.value, count: loot.carried.count, weight: loot.carried.weight,
        alert: enemies.alertLevel,
        // The way out of a vehicle is shown for a few seconds, not for the whole drive.
        prompt: player.driving ? (driveClock < 4 ? vehicles.prompt : null) : (loot.prompt || vehicles.prompt),
        driving: player.driving ? player.driving.kind : null, extractProgress: loot.extractProgress,
        empCharges: run.emp,
        bearing: angleDelta(look0, heading(dx, dz)),
        distance: Math.hypot(dx, dz),
        swimming: player.swimming, waterDepth: player.waterDepth, touch: Boolean(touch),
        mag: weapon.mag, reserve: weapon.reserve, reloading: weapon.reloading,
        spread: weapon.spread, aiming: Boolean(player.aiming), onTarget: Boolean(weapon.onTarget),
        sentries: enemies.aliveCount, kills: enemies.kills,
        stashed: loot.stashed ? loot.stashed.value : 0,
        difficultyLabel: level.label,
        markers: markerView
      };
    },

    dispose() {
      weapon.dispose(); vehicles.dispose(); animals.dispose(); loot.dispose(); enemies.dispose(); player.dispose(); world.dispose();
      bus.clear();
    }
  };

  bus.on('zap', () => { lastHurtBy = 'sentry'; });
  bus.on('bolt', () => { lastHurtBy = 'sentry'; });
  bus.on('ammo-pickup', (e) => weapon.addAmmo(e.rounds));
  bus.on('med-pickup', (e) => player.heal(e.hp));
  run.applySettings(settings);
  return run;
}
