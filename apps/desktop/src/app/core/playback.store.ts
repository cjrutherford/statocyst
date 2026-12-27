import { AlbumArtworkStore } from './album-artwork.store';
import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import type {
  PlaybackCommand,
  PlaybackEvent,
  PlaybackSnapshot,
  QueueEntryView,
  QueueSnapshot,
  RepeatMode,
  Result,
  Track,
} from '@statocyst/contracts';
import { upNextEntries } from './up-next';
import { bridge } from './bridge';
import { SleepTimer, type SleepMode } from './sleep-timer';
import { describeError } from './error-messages';
import { ToastStore } from './toast.store';

const EMPTY_SNAPSHOT: PlaybackSnapshot = {
  state: 'idle',
  currentEntryId: null,
  positionMs: 0,
  durationMs: 0,
  volume: 0.85,
  muted: false,
  shuffle: false,
  repeat: 'off',
  rate: 1,
  context: 'music',
  active: true,
  mediaForm: 'audio',
  presentation: 'audio-only',
  videoAvailable: false,
  track: null,
};

const EMPTY_QUEUE: QueueSnapshot = {
  entries: [],
  currentEntryId: null,
  shuffle: false,
  repeat: 'off',
  context: 'music',
  active: true,
};

const QUEUE_COMMANDS = new Set<PlaybackCommand['type']>([
  'play',
  'playEntry',
  'skipNext',
  'skipPrevious',
  'enqueue',
  'playNext',
  'remove',
  'reorder',
  'setShuffle',
  'setRepeat',
  'clear',
]);

const RETRY_COMMANDS = new Set<PlaybackCommand['type']>(['play', 'playEntry', 'skipNext', 'skipPrevious']);

@Injectable({ providedIn: 'root' })
export class PlaybackStore {
  private readonly destroyRef = inject(DestroyRef);
  private readonly toasts = inject(ToastStore);
  private initialised = false;
  /** Guards the initial snapshot read against an event that arrived while it was in flight. */
  private stateRevision = 0;
  private positionRevision = 0;
  private queueRevision = 0;

  readonly snapshot = signal<PlaybackSnapshot>({ ...EMPTY_SNAPSHOT });
  readonly queue = signal<QueueSnapshot>({ ...EMPTY_QUEUE });
  /**
   * Position and duration are high-frequency playback data, deliberately kept out
   * of `snapshot` so a 1 Hz native ticker does not invalidate every component that
   * reads the coarse playback state (track, shuffle, repeat, buffering).
   */
  readonly positionMs = signal(0);
  readonly durationMs = signal(0);
  readonly ready = signal(false);
  readonly lastError = signal<string | null>(null);
  /**
   * The entry from the most recent `trackChanged` event. Unlike `snapshot.track`
   * this only changes when playback actually moves to a new entry, so listening
   * history can record real starts rather than restored or repainted state.
   */
  /** Session-only sleep timer; fades and pauses, then restores the volume. */
  readonly sleep = new SleepTimer({
    volume: () => this.snapshot().volume,
    setVolume: (volume) => this.command({ type: 'setVolume', volume: Math.min(1, Math.max(0, volume)) }),
    pause: () => this.command({ type: 'pause' }),
  });
  readonly lastTrackChange = signal<QueueEntryView | null>(null);

  private readonly artwork = inject(AlbumArtworkStore);
  readonly track = computed<Track | null>(() => {
    const track = this.snapshot().track;
    return track ? this.artwork.resolve(track) : null;
  });
  readonly isPlaying = computed(() => {
    const state = this.snapshot().state;
    return state === 'playing' || state === 'buffering' || state === 'waiting-network';
  });
  readonly progress = computed(() => {
    const durationMs = this.durationMs();
    if (durationMs <= 0) return 0;
    return Math.min(1, Math.max(0, this.positionMs() / durationMs));
  });
  readonly currentIndex = computed(() => {
    const { entries, currentEntryId } = this.queue();
    if (!currentEntryId) return -1;
    return entries.findIndex((entry) => entry.entryId === currentEntryId);
  });
  readonly upNext = computed(() => upNextEntries(this.queue()));
  readonly totalDurationMs = computed(() =>
    this.queue().entries.reduce((sum, entry) => sum + entry.track.durationMs, 0),
  );

