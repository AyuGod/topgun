import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeKillScore,
  computeLeadPoint,
  computeShockDiamondIntensity,
  computeVaporConeIntensity,
  cycleTarget,
  normalizeHeadingDeg,
  pickAutoTarget,
  pickTargetNearScreenPoint,
  speedToMach,
  stepLockProgress,
  type TargetCandidate,
} from './combat';

const sampleTargets: TargetCandidate[] = [
  {
    id: 1,
    position: { x: 0, y: 100, z: -400 },
    velocity: { x: 20, y: 0, z: 0 },
    alive: true,
    archetype: 'interceptor',
    screenX: 0.5,
    screenY: 0.45,
    inFront: true,
  },
  {
    id: 2,
    position: { x: 320, y: 120, z: -700 },
    velocity: { x: 0, y: 0, z: -100 },
    alive: true,
    archetype: 'striker',
    screenX: 0.72,
    screenY: 0.42,
    inFront: true,
  },
  {
    id: 3,
    position: { x: -180, y: 150, z: -1100 },
    velocity: { x: -40, y: 0, z: 0 },
    alive: true,
    archetype: 'ace',
    screenX: 0.34,
    screenY: 0.38,
    inFront: true,
  },
  {
    id: 4,
    position: { x: 10, y: 100, z: -200 },
    velocity: { x: 0, y: 0, z: 0 },
    alive: false,
    archetype: 'interceptor',
    screenX: 0.51,
    screenY: 0.5,
    inFront: true,
  },
];

test('vapor cone peaks near Mach 1 and vanishes well below or above transonic band', () => {
  assert.equal(computeVaporConeIntensity(speedToMach(150)), 0);
  const peak = computeVaporConeIntensity(1.0);
  assert.ok(peak > 0.9, `expected peak vapor cone near Mach 1.0, got ${peak}`);
  assert.equal(computeVaporConeIntensity(1.25), 0);
});

test('shock diamond intensity ramps strongly with afterburner throttle', () => {
  const idle = computeShockDiamondIntensity(0.3);
  const mil = computeShockDiamondIntensity(0.95);
  const ab = computeShockDiamondIntensity(1.4);
  assert.ok(idle < mil && mil < ab);
  assert.ok(Math.abs(ab - 1) < 1e-6, `expected max intensity ~1, got ${ab}`);
});

test('auto-targeting picks aligned live target and ignores destroyed aircraft', () => {
  const picked = pickAutoTarget({ x: 0, y: 100, z: 0 }, { x: 0, y: 0, z: -1 }, sampleTargets);
  assert.equal(picked, 1);

  const cycled = cycleTarget({ x: 0, y: 100, z: 0 }, sampleTargets, 1, 1);
  assert.equal(cycled, 2);

  const cycledBack = cycleTarget({ x: 0, y: 100, z: 0 }, sampleTargets, 1, -1);
  assert.equal(cycledBack, 3);

  const screenPicked = pickTargetNearScreenPoint(sampleTargets, 0.71, 0.43, 0.08);
  assert.equal(screenPicked, 2);
});

test('lead-angle solver leads moving targets and lock progress clamps cleanly', () => {
  const lead = computeLeadPoint(
    { x: 0, y: 100, z: 0 },
    { x: 0, y: 100, z: -500 },
    { x: 100, y: 0, z: 0 },
    500,
  );
  assert.ok(lead.x > 95 && lead.x < 110, `expected horizontal lead ~100m, got ${lead.x}`);

  let lock = 0;
  const edgeLock = stepLockProgress(0, true, 0.3, 0.62, 0.1);
  lock = stepLockProgress(0, true, 0.3, 0.62, 1.0);
  assert.ok(lock > edgeLock, `expected centered lock (${lock}) faster than edge lock (${edgeLock})`);
  lock = stepLockProgress(lock, true, 0.5, 0.62, 1.0);
  assert.equal(lock, 1);
  const briefJink = stepLockProgress(lock, false, 0.25, 0.62);
  assert.ok(briefJink > 0.8 && briefJink < 1.0, `expected gentle decay after brief jink, got ${briefJink}`);
  lock = stepLockProgress(lock, false, 2.5, 0.62);
  assert.equal(lock, 0);

  assert.equal(normalizeHeadingDeg(0, -1), 0);
  assert.equal(normalizeHeadingDeg(1, 0), 90);
  assert.ok(computeKillScore('ace', 2) > computeKillScore('interceptor', 1));
});
