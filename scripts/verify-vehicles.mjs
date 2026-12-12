import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { CAR_MODELS } from '../src/shared/carCatalog.ts';

const ROOT = process.cwd();
const PROCESSED_DIR = path.join(ROOT, '.vehicle-pipeline', 'processed');
const ORIGINALS_DIR = path.join(ROOT, '.vehicle-pipeline', 'originals');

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
function transformPoint(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function measureSubtreeBounds(node, parentMat) {
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  let vertCount = 0;
  let badVerts = 0;
  const tmp = [0, 0, 0];

  function visit(n, pMat) {
    const localMat = mat4FromTRS(n.getTranslation(), n.getRotation(), n.getScale());
    const worldMat = mat4Multiply(pMat, localMat);
    const mesh = n.getMesh();
    if (mesh) {
      for (const prim of mesh.listPrimitives()) {
        const pos = prim.getAttribute('POSITION');
        if (!pos) continue;
        for (let i = 0; i < pos.getCount(); i++) {
          pos.getElement(i, tmp);
          const p = transformPoint(worldMat, tmp[0], tmp[1], tmp[2]);
          if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
            badVerts++;
            continue;
          }
          vertCount++;
          if (p[0] < minX) minX = p[0];
          if (p[0] > maxX) maxX = p[0];
          if (p[1] < minY) minY = p[1];
          if (p[1] > maxY) maxY = p[1];
          if (p[2] < minZ) minZ = p[2];
          if (p[2] > maxZ) maxZ = p[2];
        }
      }
    }
    for (const child of n.listChildren()) visit(child, worldMat);
  }

  visit(node, parentMat);
  return { minX, maxX, minY, maxY, minZ, maxZ, vertCount, badVerts };
}

