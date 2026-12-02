import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const modelsRoot = path.join(root, 'public', 'models');

async function findGlbs(directory) {
  const files = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    const itemStat = await fs.stat(fullPath).catch(() => null);
    if (!itemStat) continue;
    if (itemStat.isDirectory()) files.push(...(await findGlbs(fullPath)));
    else if (itemStat.isFile() && entry.name.toLowerCase().endsWith('.glb')) files.push(fullPath);
  }
  return files;
}

async function isGlbAlreadyOptimized(filePath) {
  try {
    const fh = await fs.open(filePath, 'r');
    try {
      const header = Buffer.alloc(20);
      const { bytesRead } = await fh.read(header, 0, 20, 0);
      if (bytesRead < 20 || header.readUInt32LE(0) !== 0x46546c67) return false;
      const jsonLen = Math.min(header.readUInt32LE(12), 262_144);
      if (header.readUInt32LE(16) !== 0x4e4f534a || jsonLen <= 0) return false;
      const jsonBuf = Buffer.alloc(jsonLen);
      await fh.read(jsonBuf, 0, jsonLen, 20);
      const text = jsonBuf.toString('utf8');
      return text.includes('EXT_meshopt_compression') || text.includes('KHR_mesh_quantization');
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}

async function main() {
  const files = (await findGlbs(modelsRoot)).sort();
  let totalBytes = 0;
  let optimizedCount = 0;

  for (const file of files) {
    const stat = await fs.stat(file);
    totalBytes += stat.size;
    if (await isGlbAlreadyOptimized(file)) {
      optimizedCount += 1;
    } else {
      console.warn(`Uncompressed GLB detected: ${path.relative(modelsRoot, file)}`);
    }
  }

  console.log(
    `Verified ${files.length} GLBs (${optimizedCount}/${files.length} Meshopt-compressed, ${(totalBytes / 1024 / 1024).toFixed(2)} MB total).`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
