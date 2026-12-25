/**
 * Zero-404 procedural PBR texture library for Mach Horizon.
 *
 * Generates full PBR map sets (albedo, tangent-space normal, roughness, metalness, AO)
 * with explicit color spaces:
 *  - Color / albedo / sprite maps: THREE.SRGBColorSpace
 *  - Data maps (normal, roughness, metalness, AO): THREE.NoColorSpace (linear)
 *
 * Features:
 *  - Configurable resolution up to 4K (4096×4096 on hardware GPUs for the hero airframe,
 *    scaled cleanly on software WebGL for responsive container startup).
 *  - Tileable multi-octave high-frequency fBm value noise heightfields.
 *  - Discrete Laplacian curvature/cavity weathering masks (convex edges expose brighter,
 *    smoother bare metal; concave seams/crevices accumulate darker grime, soot & AO).
 *  - Sobel central-difference tangent-space normal map synthesis paired with `computeTangents()`.
 */

import * as THREE from 'three';

let _maxPbrRes = 2048;
let _maxAnisotropy = 4;

/** Configures maximum procedural PBR texture resolution (clamped safely to power-of-two range). */
export function configurePbrResolution(maxResolution: number): void {
  _maxPbrRes = Math.max(256, Math.min(4096, Math.floor(maxResolution)));
}

/** Configures hardware anisotropic filtering applied to all generated PBR textures. */
export function setTextureMaxAnisotropy(anisotropy: number): void {
  _maxAnisotropy = Math.max(1, Math.min(16, Math.floor(anisotropy)));
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

/**
 * Generates a seamlessly tileable multi-octave fBm heightfield in [0..1] using periodic lattice hashing.
 */
function generateTileableFbm(size: number, basePeriod: number, octaves: number, seed: number): Float32Array {
  const out = new Float32Array(size * size);
  const hash = (ix: number, iy: number, period: number, octSeed: number): number => {
    const x = ((ix % period) + period) % period;
    const y = ((iy % period) + period) % period;
    let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(octSeed, 1442695041);
    h = (h ^ (h >>> 13)) >>> 0;
    h = Math.imul(h, 1274126177) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };

  let amp = 0.5;
  let norm = 0;
  let period = basePeriod;

  for (let o = 0; o < octaves; o++) {
    const octSeed = seed + o * 97;
    const freq = period / size;
    for (let y = 0; y < size; y++) {
      const fy = y * freq;
      const y0 = Math.floor(fy);
      const ty = fy - y0;
      const sy = ty * ty * (3 - 2 * ty);
      const row = y * size;
      for (let x = 0; x < size; x++) {
        const fx = x * freq;
        const x0 = Math.floor(fx);
        const tx = fx - x0;
        const sx = tx * tx * (3 - 2 * tx);

        const a = hash(x0, y0, period, octSeed);
        const b = hash(x0 + 1, y0, period, octSeed);
        const c = hash(x0, y0 + 1, period, octSeed);
        const d = hash(x0 + 1, y0 + 1, period, octSeed);
        const v = (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
        out[row + x] += v * amp;
      }
    }
    norm += amp;
    amp *= 0.5;
    period *= 2;
  }

  const inv = 1 / Math.max(1e-6, norm);
  for (let i = 0; i < out.length; i++) out[i] *= inv;
  return out;
}

/**
 * Computes discrete Laplacian curvature from a tileable heightfield:
 *   positive (> 0.5) => convex crest / raised edge (paint wear & bare metal exposure)
 *   negative (< 0.5) => concave pit / recessed seam (grime, soot, oil & ambient occlusion)
 */
function computeCurvatureMask(height: Float32Array, size: number, gain = 5.2): Float32Array {
  const curv = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const yU = ((y - 1 + size) % size) * size;
    const yD = ((y + 1) % size) * size;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const xL = (x - 1 + size) % size;
      const xR = (x + 1) % size;
      const c = height[row + x];
      const avg = (height[row + xL] + height[row + xR] + height[yU + x] + height[yD + x]) * 0.25;
      const val = 0.5 + (c - avg) * gain;
      curv[row + x] = val < 0 ? 0 : val > 1 ? 1 : val;
    }
  }
  return curv;
}

