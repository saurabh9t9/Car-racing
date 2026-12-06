import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRacingInfraPlacements,
  computeTrackOuterRadius,
  findSafeCoastalSeaSpots,
  findSafeOffTrackLandmarkSpots,
  findSafeWaterPockets,
  resolveWaterAppearance,
} from './waterPlacement';
import { GRAPHICS_PROFILES, resolveWaterRenderMode } from './graphicsQuality';
import { compileTrack, STARTER_TRACKS } from './trackMath';

test('resolveWaterRenderMode uses lightweight flowing water on LOW/MEDIUM and software GL, planar Water.js on HIGH/ULTRA', () => {
  assert.equal(resolveWaterRenderMode(GRAPHICS_PROFILES.LOW, false), 'lightweight-flow');
  assert.equal(resolveWaterRenderMode(GRAPHICS_PROFILES.MEDIUM, false), 'lightweight-flow');
  assert.equal(resolveWaterRenderMode(GRAPHICS_PROFILES.HIGH, false), 'planar-reflective');
  assert.equal(resolveWaterRenderMode(GRAPHICS_PROFILES.ULTRA, false), 'planar-reflective');
  assert.equal(resolveWaterRenderMode(GRAPHICS_PROFILES.HIGH, true), 'lightweight-flow');
  assert.equal(resolveWaterRenderMode(GRAPHICS_PROFILES.ULTRA, true), 'lightweight-flow');
});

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

test('findSafeOffTrackLandmarkSpots and findSafeCoastalSeaSpots keep track, ponds, and shore clear', () => {
  const coastalDef = STARTER_TRACKS.find((t) => t.id === 'pacific-coastline')!;
  const compiled = compileTrack(coastalDef, 240);
  const outer = computeTrackOuterRadius(compiled.samples);
  const seaInner = Math.max(235, outer + 34);

  const landmarks = findSafeOffTrackLandmarkSpots({
    samples: compiled.samples,
    roadWidth: coastalDef.roadWidth,
    elevScale: coastalDef.elevationScale ?? 0,
    seaInnerRadius: seaInner,
    count: 3,
    landmarkRadius: 11,
  });

  assert.ok(landmarks.length >= 1, 'Expected safe off-track landmark spot on coastal track');
  const halfW = coastalDef.roadWidth * 0.5;
  for (const lm of landmarks) {
    assert.ok(Math.hypot(lm.x, lm.z) < seaInner - 10, 'Landmarks must stay on land inside sea rim');
    for (const s of compiled.samples) {
      assert.ok(Math.hypot(lm.x - s.x, lm.z - s.z) >= halfW + 17.5);
    }
  }

  const vessels = findSafeCoastalSeaSpots({ seaInnerRadius: seaInner, count: 6 });
  assert.equal(vessels.length, 6);
  for (const v of vessels) {
    assert.ok(Math.hypot(v.x, v.z) >= seaInner + 20, 'Sea vessels must spawn cleanly out in open sea');
  }
});

test('computeRacingInfraPlacements places tire stacks and marshal posts safely behind track barriers across all starter tracks', () => {
  for (const def of STARTER_TRACKS) {
    const compiled = compileTrack(def, 240);
    const infra = computeRacingInfraPlacements({
      samples: compiled.samples,
      roadWidth: def.roadWidth,
      elevScale: def.elevationScale ?? 0,
    });
    const halfW = def.roadWidth * 0.5;
    assert.ok(infra.tireStacks.length >= 2, `${def.name} should have outer corner tire stacks`);
    assert.ok(infra.marshalPosts.length >= 4, `${def.name} should have corner marshal posts`);

    for (const t of infra.tireStacks) {
      for (const s of compiled.samples) {
        assert.ok(
          Math.hypot(t.x - s.x, t.z - s.z) >= halfW + 4.9,
          `${def.name}: tire stack inside barrier clearance`,
        );
      }
    }
    for (const m of infra.marshalPosts) {
      for (const s of compiled.samples) {
        assert.ok(
          Math.hypot(m.x - s.x, m.z - s.z) >= halfW + 7.1,
          `${def.name}: marshal post inside barrier clearance`,
        );
      }
    }
  }
});
