import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFreehandTrack,
  buildTrackPreviewSummary,
  compileTrack,
  computeTrackTurnSignage,
  FREEHAND_WORLD_SPAN,
  generateAutoSketchLoop,
  getTrackSlopePitch,
  MIN_TRACK_LENGTH,
  projectOntoTrack,
  sampleTrackAt,
  sampleTrackSurfaceElevation,
  STARTER_TRACKS,
} from './trackMath';
import {
  computeBotInput,
  createGridRacers,
  DASH_COOLDOWN,
  DASH_DURATION,
  DEFAULT_CAR_CONFIG,
  getEffectiveStats,
  reconcileRacerFromServer,
  resolveObstacleCollisions,
  resolvePlacedPropCollisions,
  resolveVehicleCollisions,
  stepVehicle,
  updateStandings,
} from './physics';
import { buildWorldOBBs } from './propColliders';

test('starter tracks compile cleanly with uniform arc-length samples and turn signage', () => {
  assert.equal(STARTER_TRACKS.length, 5);
  const longTrackIds = new Set(['pacific-coastline', 'sakura-pass']);
  for (const def of STARTER_TRACKS) {
    const compiled = compileTrack(def, 200);
    assert.equal(compiled.samples.length, 200);
    const minLen = longTrackIds.has(def.id) ? 1000 : 500;
    assert.ok(compiled.totalLength > minLen, `${def.name} length should exceed ${minLen}m`);
    const p0 = compiled.samples[0];
    assert.ok(Math.abs(Math.hypot(p0.tx, p0.tz) - 1) < 1e-4);
    assert.ok(Math.abs(Math.hypot(p0.nx, p0.nz) - 1) < 1e-4);

    const signage = computeTrackTurnSignage(compiled);
    assert.ok(signage.apexChevrons.length >= 2, `${def.name} should detect apex chevrons`);
    assert.ok(signage.brakingBoards.length >= 3, `${def.name} should place 150/100/50 braking boards`);

    const summary = buildTrackPreviewSummary(def);
    assert.ok(summary.svgPath.startsWith('M') && summary.svgPath.endsWith('Z'));
    assert.ok(summary.lengthMeters > minLen);
    assert.ok(summary.cornerCount >= 4);
  }
});

test('freehand track validator accepts clean loops and rejects self-intersecting figure-8s', () => {
  // Clean circle in [0..1]
  const circle = Array.from({ length: 24 }, (_, i) => {
    const a = (i / 24) * Math.PI * 2;
    return { x: 0.5 + Math.cos(a) * 0.35, z: 0.5 + Math.sin(a) * 0.35 };
  });
  const ok = buildFreehandTrack(circle);
  assert.equal(ok.valid, true);
  assert.ok(ok.estimatedLength >= MIN_TRACK_LENGTH);

  // Small loop under 1000m is rejected with minimum length message
  const tinyCircle = Array.from({ length: 24 }, (_, i) => {
    const a = (i / 24) * Math.PI * 2;
    return { x: 0.5 + Math.cos(a) * 0.2, z: 0.5 + Math.sin(a) * 0.2 };
  });
  const tooShort = buildFreehandTrack(tinyCircle);
  assert.equal(tooShort.valid, false);
  assert.match(tooShort.reason ?? '', /1000m/);

  // Self-intersecting bowtie
  const bowtie = [
    { x: 0.2, z: 0.2 },
    { x: 0.8, z: 0.8 },
    { x: 0.8, z: 0.2 },
    { x: 0.2, z: 0.8 },
    { x: 0.2, z: 0.5 },
    { x: 0.5, z: 0.5 },
    { x: 0.8, z: 0.5 },
    { x: 0.5, z: 0.2 },
  ];
  const bad = buildFreehandTrack(bowtie);
  assert.equal(bad.valid, false);
});

test('generateAutoSketchLoop produces diverse valid random circuits all >= 1000m', () => {
  let seed = 1337;
  const seededRng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  let prevArch: number | undefined;
  const lengths = new Set<number>();
  const archetypes = new Set<number>();

  for (let i = 0; i < 20; i++) {
    const res = generateAutoSketchLoop(seededRng, prevArch);
    const val = buildFreehandTrack(res.points, FREEHAND_WORLD_SPAN);
    assert.equal(val.valid, true, `Auto-sketch iteration ${i} should be valid: ${val.reason}`);
    assert.ok(res.estimatedLength >= MIN_TRACK_LENGTH, `Length ${res.estimatedLength} must be >= 1000m`);
    assert.ok(val.estimatedLength >= MIN_TRACK_LENGTH);
    if (prevArch !== undefined) {
      assert.notEqual(res.archetype, prevArch, 'Consecutive clicks should vary circuit archetype');
    }
    prevArch = res.archetype;
    archetypes.add(res.archetype);
    lengths.add(Math.round(res.estimatedLength));
  }

  assert.ok(archetypes.size >= 4, `Expected >= 4 distinct archetypes, got ${archetypes.size}`);
  assert.ok(lengths.size >= 12, `Expected varied loop lengths across runs, got ${lengths.size}`);
});

test('lateral ram dash activates, enters cooldown, and knocks rival car sideways', () => {
  const track = compileTrack(STARTER_TRACKS[0], 200);
  const racers = createGridRacers(
    [
      { id: 'p1', name: 'Attacker', isBot: false, car: DEFAULT_CAR_CONFIG },
      {
        id: 'p2',
        name: 'Victim',
        isBot: true,
        car: { ...DEFAULT_CAR_CONFIG, chassis: 'wedge' },
      },
    ],
    track,
  );

  // Place Victim directly to the right of Attacker
  const attacker = racers[0];
  const victim = racers[1];
  attacker.x = 0;
  attacker.z = 0;
  attacker.heading = 0; // forward = +Z, right = (-1, 0)
  victim.x = -2.2;
  victim.z = 0;
  victim.heading = 0;

  const stepRes = stepVehicle(
    attacker,
    { throttle: 1, brake: 0, steer: 0, dash: 1 },
    track,
    0.016,
    1000,
    3,
  );
  assert.equal(stepRes.dashed, true);
  assert.ok(attacker.dashTimer > 0 && attacker.dashTimer <= DASH_DURATION);
  assert.ok(attacker.dashCooldown > 0 && attacker.dashCooldown <= DASH_COOLDOWN);

  // Move closer to overlap and resolve collision
  victim.x = attacker.x - 1.8;
  victim.z = attacker.z;
  const hits = resolveVehicleCollisions(racers, 1016);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].attackerId, 'p1');
  assert.equal(attacker.ramHits, 1);
  assert.ok(victim.stunTimer > 0);
  assert.ok(Math.hypot(victim.vx, victim.vz) > 15);
});

test('online reconciliation replays only inputs not yet applied by the server', () => {
  const track = compileTrack(STARTER_TRACKS[0], 200);
  const authoritative = createGridRacers(
    [{ id: 'p1', name: 'Driver', isBot: false, car: DEFAULT_CAR_CONFIG }],
    track,
  )[0];
  const predicted = { ...authoritative, x: 100, z: 100 };
  const acknowledgedFrame = {
    sequence: 1,
    input: { throttle: 1, brake: 0, steer: 0, dash: 0 as const },
    dt: 0.05,
  };
  const pendingFrame = { ...acknowledgedFrame, sequence: 2 };
  const expected = { ...authoritative };
  stepVehicle(expected, pendingFrame.input, track, pendingFrame.dt, 50, 3);

  const visualCorrection = { x: 2, z: -1, heading: Math.PI * 1.9 };
  const renderedBefore = {
    x: predicted.x + visualCorrection.x,
    z: predicted.z + visualCorrection.z,
    heading: predicted.heading + visualCorrection.heading,
  };
  const result = reconcileRacerFromServer(
    predicted,
    authoritative,
    1,
    [acknowledgedFrame, pendingFrame],
    track,
    0,
    3,
    visualCorrection,
  );

  assert.deepEqual(result.pendingInputs, [pendingFrame]);
  assert.equal(result.elapsedMs, 50);
  assert.equal(predicted.x, expected.x);
  assert.equal(predicted.z, expected.z);
  assert.ok(Math.abs(predicted.x + result.visualCorrection.x - renderedBefore.x) < 1e-9);
  assert.ok(Math.abs(predicted.z + result.visualCorrection.z - renderedBefore.z) < 1e-9);
  assert.ok(
    Math.abs(
      Math.atan2(
        Math.sin(predicted.heading + result.visualCorrection.heading - renderedBefore.heading),
        Math.cos(predicted.heading + result.visualCorrection.heading - renderedBefore.heading),
      ),
    ) < 1e-9,
  );
});

test('chassis modifiers and 15-car catalog specs produce distinct effective capabilities', () => {
  const bruiserStats = getEffectiveStats({ ...DEFAULT_CAR_CONFIG, modelId: undefined, chassis: 'bruiser' });
  const wedgeStats = getEffectiveStats({ ...DEFAULT_CAR_CONFIG, modelId: undefined, chassis: 'wedge' });
  assert.ok(bruiserStats.ramForce > wedgeStats.ramForce);
  assert.ok(wedgeStats.maxSpeed > bruiserStats.maxSpeed);

  const ferrariStats = getEffectiveStats({ ...DEFAULT_CAR_CONFIG, modelId: 'ferrari_sf26_2026' });
  const cadillacStats = getEffectiveStats({ ...DEFAULT_CAR_CONFIG, modelId: 'cadillac_ctsv_2004' });
  const mclarenStats = getEffectiveStats({ ...DEFAULT_CAR_CONFIG, modelId: 'mclaren_mcl40_2026' });
  assert.ok(ferrariStats.maxSpeed > cadillacStats.maxSpeed);
  assert.ok(cadillacStats.ramForce > ferrariStats.ramForce);
  assert.ok(mclarenStats.turnRate > cadillacStats.turnRate);
});

