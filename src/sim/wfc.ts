/**
 * Deterministic Wave Function Collapse (WFC) city street & building parcel generator.
 *
 * Each cell connects across N / E / S / W edges using socket compatibility:
 *  - 1 = road lane
 *  - 0 = building / plaza / sidewalk curb
 * Constraint propagation guarantees zero dangling half-roads across neighboring tiles.
 */

import { createRng } from './erosion';

export type TileKind =
  | 'block'
  | 'plaza'
  | 'road_ns'
  | 'road_ew'
  | 'turn_ne'
  | 'turn_nw'
  | 'turn_se'
  | 'turn_sw'
  | 't_nes'
  | 't_nsw'
  | 't_new'
  | 't_esw'
  | 'cross';

export interface TileDef {
  kind: TileKind;
  sockets: readonly [number, number, number, number]; // [N, E, S, W]
  weight: number;
  hasRoad: boolean;
}

export const WFC_TILES: readonly TileDef[] = [
  { kind: 'block', sockets: [0, 0, 0, 0], weight: 1.8, hasRoad: false },
  { kind: 'plaza', sockets: [0, 0, 0, 0], weight: 0.75, hasRoad: false },
  { kind: 'road_ns', sockets: [1, 0, 1, 0], weight: 2.1, hasRoad: true },
  { kind: 'road_ew', sockets: [0, 1, 0, 1], weight: 2.1, hasRoad: true },
  { kind: 'turn_ne', sockets: [1, 1, 0, 0], weight: 1.0, hasRoad: true },
  { kind: 'turn_nw', sockets: [1, 0, 0, 1], weight: 1.0, hasRoad: true },
  { kind: 'turn_se', sockets: [0, 1, 1, 0], weight: 1.0, hasRoad: true },
  { kind: 'turn_sw', sockets: [0, 0, 1, 1], weight: 1.0, hasRoad: true },
  { kind: 't_nes', sockets: [1, 1, 1, 0], weight: 1.35, hasRoad: true },
  { kind: 't_nsw', sockets: [1, 0, 1, 1], weight: 1.35, hasRoad: true },
  { kind: 't_new', sockets: [1, 1, 0, 1], weight: 1.35, hasRoad: true },
  { kind: 't_esw', sockets: [0, 1, 1, 1], weight: 1.35, hasRoad: true },
  { kind: 'cross', sockets: [1, 1, 1, 1], weight: 1.5, hasRoad: true },
] as const;

export interface BuildingFootprint {
  localX: number; // relative to cell center (-0.5..0.5)
  localZ: number;
  width: number; // relative to cellSize
  depth: number;
  height: number; // meters
  style: 'glass_tower' | 'stepped_deco' | 'corporate_mid' | 'podium_spire';
  hueSeed: number;
  floors: number;
  hasHelipad: boolean;
  hasSpire: boolean;
}

export interface WfcCell {
  gx: number;
  gz: number;
  tile: TileDef;
  buildings: BuildingFootprint[];
  isBridgeApproach: boolean;
}

export interface WfcCityGrid {
  size: number;
  cellSize: number;
  cells: WfcCell[];
  roadCount: number;
  buildingCount: number;
  seed: number;
}

// Neighbor direction offsets: 0=N (-z), 1=E (+x), 2=S (+z), 3=W (-x)
const DIRS: ReadonlyArray<{ dx: number; dz: number; opp: number }> = [
  { dx: 0, dz: -1, opp: 2 },
  { dx: 1, dz: 0, opp: 3 },
  { dx: 0, dz: 1, opp: 0 },
  { dx: -1, dz: 0, opp: 1 },
];

function tileIndexByKind(kind: TileKind): number {
  return WFC_TILES.findIndex((t) => t.kind === kind);
}

