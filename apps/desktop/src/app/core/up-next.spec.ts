import { describe, expect, it } from 'vitest';
import type { QueueSnapshot } from '@statocyst/contracts';
import { shuffledPlayOrder, upNextEntries } from './up-next';

const entry = (id: string) => ({ entryId: id, trackId: `t${id}`, track: { id: `t${id}` } as never });
const queue = (over: Partial<QueueSnapshot> = {}): QueueSnapshot => ({
  entries: ['a', 'b', 'c', 'd', 'e'].map(entry),
  currentEntryId: 'b',
  shuffle: false,
  repeat: 'off',
  context: 'music',
  active: true,
  ...over,
});

describe('upNextEntries', () => {
  it('follows queue order without shuffle', () => {
    expect(upNextEntries(queue()).map((e) => e.entryId)).toEqual(['c', 'd', 'e']);
  });

  it('follows the reported play order with shuffle', () => {
    const q = queue({ shuffle: true, upcomingEntryIds: ['e', 'a', 'd', 'c'] });
    expect(upNextEntries(q).map((e) => e.entryId)).toEqual(['e', 'a', 'd']);
  });

  it('falls back to queue order when the host reports no shuffle order', () => {
    expect(upNextEntries(queue({ shuffle: true })).map((e) => e.entryId)).toEqual(['c', 'd', 'e']);
  });

  it('skips unknown ids and starts from the top with no current entry', () => {
    const q = queue({ shuffle: true, upcomingEntryIds: ['zz', 'c'] });
    expect(upNextEntries(q).map((e) => e.entryId)).toEqual(['c']);
    expect(upNextEntries(queue({ currentEntryId: null })).map((e) => e.entryId)).toEqual(['a', 'b', 'c']);
  });
});

describe('shuffledPlayOrder', () => {
  it('lists the current entry then the real play order', () => {
    const q = queue({ shuffle: true, upcomingEntryIds: ['e', 'a', 'd', 'c'] });
    expect(shuffledPlayOrder(q)?.map((e) => e.entryId)).toEqual(['b', 'e', 'a', 'd', 'c']);
  });

  it('is null without shuffle or without a reported order', () => {
    expect(shuffledPlayOrder(queue({ upcomingEntryIds: ['c'] }))).toBeNull();
    expect(shuffledPlayOrder(queue({ shuffle: true }))).toBeNull();
  });
});