/**
 * Bakes a seamless tangent-space normal map Canvas from a tileable heightfield using Sobel differences.
 */
function bakeNormalCanvasFromHeight(height: Float32Array, size: number, strength: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    const yU = ((y - 1 + size) % size) * size;
    const yD = ((y + 1) % size) * size;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const xL = (x - 1 + size) % size;
      const xR = (x + 1) % size;

      const tl = height[yU + xL];
      const t = height[yU + x];
      const tr = height[yU + xR];
      const l = height[row + xL];
      const r = height[row + xR];
      const bl = height[yD + xL];
      const b = height[yD + x];
      const br = height[yD + xR];

      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);
      const nx = -dx * strength;
      const ny = dy * strength;
      const nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);

      const idx = (row + x) * 4;
      data[idx] = clampByte((nx * invLen * 0.5 + 0.5) * 255);
      data[idx + 1] = clampByte((ny * invLen * 0.5 + 0.5) * 255);
      data[idx + 2] = clampByte((nz * invLen * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  colorSpace: THREE.ColorSpace,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = colorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = _maxAnisotropy;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function createCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return [c, c.getContext('2d')!];
}

export interface JetPbrTextures {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  metalnessMap: THREE.CanvasTexture;
  aoMap: THREE.CanvasTexture;
  dispose(): void;
}

/**
 * Generates high-resolution aerospace PBR texture maps (up to 4K for the hero player jet on GPUs)
 * with multi-octave fBm surface micro-grain, brushed aluminum streaks, riveted panel seams,
 * curvature-based edge paint chipping (bare metal wear) & crevice grime/soot darkening.
 */
export function createJetPbrTextures(
  baseHex: string,
  secondaryHex: string,
  accentHex: string,
  seed = 101,
  isHero = false,
): JetPbrTextures {
  const targetSize = isHero ? _maxPbrRes : Math.min(_maxPbrRes, 1024);
  const fieldSize = Math.min(512, targetSize); // fast seamless multi-octave base field
  const rand = seededRand(seed);
  const [bR, bG, bB] = parseHexRgb(baseHex);
  const [sR, sG, sB] = parseHexRgb(secondaryHex);
  void accentHex;

  // 1. Multi-octave high-frequency fBm heightfield + curvature mask + panel bump synthesis
  const macroFbm = generateTileableFbm(fieldSize, 4, 4, seed);
  const microFbm = generateTileableFbm(fieldSize, 16, 4, seed + 517);
  const height = new Float32Array(fieldSize * fieldSize);

  const gridPanels = 8;
  const panelCell = fieldSize / gridPanels;

  for (let y = 0; y < fieldSize; y++) {
    const py = y % panelCell;
    const distEdgeY = Math.min(py, panelCell - py);
    const row = y * fieldSize;
    for (let x = 0; x < fieldSize; x++) {
      const px = x % panelCell;
      const distEdgeX = Math.min(px, panelCell - px);
      const distEdge = Math.min(distEdgeX, distEdgeY);

      // Slight panel oil-canning height offset per distinct sheet + brushed aluminum streaks
      const pid = Math.floor(y / panelCell) * gridPanels + Math.floor(x / panelCell);
      const sheetOffset = ((Math.sin(pid * 12.9898 + seed) * 43758.5453) % 1) * 0.04;
      const brushGrain = Math.sin(x * 0.85 + microFbm[row + x] * 6.0) * 0.015;

      // Recessed panel seam groove + tiny raised lip right outside seam
      let seam = 0;
      if (distEdge < 1.35) seam = -0.34;
      else if (distEdge < 2.8) seam = 0.09;

      height[row + x] = 0.5 + (macroFbm[row + x] - 0.5) * 0.16 + (microFbm[row + x] - 0.5) * 0.14 + sheetOffset + brushGrain + seam;
    }
  }

  const curv = computeCurvatureMask(height, fieldSize, 6.2);
  const baseNormalCanvas = bakeNormalCanvasFromHeight(height, fieldSize, 2.35);

  // Bake curvature-driven weathering into base albedo, roughness, metalness, and AO fields
  const [baseAlbedoC, baCtx] = createCanvas(fieldSize);
  const [baseRoughC, brCtx] = createCanvas(fieldSize);
  const [baseMetalC, bmCtx] = createCanvas(fieldSize);
  const [baseAoC, baoCtx] = createCanvas(fieldSize);

  const aImg = baCtx.createImageData(fieldSize, fieldSize);
  const rImg = brCtx.createImageData(fieldSize, fieldSize);
  const mImg = bmCtx.createImageData(fieldSize, fieldSize);
  const oImg = baoCtx.createImageData(fieldSize, fieldSize);

  for (let i = 0; i < fieldSize * fieldSize; i++) {
    const k = curv[i]; // < 0.5 crevice grime, > 0.5 convex bare-metal wear
    const wear = Math.max(0, (k - 0.56) * 2.3);
    const grime = Math.max(0, (0.48 - k) * 2.4);
    const camo = macroFbm[i] > 0.54 ? 0.34 : 0.0;
    const micro = (microFbm[i] - 0.5) * 0.14;

    // Two-tone tactical skin + bare brushed aluminum wear + dark exhaust/oil crevice grime
    let r = bR + (sR - bR) * camo + micro * 42;
    let g = bG + (sG - bG) * camo + micro * 42;
    let b = bB + (sB - bB) * camo + micro * 42;

    // Convex edges: brighter bare titanium/aluminum highlight
    r = r + (208 - r) * wear * 0.42;
    g = g + (214 - g) * wear * 0.42;
    b = b + (222 - b) * wear * 0.42;

    // Concave seams & pits: dark soot/oil weathering
    const darken = 1.0 - grime * 0.52;
    r *= darken;
    g *= darken;
    b *= darken;

    // Roughness (linear): bare worn metal ~0.20, painted skin ~0.36–0.46, grime/soot ~0.78
    const rough = Math.min(0.92, Math.max(0.16, 0.38 + micro * 0.55 - wear * 0.18 + grime * 0.38));
    // Metalness (linear): painted stealth metallic skin ~0.74, bare worn edges ~0.96, grime ~0.28
    const metal = Math.min(0.98, Math.max(0.22, 0.78 + wear * 0.18 - grime * 0.46));
    // Ambient occlusion (linear): crisp crevice darkening inside panel seams
    const ao = Math.min(1.0, Math.max(0.32, 1.0 - grime * 0.58));

    const idx = i * 4;
    aImg.data[idx] = clampByte(r);
    aImg.data[idx + 1] = clampByte(g);
    aImg.data[idx + 2] = clampByte(b);
    aImg.data[idx + 3] = 255;

    const rB = clampByte(rough * 255);
    rImg.data[idx] = rB;
    rImg.data[idx + 1] = rB;
    rImg.data[idx + 2] = rB;
    rImg.data[idx + 3] = 255;

    const mB = clampByte(metal * 255);
    mImg.data[idx] = mB;
    mImg.data[idx + 1] = mB;
    mImg.data[idx + 2] = mB;
    mImg.data[idx + 3] = 255;

    const oB = clampByte(ao * 255);
    oImg.data[idx] = oB;
    oImg.data[idx + 1] = oB;
    oImg.data[idx + 2] = oB;
    oImg.data[idx + 3] = 255;
  }

  baCtx.putImageData(aImg, 0, 0);
  brCtx.putImageData(rImg, 0, 0);
  bmCtx.putImageData(mImg, 0, 0);
  baoCtx.putImageData(oImg, 0, 0);

  // 2. Upscale cleanly to targetSize (up to 4K 4096×4096!) & layer razor-sharp vector rivets, seams, hatches & streaks
  const [albedoC, aCtx] = createCanvas(targetSize);
  const [normalC, nCtx] = createCanvas(targetSize);
  const [roughC, rCtx] = createCanvas(targetSize);
  const [metalC, mCtx] = createCanvas(targetSize);
  const [aoC, oCtx] = createCanvas(targetSize);

  for (const [ctx, src] of [
    [aCtx, baseAlbedoC],
    [nCtx, baseNormalCanvas],
    [rCtx, baseRoughC],
    [mCtx, baseMetalC],
    [oCtx, baseAoC],
  ] as const) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, targetSize, targetSize);
  }

  const scale = targetSize / 512;
  const step = targetSize / gridPanels;

  // Razor-sharp full-res panel seams + curvature wear edge highlights
  const seamW = Math.max(1.2, 1.3 * scale);
  aCtx.strokeStyle = 'rgba(14, 18, 24, 0.56)';
  aCtx.lineWidth = seamW;
  rCtx.strokeStyle = '#c8c8c8';
  rCtx.lineWidth = seamW * 1.4;
  mCtx.strokeStyle = '#484848';
  mCtx.lineWidth = seamW * 1.2;
  oCtx.strokeStyle = '#5c5c5c';
  oCtx.lineWidth = seamW * 1.8;

  for (let i = 0; i <= gridPanels; i++) {
    const p = i * step;
    for (const ctx of [aCtx, rCtx, mCtx, oCtx]) {
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, targetSize);
      ctx.moveTo(0, p);
      ctx.lineTo(targetSize, p);
      ctx.stroke();
    }
    // Thin bright brushed-metal wear lip beside seams
    aCtx.strokeStyle = 'rgba(226, 232, 240, 0.22)';
    aCtx.lineWidth = Math.max(1, 0.9 * scale);
    aCtx.beginPath();
    aCtx.moveTo(p + seamW * 1.25, 0);
    aCtx.lineTo(p + seamW * 1.25, targetSize);
    aCtx.moveTo(0, p + seamW * 1.25);
    aCtx.lineTo(targetSize, p + seamW * 1.25);
    aCtx.stroke();
    aCtx.strokeStyle = 'rgba(14, 18, 24, 0.56)';
    aCtx.lineWidth = seamW;
  }

  // Dual-row flush aerospace fasteners / rivets baked into albedo, normal, roughness & metalness
  const rivetStep = Math.max(8, 12 * scale);
  const rivetOff = Math.max(4, 6 * scale);
  const rivetRad = Math.max(0.9, 1.15 * scale);
  for (let y = 0; y < targetSize; y += step) {
    for (let x = rivetOff; x < targetSize; x += rivetStep) {
      for (const ry of [y + rivetOff, y + step - rivetOff]) {
        aCtx.fillStyle = 'rgba(18, 22, 28, 0.42)';
        aCtx.beginPath();
        aCtx.arc(x, ry, rivetRad, 0, Math.PI * 2);
        aCtx.fill();

        // Bare metallic rivet head gleam
        mCtx.fillStyle = '#f2f2f2';
        mCtx.beginPath();
        mCtx.arc(x, ry, rivetRad * 0.9, 0, Math.PI * 2);
        mCtx.fill();

        rCtx.fillStyle = '#383838';
        rCtx.beginPath();
        rCtx.arc(x, ry, rivetRad * 0.9, 0, Math.PI * 2);
        rCtx.fill();

        // Subtle concave ring in normal map (tiny bluish dimple tint)
        nCtx.fillStyle = 'rgb(128, 112, 248)';
        nCtx.beginPath();
        nCtx.arc(x, ry, rivetRad * 1.15, 0, Math.PI * 2);
        nCtx.fill();
      }
    }
  }

  // Inspection hatches & access panels
  aCtx.strokeStyle = 'rgba(18, 22, 28, 0.48)';
  aCtx.lineWidth = Math.max(1, 1.1 * scale);
  for (let i = 0; i < 14; i++) {
    const hx = Math.floor(rand() * gridPanels) * step + step * 0.22;
    const hy = Math.floor(rand() * gridPanels) * step + step * 0.26;
    const hw = step * (0.28 + rand() * 0.22);
    const hh = step * (0.24 + rand() * 0.18);
    aCtx.strokeRect(hx, hy, hw, hh);
    oCtx.strokeRect(hx, hy, hw, hh);
    // Subtle lighter worn hatch edge
    rCtx.strokeStyle = '#606060';
    rCtx.strokeRect(hx, hy, hw, hh);
  }

  // High-frequency aerodynamic airflow oil/hydraulic streaks across panel boundaries
  const streakCount = isHero ? 180 : 95;
  for (let i = 0; i < streakCount; i++) {
    const sx = rand() * targetSize;
    const sy = rand() * targetSize;
    const len = (24 + rand() * 72) * scale;
    const sw = (0.9 + rand() * 2.6) * scale;
    const aGrad = aCtx.createLinearGradient(sx, sy, sx, sy + len);
    aGrad.addColorStop(0, 'rgba(20, 22, 26, 0.22)');
    aGrad.addColorStop(1, 'rgba(20, 22, 26, 0)');
    aCtx.fillStyle = aGrad;
    aCtx.fillRect(sx, sy, sw, len);

    const rGrad = rCtx.createLinearGradient(sx, sy, sx, sy + len);
    rGrad.addColorStop(0, 'rgba(218, 218, 218, 0.36)');
    rGrad.addColorStop(1, 'rgba(218, 218, 218, 0)');
    rCtx.fillStyle = rGrad;
    rCtx.fillRect(sx, sy, sw * 1.4, len);
  }

  // Subtle brushed directional streaks aligned along flight axis (supports anodized/anisotropic sheen)
  aCtx.fillStyle = 'rgba(255, 255, 255, 0.035)';
  const brushCount = isHero ? 650 : 220;
  for (let i = 0; i < brushCount; i++) {
    aCtx.fillRect(rand() * targetSize, rand() * targetSize, Math.max(0.8, 0.8 * scale), (22 + rand() * 68) * scale);
  }

  // Explicit Color Spaces (Step 5): Albedo = SRGBColorSpace, Data Maps = NoColorSpace (linear)
  const map = finalizeTexture(albedoC, THREE.SRGBColorSpace);
  const normalMap = finalizeTexture(normalC, THREE.NoColorSpace);
  const roughnessMap = finalizeTexture(roughC, THREE.NoColorSpace);
  const metalnessMap = finalizeTexture(metalC, THREE.NoColorSpace);
  const aoMap = finalizeTexture(aoC, THREE.NoColorSpace);

  return {
    map,
    normalMap,
    roughnessMap,
    metalnessMap,
    aoMap,
    dispose() {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      metalnessMap.dispose();
      aoMap.dispose();
    },
  };
}