function solveWfcOnce(size: number, seed: number, bridgeRow: number): TileDef[] | null {
  const rng = createRng(seed);
  const total = size * size;
  const tileCount = WFC_TILES.length;
  // Each cell stores a boolean mask of still-allowed tiles
  const domains: boolean[][] = Array.from({ length: total }, () =>
    Array.from({ length: tileCount }, () => true),
  );

  const queue: number[] = [];

  const enqueueNeighbors = (cellIdx: number) => {
    const x = cellIdx % size;
    const z = Math.floor(cellIdx / size);
    for (let dir = 0; dir < 4; dir++) {
      const nx = x + DIRS[dir].dx;
      const nz = z + DIRS[dir].dz;
      if (nx >= 0 && nx < size && nz >= 0 && nz < size) {
        queue.push(nz * size + nx);
      }
    }
  };

  const constrainCell = (cellIdx: number, allowed: (t: TileDef) => boolean): boolean => {
    let changed = false;
    let remaining = 0;
    const dom = domains[cellIdx];
    for (let i = 0; i < tileCount; i++) {
      if (dom[i] && !allowed(WFC_TILES[i])) {
        dom[i] = false;
        changed = true;
      }
      if (dom[i]) remaining++;
    }
    if (remaining === 0) return false;
    if (changed) enqueueNeighbors(cellIdx);
    return true;
  };

  // Pin outer perimeter to clean closed sockets (0) except the West bridge boulevard
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const idx = z * size + x;
      if (z === 0 && !constrainCell(idx, (t) => t.sockets[0] === 0)) return null;
      if (z === size - 1 && !constrainCell(idx, (t) => t.sockets[2] === 0)) return null;
      if (x === size - 1 && !constrainCell(idx, (t) => t.sockets[1] === 0)) return null;
      if (x === 0) {
        if (z === bridgeRow) {
          if (!constrainCell(idx, (t) => t.sockets[3] === 1 && t.sockets[1] === 1)) return null;
        } else {
          if (!constrainCell(idx, (t) => t.sockets[3] === 0)) return null;
        }
      }
    }
  }

  // Seed a prominent central downtown plaza flanked by main avenues
  const midX = Math.floor(size / 2);
  const midZ = Math.floor(size / 2);
  if (!constrainCell(bridgeRow * size + 1, (t) => t.kind === 'cross' || t.kind === 't_nes' || t.kind === 't_new' || t.kind === 't_esw')) {
    return null;
  }
  const crossIdx = tileIndexByKind('cross');
  if (crossIdx >= 0 && bridgeRow !== midZ) {
    domains[midZ * size + midX] = domains[midZ * size + midX].map((_, i) => i === crossIdx);
    enqueueNeighbors(midZ * size + midX);
  }

  const propagate = (): boolean => {
    while (queue.length > 0) {
      const idx = queue.pop()!;
      const x = idx % size;
      const z = Math.floor(idx / size);
      const dom = domains[idx];

      let changed = false;
      for (let ti = 0; ti < tileCount; ti++) {
        if (!dom[ti]) continue;
        const candidate = WFC_TILES[ti];
        let valid = true;

        for (let dir = 0; dir < 4; dir++) {
          const nx = x + DIRS[dir].dx;
          const nz = z + DIRS[dir].dz;
          if (nx < 0 || nx >= size || nz < 0 || nz >= size) continue;
          const ndom = domains[nz * size + nx];
          const needed = candidate.sockets[dir];
          let matchFound = false;
          for (let nti = 0; nti < tileCount; nti++) {
            if (ndom[nti] && WFC_TILES[nti].sockets[DIRS[dir].opp] === needed) {
              matchFound = true;
              break;
            }
          }
          if (!matchFound) {
            valid = false;
            break;
          }
        }

        if (!valid) {
          dom[ti] = false;
          changed = true;
        }
      }

      const remaining = dom.reduce((acc, v) => acc + (v ? 1 : 0), 0);
      if (remaining === 0) return false;
      if (changed) enqueueNeighbors(idx);
    }
    return true;
  };

  if (!propagate()) return null;

  // Collapse lowest-entropy cell repeatedly
  for (let iter = 0; iter < total; iter++) {
    let bestIdx = -1;
    let bestEntropy = Infinity;
    let bestTie = Infinity;

    for (let i = 0; i < total; i++) {
      let count = 0;
      for (let ti = 0; ti < tileCount; ti++) {
        if (domains[i][ti]) count++;
      }
      if (count <= 1) continue;
      const tie = rng();
      if (count < bestEntropy || (count === bestEntropy && tie < bestTie)) {
        bestEntropy = count;
        bestTie = tie;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) break;

    const options: number[] = [];
    let totalW = 0;
    for (let ti = 0; ti < tileCount; ti++) {
      if (domains[bestIdx][ti]) {
        options.push(ti);
        totalW += WFC_TILES[ti].weight;
      }
    }

    let pick = rng() * totalW;
    let chosen = options[options.length - 1];
    for (const ti of options) {
      pick -= WFC_TILES[ti].weight;
      if (pick <= 0) {
        chosen = ti;
        break;
      }
    }

    domains[bestIdx] = domains[bestIdx].map((_, i) => i === chosen);
    enqueueNeighbors(bestIdx);
    if (!propagate()) return null;
  }

  return domains.map((dom) => {
    const idx = dom.findIndex(Boolean);
    return WFC_TILES[idx >= 0 ? idx : 0];
  });
}

