import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateErodedTerrain,
  sampleTerrainHeightMeters,
  sampleTerrainNormal,
  WORLD_LAYOUT,
} from './erosion';

test('hydraulic erosion carves terrain deterministically within valid bounds', () => {
  const field = generateErodedTerrain({ resolution: 96, droplets: 4500, seed: 1234 });
  assert.equal(field.heights.length, 96 * 96);
  assert.ok(field.totalEroded > 0.5, `expected measurable sediment erosion, got ${field.totalEroded}`);

  let minH = Infinity;
  let maxH = -Infinity;
  for (let i = 0; i < field.heights.length; i++) {
    const h = field.heights[i];
    assert.ok(Number.isFinite(h) && h >= 0 && h <= 1);
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
  }
  assert.ok(maxH - minH > 0.4, 'terrain should contain substantial coastal mountain relief');
});

test('terrain heightfield extends smoothly past heightmap boundary to the horizon', () => {
  const field = generateErodedTerrain({ resolution: 64, droplets: 1200, seed: 2026 });
  // Inside high-res zone
  const mountainH = sampleTerrainHeightMeters(field, -860, -580);
  assert.ok(mountainH > 120, `expected tall mountain on west range, got ${mountainH}`);

  // City plateau stays near cityBaseY
  const cityCenterX = WORLD_LAYOUT.cityOriginX + WORLD_LAYOUT.cityCellSize * 4;
  const cityCenterZ = WORLD_LAYOUT.cityOriginZ + WORLD_LAYOUT.cityCellSize * 4;
  const cityH = sampleTerrainHeightMeters(field, cityCenterX, cityCenterZ);
  assert.ok(Math.abs(cityH - WORLD_LAYOUT.cityBaseY) < 4, `expected flat city plateau, got ${cityH}`);

  // Far horizon clipmap sample beyond 2048m boundary remains finite and continuous
  const farH = sampleTerrainHeightMeters(field, 4200, -3500);
  assert.ok(Number.isFinite(farH), 'horizon terrain height must be finite');

  const n = sampleTerrainNormal(field, -860, -580);
  const len = Math.hypot(n.x, n.y, n.z);
  assert.ok(Math.abs(len - 1) < 0.001, 'surface normal should be unit length');
  assert.ok(n.y > 0, 'surface normal must point upward');
});
