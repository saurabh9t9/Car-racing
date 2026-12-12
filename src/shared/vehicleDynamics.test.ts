import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceFixedTimestep,
  classifyVehicleClass,
  createFixedStepAccumulator,
  FIXED_PHYSICS_DT,
  integrateVehicleDynamics,
  RECOVERY_COOLDOWN_SEC,
  resolveVehiclePhysicsProfile,
} from './vehicleDynamics';
import {
  classifyCircuitSurface,
  classifyOpenWorldSurface,
  SURFACE_PROFILES,
} from './surfacePhysics';
import {
  createGridRacers,
  DASH_COOLDOWN,
  DASH_DURATION,
  DEFAULT_CAR_CONFIG,
  getEffectiveStats,
  recoverCircuitVehicle,
  sanitizeVehicleConfig,
  stepVehicle,
} from './physics';
import {
  createOpenWorldRacers,
  OPEN_WORLD_WATER_Y,
  recoverOpenWorldVehicle,
  stepOpenWorldVehicle,
} from './openWorld';
import { compileTrack, STARTER_TRACKS } from './trackMath';
import type { RaceInput, RacerState, SurfaceType } from './types';

function makeTestRacer(modelId = 'bmw_m4_gt3_2025'): RacerState {
  const track = compileTrack(STARTER_TRACKS[0], 200);
  const racer = createGridRacers(
    [
      {
        id: 'test-1',
        name: 'Tester',
        isBot: false,
        car: { ...DEFAULT_CAR_CONFIG, modelId },
      },
    ],
    track,
  )[0];
  racer.x = 0;
  racer.z = 0;
  racer.heading = 0;
  racer.vx = 0;
  racer.vz = 0;
  racer.speed = 0;
  return racer;
}

function runDynamics(
  racer: RacerState,
  input: RaceInput,
  surface: SurfaceType,
  seconds: number,
  dt = FIXED_PHYSICS_DT,
): void {
  const stats = getEffectiveStats(racer.car);
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    integrateVehicleDynamics(
      racer,
      input,
      stats,
      {
        surface,
        weather: 'sunny',
        slopePitchRad: 0,
        airborne: false,
        onRoad: surface === 'asphalt' || surface === 'wet_asphalt',
        boostActive: false,
        allowDriving: true,
      },
      dt,
      DASH_DURATION,
      DASH_COOLDOWN,
    );
    racer.x += racer.vx * dt;
    racer.z += racer.vz * dt;
  }
}

test('progressive acceleration, automatic gear shifting, braking, and wheel spin work realistically', () => {
  const racer = makeTestRacer('bmw_m4_gt3_2025');
  const gearsSeen = new Set<number>();
  const stats = getEffectiveStats(racer.car);

  for (let i = 0; i < 300; i++) {
    integrateVehicleDynamics(
      racer,
      { throttle: 1, brake: 0, steer: 0, dash: 0 },
      stats,
      {
        surface: 'asphalt',
        weather: 'sunny',
        slopePitchRad: 0,
        airborne: false,
        onRoad: true,
        boostActive: false,
        allowDriving: true,
      },
      FIXED_PHYSICS_DT,
      DASH_DURATION,
      DASH_COOLDOWN,
    );
    racer.x += racer.vx * FIXED_PHYSICS_DT;
    racer.z += racer.vz * FIXED_PHYSICS_DT;
    gearsSeen.add(racer.gear ?? 1);
  }

  assert.ok(racer.speed > 45, `Expected strong forward speed, got ${racer.speed}`);
  assert.ok(gearsSeen.size >= 4, `Expected smooth automatic upshifts across gears, saw ${[...gearsSeen]}`);
  assert.ok((racer.wheelSpin ?? 0) > 100, 'Wheel spin angle should advance proportionally to travel');
  assert.ok((racer.weightPitch ?? 0) < 0, 'Under acceleration vehicle should squat backward (-pitch)');

  const speedBeforeBrake = racer.speed;
  runDynamics(racer, { throttle: 0, brake: 1, steer: 0, dash: 0 }, 'asphalt', 0.8);
  assert.ok(racer.speed < speedBeforeBrake * 0.55, 'Braking should strongly decelerate the vehicle');
  assert.ok((racer.weightPitch ?? 0) > 0, 'Under heavy braking vehicle should dive forward (+pitch)');
});