  async init(): Promise<void> {
    if (this.initialised) return;
    this.initialised = true;
    const api = bridge();
    const unsubscribe = api.playback.onEvent((event) => this.handleEvent(event));
    this.destroyRef.onDestroy(unsubscribe);
    try {
      const stateRevision = this.stateRevision;
      const positionRevision = this.positionRevision;
      const queueRevision = this.queueRevision;
      const [snapshot, queue] = await Promise.all([
        api.playback.getSnapshot(),
        api.playback.getQueue(),
      ]);
      // A state/queue event may have landed while the initial reads were in
      // flight (cold start runs the library load in parallel). Do not overwrite
      // the newer truth with the stale snapshot captured before it.
      if (this.stateRevision === stateRevision) {
        this.snapshot.set(snapshot);
        if (this.positionRevision === positionRevision) {
          this.positionMs.set(snapshot.positionMs);
          this.durationMs.set(snapshot.durationMs);
        }
      }
      if (this.queueRevision === queueRevision) this.queue.set(queue);
      this.ready.set(true);
    } catch (error) {
      this.toasts.error('Playback state unavailable', String(error));
    }
  }

  async command(command: PlaybackCommand): Promise<Result<PlaybackSnapshot>> {
    let result: Result<PlaybackSnapshot>;
    try {
      result = await bridge().playback.command(command);
    } catch (error) {
      result = { ok: false, error: { code: 'INTERNAL_ERROR', message: String(error) } };
    }
    if (!result.ok) {
      this.lastError.set(describeError(result.error.code, result.error.message));
      this.toasts.failure(result.error, RETRY_COMMANDS.has(command.type) ? () => void this.command(command) : undefined);
      return result;
    }
    this.snapshot.set(result.value);
    this.positionMs.set(result.value.positionMs);
    this.durationMs.set(result.value.durationMs);
    this.lastError.set(null);
    if (QUEUE_COMMANDS.has(command.type)) {
      const queue = await bridge().playback.getQueue().catch(() => null);
      if (queue) this.queue.set(queue);
    }
    return result;
  }

  /**
   * Plays a track. With `contextTrackIds` (the album/list it was picked from)
   * the queue becomes that context, so next/previous/shuffle follow it. The
   * context is windowed around the track to keep the native queue bounded.
   */
  async playTrack(trackId: string, contextTrackIds?: readonly string[]): Promise<void> {
    if (!contextTrackIds || contextTrackIds.length <= 1) {
      await this.command({ type: 'play', trackId });
      return;
    }
    const at = Math.max(0, contextTrackIds.indexOf(trackId));
    const windowed = contextTrackIds.slice(Math.max(0, at - 50), at + 250);
    await this.command({ type: 'play', trackId, contextTrackIds: [...windowed] });
  }

  async playEntry(entryId: string): Promise<void> {
    await this.command({ type: 'playEntry', entryId });
  }

  setSleepTimer(mode: SleepMode | null): void {
    if (mode === null) this.sleep.cancel();
    else this.sleep.start(mode, this.snapshot().currentEntryId);
  }

  async toggle(): Promise<void> {
    const snapshot = this.snapshot();
    if (
      snapshot.state === 'playing' ||
      snapshot.state === 'buffering' ||
      snapshot.state === 'waiting-network'
    ) {
      await this.command({ type: 'pause' });
      return;
    }
    if (snapshot.state === 'ended' && snapshot.currentEntryId) {
      await this.command({ type: 'seek', positionMs: 0 });
    }
    // Resume in place: `play` without a track continues the current entry from its
    // position, whereas `playEntry` re-selects it and starts from the beginning.
    await this.command({ type: 'play' });
  }

