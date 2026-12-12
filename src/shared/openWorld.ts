import { CAR_RADIUS, DASH_COOLDOWN, DASH_DURATION, BOOST_DURATION, getEffectiveStats } from './physics';
import { clampNum } from './propColliders';
import { classifyOpenWorldSurface } from './surfacePhysics';
import { STARTER_TRACKS } from './trackMath';
import type {
  OpenWorldZoneId,
  RaceInput,
  RacerState,
  TrackDefinition,
  TrackPoint,
  TrackTheme,
  WeatherPreset,
} from './types';
import {
  applyRecoveryPose,
  integrateVehicleDynamics,
  NITRO_MAX,
} from './vehicleDynamics';

export const OPEN_WORLD_TRACK_ID = 'open-world-7k';
export const OPEN_WORLD_SIZE = 7000;
export const OPEN_WORLD_HALF = 3500;
export const OPEN_WORLD_PLAYABLE_HALF = 3420;
export const OPEN_WORLD_WATER_Y = -2.2;

export interface OpenWorldZoneSpec {
  id: TrackTheme;
  label: string;
  shortLabel: string;
  accentColor: string;
  centerX: number;
  centerZ: number;
  scale: number;
  roadWidth: number;
  baseY: number;
  radius: number;
  trackDef: TrackDefinition;
}

export interface OpenWorldRoadSample {
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
  nx: number;
  nz: number;
  halfWidth: number;
  zoneId: OpenWorldZoneId;
  isBoostPad: boolean;
  isBridge: boolean;
}

export interface OpenWorldRoadSegment {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  tx: number;
  tz: number;
  nx: number;
  nz: number;
  len: number;
  halfWidth: number;
  zoneId: OpenWorldZoneId;
  isBoostPad: boolean;
  isBridge: boolean;
}

export interface OpenWorldHighwaySpec {
  id: string;
  name: string;
  from: TrackTheme;
  to: TrackTheme;
  roadWidth: number;
  controlPoints: Array<{ x: number; y: number; z: number }>;
  bridgeIndices: number[];
  boostPositions: number[];
  kind?: 'highway' | 'avenue' | 'forest_lane' | 'canyon_trail' | 'boardwalk';
}

export interface OpenWorldBridgeSpec {
  id: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  length: number;
  width: number;
}

export interface OpenWorldRampSpec {
  id: string;
  kind: 'jump' | 'landing';
  x: number;
  y: number;
  z: number;
  yaw: number;
  fx: number;
  fz: number;
  rx: number;
  rz: number;
  length: number;
  halfWidth: number;
  peakHeight: number;
  launchSpeedY: number;
  zoneId: OpenWorldZoneId;
}

export interface OpenWorldWaterBasin {
  id: string;
  cx: number;
  cz: number;
  rx: number;
  rz: number;
  waterY: number;
  bedDepth: number;
  theme: TrackTheme;
}

export interface OpenWorldWaterChannel {
  id: string;
  halfWidth: number;
  points: Array<{ x: number; z: number }>;
}

export const OPEN_WORLD_TRACK_DEF: TrackDefinition = {
  id: OPEN_WORLD_TRACK_ID,
  mapCode: 'OW-7KM',
  version: 2,
  status: 'published',
  name: 'Apex Open World (7×7 km)',
  author: 'Apex Works',
  theme: 'alpine',
  roadWidth: 20,
  controlPoints: STARTER_TRACKS[0].controlPoints,
  boostPads: [],
  isBuiltIn: true,
  createdAt: 1700000010000,
};

/**
 * Combined layout mirroring both geographic reference maps:
 * - (1) ALPINE (North): Snow-capped mountain rim, dense redwood/spruce forest & winding lanes
 * - (2) CANYON (West): Terracotta mesas, flowing desert sandstorm & river gorge
 * - (3) MARINA (Southeast Bay): U-shaped harbor bay framed by structured skyscrapers & waterfront grid
 * - (4) COAST (South Shoreline): Golden beach boardwalk curving right along the open sea
 * - (5) SAKURA (Northeast Coast): Temple courtyards, blossom groves, winding canals & scenic avenues
 */
const ZONE_LAYOUT: Record<
  TrackTheme,
  {
    label: string;
    shortLabel: string;
    accentColor: string;
    centerX: number;
    centerZ: number;
    scale: number;
    roadWidth: number;
    baseY: number;
  }
> = {
  alpine: {
    label: 'Alpine Forest & Peaks',
    shortLabel: 'Alpine',
    accentColor: '#34d399',
    centerX: -120,
    centerZ: -1580,
    scale: 1.45,
    roadWidth: 18,
    baseY: 1.4,
  },
  sunset: {
    label: 'Red Rock Canyon & Desert',
    shortLabel: 'Canyon',
    accentColor: '#fb923c',
    centerX: -1880,
    centerZ: 420,
    scale: 1.5,
    roadWidth: 18,
    baseY: 1.6,
  },
  midnight: {
    label: 'Marina Harbor Metropolis',
    shortLabel: 'Marina',
    accentColor: '#38bdf8',
    centerX: 1120,
    centerZ: 1020,
    scale: 1.35,
    roadWidth: 20,
    baseY: 0.2,
  },
  coastal: {
    label: 'Pacific Coastline & Beach',
    shortLabel: 'Coast',
    accentColor: '#22d3ee',
    centerX: 520,
    centerZ: 2020,
    scale: 1.32,
    roadWidth: 19,
    baseY: 0.3,
  },
  sakura: {
    label: 'Sakura Temple City',
    shortLabel: 'Sakura',
    accentColor: '#f472b6',
    centerX: 1460,
    centerZ: -1120,
    scale: 1.45,
    roadWidth: 18,
    baseY: 0.9,
  },
};

export const OPEN_WORLD_ZONES: OpenWorldZoneSpec[] = STARTER_TRACKS.map((def) => {
  const cfg = ZONE_LAYOUT[def.theme];
  return {
    id: def.theme,
    label: cfg.label,
    shortLabel: cfg.shortLabel,
    accentColor: cfg.accentColor,
    centerX: cfg.centerX,
    centerZ: cfg.centerZ,
    scale: cfg.scale,
    roadWidth: cfg.roadWidth,
    baseY: cfg.baseY,
    radius: 420,
    trackDef: def,
  };
});

export const OPEN_WORLD_ZONE_MAP: Record<TrackTheme, OpenWorldZoneSpec> = Object.fromEntries(
  OPEN_WORLD_ZONES.map((z) => [z.id, z]),
) as Record<TrackTheme, OpenWorldZoneSpec>;

export const OPEN_WORLD_WATER_CHANNELS: OpenWorldWaterChannel[] = [
  {
    id: 'alpine-canyon-river',
    halfWidth: 68,
    points: [
      { x: -1620, z: -3180 },
      { x: -1340, z: -2220 },
      { x: -1080, z: -1380 },
      { x: -780, z: -560 },
      { x: -380, z: 160 },
      { x: 180, z: 580 },
      { x: 880, z: 880 },
      { x: 1520, z: 960 },
    ],
  },
  {
    id: 'sakura-temple-canal',
    halfWidth: 46,
    points: [
      { x: 640, z: -880 },
      { x: 980, z: -1180 },
      { x: 1440, z: -960 },
      { x: 1880, z: -1200 },
      { x: 2520, z: -920 },
    ],
  },
];

export const OPEN_WORLD_WATER_BASINS: OpenWorldWaterBasin[] = [
  {
    id: 'marina-harbor-bay',
    cx: 1980,
    cz: 960,
    rx: 520,
    rz: 280,
    waterY: OPEN_WORLD_WATER_Y,
    bedDepth: 5.2,
    theme: 'midnight',
  },
  {
    id: 'pacific-south-ocean',
    cx: 480,
    cz: 2980,
    rx: 2950,
    rz: 620,
    waterY: OPEN_WORLD_WATER_Y,
    bedDepth: 6.2,
    theme: 'coastal',
  },
  {
    id: 'pacific-east-ocean',
    cx: 3040,
    cz: 160,
    rx: 640,
    rz: 3250,
    waterY: OPEN_WORLD_WATER_Y,
    bedDepth: 6.2,
    theme: 'coastal',
  },
  {
    id: 'riverside-central-lake',
    cx: 220,
    cz: -460,
    rx: 195,
    rz: 145,
    waterY: OPEN_WORLD_WATER_Y,
    bedDepth: 3.8,
    theme: 'alpine',
  },
];

function distToPolyline(
  x: number,
  z: number,
  points: Array<{ x: number; z: number }>,
): number {
  let minD = Infinity;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const lenSq = dx * dx + dz * dz;
    if (lenSq < 1e-4) continue;
    const t = clampNum(((x - a.x) * dx + (z - a.z) * dz) / lenSq, 0, 1);
    const px = a.x + dx * t;
    const pz = a.z + dz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d < minD) minD = d;
  }
  return minD;
}

