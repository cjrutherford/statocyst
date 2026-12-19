import { computed, Injectable, signal } from '@angular/core';

export type RootView = 'library' | 'playlists' | 'podcasts' | 'offline' | 'settings';
export type View = RootView | 'now' | 'queue';

/** Keeps primary destinations independent and gives transient screens a short return path. */
@Injectable({ providedIn: 'root' })
export class NavigationStore {
  readonly view = signal<View>('library');
  private readonly transientOrigins: View[] = [];
  /** True when the current transient screen was opened from Now Playing. */
  readonly openedFromNow = signal(false);
  readonly canGoBack = computed(() => this.view() !== 'library' || this.transientOrigins.length > 0);

  /** The next navigation came from the bottom nav: a top-level destination with no origin to return to. */
  private topLevelNext = false;

  markTopLevel(): void {
    this.topLevelNext = true;
  }

  navigate(view: View): void {
    const topLevel = this.topLevelNext;
    this.topLevelNext = false;
    if (view === this.view()) return;
    if (topLevel && view === 'queue') {
      this.transientOrigins.length = 0;
    } else if (view === 'now' || view === 'queue') {
      this.transientOrigins.push(this.view());
      if (this.transientOrigins.length > 4) this.transientOrigins.shift();
    } else {
      this.transientOrigins.length = 0;
    }
    this.view.set(view);
    this.syncOrigin();
  }

  back(): boolean {
    const previous = this.peekBack();
    if (!previous) return false;
    this.transientOrigins.pop();
    this.view.set(previous);
    this.syncOrigin();
    return true;
  }

  peekBack(): View | null {
    const origin = this.transientOrigins[this.transientOrigins.length - 1];
    if (origin) return origin;
    return this.view() === 'library' ? null : 'library';
  }

  clearHistory(): void {
    this.transientOrigins.length = 0;
    this.syncOrigin();
  }

  private syncOrigin(): void {
    this.openedFromNow.set(this.transientOrigins[this.transientOrigins.length - 1] === 'now');
  }
}
