// Post-processing for the game view. Browser-only: imported by main.js, never by the headless modules.
//
// RENDERER SETTINGS THIS PIPELINE EXPECTS (main.js):
//   renderer.outputColorSpace   = THREE.SRGBColorSpace        (unchanged)
//   renderer.toneMapping        = THREE.CustomToneMapping     (createPost sets it; do not set it back to NoToneMapping)
//   renderer.toneMappingExposure = 1                          (createPost sets it)
//   renderer.shadowMap.enabled  = true, renderer.shadowMap.type = THREE.PCFSoftShadowMap   (unchanged)
//   new THREE.WebGLRenderer({ antialias: true })              (unchanged: `low` draws straight to the canvas)
//   renderer.autoClear stays true; renderer.info.autoReset stays true.
//
// CALL SITES (main.js):
//   const post = createPost({ renderer, scene, camera, quality: settings.quality });   // once, after the renderer exists
//   post.render(dt);                         // instead of renderer.render(scene, camera), once per frame
//   post.setSize(w, h, renderer.getPixelRatio());   // after every renderer.setPixelRatio / renderer.setSize
//   post.setQuality(settings.quality);       // when the setting changes (then setSize, because the pixel ratio changes too)
//
// The tone curve is `CustomToneMapping`, defined below and patched into three's shader chunk when this module loads.
// It is the identity below 0.72 (so every colour the game drew before is drawn exactly as before) and rolls highlights
// off smoothly above it instead of clipping. Because the renderer applies it inside every material on `low` and this
// file applies the same function in its last pass on `medium` and `high`, all three levels share one brightness.
//
//   low     renderer.render(scene, camera). Nothing else: no targets, no passes.
//   medium  scene -> half-float target -> tone curve and colour grade -> FXAA and dither to the canvas (2 passes).
//   high    the same, plus ambient occlusion (GTAO at half resolution, from the scene's own depth: the scene is
//           not drawn twice) and a subtle bloom of what is brighter than white (sun, glints, lanterns).
// Anti-aliasing on `medium` and `high` is FXAA: multisampling a half-float target costs several milliseconds a frame
// on integrated graphics, more than the rest of this file together. `low` keeps the canvas's own MSAA.
import * as THREE from 'three';
import { FullScreenQuad } from '../vendor/addons/postprocessing/Pass.js';
import { GTAOPass } from '../vendor/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from '../vendor/addons/postprocessing/UnrealBloomPass.js';

const TONE_CURVE = /* glsl */`vec3 CustomToneMapping( vec3 color ) {
	color *= toneMappingExposure;
	const float knee = 0.72;
	float peak = max( color.r, max( color.g, color.b ) );
	if ( peak < knee ) return color;
	float d = 1.0 - knee;
	float newPeak = 1.0 - d * d / ( peak + d - knee );
	color *= newPeak / peak;
	float g = 1.0 - 1.0 / ( 0.16 * ( peak - newPeak ) + 1.0 );
	return mix( color, vec3( newPeak ), g );
}`;
{
  const stock = 'vec3 CustomToneMapping( vec3 color ) { return color; }';
  const chunk = THREE.ShaderChunk.tonemapping_pars_fragment;
  if (chunk.includes(stock)) THREE.ShaderChunk.tonemapping_pars_fragment = chunk.replace(stock, TONE_CURVE);
}

const LEVELS = {
  low: { composer: false },
  medium: { composer: true, ao: false, bloom: false },
  high: { composer: true, ao: true, bloom: true }
};
const AO = { RADIUS: 1.1, THICKNESS: 1.2, EXPONENT: 1.6, FALLOFF: 1, SAMPLES: 8, STRENGTH: 0.85, SCALE: 0.5, FADE_NEAR: 60, FADE_FAR: 170 };
const BLOOM = { STRENGTH: 0.32, RADIUS: 0.55, THRESHOLD: 0.92 };
const GRADE = { SATURATION: 1.07, CONTRAST: 0.12, VIGNETTE: 0.11, GAIN: 1.045 };   // the gain keeps the mean where `low` has it

const QUAD_VERTEX = /* glsl */`
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}`;

