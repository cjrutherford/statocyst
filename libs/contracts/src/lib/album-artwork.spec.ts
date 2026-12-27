import { expect, it } from 'vitest';
import { albumKey } from './album-artwork';
import type { Track } from './playback';

const song = {
  id: 'one', artist: 'Singer', albumArtist: 'Various Artists', album: 'Collection',
  sourceKind: 'local', sourceId: 'library', year: 2020,
} as Track;

it('groups compilation tracks across discs and separates artists, sources and editions', () => {
  expect(albumKey({ ...song, id: 'two', artist: 'Guest' })).toBe(albumKey(song));
  for (const change of [{ albumArtist: 'Other' }, { sourceId: 'other' }, { year: 2021 }]) {
    expect(albumKey({ ...song, ...change })).not.toBe(albumKey(song));
  }
});

it('uses stable album ids within a Jellyfin server only', () => {
  const album = { ...song, sourceKind: 'jellyfin' as const, jellyfinServerId: 'home', albumId: '123' };
  expect(albumKey({ ...album, album: 'Retagged', year: null })).toBe(albumKey(album));
  expect(albumKey({ ...album, albumId: '456' })).not.toBe(albumKey(album));
  expect(albumKey({ ...album, jellyfinServerId: 'elsewhere' })).not.toBe(albumKey(album));
});
