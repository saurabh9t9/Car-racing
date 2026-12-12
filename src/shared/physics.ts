import { DEFAULT_MODEL_ID, getCarModelSpec } from './carCatalog';
import { clampNum } from './propColliders';
import { classifyCircuitSurface } from './surfacePhysics';
import {
  getTrackSlopePitch,
  projectOntoTrack,
  sampleTrackAt,
  sampleTrackSurfaceElevation,
} from './trackMath';
import {
  applyRecoveryPose,
  integrateVehicleDynamics,
  NITRO_MAX,
} from './vehicleDynamics';
import type {
  BodyKitId,
  ChassisId,
  CompiledTrack,
  DecalPatternId,
  HitEvent,
  PaintFinish,
  RaceInput,
  RacerState,
  TaillightTintId,
  TireStyleId,
  VehicleConfig,
  VehicleStats,
  WeatherPreset,
  WheelId,
  WingId,
  WorldOBB,
} from './types';

export const STAT_BUDGET = 24;
export const CAR_RADIUS = 1.45;
export const TRACK_BARRIER_OFFSET = 4.35;
export const TRACK_BARRIER_INNER_FACE_OFFSET = TRACK_BARRIER_OFFSET - 0.18;
export const DASH_DURATION = 0.22;
export const DASH_COOLDOWN = 1.45;
export const BOOST_DURATION = 1.15;

export interface OnlineInputFrame {
  sequence: number;
  input: RaceInput;
  dt: number;
}

export interface OnlineVisualCorrection {
  x: number;
  z: number;
  heading: number;
}

export const DEFAULT_CAR_CONFIG: VehicleConfig = {
  modelId: DEFAULT_MODEL_ID,
  chassis: 'coupe',
  wing: 'gt_wing',
  wheels: 'alloy_5',
  primaryColor: '#e2e8f0',
  accentColor: '#ef4444',
  finish: 'metallic',
  stats: {
    speed: 6,
    accel: 6,
    handling: 6,
    ram: 6,
  },
};

export const CHASSIS_MODIFIERS: Record<ChassisId, Partial<VehicleStats>> = {
  coupe: { speed: 0, accel: 1, handling: 1, ram: 0 },
  bruiser: { speed: -1, accel: 0, handling: -1, ram: 3 },
  wedge: { speed: 2, accel: 1, handling: 0, ram: -1 },
};

const ALLOWED_WINGS = new Set<WingId>([
  'none',
  'stock',
  'ducktail',
  'gt_wing',
  'twin_fin',
  'swan_neck',
  'carbon_blade',
]);
const ALLOWED_WHEELS = new Set<WheelId>([
  'stock',
  'alloy_5',
  'aero_disc',
  'deep_dish',
  'mesh_10',
  'split_6',
  'turbine',
  'centerlock',
]);
const ALLOWED_FINISHES = new Set<PaintFinish>([
  'metallic',
  'matte',
  'gloss',
  'satin',
  'pearl',
  'chrome',
]);
const ALLOWED_TIRE_STYLES = new Set<TireStyleId>([
  'street',
  'semi_slick',
  'racing_slick',
  'whitewall',
  'yellow_letter',
]);
const ALLOWED_BODY_KITS = new Set<BodyKitId>([
  'stock',
  'street_splitter',
  'gt_aero',
  'widebody',
  'track_diffuser',
]);
const ALLOWED_DECALS = new Set<DecalPatternId>([
  'none',
  'center_stripe',
  'dual_stripe',
  'side_flash',
  'rally_blocks',
  'number_roundel',
  'sunset_fade',
]);
const ALLOWED_TAILLIGHT_TINTS = new Set<TaillightTintId>(['stock', 'smoked', 'clear']);

