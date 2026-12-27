import { AutomaticArtwork } from './automatic-artwork';
import { Injectable, signal } from '@angular/core';
import { albumKey, type AlbumCover, type Track } from '@statocyst/contracts';

type StoredCover = AlbumCover & { image: Blob };
type ActiveCover = AlbumCover & { url: string };

// Keep manual choices in their original store. Automatic cleanup only touches the second store.
function openCovers(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('statocyst-album-artwork', 2);
    request.onupgradeneeded = event => {
      if (event.oldVersion < 1) request.result.createObjectStore('covers', { keyPath: 'key' });
      request.result.createObjectStore('automatic', { keyPath: 'key' });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

@Injectable({ providedIn: 'root' })
export class AlbumArtworkStore {
  private readonly covers = signal(new Map<string, ActiveCover>());
  readonly automatic = new AutomaticArtwork(key => this.covers().has(key));
  readonly unavailable = signal(false);
  private readonly ready = this.load().catch(() => {
    this.unavailable.set(true);
    return null;
  });

  private async load() {
    const db = await openCovers();
    const rows = await new Promise<StoredCover[]>((resolve, reject) => {
      const request = db.transaction('covers').objectStore('covers').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    this.covers.set(new Map(rows.map(({ image, ...row }) => [row.key, { ...row, url: URL.createObjectURL(image) }])));
    void this.automatic.init(db).catch(() => this.automatic.error.set('Automatic artwork could not start.'));
    return db;
  }

  get(track: Track) {
    return track.mediaKind === 'podcast' ? undefined : this.covers().get(albumKey(track));
  }

  resolve(track: Track): Track {
    const override = this.get(track);
    if (track.mediaKind === 'podcast') return track;
    const artworkUrl = override?.url ?? this.automatic.resolve(track);
    return artworkUrl === track.artworkUrl ? track : { ...track, artworkUrl };
  }

  async save(key: string, choice: StoredCover | null) {
    const db = await this.ready;
    if (!db) throw new Error('Artwork storage is unavailable.');
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('covers', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      const store = tx.objectStore('covers');
      if (choice) store.put(choice);
      else store.delete(key);
    });
    const next = new Map(this.covers());
    const previous = next.get(key);
    if (choice) next.set(key, { ...choice, url: URL.createObjectURL(choice.image) });
    else next.delete(key);
    this.covers.set(next);
    this.automatic.rebuild();
    if (previous) URL.revokeObjectURL(previous.url);
  }
}
