import type { TrackDeepLink } from './deep-link';
import type { AuthBridge, AuthCallbackLink, RelayOtPairResult } from './auth';
import type {
  CommandError,
  MediaForm,
  PlaybackCommand,
  PlaybackContext,
  PlaybackEvent,
  PlaybackSnapshot,
  QueueSnapshot,
  Result,
  Track,
} from './playback';
import type { PodcastBridge } from './podcast';

export const BRIDGE_VERSION = 1 as const;

export type ThemePreference = 'system' | 'dark' | 'light';
export type DensityPreference = 'comfortable' | 'compact';
export type QualityPreference = 'lossless' | 'auto';
/** Quality of the offline copy. Original is the untouched file; Balanced/Saver are transcodes. */
export type DownloadProfile = 'original' | 'balanced' | 'saver';

/** Podcast download output. `original` keeps the publisher enclosure. */
export type PodcastDownloadVariant = 'original' | 'audio-only' | 'video-480p' | 'video-720p';

export interface Settings {
  theme: ThemePreference;
  density: DensityPreference;
  volume: number;
  muted: boolean;
  /** Rolling-cache budget in bytes (evictable; never touches protected downloads). */
  cacheBudgetBytes: number;
  /** Lossless prefers direct-play; auto allows policy-driven transcoding. */
  quality: QualityPreference;
  /**
   * Local-only listening history (play counts, last-played). Off by default so
   * derived listening data is opt-in (ADR-015). Never sent off the device.
   */
  listeningHistory: boolean;
  /** Only transfer pinned downloads on an unmetered (Wi-Fi/Ethernet) connection. */
  downloadWifiOnly: boolean;
  /** Cap for pinned downloads in bytes; 0 = automatic (10 GB capped by a quarter of free space). */
  downloadQuotaBytes: number;
  /** Default quality for new pins. */
  downloadQuality: DownloadProfile;
  /** Allow RFC1918/ULA/loopback podcast feeds (self-hosted LAN). */
  podcastAllowLocalNetwork: boolean;
  /** Refresh due podcast feeds after the app becomes interactive. */
  podcastRefreshOnLaunch: boolean;
  /** Native haptic feedback on play/pause, favorites and the sleep timer. Default on; mobile only. */
  hapticFeedback: boolean;
  /** Video presentation preference; absent on older hosts means auto. */
  videoPreference?: 'auto' | 'audio-only' | 'ask';
}

export interface AppInfo {
  carSetup?: boolean;
  name: string;
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  dataPath: string;
  databasePath: string;
  logPath: string;
  packaged: boolean;
}

export interface ImportRejection {
  path: string;
  code: string;
  message: string;
}

export interface ImportSummary {
  sourceId: string | null;
  sourceLabel: string | null;
  imported: number;
  duplicates: number;
  missing: number;
  rejected: ImportRejection[];
  tracks: Track[];
  cancelled: boolean;
}

export interface LibraryStats {
  tracks: number;
  albums: number;
  artists: number;
  durationMs: number;
  missing: number;
}

export interface DiagnosticsInfo {
  databasePath: string;
  logPath: string;
  databaseBytes: number;
  cacheBytes: number;
  schemaVersion: number;
  integrity: 'ok' | 'failed' | 'unknown';
  queueEntries: number;
  trackCount: number;
}

export type HealthStatus = 'ok' | 'warn' | 'fail';

export interface HealthCheck {
  id: string;
  label: string;
  status: HealthStatus;
  /** Short human-readable result, safe to include in an exported bundle. */
  detail: string;
}

export interface SupportBundleResult {
  /** Absolute path written, or null when the user cancelled the dialog. */
  path: string | null;
  bytes: number;
}

export interface EngineLoadRequest {
  token: number;
  entryId: string;
  trackId: string;
  url: string;
  autoplay: boolean;
  startPositionMs: number;
  durationMs: number;
  volume: number;
  muted: boolean;
  playbackRate: number;
  /** Primary presentation; absent on older hosts means audio. */
  mediaForm?: MediaForm;
  /** Cached poster for the video surface, when the episode has one. */
  posterUrl?: string | null;
}

export type EngineState = 'playing' | 'paused' | 'buffering';

export type EngineCommand =
  | { token: number; action: 'play' }
  | { token: number; action: 'pause' }
  | { token: number; action: 'seek'; positionMs: number }
  | { token: number; action: 'volume'; volume: number; muted: boolean }
  | { token: number; action: 'rate'; rate: number };

