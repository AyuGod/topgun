/**
 * Custom GLSL shaders powering the core visual features of Mach Horizon:
 *  1. Physical Rayleigh + Mie sky dome shader
 *  2. Geometry Clipmap terrain shader with texture splatting (grass, rock, snow, sand)
 *     + integrated Rayleigh aerial perspective turning distant peaks crisp atmospheric blue
 *  3. Animated ocean shader with Rayleigh Fresnel reflections & golden sun specular track
 *  4. Interior mapping shader (ray-box parallax rooms behind skyscraper glass windows)
 *  5. Crepuscular god-ray shafts pouring diagonally through the suspension bridge
 *  6. Supersonic afterburner shock diamonds shader
 *  7. Prandtl-Glauert Mach 1 condensation vapor cone shader
 */

export const SUN_DIRECTION_GLSL = /* glsl */ `
  vec3 computeRayleighSky(vec3 dir, vec3 sunDir) {
    float mu = max(dot(dir, sunDir), 0.0);
    float y = clamp(dir.y, -0.18, 1.0);
    float horizon = pow(1.0 - max(y, 0.0), 3.6);
    float mid = pow(1.0 - max(y, 0.0), 1.5);

    // Physical-inspired golden late-afternoon Rayleigh palette
    vec3 zenithCol = vec3(0.08, 0.25, 0.62);
    vec3 midCol = vec3(0.24, 0.48, 0.80);
    vec3 horizonCol = vec3(0.68, 0.78, 0.90);
    vec3 warmHorizon = vec3(1.05, 0.72, 0.46);

    vec3 sky = mix(zenithCol, midCol, mid);
    sky = mix(sky, horizonCol, horizon * 0.92);

    // Warm Mie scattering band near the sun horizon
    float sunHorizonGlow = pow(mu, 4.0) * (0.28 + 0.72 * horizon);
    sky = mix(sky, warmHorizon, clamp(sunHorizonGlow * 0.78, 0.0, 0.88));

    // Tight Mie aureole + crisp solar disk
    float mie = pow(mu, 64.0) * 0.85 + pow(mu, 6.0) * 0.14;
    float sunDisk = smoothstep(0.99915, 0.99972, mu) * 5.2;
    sky += vec3(1.0, 0.86, 0.64) * mie;
    sky += vec3(1.0, 0.95, 0.84) * sunDisk;

    // Subtle below-horizon ocean bounce
    if (dir.y < 0.0) {
      vec3 nadirCol = vec3(0.09, 0.18, 0.30);
      sky = mix(horizonCol * 0.72, nadirCol, clamp(-dir.y * 5.5, 0.0, 1.0));
    }
    return sky;
  }

  vec3 applyAerialPerspective(vec3 col, vec3 worldPos, vec3 camPos, vec3 sunDir) {
    vec3 toFrag = worldPos - camPos;
    float dist = length(toFrag);
    vec3 dir = toFrag / max(dist, 0.001);

    // Height-attenuated Rayleigh optical depth with near-distance ramp so close/midground stays crisp
    float avgH = max(0.0, (worldPos.y + camPos.y) * 0.5);
    float density = exp(-avgH / 620.0) * 0.00024 + 0.000085;
    float transmittance = exp(-dist * density);
    float distFade = smoothstep(380.0, 1400.0, dist);
    float fogAmount = clamp(1.0 - transmittance, 0.0, 0.78) * distFade;

    // Clamped Rayleigh blue away from sun, restrained warm amber toward sun (prevents sunward washout)
    float sunDot = clamp(dot(dir, sunDir), 0.0, 1.0);
    vec3 blueScatter = vec3(0.28, 0.49, 0.78);
    vec3 goldScatter = vec3(0.76, 0.62, 0.46);
    vec3 scatterCol = mix(blueScatter, goldScatter, clamp(pow(sunDot, 6.0) * 0.42, 0.0, 0.42));

    return mix(col, scatterCol, fogAmount);
  }
`;

