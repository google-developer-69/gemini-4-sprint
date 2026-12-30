# Character model

One file, used by `src/avatar.js` only (the "Realistic" style on the customise screen).

## `rocketbox-female-adult-04.glb` (3.6 MB)

| | |
|---|---|
| What | The avatar "Female_Adult_04" (9,284 triangles, 80 skin bones, three materials) and five of the library's motion-captured animations, from the Microsoft Rocketbox Avatar Library |
| Author | Rocketbox Studios (original avatars and animations); released by Microsoft |
| Source | https://github.com/microsoft/Microsoft-Rocketbox at commit `0943055db6ec570bcef9f2c8b41c9e5467c808f9` |
| Licence | MIT. Full text in `LICENSE-rocketbox.txt` in this folder, copied from https://github.com/microsoft/Microsoft-Rocketbox/blob/master/LICENSE.md |
| Attribution | Microsoft Rocketbox Avatar Library, Copyright (c) 2020 Microsoft, MIT License |

The same attribution line is written into the file itself (`asset.copyright`).

Files taken from the source repository, all under `Assets/`:

| Source file | Used for |
|---|---|
| `Avatars/Adults/Female_Adult_04/Export/Female_Adult_04.fbx` | mesh, skeleton, skin weights |
| `Avatars/Adults/Female_Adult_04/Textures/f004_body_color.tga`, `f004_head_color.tga` | colour maps (JPEG, 2048 px) |
| `Avatars/Adults/Female_Adult_04/Textures/f004_body_normal.tga`, `f004_head_normal.tga` | normal maps (JPEG, 1024 px) |
| `Avatars/Adults/Female_Adult_04/Textures/f004_body_specular.tga`, `f004_head_specular.tga` | roughness maps (inverted, JPEG, 512 px) |
| `Avatars/Adults/Female_Adult_04/Textures/f004_opacity_color.tga` | hair and lashes, with transparency (PNG, 1024 px) |
| `Animations/all_animations_max_motextr_static/f_idle_breathe_01.max.fbx` | clip `idle` |
| `Animations/all_animations_max_motextr_xy/f_walk_neutral.max.fbx` | clip `walk` (1.29 m/s) |
| `Animations/all_animations_max_motextr_xy/f_run_neutral.max.fbx` | clip `run` (3.16 m/s) |
| `Animations/all_animations_max_motextr_xy/f_run_fast_01.max.fbx` | clip `sprint` (5.38 m/s) |
| `Animations/all_animations_max_motextr_static/f_crouch_idle.max.fbx` | clip `crouch` (seconds 1 to 5, ends blended into its start) |

Changes made to the originals: converted from FBX and TGA to one binary glTF with three.js's
`FBXLoader` and ffmpeg; scaled from centimetres to metres; identical vertices welded; pictures
resized and compressed as listed; animations resampled at 30 frames a second for the body and
finger bones only (face bones are left at rest), with the forward travel of the walk and run
clips removed so they play on the spot. Nothing was resculpted or repainted.

The library's own note on citing it in research: Gonzalez-Franco et al., "The Rocketbox library
and the utility of freely available rigged avatars", Frontiers in Virtual Reality, 2020,
doi:10.3389/frvir.2020.561558.
