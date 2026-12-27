import { computed, signal } from '@angular/core';
import {
  albumKey, matchRelease, retryDelay, searchable,
  type AlbumQuery, type LookupFailure, type Track,
} from '@statocyst/contracts';
import { deferLookups, downloadCover, LookupError, prepareCover, searchReleases } from './album-search';
import { bridge } from './bridge';

interface Entry {
  key: string;
  state: LookupFailure | 'downloaded' | 'evicted';
  attempts: number;
  updated: number;
  retryAt: number;
  image?: Blob;
  releaseId?: string;
  score?: number;
}
interface Group extends AlbumQuery { sources: Set<string> }

const maxBytes = 64 * 1024 * 1024;
const preference = 'statocyst.automatic-artwork';
const labels = {
  unmatched: 'No matching release', ambiguous: 'Needs manual review', missing: 'Release has no cover',
  invalid: 'Invalid image', network: 'Network error', limited: 'Provider rate limit',
  downloaded: 'Automatically matched', evicted: 'Cover evicted to free space',
};

export class AutomaticArtwork {
  readonly enabled = signal<boolean | null>(null);
  readonly error = signal('');
  private readonly active = signal('');
  private readonly revision = signal(0);
  private readonly cache = new Map<string, Entry>();
  private readonly urls = new Map<string, string>();
  private readonly broken = new Set<string>();
  private readonly groups = new Map<string, Group>();
  private readonly imagesChanged = signal(0);
  private readonly pending = new Map<string, Group>();
  private db?: IDBDatabase;
  private timer?: ReturnType<typeof setTimeout>;
  private controller?: AbortController;
  private pausedUntil = 0;

  constructor(private readonly manual: (key: string) => boolean) {}

