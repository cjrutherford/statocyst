import type { QueueEntryView, QueueSnapshot } from '@statocyst/contracts';

/**
 * The entries that will actually play after the current one. With shuffle on the
 * host reports the real play order; otherwise (or when it cannot) queue order.
 */
export function upNextEntries(queue: QueueSnapshot, limit = 3): QueueEntryView[] {
  const index = queue.currentEntryId
    ? queue.entries.findIndex((entry) => entry.entryId === queue.currentEntryId)
    : -1;
  if (queue.shuffle && queue.upcomingEntryIds) {
    const byId = new Map(queue.entries.map((entry) => [entry.entryId, entry]));
    const ordered: QueueEntryView[] = [];
    for (const id of queue.upcomingEntryIds) {
      const entry = byId.get(id);
      if (entry && entry.entryId !== queue.currentEntryId) ordered.push(entry);
      if (ordered.length >= limit) break;
    }
    return ordered;
  }
  return index < 0 ? queue.entries.slice(0, limit) : queue.entries.slice(index + 1, index + 1 + limit);
}

/**
 * The queue as it will actually play while shuffled: the current entry followed by
 * every upcoming entry. Null when shuffle is off or the host reports no order, in
 * which case callers show the stored queue order.
 */
export function shuffledPlayOrder(queue: QueueSnapshot): QueueEntryView[] | null {
  if (!queue.shuffle || !queue.upcomingEntryIds) return null;
  const current = queue.entries.find((entry) => entry.entryId === queue.currentEntryId);
  const upcoming = upNextEntries(queue, Number.POSITIVE_INFINITY);
  return current ? [current, ...upcoming] : upcoming;
}
