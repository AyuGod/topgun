/**
 * Core decoupled Three.js simulation & rendering engine for Mach Horizon.
 * Zero React reconciliation at 60 Hz — publishes throttled HUD snapshots
 * through a ref callback. Supports both GPU rAF and software-WebGL afterDraw().
 */

import * as THREE from 'three';
import {
  computeKillScore,
  computeLeadPoint,
  computeShockDiamondIntensity,
  computeVaporConeIntensity,
  cycleTarget,
  FLIGHT_CONSTANTS,
  machToKnots,
  normalizeHeadingDeg,
  pickAutoTarget,
  pickTargetNearScreenPoint,
  speedToMach,
  stepLockProgress,
  WAVES,
} from '../sim/combat';
import {
  generateErodedTerrain,
  sampleTerrainHeightMeters,
  WORLD_LAYOUT,
  type TerrainHeightfield,
} from '../sim/erosion';
import type {
  CameraMode,
  EndRunSummary,
  EnemyArchetype,
  GamePhase,
  HudSnapshot,
  ProjectedTarget,
  ShowcasePreset,
} from '../sim/types';
import { generateWfcCity, type WfcCityGrid } from '../sim/wfc';
import {
  createFighterJet,
  createVortexRibbon,
  type FighterJetRig,
  type VortexRibbon,
} from './aircraft';
import { FlightAudioEngine } from './audio';
import { Sky } from 'three/addons/objects/Sky.js';
import { createBridgeAndCity, type BridgeAndCitySystem } from './bridgeAndCity';
import { createClipmapTerrain, type ClipmapSystem } from './clipmapTerrain';
import { createPostProcessingPipeline, type PostProcessingPipeline } from './postEffects';
import {
  configurePbrResolution,
  createGlowSpriteTexture,
  createSoftSmokeSpriteTexture,
  setTextureMaxAnisotropy,
} from './textures';

interface EnemyActor {
  id: number;
  callsign: string;
  archetype: EnemyArchetype;
  rig: FighterJetRig;
  leftVortex: VortexRibbon;
  rightVortex: VortexRibbon;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  forward: THREE.Vector3;
  yaw: number;
  pitch: number;
  roll: number;
  prevYaw: number;
  prevPitch: number;
  speed: number;
  baseSpeed: number;
  throttle: number;
  gForce: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  koTimer: number; // tumbling spiral after fatal hit
  hitFlash: number;
  fireCooldown: number;
  flareCooldown: number;
  flareSalvoLeft: number;
  flareSalvoTimer: number;
  nextPylon: 1 | -1;
  telegraphTimer: number;
  orbitPhase: number;
  orbitRadius: number;
  orbitAlt: number;
  evadeTimer: number;
  breakDir: 1 | -1;
  aiState: 'orbit' | 'pursue' | 'break_evade' | 'climb_extend';
  smoothScreenX: number;
  smoothScreenY: number;
  smoothLeadX: number;
  smoothLeadY: number;
  hasSmoothScreen: boolean;
}

interface Projectile {
  active: boolean;
  kind: 'cannon' | 'missile' | 'enemy_missile' | 'flare';
  isPlayer: boolean;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  targetId: number | null;
  damage: number;
  meshIndex: number;
  ignited: boolean;
  flareCoreColor: number;
}

interface MissileRig {
  group: THREE.Group;
  flame: THREE.Mesh;
  flameMat: THREE.MeshBasicMaterial;
}

interface SpriteParticle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  size: number;
  grow: number;
  alpha: number;
  rot: number;
  rotSpeed: number;
  gravity: number;
  drag: number;
  color: THREE.Color;
  fadeColor?: THREE.Color;
}

interface ShockwaveRing {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  active: boolean;
  life: number;
  maxLife: number;
  startRadius: number;
  endRadius: number;
  isWaterRing: boolean;
}

const MAX_SMOKE = 3200;
const MAX_FIRE = 760;
const MAX_SHOCKWAVES = 8;
const MAX_PROJECTILES = 360;
const MAX_MISSILE_RIGS = 24;
const BEST_SCORE_KEY = 'mach_horizon_best_score_v1';

const PARTICLE_VERTEX_SHADER = /* glsl */ `
  attribute float aSize;
  attribute vec3 aColor;
  attribute float aAlpha;
  attribute float aRot;
  uniform float uScale;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vRot;
  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vRot = aRot;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    float dist = max(6.0, -mvPosition.z);
    gl_PointSize = clamp((aSize * uScale) / dist, 1.5, 240.0);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const PARTICLE_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uVolumetric;
  uniform vec3 uSunViewDir;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vRot;
  void main() {
    vec2 rawUv = gl_PointCoord - 0.5;
    float s = sin(vRot);
    float c = cos(vRot);
    vec2 uv = vec2(rawUv.x * c - rawUv.y * s, rawUv.x * s + rawUv.y * c) + 0.5;
    vec4 tex = texture2D(uMap, uv);
    float alpha = tex.a * vAlpha;
    if (alpha < 0.01) discard;

    if (uVolumetric > 0.5) {
      // Pseudo-3D spherical normal shading for billowing volumetric clouds & missile plumes
      vec2 p = rawUv * 2.0;
      float r2 = dot(p, p);
      vec3 n = normalize(vec3(p.x, -p.y, sqrt(max(0.08, 1.0 - min(r2, 0.92)))));
      float ndl = dot(n, normalize(uSunViewDir));
      float wrap = clamp(ndl * 0.52 + 0.56, 0.25, 1.08);
      vec3 shadowTint = vec3(0.74, 0.82, 0.92); // crisp cool Rayleigh sky belly shadow
      vec3 sunTint = vec3(1.18, 1.12, 1.02);    // warm sunlit cloud crown
      vec3 volLight = mix(shadowTint, sunTint, smoothstep(0.24, 0.92, wrap));
      // Subtle rim scattering around soft outer edges
      float rim = pow(clamp(r2, 0.0, 1.0), 1.4) * 0.14;
      vec3 litCol = vColor * tex.rgb * volLight + vec3(0.96, 0.92, 0.84) * rim * max(0.0, ndl);
      gl_FragColor = vec4(litCol, alpha);
    } else {
      gl_FragColor = vec4(vColor * tex.rgb, alpha);
    }
  }
`;

const RADIAL_BLUR_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const RADIAL_BLUR_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform float uStrength;
  uniform float uBurner;
  uniform vec2 uCenter;
  varying vec2 vUv;
  void main() {
    vec2 dir = vUv - uCenter;
    float dist = length(dir);
    // Keep center fighter silhouette razor-sharp while radiating speed blur outward
    float mask = smoothstep(0.08, 0.68, dist);
    vec2 stepUv = dir * uStrength * mask * 0.036;

    vec3 acc = texture2D(tDiffuse, vUv).rgb * 0.24;
    float wSum = 0.24;
    for (int i = 1; i <= 7; i++) {
      float f = float(i) / 7.0;
      float w = (1.0 - f * 0.62) * 0.16;
      vec2 sampleUv = clamp(vUv - stepUv * f, 0.002, 0.998);
      // Ultra-subtle optical chromatic split on edges at high Mach
      float ca = uStrength * mask * f * 0.0035;
      float r = texture2D(tDiffuse, clamp(sampleUv + dir * ca, 0.002, 0.998)).r;
      float g = texture2D(tDiffuse, sampleUv).g;
      float b = texture2D(tDiffuse, clamp(sampleUv - dir * ca, 0.002, 0.998)).b;
      acc += vec3(r, g, b) * w;
      wSum += w;
    }
    vec3 col = acc / wSum;

    // Subtle warm cinematic afterburner edge vignette at peak thrust
    float vig = smoothstep(0.45, 1.08, dist);
    col = mix(col, col * vec3(1.04, 0.98, 0.92), vig * uBurner * 0.28);
    gl_FragColor = vec4(col, 1.0);
  }
`;

const SHOCKWAVE_VERTEX_SHADER = /* glsl */ `
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewPos = -mvPos.xyz;
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const SHOCKWAVE_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uWaterRing;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  varying vec2 vUv;
  void main() {
    vec3 V = normalize(vViewPos);
    if (uWaterRing > 0.5) {
      float ring = smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.65, vUv.y);
      gl_FragColor = vec4(uColor, ring * uOpacity);
    } else {
      float fresnel = pow(1.0 - abs(dot(normalize(vNormalView), V)), 2.2);
      gl_FragColor = vec4(uColor, fresnel * uOpacity);
    }
  }
