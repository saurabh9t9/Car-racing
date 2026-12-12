import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ArrowLeft from 'lucide-react/dist/esm/icons/arrow-left.js';
import ChevronLeft from 'lucide-react/dist/esm/icons/chevron-left.js';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import Cloud from 'lucide-react/dist/esm/icons/cloud.js';
import CloudFog from 'lucide-react/dist/esm/icons/cloud-fog.js';
import CloudLightning from 'lucide-react/dist/esm/icons/cloud-lightning.js';
import CloudRain from 'lucide-react/dist/esm/icons/cloud-rain.js';
import MapIcon from 'lucide-react/dist/esm/icons/map.js';
import Moon from 'lucide-react/dist/esm/icons/moon.js';
import Search from 'lucide-react/dist/esm/icons/search.js';
import Snowflake from 'lucide-react/dist/esm/icons/snowflake.js';
import Sun from 'lucide-react/dist/esm/icons/sun.js';
import Sunset from 'lucide-react/dist/esm/icons/sunset.js';
import X from 'lucide-react/dist/esm/icons/x.js';

import { apiFetch } from '../lib/authApi';
import { buildTrackCardMetrics, searchTracksByQuery } from '../shared/trackMath';
import type { TrackDefinition, TrackTheme, WeatherPreset } from '../shared/types';
import { WEATHER_PRESETS } from '../shared/weather';

const MAP_SELECTION_BG_URL = '/assets/aistudio/mapselectionbg.webp';

interface MapSelectModalProps {
  tracks: TrackDefinition[];
  selectedTrackId: string;
  onSelectTrack: (id: string) => void;
  weather: WeatherPreset;
  onSelectWeather: (weather: WeatherPreset) => void;
  onClose: () => void;
}

interface ThemeCardPalette {
  label: string;
  bg: string;
  roadOuter: string;
  roadInner: string;
  dashStroke: string;
  dotColor: string;
}

const THEME_PALETTES: Record<TrackTheme, ThemeCardPalette> = {
  midnight: {
    label: 'Midnight',
    bg: '#162438',
    roadOuter: '#9aa8bc',
    roadInner: '#636f82',
    dashStroke: '#38bdf8',
    dotColor: '#ff4d2e',
  },
  sunset: {
    label: 'Sunset',
    bg: '#52341f',
    roadOuter: '#bfa898',
    roadInner: '#78665a',
    dashStroke: '#fb923c',
    dotColor: '#ff4d2e',
  },
  alpine: {
    label: 'Alpine',
    bg: '#27402a',
    roadOuter: '#b4c2b8',
    roadInner: '#68746c',
    dashStroke: '#38bdf8',
    dotColor: '#ff4d2e',
  },
  coastal: {
    label: 'Coastal',
    bg: '#183a4a',
    roadOuter: '#a6c0cc',
    roadInner: '#5e7480',
    dashStroke: '#22d3ee',
    dotColor: '#ff4d2e',
  },
  sakura: {
    label: 'Sakura',
    bg: '#382238',
    roadOuter: '#c2aebf',
    roadInner: '#756374',
    dashStroke: '#f472b6',
    dotColor: '#ff4d2e',
  },
};

