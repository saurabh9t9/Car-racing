import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ChassisId, VehicleConfig, WheelId, WingId } from '../shared/types';
import { disposeObject3D } from './threeUtils';
import { applyVehicleCustomization, disposeVehicleCustomization } from './vehicleCustomization';

export interface WheelCornerRig {
  id: 'FL' | 'FR' | 'RL' | 'RR';
  isFront: boolean;
  isLeft: boolean;
  /** Steering pivot node (front wheels only); rotates around local Y for Ackermann steering */
  steerPivot: THREE.Object3D | null;
  /** Vertical suspension mount node (steerPivot for front, spinNode for rear) */
  suspensionNode: THREE.Object3D;
  /** Spinning wheel hub node; rotates around local +X for forward rolling */
  spinNode: THREE.Object3D;
  /** Original resting local Y position of suspensionNode */
  baseY: number;
  /** Continuous render-frame wheel spin angle (radians) */
  visualSpin: number;
  /** Smoothed steering angle currently applied (radians) */
  currentSteer: number;
  /** Smoothed vertical suspension travel offset (meters) */
  currentLift: number;
}

export interface CarRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  fallbackGroup: THREE.Group;
  glbHolder: THREE.Group;
  customPartsGroup: THREE.Group;
  glbRoot: THREE.Object3D | null;
  attachedModelKey: string | null;
  lastConfigKey: string | null;
  frontWheelPivots: THREE.Object3D[];
  fallbackFrontWheelPivots: THREE.Group[];
  wheelMeshes: THREE.Object3D[];
  fallbackWheelMeshes: THREE.Object3D[];
  wheelCorners: WheelCornerRig[];
  fallbackWheelCorners: WheelCornerRig[];
  wheelOverlayGroups: THREE.Group[];
  stockSpoilerNodes: THREE.Object3D[];
  bodyMaterials: THREE.MeshStandardMaterial[];
  accentMaterials: THREE.MeshStandardMaterial[];
  headlightMaterial: THREE.MeshStandardMaterial;
  taillightMaterial: THREE.MeshStandardMaterial;
  shadowDisc: THREE.Mesh;
  currentLod: 0 | 1 | 2;
  currentCastShadow: boolean;
  dispose: () => void;
}

const HIT_FLASH_MATERIAL = new THREE.MeshStandardMaterial({
  color: 0xffffff,
  emissive: 0xffffff,
  emissiveIntensity: 0.78,
  roughness: 0.3,
});
HIT_FLASH_MATERIAL.userData.sharedCustomMat = true;

