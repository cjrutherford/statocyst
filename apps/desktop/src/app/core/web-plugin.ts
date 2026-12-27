import { rollingCache } from './web-cache';
import { decideQuality } from '@statocyst/playback-core';
import { webMedia } from './web-media';
import type { DownloadProfile, PodcastDownloadVariant } from '@statocyst/contracts';
import { webPodcasts } from './web-podcasts';
import {
  JellyfinError,
  assertSecureBaseUrl,
  authenticate,
  authenticateWithQuickConnect,
  buildAudioStreamUrl,
  discover,
  initiateQuickConnect,
  instantMix,
  listAudioItems,
  normalizeBaseUrl,
  quickConnectStatus,
  whoami,
  type ClientIdentity,
  type FetchLike,
  type JellyfinAudioItem,
} from '@statocyst/jellyfin-client';

/**
 * Browser implementation of the subset of the native `Statocyst` Capacitor plugin that
 * `CapacitorBridge` needs for Jellyfin, podcasts, local imports and offline playback. Method names and
 * result shapes mirror `StatocystPlugin.kt`. Native-player, relay and
 * Android Auto methods are deliberately absent, so the bridge falls back to its `<audio>` path
 * and hides those features.
 *
 * Token storage: the Jellyfin access token is kept in `localStorage` (key
 * `statocyst.web.sessions`). A browser has no secure keystore; anything running on this origin
 * can read it. Tokens are never logged and are sent only to the Jellyfin server that issued
 * them (as an `Authorization` header, and as `api_key` on the audio stream URL because an
 * `<audio>` element cannot set headers).
 */

export const WEB_SESSIONS_KEY = 'statocyst.web.sessions';
export const WEB_DEVICE_KEY = 'statocyst.web.deviceId';

/** Error whose `String()` is just the message, so the bridge shows readable text. */
export class WebPluginError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'WebPluginError';
  }
  override toString(): string {
    return this.message;
  }
}

export interface SyncStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Async key-value store for the track catalog (IndexedDB in browsers, a Map in tests). */
export interface CatalogStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

export interface WebPluginDeps {
  fetch: FetchLike;
  storage: SyncStorage;
  catalog: CatalogStore;
  origin: string;
  version?: string;
}

interface StoredSession {
  serverId: string;
  url: string;
  userId: string;
  token: string;
}

type RawTrack = Record<string, unknown>;

/** Why a server URL cannot be used from the web player, or null when it is fine. */
export function webServerUrlProblem(input: string): string | null {
  const normalized = normalizeBaseUrl(input);
  if (!normalized) return 'Enter the server address, for example https://jellyfin.example.com';
  if (assertSecureBaseUrl(normalized, true)) {
    return 'The web player needs an https:// server address. Browsers block plain http:// servers on an https page.';
  }
  return null;
}

