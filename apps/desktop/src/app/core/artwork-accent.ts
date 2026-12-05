import { effect, inject, Injectable, signal } from '@angular/core';
import { sampleAccent, type AccentColors } from './accent-color';
import { PlaybackStore } from './playback.store';

/** Current-track accent. `null` means "use the default theme cyan". */
@Injectable({ providedIn: 'root' })
export class ArtworkAccentStore {
  private readonly playback = inject(PlaybackStore);
  private readonly cache = new Map<string, AccentColors | null>();
  readonly accent = signal<AccentColors | null>(null);

  constructor() {
    effect(() => {
      const url = this.playback.track()?.artworkUrl ?? null;
      if (!url) {
        this.accent.set(null);
        return;
      }
      if (this.cache.has(url)) {
        this.accent.set(this.cache.get(url) ?? null);
        return;
      }
      void sampleAccent(url).then((colors) => {
        this.cache.set(url, colors);
        if (this.playback.track()?.artworkUrl === url) this.accent.set(colors);
      });
    });
  }
}