function createExtrudedProfile(
  points: Array<[number, number]>,
  width: number,
  bevelSize = 0.06,
  bevelSegments = 3,
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    shape.lineTo(points[i][0], points[i][1]);
  }
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width,
    bevelEnabled: true,
    bevelThickness: bevelSize,
    bevelSize,
    bevelSegments,
  });
  geo.translate(0, 0, -width * 0.5);
  geo.rotateY(-Math.PI * 0.5);
  geo.computeVertexNormals();
  return geo;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.7)');
  grad.addColorStop(0.65, 'rgba(0, 0, 0, 0.3)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

let sharedShadowTex: THREE.CanvasTexture | null = null;

function createLatheTireGeometry(radius: number, width: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const innerR = radius * 0.63;
  const pts = [
    new THREE.Vector2(innerR, -hw * 0.92),
    new THREE.Vector2(radius * 0.88, -hw),
    new THREE.Vector2(radius, -hw * 0.86),
    new THREE.Vector2(radius, hw * 0.86),
    new THREE.Vector2(radius * 0.88, hw),
    new THREE.Vector2(innerR, hw * 0.92),
  ];
  const geo = new THREE.LatheGeometry(pts, 14);
  geo.rotateZ(Math.PI * 0.5);
  geo.computeVertexNormals();
  return geo;
}

function buildWheelMesh(
  style: WheelId,
  rimMat: THREE.MeshStandardMaterial,
  tireMat: THREE.MeshStandardMaterial,
  accentMat: THREE.MeshStandardMaterial,
  _caliperMat: THREE.MeshStandardMaterial,
): THREE.Group {
  const wheel = new THREE.Group();
  const radius = 0.37;
  const width = style === 'deep_dish' ? 0.35 : 0.29;

  const tire = new THREE.Mesh(createLatheTireGeometry(radius, width), tireMat);
  tire.castShadow = true;
  wheel.add(tire);

  const rimGeos: THREE.BufferGeometry[] = [];
  const barrel = new THREE.CylinderGeometry(radius * 0.64, radius * 0.64, width * 0.86, 12);
  barrel.rotateZ(Math.PI * 0.5);
  rimGeos.push(barrel.toNonIndexed());
  barrel.dispose();

  if (style === 'alloy_5') {
    for (let i = 0; i < 5; i++) {
      const angle = (i / 5) * Math.PI * 2;
      const spoke = new THREE.BoxGeometry(width + 0.02, 0.042, radius * 0.56);
      spoke.rotateX(angle);
      spoke.translate(0, Math.cos(angle) * radius * 0.3, Math.sin(angle) * radius * 0.3);
      rimGeos.push(spoke.toNonIndexed());
      spoke.dispose();
    }
  } else {
    const cap = new THREE.CylinderGeometry(radius * 0.58, radius * 0.58, width + 0.02, 12);
    cap.rotateZ(Math.PI * 0.5);
    rimGeos.push(cap.toNonIndexed());
    cap.dispose();
  }

  const mergedRim = mergeGeometries(rimGeos, false);
  for (const g of rimGeos) g.dispose();
  if (mergedRim) {
    wheel.add(new THREE.Mesh(mergedRim, style === 'aero_disc' ? accentMat : rimMat));
  }

  return wheel;
}

function buildWingMesh(
  wing: WingId,
  chassis: ChassisId,
  carbonMat: THREE.MeshStandardMaterial,
  accentMat: THREE.MeshStandardMaterial,
): THREE.Group | null {
  if (wing === 'none') return null;
  const g = new THREE.Group();
  const baseY = chassis === 'wedge' ? 0.72 : chassis === 'bruiser' ? 0.92 : 0.82;
  const rearZ = -1.96;

  if (wing === 'ducktail') {
    const lip = new THREE.Mesh(
      createExtrudedProfile(
        [
          [rearZ + 0.24, baseY - 0.02],
          [rearZ - 0.14, baseY + 0.18],
          [rearZ - 0.22, baseY + 0.12],
          [rearZ + 0.14, baseY - 0.06],
        ],
        1.78,
        0.02,
        2,
      ),
      accentMat,
    );
    lip.castShadow = true;
    g.add(lip);
  } else if (wing === 'gt_wing') {
    for (const sx of [-0.5, 0.5]) {
      const pylon = new THREE.Mesh(
        createExtrudedProfile(
          [
            [rearZ + 0.16, baseY - 0.02],
            [rearZ + 0.02, baseY + 0.39],
            [rearZ - 0.12, baseY + 0.39],
            [rearZ + 0.02, baseY - 0.02],
          ],
          0.05,
          0.01,
          1,
        ),
        carbonMat,
      );
      pylon.position.x = sx;
      g.add(pylon);
    }
    const mainFoil = new THREE.Mesh(new THREE.BoxGeometry(2.04, 0.055, 0.34), accentMat);
    mainFoil.position.set(0, baseY + 0.36, rearZ - 0.08);
    mainFoil.rotation.x = -0.16;
    mainFoil.castShadow = true;
    g.add(mainFoil);

    const upperFlap = new THREE.Mesh(new THREE.BoxGeometry(1.98, 0.035, 0.14), carbonMat);
    upperFlap.position.set(0, baseY + 0.42, rearZ - 0.22);
    upperFlap.rotation.x = -0.28;
    g.add(upperFlap);

    for (const sx of [-1.02, 1.02]) {
      const endplate = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.26, 0.48), carbonMat);
      endplate.position.set(sx, baseY + 0.36, rearZ - 0.12);
      g.add(endplate);
    }
  } else if (wing === 'twin_fin') {
    for (const sx of [-0.62, 0.62]) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.42, 0.54), accentMat);
      fin.position.set(sx, baseY + 0.2, rearZ + 0.02);
      fin.rotation.z = sx > 0 ? -0.22 : 0.22;
      fin.castShadow = true;
      g.add(fin);
    }
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(1.46, 0.05, 0.26), carbonMat);
    bridge.position.set(0, baseY + 0.35, rearZ - 0.06);
    g.add(bridge);
  }

  return g;
}