test('checkpoint and lap progression advances sequentially and updates standings', () => {
  const track = compileTrack(STARTER_TRACKS[0], 200);
  const racers = createGridRacers(
    [
      { id: 'r1', name: 'Lead', isBot: false, car: DEFAULT_CAR_CONFIG },
      { id: 'r2', name: 'Trail', isBot: true, car: DEFAULT_CAR_CONFIG },
    ],
    track,
  );

  const r1 = racers[0];
  // Simulate stepping through checkpoints 1 -> 2 -> 3 -> start/finish
  const checkpointsT = [0.25, 0.52, 0.78, 0.90, 0.04];
  let elapsed = 5000;
  for (const t of checkpointsT) {
    const s = projectOntoTrack(
      track.samples[Math.floor(t * 200)].x,
      track.samples[Math.floor(t * 200)].z,
      track,
    );
    r1.x = s.sample.x;
    r1.z = s.sample.z;
    elapsed += 4000;
    stepVehicle(r1, { throttle: 0, brake: 0, steer: 0, dash: 0 }, track, 0.016, elapsed, 2);
  }

  assert.equal(r1.lap, 2);
  assert.ok(r1.bestLapMs !== null && r1.bestLapMs > 0);
  updateStandings(racers);
  assert.equal(r1.position, 1);
});

test('obstacle collisions bounce off solid barricades and scatter breakable cone clusters on cooldown', () => {
  const track = compileTrack(STARTER_TRACKS[0], 200);
  const racers = createGridRacers(
    [{ id: 'p1', name: 'Tester', isBot: false, car: DEFAULT_CAR_CONFIG }],
    track,
  );
  const player = racers[0];
  const brokenMap = new Map<string, number>();

  // Test solid barricade collision
  const barricade = track.def.obstacles!.find((o) => o.kind === 'barricade')!;
  const bSample = sampleTrackAt(track, barricade.t);
  player.x = bSample.x + bSample.nx * barricade.lateral - bSample.tx * 1.5;
  player.z = bSample.z + bSample.nz * barricade.lateral - bSample.tz * 1.5;
  player.vx = bSample.tx * 30;
  player.vz = bSample.tz * 30;

  const obsHits = resolveObstacleCollisions(racers, track, brokenMap, 10_000);
  assert.equal(obsHits.length, 1);
  assert.equal(obsHits[0].kind, 'obstacle');
  assert.ok(player.stunTimer > 0);

  // Test breakable cone cluster collision + 6s cooldown
  const cone = track.def.obstacles!.find((o) => o.kind === 'cone_cluster')!;
  const cSample = sampleTrackAt(track, cone.t);
  player.x = cSample.x + cSample.nx * cone.lateral;
  player.z = cSample.z + cSample.nz * cone.lateral;
  player.vx = cSample.tx * 20;
  player.vz = cSample.tz * 20;

  const coneHits1 = resolveObstacleCollisions(racers, track, brokenMap, 10_500);
  assert.equal(coneHits1.length, 1);
  assert.equal(coneHits1[0].kind, 'cone');
  assert.ok((brokenMap.get(cone.id) ?? 0) > 10_500);

  // While broken, second pass does not collide again
  const coneHits2 = resolveObstacleCollisions(racers, track, brokenMap, 12_000);
  assert.equal(coneHits2.length, 0);

  // After 6s cooldown expires, cone respawns
  const coneHits3 = resolveObstacleCollisions(racers, track, brokenMap, 17_000);
  assert.equal(coneHits3.length, 1);
});

test('AI computeBotInput steers away from solid obstacles ahead', () => {
  const track = compileTrack(STARTER_TRACKS[0], 200);
  const barricade = track.def.obstacles!.find((o) => o.kind === 'barricade')!;
  const aheadSample = sampleTrackAt(track, ((barricade.t - 0.03) % 1 + 1) % 1);
  const racers = createGridRacers(
    [{ id: 'bot-0', name: 'Bot', isBot: true, car: DEFAULT_CAR_CONFIG }],
    track,
  );
  const bot = racers[0];
  bot.x = aheadSample.x + aheadSample.nx * barricade.lateral;
  bot.z = aheadSample.z + aheadSample.nz * barricade.lateral;
  bot.heading = Math.atan2(aheadSample.tx, aheadSample.tz);
  bot.speed = 35;
  bot.trackT = aheadSample.t;

  const inp = computeBotInput(bot, racers, track, 1); // botIndex 1 prefers lane 0, obstacle at -4.2 -> steers clear
  assert.ok(Math.abs(inp.steer) > 0.05);
});

test('isValidGlbBuffer accepts binary glTF headers and rejects HTML fallback responses', async () => {
  const { isValidGlbBuffer } = await import('./glbValidation');
  const htmlBytes = new TextEncoder().encode('<!doctype html><html></html>').buffer;
  assert.equal(isValidGlbBuffer(htmlBytes), false);

  const shortBuf = new Uint8Array([0x67, 0x6c, 0x54, 0x46]).buffer;
  assert.equal(isValidGlbBuffer(shortBuf), false);

  const validGlb = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]).buffer;
  assert.equal(isValidGlbBuffer(validGlb), true);
});

test('getCarPerformanceSummary computes valid tier, rating, and telemetry metrics', async () => {
  const { getCarPerformanceSummary } = await import('./physics');
  const stock = getCarPerformanceSummary(DEFAULT_CAR_CONFIG);
  assert.ok(stock.rating >= 220 && stock.rating <= 410);
  assert.ok(['B', 'A', 'A+', 'S', 'S+'].includes(stock.tier));
  assert.ok(stock.topSpeedKmh > 160);
  assert.ok(stock.zeroToHundredSec > 1.0 && stock.zeroToHundredSec < 10.0);

  const tunedUp = getCarPerformanceSummary({
    ...DEFAULT_CAR_CONFIG,
    modelId: 'ferrari_sf26_2026',
    stats: { speed: 10, accel: 10, handling: 2, ram: 2 },
  });
  assert.ok(tunedUp.rating > stock.rating);
});

test('hudSettings supports individual per-element positioning, scale, opacity clamping, and normalization', async () => {
  const {
    createDefaultHudSettings,
    HUD_ELEMENT_IDS,
    HUD_LIMITS,
    normalizeHudSettings,
    stepHudOpacity,
    stepHudScale,
    updateHudElement,
  } = await import('./hudSettings');

  const defaults = createDefaultHudSettings();
  assert.equal(HUD_ELEMENT_IDS.length, 16);
  assert.equal(defaults.stats.scale, 1);
  assert.equal(defaults.throttleBtn.opacity, 1);
  assert.equal(defaults.cameraBtn.scale, 1);
  assert.equal(defaults.recoverBtn.scale, 1);
  assert.equal(defaults.nitroBtn.scale, 1);
  assert.equal(defaults.handbrakeBtn.scale, 1);

  // Moving one individual button does not move its neighbors
  const movedThrottle = updateHudElement(defaults, 'throttleBtn', { offsetX: 18, offsetY: -12 });
  assert.equal(movedThrottle.throttleBtn.offsetX, 18);
  assert.equal(movedThrottle.throttleBtn.offsetY, -12);
  assert.equal(movedThrottle.brakeBtn.offsetX, 0);
  assert.equal(movedThrottle.brakeBtn.offsetY, 0);

  const movedPause = updateHudElement(movedThrottle, 'pauseBtn', { offsetX: -120, offsetY: 99 });
  assert.equal(movedPause.pauseBtn.offsetX, HUD_LIMITS.offsetMin);
  assert.equal(movedPause.pauseBtn.offsetY, HUD_LIMITS.offsetMax);
  assert.equal(movedPause.muteBtn.offsetX, 0);
  assert.equal(movedPause.settingsBtn.offsetX, 0);

  // Scale increase / decrease globally & per-element
  const scaledUp = stepHudScale(defaults, 'all', 0.25);
  assert.equal(scaledUp.speedo.scale, 1.25);
  assert.equal(scaledUp.steerLeftBtn.scale, 1.25);
  const scaledDown = stepHudScale(defaults, 'speedo', -1.0);
  assert.equal(scaledDown.speedo.scale, HUD_LIMITS.scaleMin);

  // Opacity decrease / increase with clamping
  const faded = stepHudOpacity(defaults, 'all', -0.45);
  assert.equal(faded.ramRightBtn.opacity, 0.55);
  const minFaded = stepHudOpacity(defaults, 'muteBtn', -5);
  assert.equal(minFaded.muteBtn.opacity, HUD_LIMITS.opacityMin);

  // Normalization recovers safely from partial/corrupt data & legacy batch keys
  const normalized = normalizeHudSettings({
    stats: { offsetX: 12, scale: 99, opacity: -2 },
    leftControls: { offsetX: 8, offsetY: -5, scale: 1.1, opacity: 0.8 },
  });
  assert.equal(normalized.stats.offsetX, 12);
  assert.equal(normalized.stats.scale, HUD_LIMITS.scaleMax);
  assert.equal(normalized.stats.opacity, HUD_LIMITS.opacityMin);
  assert.equal(normalized.throttleBtn.offsetX, 8);
  assert.equal(normalized.brakeBtn.offsetY, -5);
  assert.equal(normalized.minimap.scale, 1);
});

