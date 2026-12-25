import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  createExtrudedBoxGeometry,
  createExtrudedBuildingShaftGeometry,
  createMetricBoxGeometry,
  createMirroredWingGeometry,
  sanitizeAndComputeTangents,
  unwrapBoxUVs,
  unwrapCylinderMetricUVs,
  unwrapLatheArcLengthUVs,
} from './geometryUtils.ts';

function assertValidTangents(geo: THREE.BufferGeometry, label: string) {
  assert.ok(geo.index, `${label}: must be indexed for Three.js computeTangents()`);
  assert.ok(geo.attributes.uv, `${label}: missing uv attribute`);
  assert.ok(geo.attributes.uv1, `${label}: missing uv1 attribute`);
  const tangents = geo.attributes.tangent as THREE.BufferAttribute | undefined;
  assert.ok(tangents, `${label}: missing tangent attribute`);
  assert.equal(tangents.itemSize, 4, `${label}: tangent itemSize must be 4`);
  assert.equal(tangents.count, geo.attributes.position.count, `${label}: tangent count mismatch`);

  for (let i = 0; i < tangents.count; i++) {
    const tx = tangents.getX(i);
    const ty = tangents.getY(i);
    const tz = tangents.getZ(i);
    const tw = tangents.getW(i);
    const len = Math.hypot(tx, ty, tz);
    assert.ok(Number.isFinite(len) && Math.abs(len - 1.0) < 0.02, `${label}: invalid tangent length ${len} at vertex ${i}`);
    assert.ok(Math.abs(tw) === 1.0, `${label}: tangent handedness w must be +/-1 at vertex ${i}, got ${tw}`);
  }
}

test('createExtrudedBoxGeometry keeps exact outer bounds and valid tangents', () => {
  const geo = createExtrudedBoxGeometry(2.05, 0.96, 8.8, 0.1, 3.8, 2);
  geo.computeBoundingBox();
  const size = new THREE.Vector3();
  geo.boundingBox!.getSize(size);
  assert.ok(Math.abs(size.x - 2.05) < 0.02, `expected width ~2.05, got ${size.x}`);
  assert.ok(Math.abs(size.y - 0.96) < 0.02, `expected height ~0.96, got ${size.y}`);
  assert.ok(Math.abs(size.z - 8.8) < 0.02, `expected depth ~8.8, got ${size.z}`);
  assertValidTangents(geo, 'fuselage');
});

test('createExtrudedBuildingShaftGeometry produces chamfered tower bounds, metric UVs & tangents', () => {
  const geo = createExtrudedBuildingShaftGeometry(24, 120, 18, 1.0, 14);
  geo.computeBoundingBox();
  const size = new THREE.Vector3();
  geo.boundingBox!.getSize(size);
  assert.ok(Math.abs(size.x - 24) < 0.05, `expected width 24, got ${size.x}`);
  assert.ok(Math.abs(size.y - 120) < 0.05, `expected height 120, got ${size.y}`);
  assert.ok(Math.abs(size.z - 18) < 0.05, `expected depth 18, got ${size.z}`);
  assertValidTangents(geo, 'buildingShaft');

  // Verify metric UV span reflects physical building height (120 / 14 ≈ 8.57 repeats)
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < uv.count; i++) {
    minV = Math.min(minV, uv.getY(i));
    maxV = Math.max(maxV, uv.getY(i));
  }
  assert.ok(Math.abs((maxV - minV) - 120 / 14) < 0.2, `expected vertical UV span ~8.57, got ${maxV - minV}`);
});

test('createMetricBoxGeometry produces proportional UVs with zero aspect stretching', () => {
  const geo = createMetricBoxGeometry(10, 100, 6, 10);
  assertValidTangents(geo, 'bridgeTowerLeg');
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  let maxU = -Infinity;
  let minU = Infinity;
  let maxV = -Infinity;
  let minV = Infinity;
  for (let i = 0; i < uv.count; i++) {
    minU = Math.min(minU, uv.getX(i));
    maxU = Math.max(maxU, uv.getX(i));
    minV = Math.min(minV, uv.getY(i));
    maxV = Math.max(maxV, uv.getY(i));
  }
  assert.ok(Math.abs((maxU - minU) - 1.0) < 0.05, `expected horizontal UV span ~1.0, got ${maxU - minU}`);
  assert.ok(Math.abs((maxV - minV) - 10.0) < 0.05, `expected vertical UV span ~10.0, got ${maxV - minV}`);
});

test('LatheGeometry arc-length unwrapping + CylinderGeometry + mirrored wing winding', () => {
  const nosePts = [
    new THREE.Vector2(1.02, 0),
    new THREE.Vector2(0.95, -0.85),
    new THREE.Vector2(0.74, -2.0),
    new THREE.Vector2(0.42, -3.3),
    new THREE.Vector2(0.05, -4.5),
  ];
  const nose = new THREE.LatheGeometry(nosePts, 20);
  unwrapLatheArcLengthUVs(nose, nosePts, 20, 3.8, 0.82);
  nose.rotateX(Math.PI / 2);
  sanitizeAndComputeTangents(nose);
  assertValidTangents(nose, 'noseLathe');

  const tank = new THREE.CylinderGeometry(0.26, 0.22, 3.6, 12);
  unwrapCylinderMetricUVs(tank, 0.26, 0.22, 3.6, 3.8);
  tank.rotateX(Math.PI / 2);
  sanitizeAndComputeTangents(tank);
  assertValidTangents(tank, 'fuelTank');

  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, 2);
  wingShape.lineTo(5.9, -1.6);
  wingShape.lineTo(5.9, -2.9);
  wingShape.lineTo(0, -2.7);
  wingShape.closePath();
  const rightWing = new THREE.ExtrudeGeometry(wingShape, { depth: 0.2, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.06, bevelSegments: 2 });
  rightWing.rotateX(-Math.PI / 2);
  unwrapBoxUVs(rightWing, 3.8, 'wing');
  sanitizeAndComputeTangents(rightWing);
  assertValidTangents(rightWing, 'rightWing');

  const leftWing = createMirroredWingGeometry(rightWing, 3.8, 'wing');
  assertValidTangents(leftWing, 'leftWing');
  leftWing.computeBoundingBox();
  assert.ok(leftWing.boundingBox!.min.x < -5.0 && leftWing.boundingBox!.max.x <= 0.1, 'mirrored left wing X bounds invalid');
});
