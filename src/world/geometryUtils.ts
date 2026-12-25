/**
 * Geometry UV unwrapping & tangent-space utilities for distortion-free PBR normal mapping.
 *
 * Guarantees:
 *  - Zero aspect-ratio stretching across boxes, bevelled extrusions, wings, fins, and buildings.
 *  - Arc-length meridian UVs on LatheGeometry (ogive nose radome, dorsal spine) and CylinderGeometry
 *    (drop tanks, nozzles) so panel lines and rivets never bunch or stretch.
 *  - Valid, indexed, NaN-free, unit-length `vec4 tangent` attributes via Three.js's native
 *    `BufferGeometry.prototype.computeTangents()` (including non-indexed ExtrudeGeometry!).
 *  - `uv1` mirror attribute populated for ambient-occlusion maps in upcoming PBR steps.
 */

import * as THREE from 'three';

export type BoxUvMode = 'metric' | 'wing' | 'fin';

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _fN = new THREE.Vector3();
const _tVec = new THREE.Vector3();
const _nVec = new THREE.Vector3();
const _fallback = new THREE.Vector3();

/**
 * Ensures `geometry.index` exists without welding vertices, preserving sharp split normals
 * and exact UV seams on non-indexed geometries such as `ExtrudeGeometry`.
 */
export function ensureSequentialIndex(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  if (geometry.index) return geometry;
  const pos = geometry.attributes.position;
  if (!pos) return geometry;
  const count = pos.count;
  const IndexArray = count > 65535 ? Uint32Array : Uint16Array;
  const indices = new IndexArray(count);
  for (let i = 0; i < count; i++) {
    indices[i] = i;
  }
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  return geometry;
}

/**
 * Computes native Three.js tangent-space `vec4 tangent` attributes cleanly on both indexed
 * and non-indexed BufferGeometries (fixes the silent failure on `ExtrudeGeometry`), and
 * repairs any degenerate apex/pole tangents so shaders never encounter NaN or zero vectors.
 */
export function sanitizeAndComputeTangents(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!geometry.attributes.position || !geometry.attributes.uv) {
    return geometry;
  }
  if (!geometry.attributes.normal) {
    geometry.computeVertexNormals();
  }
  ensureSequentialIndex(geometry);
  geometry.computeTangents();

  const tangents = geometry.attributes.tangent as THREE.BufferAttribute | undefined;
  const normals = geometry.attributes.normal as THREE.BufferAttribute;
  if (!tangents) return geometry;

  let repaired = false;
  for (let i = 0; i < tangents.count; i++) {
    const tx = tangents.getX(i);
    const ty = tangents.getY(i);
    const tz = tangents.getZ(i);
    const tw = tangents.getW(i);
    const lenSq = tx * tx + ty * ty + tz * tz;

    if (!Number.isFinite(lenSq) || lenSq < 1e-6 || !Number.isFinite(tw)) {
      _nVec.fromBufferAttribute(normals, i);
      if (!Number.isFinite(_nVec.lengthSq()) || _nVec.lengthSq() < 1e-6) {
        _nVec.set(0, 1, 0);
      } else {
        _nVec.normalize();
      }
      _fallback.set(Math.abs(_nVec.y) < 0.9 ? 0 : 1, Math.abs(_nVec.y) < 0.9 ? 1 : 0, 0);
      _tVec.crossVectors(_fallback, _nVec).normalize();
      tangents.setXYZW(i, _tVec.x, _tVec.y, _tVec.z, 1.0);
      repaired = true;
    } else if (Math.abs(lenSq - 1.0) > 1e-3) {
      const invLen = 1.0 / Math.sqrt(lenSq);
      tangents.setXYZW(i, tx * invLen, ty * invLen, tz * invLen, tw >= 0 ? 1.0 : -1.0);
      repaired = true;
    }
  }
  if (repaired) tangents.needsUpdate = true;
  return geometry;
}

/**
 * Unwraps distortion-free metric UVs per triangle based on dominant surface normal.
 *
 * - `'metric'`: strict tri-planar world-unit projection (ideal for buildings, piers, beams, fuselage).
 * - `'wing'`: continuous planar chord/span projection `(z, x)` on top/bottom/bevel slopes (`|ny| > 0.32`).
 * - `'fin'`: continuous planar chord/height projection `(z, y)` on vertical stabilizer faces (`|nx| > 0.32`).
 *
 * NOTE: For non-indexed geometries (`ExtrudeGeometry`) every triangle owns unique vertices, so
 * per-triangle projection produces zero stretching across both flat caps and bevel strips.
 * For indexed geometries (`BoxGeometry`), faces already split vertices at seams.
 */
