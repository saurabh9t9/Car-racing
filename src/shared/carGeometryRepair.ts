import * as THREE from 'three';

const GLASS_MAT_PATTERN =
  /(glass|window|windshield|canopy|visor|clear|specchi|mirror|lamp_?glass|light_?glass|light_?bar)/i;
const CUTOUT_MAT_PATTERN =
  /(decal|badge|badging|number|digit|grid|grille|wire|stitch|alpha|sw_decals|lcd|plate|sticker|logo|emblem|sponsor)/i;
const OPAQUE_OVERRIDE_MAT_PATTERN =
  /(paint|body|livery|carbon|chassis|mesh_|details|interior|int_|trim|seat|wheel|rim|tyre|tire|disc|brake|misc|rear_light|head_light|exhaust|wing|spoiler|coloured|phong)/i;

export function classifyCarMaterialState(params: {
  name: string;
  transparent: boolean;
  opacity: number;
  hasMap: boolean;
  metalness: number;
  roughness: number;
  transmission: number;
  mapHasTranslucentAlpha?: boolean;
}): {
  transparent: boolean;
  depthWrite: boolean;
  opacity: number;
  alphaTest: number;
  roughness: number;
  metalness: number;
} {
  const matName = params.name || '';
  const rawOpacity = Number.isFinite(params.opacity) ? params.opacity : 1;
  const isCutout = CUTOUT_MAT_PATTERN.test(matName) && params.hasMap;
  const isGlassByName = GLASS_MAT_PATTERN.test(matName) && !CUTOUT_MAT_PATTERN.test(matName);
  const isExplicitOpaquePart = OPAQUE_OVERRIDE_MAT_PATTERN.test(matName);
  const isTransparentPaletteOrMeshGlass =
    params.transparent &&
    params.mapHasTranslucentAlpha === true &&
    !isCutout &&
    params.roughness <= 0.12 &&
    !/(paint|body|livery|carbon|tyre|tire|seat|alcantara|interior|wheel|brake)/i.test(matName);
  const isGlass = isGlassByName || isTransparentPaletteOrMeshGlass;
  const isChromeOrMirror = /(chrome|specchi|mirror)/i.test(matName) || isGlassByName;

  let transparent = params.transparent;
  let depthWrite = !transparent;
  let opacity = rawOpacity;
  let alphaTest = 0;
  let roughness = params.roughness;
  let metalness = params.metalness;

  if (params.transmission > 0) {
    transparent = true;
    depthWrite = false;
    opacity = Math.min(opacity, 0.42);
    roughness = Math.min(roughness, 0.14);
    metalness = Math.min(metalness, 0.28);
  } else if (isCutout && rawOpacity >= 0.72) {
    // Textured decals, badges, numbers, grilles, stitches -> crisp alpha-cutout (avoids depth-sort disappearance)
    transparent = false;
    depthWrite = true;
    opacity = 1;
    alphaTest = 0.26;
  } else if (isGlass) {
    if (transparent || rawOpacity < 0.96) {
      transparent = true;
      depthWrite = false;
      opacity = Math.min(rawOpacity < 0.96 ? rawOpacity : 0.48, params.hasMap ? 0.85 : 0.45);
    } else {
      transparent = false;
      depthWrite = true;
      opacity = 1;
    }
    roughness = Math.min(roughness, 0.12);
    // Prevent omitted metallicFactor=1.0 defaults on glTF glass/palette materials from acting like solid mirrors
    metalness = Math.min(metalness, 0.24);
  } else if (
    transparent &&
    ((isExplicitOpaquePart && rawOpacity >= 0.85) ||
      (params.mapHasTranslucentAlpha !== true && rawOpacity >= 0.9))
  ) {
    // Opaque body/interior materials mistakenly exported with glTF alphaMode=BLEND
    transparent = false;
    depthWrite = true;
    opacity = 1;
    alphaTest = 0;
  } else {
    depthWrite = !transparent;
  }

  if (metalness > 0.92 && roughness < 0.05 && !isChromeOrMirror) {
    roughness = 0.14;
  }

  return { transparent, depthWrite, opacity, alphaTest, roughness, metalness };
}

export interface MeshExtentEntry {
  sizeX: number;
  sizeY: number;
  sizeZ: number;
}

