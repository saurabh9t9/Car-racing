import { getCarModelSpec, type CarModelSpec } from './carCatalog';
import { getSurfaceProfile } from './surfacePhysics';
import type {
  RaceInput,
  RacerState,
  SurfaceType,
  VehicleClassId,
  VehicleConfig,
  WeatherPreset,
} from './types';
import { resolveWeatherHandling } from './weather';

export const FIXED_PHYSICS_DT = 1 / 60;
export const MAX_FRAME_DT = 0.1;
export const MAX_SUBSTEPS_PER_FRAME = 5;
export const RECOVERY_COOLDOWN_SEC = 4.0;
export const RECOVERY_GHOST_SEC = 1.8;

export const NITRO_MAX = 100;
export const NITRO_DURATION_SEC = 3.2;
export const NITRO_COOLDOWN_SEC = 7.0;
export const NITRO_DRAIN_PER_SEC = NITRO_MAX / NITRO_DURATION_SEC;
export const NITRO_PASSIVE_REGEN_PER_SEC = NITRO_MAX / NITRO_COOLDOWN_SEC;
export const NITRO_DRIFT_REGEN_PER_SEC = NITRO_PASSIVE_REGEN_PER_SEC * 0.4;

const GRAVITY = 9.81;
const AIR_DENSITY = 1.225;

export interface FixedStepAccumulator {
  accumulator: number;
  alpha: number;
}

export function createFixedStepAccumulator(): FixedStepAccumulator {
  return { accumulator: 0, alpha: 0 };
}

/**
 * Advances a fixed-timestep simulation loop safely with bounded delta-time accumulation.
 * Handles temporary FPS drops without spiral-of-death or frame-rate-dependent drift.
 */
export function advanceFixedTimestep(
  state: FixedStepAccumulator,
  rawDt: number,
  stepFn: (fixedDt: number) => void,
  fixedDt = FIXED_PHYSICS_DT,
  maxFrameDt = MAX_FRAME_DT,
  maxSubsteps = MAX_SUBSTEPS_PER_FRAME,
): number {
  if (!Number.isFinite(rawDt) || rawDt <= 0) return 0;
  const clampedDt = Math.min(rawDt, maxFrameDt);
  state.accumulator += clampedDt;

  let steps = 0;
  while (state.accumulator >= fixedDt - 1e-9 && steps < maxSubsteps) {
    stepFn(fixedDt);
    state.accumulator = Math.max(0, state.accumulator - fixedDt);
    steps += 1;
  }

  // Prevent unbounded accumulator backlog after extreme stalls
  if (steps === maxSubsteps && state.accumulator > fixedDt) {
    state.accumulator = fixedDt * 0.5;
  }

  state.alpha = Math.max(0, Math.min(1, state.accumulator / fixedDt));
  return steps;
}

export interface VehiclePhysicsProfile {
  vehicleClass: VehicleClassId;
  massKg: number;
  yawInertia: number;
  peakPowerHp: number;
  peakTorqueNm: number;
  redlineRpm: number;
  idleRpm: number;
  gearCount: number;
  gearRatios: readonly number[];
  finalDrive: number;
  drivetrain: 'FR' | 'MR' | 'AWD';
  wheelbase: number;
  trackWidth: number;
  wheelRadius: number;
  cgHeight: number;
  /** Aerodynamic drag area (Cd * A) in m^2 */
  dragArea: number;
  /** Aerodynamic downforce factor (Cl * A) */
  downforceArea: number;
  /** Tire cornering stiffness & peak lateral friction */
  tirePeakGrip: number;
  tireSlipStiffness: number;
  /** Max front steering angle in radians at low speed */
  maxSteerRad: number;
  /** High-speed steering attenuation strength */
  speedSteerFactor: number;
  /** Brake peak deceleration in m/s^2 on dry asphalt */
  maxBrakeDecel: number;
  /** Off-road compliance (0..1: SUVs retain more traction/composure off-road) */
  offRoadCompliance: number;
  /** Suspension spring stiffness (N/m per kg normalized) */
  suspStiffness: number;
  /** Suspension damping ratio */
  suspDamping: number;
  /** Pitch & roll compliance multipliers */
  pitchCompliance: number;
  rollCompliance: number;
  /** Drift controllability / rear balance bias (>1 = more playful oversteer) */
  oversteerBias: number;
  /** Arcade-sim scaled top speed reference (m/s) for gear spacing */
  referenceTopSpeed: number;
  /** Arcade-sim peak forward acceleration capability (m/s^2) */
  referenceAccel: number;
  /** Arcade-sim turn authority scale */
  referenceTurnRate: number;
}

export interface EffectiveStatsLike {
  maxSpeed: number;
  accelForce: number;
  turnRate: number;
  ramForce: number;
  lateralGrip: number;
}

