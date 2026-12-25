/**
 * Deterministic PRNG + Procedural Mountain Range + Coastal Bay +
 * Real Particle-Based Hydraulic Erosion simulation.
 *
 * The world layout places:
 *  - Rugged alpine coastal mountain range on the West / North-West (x < -180)
 *    carved with hydraulic erosion gullies & alluvial cones.
 *  - Wide ocean bay channel (x in [-180, 260]) spanned by the suspension bridge near z = -120.
 *  - Elevated coastal plateau on the East / South-East (x > 260, z in [-520, 420])
 *    hosting the Wave Function Collapse street grid and interior-mapped skyline.
 *  - Continuous distant mountain backdrop running smoothly into the horizon clipmap.
 */

export interface ErosionConfig {
  resolution: number; // grid width & height (power-of-two recommended, e.g. 128 or 256)
  worldSize: number; // meters spanned by the high-res heightmap
  droplets: number; // number of hydraulic erosion droplets
  maxLifetime: number; // max steps per droplet
  inertia: number;
  sedimentCapacityFactor: number;
  minSedimentCapacity: number;
  erodeSpeed: number;
  depositSpeed: number;
  evaporateSpeed: number;
  gravity: number;
  seed: number;
}

export interface TerrainHeightfield {
  resolution: number;
  worldSize: number;
  maxHeight: number;
  heights: Float32Array; // normalized [0, 1] scaled by maxHeight in meters
  initialHeights: Float32Array;
  erosionDelta: Float32Array; // negative where eroded, positive where deposited
  totalEroded: number;
  dropletsSimulated: number;
}

export const DEFAULT_EROSION_CONFIG: ErosionConfig = {
  resolution: 256,
  worldSize: 12288,
  droplets: 38000,
  maxLifetime: 56,
  inertia: 0.12,
  sedimentCapacityFactor: 4.5,
  minSedimentCapacity: 0.008,
  erodeSpeed: 0.34,
  depositSpeed: 0.32,
  evaporateSpeed: 0.025,
  gravity: 4.2,
  seed: 20261225,
};

export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2D(ix: number, iz: number, seed: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function valueNoise2D(x: number, z: number, seed = 42): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);

  const a = hash2D(ix, iz, seed);
  const b = hash2D(ix + 1, iz, seed);
  const c = hash2D(ix, iz + 1, seed);
  const d = hash2D(ix + 1, iz + 1, seed);

  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

export function fbm2D(x: number, z: number, octaves = 5, seed = 42): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2D(x * freq, z * freq, seed + i * 31);
    norm += amp;
    amp *= 0.5;
    freq *= 2.04;
  }
  return sum / norm;
}

export function ridgedFbm2D(x: number, z: number, octaves = 5, seed = 101): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let weight = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    let n = valueNoise2D(x * freq, z * freq, seed + i * 53);
    n = 1.0 - Math.abs(n * 2.0 - 1.0);
    n = n * n * weight;
    weight = Math.max(0.2, Math.min(1, n * 1.8));
    sum += n * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.07;
  }
  return sum / norm;
}

/** City plateau center & bounds (shared with WFC city placement & bridge landing). */
export const WORLD_LAYOUT = {
  waterLevel: 0,
  bridgeZ: -260,
  bridgeStartX: -340, // West mountain headland pier
  bridgeEndX: 340, // East city headland pier
  bridgeDeckY: 66,
  cityOriginX: 360,
  cityOriginZ: -560,
  cityCellSize: 64,
  cityGridSize: 9,
  cityBaseY: 16,
} as const;