test('all starter track themes and referenced environment GLB and texture assets exist cleanly', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { isValidGlbBuffer } = await import('./glbValidation');

  const themes = new Set(STARTER_TRACKS.map((t) => t.theme));
  assert.equal(themes.has('alpine'), true);
  assert.equal(themes.has('sunset'), true);
  assert.equal(themes.has('midnight'), true);
  assert.equal(themes.has('coastal'), true);
  assert.equal(themes.has('sakura'), true);

  const envSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/game/envAssets.ts'), 'utf8');
  const glbMatches = [...envSrc.matchAll(/file:\s*'(\/models\/env\/[^']+\.glb)'/g)].map((m) => m[1]);
  assert.ok(glbMatches.length >= 25, `Expected >= 25 environment GLB paths, got ${glbMatches.length}`);

  for (const rel of glbMatches) {
    const abs = path.resolve(process.cwd(), 'public', rel.replace(/^\//, ''));
    assert.equal(fs.existsSync(abs), true, `Missing env GLB: ${rel}`);
    const bytes = fs.readFileSync(abs);
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    assert.equal(isValidGlbBuffer(buf), true, `Invalid GLB header in ${rel}`);
  }

  const colormapAbs = path.resolve(process.cwd(), 'public/models/env/Textures/colormap.png');
  assert.equal(fs.existsSync(colormapAbs), true, 'Missing city GLB colormap.png');

  const texMatches = [...envSrc.matchAll(/'(\/src\/assets\/images\/[^']+)'/g)].map((m) => m[1]);
  assert.ok(texMatches.length >= 7, `Expected >= 7 environment textures, got ${texMatches.length}`);
  for (const rel of texMatches) {
    const abs = path.resolve(process.cwd(), rel.replace(/^\//, ''));
    assert.equal(fs.existsSync(abs), true, `Missing env texture: ${rel}`);
    assert.ok(fs.statSync(abs).size > 10_000, `Env texture looks empty: ${rel}`);
  }
});

test('weather presets resolve distinct RaceEngine lighting, sky, road surface, and particle profiles', async () => {
  const {
    WEATHER_PRESETS,
    getDefaultWeatherForTheme,
    isTrackTheme,
    isWeatherPreset,
    resolveEnvironmentLighting,
  } = await import('./weather');

  assert.deepEqual(
    WEATHER_PRESETS.map((p) => p.id),
    ['sunny', 'cloudy', 'rainy', 'storm', 'sunset', 'night', 'foggy', 'snowy'],
  );
  assert.equal(isWeatherPreset('sunny'), true);
  assert.equal(isWeatherPreset('cloudy'), true);
  assert.equal(isWeatherPreset('rainy'), true);
  assert.equal(isWeatherPreset('storm'), true);
  assert.equal(isWeatherPreset('sunset'), true);
  assert.equal(isWeatherPreset('night'), true);
  assert.equal(isWeatherPreset('foggy'), true);
  assert.equal(isWeatherPreset('snowy'), true);
  assert.equal(isWeatherPreset('blizzard'), false);

  assert.equal(isTrackTheme('coastal'), true);
  assert.equal(isTrackTheme('sakura'), true);
  assert.equal(isTrackTheme('volcano'), false);

  assert.equal(getDefaultWeatherForTheme('alpine'), 'sunny');
  assert.equal(getDefaultWeatherForTheme('sunset'), 'sunset');
  assert.equal(getDefaultWeatherForTheme('midnight'), 'night');
  assert.equal(getDefaultWeatherForTheme('coastal'), 'sunny');
  assert.equal(getDefaultWeatherForTheme('sakura'), 'sunny');

  for (const theme of ['alpine', 'sunset', 'midnight', 'coastal', 'sakura'] as const) {
    const sunny = resolveEnvironmentLighting(theme, 'sunny');
    const cloudy = resolveEnvironmentLighting(theme, 'cloudy');
    const rainy = resolveEnvironmentLighting(theme, 'rainy');
    const storm = resolveEnvironmentLighting(theme, 'storm');
    const sunset = resolveEnvironmentLighting(theme, 'sunset');
    const night = resolveEnvironmentLighting(theme, 'night');
    const foggy = resolveEnvironmentLighting(theme, 'foggy');
    const snowy = resolveEnvironmentLighting(theme, 'snowy');

    assert.equal(sunny.skyMode, 'sunny');
    assert.equal(sunny.hasRain, false);
    assert.equal(sunny.hasSnow, false);
    assert.equal(sunny.showStars, false);
    assert.ok(sunny.sunIntensity >= 2.5, 'Sunny key light should create strong outdoor contrast');
    const keyFillRatio = sunny.sunIntensity / sunny.hemiIntensity;
    assert.ok(
      keyFillRatio >= 4.0 && keyFillRatio <= 6.5,
      `Sunny key-to-fill ratio should stay balanced for crisp readable shadows, got ${keyFillRatio}`,
    );
    assert.ok(sunny.envMapIntensity <= 0.46, 'Outdoor IBL must stay controlled to avoid washed-out glare');
    assert.ok(sunny.roadRoughness >= 0.8, 'Dry sunny asphalt should be matte tarmac');
    assert.ok(sunny.roadMetalness <= 0.05, 'Dry sunny asphalt should not be metallic');
    assert.ok(sunny.roadEnvIntensity <= 0.3, 'Dry sunny asphalt should not reflect like a mirror');
    assert.ok(sunny.bloomThreshold >= 0.93, 'Sunny bloom should only catch intense highlights');
    assert.ok(sunny.puddleIntensity <= 0.1);

    for (const preset of [sunny, cloudy, rainy, storm, sunset, night, foggy, snowy]) {
      assert.ok(
        preset.envMapIntensity > 0 && preset.envMapIntensity <= 0.5,
        `Outdoor envMapIntensity should stay <= 0.50 for ${theme}/${preset.weather}, got ${preset.envMapIntensity}`,
      );
      assert.ok(
        preset.brightness >= 0,
        `Brightness should stay non-negative to avoid shadow crushing for ${theme}/${preset.weather}`,
      );
    }

    const { applyFilmicContrastGrade } = await import('./weather');
    const negOut = applyFilmicContrastGrade([-0.2, 0.0, 0.000001], 0.0, sunny.contrast, sunny.saturation);
    const shadowOut = applyFilmicContrastGrade([0.015, 0.018, 0.022], 0.0, sunny.contrast, sunny.saturation);
    const asphaltOut = applyFilmicContrastGrade([0.16, 0.17, 0.18], 0.0, sunny.contrast, sunny.saturation);
    const hiOut = applyFilmicContrastGrade([0.85, 0.9, 1.4], 0.0, sunny.contrast, sunny.saturation);
    for (const triple of [negOut, shadowOut, asphaltOut, hiOut]) {
      for (const ch of triple) {
        assert.ok(Number.isFinite(ch) && ch >= 0 && ch <= 1, `Expected finite [0,1] channel, got ${ch}`);
      }
    }
    assert.ok(negOut[0] === 0 && shadowOut[0] > 0, 'Shadows must remain visible and never invert to white');
    assert.ok(shadowOut[0] < asphaltOut[0] && asphaltOut[0] < hiOut[0], 'Contrast curve must remain strictly monotonic');

    assert.equal(cloudy.skyMode, 'cloudy');
    assert.equal(cloudy.hasRain, false);
    assert.ok(cloudy.cloudDarkness > sunny.cloudDarkness);
    assert.ok(cloudy.fogFar < sunny.fogFar);

    assert.equal(rainy.skyMode, 'rainy');
    assert.equal(rainy.hasRain, true);
    assert.equal(rainy.showStars, false);
    assert.ok(rainy.fogFar < sunny.fogFar, 'Rainy fog should reduce visibility compared to sunny');
    assert.ok(rainy.roadRoughness <= 0.25, 'Rainy asphalt should be wet and reflective');
    assert.ok(rainy.roadMetalness >= 0.3);
    assert.ok(rainy.puddleIntensity >= 0.65);
    assert.ok(rainy.headlightIntensity >= 0.5);
    assert.ok(rainy.lightPostCount >= 20);

    assert.equal(storm.skyMode, 'storm');
    assert.equal(storm.hasRain, true);
    assert.equal(storm.hasLightning, true);
    assert.ok(storm.rainIntensity > rainy.rainIntensity);
    assert.ok(storm.puddleIntensity > rainy.puddleIntensity);
    assert.ok(storm.fogDensity > rainy.fogDensity);
    assert.ok(storm.floodlightIntensity >= 0.8);

    assert.equal(sunset.skyMode, 'sunset');
    assert.equal(sunset.hasRain, false);
    assert.ok(sunset.sunDirection[1] <= 0.25);
    assert.ok(sunset.bloomIntensity > sunny.bloomIntensity);

    assert.equal(night.skyMode, 'night');
    assert.equal(night.showStars, true);
    assert.ok(night.headlightIntensity >= 0.95);
    assert.ok(night.floodlightIntensity >= 0.95);
    assert.ok(night.sunIntensity < sunny.sunIntensity);

    assert.equal(foggy.skyMode, 'foggy');
    assert.equal(foggy.hasMist, true);
    assert.equal(foggy.fogType, 'exp2');

    assert.equal(snowy.skyMode, 'snowy');
    assert.equal(snowy.hasSnow, true);
    assert.equal(snowy.snowCover, 1.0);
    assert.notEqual(snowy.fogColor, sunny.fogColor);
  }

  const { computeNextAmbientDelayMs, resolveAmbientAudioProfile } = await import('./weather');
  const sunnyAudio = resolveAmbientAudioProfile('sunny');
  const cloudyAudio = resolveAmbientAudioProfile('cloudy');
  const rainyAudio = resolveAmbientAudioProfile('rainy');
  const stormAudio = resolveAmbientAudioProfile('storm');
  const sunsetAudio = resolveAmbientAudioProfile('sunset');
  const nightAudio = resolveAmbientAudioProfile('night');
  const foggyAudio = resolveAmbientAudioProfile('foggy');
  const snowyAudio = resolveAmbientAudioProfile('snowy');

  assert.equal(sunnyAudio.mode, 'breeze');
  assert.equal(sunnyAudio.eventKind, 'none');
  assert.equal(computeNextAmbientDelayMs(sunnyAudio, 0.5), 0);

  assert.equal(cloudyAudio.mode, 'wind_gust');
  assert.equal(cloudyAudio.eventKind, 'none');

  assert.equal(rainyAudio.mode, 'rain_storm');
  assert.equal(rainyAudio.eventKind, 'thunder');
  assert.ok(rainyAudio.bedVolume > sunnyAudio.bedVolume);
  assert.equal(computeNextAmbientDelayMs(rainyAudio, 0), rainyAudio.eventMinIntervalMs);
  assert.equal(computeNextAmbientDelayMs(rainyAudio, 1), rainyAudio.eventMaxIntervalMs);

  assert.equal(stormAudio.mode, 'rain_storm');
  assert.equal(stormAudio.eventKind, 'thunder');
  assert.ok(stormAudio.bedVolume >= rainyAudio.bedVolume);

  assert.equal(sunsetAudio.mode, 'breeze');
  assert.equal(sunsetAudio.eventKind, 'none');

  assert.equal(nightAudio.mode, 'night_crickets');
  assert.equal(nightAudio.eventKind, 'crickets');

  assert.equal(foggyAudio.mode, 'fog_hush');
  assert.equal(foggyAudio.eventKind, 'none');

  assert.equal(snowyAudio.mode, 'blizzard_wind');
  assert.equal(snowyAudio.eventKind, 'wind_howl');
  assert.equal(computeNextAmbientDelayMs(snowyAudio, 0), snowyAudio.eventMinIntervalMs);
  assert.equal(computeNextAmbientDelayMs(snowyAudio, 1), snowyAudio.eventMaxIntervalMs);
});

test('buildTrackCardMetrics computes rounded arena area, km lap length, counts, and SVG path', async () => {
  const { buildTrackCardMetrics } = await import('./trackMath');
  const marina = STARTER_TRACKS.find((t) => t.id === 'midnight-marina')!;
  const canyon = STARTER_TRACKS.find((t) => t.id === 'canyon-switchback')!;

  const marinaMetrics = buildTrackCardMetrics(marina);
  assert.ok(marinaMetrics.svgPath.startsWith('M') && marinaMetrics.svgPath.endsWith('Z'));
  assert.equal(marinaMetrics.areaWidthMeters, 330);
  assert.equal(marinaMetrics.areaDepthMeters, 250);
  assert.equal(marinaMetrics.lapKmLabel, '1.0 km');
  assert.equal(marinaMetrics.roadWidth, 20);
  assert.equal(marinaMetrics.boostCount, 4);
  assert.equal(marinaMetrics.hazardCount, 5);

  const canyonMetrics = buildTrackCardMetrics(canyon);
  assert.ok(canyonMetrics.svgPath.startsWith('M') && canyonMetrics.svgPath.endsWith('Z'));
  assert.equal(canyonMetrics.areaWidthMeters, 310);
  assert.equal(canyonMetrics.areaDepthMeters, 290);
  assert.equal(canyonMetrics.lapKmLabel, '1.1 km');
  assert.equal(canyonMetrics.roadWidth, 17);
  assert.equal(canyonMetrics.boostCount, 3);
  assert.equal(canyonMetrics.hazardCount, 5);
});

test('computeGarageCameraFraming prevents 3D car from overlapping left stats panel across viewports', async () => {
  const { computeGarageCameraFraming } = await import('./garageCamera');

  const landscapeCases: Array<{ label: string; w: number; h: number; statsRightPx: number }> = [
    { label: 'desktop 1920x1080 stacked', w: 1920, h: 1080, statsRightPx: 320 },
    { label: 'desktop 1440x900 stacked', w: 1440, h: 900, statsRightPx: 318 },
    { label: 'laptop 1280x720 stacked', w: 1280, h: 720, statsRightPx: 304 },
    { label: 'preview 1000x800 stacked', w: 1000, h: 800, statsRightPx: 260 },
    { label: 'tablet 1024x576 stacked', w: 1024, h: 576, statsRightPx: 260 },
    { label: 'phone landscape 844x390', w: 844, h: 390, statsRightPx: 360 },
    { label: 'compact landscape 740x390', w: 740, h: 390, statsRightPx: 332 },
    { label: 'small phone landscape 667x375', w: 667, h: 375, statsRightPx: 318 },
  ];

  for (const c of landscapeCases) {
    const frame = computeGarageCameraFraming(c.w, c.h, c.statsRightPx);
    assert.ok(
      frame.projectedCarLeftU > frame.statsRightFrac + 0.015,
      `${c.label}: car left (${frame.projectedCarLeftU.toFixed(3)}) must stay right of stats (${frame.statsRightFrac.toFixed(3)})`,
    );
    assert.ok(
      frame.projectedCarRightU <= 0.975,
      `${c.label}: car right (${frame.projectedCarRightU.toFixed(3)}) must not clip right viewport edge`,
    );
    assert.ok(frame.shiftX < 0, `${c.label}: camera must shift left so car moves into right showcase zone`);
    assert.ok(
      frame.camY > frame.lookY + 0.85 && frame.lookY >= 0.15,
      `${c.label}: camera must pitch downward onto floor (camY=${frame.camY.toFixed(2)}, lookY=${frame.lookY.toFixed(2)})`,
    );
  }

  // Stacked left panel on taller screens allows a meaningfully closer camera (~15-20% closer)
  const stackedDesktop = computeGarageCameraFraming(1280, 720, 304);
  const wideTwoColDesktop = computeGarageCameraFraming(1280, 720, 440);
  assert.ok(
    stackedDesktop.distance <= wideTwoColDesktop.distance * 0.87,
    `Stacked panel (${stackedDesktop.distance.toFixed(2)}) should bring car noticeably closer than 2-col (${wideTwoColDesktop.distance.toFixed(2)})`,
  );

  const portrait = computeGarageCameraFraming(390, 844);
  assert.equal(portrait.shiftX, 0);
  assert.ok(portrait.projectedCarLeftU >= 0.04 && portrait.projectedCarRightU <= 0.96);
  assert.ok(
    portrait.distance <= 13.0,
    `Portrait car should zoom closer (distance=${portrait.distance.toFixed(2)})`,
  );
  assert.ok(
    portrait.camY > portrait.lookY && portrait.lookY >= 1.2,
    `Portrait camera must ground tires onto lower floor zone (camY=${portrait.camY.toFixed(2)}, lookY=${portrait.lookY.toFixed(2)})`,
  );
});

test('stepGarageTurntable smoothly damps toward target and coasts with decaying inertia', async () => {
  const { stepGarageTurntable } = await import('./garageCamera');

  // While dragging, angle approaches targetAngle smoothly without overshooting
  const dragged = stepGarageTurntable(
    { angle: 0, targetAngle: 1.0, angularVel: 3.0 },
    true,
    0.016,
  );
  assert.ok(dragged.angle > 0.2 && dragged.angle < 1.0);
  assert.equal(dragged.targetAngle, 1.0);

  // After release, angularVel advances targetAngle and decays toward 0
  let s = { angle: 1.0, targetAngle: 1.0, angularVel: 6.0 };
  for (let i = 0; i < 60; i++) {
    s = stepGarageTurntable(s, false, 0.016);
  }
  assert.ok(s.targetAngle > 1.5, 'Turntable should coast smoothly after release');
  assert.ok(Math.abs(s.angularVel) < 0.2, 'Angular velocity should decay cleanly');
});

test('adaptive graphics scaler guards 60+ FPS via fast downgrade, resolution scaling, and hysteresis upgrade', async () => {
  const {
    computeEffectivePixelRatio,
    GRAPHICS_PROFILES,
    RESOLUTION_SCALE_STEPS,
    stepAdaptiveQualityState,
  } = await import('./graphicsQuality');

  // Verify 60+ FPS oriented baseline caps with sharp AAA shadows on HIGH/ULTRA
  assert.ok(GRAPHICS_PROFILES.LOW.shadows === false);
  assert.ok(GRAPHICS_PROFILES.MEDIUM.shadows === false);
  assert.ok(GRAPHICS_PROFILES.HIGH.shadowMapSize <= 1024);
  assert.ok(GRAPHICS_PROFILES.ULTRA.shadowMapSize <= 2048);

  let state: import('./graphicsQuality').AdaptiveQualityState = {
    level: 'HIGH',
    resolutionScale: 1.0,
    lowFpsWindows: 0,
    highFpsWindows: 0,
    nextChangeAt: 0,
  };

  // Single dip below 58 FPS immediately steps HIGH -> MEDIUM
  let res = stepAdaptiveQualityState(state, 54, 1000, 'HIGH');
  assert.equal(res.changed, true);
  assert.equal(res.state.level, 'MEDIUM');
  state = res.state;

  // Cooldown prevents thrashing immediately after downgrade
  res = stepAdaptiveQualityState(state, 50, 1500, 'HIGH');
  assert.equal(res.changed, false);
  state = res.state;

  // After cooldown, sustained < 58 FPS steps MEDIUM -> LOW
  res = stepAdaptiveQualityState(state, 50, 4000, 'HIGH');
  assert.equal(res.changed, true);
  assert.equal(res.state.level, 'LOW');
  state = res.state;

  // Already at LOW: steps dynamic resolutionScale down through 0.85 -> 0.75
  res = stepAdaptiveQualityState(state, 52, 7000, 'HIGH');
  assert.equal(res.changed, true);
  assert.equal(res.state.level, 'LOW');
  assert.equal(res.state.resolutionScale, RESOLUTION_SCALE_STEPS[1]);
  state = res.state;

  res = stepAdaptiveQualityState(state, 49, 10000, 'HIGH');
  assert.equal(res.changed, true);
  assert.equal(res.state.resolutionScale, RESOLUTION_SCALE_STEPS[0]);
  state = res.state;

  // Requires 4 consecutive 61+ FPS windows to recover one resolution step
  let now = 13000;
  for (let i = 0; i < 3; i++) {
    res = stepAdaptiveQualityState(state, 62, now, 'HIGH');
    assert.equal(res.changed, false);
    state = res.state;
    now += 1000;
  }
  res = stepAdaptiveQualityState(state, 62, now, 'HIGH');
  assert.equal(res.changed, true);
  assert.equal(res.state.resolutionScale, RESOLUTION_SCALE_STEPS[1]);
  state = res.state;

  // Standard 60Hz vsync (~59.5 FPS) also qualifies for recovery upward across 4 windows
  now = 23000;
  for (let i = 0; i < 4; i++) {
    res = stepAdaptiveQualityState(state, 59.5, now, 'HIGH');
    state = res.state;
    now += 1000;
  }
  assert.equal(state.resolutionScale, RESOLUTION_SCALE_STEPS[2]);

  // Pixel ratio helper clamps software GL to 1 and scales DPR cleanly
  assert.equal(computeEffectivePixelRatio(2, 1.5, 0.75, true), 1);
  assert.equal(computeEffectivePixelRatio(2, 1.25, 1.0, false), 1.25);
  assert.equal(computeEffectivePixelRatio(2, 1.0, 0.75, false), 0.75);

  // High-refresh 120Hz display scales thresholds upward to sustain 110–120 FPS
  let hz120State: import('./graphicsQuality').AdaptiveQualityState = {
    level: 'HIGH',
    resolutionScale: 1.0,
    lowFpsWindows: 0,
    highFpsWindows: 0,
    nextChangeAt: 0,
  };
  res = stepAdaptiveQualityState(hz120State, 88, 1000, 'HIGH', 120);
  assert.equal(res.changed, true);
  assert.equal(res.state.level, 'MEDIUM');
  hz120State = res.state;

  // Sustained 116+ FPS recovers MEDIUM -> HIGH on 120Hz displays
  now = 4000;
  for (let i = 0; i < 4; i++) {
    res = stepAdaptiveQualityState(hz120State, 116, now, 'HIGH', 120);
    hz120State = res.state;
    now += 1000;
  }
  assert.equal(hz120State.level, 'HIGH');
});

test('audio volume helpers clamp smoothly and perf detail rows omit FPS', async () => {
  const { clampVolume, MAX_MASTER_GAIN, volumeToMasterGain } = await import('./audioSettings');
  const { formatPerfDetailRows, INITIAL_PERF_TELEMETRY } = await import('./perfTelemetry');

  assert.equal(clampVolume(NaN), 1);
  assert.equal(clampVolume(-0.4), 0);
  assert.equal(clampVolume(1.5), 1);
  assert.equal(clampVolume(0.456), 0.46);

  assert.equal(volumeToMasterGain(0.5, true), 0);
  assert.equal(volumeToMasterGain(0, false), 0);
  assert.ok(Math.abs(volumeToMasterGain(1, false) - MAX_MASTER_GAIN) < 1e-6);
  assert.ok(Math.abs(volumeToMasterGain(0.5, false) - MAX_MASTER_GAIN * 0.5) < 1e-6);

  const rows = formatPerfDetailRows({
    ...INITIAL_PERF_TELEMETRY,
    fps: 61.5,
    frameMs: 16.25,
    cpuMs: 4.12,
    calls: 88,
    triangles: 42310,
    objects: 512,
    geometries: 190,
    textures: 64,
    loadedModels: 18,
    loadedCars: 6,
    loadedEnvironmentModels: 12,
    networkMb: 2.56,
    averageLoadMs: 145,
  });

  assert.deepEqual(
    rows.map((r) => r.label),
    ['Frame', 'CPU', 'Draws', 'Scene', 'Renderer', 'Models', 'Network'],
  );
  assert.equal(rows.some((r) => /fps/i.test(r.label) || /fps/i.test(r.value)), false);
  assert.equal(rows[0].value, '16.25 ms');
  assert.equal(rows[2].value, `88 calls · ${(42310).toLocaleString()} triangles`);
});

test('generateSakuraSceneryPlacements prevents road/barrier overlaps and caps heavy landmarks', async () => {
  const { DEFAULT_SAKURA_FOOTPRINTS, generateSakuraSceneryPlacements } = await import('./sceneryPlacement');
  const sakuraDef = STARTER_TRACKS.find((t) => t.id === 'sakura-pass')!;
  const canyonDef = STARTER_TRACKS.find((t) => t.id === 'canyon-switchback')!;

  for (const def of [sakuraDef, canyonDef]) {
    const compiled = compileTrack(def, 200);
    const placements = generateSakuraSceneryPlacements(compiled, DEFAULT_SAKURA_FOOTPRINTS);
    assert.ok(placements.length >= 25, `${def.name} should place rich roadside & valley scenery (got ${placements.length})`);

    const halfW = compiled.def.roadWidth * 0.5;
    let minEdgeClearance = Infinity;
    const landmarkCounts = new Map<string, number>();

    for (const item of placements) {
      let minDist = Infinity;
      for (const s of compiled.samples) {
        const d = Math.hypot(item.x - s.x, item.z - s.z);
        if (d < minDist) minDist = d;
      }
      const edgeClearance = minDist - halfW - item.footprintRadius;
      if (edgeClearance < minEdgeClearance) minEdgeClearance = edgeClearance;
      assert.ok(
        edgeClearance >= 9.0,
        `${def.name} prop ${item.modelId} encroaches track/barrier clearance: ${edgeClearance.toFixed(2)}m`,
      );
      landmarkCounts.set(item.modelId, (landmarkCounts.get(item.modelId) ?? 0) + 1);
    }

    assert.ok(minEdgeClearance >= 9.0);
    assert.ok((landmarkCounts.get('sakura_fantasy_architecture') ?? 0) <= 2);
    assert.ok((landmarkCounts.get('sakura_japanese_temple') ?? 0) <= 2);
    assert.ok((landmarkCounts.get('sakura_chinese_hall') ?? 0) <= 3);
  }
});

test('computeFpsFromFrameMs and formatFpsDisplay match System Details Frame value 1:1', async () => {
  const { computeFpsFromFrameMs, formatFpsDisplay } = await import('./perfTelemetry');

  assert.equal(computeFpsFromFrameMs(0), 0);
  assert.equal(computeFpsFromFrameMs(-5), 0);
  assert.equal(formatFpsDisplay(0), '--');

  // e.g., 32.08 ms -> 31.17 -> 31; 16.67 ms -> 59.98 -> 60; 44.67 ms -> 22.38 -> 22
  assert.equal(Math.round(computeFpsFromFrameMs(32.08)), 31);
  assert.equal(formatFpsDisplay(computeFpsFromFrameMs(32.08)), '31');
  assert.equal(formatFpsDisplay(computeFpsFromFrameMs(16.67)), '60');
  assert.equal(formatFpsDisplay(computeFpsFromFrameMs(44.67)), '22');
  assert.equal(formatFpsDisplay(computeFpsFromFrameMs(2000)), '0.5');
});

test('multi-channel audio mix normalizes all 5 channels and computes channel and music gain', async () => {
  const {
    AUDIO_CHANNELS,
    DEFAULT_AUDIO_MIX,
    MAX_MUSIC_GAIN,
    normalizeAudioMix,
    volumeToChannelGain,
    volumeToMusicGain,
  } = await import('./audioSettings');

  assert.deepEqual(
    AUDIO_CHANNELS.map((c) => c.id),
    ['master', 'music', 'engine', 'sfx', 'ambient'],
  );

  const normalized = normalizeAudioMix({
    master: 0.85,
    music: 0.724,
    engine: 1.4,
    sfx: -0.2,
    ambient: 0.456,
  });
  assert.deepEqual(normalized, {
    master: 0.85,
    music: 0.72,
    engine: 1,
    sfx: 0,
    ambient: 0.46,
  });

  const fallback = normalizeAudioMix(undefined, 0.7);
  assert.deepEqual(fallback, { ...DEFAULT_AUDIO_MIX, master: 0.7 });

  assert.equal(volumeToChannelGain(0.65, false), 0.65);
  assert.equal(volumeToChannelGain(0.65, true), 0);
  assert.equal(volumeToMusicGain(0.5, 0.5, true), 0);
  assert.ok(Math.abs(volumeToMusicGain(0.5, 0.5, false) - MAX_MUSIC_GAIN * 0.25) < 1e-6);
});

test('GRAPHICS_QUALITY_SPECS cover all 5 presets and match GRAPHICS_PROFILES', async () => {
  const { GRAPHICS_PROFILES, GRAPHICS_QUALITY_SPECS } = await import('./graphicsQuality');

  assert.deepEqual(
    GRAPHICS_QUALITY_SPECS.map((s) => s.id),
    ['AUTO', 'LOW', 'MEDIUM', 'HIGH', 'ULTRA'],
  );

  for (const level of ['LOW', 'MEDIUM', 'HIGH', 'ULTRA'] as const) {
    const spec = GRAPHICS_QUALITY_SPECS.find((s) => s.id === level)!;
    const prof = GRAPHICS_PROFILES[level];
    assert.ok(spec.scenery.includes(String(prof.sceneryDistance)));
    assert.ok(spec.opponents.includes(String(prof.opponentDistance)));
    assert.ok(spec.particles.includes(String(prof.particleCount)));
    assert.ok(spec.summary.length > 10);
  }
});

test('resolveEnvMaterialFlags promotes BLEND foliage textures to crisp alphaTest cutout and preserves glass/opaque materials', async () => {
  const { resolveEnvMaterialFlags } = await import('./envMaterial');

  const spruceLeaf = resolveEnvMaterialFlags({
    name: 'branch_01',
    isTransparent: true,
    alphaTest: 0,
    hasAlphaMap: false,
    isDoubleSided: true,
    vertexColors: false,
  });
  assert.equal(spruceLeaf.transparent, false);
  assert.ok(spruceLeaf.alphaTest >= 0.36);
  assert.equal(spruceLeaf.doubleSided, true);
  assert.equal(spruceLeaf.depthWrite, true);

  const glass = resolveEnvMaterialFlags({
    name: 'tower_Glass',
    isTransparent: true,
    alphaTest: 0,
    hasAlphaMap: false,
    isDoubleSided: false,
    vertexColors: false,
  });
  assert.equal(glass.transparent, true);
  assert.equal(glass.depthWrite, false);
  assert.equal(glass.alphaTest, 0);

  const bark = resolveEnvMaterialFlags({
    name: 'arbold',
    isTransparent: false,
    alphaTest: 0,
    hasAlphaMap: false,
    isDoubleSided: true,
    vertexColors: true,
  });
  assert.equal(bark.transparent, false);
  assert.equal(bark.alphaTest, 0);
  assert.equal(bark.doubleSided, true);
  assert.equal(bark.vertexColors, true);
});

test('compileTrack computes smooth elevation hills, embankment skirt taper, and longitudinal slope pitch', () => {
  const flat = STARTER_TRACKS[0];
  const elevatedDef = {
    ...flat,
    id: 'elevated-test',
    elevationScale: 6.0,
    curbStyle: 'blue-white' as const,
  };
  const compiled = compileTrack(elevatedDef, 240);
  const heights = compiled.samples.map((s) => s.y ?? 0);
  const maxY = Math.max(...heights);
  assert.ok(maxY > 3.5, `expected elevated hill peak > 3.5m, got ${maxY}`);

  // Pick a sample on a hill
  const peakIdx = heights.indexOf(maxY);
  const peakSample = compiled.samples[peakIdx];
  const halfW = elevatedDef.roadWidth * 0.5;
  const roadSurfaceY = sampleTrackSurfaceElevation(peakSample.x, peakSample.z, compiled);
  assert.ok(Math.abs(roadSurfaceY - maxY) < 0.08);

  // Outside curb on the embankment skirt should smoothly slope down below roadSurfaceY toward 0
  const skirtX = peakSample.x + peakSample.nx * (halfW + 3.0);
  const skirtZ = peakSample.z + peakSample.nz * (halfW + 3.0);
  const skirtY = sampleTrackSurfaceElevation(skirtX, skirtZ, compiled);
  assert.ok(skirtY > 0 && skirtY < roadSurfaceY, `expected mid-skirt Y between 0 and ${roadSurfaceY}, got ${skirtY}`);

  // Far off-track ground stays at 0
  const farX = peakSample.x + peakSample.nx * (halfW + 35);
  const farZ = peakSample.z + peakSample.nz * (halfW + 35);
  assert.equal(sampleTrackSurfaceElevation(farX, farZ, compiled), 0);

  // Slope pitch on non-zero gradient should be non-zero along track heading
  const midIdx = compiled.samples.findIndex((s, i) => {
    const next = compiled.samples[(i + 1) % compiled.samples.length];
    return Math.abs((next.y ?? 0) - (s.y ?? 0)) > 0.08;
  });
  assert.ok(midIdx >= 0);
  const slopeSample = compiled.samples[midIdx];
  const heading = Math.atan2(slopeSample.tx, slopeSample.tz);
  const pitch = getTrackSlopePitch(slopeSample.x, slopeSample.z, heading, compiled);
  assert.ok(Math.abs(pitch) > 0.005, `expected non-zero slope pitch, got ${pitch}`);
});

test('resolvePlacedPropCollisions blocks ground-level placed props and lets cars pass under overhead arches', () => {
  const track = compileTrack(STARTER_TRACKS[0], 180);
  const s = sampleTrackAt(track, 0.25);
  const heading = Math.atan2(s.tx, s.tz);

  // Ground-level tire wall directly on track
  const groundWallBoxes = buildWorldOBBs(
    'prop-wall',
    [{ offsetX: 0, offsetZ: 0, halfW: 2.0, halfD: 0.9, minY: 0, maxY: 2.0 }],
    [s.x, 0, s.z],
    heading,
    [1, 1, 1],
  );
  // Overhead arch beam spanning above road at y=[4.5, 6.5]
  const archSpanBoxes = buildWorldOBBs(
    'prop-arch',
    [{ offsetX: 0, offsetZ: 0, halfW: 9.0, halfD: 1.0, minY: 4.5, maxY: 6.5 }],
    [s.x, 0, s.z],
    heading,
    [1, 1, 1],
  );

  const [racer] = createGridRacers(
    [{ id: 'p1', name: 'Tester', isBot: false, car: DEFAULT_CAR_CONFIG }],
    track,
  );
  racer.x = s.x - s.tx * 0.6;
  racer.z = s.z - s.tz * 0.6;
  racer.heading = heading;
  racer.vx = s.tx * 22;
  racer.vz = s.tz * 22;
  racer.trackT = s.t;

  // Overhead span alone should produce zero hits & keep forward velocity untouched
  const archHits = resolvePlacedPropCollisions([racer], archSpanBoxes, track, 1000);
  assert.equal(archHits.length, 0);
  assert.ok(Math.hypot(racer.vx, racer.vz) > 21.9);

  // Ground-level prop should push car back, invert/damp normal velocity, and emit a prop hit event
  const wallHits = resolvePlacedPropCollisions([racer], groundWallBoxes, track, 1016);
  assert.equal(wallHits.length, 1);
  assert.equal(wallHits[0].kind, 'prop');
  const postVn = racer.vx * s.tx + racer.vz * s.tz;
  assert.ok(postVn < 0, `expected car to bounce backward off ground prop, got postVn=${postVn}`);
});

test('normalizeMapCode, generateUniqueMapCode, and searchTracksByQuery work cleanly', async () => {
  const { generateUniqueMapCode, normalizeMapCode, searchTracksByQuery } = await import('./trackMath');

  assert.equal(normalizeMapCode('td-ab12cd'), 'TD-AB12CD');
  assert.equal(normalizeMapCode(' ab12cd '), 'TD-AB12CD');
  assert.equal(normalizeMapCode('TD_ALPINE'), 'TD-ALPINE');

  const existing = new Set(['TD-ALPINE', 'TD-CANYON']);
  const generated = generateUniqueMapCode(existing);
  assert.match(generated, /^TD-[A-Z0-9]{6}$/);
  assert.equal(existing.has(generated), false);

  const byCode = searchTracksByQuery(STARTER_TRACKS, 'TD-MARINA');
  assert.equal(byCode.length, 1);
  assert.equal(byCode[0].id, 'midnight-marina');

  const byName = searchTracksByQuery(STARTER_TRACKS, 'sakura');
  assert.equal(byName.length, 1);
  assert.equal(byName[0].id, 'sakura-pass');

  assert.equal(searchTracksByQuery(STARTER_TRACKS, '').length, STARTER_TRACKS.length);
});

test('Track Studio boost pad helpers resolve defaults, preserve explicit empty lists, and find largest gaps', async () => {
  const {
    DEFAULT_STUDIO_BOOST_PADS,
    MAX_STUDIO_BOOST_PADS,
    computeEvenBoostPads,
    computeNextBoostPadT,
    normalizeBoostPadT,
    resolveTrackBoostPads,
  } = await import('../trackBuilder/utils/spline');

  // Undefined boostPads falls back to the 3 default studio boost pads
  assert.deepEqual(resolveTrackBoostPads({ boostPads: undefined }), DEFAULT_STUDIO_BOOST_PADS);
  // Explicit empty array stays empty (user removed all boosts)
  assert.deepEqual(resolveTrackBoostPads({ boostPads: [] }), []);
  // Normalization clamps to [0.02, 0.98], sorts, and enforces MAX_STUDIO_BOOST_PADS
  assert.equal(normalizeBoostPadT(-0.5), 0.02);
  assert.equal(normalizeBoostPadT(1.4), 0.98);
  assert.equal(
    resolveTrackBoostPads({ boostPads: [0.9, 0.1, 0.5, 0.2, 0.3, 0.4, 0.6, 0.7, 0.8] }).length,
    MAX_STUDIO_BOOST_PADS,
  );

  // Gap placement chooses middle of largest open segment on closed track
  assert.equal(computeNextBoostPadT([]), 0.25);
  const nextPad = computeNextBoostPadT([0.1, 0.2]);
  assert.ok(nextPad !== null && nextPad > 0.35 && nextPad < 0.9, `expected midpoint in large wrap gap, got ${nextPad}`);

  // Even spacing returns requested clamped count in (0, 1)
  const even3 = computeEvenBoostPads(3);
  assert.equal(even3.length, 3);
  assert.ok(even3[0] < even3[1] && even3[1] < even3[2]);
});

test('computeChaseCameraFraming matches close foreground car framing on landscape and avoids clipping on portrait', async () => {
  const { computeChaseCameraFraming, projectPointInChaseCam } = await import('./chaseCamera');

  // Desktop / 3:2 & 16:9 landscape framing
  for (const aspect of [1.48, 16 / 9, 844 / 390]) {
    const framing = computeChaseCameraFraming(aspect, 0, false);
    const leftEdge = projectPointInChaseCam(-1.04, 0.55, -2.3, aspect, framing);
    const rightEdge = projectPointInChaseCam(1.04, 0.55, -2.3, aspect, framing);
    const bumperBottom = projectPointInChaseCam(0, 0.12, -2.3, aspect, framing);
    const roofTop = projectPointInChaseCam(0, 1.32, -0.35, aspect, framing);

    const widthFraction = rightEdge.u - leftEdge.u;
    assert.ok(
      widthFraction >= 0.24 && widthFraction <= 0.42,
      `aspect=${aspect.toFixed(2)}: expected close foreground width fraction in [0.24, 0.42], got ${widthFraction.toFixed(3)}`,
    );
    assert.ok(
      roofTop.v >= 0.5 && roofTop.v <= 0.6,
      `aspect=${aspect.toFixed(2)}: expected roof near vertical center [0.50, 0.60], got ${roofTop.v.toFixed(3)}`,
    );
    assert.ok(
      bumperBottom.v >= 0.88 && bumperBottom.v <= 0.97,
      `aspect=${aspect.toFixed(2)}: expected rear bumper near bottom [0.88, 0.97], got ${bumperBottom.v.toFixed(3)}`,
    );
  }

  // Narrow portrait mobile (e.g., 390x844) must never clip car sides and stays above bottom touch controls
  const portraitAspect = 390 / 844;
  const portraitFraming = computeChaseCameraFraming(portraitAspect, 0.5, false);
  const pLeft = projectPointInChaseCam(-1.04, 0.55, -2.3, portraitAspect, portraitFraming);
  const pRight = projectPointInChaseCam(1.04, 0.55, -2.3, portraitAspect, portraitFraming);
  const pBumper = projectPointInChaseCam(0, 0.12, -2.3, portraitAspect, portraitFraming);
  assert.ok(pLeft.u > 0.1 && pRight.u < 0.9, `portrait car must stay inside [0.10, 0.90], got [${pLeft.u.toFixed(3)}, ${pRight.u.toFixed(3)}]`);
  assert.ok(pBumper.v < 0.84, `portrait rear bumper must clear bottom touch controls (< 0.84), got ${pBumper.v.toFixed(3)}`);
});

test('route helpers classify known app/auth paths vs 404 out-of-bounds routes', async () => {
  const { isKnownAppPath, isNotFoundAppPath, normalizeAppPathname, parseKnownAuthRoute } = await import(
    './routes'
  );

  assert.equal(normalizeAppPathname('/login///'), '/login');
  assert.equal(normalizeAppPathname('/'), '/');
  assert.equal(parseKnownAuthRoute('/login'), 'login');
  assert.equal(parseKnownAuthRoute('/register/'), 'register');
  assert.equal(parseKnownAuthRoute('/forgot-password'), 'forgot-password');
  assert.equal(parseKnownAuthRoute('/reset-password'), 'reset-password');
  assert.equal(parseKnownAuthRoute('/unknown'), null);

  assert.equal(isKnownAppPath('/'), true);
  assert.equal(isKnownAppPath('/login'), true);
  assert.equal(isNotFoundAppPath('/'), false);
  assert.equal(isNotFoundAppPath('/register'), false);
  assert.equal(isNotFoundAppPath('/404'), true);
  assert.equal(isNotFoundAppPath('/does-not-exist'), true);
  assert.equal(isNotFoundAppPath('/tracks/unknown-circuit'), true);
});

test('404 artwork image_04b257da.png and optimized peak_cliff_mountain_rock GLB exist cleanly without stale files', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');

  const notFoundImg = path.resolve(process.cwd(), 'public/assets/aistudio/image_04b257da.png');
  assert.ok(fs.existsSync(notFoundImg), 'Expected image_04b257da.png in public/assets/aistudio/');
  assert.equal(
    fs.existsSync(path.resolve(process.cwd(), 'public/assets/aistudio/404_page.webp')),
    false,
    'Previous 404_page.webp should be deleted',
  );

  const cliffGlb = path.resolve(
    process.cwd(),
    'public/models/env/rocks/peak_cliff_mountain_rock.glb',
  );
  assert.ok(fs.existsSync(cliffGlb), 'Expected peak_cliff_mountain_rock.glb in public/models/env/rocks/');
  const stat = fs.statSync(cliffGlb);
  assert.ok(stat.size > 50_000 && stat.size < 2_500_000, `Expected optimized GLB size, got ${stat.size}`);

  // Root upload placeholders must no longer clutter workspace root
  assert.equal(fs.existsSync(path.resolve(process.cwd(), '404 page.png')), false);
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'peak_cliff_mountain_rock.glb')), false);
});

