export interface DurationFormatOptions {
  precision: 'tenths' | 'hundredths';
  padMinutes: boolean;
}

export function formatDurationMs(ms: number, options: DurationFormatOptions): string {
  const safeMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  const totalSec = safeMs / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  const minStr = options.padMinutes ? String(mins).padStart(2, '0') : String(mins);
  const secStr = String(secs).padStart(2, '0');

  if (options.precision === 'hundredths') {
    const hundredths = Math.floor((safeMs % 1000) / 10);
    return `${minStr}:${secStr}.${String(hundredths).padStart(2, '0')}`;
  }

  const tenths = Math.floor((totalSec * 10) % 10);
  return `${minStr}:${secStr}.${tenths}`;
}

/** HUD & leaderboard timer format: MM:SS.t (e.g. "01:24.3"). */
export function formatRaceTime(ms: number): string {
  return formatDurationMs(ms, { precision: 'tenths', padMinutes: true });
}

/** Studio telemetry lap timer format: M:SS.hh (e.g. "1:24.35"). */
export function formatLapTime(ms: number): string {
  return formatDurationMs(ms, { precision: 'hundredths', padMinutes: false });
}
