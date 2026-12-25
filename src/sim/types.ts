export type GamePhase = 'title' | 'playing' | 'paused' | 'victory' | 'defeat';

export type CameraMode = 'chase' | 'cockpit' | 'orbit';

export type ShowcasePreset =
  | 'combat'
  | 'bridge'
  | 'city'
  | 'mach'
  | 'peaks';

export type EnemyArchetype = 'interceptor' | 'striker' | 'ace';

export interface ProjectedTarget {
  id: number;
  callsign: string;
  archetype: EnemyArchetype;
  screenX: number; // 0..1 normalized viewport
  screenY: number; // 0..1 normalized viewport
  inFront: boolean;
  distance: number; // meters
  hpRatio: number; // 0..1
  isLocked: boolean;
  lockProgress: number; // 0..1
  leadX: number; // 0..1 normalized viewport
  leadY: number; // 0..1 normalized viewport
  leadVisible: boolean;
  telegraphing: boolean;
  bearingRad: number; // relative heading in radians (0 = ahead, +right)
  relDist: number; // 0..1 radar normalized
}

export interface HudSnapshot {
  phase: GamePhase;
  score: number;
  bestScore: number;
  wave: number;
  maxWaves: number;
  kills: number;
  totalEnemiesInWave: number;
  enemiesRemaining: number;
  hull: number;
  maxHull: number;
  hullGhost: number;
  speedKts: number;
  mach: number;
  altitudeFt: number;
  headingDeg: number;
  throttle: number; // 0..1.4 (above 1.0 is afterburner)
  afterburner: boolean;
  vaporCone: number; // 0..1
  gForce: number;
  missiles: number;
  maxMissiles: number;
  missileReloadPct: number; // 0..1
  flares: number;
  maxFlares: number;
  flareCooldown: number; // seconds
  cannonHeat: number; // 0..1
  lockedTargetId: number | null;
  lockedCallsign: string;
  lockedDistance: number;
  lockProgress: number; // 0..1
  lockToneActive: boolean;
  incomingThreat: boolean;
  hitMarkerTimer: number;
  killBannerText: string;
  radioCallout: string;
  crashReason: string;
  damageFlash: number;
  cameraMode: CameraMode;
  mouseSteer: boolean;
  muted: boolean;
  showcasePreset: ShowcasePreset;
  runTimeSec: number;
  targets: ProjectedTarget[];
  pitchDeg: number;
  rollDeg: number;
  erosionDroplets: number;
  wfcCells: number;
}

export interface EndRunSummary {
  score: number;
  bestScore: number;
  wave: number;
  maxWaves: number;
  kills: number;
  runTimeSec: number;
  hullRemainingPct: number;
  crashReason?: string;
}