function disposeGroupMeshes(group: THREE.Object3D): void {
  disposeObject3D(group, {
    shouldSkipGeometry: (obj) => Boolean(obj.userData.sharedCustomGeo),
    shouldSkipMaterial: (mat) => Boolean(mat.userData?.sharedCustomMat),
  });
}

export function clearGlbFromCarRig(rig: CarRig): void {
  disposeVehicleCustomization(rig);
  if (rig.glbHolder.children.length > 0) {
    disposeGroupMeshes(rig.glbHolder);
    rig.glbHolder.clear();
  }
  rig.glbHolder.userData.clonedFlashMats = false;
  rig.glbHolder.visible = false;
  rig.fallbackGroup.visible = true;
  rig.glbRoot = null;
  rig.attachedModelKey = null;
  rig.lastConfigKey = null;
  rig.currentLod = 0;
  rig.frontWheelPivots = rig.fallbackFrontWheelPivots;
  rig.wheelMeshes = rig.fallbackWheelMeshes;
  rig.wheelCorners = rig.fallbackWheelCorners;
  rig.stockSpoilerNodes = [];
}

const _wheelLocalCenter = new THREE.Vector3();
const _wheelLocalSize = new THREE.Vector3();
const _wheelWorldCenter = new THREE.Vector3();

const STANDARD_STEER_PIVOT_NAMES = new Set([
  'Front_Left_Steering_Pivot',
  'Front_Right_Steering_Pivot',
]);
const STANDARD_WHEEL_PIVOT_NAMES = new Set([
  'Front_Left_Wheel',
  'Front_Right_Wheel',
  'Rear_Left_Wheel',
  'Rear_Right_Wheel',
]);

