import fs from 'node:fs';
import path from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { dedup, meshopt, prune } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { CAR_MODELS } from '../src/shared/carCatalog.ts';

const ROOT = process.cwd();
const ORIGINALS_DIR = path.join(ROOT, '.vehicle-pipeline', 'originals');
const PROCESSED_DIR = path.join(ROOT, '.vehicle-pipeline', 'processed');
const LOGS_DIR = path.join(ROOT, '.vehicle-pipeline', 'logs');
const METADATA_OUT = path.join(ROOT, 'src', 'shared', 'vehicleMetadata.ts');

fs.mkdirSync(PROCESSED_DIR, { recursive: true });
fs.mkdirSync(LOGS_DIR, { recursive: true });

const JUNK_MESH_RE =
  /(^|[_.\-\s])(bkgr|floor|flogo\d*|carshadow|shadow_plane|ground_plane|backdrop|lightflare\w*|generic_lightflares|lightglow\w*|wheel_blur|mclaren_f1gtr_wheel_blur|int_shild|int_shield)($|[_.\-\s])/i;

const WHEEL_SEMANTIC_RE =
  /(wheel|tire|tyre|rim|alloy|hub|disc|rotor|slick|sidewall|pirelli|michelin|goodyear|bridgestone|tread|spokes|whl|rueda|pneu|jante|felge|fl_w|fr_w|rl_w|rr_w|w_fl|w_fr|w_rl|w_rr|lf_wheel|rf_wheel|lr_wheel|rr_wheel)/i;
const TIRE_ONLY_RE = /(tire|tyre|rubber|tread|slick|sidewall|pirelli|michelin|goodyear|bridgestone|pneu)/i;
const RIM_ONLY_RE = /(rim|alloy|spokes|jante|felge|wheel_hub|wheel_center|hub)/i;
const CALIPER_ONLY_RE = /(caliper|brake_pad|brakepad|pinza|brembo)/i;
const SPOILER_RE = /(spoiler|rear_wing|rearwing|aileron|gt_wing|wing_rear|back_wing)/i;
const INTERIOR_RE =
  /(interior|cockpit|dash|dashboard|steering|seat|cabin|console|gauge|speedo|tach|pedal|rollcage|cage|halo|cinture|lcd_|driver|int_)/i;
const GLASS_RE = /(glass|window|windshield|windscreen|visor|vitre|wind_shield|clear_glass)/i;
const HEADLIGHT_RE = /(headlight|head_light|front_light|hl_|farol|phare|drl|frontlamp|headlamp)/i;
const TAILLIGHT_RE = /(taillight|tail_light|brake_light|rear_light|tl_|stoplight|rearlamp|taillamp)/i;
const BODY_PAINT_RE =
  /(paint|carpaint|car_paint|body_paint|livery|carpnt|rb_paint|mclaren_paint|redbull_paint|ferrari_paint|mercedes_paint|shell|exterior_body|bodywork|main_body|body_color|primary_paint|coat|lacquer|chassis_paint|fender|hood|bonnet|door|roof)/i;
const SECONDARY_TRIM_RE =
  /(carbon|cf_|diffuser|splitter|skirt|trim|plastic|matte_black|grill|grille|vent|mesh|exhaust|underbody|floor_pan|chassis_dark)/i;
const STEERING_WHEEL_RE = /(steeringwheel|steering_wheel|mcl39_sw|sw_decals|volant)/i;

// --- Compact 4x4 Column-Major Matrix Helpers ---
function mat4Identity() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}
function mat4Multiply(a, b) {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}
function mat4FromTRS(t, q, s) {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const [sx, sy, sz] = s;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    t[0], t[1], t[2], 1,
  ];
}
function mat4RotY(rad) {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
}
function mat4Translate(tx, ty, tz) {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, tx, ty, tz, 1];
}
function mat4Scale(s) {
  return [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];
}
function mat4Det3(m) {
  return (
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[4] * (m[1] * m[10] - m[2] * m[9]) +
    m[8] * (m[1] * m[6] - m[2] * m[5])
  );
}
function mat3NormalMatrix(m) {
  // Inverse transpose of upper-left 3x3
  const a00 = m[0], a01 = m[1], a02 = m[2];
  const a10 = m[4], a11 = m[5], a12 = m[6];
  const a20 = m[8], a21 = m[9], a22 = m[10];
  const b01 = a22 * a11 - a12 * a21;
  const b11 = -a22 * a10 + a12 * a20;
  const b21 = a21 * a10 - a11 * a20;
  let det = a00 * b01 + a01 * b11 + a02 * b21;
  if (Math.abs(det) < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  det = 1 / det;
  // Transpose of inverse (column-major -> row-major cancels cleanly for vec3 multiply)
  return [
    b01 * det, (-a22 * a01 + a02 * a21) * det, (a12 * a01 - a02 * a11) * det,
    b11 * det, (a22 * a00 - a02 * a20) * det, (-a12 * a00 + a02 * a10) * det,
    b21 * det, (-a21 * a00 + a01 * a20) * det, (a11 * a00 - a01 * a10) * det,
  ];
}
function transformPoint(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}
function transformNormal(n3, x, y, z) {
  // n3 is inverse-transpose stored row-wise for column-major mat4
  const nx = n3[0] * x + n3[1] * y + n3[2] * z;
  const ny = n3[3] * x + n3[4] * y + n3[5] * z;
  const nz = n3[6] * x + n3[7] * y + n3[8] * z;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-8) return [0, 1, 0];
  return [nx / len, ny / len, nz / len];
}