export function getEastCoastShoreX(z: number): number {
  return 2460 - Math.sin(z * 0.0022) * 130 - Math.cos(z * 0.0044) * 65;
}

export function getSouthCoastShoreZ(x: number): number {
  return 2370 - Math.sin(x * 0.0021) * 115 + Math.cos(x * 0.0048) * 55;
}

export function isPointInOceanOrWater(x: number, z: number): boolean {
  if (x > getEastCoastShoreX(z) || z > getSouthCoastShoreZ(x)) return true;
  for (const ch of OPEN_WORLD_WATER_CHANNELS) {
    if (distToPolyline(x, z, ch.points) < ch.halfWidth) return true;
  }
  for (const b of OPEN_WORLD_WATER_BASINS) {
    if (Math.hypot((x - b.cx) / b.rx, (z - b.cz) / b.rz) < 0.96) return true;
  }
  return false;
}

/** Smooth [0..1] weight indicating how deep inside the Canyon/Desert sandstorm sector a coordinate sits. */
export function getDesertSandstormWeight(x: number, z: number): number {
  const eastFade = clampNum((-650 - x) / 480, 0, 1);
  const northFade = clampNum((z - -1320) / 480, 0, 1);
  return eastFade * northFade;
}

/**
 * Computes raw natural terrain elevation before road embankment blending:
 * continuous ocean coastline (South/East), Marina Harbor Bay, Canyon River Gorge,
 * Sakura Canal, Terracotta Mesas, and Northern Alpine Peaks.
 * Dry inland terrain stays strictly above -0.52m so inland valleys never flood accidentally.
 */
export function getRawOpenWorldTerrainHeight(x: number, z: number): number {
  let h =
    1.65 +
    Math.sin(x * 0.004) * Math.cos(z * 0.0036) * 1.45 +
    Math.sin((x - z) * 0.008) * 0.72;

  // Northern Alpine foothills & snowy ridges
  if (z < -1200) {
    const alpT = clampNum((-1200 - z) / 1600, 0, 1);
    const hillNoise = Math.sin(x * 0.0055) * Math.cos(z * 0.006) * 5.0;
    h += alpT * (4.2 + Math.abs(hillNoise));
  }

  // Western Canyon/Desert stepped terracotta mesas & dunes
  const desertW = getDesertSandstormWeight(x, z);
  if (desertW > 0.01) {
    const dune = Math.sin(x * 0.007 + z * 0.004) * 2.1;
    h += desertW * (2.3 + dune);
  }

  // Southern Beach gentle coastal slope down to sea level
  const southShoreZ = getSouthCoastShoreZ(x);
  if (z > southShoreZ - 240) {
    const beachT = clampNum((z - (southShoreZ - 240)) / 340, 0, 1);
    const smooth = beachT * beachT * (3 - 2 * beachT);
    h = h * (1 - smooth) + -5.8 * smooth;
  }

  // Eastern Coastline gentle coastal slope down to sea level
  const eastShoreX = getEastCoastShoreX(z);
  if (x > eastShoreX - 220) {
    const beachT = clampNum((x - (eastShoreX - 220)) / 320, 0, 1);
    const smooth = beachT * beachT * (3 - 2 * beachT);
    h = Math.min(h, h * (1 - smooth) + -5.8 * smooth);
  }

  // Carve winding rivers & Sakura canals
  for (const ch of OPEN_WORLD_WATER_CHANNELS) {
    const d = distToPolyline(x, z, ch.points);
    if (d < ch.halfWidth + 52) {
      const t = clampNum((ch.halfWidth + 52 - d) / 68, 0, 1);
      const smooth = t * t * (3 - 2 * t);
      h = h * (1 - smooth) + (OPEN_WORLD_WATER_Y - 3.2) * smooth;
    }
  }

  // Carve Marina Harbor Bay & Central Lake
  for (const basin of OPEN_WORLD_WATER_BASINS) {
    const r = Math.hypot((x - basin.cx) / basin.rx, (z - basin.cz) / basin.rz);
    if (r < 1.18) {
      const t = clampNum((1.18 - r) / 0.36, 0, 1);
      const smooth = t * t * (3 - 2 * t);
      const targetBed = basin.waterY - basin.bedDepth * (1 - r * 0.4);
      h = Math.min(h, h * (1 - smooth) + targetBed * smooth);
    }
  }

  // Outer perimeter mountain rim along North & West (leaving East/South ocean open!)
  if (z < -3160) {
    const rimT = clampNum((-3160 - z) / 320, 0, 1);
    h += rimT * rimT * 52;
  }
  if (x < -3180) {
    const rimT = clampNum((-3180 - x) / 300, 0, 1);
    h += rimT * rimT * 42;
  }

  return h;
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, u: number): number {
  const u2 = u * u;
  const u3 = u2 * u;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * u +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * u3)
  );
}

/**
 * Computes terrain-hugging, smoothly graded elevations along any road curve so
 * roads never clip below hills, float awkwardly in valleys, or mismatch at intersections,
 * while rising smoothly onto 6.8m water-crossing bridges.
 */
function computeSmoothedRoadElevations(
  pts: Array<{ x: number; z: number; isBridge: boolean }>,
  closed: boolean,
): number[] {
  const n = pts.length;
  const curr = new Array<number>(n);
  const minFloors = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    const rawGround = getRawOpenWorldTerrainHeight(pts[i].x, pts[i].z);
    const safeGround = Math.max(0.45, rawGround + 0.42);
    minFloors[i] = pts[i].isBridge ? 6.8 : Math.max(0.45, rawGround + 0.32);
    curr[i] = pts[i].isBridge ? 6.9 : safeGround;
  }

  let buf = curr;
  for (let pass = 0; pass < 7; pass++) {
    const next = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      if (pts[i].isBridge) {
        next[i] = 6.9;
        continue;
      }
      const iPrev = closed ? (i - 1 + n) % n : Math.max(0, i - 1);
      const iNext = closed ? (i + 1) % n : Math.min(n - 1, i + 1);
      const avg = buf[iPrev] * 0.28 + buf[i] * 0.44 + buf[iNext] * 0.28;
      next[i] = Math.max(minFloors[i], avg);
    }
    buf = next;
  }
  return buf;
}

function compileClosedZoneCircuit(zone: OpenWorldZoneSpec, targetSamples = 180): OpenWorldRoadSample[] {
  const pts = zone.trackDef.controlPoints.map((pt) => ({
    x: zone.centerX + pt.x * zone.scale,
    z: zone.centerZ + pt.z * zone.scale,
  }));
  const n = pts.length;
  const rawCount = n * 20;
  const rawPts: TrackPoint[] = [];
  const cumLen: number[] = [0];

  for (let i = 0; i < rawCount; i++) {
    const globalT = (i / rawCount) * n;
    const seg = Math.floor(globalT) % n;
    const u = globalT - Math.floor(globalT);
    const p0 = pts[(seg - 1 + n) % n];
    const p1 = pts[seg];
    const p2 = pts[(seg + 1) % n];
    const p3 = pts[(seg + 2) % n];
    const x = catmullRom(p0.x, p1.x, p2.x, p3.x, u);
    const z = catmullRom(p0.z, p1.z, p2.z, p3.z, u);
    rawPts.push({ x, z });
    if (i > 0) {
      cumLen.push(cumLen[i - 1] + Math.hypot(x - rawPts[i - 1].x, z - rawPts[i - 1].z));
    }
  }

  const totalLength =
    cumLen[rawCount - 1] +
    Math.hypot(rawPts[0].x - rawPts[rawCount - 1].x, rawPts[0].z - rawPts[rawCount - 1].z);

  const resampled: Array<{ x: number; z: number; isBridge: boolean }> = [];
  let rawIdx = 0;
  for (let k = 0; k < targetSamples; k++) {
    const targetS = (k / targetSamples) * totalLength;
    while (rawIdx < rawCount - 1 && cumLen[rawIdx + 1] < targetS) rawIdx++;
    const s0 = cumLen[rawIdx];
    const s1 = rawIdx < rawCount - 1 ? cumLen[rawIdx + 1] : totalLength;
    const nextIdx = (rawIdx + 1) % rawCount;
    const alpha = clampNum((targetS - s0) / Math.max(1e-6, s1 - s0), 0, 1);
    const rx = rawPts[rawIdx].x + (rawPts[nextIdx].x - rawPts[rawIdx].x) * alpha;
    const rz = rawPts[rawIdx].z + (rawPts[nextIdx].z - rawPts[rawIdx].z) * alpha;
    resampled.push({
      x: rx,
      z: rz,
      isBridge: isPointInOceanOrWater(rx, rz),
    });
  }

  const smoothedY = computeSmoothedRoadElevations(resampled, true);
  const halfWidth = zone.roadWidth * 0.5;
  const samples: OpenWorldRoadSample[] = [];
  for (let k = 0; k < targetSamples; k++) {
    const prev = resampled[(k - 1 + targetSamples) % targetSamples];
    const curr = resampled[k];
    const next = resampled[(k + 1) % targetSamples];
    let tx = next.x - prev.x;
    let tz = next.z - prev.z;
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    samples.push({
      x: curr.x,
      y: smoothedY[k],
      z: curr.z,
      tx,
      tz,
      nx: -tz,
      nz: tx,
      halfWidth,
      zoneId: zone.id,
      isBoostPad: false,
      isBridge: curr.isBridge,
    });
  }
  return samples;
}