test('7km x 7km Open World connects all 5 biome maps via 26 scenic routes, water bridges, rivers, oceanfront, and ramps', async () => {
  const ow = await import('./openWorld');

  assert.equal(ow.OPEN_WORLD_SIZE, 7000);
  assert.equal(ow.OPEN_WORLD_ZONES.length, 5);
  assert.equal(ow.OPEN_WORLD_HIGHWAYS.length, 26);
  assert.ok(ow.OPEN_WORLD_BRIDGES.length >= 4);
  assert.ok(ow.OPEN_WORLD_RAMPS.length >= 12);
  assert.equal(ow.OPEN_WORLD_WATER_CHANNELS.length, 2);
  assert.ok(ow.OPEN_WORLD_WATER_BASINS.length >= 4);

  // Every starter biome must exist cleanly spaced inside the 7km x 7km bounds
  const zoneIds = new Set(ow.OPEN_WORLD_ZONES.map((z) => z.id));
  for (const theme of ['alpine', 'sunset', 'midnight', 'coastal', 'sakura'] as const) {
    assert.equal(zoneIds.has(theme), true, `Missing biome zone: ${theme}`);
    const pose = ow.getZoneSpawnPose(theme, 0);
    const surf = ow.sampleOpenWorldSurface(pose.x, pose.z);
    assert.equal(surf.onRoad, true, `Zone ${theme} spawn pose must lie on paved circuit`);
    assert.equal(surf.zoneId, theme);
  }

  // Midpoints of all 26 connecting highways/lanes/avenues must resolve cleanly on road
  for (const hw of ow.OPEN_WORLD_HIGHWAYS) {
    const mid = hw.samples[Math.floor(hw.samples.length * 0.5)];
    const surf = ow.sampleOpenWorldSurface(mid.x, mid.z);
    assert.equal(surf.onRoad, true, `Route ${hw.spec.id} midpoint must resolve on road`);
    if (!mid.isBridge) {
      const groundAtMid = ow.getOpenWorldTerrainHeight(mid.x, mid.z);
      assert.ok(
        groundAtMid < mid.y,
        `Terrain beneath road ${hw.spec.id} must stay below asphalt (${groundAtMid} < ${mid.y})`,
      );
    }
  }

  // Dry inland off-road points should remain safely above OPEN_WORLD_WATER_Y (no accidental inland flooding)
  for (const [px, pz] of [
    [200, -1400],
    [-400, 1200],
    [950, 950],
    [1350, -1200],
    [-1900, 350],
  ]) {
    if (!ow.isPointInOceanOrWater(px, pz)) {
      const h = ow.getRawOpenWorldTerrainHeight(px, pz);
      assert.ok(h > ow.OPEN_WORLD_WATER_Y + 1.0, `Dry land (${px},${pz}) must stay well above water, got ${h}`);
    }
  }

  // Open plains off-road should report onRoad === false and remain safely above water floor
  const offRoad = ow.sampleOpenWorldSurface(200, -1400);
  assert.equal(offRoad.onRoad, false);
  assert.ok(offRoad.y >= ow.OPEN_WORLD_WATER_Y + 0.14);

  // Canyon/Desert sector drives deep sandstorm mix while South/East coasts map to ocean water
  const canyonZone = ow.OPEN_WORLD_ZONE_MAP.sunset;
  assert.ok(ow.getDesertSandstormWeight(canyonZone.centerX, canyonZone.centerZ) > 0.85);
  assert.equal(ow.getDesertSandstormWeight(1400, -1100), 0);
  assert.equal(ow.isPointInOceanOrWater(3100, 2900), true);

  // Driving on a jump ramp should lift surface elevation and launch car upward at speed
  const jumpRamp = ow.OPEN_WORLD_RAMPS.find((r) => r.kind === 'jump')!;
  const rampPeak = ow.sampleOpenWorldSurface(jumpRamp.x + jumpRamp.fx * 3.0, jumpRamp.z + jumpRamp.fz * 3.0);
  assert.ok(rampPeak.activeRamp?.id === jumpRamp.id);
  assert.ok(rampPeak.y > jumpRamp.y + 0.5);

  // Minimap radar metadata covers all 5 circuits, 26 scenic routes, ocean coastline & rivers
  const minimap = ow.getOpenWorldMinimapData();
  assert.equal(minimap.circuits.length, 5);
  assert.equal(minimap.highways.length, 26);
  assert.ok(minimap.coastlinePath.length > 20);
  assert.equal(minimap.riverPaths.length, 2);
});