export function sanitizeVehicleConfig(raw: unknown): VehicleConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const rawModelId = typeof r.modelId === 'string' ? r.modelId.trim().slice(0, 64) : '';
  const modelSpec = rawModelId ? getCarModelSpec(rawModelId) : undefined;

  const chassis: ChassisId = modelSpec
    ? modelSpec.chassis
    : r.chassis === 'coupe' || r.chassis === 'bruiser' || r.chassis === 'wedge'
      ? r.chassis
      : 'coupe';
  const wing: WingId =
    typeof r.wing === 'string' && ALLOWED_WINGS.has(r.wing as WingId)
      ? (r.wing as WingId)
      : 'gt_wing';
  const wheels: WheelId =
    typeof r.wheels === 'string' && ALLOWED_WHEELS.has(r.wheels as WheelId)
      ? (r.wheels as WheelId)
      : 'alloy_5';
  const finish: PaintFinish =
    typeof r.finish === 'string' && ALLOWED_FINISHES.has(r.finish as PaintFinish)
      ? (r.finish as PaintFinish)
      : 'metallic';
  const tireStyle: TireStyleId =
    typeof r.tireStyle === 'string' && ALLOWED_TIRE_STYLES.has(r.tireStyle as TireStyleId)
      ? (r.tireStyle as TireStyleId)
      : 'street';
  const bodyKit: BodyKitId =
    typeof r.bodyKit === 'string' && ALLOWED_BODY_KITS.has(r.bodyKit as BodyKitId)
      ? (r.bodyKit as BodyKitId)
      : 'stock';
  const decalPattern: DecalPatternId =
    typeof r.decalPattern === 'string' && ALLOWED_DECALS.has(r.decalPattern as DecalPatternId)
      ? (r.decalPattern as DecalPatternId)
      : 'none';
  const taillightTint: TaillightTintId =
    typeof r.taillightTint === 'string' &&
    ALLOWED_TAILLIGHT_TINTS.has(r.taillightTint as TaillightTintId)
      ? (r.taillightTint as TaillightTintId)
      : 'stock';

  const hexColor = (v: unknown, fb: string) =>
    typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : fb;
  const racingNumber =
    typeof r.racingNumber === 'string' && /^[0-9]{1,2}$/.test(r.racingNumber.trim())
      ? r.racingNumber.trim()
      : '07';

  const clampStat = (v: unknown) => {
    const num = Number(v);
    if (!Number.isFinite(num)) return 6;
    return Math.max(1, Math.min(10, Math.round(num)));
  };
  const statsRaw = (r.stats && typeof r.stats === 'object' ? r.stats : {}) as Record<string, unknown>;
  const stats: VehicleStats = {
    speed: clampStat(statsRaw.speed),
    accel: clampStat(statsRaw.accel),
    handling: clampStat(statsRaw.handling),
    ram: clampStat(statsRaw.ram),
  };

  let total = stats.speed + stats.accel + stats.handling + stats.ram;
  if (total > STAT_BUDGET) {
    const keys: Array<keyof VehicleStats> = ['speed', 'accel', 'handling', 'ram'];
    while (total > STAT_BUDGET) {
      let reduced = false;
      for (const k of keys) {
        if (total <= STAT_BUDGET) break;
        if (stats[k] > 1) {
          stats[k] -= 1;
          total -= 1;
          reduced = true;
        }
      }
      if (!reduced) break;
    }
  }

  return {
    modelId: modelSpec ? modelSpec.id : DEFAULT_MODEL_ID,
    chassis,
    wing,
    wheels,
    primaryColor: hexColor(r.primaryColor, modelSpec?.primaryColor ?? DEFAULT_CAR_CONFIG.primaryColor),
    secondaryColor: hexColor(r.secondaryColor, '#1e293b'),
    accentColor: hexColor(r.accentColor, modelSpec?.accentColor ?? DEFAULT_CAR_CONFIG.accentColor),
    finish,
    rimColor: hexColor(r.rimColor, '#d4d8e1'),
    caliperColor: hexColor(r.caliperColor, '#ef4444'),
    tireStyle,
    bodyKit,
    decalPattern,
    decalColor: hexColor(r.decalColor, '#f8fafc'),
    racingNumber,
    headlightColor: hexColor(r.headlightColor, '#f8fafc'),
    taillightTint,
    underglowEnabled: Boolean(r.underglowEnabled),
    underglowColor: hexColor(r.underglowColor, '#38bdf8'),
    stats,
  };
}

export function getEffectiveStats(car: VehicleConfig): {
  maxSpeed: number;     // m/s
  accelForce: number;   // m/s^2
  turnRate: number;     // rad/s
  ramForce: number;     // impulse m/s
  lateralGrip: number;
} {
  const modelSpec = getCarModelSpec(car.modelId);
  const mod = modelSpec ? modelSpec.modifiers : CHASSIS_MODIFIERS[car.chassis];
  const spd = Math.max(1, Math.min(13, car.stats.speed + (mod.speed ?? 0)));
  const acc = Math.max(1, Math.min(13, car.stats.accel + (mod.accel ?? 0)));
  const hnd = Math.max(1, Math.min(13, car.stats.handling + (mod.handling ?? 0)));
  const ram = Math.max(1, Math.min(14, car.stats.ram + (mod.ram ?? 0)));
  const dashBonus = modelSpec?.dashPowerBonus ?? 0;

  return {
    maxSpeed: 42 + spd * 2.4,         // 44.4 .. 73.2 m/s (~160 .. 264 km/h)
    accelForce: 20 + acc * 2.2,       // 22.2 .. 48.6 m/s^2
    turnRate: 2.0 + hnd * 0.16,       // 2.16 .. 4.08 rad/s
    ramForce: 16 + ram * 1.9 + dashBonus, // distinct per-model ram knockback
    lateralGrip: 6.2 + hnd * 0.55,
  };
}

export type CarTier = 'B' | 'A' | 'A+' | 'S' | 'S+';

