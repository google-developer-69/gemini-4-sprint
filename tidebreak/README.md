# Tidebreak

A 3D island extraction run that plays in your browser. Land on a low-poly island at dusk, grab
loot while sentry drones patrol, and get back to the boat before the rising tide and the clock
take the island. Loot only counts if you extract.

## Play

```
cd tidebreak
python play.py
```

That starts a local server and opens the game. (Opening `index.html` directly will not work:
browsers only load JavaScript modules from a server. The page tells you so if you try.)

## How to play

- **Goal:** carry loot back to the boat before the 3:30 clock runs out.
- **Loot only counts if you extract.** Get caught, drown or miss the boat and you bank nothing.
- **Sentries see in cones and hear sprinting.** Crouch to sneak. An EMP stuns the ones nearby.
- **The tide floods the lowlands first.** Cheap crates on the beach sink early; relics sit on the
  guarded peak. The boardwalk to the boat always stays above water.

| Key | Action |
|---|---|
| W A S D | Move |
| Mouse | Look |
| Shift | Sprint (loud, uses stamina) |
| C | Crouch (quiet) |
| Space | Jump |
| E (hold) | Open a crate, board the boat |
| Q | EMP, 2 charges |
| Esc or P | Pause |
| M | Mute |

On a phone: left thumb moves, drag the right side to look, on-screen buttons do the rest.

The island is the same for everyone on a given day. Add `?seed=123` to the address for a fixed one.

## How it was built

Swarm style: one coordinator wrote the shared rules in `CONTRACT.md`, then five agents built one
part each in parallel (world, player, sentries, loot, interface and sound) and the coordinator
merged and play-tested the result.

```
index.html, play.py     page and launcher
src/config.js, util.js  shared numbers, colours and helpers
src/run.js, main.js     one run of the game; renderer, menus and wiring
src/world.js            island, tide, sky, dock
src/player.js, input.js movement, camera, controls
src/enemies.js          sentry drones
src/loot.js             crates and the extraction point
src/ui.js, ui.css       menus and in-run display
src/audio.js            all sound, synthesised in the browser
vendor/                 three.js r170 (MIT), bundled so the game needs no network
tests/                  one test file per part, plus tests/run.mjs for the merged game
```

## Tests

```
npm install      # only needed for the tests
node tests/run.mjs
```

## Not yet checked by a person

- Mouse look with the pointer captured, and real touch controls on a phone (an automated browser
  cannot do either).
- How it sounds.
- Performance on a low-end laptop or phone (it held 61 fps in the automated browser).
