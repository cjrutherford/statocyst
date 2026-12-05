import { ApplicationRef, Injectable, inject, signal } from '@angular/core';
import { NavigationStore, type View } from './navigation.store';

export type FoamPhase = 'idle' | 'covering' | 'revealing';

interface ViewTransitionLike {
  finished: Promise<void>;
}

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => Promise<void> | void) => ViewTransitionLike;
};

/** Depth rank used to choose dive (deeper) or surface (shallower). */
const DEPTH: Record<View, number> = {
  settings: 0,
  library: 0,
  podcasts: 0,
  playlists: 0,
  offline: 1,
  queue: 2,
  now: 3,
};

/** These must match the foam component's CSS durations. */
const FOAM_COVER_MS = 300;
const FOAM_REVEAL_MS = 500;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * Owns screen transitions.
 *
 * - Any move involving Now Playing uses the depth/dive View Transition.
 * - Lateral moves between Library, Playlists, Offline, Queue and Settings use
 *   the foam bubble wipe, including Settings' internal tabs.
 * - Reduced motion (OS preference) or a busy transition degrades to an instant
 *   update so taps are never dropped.
 */
@Injectable({ providedIn: 'root' })
export class ScreenTransitionService {
  private readonly navigation = inject(NavigationStore);
  private readonly appRef = inject(ApplicationRef);
  private busy = false;
  private operation = 0;
  private pendingNavigation: { operation: number; view: View; apply: () => void } | null = null;

  /** Read by the foam overlay component. */
  readonly foam = signal<FoamPhase>('idle');

  private get reduced(): boolean {
    return (
      typeof window !== 'undefined' &&
      !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    );
  }

  go(view: View): Promise<void> {
    if (view === this.navigation.view()) {
      this.cancelPendingNavigation();
      return Promise.resolve();
    }
    const operation = ++this.operation;
    const apply = () => {
      if (operation === this.operation) {
        this.navigation.navigate(view);
        // The scroller is shared with the library: reveal Now Playing / Queue at the top
        // inside the transition, not after it, so the dive never starts at a stale offset.
        if (view === 'now' || view === 'queue') {
          this.appRef.tick();
          document.getElementById('main-content')?.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
        }
      }
      if (this.pendingNavigation?.operation === operation) this.pendingNavigation = null;
    };
    this.pendingNavigation = { operation, view, apply };
    return this.run(view, apply);
  }

  /** Apply an in-flight destination before dispatching Back against the visible view. */
  resolvePendingNavigation(): void {
    const pending = this.pendingNavigation;
    if (!pending) return;
    this.operation++;
    this.pendingNavigation = null;
    this.navigation.navigate(pending.view);
  }

  /** Cancels a stale post-transition action when the user starts another navigation. */
  cancelPendingNavigation(): void {
    this.operation++;
    this.pendingNavigation = null;
  }

  /** Returns false when there is nowhere to go. */
  back(): Promise<boolean> {
    const target = this.navigation.peekBack();
    if (!target) return Promise.resolve(false);
    const operation = ++this.operation;
    return this.run(target, () => {
      if (operation === this.operation) this.navigation.back();
    }).then(() => true);
  }

  /** Foam for an in-place change such as a Settings tab. */
  foamChange(update: () => void): Promise<void> {
    if (this.reduced || this.busy) {
      update();
      this.appRef.tick();
      return Promise.resolve();
    }
    return this.runFoam(update);
  }

  private run(target: View, update: () => void): Promise<void> {
    // Never drop a tap: if a transition is already running, apply the change
    // immediately. The in-flight foam/transition will reveal the latest view.
    if (this.reduced || this.busy) {
      update();
      this.appRef.tick();
      return Promise.resolve();
    }
    if (this.navigation.view() === 'now' || target === 'now') {
      return this.runDeep(target, update);
    }
    return this.runFoam(update);
  }

  private async runDeep(target: View, update: () => void): Promise<void> {
    const direction = DEPTH[target] >= DEPTH[this.navigation.view()] ? 'dive' : 'surface';
    const root = document.documentElement;
    const doc = document as ViewTransitionDocument;

    if (typeof doc.startViewTransition !== 'function') {
      // Older WebView / browser: animate the incoming view only.
      root.dataset['transition'] = direction;
      root.dataset['transitionFallback'] = 'true';
      update();
      this.appRef.tick();
      await wait(420);
      delete root.dataset['transition'];
      delete root.dataset['transitionFallback'];
      return;
    }

    this.busy = true;
    root.dataset['transition'] = direction;
    // Morph the artwork between the mini player and Now Playing. A transition name must be
    // unique while captured, so it is handed from the outgoing element to the incoming one.
    const toNow = target === 'now';
    const mini = (): HTMLElement | null => document.querySelector('sc-player-bar .player__art');
    const hero = (): HTMLElement | null => document.querySelector('sc-now-playing .stage__art sc-artwork');
    const name = (el: HTMLElement | null, on: boolean): void => {
      if (el) el.style.setProperty('view-transition-name', on ? 'np-art' : '');
    };
    name(toNow ? mini() : hero(), true);
    try {
      const transition = doc.startViewTransition(() => {
        name(toNow ? mini() : hero(), false);
        update();
        this.appRef.tick();
        name(toNow ? hero() : mini(), true);
      });
      await transition.finished.catch(() => undefined);
    } finally {
      name(mini(), false);
      name(hero(), false);
      delete root.dataset['transition'];
      this.busy = false;
    }
  }

  private async runFoam(update: () => void): Promise<void> {
    this.busy = true;
    try {
      this.foam.set('covering');
      await wait(FOAM_COVER_MS);
      update();
      this.appRef.tick();
      await nextFrame();
      this.foam.set('revealing');
      await wait(FOAM_REVEAL_MS);
    } finally {
      this.foam.set('idle');
      this.busy = false;
    }
  }
}
