import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  analyzeMeshNormalsAndWinding,
  classifyCarMaterialState,
  computeBodyReferenceDimensions,
  getCarMaterialFinishProfile,
  isFloorOrBackdropPlaneMesh,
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

test('classifyCarMaterialState forces opaque car paint and interior accidentally tagged BLEND to solid', () => {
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

  const interior = classifyCarMaterialState({
    name: 'interior',
    transparent: true,
    opacity: 1,
    hasMap: true,
    metalness: 0.6,
    roughness: 0.9,
    transmission: 0,
    mapHasTranslucentAlpha: true,
  });
  assert.equal(interior.transparent, false);
  assert.equal(interior.depthWrite, true);
  assert.equal(interior.opacity, 1);

  const lightBar = classifyCarMaterialState({
    name: 'roof_light_bar',
    transparent: true,
    opacity: 1,
    hasMap: true,
    metalness: 0.1,
    roughness: 0.23,
    transmission: 0,
  });
  assert.equal(lightBar.transparent, true);
  assert.equal(lightBar.depthWrite, false);
});

test('isFloorOrBackdropPlaneMesh preserves Aventador cm-scale, MP4/5, and Police Cruiser car bodies while stripping flat floors', () => {
  // cm-scale Lamborghini Aventador: 4 wheels ~72cm + body 489cm x 104cm + glass 275cm x 58cm
  const aventadorEntries = [
    { sizeX: 30.5, sizeY: 69.1, sizeZ: 69.1 },
    { sizeX: 30.5, sizeY: 69.1, sizeZ: 69.1 },
    { sizeX: 32.1, sizeY: 72.7, sizeZ: 72.7 },
    { sizeX: 32.1, sizeY: 72.7, sizeZ: 72.7 },
    { sizeX: 230.2, sizeY: 104.6, sizeZ: 489.4 },
    { sizeX: 175.8, sizeY: 58.1, sizeZ: 275.6 },
  ];
  const aventadorRef = computeBodyReferenceDimensions(aventadorEntries);
  assert.equal(
    isFloorOrBackdropPlaneMesh({
      names: 'Body_Lamborginhi_base_phong_0',
      ...aventadorEntries[4],
      ...aventadorRef,
    }),
    false,
  );
  assert.equal(
    isFloorOrBackdropPlaneMesh({
      names: 'Glass_Lamborginhi_glass_phong_0',
      ...aventadorEntries[5],
      ...aventadorRef,
    }),
    false,
  );

  // Oversized 7.32m MP4/5 F1 body and 6.70m Crown Vic police cruiser body
  const policeRef = computeBodyReferenceDimensions([
    { sizeX: 2.48, sizeY: 1.73, sizeZ: 6.7 },
    { sizeX: 0.35, sizeY: 0.79, sizeZ: 0.79 },
    { sizeX: 2.1, sizeY: 0.58, sizeZ: 3.33 },
  ]);
  assert.equal(
    isFloorOrBackdropPlaneMesh({
      names: 'CrownVic.Body_0 body',
      sizeX: 2.48,
      sizeY: 1.73,
      sizeZ: 6.7,
      ...policeRef,
    }),
    false,
  );

  // Real studio floor plane wider than the car body and paper-thin must still be stripped
  assert.equal(
    isFloorOrBackdropPlaneMesh({
      names: 'studio_plane_01',
      sizeX: 14.0,
      sizeY: 0.02,
      sizeZ: 14.0,
      ...policeRef,
    }),
    true,
  );
});

test('getCarMaterialFinishProfile applies automotive clearcoat on body paint while keeping tires matte', () => {
  const paint = getCarMaterialFinishProfile({
    name: 'Lamborginhi_base_phong',
    transparent: false,
    roughness: 0.31,
    metalness: 0,
    hasMap: true,
    hasRoughnessMap: true,
  });
  assert.equal(paint.kind, 'paint');
  assert.ok(paint.clearcoat >= 0.9);
  assert.equal(paint.roughness, 0.31);

  const tire = getCarMaterialFinishProfile({
    name: 'Tire_Rubber',
    transparent: false,
    roughness: 0.4,
    metalness: 0.2,
    hasMap: true,
  });
  assert.equal(tire.kind, 'rubber');
  assert.equal(tire.clearcoat, 0);
  assert.ok(tire.roughness >= 0.8);
  assert.ok(tire.envMapIntensity <= 0.25);

  const interior = getCarMaterialFinishProfile({
    name: 'Cockpit_Leather_Seat',
    transparent: false,
    roughness: 0.3,
    metalness: 0.15,
    hasMap: true,
  });
  assert.equal(interior.kind, 'interior');
  assert.equal(interior.clearcoat, 0);
  assert.ok(interior.roughness >= 0.7);
  assert.ok(interior.envMapIntensity <= 0.3);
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
