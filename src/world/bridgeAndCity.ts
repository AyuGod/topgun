/**
 * Photorealistic Coastal Suspension Bridge (with riveted orange steel PBR textures,
 * foam-ringed concrete fenders, deck streetlamps, moving commuter traffic lights,
 * and volumetric crepuscular god-ray shafts) + Wave Function Collapse City District
 * with multi-part stepped skyscrapers, rooftop helipads, clustered park trees,
 * waterfront seawall, and ray-box Interior Mapping behind every glass window.
 */

import * as THREE from 'three';
import { WORLD_LAYOUT } from '../sim/erosion';
import type { BuildingFootprint, WfcCityGrid } from '../sim/wfc';
import {
  GOD_RAY_FRAGMENT_SHADER,
  GOD_RAY_VERTEX_SHADER,
  INTERIOR_BUILDING_FRAGMENT_SHADER,
  INTERIOR_BUILDING_VERTEX_SHADER,
} from './shaders';
import {
  createExtrudedBoxGeometry,
  createExtrudedBuildingShaftGeometry,
  createMetricBoxGeometry,
  sanitizeAndComputeTangents,
} from './geometryUtils';
import {
  createBridgeSteelTextures,
  createConcreteTexture,
  createHelipadTexture,
} from './textures';

const STEEL_UV_TILE_M = 18;
const CONCRETE_UV_TILE_M = 22;
const PODIUM_UV_TILE_M = 14;

export interface WorldCollider {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  kind: 'building' | 'bridge_tower' | 'bridge_deck';
}

export interface BridgeAndCitySystem {
  group: THREE.Group;
  beaconMeshes: THREE.Mesh[];
  colliders: WorldCollider[];
  update(camPos: THREE.Vector3, time: number): void;
  dispose(): void;
}

