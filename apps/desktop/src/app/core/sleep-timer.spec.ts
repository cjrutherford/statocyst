import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SleepTimer } from './sleep-timer';

function setup(volume = 0.8) {
  const state = { volume, paused: false, volumes: [] as number[] };
  const timer = new SleepTimer({
    volume: () => state.volume,
    setVolume: (v) => {
      state.volume = v;
      state.volumes.push(v);
    },
    pause: () => {
      state.paused = true;
    },
  });
  return { state, timer };
}

describe('SleepTimer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('counts down, fades over the last ten seconds, pauses and restores volume', async () => {
    const { state, timer } = setup(0.8);
    timer.start(15, 'e1');
    expect(timer.mode()).toBe(15);
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 11_000);
    expect(state.paused).toBe(false);
    expect(state.volumes).toEqual([]);
    expect(timer.remainingMs()).toBeLessThanOrEqual(12_000);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(timer.fading()).toBe(true);
    expect(state.volume).toBeLessThan(0.8);
    expect(state.paused).toBe(false);

    await vi.advanceTimersByTimeAsync(6_000);
    expect(state.paused).toBe(true);
    expect(state.volume).toBe(0.8);
    expect(timer.mode()).toBeNull();
    expect(Math.min(...state.volumes)).toBeLessThan(0.1);
  });

  it('cancel stops the timer and restores a mid-fade volume', async () => {
    const { state, timer } = setup(0.6);
    timer.start(15, 'e1');
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 5_000);
    expect(timer.fading()).toBe(true);
    timer.cancel();
    expect(state.volume).toBe(0.6);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.paused).toBe(false);
    expect(timer.mode()).toBeNull();
  });

  it('end of track fades in the last seconds and pauses when the entry changes', async () => {
    const { state, timer } = setup(1);
    timer.start('end', 'e1');
    timer.onPosition(100_000, 200_000);
    expect(timer.fading()).toBe(false);
    timer.onPosition(192_000, 200_000);
    expect(timer.fading()).toBe(true);
    timer.onTrackChanged('e2');
    await vi.advanceTimersByTimeAsync(0);
    expect(state.paused).toBe(true);
    expect(state.volume).toBe(1);
    expect(timer.mode()).toBeNull();
  });

  it('end of track ignores a change event for the armed entry', () => {
    const { state, timer } = setup();
    timer.start('end', 'e1');
    timer.onTrackChanged('e1');
    expect(state.paused).toBe(false);
    expect(timer.mode()).toBe('end');
  });

  it('starting a new timer replaces the previous one', async () => {
    const { state, timer } = setup();
    timer.start(15, 'e1');
    timer.start(30, 'e1');
    await vi.advanceTimersByTimeAsync(15 * 60_000 + 1000);
    expect(state.paused).toBe(false);
    expect(timer.mode()).toBe(30);
  });
});