  async seek(positionMs: number): Promise<void> {
    await this.command({ type: 'seek', positionMs });
  }

  async seekBy(deltaMs: number): Promise<void> {
    const positionMs = this.positionMs();
    const durationMs = this.durationMs();
    const target = Math.min(Math.max(0, positionMs + deltaMs), durationMs || Number.MAX_SAFE_INTEGER);
    await this.seek(target);
  }

  async next(): Promise<void> {
    await this.command({ type: 'skipNext' });
  }

  async previous(): Promise<void> {
    await this.command({ type: 'skipPrevious' });
  }

  async setVolume(volume: number): Promise<void> {
    await this.command({ type: 'setVolume', volume: Math.min(1, Math.max(0, volume)) });
  }

  async toggleMute(): Promise<void> {
    await this.command({ type: 'setMuted', muted: !this.snapshot().muted });
  }

  async setRate(rate: number): Promise<void> {
    const clamped = Math.min(3, Math.max(0.5, rate));
    if (Math.abs(this.snapshot().rate - clamped) < 0.001) return;
    await this.command({ type: 'setRate', rate: clamped });
  }

  async toggleShuffle(): Promise<void> {
    await this.command({ type: 'setShuffle', enabled: !this.snapshot().shuffle });
  }

  async cycleRepeat(): Promise<void> {
    const current = this.snapshot().repeat;
    const next: RepeatMode = current === 'off' ? 'all' : current === 'all' ? 'one' : 'off';
    await this.command({ type: 'setRepeat', mode: next });
  }

  async enqueue(trackIds: string[], position: 'end' | 'next' = 'end'): Promise<void> {
    if (trackIds.length === 0) return;
    const result = await this.command({ type: 'enqueue', trackIds, position });
    if (result.ok) {
      this.toasts.success(
        position === 'next' ? 'Queued to play next' : 'Added to queue',
        `${trackIds.length} track${trackIds.length === 1 ? '' : 's'}`,
      );
    }
  }

  async playNext(trackId: string): Promise<void> {
    const result = await this.command({ type: 'playNext', trackId });
    if (result.ok) this.toasts.success('Playing next', this.trackTitle(trackId));
  }

  async removeEntry(entryId: string): Promise<void> {
    await this.command({ type: 'remove', entryId });
  }

  async moveEntry(entryId: string, toIndex: number): Promise<void> {
    await this.command({ type: 'reorder', entryId, toIndex });
  }

  async clearQueue(): Promise<void> {
    await this.command({ type: 'clear' });
  }

  private trackTitle(trackId: string): string {
    return this.queue().entries.find((entry) => entry.trackId === trackId)?.track.title ?? 'Track';
  }

  private handleEvent(event: PlaybackEvent): void {
    switch (event.type) {
      case 'stateChanged':
        if (event.snapshot.context !== 'music') break;
        this.stateRevision += 1;
        this.snapshot.set(event.snapshot);
        this.positionMs.set(event.snapshot.positionMs);
        this.durationMs.set(event.snapshot.durationMs);
        break;
      case 'positionChanged':
        // High-frequency path: do not replace the snapshot signal. Only the
        // components bound to the seek position need to re-render.
        if (!this.snapshot().active) break;
        this.positionRevision += 1;
        this.positionMs.set(event.positionMs);
        this.durationMs.update((current) => event.durationMs || current);
        this.sleep.onPosition(event.positionMs, this.durationMs());
        break;
      case 'queueChanged':
        if (event.queue.context !== 'music') break;
        this.queueRevision += 1;
        this.queue.set(event.queue);
        break;
      case 'trackChanged':
        this.lastTrackChange.set(event.entry);
        this.sleep.onTrackChanged(event.entry.entryId);
        break;
      case 'error':
        this.lastError.set(describeError(event.error.code, event.error.message));
        this.toasts.failure(event.error);
        break;
    }
  }
}