// Scene (+ occlusion, + bloom) -> tone curve -> grade -> sRGB, into an 8-bit target.
const GRADE_FRAGMENT = /* glsl */`
uniform sampler2D tScene;
uniform sampler2D tAO;
uniform sampler2D tBloom;
uniform highp sampler2D tDepth;
uniform float toneMappingExposure;
uniform float uAO;
uniform float uBloom;
uniform float uNear;
uniform float uFar;
uniform vec3 uGrade;      // saturation, contrast, vignette
uniform float uGain;
uniform vec2 uAOFade;
varying vec2 vUv;

${TONE_CURVE}

void main() {
	vec3 c = texture2D( tScene, vUv ).rgb;
	#ifdef USE_AO
		float z = texture2D( tDepth, vUv ).x;
		float viewZ = ( uNear * uFar ) / ( ( uFar - uNear ) * z - uFar );      // negative, metres
		float ao = texture2D( tAO, vUv ).r;
		float keep = uAO * ( 1.0 - smoothstep( uAOFade.x, uAOFade.y, - viewZ ) ) * step( z, 0.99999 );
		c *= mix( 1.0, ao, keep );
	#endif
	#ifdef USE_BLOOM
		c += texture2D( tBloom, vUv ).rgb * uBloom;
	#endif
	vec3 g = CustomToneMapping( max( c, vec3( 0.0 ) ) );

	// A gentle grade on the tone-mapped picture: a little more colour and contrast, cool shadows, warm highlights.
	float l = dot( g, vec3( 0.2126, 0.7152, 0.0722 ) );
	g = max( mix( vec3( l ), g, uGrade.x ), vec3( 0.0 ) );
	vec3 p = sqrt( g );
	p = mix( p, p * p * ( 3.0 - 2.0 * p ), uGrade.y );
	g = p * p * uGain;
	g *= mix( vec3( 0.975, 0.995, 1.035 ), vec3( 1.025, 1.0, 0.97 ), smoothstep( 0.02, 0.5, l ) );
	vec2 q = vUv - 0.5;
	g *= 1.0 - uGrade.z * smoothstep( 0.42, 0.95, length( q ) * 1.25 );
	gl_FragColor = sRGBTransferOETF( vec4( clamp( g, 0.0, 1.0 ), 1.0 ) );
}`;

// Fast approximate anti-aliasing on the finished picture, then a one-level dither against banding in the sky.
const FXAA_FRAGMENT = /* glsl */`
uniform sampler2D tColor;
uniform vec2 uPixel;
uniform float uFrame;
varying vec2 vUv;

float hash12( vec2 p ) {
	vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
	p3 += dot( p3, p3.yzx + 33.33 );
	return fract( ( p3.x + p3.y ) * p3.z );
}

void main() {
	const vec3 LUMA = vec3( 0.299, 0.587, 0.114 );
	vec3 cM = texture2D( tColor, vUv ).rgb;
	float lM = dot( cM, LUMA );
	float lNW = dot( texture2D( tColor, vUv + vec2( - 1.0, - 1.0 ) * uPixel ).rgb, LUMA );
	float lNE = dot( texture2D( tColor, vUv + vec2( 1.0, - 1.0 ) * uPixel ).rgb, LUMA );
	float lSW = dot( texture2D( tColor, vUv + vec2( - 1.0, 1.0 ) * uPixel ).rgb, LUMA );
	float lSE = dot( texture2D( tColor, vUv + vec2( 1.0, 1.0 ) * uPixel ).rgb, LUMA );
	float lMin = min( lM, min( min( lNW, lNE ), min( lSW, lSE ) ) );
	float lMax = max( lM, max( max( lNW, lNE ), max( lSW, lSE ) ) );
	vec3 c = cM;
	if ( lMax - lMin > max( 0.035, lMax * 0.11 ) ) {
		vec2 dir = vec2( - ( ( lNW + lNE ) - ( lSW + lSE ) ), ( lNW + lSW ) - ( lNE + lSE ) );
		float reduce = max( ( lNW + lNE + lSW + lSE ) * 0.03125, 0.0078125 );
		dir = clamp( dir / ( min( abs( dir.x ), abs( dir.y ) ) + reduce ), - 8.0, 8.0 ) * uPixel;
		vec3 a = 0.5 * ( texture2D( tColor, vUv + dir * ( 1.0 / 3.0 - 0.5 ) ).rgb + texture2D( tColor, vUv + dir * ( 2.0 / 3.0 - 0.5 ) ).rgb );
		vec3 b = a * 0.5 + 0.25 * ( texture2D( tColor, vUv - dir * 0.5 ).rgb + texture2D( tColor, vUv + dir * 0.5 ).rgb );
		float lB = dot( b, LUMA );
		c = ( lB < lMin || lB > lMax ) ? a : b;
	}
	c += ( hash12( gl_FragCoord.xy + uFrame ) - 0.5 ) / 255.0;
	gl_FragColor = vec4( c, 1.0 );
}`;

