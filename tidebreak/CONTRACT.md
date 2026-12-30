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

---

# Version 2: realism pass, animals, character customisation

The person playing asked for: a more realistic person, a more realistic island with better trees
and plants, a few animals, a realistic-looking jump, and character customisation (male or female,
hairstyles, dressing styles). Everything above still holds unless this section changes it.

## Look, version 2 (replaces "low-poly, flat-shaded" for the world, the person and animals)

Stylised-natural, still fully generated in code with no asset files and no network:
- Organic things (bodies, terrain, foliage, animals, rocks) use smooth shading and rounded forms
  with enough segments that silhouettes are not faceted. `MeshStandardMaterial` is fine.
- Procedural textures drawn on a canvas at start-up are allowed (grain, bark, leaf, sand, cloth
  weave), but must be guarded so the module still runs in Node: when `document` is undefined,
  skip the texture and fall back to plain colour.
- Sentries, loot and the interface keep their current look; they are machines and markers.
- Budget: still 60 fps on an integrated GPU. Whole game under roughly 220 draw calls and
  450k triangles. One shadow-casting light, owned by the world.
- The renderer uses `NoToneMapping` and sRGB output. The coordinator adds no lights: the world
  must light the scene so that surfaces facing away from the low sun are still clearly readable
  (version 1 was too dark there).

## character.js (new) and player.js — owner: CHARACTER

`createCharacter(look) -> character`, a parametric human built from `LOOKS` in config.js.

| Member | Meaning |
|---|---|
| `group` | `THREE.Group`, feet at its origin, facing -Z, about `CFG.PLAYER.HEIGHT` tall. Not added to any scene by the factory. |
| `look` | The normalised look in use. |
| `setLook(look)` | Rebuilds meshes for a new look (used live by the customise screen). Accepts partial or invalid looks via `normaliseLook`. |
| `update(dt, pose)` | Animates. `pose` may be omitted or `{}`, which means a relaxed idle (used for the preview). player.js passes whatever fields it needs; that shape is the owner's to define and document. |
| `setCarry(weight01)` | Backpack size, 0..1. |
| `dispose()` | Frees geometries, materials and textures. |

`createPlayer({ scene, camera, world, input, bus, look })` now builds its body with
`createCharacter(look)`; `look` is optional. Everything else in the player contract is unchanged,
and the existing player tests must still pass.

## animals.js (new) — owner: ANIMALS

`createAnimals({ scene, world, rng, bus }) -> animals`

| Member | Meaning |
|---|---|
| `update(dt, player, t01)` | Behaviour and animation. `player` has `position`, `noise`, `crouching` (it may be a stand-in far out at sea). |
| `counts` | `{ kind: number }` of living animals per kind. |
| `dispose()` | |

Cosmetic only: animals never block the player, never alert sentries, never touch score. Emits
`animal-startle { kind, x, z }` once when an animal or group is first frightened.

## world.js — owner: WORLD (version 2)

Same API. `lootSpots`, `patrolRoutes`, `spawn`, `extraction`, the dock line and the guarantee that
the pontoon stays reachable must not change in meaning, and every existing world test must still
pass. New optional member: `habitats = { shore: [{x, z}], meadow: [{x, z}], perches: [{x, y, z}] }`
with at least 8 shore points (beach, dry at the start), 8 meadow points (upper plateau, never
floods, clear of obstacles) and 6 perches (tops of dock piles, rocks or ruins) for animals to use.

## ui.js, ui.css, audio.js — owner: INTERFACE (version 2)

- `showTitle({ best, onStart, onCustomize })`: adds a secondary **Customise** button.
- `showCustomize({ look, onChange, onDone })`: a panel for choosing every key of `LOOKS`
  (body, skin, hair, hair colour, outfit, outfit colour) plus **Randomise** and **Done**.
  Call `onChange(look)` with the full look on every change, and `onDone(look)` on Done (Escape
  also finishes). The coordinator renders the live 3D character behind the panel: on wide
  screens the panel takes the left side (at most 420 px) and the character stands in the free
  area to the right; on narrow screens the panel is a bottom sheet no taller than 52% of the
  window and the character stands above it. The panel must not cover that free area.
- audio: new one-shots `gulls`, `flutter`, `hooves`, `scuttle`, `splashSmall`, and a soft
  evening insect layer in `setAmbient` that grows as `tide` passes 0.5.

---

# Version 3: a gun, difficulty levels, settings, stash trips