async function main() {
  await MeshoptDecoder.ready;
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

  const report = [];
  let passed = 0;
  let failed = 0;

  for (const spec of CAR_MODELS) {
    const fileName = path.basename(spec.file);
    const procPath = path.join(PROCESSED_DIR, fileName);
    const origPath = path.join(ORIGINALS_DIR, fileName);
    const errors = [];

    if (!fs.existsSync(procPath)) {
      errors.push('Missing processed GLB');
      report.push({ id: spec.id, fileName, passed: false, errors });
      failed++;
      continue;
    }

    const buf = fs.readFileSync(procPath);
    if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'glTF') {
      errors.push('Invalid GLB magic header');
    }

    const doc = await io.read(procPath);
    const root = doc.getRoot();
    const exts = root.listExtensionsUsed().map((e) => e.extensionName);
    if (!exts.includes('EXT_meshopt_compression') && !exts.includes('KHR_mesh_quantization')) {
      errors.push('Missing Meshopt/Quantization compression');
    }

    const rigMeta = root.getAsset().extras?.turboDrifterRig;
    if (!rigMeta || !rigMeta.normalized) {
      errors.push('Missing normalized turboDrifterRig asset metadata');
    }

    const nodeByName = new Map();
    for (const n of root.listNodes()) {
      nodeByName.set(n.getName(), n);
    }

    if (!nodeByName.has('Car_Root')) errors.push('Missing Car_Root node');
    if (!nodeByName.has('Chassis') && !nodeByName.has('Body')) {
      errors.push('Missing both Chassis and Body nodes');
    }

    const requiredNodes = [
      'Front_Left_Steering_Pivot',
      'Front_Left_Wheel',
      'Front_Right_Steering_Pivot',
      'Front_Right_Wheel',
      'Rear_Left_Wheel',
      'Rear_Right_Wheel',
    ];
    for (const req of requiredNodes) {
      if (!nodeByName.has(req)) errors.push(`Missing node ${req}`);
    }

    // Verify wheel hubs & spin-pivot centering (using full TRS transforms so quantized child meshes are accurately measured in spin-pivot space!)
    const wheelChecks = [
      { pivot: 'Front_Left_Steering_Pivot', wheel: 'Front_Left_Wheel', expectX: 1, expectZ: 1 },
      { pivot: 'Front_Right_Steering_Pivot', wheel: 'Front_Right_Wheel', expectX: -1, expectZ: 1 },
      { pivot: null, wheel: 'Rear_Left_Wheel', expectX: 1, expectZ: -1 },
      { pivot: null, wheel: 'Rear_Right_Wheel', expectX: -1, expectZ: -1 },
    ];

    let maxLocalWobble = 0;
    for (const wc of wheelChecks) {
      const pNode = wc.pivot ? nodeByName.get(wc.pivot) : nodeByName.get(wc.wheel);
      const wNode = nodeByName.get(wc.wheel);
      if (!pNode || !wNode) continue;

      const t = pNode.getTranslation();
      if (Math.sign(t[0]) !== wc.expectX || Math.abs(t[0]) < 0.4) {
        errors.push(`${wc.wheel} X hub invalid: ${t[0].toFixed(3)}`);
      }
      if (Math.sign(t[2]) !== wc.expectZ || Math.abs(t[2]) < 0.6) {
        errors.push(`${wc.wheel} Z hub invalid: ${t[2].toFixed(3)}`);
      }
      if (t[1] < 0.12 || t[1] > 0.62) {
        errors.push(`${wc.wheel} Y hub invalid: ${t[1].toFixed(3)}`);
      }

      // Measure wheel geometry in wNode's OWN local coordinate frame (the spin axis frame!)
      let minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
      let wVerts = 0;
      let wBad = 0;
      for (const child of wNode.listChildren()) {
        const b = measureSubtreeBounds(child, mat4Identity());
        wVerts += b.vertCount;
        wBad += b.badVerts;
        if (b.minY < minY) minY = b.minY;
        if (b.maxY > maxY) maxY = b.maxY;
        if (b.minZ < minZ) minZ = b.minZ;
        if (b.maxZ > maxZ) maxZ = b.maxZ;
      }
      if (wVerts === 0) {
        errors.push(`${wc.wheel} has no child geometry`);
        continue;
      }
      if (wBad > 0) errors.push(`${wc.wheel} has ${wBad} non-finite vertices`);
      const cy = (minY + maxY) * 0.5;
      const cz = (minZ + maxZ) * 0.5;
      const wobble = Math.hypot(cy, cz);
      if (wobble > maxLocalWobble) maxLocalWobble = wobble;
      if (wobble > 0.16) {
        errors.push(`${wc.wheel} spin-axis wobble=${wobble.toFixed(3)}m`);
      }
    }

    // Measure full car world bounds under Car_Root using full TRS matrices
    const carRoot = nodeByName.get('Car_Root');
    const cb = carRoot ? measureSubtreeBounds(carRoot, mat4Identity()) : null;
    if (!cb || cb.vertCount === 0) {
      errors.push('Empty Car_Root geometry');
    } else {
      if (cb.badVerts > 0) errors.push(`${cb.badVerts} non-finite vertices in Car_Root`);
      const len = cb.maxZ - cb.minZ;
      const wid = cb.maxX - cb.minX;
      const hgt = cb.maxY - cb.minY;
      if (Math.abs(cb.minY) > 0.06) errors.push(`Not grounded at Y=0 (minY=${cb.minY.toFixed(3)})`);
      if (len < 3.4 || len > 4.75) errors.push(`Unexpected length=${len.toFixed(2)}m`);
      if (wid < 1.2 || wid > 2.2) errors.push(`Unexpected width=${wid.toFixed(2)}m`);
      if (hgt < 0.7 || hgt > 2.1) errors.push(`Unexpected height=${hgt.toFixed(2)}m`);

      const ok = errors.length === 0;
      if (ok) passed++;
      else failed++;

      report.push({
        id: spec.id,
        fileName,
        passed: ok,
        origKb: Number((fs.statSync(origPath).size / 1024).toFixed(1)),
        procKb: Number((buf.length / 1024).toFixed(1)),
        maxLocalWobble: Number(maxLocalWobble.toFixed(4)),
        dims: [Number(wid.toFixed(2)), Number(hgt.toFixed(2)), Number(len.toFixed(2))],
        minY: Number(cb.minY.toFixed(4)),
        errors,
      });

      console.log(
        `${ok ? '[PASS]' : '[FAIL]'} ${spec.id.padEnd(32)} | dims:${wid.toFixed(2)}x${hgt.toFixed(2)}x${len.toFixed(2)}m | minY:${cb.minY.toFixed(3)} | wobble:${maxLocalWobble.toFixed(3)}m | ${errors.length ? errors.join('; ') : 'clean'}`,
      );
    }
  }

  fs.writeFileSync(
    path.join(ROOT, '.vehicle-pipeline', 'verify-report.json'),
    JSON.stringify({ passed, failed, total: CAR_MODELS.length, report }, null, 2),
  );
  console.log(`\nVerification complete: ${passed}/${CAR_MODELS.length} PASSED, ${failed} FAILED.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