export function attachGlbToCarRig(
  rig: CarRig,
  proto: THREE.Group,
  modelKey: string,
  config?: VehicleConfig,
): void {
  if (rig.attachedModelKey === modelKey) {
    if (config) applyVehicleCustomization(rig, config);
    return;
  }

  disposeVehicleCustomization(rig);
  if (rig.glbHolder.children.length > 0) {
    disposeGroupMeshes(rig.glbHolder);
    rig.glbHolder.clear();
  }
  rig.glbHolder.userData.clonedFlashMats = false;

  const cloned = proto.clone(true);
  cloned.updateMatrixWorld(true);
  const standardSteerPivots: THREE.Object3D[] = [];
  const standardWheelPivots: THREE.Object3D[] = [];
  const stockSpoilers: THREE.Object3D[] = [];
  const fallbackGlbWheels: THREE.Object3D[] = [];

  const byName = new Map<string, THREE.Object3D>();
  cloned.traverse((obj) => {
    if (STANDARD_STEER_PIVOT_NAMES.has(obj.name)) {
      standardSteerPivots.push(obj);
      byName.set(obj.name, obj);
    }
    if (STANDARD_WHEEL_PIVOT_NAMES.has(obj.name)) {
      standardWheelPivots.push(obj);
      byName.set(obj.name, obj);
    }
    if (obj.name === 'Aero_Spoiler_Stock') {
      stockSpoilers.push(obj);
    }

    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      m.userData.sharedCustomGeo = true;
      // Fallback heuristic for custom user-uploaded GLBs that do not have standardized wheel pivots
      if (/wheel|tire|rim|tyre/i.test(m.name) && m.geometry && !STANDARD_WHEEL_PIVOT_NAMES.has(m.parent?.name ?? '')) {
        if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
        const bb = m.geometry.boundingBox;
        if (bb) {
          bb.getCenter(_wheelLocalCenter);
          bb.getSize(_wheelLocalSize);
          _wheelWorldCenter.copy(_wheelLocalCenter).applyMatrix4(m.matrixWorld);
          const worldOffsetXZ = Math.hypot(_wheelWorldCenter.x, _wheelWorldCenter.z);
          const maxWorldDim = Math.max(
            _wheelLocalSize.x * Math.abs(m.matrixWorld.elements[0]),
            _wheelLocalSize.y * Math.abs(m.matrixWorld.elements[5]),
            _wheelLocalSize.z * Math.abs(m.matrixWorld.elements[10]),
          );
          if (worldOffsetXZ > 0.45 && maxWorldDim < 1.0 && _wheelLocalCenter.length() < 0.15) {
            fallbackGlbWheels.push(m);
          }
        }
      }
    }
  });

  // Build structured 4-corner wheel rigs for real Ackermann steering, differential spin & suspension travel
  const glbWheelCorners: WheelCornerRig[] = [];
  const cornerDefs: Array<{
    id: 'FL' | 'FR' | 'RL' | 'RR';
    isFront: boolean;
    isLeft: boolean;
    steerName: string | null;
    wheelName: string;
  }> = [
    { id: 'FL', isFront: true, isLeft: true, steerName: 'Front_Left_Steering_Pivot', wheelName: 'Front_Left_Wheel' },
    { id: 'FR', isFront: true, isLeft: false, steerName: 'Front_Right_Steering_Pivot', wheelName: 'Front_Right_Wheel' },
    { id: 'RL', isFront: false, isLeft: true, steerName: null, wheelName: 'Rear_Left_Wheel' },
    { id: 'RR', isFront: false, isLeft: false, steerName: null, wheelName: 'Rear_Right_Wheel' },
  ];
  for (const def of cornerDefs) {
    const spinNode = byName.get(def.wheelName);
    if (!spinNode) continue;
    const steerPivot = def.steerName ? (byName.get(def.steerName) ?? null) : null;
    const suspensionNode = steerPivot ?? spinNode;
    glbWheelCorners.push({
      id: def.id,
      isFront: def.isFront,
      isLeft: def.isLeft,
      steerPivot,
      suspensionNode,
      spinNode,
      baseY: suspensionNode.position.y,
      visualSpin: 0,
      currentSteer: 0,
      currentLift: 0,
    });
  }
  if (glbWheelCorners.length === 0 && fallbackGlbWheels.length > 0) {
    for (const m of fallbackGlbWheels) {
      const worldPos = m.getWorldPosition(_wheelWorldCenter);
      const isFront = worldPos.z >= 0;
      const isLeft = worldPos.x >= 0;
      glbWheelCorners.push({
        id: isFront ? (isLeft ? 'FL' : 'FR') : isLeft ? 'RL' : 'RR',
        isFront,
        isLeft,
        steerPivot: null,
        suspensionNode: m,
        spinNode: m,
        baseY: m.position.y,
        visualSpin: 0,
        currentSteer: 0,
        currentLift: 0,
      });
    }
  }

  // Tag all wheel subtree meshes so LOD1 never culls wheels or custom rims
  for (const corner of glbWheelCorners) {
    corner.suspensionNode.traverse((child) => {
      child.userData.isWheelSubtree = true;
    });
  }

  rig.glbHolder.add(cloned);
  rig.glbHolder.visible = true;
  rig.fallbackGroup.visible = false;
  rig.glbRoot = cloned;
  rig.attachedModelKey = modelKey;
  rig.lastConfigKey = null;
  rig.currentLod = 0;
  rig.frontWheelPivots = standardSteerPivots;
  rig.wheelMeshes = standardWheelPivots.length > 0 ? standardWheelPivots : fallbackGlbWheels;
  rig.wheelCorners = glbWheelCorners;
  rig.stockSpoilerNodes = stockSpoilers;

  if (config) {
    applyVehicleCustomization(rig, config);
  }
}

export function updateCarRigCustomization(rig: CarRig, config: VehicleConfig): void {
  applyVehicleCustomization(rig, config);
}

