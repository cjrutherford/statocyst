import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import type {
  PlaybackCommand,
  PlaybackEvent,
  PlaybackSnapshot,
  PodcastEpisode,
  QueueSnapshot,
  Result,
} from '@statocyst/contracts';
import { upNextEntries } from './up-next';
import { bridge, isNativePlatform } from './bridge';
import { SleepTimer, type SleepMode } from './sleep-timer';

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
  context: 'podcast',
  active: false,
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
  context: 'podcast',
  active: false,
};

/**
 * Renderer view of the podcast playback context. The authoritative queue and
 * audio engine still live in the host; this store only mirrors the podcast
 * context and always addresses it explicitly.
 */
@Injectable({ providedIn: 'root' })
export class PodcastPlaybackStore {
  private readonly destroyRef = inject(DestroyRef);
  private initialised = false;
  private stateRevision = 0;
  private positionRevision = 0;
  private queueRevision = 0;

  readonly snapshot = signal<PlaybackSnapshot>({ ...EMPTY_SNAPSHOT });
  readonly queue = signal<QueueSnapshot>({ ...EMPTY_QUEUE });
  /** Session-only podcast sleep timer; fades and pauses, then restores volume. */
  readonly sleep = new SleepTimer({
    volume: () => this.snapshot().volume,
    setVolume: (volume) => void this.command({ type: 'setVolume', volume: Math.min(1, Math.max(0, volume)) }),
    pause: () => void this.command({ type: 'pause' }),
  });
  readonly positionMs = signal(0);
  readonly durationMs = signal(0);
  readonly ready = signal(false);
  readonly lastError = signal<string | null>(null);
  /** The entry the user explicitly switched to audio-only; a new entry clears it. */
  private readonly audioOnlyEntryId = signal<string | null>(null);

  readonly track = computed(() => this.snapshot().track);
  readonly active = computed(() => {
    const snapshot = this.snapshot();
    return snapshot.active && (snapshot.currentEntryId !== null || snapshot.track !== null);
  });
  readonly isPlaying = computed(() => {
    if (!this.snapshot().active) return false;
    const state = this.snapshot().state;
    return state === 'playing' || state === 'buffering' || state === 'waiting-network';
  });
  readonly rate = computed(() => this.snapshot().rate);
  readonly mediaForm = computed(() => this.snapshot().mediaForm);
  /**
   * Native state events can arrive before a form switch and briefly report
   * audio-only. A video-capable episode still presents as video unless the user
   * explicitly chose audio-only for this entry.
   */
  readonly presentation = computed<'audio-only' | 'video'>(() => {
    const snapshot = this.snapshot();
    if (snapshot.presentation === 'video') return 'video';
    if (snapshot.localMedia && snapshot.mediaForm === 'audio') return 'audio-only';
    if (
      snapshot.track?.videoAvailable === true &&
      snapshot.currentEntryId !== this.audioOnlyEntryId()
    ) {
      return 'video';
    }
    return snapshot.presentation;
  });
  readonly hasVideo = computed(
    () =>
      this.snapshot().track?.videoAvailable === true ||
      this.snapshot().videoAvailable === true ||
      this.snapshot().mediaForm === 'video',
  );
  readonly progress = computed(() => {
    const duration = this.durationMs();
    return duration > 0 ? Math.min(1, Math.max(0, this.positionMs() / duration)) : 0;
  });
  readonly currentIndex = computed(() => {
    const { entries, currentEntryId } = this.queue();
    return currentEntryId ? entries.findIndex((entry) => entry.entryId === currentEntryId) : -1;
  });
  readonly upNext = computed(() => upNextEntries(this.queue()));

  async init(): Promise<void> {
    if (this.initialised) return;
    this.initialised = true;
    const api = bridge();
    if (!api.podcast) {
      this.ready.set(true);
      return;
    }
    const unsubscribe = api.playback.onEvent((event) => this.handleEvent(event));
    this.destroyRef.onDestroy(unsubscribe);
    try {
      const stateRevision = this.stateRevision;
      const positionRevision = this.positionRevision;
      const queueRevision = this.queueRevision;
      const [snapshot, queue] = await Promise.all([
        api.playback.getSnapshot('podcast'),
        api.playback.getQueue('podcast'),
      ]);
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
      this.lastError.set(String(error));
    }
  }

  async command(command: PlaybackCommand): Promise<Result<PlaybackSnapshot>> {
    let result: Result<PlaybackSnapshot>;
    const stateRevision = this.stateRevision;
    try {
      result = await bridge().playback.command(command, 'podcast');
    } catch (error) {
      result = { ok: false, error: { code: 'INTERNAL_ERROR', message: String(error) } };
    }
    if (!result.ok) {
      this.lastError.set(result.error.message);
      return result;
    }
    const previousEntryId = this.snapshot().currentEntryId;
    // A state event that landed while the command was in flight is newer than
    // the snapshot the command captured; keeping the old one pinned the mini
    // player on "Buffering" after the engine had already started playing.
    if (this.stateRevision === stateRevision) {
      this.snapshot.set(result.value);
      if (result.value.currentEntryId !== previousEntryId) this.audioOnlyEntryId.set(null);
      this.positionMs.set(result.value.positionMs);
      this.durationMs.set(result.value.durationMs);
    }
    this.lastError.set(null);
    this.queue.set(await bridge().playback.getQueue('podcast').catch(() => this.queue()));
    return result;
  }

