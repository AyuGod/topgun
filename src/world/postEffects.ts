/**
 * HDR EffectComposer post-processing pipeline for Mach Horizon (Three.js r188):
 *   RenderPass → HorizonAoPass (depth-based GTAO/SSAO) → UnrealBloomPass → SMAAPass → OutputPass
 *
 * Because Three.js r188 removed legacy SSAOPass/GTAOPass from examples/jsm/postprocessing/,
 * HorizonAoPass reads the main pass's hardware DepthTexture directly (zero extra geometry draw calls)
 * to reconstruct view-space positions, estimate edge-preserving normals, and apply grounded
 * screen-space horizon ambient occlusion to jet creases, bridge portals, and city canyons.
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';

const HORIZON_AO_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const HORIZON_AO_FRAGMENT_SHADER = /* glsl */ `
  #include <packing>

  uniform sampler2D tDiffuse;
  uniform sampler2D tDepth;
  uniform vec2 uResolution;
  uniform mat4 uProjInverse;
  uniform float uNear;
  uniform float uFar;
  uniform float uIntensity;
  uniform float uRadiusPx;
  uniform float uFadeStart;
  uniform float uFadeEnd;

  varying vec2 vUv;

  float getLinearDepth(vec2 uv) {
    float fragCoordZ = texture2D(tDepth, uv).x;
    float viewZ = perspectiveDepthToViewZ(fragCoordZ, uNear, uFar);
    return -viewZ;
  }

  vec3 getViewPos(vec2 uv) {
    float z = texture2D(tDepth, uv).x;
    vec4 ndc = vec4(uv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0);
    vec4 vp = uProjInverse * ndc;
    return vp.xyz / max(vp.w, 1e-6);
  }

  // Interleaved gradient noise for banding-free rotated horizon sampling
  float ign(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }

  void main() {
    vec4 base = texture2D(tDiffuse, vUv);
    float rawDepth = texture2D(tDepth, vUv).x;
    if (rawDepth >= 0.9999) {
      gl_FragColor = base;
      return;
    }

    float centerDist = getLinearDepth(vUv);
    float distFade = 1.0 - smoothstep(uFadeStart, uFadeEnd, centerDist);
    if (distFade <= 0.005) {
      gl_FragColor = base;
      return;
    }

    vec2 texel = 1.0 / max(uResolution, vec2(1.0));
    vec3 P = getViewPos(vUv);

    // Edge-preserving view-space normal from closest depth neighbors
    vec3 pL = getViewPos(vUv - vec2(texel.x, 0.0));
    vec3 pR = getViewPos(vUv + vec2(texel.x, 0.0));
    vec3 pD = getViewPos(vUv - vec2(0.0, texel.y));
    vec3 pU = getViewPos(vUv + vec2(0.0, texel.y));
    vec3 ddx = abs(pR.z - P.z) < abs(P.z - pL.z) ? (pR - P) : (P - pL);
    vec3 ddy = abs(pU.z - P.z) < abs(P.z - pD.z) ? (pU - P) : (P - pD);
    vec3 N = normalize(cross(ddx, ddy));
    if (!all(equal(N, N)) || length(N) < 0.1) {
      gl_FragColor = base;
      return;
    }

    float noiseAngle = ign(gl_FragCoord.xy) * 6.2831853;
    float occ = 0.0;
    float totalW = 0.0;
    float scale = clamp(uRadiusPx * (42.0 / max(centerDist, 14.0)), 3.0, uRadiusPx * 1.45);

    // 8 golden-angle horizon rays × 2 radial steps (16 fast taps total)
    for (int i = 0; i < 8; i++) {
      float ang = noiseAngle + float(i) * 0.78539816;
      vec2 dir = vec2(cos(ang), sin(ang)) * texel;
      for (int s = 1; s <= 2; s++) {
        float r = scale * (float(s) * 0.5);
        vec2 suv = clamp(vUv + dir * r, 0.001, 0.999);
        vec3 S = getViewPos(suv);
        vec3 diff = S - P;
        float dist = length(diff);
        float rangeCheck = smoothstep(0.0, 1.0, (12.0 + centerDist * 0.08) / max(dist, 0.001));
        float ndotd = max(0.0, dot(N, diff / max(dist, 0.001)) - 0.08);
        occ += ndotd * rangeCheck;
        totalW += 1.0;
      }
    }

    float ao = 1.0 - clamp((occ / max(totalW, 1.0)) * uIntensity * distFade, 0.0, 0.62);
    gl_FragColor = vec4(base.rgb * ao, base.a);
  }
`;

export class HorizonAoPass extends Pass {
  private camera: THREE.PerspectiveCamera;
  private material: THREE.ShaderMaterial;
  private fsQuad: FullScreenQuad;