export interface StructuralPbrTextures {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  metalnessMap: THREE.CanvasTexture;
  aoMap: THREE.CanvasTexture;
  dispose(): void;
}

/**
 * Weathered International Orange riveted steel PBR texture set for the suspension bridge.
 */
export function createBridgeSteelTextures(): StructuralPbrTextures {
  const targetSize = Math.min(_maxPbrRes, 1024);
  const fieldSize = Math.min(512, targetSize);
  const rand = seededRand(409);

  const macro = generateTileableFbm(fieldSize, 4, 4, 409);
  const micro = generateTileableFbm(fieldSize, 16, 4, 811);
  const height = new Float32Array(fieldSize * fieldSize);
  const cell = fieldSize / 4;

  for (let y = 0; y < fieldSize; y++) {
    const py = y % cell;
    const dy = Math.min(py, cell - py);
    const row = y * fieldSize;
    for (let x = 0; x < fieldSize; x++) {
      const px = x % cell;
      const dx = Math.min(px, cell - px);
      const d = Math.min(dx, dy);
      const seam = d < 1.8 ? -0.36 : d < 3.5 ? 0.12 : 0;
      height[row + x] = 0.5 + (macro[row + x] - 0.5) * 0.24 + (micro[row + x] - 0.5) * 0.18 + seam;
    }
  }
  const curv = computeCurvatureMask(height, fieldSize, 6.0);
  const baseNormal = bakeNormalCanvasFromHeight(height, fieldSize, 2.8);

  const [bA, baCtx] = createCanvas(fieldSize);
  const [bR, brCtx] = createCanvas(fieldSize);
  const [bM, bmCtx] = createCanvas(fieldSize);
  const [bO, boCtx] = createCanvas(fieldSize);
  const aImg = baCtx.createImageData(fieldSize, fieldSize);
  const rImg = brCtx.createImageData(fieldSize, fieldSize);
  const mImg = bmCtx.createImageData(fieldSize, fieldSize);
  const oImg = boCtx.createImageData(fieldSize, fieldSize);

  for (let i = 0; i < fieldSize * fieldSize; i++) {
    const k = curv[i];
    const chip = Math.max(0, (k - 0.60) * 2.4);
    const rust = Math.max(0, (0.46 - k) * 2.2) * (0.4 + micro[i] * 0.8);
    const fade = (macro[i] - 0.5) * 0.22;

    // International Orange base + coastal salt fade + dark rust oxidation in crevices + steel chips on edges
    let r = 192 + fade * 48 + (98 - 192) * rust * 0.55 + (175 - 192) * chip * 0.45;
    let g = 66 + fade * 30 + (34 - 66) * rust * 0.55 + (178 - 66) * chip * 0.45;
    let b = 42 + fade * 20 + (22 - 42) * rust * 0.55 + (182 - 42) * chip * 0.45;

    const rough = Math.min(0.95, Math.max(0.24, 0.44 + rust * 0.42 - chip * 0.16 + (micro[i] - 0.5) * 0.18));
    const metal = Math.min(0.95, Math.max(0.18, 0.56 + chip * 0.36 - rust * 0.38));
    const ao = Math.min(1.0, Math.max(0.36, 1.0 - Math.max(0, (0.48 - k) * 2.0) * 0.52));

    const idx = i * 4;
    aImg.data[idx] = clampByte(r);
    aImg.data[idx + 1] = clampByte(g);
    aImg.data[idx + 2] = clampByte(b);
    aImg.data[idx + 3] = 255;
    const rb = clampByte(rough * 255);
    const mb = clampByte(metal * 255);
    const ob = clampByte(ao * 255);
    rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rb; rImg.data[idx + 3] = 255;
    mImg.data[idx] = mImg.data[idx + 1] = mImg.data[idx + 2] = mb; mImg.data[idx + 3] = 255;
    oImg.data[idx] = oImg.data[idx + 1] = oImg.data[idx + 2] = ob; oImg.data[idx + 3] = 255;
  }
  baCtx.putImageData(aImg, 0, 0);
  brCtx.putImageData(rImg, 0, 0);
  bmCtx.putImageData(mImg, 0, 0);
  boCtx.putImageData(oImg, 0, 0);

  const [albedoC, aCtx] = createCanvas(targetSize);
  const [normalC, nCtx] = createCanvas(targetSize);
  const [roughC, rCtx] = createCanvas(targetSize);
  const [metalC, mCtx] = createCanvas(targetSize);
  const [aoC, oCtx] = createCanvas(targetSize);

  for (const [ctx, src] of [
    [aCtx, bA],
    [nCtx, baseNormal],
    [rCtx, bR],
    [mCtx, bM],
    [oCtx, bO],
  ] as const) {
    ctx.drawImage(src, 0, 0, targetSize, targetSize);
  }

  // Heavy structural rivets & rain-drip oxidation streaks
  const scale = targetSize / 256;
  const plate = targetSize / 4;
  for (let i = 0; i < 65; i++) {
    const sx = rand() * targetSize;
    const sy = rand() * targetSize;
    const len = (18 + rand() * 58) * scale;
    const g = aCtx.createLinearGradient(sx, sy, sx, sy + len);
    g.addColorStop(0, 'rgba(72, 22, 12, 0.28)');
    g.addColorStop(1, 'rgba(72, 22, 12, 0)');
    aCtx.fillStyle = g;
    aCtx.fillRect(sx, sy, (2 + rand() * 4) * scale, len);
  }

  for (let y = 0; y < targetSize; y += plate) {
    for (let x = 6 * scale; x < targetSize; x += 12 * scale) {
      aCtx.fillStyle = 'rgba(62, 18, 12, 0.52)';
      aCtx.beginPath();
      aCtx.arc(x, y + 6 * scale, 1.8 * scale, 0, Math.PI * 2);
      aCtx.fill();
      nCtx.fillStyle = 'rgb(142, 142, 250)';
      nCtx.beginPath();
      nCtx.arc(x, y + 6 * scale, 1.8 * scale, 0, Math.PI * 2);
      nCtx.fill();
    }
  }

  const map = finalizeTexture(albedoC, THREE.SRGBColorSpace);
  const normalMap = finalizeTexture(normalC, THREE.NoColorSpace);
  const roughnessMap = finalizeTexture(roughC, THREE.NoColorSpace);
  const metalnessMap = finalizeTexture(metalC, THREE.NoColorSpace);
  const aoMap = finalizeTexture(aoC, THREE.NoColorSpace);

  return {
    map,
    normalMap,
    roughnessMap,
    metalnessMap,
    aoMap,
    dispose() {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      metalnessMap.dispose();
      aoMap.dispose();
    },
  };
}