test('stepOpenWorldVehicle drives freely across highways/off-road, launches on ramps, warps, and omits racing clutter', async () => {
  const ow = await import('./openWorld');

  const [racer] = ow.createOpenWorldRacers(
    [{ id: 'p1', name: 'Explorer', isBot: false, car: DEFAULT_CAR_CONFIG }],
    'alpine',
  );
  assert.equal(racer.currentZone, 'alpine');
  const startDist = racer.distanceKm ?? 0;

  for (let i = 0; i < 60; i++) {
    ow.stepOpenWorldVehicle(
      racer,
      { throttle: 1, brake: 0, steer: 0, dash: 0 },
      1 / 60,
      i * 16.67,
      'sunny',
    );
  }
  assert.ok(racer.speed > 15, `Expected Open World vehicle to accelerate cleanly, got ${racer.speed}`);
  assert.ok((racer.distanceKm ?? 0) > startDist, 'Expected distanceKm odometer to increment');

  // Soft outer 7km boundary should keep vehicles strictly inside [-OPEN_WORLD_PLAYABLE_HALF, +OPEN_WORLD_PLAYABLE_HALF]
  racer.x = ow.OPEN_WORLD_PLAYABLE_HALF + 20;
  racer.vx = 40;
  ow.stepOpenWorldVehicle(racer, { throttle: 0, brake: 0, steer: 0, dash: 0 }, 1 / 60, 2000, 'sunny');
  assert.ok(racer.x <= ow.OPEN_WORLD_PLAYABLE_HALF);

  // Warping relocates cleanly to Sakura Pass and resets momentum
  ow.warpRacerToZone(racer, 'sakura', 0);
  assert.equal(racer.currentZone, 'sakura');
  assert.equal(racer.speed, 0);
  const sakuraPose = ow.getZoneSpawnPose('sakura', 0);
  assert.ok(Math.hypot(racer.x - sakuraPose.x, racer.z - sakuraPose.z) < 0.01);

  // Strictly curated high-detail GLBs only in Open World manifest & no race clutter props in Open World builder
  const fs = await import('node:fs');
  const path = await import('node:path');
  const envSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/game/envAssets.ts'), 'utf8');
  const owMatch = envSrc.match(/OPEN_WORLD_ENV_MODEL_IDS[\s\S]*?=\s*\[([\s\S]*?)\];/);
  assert.ok(owMatch, 'Expected OPEN_WORLD_ENV_MODEL_IDS in src/game/envAssets.ts');
  const listText = owMatch[1];
  for (const banned of [
    'pine_tall_a',
    'pine_round',
    'rock_large',
    'canyon_rock',
    'cactus_tall',
    'env_lowpoly_tree',
    'env_stylized_rocks',
    'env_dry_tree',
    'barrier_red',
    'pylon',
  ]) {
    assert.equal(listText.includes(`'${banned}'`), false, `Low-poly GLB '${banned}' must not be in Open World`);
  }

  const builderSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/game/openWorldBuilder.ts'), 'utf8');
  for (const raceProp of [
    'race_drag_start_and_finish_line',
    'pits_garage',
    'banner_tower',
    'billboard',
    'flag_checkers',
  ]) {
    assert.equal(builderSrc.includes(`'${raceProp}'`), false, `Open World builder must not spawn '${raceProp}'`);
  }

  const hudSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/RaceHud.tsx'), 'utf8');
  assert.ok(hudSrc.includes('!hud.isOpenWorld'), 'RaceHud should hide TIME counter in Open World');
  assert.ok(hudSrc.includes('btn-openworld-weather'), 'RaceHud should expose live Weather Control button');
});

