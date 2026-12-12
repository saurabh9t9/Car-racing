import React, { useEffect, useMemo, useRef, useState } from 'react';
import ArrowLeft from 'lucide-react/dist/esm/icons/arrow-left.js';
import ArrowRight from 'lucide-react/dist/esm/icons/arrow-right.js';
import Camera from 'lucide-react/dist/esm/icons/camera.js';
import Cloud from 'lucide-react/dist/esm/icons/cloud.js';
import CloudFog from 'lucide-react/dist/esm/icons/cloud-fog.js';
import CloudLightning from 'lucide-react/dist/esm/icons/cloud-lightning.js';
import CloudRain from 'lucide-react/dist/esm/icons/cloud-rain.js';
import Compass from 'lucide-react/dist/esm/icons/compass.js';
import Disc2 from 'lucide-react/dist/esm/icons/disc-2.js';
import Flame from 'lucide-react/dist/esm/icons/flame.js';
import Minus from 'lucide-react/dist/esm/icons/minus.js';
import Moon from 'lucide-react/dist/esm/icons/moon.js';
import Pause from 'lucide-react/dist/esm/icons/pause.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import RotateCcw from 'lucide-react/dist/esm/icons/rotate-ccw.js';
import Settings from 'lucide-react/dist/esm/icons/settings.js';
import Sliders from 'lucide-react/dist/esm/icons/sliders.js';
import Snowflake from 'lucide-react/dist/esm/icons/snowflake.js';
import Sun from 'lucide-react/dist/esm/icons/sun.js';
import Sunset from 'lucide-react/dist/esm/icons/sunset.js';
import Volume2 from 'lucide-react/dist/esm/icons/volume-2.js';
import VolumeX from 'lucide-react/dist/esm/icons/volume-x.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import type { AudioChannelId, AudioMixSettings } from '../shared/audioSettings';
import { formatRaceTime } from '../shared/format';
import type { GraphicsQuality } from '../shared/graphicsQuality';
import {
  createDefaultHudSettings,
  HUD_ELEMENT_LABELS,
  HUD_LIMITS,
  stepHudOpacity,
  stepHudScale,
  updateHudElement,
  type HudElementId,
  type HudSettings,
} from '../shared/hudSettings';
import {
  getOpenWorldMinimapData,
  OPEN_WORLD_ZONES,
  OPEN_WORLD_ZONE_MAP,
} from '../shared/openWorld';
import { formatFpsDisplay, type PerformanceTelemetrySnapshot } from '../shared/perfTelemetry';
import { compileTrack } from '../shared/trackMath';
import type {
  DrivingCameraMode,
  SurfaceType,
  TrackDefinition,
  TrackTheme,
  WeatherPreset,
} from '../shared/types';
import { WEATHER_PRESETS } from '../shared/weather';
import type { HudTelemetry } from '../game/RaceEngine';
import { GraphicsSettingsSection, MusicSettingsSection } from './SettingsModal';

export type VirtualControlKey =
  | 'throttle'
  | 'brake'
  | 'steerLeft'
  | 'steerRight'
  | 'nitro';

const CAMERA_SHORT_LABELS: Record<DrivingCameraMode, string> = {
  chase: 'CHASE',
  hood: 'HOOD',
  bumper: 'BUMPER',
  far_chase: 'FAR',
};

const SURFACE_DISPLAY: Record<SurfaceType, { label: string; color: string }> = {
  asphalt: { label: 'ASPHALT', color: '#94a3b8' },
  wet_asphalt: { label: 'WET ROAD', color: '#38bdf8' },
  grass: { label: 'GRASS', color: '#4ade80' },
  dirt: { label: 'DIRT', color: '#d97706' },
  sand: { label: 'SAND', color: '#fbbf24' },
  snow: { label: 'SNOW', color: '#e0f2fe' },
  shallow_water: { label: 'WATER', color: '#22d3ee' },
  deep_water: { label: 'DEEP WATER', color: '#0ea5e9' },
};

const WEATHER_ICONS: Record<WeatherPreset, React.ComponentType<{ className?: string }>> = {
  sunny: Sun,
  cloudy: Cloud,
  rainy: CloudRain,
  storm: CloudLightning,
  sunset: Sunset,
  night: Moon,
  foggy: CloudFog,
  snowy: Snowflake,
};

interface RaceHudProps {
  hud: HudTelemetry;
  track: TrackDefinition;
  fps: number;
  perfTelemetry: PerformanceTelemetrySnapshot;
  graphicsQuality: GraphicsQuality;
  volume?: number;
  audioMix: AudioMixSettings;
  muted: boolean;
  hudSettings: HudSettings;
  settingsOpen: boolean;
  activeWeather?: WeatherPreset;
  onChangeGraphicsQuality: (quality: GraphicsQuality) => void;
  onChangeVolume?: (volume: number) => void;
  onChangeChannelVolume: (channel: AudioChannelId, volume: number) => void;
  onChangeHudSettings: (next: HudSettings) => void;
  onToggleSettings: (open: boolean) => void;
  onToggleMute: () => void;
  onPause: () => void;
  onCycleCamera: () => void;
  onManualRecovery: () => void;
  onToggleDrift: () => void;
  onTriggerNitro: () => void;
  onMobileDash: (dir: -1 | 1) => void;
  onVirtualControl: (control: VirtualControlKey, pressed: boolean) => void;
  onWarpZone?: (zone: TrackTheme) => void;
  onChangeOpenWorldWeather?: (weather: WeatherPreset) => void;
}

export { formatRaceTime };

