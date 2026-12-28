# Tidebreak build contract

Tidebreak is a 3D extraction run in the browser. **Core loop:** land on a low-poly island at dusk,
grab loot while robot sentries patrol, and get back to the boat before the rising tide and the
clock take the island. Loot only counts if you extract.

This file is the interface between modules. Each module has one owner. Do not edit a file you do
not own. If the contract is wrong or missing something, say so in your report; do not work around it
by changing another module.

## Ground rules

- Plain ES modules, no build step. `import * as THREE from 'three'` (three r170, vendored).
  Import shared values from `./config.js` (`CFG`, `PALETTE`, `CSS`) and helpers from `./util.js`.
  Read both files before you start. Do not hard-code numbers or colours that exist there.
- Units: metres, seconds, radians. Y is up. Island centred on the origin. Yaw 0 faces -Z; a yaw of
  `a` faces the direction `(-sin a, 0, -cos a)`.
- **Headless rule:** `world.js`, `player.js`, `enemies.js` and `loot.js` must import and run in
  Node with no `window` or `document` (the merge test steps the whole simulation in Node). Guard
  any DOM use with `typeof document !== 'undefined'`. `input.js`, `ui.js` and `audio.js` are
  browser-only, but importing them must not throw in Node (touch the DOM only inside functions).
- Performance target: 60 fps on an integrated GPU. Use `InstancedMesh` for anything repeated more
  than about 20 times, share geometries and materials, keep total draw calls under roughly 150.
  At most one shadow-casting light (world owns it).
- Look: low-poly, flat-shaded (`flatShading: true`), chunky readable silhouettes, colours from
  `PALETTE` only. No textures loaded from files. No external assets or network requests at all.
- Every factory returns an object with `dispose()` that removes everything it added to the scene
  and frees its geometries and materials. A new run rebuilds all modules from scratch.
- No `console.log` left in. No TODOs. Handle `dt` up to 0.05 without tunnelling or exploding.

## Frame order (main.js)

```
world.update(dt, t01)          // t01 = run progress, 0 at the start to 1 when the clock ends
player.update(dt)
enemies.update(dt, player, t01)
loot.update(dt, player, input, t01)
main: EMP, drowning, win and lose checks
ui.update(view)  ·  audio.setAmbient(...)  ·  renderer.render  ·  input.endFrame()
```

## Modules

### world.js — owner: WORLD
`createWorld({ scene, rng, bus }) -> world`

| Member | Meaning |
|---|---|
| `heightAt(x, z) -> number` | Ground height. Pure and fast (called thousands of times a frame). Below `CFG.SEA_START` outside the island. |
| `seaLevel` (number, read) | Current sea height. `SEA_START` at t01 = 0 rising smoothly to `SEA_END` at t01 = 1. |
| `update(dt, t01)` | Raises the sea, animates water, sky, light and foliage. |
| `obstacles` | `Array<{x, z, r}>` circles that block movement (trunks, rocks, pillars, walls as circle chains). |
| `spawn` | `{x, z, yaw}` where the player starts: on the dock, facing inland. |
| `extraction` | `{x, z, r}` the extraction zone, `r = CFG.EXTRACT.RADIUS`, on a floating pontoon at the dock that rides the sea so it is always reachable and never drowns the player. |
| `lootSpots` | `Array<{x, z, tier}>`, at least 16: about 8 tier 1 in the lowlands (they flood early), 5 tier 2 mid-height, 3 tier 3 at or near the peak ruins. Never inside an obstacle; spread around the whole island. |
| `patrolRoutes` | `Array<Array<{x, z}>>`, at least `CFG.SENTRY.COUNT` closed loops of 3 to 6 points on walkable ground, denser near higher tiers. |
| `lineOfSight(ax, ay, az, bx, by, bz) -> boolean` | True when neither terrain nor an obstacle blocks the segment. Sample the heightfield; treat obstacles as 3 m tall cylinders. |
| `dispose()` | |

Also owns: sky dome or gradient, sun, fog, the one shadow light, the sea surface (animated, with
shoreline foam or a depth tint so the rising tide reads clearly), terrain mesh with vertex colours
(sand, grass, rock by height and slope), trees, rocks, peak ruins, the dock, and the pontoon. The
island should have a readable shape: a beach ring, a mid plateau, one peak with ruins, and at least
two distinct routes up. Emits nothing. `heightAt` on the pontoon and dock returns their deck height.

### input.js and player.js — owner: PLAYER
`createInput(domElement) -> input` (persists across runs)