The person playing asked for: a gun to shoot the robots; a settings screen including mouse
sensitivity; four difficulty levels (fewer robots, slower tide, aim assist and unlimited ammo on
the easiest; more and much stronger robots, no aim assist, scarce ammo that must be collected and
reloaded on the hardest); and on the hardest levels robots that keep being replaced so the island
is never clear, **never appearing in front of the player**. They also said the game was too hard
to win and they could not collect all the crates. Everything above still holds unless changed here.

All numbers are in config.js: `WEAPON`, `DIFFICULTIES` (each module receives the chosen entry as
`difficulty`), `RESPAWN`, `SETTINGS` and `normaliseSettings`. Read them before you start. Where a
`difficulty` field overrides a `CFG` value (sentry count, damage, speed, carry slow), use the
difficulty field. When `difficulty` is omitted, use `difficultyById()` (normal).

## Frame order, version 3 (run.js)

```
world.update(dt, t01)                       // t01 = elapsed / difficulty.runSeconds
player.update(dt)
weapon.update(dt)                           // fires, reloads, calls enemies.hear / enemies.hit
enemies.update(dt, player, t01)
loot.update(dt, player, input, t01)
animals.update(dt, player, t01)
run: pickups (ammo, health), EMP, drowning, win and lose checks
```

## input.js, player.js, character.js, weapon.js (new) — owner: GUNPLAY

input.js additions: `fire` (held: left mouse or the touch FIRE button), `firePressed`, `aim`
(held right mouse; when the `aimToggle` option is on, a press toggles it), `reloadPressed` (R),
and `setOptions({ sensitivity, invertY, aimToggle })` applied live. `sensitivity` multiplies both
mouse and touch look speed. Touch gets FIRE, AIM and RELOAD buttons (at least 56 px).

player.js additions:

| Member | Meaning |
|---|---|
| `camYaw`, `camPitch` | Camera angles (already present as extras; now contract). |
| `aimOrigin`, `aimDir` | `THREE.Vector3`s: where a shot starts (the camera position) and its unit direction through the crosshair. |
| `aiming` | True while aiming: tighter over-the-shoulder camera, field of view easing to `WEAPON.AIM_FOV`, movement times `AIM_MOVE_FACTOR`, body turned to face `camYaw`. Written by weapon.js. |
| `lookScale` | 0..1 multiplier on look input for this frame (aim-assist friction). Written by weapon.js; defaults to 1. |
| `addRecoil(pitch, yaw)` | Camera kick that recovers smoothly. |
| `nudgeAim(dyaw, dpitch)` | Small aim-assist pull added to the camera angles. |
| `heal(amount)` | Raises hp up to the maximum, emits `heal { amount }`. |
| `setOptions({ fov, shake })` | Base field of view and whether camera shake and kick are shown. |
| `setFiring()` | Called on each shot: body faces `camYaw`, `noise` jumps to 1 briefly. |

character.js: a pulse pistol in the right hand (holstered pose when not in use is fine), an aim
pose that points the gun where the camera looks, a recoil kick per shot and a reload animation.

`createWeapon({ scene, camera, world, player, enemies, input, bus, difficulty }) -> weapon`

| Member | Meaning |
|---|---|
| `update(dt)` | Aim, fire, reload, aim assist, tracers. No-op when the player is dead or swimming. |
| `mag`, `reserve` | Rounds loaded and in reserve. With `difficulty.infiniteAmmo` the magazine never empties, `reserve` is `Infinity` and no reload is ever needed. |
| `reloading` | 0 when not reloading, else progress 0..1. Reload starts on R or automatically when firing an empty magazine with reserve left; it takes `RELOAD_SECONDS` and is cancelled by nothing. |
| `spread` | Current spread in radians (for the crosshair). |
| `onTarget` | True when the crosshair is over a live sentry within range. |
| `addAmmo(rounds)` | Adds to the reserve. |
| `dispose()` | |

A shot is a hitscan ray from `player.aimOrigin` along `player.aimDir` plus spread, stopped by
terrain and obstacles (`world.lineOfSight`). Test it against `enemies.targets()`; an eye hit does
`DAMAGE * WEAK_MULT`. Each shot calls `enemies.hear(x, z, SHOT_HEAR_RANGE)`. Aim assist scales
with `difficulty.aimAssist` (0 = none): bullet magnetism bends a near miss onto the target within
`ASSIST_CONE * aimAssist`, and friction slows look speed toward `1 - ASSIST_FRICTION * aimAssist`
while the crosshair is on a target. Show a tracer, a muzzle flash and an impact spark. Emits
`shot { x, z }`, `shot-hit { weak, killed, x, y, z }`, `shot-miss`, `dry` (trigger on an empty gun
with no reserve), `reload-start`, `reload-done`.

