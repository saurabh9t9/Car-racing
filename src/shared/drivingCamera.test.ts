import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDrivingCameraPose,
  cycleDrivingCameraMode,
  DRIVING_CAMERA_MODES,
  isDrivingCameraMode,
} from './drivingCamera';

test('driving camera cycles cleanly through all 4 active modes (without cockpit)', () => {
  assert.equal(DRIVING_CAMERA_MODES.length, 4);
  let mode = DRIVING_CAMERA_MODES[0];
  const visited: string[] = [mode];
  for (let i = 0; i < 3; i++) {
    mode = cycleDrivingCameraMode(mode);
    visited.push(mode);
  }
  assert.deepEqual(visited, ['chase', 'hood', 'bumper', 'far_chase']);
  assert.equal(cycleDrivingCameraMode('far_chase'), 'chase');
  assert.equal(isDrivingCameraMode('cockpit'), false);
  assert.equal(isDrivingCameraMode('hood'), true);
  assert.equal(isDrivingCameraMode('bumper'), true);
  assert.equal(isDrivingCameraMode('invalid_mode'), false);
});

test('all 4 driving cameras produce valid finite poses with terrain clearance and portrait/landscape adaptation', () => {
  const flatGround = () => 10;
  const posesLandscape = DRIVING_CAMERA_MODES.map((mode) => ({
    mode,
    pose: computeDrivingCameraPose({
      mode,
      modelId: 'bmw_m4_gt3_2025',
      aspect: 16 / 9,
      x: 50,
      y: 10,
      z: 20,
      heading: 0,
      speed: 45,
      boostActive: false,
      steerAngle: 0.25,
      driftFactor: 0.3,
      sampleGroundY: flatGround,
    }),
  }));

  for (const { mode, pose } of posesLandscape) {
    assert.ok(
      Number.isFinite(pose.posX) && Number.isFinite(pose.posY) && Number.isFinite(pose.posZ),
      `${mode} finite pos`,
    );
    assert.ok(
      Number.isFinite(pose.lookX) && Number.isFinite(pose.lookY) && Number.isFinite(pose.lookZ),
      `${mode} finite look`,
    );
    assert.ok(pose.posY > 10.2, `${mode} maintains ground clearance above terrain`);
    assert.ok(pose.lookZ > pose.posZ, `${mode} looks forward along +Z`);
  }

  const chase = posesLandscape.find((p) => p.mode === 'chase')!.pose;
  const farChase = posesLandscape.find((p) => p.mode === 'far_chase')!.pose;
  const hood = posesLandscape.find((p) => p.mode === 'hood')!.pose;
  const bumper = posesLandscape.find((p) => p.mode === 'bumper')!.pose;

  // Far chase sits further back and higher than default chase
  assert.ok(farChase.posZ < chase.posZ - 1.5, 'far_chase further behind car than chase');
  assert.ok(farChase.posY > chase.posY + 0.5, 'far_chase higher than chase');

  // Bumper sits lowest and furthest forward on nose
  assert.ok(bumper.posZ > hood.posZ + 0.8, 'bumper camera ahead of hood');
  assert.ok(bumper.posY < hood.posY, 'bumper camera lower than hood');

  // Steep hill behind car pushes chase camera above hill surface
  const hillGround = (_x: number, z: number) => (z < 18 ? 16 : 10);
  const hillChase = computeDrivingCameraPose({
    mode: 'chase',
    modelId: 'bmw_m4_gt3_2025',
    aspect: 16 / 9,
    x: 50,
    y: 10,
    z: 20,
    heading: 0,
    speed: 30,
    boostActive: false,
    steerAngle: 0,
    sampleGroundY: hillGround,
  });
  assert.ok(hillChase.posY >= 17.0, 'chase camera clears elevated terrain behind vehicle');

  // Portrait framing adapts wider/further than landscape
  const portraitHood = computeDrivingCameraPose({
    mode: 'hood',
    modelId: 'ferrari_sf26_2026',
    aspect: 390 / 844,
    x: 0,
    y: 0,
    z: 0,
    heading: 0,
    speed: 55,
    boostActive: true,
    steerAngle: 0,
    sampleGroundY: () => 0,
  });
  assert.ok(portraitHood.fov > hood.fov, 'portrait mode widens hood FOV for narrow mobile screen');
});

test('hood camera clears hood, windshield cowl, and halo with unobstructed forward sightline across all 34 vehicles', async () => {
  const { VEHICLE_METADATA } = await import('./vehicleMetadata');
  const allVehicles = Object.values(VEHICLE_METADATA);
  assert.ok(allVehicles.length >= 34, `Expected >= 34 vehicles, got ${allVehicles.length}`);

  for (const meta of allVehicles) {
    const hood = computeDrivingCameraPose({
      mode: 'hood',
      modelId: meta.id,
      aspect: 16 / 9,
      x: 0,
      y: 0,
      z: 0,
      heading: 0,
      speed: 45,
      boostActive: false,
      steerAngle: 0,
      weightPitch: 0.05, // Under braking
      sampleGroundY: () => 0,
    });
    const bumper = computeDrivingCameraPose({
      mode: 'bumper',
      modelId: meta.id,
      aspect: 16 / 9,
      x: 0,
      y: 0,
      z: 0,
      heading: 0,
      speed: 45,
      boostActive: false,
      steerAngle: 0,
      sampleGroundY: () => 0,
    });

    assert.ok(
      hood.posY >= Math.max(meta.dimensions.height * 0.94, 1.0),
      `${meta.id}: hood posY (${hood.posY.toFixed(3)}) must clear body height (${meta.dimensions.height.toFixed(3)})`,
    );
    assert.ok(
      hood.posZ >= meta.dimensions.length * 0.25,
      `${meta.id}: hood posZ (${hood.posZ.toFixed(3)}) must sit forward of A-pillars/windshield`,
    );
    assert.ok(
      hood.lookY >= hood.posY - 0.55,
      `${meta.id}: hood lookY (${hood.lookY.toFixed(3)}) should sight cleanly forward, not down into the hood`,
    );
    assert.ok(
      bumper.posZ > hood.posZ + 0.7 && bumper.posY < hood.posY,
      `${meta.id}: bumper must sit ahead of and lower than hood`,
    );
  }
});
