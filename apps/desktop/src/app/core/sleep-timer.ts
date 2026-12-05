import { computed, signal } from '@angular/core';

/** Minutes until pause, or `'end'` to stop when the current track finishes. */
export type SleepMode = 15 | 30 | 45 | 60 | 'end';

export const SLEEP_OPTIONS: readonly SleepMode[] = [15, 30, 45, 60, 'end'];

export const SLEEP_FADE_MS = 10_000;
const FADE_STEP_MS = 500;
const TICK_MS = 1000;

export interface SleepTimerHost {
  volume(): number;
  setVolume(volume: number): Promise<unknown> | void;
  pause(): Promise<unknown> | void;
}

export function sleepLabel(mode: SleepMode): string {
  return mode === 'end' ? 'End of track' : `${mode} minutes`;
}

/**
 * Session-only sleep timer. Fades the volume over the last ten seconds, pauses,
 * then restores the volume so the next play is not silent. Kept free of Angular
 * injection so it can be driven with fake timers.
 */
export class SleepTimer {
  readonly mode = signal<SleepMode | null>(null);
  readonly fading = signal(false);
  /** Milliseconds left on a minutes timer; null for "end of track" or when off. */
  readonly remainingMs = signal<number | null>(null);
  readonly active = computed(() => this.mode() !== null);

  private deadline = 0;
  private armedEntryId: string | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private fade: ReturnType<typeof setInterval> | null = null;
  private fadeFromVolume = 0;

  constructor(private readonly host: SleepTimerHost) {}

  start(mode: SleepMode, currentEntryId: string | null): void {
    this.cancel();
    this.mode.set(mode);
    this.armedEntryId = currentEntryId;
    if (mode === 'end') return;
    this.deadline = Date.now() + mode * 60_000;
    this.remainingMs.set(mode * 60_000);
    this.tick = setInterval(() => this.onTick(), TICK_MS);
  }

  /** Turns the timer off; if a fade was in progress the volume is put back. */
  cancel(): void {
    const wasFading = this.fading();
    this.clearTimers();
    if (wasFading) void this.host.setVolume(this.fadeFromVolume);
    this.reset();
  }

  /** Playback progress, used by "end of track" to start the fade for the last seconds. */
  onPosition(positionMs: number, durationMs: number): void {
    if (this.mode() !== 'end' || this.fading() || durationMs <= 0) return;
    const remaining = durationMs - positionMs;
    if (remaining <= SLEEP_FADE_MS) this.beginFade(Math.max(1000, remaining));
  }

  /** Moving to another entry means the armed track ended. */
  onTrackChanged(entryId: string): void {
    if (this.mode() !== 'end' || entryId === this.armedEntryId) return;
    void this.finish();
  }

  private onTick(): void {
    const remaining = Math.max(0, this.deadline - Date.now());
    this.remainingMs.set(remaining);
    if (remaining <= SLEEP_FADE_MS && !this.fading()) this.beginFade(Math.max(1000, remaining));
  }

  private beginFade(durationMs: number): void {
    this.fading.set(true);
    this.fadeFromVolume = this.host.volume();
    const startedAt = Date.now();
    this.fade = setInterval(() => {
      const t = Math.min(1, (Date.now() - startedAt) / durationMs);
      void this.host.setVolume(this.fadeFromVolume * (1 - t));
      if (t >= 1) void this.finish();
    }, FADE_STEP_MS);
  }

  private async finish(): Promise<void> {
    const restore = this.fading() ? this.fadeFromVolume : this.host.volume();
    this.clearTimers();
    this.reset();
    await this.host.pause();
    await this.host.setVolume(restore);
  }

  private clearTimers(): void {
    if (this.tick) clearInterval(this.tick);
    if (this.fade) clearInterval(this.fade);
    this.tick = null;
    this.fade = null;
  }

  private reset(): void {
    this.mode.set(null);
    this.fading.set(false);
    this.remainingMs.set(null);
    this.armedEntryId = null;
  }
}