function compileOpenHighway(hw: OpenWorldHighwaySpec, targetSamples = 140): OpenWorldRoadSample[] {
  const pts = hw.controlPoints;
  const n = pts.length;
  const segCount = n - 1;
  const rawSteps = segCount * 24;
  const rawPts: Array<{ x: number; z: number; bridgeMix: number }> = [];
  const cumLen: number[] = [0];

  const bridgeSet = new Set(hw.bridgeIndices);
  for (let i = 0; i <= rawSteps; i++) {
    const globalU = (i / rawSteps) * segCount;
    const seg = Math.min(segCount - 1, Math.floor(globalU));
    const u = globalU - seg;
    const p0 = pts[Math.max(0, seg - 1)];
    const p1 = pts[seg];
    const p2 = pts[Math.min(n - 1, seg + 1)];
    const p3 = pts[Math.min(n - 1, seg + 2)];
    const x = catmullRom(p0.x, p1.x, p2.x, p3.x, u);
    const z = catmullRom(p0.z, p1.z, p2.z, p3.z, u);
    const overWater = isPointInOceanOrWater(x, z);
    const isNearBridgePt =
      overWater ||
      (bridgeSet.has(seg) && u < 0.25) ||
      (bridgeSet.has(seg + 1) && u > 0.75);
    rawPts.push({ x, z, bridgeMix: isNearBridgePt ? 1 : 0 });
    if (i > 0) {
      const prev = rawPts[i - 1];
      cumLen.push(cumLen[i - 1] + Math.hypot(x - prev.x, z - prev.z));
    }
  }

  const totalLength = cumLen[cumLen.length - 1] || 1;
  const resampled: Array<{ x: number; z: number; isBridge: boolean }> = [];
  let rawIdx = 0;
  for (let k = 0; k < targetSamples; k++) {
    const targetS = (k / Math.max(1, targetSamples - 1)) * totalLength;
    while (rawIdx < rawPts.length - 2 && cumLen[rawIdx + 1] < targetS) rawIdx++;
    const s0 = cumLen[rawIdx];
    const s1 = cumLen[rawIdx + 1];
    const alpha = clampNum((targetS - s0) / Math.max(1e-6, s1 - s0), 0, 1);
    const a = rawPts[rawIdx];
    const b = rawPts[rawIdx + 1];
    const rx = a.x + (b.x - a.x) * alpha;
    const rz = a.z + (b.z - a.z) * alpha;
    const isBridge =
      isPointInOceanOrWater(rx, rz) ||
      a.bridgeMix + (b.bridgeMix - a.bridgeMix) * alpha > 0.5;
    resampled.push({ x: rx, z: rz, isBridge });
  }

  const smoothedY = computeSmoothedRoadElevations(resampled, false);
  const halfWidth = hw.roadWidth * 0.5;
  const samples: OpenWorldRoadSample[] = [];
  for (let k = 0; k < targetSamples; k++) {
    const prev = resampled[Math.max(0, k - 1)];
    const curr = resampled[k];
    const next = resampled[Math.min(targetSamples - 1, k + 1)];
    let tx = next.x - prev.x;
    let tz = next.z - prev.z;
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    samples.push({
      x: curr.x,
      y: smoothedY[k],
      z: curr.z,
      tx,
      tz,
      nx: -tz,
      nz: tx,
      halfWidth,
      zoneId: 'highway',
      isBoostPad: false,
      isBridge: curr.isBridge,
    });
  }
  return samples;
}

export const OPEN_WORLD_CIRCUITS: Array<{ zone: OpenWorldZoneSpec; samples: OpenWorldRoadSample[] }> =
  OPEN_WORLD_ZONES.map((zone) => ({
    zone,
    samples: compileClosedZoneCircuit(zone, 180),
  }));

function getZoneAnchorPoint(theme: TrackTheme, approxX: number, approxZ: number): { x: number; y: number; z: number } {
  const circuit = OPEN_WORLD_CIRCUITS.find((c) => c.zone.id === theme)!;
  let best = circuit.samples[0];
  let bestD2 = Infinity;
  for (const s of circuit.samples) {
    const dx = s.x - approxX;
    const dz = s.z - approxZ;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = s;
    }
  }
  return { x: best.x, y: best.y, z: best.z };
}

