import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';

/**
 * Recursively collects files under `directory` whose lowercase extension is in
 * `allowedExtensions` (e.g. `new Set(['.glb'])`). Returns an empty array if the
 * directory does not exist or cannot be read.
 */
export async function collectFilesByExtensions(
  directory: string,
  allowedExtensions: ReadonlySet<string>,
): Promise<string[]> {
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(directory, { withFileTypes: true });
  } catch {
    return [];
  }

  const results: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectFilesByExtensions(fullPath, allowedExtensions)));
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (allowedExtensions.has(ext)) {
        results.push(fullPath);
      }
    }
  }
  return results;
}