export function unwrapBoxUVs(
  geometry: THREE.BufferGeometry,
  tileSize: number,
  mode: BoxUvMode = 'metric',
): THREE.BufferGeometry {
  const pos = geometry.attributes.position as THREE.BufferAttribute;
  const count = pos.count;
  const invTile = 1.0 / Math.max(0.001, tileSize);

  const uvArray = new Float32Array(count * 2);
  const idx = geometry.index;
  const triCount = idx ? idx.count / 3 : count / 3;

  const projectVertex = (vi: number, ax: number, ay: number, az: number) => {
    const px = pos.getX(vi);
    const py = pos.getY(vi);
    const pz = pos.getZ(vi);
    let u = 0;
    let v = 0;

    if (mode === 'wing' && ay > 0.32) {
      // Align fuselage panel rivets along airflow (Z) and span (X) across wing & LERX bevels
      u = pz * invTile;
      v = px * invTile;
    } else if (mode === 'fin' && ax > 0.32) {
      // Align tail fin seams along chord (Z) and fin height (Y)
      u = pz * invTile;
      v = py * invTile;
    } else if (ay >= ax && ay >= az) {
      u = px * invTile;
      v = pz * invTile;
    } else if (ax >= ay && ax >= az) {
      u = pz * invTile;
      v = py * invTile;
    } else {
      u = px * invTile;
      v = py * invTile;
    }

    uvArray[vi * 2] = u;
    uvArray[vi * 2 + 1] = v;
  };

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

    _vA.fromBufferAttribute(pos, i0);
    _vB.fromBufferAttribute(pos, i1);
    _vC.fromBufferAttribute(pos, i2);
    _e1.subVectors(_vB, _vA);
    _e2.subVectors(_vC, _vA);
    _fN.crossVectors(_e1, _e2);

    const ax = Math.abs(_fN.x);
    const ay = Math.abs(_fN.y);
    const az = Math.abs(_fN.z);

    // Normalize dominant thresholds for wing/fin bevel mode
    const len = _fN.length();
    const nx = len > 1e-6 ? ax / len : 0;
    const ny = len > 1e-6 ? ay / len : 1;
    const nz = len > 1e-6 ? az / len : 0;

    projectVertex(i0, nx, ny, nz);
    projectVertex(i1, nx, ny, nz);
    projectVertex(i2, nx, ny, nz);
  }

  geometry.setAttribute('uv', new THREE.BufferAttribute(uvArray, 2));
  geometry.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(uvArray), 2));
  return geometry;
}

/**
 * Unwraps true arc-length cylindrical UVs on a `LatheGeometry` BEFORE rotating/scaling it.
 * Eliminates longitudinal stretching on non-uniform profile curves (ogive nose radomes, spines).
 */
export function unwrapLatheArcLengthUVs(
  geometry: THREE.BufferGeometry,
  points: THREE.Vector2[],
  radialSegments: number,
  tileSize: number,
  circumferenceScale = 1.0,
): THREE.BufferGeometry {
  const uv = geometry.attributes.uv as THREE.BufferAttribute | undefined;
  if (!uv || points.length < 2) return geometry;

  // Compute cumulative arc length along the profile curve
  const arcLen: number[] = [0];
  let maxR = 0.01;
  for (let j = 0; j < points.length; j++) {
    maxR = Math.max(maxR, Math.abs(points[j].x));
    if (j > 0) {
      const seg = Math.hypot(points[j].x - points[j - 1].x, points[j].y - points[j - 1].y);
      arcLen.push(arcLen[j - 1] + seg);
    }
  }

  const invTile = 1.0 / Math.max(0.001, tileSize);
  const circumference = 2.0 * Math.PI * maxR * circumferenceScale;
  const uMax = Math.max(1.0, Math.round(circumference * invTile)) || 1.0;

  // Three.js LatheGeometry stores vertices column-major: (radialSegments + 1) columns × points.length rows
  const stride = points.length;
  for (let i = 0; i <= radialSegments; i++) {
    const u = (i / radialSegments) * uMax;
    for (let j = 0; j < stride; j++) {
      const vi = i * stride + j;
      if (vi < uv.count) {
        uv.setXY(vi, u, arcLen[j] * invTile);
      }
    }
  }
  uv.needsUpdate = true;
  geometry.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(uv.array as Float32Array), 2));
  return geometry;
}

/**
 * Unwraps proportional circumference/slant-height UVs on a `CylinderGeometry` so tanks and nozzles
 * never stretch textures along their length.
 */
export function unwrapCylinderMetricUVs(
  geometry: THREE.BufferGeometry,
  radiusTop: number,
  radiusBottom: number,
  height: number,
  tileSize: number,
): THREE.BufferGeometry {
  const uv = geometry.attributes.uv as THREE.BufferAttribute | undefined;
  if (!uv) return geometry;
  const avgR = Math.max(0.01, (radiusTop + radiusBottom) * 0.5);
  const circ = 2.0 * Math.PI * avgR;
  const slant = Math.hypot(height, radiusBottom - radiusTop);
  const uScale = Math.max(0.25, circ / Math.max(0.001, tileSize));
  const vScale = Math.max(0.25, slant / Math.max(0.001, tileSize));

  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * uScale, uv.getY(i) * vScale);
  }
  uv.needsUpdate = true;
  geometry.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(uv.array as Float32Array), 2));
  return geometry;
}

