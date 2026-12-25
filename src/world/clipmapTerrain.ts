/**
 * Nested Geometry Clipmap terrain system centered on the viewer/aircraft.
 * Runs the hydraulically eroded mountain range smoothly out to the horizon
 * with zero hard world edge, paired with a Rayleigh-reflective ocean plane.
 */

import * as THREE from 'three';
import type { TerrainHeightfield } from '../sim/erosion';
import {
  OCEAN_FRAGMENT_SHADER,
  OCEAN_VERTEX_SHADER,
  TERRAIN_FRAGMENT_SHADER,
  TERRAIN_VERTEX_SHADER,
} from './shaders';

export interface ClipmapSystem {
  group: THREE.Group;
  heightTexture: THREE.DataTexture;
  oceanMaterial: THREE.ShaderMaterial;
  ringMaterials: THREE.ShaderMaterial[];
  update(camPos: THREE.Vector3, time: number): void;
  dispose(): void;
}

/**
 * Build a square ring geometry with inner hole carved out so nested clipmap
 * levels tile cleanly without overlapping draw calls.
 */
function buildClipmapRingGeometry(gridSegs: number, hasHole: boolean): THREE.BufferGeometry {
  const half = gridSegs / 2;
  // Slightly shrink inner hole by 1 quad so parent/child clipmap rings overlap cleanly with ZERO sky cracks!
  const holeHalf = hasHole ? Math.max(2, Math.floor(gridSegs / 4) - 1) : -1;

  const positions: number[] = [];
  const indices: number[] = [];

  for (let z = 0; z <= gridSegs; z++) {
    for (let x = 0; x <= gridSegs; x++) {
      // Normalized [-1, 1] XZ coordinates scaled per level inside vertex shader
      positions.push((x - half) / half, 0, (z - half) / half);
    }
  }

  const stride = gridSegs + 1;
  for (let z = 0; z < gridSegs; z++) {
    for (let x = 0; x < gridSegs; x++) {
      const gx = x - half;
      const gz = z - half;
      if (
        hasHole &&
        gx >= -holeHalf &&
        gx < holeHalf &&
        gz >= -holeHalf &&
        gz < holeHalf
      ) {
        continue;
      }
      const a = z * stride + x;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  // Generous bounding sphere so clipmap rings shifted in vertex shader never frustum-cull out
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 90000);
  return geo;
}

export function createClipmapTerrain(
  field: TerrainHeightfield,
  sunDir: THREE.Vector3,
): ClipmapSystem {
  const group = new THREE.Group();
  const res = field.resolution;

  // Pack normalized height (R) and hydraulic erosion delta mask (G) into DataTexture
  const data = new Uint8Array(res * res * 4);
  for (let i = 0; i < res * res; i++) {
    const hByte = Math.round(Math.max(0, Math.min(1, field.heights[i])) * 255);
    const eNorm = Math.max(0, Math.min(1, 0.5 + field.erosionDelta[i] * 26.0));
    const eByte = Math.round(eNorm * 255);
    data[i * 4 + 0] = hByte;
    data[i * 4 + 1] = eByte;
    data[i * 4 + 2] = 0;
    data[i * 4 + 3] = 255;
  }

  const heightTexture = new THREE.DataTexture(data, res, res, THREE.RGBAFormat);
  heightTexture.magFilter = THREE.LinearFilter;
  heightTexture.minFilter = THREE.LinearFilter;
  heightTexture.wrapS = THREE.ClampToEdgeWrapping;
  heightTexture.wrapT = THREE.ClampToEdgeWrapping;
  heightTexture.colorSpace = THREE.NoColorSpace;
  heightTexture.needsUpdate = true;

  // 6 nested geometry clipmap levels spanning ~1.1km up to ~35km horizon with zero cracks or Z-fighting
  const gridSegs = 64;
  const ringScales = [1100, 2200, 4400, 8800, 17600, 35200];
  const centerGeo = buildClipmapRingGeometry(gridSegs, false);
  const outerRingGeo = buildClipmapRingGeometry(gridSegs, true);

  const ringMaterials: THREE.ShaderMaterial[] = [];
  const meshes: THREE.Mesh[] = [];

  for (let i = 0; i < ringScales.length; i++) {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uHeightMap: { value: heightTexture },
        uHeightWorldSize: { value: field.worldSize },
        uMaxHeight: { value: field.maxHeight },
        uCenter: { value: new THREE.Vector2(0, 0) },
        uRingScale: { value: ringScales[i] },
        uGridHalf: { value: gridSegs / 2 },
        uSunDir: { value: sunDir.clone().normalize() },
        uCamPos: { value: new THREE.Vector3() },
      },
      vertexShader: TERRAIN_VERTEX_SHADER,
      fragmentShader: TERRAIN_FRAGMENT_SHADER,
      side: THREE.FrontSide,
      polygonOffset: i > 0,
      polygonOffsetFactor: i * 1.5,
      polygonOffsetUnits: i * 4.0,
    });
    const mesh = new THREE.Mesh(i === 0 ? centerGeo : outerRingGeo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = i;
    mesh.matrixAutoUpdate = true;
    group.add(mesh);
    ringMaterials.push(mat);
    meshes.push(mesh);
  }

  // Vast high-resolution dynamic animated ocean plane
  const oceanGeo = new THREE.PlaneGeometry(80000, 80000, 128, 128);
  oceanGeo.rotateX(-Math.PI / 2);
  const oceanMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uCamPos: { value: new THREE.Vector3() },
      uTime: { value: 0 },
    },
    vertexShader: OCEAN_VERTEX_SHADER,
    fragmentShader: OCEAN_FRAGMENT_SHADER,
  });
  const oceanMesh = new THREE.Mesh(oceanGeo, oceanMaterial);
  oceanMesh.position.y = 0;
  oceanMesh.frustumCulled = false;
  group.add(oceanMesh);

  return {
    group,
    heightTexture,
    oceanMaterial,
    ringMaterials,
    update(camPos: THREE.Vector3, time: number) {
      for (const mat of ringMaterials) {
        mat.uniforms.uCenter.value.set(camPos.x, camPos.z);
        mat.uniforms.uCamPos.value.copy(camPos);
      }
      oceanMaterial.uniforms.uCamPos.value.copy(camPos);
      oceanMaterial.uniforms.uTime.value = time;
      oceanMesh.position.x = Math.floor(camPos.x / 500) * 500;
      oceanMesh.position.z = Math.floor(camPos.z / 500) * 500;
    },
    dispose() {
      centerGeo.dispose();
      outerRingGeo.dispose();
      oceanGeo.dispose();
      oceanMaterial.dispose();
      heightTexture.dispose();
      for (const m of ringMaterials) m.dispose();
      for (const m of meshes) group.remove(m);
    },
  };
}