  constructor(camera: THREE.PerspectiveCamera, width: number, height: number) {
    super();
    this.camera = camera;
    this.needsSwap = true;

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tDepth: { value: null },
        uResolution: { value: new THREE.Vector2(Math.max(1, width), Math.max(1, height)) },
        uProjInverse: { value: camera.projectionMatrixInverse.clone() },
        uNear: { value: camera.near },
        uFar: { value: camera.far },
        uIntensity: { value: 0.78 },
        uRadiusPx: { value: 16.0 },
        uFadeStart: { value: 380.0 },
        uFadeEnd: { value: 1200.0 },
      },
      vertexShader: HORIZON_AO_VERTEX_SHADER,
      fragmentShader: HORIZON_AO_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
    });
    this.fsQuad = new FullScreenQuad(this.material);
  }

  override setSize(width: number, height: number): void {
    this.material.uniforms.uResolution.value.set(Math.max(1, width), Math.max(1, height));
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    this.material.uniforms.tDiffuse.value = readBuffer.texture;
    if (readBuffer.depthTexture) {
      this.material.uniforms.tDepth.value = readBuffer.depthTexture;
    }
    this.material.uniforms.uProjInverse.value.copy(this.camera.projectionMatrixInverse);
    this.material.uniforms.uNear.value = this.camera.near;
    this.material.uniforms.uFar.value = this.camera.far;

    if (this.renderToScreen) {
      renderer.setRenderTarget(null);
    } else {
      renderer.setRenderTarget(writeBuffer);
      if (this.clear) renderer.clear();
    }
    this.fsQuad.render(renderer);
  }

  override dispose(): void {
    this.material.dispose();
    this.fsQuad.dispose();
  }
}

export interface PostProcessingPipeline {
  composer: EffectComposer;
  aoPass: HorizonAoPass;
  bloomPass: UnrealBloomPass;
  smaaPass: SMAAPass;
  outputPass: OutputPass;
  render(): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

/**
 * Constructs the full HDR EffectComposer post-processing chain:
 *   RenderPass → HorizonAoPass (GTAO/SSAO) → UnrealBloomPass → SMAAPass → OutputPass
 */
export function createPostProcessingPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  width: number,
  height: number,
): PostProcessingPipeline {
  const pr = renderer.getPixelRatio();
  const rw = Math.max(1, Math.floor(width * pr));
  const rh = Math.max(1, Math.floor(height * pr));

  const depthTex = new THREE.DepthTexture(rw, rh);
  depthTex.format = THREE.DepthFormat;
  depthTex.type = THREE.UnsignedIntType;

  const rt = new THREE.WebGLRenderTarget(rw, rh, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    depthTexture: depthTex,
  });

  const composer = new EffectComposer(renderer, rt);
  // Ensure cloned ping-pong buffer has its own independent DepthTexture so resize stays safe
  if (!composer.renderTarget2.depthTexture) {
    const dt2 = new THREE.DepthTexture(rw, rh);
    dt2.format = THREE.DepthFormat;
    dt2.type = THREE.UnsignedIntType;
    composer.renderTarget2.depthTexture = dt2;
  }
  composer.setPixelRatio(pr);
  composer.setSize(width, height);

  const renderPass = new RenderPass(scene, camera);
  const aoPass = new HorizonAoPass(camera, rw, rh);
  // HDR bloom tuned so only genuine HDR pixels (solar disc, peak specular glints, ignition flares,
  // shock diamonds, missile plumes, flares) bloom tightly without washing out the sky or horizon.
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(rw, rh), 0.18, 0.28, 1.85);
  (bloomPass.highPassUniforms as Record<string, THREE.IUniform>)['smoothWidth'].value = 0.45;
  bloomPass.materialHighPassFilter.fragmentShader =
    bloomPass.materialHighPassFilter.fragmentShader.replace(
      'vec4 texel = clamp( texture2D( tDiffuse, vUv ), 0.0, 65504.0 );',
      'vec4 texel = clamp( texture2D( tDiffuse, vUv ), 0.0, 3.6 );',
    );
  bloomPass.materialHighPassFilter.needsUpdate = true;
  const smaaPass = new SMAAPass();
  const outputPass = new OutputPass();

  composer.addPass(renderPass);
  composer.addPass(aoPass);
  composer.addPass(bloomPass);
  composer.addPass(smaaPass);
  composer.addPass(outputPass);

  return {
    composer,
    aoPass,
    bloomPass,
    smaaPass,
    outputPass,
    render() {
      composer.render();
    },
    resize(w: number, h: number) {
      const ratio = renderer.getPixelRatio();
      const pw = Math.max(1, Math.floor(w * ratio));
      const ph = Math.max(1, Math.floor(h * ratio));
      composer.setPixelRatio(ratio);
      composer.setSize(w, h);
      aoPass.setSize(pw, ph);
      bloomPass.resolution.set(pw, ph);
    },
    dispose() {
      aoPass.dispose();
      bloomPass.dispose();
      smaaPass.dispose();
      outputPass.dispose();
      composer.renderTarget1.depthTexture?.dispose();
      composer.renderTarget2.depthTexture?.dispose();
      composer.renderTarget1.dispose();
      composer.renderTarget2.dispose();
    },
  };
}
