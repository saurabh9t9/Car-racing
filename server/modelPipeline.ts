import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import type { ProjectGlbCatalogItem } from '../src/shared/types';
import { getSupabaseUrl } from './supabase';
import { GAME_MODELS_BUCKET, getSupabaseStoragePublicBaseUrl } from '../src/shared/modelUrls';

const ROOT_DIR = process.cwd();
const MODELS_ROOT = path.resolve(ROOT_DIR, 'public', 'models');
const CACHE_PATH = path.resolve(ROOT_DIR, 'node_modules', '.cache', 'model-optimizer.json');
const OPTIMIZER_VERSION = 'perf60-cars-and-env-v8';

interface OptimizerCacheEntry {
  fingerprint: string;
  sourceBytes: number;
  optimizedBytes: number;
  savedBytes: number;
  reduced: boolean;
  error?: string;
}

let cachedCatalog: ProjectGlbCatalogItem[] | null = null;
let lastScanAt = 0;
let optimizePromise: Promise<void> | null = null;

async function isGlbAlreadyOptimized(filePath: string): Promise<boolean> {
  try {
    const fh = await fsp.open(filePath, 'r');
    try {
      const header = Buffer.alloc(20);
      const { bytesRead } = await fh.read(header, 0, 20, 0);
      if (bytesRead < 20) return false;
      // GLB magic 'glTF' (0x46546C67)
      if (header.readUInt32LE(0) !== 0x46546c67) return false;
      const jsonLen = Math.min(header.readUInt32LE(12), 262_144);
      const chunkType = header.readUInt32LE(16);
      if (chunkType !== 0x4e4f534a || jsonLen <= 0) return false;
      const jsonBuf = Buffer.alloc(jsonLen);
      await fh.read(jsonBuf, 0, jsonLen, 20);
      const jsonText = jsonBuf.toString('utf8');
      return (
        jsonText.includes('EXT_meshopt_compression') ||
        jsonText.includes('KHR_mesh_quantization')
      );
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}

async function readCache(): Promise<Record<string, OptimizerCacheEntry>> {
  try {
    const raw = await fsp.readFile(CACHE_PATH, 'utf8');
    return JSON.parse(raw) as Record<string, OptimizerCacheEntry>;
  } catch {
    return {};
  }
}

async function writeCache(cache: Record<string, OptimizerCacheEntry>): Promise<void> {
  await fsp.mkdir(path.dirname(CACHE_PATH), { recursive: true });
  await fsp.writeFile(CACHE_PATH, JSON.stringify(cache, null, 2));
}

async function findGlbs(directory: string): Promise<string[]> {
  const files: string[] = [];
  let entries: fs.Dirent[] = [];
  try {
    entries = await fsp.readdir(directory, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await findGlbs(fullPath)));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.glb')) {
      files.push(fullPath);
    }
  }
  return files;
}