test('five distinct vehicle classes exhibit measurable handling, weight transfer, and off-road differences', () => {
  const formula = makeTestRacer('ferrari_sf26_2026');
  const hypercar = makeTestRacer('koenigsegg_jesko_attack_2023');
  const gt3 = makeTestRacer('bmw_m4_gt3_2025');
  const touring = makeTestRacer('bmw_m3_gtr_e46');
  const suv = makeTestRacer('lamborghini_urus_2019');

  const classes = [formula, hypercar, gt3, touring, suv].map((r) =>
    resolveVehiclePhysicsProfile(r.car, getEffectiveStats(r.car)),
  );
  assert.deepEqual(
    classes.map((c) => c.vehicleClass),
    ['formula', 'hypercar', 'gt3', 'touring', 'suv'],
  );

  // Formula has higher downforce & redline and lower mass than SUV
  assert.ok(classes[0].downforceArea > classes[4].downforceArea * 3);
  assert.ok(classes[0].redlineRpm > classes[4].redlineRpm);
  assert.ok(classes[0].massKg < classes[4].massKg * 0.5);
  assert.ok(classes[4].offRoadCompliance > classes[0].offRoadCompliance * 4);

  // Cornering weight roll: SUV should exhibit significantly more body roll than Formula car
  formula.vz = 32;
  formula.speed = 32;
  suv.vz = 32;
  suv.speed = 32;
  runDynamics(formula, { throttle: 0.7, brake: 0, steer: 0.8, dash: 0 }, 'asphalt', 0.6);
  runDynamics(suv, { throttle: 0.7, brake: 0, steer: 0.8, dash: 0 }, 'asphalt', 0.6);

  assert.ok(
    Math.abs(suv.weightRoll ?? 0) > Math.abs(formula.weightRoll ?? 0) * 1.6,
    `SUV body roll (${suv.weightRoll}) should exceed Formula roll (${formula.weightRoll})`,
  );
});

test('handbrake initiates controllable oversteer drift and counter-steering recovers naturally', () => {
  const racer = makeTestRacer('bmw_m3_gtr_e46');
  racer.vz = 34;
  racer.speed = 34;

  // Initiate right turn + handbrake drift
  runDynamics(
    racer,
    { throttle: 0.7, brake: 0, steer: 0.9, dash: 0, handbrake: 1 },
    'asphalt',
    0.55,
  );
  const driftPeak = racer.driftFactor ?? 0;
  const slipPeak = Math.abs(racer.slipAngle ?? 0);
  assert.ok(driftPeak > 0.25, `Expected handbrake driftFactor > 0.25, got ${driftPeak}`);
  assert.ok(slipPeak > 0.14, `Expected meaningful slip angle > 0.14 rad, got ${slipPeak}`);

  // Release handbrake and counter-steer left to stabilize
  runDynamics(
    racer,
    { throttle: 0.65, brake: 0, steer: -0.55, dash: 0, handbrake: 0 },
    'asphalt',
    0.45,
  );
  // Straighten wheel and let slide settle
  runDynamics(
    racer,
    { throttle: 0.7, brake: 0, steer: 0, dash: 0, handbrake: 0 },
    'asphalt',
    0.9,
  );
  assert.ok(
    Math.abs(racer.slipAngle ?? 0) < slipPeak,
    'Counter-steering and releasing handbrake should stabilize slip angle',
  );
});

