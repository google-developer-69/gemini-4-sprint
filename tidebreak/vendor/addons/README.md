# three.js add-ons (r170)

Unmodified copies of files from `three/examples/jsm` (three.js 0.170.0), kept in their original
relative layout. They import `three` through the import map in `index.html`.

- `postprocessing/Pass.js`
- `postprocessing/GTAOPass.js`
- `postprocessing/UnrealBloomPass.js`
- `shaders/GTAOShader.js`
- `shaders/PoissonDenoiseShader.js`
- `shaders/CopyShader.js`
- `shaders/LuminosityHighPassShader.js`
- `math/SimplexNoise.js`
- `loaders/GLTFLoader.js`
- `utils/BufferGeometryUtils.js`
- `utils/SkeletonUtils.js`

Copyright © 2010-2024 three.js authors. MIT licence: see `LICENSE` in this folder.
The post-processing, shader and noise files are used by `src/post.js`; the loader and the two
`utils` files by `src/avatar.js` (the realistic character model in `vendor/models`).
