import 'dotenv/config';
import { syncModelsToSupabaseStorage } from './supabaseModels';

async function main() {
  const force = process.argv.includes('--force');
  const dryRun = process.argv.includes('--dry-run');

  const result = await syncModelsToSupabaseStorage({ force, dryRun });
  if (result.skipped) {
    console.warn(`[sync-models] Skipped: ${result.reason}`);
    process.exitCode = 1;
    return;
  }

  console.log(
    `[sync-models] CDN=${result.cdnBaseUrl} | local=${result.totalLocal} | uploaded=${result.uploadedCount} | unchanged=${result.unchangedCount}` +
      (dryRun ? ' (dry-run)' : ''),
  );
  if (result.errors.length > 0) {
    for (const err of result.errors) {
      console.error(`[sync-models] Error (${err.path}): ${err.error}`);
    }
    process.exitCode = 1;
  }
}

void main();