## enemies.js — owner: ENEMIES (version 3)

`createEnemies({ scene, world, rng, bus, difficulty })`. Existing behaviour stays. New:

| Member | Meaning |
|---|---|
| `targets()` | Live, hittable sentries: `Array<{ id, position: Vector3 (body centre), radius, eye: Vector3, eyeRadius, heavy }>`. Reuse the array between calls. |
| `hit(id, damage, info) -> { killed, hp }` | `info = { weak, fromX, fromZ }`. A hit sentry knows where the shot came from and chases. |
| `hear(x, z, radius)` | Sentries within `radius` become suspicious of that point. |
| `aliveCount` | Sentries that are not destroyed or shorted. |
| `kills` | Sentries destroyed by the player this run. |
| `list` entries gain `hp`, `maxHp`, `heavy`, `id`; new state `'destroyed'`. |

- Counts and stats come from `difficulty`: `sentries`, of which `heavies` are a visibly larger,
  armoured variant with twice the hit points and 1.5 times the damage but 0.8 times the speed;
  `sentryHp`, `sentryDamage`, `sentrySpeed` (multiplies patrol and chase speed), `detectFactor`
  (multiplies `DETECT_SECONDS`). With `ranged`, a chasing sentry with line of sight beyond zap
  range fires a slow, visible, dodgeable bolt every few seconds.
- Destruction: a satisfying break-up (flash, debris, falling husk), emits
  `sentry-destroyed { x, y, z, heavy, id }` once. A small health bar appears above a damaged sentry.
- **Replacement:** while `aliveCount < difficulty.minAlive`, a new sentry arrives every
  `respawnSeconds`. It must appear on dry ground on a patrol route, at least
  `RESPAWN.MIN_DISTANCE` from the player, and **never where the player can see it**: either
  outside the cone of `RESPAWN.VIEW_HALF_ANGLE` around `player.camYaw`, or with
  `world.lineOfSight` from the player's eye to the spot blocked. If no spot qualifies, wait and
  retry; never relax the rule. Arrivals drop in with a brief effect and emit
  `sentry-respawn { x, z }`. Sentries lost to the tide are replaced on the same terms.
- `settings.cones` is passed by the coordinator through `setOptions({ cones })`: hide or show the
  ground vision cones.

## loot.js — owner: LOOT (version 3)

`createLoot({ scene, world, rng, bus, difficulty })`. Existing behaviour stays. New:

- **Stash trips**, so every crate can be collected: inside the extraction zone while carrying
  anything, the prompt is `Hold E: Stash <value> on the boat` and a 1 second hold moves everything
  carried into `stashed = { count, value }`, clears `carried` and the weight, and emits
  `stash { value, count }`. With nothing carried the prompt is `Hold E: Leave with <stashed value>`
  (or a sensible line when that is zero) and the existing `HOLD_SECONDS` hold extracts.
  `extract-done` reports the stashed totals. Stashed crates are visible stacked in the boat.
- **Pickups**: `difficulty.ammoBoxes` ammo boxes and `difficulty.medkits` medkits placed by the
  seeded rng on dry, walkable ground spread around the island (use `world.habitats.meadow` and
  ground near patrol routes; never in an obstacle, on the dock or under the starting sea), plus
  drops: on `sentry-destroyed`, with probability `difficulty.dropChance`, drop ammo (or a medkit
  one time in four) where it fell. Walking over a pickup collects it automatically and emits
  `ammo-pickup { rounds, x, z }` (12 rounds a box, 6 a drop) or `med-pickup { hp, x, z }` (35).
  The coordinator applies the effect. Ammo is not spawned or dropped when
  `difficulty.infiniteAmmo`. Pickups lost under the tide just disappear. Distinct, readable shapes.
- `carrySlow`: write `player.carryWeight` as before; the player module scales it.
- `markers`: `Array<{ x, z, kind: 'crate' | 'ammo' | 'med', tier }>` of everything still
  collectable, reused between frames, for the interface.

## ui.js, ui.css, audio.js — owner: INTERFACE (version 3)

- `showTitle({ best, difficulty, onStart, onCustomize, onSettings, onDifficulty })`: a difficulty
  picker built from `DIFFICULTIES` (label and blurb, the chosen one unmistakable) that calls
  `onDifficulty(id)`; `best` is the best score for the chosen difficulty; a **Settings** button;
  the controls list gains fire, aim and reload.
- `showSettings({ settings, onChange, onDone })`: built from `SETTINGS` at run time (sliders with
  their current value shown, switches, option groups), with **Reset to defaults** and **Done**.
  `onChange(settings)` on every change with the full normalised object. Reachable from the title
  and from pause: `showPause({ onResume, onRestart, onSettings, onQuit })`.