export type EngineEvent =
  | { type: 'ready'; token: number; durationMs: number }
  | { type: 'state'; token: number; state: EngineState }
  | { type: 'time'; token: number; positionMs: number; durationMs: number }
  | { type: 'health'; token: number; bufferSeconds: number }
  | { type: 'ended'; token: number }
  | { type: 'error'; token: number; code: string; message: string };

export interface ImportProgress {
  phase: 'scanning' | 'importing';
  /** Files inspected for metadata so far (scanning phase only). */
  scanned: number;
  /** Total audio files discovered, or null until the directory walk completes. */
  total: number | null;
  /** Tracks written to the catalog so far (importing phase only). */
  imported: number;
  /** Path being processed right now, or null. */
  currentPath: string | null;
}

/** One synced lyric line; `timeMs` is when it starts. */
export interface LyricLine {
  timeMs: number;
  text: string;
}

/** Lyrics resolved on demand for a library track. Absent lyrics are `null`, not an error. */
export type TrackLyrics =
  | { kind: 'synced'; lines: LyricLine[]; source: 'embedded' | 'sidecar' }
  | { kind: 'plain'; text: string; source: 'embedded' | 'sidecar' };

export interface LibraryBridge {
  pickFiles(): Promise<ImportSummary>;
  pickFolder(): Promise<ImportSummary>;
  importPaths(paths: string[]): Promise<ImportSummary>;
  importDemoLibrary(): Promise<ImportSummary>;
  listTracks(): Promise<Track[]>;
  /** Clears cached cover/artist images and bumps the URL generation so the UI reloads them. */
  reanalyzeArtwork(): Promise<{ cleared: number; generation: number }>;
  stats(): Promise<LibraryStats>;
  removeTrack(trackId: string): Promise<Result<{ removed: boolean }>>;
  /** Embedded or sidecar `.lrc` lyrics for a local track; `null` when none (always `null` on mobile). */
  getLyrics(trackId: string): Promise<Result<TrackLyrics | null>>;
  onImportProgress(listener: (progress: ImportProgress) => void): () => void;
  cancelImport(): Promise<void>;
}

export interface PlaybackBridge {
  getSnapshot(context?: PlaybackContext): Promise<PlaybackSnapshot>;
  getQueue(context?: PlaybackContext): Promise<QueueSnapshot>;
  command(
    command: PlaybackCommand,
    context?: PlaybackContext,
  ): Promise<Result<PlaybackSnapshot>>;
  onEvent(listener: (event: PlaybackEvent) => void): () => void;
}

export interface EngineBridge {
  onLoad(listener: (request: EngineLoadRequest) => void): () => void;
  onCommand(listener: (command: EngineCommand) => void): () => void;
  report(event: EngineEvent): void;
}

export interface SettingsBridge {
  get(): Promise<Settings>;
  update(patch: Partial<Settings>): Promise<Settings>;
}

export interface AppBridge {
  info(): Promise<AppInfo>;
  diagnostics(): Promise<DiagnosticsInfo>;
  health(): Promise<HealthCheck[]>;
  /** Writes a redacted diagnostics bundle through a native save dialog. */
  exportSupportBundle(): Promise<Result<SupportBundleResult>>;
  openDataFolder(): Promise<void>;
  /** Open an allow-listed HTTP(S) link in the user's external browser. */
  openExternal(url: string): Promise<Result<{ opened: boolean }>>;
  quit(): void;
  /** Validated `statocyst://` links opened while the app runs (desktop shell). Mobile delivers them through Capacitor `appUrlOpen`. */
  onDeepLink?(listener: (link: TrackDeepLink | AuthCallbackLink) => void): () => void;
}

export interface DownloadView {
  trackId: string;
  localPath: string;
  sizeBytes: number;
  sha256: string;
  container: string | null;
  verified: boolean;
  createdAt: string;
  /** Quality profile used for this copy; missing on records written before profiles existed. */
  profile?: DownloadProfile;
  codec?: string | null;
  bitRate?: number | null;
  /** Original file size in bytes, for the space saved by a transcode. */
  sourceBytes?: number;
  /** Form of the stored copy; absent on older records means audio. */
  mediaForm?: MediaForm;
  /** Chosen podcast download variant; absent on older records means original. */
  variant?: PodcastDownloadVariant;
  /** Output height for a compressed video copy, when known. */
  height?: number | null;
}

export interface DownloadProgress {
  trackId: string;
  receivedBytes: number;
  totalBytes: number | null;
  done: boolean;
  error: string | null;
}

export interface DownloadSummary {
  trackId: string;
  sizeBytes: number;
  sha256: string;
  verified: boolean;
}

export interface DownloadStats {
  count: number;
  totalBytes: number;
}

