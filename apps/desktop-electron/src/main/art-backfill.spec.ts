import { describe, expect, it } from 'vitest';
import { needsArtBackfill } from './art-backfill';

const base = { id: 't1', sourceKind: 'local', artworkPath: null, missing: false } as const;

describe('needsArtBackfill', () => {
  it('selects local tracks without art that were not tried', () => {
    expect(needsArtBackfill(base, new Set())).toBe(true);
  });

  it('skips tracks with art, missing files, remote sources and already-tried ids', () => {
    expect(needsArtBackfill({ ...base, artworkPath: '/a.jpg' }, new Set())).toBe(false);
    expect(needsArtBackfill({ ...base, missing: true }, new Set())).toBe(false);
    expect(needsArtBackfill({ ...base, sourceKind: 'jellyfin' }, new Set())).toBe(false);
    expect(needsArtBackfill({ ...base, sourceKind: 'podcast' }, new Set())).toBe(false);
    expect(needsArtBackfill(base, new Set(['t1']))).toBe(false);
  });
});
