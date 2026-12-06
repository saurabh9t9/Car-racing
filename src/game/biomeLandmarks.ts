import * as THREE from 'three';
import {
  computeRacingInfraPlacements,
  findSafeCoastalSeaSpots,
  findSafeOffTrackLandmarkSpots,
  type SafeWaterPocket,
} from '../shared/waterPlacement';
import { sampleTrackSurfaceElevation } from '../shared/trackMath';
import type { CompiledTrack, TrackTheme } from '../shared/types';
import { cloneEnvAssetGroup, getEnvAsset, type EnvModelId } from './envAssets';

export interface BiomeLandmarkSystem {
  group: THREE.Group;
  emissiveMats: THREE.MeshStandardMaterial[];
  update: (dt: number, elapsedSec: number, nightGlowFactor: number) => void;
  dispose: () => void;
}

function createWindowSkylineTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#090e1a';
  ctx.fillRect(0, 0, 128, 256);

  for (let row = 8; row < 248; row += 12) {
    for (let col = 8; col < 120; col += 14) {
      const hash = ((row * 37 + col * 19) % 100) / 100;
      if (hash > 0.36) {
        ctx.fillStyle =
          hash > 0.85 ? '#38bdf8' : hash > 0.62 ? '#fcd34d' : '#fef3c7';
        ctx.fillRect(col, row, 9, 7);
      } else {
        ctx.fillStyle = '#131d31';
        ctx.fillRect(col, row, 9, 7);
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function createLighthouseStripeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const bands = 6;
  const h = 256 / bands;
  for (let i = 0; i < bands; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#f8fafc' : '#dc2626';
    ctx.fillRect(0, i * h, 64, h + 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

interface EnvRingTransform {
  x: number;
  y: number;
  z: number;
  yaw: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  tintHex: number;
}

function addInstancedEnvRing(opts: {
  root: THREE.Group;
  modelId: EnvModelId;
  transforms: EnvRingTransform[];
}): void {
  const asset = getEnvAsset(opts.modelId);
  if (!asset || opts.transforms.length === 0) return;

  const dummy = new THREE.Object3D();
  const combined = new THREE.Matrix4();
  const tint = new THREE.Color();

  for (const part of asset.parts) {
    part.geometry.userData.sharedEnvGeo = true;
    part.material.userData.sharedEnvMat = true;
    const inst = new THREE.InstancedMesh(part.geometry, part.material, opts.transforms.length);
    inst.castShadow = false;
    inst.receiveShadow = true;
    inst.userData.sharedEnvGeo = true;

    for (let i = 0; i < opts.transforms.length; i++) {
      const tr = opts.transforms[i];
      dummy.position.set(tr.x, tr.y, tr.z);
      dummy.rotation.set(0, tr.yaw, 0);
      dummy.scale.set(tr.scaleX, tr.scaleY, tr.scaleZ);
      dummy.updateMatrix();
      combined.multiplyMatrices(dummy.matrix, part.localMatrix);
      inst.setMatrixAt(i, combined);
      inst.setColorAt(i, tint.setHex(tr.tintHex));
    }

    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.computeBoundingSphere();
    opts.root.add(inst);
  }
}

function addInstancedPeakCliffRing(opts: {
  root: THREE.Group;
  transforms: EnvRingTransform[];
}): void {
  addInstancedEnvRing({
    root: opts.root,
    modelId: 'env_peak_cliff_mountain_rock',
    transforms: opts.transforms,
  });
}

export function buildBiomeLandmarksAndInfra(opts: {
  track: CompiledTrack;
  trackOuterRadius: number;
  seaInnerRadius: number;
  waterPockets: readonly SafeWaterPocket[];
}): BiomeLandmarkSystem {
  const { track, trackOuterRadius, seaInnerRadius, waterPockets } = opts;
  const theme: TrackTheme = track.def.theme;
  const elevScale = track.def.elevationScale ?? track.def.builderTrack?.elevationScale ?? 0;

  const root = new THREE.Group();
  root.name = `biome-landmarks-${theme}`;

  const disposables: Array<{ dispose: () => void }> = [];
  const emissiveMats: THREE.MeshStandardMaterial[] = [];
  const bobbingObjects: Array<{ obj: THREE.Object3D; baseY: number; phase: number; speed: number }> = [];
  const rotatingObjects: Array<{ obj: THREE.Object3D; axis: 'y' | 'z'; speed: number }> = [];

  const trackRes = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  // =========================================================================
  // 1. ALL TRACKS: Trackside Corner Tire Cushions & Marshal Flag Towers
  // =========================================================================
  const infra = computeRacingInfraPlacements({
    samples: track.samples,
    roadWidth: track.def.roadWidth,
    elevScale,
    maxTireStacks: 10,
    maxMarshalPosts: 8,
  });

  if (infra.tireStacks.length > 0) {
    const tyreAsset = getEnvAsset('tyre_barrier');
    if (tyreAsset && tyreAsset.parts.length > 0) {
      const transforms: EnvRingTransform[] = infra.tireStacks.map((ts) => ({
        x: ts.x,
        y: sampleTrackSurfaceElevation(ts.x, ts.z, track),
        z: ts.z,
        yaw: ts.yaw + (ts.side > 0 ? Math.PI * 0.5 : -Math.PI * 0.5),
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        tintHex: 0xffffff,
      }));
      addInstancedEnvRing({
        root,
        modelId: 'tyre_barrier',
        transforms,
      });
    } else {
      const tireRubberGeo = trackRes(new THREE.TorusGeometry(0.42, 0.19, 8, 14));
      const tireRubberMat = trackRes(
        new THREE.MeshStandardMaterial({ color: 0x181b22, roughness: 0.86, metalness: 0.08 }),
      );
      const tireCapGeo = trackRes(new THREE.CylinderGeometry(0.44, 0.44, 0.14, 12));
      const tireCapMat = trackRes(
        new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.52, metalness: 0.06 }),
      );

      const perStack = 6;
      const totalTires = infra.tireStacks.length * perStack;
      const rubberInst = new THREE.InstancedMesh(tireRubberGeo, tireRubberMat, totalTires);
      const capInst = new THREE.InstancedMesh(tireCapGeo, tireCapMat, totalTires);
      rubberInst.castShadow = false;
      rubberInst.receiveShadow = true;

      const dummy = new THREE.Object3D();
      const localOffsets: Array<[number, number, number, number]> = [
        [0, 0.22, -1.1, 0xe11d48],
        [0, 0.22, 0, 0xf8fafc],
        [0, 0.22, 1.1, 0xe11d48],
        [0, 0.62, -0.55, 0xf8fafc],
        [0, 0.62, 0.55, 0xe11d48],
        [0, 1.0, 0, 0xf8fafc],
      ];
      const col = new THREE.Color();
      const mGroup = new THREE.Matrix4();
      const mLocal = new THREE.Matrix4();
      const parentObj = new THREE.Object3D();
      let idx = 0;

      for (const ts of infra.tireStacks) {
        const sy = sampleTrackSurfaceElevation(ts.x, ts.z, track);
        parentObj.position.set(ts.x, sy, ts.z);
        parentObj.rotation.set(0, ts.yaw, 0);
        parentObj.scale.set(1, 1, 1);
        parentObj.updateMatrix();
        mGroup.copy(parentObj.matrix);

        for (const [lx, ly, lz, hex] of localOffsets) {
          dummy.position.set(lx, ly, lz);
          dummy.rotation.set(Math.PI * 0.5, 0, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          mLocal.multiplyMatrices(mGroup, dummy.matrix);
          rubberInst.setMatrixAt(idx, mLocal);

          dummy.rotation.set(0, 0, 0);
          dummy.updateMatrix();
          mLocal.multiplyMatrices(mGroup, dummy.matrix);
          capInst.setMatrixAt(idx, mLocal);
          capInst.setColorAt(idx, col.setHex(hex));
          idx++;
        }
      }
      rubberInst.instanceMatrix.needsUpdate = true;
      capInst.instanceMatrix.needsUpdate = true;
      if (capInst.instanceColor) capInst.instanceColor.needsUpdate = true;
      rubberInst.computeBoundingSphere();
      capInst.computeBoundingSphere();
      root.add(rubberInst, capInst);
    }
  }

  if (infra.marshalPosts.length > 0) {
    const steelGeo = trackRes(new THREE.BoxGeometry(1.7, 2.5, 1.7));
    const steelMat = trackRes(
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.48, metalness: 0.55 }),
    );
    const roofGeo = trackRes(new THREE.BoxGeometry(2.1, 0.25, 2.1));
    const roofMat = trackRes(
      new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.4, metalness: 0.12 }),
    );
    const poleGeo = trackRes(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 6));
    const flagGeo = trackRes(new THREE.BoxGeometry(0.05, 0.52, 0.88));
    const flagMat = trackRes(
      new THREE.MeshStandardMaterial({
        color: 0xfacc15,
        emissive: 0xca8a04,
        emissiveIntensity: 0.25,
        roughness: 0.45,
      }),
    );

    const n = infra.marshalPosts.length;
    const baseInst = new THREE.InstancedMesh(steelGeo, steelMat, n);
    const roofInst = new THREE.InstancedMesh(roofGeo, roofMat, n);
    const poleInst = new THREE.InstancedMesh(poleGeo, steelMat, n);
    const flagInst = new THREE.InstancedMesh(flagGeo, flagMat, n);

    const dummy = new THREE.Object3D();
    infra.marshalPosts.forEach((mp, i) => {
      const sy = sampleTrackSurfaceElevation(mp.x, mp.z, track);
      dummy.position.set(mp.x, sy + 1.25, mp.z);
      dummy.rotation.set(0, mp.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      baseInst.setMatrixAt(i, dummy.matrix);

      dummy.position.set(mp.x, sy + 2.7, mp.z);
      dummy.updateMatrix();
      roofInst.setMatrixAt(i, dummy.matrix);

      const fx = mp.x + Math.cos(mp.yaw) * 0.72;
      const fz = mp.z - Math.sin(mp.yaw) * 0.72;
      dummy.position.set(fx, sy + 3.9, fz);
      dummy.updateMatrix();
      poleInst.setMatrixAt(i, dummy.matrix);

      dummy.position.set(fx, sy + 4.85, fz + 0.35);
      dummy.rotation.set(0, mp.yaw + 0.18, 0);
      dummy.updateMatrix();
      flagInst.setMatrixAt(i, dummy.matrix);
    });

    [baseInst, roofInst, poleInst, flagInst].forEach((inst) => {
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      root.add(inst);
    });
  }

  // =========================================================================
  // 2. ALL TRACKS: 360° Horizon Vista Skyline / Mountain Peaks / Mesas
  // =========================================================================
  const horizonBaseDist = Number.isFinite(seaInnerRadius)
    ? Math.max(420, seaInnerRadius + 175)
    : Math.max(395, trackOuterRadius + 170);

  if (theme === 'midnight') {
    const winTex = trackRes(createWindowSkylineTexture());
    winTex.repeat.set(2, 4);
    const towerGeo = trackRes(new THREE.BoxGeometry(1, 1, 1));
    const towerMat = trackRes(
      new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        map: winTex,
        emissive: 0xffffff,
        emissiveMap: winTex,
        emissiveIntensity: 1.05,
        roughness: 0.42,
        metalness: 0.55,
      }),
    );
    emissiveMats.push(towerMat);

    const skylineCount = 54;
    const skylineInst = new THREE.InstancedMesh(towerGeo, towerMat, skylineCount);
    const beaconGeo = trackRes(new THREE.SphereGeometry(0.95, 6, 6));
    const beaconMat = trackRes(
      new THREE.MeshStandardMaterial({
        color: 0xff3b30,
        emissive: 0xff3b30,
        emissiveIntensity: 1.85,
        roughness: 0.25,
      }),
    );
    emissiveMats.push(beaconMat);
    const beaconInst = new THREE.InstancedMesh(beaconGeo, beaconMat, skylineCount);

    const dummy = new THREE.Object3D();
    for (let i = 0; i < skylineCount; i++) {
      const a = (i / skylineCount) * Math.PI * 2 + (i % 3) * 0.025;
      const dist = horizonBaseDist + ((i * 31) % 110);
      const w = 18 + (i % 5) * 6;
      const d = 16 + ((i * 7) % 12);
      const h = 42 + ((i * 23) % 78);
      const px = Math.cos(a) * dist;
      const pz = Math.sin(a) * dist;

      dummy.position.set(px, h * 0.5 - 1, pz);
      dummy.rotation.set(0, a + (i % 2) * 0.35, 0);
      dummy.scale.set(w, h, d);
      dummy.updateMatrix();
      skylineInst.setMatrixAt(i, dummy.matrix);

      dummy.position.set(px, h + 0.2, pz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      beaconInst.setMatrixAt(i, dummy.matrix);
    }
    skylineInst.instanceMatrix.needsUpdate = true;
    beaconInst.instanceMatrix.needsUpdate = true;
    skylineInst.computeBoundingSphere();
    beaconInst.computeBoundingSphere();
    root.add(skylineInst, beaconInst);
  } else if (theme === 'sunset') {
    const tints = [0xc97b58, 0xd88c66, 0xb86848] as const;
    const count = 28;
    const transforms = Array.from({ length: count }, (_, i) => {
      const a = (i / count) * Math.PI * 2 + (i % 3) * 0.035;
      const dist = horizonBaseDist + 16 + ((i * 29) % 95);
      const px = Math.cos(a) * dist;
      const pz = Math.sin(a) * dist;
      const sXZ = 3.3 + ((i * 19) % 14) * 0.14;
      const sY = 0.88 + ((i * 17) % 12) * 0.065;
      const yawJitter = (((i * 7) % 5) - 2) * 0.14;
      return {
        x: px,
        y: -(42 * sY) * 0.17,
        z: pz,
        yaw: Math.atan2(-px, -pz) + yawJitter,
        scaleX: sXZ,
        scaleY: sY,
        scaleZ: sXZ * (0.9 + (i % 3) * 0.1),
        tintHex: tints[i % tints.length],
      };
    });
    addInstancedPeakCliffRing({ root, transforms });
  } else if (theme === 'alpine') {
    const tints = [0xd8e3ef, 0xe6eff8, 0xc7d4e2] as const;
    const count = 34;
    const transforms = Array.from({ length: count }, (_, i) => {
      const a = (i / count) * Math.PI * 2 + (i % 3) * 0.03;
      const dist = horizonBaseDist + 20 + ((i * 31) % 100);
      const px = Math.cos(a) * dist;
      const pz = Math.sin(a) * dist;
      const sXZ = 3.7 + ((i * 21) % 14) * 0.15;
      const sY = 1.15 + ((i * 23) % 13) * 0.085;
      const yawJitter = (((i * 11) % 5) - 2) * 0.14;
      return {
        x: px,
        y: -(42 * sY) * 0.17,
        z: pz,
        yaw: Math.atan2(-px, -pz) + yawJitter,
        scaleX: sXZ,
        scaleY: sY,
        scaleZ: sXZ * (0.92 + (i % 3) * 0.09),
        tintHex: tints[i % tints.length],
      };
    });
    addInstancedPeakCliffRing({ root, transforms });
  } else if (theme === 'coastal') {
    const tints = [0x9fb8aa, 0x8ea99c, 0xb2c8ba] as const;
    const count = 26;
    const transforms = Array.from({ length: count }, (_, i) => {
      const a = (i / count) * Math.PI * 2 + 0.12;
      const dist = horizonBaseDist + 28 + ((i * 37) % 110);
      const px = Math.cos(a) * dist;
      const pz = Math.sin(a) * dist;
      const sXZ = 3.15 + ((i * 19) % 12) * 0.14;
      const sY = 0.72 + ((i * 13) % 9) * 0.065;
      const yawJitter = (((i * 9) % 5) - 2) * 0.15;
      return {
        x: px,
        y: -(42 * sY) * 0.17,
        z: pz,
        yaw: Math.atan2(-px, -pz) + yawJitter,
        scaleX: sXZ * 1.24,
        scaleY: sY,
        scaleZ: sXZ * 0.9,
        tintHex: tints[i % tints.length],
      };
    });
    addInstancedPeakCliffRing({ root, transforms });
  } else {
    // sakura: misty layered peak cliff mountain ridge & hero towering massif
    const tints = [0xb9c2d6, 0xc7cfe0, 0xa8b2c8] as const;
    const count = 30;
    const transforms = Array.from({ length: count }, (_, i) => {
      const a = (i / count) * Math.PI * 2;
      if (i === 5) {
        const fujiDist = horizonBaseDist + 42;
        const px = Math.cos(a) * fujiDist;
        const pz = Math.sin(a) * fujiDist;
        const sY = 2.45;
        return {
          x: px,
          y: -(42 * sY) * 0.17,
          z: pz,
          yaw: Math.atan2(-px, -pz) + 0.12,
          scaleX: 5.4,
          scaleY: sY,
          scaleZ: 4.8,
          tintHex: 0xe6e4f2,
        };
      }
      const dist = horizonBaseDist + 18 + ((i * 23) % 95);
      const px = Math.cos(a) * dist;
      const pz = Math.sin(a) * dist;
      const sXZ = 3.35 + ((i * 17) % 12) * 0.14;
      const sY = 0.94 + ((i * 19) % 10) * 0.075;
      const yawJitter = (((i * 7) % 5) - 2) * 0.14;
      return {
        x: px,
        y: -(42 * sY) * 0.17,
        z: pz,
        yaw: Math.atan2(-px, -pz) + yawJitter,
        scaleX: sXZ,
        scaleY: sY,
        scaleZ: sXZ * 0.92,
        tintHex: tints[i % tints.length],
      };
    });
    addInstancedPeakCliffRing({ root, transforms });
  }

  // Layered Santa Cruz Ridgeline silhouettes inside outer mountain horizons for non-urban biomes
  if (theme !== 'midnight') {
    const ridgeTint =
      theme === 'sunset'
        ? 0xc98262
        : theme === 'alpine'
          ? 0xd6e1ed
          : theme === 'coastal'
            ? 0x9cb8a8
            : 0xc2c9dc;
    const ridgeCount = 12;
    const ridgeTransforms: EnvRingTransform[] = Array.from({ length: ridgeCount }, (_, i) => {
      const a = (i / ridgeCount) * Math.PI * 2 + 0.24;
      const dist = horizonBaseDist - 32 + ((i * 23) % 45);
      const px = Math.cos(a) * dist;
      const pz = Math.sin(a) * dist;
      const sY = theme === 'coastal' ? 0.95 + (i % 3) * 0.14 : 1.15 + (i % 3) * 0.18;
      return {
        x: px,
        y: -1.5,
        z: pz,
        yaw: Math.atan2(-px, -pz) + ((i % 2) * 0.12 - 0.06),
        scaleX: 1.55 + (i % 3) * 0.16,
        scaleY: sY,
        scaleZ: 1.35,
        tintHex: ridgeTint,
      };
    });
    addInstancedEnvRing({
      root,
      modelId: 'santa_cruz_ridgeline',
      transforms: ridgeTransforms,
    });
  }

  // =========================================================================
  // 3. BIOME-SPECIFIC HERO LANDMARKS & WATER VESSELS
  // =========================================================================
  const landSpots = findSafeOffTrackLandmarkSpots({
    samples: track.samples,
    roadWidth: track.def.roadWidth,
    elevScale,
    waterPockets,
    placedProps: track.def.placedProps,
    seaInnerRadius,
    count: 4,
    landmarkRadius: 11,
  });

  const archSpots = findSafeOffTrackLandmarkSpots({
    samples: track.samples,
    roadWidth: track.def.roadWidth,
    elevScale,
    waterPockets,
    placedProps: track.def.placedProps,
    seaInnerRadius,
    count: 4,
    landmarkRadius: 24,
  });

  const placeHeroModel = (
    modelId: EnvModelId,
    x: number,
    y: number,
    z: number,
    yaw: number,
    scale = 1,
  ): THREE.Group | null => {
    const obj = cloneEnvAssetGroup(modelId);
    if (!obj) return null;
    obj.position.set(x, y, z);
    obj.rotation.y = yaw;
    obj.scale.setScalar(scale);
    root.add(obj);
    return obj;
  };

  const placePinwheelAt = (x: number, z: number, yaw: number, scale = 1): void => {
    const pw = placeHeroModel('pinwheel', x, 0, z, yaw, scale);
    if (!pw) return;
    const rotor = pw.getObjectByName('Pinwheel_Rotor_V2');
    if (rotor) {
      rotor.userData.dynamicAnimated = true;
      rotatingObjects.push({ obj: rotor, axis: 'z', speed: 2.15 });
    }
  };

  if (theme === 'coastal') {
    // A. Coastal Lighthouse on primary land headland
    if (landSpots[0]) {
      const lm = landSpots[0];
      const lhGroup = new THREE.Group();
      lhGroup.position.set(lm.x, 0, lm.z);

      const baseStoneMat = trackRes(
        new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.88, metalness: 0.05 }),
      );
      const stripeTex = trackRes(createLighthouseStripeTexture());
      const towerMat = trackRes(
        new THREE.MeshStandardMaterial({ map: stripeTex, color: 0xffffff, roughness: 0.55 }),
      );
      const darkMetalMat = trackRes(
        new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.7 }),
      );
      const beaconMat = trackRes(
        new THREE.MeshStandardMaterial({
          color: 0xfef08a,
          emissive: 0xfde047,
          emissiveIntensity: 1.5,
          roughness: 0.2,
        }),
      );
      emissiveMats.push(beaconMat);

      const plinth = new THREE.Mesh(trackRes(new THREE.CylinderGeometry(4.2, 5.2, 2.2, 8)), baseStoneMat);
      plinth.position.y = 1.1;
      const body = new THREE.Mesh(trackRes(new THREE.CylinderGeometry(2.1, 3.2, 18.0, 12)), towerMat);
      body.position.y = 11.2;
      body.castShadow = true;
      const deck = new THREE.Mesh(trackRes(new THREE.CylinderGeometry(2.75, 2.55, 0.7, 12)), darkMetalMat);
      deck.position.y = 20.5;
      const lantern = new THREE.Mesh(trackRes(new THREE.CylinderGeometry(1.45, 1.45, 2.2, 10)), beaconMat);
      lantern.position.y = 21.8;
      const roof = new THREE.Mesh(trackRes(new THREE.ConeGeometry(1.9, 1.6, 10)), darkMetalMat);
      roof.position.y = 23.6;

      // Rotating twin light beam cones
      const beamRotor = new THREE.Group();
      beamRotor.position.y = 21.8;
      const beamMat = trackRes(
        new THREE.MeshBasicMaterial({
          color: 0xfef08a,
          transparent: true,
          opacity: 0.18,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      const beamGeo = trackRes(new THREE.ConeGeometry(3.8, 22, 10, 1, true));
      for (const dir of [1, -1]) {
        const beam = new THREE.Mesh(beamGeo, beamMat);
        beam.rotation.z = dir * Math.PI * 0.5;
        beam.position.x = dir * 12.2;
        beamRotor.add(beam);
      }
      beamRotor.userData.dynamicAnimated = true;
      rotatingObjects.push({ obj: beamRotor, axis: 'y', speed: 0.85 });

      lhGroup.add(plinth, body, deck, lantern, roof, beamRotor);
      root.add(lhGroup);
    }

    // Coastal Hero Architecture: Shoreline Amphitheatre, Bay View Canopy Pavilion, Campus Office V6 & Pinwheel
    const coastalArchSpots = archSpots.filter(
      (sp) => !landSpots[0] || Math.hypot(sp.x - landSpots[0].x, sp.z - landSpots[0].z) > 34,
    );
    if (coastalArchSpots[0]) {
      placeHeroModel('shoreline_amphitheatre', coastalArchSpots[0].x, 0, coastalArchSpots[0].z, coastalArchSpots[0].yaw, 0.72);
    }
    if (coastalArchSpots[1]) {
      placeHeroModel('bay_view_canopy_pavilion', coastalArchSpots[1].x, 0, coastalArchSpots[1].z, coastalArchSpots[1].yaw, 0.66);
    }
    if (coastalArchSpots[2]) {
      placeHeroModel('campus_office_pavilion_v6', coastalArchSpots[2].x, 0, coastalArchSpots[2].z, coastalArchSpots[2].yaw, 0.78);
    }
    if (landSpots[1]) {
      placePinwheelAt(landSpots[1].x, landSpots[1].z, landSpots[1].yaw, 1.0);
    }
    if (landSpots[2]) {
      placeHeroModel('guard_tower', landSpots[2].x, 0, landSpots[2].z, landSpots[2].yaw, 1.05);
    }
    if (landSpots[3]) {
      placeHeroModel('bayou_shack', landSpots[3].x, -0.35, landSpots[3].z, landSpots[3].yaw, 1.05);
    }

    // Scenic Corten Pedestrian Bridge framing an outer bay inlet
    if (Number.isFinite(seaInnerRadius)) {
      const cbAngle = -0.68;
      const cbRadius = seaInnerRadius + 16;
      placeHeroModel(
        'campus_bridge',
        Math.cos(cbAngle) * cbRadius,
        0.5,
        Math.sin(cbAngle) * cbRadius,
        -cbAngle,
        0.95,
      );
    }

    // B. Wooden Harbor Pier extending across the sea edge + Moored Sailboats
    const pierWoodMat = trackRes(
      new THREE.MeshStandardMaterial({ color: 0x7c5338, roughness: 0.85, metalness: 0.04 }),
    );
    const pierAngle = 0.72;
    const pierGroup = new THREE.Group();
    pierGroup.position.set(
      Math.cos(pierAngle) * (seaInnerRadius + 10),
      0,
      Math.sin(pierAngle) * (seaInnerRadius + 10),
    );
    pierGroup.rotation.y = -pierAngle + Math.PI * 0.5;
    const deckMesh = new THREE.Mesh(trackRes(new THREE.BoxGeometry(4.2, 0.35, 32)), pierWoodMat);
    deckMesh.position.y = 1.05;
    pierGroup.add(deckMesh);
    for (let pz = -13; pz <= 13; pz += 6.5) {
      for (const px of [-1.75, 1.75]) {
        const post = new THREE.Mesh(trackRes(new THREE.CylinderGeometry(0.18, 0.2, 2.6, 6)), pierWoodMat);
        post.position.set(px, 0.45, pz);
        pierGroup.add(post);
      }
    }
    root.add(pierGroup);

    // Coastal Pink Flamingo flock wading along the shore headland near pier
    if (Number.isFinite(seaInnerRadius)) {
      const flamingoTransforms: EnvRingTransform[] = Array.from({ length: 8 }, (_, i) => {
        const a = pierAngle + 0.14 + i * 0.032;
        const r = seaInnerRadius - 4.5 + (i % 3) * 2.2;
        return {
          x: Math.cos(a) * r,
          y: 0,
          z: Math.sin(a) * r,
          yaw: a + (i % 4) * 0.8,
          scaleX: 1.0 + (i % 3) * 0.1,
          scaleY: 1.0 + (i % 3) * 0.1,
          scaleZ: 1.0 + (i % 3) * 0.1,
          tintHex: 0xffffff,
        };
      });
      addInstancedEnvRing({
        root,
        modelId: 'pink_flamingo',
        transforms: flamingoTransforms,
      });
    }

    const seaSpots = findSafeCoastalSeaSpots({ seaInnerRadius, count: 6 });
    const hullMat = trackRes(
      new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.35, metalness: 0.08 }),
    );
    const hullStripeMat = trackRes(
      new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.4, metalness: 0.1 }),
    );
    const sailMat = trackRes(
      new THREE.MeshStandardMaterial({ color: 0xfefce8, roughness: 0.65, side: THREE.DoubleSide }),
    );
    const mastMat = trackRes(
      new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.45, metalness: 0.6 }),
    );
    const sailShape = new THREE.Shape();
    sailShape.moveTo(0, 0);
    sailShape.lineTo(0, 8.2);
    sailShape.lineTo(4.2, 0.4);
    sailShape.closePath();
    const sailGeo = trackRes(new THREE.ShapeGeometry(sailShape));
    const hullGeo = trackRes(new THREE.BoxGeometry(2.8, 1.05, 8.4));
    const cabinGeo = trackRes(new THREE.BoxGeometry(1.9, 0.75, 3.1));
    const mastGeo = trackRes(new THREE.CylinderGeometry(0.08, 0.1, 9.2, 6));

    for (const spot of seaSpots) {
      const boat = new THREE.Group();
      boat.position.set(spot.x, 0.18, spot.z);
      boat.rotation.y = spot.yaw;
      boat.scale.setScalar(spot.scale);

      const hull = new THREE.Mesh(hullGeo, hullMat);
      hull.position.y = 0.42;
      const cabin = new THREE.Mesh(cabinGeo, hullStripeMat);
      cabin.position.set(0, 1.2, -0.5);
      const mast = new THREE.Mesh(mastGeo, mastMat);
      mast.position.set(0, 5.1, 0.4);
      const sail = new THREE.Mesh(sailGeo, sailMat);
      sail.position.set(0, 1.55, 0.4);
      sail.rotation.y = Math.PI * 0.5;

      boat.add(hull, cabin, mast, sail);
      boat.userData.dynamicAnimated = true;
      root.add(boat);
      bobbingObjects.push({ obj: boat, baseY: 0.18, phase: spot.phase, speed: 1.5 });
    }
  } else if (theme === 'midnight') {
    // Illuminated Harbor Bridge across outer bay (real Corten steel GLB bridge with beacon strips)
    const bridgeGlowMat = trackRes(
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x38bdf8,
        emissiveIntensity: 1.5,
        roughness: 0.25,
      }),
    );
    emissiveMats.push(bridgeGlowMat);

    const bridgeRadius = seaInnerRadius + 58;
    const bridgeAngle = -Math.PI * 0.35;
    const bridgeX = Math.cos(bridgeAngle) * bridgeRadius;
    const bridgeZ = Math.sin(bridgeAngle) * bridgeRadius;
    const realBridge = cloneEnvAssetGroup('campus_bridge');

    if (realBridge) {
      realBridge.position.set(bridgeX, 0.6, bridgeZ);
      realBridge.rotation.y = -bridgeAngle;
      realBridge.scale.set(1.25, 1.35, 1.38);
      root.add(realBridge);
      // Subtle cyan harbor nav beacons along the span
      for (const zOff of [-62, 0, 62]) {
        const beacon = new THREE.Mesh(trackRes(new THREE.SphereGeometry(0.65, 6, 6)), bridgeGlowMat);
        beacon.position.set(0, 10.8, zOff);
        realBridge.add(beacon);
      }
    } else {
      const pylonMat = trackRes(
        new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.42, metalness: 0.65 }),
      );
      const bridgeDeckMat = trackRes(
        new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.65, metalness: 0.25 }),
      );
      const bridgeGroup = new THREE.Group();
      bridgeGroup.position.set(bridgeX, 0, bridgeZ);
      bridgeGroup.rotation.y = -bridgeAngle;

      const spanLen = 190;
      const deck = new THREE.Mesh(trackRes(new THREE.BoxGeometry(8.5, 1.4, spanLen)), bridgeDeckMat);
      deck.position.y = 14.0;
      bridgeGroup.add(deck);

      for (const zOff of [-46, 46]) {
        for (const xOff of [-4.4, 4.4]) {
          const tower = new THREE.Mesh(trackRes(new THREE.BoxGeometry(1.8, 38, 2.2)), pylonMat);
          tower.position.set(xOff, 19, zOff);
          bridgeGroup.add(tower);
        }
      }
      root.add(bridgeGroup);
    }

    // Modern Illuminated Marina Architecture (Gradient Canopy, Office Pavilion V6, Bay Canopy, Shoreline Amphitheatre)
    if (archSpots[0]) {
      placeHeroModel('gradient_canopy_building', archSpots[0].x, -0.35, archSpots[0].z, archSpots[0].yaw, 0.68);
    }
    if (archSpots[1]) {
      placeHeroModel('campus_office_pavilion_v6', archSpots[1].x, 0, archSpots[1].z, archSpots[1].yaw, 0.8);
    }
    if (archSpots[2]) {
      placeHeroModel('bay_view_canopy_pavilion', archSpots[2].x, 0, archSpots[2].z, archSpots[2].yaw, 0.68);
    }
    if (archSpots[3]) {
      placeHeroModel('shoreline_amphitheatre', archSpots[3].x, 0, archSpots[3].z, archSpots[3].yaw, 0.72);
    }
    if (landSpots[0]) {
      placePinwheelAt(landSpots[0].x, landSpots[0].z, landSpots[0].yaw, 1.05);
    }
    if (landSpots[1]) {
      placeHeroModel('courtyard_berm', landSpots[1].x, 0, landSpots[1].z, landSpots[1].yaw, 1.0);
    }

    // Moored Marina Yachts
    const yachtSpots = findSafeCoastalSeaSpots({ seaInnerRadius, count: 5, minRadiusPadding: 18, maxOuterBand: 75 });
    const yachtHullMat = trackRes(
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.32, metalness: 0.18 }),
    );
    const yachtCabinMat = trackRes(
      new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        emissive: 0xfbbf24,
        emissiveIntensity: 0.85,
        roughness: 0.25,
      }),
    );
    emissiveMats.push(yachtCabinMat);

    const yHullGeo = trackRes(new THREE.BoxGeometry(3.4, 1.3, 10.5));
    const yCabinGeo = trackRes(new THREE.BoxGeometry(2.4, 1.0, 4.6));
    for (const spot of yachtSpots) {
      const yacht = new THREE.Group();
      yacht.position.set(spot.x, 0.22, spot.z);
      yacht.rotation.y = spot.yaw;
      yacht.scale.setScalar(spot.scale);

      const hMesh = new THREE.Mesh(yHullGeo, yachtHullMat);
      hMesh.position.y = 0.5;
      const cMesh = new THREE.Mesh(yCabinGeo, yachtCabinMat);
      cMesh.position.set(0, 1.55, -0.4);
      const navLight = new THREE.Mesh(trackRes(new THREE.BoxGeometry(0.3, 0.3, 0.3)), bridgeGlowMat);
      navLight.position.set(0, 2.35, -0.4);
      yacht.add(hMesh, cMesh, navLight);
      yacht.userData.dynamicAnimated = true;
      root.add(yacht);
      bobbingObjects.push({ obj: yacht, baseY: 0.22, phase: spot.phase, speed: 1.25 });
    }
  } else if (theme === 'alpine') {
    // Timber Mountain Chalets + Campus Alpine Lodge Pavilion + Lake Bridge
    const logWallMat = trackRes(
      new THREE.MeshStandardMaterial({ color: 0x6d4529, roughness: 0.88, metalness: 0.04 }),
    );
    const stoneBaseMat = trackRes(
      new THREE.MeshStandardMaterial({ color: 0x5c6470, roughness: 0.92, metalness: 0.03 }),
    );
    const snowRoofMat = trackRes(
      new THREE.MeshStandardMaterial({ color: 0xe9f1fa, roughness: 0.78, metalness: 0.02 }),
    );
    const winGlowMat = trackRes(
      new THREE.MeshStandardMaterial({
        color: 0xfde68a,
        emissive: 0xf59e0b,
        emissiveIntensity: 0.85,
        roughness: 0.25,
      }),
    );
    emissiveMats.push(winGlowMat);

    for (const lm of landSpots.slice(0, 2)) {
      const chalet = new THREE.Group();
      chalet.position.set(lm.x, 0, lm.z);
      chalet.rotation.y = lm.yaw;

      const base = new THREE.Mesh(trackRes(new THREE.BoxGeometry(9.2, 1.6, 7.6)), stoneBaseMat);
      base.position.y = 0.8;
      const walls = new THREE.Mesh(trackRes(new THREE.BoxGeometry(8.4, 3.4, 6.8)), logWallMat);
      walls.position.y = 3.3;
      walls.castShadow = false;
      const roof = new THREE.Mesh(trackRes(new THREE.ConeGeometry(6.6, 3.6, 4)), snowRoofMat);
      roof.position.y = 6.75;
      roof.rotation.y = Math.PI * 0.25;
      const chimney = new THREE.Mesh(trackRes(new THREE.BoxGeometry(0.95, 2.6, 0.95)), stoneBaseMat);
      chimney.position.set(2.1, 7.0, -1.2);
      const windowBand = new THREE.Mesh(trackRes(new THREE.BoxGeometry(5.6, 1.15, 7.05)), winGlowMat);
      windowBand.position.y = 3.2;

      chalet.add(base, walls, roof, chimney, windowBand);
      root.add(chalet);
    }

    const alpineLodgeSpot = archSpots.find(
      (sp) => !landSpots.slice(0, 2).some((lm) => Math.hypot(sp.x - lm.x, sp.z - lm.z) < 28),
    );
    if (alpineLodgeSpot) {
      placeHeroModel('campus_office_pavilion', alpineLodgeSpot.x, 0, alpineLodgeSpot.z, alpineLodgeSpot.yaw, 0.78);
    }
    if (waterPockets[0]) {
      const wp = waterPockets[0];
      placeHeroModel('campus_bridge', wp.x, 0.35, wp.z, 0.42, Math.min(0.62, (wp.radius * 2) / 110));
      placeHeroModel('bayou_shack', wp.x + wp.radius * 0.85, -0.45, wp.z - wp.radius * 0.5, 0.8, 1.0);
    }
  } else if (theme === 'sunset') {
    // Natural Red-Rock Canyon Stone Archway + Desert Pit Fuel Canopy + Corten Overlook Span
    const redRockMat = trackRes(
      new THREE.MeshStandardMaterial({ color: 0x9c482d, roughness: 0.92, metalness: 0.02 }),
    );

    if (landSpots[0]) {
      const archSpot = landSpots[0];
      const arch = new THREE.Group();
      arch.position.set(archSpot.x, 0, archSpot.z);
      arch.rotation.y = archSpot.yaw;

      const pillarL = new THREE.Mesh(trackRes(new THREE.CylinderGeometry(2.6, 3.8, 12.5, 7)), redRockMat);
      pillarL.position.set(-6.4, 6.1, 0);
      pillarL.castShadow = false;
      const pillarR = new THREE.Mesh(trackRes(new THREE.CylinderGeometry(2.4, 3.6, 12.5, 7)), redRockMat);
      pillarR.position.set(6.4, 6.1, 0);
      pillarR.castShadow = false;
      const bridge = new THREE.Mesh(trackRes(new THREE.BoxGeometry(17.2, 3.4, 4.6)), redRockMat);
      bridge.position.y = 12.4;
      bridge.castShadow = false;
      arch.add(pillarL, pillarR, bridge);
      root.add(arch);
    }

    if (landSpots[1]) {
      const outpostSpot = landSpots[1];
      placeHeroModel('guard_tower', outpostSpot.x, 0, outpostSpot.z, outpostSpot.yaw, 1.05);
      placeHeroModel('army_tent', outpostSpot.x + 11, 0, outpostSpot.z + 5, outpostSpot.yaw + 0.3, 1.08);
      placeHeroModel('army_tent', outpostSpot.x - 10, 0, outpostSpot.z + 7, outpostSpot.yaw - 0.35, 1.02);
    }
    if (landSpots[2]) {
      placeHeroModel('army_tent', landSpots[2].x, 0, landSpots[2].z, landSpots[2].yaw, 1.1);
    }

    const sunsetArchSpot = archSpots.find(
      (sp) => !landSpots.slice(0, 2).some((lm) => Math.hypot(sp.x - lm.x, sp.z - lm.z) < 28),
    );
    if (sunsetArchSpot) {
      placeHeroModel('campus_bridge', sunsetArchSpot.x, 0, sunsetArchSpot.z, sunsetArchSpot.yaw, 0.55);
    }
  } else {
    // Sakura Pass: Vermilion Shinto Torii Gates & Corten / Arched Pond Footbridge
    const vermilionMat = trackRes(
      new THREE.MeshStandardMaterial({ color: 0xd92b2b, roughness: 0.48, metalness: 0.08 }),
    );
    const darkStoneMat = trackRes(
      new THREE.MeshStandardMaterial({ color: 0x1f2937, roughness: 0.84, metalness: 0.05 }),
    );

    for (const lm of landSpots.slice(0, 2)) {
      const torii = new THREE.Group();
      torii.position.set(lm.x, 0, lm.z);
      torii.rotation.y = lm.yaw;

      for (const px of [-3.4, 3.4]) {
        const base = new THREE.Mesh(trackRes(new THREE.CylinderGeometry(0.62, 0.72, 1.1, 10)), darkStoneMat);
        base.position.set(px, 0.55, 0);
        const pillar = new THREE.Mesh(trackRes(new THREE.CylinderGeometry(0.42, 0.5, 7.6, 10)), vermilionMat);
        pillar.position.set(px, 4.3, 0);
        pillar.castShadow = false;
        torii.add(base, pillar);
      }
      const nuki = new THREE.Mesh(trackRes(new THREE.BoxGeometry(9.6, 0.48, 0.42)), vermilionMat);
      nuki.position.y = 6.5;
      const kasagi = new THREE.Mesh(trackRes(new THREE.BoxGeometry(11.8, 0.65, 0.86)), darkStoneMat);
      kasagi.position.y = 8.25;
      const shimaki = new THREE.Mesh(trackRes(new THREE.BoxGeometry(11.2, 0.44, 0.72)), vermilionMat);
      shimaki.position.y = 7.75;
      torii.add(nuki, kasagi, shimaki);
      root.add(torii);
    }

    if (waterPockets[0]) {
      const wp = waterPockets[0];
      const bridge = new THREE.Group();
      bridge.position.set(wp.x + wp.radius + 1.8, 0, wp.z);
      bridge.rotation.y = 0.45;
      const deck = new THREE.Mesh(trackRes(new THREE.BoxGeometry(3.2, 0.45, 11.5)), vermilionMat);
      deck.position.y = 0.85;
      bridge.add(deck);
      for (const rz of [-4.5, 0, 4.5]) {
        for (const rx of [-1.45, 1.45]) {
          const post = new THREE.Mesh(trackRes(new THREE.BoxGeometry(0.24, 1.45, 0.24)), vermilionMat);
          post.position.set(rx, 1.5, rz);
          bridge.add(post);
        }
      }
      const railL = new THREE.Mesh(trackRes(new THREE.BoxGeometry(0.18, 0.18, 11.4)), darkStoneMat);
      railL.position.set(-1.45, 2.05, 0);
      const railR = new THREE.Mesh(trackRes(new THREE.BoxGeometry(0.18, 0.18, 11.4)), darkStoneMat);
      railR.position.set(1.45, 2.05, 0);
      bridge.add(railL, railR);
      root.add(bridge);
    }
  }

  return {
    group: root,
    emissiveMats,
    update: (dt: number, elapsedSec: number, nightGlowFactor: number) => {
      for (let i = 0; i < rotatingObjects.length; i++) {
        const item = rotatingObjects[i];
        if (item.axis === 'z') {
          item.obj.rotation.z += item.speed * dt;
        } else {
          item.obj.rotation.y += item.speed * dt;
        }
      }
      for (let i = 0; i < bobbingObjects.length; i++) {
        const b = bobbingObjects[i];
        const wave = Math.sin(elapsedSec * b.speed + b.phase);
        b.obj.position.y = b.baseY + wave * 0.14;
        b.obj.rotation.z = wave * 0.035;
        b.obj.rotation.x = Math.cos(elapsedSec * b.speed * 0.75 + b.phase) * 0.025;
      }
      const glowMult = 0.35 + nightGlowFactor * 1.45;
      for (let i = 0; i < emissiveMats.length; i++) {
        emissiveMats[i].emissiveIntensity = glowMult;
      }
    },
    dispose: () => {
      for (const d of disposables) {
        d.dispose();
      }
    },
  };
}