export type DownloadQueueState = 'queued' | 'active' | 'retrying' | 'waiting' | 'failed' | 'done';

export interface DownloadQueueEntry {
  trackId: string;
  state: DownloadQueueState;
  receivedBytes: number;
  totalBytes: number | null;
  /** Retry attempt in progress (0 when none). */
  attempt: number;
  /** Last error: the failure reason, or the transient problem being retried. */
  error: string | null;
  /** Why a waiting entry is paused, e.g. "Waiting for Wi-Fi". */
  waitingReason?: string | null;
}

/** The whole native download queue: per-track state plus aggregate progress. */
export interface DownloadQueueSnapshot {
  total: number;
  done: number;
  failed: number;
  pending: number;
  /** Nothing left to do (every track is done or failed). */
  finished: boolean;
  receivedBytes: number;
  /** Sum of known sizes, or null before any size is known. */
  totalBytes: number | null;
  /** True once every unfinished track has reported its size, so byte progress is trustworthy. */
  sizesKnown: boolean;
  entries: DownloadQueueEntry[];
}

export interface DownloadsBridge {
  /**
   * Native background queue (Android): downloads keep running with the screen off,
   * retry and resume after network drops. Absent where downloads run one by one.
   */
  enqueue?(trackIds: string[], profile?: DownloadProfile, variant?: PodcastDownloadVariant): Promise<DownloadQueueSnapshot>;
  cancelDownload?(trackId: string): Promise<void>;
  cancelQueue?(): Promise<DownloadQueueSnapshot>;
  retryFailed?(): Promise<DownloadQueueSnapshot>;
  dismissQueue?(): Promise<DownloadQueueSnapshot>;
  queue?(): Promise<DownloadQueueSnapshot>;
  onQueue?(listener: (snapshot: DownloadQueueSnapshot) => void): () => void;
  /**
   * False when this runtime cannot store protected downloads (the Android
   * build today). Omitted means supported, so existing bridges need no change.
   */
  readonly supported?: boolean;
  /** Downloads a track to the protected (non-evictable) store and verifies it. */
  download(
    trackId: string,
    profile?: DownloadProfile,
    variant?: PodcastDownloadVariant,
  ): Promise<Result<DownloadSummary>>;
  remove(trackId: string): Promise<Result<{ removed: boolean }>>;
  list(): Promise<DownloadView[]>;
  stats(): Promise<DownloadStats>;
  onProgress(listener: (progress: DownloadProgress) => void): () => void;
}

export interface CacheStats {
  /** Bytes currently held by the evictable rolling cache. */
  bytes: number;
  /** Effective budget in bytes (may be reduced under storage pressure). */
  budgetBytes: number;
  entries: number;
  /** Sent when the storage-pressure handler reduces the budget. */
  pressure: boolean;
}

export interface CacheBridge {
  stats(): Promise<CacheStats>;
  clear(): Promise<Result<{ removed: number }>>;
  reconcile(): Promise<Result<{ removedEntries: number; removedOrphans: number }>>;
}

export type JellyfinErrorCode =
  | 'INVALID_URL'
  | 'NOT_HTTPS'
  | 'UNREACHABLE'
  | 'NOT_JELLYFIN'
  | 'AUTH_FAILED'
  | 'UNAUTHORIZED'
  | 'IDENTITY_MISMATCH'
  | 'CREDENTIAL_STORAGE_UNAVAILABLE'
  | 'NOT_FOUND'
  | 'INTERNAL_ERROR'
  | 'NOT_IMPLEMENTED';

export interface JellyfinError {
  code: JellyfinErrorCode;
  message: string;
}

export type JellyfinResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: JellyfinError };

export interface JellyfinServerView {
  id: string;
  url: string;
  name: string;
  jellyfinId: string;
  version: string | null;
  connected: boolean;
  userName: string | null;
}

export interface JellyfinSyncSummary {
  serverId: string;
  total: number;
  imported: number;
  updated: number;
}

export interface JellyfinQuickConnectInit {
  secret: string;
  code: string;
}