  async init(db: IDBDatabase) {
    this.db = db;
    const rows = await new Promise<Entry[]>((resolve, reject) => {
      const request = db.transaction('automatic').objectStore('automatic').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    for (const row of rows) {
      this.cache.set(row.key, row);
      if (row.state === 'limited') this.pausedUntil = Math.max(this.pausedUntil, row.retryAt);
    }
    deferLookups(this.pausedUntil);
    const api = bridge();
    this.enabled.set(api.getExternalArtwork ? (await api.getExternalArtwork()).enabled : localStorage.getItem(preference) === 'true');
    this.rebuild();
  }

  async toggle(enabled: boolean) {
    const api = bridge();
    this.stop();
    if (api.setExternalArtwork) enabled = (await api.setExternalArtwork({ enabled })).enabled;
    else localStorage.setItem(preference, String(enabled));
    this.enabled.set(enabled);
    this.rebuild();
  }

  index(tracks: Track[]) {
    this.groups.clear();
    for (const track of tracks) {
      if (track.mediaKind === 'podcast' || track.sourceKind === 'podcast' || track.missing) continue;
      const key = albumKey(track);
      let group = this.groups.get(key);
      if (!group) {
        group = { album: track.album, artist: track.albumArtist || track.artist, year: track.year, count: 0, sources: new Set() };
        this.groups.set(key, group);
      }
      group.count++;
      if (track.artworkUrl) group.sources.add(track.artworkUrl);
    }
    this.rebuild();
  }

  failedSource(url: string | null) {
    if (!url || url.startsWith('blob:') || this.broken.has(url)) return;
    this.broken.add(url);
    this.rebuild();
  }

  private hasSource(group: Group) {
    for (const source of group.sources) if (!this.broken.has(source)) return true;
    return false;
  }

  resolve(track: Track) {
    if (!this.enabled()) return track.artworkUrl;
    this.imagesChanged();
    const key = albumKey(track);
    const group = this.groups.get(key);
    if (!group) return track.artworkUrl;
    if (track.artworkUrl && !this.broken.has(track.artworkUrl)) return track.artworkUrl;
    for (const source of group.sources) if (!this.broken.has(source)) return source;
    const image = this.cache.get(key)?.image;
    if (!image) return null;
    if (!this.urls.has(key)) this.urls.set(key, URL.createObjectURL(image));
    return this.urls.get(key)!;
  }

  status(track: Track) {
    this.revision();
    const key = albumKey(track);
    if (!this.enabled() || this.manual(key)) return '';
    const group = this.groups.get(key);
    if (this.active() === key) return 'Looking up cover…';
    const row = this.cache.get(key);
    if (row && group && !this.hasSource(group)) {
      return labels[row.state] + (row.retryAt ? ' · Retry ' + new Date(row.retryAt).toLocaleString() : '');
    }
    return this.pending.has(key) ? 'Queued for lookup' : '';
  }

  readonly summary = computed(() => {
    this.revision();
    let bytes = 0, cached = 0, failed = 0;
    for (const entry of this.cache.values()) {
      if (entry.image) { bytes += entry.image.size; cached++; }
      else if (this.pending.has(entry.key)) failed++;
    }
    return cached + ' cached (' + (bytes / 1048576).toFixed(1) + ' / 64 MB) · ' +
      (this.pending.size - failed) + ' queued · ' + failed + ' awaiting retry or review';
  });

  private stop() {
    clearTimeout(this.timer);
    this.controller?.abort();
    this.controller = undefined;
    this.active.set('');
  }

  rebuild() {
    this.pending.clear();
    if (this.enabled()) {
      for (const [key, group] of this.groups) {
        if (!this.manual(key) && !this.hasSource(group) && !this.cache.get(key)?.image &&
            searchable(group)) this.pending.set(key, group);
      }
    }
    if (!this.pending.has(this.active())) this.stop();
    this.imagesChanged.update(n => n + 1);
    this.revision.update(n => n + 1);
    this.schedule();
  }

  private schedule() {
    clearTimeout(this.timer);
    if (this.controller || !this.enabled() || this.error()) return;
    let due = Infinity;
    for (const key of this.pending.keys()) {
      due = Math.min(due, this.cache.get(key)?.retryAt ?? 0);
      if (due <= Date.now()) break;
    }
    if (!Number.isFinite(due)) return;
    this.timer = setTimeout(() => void this.run(), Math.min(2147483647, Math.max(0, Math.max(due, this.pausedUntil) - Date.now())));
  }

  private async run() {
    let next: [string, Group] | undefined;
    for (const candidate of this.pending) {
      if ((this.cache.get(candidate[0])?.retryAt ?? 0) <= Date.now()) {
        next = candidate;
        break;
      }
    }
    if (!next || Date.now() < this.pausedUntil) return this.schedule();
    const [key, group] = next;
    const controller = this.controller = new AbortController();
    this.active.set(key);
    const timeout = setTimeout(() => controller.abort(), 30000);
    let entry: Entry;
    try {
      const rows = await searchReleases(group.artist, group.album, group.year?.toString() ?? '', controller.signal);
      const match = matchRelease(group, rows);
      if (match.state !== 'matched') throw new LookupError(match.state, match.state);
      const image = await downloadCover(match.release.id, controller.signal);
      try { await prepareCover(image); }
      catch { throw new LookupError('invalid', 'Invalid cover'); }
      entry = { key, image, releaseId: match.release.id, score: match.score, state: 'downloaded', updated: Date.now(), retryAt: 0, attempts: 0 };
    } catch (error) {
      const state = error instanceof LookupError ? error.state : 'network';
      const previous = this.cache.get(key);
      const attempts = previous?.state === state ? previous.attempts + 1 : 1;
      const retryAt = Math.max(Date.now() + retryDelay(state, attempts), error instanceof LookupError ? error.until : 0);
      entry = { key, state, retryAt, attempts, updated: Date.now() };
    } finally {
      clearTimeout(timeout);
    }
    if (controller !== this.controller) return;
    if (entry.state === 'limited') {
      this.pausedUntil = entry.retryAt;
      deferLookups(entry.retryAt);
    }
    if (entry.state === 'network') this.pausedUntil = Math.min(entry.retryAt, Date.now() + 60_000);
    try {
      await this.commit(entry);
      if (controller !== this.controller) return;
      if (entry.image) this.pending.delete(key);
    } catch {
      this.error.set('Automatic artwork storage failed. Clear the artwork cache to retry.');
    } finally {
      if (controller === this.controller) {
        this.controller = undefined;
        this.active.set('');
        this.schedule();
      }
    }
  }

  private async commit(entry?: Entry) {
    const evictions: Entry[] = [];
    if (entry?.image) {
      let bytes = entry.image.size;
      for (const row of [...this.cache.values()].sort((a, b) => b.updated - a.updated)) {
        if (row.image && (bytes += row.image.size) > maxBytes) {
          evictions.push({ key: row.key, state: 'evicted', attempts: 0, updated: Date.now(), retryAt: Date.now() + 7 * 86400_000 });
        }
      }
    }
    await new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction('automatic', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      const store = tx.objectStore('automatic');
      if (entry) {
        for (const row of evictions) store.put(row);
        store.put(entry);
      } else store.clear();
    });
    // A previous write may have completed while the clear transaction waited.
    const remove = entry ? evictions.map(row => row.key) : this.cache.keys();
    for (const key of remove) {
      const url = this.urls.get(key);
      if (url) URL.revokeObjectURL(url);
      this.urls.delete(key);
      this.cache.delete(key);
    }
    for (const row of evictions) {
      this.cache.set(row.key, row);
      const group = this.groups.get(row.key);
      if (group && !this.manual(row.key) && !this.hasSource(group)) this.pending.set(row.key, group);
    }
    if (entry) this.cache.set(entry.key, entry);
    if (entry?.image || !entry) this.imagesChanged.update(n => n + 1);
    this.revision.update(n => n + 1);
  }

  async clear() {
    this.stop();
    await this.commit();
    this.broken.clear();
    this.error.set('');
    this.rebuild();
  }
}