function makeBox() {
  return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
}
function expandBox(b, x, y, z) {
  if (x < b.min[0]) b.min[0] = x;
  if (y < b.min[1]) b.min[1] = y;
  if (z < b.min[2]) b.min[2] = z;
  if (x > b.max[0]) b.max[0] = x;
  if (y > b.max[1]) b.max[1] = y;
  if (z > b.max[2]) b.max[2] = z;
}
function unionBox(a, b) {
  if (!Number.isFinite(b.min[0])) return;
  expandBox(a, b.min[0], b.min[1], b.min[2]);
  expandBox(a, b.max[0], b.max[1], b.max[2]);
}
function boxSize(b) {
  if (!Number.isFinite(b.min[0])) return [0, 0, 0];
  return [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
}
function boxCenter(b) {
  if (!Number.isFinite(b.min[0])) return [0, 0, 0];
  return [(b.min[0] + b.max[0]) * 0.5, (b.min[1] + b.max[1]) * 0.5, (b.min[2] + b.max[2]) * 0.5];
}
function round3(n) {
  return Number(n.toFixed(3));
}

function classifyMaterialRole(mat, meshHint = '') {
  const name = mat ? mat.getName() || '' : '';
  const combined = `${name} ${meshHint}`.toLowerCase();
  const alphaMode = mat ? mat.getAlphaMode() : 'OPAQUE';
  const baseColor = mat ? mat.getBaseColorFactor() : [1, 1, 1, 1];
  const opacity = baseColor[3] ?? 1;

  if (GLASS_RE.test(combined) || alphaMode === 'BLEND' || opacity < 0.85) return 'glass';
  if (HEADLIGHT_RE.test(combined)) return 'headlight';
  if (TAILLIGHT_RE.test(combined)) return 'taillight';
  if (CALIPER_ONLY_RE.test(combined)) return 'caliper';
  if (STEERING_WHEEL_RE.test(combined)) return 'interior';
  if (TIRE_ONLY_RE.test(combined)) return 'tire';
  if (RIM_ONLY_RE.test(combined)) return 'rim';
  if (INTERIOR_RE.test(combined)) return 'interior';
  if (SECONDARY_TRIM_RE.test(combined)) return 'secondary_trim';
  if (BODY_PAINT_RE.test(combined)) return 'body_paint';
  return 'other';
}

/**
 * Extracts baked, non-indexed-or-indexed triangle soup in normalized vehicle coordinates
 * from a glTF Primitive, preserving all standard vertex attributes.
 */
function extractNormalizedPrimitiveData(prim, fullMat) {
  const posAcc = prim.getAttribute('POSITION');
  if (!posAcc || posAcc.getCount() === 0) return null;
  const vCount = posAcc.getCount();
  const normAcc = prim.getAttribute('NORMAL');
  const uv0Acc = prim.getAttribute('TEXCOORD_0');
  const uv1Acc = prim.getAttribute('TEXCOORD_1');
  const colAcc = prim.getAttribute('COLOR_0');
  const idxAcc = prim.getIndices();

  const flipWinding = mat4Det3(fullMat) < 0;
  const nMat = mat3NormalMatrix(fullMat);

  const positions = new Float32Array(vCount * 3);
  const normals = normAcc ? new Float32Array(vCount * 3) : null;
  const uv0 = uv0Acc ? new Float32Array(vCount * 2) : null;
  const uv1 = uv1Acc ? new Float32Array(vCount * 2) : null;
  const colSize = colAcc ? colAcc.getElementSize() : 0;
  const colors = colAcc ? new Float32Array(vCount * colSize) : null;

  const tmp3 = [0, 0, 0];
  const tmp2 = [0, 0];
  const tmp4 = [0, 0, 0, 1];
  const box = makeBox();

  for (let i = 0; i < vCount; i++) {
    posAcc.getElement(i, tmp3);
    const p = transformPoint(fullMat, tmp3[0], tmp3[1], tmp3[2]);
    positions[i * 3] = p[0];
    positions[i * 3 + 1] = p[1];
    positions[i * 3 + 2] = p[2];
    expandBox(box, p[0], p[1], p[2]);

    if (normals && normAcc) {
      normAcc.getElement(i, tmp3);
      const n = transformNormal(nMat, tmp3[0], tmp3[1], tmp3[2]);
      normals[i * 3] = n[0];
      normals[i * 3 + 1] = n[1];
      normals[i * 3 + 2] = n[2];
    }
    if (uv0 && uv0Acc) {
      uv0Acc.getElement(i, tmp2);
      uv0[i * 2] = tmp2[0];
      uv0[i * 2 + 1] = tmp2[1];
    }
    if (uv1 && uv1Acc) {
      uv1Acc.getElement(i, tmp2);
      uv1[i * 2] = tmp2[0];
      uv1[i * 2 + 1] = tmp2[1];
    }
    if (colors && colAcc) {
      colAcc.getElement(i, tmp4);
      for (let k = 0; k < colSize; k++) colors[i * colSize + k] = tmp4[k];
    }
  }

  let indices;
  if (idxAcc) {
    const raw = idxAcc.getArray();
    indices = new Uint32Array(raw.length);
    for (let i = 0; i + 2 < raw.length; i += 3) {
      indices[i] = raw[i];
      indices[i + 1] = flipWinding ? raw[i + 2] : raw[i + 1];
      indices[i + 2] = flipWinding ? raw[i + 1] : raw[i + 2];
    }
  } else {
    indices = new Uint32Array(vCount);
    for (let i = 0; i + 2 < vCount; i += 3) {
      indices[i] = i;
      indices[i + 1] = flipWinding ? i + 2 : i + 1;
      indices[i + 2] = flipWinding ? i + 1 : i + 2;
    }
  }

  return {
    positions,
    normals,
    uv0,
    uv1,
    colors,
    colSize,
    indices,
    box,
    material: prim.getMaterial(),
  };
}

/**
 * Builds a subset glTF Primitive from selected triangle indices, shifting vertices by (-ox, -oy, -oz).
 */
function buildSubPrimitive(doc, buffer, data, triStartList, offset = [0, 0, 0]) {
  if (triStartList.length === 0) return null;

  const vertRemap = new Map();
  const newIndices = new Uint32Array(triStartList.length * 3);
  let nextIdx = 0;

  for (let t = 0; t < triStartList.length; t++) {
    const base = triStartList[t];
    for (let k = 0; k < 3; k++) {
      const oldV = data.indices[base + k];
      let mapped = vertRemap.get(oldV);
      if (mapped === undefined) {
        mapped = nextIdx++;
        vertRemap.set(oldV, mapped);
      }
      newIndices[t * 3 + k] = mapped;
    }
  }

  const posArr = new Float32Array(nextIdx * 3);
  const normArr = data.normals ? new Float32Array(nextIdx * 3) : null;
  const uv0Arr = data.uv0 ? new Float32Array(nextIdx * 2) : null;
  const uv1Arr = data.uv1 ? new Float32Array(nextIdx * 2) : null;
  const colArr = data.colors ? new Float32Array(nextIdx * data.colSize) : null;

  for (const [oldV, newV] of vertRemap.entries()) {
    posArr[newV * 3] = data.positions[oldV * 3] - offset[0];
    posArr[newV * 3 + 1] = data.positions[oldV * 3 + 1] - offset[1];
    posArr[newV * 3 + 2] = data.positions[oldV * 3 + 2] - offset[2];
    if (normArr && data.normals) {
      normArr[newV * 3] = data.normals[oldV * 3];
      normArr[newV * 3 + 1] = data.normals[oldV * 3 + 1];
      normArr[newV * 3 + 2] = data.normals[oldV * 3 + 2];
    }
    if (uv0Arr && data.uv0) {
      uv0Arr[newV * 2] = data.uv0[oldV * 2];
      uv0Arr[newV * 2 + 1] = data.uv0[oldV * 2 + 1];
    }
    if (uv1Arr && data.uv1) {
      uv1Arr[newV * 2] = data.uv1[oldV * 2];
      uv1Arr[newV * 2 + 1] = data.uv1[oldV * 2 + 1];
    }
    if (colArr && data.colors) {
      for (let k = 0; k < data.colSize; k++) {
        colArr[newV * data.colSize + k] = data.colors[oldV * data.colSize + k];
      }
    }
  }

  const prim = doc.createPrimitive();
  const useUint16 = nextIdx <= 65535;
  const idxArr = useUint16 ? new Uint16Array(newIndices) : newIndices;
  prim.setIndices(doc.createAccessor().setType('SCALAR').setArray(idxArr).setBuffer(buffer));
  prim.setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(posArr).setBuffer(buffer));
  if (normArr) {
    prim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(normArr).setBuffer(buffer));
  }
  if (uv0Arr) {
    prim.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(uv0Arr).setBuffer(buffer));
  }
  if (uv1Arr) {
    prim.setAttribute('TEXCOORD_1', doc.createAccessor().setType('VEC2').setArray(uv1Arr).setBuffer(buffer));
  }
  if (colArr) {
    prim.setAttribute(
      'COLOR_0',
      doc
        .createAccessor()
        .setType(data.colSize === 4 ? 'VEC4' : 'VEC3')
        .setArray(colArr)
        .setBuffer(buffer),
    );
  }
  if (data.material) prim.setMaterial(data.material);
  return prim;
}