function buildHighwayDefinitions(): OpenWorldHighwaySpec[] {
  const alpWest = getZoneAnchorPoint('alpine', -360, -1420);
  const alpSouth = getZoneAnchorPoint('alpine', -120, -1300);
  const alpEast = getZoneAnchorPoint('alpine', 140, -1580);
  const alpNorth = getZoneAnchorPoint('alpine', -120, -1840);

  const canNorth = getZoneAnchorPoint('sunset', -1820, 120);
  const canEast = getZoneAnchorPoint('sunset', -1540, 420);
  const canSouth = getZoneAnchorPoint('sunset', -1850, 740);

  const marWest = getZoneAnchorPoint('midnight', 820, 1020);
  const marNorth = getZoneAnchorPoint('midnight', 1120, 760);
  const marEast = getZoneAnchorPoint('midnight', 1390, 1020);
  const marSouth = getZoneAnchorPoint('midnight', 1120, 1280);

  const coastWest = getZoneAnchorPoint('coastal', 220, 2020);
  const coastNorth = getZoneAnchorPoint('coastal', 520, 1780);
  const coastEast = getZoneAnchorPoint('coastal', 820, 2020);

  const sakWest = getZoneAnchorPoint('sakura', 1140, -1120);
  const sakNorth = getZoneAnchorPoint('sakura', 1460, -1380);
  const sakSouth = getZoneAnchorPoint('sakura', 1460, -820);
  const sakEast = getZoneAnchorPoint('sakura', 1780, -1120);

  return [
    // 1. Alpine -> Canyon River Gorge Highway (crosses winding canyon river bridge)
    {
      id: 'hw-alpine-canyon',
      name: 'Alpine Canyon Gorge Bridge',
      from: 'alpine',
      to: 'sunset',
      roadWidth: 20,
      kind: 'highway',
      controlPoints: [
        alpWest,
        { x: -760, y: 2.8, z: -1020 },
        { x: -1020, y: 7.4, z: -840 }, // Bridge across alpine-canyon river
        { x: -1480, y: 2.5, z: -380 },
        canNorth,
      ],
      bridgeIndices: [2],
      boostPositions: [],
    },
    // 2. Alpine -> Sakura Mountain Ridge Parkway
    {
      id: 'hw-alpine-sakura',
      name: 'Northern Forest Ridgeway',
      from: 'alpine',
      to: 'sakura',
      roadWidth: 19,
      kind: 'highway',
      controlPoints: [
        alpEast,
        { x: 480, y: 2.6, z: -1580 },
        { x: 820, y: 2.2, z: -1420 },
        sakWest,
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 3. Central Riverside Parkway: Alpine -> Riverside Island -> Marina
    {
      id: 'hw-riverside-central',
      name: 'Riverside Express Bridgeway',
      from: 'alpine',
      to: 'midnight',
      roadWidth: 20,
      kind: 'highway',
      controlPoints: [
        alpSouth,
        { x: -140, y: 2.0, z: -760 },
        { x: -200, y: 7.3, z: 20 }, // Bridge over central winding river
        { x: 260, y: 1.8, z: 480 },
        marWest,
      ],
      bridgeIndices: [2],
      boostPositions: [],
    },
    // 4. Canyon -> Marina Cross-Valley Highway
    {
      id: 'hw-canyon-marina',
      name: 'Red Rock Metropolis Expressway',
      from: 'sunset',
      to: 'midnight',
      roadWidth: 20,
      kind: 'highway',
      controlPoints: [
        canEast,
        { x: -960, y: 2.0, z: 540 },
        { x: -120, y: 7.2, z: 720 }, // Bridge across river valley
        { x: 460, y: 1.4, z: 960 },
        marWest,
      ],
      bridgeIndices: [2],
      boostPositions: [],
    },
    // 5. Canyon -> Pacific South Coastline Expressway
    {
      id: 'hw-canyon-coast',
      name: 'Sunset Beach Coastal Causeway',
      from: 'sunset',
      to: 'coastal',
      roadWidth: 20,
      kind: 'highway',
      controlPoints: [
        canSouth,
        { x: -1520, y: 1.8, z: 1460 },
        { x: -820, y: 1.6, z: 1920 },
        { x: -240, y: 1.0, z: 2040 },
        coastWest,
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 6. Southern Oceanfront Coastal Highway: Coast -> Marina Harbor Mouth Bridge
    {
      id: 'hw-coast-marina',
      name: 'Oceanfront Harbor Bridgeway',
      from: 'coastal',
      to: 'midnight',
      roadWidth: 20,
      kind: 'boardwalk',
      controlPoints: [
        coastEast,
        { x: 1480, y: 1.2, z: 2040 },
        { x: 2120, y: 2.0, z: 1620 },
        { x: 2160, y: 7.6, z: 980 }, // Grand Marina Harbor Mouth Bridge over open bay!
        { x: 2020, y: 2.2, z: 420 },
        marNorth,
      ],
      bridgeIndices: [3],
      boostPositions: [],
    },
    // 7. Coast -> Marina Inner Boulevard
    {
      id: 'hw-coast-marina-inner',
      name: 'Marina Promenade Boulevard',
      from: 'coastal',
      to: 'midnight',
      roadWidth: 18,
      kind: 'avenue',
      controlPoints: [
        coastNorth,
        { x: 640, y: 1.0, z: 1520 },
        marSouth,
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 8. Marina -> Sakura Bayshore Parkway (curves north around Marina Harbor & bridges Sakura Canal)
    {
      id: 'hw-marina-sakura',
      name: 'East Bayshore Parkway',
      from: 'midnight',
      to: 'sakura',
      roadWidth: 20,
      kind: 'highway',
      controlPoints: [
        marNorth,
        { x: 1460, y: 1.4, z: 520 },
        { x: 1740, y: 1.4, z: 180 },
        { x: 1840, y: 1.4, z: -280 },
        { x: 1840, y: 7.0, z: -720 }, // Bridge crossing Sakura East Canal
        sakSouth,
      ],
      bridgeIndices: [4],
      boostPositions: [],
    },
    // 9. Alpine Dense Forest Winding Lanes (drivable switchbacks weaving right between trees!)
    {
      id: 'hw-alpine-forest-lanes',
      name: 'Alpine Redwood Forest Switchbacks',
      from: 'alpine',
      to: 'alpine',
      roadWidth: 15,
      kind: 'forest_lane',
      controlPoints: [
        alpNorth,
        { x: -640, y: 3.4, z: -2060 },
        { x: -320, y: 4.8, z: -2440 },
        { x: 260, y: 4.4, z: -2380 },
        { x: 580, y: 2.8, z: -1960 },
        alpEast,
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 10. Sakura City Temple Avenue (runs straight through temples, cherry blossoms & across canal bridge!)
    {
      id: 'hw-sakura-temple-avenue',
      name: 'Sakura Temple Promenade',
      from: 'sakura',
      to: 'sakura',
      roadWidth: 16,
      kind: 'avenue',
      controlPoints: [
        sakWest,
        { x: 1320, y: 1.4, z: -1080 },
        { x: 1460, y: 6.4, z: -980 }, // Temple canal bridge inside Sakura City
        { x: 1620, y: 1.4, z: -1160 },
        sakEast,
      ],
      bridgeIndices: [2],
      boostPositions: [],
    },
    // 11. Sakura Northern Canal Cross-Street
    {
      id: 'hw-sakura-north-lane',
      name: 'Kyoto Blossom Garden Lane',
      from: 'sakura',
      to: 'sakura',
      roadWidth: 15,
      kind: 'avenue',
      controlPoints: [
        sakNorth,
        { x: 1920, y: 1.5, z: -1460 },
        { x: 2220, y: 1.2, z: -1140 },
        sakEast,
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 12. Canyon Desert Scenic Overlook Trail (winding deeper through red-rock canyon & sandstorms!)
    {
      id: 'hw-canyon-overlook-trail',
      name: 'Desert Mesa Scenic Trail',
      from: 'sunset',
      to: 'sunset',
      roadWidth: 16,
      kind: 'canyon_trail',
      controlPoints: [
        canNorth,
        { x: -2540, y: 2.8, z: -260 },
        { x: -2720, y: 3.4, z: 420 },
        { x: -2480, y: 2.4, z: 1080 },
        canSouth,
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 13. Alpine East Pine Ridge Loop (deep northern forest ridge loop)
    {
      id: 'hw-alpine-east-trail',
      name: 'Alpine Pine Ridge Loop',
      from: 'alpine',
      to: 'alpine',
      roadWidth: 15,
      kind: 'forest_lane',
      controlPoints: [
        alpEast,
        { x: 480, y: 3.0, z: -1820 },
        { x: 640, y: 4.5, z: -2380 },
        { x: 180, y: 5.5, z: -2740 },
        { x: -420, y: 5.2, z: -2680 },
        { x: -740, y: 3.6, z: -2240 },
        alpNorth,
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 14. Alpine Lower Timber Parkway (winding through southern redwood foothills)
    {
      id: 'hw-alpine-timber-lane',
      name: 'Redwood Timber Parkway',
      from: 'alpine',
      to: 'alpine',
      roadWidth: 15,
      kind: 'forest_lane',
      controlPoints: [
        { x: -960, y: 2.6, z: -1960 },
        { x: -660, y: 2.4, z: -1580 },
        { x: -420, y: 2.0, z: -1240 },
        { x: 80, y: 1.8, z: -1120 },
        { x: 540, y: 2.0, z: -1280 },
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 15. Central Riverside Old City Loop (circles Central Lake & Old City Riverside District)
    {
      id: 'hw-riverside-oldcity-loop',
      name: 'Riverside Old City Loop',
      from: 'alpine',
      to: 'midnight',
      roadWidth: 16,
      kind: 'avenue',
      controlPoints: [
        { x: -140, y: 1.8, z: -760 },
        { x: 260, y: 1.8, z: -820 },
        { x: 540, y: 1.8, z: -440 },
        { x: 440, y: 1.8, z: 60 },
        { x: 80, y: 7.0, z: 320 },
        { x: -280, y: 1.8, z: -20 },
        { x: -140, y: 1.8, z: -760 },
      ],
      bridgeIndices: [4],
      boostPositions: [],
    },
    // 16. Central Valley East-West Connector (Canyon -> Old City -> Sakura corridor)
    {
      id: 'hw-riverside-west-link',
      name: 'Central Valley Crossway',
      from: 'sunset',
      to: 'sakura',
      roadWidth: 17,
      kind: 'highway',
      controlPoints: [
        { x: -1340, y: 2.0, z: 120 },
        { x: -820, y: 1.8, z: -140 },
        { x: -240, y: 1.8, z: -220 },
        { x: 320, y: 1.8, z: -180 },
        { x: 820, y: 1.6, z: -420 },
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 17. Marina Metropolis 1st Avenue (West N-S city grid artery)
    {
      id: 'hw-marina-ave-west',
      name: 'Marina 1st Avenue',
      from: 'midnight',
      to: 'coastal',
      roadWidth: 16,
      kind: 'avenue',
      controlPoints: [
        { x: 620, y: 1.0, z: 420 },
        { x: 620, y: 1.0, z: 860 },
        { x: 620, y: 1.0, z: 1280 },
        { x: 620, y: 1.0, z: 1680 },
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 18. Marina Financial 2nd Avenue (Mid N-S city grid artery)
    {
      id: 'hw-marina-ave-mid',
      name: 'Marina Financial Avenue',
      from: 'midnight',
      to: 'midnight',
      roadWidth: 16,
      kind: 'avenue',
      controlPoints: [
        { x: 880, y: 1.0, z: 420 },
        { x: 880, y: 1.0, z: 860 },
        { x: 880, y: 1.0, z: 1280 },
        { x: 880, y: 1.0, z: 1620 },
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 19. Marina Bayfront Boulevard (N-S waterfront avenue west of Harbor Bay)
    {
      id: 'hw-marina-ave-bayfront',
      name: 'Marina Bayfront Boulevard',
      from: 'midnight',
      to: 'midnight',
      roadWidth: 16,
      kind: 'avenue',
      controlPoints: [
        { x: 1380, y: 1.0, z: 460 },
        { x: 1380, y: 1.0, z: 820 },
        { x: 1380, y: 1.0, z: 1180 },
        { x: 1380, y: 1.0, z: 1520 },
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 20. Marina Harbor North Cross-Street (E-W grid street north of bay)
    {
      id: 'hw-marina-cross-north',
      name: 'Marina North Harbor Street',
      from: 'midnight',
      to: 'midnight',
      roadWidth: 16,
      kind: 'avenue',
      controlPoints: [
        { x: 540, y: 1.0, z: 560 },
        { x: 980, y: 1.0, z: 560 },
        { x: 1480, y: 1.0, z: 560 },
        { x: 2040, y: 1.0, z: 560 },
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 21. Marina Waterfront South Street (E-W grid street south of bay)
    {
      id: 'hw-marina-cross-south',
      name: 'Marina South Waterfront Street',
      from: 'midnight',
      to: 'midnight',
      roadWidth: 16,
      kind: 'avenue',
      controlPoints: [
        { x: 540, y: 1.0, z: 1460 },
        { x: 980, y: 1.0, z: 1460 },
        { x: 1480, y: 1.0, z: 1460 },
        { x: 2020, y: 1.0, z: 1420 },
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 22. Sakura Shrine West Avenue (N-S temple city artery)
    {
      id: 'hw-sakura-west-street',
      name: 'Sakura Shrine West Avenue',
      from: 'sakura',
      to: 'sakura',
      roadWidth: 15,
      kind: 'avenue',
      controlPoints: [
        { x: 980, y: 1.4, z: -1720 },
        { x: 980, y: 1.4, z: -1280 },
        { x: 980, y: 1.4, z: -860 },
        { x: 980, y: 1.4, z: -460 },
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 23. Neo-Kyoto East Pagoda Boulevard (N-S coastal avenue linking Sakura & Marina)
    {
      id: 'hw-sakura-east-street',
      name: 'Neo-Kyoto Pagoda Boulevard',
      from: 'sakura',
      to: 'midnight',
      roadWidth: 16,
      kind: 'avenue',
      controlPoints: [
        { x: 2040, y: 1.4, z: -1580 },
        { x: 2060, y: 1.4, z: -1120 },
        { x: 2060, y: 1.4, z: -640 },
        { x: 2040, y: 1.4, z: 260 },
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 24. Pacific Oceanfront Beach Promenade (hugs southern golden beach)
    {
      id: 'hw-coast-beach-promenade',
      name: 'Pacific Beachfront Promenade',
      from: 'coastal',
      to: 'coastal',
      roadWidth: 17,
      kind: 'boardwalk',
      controlPoints: [
        { x: -220, y: 0.9, z: 2120 },
        { x: 320, y: 0.9, z: 2180 },
        { x: 960, y: 0.9, z: 2160 },
        { x: 1580, y: 0.9, z: 2060 },
        { x: 2040, y: 0.9, z: 1780 },
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 25. West Coast Sunset Cove Loop
    {
      id: 'hw-coast-west-cove',
      name: 'West Sunset Cove Drive',
      from: 'sunset',
      to: 'coastal',
      roadWidth: 16,
      kind: 'boardwalk',
      controlPoints: [
        { x: -1480, y: 1.2, z: 1860 },
        { x: -960, y: 1.0, z: 2060 },
        { x: -420, y: 0.9, z: 2160 },
        { x: 160, y: 0.9, z: 2020 },
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
    // 26. Canyon Red-Rock Floor Pass (cuts between terracotta mesas)
    {
      id: 'hw-canyon-floor-pass',
      name: 'Red Rock Canyon Floor Pass',
      from: 'sunset',
      to: 'sunset',
      roadWidth: 16,
      kind: 'canyon_trail',
      controlPoints: [
        { x: -2260, y: 2.2, z: -480 },
        { x: -1960, y: 2.2, z: -80 },
        { x: -1720, y: 2.2, z: 420 },
        { x: -1980, y: 2.2, z: 960 },
        { x: -2240, y: 2.2, z: 1460 },
      ],
      bridgeIndices: [],
      boostPositions: [],
    },
  ];
}

export const OPEN_WORLD_HIGHWAY_DEFS: OpenWorldHighwaySpec[] = buildHighwayDefinitions();

export const OPEN_WORLD_HIGHWAYS: Array<{ spec: OpenWorldHighwaySpec; samples: OpenWorldRoadSample[] }> =
  OPEN_WORLD_HIGHWAY_DEFS.map((spec) => ({
    spec,
    samples: compileOpenHighway(spec, 140),
  }));

function buildWaterCrossingBridges(): OpenWorldBridgeSpec[] {
  const bridges: OpenWorldBridgeSpec[] = [];
  for (const { spec, samples } of OPEN_WORLD_HIGHWAYS) {
    let spanStart = -1;
    for (let i = 0; i <= samples.length; i++) {
      const inSpan = i < samples.length && samples[i].isBridge;
      if (inSpan && spanStart === -1) {
        spanStart = i;
      } else if (!inSpan && spanStart !== -1) {
        const midIdx = Math.floor((spanStart + i - 1) * 0.5);
        const s = samples[midIdx];
        const a = samples[spanStart];
        const b = samples[i - 1];
        const spanLen = Math.max(58, Math.min(280, Math.hypot(b.x - a.x, b.z - a.z) + 22));
        bridges.push({
          id: `bridge-${spec.id}-${spanStart}`,
          x: s.x,
          y: s.y,
          z: s.z,
          yaw: Math.atan2(s.tx, s.tz),
          length: spanLen,
          width: spec.roadWidth + 4.5,
        });
        spanStart = -1;
      }
    }
  }
  return bridges;
}

export const OPEN_WORLD_BRIDGES: OpenWorldBridgeSpec[] = buildWaterCrossingBridges();

function buildStuntRamps(): OpenWorldRampSpec[] {
  const ramps: OpenWorldRampSpec[] = [];
  // Scenic off-shoulder stunt ramps placed only on wide expressways (offset cleanly to outer edge)
  const rampPlacements: Array<{ hwIdx: number; tJump: number; zoneId: OpenWorldZoneId }> = [
    { hwIdx: 0, tJump: 0.25, zoneId: 'highway' },
    { hwIdx: 2, tJump: 0.72, zoneId: 'highway' },
    { hwIdx: 3, tJump: 0.26, zoneId: 'highway' },
    { hwIdx: 4, tJump: 0.55, zoneId: 'coastal' },
    { hwIdx: 5, tJump: 0.28, zoneId: 'coastal' },
    { hwIdx: 7, tJump: 0.34, zoneId: 'sakura' },
  ];

  rampPlacements.forEach((cfg, idx) => {
    const hw = OPEN_WORLD_HIGHWAYS[cfg.hwIdx];
    if (!hw) return;
    const jumpIdx = Math.floor(cfg.tJump * (hw.samples.length - 1));
    const sJump = hw.samples[jumpIdx];
    const laneOffset = hw.spec.roadWidth * 0.5 + 3.2;
    ramps.push({
      id: `ramp-jump-${idx}`,
      kind: 'jump',
      x: sJump.x + sJump.nx * laneOffset,
      y: sJump.y,
      z: sJump.z + sJump.nz * laneOffset,
      yaw: Math.atan2(sJump.tx, sJump.tz),
      fx: sJump.tx,
      fz: sJump.tz,
      rx: sJump.nx,
      rz: sJump.nz,
      length: 14,
      halfWidth: 3.4,
      peakHeight: 2.3,
      launchSpeedY: 12.2,
      zoneId: cfg.zoneId,
    });

    const landIdx = Math.min(hw.samples.length - 5, jumpIdx + 4);
    const sLand = hw.samples[landIdx];
    ramps.push({
      id: `ramp-land-${idx}`,
      kind: 'landing',
      x: sLand.x + sLand.nx * laneOffset,
      y: sLand.y,
      z: sLand.z + sLand.nz * laneOffset,
      yaw: Math.atan2(sLand.tx, sLand.tz),
      fx: sLand.tx,
      fz: sLand.tz,
      rx: sLand.nx,
      rz: sLand.nz,
      length: 14,
      halfWidth: 3.6,
      peakHeight: 1.95,
      launchSpeedY: 0,
      zoneId: cfg.zoneId,
    });
  });

  return ramps;
}

export const OPEN_WORLD_RAMPS: OpenWorldRampSpec[] = buildStuntRamps();

// =========================================================================
// O(1) 50m Spatial Grid Hash covering the entire 7000m x 7000m World
// =========================================================================
const CELL_SIZE = 50;
const GRID_DIM = 140;
const ALL_ROAD_SEGMENTS: OpenWorldRoadSegment[] = [];
const SEGMENT_GRID: number[][] = Array.from({ length: GRID_DIM * GRID_DIM }, () => []);

function registerSampleSeries(samples: OpenWorldRoadSample[], closed: boolean): void {
  const count = closed ? samples.length : samples.length - 1;
  for (let i = 0; i < count; i++) {
    const a = samples[i];
    const b = samples[(i + 1) % samples.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;
    const tx = dx / len;
    const tz = dz / len;
    const segIdx = ALL_ROAD_SEGMENTS.length;
    ALL_ROAD_SEGMENTS.push({
      ax: a.x,
      ay: a.y,
      az: a.z,
      bx: b.x,
      by: b.y,
      bz: b.z,
      tx,
      tz,
      nx: -tz,
      nz: tx,
      len,
      halfWidth: a.halfWidth,
      zoneId: a.zoneId,
      isBoostPad: a.isBoostPad || b.isBoostPad,
      isBridge: a.isBridge || b.isBridge,
    });

    const pad = a.halfWidth + 24;
    const minCellX = clampNum(Math.floor((Math.min(a.x, b.x) - pad + OPEN_WORLD_HALF) / CELL_SIZE), 0, GRID_DIM - 1);
    const maxCellX = clampNum(Math.floor((Math.max(a.x, b.x) + pad + OPEN_WORLD_HALF) / CELL_SIZE), 0, GRID_DIM - 1);
    const minCellZ = clampNum(Math.floor((Math.min(a.z, b.z) - pad + OPEN_WORLD_HALF) / CELL_SIZE), 0, GRID_DIM - 1);
    const maxCellZ = clampNum(Math.floor((Math.max(a.z, b.z) + pad + OPEN_WORLD_HALF) / CELL_SIZE), 0, GRID_DIM - 1);
    for (let cz = minCellZ; cz <= maxCellZ; cz++) {
      for (let cx = minCellX; cx <= maxCellX; cx++) {
        SEGMENT_GRID[cz * GRID_DIM + cx].push(segIdx);
      }
    }
  }
}

for (const circuit of OPEN_WORLD_CIRCUITS) {
  registerSampleSeries(circuit.samples, true);
}
for (const hw of OPEN_WORLD_HIGHWAYS) {
  registerSampleSeries(hw.samples, false);
}

/**
 * Determines which biome district a world position (x, z) belongs to.
 */
export function resolveOpenWorldZoneAt(x: number, z: number): OpenWorldZoneId {
  let closestZone: TrackTheme = 'alpine';
  let minD2 = Infinity;
  for (const zone of OPEN_WORLD_ZONES) {
    const dx = x - zone.centerX;
    const dz = z - zone.centerZ;
    const d2 = dx * dx + dz * dz;
    if (d2 < minD2) {
      minD2 = d2;
      closestZone = zone.id;
    }
  }
  if (minD2 <= 740 * 740) return closestZone;
  if (getDesertSandstormWeight(x, z) > 0.65) return 'sunset';
  return 'highway';
}

export interface OpenWorldSurfaceSample {
  y: number;
  onRoad: boolean;
  onBridge: boolean;
  nearBoostPad: boolean;
  zoneId: OpenWorldZoneId;
  activeRamp: OpenWorldRampSpec | null;
  terrainY: number;
}

export function sampleOpenWorldSurface(x: number, z: number): OpenWorldSurfaceSample {
  const cx = clampNum(Math.floor((x + OPEN_WORLD_HALF) / CELL_SIZE), 0, GRID_DIM - 1);
  const cz = clampNum(Math.floor((z + OPEN_WORLD_HALF) / CELL_SIZE), 0, GRID_DIM - 1);

  let bestDist = Infinity;
  let bestSeg: OpenWorldRoadSegment | null = null;
  let bestRoadY = 0;

  for (let dzCell = -1; dzCell <= 1; dzCell++) {
    const nzCell = cz + dzCell;
    if (nzCell < 0 || nzCell >= GRID_DIM) continue;
    for (let dxCell = -1; dxCell <= 1; dxCell++) {
      const nxCell = cx + dxCell;
      if (nxCell < 0 || nxCell >= GRID_DIM) continue;
      const bucket = SEGMENT_GRID[nzCell * GRID_DIM + nxCell];
      for (let i = 0; i < bucket.length; i++) {
        const seg = ALL_ROAD_SEGMENTS[bucket[i]];
        const pax = x - seg.ax;
        const paz = z - seg.az;
        const projLen = clampNum(pax * seg.tx + paz * seg.tz, 0, seg.len);
        const px = seg.ax + seg.tx * projLen;
        const pz = seg.az + seg.tz * projLen;
        const dist = Math.hypot(x - px, z - pz);
        if (dist < bestDist) {
          bestDist = dist;
          bestSeg = seg;
          const frac = seg.len > 1e-4 ? projLen / seg.len : 0;
          bestRoadY = seg.ay + (seg.by - seg.ay) * frac;
        }
      }
    }
  }

  let terrainY = getRawOpenWorldTerrainHeight(x, z);
  let onRoad = false;
  let onBridge = false;
  const nearBoostPad = false;
  let zoneId: OpenWorldZoneId = resolveOpenWorldZoneAt(x, z);

  if (bestSeg) {
    const halfW = bestSeg.halfWidth;
    if (bestDist <= halfW + 1.1) {
      onRoad = true;
      onBridge = bestSeg.isBridge;
      if (bestSeg.zoneId !== 'highway') {
        zoneId = bestSeg.zoneId;
      }
    }

    if (!bestSeg.isBridge && bestDist < halfW + 24) {
      const roadbedY = bestRoadY - 0.36;
      if (bestDist <= halfW + 4.5) {
        terrainY = roadbedY;
      } else {
        const blend = clampNum(1 - (bestDist - (halfW + 4.5)) / 19.5, 0, 1);
        const smooth = blend * blend * (3 - 2 * blend);
        terrainY = terrainY * (1 - smooth) + roadbedY * smooth;
      }
    }
  }

  let surfaceY = onRoad ? bestRoadY : Math.max(OPEN_WORLD_WATER_Y + 0.15, terrainY);
  let activeRamp: OpenWorldRampSpec | null = null;

  for (let i = 0; i < OPEN_WORLD_RAMPS.length; i++) {
    const r = OPEN_WORLD_RAMPS[i];
    const dx = x - r.x;
    const dz = z - r.z;
    const localF = dx * r.fx + dz * r.fz;
    const localR = dx * r.rx + dz * r.rz;
    const halfL = r.length * 0.5;
    if (Math.abs(localF) <= halfL && Math.abs(localR) <= r.halfWidth) {
      const u = (localF + halfL) / r.length;
      const profile = r.kind === 'jump' ? u : 1 - u;
      const rampY = r.y + profile * r.peakHeight;
      if (rampY > surfaceY) {
        surfaceY = rampY;
        activeRamp = r;
        onRoad = true;
      }
    }
  }

  return {
    y: surfaceY,
    onRoad,
    onBridge,
    nearBoostPad,
    zoneId,
    activeRamp,
    terrainY,
  };
}

export function getOpenWorldTerrainHeight(x: number, z: number): number {
  const cx = clampNum(Math.floor((x + OPEN_WORLD_HALF) / CELL_SIZE), 0, GRID_DIM - 1);
  const cz = clampNum(Math.floor((z + OPEN_WORLD_HALF) / CELL_SIZE), 0, GRID_DIM - 1);
  let bestDist = Infinity;
  let bestSeg: OpenWorldRoadSegment | null = null;
  let bestRoadY = 0;

  for (let dzCell = -1; dzCell <= 1; dzCell++) {
    const nzCell = cz + dzCell;
    if (nzCell < 0 || nzCell >= GRID_DIM) continue;
    for (let dxCell = -1; dxCell <= 1; dxCell++) {
      const nxCell = cx + dxCell;
      if (nxCell < 0 || nxCell >= GRID_DIM) continue;
      const bucket = SEGMENT_GRID[nzCell * GRID_DIM + nxCell];
      for (let i = 0; i < bucket.length; i++) {
        const seg = ALL_ROAD_SEGMENTS[bucket[i]];
        if (seg.isBridge) continue;
        const pax = x - seg.ax;
        const paz = z - seg.az;
        const projLen = clampNum(pax * seg.tx + paz * seg.tz, 0, seg.len);
        const px = seg.ax + seg.tx * projLen;
        const pz = seg.az + seg.tz * projLen;
        const dist = Math.hypot(x - px, z - pz);
        if (dist < bestDist) {
          bestDist = dist;
          bestSeg = seg;
          const frac = seg.len > 1e-4 ? projLen / seg.len : 0;
          bestRoadY = seg.ay + (seg.by - seg.ay) * frac;
        }
      }
    }
  }

  let h = getRawOpenWorldTerrainHeight(x, z);
  if (bestSeg && bestDist < bestSeg.halfWidth + 26) {
    const roadbedY = bestRoadY - 0.36;
    if (bestDist <= bestSeg.halfWidth + 4.5) {
      h = roadbedY;
    } else {
      const blend = clampNum(1 - (bestDist - (bestSeg.halfWidth + 4.5)) / 21.5, 0, 1);
      const smooth = blend * blend * (3 - 2 * blend);
      h = h * (1 - smooth) + roadbedY * smooth;
    }
  }
  return h;
}

export function getOpenWorldSlopePitch(x: number, z: number, heading: number): number {
  const fwdX = Math.sin(heading);
  const fwdZ = Math.cos(heading);
  const yAhead = sampleOpenWorldSurface(x + fwdX * 1.4, z + fwdZ * 1.4).y;
  const yBehind = sampleOpenWorldSurface(x - fwdX * 1.4, z - fwdZ * 1.4).y;
  return Math.atan2(yAhead - yBehind, 2.8);
}

export function getZoneSpawnPose(
  theme: TrackTheme,
  slotIdx = 0,
): { x: number; y: number; z: number; heading: number } {
  const circuit = OPEN_WORLD_CIRCUITS.find((c) => c.zone.id === theme) ?? OPEN_WORLD_CIRCUITS[0];
  const samples = circuit.samples;
  const row = Math.floor(slotIdx / 2);
  const col = slotIdx % 2 === 0 ? -1 : 1;
  // Pick a dry, non-bridge spawn spot
  let baseIdx = ((samples.length - 3 - row * 2) % samples.length + samples.length) % samples.length;
  for (let probe = 0; probe < samples.length; probe++) {
    const idx = (baseIdx + probe) % samples.length;
    if (!samples[idx].isBridge) {
      baseIdx = idx;
      break;
    }
  }
  const s = samples[baseIdx];
  const lateral = col * 3.4;
  return {
    x: s.x + s.nx * lateral,
    y: s.y,
    z: s.z + s.nz * lateral,
    heading: Math.atan2(s.tx, s.tz),
  };
}

export function createOpenWorldRacers(
  entries: Array<{ id: string; name: string; isBot: boolean; car: RacerState['car']; ready?: boolean }>,
  startZone: TrackTheme = 'alpine',
): RacerState[] {
  return entries.map((entry, idx) => {
    const pose = getZoneSpawnPose(startZone, idx);
    return {
      id: entry.id,
      name: entry.name,
      isBot: entry.isBot,
      isConnected: true,
      ready: entry.ready ?? true,
      car: entry.car,
      x: pose.x,
      y: pose.y,
      z: pose.z,
      vx: 0,
      vy: 0,
      vz: 0,
      heading: pose.heading,
      speed: 0,
      steerAngle: 0,
      dashTimer: 0,
      dashCooldown: 0,
      dashDir: 0,
      stunTimer: 0,
      boostTimer: 0,
      gear: 1,
      rpm: 1250,
      redlineRpm: 8500,
      nitro: NITRO_MAX,
      nitroActive: false,
      surface: 'asphalt',
      slipAngle: 0,
      driftFactor: 0,
      wheelSpin: 0,
      wheelAngularVel: 0,
      wheelRadius: 0.35,
      weightPitch: 0,
      weightRoll: 0,
      suspensionHeave: 0,
      suspensionVelY: 0,
      yawRate: 0,
      recoveryCooldown: 0,
      recoverGhostTimer: 0,
      distanceKm: 0,
      currentZone: startZone,
      lap: 1,
      checkpoint: 0,
      trackT: 0,
      totalProgress: 0,
      finished: false,
      finishTimeMs: null,
      bestLapMs: null,
      lapStartMs: 0,
      ramHits: 0,
      position: idx + 1,
    };
  });
}

export function warpRacerToZone(racer: RacerState, zone: TrackTheme, slotIdx = 0): void {
  const pose = getZoneSpawnPose(zone, slotIdx);
  racer.x = pose.x;
  racer.y = pose.y;
  racer.z = pose.z;
  racer.vx = 0;
  racer.vy = 0;
  racer.vz = 0;
  racer.speed = 0;
  racer.heading = pose.heading;
  racer.steerAngle = 0;
  racer.dashTimer = 0;
  racer.stunTimer = 0;
  racer.currentZone = zone;
}

export function findNearestOpenWorldRoadPose(
  x: number,
  z: number,
): { x: number; y: number; z: number; heading: number; nx: number; nz: number; zoneId: OpenWorldZoneId } {
  let bestDistSq = Infinity;
  let bestSeg: OpenWorldRoadSegment | null = null;
  let bestX = 0;
  let bestY = 0;
  let bestZ = 0;

  for (let i = 0; i < ALL_ROAD_SEGMENTS.length; i++) {
    const seg = ALL_ROAD_SEGMENTS[i];
    if (seg.isBridge) continue;
    const pax = x - seg.ax;
    const paz = z - seg.az;
    const projLen = clampNum(pax * seg.tx + paz * seg.tz, 0, seg.len);
    const px = seg.ax + seg.tx * projLen;
    const pz = seg.az + seg.tz * projLen;
    const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      bestSeg = seg;
      bestX = px;
      bestZ = pz;
      const frac = seg.len > 1e-4 ? projLen / seg.len : 0;
      bestY = seg.ay + (seg.by - seg.ay) * frac;
    }
  }

  if (!bestSeg) {
    const fallback = getZoneSpawnPose('alpine', 0);
    return { ...fallback, nx: -Math.cos(fallback.heading), nz: Math.sin(fallback.heading), zoneId: 'alpine' };
  }

  return {
    x: bestX,
    y: bestY,
    z: bestZ,
    heading: Math.atan2(bestSeg.tx, bestSeg.tz),
    nx: bestSeg.nx,
    nz: bestSeg.nz,
    zoneId: bestSeg.zoneId,
  };
}

/**
 * Manually recovers a stuck/submerged vehicle in Open World onto the nearest
 * dry non-bridge road segment, avoiding collisions with nearby cars.
 */
export function recoverOpenWorldVehicle(
  racer: RacerState,
  allRacers: readonly RacerState[] = [],
  bypassCooldown = false,
): boolean {
  if (!bypassCooldown && (racer.recoveryCooldown ?? 0) > 0) {
    return false;
  }
  const nearest = findNearestOpenWorldRoadPose(racer.x, racer.z);
  const candidateOffsets = [0, 3.6, -3.6, 6.2, -6.2];
  let chosenX = nearest.x;
  let chosenZ = nearest.z;

  for (const lat of candidateOffsets) {
    const cx = nearest.x + nearest.nx * lat;
    const cz = nearest.z + nearest.nz * lat;
    let blocked = false;
    for (const other of allRacers) {
      if (other.id === racer.id) continue;
      if (Math.hypot(other.x - cx, other.z - cz) < CAR_RADIUS * 2.4) {
        blocked = true;
        break;
      }
    }
    if (!blocked) {
      chosenX = cx;
      chosenZ = cz;
      break;
    }
  }

  const surf = sampleOpenWorldSurface(chosenX, chosenZ);
  applyRecoveryPose(racer, {
    x: chosenX,
    y: surf.y,
    z: chosenZ,
    heading: nearest.heading,
  });
  racer.currentZone = surf.zoneId;
  return true;
}

export function stepOpenWorldVehicle(
  racer: RacerState,
  input: RaceInput,
  dt: number,
  _elapsedMs: number,
  weather: WeatherPreset = 'sunny',
): { dashed: boolean; boosted: boolean } {
  const clampedDt = Math.min(Math.max(dt, 0), 0.05);
  if (clampedDt <= 0) return { dashed: false, boosted: false };

  const stats = getEffectiveStats(racer.car);
  let boosted = false;

  const preSurf = sampleOpenWorldSurface(racer.x, racer.z);
  const prevY = racer.y ?? preSurf.y;
  const airborne = prevY > preSurf.y + 0.35;

  if (preSurf.nearBoostPad && !airborne) {
    if (racer.boostTimer < BOOST_DURATION * 0.7) boosted = true;
    racer.boostTimer = BOOST_DURATION;
  }

  const desertWeight = getDesertSandstormWeight(racer.x, racer.z);
  const surface = classifyOpenWorldSurface(
    {
      onRoad: preSurf.onRoad,
      onBridge: preSurf.onBridge,
      terrainY: preSurf.terrainY,
      zoneId: preSurf.zoneId,
      desertWeight,
      waterY: OPEN_WORLD_WATER_Y,
    },
    weather,
  );
  const slopePitchRad = airborne ? 0 : getOpenWorldSlopePitch(racer.x, racer.z, racer.heading);

  const dyn = integrateVehicleDynamics(
    racer,
    input,
    stats,
    {
      surface,
      weather,
      slopePitchRad,
      airborne,
      onRoad: preSurf.onRoad || preSurf.onBridge,
      boostActive: racer.boostTimer > 0,
      allowDriving: true,
    },
    clampedDt,
    DASH_DURATION,
    DASH_COOLDOWN,
  );

  const prevX = racer.x;
  const prevZ = racer.z;
  racer.x += racer.vx * clampedDt;
  racer.z += racer.vz * clampedDt;

  const limit = OPEN_WORLD_PLAYABLE_HALF - CAR_RADIUS;
  if (racer.x > limit) {
    racer.x = limit;
    if (racer.vx > 0) racer.vx *= -0.55;
  } else if (racer.x < -limit) {
    racer.x = -limit;
    if (racer.vx < 0) racer.vx *= -0.55;
  }
  if (racer.z > limit) {
    racer.z = limit;
    if (racer.vz > 0) racer.vz *= -0.55;
  } else if (racer.z < -limit) {
    racer.z = -limit;
    if (racer.vz < 0) racer.vz *= -0.55;
  }

  const postSurf = sampleOpenWorldSurface(racer.x, racer.z);
  let nextVy = (racer.vy ?? 0) - 22.0 * clampedDt;
  let nextY = prevY + nextVy * clampedDt;

  if (
    preSurf.activeRamp?.kind === 'jump' &&
    !postSurf.activeRamp &&
    Math.abs(racer.speed) > 16
  ) {
    nextVy = Math.max(
      nextVy,
      Math.min(15.5, (Math.abs(racer.speed) / 52) * preSurf.activeRamp.launchSpeedY),
    );
    nextY = Math.max(nextY, prevY + 0.15);
  }

  if (nextY <= postSurf.y) {
    // Landing compression impulse into suspension heave
    if (nextVy < -3.5) {
      racer.suspensionVelY = Math.max(-2.5, (racer.suspensionVelY ?? 0) + nextVy * 0.14);
    }
    nextY = postSurf.y;
    nextVy = 0;
  }

  racer.y = nextY;
  racer.vy = nextVy;
  racer.currentZone = postSurf.zoneId;

  const movedMeters = Math.hypot(racer.x - prevX, racer.z - prevZ);
  racer.distanceKm = (racer.distanceKm ?? 0) + movedMeters / 1000;
  racer.totalProgress = racer.distanceKm + racer.ramHits * 0.25;

  return { dashed: dyn.dashed, boosted: boosted || dyn.nitroTriggered };
}

export function computeOpenWorldBotInput(
  bot: RacerState,
  allRacers: RacerState[],
  botIdx: number,
): RaceInput {
  const routeId = botIdx % 6;
  let targetX = 0;
  let targetZ = 0;

  if (routeId < 5) {
    const circuit = OPEN_WORLD_CIRCUITS[routeId];
    const samples = circuit.samples;
    let nearestIdx = 0;
    let bestD2 = Infinity;
    for (let i = 0; i < samples.length; i++) {
      const dx = samples[i].x - bot.x;
      const dz = samples[i].z - bot.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        nearestIdx = i;
      }
    }
    const lookIdx = (nearestIdx + 5) % samples.length;
    const laneOffset = ((botIdx % 3) - 1) * 3.0;
    const s = samples[lookIdx];
    targetX = s.x + s.nx * laneOffset;
    targetZ = s.z + s.nz * laneOffset;
  } else {
    const hw = OPEN_WORLD_HIGHWAYS[(Math.floor(Date.now() / 16000) + botIdx) % OPEN_WORLD_HIGHWAYS.length];
    const samples = hw.samples;
    let nearestIdx = 0;
    let bestD2 = Infinity;
    for (let i = 0; i < samples.length; i++) {
      const dx = samples[i].x - bot.x;
      const dz = samples[i].z - bot.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        nearestIdx = i;
      }
    }
    const lookIdx = Math.min(samples.length - 1, nearestIdx + 6);
    const s = samples[lookIdx];
    targetX = s.x;
    targetZ = s.z;
  }

  const desiredHeading = Math.atan2(targetX - bot.x, targetZ - bot.z);
  let angleDiff = desiredHeading - bot.heading;
  while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
  while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;

  const steer = Math.max(-1, Math.min(1, -angleDiff * 1.85));
  const sharpTurn = Math.abs(angleDiff) > 0.72 && bot.speed > 36;

  let dash: -1 | 0 | 1 = 0;
  if (bot.dashCooldown <= 0 && bot.speed > 18) {
    const rightX = -Math.cos(bot.heading);
    const rightZ = Math.sin(bot.heading);
    for (const other of allRacers) {
      if (other.id === bot.id) continue;
      const dx = other.x - bot.x;
      const dz = other.z - bot.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 1.8 && dist < 4.5) {
        const sideDot = dx * rightX + dz * rightZ;
        if (Math.abs(sideDot) > 1.3) {
          dash = sideDot > 0 ? 1 : -1;
          break;
        }
      }
    }
  }

  return {
    throttle: sharpTurn ? 0.58 : 0.92,
    brake: sharpTurn ? 0.2 : 0,
    steer,
    dash,
  };
}

export interface OpenWorldMinimapData {
  size: number;
  circuits: Array<{ id: TrackTheme; color: string; label: string; d: string; cx: number; cy: number }>;
  highways: string[];
  coastlinePath: string;
  riverPaths: string[];
  toSvg: (wx: number, wz: number) => { x: number; y: number };
}

let cachedMinimapData: OpenWorldMinimapData | null = null;

export function getOpenWorldMinimapData(): OpenWorldMinimapData {
  if (cachedMinimapData) return cachedMinimapData;

  const size = 128;
  const pad = 8;
  const scale = (size - pad * 2) / OPEN_WORLD_SIZE;
  const toSvg = (wx: number, wz: number) => ({
    x: size * 0.5 + wx * scale,
    y: size * 0.5 + wz * scale,
  });

  const circuits = OPEN_WORLD_CIRCUITS.map(({ zone, samples }) => {
    const pts: string[] = [];
    for (let i = 0; i < samples.length; i += 4) {
      const pt = toSvg(samples[i].x, samples[i].z);
      pts.push(`${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`);
    }
    const center = toSvg(zone.centerX, zone.centerZ);
    return {
      id: zone.id,
      color: zone.accentColor,
      label: zone.shortLabel,
      d: `${pts.join(' ')} Z`,
      cx: center.x,
      cy: center.y,
    };
  });

  const highways = OPEN_WORLD_HIGHWAYS.map(({ samples }) => {
    const pts: string[] = [];
    for (let i = 0; i < samples.length; i += 6) {
      const pt = toSvg(samples[i].x, samples[i].z);
      pts.push(`${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`);
    }
    const last = toSvg(samples[samples.length - 1].x, samples[samples.length - 1].z);
    pts.push(`L${last.x.toFixed(1)},${last.y.toFixed(1)}`);
    return pts.join(' ');
  });

  // Ocean polygon along East & South shoreline for crisp geographic radar look
  const shorePts: string[] = [];
  for (let z = -3450; z <= 2400; z += 350) {
    const pt = toSvg(getEastCoastShoreX(z), z);
    shorePts.push(`${shorePts.length === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`);
  }
  for (let x = 2350; x >= -3450; x -= 350) {
    const pt = toSvg(x, getSouthCoastShoreZ(x));
    shorePts.push(`L${pt.x.toFixed(1)},${pt.y.toFixed(1)}`);
  }
  const swCorner = toSvg(-3450, 3450);
  const seCorner = toSvg(3450, 3450);
  const neCorner = toSvg(3450, -3450);
  shorePts.push(
    `L${swCorner.x.toFixed(1)},${swCorner.y.toFixed(1)}`,
    `L${seCorner.x.toFixed(1)},${seCorner.y.toFixed(1)}`,
    `L${neCorner.x.toFixed(1)},${neCorner.y.toFixed(1)} Z`,
  );

  const riverPaths = OPEN_WORLD_WATER_CHANNELS.map((ch) =>
    ch.points
      .map((p, idx) => {
        const s = toSvg(p.x, p.z);
        return `${idx === 0 ? 'M' : 'L'}${s.x.toFixed(1)},${s.y.toFixed(1)}`;
      })
      .join(' '),
  );

  cachedMinimapData = {
    size,
    circuits,
    highways,
    coastlinePath: shorePts.join(' '),
    riverPaths,
    toSvg,
  };
  return cachedMinimapData;
}
