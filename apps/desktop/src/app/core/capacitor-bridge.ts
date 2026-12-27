import { Injectable } from '@angular/core';
import type {
  AppInfo,
  CacheStats,
  DiagnosticsInfo,
  DownloadProgress,
  DownloadQueueSnapshot,
  DownloadStats,
  DownloadSummary,
  DownloadView,
  DownloadProfile,
  EngineCommand,
  EngineEvent,
  EngineLoadRequest,
  HealthCheck,
  ImportProgress,
  ImportSummary,
  JellyfinResult,
  JellyfinServerView,
  JellyfinSyncSummary,
  LibraryStats,
  PlaybackCommand,
  PlaybackContext,
  PlaybackEvent,
  PlaybackSnapshot,
  QueueEntryView,
  AuthBridge,
  RelayBridge,
  RelayOtPairResult,
  RelayResult,
  RelayStatus,
  ShareLink,
  ShareSummary,
  DirectShareInfo,
  QueueSnapshot,
  Result,
  Settings,
  StatocystBridge,
  ThemePreference,
  DensityPreference,
  Track,
} from '@statocyst/contracts';
import { relayHostsOf } from '@statocyst/contracts';
import {
  applyQueueCommand,
  advanceAfterEnd,
  createQueue,
  currentEntry,
  type QueueContext,
  type QueueEntryModel,
  type QueueModel,
} from '@statocyst/playback-core';
import { createCapacitorPodcastBridge } from './podcast-bridge';

/** Fills `hosts` from the top-level fields for a native build (iOS, older Android) that reports a single identity. */
function normalizeRelayStatus(raw: unknown): RelayStatus {
  const status = raw as RelayStatus;
  return { ...status, hosts: relayHostsOf(status) };
}

function normalizeRelayResult<T extends { ok: boolean; value?: RelayStatus }>(result: T): T {
  return result.ok && result.value ? { ...result, value: normalizeRelayStatus(result.value) } : result;
}

const QUEUE_ONLY_COMMANDS: ReadonlySet<PlaybackCommand['type']> = new Set([
  'enqueue',
  'playNext',
  'remove',
  'reorder',
  'setShuffle',
  'setRepeat',
  'clear',
]);

/**
 * Android reports a failed DNS lookup as a raw UnknownHostException message.
 * Translate it so a mistyped server address reads as a user error, not a crash.
 */
function jellyfinNetworkMessage(error: unknown): string | null {
  const message = String(error);
  return /Unable to resolve host|No address associated with hostname/i.test(message)
    ? "Can't find that server. Check the address for typos and your connection."
    : null;
}

/**
 * Renderer-side bridge used when Statocyst runs as a Capacitor Android app.
 * There is no Electron main process, so the authoritative queue/playback state
 * lives in the renderer. Playback uses the WebView's <audio> element (the same
 * AudioEngineService as on desktop).
 */
interface NativePlayerState {
  state: PlaybackSnapshot['state'];
  rate?: number;
  entryId: string | null;
  trackId: string | null;
  positionMs: number;
  durationMs: number;
  shuffle: boolean;
  repeat: PlaybackSnapshot['repeat'];
  mediaForm?: 'audio' | 'video';
  presentation?: 'audio-only' | 'video';
  videoAvailable?: boolean;
  upcoming?: string[] | null;
}

interface NativeSessionInfo {
  serverId: string;
  url: string;
  userId: string;
  hasToken: boolean;
}

interface NativePlayerQueue {
  entries: Array<{ entryId: string; trackId: string }>;
  currentEntryId: string | null;
  /** Entry ids after the current one in shuffled play order; null when not shuffling. */
  upcoming?: string[] | null;
}

@Injectable({ providedIn: 'root' })
export class CapacitorBridge {

  constructor() {
    this.queueReady = this.restoreQueue();
    this.migrationReady = this.migrateLegacySessions();
    void this.initNativePlayback();
  }

  private contexts: Record<PlaybackContext, QueueModel> = {
    music: createQueue(),
    podcast: createQueue(),
  };
  private activeContext: PlaybackContext = 'music';
  private contextSwitching = 0;
  /** Track the player was on when a switch left its context; native may keep reporting it briefly. */
  private staleTrackId: string | null = null;
  private contextPositions: Record<PlaybackContext, { positionMs: number; durationMs: number }> = {
    music: { positionMs: 0, durationMs: 0 },
    podcast: { positionMs: 0, durationMs: 0 },
  };

  private get queue(): QueueModel {
    return this.contexts[this.activeContext];
  }