function createRoadTexture(
  hasN: boolean,
  hasE: boolean,
  hasS: boolean,
  hasW: boolean,
  isPlaza: boolean,
): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  if (isPlaza) {
    ctx.fillStyle = '#6c7278';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#8b8f91';
    for (let y = 14; y < size - 14; y += 32) {
      for (let x = 14; x < size - 14; x += 32) {
        ctx.fillRect(x, y, 28, 28);
      }
    }
    ctx.fillStyle = '#335931';
    ctx.fillRect(42, 42, size - 84, size - 84);
    ctx.strokeStyle = '#9aa0a6';
    ctx.lineWidth = 4;
    ctx.strokeRect(42, 42, size - 84, size - 84);
    // Reflecting fountain basin
    ctx.fillStyle = '#3f6f85';
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 34, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#b4b9be';
    ctx.lineWidth = 4;
    ctx.stroke();
  } else {
    // Textured sidewalk concrete base
    ctx.fillStyle = '#757b82';
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = 'rgba(35,40,48,0.22)';
    ctx.lineWidth = 2;
    for (let i = 0; i <= size; i += 32) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(size, i);
      ctx.stroke();
    }

    const anyRoad = hasN || hasE || hasS || hasW;
    if (anyRoad) {
      const roadW = 82;
      const mid = size / 2;
      const half = roadW / 2;

      // Curbs
      ctx.fillStyle = '#989ea5';
      if (hasN) ctx.fillRect(mid - half - 6, 0, roadW + 12, mid + half + 6);
      if (hasS) ctx.fillRect(mid - half - 6, mid - half - 6, roadW + 12, mid + half + 6);
      if (hasE) ctx.fillRect(mid - half - 6, mid - half - 6, mid + half + 6, roadW + 12);
      if (hasW) ctx.fillRect(0, mid - half - 6, mid + half + 6, roadW + 12);

      // Rich dark asphalt with subtle wear tracks
      ctx.fillStyle = '#20242a';
      ctx.fillRect(mid - half, mid - half, roadW, roadW);
      if (hasN) ctx.fillRect(mid - half, 0, roadW, mid + half);
      if (hasS) ctx.fillRect(mid - half, mid - half, roadW, mid + half);
      if (hasE) ctx.fillRect(mid - half, mid - half, mid + half, roadW);
      if (hasW) ctx.fillRect(0, mid - half, mid + half, roadW);

      // Double amber centerlines
      ctx.strokeStyle = '#e0a938';
      ctx.lineWidth = 2.8;
      ctx.setLineDash([14, 10]);
      if (hasN) {
        ctx.beginPath();
        ctx.moveTo(mid, 0);
        ctx.lineTo(mid, mid - half);
        ctx.stroke();
      }
      if (hasS) {
        ctx.beginPath();
        ctx.moveTo(mid, mid + half);
        ctx.lineTo(mid, size);
        ctx.stroke();
      }
      if (hasE) {
        ctx.beginPath();
        ctx.moveTo(mid + half, mid);
        ctx.lineTo(size, mid);
        ctx.stroke();
      }
      if (hasW) {
        ctx.beginPath();
        ctx.moveTo(0, mid);
        ctx.lineTo(mid - half, mid);
        ctx.stroke();
      }

      // Crosswalk zebra stripes at intersections
      const exits = (hasN ? 1 : 0) + (hasE ? 1 : 0) + (hasS ? 1 : 0) + (hasW ? 1 : 0);
      if (exits >= 3) {
        ctx.setLineDash([]);
        ctx.fillStyle = '#e2e6eb';
        for (let o = -half + 8; o < half - 8; o += 12) {
          if (hasN) ctx.fillRect(mid + o, mid - half - 14, 6, 12);
          if (hasS) ctx.fillRect(mid + o, mid + half + 2, 6, 12);
          if (hasE) ctx.fillRect(mid + half + 2, mid + o, 12, 6);
          if (hasW) ctx.fillRect(mid - half - 14, mid + o, 12, 6);
        }
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function createBridgeAndCity(
  city: WfcCityGrid,
  sunDir: THREE.Vector3,
): BridgeAndCitySystem {
  const group = new THREE.Group();
  const disposables: Array<{ dispose(): void }> = [];
  const interiorMaterials: THREE.ShaderMaterial[] = [];
  const godRayMaterials: THREE.ShaderMaterial[] = [];
  const beaconMeshes: THREE.Mesh[] = [];

  const track = <T extends { dispose(): void }>(obj: T): T => {
    disposables.push(obj);
    return obj;
  };

  // Load high-resolution procedural PBR maps (1:1 repeat paired with true metric UV unwrapping)
  const bridgeSteelTex = createBridgeSteelTextures();
  bridgeSteelTex.map.repeat.set(1, 1);
  bridgeSteelTex.normalMap.repeat.set(1, 1);
  bridgeSteelTex.roughnessMap.repeat.set(1, 1);
  bridgeSteelTex.metalnessMap.repeat.set(1, 1);
  bridgeSteelTex.aoMap.repeat.set(1, 1);
  const concreteTex = createConcreteTexture();
  concreteTex.map.repeat.set(1, 1);
  concreteTex.normalMap.repeat.set(1, 1);
  concreteTex.roughnessMap.repeat.set(1, 1);
  concreteTex.aoMap.repeat.set(1, 1);
  const helipadTex = track(createHelipadTexture());
  disposables.push(bridgeSteelTex, concreteTex);

  // =========================================================================
  // 1. PHOTOREALISTIC COASTAL SUSPENSION BRIDGE + TRAFFIC + GOD RAYS
  // =========================================================================
  const bridgeGroup = new THREE.Group();
  const bz = WORLD_LAYOUT.bridgeZ;
  const startX = WORLD_LAYOUT.bridgeStartX;
  const endX = WORLD_LAYOUT.bridgeEndX;
  const spanLen = endX - startX;
  const deckY = WORLD_LAYOUT.bridgeDeckY;
  const towerH = 198;
  const towerHalfSpan = 160;
  const colliders: WorldCollider[] = [];

  // Solid suspension bridge road deck collider (leaves air space underneath wide open for Top Gun fly-unders!)
  colliders.push({
    minX: WORLD_LAYOUT.bridgeStartX - 240,
    maxX: WORLD_LAYOUT.bridgeEndX + 42,
    minY: deckY - 3.6,
    maxY: deckY + 2.8,
    minZ: WORLD_LAYOUT.bridgeZ - 14.5,
    maxZ: WORLD_LAYOUT.bridgeZ + 14.5,
    kind: 'bridge_deck',
  });
  for (const tx of [-towerHalfSpan, towerHalfSpan]) {
    colliders.push({
      minX: tx - 6.5,
      maxX: tx + 6.5,
      minY: 0,
      maxY: towerH + 6,
      minZ: WORLD_LAYOUT.bridgeZ - 16.5,
      maxZ: WORLD_LAYOUT.bridgeZ + 16.5,
      kind: 'bridge_tower',
    });
  }
  const deckWidth = 28;

  const steelMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: bridgeSteelTex.map,
      normalMap: bridgeSteelTex.normalMap,
      normalScale: new THREE.Vector2(1.0, 1.0),
      roughnessMap: bridgeSteelTex.roughnessMap,
      roughness: 1.0,
      metalnessMap: bridgeSteelTex.metalnessMap,
      metalness: 1.0,
      aoMap: bridgeSteelTex.aoMap,
      aoMapIntensity: 0.85,
    }),
  );
  const concreteMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: concreteTex.map,
      normalMap: concreteTex.normalMap,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: concreteTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.04,
      aoMap: concreteTex.aoMap,
      aoMapIntensity: 0.82,
    }),
  );
  const deckAsphaltMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x22262c,
      roughness: 0.82,
      metalness: 0.06,
    }),
  );
  const cableMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xcf6344,
      roughness: 0.34,
      metalness: 0.74,
    }),
  );
  const beaconMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xff2b20,
      emissive: 0xff2b20,
      emissiveIntensity: 2.5,
      roughness: 0.2,
    }),
  );
  const warmLampMat = track(new THREE.MeshBasicMaterial({ color: 0xffdfa0 }));
  const foamRingMat = track(
    new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying vec2 vUv;
        void main() {
          vec2 p = vUv * 2.0 - 1.0;
          float r = length(p);
          float ang = atan(p.y, p.x);
          float ripple = sin(r * 22.0 - uTime * 2.4 + sin(ang * 5.0) * 0.6) * 0.5 + 0.5;
          float inner = smoothstep(0.32, 0.48, r);
          float outer = smoothstep(1.0, 0.54, r);
          float alpha = inner * outer * (0.28 + ripple * 0.38);
          gl_FragColor = vec4(0.88, 0.95, 1.0, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
    }),
  );

  // Main deck extending deep into the west headland cliff and flush to the east concrete abutment
  const westEdge = startX - 240;
  const eastEdge = endX + 42;
  const totalDeckLen = eastEdge - westEdge;
  const deckCenterX = (westEdge + eastEdge) * 0.5;
  const deckMesh = new THREE.Mesh(track(new THREE.BoxGeometry(totalDeckLen, 4.6, deckWidth)), deckAsphaltMat);
  deckMesh.position.set(deckCenterX, deckY, bz);
  bridgeGroup.add(deckMesh);

  // Median golden divider
  const median = new THREE.Mesh(
    track(new THREE.BoxGeometry(totalDeckLen - 8, 0.8, 1.4)),
    track(new THREE.MeshStandardMaterial({ color: 0xdca53b, roughness: 0.6 })),
  );
  median.position.set(deckCenterX, deckY + 2.4, bz);
  bridgeGroup.add(median);

  const trussRailGeo = track(createMetricBoxGeometry(totalDeckLen, 6.2, 2.4, STEEL_UV_TILE_M));
  for (const side of [-1, 1]) {
    const truss = new THREE.Mesh(trussRailGeo, steelMat);
    truss.position.set(deckCenterX, deckY - 1.5, bz + side * (deckWidth * 0.5 + 0.7));
    bridgeGroup.add(truss);
  }

  // Twin tiered Art-Deco suspension towers + soft animated surf foam collars
  const towerPositions = [-towerHalfSpan, towerHalfSpan];
  const legLowerGeo = track(createMetricBoxGeometry(10.5, towerH * 0.48, 7.6, STEEL_UV_TILE_M));
  const legMidGeo = track(createMetricBoxGeometry(8.5, towerH * 0.34, 6.2, STEEL_UV_TILE_M));
  const legTopGeo = track(createMetricBoxGeometry(6.5, towerH * 0.24, 5.0, STEEL_UV_TILE_M));
  const crossBeamGeo = track(createMetricBoxGeometry(6.8, 7.2, deckWidth + 12, STEEL_UV_TILE_M));
  const basePierGeo = track(createMetricBoxGeometry(28, 36, deckWidth + 28, CONCRETE_UV_TILE_M));
  const beaconGeo = track(new THREE.SphereGeometry(2.1, 10, 8));
  const foamRingGeo = track(new THREE.PlaneGeometry(66, 86)).rotateX(-Math.PI / 2);

  for (const tx of towerPositions) {
    const pier = new THREE.Mesh(basePierGeo, concreteMat);
    pier.position.set(tx, 4, bz);
    bridgeGroup.add(pier);

    // Feathered animated surf foam wake around concrete pier waterline
    const foam = new THREE.Mesh(foamRingGeo, foamRingMat);
    foam.position.set(tx, 0.55, bz);
    bridgeGroup.add(foam);

    for (const side of [-1, 1]) {
      const zOff = side * (deckWidth * 0.5 + 2.6);
      const l1 = new THREE.Mesh(legLowerGeo, steelMat);
      l1.position.set(tx, towerH * 0.24, bz + zOff);
      bridgeGroup.add(l1);

      const l2 = new THREE.Mesh(legMidGeo, steelMat);
      l2.position.set(tx, towerH * 0.62, bz + zOff);
      bridgeGroup.add(l2);

      const l3 = new THREE.Mesh(legTopGeo, steelMat);
      l3.position.set(tx, towerH * 0.89, bz + zOff);
      bridgeGroup.add(l3);

      const beacon = new THREE.Mesh(beaconGeo, beaconMat);
      beacon.position.set(tx, towerH + 7, bz + zOff);
      bridgeGroup.add(beacon);
      beaconMeshes.push(beacon);
    }

    // Horizontal Art-Deco tower portals creating crisp apertures for god rays
    for (const by of [deckY + 26, deckY + 62, deckY + 98, towerH - 6]) {
      const beam = new THREE.Mesh(crossBeamGeo, steelMat);
      beam.position.set(tx, by, bz);
      bridgeGroup.add(beam);
    }
  }

  // Bridge abutment anchors seated deep into seabed with top FLUSH beneath the road deck
  const anchorH = 100;
  const anchorGeo = track(createMetricBoxGeometry(92, anchorH, deckWidth + 24, CONCRETE_UV_TILE_M));
  const westAnchor = new THREE.Mesh(anchorGeo, concreteMat);
  westAnchor.position.set(startX - 42, deckY - 2.3 - anchorH * 0.5, bz);
  bridgeGroup.add(westAnchor);

  const viaductPierGeo = track(createMetricBoxGeometry(28 * 0.85, 36 * 2.0, (deckWidth + 28) * 0.72, CONCRETE_UV_TILE_M));
  const westViaductPier = new THREE.Mesh(viaductPierGeo, concreteMat);
  westViaductPier.position.set(startX - 155, deckY - 2.3 - 36, bz);
  bridgeGroup.add(westViaductPier);

  const eastAnchor = new THREE.Mesh(anchorGeo, concreteMat);
  eastAnchor.position.set(endX + 42, deckY - 2.3 - anchorH * 0.5, bz);
  bridgeGroup.add(eastAnchor);

  // Connecting road ramp into the WFC city boulevard
  const cityApproachLen = WORLD_LAYOUT.cityOriginX - (endX + 20) + 20;
  const approach = new THREE.Mesh(track(new THREE.BoxGeometry(cityApproachLen, 6, deckWidth - 4)), deckAsphaltMat);
  approach.position.set(endX + 20 + cityApproachLen * 0.5, (deckY + WORLD_LAYOUT.cityBaseY) * 0.5, bz);
  approach.rotation.z = -Math.atan2(deckY - WORLD_LAYOUT.cityBaseY, cityApproachLen);
  bridgeGroup.add(approach);

  // Main catenary cables & instanced vertical suspenders + warm deck lamps
  const cableSag = (x: number): number => {
    if (Math.abs(x) <= towerHalfSpan) {
      const t = x / towerHalfSpan;
      return deckY + 12 + t * t * (towerH - deckY - 14);
    }
    const sideX = Math.abs(x) - towerHalfSpan;
    const outerLen = spanLen * 0.5 - towerHalfSpan;
    const t = Math.min(1, sideX / outerLen);
    return towerH - 2 - (towerH - deckY - 4) * Math.pow(t, 0.88);
  };

  const cablePtsL: THREE.Vector3[] = [];
  const cablePtsR: THREE.Vector3[] = [];
  const segs = 44;
  for (let i = 0; i <= segs; i++) {
    const x = -spanLen * 0.5 + (i / segs) * spanLen;
    const y = cableSag(x);
    cablePtsL.push(new THREE.Vector3(x, y, bz - (deckWidth * 0.5 + 2.6)));
    cablePtsR.push(new THREE.Vector3(x, y, bz + (deckWidth * 0.5 + 2.6)));
  }

  bridgeGroup.add(new THREE.Mesh(track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cablePtsL), 48, 1.45, 8, false)), cableMat));
  bridgeGroup.add(new THREE.Mesh(track(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cablePtsR), 48, 1.45, 8, false)), cableMat));

  const hangerCount = 38;
  const hangerInst = new THREE.InstancedMesh(track(new THREE.CylinderGeometry(0.28, 0.28, 1, 5)), cableMat, hangerCount * 2);
  const lampInst = new THREE.InstancedMesh(track(new THREE.SphereGeometry(0.65, 6, 5)), warmLampMat, hangerCount * 2);
  const dummy = new THREE.Object3D();
  let hIdx = 0;
  let lIdx = 0;
  for (let i = 1; i < hangerCount; i++) {
    const x = -spanLen * 0.46 + (i / hangerCount) * (spanLen * 0.92);
    if (Math.abs(Math.abs(x) - towerHalfSpan) < 10) continue;
    const topY = cableSag(x);
    const len = Math.max(2, topY - deckY);
    for (const side of [-1, 1]) {
      dummy.position.set(x, deckY + len * 0.5, bz + side * (deckWidth * 0.5 + 2.6));
      dummy.scale.set(1, len, 1);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      hangerInst.setMatrixAt(hIdx++, dummy.matrix);

      dummy.position.set(x, deckY + 4.8, bz + side * (deckWidth * 0.46));
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      lampInst.setMatrixAt(lIdx++, dummy.matrix);
    }
  }
  hangerInst.count = hIdx;
  hangerInst.computeBoundingSphere();
  lampInst.count = lIdx;
  lampInst.computeBoundingSphere();
  bridgeGroup.add(hangerInst);
  bridgeGroup.add(lampInst);

  // Moving commuter vehicle headlight / taillight streaks across the bridge deck!
  const carCount = 26;
  const carGeo = track(new THREE.BoxGeometry(3.6, 0.85, 1.35));
  const carMat = track(new THREE.MeshBasicMaterial({ color: 0xffffff }));
  const carInst = new THREE.InstancedMesh(carGeo, carMat, carCount);
  const carPhases: Array<{ t: number; speed: number; lane: number; dir: number; col: THREE.Color }> = [];
  for (let i = 0; i < carCount; i++) {
    const dir = i % 2 === 0 ? 1 : -1;
    const lane = dir * (4.2 + (i % 3) * 2.2);
    carPhases.push({
      t: i / carCount,
      speed: 0.04 + (i % 5) * 0.009,
      lane,
      dir,
      col: new THREE.Color(dir === 1 ? 0xffe9b5 : 0xff5a4a),
    });
    carInst.setColorAt(i, carPhases[i].col);
  }
  if (carInst.instanceColor) carInst.instanceColor.needsUpdate = true;
  carInst.frustumCulled = false;
  bridgeGroup.add(carInst);

  // Volumetric Crepuscular God-Ray Shafts pouring cleanly from the sun through the towers & cables
  const rayGeo = track(new THREE.PlaneGeometry(1, 1, 1, 1));
  const rayDir = sunDir.clone().normalize().negate();
  const raySpecs = [
    { x: -towerHalfSpan + 10, y: 128, w: 90, h: 420, alpha: 0.36 },
    { x: -72, y: 118, w: 112, h: 390, alpha: 0.25 },
    { x: 0, y: 120, w: 98, h: 400, alpha: 0.27 },
    { x: 82, y: 116, w: 106, h: 380, alpha: 0.24 },
    { x: towerHalfSpan - 10, y: 132, w: 94, h: 430, alpha: 0.38 },
  ];
  const rayQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), rayDir);
  for (const r of raySpecs) {
    const mat = track(
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uIntensity: { value: r.alpha },
        },
        vertexShader: GOD_RAY_VERTEX_SHADER,
        fragmentShader: GOD_RAY_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    );
    godRayMaterials.push(mat);
    for (let cross = 0; cross < 2; cross++) {
      const shaft = new THREE.Mesh(rayGeo, mat);
      shaft.position.set(r.x, r.y, bz + (cross === 0 ? 18 : -14));
      shaft.scale.set(r.w, r.h, 1);
      shaft.quaternion.copy(rayQuat);
      shaft.rotateY(cross * 0.92);
      shaft.renderOrder = 10;
      bridgeGroup.add(shaft);
    }
  }
  group.add(bridgeGroup);

  // =========================================================================
  // 2. WAVE FUNCTION COLLAPSE CITY + INTERIOR-MAPPED SKYSCRAPERS
  // =========================================================================
  const cityGroup = new THREE.Group();
  const baseY = WORLD_LAYOUT.cityBaseY;
  const cellSize = city.cellSize;
  const cityTotalW = city.size * cellSize;

  // Textured concrete coastal seawall foundation slab + promenade trim
  const plinth = new THREE.Mesh(
    track(createMetricBoxGeometry(cityTotalW + 30, 26, cityTotalW + 30, 28)),
    concreteMat,
  );
  plinth.position.set(
    WORLD_LAYOUT.cityOriginX + cityTotalW * 0.5,
    baseY - 13.02,
    WORLD_LAYOUT.cityOriginZ + cityTotalW * 0.5,
  );
  cityGroup.add(plinth);

  const tileMatCache = new Map<string, THREE.MeshStandardMaterial>();
  const tileGeo = track(new THREE.PlaneGeometry(cellSize, cellSize)).rotateX(-Math.PI / 2);
  sanitizeAndComputeTangents(tileGeo);

  const podiumMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: concreteTex.map,
      normalMap: concreteTex.normalMap,
      normalScale: new THREE.Vector2(0.9, 0.9),
      roughnessMap: concreteTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.06,
      aoMap: concreteTex.aoMap,
      aoMapIntensity: 0.78,
    }),
  );
  const darkMetalMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x262e38,
      roughness: 0.30,
      metalness: 0.85,
    }),
  );
  const helipadMat = track(
    new THREE.MeshStandardMaterial({
      map: helipadTex,
      color: 0xffffff,
      roughness: 0.8,
    }),
  );
  const treeFoliageMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x355c2e,
      roughness: 0.88,
      metalness: 0.0,
    }),
  );
  const treeTrunkMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x4b3c2f,
      roughness: 0.94,
    }),
  );

  const facadeTints = [
    new THREE.Color(0x6e92b4),
    new THREE.Color(0x88a2ae),
    new THREE.Color(0x647d8c),
    new THREE.Color(0xa89b8a),
    new THREE.Color(0x4e7c8c),
  ];

  const spireGeo = track(new THREE.CylinderGeometry(0.16, 0.78, 1, 8));
  sanitizeAndComputeTangents(spireGeo);
  const helipadPlaneGeo = track(new THREE.PlaneGeometry(1, 1)).rotateX(-Math.PI / 2);
  sanitizeAndComputeTangents(helipadPlaneGeo);
  const treeCanopyGeo = track(new THREE.DodecahedronGeometry(3.2, 0));
  const treeTrunkGeo = track(new THREE.CylinderGeometry(0.35, 0.45, 4.0, 5));

  const interiorMatPool = facadeTints.map((tint, i) => {
    const m = track(
      new THREE.ShaderMaterial({
        uniforms: {
          uSunDir: { value: sunDir.clone().normalize() },
          uCamPos: { value: new THREE.Vector3() },
          uFacadeTint: { value: tint },
          uSeed: { value: 1.37 + i * 2.13 },
        },
        vertexShader: INTERIOR_BUILDING_VERTEX_SHADER,
        fragmentShader: INTERIOR_BUILDING_FRAGMENT_SHADER,
      }),
    );
    interiorMaterials.push(m);
    return m;
  });

  const lampMatrices: THREE.Matrix4[] = [];
  const treeCanopyMatrices: THREE.Matrix4[] = [];
  const treeTrunkMatrices: THREE.Matrix4[] = [];

  for (const cell of city.cells) {
    const cx = WORLD_LAYOUT.cityOriginX + (cell.gx + 0.5) * cellSize;
    const cz = WORLD_LAYOUT.cityOriginZ + (cell.gz + 0.5) * cellSize;

    const [n, e, s, w] = cell.tile.sockets;
    const isPlaza = cell.tile.kind === 'plaza';
    const key = isPlaza ? 'plaza' : `${n}${e}${s}${w}`;
    let tMat = tileMatCache.get(key);
    if (!tMat) {
      const tex = track(createRoadTexture(n === 1, e === 1, s === 1, w === 1, isPlaza));
      tMat = track(
        new THREE.MeshStandardMaterial({
          map: tex,
          color: 0xffffff,
          roughness: 0.86,
          metalness: 0.05,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        }),
      );
      tileMatCache.set(key, tMat);
    }

    const tileMesh = new THREE.Mesh(tileGeo, tMat);
    tileMesh.position.set(cx, baseY + 0.04, cz);
    cityGroup.add(tileMesh);

    if (isPlaza) {
      for (const ox of [-17, 17, -17, 17]) {
        for (const oz of [-17, 17]) {
          dummy.position.set(cx + ox, baseY + 2.0, cz + oz);
          dummy.scale.set(1, 1, 1);
          dummy.rotation.set(0, 0, 0);
          dummy.updateMatrix();
          treeTrunkMatrices.push(dummy.matrix.clone());

          dummy.position.set(cx + ox, baseY + 5.8, cz + oz);
          dummy.scale.set(1.0 + Math.abs(Math.sin(cx + ox)) * 0.25, 0.9, 1.0);
          dummy.updateMatrix();
          treeCanopyMatrices.push(dummy.matrix.clone());
        }
      }
    }

    if (cell.tile.hasRoad) {
      dummy.position.set(cx - 13, baseY + 4.5, cz - 13);
      dummy.scale.set(1, 1, 1);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      lampMatrices.push(dummy.matrix.clone());
    }

    for (const b of cell.buildings) {
      addCompositeBuilding(b, cx, cz, baseY, cellSize);
    }
  }

  function addCompositeBuilding(
    b: BuildingFootprint,
    cx: number,
    cz: number,
    groundY: number,
    cSize: number,
  ) {
    const bx = cx + b.localX * cSize;
    const bzPos = cz + b.localZ * cSize;
    const bw = b.width * cSize;
    const bd = b.depth * cSize;
    const bh = b.height;
    const intMat = interiorMatPool[Math.floor(b.hueSeed * interiorMatPool.length) % interiorMatPool.length];

    // 1. Stone/concrete architectural extruded lobby podium + bevelled cornice band
    const podH = Math.min(12, bh * 0.14);
    const podGeo = track(
      createExtrudedBoxGeometry(bw * 1.08, podH, bd * 1.08, Math.min(0.6, podH * 0.14), PODIUM_UV_TILE_M, 1),
    );
    const pod = new THREE.Mesh(podGeo, podiumMat);
    pod.position.set(bx, groundY + podH * 0.5, bzPos);
    cityGroup.add(pod);

    const lobbyCorniceGeo = track(
      createExtrudedBoxGeometry(bw * 1.11, 1.2, bd * 1.11, 0.18, 12, 1),
    );
    const lobbyCornice = new THREE.Mesh(lobbyCorniceGeo, darkMetalMat);
    lobbyCornice.position.set(bx, groundY + podH + 0.6, bzPos);
    cityGroup.add(lobbyCornice);

    // 2. Primary chamfered extruded interior-mapped glass curtain-wall shaft
    const mainH = b.style === 'stepped_deco' ? bh * 0.66 : b.style === 'podium_spire' ? bh * 0.76 : bh * 0.88;
    const shaftChamfer = Math.min(1.15, Math.min(bw, bd) * 0.06);
    const mainShaftGeo = track(
      createExtrudedBuildingShaftGeometry(bw, mainH, bd, shaftChamfer, PODIUM_UV_TILE_M),
    );
    const mainMesh = new THREE.Mesh(mainShaftGeo, intMat);
    mainMesh.position.set(bx, groundY + podH + mainH * 0.5, bzPos);
    cityGroup.add(mainMesh);

    // Record accurate skyscraper collision volume for real aircraft crashes
    colliders.push({
      minX: bx - bw * 0.5,
      maxX: bx + bw * 0.5,
      minY: groundY,
      maxY: groundY + bh,
      minZ: bzPos - bd * 0.5,
      maxZ: bzPos + bd * 0.5,
      kind: 'building',
    });

    let topY = groundY + podH + mainH;

    // 3. Stepped Art-Deco crown tier + bevelled cornice trims
    if (b.style === 'stepped_deco' || b.style === 'podium_spire') {
      const upperH = bh - podH - mainH;
      if (upperH > 6) {
        const tierGeo = track(
          createExtrudedBuildingShaftGeometry(
            bw * 0.72,
            upperH,
            bd * 0.72,
            Math.min(0.95, Math.min(bw, bd) * 0.05),
            PODIUM_UV_TILE_M,
          ),
        );
        const tier = new THREE.Mesh(tierGeo, intMat);
        tier.position.set(bx, topY + upperH * 0.5, bzPos);
        cityGroup.add(tier);
        topY += upperH;
      }
      const trimGeo = track(
        createExtrudedBoxGeometry(bw * 0.77, 2.4, bd * 0.77, 0.22, 12, 1),
      );
      const trim = new THREE.Mesh(trimGeo, darkMetalMat);
      trim.position.set(bx, topY + 1.2, bzPos);
      cityGroup.add(trim);
      topY += 2.4;
    } else {
      const parapetGeo = track(
        createExtrudedBoxGeometry(bw * 1.03, 2.0, bd * 1.03, 0.22, 12, 1),
      );
      const parapet = new THREE.Mesh(parapetGeo, darkMetalMat);
      parapet.position.set(bx, topY + 1.0, bzPos);
      cityGroup.add(parapet);
      topY += 2.0;
    }

    // 4. Rooftop helipad decal OR extruded mechanical cooling penthouse & illuminated spire
    if (b.hasHelipad) {
      const pad = new THREE.Mesh(helipadPlaneGeo, helipadMat);
      pad.position.set(bx, topY + 0.12, bzPos);
      pad.scale.set(bw * 0.56, 1, bd * 0.56);
      cityGroup.add(pad);
    } else {
      const mechGeo = track(
        createExtrudedBoxGeometry(bw * 0.34, 4.4, bd * 0.34, 0.28, 10, 1),
      );
      const mech = new THREE.Mesh(mechGeo, podiumMat);
      mech.position.set(bx - bw * 0.1, topY + 2.2, bzPos + bd * 0.08);
      cityGroup.add(mech);
    }

    if (b.hasSpire) {
      const spireH = 22 + b.hueSeed * 26;
      const spire = new THREE.Mesh(spireGeo, darkMetalMat);
      spire.position.set(bx, topY + 4.4 + spireH * 0.5, bzPos);
      spire.scale.set(1, spireH, 1);
      cityGroup.add(spire);

      const beacon = new THREE.Mesh(beaconGeo, beaconMat);
      beacon.position.set(bx, topY + 4.4 + spireH, bzPos);
      beacon.scale.setScalar(0.6);
      cityGroup.add(beacon);
      beaconMeshes.push(beacon);
    }
  }

  if (treeTrunkMatrices.length > 0) {
    const trunks = new THREE.InstancedMesh(treeTrunkGeo, treeTrunkMat, treeTrunkMatrices.length);
    const canopies = new THREE.InstancedMesh(treeCanopyGeo, treeFoliageMat, treeCanopyMatrices.length);
    treeTrunkMatrices.forEach((m, i) => trunks.setMatrixAt(i, m));
    treeCanopyMatrices.forEach((m, i) => canopies.setMatrixAt(i, m));
    trunks.computeBoundingSphere();
    canopies.computeBoundingSphere();
    cityGroup.add(trunks);
    cityGroup.add(canopies);
  }

  if (lampMatrices.length > 0) {
    const lamps = new THREE.InstancedMesh(track(new THREE.CylinderGeometry(0.18, 0.24, 9, 5)), darkMetalMat, lampMatrices.length);
    lampMatrices.forEach((m, i) => lamps.setMatrixAt(i, m));
    lamps.computeBoundingSphere();
    cityGroup.add(lamps);
  }

  bridgeGroup.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });

  group.add(cityGroup);

  return {
    group,
    beaconMeshes,
    colliders,
    update(camPos: THREE.Vector3, time: number) {
      for (const m of interiorMaterials) {
        m.uniforms.uCamPos.value.copy(camPos);
      }
      for (const m of godRayMaterials) {
        m.uniforms.uTime.value = time;
      }
      foamRingMat.uniforms.uTime.value = time;
      const blink = Math.sin(time * 3.8) > 0.35 ? 3.0 : 0.35;
      beaconMat.emissiveIntensity = blink;

      // Animate moving commuter vehicles crossing the suspension bridge
      for (let i = 0; i < carPhases.length; i++) {
        const c = carPhases[i];
        const frac = (c.t + time * c.speed * c.dir + 100) % 1;
        const x = startX + frac * spanLen;
        dummy.position.set(x, deckY + 2.85, bz + c.lane);
        dummy.scale.set(1, 1, 1);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        carInst.setMatrixAt(i, dummy.matrix);
      }
      carInst.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