test('Timed auto-charging Nitro delivers a speed boost burst, enters cooldown, recharges automatically, and repeats', () => {
  const normal = makeTestRacer('bmw_m4_gt3_2025');
  const boosted = makeTestRacer('bmw_m4_gt3_2025');

  // Single tap on Nitro (1 physics tick) triggers the full timed boost burst without holding the button
  runDynamics(normal, { throttle: 1, brake: 0, steer: 0, dash: 0, nitro: 0 }, 'asphalt', FIXED_PHYSICS_DT);
  runDynamics(boosted, { throttle: 1, brake: 0, steer: 0, dash: 0, nitro: 1 }, 'asphalt', FIXED_PHYSICS_DT);
  assert.equal(boosted.nitroActive, true, 'Single tap at 100% charge should activate timed Nitro burst');

  // Release Nitro input — boost continues automatically for the burst duration and surges speed
  runDynamics(normal, { throttle: 1, brake: 0, steer: 0, dash: 0, nitro: 0 }, 'asphalt', 2.0);
  runDynamics(boosted, { throttle: 1, brake: 0, steer: 0, dash: 0, nitro: 0 }, 'asphalt', 2.0);

  assert.equal(boosted.nitroActive, true, 'Timed Nitro burst should remain active mid-duration');
  assert.ok(
    boosted.speed > normal.speed * 1.14,
    `Nitro speed (${boosted.speed.toFixed(1)}) should strongly exceed normal (${normal.speed.toFixed(1)})`,
  );
  assert.ok((boosted.nitro ?? 100) < 55, `Nitro gauge should drain during burst, remaining=${boosted.nitro}`);

  // Finish the remaining burst duration -> must enter cooldown & block immediate re-trigger
  runDynamics(boosted, { throttle: 1, brake: 0, steer: 0, dash: 0, nitro: 0 }, 'asphalt', 1.4);
  assert.equal(boosted.nitroActive, false, 'Nitro burst must end after timed duration');
  assert.ok((boosted.nitroCooldown ?? 0) > 5.0, `Nitro should enter cooldown (got ${boosted.nitroCooldown})`);

  // Attempting to trigger Nitro during cooldown must be ignored while charge climbs automatically
  const chargeMidCooldown = boosted.nitro ?? 0;
  runDynamics(boosted, { throttle: 0.5, brake: 0, steer: 0, dash: 0, nitro: 1 }, 'asphalt', 2.0);
  assert.equal(boosted.nitroActive, false, 'Nitro cannot re-trigger during cooldown');
  assert.ok(
    (boosted.nitro ?? 0) > chargeMidCooldown + 20,
    `Nitro must recharge automatically during cooldown (${chargeMidCooldown.toFixed(1)} -> ${(boosted.nitro ?? 0).toFixed(1)})`,
  );

  // Finish cooldown -> reaches 100% READY and can be triggered again!
  runDynamics(boosted, { throttle: 0.5, brake: 0, steer: 0, dash: 0, nitro: 0 }, 'asphalt', 5.5);
  assert.equal(boosted.nitroCooldown, 0, 'Cooldown should complete automatically');
  assert.ok((boosted.nitro ?? 0) >= 99.5, `Nitro should be fully charged at 100%, got ${boosted.nitro}`);

  runDynamics(boosted, { throttle: 1, brake: 0, steer: 0, dash: 0, nitro: 1 }, 'asphalt', FIXED_PHYSICS_DT);
  assert.equal(boosted.nitroActive, true, 'Nitro should activate again once automatic recharge completes');
});

