export const GAME_MODELS_BUCKET = 'game-models';

/**
 * Computes the Supabase Storage public CDN base URL for the `game-models` bucket.
 * Returns empty string when Supabase URL is absent or invalid.
 */
export function getSupabaseStoragePublicBaseUrl(
  supabaseUrl: string | undefined | null,
  bucket: string = GAME_MODELS_BUCKET,
): string {
  const raw = (supabaseUrl ?? '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return `${parsed.origin}/storage/v1/object/public/${encodeURIComponent(bucket)}`;
  } catch {
    return '';
  }
}

/**
 * Normalizes a local model path, CDN URL, or relative path into a canonical
 * slash-delimited relative path under `public/models/` (decoded, no traversal).
 *
 * Examples:
 * - `/models/2025_bmw_m4_gt3_evo_g82.glb` -> `2025_bmw_m4_gt3_evo_g82.glb`
 * - `/optimized-models/env/sakura%20pass/cherry_blossom_trees.glb` -> `env/sakura pass/cherry_blossom_trees.glb`
 * - `https://proj.supabase.co/storage/v1/object/public/game-models/env/pine_tall_a.glb` -> `env/pine_tall_a.glb`
 */
export function normalizeModelRelativePath(pathOrUrl: string): string {
  let raw = (pathOrUrl || '').trim();
  if (!raw) throw new Error('Empty model path.');

  // Strip query string / hash
  const queryIdx = raw.indexOf('?');
  if (queryIdx !== -1) raw = raw.slice(0, queryIdx);
  const hashIdx = raw.indexOf('#');
  if (hashIdx !== -1) raw = raw.slice(0, hashIdx);

  // Strip scheme + host + Supabase public bucket prefix if full URL
  if (/^https?:\/\//i.test(raw)) {
    const parsed = new URL(raw);
    const marker = `/storage/v1/object/public/${GAME_MODELS_BUCKET}/`;
    const idx = parsed.pathname.indexOf(marker);
    raw = idx !== -1 ? parsed.pathname.slice(idx + marker.length) : parsed.pathname;
  }

  raw = raw.replace(/\\/g, '/').replace(/^\/+/, '');
  if (raw.startsWith('optimized-models/')) {
    raw = raw.slice('optimized-models/'.length);
  } else if (raw.startsWith('models/')) {
    raw = raw.slice('models/'.length);
  }

  const segments = raw
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.')
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        return seg;
      }
    });

  if (segments.length === 0 || segments.some((seg) => seg === '..' || seg.includes('\0'))) {
    throw new Error(`Invalid model path: ${pathOrUrl}`);
  }

  return segments.join('/');
}

export function encodeModelUrlSegments(relativePath: string): string {
  return relativePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/**
 * Returns ordered candidate URLs for fetching a 3D model or GLB texture:
 * 1. Primary: Supabase Storage CDN URL (when `cdnBaseUrl` is configured)
 * 2. Fallback: Local Express static asset `/models/<encoded>`
 */
export function getCandidateModelUrls(
  pathOrUrl: string,
  cdnBaseUrl?: string | null,
  explicitCdnUrl?: string | null,
): { relativePath: string; urls: string[]; localFallbackUrl: string } {
  const relativePath = normalizeModelRelativePath(pathOrUrl);
  const encoded = encodeModelUrlSegments(relativePath);
  const localFallbackUrl = `/models/${encoded}`;

  const urls: string[] = [];
  if (explicitCdnUrl && /^https?:\/\//i.test(explicitCdnUrl)) {
    urls.push(explicitCdnUrl);
  } else if (cdnBaseUrl && /^https?:\/\//i.test(cdnBaseUrl)) {
    const cleanBase = cdnBaseUrl.replace(/\/+$/, '');
    urls.push(`${cleanBase}/${encoded}`);
  }

  if (!urls.includes(localFallbackUrl)) {
    urls.push(localFallbackUrl);
  }

  return { relativePath, urls, localFallbackUrl };
}
