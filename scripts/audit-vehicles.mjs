import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

const ROOT = process.cwd();
const ORIGINALS_DIR = path.join(ROOT, '.vehicle-pipeline', 'originals');
const PIPELINE_DIR = path.join(ROOT, '.vehicle-pipeline');

// Load CAR_MODELS metadata by parsing src/shared/carCatalog.ts safely via regex/tsx
import { CAR_MODELS } from '../src/shared/carCatalog.ts';

const JUNK_MESH_RE =
  /(^|[_.\-\s])(bkgr|floor|flogo\d*|carshadow|shadow_plane|ground_plane|backdrop|lightflare\w*|generic_lightflares|lightglow\w*|wheel_blur|mclaren_f1gtr_wheel_blur|int_shild|int_shield)($|[_.\-\s])/i;

const WHEEL_NAME_RE =
  /(wheel|tire|tyre|rim|alloy|hub|brake|caliper|disc|rotor|slick|pirelli|michelin|goodyear|bridgestone|tread|spokes|whl|rueda|pneu|jante|felge|fl_w|fr_w|rl_w|rr_w|w_fl|w_fr|w_rl|w_rr|lf_wheel|rf_wheel|lr_wheel|rr_wheel)/i;
const CALIPER_ONLY_RE = /(caliper|brake_pad|brakepad|pinza|brembo)/i;
const SPOILER_NAME_RE = /(spoiler|wing|rear_wing|rearwing|aileron|gt_wing|flap|aero_rear)/i;
const INTERIOR_NAME_RE = /(interior|cockpit|dash|dashboard|steering|seat|cabin|console|gauge|speedo|tach|pedal|rollcage|cage|halo|int_|driver)/i;
const GLASS_NAME_RE = /(glass|window|windshield|windscreen|visor|lens|clear|transparent|vitre)/i;
const HEADLIGHT_NAME_RE = /(headlight|head_light|front_light|hl_|farol|phare|drl|beam|frontlamp)/i;
const TAILLIGHT_NAME_RE = /(taillight|tail_light|brake_light|rear_light|tl_|stoplight|rearlamp)/i;
const PAINT_NAME_RE = /(paint|body|carpaint|car_paint|chassi|livery|shell|hood|bonnet|fender|door|roof|bumper|ext_|exterior|main_color|primary|coat|lacquer|carpnt)/i;
const CARBON_NAME_RE = /(carbon|cf_|diffuser|splitter|skirt|trim|plastic|matte_black|grill|grille|vent|mesh)/i;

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
  return [
    c, 0, -s, 0,
    0, 1, 0, 0,
    s, 0, c, 0,
    0, 0, 0, 1,
  ];
}