test('off-track driving has NO artificial auto-slow speed cap; surface grip, rolling resistance, and braking distances differ physically', () => {
  // Entering grass at 50 m/s (180 km/h) must NOT artificially clamp to 68% of maxSpeed
  const onGrass = makeTestRacer('bmw_m4_gt3_2025');
  onGrass.vz = 50;
  onGrass.speed = 50;
  runDynamics(onGrass, { throttle: 1, brake: 0, steer: 0, dash: 0 }, 'grass', 1.0);
  assert.ok(
    onGrass.speed > 44,
    `Off-road grass should NOT slam an artificial speed limiter (speed after 1s at WOT: ${onGrass.speed.toFixed(1)} m/s)`,
  );

  // Sand has higher rolling resistance & slower acceleration from rest than asphalt
  const asphaltAccel = makeTestRacer('bmw_m4_gt3_2025');
  const sandAccel = makeTestRacer('bmw_m4_gt3_2025');
  runDynamics(asphaltAccel, { throttle: 1, brake: 0, steer: 0, dash: 0 }, 'asphalt', 2.5);
  runDynamics(sandAccel, { throttle: 1, brake: 0, steer: 0, dash: 0 }, 'sand', 2.5);
  assert.ok(
    sandAccel.speed < asphaltAccel.speed * 0.88,
    `Sand accel (${sandAccel.speed}) should be noticeably lower than asphalt (${asphaltAccel.speed})`,
  );

  // Snow has significantly longer braking distance than asphalt
  const asphaltBrake = makeTestRacer('bmw_m4_gt3_2025');
  const snowBrake = makeTestRacer('bmw_m4_gt3_2025');
  asphaltBrake.vz = 36;
  asphaltBrake.speed = 36;
  snowBrake.vz = 36;
  snowBrake.speed = 36;
  runDynamics(asphaltBrake, { throttle: 0, brake: 1, steer: 0, dash: 0 }, 'asphalt', 1.2);
  runDynamics(snowBrake, { throttle: 0, brake: 1, steer: 0, dash: 0 }, 'snow', 1.2);
  assert.ok(
    snowBrake.speed > asphaltBrake.speed + 8,
    `Snow braking leaves more residual speed (${snowBrake.speed.toFixed(1)}) than asphalt (${asphaltBrake.speed.toFixed(1)})`,
  );

  // Deep water imparts strong hydrodynamic drag
  const waterCar = makeTestRacer('bmw_m4_gt3_2025');
  waterCar.vz = 30;
  waterCar.speed = 30;
  runDynamics(waterCar, { throttle: 1, brake: 0, steer: 0, dash: 0 }, 'deep_water', 1.5);
  assert.ok(
    waterCar.speed < 18,
    `Deep water should impart strong hydrodynamic resistance (${waterCar.speed.toFixed(1)})`,
  );

  // Off-road surfaces produce measurable suspension heave movement
  const bumpy = makeTestRacer('lamborghini_urus_2019');
  bumpy.vz = 25;
  bumpy.speed = 25;
  let maxHeave = 0;
  const stats = getEffectiveStats(bumpy.car);
  for (let i = 0; i < 60; i++) {
    integrateVehicleDynamics(
      bumpy,
      { throttle: 0.7, brake: 0, steer: 0, dash: 0 },
      stats,
      {
        surface: 'dirt',
        weather: 'sunny',
        slopePitchRad: 0,
        airborne: false,
        onRoad: false,
        boostActive: false,
        allowDriving: true,
      },
      FIXED_PHYSICS_DT,
      DASH_DURATION,
      DASH_COOLDOWN,
    );
    bumpy.x += bumpy.vx * FIXED_PHYSICS_DT;
    bumpy.z += bumpy.vz * FIXED_PHYSICS_DT;
    maxHeave = Math.max(maxHeave, Math.abs(bumpy.suspensionHeave ?? 0));
  }
  assert.ok(maxHeave > 0.005, `Suspension should compress/rebound on uneven dirt (maxHeave=${maxHeave})`);
});

test('fixed-timestep simulation produces identical results across 30fps, 60fps, and 120fps frame rates', () => {
  const simulateAtFps = (fps: number) => {
    const track = compileTrack(STARTER_TRACKS[0], 200);
    const racer = createGridRacers(
      [{ id: 'p1', name: 'Driver', isBot: false, car: DEFAULT_CAR_CONFIG }],
      track,
    )[0];
    const acc = createFixedStepAccumulator();
    const frameDt = 1 / fps;
    let elapsedMs = 0;
    const totalFrames = fps * 3; // Exactly 3.0 seconds
    for (let f = 0; f < totalFrames; f++) {
      advanceFixedTimestep(acc, frameDt, (fixedDt) => {
        elapsedMs += fixedDt * 1000;
        stepVehicle(
          racer,
          { throttle: 1, brake: 0, steer: 0.25, dash: 0 },
          track,
          fixedDt,
          elapsedMs,
          3,
        );
      });
    }
    return { x: racer.x, z: racer.z, speed: racer.speed, heading: racer.heading };
  };

  const r30 = simulateAtFps(30);
  const r60 = simulateAtFps(60);
  const r120 = simulateAtFps(120);

  assert.ok(Math.hypot(r30.x - r60.x, r30.z - r60.z) < 0.05, '30fps vs 60fps position parity');
  assert.ok(Math.hypot(r120.x - r60.x, r120.z - r60.z) < 0.05, '120fps vs 60fps position parity');
  assert.ok(Math.abs(r30.speed - r60.speed) < 0.05, '30fps vs 60fps speed parity');
  assert.ok(Math.abs(r120.speed - r60.speed) < 0.05, '120fps vs 60fps speed parity');
});

