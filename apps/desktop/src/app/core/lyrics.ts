import type { LyricLine } from '@statocyst/contracts';

/**
 * Index of the line that is current at `positionMs`: the last line whose start time is at or
 * before the position, or -1 before the first line. Lines must be sorted by time.
 */
export function activeLyricIndex(lines: readonly LyricLine[], positionMs: number): number {
  let low = 0;
  let high = lines.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid].timeMs <= positionMs) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}