function newDeviceId(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function createWebPlugin(deps: WebPluginDeps) {
  const { storage } = deps;
  const media = webMedia(deps);
  const cache = rollingCache(deps.catalog);
  const podcasts = webPodcasts(deps, media.removeDownload);

  function identity(): ClientIdentity {
    let deviceId = '';
    try {
      deviceId = storage.getItem(WEB_DEVICE_KEY) ?? '';
      if (!deviceId) {
        deviceId = newDeviceId();
        storage.setItem(WEB_DEVICE_KEY, deviceId);
      }
    } catch {
      deviceId = 'web-player';
    }
    return { client: 'Statocyst', device: 'Web Player', deviceId, version: deps.version ?? 'web' };
  }

  function readSessions(): Record<string, StoredSession> {
    try {
      const parsed = JSON.parse(storage.getItem(WEB_SESSIONS_KEY) ?? '{}');
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, StoredSession>) : {};
    } catch {
      return {};
    }
  }

  function writeSessions(sessions: Record<string, StoredSession>): void {
    storage.setItem(WEB_SESSIONS_KEY, JSON.stringify(sessions));
  }

  /** Maps client errors to messages a person can act on. Never includes tokens. */
  function fail(error: unknown): never {
    if (error instanceof JellyfinError) {
      if (error.code === 'NOT_HTTPS') {
        throw new WebPluginError(webServerUrlProblem('http://x.invalid') ?? error.message, error.code);
      }
      if (error.code === 'UNREACHABLE') {
        throw new WebPluginError(
          `Could not reach that server from the browser. Check the address, and that the server allows requests from ${deps.origin} (CORS).`,
          'UNREACHABLE',
        );
      }
      if (error.code === 'UNAUTHORIZED') {
        throw new WebPluginError('Session expired (401)', error.code);
      }
      throw new WebPluginError(error.message, error.code);
    }
    throw error;
  }

  function requireHttps(url: string): string {
    const problem = webServerUrlProblem(url);
    if (problem) throw new WebPluginError(problem, 'NOT_HTTPS');
    return normalizeBaseUrl(url) as string;
  }

  const authJson = (auth: { serverId: string; accessToken: string; user: { id: string; name: string } }) => ({
    serverId: auth.serverId,
    userId: auth.user.id,
    userName: auth.user.name,
    accessToken: auth.accessToken,
  });

  async function guard<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      return fail(error);
    }
  }

  const catalogKey = (serverId: string) => `catalog:${serverId}`;

  function toRaw(
    item: JellyfinAudioItem,
    server: { serverId: string; url: string; name: string },
    id: string,
  ): RawTrack {
    const artistName = item.artists[0] ?? item.albumArtist;
    const artworkUrl = item.imageTag
      ? `${server.url}/Items/${encodeURIComponent(item.id)}/Images/Primary?tag=${encodeURIComponent(item.imageTag)}&maxWidth=600`
      : null;
    return {
      id,
      title: item.name,
      artist: artistName,
      album: item.album,
      albumArtist: item.albumArtist,
      durationMs: Math.floor(item.runTimeTicks / 10_000),
      sourceKind: 'jellyfin',
      sourceLabel: server.name,
      sourceId: 'jellyfin',
      jellyfinServerId: server.serverId,
      jellyfinItemId: item.id,
      trackNo: item.indexNumber,
      discNo: item.parentIndexNumber,
      year: item.productionYear,
      genre: item.genres.length ? item.genres.join(', ') : null,
      format: item.container,
      sizeBytes: item.size ?? 0,
      bitrate: item.bitrate,
      jellyfinImageTag: item.imageTag,
      albumId: item.albumId ?? null,
      mediaKind: 'music',
      mediaForm: 'audio',
      artworkUrl,
      artistArtworkUrl: null,
      missing: false,
      lastPlayedAt: null,
      playCount: 0,
    };
  }

  async function allCatalogs(): Promise<Array<{ serverId: string; tracks: RawTrack[] }>> {
    const keys = (await deps.catalog.keys()).filter((k) => k.startsWith('catalog:'));
    const out: Array<{ serverId: string; tracks: RawTrack[] }> = [];
    for (const key of keys) {
      const tracks = await deps.catalog.get(key);
      out.push({ serverId: key.slice('catalog:'.length), tracks: Array.isArray(tracks) ? (tracks as RawTrack[]) : [] });
    }
    return out;
  }

  return {
    ...podcasts,
    ...media,
    ...cache,
    // ---- discovery and sign-in -------------------------------------------------
    async instantMix(serverId: string, itemId: string) {
      const session = readSessions()[serverId];
      return session ? instantMix(session, itemId, identity(), deps.fetch) : [];
    },
    async discoverServer({ url }: { url: string }) {
      const base = requireHttps(url);
      return guard(async () => {
        const info = await discover(base, identity(), deps.fetch);
        return { id: info.id, name: info.name, version: info.version, url: info.baseUrl };
      });
    },
    async login({ url, username, password }: { url: string; username: string; password: string }) {
      const base = requireHttps(url);
      return guard(async () => authJson(await authenticate(base, username, password, identity(), deps.fetch)));
    },
    async initiateQuickConnect({ url }: { url: string }) {
      const base = requireHttps(url);
      return guard(async () => {
        const init = await initiateQuickConnect(base, identity(), deps.fetch);
        return { secret: init.secret, code: init.code };
      });
    },
    async pollQuickConnect({ url, secret }: { url: string; secret: string }) {
      const base = requireHttps(url);
      return guard(async () => {
        const status = await quickConnectStatus(base, secret, identity(), deps.fetch);
        return { authenticated: status.authenticated };
      });
    },
    async loginWithQuickConnect({ url, secret }: { url: string; secret: string }) {
      const base = requireHttps(url);
      return guard(async () => authJson(await authenticateWithQuickConnect(base, secret, identity(), deps.fetch)));
    },

    // ---- sessions (token stays in this plugin; list never returns it) --------------
    async saveSession(s: { url: string; userId: string; token: string; serverId?: string }) {
      if (!s.url || !s.token) throw new WebPluginError('url and token required');
      const serverId = s.serverId || s.url;
      const sessions = readSessions();
      sessions[serverId] = { serverId, url: s.url, userId: s.userId ?? '', token: s.token };
      writeSessions(sessions);
    },
    async listSessions() {
      return {
        sessions: Object.values(readSessions()).map((s) => ({
          serverId: s.serverId,
          url: s.url,
          userId: s.userId,
          hasToken: !!s.token,
        })),
      };
    },
    async getSession({ serverId }: { serverId: string }) {
      const s = readSessions()[serverId];
      if (!s?.token) throw new WebPluginError('No session');
      return { serverId: s.serverId, url: s.url, userId: s.userId, token: s.token };
    },
    async removeSession({ serverId }: { serverId: string }) {
      const sessions = readSessions();
      delete sessions[serverId];
      writeSessions(sessions);
    },
    async clearSession() {
      storage.removeItem(WEB_SESSIONS_KEY);
    },
    async removeServerData({ serverId }: { serverId: string }) {
      const tracks = await deps.catalog.get(catalogKey(serverId));
      if (Array.isArray(tracks)) {
        const ids = new Set<string>(tracks.map(t => t.id));
        await cache.forgetStreams(ids);
        for (const { trackId } of (await media.listDownloads()).downloads) {
          if (ids.has(trackId)) await media.removeDownload({ trackId });
        }
      }
      await deps.catalog.remove(catalogKey(serverId));
    },
    /** `{valid: true|false|null}`: null when the server cannot be reached (unknown). */
    async validateSession({ url, serverId }: { url?: string; serverId?: string }) {
      const stored = readSessions()[serverId ?? ''];
      const base = normalizeBaseUrl(url || stored?.url || '');
      if (!base || !stored?.token) throw new WebPluginError('url and token required');
      try {
        await whoami(base, stored.token, identity(), deps.fetch);
        return { valid: true as boolean | null };
      } catch (error) {
        if (error instanceof JellyfinError && error.code === 'UNAUTHORIZED') return { valid: false as boolean | null };
        return { valid: null as boolean | null };
      }
    },

    // ---- catalog ----------------------------------------------------------------
    async syncCatalog(args: { url: string; userId?: string; serverId?: string; serverName?: string }) {
      const base = requireHttps(args.url);
      const serverId = args.serverId || base;
      const stored = readSessions()[serverId];
      const userId = args.userId || stored?.userId || '';
      const token = stored?.token ?? '';
      if (!userId || !token) throw new WebPluginError('url, userId, and token required');
      const server = { serverId, url: base, name: args.serverName?.trim() || 'Jellyfin' };

      // Item ids repeat across cloned servers; later servers get a scoped id (as on Android).
      const claimed = new Set<string>();
      for (const other of await allCatalogs()) {
        if (other.serverId !== serverId) for (const t of other.tracks) claimed.add(String(t['id']));
      }
      const previous = await deps.catalog.get(catalogKey(serverId));
      const known = new Map<string, string>(Array.isArray(previous) ? previous.map(t => [t.jellyfinItemId, t.id]) : []);
      const tag = (serverId.split('').reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0)).toString(16);

      return guard(async () => {
        const tracks: RawTrack[] = [];
        let startIndex = 0;
        let total = 0;
        const pageSize = 200;
        do {
          const page = await listAudioItems(base, userId, token, identity(), { startIndex, limit: pageSize }, deps.fetch);
          total = page.totalRecordCount;
          for (const item of page.items) {
            const plain = `jf-${item.id}`;
            tracks.push(toRaw(item, server, known.get(item.id) ?? (claimed.has(plain) ? `jf-${tag}-${item.id}` : plain)));
          }
          startIndex += page.items.length;
          if (page.items.length === 0) break;
        } while (startIndex < total);
        const before = Array.isArray(previous) ? previous.length : 0;
        // A listing that ran to the end replaces what the server held before.
        if (tracks.length > 0 && startIndex >= total) await deps.catalog.set(catalogKey(serverId), tracks);
        return { imported: tracks.length, total, removed: Math.max(0, before - tracks.length) };
      });
    },
    async listTracks() {
      const tracks: RawTrack[] = (await media.localTracks()).map(track => ({ ...track }));
      for (const catalog of await allCatalogs()) tracks.push(...catalog.tracks);
      return { tracks };
    },
    async libraryStats() {
      const { tracks } = await this.listTracks();
      return {
        tracks: tracks.length,
        albums: new Set(tracks.map((t) => t['album'])).size,
        artists: new Set(tracks.map((t) => t['artist'])).size,
        durationMs: tracks.reduce((sum, t) => sum + Number(t['durationMs'] ?? 0), 0),
        missing: 0,
      };
    },
    async downloadTrack({ trackId, variant, profile, quotaBytes }: {
      quotaBytes?: number; trackId: string; variant?: PodcastDownloadVariant; profile?: DownloadProfile;
    }, settings?: () => Promise<Pick<import('@statocyst/contracts').Settings, 'downloadQuality' | 'downloadQuotaBytes'>>) {
      return media.withDownload(trackId, async controller => {
        if (settings) {
          const preferences = await settings();
          controller.signal.throwIfAborted();
          profile ??= preferences.downloadQuality;
          quotaBytes ??= preferences.downloadQuotaBytes;
        }
        const podcast = trackId.includes('/podcast:');
        const episode = podcast ? (await podcasts.getPodcastEpisode({ episodeId: trackId })).episode : undefined;
        controller.signal.throwIfAborted();
        const chosen = podcast && (variant === 'audio-only' || variant === 'video-480p' || variant === 'video-720p') ? variant : 'original';
        const quality = !podcast && (profile === 'balanced' || profile === 'saver') ? profile : 'original';
        const form = chosen === 'audio-only' ? 'audio' : chosen.startsWith('video-') ? 'video' : episode?.mediaForm ?? 'audio';
        if (episode && form === 'video' && form !== episode.mediaForm && !episode.alternates.some(a => a.form === form)) {
          throw new Error('The publisher does not offer this format.');
        }
        const url = episode ? await podcasts.podcastUrl(trackId, form) : (await this.remoteUrl(trackId, quality)).url;
        controller.signal.throwIfAborted();
        if (!url) throw new Error('This track is unavailable.');
        return media.pin(trackId, url, chosen, form, quality, quotaBytes, controller);
      });
    },

    // ---- playback -----------------------------------------------------------------
    /** Direct Jellyfin stream URL; `api_key` carries the session because `<audio>` sends no headers. */
    async playbackUrl({ trackId, form, quality, bufferSeconds, budgetBytes }: {
      trackId: string; form?: string; quality?: string; bufferSeconds?: number; budgetBytes?: number;
    }) {
      const saved = await media.localMedia(trackId, form);
      if (saved) return saved;
      if (trackId.includes('/podcast:')) return { url: await podcasts.podcastUrl(trackId, form), local: false };
      const remote = await this.remoteUrl(trackId, quality === 'auto' ? 'auto' : 'original', bufferSeconds);
      if (remote.url && budgetBytes) {
        const cached = await cache.cachedStream(trackId);
        if (cached) return cached;
        if (new URL(remote.url).searchParams.get('static') === 'true') {
          cache.observeStream(trackId, remote.url, budgetBytes);
        }
      }
      return remote;
    },
    async remoteUrl(trackId: string, quality: DownloadProfile | 'auto' = 'original', bufferSeconds = 10) {
      for (const catalog of await allCatalogs()) {
        const track = catalog.tracks.find((t) => t['id'] === trackId);
        if (!track) continue;
        const session = readSessions()[String(track['jellyfinServerId'] ?? catalog.serverId)];
        if (!session?.token) return { url: null, local: false };
        const connection = (globalThis.navigator as Navigator & { connection?: { downlink?: number; saveData?: boolean } })?.connection;
        const mode = quality === 'auto' ? decideQuality({
          preference: 'auto', directPlaySupported: true, transcodeAvailable: true,
          sourceBitsPerSecond: Number(track['bitrate']) || null,
          measuredBitsPerSecond: connection?.downlink ? connection.downlink * 1e6 : null,
          bufferSeconds, metered: !!connection?.saveData,
        }).mode : quality === 'original' ? 'direct' : 'transcode';
        const base = buildAudioStreamUrl({
          baseUrl: session.url, itemId: String(track['jellyfinItemId']),
          mode: mode === 'transcode' ? 'transcode' : 'direct',
          maxBitrateKbps: quality === 'saver' ? 96 : quality === 'balanced' ? 128 : 192,
        });
        return { url: `${base}&api_key=${encodeURIComponent(session.token)}`, local: false };
      }
      return { url: null, local: false };
    },

    // ---- app info -------------------------------------------------------------------
    async appInfo() {
      return { name: 'Statocyst', version: deps.version ?? 'web', platform: 'web', dataPath: '' };
    },
    async diagnostics({ budgetBytes = 2 * 1024 ** 3 } = {}) {
      const { tracks } = await this.listTracks();
      return {
        databasePath: '',
        logPath: '',
        databaseBytes: 0,
        cacheBytes: (await cache.cacheStats({ budgetBytes })).bytes,
        schemaVersion: 0,
        integrity: 'ok',
        queueEntries: 0,
        trackCount: tracks.length,
      };
    },
  };
}