/** Crisp triple-chevron SVG matching the warm racing orange-amber capsule control style. */
const TripleChevron: React.FC<{ direction: 'up' | 'down' | 'left' | 'right' }> = ({
  direction,
}) => {
  const rot =
    direction === 'up'
      ? -90
      : direction === 'down'
        ? 90
        : direction === 'left'
          ? 180
          : 0;
  return (
    <svg
      viewBox="0 0 36 20"
      className="w-6 h-4 sm:w-7 sm:h-4 drop-shadow-[0_0_6px_rgba(255,110,28,0.8)]"
      style={{ transform: `rotate(${rot}deg)` }}
      fill="none"
    >
      <path
        d="M5 4L11 10L5 16"
        stroke="#ff5a00"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.55"
      />
      <path
        d="M14 4L20 10L14 16"
        stroke="#ff922e"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.86"
      />
      <path
        d="M23 4L29 10L23 16"
        stroke="#ffe0b2"
        strokeWidth="3.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};

const SPEEDO_CX = 160;
const SPEEDO_CY = 2;
const SPEEDO_RADIUS = 108;
const SPEEDO_START_DEG = 14;
const SPEEDO_END_DEG = 166;
const SPEEDO_TOTAL_INTERVALS = 7;
const SPEEDO_SUB_PER_MAJOR = 5;
const SPEEDO_TICK_COUNT = SPEEDO_TOTAL_INTERVALS * SPEEDO_SUB_PER_MAJOR;
const SPEEDO_DEG_PER_MAJOR = (SPEEDO_END_DEG - SPEEDO_START_DEG) / SPEEDO_TOTAL_INTERVALS;
const SPEEDO_RED_SPLIT_DEG = SPEEDO_START_DEG + 5 * SPEEDO_DEG_PER_MAJOR;

function speedoPolar(deg: number, r: number) {
  const rad = (deg * Math.PI) / 180;
  return {
    x: SPEEDO_CX + Math.cos(rad) * r,
    y: SPEEDO_CY + Math.sin(rad) * r,
  };
}

function speedoArcPath(fromDeg: number, toDeg: number, r: number) {
  const p1 = speedoPolar(fromDeg, r);
  const p2 = speedoPolar(toDeg, r);
  return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${r} ${r} 0 0 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
}

const StaticSpeedoDial = React.memo(() => {
  const majorMarks = [1, 2, 3, 4, 5, 6, 7];
  return (
    <>
      <defs>
        <radialGradient
          id="speedo-backdrop"
          gradientUnits="userSpaceOnUse"
          cx={SPEEDO_CX}
          cy={0}
          r={SPEEDO_RADIUS + 22}
        >
          <stop offset="0%" stopColor="rgba(6, 13, 24, 0.72)" />
          <stop offset="68%" stopColor="rgba(6, 13, 24, 0.40)" />
          <stop offset="92%" stopColor="rgba(6, 13, 24, 0.10)" />
          <stop offset="100%" stopColor="rgba(6, 13, 24, 0)" />
        </radialGradient>
      </defs>

      <path
        d={`M ${SPEEDO_CX - (SPEEDO_RADIUS + 22)} 0 A ${SPEEDO_RADIUS + 22} ${SPEEDO_RADIUS + 22} 0 0 0 ${SPEEDO_CX + (SPEEDO_RADIUS + 22)} 0 Z`}
        fill="url(#speedo-backdrop)"
      />

      <path
        d={speedoArcPath(SPEEDO_START_DEG, SPEEDO_END_DEG, SPEEDO_RADIUS)}
        fill="none"
        stroke="rgba(15, 23, 42, 0.65)"
        strokeWidth="5.5"
        strokeLinecap="round"
      />
      <path
        d={speedoArcPath(SPEEDO_START_DEG, SPEEDO_END_DEG, SPEEDO_RADIUS - 18)}
        fill="none"
        stroke="rgba(148, 163, 184, 0.14)"
        strokeWidth="1"
      />

      {Array.from({ length: SPEEDO_TICK_COUNT + 1 }, (_, idx) => {
        const deg = SPEEDO_START_DEG + (idx / SPEEDO_TICK_COUNT) * (SPEEDO_END_DEG - SPEEDO_START_DEG);
        const isMajor = idx % SPEEDO_SUB_PER_MAJOR === 0;
        const isRed = deg >= SPEEDO_RED_SPLIT_DEG - 0.5;
        const pOuter = speedoPolar(deg, SPEEDO_RADIUS - 3.5);
        const pInner = speedoPolar(deg, isMajor ? SPEEDO_RADIUS - 14.5 : SPEEDO_RADIUS - 9);
        return (
          <line
            key={idx}
            x1={pOuter.x}
            y1={pOuter.y}
            x2={pInner.x}
            y2={pInner.y}
            stroke={isRed ? '#fca5a5' : '#e2e8f0'}
            strokeWidth={isMajor ? 1.8 : 0.9}
            opacity={isMajor ? 0.92 : 0.52}
          />
        );
      })}

      {majorMarks.map((label) => {
        const deg = SPEEDO_START_DEG + label * SPEEDO_DEG_PER_MAJOR;
        const pt = speedoPolar(deg, SPEEDO_RADIUS - 26);
        const isRed = deg >= SPEEDO_RED_SPLIT_DEG - 0.5;
        return (
          <text
            key={label}
            x={pt.x}
            y={pt.y}
            fill={isRed ? '#fecaca' : '#f1f5f9'}
            fontSize="10.5"
            fontWeight="600"
            textAnchor="middle"
            dominantBaseline="middle"
            className="font-mono-num"
            opacity="0.9"
          >
            {label}
          </text>
        );
      })}

      <path
        d={speedoArcPath(SPEEDO_START_DEG, SPEEDO_RED_SPLIT_DEG - 1.5, SPEEDO_RADIUS)}
        fill="none"
        stroke="#ff8a2b"
        strokeWidth="3.2"
        strokeLinecap="round"
      />

      <path
        d={speedoArcPath(SPEEDO_RED_SPLIT_DEG + 0.5, SPEEDO_END_DEG, SPEEDO_RADIUS)}
        fill="none"
        stroke="#ef4444"
        strokeWidth="3.2"
        strokeLinecap="round"
      />

      <text
        x={SPEEDO_CX}
        y="43"
        fill="#cbd5e1"
        fontSize="8"
        fontWeight="500"
        textAnchor="middle"
        letterSpacing="1.4"
        opacity="0.8"
      >
        KM/H
      </text>
    </>
  );
});

/** Refined top-center inverted semi-circular tachometer, gear, nitro arc & digital speed readout. */
const InvertedArcSpeedometer: React.FC<{
  speedKmh: number;
  gear: number;
  rpm: number;
  redlineRpm: number;
  nitro: number;
  nitroActive: boolean;
  surface: SurfaceType;
}> = ({ speedKmh, gear, rpm, redlineRpm, nitro, nitroActive, surface }) => {
  const safeRedline = Math.max(4000, redlineRpm || 8000);
  const rpmNorm = Math.max(0, Math.min(1, (rpm || 1200) / safeRedline));
  const needleDeg = SPEEDO_START_DEG + rpmNorm * (SPEEDO_END_DEG - SPEEDO_START_DEG);
  const needleTip = speedoPolar(needleDeg, SPEEDO_RADIUS - 8);
  const baseHalfAngle = 2.4;
  const baseL = speedoPolar(needleDeg - baseHalfAngle, 42);
  const baseR = speedoPolar(needleDeg + baseHalfAngle, 42);
  const needlePoints = `${baseL.x.toFixed(1)},${baseL.y.toFixed(1)} ${needleTip.x.toFixed(1)},${needleTip.y.toFixed(1)} ${baseR.x.toFixed(1)},${baseR.y.toFixed(1)}`;
  const gearLabel = gear < 0 ? 'R' : gear === 0 ? 'N' : String(gear);
  const clampedNitro = Math.max(0, Math.min(1, nitro));
  const nitroArcEnd = SPEEDO_START_DEG + clampedNitro * (SPEEDO_END_DEG - SPEEDO_START_DEG);
  const surfaceInfo = surface !== 'asphalt' ? SURFACE_DISPLAY[surface] : null;

  return (
    <div className="relative w-[166px] min-[480px]:w-[220px] sm:w-[276px] [@media(max-height:540px)]:w-[186px] h-[72px] min-[480px]:h-[94px] sm:h-[118px] [@media(max-height:540px)]:h-[80px] select-none pointer-events-none">
      <svg viewBox="0 0 320 138" className="w-full h-full">
        <StaticSpeedoDial />
        {/* Inner Nitro Gauge Arc */}
        <path
          d={speedoArcPath(SPEEDO_START_DEG, SPEEDO_END_DEG, SPEEDO_RADIUS - 18)}
          fill="none"
          stroke="rgba(14, 165, 233, 0.16)"
          strokeWidth="3.2"
          strokeLinecap="round"
        />
        {clampedNitro > 0.01 && (
          <path
            d={speedoArcPath(SPEEDO_START_DEG, Math.max(SPEEDO_START_DEG + 1.5, nitroArcEnd), SPEEDO_RADIUS - 18)}
            fill="none"
            stroke={nitroActive ? '#38bdf8' : '#0284c7'}
            strokeWidth={nitroActive ? '4.2' : '3.2'}
            strokeLinecap="round"
          />
        )}
        <polygon points={needlePoints} fill={rpmNorm > 0.88 ? '#ef4444' : '#f87171'} opacity="0.96" />
        <text
          x={SPEEDO_CX}
          y="29"
          fill="#ffffff"
          fontSize="24"
          fontWeight="700"
          textAnchor="middle"
          className="font-display tabular-nums"
          data-testid="hud-speed"
        >
          {speedKmh}
        </text>
        {/* Gear Indicator */}
        <rect
          x={SPEEDO_CX - 13}
          y="50"
          width="26"
          height="18"
          rx="4"
          fill={rpmNorm > 0.9 ? 'rgba(239, 68, 68, 0.85)' : 'rgba(255, 107, 26, 0.25)'}
          stroke={rpmNorm > 0.9 ? '#fca5a5' : '#ff8a2b'}
          strokeWidth="1.2"
        />
        <text
          x={SPEEDO_CX}
          y="62.5"
          fill="#ffffff"
          fontSize="11.5"
          fontWeight="800"
          textAnchor="middle"
          className="font-display"
          data-testid="hud-gear"
        >
          {gearLabel}
        </text>
        {surfaceInfo && (
          <text
            x={SPEEDO_CX}
            y="81"
            fill={surfaceInfo.color}
            fontSize="8.5"
            fontWeight="700"
            letterSpacing="1.2"
            textAnchor="middle"
            className="font-display"
            data-testid="hud-surface"
          >
            {surfaceInfo.label}
          </text>
        )}
      </svg>
    </div>
  );
};

export const RaceHud: React.FC<RaceHudProps> = ({
  hud,
  track,
  fps,
  perfTelemetry,
  graphicsQuality,
  audioMix,
  muted,
  hudSettings,
  settingsOpen,
  activeWeather = 'sunny',
  onChangeGraphicsQuality,
  onChangeChannelVolume,
  onChangeHudSettings,
  onToggleSettings,
  onToggleMute,
  onPause,
  onCycleCamera,
  onManualRecovery,
  onToggleDrift,
  onTriggerNitro,
  onMobileDash,
  onVirtualControl,
  onWarpZone,
  onChangeOpenWorldWeather,
}) => {
  const [settingsTab, setSettingsTab] = useState<'hud' | 'music' | 'graphics'>('graphics');
  const [selectedElement, setSelectedElement] = useState<HudElementId | 'all'>('stats');
  const [warpMenuOpen, setWarpMenuOpen] = useState(false);
  const [weatherMenuOpen, setWeatherMenuOpen] = useState(false);
  const [pressedControls, setPressedControls] = useState<Record<VirtualControlKey, boolean>>({
    throttle: false,
    brake: false,
    steerLeft: false,
    steerRight: false,
    nitro: false,
  });
  const dragRef = useRef<{
    id: HudElementId;
    startX: number;
    startY: number;
    origOffsetX: number;
    origOffsetY: number;
  } | null>(null);
  const activePointersRef = useRef<Map<number, VirtualControlKey>>(new Map());
  const onVirtualControlRef = useRef(onVirtualControl);
  onVirtualControlRef.current = onVirtualControl;
  const lastPointerTapAtRef = useRef<Record<string, number>>({});

  const hudEditingActive = settingsOpen && settingsTab === 'hud';
  const widgetLayerZ = hudEditingActive ? 'z-30' : 'z-10';

  const syncControlState = (control: VirtualControlKey) => {
    let stillHeld = false;
    for (const heldControl of activePointersRef.current.values()) {
      if (heldControl === control) {
        stillHeld = true;
        break;
      }
    }
    onVirtualControlRef.current(control, stillHeld);
    setPressedControls((prev) => (prev[control] === stillHeld ? prev : { ...prev, [control]: stillHeld }));
  };

  const releaseAllHoldControls = () => {
    activePointersRef.current.clear();
    const all: VirtualControlKey[] = ['throttle', 'brake', 'steerLeft', 'steerRight', 'nitro'];
    for (const key of all) {
      onVirtualControlRef.current(key, false);
    }
    setPressedControls({
      throttle: false,
      brake: false,
      steerLeft: false,
      steerRight: false,
      nitro: false,
    });
  };

  // Default to the Graphics section each time Settings opens, and release held controls
  useEffect(() => {
    if (settingsOpen) {
      setSettingsTab('graphics');
      setWarpMenuOpen(false);
      setWeatherMenuOpen(false);
      releaseAllHoldControls();
    }
  }, [settingsOpen]);

  // Ensure any active touch pointer released anywhere on screen cleanly releases ONLY its own control
  // (never drops other simultaneous multi-touch fingers!)
  useEffect(() => {
    const releasePointer = (pointerId: number) => {
      const control = activePointersRef.current.get(pointerId);
      if (!control) return;
      activePointersRef.current.delete(pointerId);
      syncControlState(control);
    };

    const handleWindowPointerEnd = (e: PointerEvent) => {
      releasePointer(e.pointerId);
    };

    const handleWindowBlur = () => {
      if (activePointersRef.current.size === 0) return;
      releaseAllHoldControls();
    };

    window.addEventListener('pointerup', handleWindowPointerEnd, true);
    window.addEventListener('pointercancel', handleWindowPointerEnd, true);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('pointerup', handleWindowPointerEnd, true);
      window.removeEventListener('pointercancel', handleWindowPointerEnd, true);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, []);

  useEffect(() => {
    if (!hudEditingActive) {
      dragRef.current = null;
      return;
    }

    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const vw = Math.max(320, window.innerWidth);
      const vh = Math.max(240, window.innerHeight);
      const dxPct = ((e.clientX - drag.startX) / vw) * 100;
      const dyPct = ((e.clientY - drag.startY) / vh) * 100;
      onChangeHudSettings(
        updateHudElement(hudSettings, drag.id, {
          offsetX: drag.origOffsetX + dxPct,
          offsetY: drag.origOffsetY + dyPct,
        }),
      );
    };

    const onUp = () => {
      dragRef.current = null;
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [hudEditingActive, hudSettings, onChangeHudSettings]);

  const openWorldMap = useMemo(
    () => (hud.isOpenWorld ? getOpenWorldMinimapData() : null),
    [hud.isOpenWorld],
  );

  // Precompute normalized SVG path & bounding box for the circuit minimap
  const minimapData = useMemo(() => {
    if (hud.isOpenWorld) {
      return null;
    }
    const compiled = compileTrack(track, 90);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const s of compiled.samples) {
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.z < minZ) minZ = s.z;
      if (s.z > maxZ) maxZ = s.z;
    }
    const span = Math.max(10, maxX - minX, maxZ - minZ);
    const pad = 11;
    const size = 104;
    const scale = (size - pad * 2) / span;
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;

    const toSvg = (wx: number, wz: number) => ({
      x: size * 0.5 + (wx - cx) * scale,
      y: size * 0.5 + (wz - cz) * scale,
    });

    const d =
      compiled.samples
        .map((s, idx) => {
          const pt = toSvg(s.x, s.z);
          return `${idx === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`;
        })
        .join(' ') + ' Z';

    return { d, toSvg, size };
  }, [track, hud.isOpenWorld]);

  const activeZoneSpec =
    hud.activeZone && hud.activeZone !== 'highway'
      ? OPEN_WORLD_ZONE_MAP[hud.activeZone] ?? null
      : null;

  const dashReady = hud.dashCooldownRatio <= 0.02;

  const startDragWidget = (id: HudElementId, e: React.PointerEvent) => {
    if (!hudEditingActive) return;
    e.preventDefault();
    e.stopPropagation();
    setSelectedElement(id);
    dragRef.current = {
      id,
      startX: e.clientX,
      startY: e.clientY,
      origOffsetX: hudSettings[id].offsetX,
      origOffsetY: hudSettings[id].offsetY,
    };
  };

  const widgetStyle = (
    id: HudElementId,
    origin: string,
    baseTranslateX = '0px',
  ): React.CSSProperties => {
    const cfg = hudSettings[id];
    return {
      transform: `translate(calc(${baseTranslateX} + ${cfg.offsetX}vw), ${cfg.offsetY}vh) scale(${cfg.scale})`,
      transformOrigin: origin,
      opacity: cfg.opacity,
    };
  };

  const editFrameClass = (id: HudElementId, shape = 'rounded-xl') => {
    if (!hudEditingActive) return '';
    const isSel = selectedElement === 'all' || selectedElement === id;
    return `pointer-events-auto cursor-move ${shape} ring-1 transition-all ${
      isSel
        ? 'ring-[#ff922e]/85 bg-[#ff5a00]/[0.08] shadow-[0_0_12px_rgba(255,90,0,0.25)]'
        : 'ring-white/25 hover:ring-[#ff922e]/65'
    }`;
  };

  const activeCfg =
    selectedElement === 'all' ? hudSettings.stats : hudSettings[selectedElement];
  const activeLabel =
    selectedElement === 'all' ? 'All HUD' : HUD_ELEMENT_LABELS[selectedElement];

  const bindHoldControl = (control: VirtualControlKey) => ({
    onContextMenu: (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
    },
    onDragStart: (e: React.DragEvent<HTMLButtonElement>) => {
      e.preventDefault();
    },
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (settingsOpen) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      activePointersRef.current.set(e.pointerId, control);
      onVirtualControlRef.current(control, true);
      setPressedControls((prev) => (prev[control] ? prev : { ...prev, [control]: true }));
    },
    onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => {
      e.currentTarget.blur();
      const releasedControl = activePointersRef.current.get(e.pointerId);
      if (releasedControl) {
        activePointersRef.current.delete(e.pointerId);
        syncControlState(releasedControl);
      } else {
        syncControlState(control);
      }
    },
    onPointerCancel: (e: React.PointerEvent<HTMLButtonElement>) => {
      const releasedControl = activePointersRef.current.get(e.pointerId);
      if (releasedControl) {
        activePointersRef.current.delete(e.pointerId);
        syncControlState(releasedControl);
      } else {
        syncControlState(control);
      }
    },
  });

  const bindInstantAction = (actionKey: string, action: () => void) => ({
    onContextMenu: (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
    },
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (settingsOpen) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.blur();
      lastPointerTapAtRef.current[actionKey] = performance.now();
      action();
    },
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
      if (settingsOpen) return;
      e.currentTarget.blur();
      const lastTap = lastPointerTapAtRef.current[actionKey] ?? 0;
      if (e.detail !== 0 && performance.now() - lastTap < 450) return;
      action();
    },
  });

  return (
    <div
      data-testid="race-hud"
      onContextMenu={(e) => e.preventDefault()}
      style={{ WebkitTouchCallout: 'none', WebkitUserSelect: 'none' }}
      className="fixed inset-0 z-10 pointer-events-none select-none overflow-hidden touch-none"
    >
      {/* 1. Top-Left Telemetry Bar */}
      <div
        data-testid="hud-widget-stats"
        onPointerDown={(e) => startDragWidget('stats', e)}
        style={widgetStyle('stats', 'top left')}
        className={`fixed top-[max(0.6rem,calc(var(--safe-top)+0.2rem))] left-[max(0.6rem,calc(var(--safe-left)+0.4rem))] min-[480px]:top-4 min-[480px]:left-[max(1rem,calc(var(--safe-left)+0.75rem))] ${widgetLayerZ} ${editFrameClass('stats', 'rounded-sm')}`}
      >
        <div
          className="flex items-center gap-1.5 min-[480px]:gap-2.5 sm:gap-3.5 px-2.5 min-[480px]:px-3.5 sm:px-4 py-1 min-[480px]:py-1.5 sm:py-2 pr-4 min-[480px]:pr-5 sm:pr-6 bg-[#100d11]/90 border-t-2 border-l-2 border-[#ff6b1a] shadow-[0_0_14px_rgba(255,90,0,0.22)]"
          style={{
            clipPath: 'polygon(0 0, 100% 0, calc(100% - 14px) 100%, 0 100%)',
          }}
        >
          {hud.isOpenWorld ? (
            <>
              <div className="flex flex-col leading-none">
                <span className="text-[8px] sm:text-[10px] font-semibold tracking-wider text-slate-300 uppercase">
                  ZONE
                </span>
                <span
                  data-testid="hud-openworld-zone"
                  className="font-display text-[10.5px] min-[480px]:text-[11px] sm:text-sm font-extrabold uppercase tracking-wide mt-0.5"
                  style={{ color: activeZoneSpec?.accentColor ?? '#38bdf8' }}
                >
                  {activeZoneSpec ? activeZoneSpec.shortLabel : 'HIGHWAY'}
                </span>
              </div>

              <div className="flex flex-col leading-none">
                <span className="text-[8px] sm:text-[10px] font-semibold tracking-wider text-slate-300 uppercase">
                  DIST
                </span>
                <span className="font-mono-num text-[10.5px] min-[480px]:text-[11px] sm:text-sm font-bold text-white mt-0.5 tabular-nums">
                  {(hud.distanceKm ?? 0).toFixed(2)}km
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="font-display text-[11px] min-[480px]:text-xs sm:text-base font-extrabold text-white tabular-nums tracking-wide">
                {hud.position}/{hud.totalRacers}
              </div>

              <div className="flex flex-col leading-none">
                <span className="text-[8px] sm:text-[10px] font-semibold tracking-wider text-slate-300 uppercase">
                  LAP
                </span>
                <span className="font-display text-[10.5px] min-[480px]:text-[11px] sm:text-sm font-bold text-white tabular-nums mt-0.5">
                  {hud.lap}/{hud.totalLaps}
                </span>
              </div>
            </>
          )}

          {!hud.isOpenWorld && (
            <div className="flex flex-col leading-none">
              <span className="text-[8px] sm:text-[10px] font-semibold tracking-wider text-slate-300 uppercase">
                TIME
              </span>
              <span className="font-mono-num text-[10.5px] min-[480px]:text-[11px] sm:text-sm font-bold text-white mt-0.5">
                {formatRaceTime(hud.elapsedMs)}
              </span>
            </div>
          )}

          <div className="flex flex-col leading-none">
            <span className="text-[8px] sm:text-[10px] font-semibold tracking-wider text-slate-300 uppercase">
              FPS
            </span>
            <span
              data-testid="hud-fps"
              className="font-mono-num text-[10.5px] min-[480px]:text-[11px] sm:text-sm font-bold text-white mt-0.5"
            >
              {formatFpsDisplay(fps)}
            </span>
          </div>

          <div className="flex flex-col leading-none">
            <span className="text-[8px] sm:text-[10px] font-semibold tracking-wider text-slate-300 uppercase">
              RAMS
            </span>
            <span className="font-mono-num text-[10.5px] min-[480px]:text-[11px] sm:text-sm font-bold text-white mt-0.5">
              {hud.ramHits}
            </span>
          </div>
        </div>
      </div>

      {/* 2. Top-Center Inverted Arc Tachometer & Speedometer */}
      <div
        data-testid="hud-widget-speedo"
        onPointerDown={(e) => startDragWidget('speedo', e)}
        style={widgetStyle('speedo', 'top center', '-50%')}
        className={`fixed top-[max(0px,var(--safe-top))] [@media(max-width:520px)]:top-[max(3.3rem,calc(var(--safe-top)+2.9rem))] left-1/2 ${widgetLayerZ} ${editFrameClass('speedo', 'rounded-b-full')}`}
      >
        <InvertedArcSpeedometer
          speedKmh={hud.speedKmh}
          gear={hud.gear}
          rpm={hud.rpm}
          redlineRpm={hud.redlineRpm}
          nitro={hud.nitro}
          nitroActive={hud.nitroActive}
          surface={hud.surface}
        />
      </div>

      {/* 2b. Top-Left Driving Camera Switch Button (C) */}
      <div
        data-testid="hud-widget-cameraBtn"
        onPointerDown={(e) => startDragWidget('cameraBtn', e)}
        style={widgetStyle('cameraBtn', 'top left')}
        className={`fixed top-[calc(max(0.6rem,var(--safe-top)+0.2rem)+44px)] left-[max(0.6rem,calc(var(--safe-left)+0.4rem))] min-[480px]:top-[58px] min-[480px]:left-[max(1rem,calc(var(--safe-left)+0.75rem))] sm:top-[64px] ${widgetLayerZ} ${
          settingsOpen ? editFrameClass('cameraBtn', 'rounded-md') : 'pointer-events-auto'
        }`}
      >
        <button
          type="button"
          tabIndex={-1}
          data-testid="btn-camera-switch"
          {...bindInstantAction('cameraSwitch', onCycleCamera)}
          aria-label={`Switch driving camera (C) — ${CAMERA_SHORT_LABELS[hud.cameraMode]}`}
          className={`flex items-center gap-1.5 h-8 px-2.5 rounded-md glass-btn-hud text-white/95 hover:text-[#ffb238] touch-none transition-all active:scale-95 ${
            settingsOpen ? 'pointer-events-none' : 'cursor-pointer'
          }`}
        >
          <Camera className="w-3.5 h-3.5 text-[#ff8a2b] shrink-0" />
          <span
            data-testid="hud-camera-label"
            className="font-display text-[10px] font-bold tracking-wider uppercase"
          >
            {CAMERA_SHORT_LABELS[hud.cameraMode]}
          </span>
        </button>
      </div>

      {/* 2c. Top-Left Manual Track Recovery Button (R) */}
      <div
        data-testid="hud-widget-recoverBtn"
        onPointerDown={(e) => startDragWidget('recoverBtn', e)}
        style={widgetStyle('recoverBtn', 'top left')}
        className={`fixed top-[calc(max(0.6rem,var(--safe-top)+0.2rem)+82px)] left-[max(0.6rem,calc(var(--safe-left)+0.4rem))] min-[480px]:top-[58px] min-[480px]:left-[calc(max(1rem,var(--safe-left)+0.75rem)+88px)] sm:top-[64px] sm:left-[calc(max(1rem,var(--safe-left)+0.75rem)+92px)] ${widgetLayerZ} ${
          settingsOpen ? editFrameClass('recoverBtn', 'rounded-md') : 'pointer-events-auto'
        }`}
      >
        <button
          type="button"
          tabIndex={-1}
          data-testid="btn-manual-recovery"
          {...bindInstantAction('manualRecovery', onManualRecovery)}
          aria-label="Recover vehicle to track (R)"
          className={`flex items-center gap-1 h-8 px-2.5 rounded-md glass-btn-hud touch-none transition-all active:scale-95 ${
            hud.recoveryCooldown > 0.1
              ? 'opacity-55 text-slate-300'
              : 'text-white/95 hover:text-[#38bdf8]'
          } ${settingsOpen ? 'pointer-events-none' : 'cursor-pointer'}`}
        >
          <RotateCcw className="w-3.5 h-3.5 text-[#38bdf8] shrink-0" />
          <span className="font-display text-[10px] font-bold tracking-wider uppercase tabular-nums">
            {hud.recoveryCooldown > 0.1 ? `${Math.ceil(hud.recoveryCooldown)}S` : 'RESET'}
          </span>
        </button>
      </div>

      {/* 3. Top-Right HUD Gear Settings Button (Independent — stacks under minimap on narrow <480px phones) */}
      <div
        data-testid="hud-widget-settingsBtn"
        onPointerDown={(e) => startDragWidget('settingsBtn', e)}
        style={widgetStyle('settingsBtn', 'top right')}
        className={`fixed top-[calc(max(0.6rem,var(--safe-top)+0.2rem)+66px)] right-[max(0.6rem,calc(var(--safe-right)+0.4rem))] min-[480px]:top-[max(0.65rem,calc(var(--safe-top)+0.25rem))] min-[480px]:right-[calc(max(0.75rem,var(--safe-right)+0.5rem)+138px)] sm:top-4 sm:right-[calc(max(1rem,var(--safe-right)+0.75rem)+164px)] ${widgetLayerZ} ${
          settingsOpen ? editFrameClass('settingsBtn', 'rounded-md') : 'pointer-events-auto'
        }`}
      >
        <button
          type="button"
          tabIndex={-1}
          data-testid="btn-hud-settings"
          {...bindInstantAction('settings', () => onToggleSettings(true))}
          aria-label="HUD Settings"
          className={`flex items-center justify-center w-8 h-8 rounded-md glass-btn-hud text-white/95 hover:text-[#ffb238] touch-none transition-all active:scale-95 ${
            settingsOpen ? 'pointer-events-none' : 'cursor-pointer'
          }`}
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>

      {/* 4. Top-Right Audio Mute Button (Independent) */}
      <div
        data-testid="hud-widget-muteBtn"
        onPointerDown={(e) => startDragWidget('muteBtn', e)}
        style={widgetStyle('muteBtn', 'top right')}
        className={`fixed top-[max(0.6rem,calc(var(--safe-top)+0.2rem))] right-[calc(max(0.6rem,var(--safe-right)+0.4rem)+82px)] min-[480px]:top-[max(0.65rem,calc(var(--safe-top)+0.25rem))] min-[480px]:right-[calc(max(0.75rem,var(--safe-right)+0.5rem)+98px)] sm:top-4 sm:right-[calc(max(1rem,var(--safe-right)+0.75rem)+122px)] ${widgetLayerZ} ${
          settingsOpen ? editFrameClass('muteBtn', 'rounded-md') : 'pointer-events-auto'
        }`}
      >
        <button
          type="button"
          tabIndex={-1}
          {...bindInstantAction('mute', onToggleMute)}
          aria-label={muted ? 'Unmute audio (M)' : 'Mute audio (M)'}
          className={`flex items-center justify-center w-8 h-8 rounded-md glass-btn-hud text-white touch-none transition-all active:scale-95 ${
            settingsOpen ? 'pointer-events-none' : 'cursor-pointer'
          }`}
        >
          {muted ? <VolumeX className="w-4 h-4 text-[#FF5A00]" /> : <Volume2 className="w-4 h-4" />}
        </button>
      </div>

      {/* 5. Top-Right Pause Button (Independent) */}
      <div
        data-testid="hud-widget-pauseBtn"
        onPointerDown={(e) => startDragWidget('pauseBtn', e)}
        style={widgetStyle('pauseBtn', 'top right')}
        className={`fixed top-[calc(max(0.6rem,var(--safe-top)+0.2rem)+38px)] right-[calc(max(0.6rem,var(--safe-right)+0.4rem)+82px)] min-[480px]:top-[calc(max(0.65rem,var(--safe-top)+0.25rem)+38px)] min-[480px]:right-[calc(max(0.75rem,var(--safe-right)+0.5rem)+98px)] sm:top-[54px] sm:right-[calc(max(1rem,var(--safe-right)+0.75rem)+122px)] ${widgetLayerZ} ${
          settingsOpen ? editFrameClass('pauseBtn', 'rounded-md') : 'pointer-events-auto'
        }`}
      >
        <button
          type="button"
          tabIndex={-1}
          {...bindInstantAction('pause', onPause)}
          aria-label="Pause race (Esc)"
          className={`flex items-center justify-center w-8 h-8 rounded-md glass-btn-hud text-white touch-none transition-all active:scale-95 ${
            settingsOpen ? 'pointer-events-none' : 'cursor-pointer'
          }`}
        >
          <Pause className="w-4 h-4" />
        </button>
      </div>

      {/* 6. Top-Right Minimap / 7x7 km World Radar (Independent) */}
      <div
        data-testid="hud-widget-minimap"
        onPointerDown={(e) => startDragWidget('minimap', e)}
        style={widgetStyle('minimap', 'top right')}
        className={`fixed top-[max(0.6rem,calc(var(--safe-top)+0.2rem))] right-[max(0.6rem,calc(var(--safe-right)+0.4rem))] min-[480px]:top-[max(0.65rem,calc(var(--safe-top)+0.25rem))] min-[480px]:right-[max(0.75rem,calc(var(--safe-right)+0.5rem))] sm:top-4 sm:right-[max(1rem,calc(var(--safe-right)+0.75rem))] ${widgetLayerZ} ${editFrameClass('minimap', 'rounded-md')}`}
      >
        <div className="p-1 min-[480px]:p-1.5 rounded-md glass-panel border border-[#ff6b1a]/60 shadow-[0_0_12px_rgba(255,90,0,0.22)]">
          {hud.isOpenWorld && openWorldMap ? (
            <svg
              width={openWorldMap.size}
              height={openWorldMap.size}
              viewBox={`0 0 ${openWorldMap.size} ${openWorldMap.size}`}
              className="w-[66px] h-[54px] min-[480px]:w-[74px] min-[480px]:h-[60px] sm:w-[104px] sm:h-[84px]"
            >
              <rect
                x="4"
                y="4"
                width={openWorldMap.size - 8}
                height={openWorldMap.size - 8}
                rx="6"
                fill="rgba(7, 13, 24, 0.72)"
                stroke="rgba(56, 189, 248, 0.28)"
                strokeWidth="1.2"
              />
              {openWorldMap.coastlinePath && (
                <path
                  d={openWorldMap.coastlinePath}
                  fill="rgba(14, 116, 144, 0.36)"
                  stroke="rgba(56, 189, 248, 0.48)"
                  strokeWidth="1"
                />
              )}
              {openWorldMap.riverPaths.map((d, idx) => (
                <path
                  key={`river-${idx}`}
                  d={d}
                  fill="none"
                  stroke="rgba(56, 189, 248, 0.62)"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ))}
              {openWorldMap.highways.map((d, idx) => (
                <path
                  key={idx}
                  d={d}
                  fill="none"
                  stroke="rgba(226,232,240,0.52)"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                />
              ))}
              {openWorldMap.circuits.map((c) => (
                <g key={c.id}>
                  <path
                    d={c.d}
                    fill="none"
                    stroke={c.color}
                    strokeWidth="3.2"
                    strokeLinejoin="round"
                  />
                  <circle cx={c.cx} cy={c.cy} r="2.6" fill={c.color} opacity="0.85" />
                </g>
              ))}
              {hud.racersMinimap.map((r) => {
                const pt = openWorldMap.toSvg(r.x, r.z);
                if (r.isLocal) {
                  const deg = ((hud.localHeading ?? 0) * 180) / Math.PI;
                  return (
                    <g key={r.id} transform={`translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)}) rotate(${(180 - deg).toFixed(1)})`}>
                      <polygon
                        points="0,-6.2 4.6,4.5 0,2.2 -4.6,4.5"
                        fill="#ff8a2b"
                        stroke="#ffffff"
                        strokeWidth="1.1"
                      />
                    </g>
                  );
                }
                return (
                  <circle
                    key={r.id}
                    cx={pt.x}
                    cy={pt.y}
                    r={2.8}
                    fill={r.color}
                    stroke="#0b1019"
                    strokeWidth="1"
                  />
                );
              })}
            </svg>
          ) : minimapData ? (
            <svg
              width={minimapData.size}
              height={minimapData.size}
              viewBox={`0 0 ${minimapData.size} ${minimapData.size}`}
              className="w-[64px] h-[50px] min-[480px]:w-[70px] min-[480px]:h-[56px] sm:w-[100px] sm:h-[78px]"
            >
              <path
                d={minimapData.d}
                fill="none"
                stroke="rgba(248,250,252,0.9)"
                strokeWidth="4.2"
                strokeLinejoin="round"
              />
              {hud.racersMinimap.map((r) => {
                const pt = minimapData.toSvg(r.x, r.z);
                return (
                  <circle
                    key={r.id}
                    cx={pt.x}
                    cy={pt.y}
                    r={r.isLocal ? 4.4 : 3.1}
                    fill={r.isLocal ? '#ff7a18' : r.color}
                    stroke="#140c08"
                    strokeWidth="1.2"
                  />
                );
              })}
            </svg>
          ) : null}
        </div>
      </div>

      {/* 6b. Open World Quick Zone Warp Toggle & Popover (Portrait & Landscape Safe) */}
      {hud.isOpenWorld && onWarpZone && !settingsOpen && (
        <div className="pointer-events-auto fixed top-[calc(max(0.6rem,var(--safe-top)+0.2rem)+66px)] right-[calc(max(0.6rem,var(--safe-right)+0.4rem)+40px)] min-[480px]:top-[calc(max(0.65rem,var(--safe-top)+0.25rem)+38px)] min-[480px]:right-[calc(max(0.75rem,var(--safe-right)+0.5rem)+138px)] sm:top-[54px] sm:right-[calc(max(1rem,var(--safe-right)+0.75rem)+164px)] z-20 flex flex-col items-end">
          <button
            type="button"
            tabIndex={-1}
            data-testid="btn-openworld-warp"
            {...bindInstantAction('warpToggle', () => {
              setWeatherMenuOpen(false);
              setWarpMenuOpen((prev) => !prev);
            })}
            aria-label="Fast Travel Zones"
            aria-expanded={warpMenuOpen}
            className={`flex items-center justify-center w-8 h-8 rounded-md glass-btn-hud touch-none transition-all active:scale-95 cursor-pointer ${
              warpMenuOpen ? 'text-[#38bdf8] border-[#38bdf8]/70' : 'text-white/95 hover:text-[#38bdf8]'
            }`}
          >
            <Compass className="w-4 h-4" />
          </button>

          {warpMenuOpen && (
            <div
              data-testid="openworld-warp-menu"
              className="mt-1.5 w-[164px] sm:w-[184px] rounded-xl glass-panel border border-white/15 p-1.5 shadow-2xl space-y-1"
            >
              <div className="px-2 py-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-slate-400">
                Fast Travel (7×7 km)
              </div>
              {OPEN_WORLD_ZONES.map((z) => {
                const isCurrent = hud.activeZone === z.id;
                return (
                  <button
                    key={z.id}
                    type="button"
                    tabIndex={-1}
                    onClick={() => {
                      onWarpZone(z.id);
                      setWarpMenuOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-[11px] font-semibold transition-all cursor-pointer active:scale-[0.98] ${
                      isCurrent
                        ? 'glass-btn-orange-soft text-white'
                        : 'glass-btn-subtle text-slate-200 hover:text-white'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: z.accentColor }}
                      />
                      <span className="truncate">{z.shortLabel}</span>
                    </span>
                    <span className="font-mono-num text-[9px] text-slate-400">WARP</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 6c. Open World Live Weather Control Toggle & Popover (Portrait & Landscape Safe) */}
      {hud.isOpenWorld && onChangeOpenWorldWeather && !settingsOpen && (() => {
        const ActiveWeatherIcon = WEATHER_ICONS[activeWeather] ?? Sun;
        return (
          <div className="pointer-events-auto fixed top-[calc(max(0.6rem,var(--safe-top)+0.2rem)+104px)] right-[max(0.6rem,calc(var(--safe-right)+0.4rem))] min-[480px]:top-[max(0.65rem,calc(var(--safe-top)+0.25rem))] min-[480px]:right-[calc(max(0.75rem,var(--safe-right)+0.5rem)+176px)] sm:top-4 sm:right-[calc(max(1rem,var(--safe-right)+0.75rem)+202px)] z-20 flex flex-col items-end">
            <button
              type="button"
              tabIndex={-1}
              data-testid="btn-openworld-weather"
              {...bindInstantAction('weatherToggle', () => {
                setWarpMenuOpen(false);
                setWeatherMenuOpen((prev) => !prev);
              })}
              aria-label="Open World Weather"
              aria-expanded={weatherMenuOpen}
              className={`flex items-center justify-center w-8 h-8 rounded-md glass-btn-hud touch-none transition-all active:scale-95 cursor-pointer ${
                weatherMenuOpen ? 'text-[#fbbf24] border-[#fbbf24]/70' : 'text-white/95 hover:text-[#fbbf24]'
              }`}
            >
              <ActiveWeatherIcon className="w-4 h-4" />
            </button>

            {weatherMenuOpen && (
              <div
                data-testid="openworld-weather-menu"
                className="mt-1.5 w-[184px] sm:w-[208px] rounded-xl glass-panel border border-white/15 p-1.5 shadow-2xl"
              >
                <div className="px-1.5 pb-1 text-[9.5px] font-semibold uppercase tracking-wider text-slate-400">
                  Weather Control
                </div>
                <div className="grid grid-cols-2 gap-1">
                  {WEATHER_PRESETS.map((preset) => {
                    const Icon = WEATHER_ICONS[preset.id];
                    const selected = activeWeather === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        tabIndex={-1}
                        data-testid={`btn-weather-${preset.id}`}
                        onClick={() => {
                          onChangeOpenWorldWeather(preset.id);
                          setWeatherMenuOpen(false);
                        }}
                        className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-[10.5px] font-semibold transition-all cursor-pointer active:scale-[0.98] ${
                          selected
                            ? 'glass-btn-orange-soft text-white'
                            : 'glass-btn-subtle text-slate-200 hover:text-white'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{preset.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Center Non-Blocking Countdown / Ram Banner */}
      {!settingsOpen && (
        <div className="fixed inset-x-0 top-[142px] min-[520px]:top-28 sm:top-32 [@media(max-height:540px)]:top-[92px] flex flex-col items-center justify-center pointer-events-none z-10">
          {hud.status === 'countdown' && (
            <div className="px-6 sm:px-7 py-2.5 sm:py-3 [@media(max-height:540px)]:py-1.5 rounded-xl glass-panel border border-[#ff6b1a]/60 shadow-[0_0_24px_rgba(255,90,0,0.25)] text-center">
              <div className="font-display text-4xl sm:text-6xl [@media(max-height:540px)]:text-4xl font-extrabold text-white tabular-nums">
                {hud.countdownSec > 0 ? hud.countdownSec : 'GO!'}
              </div>
            </div>
          )}
          {hud.recentRamBanner && hud.status === 'racing' && (
            <div className="px-4 py-1 rounded-md glass-panel border border-[#ff6b1a] text-[#ffe0b2] font-display font-bold text-xs sm:text-sm tracking-wider shadow-[0_0_12px_rgba(255,90,0,0.3)]">
              {hud.recentRamBanner}
            </div>
          )}
        </div>
      )}

      {/* 7. Bottom-Left Throttle Button ^^^ (Independent) */}
      <div
        data-testid="hud-widget-throttleBtn"
        onPointerDown={(e) => startDragWidget('throttleBtn', e)}
        style={widgetStyle('throttleBtn', 'bottom left')}
        className={`fixed bottom-[calc(max(0.75rem,var(--safe-bottom)+0.35rem)+54px)] left-[max(0.75rem,calc(var(--safe-left)+0.45rem))] sm:bottom-[86px] sm:left-[max(1.5rem,calc(var(--safe-left)+0.75rem))] ${widgetLayerZ} ${
          settingsOpen ? editFrameClass('throttleBtn', 'rounded-xl') : 'pointer-events-auto'
        }`}
      >
        <button
          type="button"
          tabIndex={-1}
          data-testid="btn-throttle"
          aria-label="Accelerate"
          {...bindHoldControl('throttle')}
          className={`w-[60px] h-[44px] min-[420px]:w-[68px] min-[420px]:h-[46px] sm:w-[74px] sm:h-[46px] rounded-xl glass-btn-hud flex items-center justify-center touch-none transition-all ${
            pressedControls.throttle
              ? 'scale-95 border-[#ff8a2b] bg-[#ff6b1a]/25 shadow-[0_0_16px_rgba(255,107,26,0.55)]'
              : 'active:scale-95'
          } ${settingsOpen ? 'pointer-events-none' : 'cursor-pointer'}`}
        >
          <TripleChevron direction="up" />
        </button>
      </div>

      {/* 8. Bottom-Left Brake/Reverse Button vvv (Independent) */}
      <div
        data-testid="hud-widget-brakeBtn"
        onPointerDown={(e) => startDragWidget('brakeBtn', e)}
        style={widgetStyle('brakeBtn', 'bottom left')}
        className={`fixed bottom-[max(0.75rem,calc(var(--safe-bottom)+0.35rem))] left-[max(0.75rem,calc(var(--safe-left)+0.45rem))] sm:bottom-6 sm:left-[max(1.5rem,calc(var(--safe-left)+0.75rem))] ${widgetLayerZ} ${
          settingsOpen ? editFrameClass('brakeBtn', 'rounded-xl') : 'pointer-events-auto'
        }`}
      >
        <button
          type="button"
          tabIndex={-1}
          data-testid="btn-brake"
          aria-label="Brake or Reverse"
          {...bindHoldControl('brake')}
          className={`w-[60px] h-[44px] min-[420px]:w-[68px] min-[420px]:h-[46px] sm:w-[74px] sm:h-[46px] rounded-xl glass-btn-hud flex items-center justify-center touch-none transition-all ${
            pressedControls.brake
              ? 'scale-95 border-[#ef4444] bg-[#ef4444]/25 shadow-[0_0_16px_rgba(239,68,68,0.5)]'
              : 'active:scale-95'
          } ${settingsOpen ? 'pointer-events-none' : 'cursor-pointer'}`}
        >
          <TripleChevron direction="down" />
        </button>
      </div>

      {/* 8b. Bottom-Left Timed Auto-Charging Nitro Button (Shift / N) */}
      <div
        data-testid="hud-widget-nitroBtn"
        onPointerDown={(e) => startDragWidget('nitroBtn', e)}
        style={widgetStyle('nitroBtn', 'bottom left')}
        className={`fixed bottom-[calc(max(0.75rem,var(--safe-bottom)+0.35rem)+54px)] left-[calc(max(0.75rem,var(--safe-left)+0.45rem)+68px)] min-[420px]:left-[calc(max(0.75rem,var(--safe-left)+0.45rem)+78px)] sm:bottom-[86px] sm:left-[calc(max(1.5rem,var(--safe-left)+0.75rem)+86px)] ${widgetLayerZ} ${
          settingsOpen ? editFrameClass('nitroBtn', 'rounded-xl') : 'pointer-events-auto'
        }`}
      >
        {(() => {
          const nitroReady = !hud.nitroActive && hud.nitroCooldown <= 0.05 && hud.nitro >= 0.99;
          const nitroPct = Math.round(Math.max(0, Math.min(1, hud.nitro)) * 100);
          const nitroLabel = hud.nitroActive
            ? `${Math.max(0.1, hud.nitroTimer).toFixed(1)}S`
            : nitroReady
              ? 'N2O'
              : `${Math.max(1, Math.ceil(hud.nitroCooldown))}S`;
          return (
            <button
              type="button"
              tabIndex={-1}
              data-testid="btn-nitro"
              aria-label={
                hud.nitroActive
                  ? 'Nitro Boost Active'
                  : nitroReady
                    ? 'Activate Nitro Boost (Shift)'
                    : `Nitro Recharging (${Math.ceil(hud.nitroCooldown)}s)`
              }
              {...bindInstantAction('nitroTrigger', onTriggerNitro)}
              className={`relative overflow-hidden w-[54px] h-[44px] min-[420px]:w-[60px] min-[420px]:h-[46px] sm:w-[68px] sm:h-[46px] rounded-xl glass-btn-hud flex flex-col items-center justify-center gap-0.5 touch-none transition-all ${
                hud.nitroActive
                  ? 'scale-95 border-[#38bdf8] bg-[#0ea5e9]/35 shadow-[0_0_18px_rgba(56,189,248,0.75)] text-[#e0f2fe]'
                  : nitroReady
                    ? 'border-[#38bdf8]/80 bg-[#0ea5e9]/15 shadow-[0_0_12px_rgba(56,189,248,0.4)] text-[#bae6fd] active:scale-95'
                    : 'opacity-70 text-slate-300'
              } ${settingsOpen ? 'pointer-events-none' : 'cursor-pointer'}`}
            >
              <Flame
                className={`w-3.5 h-3.5 ${
                  hud.nitroActive
                    ? 'text-[#38bdf8]'
                    : nitroReady
                      ? 'text-[#7dd3fc]'
                      : 'text-slate-400'
                }`}
              />
              <span className="font-display text-[8.5px] font-extrabold tracking-wider leading-none tabular-nums">
                {nitroLabel}
              </span>
              <span
                className={`absolute bottom-0 left-0 h-1 transition-all duration-75 ${
                  hud.nitroActive
                    ? 'bg-[#7dd3fc]'
                    : nitroReady
                      ? 'bg-[#38bdf8]'
                      : 'bg-[#0284c7]/80'
                }`}
                style={{ width: `${nitroPct}%` }}
              />
            </button>
          );
        })()}
      </div>

      {/* 8c. Bottom-Left Drift Mode ON / OFF Toggle Button (Space) */}
      <div
        data-testid="hud-widget-handbrakeBtn"
        onPointerDown={(e) => startDragWidget('handbrakeBtn', e)}
        style={widgetStyle('handbrakeBtn', 'bottom left')}
        className={`fixed bottom-[max(0.75rem,calc(var(--safe-bottom)+0.35rem))] left-[calc(max(0.75rem,var(--safe-left)+0.45rem)+68px)] min-[420px]:left-[calc(max(0.75rem,var(--safe-left)+0.45rem)+78px)] sm:bottom-6 sm:left-[calc(max(1.5rem,var(--safe-left)+0.75rem)+86px)] ${widgetLayerZ} ${
          settingsOpen ? editFrameClass('handbrakeBtn', 'rounded-xl') : 'pointer-events-auto'
        }`}
      >
        <button
          type="button"
          tabIndex={-1}
          data-testid="btn-drift-toggle"
          aria-pressed={hud.driftMode}
          aria-label={`Drift Mode ${hud.driftMode ? 'ON' : 'OFF'} (Space)`}
          {...bindInstantAction('driftToggle', onToggleDrift)}
          className={`w-[54px] h-[44px] min-[420px]:w-[60px] min-[420px]:h-[46px] sm:w-[68px] sm:h-[46px] rounded-xl glass-btn-hud active:scale-95 flex flex-col items-center justify-center gap-0.5 touch-none transition-all ${
            hud.driftMode
              ? 'border-[#ff8a2b] bg-[#ff6b1a]/30 shadow-[0_0_16px_rgba(255,107,26,0.58)] text-[#ffe0b2]'
              : 'text-slate-300 hover:text-white'
          } ${settingsOpen ? 'pointer-events-none' : 'cursor-pointer'}`}
        >
          <div className="flex items-center gap-1">
            <Disc2 className={`w-3.5 h-3.5 ${hud.driftMode ? 'text-[#ff922e] animate-spin' : 'text-slate-400'}`} />
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                hud.driftMode ? 'bg-[#ff8a2b] shadow-[0_0_6px_#ff8a2b]' : 'bg-slate-500'
              }`}
            />
          </div>
          <span className="font-display text-[8px] font-extrabold tracking-wider leading-none uppercase">
            {hud.driftMode ? 'DRIFT ON' : 'DRIFT OFF'}
          </span>
        </button>
      </div>

      {/* 9. Bottom-Right Lateral Ram Left Button (Independent) */}
      <div
        data-testid="hud-widget-ramLeftBtn"
        onPointerDown={(e) => startDragWidget('ramLeftBtn', e)}
        style={widgetStyle('ramLeftBtn', 'bottom right')}
        className={`fixed bottom-[calc(max(0.75rem,var(--safe-bottom)+0.35rem)+54px)] right-[calc(max(0.75rem,var(--safe-right)+0.45rem)+86px)] min-[420px]:right-[calc(max(0.75rem,var(--safe-right)+0.45rem)+98px)] sm:bottom-[86px] sm:right-[calc(max(1.5rem,var(--safe-right)+0.75rem)+108px)] ${widgetLayerZ} ${
          settingsOpen ? editFrameClass('ramLeftBtn', 'rounded-full') : 'pointer-events-auto'
        }`}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label="Lateral Ram Left (Q)"
          data-testid="btn-ram-left"
          {...bindInstantAction('ramLeft', () => onMobileDash(-1))}
          className={`w-9 h-9 sm:w-10 sm:h-10 rounded-full flex items-center justify-center glass-btn-primary text-[#141414] touch-none transition-all active:scale-95 ${
            dashReady ? 'opacity-100' : 'opacity-50'
          } ${settingsOpen ? 'pointer-events-none' : 'cursor-pointer'}`}
        >
          <ArrowLeft className="w-4 h-4 stroke-[2.75]" />
        </button>
      </div>

      {/* 10. Bottom-Right Lateral Ram Right Button (Independent) */}
      <div
        data-testid="hud-widget-ramRightBtn"
        onPointerDown={(e) => startDragWidget('ramRightBtn', e)}
        style={widgetStyle('ramRightBtn', 'bottom right')}
        className={`fixed bottom-[calc(max(0.75rem,var(--safe-bottom)+0.35rem)+54px)] right-[calc(max(0.75rem,var(--safe-right)+0.45rem)+12px)] min-[420px]:right-[calc(max(0.75rem,var(--safe-right)+0.45rem)+16px)] sm:bottom-[86px] sm:right-[calc(max(1.5rem,var(--safe-right)+0.75rem)+18px)] ${widgetLayerZ} ${
          settingsOpen ? editFrameClass('ramRightBtn', 'rounded-full') : 'pointer-events-auto'
        }`}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label="Lateral Ram Right (E)"
          data-testid="btn-ram-right"
          {...bindInstantAction('ramRight', () => onMobileDash(1))}
          className={`w-9 h-9 sm:w-10 sm:h-10 rounded-full flex items-center justify-center glass-btn-primary text-[#141414] touch-none transition-all active:scale-95 ${
            dashReady ? 'opacity-100' : 'opacity-50'
          } ${settingsOpen ? 'pointer-events-none' : 'cursor-pointer'}`}
        >
          <ArrowRight className="w-4 h-4 stroke-[2.75]" />
        </button>
      </div>

      {/* 11. Bottom-Right Steer Left Capsule (Independent) */}
      <div
        data-testid="hud-widget-steerLeftBtn"
        onPointerDown={(e) => startDragWidget('steerLeftBtn', e)}
        style={widgetStyle('steerLeftBtn', 'bottom right')}
        className={`fixed bottom-[max(0.75rem,calc(var(--safe-bottom)+0.35rem))] right-[calc(max(0.75rem,var(--safe-right)+0.45rem)+70px)] min-[420px]:right-[calc(max(0.75rem,var(--safe-right)+0.45rem)+80px)] sm:bottom-6 sm:right-[calc(max(1.5rem,var(--safe-right)+0.75rem)+88px)] ${widgetLayerZ} ${
          settingsOpen ? editFrameClass('steerLeftBtn', 'rounded-xl') : 'pointer-events-auto'
        }`}
      >
        <button
          type="button"
          tabIndex={-1}
          data-testid="btn-steer-left"
          aria-label="Steer Left"
          {...bindHoldControl('steerLeft')}
          className={`w-[60px] h-[44px] min-[420px]:w-[68px] min-[420px]:h-[46px] sm:w-[74px] sm:h-[46px] rounded-xl glass-btn-hud flex items-center justify-center touch-none transition-all ${
            pressedControls.steerLeft
              ? 'scale-95 border-[#ff8a2b] bg-[#ff6b1a]/25 shadow-[0_0_16px_rgba(255,107,26,0.55)]'
              : 'active:scale-95'
          } ${settingsOpen ? 'pointer-events-none' : 'cursor-pointer'}`}
        >
          <TripleChevron direction="left" />
        </button>
      </div>

      {/* 12. Bottom-Right Steer Right Capsule (Independent) */}
      <div
        data-testid="hud-widget-steerRightBtn"
        onPointerDown={(e) => startDragWidget('steerRightBtn', e)}
        style={widgetStyle('steerRightBtn', 'bottom right')}
        className={`fixed bottom-[max(0.75rem,calc(var(--safe-bottom)+0.35rem))] right-[max(0.75rem,calc(var(--safe-right)+0.45rem))] sm:bottom-6 sm:right-[max(1.5rem,calc(var(--safe-right)+0.75rem))] ${widgetLayerZ} ${
          settingsOpen ? editFrameClass('steerRightBtn', 'rounded-xl') : 'pointer-events-auto'
        }`}
      >
        <button
          type="button"
          tabIndex={-1}
          data-testid="btn-steer-right"
          aria-label="Steer Right"
          {...bindHoldControl('steerRight')}
          className={`w-[60px] h-[44px] min-[420px]:w-[68px] min-[420px]:h-[46px] sm:w-[74px] sm:h-[46px] rounded-xl glass-btn-hud flex items-center justify-center touch-none transition-all ${
            pressedControls.steerRight
              ? 'scale-95 border-[#ff8a2b] bg-[#ff6b1a]/25 shadow-[0_0_16px_rgba(255,107,26,0.55)]'
              : 'active:scale-95'
          } ${settingsOpen ? 'pointer-events-none' : 'cursor-pointer'}`}
        >
          <TripleChevron direction="right" />
        </button>
      </div>

      {/* Full-Screen In-Match Settings (HUD Layout / Music / Graphics) — Zero Scrollbars */}
      {settingsOpen && settingsTab === 'hud' && (
        <div
          data-testid="hud-settings-modal"
          className="fixed inset-0 z-20 bg-[#0c0a0d]/60 flex items-center justify-center pointer-events-none p-2.5 overflow-hidden"
        >
          <div className="pointer-events-auto z-40 w-full max-w-[356px] rounded-2xl glass-panel border border-white/15 px-3.5 py-3 space-y-2.5 overflow-hidden">
            {/* Section Tabs + Close */}
            <div className="flex items-center justify-between gap-1.5 pb-2 border-b border-white/10">
              <div
                className="flex items-center gap-1"
                role="tablist"
                aria-label="In-match settings sections"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected
                  data-testid="tab-hud-layout"
                  onClick={() => setSettingsTab('hud')}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer glass-btn-orange-soft text-[#ffe8d6]"
                >
                  HUD Layout
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={false}
                  data-testid="tab-music-settings"
                  onClick={() => setSettingsTab('music')}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer glass-btn-subtle border-transparent text-slate-300 hover:text-white"
                >
                  Music
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={false}
                  data-testid="tab-graphics-settings"
                  onClick={() => setSettingsTab('graphics')}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer glass-btn-subtle border-transparent text-slate-300 hover:text-white"
                >
                  Graphics
                </button>
              </div>
              <button
                type="button"
                aria-label="Close Settings"
                onClick={() => onToggleSettings(false)}
                className="w-7 h-7 flex items-center justify-center rounded-lg glass-btn-subtle text-slate-300 hover:text-white transition-all cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center justify-between gap-2">
              <p
                className="text-[11px] text-slate-300 truncate"
                data-testid="hud-selected-label"
              >
                Tap or drag any control · <span className="text-[#ffb238]">{activeLabel}</span>
              </p>
              <button
                type="button"
                data-testid="btn-hud-select-all"
                onClick={() =>
                  setSelectedElement((prev) => (prev === 'all' ? 'stats' : 'all'))
                }
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium transition-all cursor-pointer shrink-0 ${
                  selectedElement === 'all'
                    ? 'glass-btn-orange-soft text-[#ffe0b2]'
                    : 'glass-btn-subtle border-transparent text-slate-300 hover:text-white'
                }`}
              >
                All
              </button>
            </div>

            {/* Size & Opacity Sliders */}
            <div className="space-y-2">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-300 font-normal">Size</span>
                  <span
                    className="font-mono-num text-[#ffb238] text-[11px]"
                    data-testid="hud-scale-value"
                  >
                    {Math.round(activeCfg.scale * 100)}%
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="hud-scale-dec"
                    aria-label="Decrease HUD Size"
                    onClick={() =>
                      onChangeHudSettings(stepHudScale(hudSettings, selectedElement, -0.1))
                    }
                    className="w-6 h-6 flex items-center justify-center rounded-full glass-btn-subtle text-slate-300 hover:text-white cursor-pointer"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <input
                    type="range"
                    data-testid="hud-scale-slider"
                    min={HUD_LIMITS.scaleMin}
                    max={HUD_LIMITS.scaleMax}
                    step={0.05}
                    value={activeCfg.scale}
                    onChange={(e) =>
                      onChangeHudSettings(
                        updateHudElement(hudSettings, selectedElement, {
                          scale: Number(e.target.value),
                        }),
                      )
                    }
                    aria-label="HUD Size"
                    className="flex-1 hud-minimal-slider"
                  />
                  <button
                    type="button"
                    data-testid="hud-scale-inc"
                    aria-label="Increase HUD Size"
                    onClick={() =>
                      onChangeHudSettings(stepHudScale(hudSettings, selectedElement, 0.1))
                    }
                    className="w-6 h-6 flex items-center justify-center rounded-full glass-btn-subtle text-slate-300 hover:text-white cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-300 font-normal">Opacity</span>
                  <span
                    className="font-mono-num text-[#ffb238] text-[11px]"
                    data-testid="hud-opacity-value"
                  >
                    {Math.round(activeCfg.opacity * 100)}%
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="hud-opacity-dec"
                    aria-label="Decrease HUD Opacity"
                    onClick={() =>
                      onChangeHudSettings(stepHudOpacity(hudSettings, selectedElement, -0.1))
                    }
                    className="w-6 h-6 flex items-center justify-center rounded-full glass-btn-subtle text-slate-300 hover:text-white cursor-pointer"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <input
                    type="range"
                    data-testid="hud-opacity-slider"
                    min={HUD_LIMITS.opacityMin}
                    max={HUD_LIMITS.opacityMax}
                    step={0.05}
                    value={activeCfg.opacity}
                    onChange={(e) =>
                      onChangeHudSettings(
                        updateHudElement(hudSettings, selectedElement, {
                          opacity: Number(e.target.value),
                        }),
                      )
                    }
                    aria-label="HUD Opacity"
                    className="flex-1 hud-minimal-slider"
                  />
                  <button
                    type="button"
                    data-testid="hud-opacity-inc"
                    aria-label="Increase HUD Opacity"
                    onClick={() =>
                      onChangeHudSettings(stepHudOpacity(hudSettings, selectedElement, 0.1))
                    }
                    className="w-6 h-6 flex items-center justify-center rounded-full glass-btn-subtle text-slate-300 hover:text-white cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between pt-1.5 border-t border-white/10">
              <button
                type="button"
                data-testid="btn-hud-reset"
                onClick={() => onChangeHudSettings(createDefaultHudSettings())}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg glass-btn-subtle text-[11px] font-medium text-slate-300 hover:text-white transition-all cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
              <button
                type="button"
                data-testid="btn-hud-done"
                onClick={() => onToggleSettings(false)}
                className="px-4 py-1 rounded-lg glass-btn-primary text-[#141414] font-display text-xs font-bold transition-all cursor-pointer active:scale-95"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {settingsOpen && settingsTab !== 'hud' && (
        <div
          data-testid="hud-settings-modal"
          className="pointer-events-auto fixed inset-0 z-40 glass-fullscreen overflow-hidden flex flex-col px-[max(0.75rem,calc(var(--safe-left)+0.5rem))] pr-[max(0.75rem,calc(var(--safe-right)+0.5rem))] pt-[max(0.75rem,calc(var(--safe-top)+0.4rem))] pb-[max(0.75rem,calc(var(--safe-bottom)+0.4rem))] sm:p-6 short-landscape:py-2"
        >
          <div className="w-full max-w-3xl mx-auto h-full min-h-0 flex flex-col justify-between gap-2.5 sm:gap-4 short-landscape:gap-2 overflow-hidden">
            {/* Full-Screen Header + 3 Section Tabs */}
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/12 shrink-0">
              <div className="flex items-center gap-2 sm:gap-3 min-w-0">
                <div className="hidden min-[440px]:flex items-center gap-1.5 shrink-0">
                  <Sliders className="w-4 h-4 text-[#ff922e]" />
                  <h2 className="font-display text-base sm:text-xl font-bold text-white tracking-wide">
                    Settings
                  </h2>
                </div>

                <div
                  className="flex items-center gap-1 sm:gap-1.5"
                  role="tablist"
                  aria-label="In-match settings sections"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={false}
                    data-testid="tab-hud-layout"
                    onClick={() => setSettingsTab('hud')}
                    className="px-2.5 sm:px-3 py-1 rounded-lg text-[11px] sm:text-xs font-semibold transition-all cursor-pointer glass-btn-subtle text-slate-300 hover:text-white whitespace-nowrap"
                  >
                    HUD Layout
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={settingsTab === 'music'}
                    data-testid="tab-music-settings"
                    onClick={() => setSettingsTab('music')}
                    className={`px-2.5 sm:px-3 py-1 rounded-lg text-[11px] sm:text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                      settingsTab === 'music'
                        ? 'glass-btn-orange-soft text-[#ffe8d6]'
                        : 'glass-btn-subtle text-slate-300 hover:text-white'
                    }`}
                  >
                    Music
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={settingsTab === 'graphics'}
                    data-testid="tab-graphics-settings"
                    onClick={() => setSettingsTab('graphics')}
                    className={`px-2.5 sm:px-3 py-1 rounded-lg text-[11px] sm:text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                      settingsTab === 'graphics'
                        ? 'glass-btn-orange-soft text-[#ffe8d6]'
                        : 'glass-btn-subtle text-slate-300 hover:text-white'
                    }`}
                  >
                    Graphics
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  data-testid="btn-hud-done-compact"
                  onClick={() => onToggleSettings(false)}
                  className="hidden short-landscape:inline-flex px-3.5 py-1 rounded-lg glass-btn-primary text-[#141414] font-display font-bold text-xs tracking-wide transition-all cursor-pointer active:scale-95"
                >
                  Done
                </button>
                <button
                  type="button"
                  aria-label="Close Settings"
                  onClick={() => onToggleSettings(false)}
                  className="w-8 h-8 flex items-center justify-center rounded-lg glass-btn-subtle text-slate-200 hover:text-white transition-all cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Active Full-Screen Section Content (Zero Scrollbars) */}
            <div className="flex-1 min-h-0 overflow-hidden">
              {settingsTab === 'graphics' ? (
                <GraphicsSettingsSection
                  graphicsQuality={graphicsQuality}
                  onChangeGraphicsQuality={onChangeGraphicsQuality}
                  perfTelemetry={perfTelemetry}
                />
              ) : (
                <MusicSettingsSection
                  audioMix={audioMix}
                  muted={muted}
                  onChangeChannelVolume={onChangeChannelVolume}
                  onToggleMute={onToggleMute}
                />
              )}
            </div>

            {/* Footer Done (Portrait & Desktop) */}
            <div className="flex short-landscape:hidden justify-end pt-2 border-t border-white/10 shrink-0">
              <button
                type="button"
                data-testid="btn-hud-done"
                onClick={() => onToggleSettings(false)}
                className="px-6 py-2 rounded-lg glass-btn-primary text-[#141414] font-display font-bold text-xs sm:text-sm tracking-wide transition-all cursor-pointer active:scale-95"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