- HUD `view` additions: `mag`, `reserve` (may be `Infinity`: show the infinity sign), `reloading`,
  `spread`, `aiming`, `onTarget`, `sentries` (alive), `kills`, `stashed`, `difficultyLabel`,
  `markers: Array<{ bearing, distance, kind, tier }>` (empty when the difficulty hides them).
  Show: an ammo counter with a reload ring and a clear "press R" cue when the magazine is empty;
  a crosshair whose gap follows `spread`, tightens when aiming and tints when `onTarget`; sentries
  alive and kills; stashed value beside carried value; markers as small icons on a compass strip
  across the top.
- `hitmarker(kind)`: `'hit' | 'weak' | 'kill'` crosshair feedback.
- `showResult({ ..., kills, stashed, difficultyLabel, scoreMult, score })`: show the breakdown.
- audio: `setVolume(0..1)`; one-shots `shot`, `dry`, `reloadStart`, `reloadDone`, `hit`,
  `hitWeak`, `destroy`, `respawn`, `ammo`, `heal`, `stash`, `bolt`.

## Coordinator

Difficulty and settings storage, applying settings (field of view, volume, quality, cones,
sensitivity), run.js orchestration, score: `(stashed value + kills * 50) * scoreMult`, where a run
that ends without extracting keeps `difficulty.missedBoatKeeps` of the stashed value.

---

# Version 4: reference character, drivable car and boat, more realistic rendering

Everything above still holds unless a line here changes it. Owners touch only their own files.
Nobody commits, pushes or deploys; the coordinator merges, play-tests and ships.

Honest target: a browser game drawn with three.js and procedural geometry. "More realistic" means
smoother shapes, physically based materials, better light, water and sky. It does not mean
photoreal, and nobody should claim it does.

## Frame order, version 4 (run.js)

`world.update` → `vehicles.update(dt, player, input, t01)` → `player.update` → `weapon.update`
(skipped while driving) → `enemies.update` → `loot.update` (no interaction while driving) →
`animals.update`.

## vehicles.js (new), player.js, input.js — owner: VEHICLES

Tests: `tests/vehicles.test.mjs` (new) and `tests/player.test.mjs`. Headless rule applies.
Constants live in `VEHICLES` in config.js (coordinator-owned; ask in your report for changes, or
tune and list every value you changed).

`createVehicles({ scene, world, rng, bus, difficulty, enemies })` returns:

| Member | Meaning |
|---|---|
| `list` | `[{ id, kind: 'car' \| 'boat', position: Vector3, yaw, speed, occupied, stalled }]` |
| `driving` | the vehicle the player is in, or `null` |
| `prompt` | `null` or `{ text, progress }` in the loot prompt's shape: `Press F: Drive the buggy`, `Press F: Take the boat`, `Press F: Get out` |
| `update(dt, player, input, t01)` | steps every vehicle; handles enter and exit |
| `dispose()` | removes everything it added |

- One off-road buggy (kind `car`) parked on dry ground near the dock, facing inland. One small
  motorboat (kind `boat`) moored beside the dock, a few metres from the extraction spot but not
  on it. Both placed deterministically from the world, same seed same places.
- Enter and exit with `input.enterPressed` (new edge flag in input.js: key F, cleared in
  `endFrame`; add `input.enter` held state too). Only when on foot, alive, within
  `ENTER_RADIUS`, and not swimming deep for the car. Exit puts the player on the nearest clear
  spot beside the vehicle (shallow water or land for the boat).
- Driving uses `input.move` (y = throttle/reverse, x = steer) and jump as handbrake. Mouse look
  still orbits the camera. Car: follows `world.heightAt`, pitches and rolls with the ground,
  slows on steep slopes, is stopped by `world.obstacles`, and stalls for good once water at its
  position is deeper than `CAR.STALL_DEPTH` (the tide can take it). Boat: floats on
  `world.seaLevel`, bobs, only moves where water is at least `BOAT.MIN_DEPTH` deep, and beaches
  (stops) otherwise.
- Ramming: the car hitting a sentry at or above `CAR.RAM_SPEED` calls
  `enemies.hit(sentry, CAR.RAM_DAMAGE, fromX, fromZ, {})` (read enemies.js for the exact
  signature and use it as is) and loses most of its speed.