export function applyCarRigLod(rig: CarRig, lod: 0 | 1 | 2, castShadow: boolean): void {
  if (rig.currentLod === lod && rig.currentCastShadow === castShadow) return;
  rig.currentLod = lod;
  rig.currentCastShadow = castShadow;

  const hasGlb = Boolean(rig.attachedModelKey);
  if (!hasGlb || lod === 2) {
    rig.glbHolder.visible = false;
    rig.fallbackGroup.visible = true;
    rig.fallbackGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        (obj as THREE.Mesh).castShadow = castShadow && lod === 0;
      }
    });
    return;
  }

  rig.fallbackGroup.visible = false;
  rig.glbHolder.visible = true;
  rig.glbHolder.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      if (m.userData.strippedFloor) {
        m.visible = false;
        m.castShadow = false;
        return;
      }
      const isWheel = Boolean(m.userData.isWheelSubtree);
      const radius = typeof m.userData.boundRadius === 'number' ? m.userData.boundRadius : 1.0;
      if (lod === 1) {
        // Keep all wheel & rim meshes visible at medium distance while hiding tiny non-wheel bolts/mirrors
        m.visible = isWheel || radius >= 0.28;
        m.castShadow = false;
      } else {
        m.visible = true;
        m.castShadow = castShadow && (isWheel || radius >= 0.22);
      }
    }
  });
}

function mergeFallbackStaticGroup(group: THREE.Group): void {
  group.updateMatrixWorld(true);
  const byMat = new Map<THREE.Material, THREE.Mesh[]>();
  group.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      if (Array.isArray(m.material) || !m.material) return;
      let list = byMat.get(m.material);
      if (!list) {
        list = [];
        byMat.set(m.material, list);
      }
      list.push(m);
    }
  });

  for (const [mat, meshes] of byMat.entries()) {
    if (meshes.length <= 1) continue;
    const prepared: THREE.BufferGeometry[] = [];
    for (const m of meshes) {
      const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      g.applyMatrix4(m.matrixWorld);
      if (!g.attributes.normal) g.computeVertexNormals();
      for (const attrName of Object.keys(g.attributes)) {
        if (attrName !== 'position' && attrName !== 'normal') {
          g.deleteAttribute(attrName);
        }
      }
      g.clearGroups();
      prepared.push(g);
    }
    const merged = mergeGeometries(prepared, false);
    for (const g of prepared) g.dispose();
    if (!merged) continue;
    merged.computeBoundingSphere();
    const batchMesh = new THREE.Mesh(merged, mat);
    batchMesh.castShadow = meshes.some((m) => m.castShadow);
    batchMesh.receiveShadow = meshes.some((m) => m.receiveShadow);
    group.add(batchMesh);
    for (const m of meshes) {
      m.removeFromParent();
      m.geometry.dispose();
    }
  }
}

