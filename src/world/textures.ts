/**
 * Zero-404 procedural PBR texture library for Mach Horizon.
 * Generates high-resolution CanvasTextures for:
 *  - Tactical fighter jet airframe (panel lines, rivets, markings, soot weathering)
 *  - Airframe roughness & bump maps
 *  - Soft billowing fBm smoke / fireball particle sprite
 *  - Weathered riveted bridge steel & concrete textures
 *  - Rooftop architectural gravel + helipad markings
 */

import * as THREE from 'three';

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface JetPbrTextures {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  dispose(): void;
}

export function createJetPbrTextures(
  baseHex: string,
  secondaryHex: string,
  accentHex: string,
  seed = 101,
): JetPbrTextures {
  const w = 512;
  const h = 512;
  const rand = seededRand(seed);

  // Albedo map with tactical camo breakup, panel seams, rivets & subtle exhaust grime
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = w;
  albedoCanvas.height = h;
  const ctx = albedoCanvas.getContext('2d')!;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, w, h);

  // Soft two-tone low-vis tactical patches
  ctx.fillStyle = secondaryHex;
  ctx.globalAlpha = 0.28;
  for (let i = 0; i < 16; i++) {
    ctx.beginPath();
    ctx.ellipse(rand() * w, rand() * h, 45 + rand() * 80, 28 + rand() * 55, rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1.0;

  // Fine riveted panel grid
  ctx.strokeStyle = 'rgba(18, 22, 28, 0.36)';
  ctx.lineWidth = 1.5;
  const stepX = 64;
  const stepY = 64;
  for (let x = 0; x <= w; x += stepX) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y <= h; y += stepY) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Subtle inspection hatch outlines & rivets
  ctx.fillStyle = 'rgba(20, 24, 30, 0.28)';
  for (let y = 8; y < h; y += stepY) {
    for (let x = 8; x < w; x += 12) {
      ctx.fillRect(x, y - 4, 1.5, 1.5);
      ctx.fillRect(x, y + stepY - 12, 1.5, 1.5);
    }
  }

  // Subtle aerodynamic oil/airflow streaks
  for (let i = 0; i < 90; i++) {
    const sx = rand() * w;
    const sy = rand() * h;
    const len = 18 + rand() * 44;
    const grad = ctx.createLinearGradient(sx, sy, sx, sy + len);
    grad.addColorStop(0, 'rgba(20, 24, 30, 0.14)');
    grad.addColorStop(1, 'rgba(20, 24, 30, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(sx, sy, 1 + rand() * 2.5, len);
  }

  // Crisp subtle tactical accent stripe / stencil band
  ctx.fillStyle = accentHex;
  ctx.globalAlpha = 0.0; // kept on dedicated livery strips for sharp silhouettes
  ctx.globalAlpha = 1.0;

  // Roughness map (matte painted skin ~0.48–0.65, polished seam edges ~0.32)
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = w;
  roughCanvas.height = h;
  const rctx = roughCanvas.getContext('2d')!;
  rctx.fillStyle = '#7e7e7e'; // ~0.49
  rctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 65; i++) {
    const v = 96 + Math.floor(rand() * 58);
    rctx.fillStyle = `rgb(${v},${v},${v})`;
    rctx.globalAlpha = 0.35;
    rctx.fillRect(rand() * w, rand() * h, 24 + rand() * 64, 18 + rand() * 42);
  }
  rctx.globalAlpha = 1.0;
  rctx.strokeStyle = '#c8c8c8';
  rctx.lineWidth = 2;
  for (let x = 0; x <= w; x += stepX) {
    rctx.beginPath();
    rctx.moveTo(x, 0);
    rctx.lineTo(x, h);
    rctx.stroke();
  }

  // Bump map for recessed panel seams & raised fasteners
  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = w;
  bumpCanvas.height = h;
  const bctx = bumpCanvas.getContext('2d')!;
  bctx.fillStyle = '#909090';
  bctx.fillRect(0, 0, w, h);
  bctx.strokeStyle = '#383838';
  bctx.lineWidth = 2;
  for (let x = 0; x <= w; x += stepX) {
    bctx.beginPath();
    bctx.moveTo(x, 0);
    bctx.lineTo(x, h);
    bctx.stroke();
  }
  for (let y = 0; y <= h; y += stepY) {
    bctx.beginPath();
    bctx.moveTo(0, y);
    bctx.lineTo(w, y);
    bctx.stroke();
  }
  bctx.fillStyle = '#c4c4c4';
  for (let y = 8; y < h; y += stepY) {
    for (let x = 8; x < w; x += 12) {
      bctx.fillRect(x, y - 4, 2, 2);
    }
  }

  const map = new THREE.CanvasTexture(albedoCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.anisotropy = 4;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.anisotropy = 4;

  return {
    map,
    roughnessMap,
    bumpMap,
    dispose() {
      map.dispose();
      roughnessMap.dispose();
      bumpMap.dispose();
    },
  };
}

/**
 * Weathered International Orange riveted steel texture for the suspension bridge.
 */
export function createBridgeSteelTextures(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  dispose(): void;
} {
  const size = 256;
  const rand = seededRand(409);

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#b93f28';
  ctx.fillRect(0, 0, size, size);

  // Coastal weathered shade bands & subtle salt fade
  for (let i = 0; i < 120; i++) {
    ctx.fillStyle = rand() < 0.5 ? 'rgba(235, 118, 86, 0.14)' : 'rgba(92, 26, 16, 0.18)';
    ctx.fillRect(rand() * size, rand() * size, 12 + rand() * 34, 8 + rand() * 64);
  }

  // Structural steel plates & rivets
  ctx.strokeStyle = 'rgba(65, 18, 12, 0.45)';
  ctx.lineWidth = 2;
  for (let y = 0; y <= size; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }
  for (let x = 0; x <= size; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, size);
    ctx.stroke();
  }

  const bump = document.createElement('canvas');
  bump.width = size;
  bump.height = size;
  const bctx = bump.getContext('2d')!;
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, size, size);
  bctx.strokeStyle = '#303030';
  bctx.lineWidth = 2.5;
  for (let y = 0; y <= size; y += 64) {
    bctx.beginPath();
    bctx.moveTo(0, y);
    bctx.lineTo(size, y);
    bctx.stroke();
  }
  bctx.fillStyle = '#cfcfcf';
  for (let y = 6; y < size; y += 64) {
    for (let x = 6; x < size; x += 10) {
      bctx.fillRect(x, y, 2, 2);
    }
  }

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(2, 6);

  const bumpMap = new THREE.CanvasTexture(bump);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(2, 6);

  return {
    map,
    bumpMap,
    dispose() {
      map.dispose();
      bumpMap.dispose();
    },
  };
}