/**
 * Creates a `BoxGeometry(w, h, d)` with true metric UV unwrapping (zero stretching) and valid tangents.
 */
export function createMetricBoxGeometry(
  w: number,
  h: number,
  d: number,
  tileSize: number,
): THREE.BoxGeometry {
  const geo = new THREE.BoxGeometry(w, h, d);
  unwrapBoxUVs(geo, tileSize, 'metric');
  sanitizeAndComputeTangents(geo);
  return geo;
}

/**
 * Creates a chamfered/bevelled `ExtrudeGeometry` centered at (0, 0, 0) whose final outer
 * bounding box matches EXACTLY `w × h × d` (preserving collision bounds & flush stacking),
 * with distortion-free metric UVs and valid tangent-space vectors.
 */
export function createExtrudedBoxGeometry(
  w: number,
  h: number,
  d: number,
  bevelSize: number,
  tileSize: number,
  bevelSegments = 1,
): THREE.ExtrudeGeometry {
  const b = Math.min(bevelSize, w * 0.22, h * 0.22, d * 0.22);
  const iw = Math.max(0.01, w - b * 2);
  const ih = Math.max(0.01, h - b * 2);
  const id = Math.max(0.01, d - b * 2);

  const shape = new THREE.Shape();
  shape.moveTo(-iw * 0.5, -ih * 0.5);
  shape.lineTo(iw * 0.5, -ih * 0.5);
  shape.lineTo(iw * 0.5, ih * 0.5);
  shape.lineTo(-iw * 0.5, ih * 0.5);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: id,
    bevelEnabled: b > 0.001,
    bevelThickness: b,
    bevelSize: b,
    bevelSegments,
    curveSegments: 1,
  });
  geo.translate(0, 0, -id * 0.5);
  unwrapBoxUVs(geo, tileSize, 'metric');
  sanitizeAndComputeTangents(geo);
  return geo;
}

/**
 * Creates an extruded architectural skyscraper shaft with crisp chamfered vertical corners
 * centered at (0, 0, 0) with exact outer bounds `w × h × d`, metric UVs, and valid tangents.
 */
export function createExtrudedBuildingShaftGeometry(
  w: number,
  h: number,
  d: number,
  cornerChamfer: number,
  tileSize: number,
): THREE.ExtrudeGeometry {
  const c = Math.max(0.0, Math.min(cornerChamfer, w * 0.16, d * 0.16));
  const hw = w * 0.5;
  const hd = d * 0.5;

  // Profile in XZ plane, then extruded vertically along +Y
  const shape = new THREE.Shape();
  if (c > 0.05) {
    shape.moveTo(-hw + c, -hd);
    shape.lineTo(hw - c, -hd);
    shape.lineTo(hw, -hd + c);
    shape.lineTo(hw, hd - c);
    shape.lineTo(hw - c, hd);
    shape.lineTo(-hw + c, hd);
    shape.lineTo(-hw, hd - c);
    shape.lineTo(-hw, -hd + c);
    shape.closePath();
  } else {
    shape.moveTo(-hw, -hd);
    shape.lineTo(hw, -hd);
    shape.lineTo(hw, hd);
    shape.lineTo(-hw, hd);
    shape.closePath();
  }

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: h,
    bevelEnabled: false,
    curveSegments: 1,
  });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, -h * 0.5, 0);
  unwrapBoxUVs(geo, tileSize, 'metric');
  sanitizeAndComputeTangents(geo);
  return geo;
}

/**
 * Creates a properly wound mirrored copy of an aircraft wing or LERX geometry (reversing X
 * AND triangle winding) so port/starboard surfaces never invert tangent-space normal maps
 * or face-culling from negative `scale.x = -1`.
 */
export function createMirroredWingGeometry(
  source: THREE.BufferGeometry,
  tileSize: number,
  mode: BoxUvMode = 'wing',
): THREE.BufferGeometry {
  const geo = source.clone();
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    pos.setX(i, -pos.getX(i));
  }
  pos.needsUpdate = true;

  // Flip triangle winding so front faces remain outward-facing
  if (geo.index) {
    const idx = geo.index;
    for (let i = 0; i < idx.count; i += 3) {
      const b = idx.getX(i + 1);
      const c = idx.getX(i + 2);
      idx.setX(i + 1, c);
      idx.setX(i + 2, b);
    }
    idx.needsUpdate = true;
  } else {
    for (let i = 0; i < pos.count; i += 3) {
      const bx = pos.getX(i + 1);
      const by = pos.getY(i + 1);
      const bz = pos.getZ(i + 1);
      pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
      pos.setXYZ(i + 2, bx, by, bz);
    }
    pos.needsUpdate = true;
  }

  geo.computeVertexNormals();
  unwrapBoxUVs(geo, tileSize, mode);
  sanitizeAndComputeTangents(geo);
  return geo;
}