export function baseTerrainMeters(wx: number, wz: number, seed = 20261225): number {
  // Coastal channel runs roughly along x = 0, widening gracefully toward +/-z
  const channelBend = Math.sin(wz * 0.0014) * 95 + Math.cos(wz * 0.0006) * 60;
  const localX = wx - channelBend;

  // Keep bridge abutments strictly anchored near bridgeZ
  const bridgeProximity = Math.exp(-Math.pow((wz - WORLD_LAYOUT.bridgeZ) / 260, 2));
  const effLocalX = localX * (1 - bridgeProximity * 0.6) + wx * (bridgeProximity * 0.6);

  // West peninsula / dramatic coastal mountain wall
  const westMask = smoothstep(-140, -520, effLocalX);
  // East city peninsula rising cleanly to flat shelf then sweeping inland hills
  const eastCoast = smoothstep(190, 360, effLocalX);

  // Flat plateau mask reserved for the WFC city district
  const cityMinX = WORLD_LAYOUT.cityOriginX - 45;
  const cityMaxX = WORLD_LAYOUT.cityOriginX + WORLD_LAYOUT.cityGridSize * WORLD_LAYOUT.cityCellSize + 80;
  const cityMinZ = WORLD_LAYOUT.cityOriginZ - 45;
  const cityMaxZ = WORLD_LAYOUT.cityOriginZ + WORLD_LAYOUT.cityGridSize * WORLD_LAYOUT.cityCellSize + 80;

  const inCityX = smoothstep(cityMinX - 80, cityMinX + 20, wx) * (1 - smoothstep(cityMaxX - 20, cityMaxX + 120, wx));
  const inCityZ = smoothstep(cityMinZ - 80, cityMinZ + 20, wz) * (1 - smoothstep(cityMaxZ - 20, cityMaxZ + 120, wz));
  const cityFlatMask = inCityX * inCityZ;

  // Expansive distant mountain ring enclosing the 12.2km tactical dogfight theater
  const dist = Math.hypot(wx, wz);
  const farRing = smoothstep(3200, 5800, dist);
  const bayOpenSouth = 1 - smoothstep(1200, 4200, wz) * (1 - smoothstep(680, 2900, Math.abs(wx - 80)));

  // Alpine peaks using ridged fBm + macro cones spanning core & extended theater sectors
  const ridge = ridgedFbm2D(wx * 0.00088, wz * 0.00088, 5, seed + 17);
  const detail = fbm2D(wx * 0.0027, wz * 0.0027, 4, seed + 91);
  const coneCluster =
    Math.exp(-Math.pow((wx + 860) / 480, 2) - Math.pow((wz + 580) / 480, 2)) * 1.15 +
    Math.exp(-Math.pow((wx + 740) / 420, 2) - Math.pow((wz - 190) / 380, 2)) * 0.92 +
    Math.exp(-Math.pow((wx + 1220) / 620, 2) - Math.pow((wz + 80) / 560, 2)) * 1.32 +
    Math.exp(-Math.pow((wx - 1280) / 560, 2) - Math.pow((wz + 760) / 480, 2)) * 1.05 +
    Math.exp(-Math.pow((wx + 240) / 650, 2) - Math.pow((wz + 1250) / 520, 2)) * 1.25 +
    // Extended outer 12km theater alpine ridges
    Math.exp(-Math.pow((wx + 2650) / 920, 2) - Math.pow((wz + 1750) / 820, 2)) * 1.48 +
    Math.exp(-Math.pow((wx - 2850) / 920, 2) - Math.pow((wz + 1950) / 820, 2)) * 1.42 +
    Math.exp(-Math.pow((wx + 3150) / 1080, 2) - Math.pow((wz - 1200) / 960, 2)) * 1.38 +
    Math.exp(-Math.pow((wx - 3250) / 980, 2) - Math.pow((wz - 1100) / 880, 2)) * 1.32 +
    Math.exp(-Math.pow((wx + 220) / 1200, 2) - Math.pow((wz + 3850) / 920, 2)) * 1.60 +
    Math.exp(-Math.pow((wx + 4200) / 1250, 2) - Math.pow((wz + 2800) / 1100, 2)) * 1.55 +
    Math.exp(-Math.pow((wx - 4300) / 1250, 2) - Math.pow((wz + 2600) / 1100, 2)) * 1.52;

  const westHeight = westMask * (26 + ridge * 410 + detail * 68 + coneCluster * 180);
  const eastHillsMask = smoothstep(cityMaxX - 10, cityMaxX + 420, wx) + smoothstep(cityMinZ + 10, cityMinZ - 380, wz) * eastCoast;
  const eastHeight =
    eastCoast * WORLD_LAYOUT.cityBaseY +
    Math.min(1, eastHillsMask) * (ridge * 320 + detail * 64 + coneCluster * 120);

  const farHeight = farRing * bayOpenSouth * (120 + ridge * 490 + detail * 95);

  // Bridge headland piers on both sides of the strait for crisp grounding
  const westHeadland =
    Math.exp(-Math.pow((wx - WORLD_LAYOUT.bridgeStartX) / 95, 2) - Math.pow((wz - WORLD_LAYOUT.bridgeZ) / 140, 2)) * 26;
  const eastHeadland =
    Math.exp(-Math.pow((wx - WORLD_LAYOUT.bridgeEndX) / 110, 2) - Math.pow((wz - WORLD_LAYOUT.bridgeZ) / 150, 2)) * 20;

  let h = Math.max(westHeight, eastHeight, farHeight, westHeadland, eastHeadland) - 4;

  // Gently blend city district to exact flat elevation
  h = h * (1 - cityFlatMask) + WORLD_LAYOUT.cityBaseY * cityFlatMask;

  // Keep the strait & wide outer bay channel navigable water
  const straitClear =
    (1 - smoothstep(165, 340, Math.abs(wx))) *
    (1 - cityFlatMask) *
    smoothstep(-3800, -1400, wz) *
    (1 - smoothstep(3600, 5600, wz));
  const underWater = Math.max(0, 1 - straitClear * 1.15);
  if (wx > WORLD_LAYOUT.bridgeStartX + 40 && wx < WORLD_LAYOUT.bridgeEndX - 40 && Math.abs(wz - WORLD_LAYOUT.bridgeZ) < 340) {
    h = Math.min(h, -12);
  } else {
    h = h * underWater + (-14) * (1 - underWater);
  }

  // Clamp floor
  return Math.max(-28, h);
}

