import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as THREE from 'three';
import {
  evaluatePasswordStrength,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  validatePasswordStrength,
} from './validation';
import { clamp, clampFinite, lerp } from './math';
import { formatDurationMs, formatLapTime, formatRaceTime } from './format';
import { disposeObject3D, toFloat32Attribute, withPromiseTimeout } from '../game/threeUtils';
import { collectFilesByExtensions } from '../../server/fsUtils';

test('shared validation enforces identical password rules for client meter and server validator', () => {
  assert.equal(PASSWORD_MIN_LENGTH, 8);
  assert.equal(PASSWORD_MAX_LENGTH, 128);

  const tooShort = 'Ab1';
  assert.notEqual(validatePasswordStrength(tooShort), null);
  assert.equal(evaluatePasswordStrength(tooShort).valid, false);

  const validPwd = 'TurboDrift2026!';
  assert.equal(validatePasswordStrength(validPwd), null);
  const strong = evaluatePasswordStrength(validPwd);
  assert.equal(strong.valid, true);
  assert.equal(strong.score, 4);
  assert.equal(strong.label, 'Very strong');

  // Regression check: >128 chars must be rejected identically on client & server
  const tooLong = `Ab1${'x'.repeat(130)}`;
  assert.match(validatePasswordStrength(tooLong) ?? '', /128/);
  assert.equal(evaluatePasswordStrength(tooLong).checks.maxLength, false);
  assert.equal(evaluatePasswordStrength(tooLong).valid, false);
});

test('shared math primitives clamp, clampFinite, and lerp behave deterministically', () => {
  assert.equal(clamp(15, 0, 10), 10);
  assert.equal(clamp(-5, 0, 10), 0);
  assert.equal(clamp(4.5, 0, 10), 4.5);

  assert.equal(clampFinite(Number.NaN, 2, 10), 2);
  assert.equal(clampFinite(Number.POSITIVE_INFINITY, 2, 10), 2);
  assert.equal(clampFinite(7, 2, 10), 7);

  assert.equal(lerp(10, 20, 0), 10);
  assert.equal(lerp(10, 20, 0.5), 15);
  assert.equal(lerp(10, 20, 1), 20);
});

test('shared format utilities format race times and lap times safely including negative and non-finite inputs', () => {
  assert.equal(formatRaceTime(0), '00:00.0');
  assert.equal(formatRaceTime(84_350), '01:24.3');
  assert.equal(formatRaceTime(-500), '00:00.0');
  assert.equal(formatRaceTime(Number.NaN), '00:00.0');

  assert.equal(formatLapTime(0), '0:00.00');
  assert.equal(formatLapTime(84_350), '1:24.35');
  assert.equal(formatLapTime(-250), '0:00.00');
  assert.equal(
    formatDurationMs(61_090, { precision: 'hundredths', padMinutes: true }),
    '01:01.09',
  );
});

test('threeUtils toFloat32Attribute unpacks quantized normalized attributes cleanly', () => {
  const quantized = new THREE.BufferAttribute(new Uint8Array([0, 255, 128, 255]), 2, true);
  const unpacked = toFloat32Attribute(quantized);
  assert.ok(unpacked.array instanceof Float32Array);
  assert.equal(unpacked.normalized, false);
  assert.equal(unpacked.count, 2);
  assert.equal(unpacked.itemSize, 2);
  assert.equal(unpacked.getX(0), 0);
  assert.equal(unpacked.getY(0), 1);
  assert.ok(Math.abs(unpacked.getX(1) - 128 / 255) < 1e-5);
});

test('threeUtils disposeObject3D deduplicates disposals and honors shared-asset guards and texture disposal', () => {
  const group = new THREE.Group();
  let geoDisposes = 0;
  let sharedGeoDisposes = 0;
  let matDisposes = 0;
  let sharedMatDisposes = 0;
  let texDisposes = 0;

  const ownedGeo = new THREE.BoxGeometry(1, 1, 1);
  const origOwnedGeoDispose = ownedGeo.dispose.bind(ownedGeo);
  ownedGeo.dispose = () => {
    geoDisposes += 1;
    origOwnedGeoDispose();
  };

  const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
  const origSharedGeoDispose = sharedGeo.dispose.bind(sharedGeo);
  sharedGeo.dispose = () => {
    sharedGeoDisposes += 1;
    origSharedGeoDispose();
  };

  const tex = new THREE.Texture();
  const origTexDispose = tex.dispose.bind(tex);
  tex.dispose = () => {
    texDisposes += 1;
    origTexDispose();
  };

  const ownedMat = new THREE.MeshStandardMaterial({ map: tex });
  const origOwnedMatDispose = ownedMat.dispose.bind(ownedMat);
  ownedMat.dispose = () => {
    matDisposes += 1;
    origOwnedMatDispose();
  };

  const sharedMat = new THREE.MeshStandardMaterial();
  sharedMat.userData.sharedCustomMat = true;
  const origSharedMatDispose = sharedMat.dispose.bind(sharedMat);
  sharedMat.dispose = () => {
    sharedMatDisposes += 1;
    origSharedMatDispose();
  };

  const m1 = new THREE.Mesh(ownedGeo, ownedMat);
  const m2 = new THREE.Mesh(ownedGeo, ownedMat); // shares same geo/mat -> must only dispose once
  const m3 = new THREE.Mesh(sharedGeo, sharedMat);
  m3.userData.sharedCustomGeo = true;

  group.add(m1, m2, m3);

  disposeObject3D(group, {
    disposeTextures: true,
    shouldSkipGeometry: (obj) => Boolean(obj.userData.sharedCustomGeo),
    shouldSkipMaterial: (mat) => Boolean(mat.userData?.sharedCustomMat),
  });

  assert.equal(geoDisposes, 1);
  assert.equal(sharedGeoDisposes, 0);
  assert.equal(matDisposes, 1);
  assert.equal(sharedMatDisposes, 0);
  assert.equal(texDisposes, 1);

  // Clean up test-only shared instances
  origSharedGeoDispose();
  origSharedMatDispose();
});

test('threeUtils withPromiseTimeout resolves fast promises and rejects on timeout', async () => {
  const ok = await withPromiseTimeout(Promise.resolve(42), 500, 'fast-op');
  assert.equal(ok, 42);

  await assert.rejects(
    withPromiseTimeout(new Promise(() => {}), 25, 'slow-op'),
    /Timed out after 25ms slow-op/,
  );
});

test('server fsUtils collectFilesByExtensions walks nested folders and filters case-insensitively', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'td-fsutils-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'nested', 'deep'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'car.glb'), 'a');
    await fs.writeFile(path.join(tmpDir, 'nested', 'tree.GLB'), 'b');
    await fs.writeFile(path.join(tmpDir, 'nested', 'deep', 'tex.png'), 'c');
    await fs.writeFile(path.join(tmpDir, 'notes.txt'), 'd');

    const glbs = await collectFilesByExtensions(tmpDir, new Set(['.glb']));
    assert.equal(glbs.length, 2);

    const media = await collectFilesByExtensions(tmpDir, new Set(['.glb', '.png']));
    assert.equal(media.length, 3);

    const missing = await collectFilesByExtensions(path.join(tmpDir, 'does-not-exist'), new Set(['.glb']));
    assert.deepEqual(missing, []);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
