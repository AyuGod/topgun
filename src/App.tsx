/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useRef, useState } from 'react';
import { HudOverlay } from './components/HudOverlay';
import { StatusModal } from './components/StatusModal';
import { TitleScreen } from './components/TitleScreen';
import type { EndRunSummary, GamePhase, HudSnapshot, ShowcasePreset } from './sim/types';
import { MachHorizonEngine } from './world/engine';

const INITIAL_HUD: HudSnapshot = {
  phase: 'title',
  score: 0,
  bestScore: 0,
  wave: 1,
  maxWaves: 3,
  kills: 0,
  totalEnemiesInWave: 3,
  enemiesRemaining: 3,
  hull: 100,
  maxHull: 100,
  hullGhost: 100,
  speedKts: 480,
  mach: 0.72,
  altitudeFt: 480,
  headingDeg: 0,
  throttle: 0.94,
  afterburner: false,
  vaporCone: 0,
  gForce: 1,
  missiles: 8,
  maxMissiles: 8,
  missileReloadPct: 1,
  flares: 6,
  maxFlares: 6,
  flareCooldown: 0,
  cannonHeat: 0,
  lockedTargetId: null,
  lockedCallsign: '',
  lockedDistance: 0,
  lockProgress: 0,
  lockToneActive: false,
  incomingThreat: false,
  hitMarkerTimer: 0,
  killBannerText: '',
  radioCallout: '',
  crashReason: '',
  damageFlash: 0,
  cameraMode: 'chase',
  mouseSteer: false,
  muted: false,
  showcasePreset: 'combat',
  runTimeSec: 0,
  targets: [],
  pitchDeg: 0,
  rollDeg: 0,
  erosionDroplets: 26000,
  wfcCells: 81,
};

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<MachHorizonEngine | null>(null);

  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [phase, setPhase] = useState<GamePhase>('title');
  const [summary, setSummary] = useState<EndRunSummary | null>(null);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const params = new URLSearchParams(window.location.search);
    const autostart = params.get('autostart') === '1';

    const engine = new MachHorizonEngine(
      container,
      {
        onHudUpdate: (snapshot) => setHud(snapshot),
        onPhaseChange: (nextPhase, endSummary) => {
          setPhase(nextPhase);
          if (endSummary) setSummary(endSummary);
        },
      },
      autostart,
    );
    engineRef.current = engine;

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const handleStart = () => engineRef.current?.startSortie();
  const handleTogglePause = () => engineRef.current?.togglePause();
  const handleTitle = () => engineRef.current?.returnToTitle();
  const handleLockTarget = (id: number) => engineRef.current?.lockTargetById(id);
  const handleCycleTarget = () => engineRef.current?.cycleLockTarget(1);
  const handleToggleMute = () => engineRef.current?.toggleMute();
  const handleCycleCamera = () => engineRef.current?.cycleCameraMode();
  const handleToggleMouseSteer = () => engineRef.current?.toggleMouseSteer();
  const handleSelectPreset = (p: ShowcasePreset) => engineRef.current?.applyShowcasePreset(p);
  const handleSetThrottle = (v: number) => engineRef.current?.setThrottle(v);
  const handleFireMissile = () => engineRef.current?.fireMissile();
  const handleDeployFlares = () => engineRef.current?.deployFlares();

  return (
    <main className="relative w-full h-full overflow-hidden bg-[#0c1a2e]">
      {/* Isolated WebGL mount container */}
      <div
        ref={mountRef}
        data-testid="flight-canvas-mount"
        className="w-full h-full"
      />

      {phase === 'title' && (
        <TitleScreen bestScore={hud.bestScore} onStart={handleStart} />
      )}

      {phase === 'playing' && (
        <HudOverlay
          hud={hud}
          onLockTarget={handleLockTarget}
          onCycleTarget={handleCycleTarget}
          onTogglePause={handleTogglePause}
          onRestart={handleStart}
          onToggleMute={handleToggleMute}
          onCycleCamera={handleCycleCamera}
          onToggleMouseSteer={handleToggleMouseSteer}
          onSelectPreset={handleSelectPreset}
          onSetThrottle={handleSetThrottle}
          onFireMissile={handleFireMissile}
          onDeployFlares={handleDeployFlares}
        />
      )}

      <StatusModal
        phase={phase}
        summary={summary}
        onResume={handleTogglePause}
        onRestart={handleStart}
        onTitle={handleTitle}
      />
    </main>
  );
}
