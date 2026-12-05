import type { Track } from '@statocyst/contracts';

/**
 * True for audio that lives on this device (imported or bundled demo files).
 * `sourceId` is a per-source identifier on the desktop host, so classify by
 * `sourceKind`; the literal `'local'` id is kept for hosts that omit the kind.
 */
export function isOnDeviceTrack(track: Pick<Track, 'sourceId' | 'sourceKind'>): boolean {
  return (
    track.sourceKind === 'local' ||
    track.sourceKind === 'demo' ||
    (!track.sourceKind && track.sourceId === 'local')
  );
}