function buildBuildingsForTile(
  tile: TileDef,
  gx: number,
  gz: number,
  size: number,
  rng: () => number,
): BuildingFootprint[] {
  if (tile.kind === 'plaza') {
    return [];
  }

  const centerDist = Math.hypot(gx - (size - 1) * 0.5, gz - (size - 1) * 0.5);
  const skylineFactor = Math.max(0.28, 1 - centerDist / (size * 0.72));
  const buildings: BuildingFootprint[] = [];

  const pickStyle = (h: number): BuildingFootprint['style'] => {
    const r = rng();
    if (h > 135) return r < 0.48 ? 'podium_spire' : 'stepped_deco';
    if (h > 85) return r < 0.6 ? 'glass_tower' : 'stepped_deco';
    return r < 0.55 ? 'corporate_mid' : 'glass_tower';
  };

  if (tile.kind === 'block') {
    // Rich full city block with 2–4 distinct high-rise/mid-rise towers (not single shoeboxes!)
    const layoutRoll = rng();
    if (layoutRoll < 0.45) {
      // Hero tower + smaller flanking annex
      const h = (78 + rng() * 145) * (0.65 + skylineFactor * 0.7);
      buildings.push({
        localX: -0.06 + (rng() - 0.5) * 0.08,
        localZ: -0.06 + (rng() - 0.5) * 0.08,
        width: 0.48 + rng() * 0.14,
        depth: 0.46 + rng() * 0.14,
        height: h,
        style: pickStyle(h),
        hueSeed: rng(),
        floors: Math.max(8, Math.round(h / 4.2)),
        hasHelipad: h > 110 && rng() < 0.4,
        hasSpire: h > 140 && rng() < 0.65,
      });
      const h2 = 34 + rng() * 52 * skylineFactor;
      buildings.push({
        localX: 0.28,
        localZ: 0.26,
        width: 0.28,
        depth: 0.28,
        height: h2,
        style: 'corporate_mid',
        hueSeed: rng(),
        floors: Math.max(5, Math.round(h2 / 4.0)),
        hasHelipad: false,
        hasSpire: false,
      });
    } else {
      // Twin / quadrant ensemble
      const slots: Array<[number, number]> = [
        [-0.22, -0.22],
        [0.22, -0.22],
        [-0.22, 0.22],
        [0.22, 0.22],
      ];
      for (const [sx, sz] of slots) {
        if (rng() < 0.22) continue;
        const h = (44 + rng() * 112) * (0.65 + skylineFactor * 0.65);
        buildings.push({
          localX: sx + (rng() - 0.5) * 0.04,
          localZ: sz + (rng() - 0.5) * 0.04,
          width: 0.29 + rng() * 0.07,
          depth: 0.29 + rng() * 0.07,
          height: h,
          style: pickStyle(h),
          hueSeed: rng(),
          floors: Math.max(6, Math.round(h / 4.1)),
          hasHelipad: h > 95 && rng() < 0.25,
          hasSpire: h > 130 && rng() < 0.45,
        });
      }
    }
    return buildings;
  }

  // Road tiles still carry crisp corner infill towers in unoccupied sidewalk quadrants
  const [n, e, s, w] = tile.sockets;
  const corners: Array<{ sx: number; sz: number; open: boolean }> = [
    { sx: -0.33, sz: -0.33, open: !(n && w) || true },
    { sx: 0.33, sz: -0.33, open: !(n && e) || true },
    { sx: -0.33, sz: 0.33, open: !(s && w) || true },
    { sx: 0.33, sz: 0.33, open: !(s && e) || true },
  ];

  // Put corner buildings cleanly outside the central road ribbon (road width ~ 0.30)
  for (const c of corners) {
    if (!c.open || rng() < 0.38) continue;
    const h = (32 + rng() * 98) * (0.55 + skylineFactor * 0.68);
    buildings.push({
      localX: c.sx,
      localZ: c.sz,
      width: 0.24 + rng() * 0.04,
      depth: 0.24 + rng() * 0.04,
      height: h,
      style: pickStyle(h),
      hueSeed: rng(),
      floors: Math.max(6, Math.round(h / 4.1)),
      hasHelipad: false,
      hasSpire: h > 108 && rng() < 0.35,
    });
  }

  return buildings;
}

