import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTrackOuterRadius,
  findSafeWaterPockets,
  resolveWaterAppearance,
} from './waterPlacement';

test('computeTrackOuterRadius returns accurate track extent with default fallback', () => {
  assert.equal(computeTrackOuterRadius([]), 120);
  assert.equal(
    computeTrackOuterRadius([
      { x: 30, z: 40 },
      { x: -120, z: 90 },
    ]),
    150,
  );
});

test('findSafeWaterPockets stays well clear of road, embankment skirt, and custom placed props', () => {
  const ringSamples = Array.from({ length: 120 }, (_, i) => {
    const a = (i / 120) * Math.PI * 2;
    return { x: Math.cos(a) * 110, z: Math.sin(a) * 110, y: 0 };
  });

  const pockets = findSafeWaterPockets({
    samples: ringSamples,
    roadWidth: 16,
    elevScale: 0,
    placedProps: [
      {
        instanceId: 'p1',
        assetId: 'grandstand_covered',
        name: 'Stand',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      },
    ],
    maxPockets: 2,
    minRadius: 17,
    maxRadius: 27,
  });

  assert.ok(pockets.length >= 1, 'Expected at least one safe pond pocket');
  for (const p of pockets) {
    assert.ok(p.radius >= 17 && p.radius <= 27);
    for (const s of ringSamples) {
      const dist = Math.hypot(p.x - s.x, p.z - s.z);
      assert.ok(dist >= 8 + 30 + p.radius - 0.01, `Pocket too close to track (${dist})`);
    }
    assert.ok(Math.hypot(p.x, p.z) >= p.radius + 18, 'Pocket too close to placed prop');
  }
});

test('resolveWaterAppearance scales distortion and wave speed by weather and biome', () => {
  const calmCoastal = resolveWaterAppearance('coastal', 'sunny');
  const stormCoastal = resolveWaterAppearance('coastal', 'storm');
  const nightMarina = resolveWaterAppearance('midnight', 'night');

  assert.ok(stormCoastal.distortionScale > calmCoastal.distortionScale);
  assert.ok(stormCoastal.waveSpeed > calmCoastal.waveSpeed);
  assert.notEqual(calmCoastal.waterColorHex, nightMarina.waterColorHex);
});
