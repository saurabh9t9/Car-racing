import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  analyzeMeshNormalsAndWinding,
  classifyCarMaterialState,
  repairCarGeometryNormalsAndWinding,
} from './carGeometryRepair';

test('classifyCarMaterialState keeps translucent PaletteMaterial glass transparent with low metalness', () => {
  const glass = classifyCarMaterialState({
    name: 'PaletteMaterial003',
    transparent: true,
    opacity: 1,
    hasMap: true,
    metalness: 1,
    roughness: 0,
    transmission: 0,
    mapHasTranslucentAlpha: true,
  });
  assert.equal(glass.transparent, true);
  assert.equal(glass.depthWrite, false);
  assert.ok(glass.metalness <= 0.26);
  assert.ok(glass.roughness <= 0.14);
});

test('classifyCarMaterialState forces opaque car paint accidentally tagged BLEND to solid', () => {
  const paint = classifyCarMaterialState({
    name: 'rb_paint',
    transparent: true,
    opacity: 1,
    hasMap: true,
    metalness: 0,
    roughness: 0.11,
    transmission: 0,
    mapHasTranslucentAlpha: false,
  });
  assert.equal(paint.transparent, false);
  assert.equal(paint.depthWrite, true);
  assert.equal(paint.opacity, 1);
});

test('repairCarGeometryNormalsAndWinding leaves healthy sphere untouched', () => {
  const sphere = new THREE.SphereGeometry(1, 16, 12);
  const res = repairCarGeometryNormalsAndWinding(sphere);
  assert.equal(res.repaired, false);
  const diag = analyzeMeshNormalsAndWinding(res.geometry);
  assert.equal(diag.needsFullNormalRepair, false);
  assert.equal(diag.needsWindingFlipOnly, false);
});

test('repairCarGeometryNormalsAndWinding repairs scrambled normals and mixed triangle winding', () => {
  const sphere = new THREE.SphereGeometry(1.2, 16, 12);
  const norm = sphere.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < norm.count; i++) {
    if (i % 2 === 0) {
      norm.setXYZ(i, -norm.getX(i), norm.getZ(i), -norm.getY(i));
    }
  }
  const idx = sphere.index!;
  for (let t = 0; t < idx.count / 3; t += 3) {
    const b = idx.getX(t * 3 + 1);
    const c = idx.getX(t * 3 + 2);
    idx.setX(t * 3 + 1, c);
    idx.setX(t * 3 + 2, b);
  }

  const before = analyzeMeshNormalsAndWinding(sphere);
  assert.equal(before.needsFullNormalRepair, true);

  const repaired = repairCarGeometryNormalsAndWinding(sphere);
  assert.equal(repaired.repaired, true);

  const after = analyzeMeshNormalsAndWinding(repaired.geometry);
  assert.ok(after.meanAbsAlign > 0.94, `expected meanAbsAlign > 0.94, got ${after.meanAbsAlign}`);
  assert.equal(after.oppFrac, 0);
  assert.equal(after.splitVertFrac, 0);
});

test('repairCarGeometryNormalsAndWinding flips backward triangle indices with healthy vertex normals', () => {
  const sphere = new THREE.SphereGeometry(1, 12, 10);
  const idx = sphere.index!;
  for (let t = 0; t < idx.count / 3; t += 4) {
    const b = idx.getX(t * 3 + 1);
    const c = idx.getX(t * 3 + 2);
    idx.setX(t * 3 + 1, c);
    idx.setX(t * 3 + 2, b);
  }

  const before = analyzeMeshNormalsAndWinding(sphere);
  assert.equal(before.needsFullNormalRepair, false);
  assert.equal(before.needsWindingFlipOnly, true);

  const repaired = repairCarGeometryNormalsAndWinding(sphere);
  assert.equal(repaired.repaired, true);

  const after = analyzeMeshNormalsAndWinding(repaired.geometry);
  assert.equal(after.oppFrac, 0);
});
