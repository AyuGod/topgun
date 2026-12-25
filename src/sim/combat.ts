/**
 * Pure flight dynamics, Mach/vapor-cone math, auto-targeting & dynamic switching,
 * lead-angle intercept solver, and combat wave/archetype configuration.
 */

import type { EnemyArchetype } from './types';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface TargetCandidate {
  id: number;
  position: Vec3;
  velocity: Vec3;
  alive: boolean;
  archetype: EnemyArchetype;
  screenX?: number; // 0..1 when projected
  screenY?: number;
  inFront?: boolean;
}

export interface WaveDefinition {
  wave: number;
  enemies: Array<{
    archetype: EnemyArchetype;
    callsign: string;
    hp: number;
    speed: number;
  }>;
}

export const WAVES: readonly WaveDefinition[] = [
  {
    wave: 1,
    enemies: [
      { archetype: 'interceptor', callsign: 'VIPER-1', hp: 55, speed: 128 },
      { archetype: 'interceptor', callsign: 'VIPER-2', hp: 55, speed: 132 },
      { archetype: 'striker', callsign: 'ANVIL-3', hp: 80, speed: 112 },
    ],
  },
  {
    wave: 2,
    enemies: [
      { archetype: 'interceptor', callsign: 'COBRA-1', hp: 65, speed: 142 },
      { archetype: 'striker', callsign: 'HAMMER-2', hp: 90, speed: 118 },
      { archetype: 'interceptor', callsign: 'COBRA-3', hp: 65, speed: 148 },
      { archetype: 'ace', callsign: 'BANDIT-X', hp: 115, speed: 156 },
    ],
  },
  {
    wave: 3,
    enemies: [
      { archetype: 'interceptor', callsign: 'PHANTOM-1', hp: 70, speed: 152 },
      { archetype: 'striker', callsign: 'BASTION-2', hp: 100, speed: 124 },
      { archetype: 'striker', callsign: 'BASTION-3', hp: 100, speed: 124 },
      { archetype: 'ace', callsign: 'SABRE-1', hp: 130, speed: 164 },
      { archetype: 'ace', callsign: 'SABRE-2', hp: 145, speed: 168 },
    ],
  },
] as const;

export const FLIGHT_CONSTANTS = {
  minSpeed: 88, // world units/sec (~340 kts scaled feel)
  cruiseSpeed: 162, // ~Mach 0.65
  maxMilitarySpeed: 215, // ~Mach 0.86
  maxAfterburnerSpeed: 308, // ~Mach 1.23
  machUnitSpeed: 250, // world units/sec corresponding to Mach 1.0
  minAltitude: 18,
  maxAltitude: 1650,
  cannonSpeed: 760,
  missileSpeed: 540,
  lockRange: 4200,
  lockConeCos: Math.cos((28 * Math.PI) / 180),
  lockTimeSec: 0.62,
  autoSwitchRange: 5400,
} as const;

export function speedToMach(speed: number): number {
  return Math.max(0, speed / FLIGHT_CONSTANTS.machUnitSpeed);
}

export function machToKnots(mach: number): number {
  return Math.round(mach * 661.47);
}

/**
 * Prandtl-Glauert transonic condensation vapor cone opacity curve.
 * Snaps dramatically around Mach 0.90–1.08, peaking near Mach 0.99.
 */
export function computeVaporConeIntensity(mach: number, humidityFactor = 1): number {
  if (mach < 0.88 || mach > 1.14) return 0;
  const distFromMach1 = Math.abs(mach - 0.995);
  const band = Math.max(0, 1 - distFromMach1 / 0.115);
  // Crisp snap-in curve
  const shaped = band * band * (3 - 2 * band);
  return Math.min(1, shaped * humidityFactor);
}

/**
 * Afterburner Mach shock-diamond visibility factor.
 */
export function computeShockDiamondIntensity(throttle: number): number {
  if (throttle <= 0.72) return 0.15 * Math.max(0, throttle / 0.72);
  if (throttle <= 1.0) return 0.15 + ((throttle - 0.72) / 0.28) * 0.45;
  return 0.6 + Math.min(1, (throttle - 1.0) / 0.4) * 0.4;
}

/**
 * Select the best auto-target based on forward cone alignment and proximity.
 */