test('surface classifiers cover circuit themes, custom biomes, weather, and open world water/snow/sand', () => {
  assert.equal(classifyCircuitSurface(true, 'alpine', 'sunny'), 'asphalt');
  assert.equal(classifyCircuitSurface(true, 'alpine', 'rainy'), 'wet_asphalt');
  assert.equal(classifyCircuitSurface(true, 'alpine', 'snowy'), 'snow');
  assert.equal(classifyCircuitSurface(false, 'alpine', 'sunny'), 'grass');
  assert.equal(classifyCircuitSurface(false, 'sunset', 'sunny'), 'sand');
  assert.equal(classifyCircuitSurface(false, 'midnight', 'sunny'), 'dirt');
  assert.equal(classifyCircuitSurface(false, 'alpine', 'sunny', 'desert-canyon'), 'sand');

  assert.equal(
    classifyOpenWorldSurface(
      { onRoad: false, onBridge: false, terrainY: OPEN_WORLD_WATER_Y - 1.2, zoneId: 'coastal', waterY: OPEN_WORLD_WATER_Y },
      'sunny',
    ),
    'deep_water',
  );
  assert.equal(
    classifyOpenWorldSurface(
      { onRoad: false, onBridge: false, terrainY: OPEN_WORLD_WATER_Y + 0.05, zoneId: 'coastal', waterY: OPEN_WORLD_WATER_Y },
      'sunny',
    ),
    'shallow_water',
  );
  assert.equal(
    classifyOpenWorldSurface(
      { onRoad: false, onBridge: false, terrainY: 32, zoneId: 'alpine', waterY: OPEN_WORLD_WATER_Y },
      'sunny',
    ),
    'snow',
  );
  assert.equal(
    classifyOpenWorldSurface(
      { onRoad: false, onBridge: false, terrainY: 8, zoneId: 'sunset', desertWeight: 0.7, waterY: OPEN_WORLD_WATER_Y },
      'sunny',
    ),
    'sand',
  );

  // Every defined surface profile has valid positive multipliers
  for (const profile of Object.values(SURFACE_PROFILES)) {
    assert.ok(profile.longitudinalGrip > 0 && profile.longitudinalGrip <= 1);
    assert.ok(profile.lateralGrip > 0 && profile.lateralGrip <= 1);
    assert.ok(profile.rollingResistance > 0);
  }
});

test('manual recovery places stuck vehicles safely upright on track/road, avoids rivals, and enforces cooldown', () => {
  const track = compileTrack(STARTER_TRACKS[0], 200);
  const racers = createGridRacers(
    [
      { id: 'p1', name: 'Player', isBot: false, car: DEFAULT_CAR_CONFIG },
      { id: 'p2', name: 'Blocker', isBot: true, car: DEFAULT_CAR_CONFIG },
    ],
    track,
  );
  const [player, blocker] = racers;

  // Put blocker right on centerline at t=0.1, put player off-road nearby
  const s = track.samples[Math.floor(track.samples.length * 0.1)];
  blocker.x = s.x;
  blocker.z = s.z;
  player.x = s.x + s.nx * 13.5;
  player.z = s.z + s.nz * 13.5;
  player.vx = 25;
  player.vz = -10;
  player.speed = 25;
  player.trackT = 0.1;

  const ok1 = recoverCircuitVehicle(player, track, racers);
  assert.equal(ok1, true);
  assert.equal(player.speed, 0);
  assert.ok(Math.hypot(player.x - blocker.x, player.z - blocker.z) >= 2.5, 'Should avoid overlapping blocker');
  assert.equal(player.recoveryCooldown, RECOVERY_COOLDOWN_SEC);

  // Immediate spam call must be rejected by cooldown
  const ok2 = recoverCircuitVehicle(player, track, racers);
  assert.equal(ok2, false, 'Recovery cooldown should reject immediate re-trigger');

  // Open world recovery from deep water snaps to nearest dry road
  const owRacers = createOpenWorldRacers([
    { id: 'ow1', name: 'Explorer', isBot: false, car: DEFAULT_CAR_CONFIG },
  ]);
  const explorer = owRacers[0];
  explorer.x = 2900;
  explorer.z = 2600;
  explorer.y = OPEN_WORLD_WATER_Y - 1;
  const owOk = recoverOpenWorldVehicle(explorer, owRacers);
  assert.equal(owOk, true);
  assert.ok((explorer.y ?? -10) > OPEN_WORLD_WATER_Y, 'Recovered open-world car should be on dry road');
  stepOpenWorldVehicle(explorer, { throttle: 0.5, brake: 0, steer: 0, dash: 0 }, FIXED_PHYSICS_DT, 16);
  assert.ok(explorer.surface === 'asphalt' || explorer.surface === 'wet_asphalt');
});

