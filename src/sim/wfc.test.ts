import test from 'node:test';
import assert from 'node:assert/strict';
import { generateWfcCity } from './wfc';

test('WFC city collapses every cell with valid matching road sockets across neighbors', () => {
  const city = generateWfcCity(9, 64, 918273, 4);
  assert.equal(city.cells.length, 81);
  assert.ok(city.roadCount > 12, `expected connected street network, got ${city.roadCount} road tiles`);
  assert.ok(city.buildingCount > 40, `expected rich skyline buildings, got ${city.buildingCount}`);

  const at = (gx: number, gz: number) => city.cells[gz * city.size + gx];

  // Bridge approach cell on west edge must connect East and West
  const bridgeCell = at(0, 4);
  assert.equal(bridgeCell.isBridgeApproach, true);
  assert.equal(bridgeCell.tile.sockets[3], 1, 'bridge approach must open west to suspension bridge');
  assert.equal(bridgeCell.buildings.length, 0, 'bridge approach must stay clear of buildings');

  // Verify N/E/S/W socket invariants on every interior neighbor pair
  for (let gz = 0; gz < city.size; gz++) {
    for (let gx = 0; gx < city.size; gx++) {
      const c = at(gx, gz);
      if (gx + 1 < city.size) {
        const east = at(gx + 1, gz);
        assert.equal(
          c.tile.sockets[1],
          east.tile.sockets[3],
          `E/W socket mismatch between (${gx},${gz})=${c.tile.kind} and (${gx + 1},${gz})=${east.tile.kind}`,
        );
      }
      if (gz + 1 < city.size) {
        const south = at(gx, gz + 1);
        assert.equal(
          c.tile.sockets[2],
          south.tile.sockets[0],
          `S/N socket mismatch between (${gx},${gz})=${c.tile.kind} and (${gx},${gz + 1})=${south.tile.kind}`,
        );
      }
    }
  }
});

test('WFC city produces deterministic results for identical seeds', () => {
  const a = generateWfcCity(7, 64, 4242, 3);
  const b = generateWfcCity(7, 64, 4242, 3);
  assert.deepEqual(
    a.cells.map((c) => c.tile.kind),
    b.cells.map((c) => c.tile.kind),
  );
  assert.equal(a.buildingCount, b.buildingCount);
});
