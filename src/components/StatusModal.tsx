import React from 'react';
import type { EndRunSummary, GamePhase } from '../sim/types';

interface StatusModalProps {
  phase: GamePhase;
  summary: EndRunSummary | null;
  onResume: () => void;
  onRestart: () => void;
  onTitle: () => void;
}

export const StatusModal: React.FC<StatusModalProps> = ({
  phase,
  summary,
  onResume,
  onRestart,
  onTitle,
}) => {
  if (phase === 'title' || phase === 'playing') return null;

  const isPause = phase === 'paused';
  const isVictory = phase === 'victory';

  return (
    <div
      className="fixed inset-0 z-30 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(5, 14, 26, 0.72)' }}
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md bg-[#0a1b30] border border-[#34f59a]/40 p-7 shadow-2xl">
        <div className="font-hud text-xs tracking-[0.2em] text-[#a6c2dd] mb-1">
          {isPause
            ? 'FLIGHT SUSPENDED'
            : isVictory
              ? 'AIRSPACE SECURED'
              : summary?.crashReason || 'AIRCRAFT LOST'}
        </div>
        <h2
          className={`font-display font-bold text-4xl tracking-[0.08em] mb-5 ${
            isVictory ? 'text-[#34f59a]' : isPause ? 'text-white' : 'text-[#ff5548]'
          }`}
        >
          {isPause ? 'PAUSED' : isVictory ? 'MISSION COMPLETE' : 'SORTIE FAILED'}
        </h2>

        {!isPause && summary && (
          <div className="grid grid-cols-3 gap-3 mb-6 py-4 border-y border-white/15">
            <div>
              <div className="font-hud text-[11px] text-[#9bb6d1]">SCORE</div>
              <div className="font-display font-bold text-2xl text-white">
                {summary.score.toLocaleString()}
              </div>
            </div>
            <div>
              <div className="font-hud text-[11px] text-[#9bb6d1]">BEST</div>
              <div className="font-display font-bold text-2xl text-[#ffb020]">
                {summary.bestScore.toLocaleString()}
              </div>
            </div>
            <div>
              <div className="font-hud text-[11px] text-[#9bb6d1]">
                {isVictory ? 'HULL LEFT' : 'WAVE'}
              </div>
              <div className="font-display font-bold text-2xl text-[#34f59a]">
                {isVictory ? `${summary.hullRemainingPct}%` : `${summary.wave}/${summary.maxWaves}`}
              </div>
            </div>
          </div>
        )}

        <div className="flex flex-col gap-2.5">
          {isPause ? (
            <button
              type="button"
              onClick={onResume}
              className="w-full py-2.5 bg-[#f5a623] hover:bg-[#ffb73d] text-[#091526] font-display font-bold text-lg tracking-[0.12em] uppercase cursor-pointer"
            >
              Resume Flight
            </button>
          ) : (
            <button
              type="button"
              data-start="true"
              onClick={onRestart}
              className="w-full py-2.5 bg-[#f5a623] hover:bg-[#ffb73d] text-[#091526] font-display font-bold text-lg tracking-[0.12em] uppercase cursor-pointer"
            >
              {isVictory ? 'Fly Again' : 'Retry Sortie'}
            </button>
          )}

          {isPause && (
            <button
              type="button"
              onClick={onRestart}
              className="w-full py-2 bg-white/10 hover:bg-white/20 text-white font-hud text-xs tracking-[0.12em] uppercase cursor-pointer"
            >
              Restart Sortie
            </button>
          )}

          <button
            type="button"
            onClick={onTitle}
            className="w-full py-2 border border-white/25 hover:bg-white/10 text-[#d5e3f2] font-hud text-xs tracking-[0.12em] uppercase cursor-pointer"
          >
            Return to Title
          </button>
        </div>
      </div>
    </div>
  );
};