/**
 * Computes car body reference dimensions across non-paper-thin 3D meshes so
 * cm-scale or unscaled models (e.g. 489cm bodies or 7.3m Formula cars) never
 * mistake their main body shell for a studio floor plane.
 */
export function computeBodyReferenceDimensions(entries: readonly MeshExtentEntry[]): {
  maxBodyHoriz: number;
  maxBodyHeight: number;
} {
  let maxBodyHoriz = 0;
  let maxBodyHeight = 0;
  let fallbackHoriz = 0;
  let fallbackHeight = 0;

  for (const e of entries) {
    const horiz = Math.max(e.sizeX, e.sizeZ);
    if (horiz > fallbackHoriz) fallbackHoriz = horiz;
    if (e.sizeY > fallbackHeight) fallbackHeight = e.sizeY;
    // Exclude ultra-thin horizontal sheets (< 4% height-to-span ratio) when finding 3D body reference
    if (horiz > 0 && e.sizeY >= horiz * 0.04) {
      if (horiz > maxBodyHoriz) maxBodyHoriz = horiz;
      if (e.sizeY > maxBodyHeight) maxBodyHeight = e.sizeY;
    }
  }

  return {
    maxBodyHoriz: maxBodyHoriz > 0 ? maxBodyHoriz : Math.max(fallbackHoriz, 1),
    maxBodyHeight: maxBodyHeight > 0 ? maxBodyHeight : Math.max(fallbackHeight, 0.3),
  };
}

/**
 * Detects studio floor planes, shadow cards, and podiums without ever stripping
 * full-height car body shells regardless of export scale (cm, mm, or oversized meters).
 */
export function isFloorOrBackdropPlaneMesh(params: {
  names: string;
  sizeX: number;
  sizeY: number;
  sizeZ: number;
  maxBodyHoriz: number;
  maxBodyHeight: number;
}): boolean {
  const maxHoriz = Math.max(params.sizeX, params.sizeZ);
  if (maxHoriz <= 0) return false;

  // Any mesh spanning a substantial vertical fraction of the car height is a 3D car part, never a floor sheet
  if (params.sizeY >= params.maxBodyHeight * 0.16) {
    return false;
  }

  const isNamedFloorLike = /(shadow|ground|floor|backdrop|podium|stage|baseplate)/i.test(
    params.names,
  );
  if (
    isNamedFloorLike &&
    (params.sizeY < maxHoriz * 0.08 || params.sizeY < params.maxBodyHeight * 0.08) &&
    maxHoriz > params.maxBodyHoriz * 0.85
  ) {
    return true;
  }

  // Unnamed floor sheets must be BOTH paper-thin vertically AND wider than the 3D car body itself
  const isPaperThin =
    params.sizeY < maxHoriz * 0.025 && params.sizeY < params.maxBodyHeight * 0.06;
  const extendsBeyondBody = maxHoriz > params.maxBodyHoriz * 1.25;
  return isPaperThin && extendsBeyondBody;
}

export type CarMaterialFinishKind =
  | 'glass'
  | 'rubber'
  | 'metal'
  | 'carbon'
  | 'paint'
  | 'light'
  | 'interior'
  | 'standard';

export interface CarMaterialFinishProfile {
  kind: CarMaterialFinishKind;
  clearcoat: number;
  clearcoatRoughness: number;
  envMapIntensity: number;
  roughness: number;
  metalness: number;
  ior: number;
  reflectivity: number;
}