  private set queue(value: QueueModel) {
    this.contexts[this.activeContext] = value;
  }
  private settingsCache: Settings | null = null;
  private snapshot: PlaybackSnapshot = {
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
  private tracks = new Map<string, Track>();
  private token = 0;
  private loadedEntryId: string | null = null;
  private onLoadCb: ((request: EngineLoadRequest) => void) | null = null;
  private onCommandCb: ((command: EngineCommand) => void) | null = null;
  private eventListeners = new Set<(event: PlaybackEvent) => void>();
  private downloadListeners = new Set<(progress: DownloadProgress) => void>();
  private queueListeners = new Set<(snapshot: DownloadQueueSnapshot) => void>();
  private importListeners = new Set<(progress: ImportProgress) => void>();
  private cacheListeners = new Set<() => void>();
  private nativeListenersAttached = false;
  private lastImport: ImportSummary | null = null;

  /** The native Statocyst plugin (Capacitor Android), or undefined elsewhere. */
  private plugin(): any {
    return (window as any).Capacitor?.Plugins?.['Statocyst'];
  }

  private attachNativeListeners(): void {
    if (this.nativeListenersAttached) return;
    const plugin = this.plugin();
    if (!plugin?.addListener) return;
    this.nativeListenersAttached = true;
    void plugin.addListener('downloadProgress', (raw: Record<string, unknown>) => {
      const progress: DownloadProgress = {
        trackId: String(raw['trackId'] ?? ''),
        receivedBytes: Number(raw['receivedBytes'] ?? 0),
        totalBytes: raw['totalBytes'] == null ? null : Number(raw['totalBytes']),
        done: Boolean(raw['done']),
        error: raw['error'] == null ? null : String(raw['error']),
      };
      for (const listener of this.downloadListeners) listener(progress);
    });
    void plugin.addListener('downloadQueue', (raw: Record<string, unknown>) => {
      const snapshot = this.toQueueSnapshot(raw);
      for (const listener of this.queueListeners) listener(snapshot);
    });
    void plugin.addListener('importProgress', (raw: Record<string, unknown>) => {
      const progress: ImportProgress = {
        phase: raw['phase'] === 'scanning' ? 'scanning' : 'importing',
        scanned: Number(raw['scanned'] ?? 0),
        total: raw['total'] == null ? null : Number(raw['total']),
        imported: Number(raw['imported'] ?? 0),
        currentPath: raw['currentPath'] == null ? null : String(raw['currentPath']),
      };
      for (const listener of this.importListeners) listener(progress);
    });
    void plugin.addListener('libraryChanged', () => {
      window.dispatchEvent(new CustomEvent('statocyst:library-changed'));
    });
    void plugin.addListener('cacheChanged', () => {
      for (const listener of this.cacheListeners) listener();
    });
  }

  /** The id native storage knows a server by: its Jellyfin id, or the entry id when discovery failed. */
  private nativeServerId(server: JellyfinServerView): string {
    return server.jellyfinId || server.id;
  }

  /**
   * Jellyfin tokens live only in native secure storage (Android EncryptedSharedPreferences,
   * iOS Keychain); the WebView never persists them. This is the one in-memory copy,
   * filled at login for the current run and used only by the no-plugin fallback.
   */
  private migrationReady: Promise<void> = Promise.resolve();
  private readonly sessionTokens = new Map<string, string>();

  /** Stored native sessions keyed by native server id. Tokens are never returned. */
  private async nativeSessions(): Promise<Map<string, NativeSessionInfo>> {
    const result = new Map<string, NativeSessionInfo>();
    try {
      const listed = await this.plugin()?.listSessions?.();
      for (const session of listed?.sessions ?? []) {
        if (session?.serverId) result.set(session.serverId, session);
      }
    } catch {
      // Native storage unreadable: behave as signed out.
    }
    return result;
  }

  /** Forgets one server's native session (and any in-memory token). */
  private async removeNativeSession(server: JellyfinServerView): Promise<void> {
    const nativeId = this.nativeServerId(server);
    this.sessionTokens.delete(nativeId);
    try {
      await this.plugin()?.removeSession?.({ serverId: nativeId });
    } catch {
      /* nothing else to do */
    }
  }

  /**
   * One-time migration of sessions an older build kept in WebView localStorage
   * (`statocyst.jellyfin.token.*` / `userId.*`). Each is pushed to native secure
   * storage unless native already holds that server's session (native wins), then
   * the plaintext keys are removed. A failed native save keeps the legacy keys so
   * the next launch retries rather than signing the user out. A native session is
   * never dropped just because localStorage has no token.
   */
  private async migrateLegacySessions(): Promise<void> {
    const prefix = 'statocyst.jellyfin.token.';
    let ids: string[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(prefix)) ids.push(key.slice(prefix.length));
      }
    } catch {
      return;
    }
    if (ids.length === 0) return;
    const plugin = this.plugin();
    if (!plugin?.saveSession) return;
    const servers = this.loadServers();
    const native = await this.nativeSessions();
    for (const id of ids) {
      const token = localStorage.getItem(`${prefix}${id}`);
      const userId = localStorage.getItem(`statocyst.jellyfin.userId.${id}`);
      const server = servers.find((s) => s.id === id);
      const nativeId = server ? this.nativeServerId(server) : id;
      const url = server?.url ?? localStorage.getItem(`statocyst.jellyfin.serverUrl.${id}`);
      try {
        if (!native.has(nativeId) && token && userId && url) {
          await plugin.saveSession({ url, userId, token, serverId: nativeId });
        }
        // Legacy data without a userId or url cannot form a session; it is dropped.
      } catch {
        continue;
      }
      localStorage.removeItem(`${prefix}${id}`);
      localStorage.removeItem(`statocyst.jellyfin.userId.${id}`);
    }
  }

  // ------------------------------------------------------------------
  // Native playback (Android). The ExoPlayer in PlaybackService owns audio,
  // the queue order, shuffle and repeat, so the notification, lock screen and
  // Android Auto all control the same player. Here the queue model only
  // computes edits; transport and modes are delegated and state is mirrored.
  // ------------------------------------------------------------------

  private nativePlayback = false;

  private async initNativePlayback(): Promise<void> {
    const plugin = this.plugin();
    if (!plugin?.setQueue || !plugin?.getPlaybackState || !plugin?.addListener) return;
    this.nativePlayback = true;
    void plugin.addListener('playerState', (raw: NativePlayerState) => this.adoptNativeState(raw));
    void plugin.addListener('playerQueue', (raw: NativePlayerQueue) => this.adoptNativeQueue(raw));
    void plugin.addListener('playerPosition', (raw: { positionMs: number; durationMs: number }) =>
      this.adoptNativePosition(raw),
    );
    try {
      const initial = await plugin.getPlaybackState();
      this.adoptNativeQueue(initial.queue);
      this.adoptNativeState(initial.state);
    } catch {
      // The listeners above still deliver the first state change.
    }
  }

  /**
   * The native ticker only runs while the player is really playing, so a
   * position tick proves playback. If a state event was missed or reordered the
   * UI would otherwise sit on "Buffering" forever while the position advances.
   */
  private adoptNativePosition(raw: { positionMs: number; durationMs: number }): void {
    const recovered = this.snapshot.state === 'buffering';
    this.snapshot = {
      ...this.snapshot,
      state: recovered ? 'playing' : this.snapshot.state,
      positionMs: raw.positionMs,
      durationMs: raw.durationMs || this.snapshot.durationMs,
    };
    if (recovered) this.emitState();
    this.emitPosition();
  }

  /**
   * The native player is shared by both contexts. When a restart or an
   * external controller started a podcast while the renderer still believed
   * music was active, state events carried the wrong context and the podcast
   * store dropped them. The playing track decides the context.
   *
   * Returns false when the event is stale and must be ignored: while a proper
   * context switch is in flight, and shortly after it, native still reports
   * the outgoing track. Those events carry an entry of the outgoing queue, so
   * they are told apart from a genuine external start by the entry id.
   */
  private alignContextWithTrack(
    trackId: string | null | undefined,
    entryId?: string | null,
  ): boolean {
    if (!trackId) return true;
    const known = this.tracks.get(trackId);
    if (!known) return true;
    const isPodcast = this.isPodcastTrack(known);
    if (isPodcast === (this.activeContext === 'podcast')) return true;
    if (this.contextSwitching > 0) return false;
    // A genuine external start plays an entry of the queue native last
    // reported; a late event from before an explicit switch does not.
    const inQueue = !entryId || this.queue.entries.some((entry) => entry.entryId === entryId);
    if (!inQueue || (trackId === this.staleTrackId && !entryId)) return false;
    this.staleTrackId = null;
    // Native already plays the track, so unlike switchContext nothing is pushed
    // back to it. The queue native reported moves to the incoming context, the
    // outgoing one keeps only its own kind, and its store learns it is inactive.
    const outgoing = this.activeContext;
    const target: PlaybackContext = isPodcast ? 'podcast' : 'music';
    const nativeQueue = this.queue;
    this.contextPositions[outgoing] = {
      positionMs: this.snapshot.positionMs,
      durationMs: this.snapshot.durationMs,
    };
    this.activeContext = target;
    if (entryId && !this.queue.entries.some((entry) => entry.entryId === entryId)) {
      this.contexts[target] = { ...nativeQueue, entries: [...nativeQueue.entries] };
    }
    this.contexts[outgoing] = this.withoutForeignEntries(this.contexts[outgoing], outgoing);
    this.emitEvent({ type: 'stateChanged', snapshot: this.snapshotOf(outgoing) });
    this.emitQueue(outgoing);
    this.emitQueue(target);
    void this.persistQueue();
    return true;
  }

  private isPodcastTrack(track: { mediaKind?: string; sourceKind?: string }): boolean {
    return track.mediaKind === 'podcast' || track.sourceKind === 'podcast';
  }

  /** Drops entries whose known track belongs to the other context. */
  private withoutForeignEntries(queue: QueueModel, context: PlaybackContext): QueueModel {
    const entries = queue.entries.filter((entry) => {
      const track = this.tracks.get(entry.trackId);
      return !track || this.isPodcastTrack(track) === (context === 'podcast');
    });
    const keepsCurrent = entries.some((entry) => entry.entryId === queue.currentEntryId);
    return {
      ...queue,
      entries,
      currentEntryId: keepsCurrent ? queue.currentEntryId : null,
      shuffleRemaining: (queue.shuffleRemaining ?? []).filter((id) =>
        entries.some((entry) => entry.entryId === id),
      ),
    };
  }

  private adoptNativeQueue(raw: NativePlayerQueue): void {
    this.queue = {
      ...this.queue,
      entries: (raw.entries ?? []).map((entry) => ({ entryId: entry.entryId, trackId: entry.trackId })),
      currentEntryId: raw.currentEntryId ?? null,
      shuffleRemaining: raw.upcoming ?? [],
    };
    this.emitQueue();
  }

  private adoptNativeState(raw: NativePlayerState): void {
    if (!this.alignContextWithTrack(raw.trackId, raw.entryId)) return;
    const track = raw.trackId ? (this.tracks.get(raw.trackId) ?? null) : null;
    const previousEntryId = this.snapshot.currentEntryId;
    const entryId = raw.entryId ?? null;
    this.queue = {
      ...this.queue,
      shuffle: !!raw.shuffle,
      repeat: raw.repeat ?? 'off',
      currentEntryId: entryId,
    };
    this.snapshot = {
      ...this.snapshot,
      state: raw.state,
      context: this.activeContext,
      active: true,
      currentEntryId: entryId,
      positionMs: raw.positionMs,
      durationMs: raw.durationMs || track?.durationMs || 0,
      shuffle: !!raw.shuffle,
      repeat: raw.repeat ?? 'off',
      rate: typeof raw.rate === 'number' ? raw.rate : this.snapshot.rate,
      mediaForm: raw.mediaForm === 'video' ? 'video' : 'audio',
      presentation: raw.presentation === 'video' ? 'video' : 'audio-only',
      videoAvailable: raw.videoAvailable === true || raw.mediaForm === 'video',
      track,
    };
    this.emitState();
    if (raw.upcoming !== undefined) {
      const upcoming = raw.upcoming ?? [];
      const previous = this.queue.shuffleRemaining;
      if (upcoming.length !== previous.length || upcoming.some((id, i) => id !== previous[i])) {
        this.queue = { ...this.queue, shuffleRemaining: upcoming };
        this.emitQueue();
      }
    }
    // Native hosts do not send a separate trackChanged event. Surface a real
    // playing/buffering transition so listening history and Now Playing can
    // react before the library is reloaded.
    if (
      entryId &&
      entryId !== previousEntryId &&
      track &&
      (raw.state === 'playing' || raw.state === 'buffering')
    ) {
      const entry: QueueEntryView = { entryId, trackId: track.id, track };
      this.emitEvent({ type: 'trackChanged', entry });
    }
  }

  /** Pushes the JS-computed queue (after an edit) down to the native player. */
  private async pushQueueToNative(opts: {
    play: boolean;
    keepCurrent: boolean;
    startPositionMs?: number;
  }): Promise<void> {
    const settings = await this.getSettings().catch(() => null);
    await this.plugin().setQueue({
      entries: this.queue.entries.map((e) => ({ entryId: e.entryId, trackId: e.trackId })),
      currentEntryId: this.queue.currentEntryId,
      startPositionMs: opts.startPositionMs ?? 0,
      play: opts.play,
      keepCurrent: opts.keepCurrent,
      cacheBudgetBytes: settings?.cacheBudgetBytes,
      quality: settings?.quality,
    });
  }

  /**
   * Video episodes are the default presentation now. Starting an episode asks
   * the native player for video (and the in-page stage attaches the surface);
   * audio-only episodes explicitly detach any previous surface.
   */
  private async applyDefaultPresentation(): Promise<void> {
    const entryId = this.queue.currentEntryId;
    const entry = entryId ? this.queue.entries.find((candidate) => candidate.entryId === entryId) : null;
    const track = entry ? this.tracks.get(entry.trackId) : null;
    if (!track) return;
    if (track.mediaKind !== 'podcast' && track.sourceKind !== 'podcast') return;
    const hasVideo = track.videoAvailable === true || track.mediaForm === 'video';
    const mode = hasVideo ? 'video' : 'audio-only';
    try {
      await this.plugin().setPresentation?.({
        mode,
        posterUrl: track.artworkUrl ?? null,
      });
    } catch {
      return;
    }
    this.snapshot = {
      ...this.snapshot,
      presentation: mode,
      mediaForm: hasVideo ? 'video' : 'audio',
      videoAvailable: hasVideo,
    };
    this.emitState();
  }

  private async applyNativeCommand(command: PlaybackCommand): Promise<Result<PlaybackSnapshot>> {
    const plugin = this.plugin();
    const fail = (code: string, message: string): Result<PlaybackSnapshot> =>
      ({ ok: false, error: { code: code as never, message } });
    try {
      switch (command.type) {
        case 'play': {
          if (!command.trackId) {
            await plugin.play();
            break;
          }
          const outcome = applyQueueCommand(this.queue, command, this.context());
          if (outcome.error) return fail(outcome.error.code, outcome.error.message);
          this.queue = outcome.queue;
          if (outcome.queueChanged) {
            await this.pushQueueToNative({ play: true, keepCurrent: false });
          } else if (outcome.selection?.entryId) {
            await plugin.playEntry({ entryId: outcome.selection.entryId });
          }
          await this.applyDefaultPresentation();
          break;
        }
        case 'playEntry':
          await plugin.playEntry({ entryId: command.entryId });
          await this.applyDefaultPresentation();
          break;
        case 'pause':
          await plugin.pause();
          break;
        case 'seek':
          if (!Number.isFinite(command.positionMs) || command.positionMs < 0) {
            return fail('INVALID_ARGUMENT', 'Seek position must be a non-negative number');
          }
          await plugin.seekTo({ positionMs: command.positionMs });
          this.snapshot = { ...this.snapshot, positionMs: command.positionMs };
          this.emitPosition();
          break;
        case 'skipNext':
          if (this.queue.entries.length === 0) return fail('NO_CURRENT_TRACK', 'The queue is empty');
          await plugin.skipNext();
          break;
        case 'skipPrevious':
          if (this.queue.entries.length === 0) return fail('NO_CURRENT_TRACK', 'The queue is empty');
          await plugin.skipPrevious();
          break;
        case 'setShuffle':
          await plugin.setShuffle({ enabled: command.enabled });
          this.queue = { ...this.queue, shuffle: command.enabled };
          this.snapshot = { ...this.snapshot, shuffle: command.enabled };
          this.emitState();
          break;
        case 'setRepeat':
          await plugin.setRepeat({ mode: command.mode });
          this.queue = { ...this.queue, repeat: command.mode };
          this.snapshot = { ...this.snapshot, repeat: command.mode };
          this.emitState();
          break;
        case 'setVolume':
          this.snapshot = { ...this.snapshot, volume: command.volume };
          await plugin.setVolume({ volume: command.volume, muted: this.snapshot.muted });
          break;
        case 'setMuted':
          this.snapshot = { ...this.snapshot, muted: command.muted };
          await plugin.setVolume({ volume: this.snapshot.volume, muted: command.muted });
          break;
        case 'setRate':
          await plugin.setRate?.({ rate: command.rate });
          this.snapshot = { ...this.snapshot, rate: command.rate };
          break;
        case 'setPresentation':
          await plugin.setPresentation?.({ mode: command.mode });
          this.snapshot = {
            ...this.snapshot,
            presentation: command.mode,
            videoAvailable: command.mode === 'video' || this.snapshot.videoAvailable,
          };
          this.emitState();
          break;
        default: {
          // enqueue / playNext / remove / reorder / clear: compute the edit,
          // then push the new order down while the current item keeps playing.
          const wasPlaying =
            this.snapshot.state === 'playing' ||
            this.snapshot.state === 'buffering' ||
            this.snapshot.state === 'waiting-network';
          const outcome = applyQueueCommand(this.queue, command, this.context());
          if (outcome.error) return fail(outcome.error.code, outcome.error.message);
          this.queue = outcome.queue;
          if (outcome.queueChanged) {
            await this.pushQueueToNative({ play: wasPlaying, keepCurrent: true });
          }
        }
      }
    } catch (error) {
      return fail('INTERNAL_ERROR', String(error));
    }
    this.emitQueue();
    return { ok: true, value: this.snapshotOf() };
  }

  private context(): QueueContext {
    return {
      isKnownTrack: (trackId) => this.tracks.has(trackId),
      createEntryId: (trackId) => `q_${crypto.randomUUID()}`,
      random: Math.random,
    };
  }

  private emitEvent(event: PlaybackEvent): void {
    for (const listener of this.eventListeners) listener(event);
  }

  private emitState(): void {
    this.emitEvent({ type: 'stateChanged', snapshot: { ...this.snapshot } });
  }

  private emitPosition(): void {
    this.emitEvent({ type: 'positionChanged', positionMs: this.snapshot.positionMs, durationMs: this.snapshot.durationMs });
  }

  private emitQueue(context: PlaybackContext = this.activeContext): void {
    this.emitEvent({ type: 'queueChanged', queue: this.queueOf(context) });
  }

  private lastSaved = 0;
  private bufferSeconds = 10;
  private saveEpisodePosition(completed = false) {
    const current = this.snapshot.track;
    if (current?.mediaKind !== 'podcast' || this.nativePlayback) return;
    this.lastSaved = Date.now();
    void this.plugin()?.podcastProgress?.(current.id, this.snapshot.positionMs, completed)?.catch(() => undefined);
  }

  private async loadEntry(entryId: string, autoplay: boolean, startPositionMs = 0, form?: 'audio' | 'video'): Promise<void> {
    const entry = this.queue.entries.find((e) => e.entryId === entryId);
    if (!entry) return;
    const track = this.tracks.get(entry.trackId);
    if (!track) return;
    this.queue.currentEntryId = entryId;
    this.token += 1;
    this.loadedEntryId = entryId;
    // Ask the native plugin what to load: a pinned download, the rolling cache,
    // an imported library file served over the local media server, or the
    // authenticated Jellyfin stream. Native resolution keeps offline playback
    // and range/seek behaviour identical to a remote stream.
    let mediaUrl: string | null = null;
    let localMedia = false;
    const plugin = this.plugin();
    if (plugin?.playbackUrl) {
      try {
        const settings = await this.getSettings();
        const resolved = await plugin.playbackUrl({
          trackId: track.id,
          form,
          bufferSeconds: this.bufferSeconds,
          quality: settings.quality,
          budgetBytes: settings.cacheBudgetBytes,
        });
        localMedia = resolved?.local === true;
        mediaUrl = typeof resolved?.url === 'string' ? resolved.url : null;
        if (resolved?.mediaForm === 'audio' || resolved?.mediaForm === 'video') form = resolved.mediaForm;
      } catch {
        mediaUrl = null;
      }
    } else if (track.sourceId === 'jellyfin' || track.sourceLabel === 'Jellyfin') {
      // Fallback for a renderer without the native plugin (e.g. a browser smoke
      // test): build the stream URL from the stored session.
      const servers = this.loadServers();
      const ordered = [
        ...servers.filter((server) => server.connected),
        ...servers.filter((server) => !server.connected),
      ];
      const resolved = ordered
        .map((server) => ({
          url: server.url,
          token: this.sessionTokens.get(this.nativeServerId(server)) ?? '',
        }))
        .find((candidate) => candidate.url && candidate.token);
      if (resolved) {
        const itemId = track.id.replace(/^jf-/, '');
        mediaUrl = `${resolved.url}/Audio/${itemId}/stream?static=true&api_key=${encodeURIComponent(resolved.token)}`;
      }
    }

    if (!mediaUrl) {
      // Never hand the player a scheme that cannot resolve; surface the failure.
      this.snapshot = {
        ...this.snapshot,
        currentEntryId: entryId,
        durationMs: track.durationMs,
        positionMs: startPositionMs,
        state: 'error',
        localMedia: false,
        mediaForm: track.mediaForm ?? 'audio',
        presentation: track.mediaForm === 'video' ? 'video' : 'audio-only',
        videoAvailable: track.mediaForm === 'video',
        track,
      };
      this.emitState();
      this.emitPosition();
      return;
    }

    this.snapshot = {
      ...this.snapshot,
      currentEntryId: entryId,
      durationMs: track.durationMs,
      positionMs: startPositionMs,
      state: autoplay ? 'buffering' : 'paused',
      localMedia,
      mediaForm: form ?? track.mediaForm ?? 'audio',
      presentation: (form ?? track.mediaForm) === 'video' ? 'video' : 'audio-only',
      videoAvailable: track.videoAvailable || track.mediaForm === 'video',
      track,
    };
    const request: EngineLoadRequest = {
      token: this.token,
      entryId,
      trackId: track.id,
      url: mediaUrl,
      autoplay,
      startPositionMs,
      durationMs: track.durationMs,
      volume: this.snapshot.volume,
      muted: this.snapshot.muted,
      playbackRate: this.snapshot.rate,
      mediaForm: form ?? track.mediaForm ?? 'audio',
      posterUrl: track.artworkUrl ?? null,
    };
    this.onLoadCb?.(request);
  }

  /** The native state can arrive before the library loads; fill the track in late. */
  private refreshCurrentTrack(): void {
    if (!this.nativePlayback || this.snapshot.track) return;
    const entry = this.queue.entries.find((e) => e.entryId === this.snapshot.currentEntryId);
    const track = entry ? this.tracks.get(entry.trackId) : undefined;
    if (!track) return;
    this.snapshot = {
      ...this.snapshot,
      track,
      durationMs: this.snapshot.durationMs || track.durationMs,
      mediaForm: track.mediaForm ?? this.snapshot.mediaForm,
      videoAvailable: track.videoAvailable === true || track.mediaForm === 'video',
    };
    this.emitState();
    this.emitQueue();
  }

  private snapshotOf(context: PlaybackContext = this.activeContext): PlaybackSnapshot {
    if (context === this.activeContext) {
      return { ...this.snapshot, context, active: true };
    }
    const queue = this.contexts[context];
    const entry = queue.currentEntryId
      ? queue.entries.find((candidate) => candidate.entryId === queue.currentEntryId)
      : null;
    const position = this.contextPositions[context];
    return {
      ...this.snapshot,
      state: queue.currentEntryId ? 'paused' : 'idle',
      localMedia: false,
      currentEntryId: queue.currentEntryId,
      positionMs: position.positionMs,
      durationMs: position.durationMs,
      shuffle: queue.shuffle,
      repeat: queue.repeat,
      rate: context === 'podcast' ? this.snapshot.rate : 1,
      context,
      active: false,
      track: entry ? this.trackView(entry.trackId) : null,
    };
  }

  private queueOf(context: PlaybackContext = this.activeContext): QueueSnapshot {
    const queue = this.contexts[context];
    return {
      entries: queue.entries.map((e) => ({
        entryId: e.entryId,
        trackId: e.trackId,
        track: this.trackView(e.trackId),
      })),
      currentEntryId: queue.currentEntryId,
      shuffle: queue.shuffle,
      repeat: queue.repeat,
      context,
      active: context === this.activeContext,
      ...(queue.shuffle ? { upcomingEntryIds: [...queue.shuffleRemaining] } : {}),
    };
  }

  /**
   * A restored queue can outlive the library that filled it (a sync or a track
   * removal). Returning a placeholder keeps the queue renderable instead of
   * handing the view an undefined track, and the real metadata replaces it as
   * soon as the library loads.
   */
  private trackView(trackId: string): Track {
    const known = this.tracks.get(trackId);
    if (known) return known;
    return {
      id: trackId,
      title: 'Unavailable track',
      artist: 'Unknown artist',
      album: 'Unknown album',
      durationMs: 0,
      artworkUrl: null,
      sourceId: 'unknown',
      sourceLabel: 'Unknown',
      missing: true,
    };
  }

  async applyCommand(command: PlaybackCommand): Promise<Result<PlaybackSnapshot>> {
    if (this.nativePlayback) return this.applyNativeCommand(command);
    // Apply queue commands via the shared state machine.
    if (['play', 'playEntry', 'skipNext', 'skipPrevious', 'enqueue', 'playNext', 'remove', 'reorder', 'setShuffle', 'setRepeat', 'clear'].includes(command.type)) {
      const outcome = applyQueueCommand(this.queue, command, this.context());
      if (outcome.error) {
        return { ok: false, error: { code: outcome.error.code as never, message: outcome.error.message } };
      }
      this.queue = outcome.queue;
      if (outcome.queueChanged) this.emitQueue();
      void this.persistQueue();
      if (outcome.shuffleChanged || outcome.repeatChanged) { /* persist later */ }

      if (outcome.selection) {
        const { reason, entryId } = outcome.selection;
        if (reason === 'none' || !entryId) {
          this.snapshot = { ...this.snapshot, state: this.queue.entries.length > 0 ? 'ended' : 'idle', positionMs: 0, durationMs: 0 };
          this.emitState();
          return { ok: true, value: this.snapshotOf() };
        }
        const autoplay = command.type === 'play' || command.type === 'playEntry' || command.type === 'skipNext' || command.type === 'skipPrevious';
        const startPosition = reason === 'restart' ? 0 : entryId === this.loadedEntryId ? this.snapshot.positionMs : 0;
        await this.loadEntry(entryId, autoplay, startPosition);
        return { ok: true, value: this.snapshotOf() };
      } else if (outcome.queueChanged) {
        this.emitState();
      }
      return { ok: true, value: this.snapshotOf() };
    }

    // Non-queue commands.
    switch (command.type) {
      case 'pause':
        this.saveEpisodePosition();
        this.onCommandCb?.({ token: this.token, action: 'pause' });
        this.snapshot = { ...this.snapshot, state: this.queue.currentEntryId ? 'paused' : 'idle' };
        this.emitState();
        break;
      case 'seek':
        this.onCommandCb?.({ token: this.token, action: 'seek', positionMs: command.positionMs });
        this.snapshot = { ...this.snapshot, positionMs: command.positionMs };
        this.emitPosition();
        break;
      case 'setVolume':
        this.onCommandCb?.({ token: this.token, action: 'volume', volume: command.volume, muted: this.snapshot.muted });
        this.snapshot = { ...this.snapshot, volume: command.volume };
        break;
      case 'setMuted':
        this.onCommandCb?.({ token: this.token, action: 'volume', volume: this.snapshot.volume, muted: command.muted });
        this.snapshot = { ...this.snapshot, muted: command.muted };
        break;
      case 'setRate':
        if (this.nativePlayback) {
          await this.plugin().setRate?.({ rate: command.rate });
        } else {
          this.onCommandCb?.({ token: this.token, action: 'rate', rate: command.rate });
        }
        this.snapshot = { ...this.snapshot, rate: command.rate };
        break;
      case 'setPresentation':
        if (this.nativePlayback) {
          await this.plugin().setPresentation?.({ mode: command.mode });
        } else if (this.snapshot.track?.mediaKind === 'podcast' && this.queue.currentEntryId) {
          const form = command.mode === 'video' ? 'video' : 'audio';
          const episode = this.snapshot.track as import('@statocyst/contracts').PodcastEpisode;
          if (form !== this.snapshot.mediaForm && (episode.mediaForm === form || episode.alternates?.some(a => a.form === form))) {
            await this.loadEntry(this.queue.currentEntryId, ['playing', 'buffering'].includes(this.snapshot.state), this.snapshot.positionMs, form);
          }
        }
        this.snapshot = {
          ...this.snapshot,
          presentation: command.mode,
          videoAvailable: command.mode === 'video' || this.snapshot.videoAvailable,
        };
        this.emitState();
        break;
    }
    return { ok: true, value: this.snapshotOf() };
  }

  // Engine bridge implementation
  handleEngineReport(event: EngineEvent): void {
    if (typeof event.token !== 'number' || event.token !== this.token) return;
    switch (event.type) {
      case 'health':
        this.bufferSeconds = event.bufferSeconds;
        break;
      case 'ready':
        if (event.durationMs > 0) this.snapshot = { ...this.snapshot, durationMs: event.durationMs };
        this.emitPosition();
        break;
      case 'state':
        if (event.state === 'playing') this.snapshot = { ...this.snapshot, state: 'playing' };
        else if (event.state === 'paused') this.snapshot = { ...this.snapshot, state: 'paused' };
        else this.snapshot = { ...this.snapshot, state: 'buffering' };
        this.emitState();
        break;
      case 'time':
        this.snapshot = { ...this.snapshot, positionMs: event.positionMs, durationMs: event.durationMs || this.snapshot.durationMs };
        if (Date.now() - this.lastSaved >= 5000) this.saveEpisodePosition();
        this.emitPosition();
        break;
      case 'ended':
        this.saveEpisodePosition(true);
        void this.handleEnded();
        break;
      case 'error':
        this.snapshot = { ...this.snapshot, state: 'error' };
        this.emitState();
        break;
    }
  }

  private async handleEnded(): Promise<void> {
    const outcome = advanceAfterEnd(this.queue, this.context());
    if (outcome.error) {
      this.snapshot = { ...this.snapshot, state: 'ended', positionMs: this.snapshot.durationMs };
      this.emitState();
      return;
    }
    this.queue = outcome.queue;
    void this.persistQueue();
    if (outcome.selection?.entryId && outcome.selection.reason !== 'none') {
      await this.loadEntry(outcome.selection.entryId, true, 0);
    } else {
      this.snapshot = { ...this.snapshot, state: 'ended', positionMs: this.snapshot.durationMs };
      this.emitState();
      this.emitPosition();
    }
  }

  // Public bridge methods
  async getSnapshot(context: PlaybackContext = 'music'): Promise<PlaybackSnapshot> {
    return this.snapshotOf(context);
  }
  async getQueue(context: PlaybackContext = 'music'): Promise<QueueSnapshot> {
    return this.queueOf(context);
  }
  async command(
    command: PlaybackCommand,
    context: PlaybackContext = 'music',
  ): Promise<Result<PlaybackSnapshot>> {
    if (context !== this.activeContext) {
      if (QUEUE_ONLY_COMMANDS.has(command.type)) {
        return this.applyInactiveQueueCommand(context, command);
      }
      if (command.type === 'pause') return { ok: true, value: this.snapshotOf(context) };
      await this.switchContext(context);
    }
    return this.applyCommand(command);
  }

  private async applyInactiveQueueCommand(
    context: PlaybackContext,
    command: PlaybackCommand,
  ): Promise<Result<PlaybackSnapshot>> {
    const outcome = applyQueueCommand(this.contexts[context], command, this.context());
    if (outcome.error) {
      return { ok: false, error: { code: outcome.error.code as never, message: outcome.error.message } };
    }
    this.contexts[context] = outcome.queue;
    void this.persistQueue();
    if (outcome.queueChanged) this.emitQueue(context);
    return { ok: true, value: this.snapshotOf(context) };
  }

  private async switchContext(target: PlaybackContext): Promise<void> {
    if (target === this.activeContext) return;
    this.contextSwitching += 1;
    try {
      await this.performContextSwitch(target);
    } finally {
      this.contextSwitching -= 1;
    }
  }

  private async performContextSwitch(target: PlaybackContext): Promise<void> {
    const outgoing = this.activeContext;
    this.staleTrackId = target === 'music' ? (this.snapshot.track?.id ?? null) : null;
    this.contextPositions[outgoing] = {
      positionMs: this.snapshot.positionMs,
      durationMs: this.snapshot.durationMs,
    };
    this.activeContext = target;
    const queue = this.contexts[target];
    const entry = queue.currentEntryId
      ? queue.entries.find((candidate) => candidate.entryId === queue.currentEntryId)
      : null;
    const position = this.contextPositions[target];
    this.snapshot = {
      ...this.snapshot,
      context: target,
      active: true,
      state: queue.currentEntryId ? 'paused' : 'idle',
      currentEntryId: queue.currentEntryId,
      positionMs: position.positionMs,
      durationMs: position.durationMs,
      shuffle: queue.shuffle,
      repeat: queue.repeat,
      rate: target === 'podcast' ? this.snapshot.rate : 1,
      track: entry ? this.trackView(entry.trackId) : null,
    };
    if (this.nativePlayback) {
      await this.pushQueueToNative({
        play: false,
        keepCurrent: false,
        startPositionMs: position.positionMs,
      });
    }
    void this.persistQueue();
    // The other context's store filters events by context, so it only learns it
    // lost the player from an explicit inactive snapshot.
    this.emitEvent({ type: 'stateChanged', snapshot: this.snapshotOf(outgoing) });
    this.emitState();
    this.emitQueue(target);
  }

  // Engine bridge
  setOnLoad(cb: (request: EngineLoadRequest) => void): void { this.onLoadCb = cb; }
  setOnCommand(cb: (command: EngineCommand) => void): void { this.onCommandCb = cb; }
  reportEngineEvent(event: EngineEvent): void { this.handleEngineReport(event); }

  // Library
  async listTracks(): Promise<Track[]> {
    try {
      const result = await (window as any).Capacitor?.Plugins?.['Statocyst']?.listTracks?.() ?? { tracks: [] };
      const rawTracks = (result.tracks ?? []) as Array<Record<string, unknown>>;

      const tracks: Track[] = rawTracks.map((t) => this.toTrack(t));
      for (const [id, track] of this.tracks) {
        if ((track.mediaKind ?? 'music') === 'music') this.tracks.delete(id);
      }
      for (const t of tracks) this.tracks.set(t.id, t);
      this.refreshCurrentTrack();
      // A queue restored before the library was readable may hold placeholders;
      // republish it now that real track metadata exists.
      if (this.queue.entries.length > 0) this.emitQueue();
      return tracks;
    } catch {
      return [];
    }
  }

  async stats(): Promise<LibraryStats> {
    // Use the native aggregate so a cold start does not unmarshal the complete
    // catalog a second time just to count it.
    try {
      const raw = await this.plugin()?.libraryStats?.();
      if (raw && typeof raw.tracks === 'number') {
        return {
          tracks: Number(raw.tracks ?? 0),
          albums: Number(raw.albums ?? 0),
          artists: Number(raw.artists ?? 0),
          durationMs: Number(raw.durationMs ?? 0),
          missing: Number(raw.missing ?? 0),
        };
      }
    } catch {
      /* fall through to the catalog we already have */
    }
    const tracks = await this.listTracks();
    const albums = new Set(tracks.map((t) => t.album));
    const artists = new Set(tracks.map((t) => t.artist));
    return {
      tracks: tracks.length,
      albums: albums.size,
      artists: artists.size,
      durationMs: tracks.reduce((s, t) => s + t.durationMs, 0),
      missing: 0,
    };
  }

  // Settings — persisted via Capacitor Preferences on Android
  async getSettings(): Promise<Settings> {
    if (this.settingsCache) return this.settingsCache;
    const prefs = (window as any).Capacitor?.Plugins?.Preferences;
    const getPref = async (key: string) => {
      try {
        const res = await prefs?.get?.({ key });
        return res?.value ?? null;
      } catch {
        return null;
      }
    };
    // Preferences round-trips are independent; asking for them together keeps
    // cold start from paying a sequential bridge cost for every setting.
    const [
      themeRaw,
      densityRaw,
      volumeRaw,
      mutedRaw,
      qualityRaw,
      budgetRaw,
      listeningHistoryRaw,
      downloadWifiOnlyRaw,
      quotaRaw,
      downloadQualityRaw,
      podcastAllowLocalNetworkRaw,
      podcastRefreshOnLaunchRaw,
      hapticFeedbackRaw,
    ] = await Promise.all([
      getPref('theme'),
      getPref('density'),
      getPref('volume'),
      getPref('muted'),
      getPref('quality'),
      getPref('cacheBudgetBytes'),
      getPref('listeningHistory'),
      getPref('downloadWifiOnly'),
      getPref('downloadQuotaBytes'),
      getPref('downloadQuality'),
      getPref('podcastAllowLocalNetwork'),
      getPref('podcastRefreshOnLaunch'),
      getPref('hapticFeedback'),
    ]);
    const theme = themeRaw ?? 'system';
    const density = densityRaw ?? 'comfortable';
    const volume = parseFloat(volumeRaw ?? '0.85');
    const muted = mutedRaw === 'true';
    const quality: Settings['quality'] = qualityRaw === 'auto' ? 'auto' : 'lossless';
    const budget = Number(budgetRaw ?? 2 * 1024 * 1024 * 1024);
    const listeningHistory = listeningHistoryRaw === 'true';
    const downloadWifiOnly = downloadWifiOnlyRaw !== 'false';
    const quota = Number(quotaRaw ?? 0);
    const qualityValue = downloadQualityRaw ?? 'original';
    const downloadQuality: Settings['downloadQuality'] =
      qualityValue === 'balanced' || qualityValue === 'saver' ? qualityValue : 'original';
    const settings: Settings = {
      theme: theme as Settings['theme'],
      density: density as Settings['density'],
      volume,
      muted,
      quality,
      cacheBudgetBytes: Number.isFinite(budget) && budget > 0 ? budget : 2 * 1024 * 1024 * 1024,
      listeningHistory,
      downloadWifiOnly,
      downloadQuotaBytes: Number.isFinite(quota) && quota >= 0 ? quota : 0,
      downloadQuality,
      podcastAllowLocalNetwork: podcastAllowLocalNetworkRaw === 'true',
      podcastRefreshOnLaunch: podcastRefreshOnLaunchRaw !== 'false',
      hapticFeedback: hapticFeedbackRaw !== 'false',
    };
    this.settingsCache = settings;
    // The native player keeps its own copy of the streaming quality. Push the stored choice
    // down on load so it cannot drift from what Settings shows (for example after a restore,
    // or a choice made before the native copy existed).
    void Promise.resolve()
      .then(() => (window as any).Capacitor?.Plugins?.['Statocyst']?.setQuality?.({ quality }))
      .catch(() => undefined);
    return settings;
  }
  async setSettings(patch: Partial<Settings>): Promise<Settings> {
    const prefs = (window as any).Capacitor?.Plugins?.Preferences;
    const setPref = async (key: string, value: string) => {
      try {
        await prefs?.set?.({ key, value });
      } catch {
        /* ignore */
      }
    };
    const next = { ...(this.settingsCache ?? (await this.getSettings())), ...patch };
    this.settingsCache = next;
    if (patch.theme !== undefined) await setPref('theme', String(next.theme));
    if (patch.density !== undefined) await setPref('density', String(next.density));
    if (patch.volume !== undefined) await setPref('volume', String(next.volume));
    if (patch.muted !== undefined) await setPref('muted', String(next.muted));
    if (patch.quality !== undefined) {
      await setPref('quality', String(next.quality));
      try {
        await (window as any).Capacitor?.Plugins?.['Statocyst']?.setQuality?.({ quality: next.quality });
      } catch {
        /* applied with the next queue */
      }
    }
    if (patch.cacheBudgetBytes !== undefined)
      await setPref('cacheBudgetBytes', String(next.cacheBudgetBytes));
    if (patch.listeningHistory !== undefined)
      await setPref('listeningHistory', String(next.listeningHistory));
    if (patch.downloadWifiOnly !== undefined)
      await setPref('downloadWifiOnly', String(next.downloadWifiOnly));
    if (patch.downloadQuotaBytes !== undefined)
      await setPref('downloadQuotaBytes', String(next.downloadQuotaBytes));
    if (patch.downloadQuality !== undefined)
      await setPref('downloadQuality', String(next.downloadQuality));
    if (patch.podcastAllowLocalNetwork !== undefined)
      await setPref('podcastAllowLocalNetwork', String(next.podcastAllowLocalNetwork));
    if (patch.podcastRefreshOnLaunch !== undefined)
      await setPref('podcastRefreshOnLaunch', String(next.podcastRefreshOnLaunch));
    if (patch.hapticFeedback !== undefined)
      await setPref('hapticFeedback', String(next.hapticFeedback));
    if (patch.downloadWifiOnly !== undefined || patch.downloadQuotaBytes !== undefined) {
      try {
        await (window as any).Capacitor?.Plugins?.['Statocyst']?.setDownloadPolicy?.({
          wifiOnly: next.downloadWifiOnly,
          quotaBytes: next.downloadQuotaBytes,
        });
      } catch {
        /* applied with the next enqueue */
      }
    }
    try {
      localStorage.setItem('statocyst.settings', JSON.stringify(next));
    } catch {
      /* ignore */
    }
    return next;
  }

  // App info and diagnostics — read from the native plugin, never invented.
  private toTrack(raw: Record<string, unknown>): Track {
    const id = String(raw['id'] ?? '');
    const sourceKind = String(raw['sourceKind'] ?? 'local');
    const sourceLabel = String(raw['sourceLabel'] ?? 'Local');

    // Jellyfin artwork comes from the native loopback route, which adds the session
    // header itself: the token is never put into an image URL. Without the native
    // plugin (browser smoke tests) a Jellyfin track simply has no artwork.
    const nativeArtwork = raw['artworkUrl'];
    const artworkUrl = typeof nativeArtwork === 'string' && nativeArtwork ? nativeArtwork : null;

    const nativeArtist = raw['artistArtworkUrl'];
    const artistArtworkUrl = typeof nativeArtist === 'string' && nativeArtist ? nativeArtist : null;

    return {
      id,
      title: String(raw['title'] ?? 'Untitled'),
      artist: String(raw['artist'] ?? 'Unknown artist'),
      album: String(raw['album'] ?? 'Unknown album'),
      // Android stores the artwork target in albumId, including the track itself
      // when Jellyfin has no matching album. Keep that fallback out of album keys.
      albumId: typeof raw['albumId'] === 'string' && raw['albumId'] !== raw['jellyfinItemId']
        ? raw['albumId'] : null,
      jellyfinItemId: typeof raw['jellyfinItemId'] === 'string' ? raw['jellyfinItemId'] : null,
      jellyfinServerId: typeof raw['jellyfinServerId'] === 'string' ? raw['jellyfinServerId'] : null,
      albumArtist: String(raw['albumArtist'] ?? raw['artist'] ?? 'Unknown artist'),
      durationMs: Number(raw['durationMs'] ?? 0),
      artworkUrl,
      artistArtworkUrl,
      sourceId: String(raw['sourceId'] ?? sourceKind),
      sourceLabel,
      sourceKind,
      mediaKind: raw['mediaKind'] === 'podcast' ? 'podcast' : 'music',
      mediaForm: raw['mediaForm'] === 'video' ? 'video' : 'audio',
      trackNo: (raw['trackNo'] as number | null) ?? null,
      year: (raw['year'] as number | null) ?? null,
      genre: (raw['genre'] as string | null) ?? null,
      format: (raw['format'] as string | null) ?? null,
      sizeBytes: Number(raw['sizeBytes'] ?? 0),
      bitrate: raw['bitrate'] == null ? null : Number(raw['bitrate']),
      missing: Boolean(raw['missing']),
      lastPlayedAt: typeof raw['lastPlayedAt'] === 'string' ? raw['lastPlayedAt'] : null,
      playCount: typeof raw['playCount'] === 'number' ? raw['playCount'] : 0,
      ...(Array.isArray(raw['aliases']) && raw['aliases'].length > 0
        ? { aliases: (raw['aliases'] as unknown[]).map(String) }
        : {}),
    };
  }

  private importSummaryFromNative(raw: any): ImportSummary {
    const summary: ImportSummary = {
      sourceId: raw?.sourceId == null ? null : String(raw.sourceId),
      sourceLabel: raw?.sourceLabel == null ? null : String(raw.sourceLabel),
      imported: Number(raw?.imported ?? 0),
      duplicates: Number(raw?.duplicates ?? 0),
      missing: Number(raw?.missing ?? 0),
      rejected: Array.isArray(raw?.rejected)
        ? raw.rejected.map((entry: any) => ({
            path: String(entry?.path ?? ''),
            code: String(entry?.code ?? 'IMPORT_FAILED'),
            message: String(entry?.message ?? entry?.code ?? 'Import failed'),
          }))
        : [],
      tracks: Array.isArray(raw?.tracks)
        ? (raw.tracks as Array<Record<string, unknown>>).map((t) => this.toTrack(t))
        : [],
      cancelled: Boolean(raw?.cancelled),
    };
    this.lastImport = summary;
    for (const track of summary.tracks) this.tracks.set(track.id, track);
    return summary;
  }

  async getAppInfo(): Promise<AppInfo> {
    const plugin = this.plugin();
    let native: any = null;
    try {
      native = await plugin?.appInfo?.();
    } catch {
      native = null;
    }
    return {
      name: 'Statocyst',
      version: String(native?.version ?? '0.1.0'),
      carSetup: native?.carSetup === true,
      electron: 'n/a (Capacitor)',
      chrome: navigator.userAgent,
      node: 'n/a',
      platform: String(native?.platform ?? (window as any).Capacitor?.getPlatform?.() ?? 'android'),
      dataPath: String(native?.dataPath ?? ''),
      databasePath: '',
      logPath: '',
      packaged: true,
    };
  }

  private currentCacheBudget(): Promise<number> {
    return this.getSettings().then((settings) => settings.cacheBudgetBytes).catch(() => 2 * 1024 * 1024 * 1024);
  }

  async getDiagnostics(): Promise<DiagnosticsInfo> {
    const plugin = this.plugin();
    try {
      const raw = await plugin?.diagnostics?.({ budgetBytes: await this.currentCacheBudget() });
      if (raw) {
        return {
          databasePath: String(raw.databasePath ?? ''),
          logPath: String(raw.logPath ?? ''),
          databaseBytes: Number(raw.databaseBytes ?? 0),
          cacheBytes: Number(raw.cacheBytes ?? 0),
          schemaVersion: Number(raw.schemaVersion ?? 0),
          integrity: raw.integrity === 'ok' || raw.integrity === 'failed' ? raw.integrity : 'unknown',
          queueEntries: this.queue.entries.length,
          trackCount: Number(raw.trackCount ?? this.tracks.size),
        };
      }
    } catch {
      /* fall through to the renderer view */
    }
    return {
      databasePath: '',
      logPath: '',
      databaseBytes: 0,
      cacheBytes: 0,
      schemaVersion: 0,
      integrity: 'unknown',
      queueEntries: this.queue.entries.length,
      trackCount: this.tracks.size,
    };
  }

  // Bridge properties (StatocystBridge interface)
  app = {
    info: async () => this.getAppInfo(),
    diagnostics: async () => this.getDiagnostics(),
    health: async (): Promise<HealthCheck[]> => {
      try {
        const raw = await this.plugin()?.healthChecks?.({ budgetBytes: await this.currentCacheBudget() });
        const checks: HealthCheck[] = Array.isArray(raw?.checks)
          ? raw.checks.map((check: any) => ({
              id: String(check?.id ?? ''),
              label: String(check?.label ?? ''),
              status: check?.status === 'ok' || check?.status === 'fail' ? check.status : 'warn',
              detail: String(check?.detail ?? ''),
            }))
          : [];
        return checks;
      } catch {
        return [];
      }
    },
    exportSupportBundle: async () => {
      try {
        const raw = await this.plugin()?.exportSupportBundle?.({ budgetBytes: await this.currentCacheBudget() });
        return { ok: true as const, value: { path: raw?.path == null ? null : String(raw.path), bytes: Number(raw?.bytes ?? 0) } };
      } catch (error) {
        return {
          ok: false as const,
          error: { code: 'INTERNAL_ERROR' as const, message: String(error) },
        };
      }
    },
    openDataFolder: async () => {},
    openExternal: async (url: string) => {
      try {
        window.open(url, '_blank', 'noopener,noreferrer');
        return { ok: true as const, value: { opened: true } };
      } catch (error) {
        return {
          ok: false as const,
          error: { code: 'INTERNAL_ERROR' as const, message: String(error) },
        };
      }
    },
    quit: () => {},
  };

  library = {
    pickFiles: async () => {
      this.attachNativeListeners();
      try {
        return this.importSummaryFromNative(await this.plugin()?.pickFiles?.());
      } catch (error) {
        return this.failedImport(String(error));
      }
    },
    pickFolder: async () => {
      this.attachNativeListeners();
      try {
        return this.importSummaryFromNative(await this.plugin()?.pickFolder?.());
      } catch (error) {
        return this.failedImport(String(error));
      }
    },
    importPaths: async (paths: string[]) => {
      this.attachNativeListeners();
      try {
        return this.importSummaryFromNative(await this.plugin()?.importPaths?.({ paths }));
      } catch (error) {
        return this.failedImport(String(error));
      }
    },
    // Android has no bundled demo assets; report an honest empty import rather
    // than pretending to add tracks.
    importDemoLibrary: async () => ({
      sourceId: null,
      sourceLabel: null,
      imported: 0,
      duplicates: 0,
      missing: 0,
      rejected: [],
      tracks: [],
      cancelled: true,
    }),
    listTracks: async () => this.listTracks(),
    reanalyzeArtwork: async () => {
      try {
        const raw = await this.plugin()?.reanalyzeArtwork?.();
        return {
          cleared: Number(raw?.cleared ?? 0),
          generation: Number(raw?.generation ?? 0),
        };
      } catch {
        return { cleared: 0, generation: 0 };
      }
    },
    stats: async () => this.stats(),
    removeTrack: async (trackId: string) => {
      try {
        const raw = await this.plugin()?.removeTrack?.({ trackId });
        return { ok: true as const, value: { removed: Boolean(raw?.removed) } };
      } catch (error) {
        return {
          ok: false as const,
          error: { code: 'INTERNAL_ERROR' as const, message: String(error) },
        };
      }
    },
    // Lyrics are desktop-only for now (follow-up: native tag/.lrc reading).
    getLyrics: async () => ({ ok: true as const, value: null }),
    onImportProgress: (listener: (progress: ImportProgress) => void) => {
      this.importListeners.add(listener);
      this.attachNativeListeners();
      return () => this.importListeners.delete(listener);
    },
    cancelImport: async () => {
      try {
        await this.plugin()?.cancelImport?.();
      } catch {
        /* the next progress callback stops the loop */
      }
    },
  };

  private failedImport(message: string): ImportSummary {
    const summary: ImportSummary = {
      sourceId: null,
      sourceLabel: null,
      imported: 0,
      duplicates: 0,
      missing: 0,
      rejected: [{ path: '', code: 'IMPORT_FAILED', message }],
      tracks: [],
      cancelled: false,
    };
    this.lastImport = summary;
    return summary;
  }

  playback = {
    getSnapshot: async (context?: PlaybackContext) => this.snapshotOf(context),
    getQueue: async (context?: PlaybackContext) => {
      await this.queueReady;
      return this.queueOf(context);
    },
    // Both contexts share one native player; the context decides whether the
    // command first swaps the native queue (podcast <-> music).
    command: async (command: PlaybackCommand, context: PlaybackContext = 'music') =>
      this.command(command, context),
    onEvent: (listener: (event: PlaybackEvent) => void) => {
      this.eventListeners.add(listener);
      return () => this.eventListeners.delete(listener);
    },
  };

  settings = {
    get: async () => this.getSettings(),
    update: async (patch: Partial<Settings>) => this.setSettings(patch),
  };

  // Queue persistence helpers
  private queueReady: Promise<void> = Promise.resolve();

  private async restoreQueue(): Promise<void> {
    const prefs = (window as any).Capacitor?.Plugins?.Preferences;
    try {
      const savedContext = await prefs?.get?.({ key: 'playback.context' });
      if (savedContext?.value === 'podcast') this.activeContext = 'podcast';
      for (const context of ['music', 'podcast'] as const) {
        const saved = await prefs?.get?.({ key: `queue:${context}` });
        if (saved?.value) {
          try {
            const queue = JSON.parse(saved.value) as QueueModel;
            this.contexts[context] = queue;
          } catch { /* ignore corrupt data */ }
        }
        const position = await prefs?.get?.({ key: `position:${context}` });
        if (position?.value) {
          try {
            const parsed = JSON.parse(position.value) as { positionMs: number; durationMs: number };
            this.contextPositions[context] = {
              positionMs: Math.max(0, Number(parsed.positionMs) || 0),
              durationMs: Math.max(0, Number(parsed.durationMs) || 0),
            };
          } catch { /* ignore */ }
        }
      }
      // Migrate the pre-context queue into the music context.
      if (this.contexts.music.entries.length === 0) {
        const legacy = await prefs?.get?.({ key: 'queue' });
        if (legacy?.value) {
          try {
            this.contexts.music = JSON.parse(legacy.value) as QueueModel;
          } catch { /* ignore */ }
        }
      }
      this.snapshot = {
        ...this.snapshot,
        context: this.activeContext,
        active: true,
        shuffle: this.queue.shuffle,
        repeat: this.queue.repeat,
        positionMs: this.contextPositions[this.activeContext].positionMs,
        durationMs: this.contextPositions[this.activeContext].durationMs,
      };
      if (this.queue.entries.length > 0) this.emitQueue();
    } catch { /* ignore */ }
  }

  private async persistQueue(): Promise<void> {
    const prefs = (window as any).Capacitor?.Plugins?.Preferences;
    try {
      for (const context of ['music', 'podcast'] as const) {
        await prefs?.set?.({ key: `queue:${context}`, value: JSON.stringify(this.contexts[context]) });
        await prefs?.set?.({
          key: `position:${context}`,
          value: JSON.stringify(this.contextPositions[context]),
        });
      }
      await prefs?.set?.({ key: 'queue', value: JSON.stringify(this.contexts.music) });
      await prefs?.set?.({ key: 'playback.context', value: this.activeContext });
    } catch { /* ignore */ }
  }

  engine = {
    onLoad: (listener: (request: EngineLoadRequest) => void) => {
      this.onLoadCb = listener;
      return () => { this.onLoadCb = null; };
    },
    onCommand: (listener: (command: EngineCommand) => void) => {
      this.onCommandCb = listener;
      return () => { this.onCommandCb = null; };
    },
    report: (event: EngineEvent) => this.handleEngineReport(event),
  };

  /** Song radio from the native plugin (Jellyfin instant mix topped up by the local scorer). */
  private toBrowseAccess(result: any): { allowed: string[]; denied: string[] } {
    return {
      allowed: Array.isArray(result?.allowed) ? result.allowed.map(String) : [],
      denied: Array.isArray(result?.denied) ? result.denied.map(String) : [],
    };
  }

  async getBrowseAccess(): Promise<{ allowed: string[]; denied: string[] }> {
    return this.toBrowseAccess(await this.plugin().getBrowseAccess());
  }

  async setBrowseAllowed(request: {
    packageName: string;
    allowed: boolean;
  }): Promise<{ allowed: string[]; denied: string[] }> {
    return this.toBrowseAccess(await this.plugin().setBrowseAllowed(request));
  }

  async getExternalArtwork(): Promise<{ enabled: boolean }> {
    const result = await this.plugin().getExternalArtwork();
    return { enabled: result?.enabled === true };
  }

  async setExternalArtwork(request: { enabled: boolean }): Promise<{ enabled: boolean }> {
    const result = await this.plugin().setExternalArtwork({ enabled: request.enabled === true });
    return { enabled: result?.enabled === true };
  }

  async radio(request: { trackId: string; limit?: number }): Promise<{ trackIds: string[]; source: string }> {
    const result = await this.plugin().radio({ trackId: request.trackId, limit: request.limit ?? 50 });
    return {
      trackIds: Array.isArray(result?.trackIds) ? result.trackIds.map(String) : [],
      source: String(result?.source ?? 'local'),
    };
  }

  jellyfin = {
    listServers: async () => this.loadServersValidated(),
    addServer: async (url: string) => {
      const normalized = url.trim().replace(/\/+$/, '');
      try {
        const plugin = (window as any).Capacitor?.Plugins?.['Statocyst'];
        let info: { id: string; name: string; version: string; url: string } | null = null;
        try {
          info = await plugin?.discoverServer?.({ url: normalized });
        } catch (error) {
          if ((error as { code?: string })?.code === 'UNREACHABLE') {
            return {
              ok: false,
              error: {
                code: 'UNREACHABLE' as const,
                message:
                  jellyfinNetworkMessage(error) ??
                  'Could not reach that server. Check the address for typos and your connection.',
              },
            };
          }
          // Discovery may fail behind SSO/proxies (e.g. Authentik). Fall back to
          // a URL-only server entry so the user can still attempt sign-in.
        }
        const server: JellyfinServerView = info
          ? {
              id: info.id,
              url: info.url || normalized,
              name: info.name,
              jellyfinId: info.id,
              version: info.version,
              connected: false,
              userName: null,
            }
          : {
              id: `server-${Date.now()}`,
              url: normalized,
              name: new URL(normalized).hostname,
              jellyfinId: '',
              version: '',
              connected: false,
              userName: null,
            };
        const servers = this.loadServers();
        const existing = servers.findIndex((x) => x.url === server.url);
        // Cloned servers (VM copies, the Jellyfin demo instances) report the same
        // id. Sessions, tokens and track ownership are keyed by it, so give the
        // newcomer its own id rather than letting it inherit another server's login.
        if (servers.some((x, index) => index !== existing && x.id === server.id)) {
          let hash = 0;
          for (const ch of server.url) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
          server.id = `${server.id}-${hash.toString(36)}`;
          if (server.jellyfinId) server.jellyfinId = server.id;
        }
        if (existing >= 0) servers[existing] = server;
        else servers.push(server);
        this.saveServers(servers);
        return { ok: true, value: server };
      } catch (error) {
        return { ok: false, error: { code: 'UNREACHABLE' as const, message: String(error) } };
      }
    },
    login: async (url: string, username: string, password: string) => {
      try {
        const plugin = (window as any).Capacitor?.Plugins?.['Statocyst'];
        const auth = await plugin?.login?.({ url, username, password });
        if (!auth) return { ok: false, error: { code: 'AUTH_FAILED' as const, message: 'Login failed' } };
        const servers = this.loadServers();
        const server = servers.find((s) => s.url === url);
        if (!server) return { ok: false, error: { code: 'NOT_FOUND' as const, message: 'Server not found' } };
        // If discovery failed earlier (e.g. behind Authentik), adopt the server id
        // from the auth response so sync and artwork URLs resolve correctly.
        if (!server.jellyfinId && auth.serverId) {
          server.id = auth.serverId;
          server.jellyfinId = auth.serverId;
        }
        server.connected = true;
        server.userName = auth.userName;
        await this.persistLogin(server, auth);
        localStorage.setItem(`statocyst.jellyfin.serverUrl.${server.id}`, server.url);
        this.saveServers(servers);
        return { ok: true, value: server };
      } catch (error) {
        const network = jellyfinNetworkMessage(error);
        return {
          ok: false,
          error: {
            code: network ? ('UNREACHABLE' as const) : ('AUTH_FAILED' as const),
            message: network ?? String(error),
          },
        };
      }
    },
    logout: async (serverId: string) => {
      const servers = this.loadServers();
      const server = servers.find((s) => s.id === serverId);
      if (server) {
        server.connected = false;
        server.userName = null;
        localStorage.removeItem(`statocyst.jellyfin.token.${serverId}`);
        localStorage.removeItem(`statocyst.jellyfin.userId.${serverId}`);
        this.saveServers(servers);
        await this.removeNativeSession(server);
      }
      return { ok: true, value: { removed: true } };
    },
    removeServer: async (serverId: string) => {
      const all = this.loadServers();
      const removed = all.find((s) => s.id === serverId);
      const servers = all.filter((s) => s.id !== serverId);
      this.saveServers(servers);
      localStorage.removeItem(`statocyst.jellyfin.token.${serverId}`);
      localStorage.removeItem(`statocyst.jellyfin.userId.${serverId}`);
      // Drop the server's tracks and downloads along with its session, so the merged
      // library never keeps tracks it can no longer play.
      if (removed) {
        try {
          await this.plugin()?.removeServerData?.({ serverId: this.nativeServerId(removed) });
        } catch {
          // Native cleanup failing must not leave the server half-removed in the UI.
        }
      }
      if (removed) await this.removeNativeSession(removed);
      return { ok: true, value: { removed: true } };
    },
    sync: async (serverId: string) => {
      try {
        const servers = this.loadServers();
        const server = servers.find((s) => s.id === serverId);
        if (!server) return { ok: false, error: { code: 'NOT_FOUND' as const, message: 'Server not found' } };
        const session = (await this.nativeSessions()).get(this.nativeServerId(server));
        if (!session?.hasToken || !session.userId) {
          this.markDisconnected(serverId);
          return { ok: false, error: { code: 'UNAUTHORIZED' as const, message: 'Not signed in' } };
        }
        const plugin = (window as any).Capacitor?.Plugins?.['Statocyst'];
        const result = await plugin?.syncCatalog?.({
          url: server.url,
          userId: session.userId,
          serverId: this.nativeServerId(server),
          serverName: server.name,
        });
        // A successful sync is proof the session works, so heal a stale badge.
        if (!server.connected) {
          server.connected = true;
          this.saveServers(servers);
        }
        return { ok: true, value: { serverId, total: result?.total ?? 0, imported: result?.imported ?? 0, updated: 0 } };
      } catch (error) {
        const message = String(error);
        if (message.includes('401')) {
          this.markDisconnected(serverId);
          return { ok: false, error: { code: 'UNAUTHORIZED' as const, message: 'Session expired — please sign in again' } };
        }
        return { ok: false, error: { code: 'INTERNAL_ERROR' as const, message } };
      }
    },
    initiateQuickConnect: async (url: string) => {
      try {
        const plugin = (window as any).Capacitor?.Plugins?.['Statocyst'];
        const result = await plugin?.initiateQuickConnect?.({ url });
        if (!result) return { ok: false, error: { code: 'UNREACHABLE' as const, message: 'Plugin not available' } };
        return { ok: true, value: { secret: result.secret, code: result.code } };
      } catch (error) {
        const network = jellyfinNetworkMessage(error);
        return {
          ok: false,
          error: {
            code: network ? ('UNREACHABLE' as const) : ('INTERNAL_ERROR' as const),
            message: network ?? String(error),
          },
        };
      }
    },
    pollQuickConnect: async (url: string, secret: string) => {
      try {
        const plugin = (window as any).Capacitor?.Plugins?.['Statocyst'];
        const result = await plugin?.pollQuickConnect?.({ url, secret });
        return { ok: true, value: { authenticated: result?.authenticated ?? false } };
      } catch (error) {
        return { ok: false, error: { code: 'INTERNAL_ERROR' as const, message: String(error) } };
      }
    },
    loginWithQuickConnect: async (url: string, secret: string) => {
      try {
        const plugin = (window as any).Capacitor?.Plugins?.['Statocyst'];
        const auth = await plugin?.loginWithQuickConnect?.({ url, secret });
        if (!auth) return { ok: false, error: { code: 'AUTH_FAILED' as const, message: 'Quick Connect failed' } };
        const servers = this.loadServers();
        const server = servers.find((s) => s.url === url);
        if (!server) return { ok: false, error: { code: 'NOT_FOUND' as const, message: 'Server not found' } };
        if (!server.jellyfinId && auth.serverId) {
          server.id = auth.serverId;
          server.jellyfinId = auth.serverId;
        }
        server.connected = true;
        server.userName = auth.userName;
        await this.persistLogin(server, auth);
        this.saveServers(servers);
        return { ok: true, value: server };
      } catch (error) {
        const network = jellyfinNetworkMessage(error);
        return {
          ok: false,
          error: {
            code: network ? ('UNREACHABLE' as const) : ('AUTH_FAILED' as const),
            message: network ?? String(error),
          },
        };
      }
    },
    encryptionAvailable: async () => true,
    exportSession: async (serverId: string) => {
      const server = this.loadServers().find((x) => x.id === serverId);
      if (!server) return { ok: false, error: { code: 'NOT_FOUND' as const, message: 'Server not found' } };
      try {
        const session = await this.plugin()?.getSession?.({ serverId: this.nativeServerId(server) });
        if (!session?.token) return { ok: false, error: { code: 'NOT_FOUND' as const, message: 'Not signed in' } };
        return { ok: true, value: { url: String(session.url ?? server.url), userId: String(session.userId ?? ''), token: String(session.token) } };
      } catch {
        return { ok: false, error: { code: 'NOT_FOUND' as const, message: 'Not signed in' } };
      }
    },
    importSession: async (serverId: string, session: { userId: string; token: string; userName?: string | null }) => {
      const servers = this.loadServers();
      const server = servers.find((x) => x.id === serverId);
      if (!server) return { ok: false, error: { code: 'NOT_FOUND' as const, message: 'Server not found' } };
      if (!session.token || !session.userId) {
        return { ok: false, error: { code: 'AUTH_FAILED' as const, message: 'The session is incomplete' } };
      }
      try {
        await this.persistLogin(server, { accessToken: session.token, userId: session.userId });
        server.connected = true;
        server.userName = session.userName ?? server.userName;
        this.saveServers(servers);
        return { ok: true, value: server };
      } catch (error) {
        return { ok: false, error: { code: 'INTERNAL_ERROR' as const, message: String(error) } };
      }
    },
  };

  private toQueueSnapshot(raw: any): DownloadQueueSnapshot {
    const entries = Array.isArray(raw?.entries) ? raw.entries : [];
    return {
      total: Number(raw?.total ?? 0),
      done: Number(raw?.done ?? 0),
      failed: Number(raw?.failed ?? 0),
      pending: Number(raw?.pending ?? 0),
      finished: Boolean(raw?.finished),
      receivedBytes: Number(raw?.receivedBytes ?? 0),
      totalBytes: raw?.totalBytes == null ? null : Number(raw.totalBytes),
      sizesKnown: Boolean(raw?.sizesKnown),
      entries: entries.map((e: any) => ({
        trackId: String(e?.trackId ?? ''),
        state: String(e?.state ?? 'queued') as DownloadQueueSnapshot['entries'][number]['state'],
        receivedBytes: Number(e?.receivedBytes ?? 0),
        totalBytes: e?.totalBytes == null ? null : Number(e.totalBytes),
        attempt: Number(e?.attempt ?? 0),
        error: e?.error == null ? null : String(e.error),
        waitingReason: e?.waitingReason == null ? null : String(e.waitingReason),
      })),
    };
  }

  private readonly podcastBridge = createCapacitorPodcastBridge({
    plugin: () => this.plugin(),
    settings: () => this.getSettings(),
    rememberTracks: (episodes) => {
      for (const episode of episodes) {
        this.tracks.set(episode.id, {
          ...episode,
          videoAvailable:
            episode.mediaForm === 'video' ||
            episode.alternates.some((alternate) => alternate.form === 'video'),
        });
      }
      // The player may have restored a podcast episode before its rows were
      // loaded; fill the track in now instead of leaving a nameless stage.
      this.refreshCurrentTrack();
      if (this.queue.entries.length > 0) this.emitQueue();
    },
  });

  /** Podcasts are exposed only when the native host implements the data methods. */
  /** The native StatocystRelay plugin (Capacitor Android), or undefined on web and hosts without relay support. */
  private relayPlugin(): any {
    return (window as any).Capacitor?.Plugins?.['StatocystRelay'];
  }

  private readonly relayBridge: RelayBridge = {
    // Expected failures resolve as { ok: false, error } natively; a rejection means the plugin itself broke.
    pair: async (host, code, deviceName): Promise<RelayResult<RelayStatus>> => {
      try {
        return normalizeRelayResult((await this.relayPlugin().pair({ host, code, deviceName })) as RelayResult<RelayStatus>);
      } catch {
        return { ok: false, error: { code: 'internal_error', message: 'Pairing failed unexpectedly.' } };
      }
    },
    // OT mode resolves { ok, value | error } plus the rotated refresh token (also on a failure after the grant).
    pairOt: async (host, connectorId, refreshToken, deviceName): Promise<RelayOtPairResult> => {
      try {
        return normalizeRelayResult((await this.relayPlugin().pairOt({ host, connectorId, refreshToken, deviceName })) as RelayOtPairResult);
      } catch {
        return { ok: false, error: { code: 'internal_error', message: 'Pairing failed unexpectedly.' } };
      }
    },
    status: async (): Promise<RelayStatus> => normalizeRelayStatus(await this.relayPlugin().status()),
    // A native build without multi-host support ignores `host` and unpairs its single identity, which is the same thing.
    unpair: async (host?: string): Promise<RelayStatus> => normalizeRelayStatus(await this.relayPlugin().unpair(...(host ? [{ host }] : []))),
    // Share calls resolve { ok, value | error } natively; only a plugin that predates them rejects.
    // `mode` is sent only for direct shares so an older native build behaves exactly as before.
    createShare: async (serverId, itemId, expiresInHours, mode): Promise<RelayResult<ShareLink>> =>
      this.relayShareCall(() => this.relayPlugin().createShare({ serverId, itemId, expiresInHours, ...(mode === 'direct' ? { mode } : {}) })),
    listShares: async (serverId, mode): Promise<RelayResult<ShareSummary[]>> =>
      this.relayShareCall(() => this.relayPlugin().listShares({ serverId, ...(mode === 'direct' ? { mode } : {}) })),
    deleteShare: async (serverId, id, mode): Promise<RelayResult<null>> =>
      this.relayShareCall(() => this.relayPlugin().deleteShare({ serverId, id, ...(mode === 'direct' ? { mode } : {}) })),
    directShareInfo: async (serverId): Promise<RelayResult<DirectShareInfo>> =>
      this.relayShareCall(() => this.relayPlugin().directShareInfo({ serverId })),
  };

  private async relayShareCall<T>(call: () => Promise<unknown>): Promise<RelayResult<T>> {
    try {
      return (await call()) as RelayResult<T>;
    } catch {
      return { ok: false, error: { code: 'internal_error', message: 'The share request failed unexpectedly.' } };
    }
  }

  /** Present only when the native relay plugin is registered, so web and browser smoke runs show no relay UI. */
  get relay(): RelayBridge | undefined {
    const plugin = this.relayPlugin();
    if (typeof plugin?.pair !== 'function') return undefined;
    // An older native build lacks account pairing and the share methods; hide them rather than reject.
    const { pairOt, ...withoutOt } = this.relayBridge;
    const bridge: RelayBridge = typeof plugin.pairOt === 'function' ? this.relayBridge : withoutOt;
    if (typeof plugin.createShare === 'function') {
      if (typeof plugin.directShareInfo === 'function') return bridge;
      const { directShareInfo: _i, ...noDirect } = bridge;
      return noDirect;
    }
    const { createShare: _c, listShares: _l, deleteShare: _d, directShareInfo: _i, ...base } = bridge;
    return base;
  }

  /** Secure storage for the Statocyst account refresh token (Android EncryptedSharedPreferences). */
  get auth(): AuthBridge | undefined {
    const plugin = (window as any).Capacitor?.Plugins?.['StatocystAuth'];
    if (typeof plugin?.getRefreshToken !== 'function') return undefined;
    return {
      available: async () => !!(await plugin.available())?.available,
      getRefreshToken: async () => ((await plugin.getRefreshToken())?.token as string | null) ?? null,
      setRefreshToken: async (token) => {
        const r = await plugin.setRefreshToken({ token });
        if (!r?.ok) throw new Error('The account token could not be stored securely.');
      },
    };
  }

  get podcast() {
    return typeof this.plugin()?.listPodcastFeeds === 'function' ? this.podcastBridge : undefined;
  }

  downloads = {
    // Android keeps pinned, verified downloads in app-private storage.
    supported: true as const,
    enqueue: async (trackIds: string[], profile?: DownloadProfile): Promise<DownloadQueueSnapshot> => {
      const settings = await this.getSettings();
      return this.toQueueSnapshot(
        await this.plugin().enqueueDownloads({
          trackIds,
          wifiOnly: settings.downloadWifiOnly,
          quotaBytes: settings.downloadQuotaBytes,
          profile: profile ?? settings.downloadQuality,
        }),
      );
    },
    cancelQueue: async (): Promise<DownloadQueueSnapshot> =>
      this.toQueueSnapshot(await this.plugin().cancelDownloads()),
    retryFailed: async (): Promise<DownloadQueueSnapshot> =>
      this.toQueueSnapshot(await this.plugin().retryFailedDownloads()),
    dismissQueue: async (): Promise<DownloadQueueSnapshot> =>
      this.toQueueSnapshot(await this.plugin().dismissDownloads()),
    queue: async (): Promise<DownloadQueueSnapshot> =>
      this.toQueueSnapshot(await this.plugin().getDownloadQueue()),
    onQueue: (listener: (snapshot: DownloadQueueSnapshot) => void) => {
      this.queueListeners.add(listener);
      this.attachNativeListeners();
      return () => this.queueListeners.delete(listener);
    },
    download: async (
      trackId: string,
      profile?: DownloadProfile,
      variant?: import('@statocyst/contracts').PodcastDownloadVariant,
    ): Promise<Result<DownloadSummary>> => {
      try {
        const settings = await this.getSettings();
        const raw = await this.plugin()?.downloadTrack?.({
          trackId,
          profile: variant ?? profile ?? settings.downloadQuality,
          variant: variant ?? profile,
          quotaBytes: settings.downloadQuotaBytes,
          allowLocalNetwork: settings.podcastAllowLocalNetwork,
        });
        return {
          ok: true as const,
          value: {
            trackId: String(raw?.trackId ?? trackId),
            sizeBytes: Number(raw?.sizeBytes ?? 0),
            sha256: String(raw?.sha256 ?? ''),
            verified: Boolean(raw?.verified),
          },
        };
      } catch (error) {
        return {
          ok: false as const,
          error: { code: 'INTERNAL_ERROR' as const, message: String(error) },
        };
      }
    },
    remove: async (trackId: string) => {
      try {
        const raw = await this.plugin()?.removeDownload?.({ trackId });
        return { ok: true as const, value: { removed: Boolean(raw?.removed) } };
      } catch (error) {
        return {
          ok: false as const,
          error: { code: 'INTERNAL_ERROR' as const, message: String(error) },
        };
      }
    },
    list: async (): Promise<DownloadView[]> => {
      try {
        const raw = await this.plugin()?.listDownloads?.();
        return Array.isArray(raw?.downloads) ? raw.downloads : [];
      } catch {
        return [];
      }
    },
    stats: async (): Promise<DownloadStats> => {
      try {
        const raw = await this.plugin()?.downloadStats?.();
        return { count: Number(raw?.count ?? 0), totalBytes: Number(raw?.totalBytes ?? 0) };
      } catch {
        return { count: 0, totalBytes: 0 };
      }
    },
    onProgress: (listener: (progress: DownloadProgress) => void) => {
      this.downloadListeners.add(listener);
      this.attachNativeListeners();
      return () => this.downloadListeners.delete(listener);
    },
  };

  cache = {
    stats: async (): Promise<CacheStats> => {
      const budgetBytes = await this.currentCacheBudget();
      try {
        const raw = await this.plugin()?.cacheStats?.({ budgetBytes });
        return {
          bytes: Number(raw?.bytes ?? 0),
          budgetBytes: Number(raw?.budgetBytes ?? budgetBytes),
          entries: Number(raw?.entries ?? 0),
          pressure: Boolean(raw?.pressure),
        };
      } catch {
        return { bytes: 0, budgetBytes, entries: 0, pressure: false };
      }
    },
    clear: async () => {
      try {
        const raw = await this.plugin()?.cacheClear?.();
        return { ok: true as const, value: { removed: Number(raw?.removed ?? 0) } };
      } catch (error) {
        return {
          ok: false as const,
          error: { code: 'INTERNAL_ERROR' as const, message: String(error) },
        };
      }
    },
    reconcile: async () => {
      try {
        const raw = await this.plugin()?.cacheReconcile?.();
        return {
          ok: true as const,
          value: {
            removedEntries: Number(raw?.removedEntries ?? 0),
            removedOrphans: Number(raw?.removedOrphans ?? 0),
          },
        };
      } catch (error) {
        return {
          ok: false as const,
          error: { code: 'INTERNAL_ERROR' as const, message: String(error) },
        };
      }
    },
  };

  private loadServers(): JellyfinServerView[] {
    const raw = localStorage.getItem('statocyst.jellyfin.servers');
    if (!raw) return [];
    try { return JSON.parse(raw); } catch { return []; }
  }

  private saveServers(servers: JellyfinServerView[]): void {
    localStorage.setItem('statocyst.jellyfin.servers', JSON.stringify(servers));
  }

  /**
   * Loads servers and reconciles the "Connected" badge with the stored session.
   *
   * The probe checks that the stored token can still stream media, so a working
   * session is promoted to connected even when an older build cleared the badge.
   * Network errors and servers with no library to sample keep the current state.
   */
  private async loadServersValidated(): Promise<JellyfinServerView[]> {
    const servers = this.loadServers();
    const plugin = (window as any).Capacitor?.Plugins?.['Statocyst'];
    let changed = false;
    await this.migrationReady;
    const sessions = await this.nativeSessions();
    for (const server of servers) {
      const session = sessions.get(this.nativeServerId(server));
      if (!session?.hasToken || !session.userId) {
        if (server.connected || server.userName) {
          server.connected = false;
          server.userName = null;
          changed = true;
        }
        continue;
      }
      try {
        // The probe is advisory and must never hold up the UI: while offline a
        // DNS lookup can hang well past any connection timeout.
        const probe = await Promise.race([
          plugin?.validateSession?.({ url: server.url, serverId: this.nativeServerId(server) }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 4_500)),
        ]);
        if (probe?.valid === true && !server.connected) {
          server.connected = true;
          changed = true;
        } else if (probe?.valid === false && server.connected) {
          server.connected = false;
          changed = true;
        }
      } catch {
        // Unreachable right now — keep the stored state.
      }
    }
    if (changed) this.saveServers(servers);
    return servers;
  }

  /** Stores a fresh login in native secure storage; the token stays in memory only. */
  private async persistLogin(
    server: JellyfinServerView,
    auth: { accessToken: string; userId: string },
  ): Promise<void> {
    const plugin = this.plugin();
    if (!plugin?.saveSession) throw new Error('Secure session storage unavailable');
    const nativeId = this.nativeServerId(server);
    await plugin.saveSession({
      url: server.url,
      userId: auth.userId,
      token: auth.accessToken,
      serverId: nativeId,
    });
    this.sessionTokens.set(nativeId, auth.accessToken);
    // Drop any legacy plaintext copy for this server.
    localStorage.removeItem(`statocyst.jellyfin.token.${server.id}`);
    localStorage.removeItem(`statocyst.jellyfin.userId.${server.id}`);
  }

  private markDisconnected(serverId: string): void {
    const servers = this.loadServers();
    const server = servers.find((s) => s.id === serverId);
    if (server) {
      server.connected = false;
      server.userName = null;
      this.saveServers(servers);
    }
    localStorage.removeItem(`statocyst.jellyfin.token.${serverId}`);
    localStorage.removeItem(`statocyst.jellyfin.userId.${serverId}`);
    if (server) void this.removeNativeSession(server);
  }

}