export interface CarPerformanceSummary {
  tier: CarTier;
  rating: number;
  topSpeedKmh: number;
  zeroToHundredSec: number;
  handlingRatio: number; // 0 (grip) .. 1 (agile/drift)
  ramKn: number;
}

export function getCarPerformanceSummary(car: VehicleConfig): CarPerformanceSummary {
  const eff = getEffectiveStats(car);
  const speedNorm = Math.max(0, Math.min(1, (eff.maxSpeed - 44.4) / 28.8));
  const accelNorm = Math.max(0, Math.min(1, (eff.accelForce - 22.2) / 26.4));
  const handleNorm = Math.max(0, Math.min(1, (eff.turnRate - 2.16) / 1.92));
  const ramNorm = Math.max(0, Math.min(1, (eff.ramForce - 17.9) / 28.0));

  const rating = Math.round(
    240 + (speedNorm * 0.40 + accelNorm * 0.28 + handleNorm * 0.22 + ramNorm * 0.14) * 165,
  );

  let tier: CarTier = 'B';
  if (rating >= 332) tier = 'S+';
  else if (rating >= 324) tier = 'S';
  else if (rating >= 316) tier = 'A+';
  else if (rating >= 295) tier = 'A';

  return {
    tier,
    rating,
    topSpeedKmh: Math.round(eff.maxSpeed * 3.6),
    zeroToHundredSec: Number(((100 / 3.6 / eff.accelForce) * 3.2).toFixed(1)),
    handlingRatio: Math.max(0, Math.min(1, handleNorm)),
    ramKn: Number(eff.ramForce.toFixed(1)),
  };
}

export function createGridRacers(
  entries: Array<{ id: string; name: string; isBot: boolean; car: VehicleConfig; ready?: boolean }>,
  track: CompiledTrack,
): RacerState[] {
  const startT = 0.985; // Just behind start/finish line
  return entries.map((entry, idx) => {
    const row = Math.floor(idx / 2);
    const col = idx % 2 === 0 ? -1 : 1;
    const t = ((startT - row * 0.012) % 1 + 1) % 1;
    const sample = sampleTrackAt(track, t);
    const lateral = col * Math.min(3.4, track.def.roadWidth * 0.22);
    const heading = Math.atan2(sample.tx, sample.tz);

    return {
      id: entry.id,
      name: entry.name,
      isBot: entry.isBot,
      isConnected: true,
      ready: entry.ready ?? true,
      car: entry.car,
      x: sample.x + sample.nx * lateral,
      z: sample.z + sample.nz * lateral,
      vx: 0,
      vz: 0,
      heading,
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
      lap: 1,
      checkpoint: 0,
      trackT: t,
      totalProgress: t - 1, // slightly negative before crossing start line
      finished: false,
      finishTimeMs: null,
      bestLapMs: null,
      lapStartMs: 0,
      ramHits: 0,
      position: idx + 1,
    };
  });
}

/**
 * Advances a single vehicle by dt seconds using the shared realistic arcade-sim
 * dynamics model, surface classification (zero artificial off-road speed caps),
 * boost pads, wider run-off containment, and lap/checkpoint progression.
 */