/**
 * Weathered architectural concrete PBR texture set for bridge piers, seawall & skyscraper podiums.
 */
export function createConcreteTexture(): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  aoMap: THREE.CanvasTexture;
  dispose(): void;
} {
  const targetSize = Math.min(_maxPbrRes, 1024);
  const fieldSize = Math.min(512, targetSize);
  const rand = seededRand(812);

  const macro = generateTileableFbm(fieldSize, 4, 4, 812);
  const micro = generateTileableFbm(fieldSize, 20, 4, 1291);
  const height = new Float32Array(fieldSize * fieldSize);
  const cell = fieldSize / 4;

  for (let y = 0; y < fieldSize; y++) {
    const py = y % cell;
    const dy = Math.min(py, cell - py);
    const row = y * fieldSize;
    for (let x = 0; x < fieldSize; x++) {
      const px = x % cell;
      const dx = Math.min(px, cell - px);
      const seam = Math.min(dx, dy) < 1.6 ? -0.34 : 0;
      height[row + x] = 0.5 + (macro[row + x] - 0.5) * 0.28 + (micro[row + x] - 0.5) * 0.26 + seam;
    }
  }
  const curv = computeCurvatureMask(height, fieldSize, 5.4);
  const baseNormal = bakeNormalCanvasFromHeight(height, fieldSize, 2.5);

  const [bA, baCtx] = createCanvas(fieldSize);
  const [bR, brCtx] = createCanvas(fieldSize);
  const [bO, boCtx] = createCanvas(fieldSize);
  const aImg = baCtx.createImageData(fieldSize, fieldSize);
  const rImg = brCtx.createImageData(fieldSize, fieldSize);
  const oImg = boCtx.createImageData(fieldSize, fieldSize);

  for (let i = 0; i < fieldSize * fieldSize; i++) {
    const k = curv[i];
    const grime = Math.max(0, (0.48 - k) * 2.2);
    const aggregate = (micro[i] - 0.5) * 28 + (macro[i] - 0.5) * 26;
    const edgeLight = Math.max(0, (k - 0.58) * 2.0) * 22;
    const shade = (144 + aggregate + edgeLight) * (1.0 - grime * 0.42);
    const rough = Math.min(0.98, Math.max(0.68, 0.84 + grime * 0.14 + (micro[i] - 0.5) * 0.16));
    const ao = Math.min(1.0, Math.max(0.42, 1.0 - grime * 0.52));

    const idx = i * 4;
    aImg.data[idx] = clampByte(shade);
    aImg.data[idx + 1] = clampByte(shade * 1.01);
    aImg.data[idx + 2] = clampByte(shade * 1.02 - grime * 8);
    aImg.data[idx + 3] = 255;

    const rb = clampByte(rough * 255);
    const ob = clampByte(ao * 255);
    rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rb; rImg.data[idx + 3] = 255;
    oImg.data[idx] = oImg.data[idx + 1] = oImg.data[idx + 2] = ob; oImg.data[idx + 3] = 255;
  }
  baCtx.putImageData(aImg, 0, 0);
  brCtx.putImageData(rImg, 0, 0);
  boCtx.putImageData(oImg, 0, 0);

  const [albedoC, aCtx] = createCanvas(targetSize);
  const [normalC, nCtx] = createCanvas(targetSize);
  const [roughC, rCtx] = createCanvas(targetSize);
  const [aoC, oCtx] = createCanvas(targetSize);
  aCtx.drawImage(bA, 0, 0, targetSize, targetSize);
  nCtx.drawImage(baseNormal, 0, 0, targetSize, targetSize);
  rCtx.drawImage(bR, 0, 0, targetSize, targetSize);
  oCtx.drawImage(bO, 0, 0, targetSize, targetSize);

  // Subtle vertical rain leaching streaks
  const scale = targetSize / 256;
  for (let i = 0; i < 42; i++) {
    const sx = rand() * targetSize;
    const sy = rand() * targetSize;
    const len = (24 + rand() * 72) * scale;
    const g = aCtx.createLinearGradient(sx, sy, sx, sy + len);
    g.addColorStop(0, 'rgba(65, 70, 68, 0.22)');
    g.addColorStop(1, 'rgba(65, 70, 68, 0)');
    aCtx.fillStyle = g;
    aCtx.fillRect(sx, sy, (2 + rand() * 5) * scale, len);
  }

  const map = finalizeTexture(albedoC, THREE.SRGBColorSpace);
  const normalMap = finalizeTexture(normalC, THREE.NoColorSpace);
  const roughnessMap = finalizeTexture(roughC, THREE.NoColorSpace);
  const aoMap = finalizeTexture(aoC, THREE.NoColorSpace);

  return {
    map,
    normalMap,
    roughnessMap,
    aoMap,
    dispose() {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      aoMap.dispose();
    },
  };
}