export const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSunDir;
  uniform float uTime;
  varying vec3 vWorldDir;

  ${SUN_DIRECTION_GLSL}

  float hash21(vec2 p) {
    p = fract(p * vec2(234.34, 435.345));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }

  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbmClouds(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise2(p);
      p = p * 2.08 + vec2(1.7, 9.2);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    vec3 sky = computeRayleighSky(dir, normalize(uSunDir));

    // Delicate high-altitude golden-lit cirrus cloud wisps
    if (dir.y > 0.03) {
      vec2 cuv = dir.xz / (dir.y + 0.16) * 1.15 + vec2(uTime * 0.004, -uTime * 0.002);
      float c = fbmClouds(cuv * vec2(1.3, 0.65));
      float mask = smoothstep(0.50, 0.78, c) * smoothstep(0.03, 0.22, dir.y) * smoothstep(0.95, 0.32, dir.y);
      float sunLit = pow(max(dot(dir, normalize(uSunDir)), 0.0), 4.0);
      vec3 cloudCol = mix(vec3(0.84, 0.89, 0.96), vec3(1.0, 0.82, 0.58), 0.28 + sunLit * 0.65);
      sky = mix(sky, cloudCol, mask * 0.42);
    }

    gl_FragColor = vec4(sky, 1.0);
  }