/** Minimal IndexedDB key-value store; falls back to memory when IndexedDB is unavailable. */
export function createCatalogStore(): CatalogStore {
  const memory = new Map<string, unknown>();
  let dbPromise: Promise<IDBDatabase | null> | null = null;
  const open = (): Promise<IDBDatabase | null> => {
    dbPromise ??= new Promise((resolve) => {
      try {
        const request = indexedDB.open('statocyst-web', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('kv');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return dbPromise;
  };
  const run = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> => {
    const db = await open();
    if (!db) return undefined;
    return new Promise((resolve, reject) => {
      const request = fn(db.transaction('kv', mode).objectStore('kv'));
      request.transaction!.oncomplete = () => resolve(request.result);
      request.transaction!.onabort = () => reject(request.transaction?.error ?? new Error('Browser storage failed'));
    });
  };
  return {
    async get(key) {
      return (await open()) ? run('readonly', (s) => s.get(key)) : memory.get(key);
    },
    async set(key, value) {
      if (await open()) await run('readwrite', (s) => s.put(value, key));
      else memory.set(key, value);
    },
    async remove(key) {
      if (await open()) await run('readwrite', (s) => s.delete(key));
      else memory.delete(key);
    },
    async keys() {
      return (await open()) ? (((await run('readonly', (s) => s.getAllKeys())) ?? []) as string[]) : [...memory.keys()];
    },
  };
}

/** Preferences plugin replacement (`get`/`set`/`remove`) over `localStorage`. */
export function createWebPreferences(storage: SyncStorage) {
  const k = (key: string) => `statocyst.pref.${key}`;
  return {
    async get({ key }: { key: string }) {
      return { value: storage.getItem(k(key)) };
    },
    async set({ key, value }: { key: string; value: string }) {
      storage.setItem(k(key), value);
    },
    async remove({ key }: { key: string }) {
      storage.removeItem(k(key));
    },
  };
}
