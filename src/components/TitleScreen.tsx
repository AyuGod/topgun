import React from 'react';

interface TitleScreenProps {
  bestScore: number;
  onStart: () => void;
}

export const TitleScreen: React.FC<TitleScreenProps> = ({ bestScore, onStart }) => {
  return (
    <div className="fixed inset-0 z-20 pointer-events-none flex flex-col justify-between p-8 md:p-14">
      {/* Soft directional scrim on the left third for crisp typography without hiding the jet/bridge */}
      <div
        className="fixed inset-y-0 left-0 w-[560px] max-w-[90vw] pointer-events-none"
        style={{
          background:
            'linear-gradient(90deg, rgba(6,16,30,0.72) 0%, rgba(6,16,30,0.34) 58%, rgba(6,16,30,0) 100%)',
        }}
      />

      <div className="relative z-10 flex-1 flex flex-col justify-center max-w-lg">
        {/* Custom inline SVG Aviation Emblem + Title Lockup */}
        <div className="mb-6">
          <svg
            viewBox="0 0 420 128"
            className="w-[340px] sm:w-[410px] h-auto hud-svg"
            aria-label="Mach Horizon"
            role="img"
          >
            {/* Minimalist twin-tail delta wing silhouette emblem */}
            <path
              d="M12 24 L36 16 L46 24 L68 24 L48 31 L34 38 L24 31 Z"
              fill="#f5b041"
            />
            <line x1="78" y1="24" x2="188" y2="24" stroke="#34f59a" strokeWidth="1.5" strokeOpacity="0.85" />
            <circle cx="196" cy="24" r="3" fill="#34f59a" />
            <text
              x="8"
              y="88"
              fill="#f5f8fc"
              fontFamily="Barlow Condensed, sans-serif"
              fontSize="74"
              fontWeight="700"
              letterSpacing="5"
              stroke="rgba(5,14,26,0.85)"
              strokeWidth="4"
              paintOrder="stroke fill"
            >
              MACH
            </text>
            <text
              x="166"
              y="88"
              fill="#34f59a"
              fontFamily="Barlow Condensed, sans-serif"
              fontSize="74"
              fontWeight="600"
              letterSpacing="4"
              stroke="rgba(5,14,26,0.85)"
              strokeWidth="4"
              paintOrder="stroke fill"
            >
              HORIZON
            </text>
            <text
              x="10"
              y="114"
              fill="#d5e3f2"
              fontFamily="JetBrains Mono, monospace"
              fontSize="12"
              fontWeight="500"
              letterSpacing="3.4"
            >
              COASTAL AIR SUPERIORITY
            </text>
          </svg>
        </div>

        <div className="pointer-events-auto flex items-center gap-4">
          <button
            type="button"
            data-start="true"
            onClick={onStart}
            className="px-7 py-3 bg-[#f5a623] hover:bg-[#ffb73d] active:scale-[0.98] text-[#091526] font-display font-bold text-xl tracking-[0.12em] uppercase transition-all cursor-pointer shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#34f59a] whitespace-nowrap shrink-0"
            style={{
              clipPath: 'polygon(10px 0, 100% 0, calc(100% - 10px) 100%, 0 100%)',
            }}
          >
            Launch Sortie
          </button>

          {bestScore > 0 && (
            <div className="text-sm font-hud text-[#dbe8f7] hud-text whitespace-nowrap">
              <span className="text-[#91adc9] mr-2">BEST</span>
              <span>{bestScore.toLocaleString()}</span>
            </div>
          )}
        </div>
      </div>

      {/* Single flat borderless inline control hint */}
      <div className="relative z-10 text-xs sm:text-[13px] font-hud text-[#dce8f5] hud-text tracking-wide">
        WASD / Arrows Fly · Shift Afterburner · Space / LMB Cannon · F / RMB Missile · Tab Switch Target · G Flares · V Camera · P Pause
      </div>
    </div>
  );
};