/**
 * Compute height & gradient using bilinear interpolation on normalized [0..1] grid.
 */
function sampleHeightAndGradient(
  heights: Float32Array,
  res: number,
  x: number,
  y: number,
): { height: number; gx: number; gy: number } {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const u = x - xi;
  const v = y - yi;

  const idxNW = yi * res + xi;
  const hNW = heights[idxNW];
  const hNE = heights[idxNW + 1];
  const hSW = heights[idxNW + res];
  const hSE = heights[idxNW + res + 1];

  const gx = (hNE - hNW) * (1 - v) + (hSE - hSW) * v;
  const gy = (hSW - hNW) * (1 - u) + (hSE - hNE) * u;
  const height = hNW * (1 - u) * (1 - v) + hNE * u * (1 - v) + hSW * (1 - u) * v + hSE * u * v;
  return { height, gx, gy };
}

/**
 * Generate a heightfield and run real particle-based hydraulic erosion
 * carving gullies, ridges, and sediment cones into the mountain range.
 */
export function generateErodedTerrain(config: Partial<ErosionConfig> = {}): TerrainHeightfield {
  const cfg: ErosionConfig = { ...DEFAULT_EROSION_CONFIG, ...config };
  const { resolution: res, worldSize } = cfg;
  const count = res * res;
  const maxHeight = 620;
  const heights = new Float32Array(count);
  const initialHeights = new Float32Array(count);

  const half = worldSize * 0.5;
  for (let z = 0; z < res; z++) {
    const wz = (z / (res - 1)) * worldSize - half;
    for (let x = 0; x < res; x++) {
      const wx = (x / (res - 1)) * worldSize - half;
      const meters = baseTerrainMeters(wx, wz, cfg.seed);
      const norm = Math.max(0, Math.min(1, (meters + 28) / maxHeight));
      heights[z * res + x] = norm;
      initialHeights[z * res + x] = norm;
    }
  }

  // Track which cells are inside the flat city plateau so erosion doesn't wreck roads
  const protectedMask = new Uint8Array(count);
  const cityMinX = WORLD_LAYOUT.cityOriginX - 55;
  const cityMaxX = WORLD_LAYOUT.cityOriginX + WORLD_LAYOUT.cityGridSize * WORLD_LAYOUT.cityCellSize + 55;
  const cityMinZ = WORLD_LAYOUT.cityOriginZ - 55;
  const cityMaxZ = WORLD_LAYOUT.cityOriginZ + WORLD_LAYOUT.cityGridSize * WORLD_LAYOUT.cityCellSize + 55;
  for (let z = 0; z < res; z++) {
    const wz = (z / (res - 1)) * worldSize - half;
    for (let x = 0; x < res; x++) {
      const wx = (x / (res - 1)) * worldSize - half;
      if (wx >= cityMinX && wx <= cityMaxX && wz >= cityMinZ && wz <= cityMaxZ) {
        protectedMask[z * res + x] = 1;
      }
      // Also protect bridge abutment zones
      if (Math.abs(wz - WORLD_LAYOUT.bridgeZ) < 60 && Math.abs(wx) < 390) {
        protectedMask[z * res + x] = 1;
      }
    }
  }

  const rng = createRng(cfg.seed + 777);
  const brushRadius = 2;
  let totalEroded = 0;

  // Precompute erosion brush offsets for smooth alluvial gullies
  const brushOffsets: Array<{ dx: number; dy: number; w: number }> = [];
  let weightSum = 0;
  for (let dy = -brushRadius; dy <= brushRadius; dy++) {
    for (let dx = -brushRadius; dx <= brushRadius; dx++) {
      const d = Math.hypot(dx, dy);
      if (d <= brushRadius) {
        const w = Math.max(0, brushRadius - d);
        brushOffsets.push({ dx, dy, w });
        weightSum += w;
      }
    }
  }
  for (const b of brushOffsets) b.w /= weightSum;

  for (let d = 0; d < cfg.droplets; d++) {
    let posX = 2 + rng() * (res - 5);
    let posY = 2 + rng() * (res - 5);

    const startIdx = Math.floor(posY) * res + Math.floor(posX);
    if (heights[startIdx] < 0.08 || protectedMask[startIdx]) continue;

    let dirX = 0;
    let dirY = 0;
    let speed = 1;
    let water = 1;
    let sediment = 0;

    for (let step = 0; step < cfg.maxLifetime; step++) {
      const nodeX = Math.floor(posX);
      const nodeY = Math.floor(posY);
      if (nodeX < brushRadius || nodeX >= res - brushRadius - 1 || nodeY < brushRadius || nodeY >= res - brushRadius - 1) {
        break;
      }
      const cellIdx = nodeY * res + nodeX;
      if (protectedMask[cellIdx]) break;

      const cellOffsetX = posX - nodeX;
      const cellOffsetY = posY - nodeY;
      const hg = sampleHeightAndGradient(heights, res, posX, posY);

      dirX = dirX * cfg.inertia - hg.gx * (1 - cfg.inertia);
      dirY = dirY * cfg.inertia - hg.gy * (1 - cfg.inertia);
      const len = Math.hypot(dirX, dirY);
      if (len < 1e-6) {
        const ang = rng() * Math.PI * 2;
        dirX = Math.cos(ang);
        dirY = Math.sin(ang);
      } else {
        dirX /= len;
        dirY /= len;
      }

      posX += dirX;
      posY += dirY;
      if (posX < 2 || posX >= res - 3 || posY < 2 || posY >= res - 3) break;

      const newHg = sampleHeightAndGradient(heights, res, posX, posY);
      const deltaHeight = newHg.height - hg.height;
      const sedimentCapacity = Math.max(
        -deltaHeight * speed * water * cfg.sedimentCapacityFactor,
        cfg.minSedimentCapacity,
      );

      if (sediment > sedimentCapacity || deltaHeight > 0) {
        const amountToDeposit =
          deltaHeight > 0
            ? Math.min(deltaHeight, sediment)
            : (sediment - sedimentCapacity) * cfg.depositSpeed;
        sediment -= amountToDeposit;

        // Bilinear deposit at previous cell
        heights[cellIdx] += amountToDeposit * (1 - cellOffsetX) * (1 - cellOffsetY);
        heights[cellIdx + 1] += amountToDeposit * cellOffsetX * (1 - cellOffsetY);
        heights[cellIdx + res] += amountToDeposit * (1 - cellOffsetX) * cellOffsetY;
        heights[cellIdx + res + 1] += amountToDeposit * cellOffsetX * cellOffsetY;
      } else {
        const amountToErode = Math.min((sedimentCapacity - sediment) * cfg.erodeSpeed, -deltaHeight * 0.99);
        if (amountToErode > 0) {
          for (const b of brushOffsets) {
            const idx = (nodeY + b.dy) * res + (nodeX + b.dx);
            if (protectedMask[idx]) continue;
            const delta = Math.min(heights[idx], amountToErode * b.w);
            heights[idx] -= delta;
            sediment += delta;
            totalEroded += delta;
          }
        }
      }

      speed = Math.sqrt(Math.max(0.05, speed * speed + Math.max(-deltaHeight, -0.01) * cfg.gravity));
      water *= 1 - cfg.evaporateSpeed;
      if (water < 0.02 || heights[Math.floor(posY) * res + Math.floor(posX)] < 0.045) break;
    }
  }

  // Clamp normalized range and compute delta
  const erosionDelta = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    heights[i] = Math.max(0, Math.min(1, heights[i]));
    erosionDelta[i] = heights[i] - initialHeights[i];
  }

  return {
    resolution: res,
    worldSize,
    maxHeight,
    heights,
    initialHeights,
    erosionDelta,
    totalEroded,
    dropletsSimulated: cfg.droplets,
  };
}