test('sanitizeVehicleConfig validates all 6 customization categories and rejects malicious strings', () => {
  const cleaned = sanitizeVehicleConfig({
    modelId: 'bmw_m4_gt3_2025',
    primaryColor: '#ff2200',
    secondaryColor: 'javascript:alert(1)',
    accentColor: '#00ffaa',
    finish: 'pearl',
    wheels: 'centerlock',
    rimColor: '#f59e0b',
    caliperColor: '#ef4444',
    tireStyle: 'yellow_letter',
    wing: 'swan_neck',
    bodyKit: 'widebody',
    decalPattern: 'dual_stripe',
    decalColor: '#ffffff',
    racingNumber: '42',
    headlightColor: '#38bdf8',
    taillightTint: 'smoked',
    underglowEnabled: true,
    underglowColor: '#a855f7',
    stats: { speed: 10, accel: 10, handling: 10, ram: 10 },
  });
  assert.ok(cleaned);
  assert.equal(cleaned.finish, 'pearl');
  assert.equal(cleaned.wheels, 'centerlock');
  assert.equal(cleaned.wing, 'swan_neck');
  assert.equal(cleaned.bodyKit, 'widebody');
  assert.equal(cleaned.decalPattern, 'dual_stripe');
  assert.equal(cleaned.racingNumber, '42');
  assert.equal(cleaned.secondaryColor, '#1e293b', 'Invalid color should fall back safely');
  assert.equal(
    cleaned.stats.speed + cleaned.stats.accel + cleaned.stats.handling + cleaned.stats.ram,
    24,
  );
  assert.equal(classifyVehicleClass(undefined, 'bruiser'), 'suv');
});

test('circuit fences behave as hard solid barriers aligned with rendered guardrails without penetration', async () => {
  const { projectOntoTrack } = await import('./trackMath');
  const { TRACK_BARRIER_INNER_FACE_OFFSET } = await import('./physics');
  const track = compileTrack(STARTER_TRACKS[0], 200);
  const halfRoad = track.def.roadWidth * 0.5;
  const [racer] = createGridRacers(
    [{ id: 'p1', name: 'WallTest', isBot: false, car: DEFAULT_CAR_CONFIG }],
    track,
  );

  // Drive straight into the right guardrail fence at high speed (45 m/s)
  const s = track.samples[20];
  racer.x = s.x + s.nx * (halfRoad + 1.0);
  racer.z = s.z + s.nz * (halfRoad + 1.0);
  racer.heading = Math.atan2(s.nx, s.nz);
  racer.vx = s.nx * 45;
  racer.vz = s.nz * 45;
  racer.speed = 45;
  racer.trackT = s.t;

  let maxLatObserved = 0;
  let maxWallImpact = 0;
  let reboundCount = 0;
  for (let i = 0; i < 30; i++) {
    const res = stepVehicle(
      racer,
      { throttle: 1, brake: 0, steer: 0, dash: 0 },
      track,
      FIXED_PHYSICS_DT,
      (i + 1) * 16.67,
      3,
      'sunny',
    );
    const proj = projectOntoTrack(racer.x, racer.z, track, racer.trackT);
    maxLatObserved = Math.max(maxLatObserved, Math.abs(proj.lateralOffset));
    maxWallImpact = Math.max(maxWallImpact, res.wallImpact);
    if (res.wallImpact > 0) {
      const outwardAfterHit = racer.vx * proj.sample.nx + racer.vz * proj.sample.nz;
      assert.ok(
        outwardAfterHit < 0,
        `Wall impact must immediately rebound outward velocity inward (got ${outwardAfterHit.toFixed(2)})`,
      );
      reboundCount++;
    }
  }

  assert.ok(
    maxLatObserved <= halfRoad + TRACK_BARRIER_INNER_FACE_OFFSET - 0.9,
    `Car penetrated fence! maxLat=${maxLatObserved.toFixed(2)} vs innerFace=${(halfRoad + TRACK_BARRIER_INNER_FACE_OFFSET).toFixed(2)}`,
  );
  assert.ok(reboundCount >= 1 && maxWallImpact > 0.3, `Hard fence slam should report wallImpact > 0.3 (got ${maxWallImpact.toFixed(2)})`);
});