/**
 * Helipad 'H' rooftop decal texture.
 */
export function createHelipadTexture(): THREE.CanvasTexture {
  const size = 512;
  const [canvas, ctx] = createCanvas(size);
  ctx.fillStyle = '#3b4046';
  ctx.fillRect(0, 0, size, size);

  const rand = seededRand(505);
  for (let i = 0; i < 380; i++) {
    const v = 50 + Math.floor(rand() * 24);
    ctx.fillStyle = `rgba(${v},${v + 2},${v + 4},0.35)`;
    ctx.fillRect(rand() * size, rand() * size, 3 + rand() * 8, 3 + rand() * 8);
  }

  ctx.strokeStyle = '#e6b23a';
  ctx.lineWidth = 20;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, 184, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = '#eef2f6';
  ctx.lineWidth = 32;
  ctx.beginPath();
  ctx.moveTo(176, 144);
  ctx.lineTo(176, 368);
  ctx.moveTo(336, 144);
  ctx.lineTo(336, 368);
  ctx.moveTo(176, 256);
  ctx.lineTo(336, 256);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = _maxAnisotropy;
  return tex;
}

/**
 * Soft billowing multi-lobe volumetric smoke / fireball / ocean-spray sprite texture.
 */
export function createSoftSmokeSpriteTexture(): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = createCanvas(size);
  ctx.clearRect(0, 0, size, size);

  const rand = seededRand(9901);
  for (let i = 0; i < 14; i++) {
    const angle = rand() * Math.PI * 2;
    const dist = rand() * 38;
    const cx = size * 0.5 + Math.cos(angle) * dist;
    const cy = size * 0.5 + Math.sin(angle) * dist;
    const rad = 52 + rand() * 44;
    const grad = ctx.createRadialGradient(cx, cy, rad * 0.08, cx, cy, rad);
    grad.addColorStop(0.0, 'rgba(255,255,255,0.42)');
    grad.addColorStop(0.42, 'rgba(248,248,250,0.22)');
    grad.addColorStop(0.76, 'rgba(220,226,232,0.06)');
    grad.addColorStop(1.0, 'rgba(220,226,232,0.0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  const core = ctx.createRadialGradient(size * 0.5, size * 0.5, 4, size * 0.5, size * 0.5, size * 0.34);
  core.addColorStop(0.0, 'rgba(255,255,255,0.88)');
  core.addColorStop(0.45, 'rgba(255,255,255,0.34)');
  core.addColorStop(1.0, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(size * 0.5, size * 0.5, size * 0.34, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Crisp hot radial spark/flare glow sprite for explosions, afterburner cores, and tracers.
 */
export function createGlowSpriteTexture(): THREE.CanvasTexture {
  const size = 128;
  const [canvas, ctx] = createCanvas(size);
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0.0, 'rgba(255,255,255,1.0)');
  grad.addColorStop(0.18, 'rgba(255,244,210,0.92)');
  grad.addColorStop(0.45, 'rgba(255,152,48,0.45)');
  grad.addColorStop(1.0, 'rgba(255,80,10,0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