function encodeUrlSegments(rel: string): string {
  return rel
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function classifyProjectGlb(relPath: string): {
  category: ProjectGlbCatalogItem['category'];
  defaultScale: number;
  footprintRadius: number;
  description: string;
} {
  const lower = relPath.toLowerCase();
  if (!lower.startsWith('env/')) {
    return {
      category: 'vehicles',
      defaultScale: 1,
      footprintRadius: 2.6,
      description: 'Project race car .GLB asset (compressed Meshopt + WebP)',
    };
  }
  if (/(barrier_|pylon|traffic-cone|tyre-barrier)/.test(lower)) {
    return {
      category: 'safety',
      defaultScale: 1,
      footprintRadius: 2.0,
      description: 'Trackside safety prop .GLB (compressed Meshopt + WebP/KTX2)',
    };
  }
  if (/(light_post|lamp_pagoda)/.test(lower)) {
    return {
      category: 'lighting',
      defaultScale: 1,
      footprintRadius: 2.2,
      description: 'Trackside lighting fixture .GLB (compressed Meshopt + WebP)',
    };
  }
  if (
    lower.startsWith('env/structures/') ||
    /(skyscraper|building_a|pits_|grandstand|tent|banner_tower|billboard|flag_checkers|race_drag|chinese_|2ff77d68|canopy|pavilion|amphitheatre|bridge|ramp)/.test(
      lower,
    )
  ) {
    let footprintRadius = 4.2;
    if (/(bay_view_canopy|gradient_canopy|amphitheatre|bridge)/.test(lower)) {
      footprintRadius = 14.0;
    } else if (/campus_office_pavilion/.test(lower)) {
      footprintRadius = 10.0;
    } else if (/skyscraper/.test(lower)) {
      footprintRadius = 7.5;
    } else if (/ramp/.test(lower)) {
      footprintRadius = 4.0;
    }
    return {
      category: 'structures',
      defaultScale: 1,
      footprintRadius,
      description: 'Circuit building or structure .GLB (compressed Meshopt + WebP)',
    };
  }
  let footprintRadius = 3.0;
  if (/ridgeline/.test(lower)) footprintRadius = 12.0;
  else if (/courtyard.*berm/.test(lower)) footprintRadius = 5.0;
  else if (/tree_coast_/.test(lower)) footprintRadius = 3.5;
  else if (/(planter_box|shrub_|ornamental_grass|boulder|flamingo|pinwheel)/.test(lower)) {
    footprintRadius = 1.8;
  }
  return {
    category: 'scenery',
    defaultScale: 1,
    footprintRadius,
    description: 'Environment scenery prop .GLB (compressed Meshopt + WebP)',
  };
}

const UPPERCASE_WORDS = new Set([
  'bmw',
  'gt1',
  'gt3',
  'gte',
  'gtr',
  'gtr-1',
  'lms',
  'f1',
  'e46',
  'nfs',
  'ams2',
  'rb16b',
  'rb22',
  'sf-26',
  'mcl40',
  'w17',
  'm3',
  'm4',
  'm8',
  'r8',
  'r8c',
  'xj220',
  'cts-v',
  '650s',
  'g82',
  'jp',
  'lods',
  'v6',
]);

function formatAssetName(relPath: string): string {
  const base = path.basename(relPath, path.extname(relPath));
  if (base === '2ff77d68adf6448a936fa1b1575133cb') {
    return 'Sakura Guardian Statue';
  }
  const tokens = base
    .replace(/[_]+/g, ' ')
    .replace(/\s+-\s+/g, ' ')
    .trim()
    .split(/\s+/);
  return tokens
    .map((token) => {
      const lower = token.toLowerCase();
      if (UPPERCASE_WORDS.has(lower)) return token.toUpperCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ')
    .slice(0, 38);
}

function makeProjectAssetId(relPath: string): string {
  const safe = relPath
    .replace(/\.glb$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `proj_${safe}`;
}

async function inspectSingleModel(
  modelFile: string,
  relPath: string,
  cache: Record<string, OptimizerCacheEntry>,
): Promise<OptimizerCacheEntry> {
  const stat = await fsp.stat(modelFile);
  const currentFingerprint = `${stat.size}:${stat.mtimeMs}:${OPTIMIZER_VERSION}`;
  const prev = cache[relPath];

  if (prev && prev.fingerprint === currentFingerprint && !prev.error) {
    return prev;
  }

  const alreadyOptimized = await isGlbAlreadyOptimized(modelFile);
  const entry: OptimizerCacheEntry = {
    fingerprint: currentFingerprint,
    sourceBytes: stat.size,
    optimizedBytes: stat.size,
    savedBytes: 0,
    reduced: alreadyOptimized,
  };
  cache[relPath] = entry;
  return entry;
}

export async function scanAndBuildProjectModelCatalog(
  forceRescan = false,
): Promise<ProjectGlbCatalogItem[]> {
  const now = Date.now();
  if (!forceRescan && cachedCatalog && now - lastScanAt < 4000) {
    return cachedCatalog;
  }

  if (optimizePromise) {
    await optimizePromise;
    if (cachedCatalog && !forceRescan) return cachedCatalog;
  }

  const work = async () => {
    const files = await findGlbs(MODELS_ROOT);
    const cache = await readCache();
    let cacheDirty = false;
    const items: ProjectGlbCatalogItem[] = [];

    for (const fullPath of files.sort()) {
      const rel = path.relative(MODELS_ROOT, fullPath).split(path.sep).join('/');
      if (rel.toLowerCase() === 'env/props/props.glb') continue;
      const stat = await fsp.stat(fullPath).catch(() => null);
      if (!stat) continue;

      let cacheEntry = cache[rel];
      const expectedPrefix = `${stat.size}:${stat.mtimeMs}:`;
      if (!cacheEntry || !cacheEntry.fingerprint?.startsWith(expectedPrefix)) {
        cacheEntry = await inspectSingleModel(fullPath, rel, cache);
        cacheDirty = true;
      }

      const encoded = encodeUrlSegments(rel);
      const cls = classifyProjectGlb(rel);
      const currentStat = await fsp.stat(fullPath).catch(() => stat);
      const cdnBaseUrl = getSupabaseStoragePublicBaseUrl(getSupabaseUrl(), GAME_MODELS_BUCKET);

      items.push({
        id: makeProjectAssetId(rel),
        name: formatAssetName(rel),
        category: cls.category,
        description: cls.description,
        fileName: path.basename(rel),
        relativePath: rel,
        glbUrl: `/models/${encoded}`,
        optimizedUrl: `/optimized-models/${encoded}`,
        ...(cdnBaseUrl ? { cdnUrl: `${cdnBaseUrl}/${encoded}` } : {}),
        sourceBytes: cacheEntry?.sourceBytes ?? currentStat.size,
        optimizedBytes: cacheEntry?.optimizedBytes ?? currentStat.size,
        compressed: true,
        defaultScale: cls.defaultScale,
        footprintRadius: cls.footprintRadius,
      });
    }

    if (cacheDirty) {
      await writeCache(cache).catch(() => {});
    }

    items.sort((a, b) => {
      if (a.category === 'vehicles' && b.category !== 'vehicles') return -1;
      if (a.category !== 'vehicles' && b.category === 'vehicles') return 1;
      return a.name.localeCompare(b.name);
    });

    cachedCatalog = items;
    lastScanAt = Date.now();
  };

  optimizePromise = work().finally(() => {
    optimizePromise = null;
  });
  await optimizePromise;
  return cachedCatalog ?? [];
}

export function invalidateModelCatalogCache(): void {
  lastScanAt = 0;
  cachedCatalog = null;
}

export function startModelDirectoryWatcher(onUpdated?: () => void): () => void {
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let watcher: fs.FSWatcher | null = null;

  const scheduleRefresh = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      invalidateModelCatalogCache();
      void scanAndBuildProjectModelCatalog(true).then(() => {
        onUpdated?.();
      });
    }, 350);
  };

  try {
    watcher = fs.watch(MODELS_ROOT, { recursive: true }, (_eventType, filename) => {
      if (!filename || filename.toLowerCase().endsWith('.glb')) {
        scheduleRefresh();
      }
    });
  } catch {
    const interval = setInterval(() => {
      invalidateModelCatalogCache();
    }, 10_000);
    return () => clearInterval(interval);
  }

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    watcher?.close();
  };
}