export function pickAutoTarget(
  origin: Vec3,
  forward: Vec3,
  candidates: readonly TargetCandidate[],
): number | null {
  let bestId: number | null = null;
  let bestScore = -Infinity;

  for (const c of candidates) {
    if (!c.alive) continue;
    const dx = c.position.x - origin.x;
    const dy = c.position.y - origin.y;
    const dz = c.position.z - origin.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > FLIGHT_CONSTANTS.autoSwitchRange || dist < 1e-3) continue;
    const align = (dx * forward.x + dy * forward.y + dz * forward.z) / dist;
    const distScore = 1 - dist / FLIGHT_CONSTANTS.autoSwitchRange;
    const score = align * 1.45 + distScore * 0.85;
    if (score > bestScore) {
      bestScore = score;
      bestId = c.id;
    }
  }

  return bestId;
}

/**
 * Dynamically cycle targets forward (+1) or backward (-1), sorted consistently by distance
 * so switching with Tab / T / Q / E feels predictable and snappy.
 */
export function cycleTarget(
  origin: Vec3,
  candidates: readonly TargetCandidate[],
  currentId: number | null,
  direction: 1 | -1 = 1,
): number | null {
  const aliveSorted = candidates
    .filter((c) => c.alive)
    .map((c) => ({
      id: c.id,
      dist: Math.hypot(c.position.x - origin.x, c.position.y - origin.y, c.position.z - origin.z),
    }))
    .sort((a, b) => a.dist - b.dist || a.id - b.id);

  if (aliveSorted.length === 0) return null;
  if (aliveSorted.length === 1) return aliveSorted[0].id;

  const idx = aliveSorted.findIndex((t) => t.id === currentId);
  if (idx === -1) return aliveSorted[0].id;
  const next = (idx + direction + aliveSorted.length) % aliveSorted.length;
  return aliveSorted[next].id;
}

/**
 * Pick the alive target closest to normalized mouse coordinates (0..1, 0..1)
 * within the specified snap radius.
 */
export function pickTargetNearScreenPoint(
  candidates: readonly TargetCandidate[],
  normX: number,
  normY: number,
  maxRadius = 0.085,
): number | null {
  let bestId: number | null = null;
  let bestDist = maxRadius;

  for (const c of candidates) {
    if (!c.alive || !c.inFront || c.screenX === undefined || c.screenY === undefined) continue;
    const d = Math.hypot(c.screenX - normX, c.screenY - normY);
    if (d < bestDist) {
      bestDist = d;
      bestId = c.id;
    }
  }

  return bestId;
}

/**
 * Compute first-order ballistic lead point for gun targeting pipper.
 */
export function computeLeadPoint(
  shooterPos: Vec3,
  targetPos: Vec3,
  targetVel: Vec3,
  projectileSpeed: number = FLIGHT_CONSTANTS.cannonSpeed,
): Vec3 {
  const rx = targetPos.x - shooterPos.x;
  const ry = targetPos.y - shooterPos.y;
  const rz = targetPos.z - shooterPos.z;
  const dist = Math.hypot(rx, ry, rz);
  const t = Math.min(2.2, dist / Math.max(1, projectileSpeed));
  // One refinement step for accurate moving intercepts
  const px = targetPos.x + targetVel.x * t;
  const py = targetPos.y + targetVel.y * t;
  const pz = targetPos.z + targetVel.z * t;
  const t2 = Math.min(2.2, Math.hypot(px - shooterPos.x, py - shooterPos.y, pz - shooterPos.z) / Math.max(1, projectileSpeed));
  return {
    x: targetPos.x + targetVel.x * t2,
    y: targetPos.y + targetVel.y * t2,
    z: targetPos.z + targetVel.z * t2,
  };
}

export function stepLockProgress(
  current: number,
  inConeAndRange: boolean,
  dt: number,
  lockTimeSec: number = FLIGHT_CONSTANTS.lockTimeSec,
  alignmentQuality = 1.0,
): number {
  if (inConeAndRange) {
    // Faster, buttery lock when squarely aligned; smoother gradual build near cone edge
    const rateScale = 0.65 + Math.max(0, Math.min(1, alignmentQuality)) * 0.7;
    return Math.min(1, current + (dt * rateScale) / Math.max(0.05, lockTimeSec));
  }
  // Gentle decay hysteresis so brief high-G jinks don't harshly wipe lock progress
  return Math.max(0, current - dt * 0.48);
}

export function computeKillScore(archetype: EnemyArchetype, wave: number): number {
  const base = archetype === 'ace' ? 450 : archetype === 'striker' ? 280 : 180;
  return base + (wave - 1) * 50;
}

export function normalizeHeadingDeg(forwardX: number, forwardZ: number): number {
  // 0° = North (-Z), 90° = East (+X)
  const rad = Math.atan2(forwardX, -forwardZ);
  return Math.round(((rad * 180) / Math.PI + 360) % 360);
}