test('steering left/right/reverse responds accurately and settles cleanly on release; Drift ON preserves straight speed and holds controllable slides', () => {
  // 1. Steering LEFT turns left (+heading) and settles immediately on release
  const leftCar = makeTestRacer('bmw_m4_gt3_2025');
  runDynamics(leftCar, { throttle: 1, brake: 0, steer: 0, dash: 0 }, 'asphalt', 2.5);
  runDynamics(leftCar, { throttle: 1, brake: 0, steer: -1, dash: 0 }, 'asphalt', 0.8);
  assert.ok(leftCar.heading > 0.7, `Steer left should turn decisively (+heading), got ${leftCar.heading}`);
  assert.ok(leftCar.x > 5, `Steer left should move toward +X (screen left), got x=${leftCar.x}`);
  runDynamics(leftCar, { throttle: 1, brake: 0, steer: 0, dash: 0 }, 'asphalt', 0.5);
  assert.ok(Math.abs(leftCar.yawRate ?? 0) < 0.08, `Releasing steering should settle yawRate near 0, got ${leftCar.yawRate}`);

  // 2. Steering RIGHT turns right (-heading, -X)
  const rightCar = makeTestRacer('bmw_m4_gt3_2025');
  runDynamics(rightCar, { throttle: 1, brake: 0, steer: 0, dash: 0 }, 'asphalt', 2.5);
  runDynamics(rightCar, { throttle: 1, brake: 0, steer: 1, dash: 0 }, 'asphalt', 0.8);
  assert.ok(rightCar.heading < -0.7, `Steer right should turn decisively (-heading), got ${rightCar.heading}`);
  assert.ok(rightCar.x < -5, `Steer right should move toward -X (screen right), got x=${rightCar.x}`);

  // 3. Reverse + Steer LEFT swings rear left (-heading, +X) without spinning out
  const revCar = makeTestRacer('bmw_m4_gt3_2025');
  runDynamics(revCar, { throttle: 0, brake: 1, steer: -1, dash: 0 }, 'asphalt', 1.5);
  assert.ok(revCar.speed < -8 && revCar.speed >= -14.1, `Reverse speed should be smooth & capped, got ${revCar.speed}`);
  assert.ok(revCar.heading < -0.4 && revCar.heading > -2.0, `Reverse + Left should swing rear left smoothly (-heading), got ${revCar.heading}`);

  // 4. Drift Mode ON straight-line speed matches Drift OFF (no artificial straight-line brake drag)
  const straightGrip = makeTestRacer('bmw_m4_gt3_2025');
  const straightDrift = makeTestRacer('bmw_m4_gt3_2025');
  runDynamics(straightGrip, { throttle: 1, brake: 0, steer: 0, dash: 0, handbrake: 0 }, 'asphalt', 2.5);
  runDynamics(straightDrift, { throttle: 1, brake: 0, steer: 0, dash: 0, handbrake: 1 }, 'asphalt', 2.5);
  assert.ok(
    Math.abs(straightDrift.speed - straightGrip.speed) < 0.5,
    `Drift Mode ON should not slow straight-line driving (${straightDrift.speed.toFixed(1)} vs ${straightGrip.speed.toFixed(1)})`,
  );

  // 5. Drift Mode ON cornering holds a controlled 15-36 deg slide without spinning out, then straightens on release
  runDynamics(straightDrift, { throttle: 1, brake: 0, steer: -1, dash: 0, handbrake: 1 }, 'asphalt', 1.0);
  const slipDeg = Math.abs(((straightDrift.slipAngle ?? 0) * 180) / Math.PI);
  assert.ok(
    slipDeg >= 15 && slipDeg <= 38,
    `Drift Mode ON should hold controllable 15-38 deg slip angle, got ${slipDeg.toFixed(1)} deg`,
  );
  assert.ok((straightDrift.driftFactor ?? 0) > 0.6, 'Drift Mode ON cornering should register strong driftFactor');
  runDynamics(straightDrift, { throttle: 1, brake: 0, steer: 0, dash: 0, handbrake: 1 }, 'asphalt', 0.5);
  assert.ok(
    Math.abs(straightDrift.yawRate ?? 0) < 0.08,
    `Releasing steering in Drift Mode ON should straighten cleanly, got yawRate=${straightDrift.yawRate}`,
  );
});