test('all 34 CAR_MODELS and new environment GLBs live in public/models with Meshopt compression and clean root', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { CAR_MODELS } = await import('./carCatalog');

  const rootGlbs = fs
    .readdirSync(process.cwd())
    .filter((name) => name.toLowerCase().endsWith('.glb'));
  assert.deepEqual(rootGlbs, [], `Workspace root must not contain loose GLBs: ${rootGlbs.join(', ')}`);

  assert.equal(CAR_MODELS.length, 34, 'Expected 34 curated cars in CAR_MODELS');
  for (const car of CAR_MODELS) {
    const abs = path.resolve(process.cwd(), 'public', car.file.replace(/^\//, ''));
    assert.ok(fs.existsSync(abs), `Missing car GLB for ${car.id}: ${abs}`);
    const head = fs.readFileSync(abs).subarray(0, 262_144).toString('utf8');
    assert.ok(
      head.includes('EXT_meshopt_compression') || head.includes('KHR_mesh_quantization'),
      `Expected compressed GLB for ${car.id}`,
    );
  }

  for (const rel of [
    'public/models/env/structures/army-tent.glb',
    'public/models/env/structures/bayou-shack-on-stilts.glb',
    'public/models/env/structures/guard-tower.glb',
    'public/models/env/props/traffic-cone.glb',
    'public/models/env/props/tyre-barrier-v1-lod0.glb',
  ]) {
    const abs = path.resolve(process.cwd(), rel);
    assert.ok(fs.existsSync(abs), `Expected environment GLB at ${rel}`);
  }
});

test('garage company and Formula filters cover all 34 vehicles without empty or single-car bloat', async () => {
  const {
    CAR_MODELS,
    GARAGE_CATEGORY_FILTERS,
    matchesGarageCategoryFilter,
  } = await import('./carCatalog');

  assert.equal(GARAGE_CATEGORY_FILTERS.length, 9);
  for (const filter of GARAGE_CATEGORY_FILTERS) {
    const matches = CAR_MODELS.filter((m) => matchesGarageCategoryFilter(m, filter));
    assert.ok(matches.length >= 2, `Filter '${filter}' must match at least 2 vehicles, got ${matches.length}`);
  }

  const specificFilters = GARAGE_CATEGORY_FILTERS.filter((f) => f !== 'All');
  for (const car of CAR_MODELS) {
    const matched = specificFilters.filter((f) => matchesGarageCategoryFilter(car, f));
    assert.ok(matched.length >= 1, `Vehicle ${car.id} must be reachable from at least 1 company/class filter`);
  }

  assert.equal(CAR_MODELS.filter((m) => matchesGarageCategoryFilter(m, 'Formula')).length, 7);
  assert.equal(CAR_MODELS.filter((m) => matchesGarageCategoryFilter(m, 'Lamborghini')).length, 5);
  assert.equal(CAR_MODELS.filter((m) => matchesGarageCategoryFilter(m, 'McLaren')).length, 9);
  assert.equal(CAR_MODELS.filter((m) => matchesGarageCategoryFilter(m, 'Koenigsegg')).length, 4);
  assert.equal(CAR_MODELS.filter((m) => matchesGarageCategoryFilter(m, 'Pagani')).length, 3);
  assert.equal(CAR_MODELS.filter((m) => matchesGarageCategoryFilter(m, 'BMW')).length, 3);
  assert.equal(CAR_MODELS.filter((m) => matchesGarageCategoryFilter(m, 'Audi')).length, 2);
  assert.equal(CAR_MODELS.filter((m) => matchesGarageCategoryFilter(m, 'GT & Patrol')).length, 4);
});

test('collectStartupVehicleTargets includes all catalog cars plus newly discovered vehicle GLBs without truncation', async () => {
  const { CAR_MODELS, collectStartupVehicleTargets } = await import('./carCatalog');

  const targets = collectStartupVehicleTargets('lamborghini_veneno_2013', ['mclaren_w1_2025'], [
    { id: 'proj_existing', glbUrl: '/models/2013_lamborghini_veneno.glb' },
    { id: 'proj_new_concept', glbUrl: '/models/future_hypercar_concept.glb' },
  ]);

  assert.equal(targets[0].key, 'lamborghini_veneno_2013');
  assert.equal(targets[1].key, 'mclaren_w1_2025');
  assert.equal(
    targets.length,
    CAR_MODELS.length + 1,
    'Startup preload must include every CAR_MODELS entry plus unique discovered vehicle GLBs',
  );
  assert.ok(
    targets.some((t) => t.file === '/models/future_hypercar_concept.glb'),
    'Newly discovered vehicle GLB should be queued in startup downloading',
  );
});