`;

// Module-scope scratch math helpers (zero GC in render loop)
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _v5 = new THREE.Vector3();
const _v6 = new THREE.Vector3();
const _aftOff = new THREE.Vector3();
const _projV = new THREE.Vector3();
const _leadV = new THREE.Vector3();
const _camDesired = new THREE.Vector3();
const _camLook = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _upVec = new THREE.Vector3(0, 1, 0);
const _color = new THREE.Color();

export interface EngineCallbacks {
  onHudUpdate: (snapshot: HudSnapshot) => void;
  onPhaseChange: (phase: GamePhase, summary?: EndRunSummary) => void;
}

function detectSoftwareWebGL(): boolean {
  const probeCanvas = document.createElement('canvas');
  const gl = probeCanvas.getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

export class MachHorizonEngine {
  private container: HTMLElement;
  private callbacks: EngineCallbacks;
  private isSoftwareGl: boolean;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private audio = new FlightAudioEngine();

  private heightfield: TerrainHeightfield;
  private wfcCity: WfcCityGrid;
  private clipmap: ClipmapSystem;
  private bridgeAndCity: BridgeAndCitySystem;
  private sky: Sky;
  private sunLight: THREE.DirectionalLight;
  private envRT: THREE.WebGLRenderTarget;
  private sunDir = new THREE.Vector3(-0.62, 0.29, -0.73).normalize();

  private playerRig: FighterJetRig;
  private playerLeftVortex: VortexRibbon;
  private playerRightVortex: VortexRibbon;

  // Player kinematic state
  private playerPos = new THREE.Vector3(24, 152, 460);
  private playerVel = new THREE.Vector3(0, 0, -172);
  private playerForward = new THREE.Vector3(0, 0, -1);
  private playerYaw = 0.08;
  private playerPitch = -0.025;
  private playerRoll = 0;
  private playerSpeed = 172;
  private throttle = 0.88;
  private afterburner = false;
  private prevAfterburner = false;
  private burnerIgnition = 0;
  private pitchVel = 0;
  private rollVel = 0;
  private gForce = 1.0;
  private prevVapor = 0;
  private prevPlayerSpeed = 172;
  private playerAccel = 0;
  private prevLockSolid = false;
  private blurIntensity = 0;
  private playerHitFlash = 0;
  private hull = 100;
  private maxHull = 100;
  private hullGhost = 100;
  private cannonCooldown = 0;
  private cannonHeat = 0;
  private missiles = 8;
  private maxMissiles = 8;
  private missileReloadTimer = 0;
  private flares = 8;
  private maxFlares = 8;
  private flareCooldown = 0;
  private flareSalvoLeft = 0;
  private flareSalvoTimer = 0;
  private flarePairIdx = 0;
  private nextMissilePylon: 1 | -1 = -1;
  private weaponLight: THREE.PointLight;
  private weaponLightIntensity = 0;

  // Combat & game state
  private phase: GamePhase = 'title';
  private wave = 1;
  private score = 0;
  private bestScore = 0;
  private kills = 0;
  private runTimeSec = 0;
  private totalEnemiesInWave = 3;
  private lockedTargetId: number | null = null;
  private lockProgress = 0;
  private hitstopTimer = 0;
  private hitMarkerTimer = 0;
  private killBannerText = '';
  private killBannerTimer = 0;
  private radioCallout = '';
  private radioTimer = 0;
  private chatterCooldown = 9;
  private incomingWarnCooldown = 0;
  private crashReason = '';
  private crashed = false;
  private damageFlash = 0;
  private trauma = 0;
  private defeatDelayTimer = 0;
  private nextEnemyId = 1;
  private enemies: EnemyActor[] = [];
  private activeAttackTokens = 0;

  // View & settings
  private cameraMode: CameraMode = 'chase';
  private showcasePreset: ShowcasePreset = 'combat';
  private mouseSteer = false;
  private camPosCurrent = new THREE.Vector3(24, 166, 495);
  private camLookCurrent = new THREE.Vector3(24, 152, 420);
  private currentFov = 58;

  // Pooled projectiles, detailed multi-part missile rigs, soft sprite pools & shockwaves
  private projectiles: Projectile[] = [];
  private cannonInst: THREE.InstancedMesh;
  private missileRigs: MissileRig[] = [];
  private missileSharedGeos: THREE.BufferGeometry[] = [];
  private missileSharedMats: THREE.Material[] = [];

  private smokeParticles: SpriteParticle[] = [];
  private smokeGeo: THREE.BufferGeometry;
  private smokeMat: THREE.ShaderMaterial;
  private smokePoints: THREE.Points;
  private smokeTex: THREE.CanvasTexture;
  private smokeWriteIdx = 0;

  private fireParticles: SpriteParticle[] = [];
  private fireGeo: THREE.BufferGeometry;
  private fireMat: THREE.ShaderMaterial;
  private firePoints: THREE.Points;
  private fireTex: THREE.CanvasTexture;
  private fireWriteIdx = 0;

  private shockwaves: ShockwaveRing[] = [];
  private shockSphereGeo: THREE.SphereGeometry;
  private shockRingGeo: THREE.RingGeometry;
  private shockWriteIdx = 0;

  // Lightweight GPU radial motion blur pass copied from the already tone-mapped framebuffer
  private postPipeline: PostProcessingPipeline | null = null;
  private blurTex: THREE.FramebufferTexture;
  private postScene: THREE.Scene;
  private postCamera: THREE.OrthographicCamera;
  private postMat: THREE.ShaderMaterial;
  private postQuad: THREE.Mesh;

  // Input state
  private keys = new Set<string>();
  private mouseNormX = 0; // -1..1 centered
  private mouseNormY = 0;
  private mouseDownLeft = false;
  private pointerActive = false;

  // Loop & lifecycle
  private frameId = 0;
  private disposed = false;
  private elapsedTime = 0;
  private lastTs = 0;
  private hudEmitAccum = 0;
  private vortexTimer = 0;
  private resizeObserver: ResizeObserver;
  private viewportW = 1440;
  private viewportH = 900;
  private lastTargets: ProjectedTarget[] = [];

  constructor(container: HTMLElement, callbacks: EngineCallbacks, autostart = false) {
    this.container = container;
    this.callbacks = callbacks;
    this.isSoftwareGl = detectSoftwareWebGL();

    try {
      const saved = window.localStorage.getItem(BEST_SCORE_KEY);
      if (saved) this.bestScore = Math.max(0, parseInt(saved, 10) || 0);
    } catch {
      // ignore storage errors
    }

    this.viewportW = Math.max(1, container.clientWidth || window.innerWidth);
    this.viewportH = Math.max(1, container.clientHeight || window.innerHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.58;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(this.viewportW, this.viewportH);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    // Configure procedural PBR resolution (4K hero textures on GPUs, lean 512px on software WebGL) & max anisotropy
    const maxGpuTex = this.renderer.capabilities.maxTextureSize || 2048;
    configurePbrResolution(this.isSoftwareGl ? 512 : Math.min(4096, maxGpuTex));
    setTextureMaxAnisotropy(this.renderer.capabilities.getMaxAnisotropy());

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x6e9bc7);
    // Exponential atmospheric fog matching the Rayleigh horizon for natural aerial depth
    this.scene.fog = new THREE.FogExp2(0x7ca3ca, 0.00014);

    this.camera = new THREE.PerspectiveCamera(58, this.viewportW / this.viewportH, 0.8, 64000);

    // Helper: compress Three.js Sky.js raw HDR sun disc + runaway Mie skyInscatter lobe + cloud sunColor
    // so the sky halo stays vivid and below bloom threshold while only the crisp solar disc blooms.
    const patchSkyShader = (mat: THREE.ShaderMaterial) => {
      mat.fragmentShader = mat.fragmentShader
        .replace('760.0 * sundisc', '6.5 * sundisc')
        .replace('min( vSunE * Fex, 80.0 )', 'min( vSunE * Fex, 1.8 )')
        .replace(
          'vec3 skyInscatter = Lin * 0.04 + vec3( 0.0, 0.0003, 0.00075 );',
          'vec3 rawInscatter = Lin * 0.022 + vec3( 0.0, 0.0003, 0.00075 );\n\t\t\tvec3 skyInscatter = rawInscatter / ( 1.0 + rawInscatter * 0.62 );',
        )
        .replace(
          'vec3 sunColor = vSunE * vSunFex * mix( 0.011, 0.028, smoothstep( 0.0, 0.5, vSunDirection.y ) );',
          'vec3 sunColor = min( vSunE * vSunFex * mix( 0.011, 0.024, smoothstep( 0.0, 0.5, vSunDirection.y ) ), vec3( 1.65 ) );',
        );
      mat.needsUpdate = true;
    };

    // 1. Physical Three.js Preetham Sky shader with ozone absorption & built-in drifting volumetric clouds
    this.sky = new Sky();
    this.sky.scale.setScalar(48000);
    const skyUniforms = this.sky.material.uniforms;
    skyUniforms['rayleigh'].value = 1.45;
    skyUniforms['mieCoefficient'].value = 0.0020;
    skyUniforms['mieDirectionalG'].value = 0.86;
    skyUniforms['sunPosition'].value.copy(this.sunDir).multiplyScalar(10000);
    skyUniforms['sunSize'].value = 0.68;
    skyUniforms['cloudScale'].value = 0.00024;
    skyUniforms['cloudSpeed'].value = 0.000028;
    skyUniforms['cloudCoverage'].value = 0.42;
    skyUniforms['cloudDensity'].value = 0.56;
    skyUniforms['cloudElevation'].value = 0.46;
    skyUniforms['showSunDisc'].value = 1;
    patchSkyShader(this.sky.material);
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);

    // 2. HDR Environment Map baked via PMREMGenerator from a matching patched Sky dome (showSunDisc = 0) + balanced solar lobe
    const envScene = new THREE.Scene();
    const envSky = new Sky();
    envSky.scale.setScalar(80);
    const envUniforms = envSky.material.uniforms;
    envUniforms['rayleigh'].value = 1.45;
    envUniforms['mieCoefficient'].value = 0.0020;
    envUniforms['mieDirectionalG'].value = 0.86;
    envUniforms['sunPosition'].value.copy(this.sunDir).multiplyScalar(10000);
    envUniforms['cloudCoverage'].value = 0.35;
    envUniforms['showSunDisc'].value = 0; // avoid harsh specular ringing in PMREM mip chain
    patchSkyShader(envSky.material);
    envScene.add(envSky);

    const envSunGeo = new THREE.SphereGeometry(3.2, 16, 12);
    const envSunMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.4, 2.7, 1.9) });
    const envSun = new THREE.Mesh(envSunGeo, envSunMat);
    envSun.position.copy(this.sunDir).multiplyScalar(36);
    envScene.add(envSun);
    const envHaloGeo = new THREE.SphereGeometry(8.5, 16, 12);
    const envHaloMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.35, 1.05, 0.72),
      transparent: true,
      opacity: 0.30,
    });
    const envHalo = new THREE.Mesh(envHaloGeo, envHaloMat);
    envHalo.position.copy(this.sunDir).multiplyScalar(37);
    envScene.add(envHalo);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envRT = pmrem.fromScene(envScene, 0.014);
    this.scene.environment = this.envRT.texture;
    pmrem.dispose();
    envSky.geometry.dispose();
    envSky.material.dispose();
    envSunGeo.dispose();
    envSunMat.dispose();
    envHaloGeo.dispose();
    envHaloMat.dispose();

    // 3. Warm golden key sun with high-res dynamic player-following PCFSoftShadowMap + cool sky hemisphere fill
    const hemi = new THREE.HemisphereLight(0x9bc4f0, 0x3b352c, 1.32);
    this.scene.add(hemi);

    this.sunLight = new THREE.DirectionalLight(0xffe0b2, 3.65);
    this.sunLight.position.copy(this.sunDir).multiplyScalar(1100);
    if (!this.isSoftwareGl) {
      this.sunLight.castShadow = true;
      this.sunLight.shadow.mapSize.set(2048, 2048);
      this.sunLight.shadow.radius = 2.6;
      this.sunLight.shadow.bias = -0.00035;
      this.sunLight.shadow.normalBias = 0.035;
      const sc = this.sunLight.shadow.camera;
      sc.left = -140;
      sc.right = 140;
      sc.top = 140;
      sc.bottom = -140;
      sc.near = 100;
      sc.far = 2400;
      sc.updateProjectionMatrix();
    }
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    const rimLight = new THREE.DirectionalLight(0x7ab4f5, 0.68);
    rimLight.position.set(0.6, 0.35, 0.72).multiplyScalar(800);
    this.scene.add(rimLight);

    // 4. Procedural Hydraulic Erosion Heightfield + Nested Geometry Clipmaps
    this.heightfield = generateErodedTerrain({
      resolution: 192,
      droplets: 26000,
    });
    this.clipmap = createClipmapTerrain(this.heightfield, this.sunDir);
    this.scene.add(this.clipmap.group);

    // 5. Wave Function Collapse City + Coastal Suspension Bridge with Crepuscular Rays
    this.wfcCity = generateWfcCity(
      WORLD_LAYOUT.cityGridSize,
      WORLD_LAYOUT.cityCellSize,
      918273,
      4,
    );
    this.bridgeAndCity = createBridgeAndCity(this.wfcCity, this.sunDir);
    this.scene.add(this.bridgeAndCity.group);

    // 6. Composite Player Fighter Jet + Dynamic Wingtip Vortex Ribbons
    this.playerRig = createFighterJet('player');
    this.scene.add(this.playerRig.root);
    this.playerLeftVortex = createVortexRibbon(46, 0xf2f7ff);
    this.playerRightVortex = createVortexRibbon(46, 0xf2f7ff);
    this.scene.add(this.playerLeftVortex.mesh);
    this.scene.add(this.playerRightVortex.mesh);

    // Dynamic tactical light illuminating jet underside/fins during flares, missile ignition & gunfire
    this.weaponLight = new THREE.PointLight(0xffcf86, 0, 72, 1.6);
    this.scene.add(this.weaponLight);

    // 7. Pooled Projectile InstancedMesh (cannon tracers) + Detailed Multi-Part Missile Rigs
    const cannonGeo = new THREE.BoxGeometry(0.32, 0.32, 18.5);
    const cannonMat = new THREE.MeshBasicMaterial({ color: 0xffe89c });
    this.cannonInst = new THREE.InstancedMesh(cannonGeo, cannonMat, MAX_PROJECTILES);
    this.cannonInst.frustumCulled = false;
    this.scene.add(this.cannonInst);

    const mBodyGeo = new THREE.CylinderGeometry(0.16, 0.16, 4.1, 8);
    mBodyGeo.rotateX(Math.PI / 2);
    const mNoseGeo = new THREE.ConeGeometry(0.16, 0.72, 8);
    mNoseGeo.rotateX(Math.PI / 2);
    const mCanardGeo = new THREE.BoxGeometry(0.92, 0.05, 0.42);
    const mFinGeo = new THREE.BoxGeometry(1.18, 0.06, 0.78);
    const mFlameGeo = new THREE.ConeGeometry(0.28, 3.8, 8, 1, true);
    mFlameGeo.rotateX(-Math.PI / 2);
    mFlameGeo.translate(0, 0, -1.9);
    this.missileSharedGeos = [mBodyGeo, mNoseGeo, mCanardGeo, mFinGeo, mFlameGeo];

    const mBodyMat = new THREE.MeshStandardMaterial({ color: 0xe6e9ee, roughness: 0.42, metalness: 0.25 });
    const mDarkMat = new THREE.MeshStandardMaterial({ color: 0x262b33, roughness: 0.52, metalness: 0.58 });
    this.missileSharedMats = [mBodyMat, mDarkMat];

    for (let i = 0; i < MAX_MISSILE_RIGS; i++) {
      const group = new THREE.Group();
      group.visible = false;
      const body = new THREE.Mesh(mBodyGeo, mBodyMat);
      group.add(body);
      const nose = new THREE.Mesh(mNoseGeo, mDarkMat);
      nose.position.z = 2.41;
      group.add(nose);
      const canardH = new THREE.Mesh(mCanardGeo, mDarkMat);
      canardH.position.z = 1.48;
      group.add(canardH);
      const canardV = new THREE.Mesh(mCanardGeo, mDarkMat);
      canardV.position.z = 1.48;
      canardV.rotation.z = Math.PI / 2;
      group.add(canardV);
      const finH = new THREE.Mesh(mFinGeo, mDarkMat);
      finH.position.z = -1.62;
      group.add(finH);
      const finV = new THREE.Mesh(mFinGeo, mDarkMat);
      finV.position.z = -1.62;
      finV.rotation.z = Math.PI / 2;
      group.add(finV);
      const flameMat = new THREE.MeshBasicMaterial({
        color: 0xffd27a,
        transparent: true,
        opacity: 0.94,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const flame = new THREE.Mesh(mFlameGeo, flameMat);
      flame.position.z = -2.05;
      group.add(flame);
      this.scene.add(group);
      this.missileRigs.push({ group, flame, flameMat });
    }

    for (let i = 0; i < MAX_PROJECTILES; i++) {
      this.projectiles.push({
        active: false,
        kind: 'cannon',
        isPlayer: true,
        pos: new THREE.Vector3(),
        prevPos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        life: 0,
        maxLife: 1,
        targetId: null,
        damage: 10,
        meshIndex: i,
        ignited: false,
        flareCoreColor: 0xfff8df,
      });
    }

    // 8. Sun-Lit Volumetric Smoke/Spray Pool + Additive Fire/Sparks Pool
    this.smokeTex = createSoftSmokeSpriteTexture();
    this.fireTex = createGlowSpriteTexture();

    const makeSpritePool = (
      count: number,
      tex: THREE.CanvasTexture,
      blending: THREE.Blending,
      volumetric: boolean,
    ) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
      geo.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(count), 1));
      geo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
      geo.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(count), 1));
      geo.setAttribute('aRot', new THREE.BufferAttribute(new Float32Array(count), 1));
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uMap: { value: tex },
          uScale: { value: this.viewportH * 0.85 },
          uVolumetric: { value: volumetric ? 1.0 : 0.0 },
          uSunViewDir: { value: this.sunDir.clone() },
        },
        vertexShader: PARTICLE_VERTEX_SHADER,
        fragmentShader: PARTICLE_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        blending,
      });
      const points = new THREE.Points(geo, mat);
      points.frustumCulled = false;
      this.scene.add(points);
      const list: SpriteParticle[] = [];
      for (let i = 0; i < count; i++) {
        list.push({
          active: false,
          pos: new THREE.Vector3(),
          vel: new THREE.Vector3(),
          life: 0,
          maxLife: 1,
          size: 1,
          grow: 1,
          alpha: 0,
          rot: 0,
          rotSpeed: 0,
          gravity: 0,
          drag: 0,
          color: new THREE.Color(1, 1, 1),
        });
      }
      return { geo, mat, points, list };
    };

    const smokePool = makeSpritePool(MAX_SMOKE, this.smokeTex, THREE.NormalBlending, true);
    this.smokeGeo = smokePool.geo;
    this.smokeMat = smokePool.mat;
    this.smokePoints = smokePool.points;
    this.smokePoints.renderOrder = 8;
    this.smokeParticles = smokePool.list;

    const firePool = makeSpritePool(MAX_FIRE, this.fireTex, THREE.AdditiveBlending, false);
    this.fireGeo = firePool.geo;
    this.fireMat = firePool.mat;
    this.firePoints = firePool.points;
    this.fireParticles = firePool.list;

    // 9. Expanding Shockwave Blast Spheres & Water Splash Foam Rings
    this.shockSphereGeo = new THREE.SphereGeometry(1, 20, 14);
    this.shockRingGeo = new THREE.RingGeometry(0.55, 1.0, 32);
    this.shockRingGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color(0xffe0b2) },
          uOpacity: { value: 0 },
          uWaterRing: { value: 0 },
        },
        vertexShader: SHOCKWAVE_VERTEX_SHADER,
        fragmentShader: SHOCKWAVE_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(this.shockSphereGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.shockwaves.push({
        mesh,
        mat,
        active: false,
        life: 0,
        maxLife: 0.4,
        startRadius: 2,
        endRadius: 48,
        isWaterRing: false,
      });
    }

    // 10. Lightweight GPU radial motion blur pass sampling the natively tone-mapped framebuffer
    const pr = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2);
    this.blurTex = new THREE.FramebufferTexture(
      Math.max(1, Math.floor(this.viewportW * pr)),
      Math.max(1, Math.floor(this.viewportH * pr)),
    );
    this.blurTex.colorSpace = THREE.NoColorSpace;
    this.blurTex.minFilter = THREE.LinearFilter;
    this.blurTex.magFilter = THREE.LinearFilter;
    this.blurTex.generateMipmaps = false;
    this.postScene = new THREE.Scene();
    this.postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.postMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: this.blurTex },
        uStrength: { value: 0 },
        uBurner: { value: 0 },
        uCenter: { value: new THREE.Vector2(0.5, 0.52) },
      },
      vertexShader: RADIAL_BLUR_VERTEX_SHADER,
      fragmentShader: RADIAL_BLUR_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.postQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.postMat);
    this.postScene.add(this.postQuad);

    // 11. HDR EffectComposer chain on hardware GPUs:
    //     RenderPass → HorizonAoPass (depth GTAO/SSAO) → UnrealBloomPass → SMAAPass → OutputPass
    if (!this.isSoftwareGl) {
      this.postPipeline = createPostProcessingPipeline(
        this.renderer,
        this.scene,
        this.camera,
        this.viewportW,
        this.viewportH,
      );
    }

    // Seed initial scenic pose & enemy wave so the live title tour looks dramatic immediately
    this.resetPlayerToSortieStart();
    this.spawnWave(1);
    this.syncTransforms();
    this.clipmap.update(this.playerPos, 0);
    this.bridgeAndCity.update(this.playerPos, 0);

    // Pre-seed wingtip vortices so ribbons are gracefully visible on frame 1
    this.seedPlayerVortices();

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    // Attach listeners
    this.bindEvents();
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    if (autostart) {
      this.startSortie();
    } else {
      document.body.dataset.state = 'title';
      this.callbacks.onPhaseChange('title');
      this.emitHud();
    }

    this.lastTs = performance.now();
    this.startLoop();
  }

  private seedPlayerVortices() {
    this.playerRig.root.updateMatrixWorld(true);
    const lTip = new THREE.Vector3();
    const rTip = new THREE.Vector3();
    this.playerRig.leftTipAnchor.getWorldPosition(lTip);
    this.playerRig.rightTipAnchor.getWorldPosition(rTip);
    this.playerLeftVortex.reset(lTip);
    this.playerRightVortex.reset(rTip);
    for (let i = 16; i >= 1; i--) {
      const trail = i * 4.5;
      _v1.copy(lTip).addScaledVector(this.playerForward, -trail);
      _v2.copy(rTip).addScaledVector(this.playerForward, -trail);
      this.playerLeftVortex.pushPoint(_v1, this.camera.position, 0.36, 0.42);
      this.playerRightVortex.pushPoint(_v2, this.camera.position, 0.36, 0.42);
    }
  }

  private resetPlayerToSortieStart() {
    // Spawn straight ahead facing the coastal suspension bridge with golden god rays,
    // eroded mountains framing the left, and the WFC interior-mapped skyline on the right!
    this.playerPos.set(-18, 146, 260);
    this.playerYaw = -0.14;
    this.playerPitch = -0.04;
    this.playerRoll = -0.06;
    this.playerSpeed = 186;
    this.throttle = 0.94;
    this.afterburner = false;
    this.hull = this.maxHull;
    this.hullGhost = this.maxHull;
    this.missiles = this.maxMissiles;
    this.missileReloadTimer = 0;
    this.flares = this.maxFlares;
    this.flareCooldown = 0;
    this.flareSalvoLeft = 0;
    this.flareSalvoTimer = 0;
    this.flarePairIdx = 0;
    this.weaponLightIntensity = 0;
    this.cannonHeat = 0;
    this.cannonCooldown = 0;
    this.damageFlash = 0;
    this.trauma = 0;
    this.hitstopTimer = 0;
    this.defeatDelayTimer = 0;
    this.crashed = false;
    this.crashReason = '';
    this.radioCallout = '';
    this.radioTimer = 0;
    this.chatterCooldown = 8.5;
    this.incomingWarnCooldown = 0;
    this.playerRig.root.visible = true;
    this.lockProgress = 0;
    this.updatePlayerBasis();
    this.camPosCurrent.copy(this.playerPos).add(new THREE.Vector3(12, 12, 34));
    this.camLookCurrent.copy(this.playerPos).addScaledVector(this.playerForward, 85);
  }

  private updatePlayerBasis() {
    _euler.set(this.playerPitch, this.playerYaw, this.playerRoll, 'YXZ');
    this.playerForward.set(0, 0, -1).applyEuler(_euler).normalize();
    this.playerVel.copy(this.playerForward).multiplyScalar(this.playerSpeed);
  }

  private clearEnemies() {
    for (const e of this.enemies) {
      this.scene.remove(e.rig.root);
      this.scene.remove(e.leftVortex.mesh);
      this.scene.remove(e.rightVortex.mesh);
      e.rig.dispose();
      e.leftVortex.geometry.dispose();
      e.leftVortex.material.dispose();
      e.rightVortex.geometry.dispose();
      e.rightVortex.material.dispose();
    }
    this.enemies = [];
  }

  private spawnWave(waveNum: number) {
    this.clearEnemies();
    const def = WAVES[Math.min(waveNum - 1, WAVES.length - 1)];
    this.wave = waveNum;
    this.totalEnemiesInWave = def.enemies.length;

    def.enemies.forEach((spec, idx) => {
      const rig = createFighterJet(spec.archetype);
      const lv = createVortexRibbon(26, 0xffe8e0);
      const rv = createVortexRibbon(26, 0xffe8e0);
      this.scene.add(rig.root);
      this.scene.add(lv.mesh);
      this.scene.add(rv.mesh);

      // Randomize enemy positions across the 12km coastal theater on every sortie & wave!
      // Keep Wave 1's first bandit in the forward coastal sector for immediate contact, while varying side/alt/range.
      const angle =
        waveNum === 1 && idx === 0
          ? -0.78 + Math.random() * 1.56
          : (idx / Math.max(1, def.enemies.length)) * Math.PI * 2 + (Math.random() - 0.5) * 1.35;
      const dist =
        waveNum === 1 && idx === 0
          ? 640 + Math.random() * 520
          : 720 + Math.random() * 1350;
      const spawnX = Math.sin(angle) * dist;
      const spawnZ = -Math.cos(angle) * dist - 140;
      const groundHere = Math.max(0, sampleTerrainHeightMeters(this.heightfield, spawnX, spawnZ));
      const alt = Math.max(155 + Math.random() * 240, groundHere + 115 + Math.random() * 120);
      const pos = new THREE.Vector3(spawnX, alt, spawnZ);
      const initYaw = Math.random() * Math.PI * 2;
      const fwdX = -Math.sin(initYaw);
      const fwdZ = -Math.cos(initYaw);

      const actor: EnemyActor = {
        id: this.nextEnemyId++,
        callsign: spec.callsign,
        archetype: spec.archetype,
        rig,
        leftVortex: lv,
        rightVortex: rv,
        pos,
        vel: new THREE.Vector3(fwdX * spec.speed, 0, fwdZ * spec.speed),
        forward: new THREE.Vector3(fwdX, 0, fwdZ),
        yaw: initYaw,
        pitch: (Math.random() - 0.5) * 0.08,
        roll: 0,
        prevYaw: initYaw,
        prevPitch: 0,
        speed: spec.speed,
        baseSpeed: spec.speed,
        throttle: 0.85,
        gForce: 1.0,
        hp: spec.hp,
        maxHp: spec.hp,
        alive: true,
        koTimer: 0,
        hitFlash: 0,
        fireCooldown: 5.5 + idx * 2.0 + Math.random() * 2.5,
        flareCooldown: 4.5 + Math.random() * 2.5,
        flareSalvoLeft: 0,
        flareSalvoTimer: 0,
        nextPylon: Math.random() < 0.5 ? -1 : 1,
        telegraphTimer: 0,
        orbitPhase: Math.random() * Math.PI * 2,
        orbitRadius: 520 + Math.random() * 680,
        orbitAlt: alt,
        evadeTimer: 0,
        breakDir: Math.random() < 0.5 ? 1 : -1,
        aiState: 'orbit',
        smoothScreenX: 0.5,
        smoothScreenY: 0.5,
        smoothLeadX: 0.5,
        smoothLeadY: 0.5,
        hasSmoothScreen: false,
      };
      rig.root.position.copy(pos);
      lv.reset(pos);
      rv.reset(pos);
      this.enemies.push(actor);
    });

    this.lockedTargetId = this.enemies[0]?.id ?? null;
    this.lockProgress = 0;
  }

  public startSortie() {
    this.audio.unlock();
    this.keys.clear();
    this.mouseDownLeft = false;
    this.score = 0;
    this.kills = 0;
    this.runTimeSec = 0;
    this.showcasePreset = 'combat';
    this.cameraMode = 'chase';
    this.clearProjectiles();
    this.resetPlayerToSortieStart();
    this.spawnWave(1);
    this.seedPlayerVortices();
    this.phase = 'playing';
    document.body.dataset.state = 'playing';
    this.callbacks.onPhaseChange('playing');
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    this.emitHud();
  }

  public togglePause() {
    if (this.phase === 'playing') {
      this.phase = 'paused';
      document.body.dataset.state = 'paused';
      this.keys.clear();
      this.mouseDownLeft = false;
      this.callbacks.onPhaseChange('paused');
      this.emitHud();
    } else if (this.phase === 'paused') {
      this.phase = 'playing';
      document.body.dataset.state = 'playing';
      this.callbacks.onPhaseChange('playing');
      this.emitHud();
    }
  }

  public returnToTitle() {
    this.keys.clear();
    this.mouseDownLeft = false;
    this.phase = 'title';
    document.body.dataset.state = 'title';
    this.resetPlayerToSortieStart();
    this.spawnWave(1);
    this.callbacks.onPhaseChange('title');
    this.emitHud();
  }

  public toggleMute(): boolean {
    this.audio.unlock();
    const next = !this.audio.isMuted();
    this.audio.setMuted(next);
    this.emitHud();
    return next;
  }

  public cycleCameraMode(): CameraMode {
    const order: CameraMode[] = ['chase', 'cockpit', 'orbit'];
    const idx = order.indexOf(this.cameraMode);
    this.cameraMode = order[(idx + 1) % order.length];
    this.emitHud();
    return this.cameraMode;
  }

  public toggleMouseSteer(): boolean {
    this.mouseSteer = !this.mouseSteer;
    this.emitHud();
    return this.mouseSteer;
  }

  public setThrottle(value: number) {
    this.throttle = Math.max(0.35, Math.min(1.4, value));
    this.afterburner = this.throttle > 1.02;
    this.emitHud();
  }

  public cycleLockTarget(direction: 1 | -1 = 1) {
    const next = cycleTarget(
      this.playerPos,
      this.enemies.map((e) => ({
        id: e.id,
        position: e.pos,
        velocity: e.vel,
        alive: e.alive,
        archetype: e.archetype,
      })),
      this.lockedTargetId,
      direction,
    );
    if (next !== null && next !== this.lockedTargetId) {
      this.lockedTargetId = next;
      this.lockProgress = 0.25;
      this.audio.playTargetSwitch();
      this.emitHud();
    }
  }

  public lockTargetById(id: number) {
    const found = this.enemies.find((e) => e.id === id && e.alive);
    if (!found) return;
    if (this.lockedTargetId !== id) {
      this.lockedTargetId = id;
      this.lockProgress = 0.35;
      this.audio.playTargetSwitch();
      this.emitHud();
    }
  }

  /**
   * Jump the jet into a scenic showcase vector highlighting each requested feature
   * (Bridge crepuscular rays, WFC city interior-mapped windows, Mach 1 vapor cone, eroded peaks).
   */
  public applyShowcasePreset(preset: ShowcasePreset) {
    if (this.crashed) return;
    this.showcasePreset = preset;
    this.audio.unlock();

    if (preset === 'bridge') {
      this.playerPos.set(-35, 118, 125);
      this.playerYaw = -0.04;
      this.playerPitch = -0.08;
      this.playerRoll = -0.14;
      this.throttle = 0.96;
      this.playerSpeed = 192;
      this.cameraMode = 'chase';
    } else if (preset === 'city') {
      this.playerPos.set(275, 162, -110);
      this.playerYaw = -0.82;
      this.playerPitch = -0.08;
      this.playerRoll = 0.16;
      this.throttle = 0.82;
      this.playerSpeed = 160;
      this.cameraMode = 'chase';
    } else if (preset === 'mach') {
      // Snap speed right into the Mach 1.0 Prandtl-Glauert vapor cone band with full shock diamonds!
      this.playerPos.set(-40, 185, 180);
      this.playerYaw = -0.12;
      this.playerPitch = 0.04;
      this.playerRoll = 0.2;
      this.throttle = 1.4;
      this.afterburner = true;
      this.playerSpeed = 248; // Mach 0.992!
      this.cameraMode = 'orbit';
      this.audio.playSonicBoom();
    } else if (preset === 'peaks') {
      // Soar high above the coastal bay framing the full sculpted hydraulic-eroded alpine range!
      this.playerPos.set(-220, 415, 220);
      this.playerYaw = 0.56;
      this.playerPitch = -0.09;
      this.playerRoll = -0.14;
      this.throttle = 0.95;
      this.playerSpeed = 188;
      this.cameraMode = 'chase';
    } else {
      this.cameraMode = 'chase';
    }
    const safeGround = Math.max(0, sampleTerrainHeightMeters(this.heightfield, this.playerPos.x, this.playerPos.z));
    if (this.playerPos.y < safeGround + 115) {
      this.playerPos.y = safeGround + 115;
    }
    this.updatePlayerBasis();
    this.camPosCurrent.copy(this.playerPos).addScaledVector(this.playerForward, -30).add(new THREE.Vector3(0, 8, 0));
    this.camLookCurrent.copy(this.playerPos).addScaledVector(this.playerForward, 120);
    this.seedPlayerVortices();
    this.emitHud();
  }

  public fireMissile() {
    if (this.phase !== 'playing' || this.missiles <= 0) return;
    this.missiles--;
    const slot = this.findFreeProjectile();
    if (!slot) return;

    // Alternating left / right underwing rail drop deployment!
    this.playerRig.root.updateMatrixWorld(true);
    const pylon = this.nextMissilePylon < 0 ? this.playerRig.leftPylonAnchor : this.playerRig.rightPylonAnchor;
    this.nextMissilePylon = this.nextMissilePylon < 0 ? 1 : -1;
    pylon.getWorldPosition(_v1);

    // Stage 1: Cold rail separation (drops slightly below wing before motor ignites at 0.14s)
    _v2.set(0, 1, 0).applyEuler(_euler.set(this.playerPitch, this.playerYaw, this.playerRoll, 'YXZ')).normalize();
    slot.active = true;
    slot.kind = 'missile';
    slot.isPlayer = true;
    slot.ignited = false;
    slot.pos.copy(_v1);
    slot.prevPos.copy(_v1);
    slot.vel
      .copy(this.playerForward)
      .multiplyScalar(this.playerSpeed + 34)
      .addScaledVector(_v2, -16);
    slot.life = 0;
    slot.maxLife = 7.8;
    slot.damage = 78;
    slot.targetId = this.lockProgress > 0.3 ? this.lockedTargetId : null;

    // Subtle cold rail release puff + metallic clunk -> motor ignition sound
    this.spawnSmokePuff(_v1, 0xe8edf2, 1.8, 0.85, 0.36, 4.2);
    this.audio.playMissileLaunch();
    this.triggerRadio('fox_two', 'VIPER-1: FOX TWO — MISSILE AWAY');
    this.trauma = Math.min(1, this.trauma + 0.14);
    this.emitHud();
  }

  public deployFlares() {
    if (this.phase !== 'playing' || this.flares <= 0 || this.flareCooldown > 0) return;
    this.flares--;
    this.flareCooldown = 1.65;
    // Queue authentic 12-pair (24 total!) simultaneous angel-wing countermeasure salvo!
    this.flareSalvoLeft = 12;
    this.flareSalvoTimer = 0;
    this.flarePairIdx = 0;
    this.triggerRadio('flares', 'VIPER-1: FLARES OUT — BREAK!');
    this.emitHud();
  }

  private triggerRadio(
    kind: 'fox_two' | 'tango_down' | 'flares' | 'warning' | 'chatter',
    callout: string,
    playSound = true,
  ) {
    this.radioCallout = callout;
    this.radioTimer = kind === 'tango_down' ? 3.8 : 3.0;
    if (playSound) {
      this.audio.playRadioCall(kind);
    }
  }

  private triggerPlayerCrash(reason: string, isWater: boolean) {
    if (this.crashed || this.phase !== 'playing') return;
    this.crashed = true;
    this.crashReason = reason;
    this.hull = 0;
    this.hullGhost = 0;
    this.damageFlash = 1.0;
    this.trauma = 1.0;
    this.flareSalvoLeft = 0;
    this.playerRig.root.visible = false;
    this.defeatDelayTimer = 0;

    if (isWater) {
      this.spawnOceanSplash(this.playerPos, 2.2);
      this.spawnExplosion(_v2.set(this.playerPos.x, 5, this.playerPos.z), 22, 1.35, false);
    } else {
      this.spawnExplosion(this.playerPos, 46, 2.1, true);
    }
    this.audio.playExplosion(1.6);
    this.triggerRadio('warning', `MAYDAY — ${reason}`);
    this.emitHud();
  }

  private popSingleFlare(
    rig: FighterJetRig,
    vel: THREE.Vector3,
    pitch: number,
    yaw: number,
    roll: number,
    side: 1 | -1,
    isPlayer: boolean,
    playSound = false,
    pairIdx = 0,
  ) {
    const slot = this.findFreeProjectile();
    if (!slot) return;
    rig.root.updateMatrixWorld(true);
    const anchor = side < 0 ? rig.leftFlareAnchor : rig.rightFlareAnchor;
    anchor.getWorldPosition(_v1);

    _euler.set(pitch, yaw, roll, 'YXZ');
    _v2.set(1, 0, 0).applyEuler(_euler).normalize(); // right
    _v3.set(0, 1, 0).applyEuler(_euler).normalize(); // up
    _v4.set(0, 0, -1).applyEuler(_euler).normalize(); // forward

    slot.active = true;
    slot.kind = 'flare';
    slot.isPlayer = isPlayer;
    slot.ignited = true;
    slot.flareCoreColor = Math.random() < 0.5 ? 0xfff9e6 : 0xffe49c;
    slot.pos.copy(_v1);
    slot.prevPos.copy(_v1);

    // Wide sweeping diagonal angel-wing ejection vector fanning outward & down behind aircraft
    const spread = 42 + pairIdx * 1.9 + Math.random() * 14;
    const drop = 12 + Math.random() * 10;
    slot.vel
      .copy(vel)
      .multiplyScalar(0.74)
      .addScaledVector(_v2, side * spread)
      .addScaledVector(_v3, -drop)
      .addScaledVector(_v4, -12 - Math.random() * 12);
    slot.life = 0;
    slot.maxLife = 4.0 + Math.random() * 0.65;
    slot.targetId = null;
    slot.damage = 0;

    // Intense pyrotechnic ejection flash & flying magnesium sparks (brightly visible for both player and AI!)
    this.spawnFireParticle(_v1, slot.vel, 0xffffff, 4.6, 0.14, 7.0, 1.0, 0, 0xffc04c);
    this.spawnFireParticle(_v1, slot.vel, 0xffae34, 7.2, 0.18, 8.5, 0.72, 0, 0xff6218);
    for (let s = 0; s < 5; s++) {
      _leadV.set(
        slot.vel.x + (Math.random() - 0.5) * 58,
        slot.vel.y + (Math.random() - 0.5) * 38,
        slot.vel.z + (Math.random() - 0.5) * 58,
      );
      this.spawnFireParticle(_v1, _leadV, 0xffe6a0, 1.9, 0.34, 0.6, 0.98, 22, 0xff6b1a);
    }
    this.spawnSmokePuff(_v1, 0xf7f9fc, 3.0, 2.0, 0.64, 7.8);

    if (isPlayer) {
      this.weaponLight.color.setHex(0xffcf78);
      this.weaponLight.position.copy(_v1);
      this.weaponLightIntensity = Math.max(this.weaponLightIntensity, 38);
      if (playSound) {
        this.audio.playFlarePop(pairIdx);
      }
    } else if (playSound && _v1.distanceTo(this.playerPos) < 1500) {
      this.audio.playFlarePop(pairIdx);
    }
  }

  private fireCannon() {
    if (this.cannonCooldown > 0 || this.cannonHeat >= 0.98) return;
    this.cannonCooldown = 0.055; // crisp M61 Vulcan rotary burst cadence
    this.cannonHeat = Math.min(1, this.cannonHeat + 0.025);

    const slot = this.findFreeProjectile();
    if (!slot) return;
    this.playerRig.root.updateMatrixWorld(true);
    this.playerRig.muzzleAnchor.getWorldPosition(_v1);

    _v2.copy(this.playerForward);
    // Subtle magnetic lead assist when locked target is inside tight boresight cone
    const locked = this.enemies.find((e) => e.id === this.lockedTargetId && e.alive);
    if (locked) {
      const lead = computeLeadPoint(this.playerPos, locked.pos, locked.vel, FLIGHT_CONSTANTS.cannonSpeed);
      _leadV.set(lead.x, lead.y, lead.z).sub(_v1).normalize();
      if (_leadV.dot(this.playerForward) > Math.cos((11 * Math.PI) / 180)) {
        _v2.lerp(_leadV, 0.82).normalize();
      }
    }
    // Slight realistic Vulcan angular dispersion
    _v2.x += (Math.random() - 0.5) * 0.012;
    _v2.y += (Math.random() - 0.5) * 0.012;
    _v2.z += (Math.random() - 0.5) * 0.012;
    _v2.normalize();

    slot.active = true;
    slot.kind = 'cannon';
    slot.isPlayer = true;
    slot.ignited = true;
    slot.pos.copy(_v1);
    slot.prevPos.copy(_v1);
    slot.vel.copy(_v2).multiplyScalar(FLIGHT_CONSTANTS.cannonSpeed);
    slot.life = 0;
    slot.maxLife = 2.6;
    slot.targetId = null;
    slot.damage = 14;

    // Bright muzzle flash glow + gunsmoke + nose dynamic light flash + crisp recoil tick
    this.spawnFireParticle(_v1, this.playerVel, 0xfff3c4, 3.8, 0.07, 10, 0.98, 0, 0xff8a24);
    this.spawnSmokePuff(_v1, 0xd4dbe3, 1.35, 0.35, 0.28, 2.5);
    this.weaponLight.color.setHex(0xffd891);
    this.weaponLight.position.copy(_v1);
    this.weaponLightIntensity = Math.max(this.weaponLightIntensity, 22);
    this.trauma = Math.min(1, this.trauma + 0.025);
    this.audio.playCannonBurst();
  }

  private findFreeProjectile(): Projectile | null {
    for (const p of this.projectiles) {
      if (!p.active) return p;
    }
    return null;
  }

  private clearProjectiles() {
    for (const p of this.projectiles) p.active = false;
  }

  private spawnFireParticle(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    colorHex: number,
    size: number,
    maxLife: number,
    grow = 14,
    alpha = 0.95,
    gravity = 0,
    fadeColorHex?: number,
  ) {
    const pt = this.fireParticles[this.fireWriteIdx];
    this.fireWriteIdx = (this.fireWriteIdx + 1) % MAX_FIRE;
    pt.active = true;
    pt.pos.copy(pos);
    pt.vel.copy(vel);
    pt.life = 0;
    pt.maxLife = maxLife;
    pt.size = size;
    pt.grow = grow;
    pt.alpha = alpha;
    pt.rot = Math.random() * Math.PI * 2;
    pt.rotSpeed = (Math.random() - 0.5) * 3.0;
    pt.gravity = gravity;
    pt.drag = 0.85;
    pt.color.setHex(colorHex);
    pt.fadeColor = fadeColorHex !== undefined ? new THREE.Color(fadeColorHex) : undefined;
  }

  private spawnSmokePuff(
    pos: THREE.Vector3,
    colorHex = 0xe8edf2,
    size = 1.8,
    maxLife = 0.9,
    alpha = 0.45,
    grow = 5.6,
    velX = (Math.random() - 0.5) * 5,
    velY = 2.5 + Math.random() * 4.5,
    velZ = (Math.random() - 0.5) * 5,
    gravity = 0,
  ) {
    const pt = this.smokeParticles[this.smokeWriteIdx];
    this.smokeWriteIdx = (this.smokeWriteIdx + 1) % MAX_SMOKE;
    pt.active = true;
    pt.pos.copy(pos);
    pt.vel.set(velX, velY, velZ);
    pt.life = 0;
    pt.maxLife = maxLife;
    pt.size = size;
    pt.grow = grow;
    pt.alpha = alpha;
    pt.rot = Math.random() * Math.PI * 2;
    pt.rotSpeed = (Math.random() - 0.5) * 1.4;
    pt.gravity = gravity;
    pt.drag = 0.55;
    pt.color.setHex(colorHex);
    pt.fadeColor = undefined;
  }

  private spawnShockwave(pos: THREE.Vector3, endRadius: number, colorHex: number, maxLife = 0.42, isWaterRing = false) {
    const sw = this.shockwaves[this.shockWriteIdx];
    this.shockWriteIdx = (this.shockWriteIdx + 1) % MAX_SHOCKWAVES;
    sw.active = true;
    sw.life = 0;
    sw.maxLife = maxLife;
    sw.startRadius = isWaterRing ? 4 : 2.5;
    sw.endRadius = endRadius;
    sw.isWaterRing = isWaterRing;
    sw.mesh.geometry = isWaterRing ? this.shockRingGeo : this.shockSphereGeo;
    sw.mesh.position.copy(pos);
    if (isWaterRing) sw.mesh.position.y = 1.2;
    sw.mesh.scale.setScalar(sw.startRadius);
    sw.mat.uniforms.uColor.value.setHex(colorHex);
    sw.mat.uniforms.uOpacity.value = isWaterRing ? 0.72 : 0.85;
    sw.mat.uniforms.uWaterRing.value = isWaterRing ? 1.0 : 0.0;
    sw.mesh.visible = true;
  }

  private spawnExplosion(pos: THREE.Vector3, count = 24, scale = 1.0, shockwave = true) {
    // 1. Central blinding flash + fireball core
    this.spawnFireParticle(pos, _v4.set(0, 0, 0), 0xfff8dc, 14 * scale, 0.22, 48 * scale, 1.0, 0, 0xffaa33);

    // 2. Layered orange/amber fireball & hot spark shrapnel
    const fireCount = Math.max(4, Math.floor(count * 0.58));
    for (let i = 0; i < fireCount; i++) {
      const speed = (18 + Math.random() * 92) * scale;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      _v4.set(
        Math.sin(phi) * Math.cos(theta) * speed,
        Math.cos(phi) * speed * 0.9,
        Math.sin(phi) * Math.sin(theta) * speed,
      );
      const isSpark = i % 3 === 0;
      this.spawnFireParticle(
        pos,
        _v4,
        isSpark ? 0xffe082 : Math.random() < 0.5 ? 0xff7b29 : 0xffb347,
        (isSpark ? 2.4 : 6.5 + Math.random() * 6.5) * scale,
        isSpark ? 0.35 + Math.random() * 0.35 : 0.38 + Math.random() * 0.48,
        isSpark ? 3.5 : 18 * scale,
        isSpark ? 1.0 : 0.88,
        isSpark ? -24 : 8,
        0xaa2808,
      );
    }

    // 3. Thick billowing dark charcoal soot & ash plumes
    const smokeCount = Math.max(4, Math.floor(count * 0.65));
    for (let i = 0; i < smokeCount; i++) {
      const speed = (10 + Math.random() * 44) * scale;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      this.spawnSmokePuff(
        pos,
        Math.random() < 0.45 ? 0x26292e : Math.random() < 0.78 ? 0x454950 : 0x6b6f75,
        (5.2 + Math.random() * 6.8) * scale,
        1.15 + Math.random() * 1.45,
        0.58 + Math.random() * 0.24,
        11.5 * scale,
        Math.sin(phi) * Math.cos(theta) * speed,
        Math.abs(Math.cos(phi)) * speed * 0.75 + 6,
        Math.sin(phi) * Math.sin(theta) * speed,
      );
    }

    // 4. Expanding volumetric shockwave shell
    if (shockwave) {
      this.spawnShockwave(pos, 46 * scale, 0xffd7a3, 0.42, false);
    }
  }

  private spawnOceanSplash(pos: THREE.Vector3, scale = 1.2) {
    const base = _v4.set(pos.x, 1.5, pos.z);
    // Towering upward white water geyser column
    for (let i = 0; i < 28; i++) {
      const angle = Math.random() * Math.PI * 2;
      const spread = (6 + Math.random() * 24) * scale;
      const upSpeed = (48 + Math.random() * 98) * scale;
      this.spawnSmokePuff(
        base,
        Math.random() < 0.7 ? 0xf2f8fc : 0xcde4f2,
        (5.0 + Math.random() * 5.8) * scale,
        1.1 + Math.random() * 1.15,
        0.78,
        14 * scale,
        Math.cos(angle) * spread,
        upSpeed,
        Math.sin(angle) * spread,
        -68, // realistic heavy gravity arc for ocean spray!
      );
    }
    // Wide low surface mist collar
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      this.spawnSmokePuff(
        base,
        0xeaf5fc,
        6.5 * scale,
        1.45,
        0.65,
        15 * scale,
        Math.cos(angle) * 32 * scale,
        8 + Math.random() * 12,
        Math.sin(angle) * 32 * scale,
        -8,
      );
    }
    // Expanding bright white ocean foam splash ring
    this.spawnShockwave(base, 64 * scale, 0xe8f6ff, 0.78, true);
  }

  private bindEvents() {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    document.addEventListener('visibilitychange', this.onVisibility);

    const dom = this.renderer.domElement;
    dom.addEventListener('pointermove', this.onPointerMove);
    dom.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointerup', this.onPointerUp);
    dom.addEventListener('contextmenu', this.onContextMenu);
  }

  private onKeyDown = (e: KeyboardEvent) => {
    const code = e.code;
    if (
      code === 'Space' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight' ||
      code === 'Tab'
    ) {
      e.preventDefault();
    }

    if (this.phase === 'title' && (code === 'Enter' || code === 'Space')) {
      this.startSortie();
      return;
    }
    if (code === 'KeyP' || code === 'Escape') {
      if (this.phase === 'playing' || this.phase === 'paused') {
        this.togglePause();
        return;
      }
    }
    if (code === 'KeyM') {
      this.toggleMute();
      return;
    }
    if (code === 'KeyV') {
      this.cycleCameraMode();
      return;
    }
    if (code === 'KeyX') {
      this.toggleMouseSteer();
      return;
    }
    if (code === 'KeyR' && (this.phase === 'playing' || this.phase === 'paused' || this.phase === 'victory' || this.phase === 'defeat')) {
      this.startSortie();
      return;
    }

    if (this.phase === 'playing') {
      if (code === 'Tab' || code === 'KeyT' || code === 'KeyE') {
        this.cycleLockTarget(e.shiftKey ? -1 : 1);
      } else if (code === 'KeyQ') {
        this.cycleLockTarget(-1);
      } else if (code.startsWith('Digit')) {
        const idx = parseInt(code.replace('Digit', ''), 10) - 1;
        const alive = this.enemies.filter((en) => en.alive);
        if (idx >= 0 && idx < alive.length) {
          this.lockTargetById(alive[idx].id);
        }
      } else if (code === 'KeyF' && !this.keys.has(code)) {
        this.fireMissile();
      } else if (code === 'KeyG' && !this.keys.has(code)) {
        this.deployFlares();
      }
    }

    this.keys.add(code);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private onBlur = () => {
    this.keys.clear();
    this.mouseDownLeft = false;
  };

  private onVisibility = () => {
    if (document.hidden) {
      this.keys.clear();
      this.mouseDownLeft = false;
    }
  };

  private onPointerMove = (e: PointerEvent) => {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.mouseNormX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.mouseNormY = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    this.pointerActive = true;
  };

  private onPointerDown = (e: PointerEvent) => {
    this.audio.unlock();
    if (this.phase !== 'playing') return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ny = (e.clientY - rect.top) / Math.max(1, rect.height);

    // Clicking directly on an enemy marker switches lock smoothly!
    const picked = pickTargetNearScreenPoint(
      this.lastTargets.map((t) => ({
        id: t.id,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        alive: true,
        archetype: t.archetype,
        screenX: t.screenX,
        screenY: t.screenY,
        inFront: t.inFront,
      })),
      nx,
      ny,
      0.07,
    );
    if (picked !== null && picked !== this.lockedTargetId && e.button === 0) {
      this.lockTargetById(picked);
      return;
    }

    if (e.button === 2) {
      this.fireMissile();
    } else if (e.button === 0) {
      this.mouseDownLeft = true;
      this.fireCannon();
    }
  };

  private onPointerUp = () => {
    this.mouseDownLeft = false;
  };

  private onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
  };

  private handleResize() {
    if (this.disposed) return;
    this.viewportW = Math.max(1, this.container.clientWidth || window.innerWidth);
    this.viewportH = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = this.viewportW / this.viewportH;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(this.viewportW, this.viewportH);
    this.postPipeline?.resize(this.viewportW, this.viewportH);
    this.smokeMat.uniforms.uScale.value = this.viewportH * 0.85;
    this.fireMat.uniforms.uScale.value = this.viewportH * 0.85;
    const pr = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2);
    this.blurTex.dispose();
    this.blurTex = new THREE.FramebufferTexture(
      Math.max(1, Math.floor(this.viewportW * pr)),
      Math.max(1, Math.floor(this.viewportH * pr)),
    );
    this.blurTex.colorSpace = THREE.NoColorSpace;
    this.blurTex.minFilter = THREE.LinearFilter;
    this.blurTex.magFilter = THREE.LinearFilter;
    this.blurTex.generateMipmaps = false;
    this.postMat.uniforms.tDiffuse.value = this.blurTex;
  }

  private renderFrame() {
    if (this.postPipeline) {
      // Hardware GPU HDR chain: RenderPass → HorizonAoPass → UnrealBloomPass → SMAAPass → OutputPass
      this.postPipeline.render();
    } else {
      // Software WebGL fallback: direct ACESFilmicToneMapping + SRGBColorSpace render
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.scene, this.camera);
    }
    if (this.blurIntensity > 0.01 && this.phase === 'playing') {
      this.postMat.uniforms.uStrength.value = this.blurIntensity;
      this.postMat.uniforms.uBurner.value = this.afterburner ? 1.0 : Math.max(0, (speedToMach(this.playerSpeed) - 0.85) * 3.0);
      this.renderer.copyFramebufferToTexture(this.blurTex);
      this.renderer.render(this.postScene, this.postCamera);
    }
  }

  private startLoop() {
    const tick = (now: number) => {
      if (this.disposed) return;
      const rawDt = (now - this.lastTs) / 1000;
      this.lastTs = now;
      const dt = Math.min(Math.max(rawDt, 0.001), 0.05);

      this.update(dt);
      this.renderFrame();

      if (this.isSoftwareGl) {
        this.afterDraw(() => tick(performance.now()));
      } else {
        this.frameId = requestAnimationFrame(tick);
      }
    };

    if (this.isSoftwareGl) {
      this.frameId = window.setTimeout(() => tick(performance.now()), 16);
    } else {
      this.frameId = requestAnimationFrame(tick);
    }
  }

  private afterDraw(cb: () => void) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private update(dt: number) {
    this.elapsedTime += dt;

    // Decay visual juice in real dt even during hitstop
    this.trauma = Math.max(0, this.trauma - dt * 1.9);
    this.damageFlash = Math.max(0, this.damageFlash - dt * 2.4);
    this.hitMarkerTimer = Math.max(0, this.hitMarkerTimer - dt);
    this.killBannerTimer = Math.max(0, this.killBannerTimer - dt);
    if (this.killBannerTimer <= 0) this.killBannerText = '';
    this.radioTimer = Math.max(0, this.radioTimer - dt);
    if (this.radioTimer <= 0) this.radioCallout = '';
    this.incomingWarnCooldown = Math.max(0, this.incomingWarnCooldown - dt);

    if (this.phase === 'paused') {
      this.audio.updateContinuous(false, 0, 0, 0);
      return;
    }

    if (this.hitstopTimer > 0) {
      this.hitstopTimer -= dt;
      this.updateCamera(dt);
      return;
    }

    if (this.phase === 'title') {
      // Gentle heroic cruise straight toward the bridge god rays & bay skyline
      const t = this.elapsedTime * 0.18;
      this.playerPos.set(-28 + Math.sin(t) * 65, 148 + Math.sin(t * 1.4) * 8, 195 + Math.cos(t * 0.7) * 28);
      this.playerYaw = -0.14 + Math.cos(t) * 0.12;
      this.playerPitch = -0.04;
      this.playerRoll = Math.sin(t) * 0.16;
      this.playerSpeed = 205;
      this.throttle = 1.24;
      this.afterburner = true;
      this.updatePlayerBasis();
      this.updateEnemies(dt * 0.55, false);
      this.updateParticles(dt);
      this.syncTransforms();
      this.updateCamera(dt);
      this.seedPlayerVortices();
      this.updateWorldSystems();
      this.audio.updateContinuous(false, 0, 0, 0);
      return;
    }

    if (this.phase === 'victory' || this.phase === 'defeat') {
      this.updateParticles(dt);
      this.updateCamera(dt);
      this.updateWorldSystems();
      this.audio.updateContinuous(false, 0, 0, 0);
      return;
    }

    // Active combat simulation
    this.runTimeSec += dt;
    if (!this.crashed) {
      this.updatePlayerFlight(dt);
      this.updateWeapons(dt);
    }
    this.updateEnemies(dt, true);
    this.updateProjectiles(dt);
    this.updateTargeting(dt);
    this.updateVortices(dt);
    this.updateParticles(dt);
    this.syncTransforms();
    this.updateCamera(dt);
    this.updateWorldSystems();

    // Friendly wingman radio chatter during active dogfight
    if (!this.crashed) {
      this.chatterCooldown -= dt;
      if (this.chatterCooldown <= 0 && this.radioTimer <= 0) {
        const lines = [
          'HAWK-2: EYES ON BANDITS, STAY SHARP',
          'OVERLORD: CLEAR TO ENGAGE ALL HOSTILES',
          'HAWK-2: WATCHING YOUR SIX, VIPER-1',
          'VIPER-1: TALLY HOSTILES, GOING HOT',
        ];
        const line = lines[Math.floor(Math.random() * lines.length)];
        this.triggerRadio('chatter', line);
        this.chatterCooldown = 14 + Math.random() * 8;
      }
    }

    // Delayed ghost hull bar smooth drain
    this.hullGhost += (this.hull - this.hullGhost) * Math.min(1, dt * 2.6);

    const mach = speedToMach(this.playerSpeed);
    const vapor = computeVaporConeIntensity(mach);
    if (!this.crashed && vapor > 0.72 && this.prevVapor <= 0.72) {
      this.audio.playSonicBoom();
      this.trauma = Math.min(1, this.trauma + 0.16);
    }
    this.prevVapor = vapor;

    // Smooth radial velocity motion blur ramping on afterburner & Mach break
    const speedBlur = Math.max(0, (mach - 0.82) * 1.15);
    const burnerBlur = !this.crashed && this.afterburner ? Math.min(1, (this.throttle - 0.96) * 1.55) * 0.72 : 0;
    const shockBlur = Math.min(0.4, this.trauma * 0.45);
    const targetBlur = Math.min(1.0, Math.max(speedBlur * 0.75, burnerBlur) + shockBlur);
    this.blurIntensity += (targetBlur - this.blurIntensity) * Math.min(1, dt * 6.5);

    const incomingThreat = !this.crashed && this.projectiles.some(
      (p) => p.active && p.kind === 'enemy_missile' && p.pos.distanceTo(this.playerPos) < 980,
    );
    if (incomingThreat && this.incomingWarnCooldown <= 0) {
      this.triggerRadio('warning', 'OVERLORD: MISSILE INBOUND — POP FLARES!');
      this.incomingWarnCooldown = 6.2;
    }
    this.audio.updateContinuous(
      !this.crashed,
      this.throttle,
      mach,
      this.lockProgress,
      this.gForce,
      incomingThreat,
    );

    // Check defeat beat (let crash explosion/water splash play dramatically before debrief modal!)
    if (this.hull <= 0) {
      this.defeatDelayTimer += dt;
      if (this.defeatDelayTimer >= (this.crashed ? 1.55 : 0.48)) {
        this.finishRun('defeat');
      }
    }

    // High-frequency ~30 Hz HUD publish for silky-smooth brackets & lead pipper
    this.hudEmitAccum += dt;
    if (this.hudEmitAccum >= 0.032) {
      this.hudEmitAccum = 0;
      this.emitHud();
    }
  }

  private finishRun(outcome: 'victory' | 'defeat') {
    this.phase = outcome;
    document.body.dataset.state = 'gameover';
    if (this.score > this.bestScore) {
      this.bestScore = this.score;
      try {
        window.localStorage.setItem(BEST_SCORE_KEY, String(this.bestScore));
      } catch {
        // ignore storage errors
      }
    }
    if (outcome === 'victory') {
      this.audio.playVictoryFanfare();
    } else {
      this.audio.playExplosion(1.3);
    }
    const summary: EndRunSummary = {
      score: Math.round(this.score),
      bestScore: Math.round(this.bestScore),
      wave: this.wave,
      maxWaves: WAVES.length,
      kills: this.kills,
      runTimeSec: Math.round(this.runTimeSec),
      hullRemainingPct: Math.max(0, Math.round((this.hull / this.maxHull) * 100)),
      crashReason: this.crashReason || undefined,
    };
    this.callbacks.onPhaseChange(outcome, summary);
    this.emitHud();
  }

  private updatePlayerFlight(dt: number) {
    let pitchCmd = 0;
    let rollCmd = 0;

    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) pitchCmd -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) pitchCmd += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) rollCmd += 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) rollCmd -= 1;

    // Optional smooth cursor steering
    if (this.mouseSteer && this.pointerActive && pitchCmd === 0 && rollCmd === 0) {
      if (Math.abs(this.mouseNormX) > 0.08) rollCmd = -this.mouseNormX * 0.92;
      if (Math.abs(this.mouseNormY) > 0.08) pitchCmd = -this.mouseNormY * 0.85;
    }

    // Throttle / Afterburner
    const abHeld = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.keys.has('KeyB');
    const brakeHeld = this.keys.has('ControlLeft') || this.keys.has('ControlRight') || this.keys.has('KeyC');
    if (abHeld) {
      this.throttle = Math.min(1.4, this.throttle + dt * 1.15);
    } else if (brakeHeld) {
      this.throttle = Math.max(0.35, this.throttle - dt * 1.15);
    } else if (this.throttle > 1.0 && !abHeld) {
      // Gently bleed back down unless explicitly left above mil power via slider
      this.throttle = Math.max(0.98, this.throttle - dt * 0.16);
    }
    this.afterburner = this.throttle > 1.02;
    if (this.afterburner && !this.prevAfterburner && this.phase === 'playing') {
      this.audio.playAfterburnerIgnite();
      this.burnerIgnition = 1.0;
      this.trauma = Math.min(1, this.trauma + 0.1);
    }
    this.burnerIgnition *= Math.exp(-3.2 * dt);
    this.prevAfterburner = this.afterburner;

    const targetSpeed =
      this.throttle <= 1.0
        ? FLIGHT_CONSTANTS.minSpeed + (FLIGHT_CONSTANTS.maxMilitarySpeed - FLIGHT_CONSTANTS.minSpeed) * this.throttle
        : FLIGHT_CONSTANTS.maxMilitarySpeed +
          (FLIGHT_CONSTANTS.maxAfterburnerSpeed - FLIGHT_CONSTANTS.maxMilitarySpeed) * ((this.throttle - 1.0) / 0.4);

    // Realistic energy aerodynamics: thrust acceleration + gravity climb bleed/dive gain + high-G induced drag
    const prevSpd = this.playerSpeed;
    const climbEnergy = -Math.sin(this.playerPitch) * 62 * dt;
    const inducedDrag = Math.max(0, this.gForce - 1.5) * 9.5 * dt;
    this.playerSpeed += (targetSpeed - this.playerSpeed) * Math.min(1, dt * 1.95) + climbEnergy - inducedDrag;
    this.playerSpeed = Math.max(FLIGHT_CONSTANTS.minSpeed * 0.92, Math.min(FLIGHT_CONSTANTS.maxAfterburnerSpeed * 1.06, this.playerSpeed));
    const instAccel = Math.abs(this.playerSpeed - prevSpd) / Math.max(0.001, dt);
    this.playerAccel += (instAccel - this.playerAccel) * Math.min(1, dt * 6.5);
    this.prevPlayerSpeed = prevSpd;

    // Weighted aerodynamic roll & pitch inertia
    const targetRoll = rollCmd * 1.2;
    const prevYaw = this.playerYaw;
    const prevPitch = this.playerPitch;
    const targetRollRate = (targetRoll - this.playerRoll) * 5.4;
    this.rollVel += (targetRollRate - this.rollVel) * Math.min(1, dt * 9.5);
    this.playerRoll += this.rollVel * dt;

    const targetPitchRate = pitchCmd !== 0 ? pitchCmd * 1.38 : -this.playerPitch * 0.58;
    this.pitchVel += (targetPitchRate - this.pitchVel) * Math.min(1, dt * 8.2);
    this.playerPitch = Math.max(-0.98, Math.min(0.98, this.playerPitch + this.pitchVel * dt));

    // Coordinated bank-to-turn yaw scaled slightly by airspeed agility
    const energyTurnBonus = 0.85 + Math.min(0.35, (this.playerSpeed - 120) / 260);
    this.playerYaw += this.playerRoll * dt * 1.22 * energyTurnBonus;

    const turnRate = Math.hypot(this.playerYaw - prevYaw, this.playerPitch - prevPitch) / Math.max(0.001, dt);
    this.gForce += (1.0 + turnRate * 3.35 - this.gForce) * Math.min(1, dt * 5.2);

    this.updatePlayerBasis();
    this.playerPos.addScaledVector(this.playerVel, dt);

    // Softly keep inside expansive coastal combat theater (~7600m radius across expanded 12.2km map!)
    const radialDist = Math.hypot(this.playerPos.x, this.playerPos.z + 200);
    if (radialDist > 7600) {
      const toCenterYaw = Math.atan2(-this.playerPos.x, -(this.playerPos.z + 200));
      let diff = toCenterYaw - this.playerYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.playerYaw += diff * Math.min(1, dt * 1.5);
    }

    // Real lethal collisions: mountains, ocean water, city skyscrapers, bridge towers & bridge deck!
    if (this.phase === 'playing') {
      const rawGroundY = sampleTerrainHeightMeters(this.heightfield, this.playerPos.x, this.playerPos.z);
      const surfaceY = Math.max(0, rawGroundY);
      if (this.playerPos.y <= surfaceY + 3.2) {
        const isWater = rawGroundY <= 1.0;
        this.playerPos.y = surfaceY + 2.0;
        this.triggerPlayerCrash(isWater ? 'IMPACT · OCEAN' : 'IMPACT · MOUNTAIN', isWater);
        return;
      }

      const px = this.playerPos.x;
      const py = this.playerPos.y;
      const pz = this.playerPos.z;
      const pad = 4.2;
      for (let i = 0; i < this.bridgeAndCity.colliders.length; i++) {
        const c = this.bridgeAndCity.colliders[i];
        if (
          px >= c.minX - pad &&
          px <= c.maxX + pad &&
          py >= c.minY - pad &&
          py <= c.maxY + pad &&
          pz >= c.minZ - pad &&
          pz <= c.maxZ + pad
        ) {
          const label =
            c.kind === 'building'
              ? 'IMPACT · SKYSCRAPER'
              : c.kind === 'bridge_tower'
                ? 'IMPACT · BRIDGE TOWER'
                : 'IMPACT · BRIDGE DECK';
          this.triggerPlayerCrash(label, false);
          return;
        }
      }
    }

    if (this.playerPos.y > FLIGHT_CONSTANTS.maxAltitude) {
      this.playerPos.y = FLIGHT_CONSTANTS.maxAltitude;
      this.playerPitch = Math.min(this.playerPitch, -0.08);
    }

    this.playerHitFlash = Math.max(0, this.playerHitFlash - dt * 5.0);
  }

  private updateWeapons(dt: number) {
    this.cannonCooldown = Math.max(0, this.cannonCooldown - dt);
    this.cannonHeat = Math.max(0, this.cannonHeat - dt * 0.28);
    this.flareCooldown = Math.max(0, this.flareCooldown - dt);

    if (this.missiles < this.maxMissiles) {
      this.missileReloadTimer += dt;
      if (this.missileReloadTimer >= 7.5) {
        this.missileReloadTimer = 0;
        this.missiles++;
      }
    }

    // Decay dynamic weapon illumination light smoothly
    if (this.weaponLightIntensity > 0.1) {
      this.weaponLightIntensity = Math.max(0, this.weaponLightIntensity - dt * 115);
      this.weaponLight.intensity = this.weaponLightIntensity;
    } else {
      this.weaponLight.intensity = 0;
    }

    // Step simultaneous 12-pair (24 total) angel-wing countermeasure flare salvo
    if (this.flareSalvoLeft > 0) {
      this.flareSalvoTimer -= dt;
      if (this.flareSalvoTimer <= 0) {
        const pairNum = this.flarePairIdx++;
        this.popSingleFlare(
          this.playerRig,
          this.playerVel,
          this.playerPitch,
          this.playerYaw,
          this.playerRoll,
          -1,
          true,
          true,
          pairNum,
        );
        this.popSingleFlare(
          this.playerRig,
          this.playerVel,
          this.playerPitch,
          this.playerYaw,
          this.playerRoll,
          1,
          true,
          false,
          pairNum,
        );
        this.flareSalvoLeft--;
        // 1/10 second (100ms) cadence per simultaneous pair
        this.flareSalvoTimer = 0.1;
      }
    }

    if (this.keys.has('Space') || this.mouseDownLeft) {
      this.fireCannon();
    }
  }

  private updateEnemies(dt: number, combatActive: boolean) {
    this.activeAttackTokens = this.enemies.filter((e) => e.alive && e.telegraphTimer > 0).length;

    for (const e of this.enemies) {
      e.hitFlash = Math.max(0, e.hitFlash - dt * 5.5);

      if (!e.alive) {
        if (e.koTimer > 0) {
          e.koTimer -= dt;
          e.pos.addScaledVector(e.vel, dt);
          e.vel.y -= 42 * dt;
          e.vel.multiplyScalar(1 - dt * 0.08);
          e.roll += dt * 4.8;
          e.pitch -= dt * 0.72;
          e.yaw += dt * 0.9;

          // Stream heavy black oil smoke + roaring orange fuel flames right off the damaged fin & wing!
          e.rig.root.updateMatrixWorld(true);
          e.rig.leftFinAnchor.getWorldPosition(_v3);
          e.rig.rightTipAnchor.getWorldPosition(_v4);
          this.spawnSmokePuff(
            _v3,
            Math.random() < 0.65 ? 0x1d2024 : 0x3b3e44,
            4.2 + Math.random() * 2.2,
            1.65,
            0.72,
            9.5,
            (Math.random() - 0.5) * 4,
            4,
            (Math.random() - 0.5) * 4,
          );
          if (Math.random() < 0.85) {
            this.spawnFireParticle(
              _v3,
              _v2.set((Math.random() - 0.5) * 6, 3, (Math.random() - 0.5) * 6),
              Math.random() < 0.45 ? 0xffcb5c : 0xff5a1f,
              4.8 + Math.random() * 3.0,
              0.24 + Math.random() * 0.16,
              10,
              0.92,
              4,
              0x991c08,
            );
          }
          if (Math.random() < 0.5) {
            this.spawnSmokePuff(_v4, 0x2c3036, 2.8, 1.15, 0.54, 6.8);
          }

          // Check real terrain / ocean surface crash impact!
          const terrainY = sampleTerrainHeightMeters(this.heightfield, e.pos.x, e.pos.z);
          const hitWater = terrainY <= 1.0 && e.pos.y <= 7.5;
          const hitGround = terrainY > 1.0 && e.pos.y <= terrainY + 9.0;
          if (hitWater || hitGround || e.koTimer <= 0) {
            e.koTimer = 0;
            if (hitWater) {
              this.spawnOceanSplash(e.pos, 1.45);
              this.spawnExplosion(_v2.set(e.pos.x, 4, e.pos.z), 12, 0.85, false);
              this.audio.playExplosion(0.9);
            } else {
              this.spawnExplosion(e.pos, 34, 1.65, true);
              this.audio.playExplosion(1.3);
            }
            this.trauma = Math.min(1, this.trauma + (e.pos.distanceTo(this.playerPos) < 600 ? 0.32 : 0.12));
            e.rig.root.visible = false;
            e.leftVortex.mesh.visible = false;
            e.rightVortex.mesh.visible = false;
          }
        }
        continue;
      }

      e.orbitPhase += dt * (e.archetype === 'ace' ? 0.56 : e.archetype === 'striker' ? 0.38 : 0.48);
      e.evadeTimer = Math.max(0, e.evadeTimer - dt);
      e.flareCooldown = Math.max(0, e.flareCooldown - dt);
      e.prevYaw = e.yaw;
      e.prevPitch = e.pitch;

      // Threat detection: incoming player missile or solid player radar lock!
      const incomingMsl = combatActive
        ? this.projectiles.find(
            (p) => p.active && p.kind === 'missile' && p.targetId === e.id && p.pos.distanceTo(e.pos) < 560,
          )
        : undefined;
      const lockedThreat = combatActive && this.lockedTargetId === e.id && this.lockProgress > 0.55;

      if ((incomingMsl || lockedThreat) && e.evadeTimer <= 0) {
        e.evadeTimer = incomingMsl ? 2.4 : 1.7;
        e.breakDir = Math.random() < 0.5 ? 1 : -1;
        // All enemy archetypes dynamically pop visible paired angel-wing flares when locked or missile-threatened!
        if (e.flareCooldown <= 0 && (incomingMsl || (lockedThreat && Math.random() < 0.65))) {
          e.flareCooldown = 5.0;
          e.flareSalvoLeft = e.archetype === 'striker' ? 4 : 6;
          e.flareSalvoTimer = 0;
        }
      }

      if (e.flareSalvoLeft > 0) {
        e.flareSalvoTimer -= dt;
        if (e.flareSalvoTimer <= 0) {
          const pIdx = 6 - e.flareSalvoLeft;
          this.popSingleFlare(e.rig, e.vel, e.pitch, e.yaw, e.roll, -1, false, true, pIdx);
          this.popSingleFlare(e.rig, e.vel, e.pitch, e.yaw, e.roll, 1, false, false, pIdx);
          e.flareSalvoLeft--;
          // Match 1/10 second (100ms) cadence per simultaneous AI flare pair
          e.flareSalvoTimer = 0.1;
        }
      }

      const distToPlayer = e.pos.distanceTo(this.playerPos);
      if (e.evadeTimer > 0) {
        e.aiState = 'break_evade';
      } else if (distToPlayer < 260) {
        e.aiState = 'climb_extend';
      } else if (combatActive && (e.archetype === 'ace' || (e.archetype === 'interceptor' && distToPlayer < 950))) {
        e.aiState = 'pursue';
      } else {
        e.aiState = 'orbit';
      }

      // Tactical maneuvering target point based on live AI state
      const desired = _v1;
      if (e.aiState === 'break_evade') {
        // Hard high-G perpendicular jink + undulating climb/dive
        const perpX = -this.playerForward.z * e.breakDir;
        const perpZ = this.playerForward.x * e.breakDir;
        desired.set(
          e.pos.x + perpX * 290 + e.forward.x * 90,
          Math.max(125, e.pos.y + Math.sin(this.elapsedTime * 5.2 + e.id) * 95),
          e.pos.z + perpZ * 290 + e.forward.z * 90,
        );
        e.throttle = 1.38; // slam afterburner!
      } else if (e.aiState === 'climb_extend') {
        // Zoom-climb away to regain energy & angle
        desired.set(
          e.pos.x + (e.pos.x - this.playerPos.x) * 1.4,
          Math.min(540, Math.max(240, e.pos.y + 180)),
          e.pos.z + (e.pos.z - this.playerPos.z) * 1.4,
        );
        e.throttle = 1.3;
      } else if (e.aiState === 'pursue' && e.archetype === 'ace') {
        // Aggressive flanking lead pursuit behind/above player
        desired.set(
          this.playerPos.x - this.playerForward.x * 240 + Math.cos(e.orbitPhase * 1.9) * 190,
          Math.max(135, this.playerPos.y + 38 + Math.sin(e.orbitPhase * 2.4) * 55),
          this.playerPos.z - this.playerForward.z * 240 + Math.sin(e.orbitPhase * 1.9) * 190,
        );
        e.throttle = 1.24;
      } else if (e.archetype === 'striker') {
        // High-speed sweeping passes across the suspension bridge, bay & mountain valleys
        desired.set(
          Math.sin(e.orbitPhase) * 1180,
          e.orbitAlt + Math.sin(e.orbitPhase * 2.0) * 85,
          WORLD_LAYOUT.bridgeZ + Math.sin(e.orbitPhase * 2.0) * 680,
        );
        e.throttle = 1.02;
      } else {
        // Dynamic sweeping dogfight intercept arc
        desired.set(
          this.playerPos.x + Math.cos(e.orbitPhase) * e.orbitRadius,
          e.orbitAlt + Math.cos(e.orbitPhase * 1.6) * 68,
          this.playerPos.z + Math.sin(e.orbitPhase) * e.orbitRadius,
        );
        e.throttle = 0.94 + (e.archetype === 'ace' ? 0.22 : 0.06);
      }

      const toDest = _v2.subVectors(desired, e.pos);
      const targetYaw = Math.atan2(-toDest.x, -toDest.z);
      const horizDist = Math.max(1, Math.hypot(toDest.x, toDest.z));
      const targetPitch = Math.max(-0.62, Math.min(0.62, Math.atan2(toDest.y, horizDist)));

      let dYaw = targetYaw - e.yaw;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;

      const breakBoost = e.aiState === 'break_evade' ? 1.48 : 1.0;
      const turnAgility = (e.archetype === 'ace' ? 2.05 : e.archetype === 'interceptor' ? 1.6 : 1.22) * breakBoost;
      e.yaw += Math.max(-turnAgility * dt, Math.min(turnAgility * dt, dYaw));
      e.pitch += (targetPitch - e.pitch) * Math.min(1, dt * (e.aiState === 'break_evade' ? 2.8 : 1.75));
      const desiredRoll = Math.max(-1.25, Math.min(1.25, dYaw * 2.1));
      e.roll += (desiredRoll - e.roll) * Math.min(1, dt * 4.2);

      // Compute enemy G-load & gravity energy speed physics
      const eTurnRate = Math.hypot(e.yaw - e.prevYaw, e.pitch - e.prevPitch) / Math.max(0.001, dt);
      e.gForce += (1.0 + eTurnRate * 2.8 - e.gForce) * Math.min(1, dt * 5.0);
      const desiredSpd = e.baseSpeed * (0.78 + e.throttle * 0.34);
      e.speed += (desiredSpd - e.speed) * Math.min(1, dt * 1.4) - Math.sin(e.pitch) * 32 * dt;
      e.speed = Math.max(e.baseSpeed * 0.72, Math.min(e.baseSpeed * 1.42, e.speed));

      _euler.set(e.pitch, e.yaw, e.roll, 'YXZ');
      e.forward.set(0, 0, -1).applyEuler(_euler).normalize();
      e.vel.copy(e.forward).multiplyScalar(e.speed);
      e.pos.addScaledVector(e.vel, dt);

      // Keep enemies cleanly above water & coastal peaks
      const gY = Math.max(0, sampleTerrainHeightMeters(this.heightfield, e.pos.x, e.pos.z));
      if (e.pos.y < gY + 60) {
        e.pos.y = gY + 60;
        e.pitch = Math.max(e.pitch, 0.28);
      }

      // Token-gated missile telegraph & launch
      if (combatActive) {
        e.fireCooldown -= dt;
        if (e.telegraphTimer > 0) {
          e.telegraphTimer -= dt;
          if (e.telegraphTimer <= 0) {
            this.fireEnemyMissile(e);
          }
        } else if (e.fireCooldown <= 0 && distToPlayer < 1350 && distToPlayer > 180 && this.activeAttackTokens < 2) {
          e.telegraphTimer = 0.78;
          e.fireCooldown = e.archetype === 'ace' ? 7.2 : 10.2;
          this.activeAttackTokens++;
        }
      }
    }
  }

  private fireEnemyMissile(e: EnemyActor) {
    const slot = this.findFreeProjectile();
    if (!slot) return;
    e.rig.root.updateMatrixWorld(true);
    const pylon = e.nextPylon < 0 ? e.rig.leftPylonAnchor : e.rig.rightPylonAnchor;
    e.nextPylon = e.nextPylon < 0 ? 1 : -1;
    pylon.getWorldPosition(_v1);

    slot.active = true;
    slot.kind = 'enemy_missile';
    slot.isPlayer = false;
    slot.ignited = false;
    slot.pos.copy(_v1);
    slot.prevPos.copy(_v1);
    slot.vel.copy(e.forward).multiplyScalar(e.speed + 26);
    slot.vel.y -= 12;
    slot.life = 0;
    slot.maxLife = 6.2;
    slot.targetId = -1; // player
    slot.damage = e.archetype === 'ace' ? 18 : 13;
    this.spawnSmokePuff(_v1, 0xe8ded8, 1.8, 0.85, 0.36, 4.2);
  }

  private updateProjectiles(dt: number) {
    for (const p of this.projectiles) {
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        continue;
      }

      p.prevPos.copy(p.pos);

      if (p.kind === 'missile') {
        // Stage 1: brief cold rail drop (~0.11s) off the wing pylon
        if (!p.ignited) {
          p.vel.y -= 26 * dt;
          if (p.life >= 0.11) {
            p.ignited = true;
            // Blazing solid-rocket ignition burst & billowing launch smoke cloud!
            this.spawnFireParticle(p.pos, _v4.set(0, 0, 0), 0xffffff, 6.2, 0.16, 18, 1.0, 0, 0xff7a1a);
            for (let k = 0; k < 6; k++) {
              this.spawnSmokePuff(p.pos, 0xf9fbfd, 3.6 + k * 0.5, 2.8, 0.68, 8.8, (Math.random() - 0.5) * 16, (Math.random() - 0.5) * 12, (Math.random() - 0.5) * 16);
            }
            this.weaponLight.color.setHex(0xffd284);
            this.weaponLight.position.copy(p.pos);
            this.weaponLightIntensity = Math.max(this.weaponLightIntensity, 42);
            this.trauma = Math.min(1, this.trauma + 0.12);
          } else {
            this.spawnSmokePuff(p.pos, 0xe8edf2, 1.6, 1.0, 0.30, 3.8);
          }
        } else {
          // Stage 2: Supersonic acceleration + Proportional Navigation lead homing!
          const curSpeed = p.vel.length();
          const nextSpeed = Math.min(FLIGHT_CONSTANTS.missileSpeed, curSpeed + 720 * dt);
          if (p.targetId !== null) {
            const tgt = this.enemies.find((e) => e.id === p.targetId && e.alive);
            if (tgt) {
              const enemyDecoy = this.projectiles.find(
                (f) => f.active && f.kind === 'flare' && !f.isPlayer && f.pos.distanceTo(p.pos) < 230,
              );
              const aimPoint = enemyDecoy
                ? enemyDecoy.pos
                : computeLeadPoint(p.pos, tgt.pos, tgt.vel, Math.max(240, nextSpeed));
              _v1.set(aimPoint.x - p.pos.x, aimPoint.y - p.pos.y, aimPoint.z - p.pos.z).normalize();
              const turnGain = enemyDecoy ? 4.2 : 5.6;
              _v2.copy(p.vel).normalize().lerp(_v1, Math.min(1, dt * turnGain)).normalize();
              p.vel.copy(_v2).multiplyScalar(nextSpeed);
            } else {
              p.vel.normalize().multiplyScalar(nextSpeed);
            }
          } else {
            p.vel.normalize().multiplyScalar(nextSpeed);
          }
          // Continuous sunlit curling volumetric missile smoke ribbon + rocket glow core
          const steps = 4;
          for (let s = 0; s < steps; s++) {
            const frac = s / steps;
            _v3.lerpVectors(p.prevPos, p.pos, frac);
            this.spawnSmokePuff(
              _v3,
              s === 0 ? 0xf8fafd : 0xe8eef5,
              2.1 + Math.random() * 0.7,
              2.4 + Math.random() * 0.7,
              0.58,
              7.6,
              3.4 + (Math.random() - 0.5) * 4.5,
              1.6 + Math.random() * 2.2,
              (Math.random() - 0.5) * 4.5,
            );
          }
          this.spawnFireParticle(p.pos, _v4.set(0, 0, 0), 0xffe494, 3.2, 0.08, 4.5, 0.96, 0, 0xff6b1a);
        }
      } else if (p.kind === 'enemy_missile') {
        if (!p.ignited) {
          p.vel.y -= 24 * dt;
          if (p.life >= 0.16) {
            p.ignited = true;
            this.spawnFireParticle(p.pos, _v4.set(0, 0, 0), 0xffe0a0, 4.8, 0.14, 14, 1.0, 0, 0xff5e18);
            this.spawnSmokePuff(p.pos, 0xf2e4da, 3.2, 2.2, 0.58, 7.6);
          }
        } else {
          // Incoming enemy missiles reliably decoy toward player's angel-wing flares!
          const decoy = this.projectiles.find(
            (f) => f.active && f.kind === 'flare' && f.isPlayer && f.pos.distanceTo(p.pos) < 310,
          );
          const curSpeed = p.vel.length();
          const nextSpeed = Math.min(315, curSpeed + 420 * dt);
          const goal = decoy ? decoy.pos : this.playerPos;
          _v1.subVectors(goal, p.pos).normalize();
          const turnRate = decoy ? 6.0 : 2.35;
          _v2.copy(p.vel).normalize().lerp(_v1, Math.min(1, dt * turnRate)).normalize();
          p.vel.copy(_v2).multiplyScalar(nextSpeed);
          for (let s = 0; s < 3; s++) {
            _v3.lerpVectors(p.prevPos, p.pos, s / 3);
            this.spawnSmokePuff(
              _v3,
              0xf0dfd4,
              2.0 + Math.random() * 0.6,
              2.1 + Math.random() * 0.5,
              0.54,
              6.8,
              2.8 + (Math.random() - 0.5) * 4.0,
              1.4 + Math.random() * 1.8,
              (Math.random() - 0.5) * 4.0,
            );
          }
          this.spawnFireParticle(p.pos, _v4.set(0, 0, 0), 0xff9a44, 3.0, 0.08, 4.0, 0.95);
        }
      } else if (p.kind === 'flare') {
        // Real flare ballistic trajectory: ultra-dynamic angel-wing curtain visible across the bay
        p.vel.y -= 17 * dt;
        p.vel.multiplyScalar(1 - dt * 0.65);
        const fade = Math.max(0.36, 1 - p.life / p.maxLife);
        // Intense blazing white-hot magnesium star core + glowing golden amber halo
        this.spawnFireParticle(p.pos, _v4.set(0, 0, 0), p.flareCoreColor, 4.4 * fade + 1.2, 0.09, 3.0, 1.0, 0, 0xffc455);
        this.spawnFireParticle(p.pos, _v4.set(0, 0, 0), 0xffab32, 6.8 * fade + 1.6, 0.12, 4.2, 0.64);
        // Interpolated silky billowing sunlit magnesium smoke ribbons (no beaded gaps!)
        const segLen = _v3.subVectors(p.pos, p.prevPos).length();
        const smokeSteps = Math.min(7, Math.max(3, Math.ceil(segLen / 1.4)));
        for (let s = 0; s < smokeSteps; s++) {
          const t = smokeSteps > 1 ? s / (smokeSteps - 1) : 0;
          _v3.lerpVectors(p.prevPos, p.pos, t);
          this.spawnSmokePuff(
            _v3,
            s % 2 === 0 ? 0xfafbfd : 0xe9eef4,
            3.1 + Math.random() * 0.9,
            4.2 + Math.random() * 1.1,
            0.28 * fade + 0.08,
            8.4,
            (Math.random() - 0.5) * 3.8 + 1.6,
            1.8 + Math.random() * 1.6,
            (Math.random() - 0.5) * 3.8,
          );
        }
        // Hot falling spark flecks off burning flare pellet
        if (Math.random() < 0.42) {
          _v4.set((Math.random() - 0.5) * 24, -6 - Math.random() * 16, (Math.random() - 0.5) * 24);
          this.spawnFireParticle(p.pos, _v4, 0xffeba8, 1.35, 0.36, 0.4, 0.96, 22, 0xff6b18);
        }
      }

      p.pos.addScaledVector(p.vel, dt);

      // Hit checks (with metallic spark burst on cannon hits!)
      if (p.isPlayer && (p.kind === 'cannon' || p.kind === 'missile')) {
        const hitRad = p.kind === 'missile' ? 24 : 18;
        for (const e of this.enemies) {
          if (!e.alive) continue;
          if (p.pos.distanceToSquared(e.pos) < hitRad * hitRad) {
            p.active = false;
            if (p.kind === 'cannon') {
              for (let sp = 0; sp < 5; sp++) {
                _v4.set((Math.random() - 0.5) * 85, (Math.random() - 0.5) * 65, (Math.random() - 0.5) * 85);
                this.spawnFireParticle(p.pos, _v4, 0xfff0ba, 1.8, 0.24, 1.5, 1.0, 26, 0xff7718);
              }
            }
            this.damageEnemy(e, p.damage, p.kind === 'missile');
            break;
          }
        }
      } else if (!p.isPlayer && p.kind === 'enemy_missile') {
        if (p.pos.distanceToSquared(this.playerPos) < 16 * 16) {
          p.active = false;
          this.hull = Math.max(0, this.hull - p.damage);
          this.damageFlash = 1.0;
          this.playerHitFlash = 1.0;
          this.trauma = Math.min(1, this.trauma + 0.55);
          this.audio.playExplosion(0.65);
          this.spawnExplosion(this.playerPos, 14, 0.7);
        }
      }
    }
  }

  private damageEnemy(e: EnemyActor, amount: number, isMissile: boolean) {
    e.hp -= amount;
    e.hitFlash = 1.0;
    this.hitMarkerTimer = 0.24;
    this.spawnExplosion(e.pos, isMissile ? 22 : 9, isMissile ? 1.15 : 0.48, isMissile);

    if (e.hp <= 0 && e.alive) {
      e.alive = false;
      e.koTimer = 4.2; // fiery spiraling wing-over descent until ocean splash or ground impact!
      e.vel.y = Math.max(-18, e.vel.y * 0.4);
      this.spawnExplosion(e.pos, 32, 1.45, true);
      this.kills++;
      this.score += computeKillScore(e.archetype, this.wave);
      this.killBannerText = `${e.callsign} DOWN`;
      this.killBannerTimer = 2.1;
      this.hitstopTimer = 0.045;
      this.trauma = Math.min(1, this.trauma + 0.42);
      this.audio.playExplosion(1.15);
      this.audio.playTangoDown();
      this.triggerRadio('tango_down', `TANGO DOWN — ${e.callsign} SPLASH!`, false);

      // Auto-advance lock immediately to next live hostile for seamless combat flow
      const nextId = pickAutoTarget(
        this.playerPos,
        this.playerForward,
        this.enemies.map((en) => ({
          id: en.id,
          position: en.pos,
          velocity: en.vel,
          alive: en.alive,
          archetype: en.archetype,
        })),
      );
      this.lockedTargetId = nextId;
      this.lockProgress = 0;

      // Advance wave or finish mission
      const aliveCount = this.enemies.filter((en) => en.alive).length;
      if (aliveCount === 0) {
        if (this.wave >= WAVES.length) {
          window.setTimeout(() => {
            if (!this.disposed && this.phase === 'playing') {
              this.finishRun('victory');
            }
          }, 950);
        } else {
          this.killBannerText = `WAVE ${this.wave} CLEARED`;
          this.killBannerTimer = 2.4;
          this.missiles = this.maxMissiles;
          this.hull = Math.min(this.maxHull, this.hull + 25);
          window.setTimeout(() => {
            if (!this.disposed && this.phase === 'playing') {
              this.spawnWave(this.wave + 1);
            }
          }, 1250);
        }
      }
    }
  }

  private updateTargeting(dt: number) {
    const alive = this.enemies.filter((e) => e.alive);
    if (alive.length === 0) {
      this.lockedTargetId = null;
      this.lockProgress = 0;
      return;
    }

    let current = alive.find((e) => e.id === this.lockedTargetId);
    if (!current) {
      this.lockedTargetId = pickAutoTarget(
        this.playerPos,
        this.playerForward,
        alive.map((e) => ({
          id: e.id,
          position: e.pos,
          velocity: e.vel,
          alive: e.alive,
          archetype: e.archetype,
        })),
      );
      current = alive.find((e) => e.id === this.lockedTargetId);
      this.lockProgress = 0;
    }

    if (current) {
      const dist = current.pos.distanceTo(this.playerPos);
      _v1.subVectors(current.pos, this.playerPos).normalize();
      const dot = _v1.dot(this.playerForward);
      const aligned = dot >= FLIGHT_CONSTANTS.lockConeCos;
      const inRange = dist <= FLIGHT_CONSTANTS.lockRange;
      const alignQuality = Math.max(0, Math.min(1, (dot - FLIGHT_CONSTANTS.lockConeCos) / (1 - FLIGHT_CONSTANTS.lockConeCos)));
      this.lockProgress = stepLockProgress(this.lockProgress, aligned && inRange, dt, FLIGHT_CONSTANTS.lockTimeSec, alignQuality);
      const solid = this.lockProgress >= 0.97;
      if (solid && !this.prevLockSolid && this.phase === 'playing') {
        this.audio.playLockConfirmed();
      }
      this.prevLockSolid = solid;
    } else {
      this.prevLockSolid = false;
    }
  }

  private updateVortices(dt: number) {
    // Always keep ribbon shaders animating every frame (never freeze on skipped emit frames)
    this.playerLeftVortex.material.uniforms.uTime.value = this.elapsedTime;
    this.playerRightVortex.material.uniforms.uTime.value = this.elapsedTime + 1.37;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      e.leftVortex.material.uniforms.uTime.value = this.elapsedTime + e.id * 0.7;
      e.rightVortex.material.uniforms.uTime.value = this.elapsedTime + e.id * 0.7 + 1.1;
    }

    this.vortexTimer += dt;
    const emit = this.vortexTimer >= (this.isSoftwareGl ? 0.01 : 0.014);
    if (!emit) return;
    this.vortexTimer = 0;

    this.playerRig.root.updateMatrixWorld(true);
    this.playerRig.leftTipAnchor.getWorldPosition(_v1);
    this.playerRig.rightTipAnchor.getWorldPosition(_v2);
    this.playerRig.leftLerxAnchor.getWorldPosition(_v3);
    this.playerRig.rightLerxAnchor.getWorldPosition(_v4);
    const turnLoad = Math.max(0, this.gForce - 1.05) * 0.58 + Math.abs(this.rollVel) * 0.28 + Math.abs(this.pitchVel) * 0.42;
    const accelMag = Math.abs(this.playerAccel);
    const speedLoad = Math.max(0, (accelMag - 8) / 42) + (this.afterburner ? 0.14 : 0);
    const turnIntensity = Math.min(1, turnLoad * 0.85 + speedLoad * 0.35);
    const gIntensity = Math.min(1, 0.12 + turnIntensity);
    const ribbonWidth = 0.22 + turnIntensity * 0.44;
    const ribbonAlpha = Math.min(0.80, 0.10 + turnIntensity * 0.70);
    this.playerLeftVortex.pushPoint(_v1, this.camera.position, ribbonWidth, ribbonAlpha);
    this.playerRightVortex.pushPoint(_v2, this.camera.position, ribbonWidth, ribbonAlpha);

    // Subtle accenting wingtip & LERX condensation puffs (kept tight so they never flood the frame in white haze)
    const mach = speedToMach(this.playerSpeed);
    const wingVaporTrigger =
      turnLoad > 0.14 ||
      Math.abs(this.playerRoll) > 0.18 ||
      accelMag > 8 ||
      this.afterburner;
    if (wingVaporTrigger) {
      const vaporAlpha = Math.min(
        0.42,
        0.12 + turnLoad * 0.20 + speedLoad * 0.12,
      );
      const puffSize = 1.45 + gIntensity * 1.25;
      const puffLife = 0.80 + gIntensity * 0.55;
      const puffGrow = 2.6 + gIntensity * 2.4;
      _aftOff.set(0, 0, 1).applyQuaternion(this.playerRig.root.quaternion).multiplyScalar(2.6);
      _v5.copy(_v1).add(_aftOff);
      _v6.copy(_v2).add(_aftOff);
      this.spawnSmokePuff(
        _v5, 0xf6f9fe, puffSize, puffLife, vaporAlpha * 0.82, puffGrow,
        (Math.random() - 0.5) * 1.2 - 0.8, 0.25 + (Math.random() - 0.5) * 0.9, (Math.random() - 0.5) * 1.2,
      );
      this.spawnSmokePuff(
        _v6, 0xf6f9fe, puffSize, puffLife, vaporAlpha * 0.82, puffGrow,
        (Math.random() - 0.5) * 1.2 + 0.8, 0.25 + (Math.random() - 0.5) * 0.9, (Math.random() - 0.5) * 1.2,
      );
      if (turnLoad > 0.28) {
        this.spawnSmokePuff(
          _v3, 0xf9fcff, puffSize * 0.95, puffLife * 0.72, vaporAlpha * 0.62, puffGrow * 0.82,
          -0.4, 0.45 + Math.random() * 0.6, (Math.random() - 0.5) * 1.0,
        );
        this.spawnSmokePuff(
          _v4, 0xf9fcff, puffSize * 0.95, puffLife * 0.72, vaporAlpha * 0.62, puffGrow * 0.82,
          0.4, 0.45 + Math.random() * 0.6, (Math.random() - 0.5) * 1.0,
        );
      }
    }

    // Wispy high-speed twin exhaust heat/condensation contrails on mil/afterburner thrust
    if (mach > 0.80 || this.afterburner) {
      this.playerRig.leftExhaustAnchor.getWorldPosition(_v3);
      this.playerRig.rightExhaustAnchor.getWorldPosition(_v4);
      const exAlpha = this.afterburner ? 0.22 : 0.10;
      const exColor = this.afterburner ? 0xf6efe6 : 0xf2f6fb;
      this.spawnSmokePuff(_v3, exColor, 2.8, 1.15, exAlpha, 6.2, (Math.random() - 0.5) * 2.2, 0.4, (Math.random() - 0.5) * 2.2);
      this.spawnSmokePuff(_v4, exColor, 2.8, 1.15, exAlpha, 6.2, (Math.random() - 0.5) * 2.2, 0.4, (Math.random() - 0.5) * 2.2);
    }

    // Player hull damage smoke & sparks on fin/wing
    const hullRatio = this.hull / this.maxHull;
    if (hullRatio < 0.65 && this.phase === 'playing') {
      this.playerRig.leftFinAnchor.getWorldPosition(_v3);
      this.spawnSmokePuff(_v3, hullRatio < 0.35 ? 0x26292e : 0x767c84, hullRatio < 0.35 ? 2.6 : 1.7, 0.9, 0.55, 5.5);
      if (hullRatio < 0.35 && Math.random() < 0.45) {
        this.spawnFireParticle(_v3, _v4.set(0, 1, 0), 0xff8028, 2.8, 0.18, 6, 0.85);
      }
    }

    for (const e of this.enemies) {
      if (!e.alive) continue;
      e.rig.root.updateMatrixWorld(true);
      e.rig.leftTipAnchor.getWorldPosition(_v3);
      e.rig.rightTipAnchor.getWorldPosition(_v4);
      const eg = Math.min(1, 0.25 + (e.gForce - 1.0) * 0.45 + (e.throttle > 1.0 ? 0.28 : 0));
      e.leftVortex.material.uniforms.uTime.value = this.elapsedTime + e.id * 0.7;
      e.rightVortex.material.uniforms.uTime.value = this.elapsedTime + e.id * 0.7 + 1.1;
      e.leftVortex.pushPoint(_v3, this.camera.position, 0.42 + eg * 0.62, 0.18 + eg * 0.32);
      e.rightVortex.pushPoint(_v4, this.camera.position, 0.42 + eg * 0.62, 0.18 + eg * 0.32);

      // Enemy high-G wingtip & LERX condensation clouds during hard break-turns, jinks & climbs!
      if (e.gForce > 1.24 || e.aiState === 'break_evade' || e.throttle > 0.96) {
        const eAlpha = Math.min(0.54, 0.22 + eg * 0.28);
        this.spawnSmokePuff(
          _v3, 0xf5f9ff, 2.8 + eg * 1.8, 1.3 + eg * 0.8, eAlpha * 0.82, 6.2 + eg * 3.8,
          (Math.random() - 0.5) * 3.0, 0.4 + (Math.random() - 0.4) * 1.8, (Math.random() - 0.5) * 2.8,
        );
        this.spawnSmokePuff(
          _v4, 0xf5f9ff, 2.8 + eg * 1.8, 1.3 + eg * 0.8, eAlpha * 0.82, 6.2 + eg * 3.8,
          (Math.random() - 0.5) * 3.0, 0.4 + (Math.random() - 0.4) * 1.8, (Math.random() - 0.5) * 2.8,
        );
        e.rig.leftLerxAnchor.getWorldPosition(_v5);
        e.rig.rightLerxAnchor.getWorldPosition(_v6);
        this.spawnSmokePuff(
          _v5, 0xf8fbff, 3.0 + eg * 1.9, 1.2 + eg * 0.7, eAlpha, 6.8 + eg * 4.2,
          (Math.random() - 0.5) * 2.4, 0.6 + Math.random() * 1.4, (Math.random() - 0.5) * 2.2,
        );
        this.spawnSmokePuff(
          _v6, 0xf8fbff, 3.0 + eg * 1.9, 1.2 + eg * 0.7, eAlpha, 6.8 + eg * 4.2,
          (Math.random() - 0.5) * 2.4, 0.6 + Math.random() * 1.4, (Math.random() - 0.5) * 2.2,
        );
      }

      // Persistent realistic damage smoke from enemies' fins and wings!
      const hpRatio = e.hp / e.maxHp;
      if (hpRatio < 0.72) {
        e.rig.leftFinAnchor.getWorldPosition(_v3);
        const dark = hpRatio < 0.4;
        this.spawnSmokePuff(_v3, dark ? 0x22252a : 0x626870, dark ? 3.2 : 2.1, dark ? 1.35 : 0.95, dark ? 0.64 : 0.46, 7.2);
        if (dark && Math.random() < 0.55) {
          this.spawnFireParticle(_v3, _v4.set(0, 2, 0), 0xff7020, 3.2, 0.2, 7, 0.9, 0, 0xaa2008);
        }
        if (hpRatio < 0.45) {
          e.rig.rightTipAnchor.getWorldPosition(_v4);
          this.spawnSmokePuff(_v4, 0x3b3f46, 1.9, 0.85, 0.42, 5.2);
        }
      }
    }
  }

  private updateSpritePool(
    particles: SpriteParticle[],
    geo: THREE.BufferGeometry,
    dt: number,
  ) {
    const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
    const sizeAttr = geo.getAttribute('aSize') as THREE.BufferAttribute;
    const colAttr = geo.getAttribute('aColor') as THREE.BufferAttribute;
    const alphaAttr = geo.getAttribute('aAlpha') as THREE.BufferAttribute;
    const rotAttr = geo.getAttribute('aRot') as THREE.BufferAttribute;

    const pArr = posAttr.array as Float32Array;
    const sArr = sizeAttr.array as Float32Array;
    const cArr = colAttr.array as Float32Array;
    const aArr = alphaAttr.array as Float32Array;
    const rArr = rotAttr.array as Float32Array;

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      if (!p.active) {
        aArr[i] = 0;
        sArr[i] = 0;
        continue;
      }
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        aArr[i] = 0;
        sArr[i] = 0;
        continue;
      }
      const t = p.life / p.maxLife;
      if (p.gravity !== 0) p.vel.y += p.gravity * dt;
      if (p.drag > 0) p.vel.multiplyScalar(Math.max(0, 1 - p.drag * dt));
      p.pos.addScaledVector(p.vel, dt);
      p.size += p.grow * dt;
      p.rot += p.rotSpeed * dt;

      // Fast immediate fade-in so wingtip/LERX condensation forms right off the wing instead of behind the camera
      const env = Math.min(1, 0.62 + t * 28.0) * Math.pow(1 - t, 1.25);
      pArr[i * 3] = p.pos.x;
      pArr[i * 3 + 1] = p.pos.y;
      pArr[i * 3 + 2] = p.pos.z;
      sArr[i] = p.size;
      if (p.fadeColor) {
        _color.copy(p.color).lerp(p.fadeColor, t);
        cArr[i * 3] = _color.r;
        cArr[i * 3 + 1] = _color.g;
        cArr[i * 3 + 2] = _color.b;
      } else {
        cArr[i * 3] = p.color.r;
        cArr[i * 3 + 1] = p.color.g;
        cArr[i * 3 + 2] = p.color.b;
      }
      aArr[i] = p.alpha * env;
      rArr[i] = p.rot;
    }

    posAttr.needsUpdate = true;
    sizeAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
    rotAttr.needsUpdate = true;
  }

  private updateParticles(dt: number) {
    this.updateSpritePool(this.smokeParticles, this.smokeGeo, dt);
    this.updateSpritePool(this.fireParticles, this.fireGeo, dt);

    for (const sw of this.shockwaves) {
      if (!sw.active) continue;
      sw.life += dt;
      if (sw.life >= sw.maxLife) {
        sw.active = false;
        sw.mesh.visible = false;
        continue;
      }
      const t = sw.life / sw.maxLife;
      const eased = 1 - Math.pow(1 - t, 3);
      sw.mesh.scale.setScalar(sw.startRadius + (sw.endRadius - sw.startRadius) * eased);
      sw.mat.uniforms.uOpacity.value = (sw.isWaterRing ? 0.72 : 0.85) * Math.pow(1 - t, 1.8);
    }
  }

  private syncTransforms() {
    this.playerRig.root.position.copy(this.playerPos);
    this.playerRig.root.rotation.set(this.playerPitch, this.playerYaw, this.playerRoll, 'YXZ');

    const mach = speedToMach(this.playerSpeed);
    const shockI = computeShockDiamondIntensity(this.throttle);
    const vaporI = computeVaporConeIntensity(mach);
    this.playerRig.updateEffects(this.elapsedTime, shockI, vaporI, this.playerHitFlash, this.burnerIgnition);

    for (const e of this.enemies) {
      e.rig.root.position.copy(e.pos);
      e.rig.root.rotation.set(e.pitch, e.yaw, e.roll, 'YXZ');
      const eShock = computeShockDiamondIntensity(e.throttle);
      const eVapor = computeVaporConeIntensity(speedToMach(e.speed * 1.15));
      e.rig.updateEffects(
        this.elapsedTime,
        eShock,
        eVapor * 0.7,
        Math.max(e.hitFlash, e.telegraphTimer > 0 && Math.sin(this.elapsedTime * 35) > 0 ? 0.85 : 0),
        0,
      );
    }

    // Update cannon tracer InstancedMesh & detailed multi-part missile rigs
    let cIdx = 0;
    let mIdx = 0;
    for (const p of this.projectiles) {
      if (!p.active) continue;
      _v1.copy(p.vel).normalize();
      _quat.setFromUnitVectors(_v2.set(0, 0, 1), _v1);
      if (p.kind === 'cannon') {
        _mat4.compose(p.pos, _quat, _v3.set(1, 1, 1));
        this.cannonInst.setMatrixAt(cIdx++, _mat4);
      } else if ((p.kind === 'missile' || p.kind === 'enemy_missile') && mIdx < MAX_MISSILE_RIGS) {
        const rig = this.missileRigs[mIdx++];
        rig.group.visible = true;
        rig.group.position.copy(p.pos);
        rig.group.quaternion.copy(_quat);
        rig.flame.visible = p.ignited;
        if (p.ignited) {
          const flick = 0.85 + Math.random() * 0.45;
          rig.flame.scale.set(1.0 + (flick - 1.0) * 0.25, 1.0 + (flick - 1.0) * 0.25, flick * (p.isPlayer ? 1.35 : 1.05));
          // True HDR flame radiance feeding UnrealBloomPass -> ACESFilmicToneMapping OutputPass
          if (p.isPlayer) {
            rig.flameMat.color.setRGB(3.4 * flick, 2.0 * flick, 0.55 * flick);
          } else {
            rig.flameMat.color.setRGB(3.6 * flick, 1.35 * flick, 0.35 * flick);
          }
        }
      }
    }
    this.cannonInst.count = cIdx;
    this.cannonInst.instanceMatrix.needsUpdate = true;
    for (let i = mIdx; i < MAX_MISSILE_RIGS; i++) {
      this.missileRigs[i].group.visible = false;
    }
  }

  private updateCamera(dt: number) {
    const mach = speedToMach(this.playerSpeed);
    const targetFov = 54 + Math.max(0, mach - 0.55) * 24 + (this.afterburner ? 5 : 0);
    this.currentFov += (targetFov - this.currentFov) * Math.min(1, dt * 4.5);
    this.camera.fov = this.currentFov;
    this.camera.updateProjectionMatrix();

    if (this.phase === 'title') {
      // Heroic cinematic three-quarter view framing the jet in right-center with full bridge rays, peaks & skyline
      const angle = Math.sin(this.elapsedTime * 0.16) * 0.08;
      _camDesired
        .set(-8 + Math.sin(angle) * 8, 7.2, 24)
        .applyAxisAngle(_upVec, this.playerYaw)
        .add(this.playerPos);
      _camLook.copy(this.playerPos).addScaledVector(this.playerForward, 105);
      _camLook.x -= 8;
      this.camera.position.copy(_camDesired);
      this.camera.lookAt(_camLook);
      this.playerRig.root.visible = true;
      return;
    }

    if (this.cameraMode === 'cockpit') {
      this.playerRig.root.visible = false;
      _v1.set(0, 1.3, -2.5).applyEuler(_euler.set(this.playerPitch, this.playerYaw, this.playerRoll, 'YXZ'));
      this.camera.position.copy(this.playerPos).add(_v1);
      _camLook.copy(this.camera.position).addScaledVector(this.playerForward, 240);
      this.camera.up.set(0, 1, 0).applyAxisAngle(this.playerForward, -this.playerRoll * 0.55);
      this.camera.lookAt(_camLook);
      this.camera.up.set(0, 1, 0);
    } else if (this.cameraMode === 'orbit') {
      this.playerRig.root.visible = !this.crashed;
      const orbAng = this.elapsedTime * 0.42;
      _camDesired.set(
        this.playerPos.x + Math.sin(orbAng) * 26,
        this.playerPos.y + 8 + Math.sin(orbAng * 1.4) * 3,
        this.playerPos.z + Math.cos(orbAng) * 26,
      );
      this.camPosCurrent.lerp(_camDesired, Math.min(1, dt * 6));
      this.camLookCurrent.lerp(this.playerPos, Math.min(1, dt * 8));
      this.camera.position.copy(this.camPosCurrent);
      this.camera.lookAt(this.camLookCurrent);
    } else {
      // Responsive Top-Gun chase cam with subtle bank lag & speed FOV kick
      this.playerRig.root.visible = !this.crashed;
      _v1.set(0, 7.6, 28).applyAxisAngle(_upVec, this.playerYaw);
      _camDesired.copy(this.playerPos).add(_v1);
      _camDesired.y -= this.playerPitch * 10;

      // Ground-safe camera pull-up
      const camGround = Math.max(0, sampleTerrainHeightMeters(this.heightfield, _camDesired.x, _camDesired.z));
      if (_camDesired.y < camGround + 8) _camDesired.y = camGround + 8;

      _camLook.copy(this.playerPos).addScaledVector(this.playerForward, 130);
      const damp = 1 - Math.exp(-9.5 * dt);
      this.camPosCurrent.lerp(_camDesired, damp);
      this.camLookCurrent.lerp(_camLook, 1 - Math.exp(-13 * dt));

      this.camera.position.copy(this.camPosCurrent);
      this.camera.lookAt(this.camLookCurrent);
    }

    // Decaying trauma^2 camera shake + subtle high-G / afterburner airframe buffet
    const buffet = this.phase === 'playing'
      ? Math.max(0, (this.gForce - 1.8) * 0.0022) + (this.afterburner ? 0.0014 : 0)
      : 0;
    const totalShake = this.trauma * this.trauma * 0.036 + buffet;
    if (totalShake > 0.0005) {
      this.camera.rotation.z += (Math.random() - 0.5) * totalShake * 1.15;
      this.camera.rotation.x += (Math.random() - 0.5) * totalShake * 0.75;
    }
  }

  private updateWorldSystems() {
    this.sky.position.copy(this.camera.position);
    this.sky.material.uniforms['time'].value = this.elapsedTime;
    this.camera.getWorldDirection(this.sky.material.uniforms['cameraDirection'].value);

    // Keep tight high-resolution shadow frustum centered around the player aircraft
    if (this.sunLight.castShadow) {
      this.sunLight.target.position.copy(this.playerPos);
      this.sunLight.position.copy(this.playerPos).addScaledVector(this.sunDir, 1100);
      this.sunLight.target.updateMatrixWorld();
    }

    // Transform sun direction into view space for accurate 3D volumetric cloud lighting!
    _v4.copy(this.sunDir).transformDirection(this.camera.matrixWorldInverse);
    this.smokeMat.uniforms.uSunViewDir.value.copy(_v4);
    this.clipmap.update(this.camera.position, this.elapsedTime);
    this.bridgeAndCity.update(this.camera.position, this.elapsedTime);
  }

  private projectTargets(): ProjectedTarget[] {
    const out: ProjectedTarget[] = [];
    this.camera.updateMatrixWorld();
    const rightVec = _v3.set(1, 0, 0).applyAxisAngle(_upVec, this.playerYaw);

    for (const e of this.enemies) {
      if (!e.alive) continue;
      _projV.copy(e.pos).project(this.camera);
      const inFront = _projV.z >= -1 && _projV.z <= 1;
      const sx = (_projV.x + 1) * 0.5;
      const sy = (1 - _projV.y) * 0.5;
      const dist = e.pos.distanceTo(this.playerPos);

      // Lead-angle gun pipper projection
      const lead = computeLeadPoint(this.playerPos, e.pos, e.vel, FLIGHT_CONSTANTS.cannonSpeed);
      _leadV.set(lead.x, lead.y, lead.z).project(this.camera);
      const leadVisible = _leadV.z >= -1 && _leadV.z <= 1;

      // Radar bearing relative to player heading
      _v1.subVectors(e.pos, this.playerPos);
      const fwdDot = _v1.x * this.playerForward.x + _v1.z * this.playerForward.z;
      const rightDot = _v1.x * rightVec.x + _v1.z * rightVec.z;
      const bearingRad = Math.atan2(rightDot, fwdDot);
      const relDist = Math.min(1, Math.hypot(_v1.x, _v1.z) / 4800);

      const rawLeadX = (_leadV.x + 1) * 0.5;
      const rawLeadY = (1 - _leadV.y) * 0.5;

      // Exponential smoothing for buttery-smooth reticle & lead pipper tracking
      if (!e.hasSmoothScreen || !inFront) {
        e.smoothScreenX = sx;
        e.smoothScreenY = sy;
        e.smoothLeadX = rawLeadX;
        e.smoothLeadY = rawLeadY;
        e.hasSmoothScreen = inFront;
      } else {
        e.smoothScreenX += (sx - e.smoothScreenX) * 0.42;
        e.smoothScreenY += (sy - e.smoothScreenY) * 0.42;
        e.smoothLeadX += (rawLeadX - e.smoothLeadX) * 0.36;
        e.smoothLeadY += (rawLeadY - e.smoothLeadY) * 0.36;
      }

      out.push({
        id: e.id,
        callsign: e.callsign,
        archetype: e.archetype,
        screenX: e.smoothScreenX,
        screenY: e.smoothScreenY,
        inFront,
        distance: Math.round(dist),
        hpRatio: Math.max(0, e.hp / e.maxHp),
        isLocked: e.id === this.lockedTargetId,
        lockProgress: e.id === this.lockedTargetId ? this.lockProgress : 0,
        leadX: e.smoothLeadX,
        leadY: e.smoothLeadY,
        leadVisible,
        telegraphing: e.telegraphTimer > 0,
        bearingRad,
        relDist,
      });
    }

    this.lastTargets = out;
    return out;
  }

  private emitHud() {
    const mach = speedToMach(this.playerSpeed);
    const targets = this.projectTargets();
    const locked = targets.find((t) => t.isLocked);
    const incomingThreat = this.projectiles.some(
      (p) => p.active && p.kind === 'enemy_missile' && p.pos.distanceTo(this.playerPos) < 950,
    );

    this.callbacks.onHudUpdate({
      phase: this.phase,
      score: Math.round(this.score),
      bestScore: Math.round(this.bestScore),
      wave: this.wave,
      maxWaves: WAVES.length,
      kills: this.kills,
      totalEnemiesInWave: this.totalEnemiesInWave,
      enemiesRemaining: targets.length,
      hull: Math.round(this.hull),
      maxHull: this.maxHull,
      hullGhost: Math.round(this.hullGhost),
      speedKts: machToKnots(mach),
      mach,
      altitudeFt: Math.round(this.playerPos.y * 3.28084),
      headingDeg: normalizeHeadingDeg(this.playerForward.x, this.playerForward.z),
      throttle: this.throttle,
      afterburner: this.afterburner,
      vaporCone: computeVaporConeIntensity(mach),
      gForce: this.gForce,
      missiles: this.missiles,
      maxMissiles: this.maxMissiles,
      missileReloadPct: this.missiles < this.maxMissiles ? this.missileReloadTimer / 7.5 : 1,
      flares: this.flares,
      maxFlares: this.maxFlares,
      flareCooldown: this.flareCooldown,
      cannonHeat: this.cannonHeat,
      lockedTargetId: this.lockedTargetId,
      lockedCallsign: locked?.callsign ?? '',
      lockedDistance: locked?.distance ?? 0,
      lockProgress: this.lockProgress,
      lockToneActive: this.lockProgress >= 0.97,
      incomingThreat,
      hitMarkerTimer: this.hitMarkerTimer,
      killBannerText: this.killBannerText,
      radioCallout: this.radioCallout,
      crashReason: this.crashReason,
      damageFlash: this.damageFlash,
      cameraMode: this.cameraMode,
      mouseSteer: this.mouseSteer,
      muted: this.audio.isMuted(),
      showcasePreset: this.showcasePreset,
      runTimeSec: Math.round(this.runTimeSec),
      targets,
      pitchDeg: Math.round((this.playerPitch * 180) / Math.PI),
      rollDeg: Math.round((this.playerRoll * 180) / Math.PI),
      erosionDroplets: this.heightfield.dropletsSimulated,
      wfcCells: this.wfcCity.cells.length,
    });
  }

  public dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.resizeObserver.disconnect();

    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    document.removeEventListener('visibilitychange', this.onVisibility);

    const dom = this.renderer.domElement;
    dom.removeEventListener('pointermove', this.onPointerMove);
    dom.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointerup', this.onPointerUp);
    dom.removeEventListener('contextmenu', this.onContextMenu);

    this.clearEnemies();
    this.clipmap.dispose();
    this.bridgeAndCity.dispose();
    this.playerRig.dispose();
    this.playerLeftVortex.geometry.dispose();
    this.playerLeftVortex.material.dispose();
    this.playerRightVortex.geometry.dispose();
    this.playerRightVortex.material.dispose();
    this.smokeGeo.dispose();
    this.smokeMat.dispose();
    this.smokeTex.dispose();
    this.fireGeo.dispose();
    this.fireMat.dispose();
    this.fireTex.dispose();
    this.shockSphereGeo.dispose();
    this.shockRingGeo.dispose();
    for (const sw of this.shockwaves) sw.mat.dispose();
    this.cannonInst.geometry.dispose();
    (this.cannonInst.material as THREE.Material).dispose();
    for (const g of this.missileSharedGeos) g.dispose();
    for (const m of this.missileSharedMats) m.dispose();
    for (const r of this.missileRigs) r.flameMat.dispose();
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.postPipeline?.dispose();
    this.blurTex.dispose();
    this.postQuad.geometry.dispose();
    this.postMat.dispose();
    this.envRT.dispose();
    this.audio.dispose();
    this.renderer.dispose();
    if (dom.parentNode === this.container) {
      this.container.removeChild(dom);
    }
  }
}