function parseLeadingNumber(text: string | undefined, fallback: number): number {
  if (!text) return fallback;
  const match = text.replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
  if (!match) return fallback;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseRpmFromSpec(powerText: string | undefined, fallback: number): number {
  if (!powerText) return fallback;
  const match = powerText.replace(/,/g, '').match(/(\d{4,5})\s*rpm/i);
  if (!match) return fallback;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 4500 ? parsed : fallback;
}

export function classifyVehicleClass(
  spec: CarModelSpec | undefined,
  chassis: VehicleConfig['chassis'],
): VehicleClassId {
  if (spec) {
    if (spec.category === 'Formula') return 'formula';
    if (spec.weightKg >= 1750 && spec.category !== 'GT1') return 'suv';
    if (spec.id.includes('urus') || spec.id.includes('police')) return 'suv';
    if (spec.category === 'GT1') return 'hypercar';
    if (spec.category === 'GT3') return 'gt3';
    if (spec.category === 'Touring') return 'touring';
  }
  if (chassis === 'wedge') return 'hypercar';
  if (chassis === 'bruiser') return 'suv';
  return 'gt3';
}

const CLASS_GEAR_RATIOS: Record<VehicleClassId, readonly number[]> = {
  formula: [3.25, 2.52, 2.04, 1.68, 1.40, 1.19, 1.03, 0.90],
  hypercar: [3.15, 2.38, 1.85, 1.47, 1.19, 0.99, 0.84],
  gt3: [3.08, 2.24, 1.71, 1.35, 1.09, 0.89],
  touring: [3.12, 2.18, 1.62, 1.24, 0.98, 0.81],
  suv: [3.45, 2.32, 1.68, 1.26, 0.96, 0.77],
};

/**
 * Builds a spec-driven physics profile from a vehicle's real catalog specifications
 * (mass, power, torque, drivetrain, class) blended with the player's garage tuning.
 */
export function resolveVehiclePhysicsProfile(
  car: VehicleConfig,
  effectiveStats: EffectiveStatsLike,
  overrides?: { wheelRadius?: number; wheelbase?: number; trackWidth?: number },
): VehiclePhysicsProfile {
  const spec = getCarModelSpec(car.modelId);
  const vehicleClass = classifyVehicleClass(spec, car.chassis);

  const defaultMass =
    vehicleClass === 'formula'
      ? 760
      : vehicleClass === 'hypercar'
        ? 1280
        : vehicleClass === 'gt3'
          ? 1320
          : vehicleClass === 'touring'
            ? 1240
            : 2020;

  const massKg = spec?.weightKg ?? defaultMass;
  const peakPowerHp = parseLeadingNumber(
    spec?.power,
    vehicleClass === 'formula'
      ? 980
      : vehicleClass === 'hypercar'
        ? 920
        : vehicleClass === 'gt3'
          ? 600
          : vehicleClass === 'touring'
            ? 500
            : 580,
  );
  const peakTorqueNm = parseLeadingNumber(
    spec?.torque,
    vehicleClass === 'formula'
      ? 610
      : vehicleClass === 'hypercar'
        ? 850
        : vehicleClass === 'gt3'
          ? 650
          : vehicleClass === 'touring'
            ? 560
            : 780,
  );

  const defaultRedline =
    vehicleClass === 'formula'
      ? 12500
      : vehicleClass === 'hypercar'
        ? 8600
        : vehicleClass === 'gt3'
          ? 8000
          : vehicleClass === 'touring'
            ? 7400
            : 6500;
  const redlineRpm = Math.max(
    5800,
    Math.min(19500, Math.round(parseRpmFromSpec(spec?.power, defaultRedline) * 1.06)),
  );
  const idleRpm = vehicleClass === 'formula' ? 3200 : vehicleClass === 'suv' ? 900 : 1250;

  const rawDt = (spec?.drivetrain ?? '').toUpperCase();
  const drivetrain: 'FR' | 'MR' | 'AWD' =
    rawDt.includes('AWD') ? 'AWD' : rawDt.includes('MR') ? 'MR' : 'FR';

  const gearRatios = CLASS_GEAR_RATIOS[vehicleClass];

  // Physical geometry defaults per class (overridden by verified per-GLB metadata when provided)
  const wheelbase =
    overrides?.wheelbase ??
    (vehicleClass === 'formula'
      ? 3.15
      : vehicleClass === 'suv'
        ? 2.95
        : vehicleClass === 'hypercar'
          ? 2.74
          : 2.78);
  const trackWidth =
    overrides?.trackWidth ??
    (vehicleClass === 'formula' ? 1.88 : vehicleClass === 'suv' ? 1.78 : 1.72);
  const wheelRadius =
    overrides?.wheelRadius ??
    (vehicleClass === 'suv' ? 0.41 : vehicleClass === 'formula' ? 0.34 : 0.35);

  const cgHeight =
    vehicleClass === 'formula'
      ? 0.28
      : vehicleClass === 'hypercar'
        ? 0.39
        : vehicleClass === 'gt3'
          ? 0.44
          : vehicleClass === 'touring'
            ? 0.50
            : 0.68;

  const yawInertia = massKg * (wheelbase * wheelbase + trackWidth * trackWidth) * 0.085;

  const classTable: Record<
    VehicleClassId,
    {
      dragArea: number;
      downforceArea: number;
      tirePeakGrip: number;
      tireSlipStiffness: number;
      maxSteerRad: number;
      speedSteerFactor: number;
      maxBrakeDecel: number;
      offRoadCompliance: number;
      suspStiffness: number;
      suspDamping: number;
      pitchCompliance: number;
      rollCompliance: number;
      oversteerBias: number;
    }
  > = {
    formula: {
      dragArea: 0.92,
      downforceArea: 2.35,
      tirePeakGrip: 1.48,
      tireSlipStiffness: 11.5,
      maxSteerRad: 0.50,
      speedSteerFactor: 0.017,
      maxBrakeDecel: 46,
      offRoadCompliance: 0.12,
      suspStiffness: 48,
      suspDamping: 11.5,
      pitchCompliance: 0.42,
      rollCompliance: 0.38,
      oversteerBias: 0.94,
    },
    hypercar: {
      dragArea: 0.72,
      downforceArea: 1.42,
      tirePeakGrip: 1.32,
      tireSlipStiffness: 9.4,
      maxSteerRad: 0.54,
      speedSteerFactor: 0.0155,
      maxBrakeDecel: 40,
      offRoadCompliance: 0.22,
      suspStiffness: 38,
      suspDamping: 9.8,
      pitchCompliance: 0.65,
      rollCompliance: 0.62,
      oversteerBias: 1.04,
    },
    gt3: {
      dragArea: 0.78,
      downforceArea: 1.28,
      tirePeakGrip: 1.28,
      tireSlipStiffness: 9.0,
      maxSteerRad: 0.56,
      speedSteerFactor: 0.015,
      maxBrakeDecel: 38,
      offRoadCompliance: 0.28,
      suspStiffness: 34,
      suspDamping: 9.0,
      pitchCompliance: 0.75,
      rollCompliance: 0.74,
      oversteerBias: 1.08,
    },
    touring: {
      dragArea: 0.84,
      downforceArea: 0.78,
      tirePeakGrip: 1.18,
      tireSlipStiffness: 8.1,
      maxSteerRad: 0.58,
      speedSteerFactor: 0.014,
      maxBrakeDecel: 34,
      offRoadCompliance: 0.44,
      suspStiffness: 28,
      suspDamping: 8.2,
      pitchCompliance: 0.92,
      rollCompliance: 0.94,
      oversteerBias: 1.14,
    },
    suv: {
      dragArea: 1.08,
      downforceArea: 0.45,
      tirePeakGrip: 1.08,
      tireSlipStiffness: 7.0,
      maxSteerRad: 0.60,
      speedSteerFactor: 0.0135,
      maxBrakeDecel: 30,
      offRoadCompliance: 0.78,
      suspStiffness: 21,
      suspDamping: 6.8,
      pitchCompliance: 1.28,
      rollCompliance: 1.32,
      oversteerBias: 1.02,
    },
  };

  const c = classTable[vehicleClass];
  const handlingNorm = Math.max(0.75, Math.min(1.3, effectiveStats.lateralGrip / 10.0));
  const awdGripBoost = drivetrain === 'AWD' ? 1.06 : 1.0;

  return {
    vehicleClass,
    massKg,
    yawInertia,
    peakPowerHp,
    peakTorqueNm,
    redlineRpm,
    idleRpm,
    gearCount: gearRatios.length,
    gearRatios,
    finalDrive: 3.42,
    drivetrain,
    wheelbase,
    trackWidth,
    wheelRadius,
    cgHeight,
    dragArea: c.dragArea,
    downforceArea: c.downforceArea,
    tirePeakGrip: c.tirePeakGrip * (0.85 + handlingNorm * 0.18) * awdGripBoost,
    tireSlipStiffness: c.tireSlipStiffness,
    maxSteerRad: c.maxSteerRad,
    speedSteerFactor: c.speedSteerFactor,
    maxBrakeDecel: c.maxBrakeDecel,
    offRoadCompliance: c.offRoadCompliance,
    suspStiffness: c.suspStiffness,
    suspDamping: c.suspDamping,
    pitchCompliance: c.pitchCompliance,
    rollCompliance: c.rollCompliance,
    oversteerBias: c.oversteerBias * (drivetrain === 'AWD' ? 0.93 : 1.0),
    referenceTopSpeed: effectiveStats.maxSpeed,
    referenceAccel: effectiveStats.accelForce,
    referenceTurnRate: effectiveStats.turnRate,
  };
}

/**
 * Normalized engine torque curve (0..1.05) across normalized RPM [0..1].
 */
export function evaluateEngineTorqueCurve(
  rpmNorm: number,
  vehicleClass: VehicleClassId,
): number {
  const x = Math.max(0, Math.min(1.05, rpmNorm));
  if (vehicleClass === 'formula') {
    // High-revving peak near 78-92% RPM
    const rise = 0.58 + 0.44 * Math.sin(Math.min(1, x) * Math.PI * 0.68);
    const tail = x > 0.94 ? Math.max(0.65, 1 - (x - 0.94) * 3.0) : 1;
    return rise * tail;
  }
  if (vehicleClass === 'suv' || vehicleClass === 'touring') {
    // Broad low-to-midrange torque plateau
    const rise = 0.78 + 0.24 * Math.sin(Math.min(1, x) * Math.PI * 0.85);
    const tail = x > 0.9 ? Math.max(0.7, 1 - (x - 0.9) * 2.2) : 1;
    return rise * tail;
  }
  // GT3 & Hypercar: punchy midrange + strong top-end pull
  const rise = 0.70 + 0.32 * Math.sin(Math.min(1, x) * Math.PI * 0.78);
  const tail = x > 0.92 ? Math.max(0.68, 1 - (x - 0.92) * 2.5) : 1;
  return rise * tail;
}

/**
 * Pacejka-inspired smooth lateral tire grip factor given slip angle (radians).
 * Produces linear build-up at small slip angles, crisp peak grip, and controllable
 * progressive drop-off beyond peak slip so drifting feels natural and recoverable.
 */
export function pacejkaLateralCurve(
  slipAngleRad: number,
  stiffness: number,
  peakGrip: number,
): number {
  const B = stiffness * 0.92;
  const C = 1.48;
  const E = 0.35;
  const x = slipAngleRad;
  const bx = B * x;
  const shaped = Math.atan(bx - E * (bx - Math.atan(bx)));
  return peakGrip * Math.sin(C * shaped);
}

export interface VehicleDynamicsEnvironment {
  surface: SurfaceType;
  weather: WeatherPreset;
  slopePitchRad: number;
  airborne: boolean;
  onRoad: boolean;
  boostActive: boolean;
  allowDriving: boolean;
  wheelRadiusOverride?: number;
  wheelbaseOverride?: number;
  trackWidthOverride?: number;
}

export interface VehicleDynamicsStepResult {
  dashed: boolean;
  nitroActive: boolean;
  nitroTriggered: boolean;
  surface: SurfaceType;
  driftFactor: number;
  slipAngle: number;
}

/**
 * Unified realistic arcade-simulation vehicle physics integrator used by both
 * Circuit Racing (`stepVehicle`) and Open World (`stepOpenWorldVehicle`), on
 * both client and authoritative server.
 *
 * Key properties:
 * - Zero artificial off-road speed caps: speed on every surface emerges from
 *   engine drive force vs aerodynamic drag + natural surface rolling resistance
 *   + hydrodynamic water drag + slope gravity.
 * - Zero artificial steering corrections fighting player input.
 * - Weight transfer (pitch/roll), slip-angle cornering, handbrake drifting,
 *   natural counter-steer, automatic gearbox, 4-corner suspension, and Nitro.
 */
export function integrateVehicleDynamics(
  racer: RacerState,
  input: RaceInput,
  effectiveStats: EffectiveStatsLike,
  env: VehicleDynamicsEnvironment,
  dt: number,
  dashDuration: number,
  dashCooldown: number,
): VehicleDynamicsStepResult {
  const clampedDt = Math.min(Math.max(dt, 0), 0.05);
  const surfaceProfile = getSurfaceProfile(env.surface);

  if (clampedDt <= 0) {
    return {
      dashed: false,
      nitroActive: Boolean(racer.nitroActive),
      nitroTriggered: false,
      surface: env.surface,
      driftFactor: racer.driftFactor ?? 0,
      slipAngle: racer.slipAngle ?? 0,
    };
  }

  const profile = resolveVehiclePhysicsProfile(racer.car, effectiveStats, {
    wheelRadius: env.wheelRadiusOverride,
    wheelbase: env.wheelbaseOverride,
    trackWidth: env.trackWidthOverride,
  });
  const weatherHandling = resolveWeatherHandling(env.weather);

  // Initialize extended telemetry fields cleanly on first step
  if (racer.nitro === undefined) racer.nitro = NITRO_MAX;
  if (racer.nitroActive === undefined) racer.nitroActive = false;
  if (racer.nitroTimer === undefined) racer.nitroTimer = 0;
  if (racer.nitroCooldown === undefined) racer.nitroCooldown = 0;
  if (racer.gear === undefined) racer.gear = 1;
  if (racer.rpm === undefined) racer.rpm = profile.idleRpm;
  if (racer.wheelSpin === undefined) racer.wheelSpin = 0;
  if (racer.wheelAngularVel === undefined) racer.wheelAngularVel = 0;
  if (racer.weightPitch === undefined) racer.weightPitch = 0;
  if (racer.weightRoll === undefined) racer.weightRoll = 0;
  if (racer.suspensionHeave === undefined) racer.suspensionHeave = 0;
  if (racer.suspensionVelY === undefined) racer.suspensionVelY = 0;
  if (racer.yawRate === undefined) racer.yawRate = 0;
  if (racer.recoveryCooldown === undefined) racer.recoveryCooldown = 0;
  if (racer.recoverGhostTimer === undefined) racer.recoverGhostTimer = 0;

  racer.redlineRpm = profile.redlineRpm;
  racer.wheelRadius = profile.wheelRadius;
  racer.surface = env.surface;

  // Timers
  racer.dashTimer = Math.max(0, racer.dashTimer - clampedDt);
  racer.dashCooldown = Math.max(0, racer.dashCooldown - clampedDt);
  racer.stunTimer = Math.max(0, racer.stunTimer - clampedDt);
  racer.boostTimer = Math.max(0, racer.boostTimer - clampedDt);
  racer.recoveryCooldown = Math.max(0, racer.recoveryCooldown - clampedDt);
  racer.recoverGhostTimer = Math.max(0, racer.recoverGhostTimer - clampedDt);
  if (racer.dashTimer <= 0) {
    racer.dashDir = 0;
  }

  // Clamp inputs safely
  const throttle = env.allowDriving ? Math.max(0, Math.min(1, Number(input.throttle) || 0)) : 0;
  const brake = env.allowDriving ? Math.max(0, Math.min(1, Number(input.brake) || 0)) : 0;
  const rawSteer = Math.max(-1, Math.min(1, Number(input.steer) || 0));
  const handbrake = env.allowDriving ? Math.max(0, Math.min(1, Number(input.handbrake) || 0)) : 0;
  const nitroReq = env.allowDriving ? Math.max(0, Math.min(1, Number(input.nitro) || 0)) : 0;

  // Lateral ram dash impulse (preserves Turbo Drifter's combat racing identity)
  let dashed = false;
  if (
    env.allowDriving &&
    input.dash !== 0 &&
    racer.dashCooldown <= 0 &&
    racer.dashTimer <= 0
  ) {
    racer.dashDir = input.dash;
    racer.dashTimer = dashDuration;
    racer.dashCooldown = dashCooldown;
    dashed = true;

    const rightX = -Math.cos(racer.heading);
    const rightZ = Math.sin(racer.heading);
    const fwdX = Math.sin(racer.heading);
    const fwdZ = Math.cos(racer.heading);
    const lateralPulse = 22 + racer.car.stats.ram * 0.95;
    racer.vx += rightX * input.dash * lateralPulse + fwdX * 5.0;
    racer.vz += rightZ * input.dash * lateralPulse + fwdZ * 5.0;
  }

  // Current vehicle local velocity basis
  const fwdX = Math.sin(racer.heading);
  const fwdZ = Math.cos(racer.heading);
  const rightX = -Math.cos(racer.heading);
  const rightZ = Math.sin(racer.heading);

  const forwardSpeed = racer.vx * fwdX + racer.vz * fwdZ;
  const lateralSpeed = racer.vx * rightX + racer.vz * rightZ;
  const absSpeed = Math.hypot(forwardSpeed, lateralSpeed);

  // Timed Auto-Charging Nitro Cycle:
  // 1) READY (nitro >= 99.5, cooldown === 0): tapping/holding Nitro triggers a full 3.2s boost burst.
  // 2) ACTIVE BURST (nitroActive === true): delivers strong speed & accel surge for NITRO_DURATION_SEC.
  // 3) COOLDOWN / AUTO-RECHARGE (nitroCooldown > 0): cannot re-trigger; automatically recharges to 100% READY.
  let nitroTriggered = false;
  if (racer.nitroActive) {
    if (!env.allowDriving) {
      racer.nitroActive = false;
      racer.nitroTimer = 0;
    } else {
      racer.nitroTimer = Math.max(0, (racer.nitroTimer ?? 0) - clampedDt);
      if (racer.nitroTimer <= 0) {
        racer.nitroActive = false;
        racer.nitroTimer = 0;
        racer.nitroCooldown = NITRO_COOLDOWN_SEC;
        racer.nitro = 0;
      } else {
        racer.nitro = Math.max(0, Math.min(NITRO_MAX, (racer.nitroTimer / NITRO_DURATION_SEC) * NITRO_MAX));
      }
    }
  } else if ((racer.nitroCooldown ?? 0) > 0) {
    const driftSpeedup = (racer.driftFactor ?? 0) > 0.22 && absSpeed > 12 ? 0.35 : 0;
    racer.nitroCooldown = Math.max(0, (racer.nitroCooldown ?? 0) - (1 + driftSpeedup) * clampedDt);
    racer.nitro = Math.min(
      NITRO_MAX,
      Math.max(0, (1 - racer.nitroCooldown / NITRO_COOLDOWN_SEC) * NITRO_MAX),
    );
    if (racer.nitroCooldown <= 0) {
      racer.nitroCooldown = 0;
      racer.nitro = NITRO_MAX;
    }
  } else {
    // Ensure partial legacy nitro charges automatically to 100% READY
    if (racer.nitro < NITRO_MAX) {
      racer.nitro = Math.min(NITRO_MAX, racer.nitro + NITRO_PASSIVE_REGEN_PER_SEC * clampedDt);
    }
    const canTriggerNitro =
      env.allowDriving &&
      !env.airborne &&
      nitroReq > 0.2 &&
      racer.nitro >= NITRO_MAX - 0.5;
    if (canTriggerNitro) {
      racer.nitroActive = true;
      racer.nitroTimer = NITRO_DURATION_SEC;
      racer.nitroCooldown = 0;
      racer.nitro = NITRO_MAX;
      nitroTriggered = true;
    }
  }

  // Surface grip & off-road compliance (SUVs & touring cars retain more composure off-road)
  const offRoadFactor = env.onRoad ? 0 : 1;
  const complianceLift = offRoadFactor * profile.offRoadCompliance * 0.26;
  const effLongGrip =
    Math.min(1.05, surfaceProfile.longitudinalGrip + complianceLift) *
    (env.onRoad ? weatherHandling.gripMult : Math.min(1, weatherHandling.gripMult * 0.96 + 0.04));
  const effLatGrip =
    Math.min(1.05, surfaceProfile.lateralGrip + complianceLift * 0.85) *
    (env.onRoad ? weatherHandling.gripMult : Math.min(1, weatherHandling.gripMult * 0.95 + 0.05));
  const effBrakeGrip =
    Math.min(1.05, surfaceProfile.brakeGrip + complianceLift * 0.7) * weatherHandling.brakeMult;

  // Aerodynamic downforce scales with v^2 (huge on Formula & Hypercars at high speed!)
  const dynamicPressure = 0.5 * AIR_DENSITY * forwardSpeed * Math.abs(forwardSpeed);
  const downforceN = Math.max(0, dynamicPressure * profile.downforceArea);
  const weightN = profile.massKg * GRAVITY;
  const downforceGripMult = 1 + Math.min(0.85, (downforceN / weightN) * 0.55);

  // Automatic Gearbox + RPM Curve
  const speedRatio = Math.max(0, forwardSpeed) / Math.max(18, profile.referenceTopSpeed);
  let gear = racer.gear;
  if (forwardSpeed < -0.8 || (brake > 0.25 && forwardSpeed <= 0.6 && throttle < 0.1)) {
    gear = -1;
  } else if (gear <= 0) {
    gear = 1;
  }

  if (gear > 0) {
    const gearMaxSpeed = (g: number) => {
      const topRatio = profile.gearRatios[profile.gearCount - 1];
      const currRatio = profile.gearRatios[Math.max(0, Math.min(profile.gearCount - 1, g - 1))];
      return profile.referenceTopSpeed * 1.08 * (topRatio / currRatio);
    };
    const currTop = gearMaxSpeed(gear);
    const prevTop = gear > 1 ? gearMaxSpeed(gear - 1) : 0;
    const gearRpmNorm = Math.max(0, Math.min(1.08, forwardSpeed / Math.max(10, currTop)));

    // Upshift with hysteresis
    if (gear < profile.gearCount && gearRpmNorm > 0.91 && throttle > 0.15) {
      gear += 1;
    } else if (gear > 1 && forwardSpeed < prevTop * 0.74) {
      gear -= 1;
    }
    const finalTop = gearMaxSpeed(gear);
    const rawRpmNorm = Math.max(0, Math.min(1.04, forwardSpeed / Math.max(10, finalTop)));
    // Slight wheelspin RPM flare under heavy throttle on low-grip surfaces
    const spinFlare =
      throttle * Math.max(0, 1 - effLongGrip) * (forwardSpeed < 22 ? 0.22 : 0.08);
    const targetRpm =
      profile.idleRpm +
      (profile.redlineRpm - profile.idleRpm) * Math.min(1.02, rawRpmNorm * 0.88 + throttle * 0.14 + spinFlare);
    racer.rpm += (targetRpm - racer.rpm) * Math.min(1, 14 * clampedDt);
  } else {
    const revNorm = Math.min(1, Math.abs(forwardSpeed) / 20);
    const targetRpm =
      profile.idleRpm + (profile.redlineRpm - profile.idleRpm) * (revNorm * 0.55 + brake * 0.12);
    racer.rpm += (targetRpm - racer.rpm) * Math.min(1, 12 * clampedDt);
  }
  racer.gear = gear;

  const rpmNorm = Math.max(
    0,
    Math.min(1.05, (racer.rpm - profile.idleRpm) / Math.max(1000, profile.redlineRpm - profile.idleRpm)),
  );
  const torqueFactor = evaluateEngineTorqueCurve(rpmNorm, profile.vehicleClass);

  // Smooth speed-sensitive steering (progressive near-center precision, zero twitchy snap, zero auto-steer fighting player!)
  const shapedSteer = Math.sign(rawSteer) * Math.pow(Math.abs(rawSteer), 1.12);
  const reversingSteer = shapedSteer * racer.steerAngle < -0.05;
  const steerRate = reversingSteer ? 16.5 : rawSteer === 0 ? 12.5 : 11.5;
  racer.steerAngle += (shapedSteer - racer.steerAngle) * (1 - Math.exp(-steerRate * clampedDt));

  // Drift Mode toggle flag (0 = Grip/Race mode, 1 = Drift Mode ON)
  const driftMode = handbrake > 0.5;
  const steeringInputMag = Math.max(Math.abs(rawSteer), Math.abs(racer.steerAngle));

  // Speed-sensitive physical front wheel angle (responsive across low and high speeds)
  const speedSteerAtten = 1 / (1 + absSpeed * profile.speedSteerFactor * 0.56);
  const frontSteerRad =
    -racer.steerAngle * profile.maxSteerRad * speedSteerAtten * surfaceProfile.steerResponse;
  // Note: steer = -1 (left) -> +frontSteerRad (+yaw in right-hand Y-up where heading 0 = +Z)

  // Longitudinal dynamics (NO artificial off-road speed cap!)
  const padBoostMult = env.boostActive || racer.boostTimer > 0 ? 1.38 : 1.0;
  const nitroDriveMult = racer.nitroActive ? 1.52 : 1.0;
  const boostPowerHeadroom =
    (env.boostActive || racer.boostTimer > 0 ? 1.24 : 1.0) * (racer.nitroActive ? 1.25 : 1.0);

  // Calibrate aero drag coefficient so dry asphalt steady-state terminal velocity matches profile.referenceTopSpeed!
  const dryRollingDecel = 0.015 * GRAVITY;
  const baseDriveAccel = profile.referenceAccel * weatherHandling.accelMult;
  const speedPowerTaper = 1 / (1 + Math.max(0, speedRatio) * 0.72);
  const driveAccelAtTop = (baseDriveAccel * 0.92) / (1 + 0.72);
  const aeroK = Math.max(
    0.0005,
    (driveAccelAtTop - dryRollingDecel) /
      Math.max(400, profile.referenceTopSpeed * profile.referenceTopSpeed),
  );

  // Longitudinal weight transfer from previous pitch (affects front/rear load split)
  const prevPitch = racer.weightPitch;
  const frontLoadFrac = Math.max(0.28, Math.min(0.72, 0.5 + prevPitch * 2.2));
  const rearLoadFrac = 1 - frontLoadFrac;

  let longAccel = 0;
  if (!env.airborne) {
    // Engine drive (active Nitro also pushes forward even if the player momentarily lifts throttle while not braking)
    const effectiveThrottle = racer.nitroActive && brake < 0.15 ? Math.max(throttle, 0.92) : throttle;
    if (effectiveThrottle > 0) {
      const gearRatioBoost = gear === 1 ? 1.14 : gear === 2 ? 1.06 : 1.0;
      const drivetrainTraction =
        profile.drivetrain === 'AWD'
          ? 1.08
          : profile.drivetrain === 'MR'
            ? 0.96 + rearLoadFrac * 0.14
            : 0.92 + rearLoadFrac * 0.14;
      const rawDrive =
        effectiveThrottle *
        baseDriveAccel *
        (0.78 + torqueFactor * 0.26) *
        speedPowerTaper *
        gearRatioBoost *
        padBoostMult *
        nitroDriveMult;
      // Tire longitudinal traction limit (scaled by surface grip, downforce, and Nitro thrust)
      const nitroTractionHeadroom = racer.nitroActive ? 1.36 : 1.0;
      const tractionLimit =
        profile.referenceAccel * 1.45 * effLongGrip * downforceGripMult * drivetrainTraction * nitroTractionHeadroom;
      longAccel += Math.min(rawDrive, tractionLimit);
    }

    // Braking & Reverse (responsive transition into reverse when stopped/slow)
    if (brake > 0) {
      if (forwardSpeed > 1.1) {
        const brakeDecel = Math.min(
          profile.maxBrakeDecel * brake,
          profile.maxBrakeDecel * effBrakeGrip * downforceGripMult,
        );
        longAccel -= brakeDecel;
      } else {
        // Reverse gear (realistic max reverse ~50 km/h = -14 m/s)
        const revAccel = baseDriveAccel * 0.52 * effLongGrip;
        if (forwardSpeed > -14) {
          longAccel -= brake * revAccel;
        }
      }
    }

    // Drift Mode ON does NOT slam straight-line brakes — only adds mild natural scrub when actively sliding sideways!
    if (driftMode && steeringInputMag > 0.18 && Math.abs(forwardSpeed) > 10 && Math.abs(racer.slipAngle ?? 0) > 0.2) {
      longAccel -= Math.sign(forwardSpeed) * (1 - throttle * 0.72) * 2.2 * effBrakeGrip;
    }

    // Natural surface rolling resistance (scales down slightly for off-road compliant SUVs)
    const rollingResistEffective =
      surfaceProfile.rollingResistance * (1 - offRoadFactor * profile.offRoadCompliance * 0.35);
    if (Math.abs(forwardSpeed) > 0.08) {
      longAccel -= Math.sign(forwardSpeed) * rollingResistEffective * GRAVITY * 5.2;
    } else if (throttle === 0 && brake === 0) {
      // Static friction brings near-zero speed smoothly to 0
      longAccel -= forwardSpeed * 8.0;
    }

    // Hydrodynamic water drag (shallow & deep water)
    if (surfaceProfile.waterDragCoeff > 0) {
      longAccel -= Math.sign(forwardSpeed) * surfaceProfile.waterDragCoeff * forwardSpeed * forwardSpeed;
    }

    // Gravity component on terrain slopes
    longAccel -= GRAVITY * Math.sin(env.slopePitchRad) * 1.35;

    // Engine braking when coasting
    if (throttle < 0.05 && brake < 0.05 && Math.abs(forwardSpeed) > 1.0) {
      longAccel -= Math.sign(forwardSpeed) * 1.85;
    }
  }

  // Quadratic aerodynamic drag (reduced during active Nitro/boost headroom so boost raises terminal velocity)
  const effectiveAeroK = aeroK / (boostPowerHeadroom * boostPowerHeadroom);
  longAccel -= Math.sign(forwardSpeed) * effectiveAeroK * forwardSpeed * forwardSpeed;

  let nextFwd = forwardSpeed + longAccel * clampedDt;
  if (nextFwd < -14) nextFwd = -14;

  // Lateral & Yaw Dynamics (Substepped Slip-Angle Bicycle Model with Positive Static Stability + Drift Mode ON/OFF)
  const stunMult = racer.stunTimer > 0 ? 0.38 : 1.0;
  const dashGripReduction = racer.dashTimer > 0 ? 0.24 : 1.0;
  const halfWheelbase = profile.wheelbase * 0.5;

  let nextLat = lateralSpeed;
  let nextYawRate = racer.yawRate;
  let slipAngle = 0;

  if (env.airborne) {
    // Minimal air damping while airborne
    nextLat *= Math.exp(-0.5 * clampedDt);
    nextYawRate *= Math.exp(-1.2 * clampedDt);
    racer.heading += nextYawRate * clampedDt;
  } else if (forwardSpeed < -0.35) {
    // Clean, predictable reverse steering regime:
    // Steering LEFT (steer = -1 -> frontSteerRad > 0) swings rear LEFT => nose rotates RIGHT (-yawRate).
    const revSpeed = Math.abs(forwardSpeed);
    const revTurnGain = Math.min(1.0, revSpeed / 5.0) * (1.05 + profile.referenceTurnRate * 0.16);
    const targetRevYaw =
      -frontSteerRad *
      (Math.min(12, revSpeed) / Math.max(2.1, profile.wheelbase)) *
      revTurnGain *
      effLatGrip *
      stunMult;
    const clampedRevYaw = Math.max(-1.15, Math.min(1.15, targetRevYaw));
    nextYawRate += (clampedRevYaw - nextYawRate) * Math.min(1, 10 * clampedDt);
    racer.heading += nextYawRate * clampedDt;
    nextLat *= Math.exp(-12 * effLatGrip * clampedDt);
    slipAngle = Math.atan2(nextLat, Math.max(1.5, revSpeed));
  } else if (absSpeed < 1.2) {
    // Low-speed forward kinematic regime (avoids atan2 singularity near 0 m/s)
    const lowSpeedFactor = Math.min(1, absSpeed / 1.2);
    nextYawRate =
      frontSteerRad *
      (Math.abs(forwardSpeed) / Math.max(1.8, profile.wheelbase)) *
      2.6 *
      stunMult;
    racer.heading += nextYawRate * clampedDt;
    nextLat *= Math.exp(-10 * effLatGrip * clampedDt * (0.4 + 0.6 * lowSpeedFactor));
  } else {
    const safeFwd = Math.max(1.0, forwardSpeed);
    const brakeFrontBite = brake > 0.1 && forwardSpeed > 6 ? 1 + brake * 0.15 : 1.0;

    // Arcade-simulation cornering authority: preserves real surface/weather/class/downforce grip ratios
    // while giving responsive, planted circuit cornering at racing speeds.
    const speedAuthority = 1 + Math.min(1.35, safeFwd * 0.022);
    const baseCornerAccel =
      (16.0 + profile.referenceTurnRate * 4.8) *
      speedAuthority *
      effLatGrip *
      downforceGripMult *
      stunMult *
      dashGripReduction;

    // Drift Mode actively slides when Drift ON + player is steering into a turn at speed.
    // Releasing steer smoothly restores full rear stability so drift exits feel clean and effortless!
    const activelySteeringDrift = driftMode && safeFwd > 7.5 && Math.abs(racer.steerAngle) > 0.08;
    const driftBlend = activelySteeringDrift
      ? Math.min(1, (Math.abs(racer.steerAngle) - 0.08) / 0.25)
      : 0;

    const subSteps = 4;
    const subDt = clampedDt / subSteps;

    for (let s = 0; s < subSteps; s++) {
      // Live slip angles recomputed every substep for rock-solid, oscillation-free control
      const frontLatVel = nextLat - nextYawRate * halfWheelbase;
      const rearLatVel = nextLat + nextYawRate * halfWheelbase;

      const alphaFront = Math.atan2(frontLatVel, safeFwd) + frontSteerRad;
      const alphaRear = Math.atan2(rearLatVel, safeFwd);
      slipAngle = Math.atan2(nextLat, safeFwd);
      const absSlip = Math.abs(slipAngle);

      // Positive static stability in Grip mode (rearGrip > frontGrip => car always self-straightens when steer = 0).
      // In Drift Mode while steering, rear grip progressively breaks loose for a 18°-28° slide and self-stabilizes past 28°!
      let rearDriftMult = 1.0;
      if (driftBlend > 0) {
        const stabilizeBlend = Math.max(0, Math.min(1, (absSlip - 0.30) / 0.24));
        const activeRearMult = 0.46 + stabilizeBlend * 0.52;
        rearDriftMult = 1.0 - driftBlend * (1.0 - activeRearMult);
      }

      const frontGrip =
        profile.tirePeakGrip *
        (0.78 + frontLoadFrac * 0.44) *
        brakeFrontBite;
      const rearGrip =
        profile.tirePeakGrip *
        (0.86 + rearLoadFrac * 0.48) *
        rearDriftMult;

      const fLatFront =
        -pacejkaLateralCurve(alphaFront, profile.tireSlipStiffness * 1.05, frontGrip) *
        baseCornerAccel;
      const fLatRear =
        -pacejkaLateralCurve(alphaRear, profile.tireSlipStiffness * 1.12, rearGrip) *
        baseCornerAccel;

      // Net lateral acceleration along +right (body frame: dvR/dt = aR + yawRate * forwardSpeed)
      // Drift Mode lowers lateral slide resistance while steering so the tail kicks out cleanly into a 18°-28° power-slide
      const latGripFactor = 0.88 - driftBlend * 0.52;
      const netLatForceAccel = (fLatFront + fLatRear) * latGripFactor;

      // Yaw acceleration: rear restoring moment (1.08) > front lever (0.96) ensures natural straight-line recovery on steer release!
      let yawTorqueAccel =
        ((-fLatFront * halfWheelbase * 0.96 + fLatRear * halfWheelbase * 1.08) /
          Math.max(1.1, profile.wheelbase * profile.wheelbase * 0.28)) *
        (0.75 + profile.referenceTurnRate * 0.14);

      // Clean direct steering turn-in response (scaled by tire/surface grip so ice/snow/grass still feel genuinely slippery)
      const steerTurnInGain = driftBlend > 0 ? 5.6 + driftBlend * 2.4 : 4.2;
      yawTorqueAccel += frontSteerRad * steerTurnInGain * effLatGrip * Math.min(1.25, safeFwd / 16);

      // Drift Mode anti-spin stabilizer past ~30° slip angle
      if (driftBlend > 0 && absSlip > 0.44 && Math.sign(nextYawRate) === Math.sign(slipAngle)) {
        yawTorqueAccel -= nextYawRate * (absSlip - 0.42) * 16.0;
      }

      // Natural tire yaw damping (quick clean settle when steer is released)
      const yawDampRate = driftBlend > 0 ? 3.8 : 5.4;
      nextYawRate = (nextYawRate + yawTorqueAccel * subDt) * Math.exp(-yawDampRate * subDt);
      const maxYaw = profile.referenceTurnRate * (driftBlend > 0 ? 0.72 : 0.58);
      nextYawRate = Math.max(-maxYaw, Math.min(maxYaw, nextYawRate));

      // Lateral tire velocity integration
      const latDrag = racer.dashTimer > 0 ? 1.6 : driftBlend > 0 ? 0.65 : 2.1;
      nextLat =
        (nextLat + (netLatForceAccel + nextYawRate * safeFwd) * subDt) *
        Math.exp(-latDrag * subDt);

      // Keep lateral slide speed within controllable physical envelope
      const maxLatSpeed = safeFwd * (driftBlend > 0 ? 0.54 : 0.24);
      if (racer.dashTimer <= 0 && Math.abs(nextLat) > maxLatSpeed) {
        nextLat = Math.sign(nextLat) * maxLatSpeed;
      }

      // Gentle forward speed scrub only under heavy sideways slip
      const driftScrub =
        Math.min(0.22, Math.max(0, absSlip - 0.16) * (driftBlend > 0 ? 0.14 : 0.2)) *
        (1 - throttle * 0.45);
      nextFwd *= Math.exp(-driftScrub * subDt);
    }

    racer.heading += nextYawRate * clampedDt;
    slipAngle = Math.atan2(nextLat, Math.max(1.0, nextFwd));
  }

  racer.yawRate = nextYawRate;

  // Recompute world velocity from updated heading & body-frame speeds
  const nFwdX = Math.sin(racer.heading);
  const nFwdZ = Math.cos(racer.heading);
  const nRightX = -Math.cos(racer.heading);
  const nRightZ = Math.sin(racer.heading);

  racer.vx = nFwdX * nextFwd + nRightX * nextLat;
  racer.vz = nFwdZ * nextFwd + nRightZ * nextLat;
  racer.speed = nextFwd;

  // Drift factor (0..1) for audio, particles, tire marks, and Nitro drift bonus
  const latRatio = absSpeed > 6 ? Math.abs(nextLat) / Math.max(6, absSpeed) : 0;
  const activeDriftVisual =
    !env.airborne &&
    absSpeed > 8 &&
    (Math.abs(slipAngle) > 0.15 || (driftMode && steeringInputMag > 0.12 && latRatio > 0.11));
  const targetDrift = activeDriftVisual
    ? Math.max(0, Math.min(1, (latRatio - 0.09) * 2.7 + (driftMode && steeringInputMag > 0.12 ? 0.24 : 0)))
    : 0;
  racer.driftFactor = (racer.driftFactor ?? 0) + (targetDrift - (racer.driftFactor ?? 0)) * Math.min(1, 10 * clampedDt);
  racer.slipAngle = slipAngle;

  // Wheel rotation physics (angular velocity + cumulative spin angle for 3D meshes)
  let wheelAngVel = nextFwd / Math.max(0.22, profile.wheelRadius);
  if (!env.airborne) {
    if (throttle > 0.3 && effLongGrip < 0.75 && Math.abs(nextFwd) < 30) {
      // Tire wheelspin on loose/wet/snow surfaces
      wheelAngVel += throttle * (1 - effLongGrip) * 18;
    } else if (driftMode && (racer.driftFactor ?? 0) > 0.25 && throttle > 0.3) {
      // Power-slide rear tire spin
      wheelAngVel *= 1.18;
    }
  }
  racer.wheelAngularVel = wheelAngVel;
  racer.wheelSpin = (racer.wheelSpin + wheelAngVel * clampedDt) % (Math.PI * 2000);

  // 4-Corner Suspension Heave, Longitudinal Pitch & Lateral Roll
  const longG = Math.max(-2.6, Math.min(2.6, longAccel / GRAVITY));
  const latG = Math.max(-2.8, Math.min(2.8, (nextYawRate * nextFwd) / GRAVITY));

  // Braking (-longG) pitches nose down (+pitch); Accelerating (+longG) squats nose up (-pitch)
  const targetPitch = Math.max(
    -0.075,
    Math.min(0.075, -longG * 0.022 * profile.pitchCompliance),
  );
  // Left turn (+latG) rolls body to the right (+roll)
  const targetRoll = Math.max(
    -0.095,
    Math.min(0.095, latG * 0.028 * profile.rollCompliance),
  );
  racer.weightPitch += (targetPitch - racer.weightPitch) * (1 - Math.exp(-7.5 * clampedDt));
  racer.weightRoll += (targetRoll - racer.weightRoll) * (1 - Math.exp(-7.2 * clampedDt));

  // Spring-damper vertical heave driven by terrain roughness along wheel travel
  const bumpPhase = (racer.x * 0.71 + racer.z * 0.69) * surfaceProfile.bumpFrequency;
  const speedBumpScale = Math.min(1, absSpeed / 14);
  const bumpExcitation = env.airborne
    ? 0
    : (Math.sin(bumpPhase) * 0.65 + Math.cos(bumpPhase * 2.13) * 0.35) *
      surfaceProfile.bumpAmplitude *
      speedBumpScale *
      (1 - profile.offRoadCompliance * 0.25);

  const springAccel =
    -profile.suspStiffness * (racer.suspensionHeave - bumpExcitation) -
    profile.suspDamping * racer.suspensionVelY;
  racer.suspensionVelY += springAccel * clampedDt;
  racer.suspensionHeave = Math.max(
    -0.14,
    Math.min(0.14, racer.suspensionHeave + racer.suspensionVelY * clampedDt),
  );

  return {
    dashed,
    nitroActive: Boolean(racer.nitroActive),
    nitroTriggered,
    surface: env.surface,
    driftFactor: racer.driftFactor,
    slipAngle: racer.slipAngle,
  };
}

/**
 * Resets transient dynamics state cleanly during a manual vehicle recovery.
 */
export function applyRecoveryPose(
  racer: RacerState,
  pose: { x: number; y?: number; z: number; heading: number; trackT?: number },
): void {
  racer.x = pose.x;
  racer.z = pose.z;
  if (pose.y !== undefined) racer.y = pose.y;
  racer.heading = pose.heading;
  if (pose.trackT !== undefined) racer.trackT = pose.trackT;
  racer.vx = 0;
  racer.vy = 0;
  racer.vz = 0;
  racer.speed = 0;
  racer.steerAngle = 0;
  racer.yawRate = 0;
  racer.slipAngle = 0;
  racer.driftFactor = 0;
  racer.wheelAngularVel = 0;
  racer.weightPitch = 0;
  racer.weightRoll = 0;
  racer.suspensionHeave = 0;
  racer.suspensionVelY = 0;
  racer.dashTimer = 0;
  racer.dashDir = 0;
  racer.stunTimer = 0;
  racer.nitroActive = false;
  racer.nitroTimer = 0;
  racer.gear = 1;
  racer.recoveryCooldown = RECOVERY_COOLDOWN_SEC;
  racer.recoverGhostTimer = RECOVERY_GHOST_SEC;
}