function transformPoint(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function makeEmptyBox() {
  return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
}

function expandBox(box, p) {
  if (p[0] < box.min[0]) box.min[0] = p[0];
  if (p[1] < box.min[1]) box.min[1] = p[1];
  if (p[2] < box.min[2]) box.min[2] = p[2];
  if (p[0] > box.max[0]) box.max[0] = p[0];
  if (p[1] > box.max[1]) box.max[1] = p[1];
  if (p[2] > box.max[2]) box.max[2] = p[2];
}

function unionBox(a, b) {
  if (!Number.isFinite(b.min[0])) return;
  expandBox(a, b.min);
  expandBox(a, b.max);
}

function boxSize(b) {
  if (!Number.isFinite(b.min[0])) return [0, 0, 0];
  return [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
}

function boxCenter(b) {
  if (!Number.isFinite(b.min[0])) return [0, 0, 0];
  return [
    (b.min[0] + b.max[0]) * 0.5,
    (b.min[1] + b.max[1]) * 0.5,
    (b.min[2] + b.max[2]) * 0.5,
  ];
}

function classifyMaterial(mat) {
  const name = mat.getName() || '';
  const alphaMode = mat.getAlphaMode();
  const baseColor = mat.getBaseColorFactor();
  const opacity = baseColor[3] ?? 1;
  const lower = name.toLowerCase();

  if (GLASS_NAME_RE.test(lower) || alphaMode === 'BLEND' || opacity < 0.85) return 'glass';
  if (HEADLIGHT_NAME_RE.test(lower)) return 'headlight';
  if (TAILLIGHT_NAME_RE.test(lower)) return 'taillight';
  if (CALIPER_ONLY_RE.test(lower)) return 'caliper';
  if (/(tire|tyre|rubber|tread|slick|pirelli|michelin)/i.test(lower)) return 'tire';
  if (/(rim|alloy|wheel|spokes|jante|felge)/i.test(lower)) return 'rim';
  if (INTERIOR_NAME_RE.test(lower)) return 'interior';
  if (CARBON_NAME_RE.test(lower)) return 'secondary_trim';
  if (PAINT_NAME_RE.test(lower)) return 'body_paint';
  return 'other';
}

async function main() {
  await MeshoptDecoder.ready;
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

  const results = [];

  for (const spec of CAR_MODELS) {
    const fileName = path.basename(spec.file);
    const filePath = path.join(ORIGINALS_DIR, fileName);
    if (!fs.existsSync(filePath)) {
      results.push({ id: spec.id, fileName, error: 'Missing original GLB' });
      continue;
    }

    const fileBytes = fs.statSync(filePath).size;
    const doc = await io.read(filePath);
    const root = doc.getRoot();
    const extensions = root.listExtensionsUsed().map((e) => e.extensionName);
    const textures = root.listTextures();
    const materials = root.listMaterials();
    const scenes = root.listScenes();
    const scene = scenes[0];

    // Traverse nodes collecting world matrices and mesh primitives
    const entries = [];
    let totalNodes = 0;
    let totalTriangles = 0;
    let totalVertices = 0;

    function visit(node, parentMat, pathNames) {
      totalNodes += 1;
      const localMat = mat4FromTRS(
        node.getTranslation(),
        node.getRotation(),
        node.getScale(),
      );
      const worldMat = mat4Multiply(parentMat, localMat);
      const nodeName = node.getName() || '';
      const nextPath = nodeName ? [...pathNames, nodeName] : pathNames;
      const mesh = node.getMesh();
      if (mesh) {
        const meshName = mesh.getName() || '';
        const prims = mesh.listPrimitives();
        for (let pIdx = 0; pIdx < prims.length; pIdx++) {
          const prim = prims[pIdx];
          const pos = prim.getAttribute('POSITION');
          if (!pos) continue;
          const idxAcc = prim.getIndices();
          const vCount = pos.getCount();
          const tCount = idxAcc ? Math.floor(idxAcc.getCount() / 3) : Math.floor(vCount / 3);
          totalVertices += vCount;
          totalTriangles += tCount;

          const mat = prim.getMaterial();
          const matName = mat ? mat.getName() || '' : '';
          const combined = `${nextPath.join(' ')} ${meshName} ${matName}`;
          const isJunk = JUNK_MESH_RE.test(combined);

          const rawBox = makeEmptyBox();
          const tmp = [0, 0, 0];
          for (let i = 0; i < vCount; i++) {
            pos.getElement(i, tmp);
            expandBox(rawBox, transformPoint(worldMat, tmp[0], tmp[1], tmp[2]));
          }

          entries.push({
            nodeName,
            pathStr: nextPath.join('/'),
            meshName,
            matName,
            matClass: mat ? classifyMaterial(mat) : 'other',
            combined,
            isJunk,
            vCount,
            tCount,
            rawBox,
            worldMat,
            prim,
          });
        }
      }
      for (const child of node.listChildren()) {
        visit(child, worldMat, nextPath);
      }
    }

    if (scene) {
      for (const child of scene.listChildren()) {
        visit(child, mat4Identity(), []);
      }
    }

    // Apply spec.yawOffset + X->Z 90deg alignment + scale normalization (matching customModels.ts)
    const preRot = spec.yawOffset ? mat4RotY(spec.yawOffset) : mat4Identity();
    const rawCarBox = makeEmptyBox();
    for (const e of entries) {
      if (e.isJunk) continue;
      // Check floor plane heuristic
      const s = boxSize(e.rawBox);
      if (s[1] < 0.03 && Math.max(s[0], s[2]) > 8) continue;
      for (const cx of [e.rawBox.min[0], e.rawBox.max[0]]) {
        for (const cy of [e.rawBox.min[1], e.rawBox.max[1]]) {
          for (const cz of [e.rawBox.min[2], e.rawBox.max[2]]) {
            expandBox(rawCarBox, transformPoint(preRot, cx, cy, cz));
          }
        }
      }
    }
    const preSize = boxSize(rawCarBox);
    let extraYaw = 0;
    if (preSize[0] > preSize[2] * 1.25) {
      extraYaw = Math.PI * 0.5;
    }
    const totalYaw = (spec.yawOffset ?? 0) + extraYaw;
    const alignMat = totalYaw !== 0 ? mat4RotY(totalYaw) : mat4Identity();

    const alignedCarBox = makeEmptyBox();
    for (const e of entries) {
      if (e.isJunk) continue;
      const b = makeEmptyBox();
      const pos = e.prim.getAttribute('POSITION');
      const tmp = [0, 0, 0];
      const fullM = mat4Multiply(alignMat, e.worldMat);
      for (let i = 0; i < pos.getCount(); i++) {
        pos.getElement(i, tmp);
        expandBox(b, transformPoint(fullM, tmp[0], tmp[1], tmp[2]));
      }
      e.alignedBox = b;
      const s = boxSize(b);
      if (s[1] < 0.03 && Math.max(s[0], s[2]) > 8) {
        e.isJunk = true;
        continue;
      }
      unionBox(alignedCarBox, b);
    }

    const alignedSize = boxSize(alignedCarBox);
    const scale = Math.min(4.6 / Math.max(alignedSize[2], 0.001), 2.08 / Math.max(alignedSize[0], 0.001));
    const alignedCenter = boxCenter(alignedCarBox);

    // Normalized boxes in game meters (centered XZ, minY = 0, facing +Z)
    const normCarBox = makeEmptyBox();
    for (const e of entries) {
      if (e.isJunk || !e.alignedBox) continue;
      e.normBox = {
        min: [
          (e.alignedBox.min[0] - alignedCenter[0]) * scale,
          (e.alignedBox.min[1] - alignedCarBox.min[1]) * scale,
          (e.alignedBox.min[2] - alignedCenter[2]) * scale,
        ],
        max: [
          (e.alignedBox.max[0] - alignedCenter[0]) * scale,
          (e.alignedBox.max[1] - alignedCarBox.min[1]) * scale,
          (e.alignedBox.max[2] - alignedCenter[2]) * scale,
        ],
      };
      unionBox(normCarBox, e.normBox);
    }
    const normSize = boxSize(normCarBox);

    // Analyze wheels: check named wheel primitives & geometric wheel-well primitives
    const namedWheelEntries = entries.filter(
      (e) =>
        !e.isJunk &&
        e.normBox &&
        (WHEEL_NAME_RE.test(e.combined) || e.matClass === 'tire' || e.matClass === 'rim') &&
        !CALIPER_ONLY_RE.test(e.nodeName) &&
        !CALIPER_ONLY_RE.test(e.meshName),
    );

    // Classify each namedWheelEntry as single-corner vs multi-wheel
    const quadrants = { FL: makeEmptyBox(), FR: makeEmptyBox(), RL: makeEmptyBox(), RR: makeEmptyBox() };
    const quadCounts = { FL: 0, FR: 0, RL: 0, RR: 0 };
    let multiWheelPrimitives = 0;
    let singleCornerPrimitives = 0;

    for (const e of namedWheelEntries) {
      const s = boxSize(e.normBox);
      const c = boxCenter(e.normBox);
      // Skip giant combined body meshes accidentally matching a word
      if (s[2] > normSize[2] * 0.92 && s[1] > normSize[1] * 0.78) continue;

      if (s[0] < 0.75 && s[1] < 1.05 && s[2] < 1.05 && Math.abs(c[0]) > 0.35 && Math.abs(c[2]) > 0.55) {
        singleCornerPrimitives += 1;
        // Forward is +Z, left is +X (in Three.js right-hand Y-up with +Z forward)
        const q = `${c[2] >= 0 ? 'F' : 'R'}${c[0] >= 0 ? 'L' : 'R'}`;
        unionBox(quadrants[q], e.normBox);
        quadCounts[q] += 1;
      } else {
        multiWheelPrimitives += 1;
        // Sample vertices to inspect quadrant distribution inside multi-wheel mesh
        const pos = e.prim.getAttribute('POSITION');
        const tmp = [0, 0, 0];
        const fullM = mat4Multiply(alignMat, e.worldMat);
        for (let i = 0; i < pos.getCount(); i++) {
          pos.getElement(i, tmp);
          const p = transformPoint(fullM, tmp[0], tmp[1], tmp[2]);
          const nx = (p[0] - alignedCenter[0]) * scale;
          const ny = (p[1] - alignedCarBox.min[1]) * scale;
          const nz = (p[2] - alignedCenter[2]) * scale;
          if (Math.abs(nx) > 0.35 && Math.abs(nz) > 0.55 && ny < 1.05) {
            const q = `${nz >= 0 ? 'F' : 'R'}${nx >= 0 ? 'L' : 'R'}`;
            expandBox(quadrants[q], [nx, ny, nz]);
            quadCounts[q] += 1;
          }
        }
      }
    }

    const foundQuads = ['FL', 'FR', 'RL', 'RR'].filter((q) => quadCounts[q] > 0);
    let wheelStatus = 'UNCERTAIN';
    if (foundQuads.length === 4) {
      wheelStatus = multiWheelPrimitives === 0 ? 'SEPARATED_4_QUADRANTS' : 'SPLITTABLE_4_QUADRANTS';
    } else if (foundQuads.length > 0) {
      wheelStatus = `PARTIAL_${foundQuads.length}_QUADRANTS`;
    } else {
      wheelStatus = 'GEOMETRIC_DETECTION_NEEDED';
    }

    // Compute wheel radius, wheelbase, track width from detected quadrants
    const hubs = {};
    let avgRadius = 0;
    let radCount = 0;
    for (const q of foundQuads) {
      const b = quadrants[q];
      const s = boxSize(b);
      const c = boxCenter(b);
      const r = (s[1] + s[2]) * 0.25;
      hubs[q] = {
        center: c.map((v) => Number(v.toFixed(3))),
        radius: Number(r.toFixed(3)),
        width: Number(s[0].toFixed(3)),
      };
      if (r > 0.18 && r < 0.62) {
        avgRadius += r;
        radCount += 1;
      }
    }

    const hasInterior = entries.some(
      (e) => !e.isJunk && (INTERIOR_NAME_RE.test(e.combined) || e.matClass === 'interior'),
    );
    const hasStockSpoiler = entries.some((e) => !e.isJunk && SPOILER_NAME_RE.test(e.combined));
    const matClasses = {};
    for (const mat of materials) {
      const cls = classifyMaterial(mat);
      matClasses[cls] = (matClasses[cls] || 0) + 1;
    }

    results.push({
      id: spec.id,
      name: spec.name,
      category: spec.category,
      fileName,
      fileKb: Number((fileBytes / 1024).toFixed(1)),
      compressed: extensions.includes('EXT_meshopt_compression') || extensions.includes('KHR_mesh_quantization'),
      extensions,
      nodes: totalNodes,
      primitives: entries.length,
      triangles: totalTriangles,
      vertices: totalVertices,
      materials: materials.length,
      textures: textures.length,
      matClasses,
      yawAppliedDeg: Math.round((totalYaw * 180) / Math.PI),
      normDimensions: {
        width: Number(normSize[0].toFixed(3)),
        height: Number(normSize[1].toFixed(3)),
        length: Number(normSize[2].toFixed(3)),
      },
      wheelStatus,
      namedWheelPrimCount: namedWheelEntries.length,
      singleCornerPrimitives,
      multiWheelPrimitives,
      foundQuads,
      hubs,
      estimatedWheelRadius: radCount > 0 ? Number((avgRadius / radCount).toFixed(3)) : null,
      hasInterior,
      hasStockSpoiler,
    });
  }

  fs.writeFileSync(path.join(PIPELINE_DIR, 'audit.json'), JSON.stringify(results, null, 2));

  // Print concise summary table
  console.log(`\nAudited ${results.length} vehicles:\n`);
  const statusCounts = {};
  for (const r of results) {
    statusCounts[r.wheelStatus] = (statusCounts[r.wheelStatus] || 0) + 1;
    console.log(
      `${r.id.padEnd(32)} | ${String(r.fileKb).padStart(6)} KB | tris:${String(r.triangles).padStart(6)} | wheels:${r.wheelStatus.padEnd(26)} | r:${String(r.estimatedWheelRadius ?? 'n/a').padStart(5)} | int:${r.hasInterior ? 'Y' : 'N'} | wing:${r.hasStockSpoiler ? 'Y' : 'N'} | mats:${r.materials} tex:${r.textures}`,
    );
  }
  console.log('\nWheel status breakdown:', statusCounts);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