export const MapSelectModal: React.FC<MapSelectModalProps> = ({
  tracks,
  selectedTrackId,
  onSelectTrack,
  weather,
  onSelectWeather,
  onClose,
}) => {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [remoteMatches, setRemoteMatches] = useState<TrackDefinition[] | null>(null);

  const dragStateRef = useRef<{
    active: boolean;
    startX: number;
    scrollLeft: number;
    moved: boolean;
  }>({
    active: false,
    startX: 0,
    scrollLeft: 0,
    moved: false,
  });

  // Query backend global search when typing a name or Map Code (with instant local fallback)
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setRemoteMatches(null);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiFetch(`/api/tracks?q=${encodeURIComponent(q)}`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as { tracks?: TrackDefinition[] };
        if (Array.isArray(data.tracks)) {
          setRemoteMatches(data.tracks);
        }
      } catch {
        // Keep instant client-side filtered fallback
      }
    }, 180);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery]);

  const displayedTracks = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return tracks;
    if (remoteMatches) {
      // Merge local hydrated details when available
      const byId = new Map(tracks.map((t) => [t.id, t]));
      return remoteMatches.map((r) => byId.get(r.id) ?? r);
    }
    return searchTracksByQuery(tracks, q);
  }, [tracks, searchQuery, remoteMatches]);

  const activeIndex = useMemo(() => {
    if (displayedTracks.length === 0) return 0;
    const idx = displayedTracks.findIndex((t) => t.id === selectedTrackId);
    return idx >= 0 ? idx : 0;
  }, [displayedTracks, selectedTrackId]);

  const activeTrack = displayedTracks[activeIndex] ?? displayedTracks[0] ?? null;

  const cardEntries = useMemo(
    () =>
      displayedTracks.map((track) => ({
        track,
        metrics: buildTrackCardMetrics(track, 320, 148, 20, 14),
        palette: THEME_PALETTES[track.theme] ?? THEME_PALETTES.alpine,
      })),
    [displayedTracks],
  );

  const scrollToIndex = useCallback(
    (idx: number, behavior: ScrollBehavior = 'smooth') => {
      const card = cardRefs.current[idx];
      if (card) {
        card.scrollIntoView({
          behavior,
          block: 'nearest',
          inline: 'start',
        });
      }
    },
    [],
  );

  useEffect(() => {
    scrollToIndex(activeIndex, 'auto');
  }, [activeIndex, scrollToIndex]);

  const selectByIndex = useCallback(
    (nextIdx: number) => {
      if (displayedTracks.length === 0) return;
      const wrapped =
        ((nextIdx % displayedTracks.length) + displayedTracks.length) % displayedTracks.length;
      onSelectTrack(displayedTracks[wrapped].id);
      scrollToIndex(wrapped, 'smooth');
    },
    [displayedTracks, onSelectTrack, scrollToIndex],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.code === 'ArrowLeft') {
        e.preventDefault();
        selectByIndex(activeIndex - 1);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        selectByIndex(activeIndex + 1);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeIndex, selectByIndex]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch') return;
    const el = scrollerRef.current;
    if (!el) return;
    dragStateRef.current = {
      active: true,
      startX: e.clientX,
      scrollLeft: el.scrollLeft,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    const el = scrollerRef.current;
    if (!drag.active || !el) return;
    const dx = e.clientX - drag.startX;
    if (Math.abs(dx) > 6) {
      drag.moved = true;
      el.scrollLeft = drag.scrollLeft - dx;
    }
  };

  const handlePointerUp = () => {
    dragStateRef.current.active = false;
  };

  const indicatorCount = Math.min(displayedTracks.length, 6);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="select-map-title"
      data-testid="map-select-modal"
      className="fixed inset-0 z-30 flex items-center justify-center px-[max(0.5rem,var(--safe-left))] py-[max(0.4rem,var(--safe-top))] sm:p-5 bg-[#080c13]/85"
    >
      <div
        data-testid="map-select-panel"
        className="relative w-full max-w-[940px] max-h-[calc(100dvh-0.8rem)] sm:max-h-[calc(100dvh-2.5rem)] flex flex-col rounded-2xl border border-orange-500/30 shadow-[0_0_25px_rgba(255,77,46,0.18),0_24px_80px_rgba(0,0,0,0.75)] overflow-hidden"
        style={{
          backgroundImage: `
            linear-gradient(
              rgba(8, 12, 19, 0.56),
              rgba(8, 12, 19, 0.80)
            ),
            url("${MAP_SELECTION_BG_URL}")
          `,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
          backgroundRepeat: 'no-repeat',
        }}
      >
        {/* Top Header */}
        <div className="flex items-center justify-between gap-2 px-3 sm:px-5 py-2 sm:py-3 [@media(max-height:540px)]:py-1.5 border-b border-white/10 shrink-0">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              data-testid="btn-map-back"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 sm:px-3 sm:py-1.5 rounded-lg glass-btn-dark text-xs font-medium text-slate-100 transition-all cursor-pointer active:scale-95 shrink-0 whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>

            <div className="min-w-0">
              <div className="font-display text-[9px] sm:text-[10px] font-bold uppercase tracking-[0.14em] text-[#ff4d2e] leading-none">
                Turbo Drifter
              </div>
              <h2
                id="select-map-title"
                className="mt-0.5 font-display text-sm sm:text-xl [@media(max-height:540px)]:text-sm font-bold text-white leading-none truncate"
              >
                Select Map
              </h2>
            </div>
          </div>

          {/* Search Bar (inline on sm+/landscape, or stacked compactly below on tiny portrait) */}
          <div className="hidden min-[520px]:flex flex-1 max-w-[290px] items-center gap-1.5 rounded-lg bg-[#0d121d]/85 border border-white/15 px-2.5 h-8 [@media(max-height:540px)]:h-7 focus-within:border-[#ff4d2e]/70">
            <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <input
              type="text"
              data-testid="input-map-search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name or Map Code (TD-...)"
              aria-label="Search maps by name or Map Code"
              className="w-full min-w-0 bg-transparent text-xs text-white placeholder:text-slate-400 outline-none select-text"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="text-slate-400 hover:text-white p-0.5"
                aria-label="Clear map search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Progress Indicator */}
          <div className="flex items-center gap-1.5 shrink-0" aria-label="Circuit progress">
            <span className="px-2 py-0.5 rounded-full glass-btn-subtle font-mono-num text-[10.5px] font-semibold text-slate-100">
              {displayedTracks.length > 0 ? `${activeIndex + 1}/${displayedTracks.length}` : '0/0'}
            </span>
            <div className="hidden md:flex items-center gap-1">
              {Array.from({ length: indicatorCount }, (_, idx) => {
                const mappedIdx =
                  displayedTracks.length <= indicatorCount
                    ? idx
                    : Math.round(
                        (idx / Math.max(1, indicatorCount - 1)) * (displayedTracks.length - 1),
                      );
                const isCurrent =
                  displayedTracks.length <= indicatorCount
                    ? idx === activeIndex
                    : Math.round(
                        (activeIndex / Math.max(1, displayedTracks.length - 1)) *
                          (indicatorCount - 1),
                      ) === idx;
                return (
                  <button
                    key={idx}
                    type="button"
                    aria-label={`Select circuit ${mappedIdx + 1}`}
                    onClick={() => selectByIndex(mappedIdx)}
                    className={`h-1.5 w-4 rounded-full transition-all cursor-pointer ${
                      isCurrent
                        ? 'bg-[#ff4d2e] shadow-[0_0_10px_rgba(255,77,46,0.9)]'
                        : 'bg-white/20 hover:bg-orange-400/70'
                    }`}
                  />
                );
              })}
            </div>
          </div>
        </div>

        {/* Main Slim Non-Clipping Carousel Body */}
        <div className="flex-1 min-h-0 flex flex-col justify-between gap-2 [@media(max-height:540px)]:gap-1.5 px-3 sm:px-5 py-2 sm:py-3 [@media(max-height:540px)]:py-1.5 overflow-hidden">
          {/* Narrow Portrait Search Bar */}
          <div className="flex min-[520px]:hidden items-center gap-1.5 rounded-lg bg-[#0d121d]/85 border border-white/15 px-2.5 h-8 shrink-0 focus-within:border-[#ff4d2e]/70">
            <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name or Map Code (TD-...)"
              aria-label="Search maps by name or Map Code"
              className="w-full min-w-0 bg-transparent text-xs text-white placeholder:text-slate-400 outline-none select-text"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="text-slate-400 hover:text-white p-0.5"
                aria-label="Clear map search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {cardEntries.length === 0 ? (
            <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-2 rounded-xl border border-white/10 bg-[#0e131d]/80 px-4 py-6 text-center">
              <p className="text-xs sm:text-sm font-semibold text-white">
                No published maps match &ldquo;{searchQuery.trim()}&rdquo;
              </p>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="px-3 py-1.5 rounded-lg glass-btn-orange-soft text-xs font-semibold text-white cursor-pointer"
              >
                Show All Maps
              </button>
            </div>
          ) : (
            <div
              ref={scrollerRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerLeave={handlePointerUp}
              className="flex items-stretch gap-2.5 sm:gap-3.5 overflow-x-auto snap-x snap-mandatory scroll-smooth no-scrollbar cursor-grab active:cursor-grabbing min-h-0"
            >
              {cardEntries.map(({ track, metrics, palette }, idx) => {
                const isSelected = track.id === activeTrack?.id;
                const versionNum = track.version ?? 1;

                return (
                  <button
                    key={track.id}
                    ref={(el) => {
                      cardRefs.current[idx] = el;
                    }}
                    type="button"
                    data-testid={`map-card-${track.id}`}
                    aria-pressed={isSelected}
                    onClick={() => {
                      if (dragStateRef.current.moved) {
                        dragStateRef.current.moved = false;
                        return;
                      }
                      onSelectTrack(track.id);
                      scrollToIndex(idx, 'smooth');
                    }}
                    className={`group text-left w-[248px] min-[400px]:w-[268px] sm:w-[304px] [@media(max-height:540px)]:w-[234px] shrink-0 snap-start rounded-xl overflow-hidden bg-[#0e131d]/92 border transition-all cursor-pointer flex flex-col focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ff4d2e] ${
                      isSelected
                        ? 'border-[#ff4d2e] shadow-[0_0_0_1px_rgba(255,77,46,0.45),0_0_18px_rgba(255,77,46,0.18)]'
                        : 'border-white/12 hover:border-orange-400/60'
                    }`}
                  >
                    {/* Top-Down Circuit Illustration */}
                    <div
                      className="relative h-[96px] sm:h-[132px] [@media(max-height:540px)]:h-[66px] w-full overflow-hidden border-b border-white/10 shrink-0"
                      style={{ backgroundColor: palette.bg }}
                    >
                      <svg
                        viewBox="0 0 320 148"
                        preserveAspectRatio="xMidYMid meet"
                        className="w-full h-full block"
                        role="img"
                        aria-label={`${track.name} top-down circuit preview`}
                      >
                        <path
                          d={metrics.svgPath}
                          fill="none"
                          stroke={palette.roadOuter}
                          strokeWidth={18}
                          strokeLinejoin="round"
                          strokeLinecap="round"
                        />
                        <path
                          d={metrics.svgPath}
                          fill="none"
                          stroke={palette.roadInner}
                          strokeWidth={13}
                          strokeLinejoin="round"
                          strokeLinecap="round"
                        />
                        <path
                          d={metrics.svgPath}
                          fill="none"
                          stroke={palette.dashStroke}
                          strokeWidth={2}
                          strokeDasharray="6 6"
                          strokeLinejoin="round"
                          strokeLinecap="round"
                        />
                      </svg>

                      {/* BUILT-IN / CUSTOM badge */}
                      <span className="absolute top-1.5 left-1.5 sm:top-2 sm:left-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/65 border border-white/15 font-display text-[8.5px] sm:text-[9.5px] font-bold uppercase tracking-wider text-white">
                        <span
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          style={{
                            backgroundColor: track.isBuiltIn ? palette.dotColor : '#38bdf8',
                          }}
                        />
                        <span>{track.isBuiltIn ? 'Built-In' : 'Community'}</span>
                      </span>

                      {/* Permanent Map Code + Version */}
                      <span
                        data-testid={`map-code-badge-${track.id}`}
                        className="absolute top-1.5 right-1.5 sm:top-2 sm:right-2 px-1.5 py-0.5 rounded bg-black/75 border border-orange-400/35 font-mono-num text-[9px] font-bold text-orange-300"
                      >
                        {track.mapCode} · v{versionNum}
                      </span>
                    </div>

                    {/* Slim Card Details */}
                    <div className="p-2.5 sm:p-3 [@media(max-height:540px)]:p-2 space-y-1 sm:space-y-1.5">
                      <div className="flex items-center justify-between gap-1.5">
                        <h3 className="font-display text-sm sm:text-base [@media(max-height:540px)]:text-xs font-bold text-white truncate">
                          {track.name}
                        </h3>
                        <MapIcon
                          className={`w-3.5 h-3.5 shrink-0 transition-colors ${
                            isSelected ? 'text-[#ff4d2e]' : 'text-[#38bdf8]'
                          }`}
                        />
                      </div>

                      <p className="text-[10.5px] sm:text-xs [@media(max-height:540px)]:text-[10px] text-slate-400 truncate">
                        {palette.label} · By {track.author}
                      </p>

                      <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 pt-0.5 text-[10px] sm:text-[11px] [@media(max-height:540px)]:text-[9.5px]">
                        <div className="flex items-baseline gap-1 min-w-0">
                          <span className="text-slate-400 shrink-0">Area</span>
                          <span className="font-mono-num font-bold text-slate-100 truncate">
                            {metrics.areaWidthMeters}×{metrics.areaDepthMeters}m
                          </span>
                        </div>

                        <div className="flex items-baseline gap-1 min-w-0">
                          <span className="text-slate-400 shrink-0">Lap</span>
                          <span className="font-mono-num font-bold text-slate-100 truncate">
                            {metrics.lapKmLabel}
                          </span>
                        </div>

                        <div className="flex items-baseline gap-1 min-w-0">
                          <span className="text-slate-400 shrink-0">Road</span>
                          <span className="font-mono-num font-bold text-slate-100">
                            {metrics.roadWidth}m
                          </span>
                        </div>

                        <div className="flex items-baseline gap-1 min-w-0">
                          <span className="text-slate-400 shrink-0">Boost</span>
                          <span className="font-mono-num font-bold text-slate-100 whitespace-nowrap">
                            {metrics.boostCount}
                          </span>
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Previous / Active Track + Code / Next Controls */}
          <div className="flex items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              aria-label="Previous map"
              onClick={() => selectByIndex(activeIndex - 1)}
              className="w-8 h-8 sm:w-9 sm:h-9 [@media(max-height:540px)]:w-7 [@media(max-height:540px)]:h-7 rounded-lg glass-btn-dark flex items-center justify-center text-slate-200 hover:text-white transition-all cursor-pointer active:scale-95 shrink-0"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <div className="text-xs sm:text-sm [@media(max-height:540px)]:text-xs text-center truncate">
              <span className="font-semibold text-white">
                {activeTrack?.name ?? 'No matching track'}
              </span>
              {activeTrack && (
                <span className="ml-1.5 font-mono-num text-[10.5px] text-orange-300">
                  {activeTrack.mapCode} · v{activeTrack.version ?? 1}
                </span>
              )}
            </div>

            <button
              type="button"
              aria-label="Next map"
              onClick={() => selectByIndex(activeIndex + 1)}
              className="w-8 h-8 sm:w-9 sm:h-9 [@media(max-height:540px)]:w-7 [@media(max-height:540px)]:h-7 rounded-lg glass-btn-dark flex items-center justify-center text-slate-200 hover:text-white transition-all cursor-pointer active:scale-95 shrink-0"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Bottom Footer Bar */}
        <div className="flex flex-col min-[760px]:flex-row min-[760px]:items-center justify-between gap-1.5 sm:gap-2.5 px-3 sm:px-5 py-2 sm:py-2.5 [@media(max-height:540px)]:py-1.5 border-t border-white/10 bg-[#0d111a]/92 shrink-0">
          {/* Weather Selector */}
          <div className="flex flex-col min-[480px]:flex-row min-[480px]:items-center gap-1.5 min-[480px]:gap-2 min-w-0">
            <span
              id="map-weather-label"
              className="text-[10.5px] sm:text-xs font-medium text-slate-300 shrink-0"
            >
              Weather
            </span>

            <div
              role="group"
              aria-labelledby="map-weather-label"
              className="grid grid-cols-4 sm:flex sm:flex-wrap items-center gap-1 p-0.5 rounded-lg bg-[#141925]/80 border border-white/10"
            >
              {WEATHER_PRESETS.map((preset) => {
                const active = weather === preset.id;
                const Icon =
                  preset.id === 'sunny'
                    ? Sun
                    : preset.id === 'cloudy'
                      ? Cloud
                      : preset.id === 'rainy'
                        ? CloudRain
                        : preset.id === 'storm'
                          ? CloudLightning
                          : preset.id === 'sunset'
                            ? Sunset
                            : preset.id === 'night'
                              ? Moon
                              : preset.id === 'foggy'
                                ? CloudFog
                                : Snowflake;
                const iconColor =
                  preset.id === 'sunny'
                    ? 'text-amber-400'
                    : preset.id === 'cloudy'
                      ? 'text-slate-300'
                      : preset.id === 'rainy'
                        ? 'text-sky-400'
                        : preset.id === 'storm'
                          ? 'text-cyan-300'
                          : preset.id === 'sunset'
                            ? 'text-orange-400'
                            : preset.id === 'night'
                              ? 'text-indigo-300'
                              : preset.id === 'foggy'
                                ? 'text-slate-400'
                                : 'text-cyan-100';

                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onSelectWeather(preset.id)}
                    className={`inline-flex items-center justify-center gap-1 px-1.5 sm:px-2 py-1 [@media(max-height:540px)]:py-0.5 rounded-md text-[10px] sm:text-[11px] font-semibold transition-all cursor-pointer whitespace-nowrap active:scale-95 ${
                      active
                        ? 'glass-btn-orange-soft text-white'
                        : 'glass-btn-subtle border-transparent text-slate-300 hover:text-white'
                    }`}
                  >
                    <Icon className={`w-3 h-3 shrink-0 ${iconColor}`} />
                    <span>{preset.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-full min-[760px]:w-auto px-4 sm:px-5 py-1.5 sm:py-2 [@media(max-height:540px)]:py-1 rounded-lg glass-btn-primary text-[#141414] font-display font-bold text-xs sm:text-sm tracking-wide transition-all cursor-pointer active:scale-[0.98] whitespace-nowrap shrink-0"
          >
            Return to Main Menu
          </button>
        </div>
      </div>
    </div>
  );
};