/**
 * Finds 4 wheel hubs using semantic wheel candidates first, then geometric ground-contact
 * cylindrical clusters (so even cars with generic material names like audi_r8_lms_2020 work!).
 */
function detectWheelHubs(entries, normSize) {
  const halfW = normSize[0] * 0.5;
  const halfL = normSize[2] * 0.5;

  function accumulateQuadrants(filterFn, includeAllWheelTris) {
    const qBoxes = { FL: makeBox(), FR: makeBox(), RL: makeBox(), RR: makeBox() };
    const qCounts = { FL: 0, FR: 0, RL: 0, RR: 0 };

    for (const e of entries) {
      if (!filterFn(e)) continue;
      const d = e.data;
      const s = boxSize(d.box);
      const c = boxCenter(d.box);
      // Skip giant full-body meshes unless we're specifically doing vertex-level filtering on semantic wheel meshes
      if (!includeAllWheelTris && s[2] > normSize[2] * 0.85 && s[1] > normSize[1] * 0.72) continue;

      for (let i = 0; i < d.indices.length; i += 3) {
        const i0 = d.indices[i] * 3;
        const i1 = d.indices[i + 1] * 3;
        const i2 = d.indices[i + 2] * 3;
        const cx = (d.positions[i0] + d.positions[i1] + d.positions[i2]) / 3;
        const cy = (d.positions[i0 + 1] + d.positions[i1 + 1] + d.positions[i2 + 1]) / 3;
        const cz = (d.positions[i0 + 2] + d.positions[i1 + 2] + d.positions[i2 + 2]) / 3;

        if (Math.abs(cx) < halfW * 0.42 || Math.abs(cz) < halfL * 0.30 || cy > 0.96 || cy < -0.04) {
          continue;
        }
        const q = `${cz >= 0 ? 'F' : 'R'}${cx >= 0 ? 'L' : 'R'}`;
        expandBox(qBoxes[q], d.positions[i0], d.positions[i0 + 1], d.positions[i0 + 2]);
        expandBox(qBoxes[q], d.positions[i1], d.positions[i1 + 1], d.positions[i1 + 2]);
        expandBox(qBoxes[q], d.positions[i2], d.positions[i2 + 1], d.positions[i2 + 2]);
        qCounts[q] += 1;
      }
    }

    return { qBoxes, qCounts };
  }

  function validateHubs(qBoxes, qCounts) {
    const keys = ['FL', 'FR', 'RL', 'RR'];
    for (const k of keys) {
      if (qCounts[k] < 12) return null;
    }
    const hubs = {};
    for (const k of keys) {
      const s = boxSize(qBoxes[k]);
      const c = boxCenter(qBoxes[k]);
      const radiusY = s[1] * 0.5;
      const radiusZ = s[2] * 0.5;
      const radius = (radiusY + radiusZ) * 0.5;
      const aspect = radiusY / Math.max(radiusZ, 0.001);
      if (radius < 0.21 || radius > 0.50) return null;
      if (aspect < 0.72 || aspect > 1.35) return null;
      if (s[0] > radius * 2.25) return null;
      hubs[k] = {
        center: [c[0], c[1], c[2]],
        radius,
        width: Math.max(0.16, Math.min(0.48, s[0])),
        box: qBoxes[k],
      };
    }

    // Symmetry & wheelbase sanity checks
    const frontTrack = Math.abs(hubs.FL.center[0] - hubs.FR.center[0]);
    const rearTrack = Math.abs(hubs.RL.center[0] - hubs.RR.center[0]);
    const wheelbase =
      (hubs.FL.center[2] + hubs.FR.center[2]) * 0.5 -
      (hubs.RL.center[2] + hubs.RR.center[2]) * 0.5;

    if (wheelbase < 1.8 || wheelbase > 3.8) return null;
    if (frontTrack < 1.0 || rearTrack < 1.0) return null;
    if (Math.abs(hubs.FL.center[0] + hubs.FR.center[0]) > 0.28) return null;
    if (Math.abs(hubs.RL.center[0] + hubs.RR.center[0]) > 0.28) return null;
    if (Math.abs(hubs.FL.center[1] - hubs.FR.center[1]) > 0.17) return null;
    if (Math.abs(hubs.RL.center[1] - hubs.RR.center[1]) > 0.17) return null;

    // Symmetrize axle centers cleanly so wheels rotate without wobble
    const frontX = (Math.abs(hubs.FL.center[0]) + Math.abs(hubs.FR.center[0])) * 0.5;
    const rearX = (Math.abs(hubs.RL.center[0]) + Math.abs(hubs.RR.center[0])) * 0.5;
    const frontZ = (hubs.FL.center[2] + hubs.FR.center[2]) * 0.5;
    const rearZ = (hubs.RL.center[2] + hubs.RR.center[2]) * 0.5;
    const frontY = (hubs.FL.center[1] + hubs.FR.center[1]) * 0.5;
    const rearY = (hubs.RL.center[1] + hubs.RR.center[1]) * 0.5;
    const frontR = (hubs.FL.radius + hubs.FR.radius) * 0.5;
    const rearR = (hubs.RL.radius + hubs.RR.radius) * 0.5;
    const frontW = (hubs.FL.width + hubs.FR.width) * 0.5;
    const rearW = (hubs.RL.width + hubs.RR.width) * 0.5;

    return {
      FL: { center: [frontX, frontY, frontZ], radius: frontR, width: frontW },
      FR: { center: [-frontX, frontY, frontZ], radius: frontR, width: frontW },
      RL: { center: [rearX, rearY, rearZ], radius: rearR, width: rearW },
      RR: { center: [-rearX, rearY, rearZ], radius: rearR, width: rearW },
      wheelbase,
      trackWidth: (frontTrack + rearTrack) * 0.5,
      avgRadius: (frontR + rearR) * 0.5,
    };
  }

  // Pass 1: Tire/sidewall semantic meshes (most accurate outer tire radius!)
  const tirePass = accumulateQuadrants(
    (e) =>
      !e.isCaliper &&
      !e.isSteeringWheel &&
      (e.matRole === 'tire' || TIRE_ONLY_RE.test(e.combined)),
    true,
  );
  let hubs = validateHubs(tirePass.qBoxes, tirePass.qCounts);
  if (hubs) return { hubs, method: 'semantic_tire' };

  // Pass 2: Broad wheel/rim/tire/hub semantic meshes
  const broadPass = accumulateQuadrants(
    (e) =>
      !e.isCaliper &&
      !e.isSteeringWheel &&
      (e.matRole === 'tire' || e.matRole === 'rim' || WHEEL_SEMANTIC_RE.test(e.combined)),
    true,
  );
  hubs = validateHubs(broadPass.qBoxes, broadPass.qCounts);
  if (hubs) {
    // If only inner rims were named (radius < 0.27), expand search envelope slightly to include co-located unnamed rubber tire
    if (hubs.avgRadius < 0.27) {
      for (const q of ['FL', 'FR', 'RL', 'RR']) {
        hubs[q].radius = Math.min(0.36, hubs[q].radius * 1.32);
        hubs[q].width = Math.max(hubs[q].width, 0.28);
      }
      hubs.avgRadius = (hubs.FL.radius + hubs.RL.radius) * 0.5;
    }
    return { hubs, method: 'semantic_wheel' };
  }

  // Pass 3: Pure geometric wheel-well circular cluster detection (for generic-named exports like audi_r8_lms_2020)
  const geoPass = accumulateQuadrants((e) => {
    if (e.isCaliper || e.isSteeringWheel) return false;
    const s = boxSize(e.data.box);
    const c = boxCenter(e.data.box);
    // Single-corner wheel-sized mesh OR 4-corner wheel-well height mesh touching the ground
    const isSingleWheel =
      s[0] < 0.65 &&
      s[1] > 0.35 &&
      s[1] < 0.95 &&
      s[2] > 0.35 &&
      s[2] < 0.95 &&
      Math.abs(s[1] - s[2]) / Math.max(s[1], s[2]) < 0.22 &&
      Math.abs(c[0]) > halfW * 0.45 &&
      Math.abs(c[2]) > halfL * 0.32 &&
      e.data.box.min[1] < 0.14;
    const isMultiWheelLayer =
      e.data.box.min[1] < 0.08 &&
      e.data.box.max[1] < 0.88 &&
      s[1] > 0.38 &&
      s[1] < 0.88;
    return isSingleWheel || isMultiWheelLayer;
  }, false);
  hubs = validateHubs(geoPass.qBoxes, geoPass.qCounts);
  if (hubs) return { hubs, method: 'geometric_wheel_well' };

  return { hubs: null, method: 'none' };
}

