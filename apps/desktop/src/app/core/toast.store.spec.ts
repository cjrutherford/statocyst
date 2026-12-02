import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastStore } from './toast.store';

describe('ToastStore lifetimes', () => {
  let store: ToastStore;
  beforeEach(() => {
    vi.useFakeTimers();
    store = new ToastStore();
  });
  afterEach(() => vi.useRealTimers());

  it('dismisses info and success after about 4s', () => {
    store.push('a');
    store.success('b');
    vi.advanceTimersByTime(3900);
    expect(store.toasts().length).toBe(2);
    vi.advanceTimersByTime(200);
    expect(store.toasts().length).toBe(0);
  });

  it('keeps errors for about 8s', () => {
    store.error('bad');
    vi.advanceTimersByTime(7900);
    expect(store.toasts().length).toBe(1);
    vi.advanceTimersByTime(200);
    expect(store.toasts().length).toBe(0);
  });

  it('extends toasts with an action', () => {
    store.push('x', 'error', undefined, undefined, { label: 'Retry', run: () => undefined });
    vi.advanceTimersByTime(8100);
    expect(store.toasts().length).toBe(1);
    vi.advanceTimersByTime(4000);
    expect(store.toasts().length).toBe(0);
  });

  it('pauses while hovered and resumes afterwards', () => {
    store.push('x');
    const id = store.toasts()[0].id;
    vi.advanceTimersByTime(2000);
    store.pause(id);
    vi.advanceTimersByTime(60000);
    expect(store.toasts().length).toBe(1);
    store.resume(id);
    vi.advanceTimersByTime(2100);
    expect(store.toasts().length).toBe(0);
  });

  it('caps the visible stack at two', () => {
    store.push('1');
    store.push('2');
    store.push('3');
    expect(store.toasts().map((t) => t.message)).toEqual(['2', '3']);
  });

  it('replaces a repeated error instead of stacking it', () => {
    store.error('Sync failed');
    store.error('Sync failed');
    expect(store.toasts().length).toBe(1);
  });

  it('dismissErrors keeps non-error toasts', () => {
    store.error('bad');
    store.success('ok');
    store.dismissErrors();
    expect(store.toasts().map((t) => t.message)).toEqual(['ok']);
  });

  it('shows only the newest toast at phone width', () => {
    vi.stubGlobal('window', { matchMedia: (q: string) => ({ matches: q.includes('720') }) });
    try {
      store.push('1');
      store.push('2');
      expect(store.toasts().map((t) => t.message)).toEqual(['2']);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