| Member | Meaning |
|---|---|
| `move` | `{x, z}` in -1..1, x right, z forward, already normalised to length <= 1. |
| `lookDX`, `lookDY` | Look deltas in radians accumulated this frame. |
| `sprint`, `crouch`, `interact` | Held booleans. `interact` = E key or the touch action button. |
| `jumpPressed`, `empPressed`, `pausePressed`, `mutePressed` | True for the one frame after the press. Keys: Space, Q, Escape or P, M. |
| `locked` | Pointer lock active (always true on touch devices). |
| `isTouch` | True once a touch has been seen. |
| `requestLock()` / `releaseLock()` | Pointer lock on desktop. |
| `endFrame()` | Clears deltas and the `*Pressed` flags. |
| `setEnabled(bool)` | When false every value reads as idle (menus). |
| `dispose()` | |

Desktop: WASD or arrows, mouse look with pointer lock, Shift sprint, C or Ctrl crouch. Touch: a
left-thumb virtual stick, drag on the right half to look, and on-screen buttons for jump, crouch,
sprint (toggle), interact and EMP, each at least 56 px, built by `input.js` inside `domElement`'s
parent and shown only on touch devices.

`createPlayer({ scene, camera, world, input, bus }) -> player`

| Member | Meaning |
|---|---|
| `position` | `THREE.Vector3` at the feet. |
| `velocity` | `THREE.Vector3`. |
| `yaw` | Facing, radians. |
| `hp` | 0..`CFG.PLAYER.MAX_HP`. `alive` is `hp > 0`. |
| `stamina` | 0..1. |
| `crouching`, `grounded`, `swimming` | Booleans. |
| `waterDepth` | `max(0, world.seaLevel - groundHeight)` at the player. |
| `noise` | 0..1 loudness: about 0 still, 0.15 crouch-walking, 0.5 walking, 1 sprinting, 0.7 swimming. |
| `carryWeight` | 0..1, written by loot each frame. Slows the player by up to `MAX_CARRY_SLOW`. |
| `update(dt)` | Movement, collision with `world.heightAt` and `world.obstacles`, camera. |
| `damage(amount, fromX, fromZ)` | Lowers hp, emits `hurt`. |
| `dispose()` | |

Third-person camera over the right shoulder that never dips under the terrain or the sea surface
and pulls in when something is between it and the player. Camera-relative movement. A procedural
low-poly character (no skeleton files) with walk, sprint, crouch, swim, jump and carry posture
animated in code; the backpack visibly grows with `carryWeight`. Cannot walk up slopes steeper than
`MAX_SLOPE`, cannot leave `CFG.WORLD_RADIUS`. Emits `step {x, z, water}`, `jump`, `land`,
`hurt {amount}`, `splash` (entering water deeper than 0.4).

### enemies.js — owner: ENEMIES
`createEnemies({ scene, world, rng, bus }) -> enemies`

| Member | Meaning |
|---|---|
| `update(dt, player, t01)` | AI, movement, attacks (calls `player.damage`). |
| `list` | `Array<{ position: THREE.Vector3, state }>`, state is `'patrol' | 'suspicious' | 'chase' | 'search' | 'stunned' | 'shorted'`. |
| `alertLevel` | 0..1: 0 nobody aware, about 0.5 someone suspicious, 1 a chase is on. Smoothed. |
| `stunNear(x, z, radius, seconds) -> number` | Stuns sentries in range, returns how many. |
| `dispose()` | |

`CFG.SENTRY.COUNT` hovering sentry drones, one per patrol route. Sight is a cone
(`VIEW_RANGE`, `VIEW_HALF_ANGLE`, shorter by `CROUCH_RANGE_FACTOR` when the player crouches) that
needs `world.lineOfSight`; hearing is `HEAR_RANGE * player.noise`. Detection fills over
`DETECT_SECONDS` (faster when close), then chase at `CHASE_SPEED`; zap in `ZAP_RANGE` for
`ZAP_DAMAGE` on a cooldown; after `LOSE_SECONDS` without contact search the last known position,
then return to the route. Sentries avoid `world.obstacles`, follow the terrain, and are destroyed
(`'shorted'`, sparks, then a dead husk) when the sea at their position is deeper than `SHORT_DEPTH`.
Each sentry shows a translucent vision cone on the ground whose colour is its state (`sentryEye`,
`suspicious`, `alert`) and a detection indicator above it, so the player can read danger at a
glance. Emits `suspicious {x, z}`, `spotted {x, z}`, `lost`, `zap {x, z}`, `sentry-shorted {x, z}`.

### loot.js — owner: LOOT
`createLoot({ scene, world, rng, bus }) -> loot`