/**
 * Weathered architectural concrete texture for piers, seawall & podiums.
 */
export function createConcreteTexture(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  dispose(): void;
} {
  const size = 256;
  const rand = seededRand(812);

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#8b8f94';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 400; i++) {
    const shade = 115 + Math.floor(rand() * 48);
    ctx.fillStyle = `rgba(${shade},${shade},${shade - 2},0.22)`;
    ctx.fillRect(rand() * size, rand() * size, 6 + rand() * 20, 6 + rand() * 20);
  }
  ctx.strokeStyle = 'rgba(55, 60, 66, 0.32)';
  ctx.lineWidth = 2;
  for (let y = 0; y <= size; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(2, 2);

  const bumpMap = new THREE.CanvasTexture(canvas);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(2, 2);

  return {
    map,
    bumpMap,
    dispose() {
      map.dispose();
      bumpMap.dispose();
    },
  };
}

/**
 * Helipad 'H' rooftop decal texture.
 */
export function createHelipadTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#3b4046';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = '#e6b23a';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, 92, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = '#eef2f6';
  ctx.lineWidth = 16;
  ctx.beginPath();
  ctx.moveTo(88, 72);
  ctx.lineTo(88, 184);
  ctx.moveTo(168, 72);
  ctx.lineTo(168, 184);
  ctx.moveTo(88, 128);
  ctx.lineTo(168, 128);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Soft billowing multi-lobe volumetric smoke / fireball / ocean-spray sprite texture.
 * Replaces hard faceted geometric particles with authentic wispy clouds and flames!
 */
export function createSoftSmokeSpriteTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const rand = seededRand(9901);
  // Layer 14 soft overlapping organic cloud puffs for realistic billowing silhouette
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

  // Warm dense bright core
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
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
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