`;

export const TERRAIN_VERTEX_SHADER = /* glsl */ `
  uniform sampler2D uHeightMap;
  uniform float uHeightWorldSize;
  uniform float uMaxHeight;
  uniform vec2 uCenter;
  uniform float uRingScale;
  uniform float uGridHalf;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vHeight;
  varying float vErosionMask;

  float hash2(vec2 p) {
    // Precision-safe Dave Hoskins hash — eliminates float shimmer & tearing at 35km range!
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash2(i);
    float b = hash2(i + vec2(1.0, 0.0));
    float c = hash2(i + vec2(0.0, 1.0));
    float d = hash2(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float ridgedFar(vec2 wp) {
    float n = 0.0;
    float a = 0.5;
    float f = 0.00048;
    for (int i = 0; i < 4; i++) {
      float v = vnoise(wp * f + float(i) * 13.7);
      v = 1.0 - abs(v * 2.0 - 1.0);
      n += v * v * a;
      f *= 2.08;
      a *= 0.5;
    }
    return n;
  }

  float sampleClipHeight(vec2 wp) {
    vec2 uv = (wp + uHeightWorldSize * 0.5) / uHeightWorldSize;
    float inBox = smoothstep(0.0, 0.09, uv.x) * smoothstep(1.0, 0.91, uv.x)
                * smoothstep(0.0, 0.09, uv.y) * smoothstep(1.0, 0.91, uv.y);

    vec2 clampedUv = clamp(uv, 0.002, 0.998);
    float hTex = texture2D(uHeightMap, clampedUv).r * uMaxHeight - 28.0;

    // Seamless infinite mountain extension running out to 35km horizon clipmap rings
    float dist = length(wp);
    float farOpenSouth = 1.0 - smoothstep(1200.0, 4400.0, wp.y) * (1.0 - smoothstep(750.0, 3100.0, abs(wp.x)));
    float farRange = smoothstep(3800.0, 8200.0, dist) * farOpenSouth;
    float r = ridgedFar(wp);
    float hFar = -16.0 + farRange * (60.0 + r * 610.0);

    // Coastal bay water drop-off in southern foreground far from mountains
    float westMass = smoothstep(320.0, -1800.0, wp.x) * (155.0 + r * 410.0);
    float northMass = smoothstep(-750.0, -3400.0, wp.y) * (175.0 + r * 430.0);
    hFar = max(hFar, max(westMass, northMass) - 24.0);

    return mix(hFar, hTex, inBox);
  }

  void main() {
    // Snap vertex offset to DOUBLE ring grid step so adjacent nested rings never crack or tear!
    float cellStep = uRingScale * 2.0 / max(uGridHalf * 2.0, 1.0);
    float snapStep = cellStep * 2.0;
    vec2 snappedCenter = floor(uCenter / snapStep) * snapStep;

    vec2 localXZ = position.xz * uRingScale;
    vec2 wp = snappedCenter + localXZ;

    float h = sampleClipHeight(wp);
    // Subtle vertical anti-Z-fighting bias proportional to ring scale on outer overlaps
    if (uRingScale > 1200.0) {
      h -= min(2.2, (uRingScale / 1100.0) * 0.14);
    }
    float eps = max(6.0, cellStep * 0.72);
    float hL = sampleClipHeight(wp - vec2(eps, 0.0));
    float hR = sampleClipHeight(wp + vec2(eps, 0.0));
    float hD = sampleClipHeight(wp - vec2(0.0, eps));
    float hU = sampleClipHeight(wp + vec2(0.0, eps));
    vec3 nrm = normalize(vec3(hL - hR, 2.0 * eps, hD - hU));

    vec2 uv = clamp((wp + uHeightWorldSize * 0.5) / uHeightWorldSize, 0.002, 0.998);
    vErosionMask = texture2D(uHeightMap, uv).g;

    vWorldPos = vec3(wp.x, h, wp.y);
    vWorldNormal = nrm;
    vHeight = h;

    gl_Position = projectionMatrix * viewMatrix * vec4(vWorldPos, 1.0);
  }
`;

export const TERRAIN_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uCamPos;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vHeight;
  varying float vErosionMask;

  ${SUN_DIRECTION_GLSL}

  float hash2(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash2(i);
    float b = hash2(i + vec2(1.0, 0.0));
    float c = hash2(i + vec2(0.0, 1.0));
    float d = hash2(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);
    vec3 V = normalize(uCamPos - vWorldPos);

    float slope = 1.0 - clamp(N.y, 0.0, 1.0);
    float macro = noise(vWorldPos.xz * 0.011);
    float micro = noise(vWorldPos.xz * 0.048) * 0.55 + noise(vWorldPos.xz * 0.16) * 0.30 + noise(vWorldPos.xz * 0.42) * 0.15;
    float rockCrag = noise(vec2(vWorldPos.x * 0.055, vWorldPos.y * 0.13 + vWorldPos.z * 0.055));
    float strata = sin(vWorldPos.y * 0.24 + macro * 5.2 + micro * 2.8) * 0.5 + 0.5;

    // Fine procedural rock relief normal perturbation so close cliff faces look crisp & sculpted
    float eps = 1.8;
    float hC = noise(vWorldPos.xz * 0.095) * 0.6 + noise(vWorldPos.xz * 0.26) * 0.4;
    float hX = noise((vWorldPos.xz + vec2(eps, 0.0)) * 0.095) * 0.6 + noise((vWorldPos.xz + vec2(eps, 0.0)) * 0.26) * 0.4;
    float hZ = noise((vWorldPos.xz + vec2(0.0, eps)) * 0.095) * 0.6 + noise((vWorldPos.xz + vec2(0.0, eps)) * 0.26) * 0.4;
    float detailStrength = (0.14 + slope * 0.52) * smoothstep(2200.0, 260.0, length(uCamPos - vWorldPos));
    N = normalize(N + vec3((hC - hX) * detailStrength, 0.0, (hC - hZ) * detailStrength));

    // Texture splatting layers: wet sand -> coastal grass -> pine forest -> granite rock -> scree -> snow
    vec3 sandCol = vec3(0.64, 0.56, 0.43) * (0.86 + micro * 0.28);
    vec3 grassCol = mix(vec3(0.18, 0.34, 0.14), vec3(0.32, 0.46, 0.19), micro * 0.7 + macro * 0.3);
    vec3 pineCol = mix(vec3(0.09, 0.20, 0.10), vec3(0.18, 0.30, 0.13), micro);
    vec3 rockDark = vec3(0.25, 0.27, 0.31);
    vec3 rockWarm = vec3(0.54, 0.46, 0.38);
    vec3 rockCol = mix(rockDark, rockWarm, strata * 0.54 + rockCrag * 0.46) * (0.80 + micro * 0.42);
    vec3 screeCol = vec3(0.41, 0.40, 0.37) * (0.80 + micro * 0.38);
    vec3 snowCol = vec3(0.96, 0.98, 1.0) * (0.92 + micro * 0.12);

    float sandMask = 1.0 - smoothstep(2.0, 12.5, vHeight + micro * 3.0);
    float forestBand = smoothstep(14.0, 58.0, vHeight) * smoothstep(210.0, 145.0, vHeight);
    vec3 vegCol = mix(grassCol, pineCol, forestBand * (0.55 + macro * 0.45));

    // Exposed granite rock carved sharply along hydraulic erosion walls
    float rockMask = smoothstep(0.11, 0.27, slope + (vErosionMask - 0.5) * 0.36 + (rockCrag - 0.5) * 0.08);
    float screeMask = smoothstep(0.06, 0.18, slope) * (1.0 - rockMask) * smoothstep(68.0, 185.0, vHeight);

    // Crisp wind-swept snow accumulation on alpine summits & high eroded ridges
    float snowHeight = vHeight + micro * 30.0 - slope * 112.0 + macro * 18.0;
    float snowMask = smoothstep(175.0, 255.0, snowHeight);

    vec3 albedo = mix(vegCol, sandCol, sandMask);
    albedo = mix(albedo, screeCol, screeMask * 0.72);
    albedo = mix(albedo, rockCol, rockMask);
    albedo = mix(albedo, snowCol, snowMask);

    // Deepen incised hydraulic erosion gullies with cool blue ambient occlusion
    float gullyAO = clamp(1.0 - max(0.0, 0.54 - vErosionMask) * 1.15, 0.58, 1.0);
    albedo *= gullyAO;

    // Warm golden sunlight key + crisp cool Rayleigh sky hemisphere fill
    float ndl = max(dot(N, L), 0.0);
    float wrapNdl = max((dot(N, L) + 0.35) / 1.35, 0.0);
    float hemi = 0.5 + 0.5 * N.y;
    vec3 ambient = mix(vec3(0.20, 0.26, 0.36), vec3(0.40, 0.58, 0.84), hemi) * 0.84;
    vec3 sunCol = vec3(1.30, 1.05, 0.80) * (ndl * 0.85 + wrapNdl * 0.25);

    // Crisp alpine snow sparkle specular + granite mineral sheen
    vec3 H = normalize(L + V);
    float ndh = max(dot(N, H), 0.0);
    float spec = pow(ndh, 32.0) * snowMask * 0.54 + pow(ndh, 16.0) * rockMask * 0.14;

    vec3 lit = albedo * (ambient + sunCol) + vec3(1.0, 0.94, 0.82) * spec;

    // Atmospheric Rayleigh scattering turns far peaks authentically blue
    lit = applyAerialPerspective(lit, vWorldPos, uCamPos, L);

    gl_FragColor = vec4(lit, 1.0);
  }
`;

export const OCEAN_VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  varying vec3 vWorldPos;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    // Dynamic multi-directional rolling ocean swell height displacement
    float s1 = sin(wp.x * 0.011 + wp.z * 0.006 + uTime * 1.15) * 1.25;
    float s2 = cos(wp.x * -0.008 + wp.z * 0.015 + uTime * 0.92) * 0.95;
    float s3 = sin(wp.z * 0.028 - wp.x * 0.014 + uTime * 1.55) * 0.45;
    wp.y += s1 + s2 + s3;
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const OCEAN_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uCamPos;
  uniform float uTime;
  varying vec3 vWorldPos;

  ${SUN_DIRECTION_GLSL}

  float oHash(vec2 p) {
    // Precision-safe hash for vast 80km dynamic ocean reflections without banding
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float oNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = oHash(i);
    float b = oHash(i + vec2(1.0, 0.0));
    float c = oHash(i + vec2(0.0, 1.0));
    float d = oHash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float wave(vec2 p, float t) {
    // Dynamic rotated multi-octave ocean swells + fast traveling capillary wind ripples
    vec2 p1 = mat2(0.84, -0.54, 0.54, 0.84) * p * 0.019 + vec2(t * 0.34, -t * 0.22);
    vec2 p2 = mat2(0.36, 0.93, -0.93, 0.36) * p * 0.052 + vec2(-t * 0.46, t * 0.38);
    vec2 p3 = mat2(-0.78, 0.62, -0.62, -0.78) * p * 0.145 + vec2(t * 0.72, t * 0.58);
    vec2 p4 = mat2(0.58, 0.81, -0.81, 0.58) * p * 0.31 + vec2(-t * 0.95, t * 0.66);
    float n1 = oNoise(p1);
    float n2 = oNoise(p2 + vec2(n1 * 0.52, -n1 * 0.41));
    float n3 = oNoise(p3 + vec2(n2 * 0.28, n1 * 0.22));
    float n4 = oNoise(p4);
    float swell = sin(p.x * 0.014 + p.y * 0.009 + t * 1.45 + n1 * 2.4) * 0.28;
    return (n1 * 0.42 + n2 * 0.30 + n3 * 0.18 + n4 * 0.10) * 1.55 + swell;
  }

  void main() {
    vec2 p = vWorldPos.xz;
    float camDist = length(uCamPos - vWorldPos);
    float e = clamp(0.65 + camDist * 0.0007, 0.65, 3.2);
    float hC = wave(p, uTime);
    float hX = wave(p + vec2(e, 0.0), uTime);
    float hZ = wave(p + vec2(0.0, e), uTime);
    float chop = 2.05 * smoothstep(3800.0, 260.0, camDist) + 0.58;
    vec3 N = normalize(vec3((hC - hX) * chop, 1.0, (hC - hZ) * chop));

    vec3 V = normalize(uCamPos - vWorldPos);
    vec3 L = normalize(uSunDir);
    vec3 R = reflect(-V, N);
    R.y = max(R.y, 0.015);

    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.6);
    vec3 deepWater = vec3(0.018, 0.10, 0.24);
    vec3 shallowTint = vec3(0.045, 0.34, 0.42);
    float shoreMask = smoothstep(540.0, 120.0, abs(vWorldPos.x));
    vec3 waterBase = mix(deepWater, shallowTint, shoreMask * 0.62);

    // Rich sunlit emerald-turquoise subsurface scattering glow through rolling crests
    float crest = smoothstep(0.68, 1.42, hC);
    waterBase += vec3(0.04, 0.28, 0.30) * crest * (0.42 + 0.58 * max(dot(V, -L), 0.0));

    // Mirror-crisp Fresnel sky & horizon reflection sweeping dynamically with waves
    vec3 skyRefl = computeRayleighSky(R, L);
    vec3 col = mix(waterBase, skyRefl, clamp(0.24 + fresnel * 0.74, 0.0, 0.96));

    // Traveling wind-swept sea foam whitecaps & lace streaks across steeper wave crests
    float foamNoise = oNoise(p * 0.12 + vec2(uTime * 0.42, -uTime * 0.30));
    float laceNoise = oNoise(p * 0.28 + vec2(-uTime * 0.55, uTime * 0.38));
    float foamMask = smoothstep(1.08, 1.54, hC) * smoothstep(0.38, 0.82, foamNoise) * smoothstep(2600.0, 260.0, camDist);
    float laceMask = smoothstep(0.95, 1.40, hC) * smoothstep(0.62, 0.90, laceNoise) * 0.35 * smoothstep(1200.0, 160.0, camDist);
    col = mix(col, vec3(0.90, 0.95, 1.0), clamp(foamMask * 0.62 + laceMask, 0.0, 0.72));

    // Sparkling animated multi-lobe golden solar glitter path across wave facets
    vec3 H = normalize(L + V);
    float ndh = max(dot(N, H), 0.0);
    float spec = pow(ndh, 320.0) * 4.5 + pow(ndh, 48.0) * 0.42 + pow(ndh, 12.0) * 0.09;
    col += vec3(1.0, 0.88, 0.62) * spec;

    col = applyAerialPerspective(col, vWorldPos, uCamPos, L);
    gl_FragColor = vec4(col, 1.0);
  }
`;

/**
 * Interior Mapping shader for skyscraper glass facades.
 * Uses real ray-box intersection inside tangent-aligned room cells so every
 * window reveals parallax-correct 3D interior walls, ceiling lights, floors,
 * blinds, desks, and Rayleigh sky reflections.
 */
export const INTERIOR_BUILDING_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec2 vRoomUv;
  varying vec3 vLocalPos;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vLocalPos = position;

    // Map room coordinates in physical world meters (approx 4.2m wide x 3.8m tall rooms)
    vec3 absN = abs(vWorldNormal);
    if (absN.y > 0.6) {
      vRoomUv = wp.xz * 0.15;
    } else if (absN.x > absN.z) {
      vRoomUv = vec2(wp.z / 4.4, wp.y / 3.85);
    } else {
      vRoomUv = vec2(wp.x / 4.4, wp.y / 3.85);
    }
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const INTERIOR_BUILDING_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uCamPos;
  uniform vec3 uFacadeTint;
  uniform float uSeed;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec2 vRoomUv;

  ${SUN_DIRECTION_GLSL}

  float hash2(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);
    vec3 V = normalize(uCamPos - vWorldPos);

    // Rooftop surface — clean architectural concrete/gravel membrane
    if (N.y > 0.6) {
      float ndl = max(dot(N, L), 0.0);
      vec3 roofCol = vec3(0.32, 0.35, 0.40) * (0.55 + ndl * 0.65);
      roofCol = applyAerialPerspective(roofCol, vWorldPos, uCamPos, L);
      gl_FragColor = vec4(roofCol, 1.0);
      return;
    }

    float camDist = length(uCamPos - vWorldPos);
    vec2 roomCoord = vRoomUv * 0.85;
    vec2 cell = floor(roomCoord);
    vec2 f = fract(roomCoord);
    float rnd = hash2(cell + uSeed * 19.7);
    float rnd2 = hash2(cell * 1.7 + uSeed * 43.1);

    // Sleek architectural curtain-wall mullions (crisp sunlit coastal aluminum)
    float mullionX = step(f.x, 0.045) + step(0.955, f.x);
    float spandrelY = step(f.y, 0.14) + step(0.945, f.y);
    float frame = clamp(mullionX + spandrelY, 0.0, 1.0) * smoothstep(1600.0, 220.0, camDist);

    vec3 frameCol = mix(uFacadeTint * 0.88, vec3(0.56, 0.62, 0.68), 0.52);
    float ndl = max(dot(N, L), 0.0);
    float hemi = 0.5 + 0.5 * N.y;
    vec3 frameLit = frameCol * (mix(vec3(0.32, 0.39, 0.48), vec3(0.62, 0.74, 0.88), hemi) * 0.85 + vec3(1.18, 0.98, 0.76) * ndl * 0.78);

    if (frame > 0.55) {
      vec3 outCol = applyAerialPerspective(frameLit, vWorldPos, uCamPos, L);
      gl_FragColor = vec4(outCol, 1.0);
      return;
    }

    // Build tangent basis aligned to facade face for true 3D room parallax ray-cast
    vec3 T = normalize(cross(vec3(0.0, 1.0, 0.0), N));
    vec3 B = vec3(0.0, 1.0, 0.0);
    vec3 ray = vec3(dot(-V, T), dot(-V, B), dot(-V, -N));
    ray.z = max(ray.z, 0.14);

    vec3 pos = vec3(f.x, (f.y - 0.14) / 0.80, 0.0);
    float roomDepth = 0.85 + rnd * 0.45;

    float tx = ray.x > 0.0 ? (1.0 - pos.x) / ray.x : (0.0 - pos.x) / min(ray.x, -1e-4);
    float ty = ray.y > 0.0 ? (1.0 - pos.y) / ray.y : (0.0 - pos.y) / min(ray.y, -1e-4);
    float tz = (roomDepth - pos.z) / ray.z;

    float tHit = min(min(tx, ty), tz);
    vec3 hit = pos + ray * tHit;

    // Cohesive sunlit coastal office palette (reduces harsh dark-and-orange checker contrast)
    float litRoll = smoothstep(0.42, 0.50, rnd);
    vec3 roomGlow = mix(vec3(1.0, 0.88, 0.68), vec3(0.80, 0.90, 1.0), step(0.42, rnd2));
    float brightness = litRoll * (0.48 + rnd2 * 0.38) + (1.0 - litRoll) * 0.30;

    vec3 roomCol = vec3(0.32, 0.40, 0.50);
    if (abs(tHit - tz) < 0.002) {
      vec3 wallTint = mix(vec3(0.80, 0.78, 0.74), vec3(0.68, 0.75, 0.83), rnd2);
      float panel = step(0.34, hit.x) * step(hit.x, 0.66) * step(0.18, hit.y) * step(hit.y, 0.72);
      roomCol = wallTint * (0.9 - panel * 0.18) * roomGlow * brightness;
    } else if (abs(tHit - ty) < 0.002) {
      if (ray.y > 0.0) {
        float lightStrip = smoothstep(0.26, 0.34, hit.x) * smoothstep(0.74, 0.66, hit.x)
                         * smoothstep(0.18, 0.28, hit.z / roomDepth) * smoothstep(0.84, 0.72, hit.z / roomDepth);
        roomCol = vec3(0.66, 0.72, 0.78) * brightness * 0.78 + roomGlow * lightStrip * (0.4 + litRoll * 0.7);
      } else {
        float deskShadow = step(0.24, hit.x) * step(hit.x, 0.76) * step(0.36, hit.z / roomDepth) * step(hit.z / roomDepth, 0.70);
        roomCol = vec3(0.46, 0.42, 0.38) * (1.0 - deskShadow * 0.26) * roomGlow * brightness * 0.85;
      }
    } else {
      roomCol = vec3(0.58, 0.64, 0.72) * roomGlow * brightness * 0.82;
    }

    // Crisp coastal sky reflection across glass curtain walls
    float farSmooth = smoothstep(320.0, 1100.0, camDist);
    vec3 R = reflect(-V, N);
    float fresnel = 0.34 + 0.62 * pow(1.0 - max(dot(N, V), 0.0), 2.8);
    vec3 skyRefl = computeRayleighSky(R, L);
    vec3 H = normalize(L + V);
    float sunSpec = pow(max(dot(N, H), 0.0), 76.0) * 1.6;

    float reflWeight = clamp(fresnel * 0.72 + farSmooth * 0.34, 0.0, 0.88);
    vec3 glassFinal = mix(roomCol, skyRefl * mix(uFacadeTint, vec3(0.85, 0.92, 1.0), 0.45), reflWeight)
                    + vec3(1.0, 0.89, 0.68) * sunSpec;

    glassFinal = applyAerialPerspective(glassFinal, vWorldPos, uCamPos, L);
    gl_FragColor = vec4(glassFinal, 1.0);
  }
`;

export const GOD_RAY_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying float vViewDot;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vec3 wn = normalize(mat3(modelMatrix) * normal);
    vec3 V = normalize(cameraPosition - wp.xyz);
    vViewDot = abs(dot(wn, V));
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const GOD_RAY_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uIntensity;
  varying vec2 vUv;
  varying float vViewDot;

  void main() {
    // Taper softly from bridge tower aperture downward toward the water
    float vertical = smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.12, vUv.y);
    float edgeSoft = sin(vUv.x * 3.14159265);
    edgeSoft = pow(max(edgeSoft, 0.0), 1.8);

    // Subtle shimmering shafts echoing cable gaps
    float streaks = 0.62 + 0.38 * sin(vUv.x * 26.0 + uTime * 0.35) * cos(vUv.x * 11.0 - uTime * 0.2);
    float faceFade = smoothstep(0.04, 0.45, vViewDot);
    float alpha = vertical * edgeSoft * streaks * faceFade * uIntensity;

    vec3 col = mix(vec3(1.0, 0.82, 0.50), vec3(1.0, 0.94, 0.78), vUv.y);
    gl_FragColor = vec4(col, alpha);
  }
`;

export const SHOCK_DIAMOND_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  void main() {
    vUv = uv;
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const SHOCK_DIAMOND_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uIntensity;
  uniform float uIsOuter;
  uniform float uIgnition;
  varying vec2 vUv;
  varying vec3 vNormalView;

  float abHash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  float abNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(abHash(i), abHash(i + vec2(1.0, 0.0)), f.x),
      mix(abHash(i + vec2(0.0, 1.0)), abHash(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  void main() {
    // vUv.y: 0 = nozzle throat, 1 = tapered supersonic tip
    float t = clamp(vUv.y, 0.0, 1.0);
    float facing = abs(vNormalView.z);
    // Soft centerline falloff on inner core so Mach diamonds read as solid glowing cones, NOT hollow donut rings!
    float radialCore = uIsOuter > 0.5
      ? mix(0.45, 1.0, pow(facing, 0.72))
      : pow(facing, 1.35);

    // High-speed turbulent exhaust shear flow
    float flow = abNoise(vec2(vUv.x * 7.0, t * 8.0 - uTime * 28.0)) * 0.6
               + abNoise(vec2(vUv.x * 14.0 + 2.3, t * 18.0 - uTime * 46.0)) * 0.4;
    float flicker = 0.90 + 0.10 * sin(uTime * 68.0 + t * 21.0) * cos(uTime * 41.0 - t * 11.0);

    // Smooth supersonic Mach shock diamond pulses along exhaust centerline
    float wave = cos((t * 10.5 - uTime * 7.2) * 3.14159265);
    float diamond = pow(max(0.0, wave), 3.4) * smoothstep(0.02, 0.14, t) * smoothstep(0.92, 0.24, t);
    float env = smoothstep(0.0, 0.06, t) * pow(max(0.0, 1.0 - t), uIsOuter > 0.5 ? 1.25 : 1.45);
    float abGate = smoothstep(0.16, 0.46, uIntensity);

    float igniteBoost = 1.0 + clamp(uIgnition, 0.0, 1.0) * 1.15;
    vec3 col;
    float alpha;
    if (uIsOuter > 0.5) {
      // Outer roaring fiery amber-orange -> deep crimson shear flame (NormalBlending so blue sky/water never washes it out!)
      vec3 oRoot = vec3(1.0, 0.50, 0.08);
      vec3 oMid = vec3(1.0, 0.24, 0.02);
      vec3 oTail = vec3(0.68, 0.07, 0.01);
      col = mix(oRoot, oMid, smoothstep(0.0, 0.38, t));
      col = mix(col, oTail, smoothstep(0.38, 0.94, t));
      col *= (0.86 + flow * 0.44) * flicker;
      float hdrOuter = (1.15 + abGate * 0.52) * igniteBoost;
      alpha = env * (0.48 + flow * 0.42) * radialCore * (0.06 + abGate * 0.94) * flicker;
      gl_FragColor = vec4(col * hdrOuter, clamp(alpha, 0.0, 0.92));
    } else {
      // Inner core: fiery orange-gold turbine throat -> subtle violet-sapphire rim -> HDR amber-cream shock diamonds
      vec3 iRoot = vec3(1.0, 0.56, 0.10);
      vec3 iBlue = vec3(0.28, 0.32, 0.92);
      vec3 iDiamond = vec3(1.0, 0.68, 0.20);
      vec3 iTip = vec3(1.0, 0.26, 0.03);
      col = mix(iRoot, iBlue, smoothstep(0.02, 0.18, t) * 0.32);
      col = mix(col, iTip, smoothstep(0.24, 0.76, t));
      col = mix(col, iDiamond, diamond * 0.90);
      float hdrInner = (0.88 + diamond * 1.45 + abGate * 0.38) * igniteBoost;
      alpha = (env * 0.52 + diamond * 0.80) * radialCore * (0.05 + abGate * 0.95) * flicker;
      gl_FragColor = vec4(col * hdrInner, clamp(alpha, 0.0, 0.96));
    }
  }
`;

export const VORTEX_RIBBON_VERTEX_SHADER = /* glsl */ `
  attribute float aAge;
  varying float vAge;
  varying float vSide;
  varying float vU;
  void main() {
    vAge = aAge;
    vSide = uv.y;
    vU = uv.x;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const VORTEX_RIBBON_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uTime;
  varying float vAge;
  varying float vSide;
  varying float vU;

  float vHash(vec2 p) {
    return fract(sin(dot(p, vec2(41.7, 289.3))) * 43758.5453);
  }

  float vNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(vHash(i), vHash(i + vec2(1.0, 0.0)), f.x),
      mix(vHash(i + vec2(0.0, 1.0)), vHash(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  void main() {
    // Silky, feathery aerodynamic wingtip vortex ribbons with organic scrolling breakup
    float warp = vNoise(vec2(vAge * 7.5 - uTime * 2.8, vSide * 2.5)) * 0.20 - 0.10;
    float side = clamp(vSide + warp * (0.20 + vAge * 1.15), 0.0, 1.0);

    float fbm = vNoise(vec2(vAge * 10.0 - uTime * 4.2, side * 5.2)) * 0.58
              + vNoise(vec2(vAge * 21.0 - uTime * 7.2 + 4.1, side * 10.0)) * 0.28
              + vNoise(vec2(vAge * 38.0 - uTime * 11.0 + 9.7, side * 16.0)) * 0.14;

    float along = pow(max(0.0, 1.0 - vAge), 1.35) * smoothstep(0.0, 0.04, vAge);
    float across = pow(max(0.0, sin(side * 3.14159265)), 1.55);
    float wisp = 0.42 + 0.58 * smoothstep(0.20 + vAge * 0.24, 0.78, fbm + (1.0 - vAge) * 0.22);

    float alpha = along * across * wisp * uOpacity;
    vec3 mistCol = mix(uColor * 0.92, vec3(1.0, 0.99, 0.97), fbm * 0.55);
    gl_FragColor = vec4(mistCol, clamp(alpha, 0.0, 0.78));
  }
`;

export const VAPOR_CONE_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying float vCamDist;
  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vCamDist = length(mvPos.xyz);
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

export const VAPOR_CONE_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uIntensity;
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying float vCamDist;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(41.1, 289.7))) * 43758.5453);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  void main() {
    // CylinderGeometry rotated -PI/2 puts apex at -Z (vUv.y = 1.0) and wide trailing skirt at +Z (vUv.y = 0.0)
    float leadingEdge = smoothstep(1.0, 0.84, vUv.y);
    float trailingEdge = smoothstep(0.0, 0.58, vUv.y);
    float radial = leadingEdge * trailingEdge;

    // Wispy airflow condensation streaks racing aft along the shock cone
    float streaks = vnoise(vec2(vUv.x * 18.0, vUv.y * 6.0 + uTime * 9.5)) * 0.65
                  + vnoise(vec2(vUv.x * 36.0 + 3.1, vUv.y * 12.0 + uTime * 16.0)) * 0.35;

    // True Fresnel / grazing view-angle falloff so the cone wraps the fuselage silhouette instead of flooding the frame
    float ndv = abs(vNormalView.z);
    float fresnel = pow(clamp(1.0 - ndv, 0.0, 1.0), 1.35);
    float viewFade = 0.10 + 1.18 * fresnel;

    // Prevent whiteout haze if the camera gets close to the cone surface
    float camFade = smoothstep(6.0, 14.0, vCamDist);

    float alpha = radial * (0.48 + streaks * 0.52) * viewFade * camFade * uIntensity * 0.82;
    vec3 col = mix(vec3(0.92, 0.96, 1.0), vec3(1.0, 0.94, 0.86), 0.14);
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.76));
  }
`;