export interface JellyfinBridge {
  instantMix?(serverId: string, itemId: string): Promise<string[]>;
  listServers(): Promise<JellyfinServerView[]>;
  addServer(url: string): Promise<JellyfinResult<JellyfinServerView>>;
  login(url: string, username: string, password: string): Promise<JellyfinResult<JellyfinServerView>>;
  logout(serverId: string): Promise<JellyfinResult<{ removed: boolean }>>;
  removeServer(serverId: string): Promise<JellyfinResult<{ removed: boolean }>>;
  sync(serverId: string): Promise<JellyfinResult<JellyfinSyncSummary>>;
  initiateQuickConnect(url: string): Promise<JellyfinResult<JellyfinQuickConnectInit>>;
  pollQuickConnect(url: string, secret: string): Promise<JellyfinResult<{ authenticated: boolean }>>;
  loginWithQuickConnect(url: string, secret: string): Promise<JellyfinResult<JellyfinServerView>>;
  encryptionAvailable(): Promise<boolean>;
  /**
   * Reads one server's stored session so the account sync can seal it into the token vault. The token is returned to the
   * renderer only for that purpose and is never logged or persisted there. `NOT_FOUND` when signed out.
   */
  exportSession(serverId: string): Promise<JellyfinResult<JellyfinSessionExport>>;
  /** Stores a session obtained by the account sync (vault token, Quick Connect or the Statocyst plugin) for a known server. */
  importSession(serverId: string, session: JellyfinSessionImport): Promise<JellyfinResult<JellyfinServerView>>;
}

export interface JellyfinSessionExport {
  url: string;
  userId: string;
  token: string;
}

export interface JellyfinSessionImport {
  userId: string;
  token: string;
  userName?: string | null;
}

/** Why a relay pairing or status call failed. Mirrors PROTOCOL.md plus transport failures. */
export type RelayErrorCode =
  | 'invalid_input'
  | 'wrong_code'
  | 'code_refused'
  | 'pin_mismatch'
  | 'bad_request'
  | 'csr_invalid'
  | 'csr_key_unsupported'
  | 'csr_key_mismatch'
  | 'tls_failed'
  | 'unreachable'
  | 'timeout'
  | 'protocol_error'
  | 'storage_unavailable'
  | 'internal_error'
  // Song sharing (sender API).
  | 'not_paired'
  | 'not_relay_server'
  | 'missing_token'
  | 'forbidden'
  | 'sharing_disabled'
  | 'rate_limited'
  | 'jellyfin_unavailable'
  | 'not_found'
  // Direct sharing (Jellyfin's own public address, no relay).
  | 'no_public_url'
  | 'plugin_missing'
  // OT sign-in pairing (statocyst-pair/1 OT mode).
  | 'ot_grant_failed'
  | 'ot_rejected'
  | 'ot_unavailable';

export interface RelayError {
  code: RelayErrorCode;
  message: string;
}

export type RelayResult<T> = { ok: true; value: T } | { ok: false; error: RelayError };

/** One paired relay host. Never includes key material. */
export interface RelayHostStatus {
  /** Lowercased relay host; the key every request path selects the identity by. */
  relayHost: string;
  deviceId: string;
  deviceName: string | null;
  /** Hex SHA-256 of the pinned plugin identity key. */
  pluginSpkiSha256: string | null;
  pairedAt: string | null;
  certNotAfter: string | null;
}

/** What the renderer may know about the paired relays. Never includes key material. */
export interface RelayStatus {
  /** Every paired relay host, most recently paired first. Hosts that predate multi-host support may omit it; use `relayHostsOf`. */
  hosts: RelayHostStatus[];
  /** @deprecated Mirrors `hosts[0]`. Use `hosts`. */
  paired: boolean;
  /** @deprecated Mirrors `hosts[0]`. Use `hosts`. */
  relayHost: string | null;
  /** @deprecated Mirrors `hosts[0]`. Use `hosts`. */
  deviceId: string | null;
  /** @deprecated Mirrors `hosts[0]`. Use `hosts`. */
  deviceName: string | null;
  /** Hex SHA-256 of the pinned plugin identity key. @deprecated Mirrors `hosts[0]`. Use `hosts`. */
  pluginSpkiSha256: string | null;
  /** @deprecated Mirrors `hosts[0]`. Use `hosts`. */
  pairedAt: string | null;
  /** @deprecated Mirrors `hosts[0]`. Use `hosts`. */
  certNotAfter: string | null;
}

/** The paired hosts of a status, deriving them from the top-level fields when a host omits `hosts`. */
export function relayHostsOf(status: Pick<RelayStatus, 'paired' | 'relayHost' | 'deviceId' | 'deviceName' | 'pluginSpkiSha256' | 'pairedAt' | 'certNotAfter'> & { hosts?: RelayHostStatus[] }): RelayHostStatus[] {
  if (status.hosts) return status.hosts;
  if (!status.paired || !status.relayHost) return [];
  return [{ relayHost: status.relayHost.toLowerCase(), deviceId: status.deviceId ?? '', deviceName: status.deviceName, pluginSpkiSha256: status.pluginSpkiSha256, pairedAt: status.pairedAt, certNotAfter: status.certNotAfter }];
}