  /**
   * Play an episode. `context` is the show/list order the episode was picked
   * from; the host seeds the podcast queue with those media ids.
   */
  async playEpisode(
    episode: PodcastEpisode,
    context: readonly PodcastEpisode[] = [],
  ): Promise<void> {
    // The row supplied by the view can be minutes old: a list loaded before
    // playback started still carries the resume position from that moment.
    // Read the episode back so a stale value can never seek the host (or the
    // native player) away from the progress it just restored.
    const fresh = await this.latestEpisode(episode);
    const ids = context.length > 1 ? context.map((entry) => entry.id) : undefined;
    const result = await this.command({
      type: 'play',
      trackId: fresh.id,
      ...(ids ? { contextTrackIds: ids } : {}),
    });
    // A feed can publish audio first and carry the video as an alternate.
    // The native bridge already defaults to video when the track reports one;
    // the desktop host needs the explicit switch.
    if (
      result.ok &&
      !isNativePlatform() &&
      // Respect a downloaded audio source. The user can still select video manually.
      !result.value.localMedia &&
      fresh.mediaForm !== 'video' &&
      fresh.alternates.some((form) => form.form === 'video')
    ) {
      await this.setPresentation('video');
    }
    if (!result.ok || fresh.completed || fresh.resumePositionMs <= 0) return;
    // The desktop host already resumes in `loadEntry`; the native mobile bridge
    // starts a freshly pushed queue at zero and may still report the previous
    // track's position, so mobile always re-applies the saved position.
    const needsSeek =
      isNativePlatform() || result.value.positionMs < fresh.resumePositionMs - 1_000;
    if (needsSeek) {
      await this.command({ type: 'seek', positionMs: fresh.resumePositionMs });
    }
  }

  private async latestEpisode(episode: PodcastEpisode): Promise<PodcastEpisode> {
    const api = bridge().podcast;
    if (!api) return episode;
    try {
      return (await api.getEpisode(episode.episodeId)) ?? episode;
    } catch {
      return episode;
    }
  }

  setSleepTimer(mode: SleepMode | null): void {
    if (mode === null) this.sleep.cancel();
    else this.sleep.start(mode, this.snapshot().currentEntryId);
  }

  async toggle(): Promise<void> {
    const snapshot = this.snapshot();
    if (!snapshot.active) {
      await this.command({ type: 'play' });
      return;
    }
    if (this.isPlaying()) {
      await this.command({ type: 'pause' });
      return;
    }
    if (snapshot.state === 'ended' && snapshot.currentEntryId) {
      await this.command({ type: 'seek', positionMs: 0 });
    }
    await this.command({ type: 'play' });
  }

  async seek(positionMs: number): Promise<void> {
    await this.command({ type: 'seek', positionMs });
  }

  async seekBy(deltaMs: number): Promise<void> {
    const target = Math.min(
      Math.max(0, this.positionMs() + deltaMs),
      this.durationMs() || Number.MAX_SAFE_INTEGER,
    );
    await this.seek(target);
  }

  async toggleMute(): Promise<void> {
    await this.command({ type: 'setMuted', muted: !this.snapshot().muted });
  }

  async next(): Promise<void> {
    await this.command({ type: 'skipNext' });
  }

  async previous(): Promise<void> {
    await this.command({ type: 'skipPrevious' });
  }

  async setPresentation(mode: 'audio-only' | 'video'): Promise<void> {
    this.audioOnlyEntryId.set(
      mode === 'audio-only' ? this.snapshot().currentEntryId : null,
    );
    await this.command({ type: 'setPresentation', mode });
  }

  async setRate(rate: number): Promise<void> {
    const clamped = Math.min(3, Math.max(0.5, rate));
    if (Math.abs(this.rate() - clamped) < 0.001) return;
    await this.command({ type: 'setRate', rate: clamped });
  }

  async enqueue(episodes: readonly PodcastEpisode[], position: 'end' | 'next' = 'end'): Promise<void> {
    if (episodes.length === 0) return;
    await this.command({ type: 'enqueue', trackIds: episodes.map((episode) => episode.id), position });
  }

  async removeEntry(entryId: string): Promise<void> {
    await this.command({ type: 'remove', entryId });
  }

  async clearQueue(): Promise<void> {
    await this.command({ type: 'clear' });
  }

  private handleEvent(event: PlaybackEvent): void {
    switch (event.type) {
      case 'stateChanged':
        if (event.snapshot.context !== 'podcast') break;
        this.stateRevision += 1;
        if (event.snapshot.currentEntryId !== this.snapshot().currentEntryId) {
          this.audioOnlyEntryId.set(null);
        }
        this.snapshot.set(event.snapshot);
        this.positionMs.set(event.snapshot.positionMs);
        this.durationMs.set(event.snapshot.durationMs);
        break;
      case 'positionChanged':
        if (!this.snapshot().active) break;
        this.positionRevision += 1;
        this.positionMs.set(event.positionMs);
        this.durationMs.update((current) => event.durationMs || current);
        this.sleep.onPosition(event.positionMs, this.durationMs());
        break;
      case 'queueChanged':
        if (event.queue.context !== 'podcast') break;
        this.queueRevision += 1;
        this.queue.set(event.queue);
        break;
      case 'trackChanged':
        this.sleep.onTrackChanged(event.entry.entryId);
        break;
      case 'error':
        this.lastError.set(event.error.message);
        break;
    }
  }
}