- While driving, vehicles.js calls `player.mount(vehicle)`; on exit `player.dismount(x, z)`.
  player.js then: skips its own locomotion, keeps `player.position` at the seat, sets
  `player.driving = vehicle` (else `null`), sets `player.noise` from the vehicle (car loud,
  boat medium), sets `pose.seated = 1` (the CHARACTER owner draws the seated pose), pulls the
  chase camera back to `CAMERA_DISTANCE` for that kind, and still takes damage normally. Dying
  while driving ends the run as usual. `player.swimming` and `waterDepth` are 0 in the boat.
- Events: `vehicle-enter { kind }`, `vehicle-exit { kind }`, `vehicle-crash { kind, speed }`,
  `vehicle-stall { kind }`, `vehicle-ram { speed }`.
- Look: built from primitives with MeshStandardMaterial, to the Version 2 look rules. Buggy: roll
  cage, four wheels that spin and steer, headlights. Boat: hull, outboard motor, a wake when
  moving. Under 12 draw calls and 15k triangles each.
- The merge test will check: enter, drive 5 seconds forward and the car has moved more than
  30 m; a car driven into deep water stalls and the player can get out; the boat does not move
  on land; no sentry or loot behaviour changes when nobody drives.

## character.js — owner: CHARACTER

Tests: `tests/character.test.mjs`. May also edit the `LOOKS` and `DEFAULT_LOOK` block in
config.js, nothing else there.

- Reference picture (read it): the default character should match it as closely as this style
  allows. Young woman; long, thick teal hair in a high ponytail with a side-swept fringe and
  loose strands by the face; orange short-sleeved cropped polo with a collar; dark chest harness
  straps; a large olive canvas backpack with flap, side pockets and buckles; belt with pouches;
  black shorts; wrist wraps or fingerless gloves; sandals.
- Add hair `high-ponytail` ("High ponytail") and outfit `runner` ("Island runner"); make
  `DEFAULT_LOOK` = female, a skin tone matching the picture, `high-ponytail`, `teal`, `runner`,
  `ember`. Every existing option must keep working, for both body types.
- Raise fidelity across all looks: smoother limbs and torso (no visible facets at 2 m), shaped
  hands with fingers, a face with eyes, brows, lashes, nose and lips, hair with volume and
  strand groups that sway, physically based materials with roughness variation. Small
  procedural textures are fine if built as `THREE.DataTexture` (no canvas, no DOM).
- New pose input `pose.seated` (0..1): sitting, knees bent, hands forward on a wheel or tiller.
  Blend it like the other poses. The existing pose and rig interface must not change.
- Budget: at most 70k triangles and 40 draw calls for the whole character.

## world.js, post.js (new), vendor/addons/ (new) — owner: WORLD

Tests: `tests/world.test.mjs`. world.js keeps the headless rule; post.js is browser-only and is
imported only by main.js.

- For a given seed, everything gameplay reads must stay exactly as it is now: `heightAt`,
  `obstacles`, `spawn`, `extraction`, `lootSpots`, `patrolRoutes`, `habitats`, `seaLevel`,
  `peak`, `routesUp`, `lineOfSight`. Add a test that pins a checksum of these for seed 7,
  computed before you change anything.
- Visuals to improve: sky with a real sun and atmosphere gradient; sea with animated normals,
  fresnel, depth colour and shoreline foam (there is a pale mist-like band at the shoreline
  today; remove it); terrain with blended sand, grass and rock and fine detail; denser grass and
  better trunks and foliage; softer, better-placed shadows. Lights stay owned by world.js.
- `createPost({ renderer, scene, camera, quality })` in post.js returns
  `{ render(dt), setSize(width, height, pixelRatio), setQuality(q), dispose() }`. `high`:
  ambient occlusion, subtle bloom, tone mapping and colour grade, anti-aliasing. `medium`:
  tone mapping, grade and anti-aliasing only. `low`: plain `renderer.render`, no composer. The
  interface (DOM) must look the same as today. Copy the add-on files you need from
  `node_modules/three/examples/jsm` into `vendor/addons/` (they import `three` through the
  import map) and keep their licence.
- If tone mapping changes how bright things read, retune the world's lights so the picture is
  not darker or washed out compared with today on any quality level.
- Budget on `high` at 1280x720: at most 450k triangles and 220 draw calls in view. `low` must
  cost no more than it does today.
- This owner alone may use the browser tools to look at its work: serve with
  `python server.py 8795` from the tidebreak folder and open
  `http://127.0.0.1:8795/?nolock=1&seed=7`. Other owners must not open a browser.

## Coordinator (version 4)

config.js `VEHICLES`, run.js wiring, prompts, toasts and sounds for vehicle events, the post.js
hookup in main.js, the merge test, README, the browser pass and the deploy.