/**
 * Sample terrain height in world meters.
 * Inside the high-res eroded heightfield: smooth bilinear interpolation.
 * Outside the heightfield: continuous analytic procedural extension so geometry clipmaps
 * never hit a hard edge and run seamlessly to the horizon.
 */
export function sampleTerrainHeightMeters(
  field: TerrainHeightfield,
  wx: number,
  wz: number,
  seed = DEFAULT_EROSION_CONFIG.seed,
): number {
  const half = field.worldSize * 0.5;
  const u = (wx + half) / field.worldSize;
  const v = (wz + half) / field.worldSize;

  if (u > 0.04 && u < 0.96 && v > 0.04 && v < 0.96) {
    const gx = u * (field.resolution - 1);
    const gz = v * (field.resolution - 1);
    const { height } = sampleHeightAndGradient(field.heights, field.resolution, gx, gz);
    return height * field.maxHeight - 28;
  }

  // Smooth blend from eroded heightfield edge into infinite analytic range
  const analytic = baseTerrainMeters(wx, wz, seed);
  if (u <= 0 || u >= 1 || v <= 0 || v >= 1) {
    return analytic;
  }
  const gx = Math.max(0, Math.min(field.resolution - 2.001, u * (field.resolution - 1)));
  const gz = Math.max(0, Math.min(field.resolution - 2.001, v * (field.resolution - 1)));
  const { height } = sampleHeightAndGradient(field.heights, field.resolution, gx, gz);
  const eroded = height * field.maxHeight - 28;
  const edgeDist = Math.min(u, 1 - u, v, 1 - v);
  const blend = smoothstep(0.0, 0.04, edgeDist);
  return analytic * (1 - blend) + eroded * blend;
}

export function sampleTerrainNormal(
  field: TerrainHeightfield,
  wx: number,
  wz: number,
  eps = 6,
): { x: number; y: number; z: number } {
  const hL = sampleTerrainHeightMeters(field, wx - eps, wz);
  const hR = sampleTerrainHeightMeters(field, wx + eps, wz);
  const hD = sampleTerrainHeightMeters(field, wx, wz - eps);
  const hU = sampleTerrainHeightMeters(field, wx, wz + eps);
  const nx = hL - hR;
  const ny = 2 * eps;
  const nz = hD - hU;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { x: nx / len, y: ny / len, z: nz / len };
}
