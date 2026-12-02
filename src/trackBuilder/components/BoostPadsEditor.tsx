import React from 'react';
import { Crosshair, Plus, Sparkles, Trash2, Zap } from 'lucide-react';
import type { TrackConfig } from '../types/track';
import {
  computeEvenBoostPads,
  computeNextBoostPadT,
  MAX_STUDIO_BOOST_PADS,
  normalizeBoostPadT,
  resolveTrackBoostPads,
} from '../utils/spline';

interface BoostPadsEditorProps {
  track: TrackConfig;
  onChangeTrack: (next: TrackConfig) => void;
  isPlacingBoost?: boolean;
  onToggleTapPlace?: () => void;
  compact?: boolean;
}

export const BoostPadsEditor: React.FC<BoostPadsEditorProps> = ({
  track,
  onChangeTrack,
  isPlacingBoost = false,
  onToggleTapPlace,
  compact = false,
}) => {
  const pads = resolveTrackBoostPads(track);

  const commitPads = (nextPads: number[]) => {
    const cleaned = nextPads
      .slice(0, MAX_STUDIO_BOOST_PADS)
      .map(normalizeBoostPadT)
      .sort((a, b) => a - b);
    onChangeTrack({
      ...track,
      boostPads: cleaned,
    });
  };

  const handleAddPad = () => {
    const nextT = computeNextBoostPadT(pads);
    if (nextT === null) return;
    commitPads([...pads, nextT]);
  };

  const handleEvenSpace = () => {
    const targetCount = pads.length > 0 ? pads.length : 3;
    commitPads(computeEvenBoostPads(targetCount));
  };

  const handleUpdatePad = (index: number, pct: number) => {
    const next = [...pads];
    next[index] = normalizeBoostPadT(pct / 100);
    onChangeTrack({
      ...track,
      boostPads: next,
    });
  };

  const handleRemovePad = (index: number) => {
    commitPads(pads.filter((_, i) => i !== index));
  };

  return (
    <div className="space-y-2" data-testid="boost-pads-editor">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-slate-200">
          <Zap className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
          <span className={compact ? 'text-[10.5px] sm:text-[11px]' : 'text-[11px]'}>
            Boost Pads
          </span>
        </div>
        <span className="font-mono-num text-[10.5px] font-semibold text-[#38BDF8]">
          Boost {pads.length}
        </span>
      </div>

      <div className="flex items-center gap-1 flex-wrap">
        <button
          type="button"
          onClick={handleAddPad}
          disabled={pads.length >= MAX_STUDIO_BOOST_PADS}
          data-testid="btn-add-boost-pad"
          className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg cta-motorsport px-2 py-1 text-[10.5px] font-bold min-h-[28px] disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap"
          title="Add a Boost Pad to the largest gap on track"
        >
          <Plus className="w-3 h-3" />
          <span>Add</span>
        </button>

        {onToggleTapPlace && (
          <button
            type="button"
            onClick={onToggleTapPlace}
            disabled={pads.length >= MAX_STUDIO_BOOST_PADS && !isPlacingBoost}
            data-testid="btn-tap-place-boost"
            className={`flex-1 inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1 text-[10.5px] font-medium min-h-[28px] disabled:opacity-40 whitespace-nowrap ${
              isPlacingBoost ? 'glass-btn-active' : 'glass-btn text-slate-100'
            }`}
            title="Tap directly on the 3D road to place a Boost Pad"
          >
            <Crosshair className="w-3 h-3 text-[#38BDF8]" />
            <span>{isPlacingBoost ? 'Placing' : 'Tap Road'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={handleEvenSpace}
          data-testid="btn-even-boost-pads"
          className="inline-flex items-center justify-center gap-1 rounded-lg glass-btn px-2 py-1 text-[10.5px] font-medium text-slate-200 hover:text-white min-h-[28px] whitespace-nowrap"
          title={pads.length > 0 ? 'Evenly space Boost Pads around circuit' : 'Add 3 evenly spaced Boost Pads'}
        >
          <Sparkles className="w-3 h-3 text-orange-400" />
          <span>{pads.length > 0 ? 'Even' : '3 Pads'}</span>
        </button>
      </div>

      {pads.length === 0 ? (
        <p className="rounded-lg glass-well px-2 py-1.5 text-[10px] text-slate-400 text-center">
          No boost pads placed. Tap Add or 3 Pads to place turbo strips.
        </p>
      ) : (
        <div className="space-y-1.5 max-h-[144px] overflow-y-auto thin-scrollbar pr-0.5">
          {pads.map((padT, idx) => {
            const pct = Math.round(padT * 100);
            return (
              <div
                key={`boost-${idx}`}
                className="flex items-center gap-1.5 rounded-lg glass-well px-2 py-1"
              >
                <span className="text-[10px] font-mono-num text-[#38BDF8] w-6 shrink-0">
                  #{idx + 1}
                </span>
                <input
                  type="range"
                  min={2}
                  max={98}
                  step={1}
                  value={pct}
                  onChange={(e) => handleUpdatePad(idx, Number(e.target.value))}
                  aria-label={`Boost Pad ${idx + 1} position`}
                  className="flex-1 min-w-0 accent-sky-400 cursor-pointer"
                />
                <span className="font-mono-num text-[10px] text-slate-200 w-7 text-right shrink-0">
                  {pct}%
                </span>
                <button
                  type="button"
                  onClick={() => handleRemovePad(idx)}
                  aria-label={`Remove Boost Pad ${idx + 1}`}
                  title={`Remove Boost Pad ${idx + 1}`}
                  className="rounded p-1 text-slate-400 hover:text-[#FF3B2F] hover:bg-white/5 min-h-[24px] min-w-[24px] flex items-center justify-center shrink-0"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
