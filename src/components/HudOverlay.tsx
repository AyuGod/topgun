import React, { useState } from 'react';
import type { CameraMode, HudSnapshot, ShowcasePreset } from '../sim/types';

interface HudOverlayProps {
  hud: HudSnapshot;
  onLockTarget: (id: number) => void;
  onCycleTarget: () => void;
  onTogglePause: () => void;
  onRestart: () => void;
  onToggleMute: () => void;
  onCycleCamera: () => void;
  onToggleMouseSteer: () => void;
  onSelectPreset: (preset: ShowcasePreset) => void;
  onSetThrottle: (value: number) => void;
  onFireMissile: () => void;
  onDeployFlares: () => void;
}

const PRESETS: ReadonlyArray<{ id: ShowcasePreset; label: string }> = [
  { id: 'combat', label: 'Combat' },
  { id: 'bridge', label: 'Bridge Rays' },
  { id: 'city', label: 'City Interiors' },
  { id: 'mach', label: 'Mach Cone' },
  { id: 'peaks', label: 'Eroded Peaks' },
];

const CAMERA_LABELS: Record<CameraMode, string> = {
  chase: 'Chase',
  cockpit: 'Cockpit',
  orbit: 'Orbit',
};

export const HudOverlay: React.FC<HudOverlayProps> = ({
  hud,
  onLockTarget,
  onCycleTarget,
  onTogglePause,
  onRestart,
  onToggleMute,
  onCycleCamera,
  onToggleMouseSteer,
  onSelectPreset,
  onSetThrottle,
  onFireMissile,
  onDeployFlares,
}) => {
  const [dockOpen, setDockOpen] = useState(false);

  const hullPct = Math.max(0, Math.min(100, (hud.hull / Math.max(1, hud.maxHull)) * 100));
  const ghostPct = Math.max(hullPct, Math.min(100, (hud.hullGhost / Math.max(1, hud.maxHull)) * 100));
  const throttlePct = Math.min(100, (hud.throttle / 1.4) * 100);
  const lowHull = hullPct < 30;

  return (
    <div className="fixed inset-0 z-10 pointer-events-none overflow-hidden">
      {/* Subtle peripheral damage vignette */}
      {(hud.damageFlash > 0.02 || lowHull) && (
        <div
          className="fixed inset-0 pointer-events-none"
          style={{
            background: `radial-gradient(circle at center, transparent 48%, rgba(235, 45, 45, ${
              Math.max(hud.damageFlash * 0.48, lowHull ? 0.2 : 0)
            }) 100%)`,
          }}
        />
      )}

      {/* World-Projected Auto-Targeting Brackets + Lead Pipper */}
      {hud.targets.map((t) => {
        if (!t.inFront) {
          // Off-screen directional chevron arrow around viewport edge
          const angle = t.bearingRad;
          const rx = 50 + Math.sin(angle) * 42;
          const ry = 50 + Math.min(34, Math.max(-34, Math.cos(angle) * 32));
          return (
            <button
              key={`edge-${t.id}`}
              type="button"
              onClick={() => onLockTarget(t.id)}
              title={`Target ${t.callsign}`}
              aria-label={`Lock target ${t.callsign}`}
              className="pointer-events-auto fixed -translate-x-1/2 -translate-y-1/2 cursor-pointer"
              style={{ left: `${Math.max(6, Math.min(94, rx))}%`, top: `${Math.max(12, Math.min(86, ry))}%` }}
            >
              <svg width="26" height="26" viewBox="0 0 24 24" className="hud-svg">
                <polygon
                  points="12,3 20,19 12,15 4,19"
                  fill={t.isLocked ? '#ffb020' : '#ff5548'}
                  fillOpacity="0.88"
                  stroke="#04101f"
                  strokeWidth="1.2"
                  transform={`rotate(${(angle * 180) / Math.PI}, 12, 12)`}
                />
              </svg>
            </button>
          );
        }

        const clampedX = Math.max(4, Math.min(96, t.screenX * 100));
        const clampedY = Math.max(6, Math.min(92, t.screenY * 100));
        const boxColor = t.telegraphing ? '#ff3b30' : t.isLocked ? '#ffb020' : '#34f59a';
        const showLead = t.isLocked && t.leadVisible && t.distance < 1900;

        return (
          <React.Fragment key={t.id}>
            {/* Interactive enemy bracket — click directly to switch lock! */}
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                onLockTarget(t.id);
              }}
              aria-label={`Select target ${t.callsign} at ${t.distance} meters`}
              className="pointer-events-auto fixed -translate-x-1/2 -translate-y-1/2 flex flex-col items-center cursor-pointer focus-visible:outline-none"
              style={{ left: `${clampedX}%`, top: `${clampedY}%` }}
            >
              <svg
                width={t.isLocked ? 52 : 34}
                height={t.isLocked ? 52 : 34}
                viewBox="0 0 56 56"
                className="hud-svg"
              >
                {t.isLocked ? (
                  <>
                    <path d="M8 18 V8 H18 M38 8 H48 V18 M48 38 V48 H38 M18 48 H8 V38" fill="none" stroke={boxColor} strokeWidth="2.4" />
                    <polygon
                      points="28,12 44,28 28,44 12,28"
                      fill={hud.lockToneActive ? 'rgba(255, 65, 54, 0.16)' : 'none'}
                      stroke={hud.lockToneActive ? '#ff4136' : boxColor}
                      strokeWidth={hud.lockToneActive ? '2.1' : '1.6'}
                      strokeDasharray={hud.lockToneActive ? undefined : `${t.lockProgress * 92} 92`}
                    />
                  </>
                ) : (
                  <rect x="13" y="13" width="30" height="30" fill="none" stroke={boxColor} strokeWidth="1.6" strokeOpacity="0.85" />
                )}
              </svg>
              <div
                className="mt-0.5 font-hud text-[11px] leading-none hud-text whitespace-nowrap"
                style={{ color: t.isLocked && hud.lockToneActive ? '#ff453a' : boxColor }}
              >
                {t.callsign} · {t.distance}m
              </div>
              <div className="mt-0.5 w-10 h-[3px] bg-black/55">
                <div className="h-full" style={{ width: `${t.hpRatio * 100}%`, backgroundColor: boxColor }} />
              </div>
              {t.telegraphing ? (
                <div className="mt-0.5 font-hud text-[11px] font-bold text-[#ff453a] hud-text">
                  LOCKING
                </div>
              ) : (
                t.isLocked && hud.lockToneActive && (
                  <div className="mt-0.5 font-hud text-[11px] font-bold text-[#ff453a] hud-text tracking-wider">
                    LOCK
                  </div>
                )
              )}
            </button>

            {/* Lead-angle gun pipper */}
            {showLead && (
              <div
                className="fixed -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                style={{
                  left: `${Math.max(5, Math.min(95, t.leadX * 100))}%`,
                  top: `${Math.max(8, Math.min(92, t.leadY * 100))}%`,
                }}
              >
                <svg width="26" height="26" viewBox="0 0 26 26" className="hud-svg">
                  <circle cx="13" cy="13" r="9" fill="none" stroke="#34f59a" strokeWidth="1.5" strokeDasharray="3 3" />
                  <circle cx="13" cy="13" r="2" fill="#34f59a" />
                </svg>
              </div>
            )}
          </React.Fragment>
        );
      })}

      {/* Center Minimal Boresight Reticle & Horizon Pitch Reference */}
      <div className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none">
        <svg width="160" height="100" viewBox="0 0 160 100" className="hud-svg">
          {/* Horizon bank bars */}
          <g transform={`rotate(${hud.rollDeg * 0.65}, 80, 50)`}>
            <line x1="22" y1="50" x2="56" y2="50" stroke="#34f59a" strokeWidth="1.4" strokeOpacity="0.65" />
            <line x1="56" y1="50" x2="56" y2="55" stroke="#34f59a" strokeWidth="1.4" strokeOpacity="0.65" />
            <line x1="104" y1="50" x2="138" y2="50" stroke="#34f59a" strokeWidth="1.4" strokeOpacity="0.65" />
            <line x1="104" y1="50" x2="104" y2="55" stroke="#34f59a" strokeWidth="1.4" strokeOpacity="0.65" />
          </g>
          {/* Fixed aircraft gun cross */}
          <line x1="72" y1="50" x2="77" y2="50" stroke="#34f59a" strokeWidth="2" />
          <line x1="83" y1="50" x2="88" y2="50" stroke="#34f59a" strokeWidth="2" />
          <line x1="80" y1="42" x2="80" y2="47" stroke="#34f59a" strokeWidth="2" />
          <circle cx="80" cy="50" r="1.5" fill="#34f59a" />
          {/* Hit marker X */}
          {hud.hitMarkerTimer > 0 && (
            <g stroke="#ffb020" strokeWidth="2.4">
              <line x1="68" y1="38" x2="74" y2="44" />
              <line x1="92" y1="38" x2="86" y2="44" />
              <line x1="68" y1="62" x2="74" y2="56" />
              <line x1="92" y1="62" x2="86" y2="56" />
            </g>
          )}
        </svg>
      </div>

      {/* Top-center clean flight/threat callouts (clear of boresight & target brackets) */}
      {hud.vaporCone > 0.4 && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 font-hud text-xs font-semibold text-[#e6f3ff] hud-text whitespace-nowrap tracking-widest pointer-events-none">
          TRANSONIC · MACH {hud.mach.toFixed(2)}
        </div>
      )}
      {hud.incomingThreat && (
        <div className="fixed top-10 left-1/2 -translate-x-1/2 font-hud text-sm font-bold text-[#ff453a] hud-text whitespace-nowrap tracking-widest pointer-events-none">
          MISSILE ALERT · [G] FLARES
        </div>
      )}

      {/* Transient kill / wave banner */}
      {hud.killBannerText && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 font-display font-bold text-2xl sm:text-3xl tracking-[0.14em] text-[#ffb020] hud-text whitespace-nowrap">
          {hud.killBannerText}
        </div>
      )}

      {/* Friendly Combat Radio Transcript */}
      {hud.radioCallout && (
        <div
          className="fixed top-28 left-4 px-2.5 py-1 bg-[#041120]/70 border-l-2 border-[#34f59a] font-hud text-[11px] tracking-[0.08em] text-[#d9f7e8] hud-text whitespace-nowrap pointer-events-none"
          data-testid="hud-radio"
        >
          {hud.radioCallout}
        </div>
      )}

      {/* TOP-LEFT: Hull Integrity + Wave / Score */}
      <div className="fixed top-4 left-4 flex flex-col gap-2 px-3 py-2 bg-[#061324]/58 border border-white/15">
        <div className="flex items-baseline gap-4 hud-text">
          <div>
            <div className="font-hud text-[11px] text-[#a6c2dd]">SCORE</div>
            <div className="font-display font-bold text-3xl leading-none text-white" data-testid="hud-score">
              {hud.score.toLocaleString()}
            </div>
          </div>
          <div>
            <div className="font-hud text-[11px] text-[#a6c2dd]">WAVE</div>
            <div className="font-display font-bold text-2xl leading-none text-[#34f59a]" data-testid="hud-wave">
              {hud.wave}/{hud.maxWaves}
            </div>
          </div>
          <div>
            <div className="font-hud text-[11px] text-[#a6c2dd]">BANDITS</div>
            <div className="font-display font-bold text-2xl leading-none text-[#ffb020]" data-testid="hud-enemies">
              {hud.enemiesRemaining}
            </div>
          </div>
        </div>

        {/* Hull bar with delayed damage ghost trail */}
        <div className="w-44">
          <div className="flex justify-between font-hud text-[11px] text-[#d9e7f5] hud-text mb-0.5">
            <span>HULL</span>
            <span data-testid="hud-hull">{hud.hull}%</span>
          </div>
          <div className="h-2.5 w-full bg-[#040d1a]/85 border border-white/25 relative overflow-hidden">
            <div
              className="absolute inset-y-0 left-0 bg-[#ffb020]/70 transition-all duration-300"
              style={{ width: `${ghostPct}%` }}
            />
            <div
              className="absolute inset-y-0 left-0"
              style={{
                width: `${hullPct}%`,
                backgroundColor: lowHull ? '#ff3b30' : '#34f59a',
              }}
            />
          </div>
        </div>
      </div>

      {/* TOP-RIGHT: Compact Utility Controls + Circular Radar */}
      <div className="fixed top-4 right-4 flex flex-col items-end gap-2.5">
        <div className="pointer-events-auto flex items-center gap-1.5">
          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleMouseSteer();
            }}
            title="Toggle Mouse Steering [X]"
            aria-label="Toggle mouse steering"
            className={`px-2 h-8 text-[11px] font-hud border cursor-pointer transition-colors whitespace-nowrap ${
              hud.mouseSteer
                ? 'bg-[#34f59a]/25 border-[#34f59a] text-[#34f59a]'
                : 'bg-[#071628]/75 border-white/25 text-[#d7e5f2] hover:bg-[#0f2542]/85'
            }`}
          >
            MOUSE [X]
          </button>
          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              onCycleCamera();
            }}
            title="Switch Camera [V]"
            aria-label="Switch camera mode"
            className="px-2 h-8 text-[11px] font-hud bg-[#071628]/75 hover:bg-[#0f2542]/85 border border-white/25 text-[#d7e5f2] cursor-pointer whitespace-nowrap"
          >
            {CAMERA_LABELS[hud.cameraMode].toUpperCase()} [V]
          </button>
          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleMute();
            }}
            title="Mute Audio [M]"
            aria-label={hud.muted ? 'Unmute audio' : 'Mute audio'}
            className="w-8 h-8 flex items-center justify-center bg-[#071628]/75 hover:bg-[#0f2542]/85 border border-white/25 text-[#d7e5f2] cursor-pointer"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M11 5L6 9H2v6h4l5 4V5z" />
              {hud.muted ? (
                <path d="M23 9l-6 6M17 9l6 6" stroke="#ff5548" />
              ) : (
                <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" />
              )}
            </svg>
          </button>
          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              onTogglePause();
            }}
            title="Pause [P]"
            aria-label="Pause game"
            className="w-8 h-8 flex items-center justify-center bg-[#071628]/75 hover:bg-[#0f2542]/85 border border-white/25 text-[#d7e5f2] cursor-pointer"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
              <rect x="6" y="4" width="4" height="16" />
              <rect x="14" y="4" width="4" height="16" />
            </svg>
          </button>
          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              onRestart();
            }}
            title="Restart Sortie [R]"
            aria-label="Restart sortie"
            className="w-8 h-8 flex items-center justify-center bg-[#071628]/75 hover:bg-[#0f2542]/85 border border-white/25 text-[#d7e5f2] cursor-pointer"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
              <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
              <path d="M3 3v5h5" />
            </svg>
          </button>
        </div>

        {/* Relative Bearing Circular Radar */}
        <svg
          width="96"
          height="96"
          viewBox="0 0 100 100"
          className="rounded-full"
          style={{ background: 'rgba(6, 18, 32, 0.72)', border: '1px solid rgba(52, 245, 154, 0.45)' }}
          aria-label="Threat radar"
        >
          <circle cx="50" cy="50" r="26" fill="none" stroke="#34f59a" strokeOpacity="0.22" strokeWidth="1" />
          <line x1="50" y1="6" x2="50" y2="94" stroke="#34f59a" strokeOpacity="0.18" strokeWidth="1" />
          <line x1="6" y1="50" x2="94" y2="50" stroke="#34f59a" strokeOpacity="0.18" strokeWidth="1" />
          {/* Player nose marker */}
          <polygon points="50,44 54,55 50,52 46,55" fill="#34f59a" />
          {hud.targets.map((t) => {
            const r = t.relDist * 40;
            const px = 50 + Math.sin(t.bearingRad) * r;
            const py = 50 - Math.cos(t.bearingRad) * r;
            return (
              <circle
                key={t.id}
                cx={px}
                cy={py}
                r={t.isLocked ? 4.2 : 3}
                fill={t.isLocked ? '#ffb020' : '#ff453a'}
              />
            );
          })}
        </svg>
      </div>

      {/* BOTTOM-LEFT: Speed, Mach, Altitude & Heading */}
      <div className="fixed bottom-4 left-4 flex items-end gap-5 hud-text">
        <div>
          <div className="font-hud text-[11px] text-[#a6c2dd]">MACH</div>
          <div
            className={`font-display font-bold text-4xl leading-none ${
              hud.afterburner ? 'text-[#ffb020]' : 'text-[#34f59a]'
            }`}
            data-testid="hud-mach"
          >
            {hud.mach.toFixed(2)}
          </div>
          <div className="font-hud text-[11px] text-[#dce8f5] mt-0.5">{hud.speedKts} KTS</div>
        </div>
        <div>
          <div className="font-hud text-[11px] text-[#a6c2dd]">ALT</div>
          <div className="font-display font-bold text-3xl leading-none text-white">
            {hud.altitudeFt.toLocaleString()}
          </div>
          <div className="font-hud text-[11px] text-[#dce8f5] mt-0.5">HDG {String(hud.headingDeg).padStart(3, '0')}°</div>
        </div>
        <div className="hidden sm:block pb-1">
          <div className="font-hud text-[11px] text-[#a6c2dd] mb-1">
            {hud.afterburner ? 'AFTERBURNER' : 'THROTTLE'}
          </div>
          <div className="w-24 h-2 bg-[#061324]/75 border border-white/25 overflow-hidden">
            <div
              className="h-full"
              style={{
                width: `${throttlePct}%`,
                backgroundColor: hud.afterburner ? '#ff9124' : '#34f59a',
              }}
            />
          </div>
        </div>
      </div>

      {/* BOTTOM-RIGHT: Weapons, Target Lock Switcher & Countermeasures */}
      <div className="fixed bottom-4 right-4 flex flex-col items-end gap-2">
        {hud.lockedCallsign && (
          <div className="font-hud text-xs text-[#ffb020] hud-text">
            TGT {hud.lockedCallsign} · {hud.lockedDistance}m · {hud.lockToneActive ? 'LOCK' : `${Math.round(hud.lockProgress * 100)}%`}
          </div>
        )}
        <div className="pointer-events-auto flex items-center gap-2">
          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              onCycleTarget();
            }}
            className="px-2.5 py-1.5 bg-[#071628]/78 hover:bg-[#112845]/88 border border-white/25 font-hud text-[11px] text-[#dce8f5] cursor-pointer whitespace-nowrap"
          >
            TGT [TAB]
          </button>
          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              onFireMissile();
            }}
            disabled={hud.missiles <= 0}
            className="px-2.5 py-1.5 bg-[#071628]/78 hover:bg-[#112845]/88 border border-[#ffb020]/60 font-hud text-[11px] text-[#ffb020] cursor-pointer disabled:opacity-45 whitespace-nowrap"
          >
            MSL {hud.missiles}/{hud.maxMissiles} [F]
          </button>
          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              onDeployFlares();
            }}
            disabled={hud.flares <= 0}
            className="px-2.5 py-1.5 bg-[#071628]/78 hover:bg-[#112845]/88 border border-[#34f59a]/55 font-hud text-[11px] text-[#34f59a] cursor-pointer disabled:opacity-45 whitespace-nowrap"
          >
            FLR {hud.flares} [G]
          </button>
        </div>
      </div>

      {/* Collapsible Bottom-Center Showcase & Flight Trim Dock (Zero Viewport Occlusion) */}
      <div className="fixed bottom-3 left-1/2 -translate-x-1/2 flex flex-col items-center pointer-events-auto">
        <button
          type="button"
          tabIndex={-1}
          onClick={(e) => {
            e.currentTarget.blur();
            setDockOpen((prev) => !prev);
          }}
          className="px-3 py-1 bg-[#071628]/78 hover:bg-[#102640]/90 border border-white/25 font-hud text-[11px] text-[#dce8f5] cursor-pointer whitespace-nowrap"
        >
          {dockOpen ? '▾ Hide Viewpoints' : '▴ Viewpoints'}
        </button>

        {dockOpen && (
          <div className="mt-1.5 px-3 py-2 bg-[#071628]/88 border border-white/25 flex flex-wrap items-center justify-center gap-2 max-w-[92vw]">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onSelectPreset(p.id);
                }}
                className={`px-2.5 py-1 font-hud text-[11px] cursor-pointer transition-colors whitespace-nowrap ${
                  hud.showcasePreset === p.id
                    ? 'bg-[#f5a623] text-[#091526] font-semibold'
                    : 'bg-white/10 hover:bg-white/20 text-[#e4eef7]'
                }`}
              >
                {p.label}
              </button>
            ))}
            <div className="hidden md:flex items-center gap-2 pl-2 border-l border-white/20">
              <label htmlFor="throttle-range" className="font-hud text-[11px] text-[#a6c2dd]">
                THR
              </label>
              <input
                id="throttle-range"
                type="range"
                min={0.35}
                max={1.4}
                step={0.05}
                value={hud.throttle}
                onChange={(e) => onSetThrottle(parseFloat(e.target.value))}
                className="throttle-slider w-24"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