export function buildCarRig(config: VehicleConfig): CarRig {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  const fallbackGroup = new THREE.Group();
  const glbHolder = new THREE.Group();
  const customPartsGroup = new THREE.Group();
  customPartsGroup.name = 'Custom_Parts_Group';
  glbHolder.visible = false;

  root.add(bodyGroup);
  bodyGroup.add(fallbackGroup);
  bodyGroup.add(glbHolder);
  bodyGroup.add(customPartsGroup);

  if (!sharedShadowTex) {
    sharedShadowTex = createContactShadowTexture();
  }

  const isMetallic = config.finish === 'metallic';
  const bodyMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(config.primaryColor),
    metalness: isMetallic ? 0.68 : 0.14,
    roughness: isMetallic ? 0.26 : 0.65,
  });

  const accentMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(config.accentColor),
    metalness: 0.48,
    roughness: 0.28,
  });

  const carbonMat = new THREE.MeshStandardMaterial({
    color: 0x1a1f28,
    metalness: 0.28,
    roughness: 0.68,
  });

  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x0d1522,
    metalness: 0.35,
    roughness: 0.12,
  });

  const headlightMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xfff5d6,
    emissiveIntensity: 1.55,
    roughness: 0.12,
  });

  const taillightMat = new THREE.MeshStandardMaterial({
    color: 0xff2222,
    emissive: 0xff2618,
    emissiveIntensity: 1.25,
    roughness: 0.18,
  });

  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x16181c,
    metalness: 0.05,
    roughness: 0.88,
  });

  const rimMat = new THREE.MeshStandardMaterial({
    color: 0xd9e1ec,
    metalness: 0.9,
    roughness: 0.18,
  });

  const caliperMat = new THREE.MeshStandardMaterial({
    color: 0xef4444,
    roughness: 0.32,
    metalness: 0.4,
  });

  let hullProfile: Array<[number, number]>;
  let hullWidth = 1.84;
  if (config.chassis === 'bruiser') {
    hullWidth = 1.98;
    hullProfile = [
      [-2.14, 0.28],
      [2.10, 0.30],
      [2.22, 0.48],
      [2.05, 0.72],
      [1.08, 0.80],
      [0.45, 0.86],
      [-1.40, 0.88],
      [-2.14, 0.82],
    ];
  } else if (config.chassis === 'wedge') {
    hullWidth = 1.88;
    hullProfile = [
      [-2.24, 0.20],
      [2.32, 0.22],
      [2.36, 0.34],
      [1.60, 0.50],
      [0.80, 0.62],
      [-0.45, 0.68],
      [-1.78, 0.70],
      [-2.24, 0.62],
    ];
  } else {
    hullWidth = 1.84;
    hullProfile = [
      [-2.16, 0.24],
      [2.18, 0.26],
      [2.26, 0.42],
      [1.75, 0.58],
      [1.02, 0.70],
      [0.15, 0.75],
      [-1.50, 0.78],
      [-2.14, 0.72],
    ];
  }

  const hullGeo = createExtrudedProfile(hullProfile, hullWidth * 0.88, 0.08, 3);
  const hullMesh = new THREE.Mesh(hullGeo, bodyMat);
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  fallbackGroup.add(hullMesh);

  const archShape = new THREE.Shape();
  archShape.absarc(0, 0, 0.50, 0, Math.PI, false);
  archShape.lineTo(-0.41, 0);
  archShape.absarc(0, 0, 0.41, Math.PI, 0, true);
  archShape.closePath();
  const fenderGeo = new THREE.ExtrudeGeometry(archShape, {
    depth: 0.20,
    bevelEnabled: true,
    bevelThickness: 0.02,
    bevelSize: 0.02,
    bevelSegments: 2,
  });
  fenderGeo.translate(0, 0, -0.10);
  fenderGeo.rotateY(-Math.PI * 0.5);
  fenderGeo.computeVertexNormals();

  for (const sx of [-1, 1]) {
    for (const wz of [1.38, -1.35]) {
      const arch = new THREE.Mesh(fenderGeo, bodyMat);
      arch.position.set(sx * (hullWidth * 0.47), 0.37, wz);
      arch.castShadow = true;
      fallbackGroup.add(arch);
    }
    const sidePod = new THREE.Mesh(
      createExtrudedProfile(
        [
          [-1.02, 0.26],
          [1.02, 0.26],
          [0.92, 0.60],
          [-0.96, 0.64],
        ],
        0.24,
        0.04,
        2,
      ),
      bodyMat,
    );
    sidePod.position.x = sx * (hullWidth * 0.45);
    sidePod.castShadow = true;
    fallbackGroup.add(sidePod);
  }

  const cabinProfile: Array<[number, number]> =
    config.chassis === 'bruiser'
      ? [[-1.18, 0.82], [0.58, 0.80], [0.16, 1.19], [-0.96, 1.18]]
      : config.chassis === 'wedge'
        ? [[-1.34, 0.66], [0.64, 0.61], [0.02, 0.96], [-1.06, 0.93]]
        : [[-1.26, 0.72], [0.62, 0.67], [0.10, 1.09], [-0.98, 1.07]];

  const glassGeo = createExtrudedProfile(cabinProfile, hullWidth * 0.68, 0.04, 2);
  const glassMesh = new THREE.Mesh(glassGeo, glassMat);
  glassMesh.castShadow = true;
  fallbackGroup.add(glassMesh);

  const roofY = config.chassis === 'bruiser' ? 1.20 : config.chassis === 'wedge' ? 0.96 : 1.10;
  const roofPanel = new THREE.Mesh(
    new THREE.BoxGeometry(hullWidth * 0.62, 0.06, 0.98),
    bodyMat,
  );
  roofPanel.position.set(0, roofY, -0.44);
  fallbackGroup.add(roofPanel);

  if (config.chassis !== 'bruiser') {
    const scoop = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.12, 0.68), carbonMat);
    scoop.position.set(0, roofY + 0.07, -0.62);
    fallbackGroup.add(scoop);
  }

  for (const sx of [-1, 1]) {
    const stalk = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.05, 0.06), carbonMat);
    stalk.position.set(sx * (hullWidth * 0.46), roofY - 0.25, 0.48);
    const mirrorCap = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.09, 0.18), bodyMat);
    mirrorCap.position.set(sx * (hullWidth * 0.54), roofY - 0.23, 0.46);
    fallbackGroup.add(stalk, mirrorCap);
  }

  const hoodStripe = new THREE.Mesh(new THREE.BoxGeometry(0.40, 0.03, 1.18), accentMat);
  hoodStripe.position.set(
    0,
    config.chassis === 'bruiser' ? 0.78 : config.chassis === 'wedge' ? 0.55 : 0.66,
    1.36,
  );
  hoodStripe.rotation.x = config.chassis === 'bruiser' ? 0.10 : 0.17;
  fallbackGroup.add(hoodStripe);

  const roofStripe = new THREE.Mesh(new THREE.BoxGeometry(0.40, 0.03, 0.98), accentMat);
  roofStripe.position.set(0, roofY + 0.03, -0.44);
  fallbackGroup.add(roofStripe);

  const splitter = new THREE.Mesh(new THREE.BoxGeometry(hullWidth + 0.18, 0.08, 0.48), carbonMat);
  splitter.position.set(0, 0.22, 2.12);
  fallbackGroup.add(splitter);
  for (const sx of [-1, 1]) {
    const canard = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.16, 0.36), carbonMat);
    canard.position.set(sx * (hullWidth * 0.5 + 0.08), 0.28, 2.08);
    fallbackGroup.add(canard);

    const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.12, 2.2), carbonMat);
    skirt.position.set(sx * (hullWidth * 0.5 + 0.06), 0.24, 0.02);
    fallbackGroup.add(skirt);
  }

  const diffuser = new THREE.Mesh(new THREE.BoxGeometry(hullWidth * 0.78, 0.14, 0.36), carbonMat);
  diffuser.position.set(0, 0.26, -2.08);
  fallbackGroup.add(diffuser);
  for (const fx of [-0.46, -0.15, 0.15, 0.46]) {
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.18, 0.38), carbonMat);
    fin.position.set(fx, 0.24, -2.10);
    fallbackGroup.add(fin);
  }

  if (config.chassis === 'bruiser') {
    const bullBar = new THREE.Mesh(new THREE.BoxGeometry(hullWidth + 0.22, 0.24, 0.24), accentMat);
    bullBar.position.set(0, 0.46, 2.24);
    fallbackGroup.add(bullBar);
    for (const sx of [-1, 1]) {
      const sideGuard = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.22, 1.75), accentMat);
      sideGuard.position.set(sx * (hullWidth * 0.5 + 0.12), 0.44, 0);
      fallbackGroup.add(sideGuard);
    }
  }

  for (const sx of [-0.62, 0.62]) {
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.12, 0.12), carbonMat);
    housing.position.set(sx, config.chassis === 'wedge' ? 0.38 : 0.49, 2.16);
    const hl = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.07, 0.09), headlightMat);
    hl.position.set(sx, config.chassis === 'wedge' ? 0.38 : 0.49, 2.19);
    fallbackGroup.add(housing, hl);
  }

  const tailHousing = new THREE.Mesh(new THREE.BoxGeometry(hullWidth * 0.86, 0.16, 0.1), carbonMat);
  tailHousing.position.set(0, config.chassis === 'wedge' ? 0.54 : 0.66, -2.13);
  const tailBar = new THREE.Mesh(new THREE.BoxGeometry(hullWidth * 0.80, 0.08, 0.09), taillightMat);
  tailBar.position.set(0, config.chassis === 'wedge' ? 0.54 : 0.66, -2.16);
  fallbackGroup.add(tailHousing, tailBar);

  for (const sx of [-0.38, 0.38]) {
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.085, 0.26, 14), rimMat);
    pipe.rotation.x = Math.PI * 0.5;
    pipe.position.set(sx, 0.31, -2.18);
    fallbackGroup.add(pipe);
  }

  const wingGroup = buildWingMesh(config.wing, config.chassis, carbonMat, accentMat);
  if (wingGroup) fallbackGroup.add(wingGroup);
  mergeFallbackStaticGroup(fallbackGroup);

  const fallbackFrontWheelPivots: THREE.Group[] = [];
  const fallbackWheelMeshes: THREE.Object3D[] = [];
  const fallbackWheelCorners: WheelCornerRig[] = [];
  const wheelX = hullWidth * 0.5 + 0.04;
  const wheelPositions: Array<{ id: 'FL' | 'FR' | 'RL' | 'RR'; x: number; z: number; front: boolean; left: boolean }> = [
    { id: 'FR', x: -wheelX, z: 1.38, front: true, left: false },
    { id: 'FL', x: wheelX, z: 1.38, front: true, left: true },
    { id: 'RR', x: -wheelX, z: -1.35, front: false, left: false },
    { id: 'RL', x: wheelX, z: -1.35, front: false, left: true },
  ];

  for (const wp of wheelPositions) {
    const wheel = buildWheelMesh(config.wheels, rimMat, tireMat, accentMat, caliperMat);
    fallbackWheelMeshes.push(wheel);
    if (wp.front) {
      const pivot = new THREE.Group();
      pivot.position.set(wp.x, 0.37, wp.z);
      pivot.add(wheel);
      fallbackGroup.add(pivot);
      fallbackFrontWheelPivots.push(pivot);
      fallbackWheelCorners.push({
        id: wp.id,
        isFront: true,
        isLeft: wp.left,
        steerPivot: pivot,
        suspensionNode: pivot,
        spinNode: wheel,
        baseY: 0.37,
        visualSpin: 0,
        currentSteer: 0,
        currentLift: 0,
      });
    } else {
      wheel.position.set(wp.x, 0.37, wp.z);
      fallbackGroup.add(wheel);
      fallbackWheelCorners.push({
        id: wp.id,
        isFront: false,
        isLeft: wp.left,
        steerPivot: null,
        suspensionNode: wheel,
        spinNode: wheel,
        baseY: 0.37,
        visualSpin: 0,
        currentSteer: 0,
        currentLift: 0,
      });
    }
  }

  const shadowDisc = new THREE.Mesh(
    new THREE.PlaneGeometry(hullWidth + 1.2, 5.2),
    new THREE.MeshBasicMaterial({
      map: sharedShadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.72,
    }),
  );
  shadowDisc.rotation.x = -Math.PI * 0.5;
  shadowDisc.position.y = 0.035;
  root.add(shadowDisc);

  const rig: CarRig = {
    root,
    bodyGroup,
    fallbackGroup,
    glbHolder,
    customPartsGroup,
    glbRoot: null,
    attachedModelKey: null,
    lastConfigKey: null,
    frontWheelPivots: fallbackFrontWheelPivots,
    fallbackFrontWheelPivots,
    wheelMeshes: fallbackWheelMeshes,
    fallbackWheelMeshes,
    wheelCorners: fallbackWheelCorners,
    fallbackWheelCorners,
    wheelOverlayGroups: [],
    stockSpoilerNodes: [],
    bodyMaterials: [bodyMat],
    accentMaterials: [accentMat],
    headlightMaterial: headlightMat,
    taillightMaterial: taillightMat,
    shadowDisc,
    currentLod: 0,
    currentCastShadow: true,
    dispose: () => {
      disposeVehicleCustomization(rig);
      disposeGroupMeshes(root);
    },
  };

  return rig;
}

export function setCarHitFlash(rig: CarRig, active: boolean): void {
  for (const mat of rig.bodyMaterials) {
    mat.emissive.setHex(active ? 0xffffff : 0x000000);
    mat.emissiveIntensity = active ? 0.65 : 0;
  }

  if (rig.glbHolder.visible) {
    rig.glbHolder.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        if (active) {
          if (!mesh.userData._flashActive && mesh.material) {
            mesh.userData._origMat = mesh.material;
            mesh.userData._flashActive = true;
            if (Array.isArray(mesh.material)) {
              if (!mesh.userData._flashMatArr || mesh.userData._flashMatArr.length !== mesh.material.length) {
                mesh.userData._flashMatArr = mesh.material.map(() => HIT_FLASH_MATERIAL);
              }
              mesh.material = mesh.userData._flashMatArr;
            } else {
              mesh.material = HIT_FLASH_MATERIAL;
            }
          }
        } else if (mesh.userData._flashActive && mesh.userData._origMat) {
          mesh.material = mesh.userData._origMat;
          mesh.userData._flashActive = false;
        }
      }
    });
  }
}
