import type { Track } from './playback';

export function albumKey(track: Track): string {
  const source = [track.sourceKind, track.jellyfinServerId || track.sourceId];
  return JSON.stringify(track.albumId
    ? [...source, 'id', track.albumId]
    : [...source, 'tags', track.albumArtist || track.artist, track.album, track.year ?? null]);
}

export interface AlbumCover {
  key: string;
  provider: 'local' | 'cover-art-archive' | 'apple';
  releaseId?: string;
  width: number;
  height: number;
  hash: string;
  updatedAt: number;
}