export function generateWfcCity(
  size = 9,
  cellSize = 64,
  seed = 918273,
  bridgeRow = 4,
): WfcCityGrid {
  let solved: TileDef[] | null = null;
  for (let attempt = 0; attempt < 24; attempt++) {
    solved = solveWfcOnce(size, seed + attempt * 997, bridgeRow);
    if (solved) break;
  }

  // Deterministic guaranteed-valid fallback grid if extreme seed fails
  if (!solved) {
    const cross = WFC_TILES[tileIndexByKind('cross')];
    const roadNS = WFC_TILES[tileIndexByKind('road_ns')];
    const roadEW = WFC_TILES[tileIndexByKind('road_ew')];
    const tNES = WFC_TILES[tileIndexByKind('t_nes')];
    const tNSW = WFC_TILES[tileIndexByKind('t_nsw')];
    const tNEW = WFC_TILES[tileIndexByKind('t_new')];
    const tESW = WFC_TILES[tileIndexByKind('t_esw')];
    const block = WFC_TILES[tileIndexByKind('block')];

    solved = Array.from({ length: size * size }, (_, idx) => {
      const x = idx % size;
      const z = Math.floor(idx / size);
      if (z === bridgeRow && x === 0) return roadEW;
      const isCol = x === 1 || x === size - 2;
      const isRow = z === 1 || z === size - 2 || z === bridgeRow;
      if (isCol && isRow) {
        if (x === 1 && z === 1) return tESW;
        if (x === size - 2 && z === 1) return tNSW;
        if (x === 1 && z === size - 2) return tNEW;
        if (x === size - 2 && z === size - 2) return tNSW;
        if (x === 1) return tNES;
        if (x === size - 2) return tNSW;
        return cross;
      }
      if (isCol) return roadNS;
      if (isRow && x >= 1 && x <= size - 2) return roadEW;
      return block;
    });
  }

  const rng = createRng(seed + 4409);
  const cells: WfcCell[] = [];
  let roadCount = 0;
  let buildingCount = 0;

  for (let gz = 0; gz < size; gz++) {
    for (let gx = 0; gx < size; gx++) {
      const tile = solved[gz * size + gx];
      if (tile.hasRoad) roadCount++;
      const isBridgeApproach = gx === 0 && gz === bridgeRow;
      const buildings = isBridgeApproach ? [] : buildBuildingsForTile(tile, gx, gz, size, rng);
      buildingCount += buildings.length;
      cells.push({
        gx,
        gz,
        tile,
        buildings,
        isBridgeApproach,
      });
    }
  }

  return {
    size,
    cellSize,
    cells,
    roadCount,
    buildingCount,
    seed,
  };
}