export function stepVehicle(
  racer: RacerState,
  input: RaceInput,
  track: CompiledTrack,
  dt: number,
  elapsedMs: number,
  totalLaps: number,
  weather: WeatherPreset = 'sunny',
): { dashed: boolean; boosted: boolean; lapCompleted: boolean; wallImpact: number } {
  const clampedDt = Math.min(Math.max(dt, 0), 0.05);
  if (clampedDt <= 0) return { dashed: false, boosted: false, lapCompleted: false, wallImpact: 0 };

  const stats = getEffectiveStats(racer.car);
  let boosted = false;
  let lapCompleted = false;
  let wallImpact = 0;

  // Track surface & road width check
  const proj = projectOntoTrack(racer.x, racer.z, track, racer.trackT);
  const halfRoad = track.def.roadWidth * 0.5;
  const absLat = Math.abs(proj.lateralOffset);
  const onRoad = absLat <= halfRoad + 0.45;

  // Boost pad detection
  if (onRoad && !racer.finished) {
    for (const padT of track.def.boostPads) {
      const diff = Math.abs(proj.t - padT);
      const wrapDiff = Math.min(diff, 1 - diff);
      if (wrapDiff * track.totalLength < 6.5 && absLat < halfRoad * 0.65) {
        if (racer.boostTimer < BOOST_DURATION * 0.7) {
          boosted = true;
        }
        racer.boostTimer = BOOST_DURATION;
      }
    }
  }

  const surface = classifyCircuitSurface(
    onRoad,
    track.def.theme,
    weather,
    track.def.builderEnvironment?.biome,
  );
  const slopePitchRad = getTrackSlopePitch(racer.x, racer.z, racer.heading, track, proj.t);

  const dyn = integrateVehicleDynamics(
    racer,
    input,
    stats,
    {
      surface,
      weather,
      slopePitchRad,
      airborne: false,
      onRoad,
      boostActive: racer.boostTimer > 0,
      allowDriving: !racer.finished,
    },
    clampedDt,
    DASH_DURATION,
    DASH_COOLDOWN,
  );

  racer.x += racer.vx * clampedDt;
  racer.z += racer.vz * clampedDt;

  // Hard physical collision with the rendered concrete/Armco track fence (exact OBB extent against inner face)
  const postProj = projectOntoTrack(racer.x, racer.z, track, proj.t);
  const wallNx = postProj.sample.nx;
  const wallNz = postProj.sample.nz;
  const wallTx = postProj.sample.tx;
  const wallTz = postProj.sample.tz;
  const fwdX = Math.sin(racer.heading);
  const fwdZ = Math.cos(racer.heading);
  const fwdDotN = Math.abs(fwdX * wallNx + fwdZ * wallNz);
  const rightDotN = Math.sqrt(Math.max(0, 1 - fwdDotN * fwdDotN));
  const carHalfLength = 2.12;
  const carHalfWidth = 1.04;
  const projectedHalfExtent = fwdDotN * carHalfLength + rightDotN * carHalfWidth;
  const barrierLimit = Math.max(
    halfRoad + 0.35,
    halfRoad + TRACK_BARRIER_INNER_FACE_OFFSET - projectedHalfExtent,
  );

  if (Math.abs(postProj.lateralOffset) > barrierLimit) {
    const sign = Math.sign(postProj.lateralOffset) || 1;
    // Clamp strictly inside the hard concrete/Armco inner face so chassis & bumpers never penetrate
    racer.x = postProj.sample.x + wallNx * sign * barrierLimit;
    racer.z = postProj.sample.z + wallNz * sign * barrierLimit;

    // Decompose velocity into outward normal & along-wall tangent
    const vn = racer.vx * wallNx + racer.vz * wallNz;
    const vt = racer.vx * wallTx + racer.vz * wallTz;
    const outwardSpeed = vn * sign;

    if (outwardSpeed > 0) {
      // Solid elastic-inelastic rebound back inward off the barrier
      const restitution = outwardSpeed > 14 ? 0.38 : 0.28;
      const reboundInward = Math.min(11.5, Math.max(1.4, outwardSpeed * restitution));
      const newVn = -sign * reboundInward;

      // Tangential scraping friction proportional to normal impact force
      const impactRatio = Math.min(1, outwardSpeed / 30);
      const tangentRetention = Math.max(0.42, 1 - impactRatio * 0.48);
      const newVt = vt * tangentRetention;

      racer.vx = wallTx * newVt + wallNx * newVn;
      racer.vz = wallTz * newVt + wallNz * newVn;

      // Deflect vehicle nose cleanly away from the wall on oblique/head-on hits
      const desiredSign = vt >= -1.5 ? 1 : -1;
      const wallHeading = Math.atan2(wallTx * desiredSign, wallTz * desiredSign);
      let headingDiff = wallHeading - racer.heading;
      while (headingDiff > Math.PI) headingDiff -= Math.PI * 2;
      while (headingDiff < -Math.PI) headingDiff += Math.PI * 2;
      const deflectWeight = Math.min(0.45, 0.12 + impactRatio * 0.32);
      racer.heading += headingDiff * deflectWeight;
      racer.yawRate = (racer.yawRate ?? 0) * 0.25;

      const postFwdX = Math.sin(racer.heading);
      const postFwdZ = Math.cos(racer.heading);
      racer.speed = racer.vx * postFwdX + racer.vz * postFwdZ;

      if (outwardSpeed > 3.5) {
        wallImpact = Math.max(0.2, Math.min(1.0, (outwardSpeed - 2.5) / 22));
      }
    } else {
      // Scraping flush along the fence: apply gentle rail friction without sticking
      racer.vx *= 0.96;
      racer.vz *= 0.96;
      racer.speed = racer.vx * fwdX + racer.vz * fwdZ;
    }
  }

  // Checkpoint & Lap Progression
  const prevT = racer.trackT;
  const currT = postProj.t;
  racer.trackT = currT;

  // Checkpoints at 0.25, 0.50, 0.75
  if (racer.checkpoint === 0 && currT >= 0.20 && currT < 0.45) {
    racer.checkpoint = 1;
  } else if (racer.checkpoint === 1 && currT >= 0.45 && currT < 0.70) {
    racer.checkpoint = 2;
  } else if (racer.checkpoint === 2 && currT >= 0.70 && currT < 0.95) {
    racer.checkpoint = 3;
  }

  // Crossing start/finish line forward (from >0.82 to <0.18)
  if (prevT > 0.82 && currT < 0.18) {
    if (racer.checkpoint >= 3) {
      const lapDuration = Math.max(1000, elapsedMs - racer.lapStartMs);
      if (racer.bestLapMs === null || lapDuration < racer.bestLapMs) {
        racer.bestLapMs = lapDuration;
      }
      racer.lapStartMs = elapsedMs;
      racer.checkpoint = 0;
      lapCompleted = true;

      if (racer.lap >= totalLaps && !racer.finished) {
        racer.finished = true;
        racer.finishTimeMs = elapsedMs;
      } else if (!racer.finished) {
        racer.lap += 1;
      }
    } else if (racer.totalProgress < 0) {
      // Initial start-line crossing right after launch
      racer.lapStartMs = elapsedMs;
    }
  }

  // Continuous progress for ranking
  if (racer.finished) {
    racer.totalProgress = totalLaps + 100 - (racer.finishTimeMs ?? elapsedMs) * 1e-6;
  } else {
    // Handle pre-start behind line (lap=1, checkpoint=0, currT > 0.82 -> slightly negative)
    const effectiveT = racer.checkpoint === 0 && currT > 0.82 ? currT - 1 : currT;
    racer.totalProgress = (racer.lap - 1) + effectiveT;
  }

  return { dashed: dyn.dashed, boosted: boosted || dyn.nitroTriggered, lapCompleted, wallImpact };
}

