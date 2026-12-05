import { Injectable, signal } from '@angular/core';
import { describeError, describeThrown, isCodeLike, isRetryableCode } from './error-messages';

export type ToastKind = 'info' | 'success' | 'error';

export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
  detail?: string;
  /** Optional inline action (e.g. Retry); dismisses the toast when used. */
  action?: { label: string; run: () => void };
}

/** Info is a passing acknowledgement; errors stay long enough to read and act on. */
const DEFAULT_TTL_MS: Record<ToastKind, number> = { info: 4000, success: 4000, error: 8000 }
/** Toasts with an action (Retry) get extra time to be reached. */
const ACTION_EXTRA_MS = 4000;
/** Most toasts shown at once; older ones collapse away. */
export const MAX_VISIBLE_TOASTS = 2;
/** Horizontal travel (px) after which releasing a touch drag dismisses the toast. */
const SWIPE_DISMISS_PX = 72;

/** Phones show a single toast (newest replaces older) so the page body stays reachable. */
export function visibleCap(): number {
  try {
    if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 720px)').matches) return 1;
  } catch {
    /* fall through */
  }
  return MAX_VISIBLE_TOASTS;
}

let swipeInstalled = false;

/**
 * Drag-to-dismiss for toasts on touch screens. The toasts are rendered by the app shell, so
 * this listens on the document and acts on whichever `.toast` the finger is on; dismissal
 * goes through the toast's own close button so the store stays the single source of truth.
 */
function installToastSwipe(): void {
  if (swipeInstalled || typeof document === 'undefined') return;
  swipeInstalled = true;
  let active: { el: HTMLElement; id: number; x: number; dx: number } | null = null;

  document.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse') return;
    const el = (event.target as HTMLElement | null)?.closest<HTMLElement>('.toast');
    if (!el || (event.target as HTMLElement).closest('button')) return;
    active = { el, id: event.pointerId, x: event.clientX, dx: 0 };
    el.style.transition = 'none';
    el.setPointerCapture?.(event.pointerId);
  });
  document.addEventListener('pointermove', (event) => {
    if (!active || event.pointerId !== active.id) return;
    active.dx = event.clientX - active.x;
    active.el.style.transform = `translateX(${active.dx}px)`;
    active.el.style.opacity = String(Math.max(0.25, 1 - Math.abs(active.dx) / 240));
  });
  const end = (event: PointerEvent): void => {
    if (!active || event.pointerId !== active.id) return;
    const { el, dx } = active;
    active = null;
    if (event.type === 'pointerup' && Math.abs(dx) >= SWIPE_DISMISS_PX) {
      el.querySelector<HTMLButtonElement>('.toast__close')?.click();
      return;
    }
    el.style.transition = 'transform 160ms ease, opacity 160ms ease';
    el.style.transform = '';
    el.style.opacity = '';
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
}

@Injectable({ providedIn: 'root' })
export class ToastStore {
  private counter = 0;
  private readonly timers = new Map<number, { handle: ReturnType<typeof setTimeout> | null; remaining: number; started: number }>();
  readonly toasts = signal<Toast[]>([]);

  constructor() {
    installToastSwipe();
  }

  push(
    message: string,
    kind: ToastKind = 'info',
    detail?: string,
    ttl?: number,
    action?: Toast['action'],
  ): void {
    this.counter += 1;
    const toast: Toast = {
      id: this.counter,
      kind,
      message,
      ...(detail ? { detail } : {}),
      ...(action ? { action } : {}),
    };
    const life = (ttl ?? DEFAULT_TTL_MS[kind]) + (action ? ACTION_EXTRA_MS : 0);
    // A retried action replaces its earlier error instead of stacking beside it.
    const kept = this.toasts().filter((t) => {
      const same = kind === 'error' && t.kind === 'error' && t.message === message;
      if (same) this.clearTimer(t.id);
      return !same;
    });
    const cap = visibleCap();
    const next = [...kept, toast];
    for (const dropped of next.slice(0, -cap)) this.clearTimer(dropped.id);
    this.toasts.set(next.slice(-cap));
    if (life > 0) this.startTimer(toast.id, life);
  }

  /** Hover/focus holds the toast on screen; it keeps its remaining time once released. */
  pause(id: number): void {
    const t = this.timers.get(id);
    if (!t || t.handle === null) return;
    clearTimeout(t.handle);
    t.handle = null;
    t.remaining = Math.max(1000, t.remaining - (Date.now() - t.started));
  }

  resume(id: number): void {
    const t = this.timers.get(id);
    if (!t || t.handle !== null) return;
    this.startTimer(id, t.remaining);
  }

  private startTimer(id: number, ms: number): void {
    this.clearTimer(id);
    this.timers.set(id, {
      handle: setTimeout(() => this.dismiss(id), ms),
      remaining: ms,
      started: Date.now(),
    });
  }

  private clearTimer(id: number): void {
    const t = this.timers.get(id);
    if (t?.handle != null) clearTimeout(t.handle);
    this.timers.delete(id);
  }

  success(message: string, detail?: string): void {
    this.push(message, 'success', detail);
  }

  error(message: string, detail?: string): void {
    this.push(message, 'error', detail);
  }

  /** Shows a coded host error as a human sentence, with Retry when it is worth retrying. */
  failure(error: { code: string; message: string }, retry?: () => void): void {
    const message = describeError(error.code, error.message);
    const detail = error.message && error.message !== message && !isCodeLike(error.message) ? error.message : undefined;
    const action = retry && isRetryableCode(error.code) ? { label: 'Retry', run: retry } : undefined;
    this.push(message, 'error', detail, undefined, action);
  }

  /** An error toast for a thrown failure, with an optional Retry. */
  errorWithRetry(message: string, error: unknown, retry?: () => void): void {
    this.push(message, 'error', describeThrown(error, ''), undefined, retry ? { label: 'Retry', run: retry } : undefined);
  }

  /** Error toasts are stale once the user navigates elsewhere. */
  dismissErrors(): void {
    for (const t of this.toasts()) if (t.kind === 'error') this.clearTimer(t.id);
    this.toasts.update((current) => current.filter((t) => t.kind !== 'error'));
  }

  dismiss(id: number): void {
    this.clearTimer(id);
    this.toasts.update((current) => current.filter((toast) => toast.id !== id));
  }
}