/** A freshly created share link. The plugin returns `url` only once. */
export interface ShareLink {
  /** Absent means relay. */
  mode?: ShareMode;
  id: string;
  url: string;
  expiresAt: string;
}

/** relay: over the paired relay host. direct: on Jellyfin's own public HTTPS address, no relay. */
export type ShareMode = 'relay' | 'direct';

/** What `GET /StatocystRelay/DirectShares/Info` reports. */
export interface DirectShareInfo {
  enabled: boolean;
  baseUrl: string | null;
  reason: string | null;
}

export type ShareStatus = 'active' | 'played' | 'expired';

export interface ShareSummary {
  /** Absent means relay. */
  mode?: ShareMode;
  id: string;
  itemId: string;
  title: string;
  artist: string;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
  status: ShareStatus;
}

export interface RelayBridge {
  pair(host: string, code: string, deviceName: string): Promise<RelayResult<RelayStatus>>;
  status(): Promise<RelayStatus>;
  /** Removes one host's pairing; with no host, removes every pairing. */
  unpair(host?: string): Promise<RelayStatus>;
  /**
   * Pairs through the signed-in Statocyst account instead of a code (pairing assertion bound to the TLS exporter). `connectorId` is
   * the tunnel id from `/v1/me/connectors`. Absent on hosts that cannot pair this way.
   */
  pairOt?(host: string, connectorId: string, refreshToken: string, deviceName: string): Promise<RelayOtPairResult>;
  /** Single-use song share links over the paired relay. Absent on hosts without share support. */
  createShare?(serverId: string, itemId: string, expiresInHours?: number, mode?: ShareMode): Promise<RelayResult<ShareLink>>;
  listShares?(serverId: string, mode?: ShareMode): Promise<RelayResult<ShareSummary[]>>;
  deleteShare?(serverId: string, id: string, mode?: ShareMode): Promise<RelayResult<null>>;
  /** Probes a server for direct sharing (no relay needed). Absent on hosts without direct support. */
  directShareInfo?(serverId: string): Promise<RelayResult<DirectShareInfo>>;
}

export interface ElectronBridgeError {
  code: string;
  message: string;
}

/**
 * The complete surface exposed by the Electron preload to the Angular renderer.
 * No Node, filesystem or shell primitive is exposed directly.
 */
export interface StatocystBridge {
  bridgeVersion: typeof BRIDGE_VERSION;
  app: AppBridge;
  library: LibraryBridge;
  playback: PlaybackBridge;
  engine: EngineBridge;
  settings: SettingsBridge;
  jellyfin: JellyfinBridge;
  /** Statocyst Relay pairing. Absent on hosts without relay support. */
  relay?: RelayBridge;
  /** Direct Jellyfin sharing without device pairing, when supported by the server. */
  directShares?: Pick<RelayBridge, 'createShare' | 'listShares' | 'deleteShare' | 'directShareInfo'>;
  /** Secure storage for the Statocyst account refresh token. Absent on web, where it stays in sessionStorage. */
  auth?: AuthBridge;
  /** Podcast library and discovery. Absent on hosts without podcast support. */
  podcast?: PodcastBridge;
  downloads: DownloadsBridge;
  cache: CacheBridge;
  /** Song radio (Android): the seed first, then similar songs. Absent on desktop. */
  radio?(request: { trackId: string; limit?: number }): Promise<{ trackIds: string[]; source: string }>;
  /** Android Auto browse access: controllers the user allowed and ones that were denied. Absent on desktop. */
  getBrowseAccess?(): Promise<BrowseAccess>;
  setBrowseAllowed?(request: { packageName: string; allowed: boolean }): Promise<BrowseAccess>;
  /** Opt-in MusicBrainz / Cover Art Archive artwork for tracks without art (Android). Absent on desktop. */
  getExternalArtwork?(): Promise<{ enabled: boolean }>;
  setExternalArtwork?(request: { enabled: boolean }): Promise<{ enabled: boolean }>;
}

export interface BrowseAccess {
  allowed: string[];
  denied: string[];
}

export function toBridgeError(error: unknown): ElectronBridgeError {
  if (error && typeof error === 'object' && 'message' in error) {
    const typed = error as CommandError;
    return {
      code: typeof typed.code === 'string' ? typed.code : 'INTERNAL_ERROR',
      message: typeof typed.message === 'string' ? typed.message : String(error),
    };
  }
  return { code: 'INTERNAL_ERROR', message: String(error) };
}