export function getCarMaterialFinishProfile(params: {
  name: string;
  transparent: boolean;
  roughness: number;
  metalness: number;
  hasMap: boolean;
  hasRoughnessMap?: boolean;
  hasMetalnessMap?: boolean;
}): CarMaterialFinishProfile {
  const n = params.name || '';
  const r = Number.isFinite(params.roughness) ? params.roughness : 0.5;
  const m = Number.isFinite(params.metalness) ? params.metalness : 0;
  const hasMrMap = Boolean(params.hasRoughnessMap || params.hasMetalnessMap);

  if (GLASS_MAT_PATTERN.test(n) || (params.transparent && !CUTOUT_MAT_PATTERN.test(n))) {
    return {
      kind: 'glass',
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      envMapIntensity: 1.85,
      roughness: Math.min(r, 0.08),
      metalness: Math.min(m, 0.22),
      ior: 1.52,
      reflectivity: 0.95,
    };
  }

  if (/(tire|tyre|rubber|tread)/i.test(n) && !/(rim|wheel_1a|hub|alloy|metal)/i.test(n)) {
    return {
      kind: 'rubber',
      clearcoat: 0,
      clearcoatRoughness: 0.5,
      envMapIntensity: 0.65,
      roughness: hasMrMap ? r : Math.max(r, 0.72),
      metalness: hasMrMap ? m : Math.min(m, 0.08),
      ior: 1.48,
      reflectivity: 0.35,
    };
  }

  if (/(head_?light|tail_?light|brake_?light|roof_lights|lights\b)/i.test(n)) {
    return {
      kind: 'light',
      clearcoat: 0.92,
      clearcoatRoughness: 0.06,
      envMapIntensity: 1.72,
      roughness: hasMrMap ? r : Math.min(r, 0.16),
      metalness: hasMrMap ? m : Math.min(m, 0.35),
      ior: 1.5,
      reflectivity: 0.9,
    };
  }

  if (/(interior|seat|leather|alcantara|stitch|carpet|cockpit|dash|fabric)/i.test(n)) {
    return {
      kind: 'interior',
      clearcoat: 0,
      clearcoatRoughness: 0.4,
      envMapIntensity: 0.85,
      roughness: hasMrMap ? r : Math.max(r, 0.52),
      metalness: hasMrMap ? m : Math.min(m, 0.18),
      ior: 1.45,
      reflectivity: 0.4,
    };
  }

  if (/(carbon)/i.test(n)) {
    return {
      kind: 'carbon',
      clearcoat: 0.72,
      clearcoatRoughness: 0.14,
      envMapIntensity: 1.48,
      roughness: hasMrMap ? r : Math.min(Math.max(r, 0.22), 0.52),
      metalness: hasMrMap ? m : Math.min(m, 0.42),
      ior: 1.52,
      reflectivity: 0.82,
    };
  }

  if (/(chrome|rim|alloy|hub|caliper|calliper|disc|disk|brake|exhaust|metal|steel|alu)/i.test(n)) {
    return {
      kind: 'metal',
      clearcoat: 0.38,
      clearcoatRoughness: 0.12,
      envMapIntensity: 1.68,
      roughness: hasMrMap ? r : Math.min(Math.max(r, 0.12), 0.42),
      metalness: hasMrMap ? m : Math.max(m, 0.62),
      ior: 1.6,
      reflectivity: 0.92,
    };
  }

  if (
    /(paint|body|livery|coloured|color|carpaint|coat|chassis|shell|wing|spoiler|fender|hood|bonnet|door|bumper|phong|clearcoat)/i.test(
      n,
    ) ||
    (!CUTOUT_MAT_PATTERN.test(n) && r <= 0.55)
  ) {
    return {
      kind: 'paint',
      clearcoat: 0.96,
      clearcoatRoughness: 0.065,
      envMapIntensity: 1.62,
      roughness: hasMrMap ? r : r > 0.82 && params.hasMap ? 0.3 : Math.min(r, 0.38),
      metalness: m,
      ior: 1.52,
      reflectivity: 0.92,
    };
  }

  return {
    kind: 'standard',
    clearcoat: 0,
    clearcoatRoughness: 0.2,
    envMapIntensity: 1.28,
    roughness: r,
    metalness: m,
    ior: 1.5,
    reflectivity: 0.5,
  };
}

export interface NormalWindingDiagnostics {
  triCount: number;
  validTris: number;
  meanAbsAlign: number;
  oppFrac: number;
  splitVertFrac: number;
  needsFullNormalRepair: boolean;
  needsWindingFlipOnly: boolean;
}

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _nA = new THREE.Vector3();
const _nB = new THREE.Vector3();
const _nC = new THREE.Vector3();
const _cb = new THREE.Vector3();
const _ab = new THREE.Vector3();

