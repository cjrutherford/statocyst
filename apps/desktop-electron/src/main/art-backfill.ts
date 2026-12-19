import type { StoredTrack } from '@statocyst/persistence';

/**
 * A local track needs a one-time art backfill when it has no artwork, its file is still
 * present, and a previous pass has not already tried it.
 */
export function needsArtBackfill(
  track: Pick<StoredTrack, 'id' | 'sourceKind' | 'artworkPath' | 'missing'>,
  tried: ReadonlySet<string>,
): boolean {
  if (track.sourceKind === 'jellyfin' || track.sourceKind === 'podcast') return false;
  if (track.missing || tried.has(track.id)) return false;
  return !track.artworkPath;
}