| Member | Meaning |
|---|---|
| `update(dt, player, input, t01)` | Proximity, hold-to-open, sinking, extraction hold. Writes `player.carryWeight`. |
| `carried` | `{ count, value, weight }`. |
| `remaining` | Crates still on the island (not taken, not lost). |
| `total` | `{ count, value }` at the start of the run. |
| `prompt` | `null` or `{ text, progress }` (progress 0..1) for the interface, for example `Hold E: Relic (+900)`. |
| `extractProgress` | 0..1 while holding E in the zone. |
| `extracted` | Becomes true once and stays true when the hold completes. |
| `dispose()` | |

One crate at every `world.lootSpots` entry, sitting on the terrain, visibly different per tier
(shape, size and `loot1/2/3` colour, with a soft glow or light column so loot is visible from far
away). Hold E within `REACH` for the tier's `open` seconds; releasing resets progress. A crate more
than `SINK_DEPTH` under water is lost with a visible sink. Extraction: at `world.extraction`, a
boat tied to the pontoon, a `beacon`-coloured light column visible across the island, and a ground
ring; hold E inside for `HOLD_SECONDS`. Emits `open-start {tier}`, `pickup {tier, value, x, z}`,
`crate-lost {tier, x, z}`, `extract-start`, `extract-cancel`, `extract-done {value, count}`.
Pickups should feel good: a pop, a burst of particles in the tier colour, the crate lid flying off.

### ui.js, ui.css and audio.js — owner: INTERFACE
`createUI(rootElement) -> ui` (persists across runs). Builds all its own DOM inside `rootElement`.

| Member | Meaning |
|---|---|
| `showTitle({ best, onStart })` | Title screen with the how-to-play (see below). |
| `showHUD()` | In-run interface. |
| `showPause({ onResume, onRestart })` | |
| `showResult({ outcome, value, count, totalCount, seconds, best, isBest, onRestart })` | `outcome` is `'extracted' | 'caught' | 'drowned' | 'left'`. |
| `update(view)` | Called every frame during a run, see `view` below. Must be cheap: touch the DOM only when a value changes. |
| `flash(kind)` | `'hurt' | 'pickup' | 'spotted' | 'emp' | 'lost'` screen-edge feedback. |
| `toast(text)` | Short message, for example `Relic +900`. |
| `setMuted(bool)` | Reflects the mute state. |
| `dispose()` | |

`view = { timeLeft, t01, hp, maxHp, stamina, value, count, weight, alert, prompt, extractProgress,
empCharges, bearing, distance, swimming, waterDepth, touch }` where `bearing` is the angle to the
extraction point relative to where the camera looks (0 ahead, positive to the right) and
`distance` is metres to it.

The title screen must teach the game in under 20 seconds of reading: the goal in one sentence,
three rules (loot counts only if you extract; sentries see in cones and hear sprinting, crouch to
sneak; the tide rises and floods the lowlands first), and the controls for keyboard and for touch.
The HUD: a clock that turns urgent in the last 30 s, a tide gauge, health, stamina, loot value and
count, carry weight, EMP charges, an alert indicator that escalates with `alert`, a compass arrow
and distance to the boat, and the interaction prompt with its progress ring. Style from `CSS` in
config.js. No horizontal overflow at 390x844 or 1280x800; every button at least 44 px.

`createAudio() -> audio`, all sound synthesised with the Web Audio API, no files.

| Member | Meaning |
|---|---|
| `unlock()` | Call from a user gesture; creates or resumes the context. |
| `play(name, opts)` | One-shots: `step`, `stepWater`, `jump`, `land`, `hurt`, `splash`, `open`, `pickup1`, `pickup2`, `pickup3`, `lost`, `suspicious`, `spotted`, `zap`, `shorted`, `emp`, `extractStart`, `extractDone`, `win`, `lose`, `ui`, `tick`. Unknown names are ignored. |
| `setAmbient({ alert, tide, swimming, running })` | Continuous layers: sea and wind that grow with `tide`, a tension drone that follows `alert`, muffling while swimming. Silent when `running` is false. |
| `setMuted(bool)`, `muted` | |
| `dispose()` | |

### main.js, index.html, tests — owner: COORDINATOR
Scene, renderer, state machine (title, playing, paused, result), run clock, EMP, scoring, best
score, wiring bus events to audio and interface, resize, and the merge test.

## Testing your module

`tests/stubs.mjs` has stand-ins for the modules you depend on (`stubWorld`, `stubInput`,
`stubPlayer`, `stubCamera`, `makeCtx`). Write `tests/<your-module>.test.mjs` that builds your
module against the stubs, steps it for at least 2,000 frames at `dt = 1/60` with varied inputs,
and asserts real behaviour with `node:assert` (not just "did not throw"). Run it with
`node tests/<your-module>.test.mjs` from the `tidebreak` folder and include the output in your
report. Do not open a browser and do not start a server: the coordinator does the browser pass.