export function analyzeMeshNormalsAndWinding(geo: THREE.BufferGeometry): NormalWindingDiagnostics {
  const pos = geo.attributes?.position;
  const norm = geo.attributes?.normal;
  const idx = geo.index;
  if (!pos || pos.count < 3) {
    return {
      triCount: 0,
      validTris: 0,
      meanAbsAlign: 1,
      oppFrac: 0,
      splitVertFrac: 0,
      needsFullNormalRepair: false,
      needsWindingFlipOnly: false,
    };
  }

  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  if (!norm || triCount === 0) {
    return {
      triCount,
      validTris: 0,
      meanAbsAlign: 0,
      oppFrac: 0,
      splitVertFrac: 0,
      needsFullNormalRepair: triCount > 0,
      needsWindingFlipOnly: false,
    };
  }

  let validTris = 0;
  let absAlignSum = 0;
  let oppTris = 0;
  let splitTris = 0;

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

    _vA.fromBufferAttribute(pos, i0);
    _vB.fromBufferAttribute(pos, i1);
    _vC.fromBufferAttribute(pos, i2);
    _cb.subVectors(_vC, _vB);
    _ab.subVectors(_vA, _vB);
    _cb.cross(_ab);
    if (_cb.lengthSq() < 1e-14) continue;
    _cb.normalize();

    _nA.fromBufferAttribute(norm, i0);
    _nB.fromBufferAttribute(norm, i1);
    _nC.fromBufferAttribute(norm, i2);
    if (_nA.lengthSq() < 1e-10 || _nB.lengthSq() < 1e-10 || _nC.lengthSq() < 1e-10) {
      validTris++;
      splitTris++;
      continue;
    }
    _nA.normalize();
    _nB.normalize();
    _nC.normalize();

    const d0 = _cb.dot(_nA);
    const d1 = _cb.dot(_nB);
    const d2 = _cb.dot(_nC);
    absAlignSum += (Math.abs(d0) + Math.abs(d1) + Math.abs(d2)) / 3;
    validTris++;

    const avgD = (d0 + d1 + d2) / 3;
    if (avgD < -0.1) oppTris++;

    const minD = Math.min(d0, d1, d2);
    const maxD = Math.max(d0, d1, d2);
    if (
      (minD < -0.15 && maxD > 0.15) ||
      _nA.dot(_nB) < -0.1 ||
      _nB.dot(_nC) < -0.1 ||
      _nC.dot(_nA) < -0.1
    ) {
      splitTris++;
    }
  }

  if (validTris === 0) {
    return {
      triCount,
      validTris: 0,
      meanAbsAlign: 1,
      oppFrac: 0,
      splitVertFrac: 0,
      needsFullNormalRepair: false,
      needsWindingFlipOnly: false,
    };
  }

  const meanAbsAlign = absAlignSum / validTris;
  const oppFrac = oppTris / validTris;
  const splitVertFrac = splitTris / validTris;
  const needsFullNormalRepair = meanAbsAlign < 0.80 || splitVertFrac > 0.14;
  const needsWindingFlipOnly = !needsFullNormalRepair && oppFrac > 0.06;

  return {
    triCount,
    validTris,
    meanAbsAlign,
    oppFrac,
    splitVertFrac,
    needsFullNormalRepair,
    needsWindingFlipOnly,
  };
}

function flipTrianglesOpposingVertexNormals(geo: THREE.BufferGeometry): void {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  if (!pos || !norm) return;
  const idx = geo.index;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

    _vA.fromBufferAttribute(pos, i0);
    _vB.fromBufferAttribute(pos, i1);
    _vC.fromBufferAttribute(pos, i2);
    _cb.subVectors(_vC, _vB);
    _ab.subVectors(_vA, _vB);
    _cb.cross(_ab);
    if (_cb.lengthSq() < 1e-14) continue;
    _cb.normalize();

    _nA.fromBufferAttribute(norm, i0);
    _nB.fromBufferAttribute(norm, i1);
    _nC.fromBufferAttribute(norm, i2);
    const avgDot = (_cb.dot(_nA) + _cb.dot(_nB) + _cb.dot(_nC)) / 3;
    if (avgDot < -0.05) {
      if (idx) {
        idx.setX(t * 3 + 1, i2);
        idx.setX(t * 3 + 2, i1);
      } else {
        for (const attrName of Object.keys(geo.attributes)) {
          const attr = geo.attributes[attrName];
          if (!attr || !('array' in attr) || !(attr.array instanceof Float32Array)) continue;
          const itemSize = attr.itemSize;
          const arr = attr.array;
          const p1 = (t * 3 + 1) * itemSize;
          const p2 = (t * 3 + 2) * itemSize;
          for (let k = 0; k < itemSize; k++) {
            const tmp = arr[p1 + k];
            arr[p1 + k] = arr[p2 + k];
            arr[p2 + k] = tmp;
          }
          attr.needsUpdate = true;
        }
      }
    }
  }
  if (idx) idx.needsUpdate = true;
}