/**
 * Manually recovers a stuck/off-track vehicle back onto the nearest clear
 * centerline spot on the circuit, upright and aligned with traffic flow.
 * Enforces cooldown to prevent exploitation. Never runs automatically on off-track driving.
 */
export function recoverCircuitVehicle(
  racer: RacerState,
  track: CompiledTrack,
  allRacers: readonly RacerState[] = [],
  placedPropBoxes: readonly WorldOBB[] = [],
  bypassCooldown = false,
): boolean {
  if (!bypassCooldown && (racer.recoveryCooldown ?? 0) > 0) {
    return false;
  }
  const proj = projectOntoTrack(racer.x, racer.z, track, racer.trackT);
  const sample = proj.sample;
  const maxLat = Math.max(2.5, track.def.roadWidth * 0.36);
  const candidateOffsets = [0, 3.4, -3.4, 5.8, -5.8].filter((o) => Math.abs(o) <= maxLat + 0.5);
  const carY = sampleTrackSurfaceElevation(sample.x, sample.z, track, proj.t);

  let chosenX = sample.x;
  let chosenZ = sample.z;

  for (const lat of candidateOffsets) {
    const cx = sample.x + sample.nx * lat;
    const cz = sample.z + sample.nz * lat;

    // Check clearance against other cars
    let blocked = false;
    for (const other of allRacers) {
      if (other.id === racer.id) continue;
      if (Math.hypot(other.x - cx, other.z - cz) < CAR_RADIUS * 2.4) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;

    // Check clearance against solid track obstacles
    if (track.def.obstacles) {
      for (const obs of track.def.obstacles) {
        if (obs.kind === 'cone_cluster') continue;
        const os = sampleTrackAt(track, obs.t);
        const ox = os.x + os.nx * obs.lateral;
        const oz = os.z + os.nz * obs.lateral;
        if (Math.hypot(ox - cx, oz - cz) < CAR_RADIUS + 2.2) {
          blocked = true;
          break;
        }
      }
    }
    if (blocked) continue;

    // Check clearance against Track Builder solid props
    for (const box of placedPropBoxes) {
      if (box.minY > carY + 1.55 || box.maxY < carY - 0.5) continue;
      const dx = cx - box.cx;
      const dz = cz - box.cz;
      const lx = dx * box.cosY - dz * box.sinY;
      const lz = dx * box.sinY + dz * box.cosY;
      if (Math.abs(lx) < box.halfW + CAR_RADIUS + 0.5 && Math.abs(lz) < box.halfD + CAR_RADIUS + 0.5) {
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

  applyRecoveryPose(racer, {
    x: chosenX,
    z: chosenZ,
    heading: Math.atan2(sample.tx, sample.tz),
    trackT: proj.t,
  });
  return true;
}

export function reconcileRacerFromServer(
  predictedRacer: RacerState,
  authoritativeRacer: RacerState,
  acknowledgedSequence: number,
  pendingInputs: OnlineInputFrame[],
  track: CompiledTrack,
  elapsedMs: number,
  totalLaps: number,
  visualCorrection: OnlineVisualCorrection,
  weather: WeatherPreset = 'sunny',
): {
  pendingInputs: OnlineInputFrame[];
  elapsedMs: number;
  visualCorrection: OnlineVisualCorrection;
} {
  const unacknowledgedInputs = pendingInputs.filter(
    (frame) => frame.sequence > acknowledgedSequence,
  );
  const renderedX = predictedRacer.x + visualCorrection.x;
  const renderedZ = predictedRacer.z + visualCorrection.z;
  const renderedHeading = predictedRacer.heading + visualCorrection.heading;
  Object.assign(predictedRacer, authoritativeRacer);

  let replayElapsedMs = elapsedMs;
  for (const frame of unacknowledgedInputs) {
    replayElapsedMs += frame.dt * 1000;
    stepVehicle(predictedRacer, frame.input, track, frame.dt, replayElapsedMs, totalLaps, weather);
  }

  const headingDelta = renderedHeading - predictedRacer.heading;
  return {
    pendingInputs: unacknowledgedInputs,
    elapsedMs: replayElapsedMs,
    visualCorrection: {
      x: renderedX - predictedRacer.x,
      z: renderedZ - predictedRacer.z,
      heading: Math.atan2(Math.sin(headingDelta), Math.cos(headingDelta)),
    },
  };
}

/**
 * Resolves car-to-car collisions and applies heavy lateral ram knockback
 * when an attacker collides while dashing.
 */
export function resolveVehicleCollisions(racers: RacerState[], timestamp: number): HitEvent[] {
  const hits: HitEvent[] = [];
  const minDist = CAR_RADIUS * 2;
  const minDistSq = minDist * minDist;

  for (let i = 0; i < racers.length; i++) {
    for (let j = i + 1; j < racers.length; j++) {
      const a = racers[i];
      const b = racers[j];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const distSq = dx * dx + dz * dz;
      if (distSq >= minDistSq || distSq < 1e-6) continue;

      const dist = Math.sqrt(distSq);
      const nx = dx / dist;
      const nz = dz / dist;
      const overlap = minDist - dist;

      // Separate cars evenly
      a.x -= nx * overlap * 0.52;
      a.z -= nz * overlap * 0.52;
      b.x += nx * overlap * 0.52;
      b.z += nz * overlap * 0.52;

      const aDashing = a.dashTimer > 0;
      const bDashing = b.dashTimer > 0;

      if (aDashing && !bDashing) {
        const force = getEffectiveStats(a.car).ramForce;
        b.vx += nx * force;
        b.vz += nz * force;
        b.stunTimer = 0.28;
        a.vx -= nx * 3.5;
        a.vz -= nz * 3.5;
        a.ramHits += 1;
        hits.push({
          id: `${a.id}-${b.id}-${timestamp}`,
          attackerId: a.id,
          victimId: b.id,
          x: (a.x + b.x) * 0.5,
          z: (a.z + b.z) * 0.5,
          intensity: Math.min(1.5, force / 22),
          timestamp,
        });
      } else if (bDashing && !aDashing) {
        const force = getEffectiveStats(b.car).ramForce;
        a.vx -= nx * force;
        a.vz -= nz * force;
        a.stunTimer = 0.28;
        b.vx += nx * 3.5;
        b.vz += nz * 3.5;
        b.ramHits += 1;
        hits.push({
          id: `${b.id}-${a.id}-${timestamp}`,
          attackerId: b.id,
          victimId: a.id,
          x: (a.x + b.x) * 0.5,
          z: (a.z + b.z) * 0.5,
          intensity: Math.min(1.5, force / 22),
          timestamp,
        });
      } else {
        // Mutual elastic bump (both dashing or neither dashing)
        const rvx = b.vx - a.vx;
        const rvz = b.vz - a.vz;
        const velAlongNormal = rvx * nx + rvz * nz;
        if (velAlongNormal < 0) {
          const impulse = -(1 + 0.55) * velAlongNormal * 0.5;
          a.vx -= nx * impulse;
          a.vz -= nz * impulse;
          b.vx += nx * impulse;
          b.vz += nz * impulse;
          if (Math.abs(velAlongNormal) > 8 || (aDashing && bDashing)) {
            hits.push({
              id: `bump-${a.id}-${b.id}-${timestamp}`,
              attackerId: aDashing ? a.id : b.id,
              victimId: aDashing ? b.id : a.id,
              x: (a.x + b.x) * 0.5,
              z: (a.z + b.z) * 0.5,
              intensity: Math.min(1.2, Math.abs(velAlongNormal) / 14 + 0.35),
              timestamp,
            });
          }
        }
      }
    }
  }

  return hits;
}

export function updateStandings(racers: RacerState[]): void {
  const sorted = [...racers].sort((a, b) => b.totalProgress - a.totalProgress);
  sorted.forEach((r, index) => {
    r.position = index + 1;
  });
}

/**
 * Resolves racer collisions against track obstacles (solid barricades, tire stacks,
 * and breakable traffic cone clusters).
 */
export function resolveObstacleCollisions(
  racers: RacerState[],
  track: CompiledTrack,
  brokenUntilMap: Map<string, number>,
  nowMs: number,
): HitEvent[] {
  const obstacles = track.def.obstacles;
  if (!obstacles || obstacles.length === 0) return [];

  const hits: HitEvent[] = [];
  for (const obs of obstacles) {
    const brokenUntil = brokenUntilMap.get(obs.id) ?? 0;
    if (obs.kind === 'cone_cluster' && nowMs < brokenUntil) continue;

    const sample = sampleTrackAt(track, obs.t);
    const ox = sample.x + sample.nx * obs.lateral;
    const oz = sample.z + sample.nz * obs.lateral;
    const obsRadius = obs.kind === 'barricade' ? 1.55 : obs.kind === 'tire_stack' ? 1.35 : 1.15;
    const minDist = CAR_RADIUS + obsRadius;
    const minDistSq = minDist * minDist;

    for (const r of racers) {
      const dx = r.x - ox;
      const dz = r.z - oz;
      const distSq = dx * dx + dz * dz;
      if (distSq >= minDistSq) continue;

      if (obs.kind === 'cone_cluster') {
        brokenUntilMap.set(obs.id, nowMs + 6000);
        r.vx *= 0.94;
        r.vz *= 0.94;
        hits.push({
          id: `cone-${obs.id}-${r.id}-${nowMs}`,
          attackerId: 'obstacle',
          victimId: r.id,
          x: ox,
          z: oz,
          intensity: 0.45,
          kind: 'cone',
          obstacleId: obs.id,
          timestamp: nowMs,
        });
        break;
      }

      // Solid barrier / tire stack bounce
      const dist = Math.sqrt(distSq);
      const nx = dist > 1e-4 ? dx / dist : -sample.tx;
      const nz = dist > 1e-4 ? dz / dist : -sample.tz;
      const overlap = minDist - dist;
      r.x += nx * (overlap + 0.08);
      r.z += nz * (overlap + 0.08);

      const vn = r.vx * nx + r.vz * nz;
      const impactSpeed = Math.abs(vn);
      if (vn < 0) {
        const bounce = obs.kind === 'tire_stack' ? 1.55 : 1.4;
        r.vx -= nx * vn * bounce;
        r.vz -= nz * vn * bounce;
      }
      const scrub = obs.kind === 'tire_stack' ? 0.72 : 0.58;
      r.vx *= scrub;
      r.vz *= scrub;
      r.stunTimer = Math.max(r.stunTimer, 0.22);

      hits.push({
        id: `obs-${obs.id}-${r.id}-${nowMs}`,
        attackerId: 'obstacle',
        victimId: r.id,
        x: ox,
        z: oz,
        intensity: Math.max(0.55, Math.min(1.4, impactSpeed / 18)),
        kind: 'obstacle',
        obstacleId: obs.id,
        timestamp: nowMs,
      });
    }
  }

  return hits;
}

/**
 * Resolves solid collisions between racers and Track-Builder placed 3D props (using dual front/rear
 * bumper spheres against WorldOBBs and ignoring overhead arches above car roof height).
 */
export function resolvePlacedPropCollisions(
  racers: RacerState[],
  worldBoxes: WorldOBB[],
  track: CompiledTrack,
  nowMs: number,
): HitEvent[] {
  if (!worldBoxes || worldBoxes.length === 0) return [];

  const hits: HitEvent[] = [];
  const carRadius = 1.25;
  const bumperOffsets = [1.2, -1.2];

  for (const r of racers) {
    const carY = sampleTrackSurfaceElevation(r.x, r.z, track, r.trackT);
    const fwdX = Math.sin(r.heading);
    const fwdZ = Math.cos(r.heading);
    let maxImpactIntensity = 0;
    let impactX = r.x;
    let impactZ = r.z;

    for (let iter = 0; iter < 2; iter++) {
      for (const offset of bumperOffsets) {
        const sx = r.x + fwdX * offset;
        const sz = r.z + fwdZ * offset;

        for (const box of worldBoxes) {
          if (box.minY > carY + 1.55 || box.maxY < carY - 0.5) continue;

          const dx = sx - box.cx;
          const dz = sz - box.cz;
          const localX = dx * box.cosY - dz * box.sinY;
          const localZ = dx * box.sinY + dz * box.cosY;

          const clampedX = clampNum(localX, -box.halfW, box.halfW);
          const clampedZ = clampNum(localZ, -box.halfD, box.halfD);

          const diffX = localX - clampedX;
          const diffZ = localZ - clampedZ;
          const distSq = diffX * diffX + diffZ * diffZ;

          if (distSq < carRadius * carRadius) {
            let pushLocalX = 0;
            let pushLocalZ = 0;
            let normalLocalX = 0;
            let normalLocalZ = 0;

            if (distSq > 1e-6) {
              const dist = Math.sqrt(distSq);
              const pen = carRadius - dist;
              normalLocalX = diffX / dist;
              normalLocalZ = diffZ / dist;
              pushLocalX = normalLocalX * pen;
              pushLocalZ = normalLocalZ * pen;
            } else {
              const penX = box.halfW - Math.abs(localX) + carRadius;
              const penZ = box.halfD - Math.abs(localZ) + carRadius;
              if (penX < penZ) {
                normalLocalX = localX >= 0 ? 1 : -1;
                pushLocalX = normalLocalX * penX;
              } else {
                normalLocalZ = localZ >= 0 ? 1 : -1;
                pushLocalZ = normalLocalZ * penZ;
              }
            }

            const pushWorldX = pushLocalX * box.cosY + pushLocalZ * box.sinY;
            const pushWorldZ = -pushLocalX * box.sinY + pushLocalZ * box.cosY;
            const nx = normalLocalX * box.cosY + normalLocalZ * box.sinY;
            const nz = -normalLocalX * box.sinY + normalLocalZ * box.cosY;

            r.x += pushWorldX;
            r.z += pushWorldZ;

            const vn = r.vx * nx + r.vz * nz;
            if (vn < 0) {
              const impactSpeed = -vn;
              r.vx -= nx * vn * 1.38;
              r.vz -= nz * vn * 1.38;
              r.vx *= 0.8;
              r.vz *= 0.8;
              r.speed = r.vx * fwdX + r.vz * fwdZ;
              if (impactSpeed > 6) {
                r.stunTimer = Math.max(r.stunTimer, 0.16);
                const intensity = clampNum(impactSpeed / 18, 0.45, 1.35);
                if (intensity > maxImpactIntensity) {
                  maxImpactIntensity = intensity;
                  impactX = sx - nx * carRadius;
                  impactZ = sz - nz * carRadius;
                }
              }
            }
          }
        }
      }
    }

    if (maxImpactIntensity > 0) {
      hits.push({
        id: `prop-${r.id}-${nowMs}`,
        attackerId: 'prop',
        victimId: r.id,
        x: impactX,
        z: impactZ,
        intensity: maxImpactIntensity,
        kind: 'prop',
        timestamp: nowMs,
      });
    }
  }

  return hits;
}

/**
 * Computes steering, throttle, and opportunistic lateral ram dash for AI racers,
 * including obstacle avoidance around solid barricades and tire stacks.
 */
export function computeBotInput(
  bot: RacerState,
  allRacers: RacerState[],
  track: CompiledTrack,
  botIndex: number,
): RaceInput {
  if (bot.finished) {
    return { throttle: 0, brake: 1, steer: 0, dash: 0 };
  }

  // Look ahead along the spline based on current speed
  const lookAheadMeters = 18 + Math.max(0, bot.speed) * 0.45;
  const lookT = (bot.trackT + lookAheadMeters / track.totalLength) % 1;
  const targetSample = sampleTrackAt(track, lookT);

  // Subtle racing line lateral preference per bot, shifting away from solid obstacles ahead
  const laneSign = (botIndex % 3) - 1; // -1, 0, +1
  let laneOffset = laneSign * Math.min(2.6, track.def.roadWidth * 0.16);

  const obstacles = track.def.obstacles;
  if (obstacles && obstacles.length > 0) {
    const scanSpanT = 42 / track.totalLength;
    for (const obs of obstacles) {
      if (obs.kind === 'cone_cluster') continue;
      let dtAhead = obs.t - bot.trackT;
      if (dtAhead < 0) dtAhead += 1;
      if (dtAhead > 0 && dtAhead < scanSpanT && Math.abs(obs.lateral - laneOffset) < 3.6) {
        // Steer to the clearer side of the road
        laneOffset = obs.lateral >= 0
          ? -Math.min(4.8, track.def.roadWidth * 0.28)
          : Math.min(4.8, track.def.roadWidth * 0.28);
        break;
      }
    }
  }

  const tx = targetSample.x + targetSample.nx * laneOffset;
  const tz = targetSample.z + targetSample.nz * laneOffset;

  const desiredHeading = Math.atan2(tx - bot.x, tz - bot.z);
  let angleDiff = desiredHeading - bot.heading;
  while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
  while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;

  // Remember: steer = -1 turns left (+angleDiff), steer = +1 turns right (-angleDiff)
  const steer = Math.max(-1, Math.min(1, -angleDiff * 1.9));
  const sharpCorner = Math.abs(angleDiff) > 0.65 && bot.speed > 38;

  // Opportunistic lateral ram when a rival is beside the bot within 4.5m
  let dash: -1 | 0 | 1 = 0;
  if (bot.dashCooldown <= 0 && bot.speed > 18) {
    const rightX = -Math.cos(bot.heading);
    const rightZ = Math.sin(bot.heading);
    for (const other of allRacers) {
      if (other.id === bot.id) continue;
      const dx = other.x - bot.x;
      const dz = other.z - bot.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 1.8 && dist < 4.6) {
        const sideDot = dx * rightX + dz * rightZ;
        if (Math.abs(sideDot) > 1.3) {
          dash = sideDot > 0 ? 1 : -1;
          break;
        }
      }
    }
  }

  return {
    throttle: sharpCorner ? 0.55 : 0.96,
    brake: sharpCorner ? 0.25 : 0,
    steer,
    dash,
  };
}
