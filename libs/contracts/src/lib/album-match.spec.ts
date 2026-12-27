import { expect, it } from 'vitest';
import { matchRelease, retryDelay, searchable } from './album-match';

const album = { artist: 'Band', album: 'Record', year: 2000, count: 12 };
const release = {
  id: 'first', title: 'RECORD', date: '2000-12', 'artist-credit': [{ name: 'Band' }], 'track-count': 12,
};

it('requires corroboration beyond a name and rejects ambiguous or incomplete results', () => {
  expect(matchRelease(album, [release])).toMatchObject({ state: 'matched', score: 100 });
  expect(matchRelease(album, [{ ...release, date: undefined, 'track-count': undefined }]).state).toBe('ambiguous');
  expect(matchRelease(album, [release, { ...release, id: 'other' }]).state).toBe('ambiguous');
  expect(matchRelease(album, [release, ...Array(11).fill({ ...release, date: '1998' })]).state).toBe('ambiguous');
});

it('excludes conflicting credits, release dates, editions and low provider scores', () => {
  for (const patch of [{ date: '2020' }, { 'track-count': 14 }, { score: 55 }, { status: 'Bootleg' },
    { title: 'Similar' }, { 'artist-credit': [{ name: 'Different' }] }, { disambiguation: 'Deluxe' }]) {
    expect(matchRelease(album, [{ ...release, ...patch }]).state).toBe('unmatched');
  }
  expect(searchable({ ...album, artist: 'Unknown artist' })).toBe(false);
});

it('backs off transient failures and retains negative results for a week', () => {
  expect(retryDelay('network', 2)).toBe(30000);
  expect(retryDelay('limited', 1)).toBe(60000);
  expect(retryDelay('limited', 100)).toBe(21600000);
  expect(retryDelay('missing', 1)).toBe(604800000);
});