/**
 * Classifies whether a triangle centroid belongs cleanly inside one of the 4 wheel cylinders.
 */
function findWheelCylinderForTriangle(d, triBase, hubs, marginScale = 1.12) {
  const i0 = d.indices[triBase] * 3;
  const i1 = d.indices[triBase + 1] * 3;
  const i2 = d.indices[triBase + 2] * 3;
  const cx = (d.positions[i0] + d.positions[i1] + d.positions[i2]) / 3;
  const cy = (d.positions[i0 + 1] + d.positions[i1 + 1] + d.positions[i2 + 1]) / 3;
  const cz = (d.positions[i0 + 2] + d.positions[i1 + 2] + d.positions[i2 + 2]) / 3;

  for (const q of ['FL', 'FR', 'RL', 'RR']) {
    const h = hubs[q];
    const dy = cy - h.center[1];
    const dz = cz - h.center[2];
    const radial = Math.hypot(dy, dz);
    const dx = Math.abs(cx - h.center[0]);
    if (radial <= h.radius * marginScale && dx <= Math.max(h.width * 0.72, 0.24)) {
      return q;
    }
  }
  return null;
}

async function processVehicle(io, spec) {
  const fileName = path.basename(spec.file);
  const srcPath = path.join(ORIGINALS_DIR, fileName);
  const dstPath = path.join(PROCESSED_DIR, fileName);

  const srcBytes = fs.statSync(srcPath).size;
  const srcDoc = await io.read(srcPath);
  const srcRoot = srcDoc.getRoot();
  const srcScene = srcRoot.listScenes()[0];

  // 1. Collect all primitives with world matrices
  const rawEntries = [];
  function visit(node, parentMat, pathNames) {
    const localMat = mat4FromTRS(node.getTranslation(), node.getRotation(), node.getScale());
    const worldMat = mat4Multiply(parentMat, localMat);
    const nodeName = node.getName() || '';
    const nextPath = nodeName ? [...pathNames, nodeName] : pathNames;
    const mesh = node.getMesh();
    if (mesh) {
      const meshName = mesh.getName() || '';
      for (const prim of mesh.listPrimitives()) {
        const pos = prim.getAttribute('POSITION');
        if (!pos || pos.getCount() === 0) continue;
        const mat = prim.getMaterial();
        const matName = mat ? mat.getName() || '' : '';
        const combined = `${nextPath.join(' ')} ${meshName} ${matName}`;
        const alpha = mat ? (mat.getBaseColorFactor()[3] ?? 1) : 1;
        const isJunk =
          alpha <= 0.02 ||
          /^(bkgr|floor|flogo|carshadow|ground|backdrop)/i.test(matName.trim()) ||
          (JUNK_MESH_RE.test(combined) && !/cockpit_glow/i.test(combined));
        if (isJunk) continue;
        rawEntries.push({
          nodeName,
          meshName,
          matName,
          combined,
          worldMat,
          prim,
          matRole: classifyMaterialRole(mat, `${nodeName} ${meshName}`),
          isCaliper: CALIPER_ONLY_RE.test(combined),
          isSteeringWheel: STEERING_WHEEL_RE.test(combined),
          isSpoiler: SPOILER_RE.test(combined),
        });
      }
    }
    for (const child of node.listChildren()) {
      visit(child, worldMat, nextPath);
    }
  }
  if (srcScene) {
    for (const child of srcScene.listChildren()) visit(child, mat4Identity(), []);
  }

  // 2. Compute canonical orientation (+Z forward, +Y up, centered XZ, minY=0, fit 4.6 x 2.08m)
  const preRot = spec.yawOffset ? mat4RotY(spec.yawOffset) : mat4Identity();
  const preBox = makeBox();
  for (const e of rawEntries) {
    const pos = e.prim.getAttribute('POSITION');
    const m = mat4Multiply(preRot, e.worldMat);
    const b = makeBox();
    const tmp = [0, 0, 0];
    for (let i = 0; i < pos.getCount(); i++) {
      pos.getElement(i, tmp);
      const p = transformPoint(m, tmp[0], tmp[1], tmp[2]);
      expandBox(b, p[0], p[1], p[2]);
    }
    const s = boxSize(b);
    if (s[1] < 0.03 && Math.max(s[0], s[2]) > 8) {
      e.stripFloor = true;
      continue;
    }
    unionBox(preBox, b);
  }
  const preSize = boxSize(preBox);
  const extraYaw = preSize[0] > preSize[2] * 1.25 ? Math.PI * 0.5 : 0;
  const totalYaw = (spec.yawOffset ?? 0) + extraYaw;
  const rotMat = totalYaw !== 0 ? mat4RotY(totalYaw) : mat4Identity();

  const alignedBox = makeBox();
  const activeEntries = rawEntries.filter((e) => !e.stripFloor);
  for (const e of activeEntries) {
    const pos = e.prim.getAttribute('POSITION');
    const m = mat4Multiply(rotMat, e.worldMat);
    const tmp = [0, 0, 0];
    for (let i = 0; i < pos.getCount(); i++) {
      pos.getElement(i, tmp);
      const p = transformPoint(m, tmp[0], tmp[1], tmp[2]);
      expandBox(alignedBox, p[0], p[1], p[2]);
    }
  }
  const alignedSize = boxSize(alignedBox);
  const alignedCenter = boxCenter(alignedBox);
  const normScale = Math.min(
    4.6 / Math.max(alignedSize[2], 0.001),
    2.08 / Math.max(alignedSize[0], 0.001),
  );

  // Build single composite normalization matrix: scale * translate(-cx, -minY, -cz) * rotMat * worldMat
  const postMat = mat4Multiply(
    mat4Scale(normScale),
    mat4Multiply(mat4Translate(-alignedCenter[0], -alignedBox.min[1], -alignedCenter[2]), rotMat),
  );

  // Extract baked normalized geometry for every active primitive
  const normEntries = [];
  const normCarBox = makeBox();
  for (const e of activeEntries) {
    const fullMat = mat4Multiply(postMat, e.worldMat);
    const data = extractNormalizedPrimitiveData(e.prim, fullMat);
    if (!data) continue;
    unionBox(normCarBox, data.box);
    normEntries.push({ ...e, data });
  }
  const normSize = boxSize(normCarBox);

  // 3. Detect 4 wheel hubs cleanly
  const wheelDet = detectWheelHubs(normEntries, normSize);
  const wheelRigged = Boolean(wheelDet.hubs);

  // 4. Identify primary body paint materials (for models with generic material names, find largest exterior body material)
  const hasExplicitPaint = normEntries.some((e) => e.matRole === 'body_paint');
  if (!hasExplicitPaint) {
    const matAreaScore = new Map();
    for (const e of normEntries) {
      if (!e.data.material) continue;
      if (
        e.matRole === 'glass' ||
        e.matRole === 'tire' ||
        e.matRole === 'rim' ||
        e.matRole === 'interior' ||
        e.matRole === 'headlight' ||
        e.matRole === 'taillight'
      ) {
        continue;
      }
      const s = boxSize(e.data.box);
      const span = s[0] + s[1] + s[2];
      // Exterior body panels tend to span a large fraction of the car length/height
      const score = span * Math.sqrt(e.data.indices.length / 3);
      matAreaScore.set(e.data.material, (matAreaScore.get(e.data.material) ?? 0) + score);
    }
    let bestMat = null;
    let bestScore = 0;
    for (const [m, sc] of matAreaScore.entries()) {
      if (sc > bestScore) {
        bestScore = sc;
        bestMat = m;
      }
    }
    if (bestMat) {
      for (const e of normEntries) {
        if (e.data.material === bestMat) e.matRole = 'body_paint';
      }
    }
  }

  // 5. Partition triangles cleanly into standardized nodes (strictly non-destructive!)
  const wheelTris = { FL: [], FR: [], RL: [], RR: [] };
  const caliperTris = { FL: [], FR: [], RL: [], RR: [] };
  const bodyTris = [];
  const interiorTris = [];
  const spoilerTris = [];
  const chassisTris = [];

  let splitWheelTriTotal = 0;

  for (const e of normEntries) {
    const d = e.data;
    const totalTris = d.indices.length / 3;
    const allTriStarts = [];
    for (let t = 0; t < totalTris; t++) allTriStarts.push(t * 3);

    if (wheelRigged && wheelDet.hubs) {
      const isWheelSemantic =
        e.matRole === 'tire' ||
        e.matRole === 'rim' ||
        (!e.isCaliper && !e.isSteeringWheel && WHEEL_SEMANTIC_RE.test(e.combined));
      const isGeomWheelCandidate =
        !e.isCaliper &&
        !e.isSteeringWheel &&
        e.matRole !== 'body_paint' &&
        e.matRole !== 'glass' &&
        e.matRole !== 'interior' &&
        d.box.min[1] < 0.14 &&
        d.box.max[1] < 0.94;

      if (e.isCaliper) {
        // Assign front calipers to steering pivots so they turn with the wheel without spinning!
        const buckets = { FL: [], FR: [], RL: [], RR: [], rest: [] };
        for (const base of allTriStarts) {
          const q = findWheelCylinderForTriangle(d, base, wheelDet.hubs, 1.15);
          if (q) buckets[q].push(base);
          else buckets.rest.push(base);
        }
        for (const q of ['FL', 'FR', 'RL', 'RR']) {
          if (buckets[q].length > 0) caliperTris[q].push({ entry: e, tris: buckets[q] });
        }
        if (buckets.rest.length > 0) chassisTris.push({ entry: e, tris: buckets.rest });
        continue;
      }

      if (isWheelSemantic || isGeomWheelCandidate) {
        const buckets = { FL: [], FR: [], RL: [], RR: [], rest: [] };
        for (const base of allTriStarts) {
          const q = findWheelCylinderForTriangle(d, base, wheelDet.hubs, 1.18);
          if (q) buckets[q].push(base);
          else buckets.rest.push(base);
        }
        const matched =
          buckets.FL.length + buckets.FR.length + buckets.RL.length + buckets.RR.length;
        const requiredRatio = isWheelSemantic ? 0.01 : wheelDet.method === 'geometric_wheel_well' ? 0.85 : 0.92;
        if (matched > 0 && matched / totalTris >= requiredRatio) {
          splitWheelTriTotal += matched;
          for (const q of ['FL', 'FR', 'RL', 'RR']) {
            if (buckets[q].length > 0) wheelTris[q].push({ entry: e, tris: buckets[q] });
          }
          if (buckets.rest.length > 0) chassisTris.push({ entry: e, tris: buckets.rest });
          continue;
        }
      }
    }

    // Non-wheel assignment
    if (e.isSpoiler && !e.isSteeringWheel && d.box.max[2] < -0.6) {
      spoilerTris.push({ entry: e, tris: allTriStarts });
    } else if (e.matRole === 'interior' || e.isSteeringWheel) {
      interiorTris.push({ entry: e, tris: allTriStarts });
    } else if (e.matRole === 'body_paint') {
      bodyTris.push({ entry: e, tris: allTriStarts });
    } else {
      chassisTris.push({ entry: e, tris: allTriStarts });
    }
  }

  // Verify every wheel quadrant actually received triangles when wheelRigged is true
  const verifiedWheelRigged =
    wheelRigged &&
    ['FL', 'FR', 'RL', 'RR'].every(
      (q) => wheelTris[q].reduce((sum, item) => sum + item.tris.length, 0) >= 8,
    );

  // If wheel verification failed on any quadrant, safely merge wheel tris back into chassis (non-destructive fallback!)
  if (wheelRigged && !verifiedWheelRigged) {
    for (const q of ['FL', 'FR', 'RL', 'RR']) {
      for (const item of wheelTris[q]) chassisTris.push(item);
      for (const item of caliperTris[q]) chassisTris.push(item);
      wheelTris[q] = [];
      caliperTris[q] = [];
    }
  }

  // 6. Rebuild clean standardized glTF scene inside srcDoc (preserving every Material & Texture untouched!)
  const mainBuffer = srcRoot.listBuffers()[0] ?? srcDoc.createBuffer();

  // Tag every material's extras with its semantic role (preserving textures & PBR maps)
  const matRolesUsed = new Set();
  for (const e of normEntries) {
    if (!e.data.material) continue;
    const mat = e.data.material;
    const prev = mat.getExtras() || {};
    // Prefer specific role over 'other'
    if (!prev.tdRole || prev.tdRole === 'other') {
      mat.setExtras({ ...prev, tdRole: e.matRole });
    }
    matRolesUsed.add(e.matRole);
  }

  // Clear old scene hierarchy and meshes (materials & textures stay intact!)
  for (const sc of srcRoot.listScenes()) sc.dispose();
  for (const n of srcRoot.listNodes()) n.dispose();
  for (const m of srcRoot.listMeshes()) m.dispose();

  const newScene = srcDoc.createScene('Scene');
  const carRoot = srcDoc.createNode('Car_Root');
  newScene.addChild(carRoot);

  function addMeshNode(parent, name, items, offset = [0, 0, 0], extras = undefined) {
    if (!items || items.length === 0) return null;
    const mesh = srcDoc.createMesh(name);
    let primCount = 0;
    for (const item of items) {
      const prim = buildSubPrimitive(srcDoc, mainBuffer, item.entry.data, item.tris, offset);
      if (prim) {
        mesh.addPrimitive(prim);
        primCount += 1;
      }
    }
    if (primCount === 0) {
      mesh.dispose();
      return null;
    }
    const node = srcDoc.createNode(name).setMesh(mesh);
    if (extras) node.setExtras(extras);
    parent.addChild(node);
    return node;
  }

  addMeshNode(carRoot, 'Chassis', chassisTris);
  addMeshNode(carRoot, 'Body', bodyTris, [0, 0, 0], { tdPart: 'body' });
  addMeshNode(carRoot, 'Interior', interiorTris, [0, 0, 0], { tdPart: 'interior' });
  const hasStockSpoiler = spoilerTris.length > 0;
  addMeshNode(carRoot, 'Aero_Spoiler_Stock', spoilerTris, [0, 0, 0], { tdPart: 'stock_spoiler' });

  const finalHubs = verifiedWheelRigged && wheelDet.hubs ? wheelDet.hubs : null;
  if (finalHubs) {
    // Front Left Steering Pivot -> Front Left Wheel (clean spin pivot) -> Front_Left_Wheel_Mesh
    const flPivot = srcDoc
      .createNode('Front_Left_Steering_Pivot')
      .setTranslation(finalHubs.FL.center);
    carRoot.addChild(flPivot);
    const flSpin = srcDoc.createNode('Front_Left_Wheel').setExtras({
      tdWheel: 'FL',
      radius: round3(finalHubs.FL.radius),
      width: round3(finalHubs.FL.width),
    });
    flPivot.addChild(flSpin);
    addMeshNode(flSpin, 'Front_Left_Wheel_Mesh', wheelTris.FL, finalHubs.FL.center, {
      tdWheelMesh: 'FL',
    });
    addMeshNode(flPivot, 'Front_Left_Caliper', caliperTris.FL, finalHubs.FL.center, {
      tdPart: 'caliper',
    });

    // Front Right Steering Pivot -> Front Right Wheel (clean spin pivot) -> Front_Right_Wheel_Mesh
    const frPivot = srcDoc
      .createNode('Front_Right_Steering_Pivot')
      .setTranslation(finalHubs.FR.center);
    carRoot.addChild(frPivot);
    const frSpin = srcDoc.createNode('Front_Right_Wheel').setExtras({
      tdWheel: 'FR',
      radius: round3(finalHubs.FR.radius),
      width: round3(finalHubs.FR.width),
    });
    frPivot.addChild(frSpin);
    addMeshNode(frSpin, 'Front_Right_Wheel_Mesh', wheelTris.FR, finalHubs.FR.center, {
      tdWheelMesh: 'FR',
    });
    addMeshNode(frPivot, 'Front_Right_Caliper', caliperTris.FR, finalHubs.FR.center, {
      tdPart: 'caliper',
    });

    // Rear Left Wheel (clean spin pivot at RL hub) -> Rear_Left_Wheel_Mesh
    const rlSpin = srcDoc
      .createNode('Rear_Left_Wheel')
      .setTranslation(finalHubs.RL.center)
      .setExtras({
        tdWheel: 'RL',
        radius: round3(finalHubs.RL.radius),
        width: round3(finalHubs.RL.width),
      });
    carRoot.addChild(rlSpin);
    addMeshNode(rlSpin, 'Rear_Left_Wheel_Mesh', wheelTris.RL, finalHubs.RL.center, {
      tdWheelMesh: 'RL',
    });
    if (caliperTris.RL.length > 0) {
      const rlCal = addMeshNode(carRoot, 'Rear_Left_Caliper', caliperTris.RL, finalHubs.RL.center, {
        tdPart: 'caliper',
      });
      if (rlCal) rlCal.setTranslation(finalHubs.RL.center);
    }

    // Rear Right Wheel (clean spin pivot at RR hub) -> Rear_Right_Wheel_Mesh
    const rrSpin = srcDoc
      .createNode('Rear_Right_Wheel')
      .setTranslation(finalHubs.RR.center)
      .setExtras({
        tdWheel: 'RR',
        radius: round3(finalHubs.RR.radius),
        width: round3(finalHubs.RR.width),
      });
    carRoot.addChild(rrSpin);
    addMeshNode(rrSpin, 'Rear_Right_Wheel_Mesh', wheelTris.RR, finalHubs.RR.center, {
      tdWheelMesh: 'RR',
    });
    if (caliperTris.RR.length > 0) {
      const rrCal = addMeshNode(carRoot, 'Rear_Right_Caliper', caliperTris.RR, finalHubs.RR.center, {
        tdPart: 'caliper',
      });
      if (rrCal) rrCal.setTranslation(finalHubs.RR.center);
    }
  }

  // 7. Compute validated per-vehicle anchors & capabilities
  const isFormula = spec.category === 'Formula';
  const isSuv = spec.weightKg >= 1750 && spec.category !== 'GT1';
  const w = normSize[0];
  const h = normSize[1];
  const l = normSize[2];

  const fallbackFrontZ = l * 0.31;
  const fallbackRearZ = -l * 0.30;
  const fallbackTrackX = w * 0.44;
  const fallbackWheelR = isSuv ? 0.39 : isFormula ? 0.33 : 0.34;

  const wheelHubsMeta = finalHubs
    ? {
        FL: { center: finalHubs.FL.center.map(round3), radius: round3(finalHubs.FL.radius), width: round3(finalHubs.FL.width) },
        FR: { center: finalHubs.FR.center.map(round3), radius: round3(finalHubs.FR.radius), width: round3(finalHubs.FR.width) },
        RL: { center: finalHubs.RL.center.map(round3), radius: round3(finalHubs.RL.radius), width: round3(finalHubs.RL.width) },
        RR: { center: finalHubs.RR.center.map(round3), radius: round3(finalHubs.RR.radius), width: round3(finalHubs.RR.width) },
      }
    : {
        FL: { center: [round3(fallbackTrackX), round3(fallbackWheelR), round3(fallbackFrontZ)], radius: fallbackWheelR, width: 0.28 },
        FR: { center: [round3(-fallbackTrackX), round3(fallbackWheelR), round3(fallbackFrontZ)], radius: fallbackWheelR, width: 0.28 },
        RL: { center: [round3(fallbackTrackX), round3(fallbackWheelR), round3(fallbackRearZ)], radius: fallbackWheelR, width: 0.30 },
        RR: { center: [round3(-fallbackTrackX), round3(fallbackWheelR), round3(fallbackRearZ)], radius: fallbackWheelR, width: 0.30 },
      };

  const wheelRadius = finalHubs ? round3(finalHubs.avgRadius) : fallbackWheelR;
  const wheelbase = finalHubs ? round3(finalHubs.wheelbase) : round3(fallbackFrontZ - fallbackRearZ);
  const trackWidth = finalHubs ? round3(finalHubs.trackWidth) : round3(fallbackTrackX * 2);

  // Camera anchors tailored to each car's exact measured silhouette
  const cameraAnchors = {
    hood: [0, round3(isFormula ? h * 0.72 : h * 0.64), round3(isFormula ? l * 0.14 : l * 0.18)],
    cockpit: [
      round3(isFormula ? 0 : 0.0), // centered cockpit for clean mobile & desktop visibility
      round3(isFormula ? h * 0.80 : h * 0.78),
      round3(isFormula ? -l * 0.06 : -l * 0.04),
    ],
    bumper: [0, round3(Math.max(0.32, h * 0.34)), round3(l * 0.49)],
    chaseOffset: [0, round3(isSuv ? 2.55 : isFormula ? 1.95 : 2.15), round3(isSuv ? -6.2 : -5.6)],
    farChaseOffset: [0, round3(isSuv ? 3.55 : 3.05), round3(isSuv ? -9.2 : -8.5)],
  };

  // Customization mount anchors derived from measured bounds
  const rearDeckY = round3(isFormula ? h * 0.76 : isSuv ? h * 0.88 : h * 0.62);
  const customizationAnchors = {
    spoilerMount: [0, rearDeckY, round3(-l * 0.44)],
    spoilerWidth: round3(Math.min(w * 0.94, 1.98)),
    frontSplitterMount: [0, round3(Math.max(0.11, h * 0.11)), round3(l * 0.47)],
    rearDiffuserMount: [0, round3(Math.max(0.14, h * 0.14)), round3(-l * 0.46)],
    sideSkirtHalfWidth: round3(w * 0.49),
    sideSkirtLength: round3(wheelbase * 0.76),
    underglowSize: [round3(w * 0.92), round3(l * 0.88)],
  };

  const hasInteriorGeometry = interiorTris.length > 0;
  // Determine honest cockpit mode: Formula open cockpit vs closed GT/Touring/SUV cockpit
  const cockpitStyle = isFormula ? 'formula_open' : 'closed_cabin';

  const capabilities = {
    paint: true,
    secondaryColor: true,
    accentColor: true,
    rimSwap: verifiedWheelRigged,
    rimColor: true,
    caliperColor: true,
    tireStyle: verifiedWheelRigged,
    spoilers: !isFormula, // Formula cars already have integrated FIA wings; allow wing styling on GT/Hypercar/Touring/SUV
    stockSpoilerToggle: hasStockSpoiler,
    bodyKits: !isFormula,
    decals: true,
    lighting: true,
    underglow: true,
  };

  const carMeta = {
    id: spec.id,
    name: spec.name,
    category: spec.category,
    fileName,
    wheelRigged: verifiedWheelRigged,
    wheelDetectionMethod: wheelDet.method,
    dimensions: { width: round3(w), height: round3(h), length: round3(l) },
    wheelRadius,
    wheelbase,
    trackWidth,
    wheelHubs: wheelHubsMeta,
    hasInteriorGeometry,
    cockpitStyle,
    hasStockSpoiler,
    cameraAnchors,
    customizationAnchors,
    capabilities,
    materialRoles: Array.from(matRolesUsed).sort(),
  };

  // Embed metadata into glTF asset extras so runtime detects pre-normalized rig
  srcRoot.getAsset().extras = {
    ...(srcRoot.getAsset().extras || {}),
    turboDrifterRig: {
      version: 2,
      normalized: true,
      modelId: spec.id,
      wheelRigged: verifiedWheelRigged,
      wheelRadius,
      wheelbase,
      trackWidth,
    },
  };

  // Prune unused accessors/buffers and re-compress cleanly with Meshopt
  await srcDoc.transform(
    prune(),
    dedup(),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );

  // Ensure Meshopt extension is properly registered
  const ext = srcDoc.createExtension(EXTMeshoptCompression);
  void ext;

  await io.write(dstPath, srcDoc);
  const dstBytes = fs.statSync(dstPath).size;

  const logEntry = {
    ...carMeta,
    srcKb: Number((srcBytes / 1024).toFixed(1)),
    dstKb: Number((dstBytes / 1024).toFixed(1)),
    splitWheelTriTotal,
    totalNodesOut: srcRoot.listNodes().length,
    totalTexturesOut: srcRoot.listTextures().length,
    totalMaterialsOut: srcRoot.listMaterials().length,
  };
  fs.writeFileSync(path.join(LOGS_DIR, `${spec.id}.json`), JSON.stringify(logEntry, null, 2));

  return { carMeta, logEntry };
}

