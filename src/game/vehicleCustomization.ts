import * as THREE from 'three';
import type {
  BodyKitId,
  DecalPatternId,
  PaintFinish,
  TaillightTintId,
  TireStyleId,
  VehicleConfig,
  WheelId,
  WingId,
} from '../shared/types';
import { getCarModelSpec } from '../shared/carCatalog';
import { getVehicleMetadata, type VehicleAssetMetadata } from '../shared/vehicleMetadata';
import { disposeObject3D } from './threeUtils';
import type { CarRig } from './carBuilder';

const UNDERGLOW_TEX_CACHE = new Map<string, THREE.CanvasTexture>();

function getUnderglowTexture(hexColor: string): THREE.CanvasTexture {
  const key = hexColor.toLowerCase();
  const existing = UNDERGLOW_TEX_CACHE.get(key);
  if (existing) return existing;

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const col = new THREE.Color(hexColor);
  const r = Math.round(col.r * 255);
  const g = Math.round(col.g * 255);
  const b = Math.round(col.b * 255);

  ctx.clearRect(0, 0, 256, 256);
  const grad = ctx.createRadialGradient(128, 128, 18, 128, 128, 124);
  grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.85)`);
  grad.addColorStop(0.45, `rgba(${r}, ${g}, ${b}, 0.52)`);
  grad.addColorStop(0.78, `rgba(${r}, ${g}, ${b}, 0.16)`);
  grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  UNDERGLOW_TEX_CACHE.set(key, tex);
  return tex;
}

function getFinishParams(finish: PaintFinish): {
  metalness: number;
  roughness: number;
  clearcoat: number;
  clearcoatRoughness: number;
  envMapIntensity: number;
} {
  switch (finish) {
    case 'matte':
      return { metalness: 0.12, roughness: 0.72, clearcoat: 0.04, clearcoatRoughness: 0.78, envMapIntensity: 0.55 };
    case 'satin':
      return { metalness: 0.42, roughness: 0.44, clearcoat: 0.35, clearcoatRoughness: 0.42, envMapIntensity: 0.85 };
    case 'gloss':
      return { metalness: 0.25, roughness: 0.16, clearcoat: 0.95, clearcoatRoughness: 0.08, envMapIntensity: 1.15 };
    case 'pearl':
      return { metalness: 0.58, roughness: 0.22, clearcoat: 1.0, clearcoatRoughness: 0.06, envMapIntensity: 1.32 };
    case 'chrome':
      return { metalness: 0.96, roughness: 0.08, clearcoat: 1.0, clearcoatRoughness: 0.04, envMapIntensity: 1.65 };
    case 'metallic':
    default:
      return { metalness: 0.72, roughness: 0.24, clearcoat: 0.85, clearcoatRoughness: 0.12, envMapIntensity: 1.15 };
  }
}

function getMaterialRole(mat: THREE.Material, meshName: string): string {
  const udRole = typeof mat.userData?.tdRole === 'string' ? mat.userData.tdRole : '';
  if (udRole && udRole !== 'other') return udRole;
  const combined = `${mat.name || ''} ${meshName || ''}`.toLowerCase();
  if (/glass|window|windshield|windscreen|visor/.test(combined)) return 'glass';
  if (/headlight|head_light|front_light|drl|lamp_f/.test(combined)) return 'headlight';
  if (/taillight|tail_light|brake_light|rear_light|lamp_r/.test(combined)) return 'taillight';
  if (/caliper|brake_cal|brembo/.test(combined)) return 'caliper';
  if (/tire|tyre|rubber/.test(combined)) return 'tire';
  if (/rim|alloy|wheel_spoke|hub/.test(combined)) return 'rim';
  if (/interior|cockpit|seat|dash|steering/.test(combined)) return 'interior';
  if (/carbon|trim|grille|grill|vent|diffuser|splitter|skirt|plastic|chassis/.test(combined)) return 'secondary_trim';
  if (/paint|body|carpaint|ext|shell|hood|fender|door|roof|livery|main/.test(combined)) return 'body_paint';
  return udRole || 'other';
}

function ensureClonedGlbMaterials(rig: CarRig): void {
  if (!rig.glbRoot || rig.glbRoot.userData._customMatsCloned) return;
  const matCloneMap = new Map<THREE.Material, THREE.Material>();

  const cloneOne = (src: THREE.Material, meshName: string): THREE.Material => {
    const cached = matCloneMap.get(src);
    if (cached) return cached;
    const cloned = src.clone();
    const std = cloned as THREE.MeshPhysicalMaterial;
    cloned.userData = {
      ...src.userData,
      sharedCustomMat: false,
      _tdRole: getMaterialRole(src, meshName),
      _origColor: std.color ? std.color.clone() : null,
      _origEmissive: std.emissive ? std.emissive.clone() : null,
      _origEmissiveIntensity: typeof std.emissiveIntensity === 'number' ? std.emissiveIntensity : 0,
      _origRoughness: typeof std.roughness === 'number' ? std.roughness : 0.4,
      _origMetalness: typeof std.metalness === 'number' ? std.metalness : 0.3,
      _origClearcoat: typeof std.clearcoat === 'number' ? std.clearcoat : 0,
      _origOpacity: typeof cloned.opacity === 'number' ? cloned.opacity : 1,
      _origEnvMapIntensity: typeof std.envMapIntensity === 'number' ? std.envMapIntensity : 1,
    };
    matCloneMap.set(src, cloned);
    return cloned;
  };

  rig.glbRoot.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map((m) => (m ? cloneOne(m, mesh.name) : m));
    } else if (mesh.material) {
      mesh.material = cloneOne(mesh.material, mesh.name);
    }
  });

  rig.glbRoot.userData._customMatsCloned = true;
}

function applyMaterialCustomization(
  rig: CarRig,
  config: VehicleConfig,
  meta: VehicleAssetMetadata,
): void {
  if (!rig.glbRoot) return;
  ensureClonedGlbMaterials(rig);

  const spec = getCarModelSpec(config.modelId);
  const stockPrimary = (spec?.primaryColor ?? '#e63946').toLowerCase();
  const isCustomPrimary = config.primaryColor.toLowerCase() !== stockPrimary;
  const finishParams = getFinishParams(config.finish);
  const primaryCol = new THREE.Color(config.primaryColor);
  const secondaryCol = new THREE.Color(config.secondaryColor || config.accentColor || '#1e293b');
  const rimCol = new THREE.Color(config.rimColor || '#cbd5e1');
  const caliperCol = new THREE.Color(config.caliperColor || '#ef4444');
  const headlightCol = new THREE.Color(config.headlightColor || '#f8fafc');
  const taillightTint: TaillightTintId = config.taillightTint ?? 'stock';
  const tireStyle: TireStyleId = config.tireStyle ?? 'street';

  const seen = new Set<THREE.Material>();
  let hasExplicitBodyPaint = false;

  rig.glbRoot.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const m = obj as THREE.Mesh;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of mats) {
      if (mat && mat.userData?._tdRole === 'body_paint') {
        hasExplicitBodyPaint = true;
      }
    }
  });

  rig.glbRoot.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];

    for (const mat of mats) {
      if (!mat || seen.has(mat)) continue;
      seen.add(mat);

      const std = mat as THREE.MeshPhysicalMaterial;
      const role = String(mat.userData?._tdRole ?? 'other');
      const origColor = mat.userData?._origColor as THREE.Color | null;
      const origEmissive = mat.userData?._origEmissive as THREE.Color | null;
      const origEmissiveInt = Number(mat.userData?._origEmissiveIntensity ?? 0);

      // 1. Primary body paint (preserve original maps/normal/roughness details)
      const isBodyPaintTarget =
        role === 'body_paint' ||
        (!hasExplicitBodyPaint &&
          role === 'other' &&
          !mat.transparent &&
          !/wheel|tire|rim|caliper|interior/i.test(mesh.name));

      if (isBodyPaintTarget && meta.capabilities.paint && std.color) {
        if (isCustomPrimary) {
          if (std.map) {
            // Preserve livery/AO textures by blending toward chosen paint cleanly
            std.color.copy(primaryCol).lerp(new THREE.Color(0xffffff), 0.18);
          } else {
            std.color.copy(primaryCol);
          }
        } else if (origColor) {
          std.color.copy(origColor);
        }
        std.metalness = finishParams.metalness;
        std.roughness = finishParams.roughness;
        if ('clearcoat' in std) {
          std.clearcoat = finishParams.clearcoat;
          std.clearcoatRoughness = finishParams.clearcoatRoughness;
        }
        if ('envMapIntensity' in std) {
          std.envMapIntensity = finishParams.envMapIntensity;
        }
        mat.needsUpdate = true;
      } else if (role === 'secondary_trim' && meta.capabilities.secondaryColor && std.color) {
        if (config.secondaryColor && config.secondaryColor.toLowerCase() !== '#1e293b') {
          std.color.copy(secondaryCol);
        } else if (origColor) {
          std.color.copy(origColor);
        }
        mat.needsUpdate = true;
      } else if (role === 'rim' && meta.capabilities.rimColor && std.color) {
        std.color.copy(rimCol);
        std.metalness = 0.88;
        std.roughness = 0.2;
        mat.needsUpdate = true;
      } else if (role === 'caliper' && meta.capabilities.caliperColor && std.color) {
        std.color.copy(caliperCol);
        std.roughness = 0.3;
        std.metalness = 0.45;
        mat.needsUpdate = true;
      } else if (role === 'tire' && meta.capabilities.tireStyle && std.color) {
        std.roughness = tireStyle === 'racing_slick' ? 0.68 : tireStyle === 'semi_slick' ? 0.78 : 0.88;
        std.metalness = 0.04;
        if (origColor) std.color.copy(origColor);
        mat.needsUpdate = true;
      } else if (role === 'headlight' && meta.capabilities.lighting && std.color) {
        std.color.copy(headlightCol);
        if (std.emissive) {
          std.emissive.copy(headlightCol);
          std.emissiveIntensity = Math.max(origEmissiveInt, 1.35);
        }
        mat.needsUpdate = true;
      } else if (role === 'taillight' && meta.capabilities.lighting && std.color) {
        if (taillightTint === 'smoked') {
          std.color.setHex(0x3a0d0d);
          if (std.emissive) {
            std.emissive.setHex(0xef1f1f);
            std.emissiveIntensity = 0.85;
          }
        } else if (taillightTint === 'clear') {
          std.color.setHex(0xf1f5f9);
          if (std.emissive) {
            std.emissive.setHex(0xff3b30);
            std.emissiveIntensity = 1.15;
          }
        } else {
          if (origColor) std.color.copy(origColor);
          if (origEmissive && std.emissive) {
            std.emissive.copy(origEmissive);
            std.emissiveIntensity = Math.max(origEmissiveInt, 1.0);
          }
        }
        mat.needsUpdate = true;
      }
    }
  });
}

function buildRimOverlayMesh(
  style: WheelId,
  radius: number,
  width: number,
  isLeft: boolean,
  rimMat: THREE.MeshStandardMaterial,
  accentMat: THREE.MeshStandardMaterial,
): THREE.Group {
  const g = new THREE.Group();
  const faceX = (isLeft ? 1 : -1) * (width * 0.44);
  const rimR = radius * 0.66;

  // Outer lip ring
  const lip = new THREE.Mesh(new THREE.TorusGeometry(rimR, radius * 0.055, 8, 20), rimMat);
  lip.rotation.y = Math.PI * 0.5;
  lip.position.x = faceX;
  g.add(lip);

  // Center cap
  const cap = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.14, radius * 0.15, 0.04, 12),
    style === 'centerlock' ? accentMat : rimMat,
  );
  cap.rotation.z = Math.PI * 0.5;
  cap.position.x = faceX + (isLeft ? 0.012 : -0.012);
  g.add(cap);

  if (style === 'aero_disc') {
    const disc = new THREE.Mesh(
      new THREE.CylinderGeometry(rimR * 0.96, rimR * 0.96, 0.025, 20),
      rimMat,
    );
    disc.rotation.z = Math.PI * 0.5;
    disc.position.x = faceX;
    g.add(disc);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(rimR * 0.62, radius * 0.03, 6, 20), accentMat);
    ring.rotation.y = Math.PI * 0.5;
    ring.position.x = faceX + (isLeft ? 0.014 : -0.014);
    g.add(ring);
  } else {
    const spokeCount =
      style === 'alloy_5' ? 5 :
      style === 'split_6' ? 6 :
      style === 'turbine' ? 8 :
      style === 'mesh_10' ? 10 :
      style === 'centerlock' ? 7 :
      5;

    const spokeThickness =
      style === 'mesh_10' ? radius * 0.045 :
      style === 'deep_dish' ? radius * 0.09 :
      radius * 0.068;

    for (let i = 0; i < spokeCount; i++) {
      const a = (i / spokeCount) * Math.PI * 2;
      const spoke = new THREE.Mesh(
        new THREE.BoxGeometry(0.026, rimR * 0.88, spokeThickness),
        rimMat,
      );
      spoke.position.set(
        faceX + (style === 'deep_dish' ? (isLeft ? -0.03 : 0.03) : 0),
        Math.cos(a) * rimR * 0.46,
        Math.sin(a) * rimR * 0.46,
      );
      spoke.rotation.x = a + (style === 'turbine' ? 0.28 : 0);
      g.add(spoke);

      if (style === 'split_6') {
        const split = new THREE.Mesh(
          new THREE.BoxGeometry(0.024, rimR * 0.86, spokeThickness * 0.65),
          rimMat,
        );
        const a2 = a + 0.16;
        split.position.set(faceX, Math.cos(a2) * rimR * 0.46, Math.sin(a2) * rimR * 0.46);
        split.rotation.x = a2;
        g.add(split);
      }
    }
  }

  return g;
}

function buildTireSidewallRing(
  tireStyle: TireStyleId,
  radius: number,
  width: number,
  isLeft: boolean,
): THREE.Mesh | null {
  if (tireStyle === 'street') return null;
  const color =
    tireStyle === 'whitewall' ? 0xf8fafc :
    tireStyle === 'yellow_letter' ? 0xfacc15 :
    tireStyle === 'semi_slick' ? 0xef4444 :
    0xe2e8f0; // racing_slick crisp white compound ring

  const mat = new THREE.MeshBasicMaterial({ color });
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(radius * 0.81, radius * (tireStyle === 'whitewall' ? 0.052 : 0.024), 6, 24),
    mat,
  );
  ring.rotation.y = Math.PI * 0.5;
  ring.position.x = (isLeft ? 1 : -1) * (width * 0.475);
  return ring;
}

function buildAftermarketSpoiler(
  wing: WingId,
  meta: VehicleAssetMetadata,
  carbonMat: THREE.MeshStandardMaterial,
  accentMat: THREE.MeshStandardMaterial,
  primaryMat: THREE.MeshStandardMaterial,
): THREE.Group | null {
  if (wing === 'stock' || wing === 'none' || !meta.capabilities.spoilers) return null;
  const [mx, my, mz] = meta.customizationAnchors.spoilerMount;
  const w = Math.max(1.25, Math.min(2.05, meta.customizationAnchors.spoilerWidth));
  const g = new THREE.Group();
  g.name = 'Custom_Spoiler';

  if (wing === 'ducktail') {
    const lip = new THREE.Mesh(new THREE.BoxGeometry(w * 0.92, 0.09, 0.24), primaryMat);
    lip.position.set(mx, my + 0.04, mz - 0.06);
    lip.rotation.x = -0.35;
    lip.castShadow = true;
    g.add(lip);
    return g;
  }

  const height =
    wing === 'swan_neck' ? 0.34 :
    wing === 'gt_wing' ? 0.28 :
    wing === 'carbon_blade' ? 0.22 :
    0.26;
  const chord = wing === 'carbon_blade' ? 0.32 : 0.28;
  const mainMat = wing === 'carbon_blade' ? carbonMat : accentMat;

  // Mount pylons
  const pylonSpan = w * 0.28;
  for (const sx of [-pylonSpan, pylonSpan]) {
    const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.038, height, 0.16), carbonMat);
    pylon.position.set(mx + sx, my + height * 0.5, mz + (wing === 'swan_neck' ? 0.05 : 0));
    pylon.rotation.x = wing === 'swan_neck' ? 0.22 : -0.18;
    g.add(pylon);
  }

  if (wing === 'twin_fin') {
    for (const sx of [-w * 0.32, w * 0.32]) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.34, 0.42), accentMat);
      fin.position.set(mx + sx, my + 0.17, mz);
      fin.rotation.z = sx > 0 ? -0.18 : 0.18;
      g.add(fin);
    }
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(w * 0.72, 0.045, 0.24), carbonMat);
    bridge.position.set(mx, my + 0.27, mz - 0.04);
    g.add(bridge);
    return g;
  }

  // Main wing blade
  const blade = new THREE.Mesh(new THREE.BoxGeometry(w, 0.042, chord), mainMat);
  blade.position.set(mx, my + height, mz - 0.05);
  blade.rotation.x = -0.14;
  blade.castShadow = true;
  g.add(blade);

  // Upper Gurney flap on GT Wing / Swan Neck
  if (wing === 'gt_wing' || wing === 'swan_neck') {
    const flap = new THREE.Mesh(new THREE.BoxGeometry(w * 0.96, 0.025, 0.1), carbonMat);
    flap.position.set(mx, my + height + 0.045, mz - 0.16);
    flap.rotation.x = -0.26;
    g.add(flap);
  }

  // Side endplates
  for (const sx of [-w * 0.5, w * 0.5]) {
    const plate = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.22, chord + 0.14), carbonMat);
    plate.position.set(mx + sx, my + height, mz - 0.06);
    g.add(plate);
  }

  return g;
}

function buildBodyKit(
  bodyKit: BodyKitId,
  meta: VehicleAssetMetadata,
  carbonMat: THREE.MeshStandardMaterial,
  accentMat: THREE.MeshStandardMaterial,
): THREE.Group | null {
  if (bodyKit === 'stock' || !meta.capabilities.bodyKits) return null;
  const g = new THREE.Group();
  g.name = 'Custom_BodyKit';

  const [fx, fy, fz] = meta.customizationAnchors.frontSplitterMount;
  const [rx, ry, rz] = meta.customizationAnchors.rearDiffuserMount;
  const halfW = meta.customizationAnchors.sideSkirtHalfWidth;
  const skirtLen = meta.customizationAnchors.sideSkirtLength;
  const width = meta.dimensions.width;

  const splitterWidth = bodyKit === 'widebody' ? width + 0.16 : width + 0.08;
  const splitterDepth = bodyKit === 'gt_aero' || bodyKit === 'track_diffuser' ? 0.34 : 0.22;

  // Front splitter blade
  const splitter = new THREE.Mesh(new THREE.BoxGeometry(splitterWidth, 0.045, splitterDepth), carbonMat);
  splitter.position.set(fx, Math.max(0.11, fy), fz + 0.06);
  g.add(splitter);

  // Subtle accent lip edge on splitter
  const lipEdge = new THREE.Mesh(new THREE.BoxGeometry(splitterWidth * 0.96, 0.02, 0.03), accentMat);
  lipEdge.position.set(fx, Math.max(0.11, fy) + 0.015, fz + 0.06 + splitterDepth * 0.5);
  g.add(lipEdge);

  if (bodyKit === 'gt_aero' || bodyKit === 'widebody' || bodyKit === 'track_diffuser') {
    // Side skirts along sills
    for (const sx of [-1, 1]) {
      const skirt = new THREE.Mesh(
        new THREE.BoxGeometry(bodyKit === 'widebody' ? 0.14 : 0.085, 0.055, skirtLen),
        carbonMat,
      );
      skirt.position.set(sx * (halfW + 0.02), Math.max(0.12, fy + 0.01), 0);
      g.add(skirt);

      // Front dive planes / canards on GT Aero & Widebody
      if (bodyKit === 'gt_aero' || bodyKit === 'widebody') {
        const canard = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.025, 0.24), carbonMat);
        canard.position.set(sx * (halfW + 0.01), Math.max(0.28, fy + 0.18), fz - 0.12);
        canard.rotation.z = sx * 0.26;
        g.add(canard);
      }
    }
  }

  if (bodyKit === 'track_diffuser' || bodyKit === 'gt_aero' || bodyKit === 'widebody') {
    const diffW = width * 0.72;
    const diffBase = new THREE.Mesh(new THREE.BoxGeometry(diffW, 0.08, 0.26), carbonMat);
    diffBase.position.set(rx, Math.max(0.14, ry), rz - 0.04);
    g.add(diffBase);

    const finCount = bodyKit === 'track_diffuser' ? 6 : 4;
    for (let i = 0; i < finCount; i++) {
      const t = finCount > 1 ? i / (finCount - 1) - 0.5 : 0;
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.14, 0.28), carbonMat);
      fin.position.set(rx + t * diffW * 0.85, Math.max(0.15, ry), rz - 0.05);
      g.add(fin);
    }
  }

  return g;
}

function buildDecalOverlay(
  pattern: DecalPatternId,
  decalColor: string,
  accentColor: string,
  racingNumber: number,
  meta: VehicleAssetMetadata,
): THREE.Group | null {
  if (pattern === 'none' || !meta.capabilities.decals) return null;

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 512);

  if (pattern === 'center_stripe') {
    ctx.fillStyle = decalColor;
    ctx.fillRect(92, 16, 72, 480);
    ctx.fillStyle = accentColor;
    ctx.fillRect(82, 16, 6, 480);
    ctx.fillRect(168, 16, 6, 480);
  } else if (pattern === 'dual_stripe') {
    ctx.fillStyle = decalColor;
    ctx.fillRect(72, 16, 42, 480);
    ctx.fillRect(142, 16, 42, 480);
  } else if (pattern === 'rally_blocks') {
    ctx.fillStyle = decalColor;
    for (let i = 0; i < 6; i++) {
      ctx.fillRect(i % 2 === 0 ? 74 : 128, 32 + i * 74, 54, 52);
    }
  } else if (pattern === 'sunset_fade') {
    const grad = ctx.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0, decalColor);
    grad.addColorStop(0.55, accentColor);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(68, 16, 120, 480);
  } else if (pattern === 'side_flash') {
    ctx.fillStyle = decalColor;
    ctx.beginPath();
    ctx.moveTo(40, 40);
    ctx.lineTo(130, 120);
    ctx.lineTo(80, 460);
    ctx.lineTo(24, 380);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = accentColor;
    ctx.beginPath();
    ctx.moveTo(216, 40);
    ctx.lineTo(126, 120);
    ctx.lineTo(176, 460);
    ctx.lineTo(232, 380);
    ctx.closePath();
    ctx.fill();
  } else if (pattern === 'number_roundel') {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(128, 256, 86, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = decalColor;
    ctx.lineWidth = 10;
    ctx.stroke();
    ctx.fillStyle = '#0f172a';
    ctx.font = '900 94px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(Math.max(1, Math.min(99, Math.round(racingNumber)))), 128, 260);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });

  const g = new THREE.Group();
  g.name = 'Custom_Decal';
  const hoodZ = meta.cameraAnchors.hood[2] + 0.45;
  const hoodY = Math.max(0.55, meta.cameraAnchors.hood[1] - 0.14);
  const stripW = Math.min(1.28, meta.dimensions.width * 0.62);
  const stripL = Math.min(1.55, meta.dimensions.length * 0.34);

  const hoodPlane = new THREE.Mesh(new THREE.PlaneGeometry(stripW, stripL), mat);
  hoodPlane.rotation.x = -Math.PI * 0.5 + 0.12;
  hoodPlane.position.set(0, hoodY, hoodZ);
  g.add(hoodPlane);

  if (pattern === 'number_roundel' || pattern === 'side_flash') {
    for (const sx of [-1, 1]) {
      const sidePlane = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.44), mat);
      sidePlane.rotation.y = sx > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      sidePlane.position.set(sx * (meta.dimensions.width * 0.5 + 0.012), meta.dimensions.height * 0.46, 0.05);
      g.add(sidePlane);
    }
  }

  return g;
}

export function disposeVehicleCustomization(rig: CarRig): void {
  if (rig.customPartsGroup.children.length > 0) {
    rig.customPartsGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) {
          if (mat && mat.userData?.keepSharedTexture && 'map' in mat) {
            (mat as THREE.MeshBasicMaterial).map = null;
          }
        }
      }
    });
    disposeObject3D(rig.customPartsGroup, {
      disposeTextures: true,
      shouldSkipMaterial: (m) => Boolean(m.userData?.sharedCustomMat),
    });
    rig.customPartsGroup.clear();
  }
  for (const overlay of rig.wheelOverlayGroups) {
    overlay.removeFromParent();
    disposeObject3D(overlay, {
      disposeTextures: false,
      shouldSkipMaterial: (m) => Boolean(m.userData?.sharedCustomMat),
    });
  }
  rig.wheelOverlayGroups.length = 0;
}

export function computeCustomizationKey(config: VehicleConfig): string {
  return [
    config.modelId ?? '',
    config.primaryColor,
    config.secondaryColor ?? '',
    config.accentColor,
    config.finish,
    config.wheels,
    config.rimColor ?? '',
    config.caliperColor ?? '',
    config.tireStyle ?? 'street',
    config.wing,
    config.bodyKit ?? 'stock',
    config.decalPattern ?? 'none',
    config.decalColor ?? '',
    config.racingNumber ?? 7,
    config.headlightColor ?? '',
    config.taillightTint ?? 'stock',
    config.underglowEnabled ? '1' : '0',
    config.underglowColor ?? '',
  ].join('|');
}

export function applyVehicleCustomization(rig: CarRig, config: VehicleConfig): void {
  const key = computeCustomizationKey(config);
  if (rig.lastConfigKey === key) return;
  rig.lastConfigKey = key;

  const meta = getVehicleMetadata(config.modelId);

  // Update fallback materials too in case GLB is still streaming or at LOD2
  for (const bm of rig.bodyMaterials) {
    bm.color.set(config.primaryColor);
    const fp = getFinishParams(config.finish);
    bm.metalness = fp.metalness;
    bm.roughness = fp.roughness;
  }
  for (const am of rig.accentMaterials) {
    am.color.set(config.accentColor);
  }
  if (config.headlightColor) {
    rig.headlightMaterial.color.set(config.headlightColor);
    rig.headlightMaterial.emissive.set(config.headlightColor);
  }

  // 1. Update GLB materials safely per instance
  applyMaterialCustomization(rig, config, meta);

  // 2. Clear previous procedural add-ons cleanly
  disposeVehicleCustomization(rig);

  const carbonMat = new THREE.MeshStandardMaterial({
    color: 0x181c24,
    metalness: 0.32,
    roughness: 0.56,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(config.accentColor || '#f97316'),
    metalness: 0.55,
    roughness: 0.25,
  });
  const primaryMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(config.primaryColor || '#e63946'),
    metalness: getFinishParams(config.finish).metalness,
    roughness: getFinishParams(config.finish).roughness,
  });
  const rimMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(config.rimColor || '#cbd5e1'),
    metalness: 0.88,
    roughness: 0.2,
  });

  // 3. Stock spoiler visibility toggle + aftermarket spoiler
  const replacingStockSpoiler = config.wing !== 'stock';
  for (const node of rig.stockSpoilerNodes) {
    node.visible = !replacingStockSpoiler || !meta.capabilities.stockSpoilerToggle;
  }
  const spoiler = buildAftermarketSpoiler(config.wing, meta, carbonMat, accentMat, primaryMat);
  if (spoiler) rig.customPartsGroup.add(spoiler);

  // 4. Body kit
  const bodyKit = buildBodyKit(config.bodyKit ?? 'stock', meta, carbonMat, accentMat);
  if (bodyKit) rig.customPartsGroup.add(bodyKit);

  // 5. Decals & Liveries
  const decal = buildDecalOverlay(
    config.decalPattern ?? 'none',
    config.decalColor || config.accentColor || '#ffffff',
    config.accentColor || '#f97316',
    Number.parseInt(String(config.racingNumber ?? '7'), 10) || 7,
    meta,
  );
  if (decal) rig.customPartsGroup.add(decal);

  // 6. Underglow lighting (lightweight additive floor quad, zero expensive real-time lights)
  if (config.underglowEnabled && meta.capabilities.underglow) {
    const [ugW, ugL] = meta.customizationAnchors.underglowSize;
    const ugTex = getUnderglowTexture(config.underglowColor || '#38bdf8');
    const ugMat = new THREE.MeshBasicMaterial({
      map: ugTex,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      opacity: 0.85,
    });
    // Mark texture as cached/shared so disposeVehicleCustomization won't dispose the cached texture
    ugMat.userData.keepSharedTexture = true;
    const ugMesh = new THREE.Mesh(new THREE.PlaneGeometry(ugW, ugL), ugMat);
    ugMesh.rotation.x = -Math.PI * 0.5;
    ugMesh.position.y = 0.045;
    ugMesh.name = 'Custom_Underglow';
    rig.customPartsGroup.add(ugMesh);
  }

  // 7. Wheel rim overlays & tire sidewall rings (attached directly to spinning wheel nodes!)
  const wheelStyle = config.wheels;
  const tireStyle = config.tireStyle ?? 'street';
  const corners = [
    { name: 'Front_Left_Wheel', hub: meta.wheelHubs.FL, isLeft: true },
    { name: 'Front_Right_Wheel', hub: meta.wheelHubs.FR, isLeft: false },
    { name: 'Rear_Left_Wheel', hub: meta.wheelHubs.RL, isLeft: true },
    { name: 'Rear_Right_Wheel', hub: meta.wheelHubs.RR, isLeft: false },
  ] as const;

  if (rig.glbRoot && (wheelStyle !== 'stock' || tireStyle !== 'street')) {
    for (const c of corners) {
      const wheelNode = rig.wheelMeshes.find((w) => w.name === c.name);
      if (!wheelNode) continue;
      const overlay = new THREE.Group();
      overlay.name = `${c.name}_CustomOverlay`;

      if (wheelStyle !== 'stock' && meta.capabilities.rimSwap) {
        overlay.add(
          buildRimOverlayMesh(wheelStyle, c.hub.radius, c.hub.width, c.isLeft, rimMat, accentMat),
        );
      }
      if (tireStyle !== 'street' && meta.capabilities.tireStyle) {
        const ring = buildTireSidewallRing(tireStyle, c.hub.radius, c.hub.width, c.isLeft);
        if (ring) overlay.add(ring);
      }

      if (overlay.children.length > 0) {
        overlay.traverse((child) => {
          child.userData.isWheelSubtree = true;
        });
        wheelNode.add(overlay);
        rig.wheelOverlayGroups.push(overlay);
      }
    }
  }
}
