# Tidebreak

A 3D island extraction run that plays in your browser. Land on a low-poly island at dusk, grab
loot while sentry drones patrol, and get back to the boat before the rising tide and the clock
take the island. Loot only counts if you extract.

## Play

Play it in the browser: https://tidebreak-791207863755.asia-south1.run.app

```
cd tidebreak
python play.py
```

That starts a local server and opens the game. (Opening `index.html` directly will not work:
browsers only load JavaScript modules from a server. The page tells you so if you try.)

## How to play

- **Goal:** stash loot on the boat, then leave on it before the clock and the tide run out.
- **Stash trips.** Carry loot to the boat and hold E to stash it; go back for more. Stashed loot is
  safe; loot still in your pack when the run ends is lost. Leave on the boat to keep the whole stash.
- **Sentries see in cones and hear sprinting and gunfire.** Crouch to sneak, or shoot them: the eye
  is the weak point. An EMP stuns the ones nearby.
- **The tide floods the lowlands first.** Cheap crates on the beach sink early; relics sit on the
  guarded peak. The boardwalk to the boat always stays above water.
- **Ammo boxes and medkits** are scattered around the island, and destroyed sentries can drop them.

| Key | Action |
|---|---|
| W A S D | Move |
| Mouse | Look |
| Left mouse | Fire |
| Right mouse | Aim |
| R | Reload |
| Shift | Sprint (loud, uses stamina) |
| C | Crouch (quiet) |
| Space | Jump |
| E (hold) | Open a crate, stash at the boat, leave |
| Q | EMP, 2 charges |
| Esc or P | Pause |
| M | Mute |

On a phone: left thumb moves, drag the right side to look, on-screen buttons do the rest.

### Difficulty

| | Easy | Normal | Hard | Nightmare |
|---|---|---|---|---|
| Clock | 5:30 | 4:30 | 3:45 | 3:20 |
| Sentries | 5 | 8 | 11 | 14 |
| Kept at least this many | — | — | 6 | 10 |
| Sentries shoot back | no | no | yes | yes |
| Aim assist | strong | light | minimal | none |
| Ammo | unlimited | find it, reload | less | scarce |
| Loot markers | yes | yes | no | no |
| Score multiplier | x1 | x1.5 | x2.5 | x4 |

On Hard and Nightmare destroyed sentries are replaced. A replacement only arrives at least 42 m
away, on dry ground, and where you cannot see it; if no such spot exists it waits.

Score is stashed loot plus 50 per sentry destroyed, times the multiplier. Every number above lives
in `src/config.js`.

**Settings** (title screen or pause): mouse sensitivity, invert look, hold or toggle aim, field of
view, volume, graphics quality, camera shake, sentry vision cones. **Customise** changes your
character: body, skin, hair, outfit and colours.

The island is the same for everyone on a given day. Add `?seed=123` to the address for a fixed one.

## Buggy and boat

An off-road buggy is parked near the dock and a motorboat is moored beside it. Press **F** next
to either to get in, and **F** again to get out. W and S are throttle and reverse, A and D steer,
Space is the handbrake, and the mouse still looks around.

- The buggy is fast and loud: sentries hear it from a long way off. It can ram sentries, it
  cannot climb steep ground, and it stalls for good once the tide reaches it.
- The boat only moves on water and stops when it runs aground.
- You cannot shoot, open crates or stash loot from a driver's seat.

## The character

The customise screen has two styles. **Realistic** (the default) is a sculpted, photo-textured,
motion-captured model: "Female_Adult_04" from the
[Microsoft Rocketbox Avatar Library](https://github.com/microsoft/Microsoft-Rocketbox), made by
Rocketbox Studios and released by Microsoft under the MIT licence (Copyright (c) 2020 Microsoft).
Details, the list of source files and the licence text are in `vendor/models/`. She is an original
library character, not a likeness of anyone, and comes as she is: the other rows on the screen do
not change her. **Custom** is the built-in character made in code, with every row in use.

The model is one 3.6 MB download, fetched when the Realistic style is on. Until it arrives, and
if it cannot be fetched, the built-in character is shown and the game plays the same. Her idle,
walk, run, sprint and still crouch are the library's own recorded animations; jumping, swimming,
driving, crouch-walking, dying and everything done with the pistol copy the built-in character's
movement onto her skeleton.

## Graphics quality

High adds ambient occlusion and bloom to tone mapping and anti-aliasing. Medium keeps tone
mapping and anti-aliasing. Low is a plain render with no shadows, for slower machines.

## Gemini radio operator

The boat has a radio operator written by Gemini. Before a run it gives one line of advice for
today's island and the chosen difficulty; after a run it debriefs how the run actually went and
suggests one thing to change.

- The browser posts only numbers and fixed choices (score, kills, time, outcome, difficulty) to
  `/api/radio`. No free text is sent, so nothing a player types can reach the model.
- `server.py` builds the prompt and calls Gemini. On Google Cloud it uses Vertex AI as the
  service's own identity, so there is no key in the code or the page. Locally, set
  `GEMINI_API_KEY` before `python play.py`.
- The model is set by `GEMINI_MODEL` (default `gemini-3.5-flash-lite`).
- Without Gemini the game plays the same and simply shows no radio text.

Deploy to Cloud Run from this folder:

    gcloud run deploy tidebreak --source . --region asia-south1 --allow-unauthenticated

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
src/character.js        the customisable person
src/avatar.js           the realistic model worn over it (browser only)
src/weapon.js           the pulse pistol
src/animals.js          gulls, crabs, deer, rabbits, fish, fireflies
src/enemies.js          sentry drones
src/loot.js             crates and the extraction point
src/ui.js, ui.css       menus and in-run display
src/audio.js            all sound, synthesised in the browser
vendor/                 three.js r170 and add-ons (MIT) and the character model (MIT), bundled
                        so the game needs nothing from other sites
tests/                  one test file per part, plus tests/run.mjs for the merged game
```

## Tests

`python tests/server_test.py` checks the server with a stand-in for Gemini.

```
npm install      # only needed for the tests
node tests/run.mjs
```

## Not yet checked by a person

- Mouse look and shooting with the pointer captured, and touch controls on a phone (an automated
  browser cannot do either; it was driven with scripted input instead).
- How it sounds.
- Whether each difficulty feels fair over real runs.
- Frame rate: the automated browser is capped near 30 fps whatever is drawn, so real performance
  is unmeasured. Settings has a Low quality option if it runs slowly.