async function main() {
  await MeshoptDecoder.ready;
  await MeshoptEncoder.ready;

  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      'meshopt.decoder': MeshoptDecoder,
      'meshopt.encoder': MeshoptEncoder,
    });

  const allMeta = {};
  const logs = [];
  let riggedCount = 0;

  for (const spec of CAR_MODELS) {
    try {
      const { carMeta, logEntry } = await processVehicle(io, spec);
      allMeta[spec.id] = carMeta;
      logs.push(logEntry);
      if (carMeta.wheelRigged) riggedCount += 1;
      console.log(
        `[OK] ${spec.id.padEnd(32)} | ${String(logEntry.srcKb).padStart(6)}→${String(logEntry.dstKb).padStart(6)} KB | wheels:${(carMeta.wheelRigged ? carMeta.wheelDetectionMethod : 'FALLBACK').padEnd(20)} | r:${carMeta.wheelRadius} | wb:${carMeta.wheelbase} | nodes:${logEntry.totalNodesOut} tex:${logEntry.totalTexturesOut}`,
      );
    } catch (err) {
      console.error(`[FAIL] ${spec.id}:`, err);
      process.exitCode = 1;
    }
  }

  // Generate src/shared/vehicleMetadata.ts
  const tsContent = `// AUTO-GENERATED BY scripts/process-vehicles.mjs — validated per-vehicle GLB rigging & customization metadata
import type { CarCategory } from './carCatalog';

export interface WheelHubSpec {
  center: readonly [number, number, number];
  radius: number;
  width: number;
}

export interface VehicleCameraAnchors {
  hood: readonly [number, number, number];
  cockpit: readonly [number, number, number];
  bumper: readonly [number, number, number];
  chaseOffset: readonly [number, number, number];
  farChaseOffset: readonly [number, number, number];
}

export interface VehicleCustomizationAnchors {
  spoilerMount: readonly [number, number, number];
  spoilerWidth: number;
  frontSplitterMount: readonly [number, number, number];
  rearDiffuserMount: readonly [number, number, number];
  sideSkirtHalfWidth: number;
  sideSkirtLength: number;
  underglowSize: readonly [number, number];
}

export interface VehicleCapabilities {
  paint: boolean;
  secondaryColor: boolean;
  accentColor: boolean;
  rimSwap: boolean;
  rimColor: boolean;
  caliperColor: boolean;
  tireStyle: boolean;
  spoilers: boolean;
  stockSpoilerToggle: boolean;
  bodyKits: boolean;
  decals: boolean;
  lighting: boolean;
  underglow: boolean;
}

export interface VehicleAssetMetadata {
  id: string;
  name: string;
  category: CarCategory;
  fileName: string;
  wheelRigged: boolean;
  wheelDetectionMethod: string;
  dimensions: { width: number; height: number; length: number };
  wheelRadius: number;
  wheelbase: number;
  trackWidth: number;
  wheelHubs: {
    FL: WheelHubSpec;
    FR: WheelHubSpec;
    RL: WheelHubSpec;
    RR: WheelHubSpec;
  };
  hasInteriorGeometry: boolean;
  cockpitStyle: 'formula_open' | 'closed_cabin';
  hasStockSpoiler: boolean;
  cameraAnchors: VehicleCameraAnchors;
  customizationAnchors: VehicleCustomizationAnchors;
  capabilities: VehicleCapabilities;
  materialRoles: readonly string[];
}

export const VEHICLE_METADATA: Record<string, VehicleAssetMetadata> = ${JSON.stringify(allMeta, null, 2)} as const;

export const DEFAULT_VEHICLE_METADATA: VehicleAssetMetadata = VEHICLE_METADATA['bmw_m4_gt3_2025'];

export function getVehicleMetadata(modelId?: string): VehicleAssetMetadata {
  if (modelId && VEHICLE_METADATA[modelId]) {
    return VEHICLE_METADATA[modelId];
  }
  return DEFAULT_VEHICLE_METADATA;
}
`;

  fs.writeFileSync(METADATA_OUT, tsContent);
  fs.writeFileSync(path.join(ROOT, '.vehicle-pipeline', 'process-summary.json'), JSON.stringify(logs, null, 2));
  console.log(`\nProcessed ${logs.length}/34 models. Verified wheel-rigged: ${riggedCount}/34.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
