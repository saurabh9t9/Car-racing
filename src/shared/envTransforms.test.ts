import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DISALLOWED_SCENERY_MODEL_IDS,
  PEAK_CLIFF_ORIENTATION_FIX,
  getEnvModelOrientationFix,
} from './envTransforms';

test('getEnvModelOrientationFix resolves peak_cliff_mountain_rock across gameplay and Track Studio IDs/paths', () => {
  const inputs = [
    'env_peak_cliff_mountain_rock',
    '/models/env/rocks/peak_cliff_mountain_rock.glb',
    'proj_env_rocks_peak_cliff_mountain_rock',
    'PEAK_CLIFF_MOUNTAIN_ROCK',
  ];
  for (const id of inputs) {
    const fix = getEnvModelOrientationFix(id);
    assert.deepEqual(fix, PEAK_CLIFF_ORIENTATION_FIX, `Expected PEAK_CLIFF_ORIENTATION_FIX for ${id}`);
  }
  assert.ok(PEAK_CLIFF_ORIENTATION_FIX.rotX < -0.5, 'Peak cliff must pitch backward to sit upright');
  assert.ok(
    PEAK_CLIFF_ORIENTATION_FIX.groundSinkRatio >= 0.2 && PEAK_CLIFF_ORIENTATION_FIX.groundSinkRatio <= 0.35,
    'Peak cliff groundSinkRatio must embed uneven scan skirt into terrain',
  );
});

test('getEnvModelOrientationFix resolves gantry, jump ramp, and returns null for standard assets', () => {
  const gantry = getEnvModelOrientationFix('race_drag_start_and_finish_line');
  assert.ok(gantry);
  assert.equal(gantry.rotY, Math.PI / 2);
  assert.equal(gantry.groundSinkRatio, 0);

  const gantryByPath = getEnvModelOrientationFix('/models/env/race_drag_start_and_finish_line.glb');
  assert.deepEqual(gantryByPath, gantry);

  const ramp = getEnvModelOrientationFix('campus_jump_ramp');
  assert.ok(ramp);
  assert.equal(ramp.rotY, Math.PI);
  assert.equal(ramp.groundSinkRatio, 0);

  const rampByPath = getEnvModelOrientationFix('/models/env/structures/campus_jump_ramp.glb');
  assert.deepEqual(rampByPath, ramp);

  assert.equal(getEnvModelOrientationFix('tree_coast_redwood'), null);
  assert.equal(getEnvModelOrientationFix('/models/env/rocks/sierra_granite_boulder_a.glb'), null);
});

test('gameplay scenery builders do not spawn any disallowed legacy or clutter models', () => {
  const filesToAudit = [
    'src/game/trackBuilder.ts',
    'src/game/biomeLandmarks.ts',
    'src/game/openWorldBuilder.ts',
  ];

  const bannedIds: readonly string[] = [...DISALLOWED_SCENERY_MODEL_IDS, 'courtyard_berm'];

  for (const relPath of filesToAudit) {
    const content = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
    for (const modelId of bannedIds) {
      const literalPattern = new RegExp(`['"\`]${modelId}['"\`]`);
      assert.equal(
        literalPattern.test(content),
        false,
        `Found disallowed scenery model "${modelId}" referenced in ${relPath}`,
      );
    }
  }
});

test('environment preload lists exclude all disallowed legacy and clutter models', () => {
  const envAssetsPath = path.resolve(process.cwd(), 'src/game/envAssets.ts');
  const content = fs.readFileSync(envAssetsPath, 'utf8');

  const preloadSectionStart = content.indexOf('const COMMON_ENV_MODEL_IDS');
  const preloadSectionEnd = content.indexOf('function getEnvGltfLoader');
  assert.ok(preloadSectionStart !== -1 && preloadSectionEnd > preloadSectionStart);

  const preloadSection = content.slice(preloadSectionStart, preloadSectionEnd);
  const bannedIds: readonly string[] = [...DISALLOWED_SCENERY_MODEL_IDS, 'courtyard_berm'];

  for (const modelId of bannedIds) {
    const literalPattern = new RegExp(`['"\`]${modelId}['"\`]`);
    assert.equal(
      literalPattern.test(preloadSection),
      false,
      `Found disallowed scenery model "${modelId}" in envAssets preload lists`,
    );
  }
});