/**
 * createPost({ renderer, scene, camera, quality }) -> { render(dt), setSize(width, height, pixelRatio), setQuality(q), dispose() }
 * width and height are CSS pixels; pixelRatio is the renderer's.
 */
export function createPost({ renderer, scene, camera, quality = 'high' }) {
  renderer.toneMapping = THREE.CustomToneMapping;
  renderer.toneMappingExposure = 1;

  const floatTargets = renderer.capabilities.isWebGL2 !== false && (renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float'));
  const size = { w: 2, h: 2 };
  {
    const v = renderer.getDrawingBufferSize(new THREE.Vector2());
    size.w = Math.max(2, v.x); size.h = Math.max(2, v.y);
  }

  let level = 'low', sceneRT = null, ldrRT = null, gtao = null, bloom = null, quad = null, gradeMat = null, fxaaMat = null, frame = 0, lost = false;

  const build = () => {
    const cfg = LEVELS[level];
    if (!cfg.composer) return;
    sceneRT = new THREE.WebGLRenderTarget(size.w, size.h, { type: THREE.HalfFloatType, depthBuffer: true });
    sceneRT.texture.name = 'tidebreak.scene';
    if (cfg.ao) {
      sceneRT.depthTexture = new THREE.DepthTexture(size.w, size.h);
      sceneRT.depthTexture.type = THREE.UnsignedIntType;
    }
    ldrRT = new THREE.WebGLRenderTarget(size.w, size.h, { depthBuffer: false });
    ldrRT.texture.name = 'tidebreak.graded';
    gradeMat = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: sceneRT.texture }, tAO: { value: null }, tBloom: { value: null }, tDepth: { value: sceneRT.depthTexture || null },
        toneMappingExposure: { value: 1 }, uAO: { value: AO.STRENGTH }, uBloom: { value: 1 }, uNear: { value: camera.near }, uFar: { value: camera.far },
        uGrade: { value: new THREE.Vector3(GRADE.SATURATION, GRADE.CONTRAST, GRADE.VIGNETTE) }, uGain: { value: GRADE.GAIN }, uAOFade: { value: new THREE.Vector2(AO.FADE_NEAR, AO.FADE_FAR) }
      },
      defines: {},
      vertexShader: QUAD_VERTEX, fragmentShader: GRADE_FRAGMENT,
      depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false
    });
    fxaaMat = new THREE.ShaderMaterial({
      uniforms: { tColor: { value: ldrRT.texture }, uPixel: { value: new THREE.Vector2(1 / size.w, 1 / size.h) }, uFrame: { value: 0 } },
      vertexShader: QUAD_VERTEX, fragmentShader: FXAA_FRAGMENT,
      depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false
    });
    if (cfg.ao) {
      const aw = Math.max(2, Math.round(size.w * AO.SCALE)), ah = Math.max(2, Math.round(size.h * AO.SCALE));
      // Built without a depth texture and then handed the scene's own: the stock constructor cannot take one directly.
      gtao = new GTAOPass(scene, camera, aw, ah, undefined,
        { radius: AO.RADIUS, thickness: AO.THICKNESS, distanceExponent: AO.EXPONENT, distanceFallOff: AO.FALLOFF, scale: 1, samples: AO.SAMPLES, screenSpaceRadius: false },
        { lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, radiusExponent: 1.4, rings: 2, samples: 8 });
      gtao.setGBuffer(sceneRT.depthTexture, undefined);        // normals are rebuilt from depth, so the scene is drawn once
      gtao.gtaoMaterial.needsUpdate = gtao.pdMaterial.needsUpdate = true;
      gtao.output = GTAOPass.OUTPUT.Off;
      gradeMat.defines.USE_AO = 1;
      gradeMat.uniforms.tAO.value = gtao.gtaoMap;
    }
    if (cfg.bloom) {
      bloom = new UnrealBloomPass(new THREE.Vector2(size.w, size.h), BLOOM.STRENGTH, BLOOM.RADIUS, BLOOM.THRESHOLD);
      gradeMat.defines.USE_BLOOM = 1;
      gradeMat.uniforms.tBloom.value = bloom.renderTargetsHorizontal[0].texture;
    }
    quad = new FullScreenQuad(gradeMat);
  };

  const tearDown = () => {
    if (quad) quad.dispose();
    if (gradeMat) gradeMat.dispose();
    if (fxaaMat) fxaaMat.dispose();
    if (gtao) gtao.dispose();
    if (bloom) bloom.dispose();
    if (sceneRT) { if (sceneRT.depthTexture) sceneRT.depthTexture.dispose(); sceneRT.dispose(); }
    if (ldrRT) ldrRT.dispose();
    sceneRT = ldrRT = gtao = bloom = quad = gradeMat = fxaaMat = null;
  };

  /** The blur pyramid of UnrealBloomPass without its last step: the result stays in its own target and the final pass adds it. */
  const renderBloom = (source) => {
    const b = bloom, fs = b.fsQuad;
    b.highPassUniforms.tDiffuse.value = source;
    b.highPassUniforms.luminosityThreshold.value = b.threshold;
    fs.material = b.materialHighPassFilter;
    renderer.setRenderTarget(b.renderTargetBright);
    renderer.clear();
    fs.render(renderer);
    let input = b.renderTargetBright;
    for (let i = 0; i < b.nMips; i++) {
      const m = b.separableBlurMaterials[i];
      fs.material = m;
      m.uniforms.colorTexture.value = input.texture;
      m.uniforms.direction.value = UnrealBloomPass.BlurDirectionX;
      renderer.setRenderTarget(b.renderTargetsHorizontal[i]);
      renderer.clear();
      fs.render(renderer);
      m.uniforms.colorTexture.value = b.renderTargetsHorizontal[i].texture;
      m.uniforms.direction.value = UnrealBloomPass.BlurDirectionY;
      renderer.setRenderTarget(b.renderTargetsVertical[i]);
      renderer.clear();
      fs.render(renderer);
      input = b.renderTargetsVertical[i];
    }
    fs.material = b.compositeMaterial;
    b.compositeMaterial.uniforms.bloomStrength.value = b.strength;
    b.compositeMaterial.uniforms.bloomRadius.value = b.radius;
    renderer.setRenderTarget(b.renderTargetsHorizontal[0]);
    renderer.clear();
    fs.render(renderer);
  };

  const clearColor = new THREE.Color(), black = new THREE.Color(0, 0, 0);

  const api = {
    get quality() { return level; },
    render(dt) {
      void dt;
      if (!sceneRT || lost) {
        renderer.setRenderTarget(null);
        renderer.render(scene, camera);
        return;
      }
      // With several render calls a frame, renderer.info must add them up rather than keep only the last one.
      const autoReset = renderer.info.autoReset;
      if (autoReset) { renderer.info.reset(); renderer.info.autoReset = false; }

      renderer.setRenderTarget(sceneRT);
      renderer.render(scene, camera);

      if (gtao || bloom) {
        renderer.getClearColor(clearColor);
        const alpha = renderer.getClearAlpha(), autoClear = renderer.autoClear;
        if (gtao) gtao.render(renderer, null, sceneRT);
        if (bloom) {
          renderer.autoClear = false;
          renderer.setClearColor(black, 0);
          renderBloom(sceneRT.texture);
        }
        renderer.setClearColor(clearColor, alpha);
        renderer.autoClear = autoClear;
      }

      gradeMat.uniforms.toneMappingExposure.value = renderer.toneMappingExposure;
      gradeMat.uniforms.uNear.value = camera.near;
      gradeMat.uniforms.uFar.value = camera.far;
      quad.material = gradeMat;
      renderer.setRenderTarget(ldrRT);
      quad.render(renderer);

      frame = (frame + 1) % 64;
      fxaaMat.uniforms.uFrame.value = frame * 7.31;
      quad.material = fxaaMat;
      renderer.setRenderTarget(null);
      quad.render(renderer);
      renderer.info.autoReset = autoReset;
    },
    setSize(width, height, pixelRatio = 1) {
      const w = Math.max(2, Math.round(width * pixelRatio)), h = Math.max(2, Math.round(height * pixelRatio));
      if (w === size.w && h === size.h) return;
      size.w = w; size.h = h;
      if (!sceneRT) return;
      sceneRT.setSize(w, h);
      ldrRT.setSize(w, h);
      fxaaMat.uniforms.uPixel.value.set(1 / w, 1 / h);
      if (gtao) gtao.setSize(Math.max(2, Math.round(w * AO.SCALE)), Math.max(2, Math.round(h * AO.SCALE)));
      if (bloom) bloom.setSize(w, h);
    },
    setQuality(q) {
      const next = LEVELS[q] && (floatTargets || !LEVELS[q].composer) ? q : 'low';
      if (next === level) return;
      tearDown();
      level = next;
      build();
    },
    dispose() {
      tearDown();
      level = 'low';
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
    }
  };

  const canvas = renderer.domElement;
  const onLost = () => { lost = true; };
  const onRestored = () => { lost = false; };
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);

  api.setQuality(quality);
  return api;
}