export function unifyWindingAndComputeCreaseNormals(
  sourceGeo: THREE.BufferGeometry,
  creaseDeg = 52,
): THREE.BufferGeometry {
  const work = sourceGeo.index ? sourceGeo.toNonIndexed() : sourceGeo.clone();
  const pos = work.attributes.position;
  const triCount = pos ? Math.floor(pos.count / 3) : 0;
  if (!pos || triCount === 0) return work;

  work.computeBoundingBox();
  const boxSize = new THREE.Vector3();
  work.boundingBox?.getSize(boxSize);
  const diag = Math.max(boxSize.length(), 1e-4);
  const weldScale = 1 / Math.max(1e-6, diag * 1.5e-4);

  const pKeys = new Array<string>(pos.count);
  for (let i = 0; i < pos.count; i++) {
    pKeys[i] = `${Math.round(pos.getX(i) * weldScale)},${Math.round(pos.getY(i) * weldScale)},${Math.round(pos.getZ(i) * weldScale)}`;
  }

  const edgeMap = new Map<string, Array<{ t: number; dir: number }>>();
  const triAreaNorm = new Array<THREE.Vector3>(triCount);
  const triCenter = new Array<THREE.Vector3>(triCount);
  const meshCenter = new THREE.Vector3();
  let areaSum = 0;

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const i1 = t * 3 + 1;
    const i2 = t * 3 + 2;
    _vA.fromBufferAttribute(pos, i0);
    _vB.fromBufferAttribute(pos, i1);
    _vC.fromBufferAttribute(pos, i2);
    _cb.subVectors(_vC, _vB);
    _ab.subVectors(_vA, _vB);
    _cb.cross(_ab);
    const len = _cb.length();
    triAreaNorm[t] = _cb.clone();
    const center = new THREE.Vector3().addVectors(_vA, _vB).add(_vC).multiplyScalar(1 / 3);
    triCenter[t] = center;
    meshCenter.addScaledVector(center, len);
    areaSum += len;

    const ks = [pKeys[i0], pKeys[i1], pKeys[i2]];
    for (let e = 0; e < 3; e++) {
      const a = ks[e];
      const b = ks[(e + 1) % 3];
      if (a === b) continue;
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      const dir = a < b ? 1 : -1;
      let list = edgeMap.get(key);
      if (!list) {
        list = [];
        edgeMap.set(key, list);
      }
      list.push({ t, dir });
    }
  }
  if (areaSum > 0) meshCenter.multiplyScalar(1 / areaSum);

  const adj: Array<Array<{ nt: number; flipRel: boolean }>> = Array.from(
    { length: triCount },
    () => [],
  );
  for (const list of edgeMap.values()) {
    if (list.length !== 2) continue;
    const [a, b] = list;
    const flipRel = a.dir === b.dir;
    adj[a.t].push({ nt: b.t, flipRel });
    adj[b.t].push({ nt: a.t, flipRel });
  }

  const visited = new Uint8Array(triCount);
  const flip = new Uint8Array(triCount);
  const queue = new Int32Array(triCount);
  for (let start = 0; start < triCount; start++) {
    if (visited[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    flip[start] = 0;
    const comp: number[] = [];
    while (head < tail) {
      const t = queue[head++];
      comp.push(t);
      for (const edge of adj[t]) {
        if (!visited[edge.nt]) {
          visited[edge.nt] = 1;
          flip[edge.nt] = edge.flipRel ? flip[t] ^ 1 : flip[t];
          queue[tail++] = edge.nt;
        }
      }
    }
    let outScore = 0;
    for (const t of comp) {
      const sign = flip[t] ? -1 : 1;
      _vA.subVectors(triCenter[t], meshCenter);
      outScore += sign * triAreaNorm[t].dot(_vA);
    }
    if (outScore < 0) {
      for (const t of comp) flip[t] ^= 1;
    }
  }

  for (let t = 0; t < triCount; t++) {
    if (!flip[t]) continue;
    for (const attrName of Object.keys(work.attributes)) {
      const attr = work.attributes[attrName];
      if (!attr || !('array' in attr) || !(attr.array instanceof Float32Array)) continue;
      const itemSize = attr.itemSize;
      const arr = attr.array;
      const p1 = (t * 3 + 1) * itemSize;
      const p2 = (t * 3 + 2) * itemSize;
      for (let k = 0; k < itemSize; k++) {
        const tmp = arr[p1 + k];
        arr[p1 + k] = arr[p2 + k];
        arr[p2 + k] = tmp;
      }
      attr.needsUpdate = true;
    }
  }

  const cosThresh = Math.cos((creaseDeg * Math.PI) / 180);
  const faceNormals = new Array<THREE.Vector3>(triCount);
  const posToTris = new Map<string, number[]>();
  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const i1 = t * 3 + 1;
    const i2 = t * 3 + 2;
    _vA.fromBufferAttribute(pos, i0);
    _vB.fromBufferAttribute(pos, i1);
    _vC.fromBufferAttribute(pos, i2);
    _cb.subVectors(_vC, _vB);
    _ab.subVectors(_vA, _vB);
    _cb.cross(_ab);
    faceNormals[t] = _cb.clone();
    for (const vi of [i0, i1, i2]) {
      const k = pKeys[vi];
      let list = posToTris.get(k);
      if (!list) {
        list = [];
        posToTris.set(k, list);
      }
      list.push(t);
    }
  }

  const outNormals = new Float32Array(pos.count * 3);
  const acc = new THREE.Vector3();
  const nRef = new THREE.Vector3();
  const nOther = new THREE.Vector3();

  for (let t = 0; t < triCount; t++) {
    nRef.copy(faceNormals[t]);
    const refLen = nRef.length();
    if (refLen > 1e-12) nRef.multiplyScalar(1 / refLen);
    for (let c = 0; c < 3; c++) {
      const vi = t * 3 + c;
      const tris = posToTris.get(pKeys[vi]) ?? [];
      acc.set(0, 0, 0);
      for (const nt of tris) {
        nOther.copy(faceNormals[nt]);
        const oLen = nOther.length();
        if (oLen < 1e-12) continue;
        if (refLen < 1e-12 || nRef.dot(nOther) / oLen >= cosThresh) {
          acc.add(faceNormals[nt]);
        }
      }
      if (acc.lengthSq() < 1e-12) acc.copy(nRef);
      if (acc.lengthSq() < 1e-12) acc.set(0, 1, 0);
      acc.normalize();
      outNormals[vi * 3] = acc.x;
      outNormals[vi * 3 + 1] = acc.y;
      outNormals[vi * 3 + 2] = acc.z;
    }
  }

  work.setAttribute('normal', new THREE.BufferAttribute(outNormals, 3));
  if (work.attributes.tangent) {
    work.deleteAttribute('tangent');
  }
  work.clearGroups();
  return work;
}

/**
 * Inspects baked right-handed car mesh geometry and repairs either:
 * 1) corrupted / scrambled vertex normals (common in ripped or poorly quantized car body GLBs), or
 * 2) triangles whose index winding opposes healthy vertex normals (which flips gl_FrontFacing normals under DoubleSide).
 * Returns `{ geometry, repaired }`. If `repaired` is true and a new BufferGeometry was allocated, caller owns it.
 */
export function repairCarGeometryNormalsAndWinding(geo: THREE.BufferGeometry): {
  geometry: THREE.BufferGeometry;
  repaired: boolean;
} {
  const diag = analyzeMeshNormalsAndWinding(geo);
  if (diag.needsFullNormalRepair) {
    return {
      geometry: unifyWindingAndComputeCreaseNormals(geo, 52),
      repaired: true,
    };
  }
  if (diag.needsWindingFlipOnly) {
    const out = geo.clone();
    if (out.index) {
      out.setIndex(out.index.clone());
    }
    flipTrianglesOpposingVertexNormals(out);
    return { geometry: out, repaired: true };
  }
  return { geometry: geo, repaired: false };
}
