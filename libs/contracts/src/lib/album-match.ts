export interface Release {
  id: string;
  title: string;
  date?: string;
  country?: string;
  disambiguation?: string;
  'artist-credit'?: { name: string }[];
  'track-count'?: number;
  status?: string;
  score?: number;
}

export interface AlbumQuery {
  artist: string;
  album: string;
  year?: number | null;
  count: number;
}

function normalized(value: string) {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function searchable({ artist, album }: AlbumQuery) {
  return [artist, album].every(value => !/^(?:|unknown(?: artist| album)?|<unknown>|untitled|n\/a)$/.test(normalized(value)));
}

/** A title and artist are necessary but cannot identify an edition by themselves. */
export function matchRelease(query: AlbumQuery, releases: Release[]) {
  const ranked = releases.map(release => {
    const credits = release['artist-credit'] ?? [];
    if (credits.length !== 1 || normalized(credits[0].name) !== normalized(query.artist)
      || normalized(release.title) !== normalized(query.album)
      || (release.status && release.status !== 'Official')
      || (release.score ?? 100) < 90) return null;
    const year = release.date?.slice(0, 4);
    const count = release['track-count'];
    if (query.year && year && String(query.year) !== year) return null;
    if (count && query.count !== count) return null;
    if (release.disambiguation && /deluxe|remaster|expanded|anniversary|bonus|live/i.test(release.disambiguation)) return null;
    const score = 70 + (query.year && year ? 18 : 0) + (count === query.count ? 12 : 0);
    return { release, score };
  }).filter(entry => entry !== null).sort((a, b) => b.score - a.score);
  const best = ranked[0];
  if (!best) return { state: 'unmatched' } as const;
  if (best.score < 82 || best.score === ranked[1]?.score || releases.length >= 12) {
    return { state: 'ambiguous' } as const;
  }
  return { state: 'matched', ...best } as const;
}

export type LookupFailure = 'unmatched' | 'ambiguous' | 'missing' | 'invalid' | 'network' | 'limited';

export function retryDelay(state: LookupFailure, attempts: number) {
  if (state === 'limited' || state === 'network') {
    return Math.min(6 * 3600_000, (state === 'limited' ? 60_000 : 15_000) * 2 ** Math.min(attempts - 1, 12));
  }
  return 7 * 86400_000;
}
