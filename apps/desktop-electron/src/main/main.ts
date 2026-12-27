import './schemes';
import { app, BrowserWindow, dialog, Menu, safeStorage, session, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { StatocystDatabase } from '@statocyst/persistence';
import type { StoredTrack } from '@statocyst/persistence';
import { decideQuality } from '@statocyst/playback-core';
import { CHANNELS, DEEP_LINK_SCHEME, findDeepLinkArg } from '@statocyst/contracts';
import { checkHttpUrl } from '@statocyst/podcast-core';
import { DeepLinkInbox } from './deep-link';
import { isAppNavigation } from './navigation';
import { registerIpc, type IpcContext } from './ipc';
import { JellyfinService } from './jellyfin-service';
import { SafeStorageTokenCodec } from './credential-store';
import { devOverrides, RelayService } from './relay/service';
import { ShareClient } from './relay/shares';
import { RelayStore } from './relay/store';
import { AuthStore } from './auth-store';
import { strictCodec } from './relay/strict-codec';
import { LibraryService } from './library-service';
import { DownloadService, savedForm } from './download-service';
import { CacheManager } from './cache-manager';
import { Logger } from './logger';
import { PlaybackService } from './playback-service';
import { registerProtocols } from './protocol';
import { SettingsService } from './settings-service';
import { FeedFetcher } from './podcast-fetcher';
import { PodcastIndexClient } from './podcast-index-client';
import { PodcastService } from './podcast-service';

const APP_NAME = 'Statocyst';
app.setName(APP_NAME);

// On Linux without a keyring, opt into Electron's basic (hardcoded-key) store so
// the connector remains testable. Real deployments use the OS keychain.
if (process.env['STATOCYST_PASSWORD_STORE'] === 'basic') {
  app.commandLine.appendSwitch('password-store', 'basic');
}

const dataDirectory = process.env['STATOCYST_DATA_DIR'] ?? app.getPath('userData');
if (process.env['STATOCYST_DATA_DIR']) {
  // Keep Chromium caches, logs and the database inside the explicit test run.
  app.setPath('userData', dataDirectory);
}

const databasePath = join(dataDirectory, 'statocyst.db');
const artworkDirectory = join(dataDirectory, 'artwork');
const downloadsDirectory = join(dataDirectory, 'downloads');
const cacheDirectory = join(dataDirectory, 'cache');
const logPath = join(dataDirectory, 'logs', 'statocyst.log');
const demoDirectory = process.env['STATOCYST_DEMO_DIR'] ?? join(app.getAppPath(), 'resources/demo');
// Only honored in development; a packaged build always loads its bundled UI.
const rendererUrl = app.isPackaged ? undefined : process.env['STATOCYST_RENDERER_URL'];
const rendererIndexPath = join(__dirname, '../desktop/browser/index.html');

let mainWindow: BrowserWindow | null = null;
let database: StatocystDatabase | null = null;
let playback: PlaybackService | null = null;
let downloads: DownloadService | null = null;
let cache: CacheManager | null = null;
let podcast: PodcastService | null = null;
let shuttingDown = false;
let servicesReady = false;

const logger = new Logger(logPath, 2 * 1024 * 1024, process.env['STATOCYST_LOG_CONSOLE'] === '1');

function getWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
}

/** Validated statocyst:// links wait here until the renderer has attached its listener. */
const deepLinks = new DeepLinkInbox(
  (link) => {
    const window = getWindow();
    if (!window) return false;
    window.webContents.send(CHANNELS.appDeepLink, link);
    return true;
  },
  (event, meta) => logger.warn(event, meta),
);

function focusWindow(): void {
  const window = getWindow();
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

async function getOrCreateDeviceId(db: StatocystDatabase): Promise<string> {
  const existing = await db.getAppState('device_id');
  if (existing) return existing;
  const id = randomUUID();
  await db.setAppState('device_id', id);
  return id;
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 940,
    minHeight: 640,
    show: false,
    title: APP_NAME,
    backgroundColor: '#050a18',
    autoHideMenuBar: true,
    icon: join(app.getAppPath(), 'resources/icons/statocyst-512.png'),
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      autoplayPolicy: 'no-user-gesture-required',
      // Podcast video may be hidden while audio continues; do not throttle the
      // renderer into pausing or drifting when the window is minimized.
      backgroundThrottling: false,
      devTools: !app.isPackaged || process.env['STATOCYST_DEVTOOLS'] === '1',
    },
  });

  window.once('ready-to-show', () => window.show());

  window.webContents.setWindowOpenHandler(({ url }) => {
    const checked = checkHttpUrl(url);
    if (checked.ok) void shell.openExternal(checked.url.toString());
    return { action: 'deny' };
  });

  window.webContents.on('will-navigate', (event, url) => {
    const allowed = isAppNavigation(url, rendererUrl, rendererIndexPath);
    if (!allowed) {
      event.preventDefault();
      logger.warn('window.navigation.blocked', { url });
    }
  });

  window.webContents.on('render-process-gone', (_event, details) => {
    logger.error('window.render-process-gone', details);
  });

  window.on('closed', () => {
    mainWindow = null;
    deepLinks.markNotReady();
  });

  if (rendererUrl) {
    void window.loadURL(rendererUrl);
  } else {
    void window.loadFile(rendererIndexPath);
  }

  return window;
}

async function startServices(): Promise<IpcContext> {
  const db = await StatocystDatabase.open({ path: databasePath });
  database = db;

  await logger.init();
  logger.info('app.starting', {
    version: app.getVersion(),
    electron: process.versions.electron,
    platform: process.platform,
    dataDirectory,
    databasePath,
    packaged: app.isPackaged,
  });

  const settings = new SettingsService(db, logger);
  await settings.init();

  const deviceId = await getOrCreateDeviceId(db);
  const jellyfinIdentity = {
    client: 'Statocyst',
    device: 'Statocyst Desktop',
    deviceId,
    version: app.getVersion(),
  };

  // Statocyst Relay: pairing state and the pinned mTLS transport. Plaintext storage and the extra
  // trust root / resolver exist for test stacks only and are ignored in packaged builds.
  const relay = new RelayService({
    store: new RelayStore({
      path: join(dataDirectory, 'relay.json'),
      // Fail closed when Linux falls back to the basic_text backend (a fixed, public key).
      codec: strictCodec(new SafeStorageTokenCodec(), () => safeStorage.getSelectedStorageBackend?.()),
      allowPlaintext: !app.isPackaged && process.env['STATOCYST_RELAY_PLAINTEXT'] === '1',
    }),
    logger,
    overrides: devOverrides(process.env, app.isPackaged),
    // Staging OT for dev runs only; packaged builds always use the production endpoint.
    oauthBase: !app.isPackaged ? process.env['STATOCYST_OT_OAUTH_BASE'] || undefined : undefined,
  });
  await relay.init();

  const jellyfin = new JellyfinService({
    database: db,
    identity: jellyfinIdentity,
    codec: new SafeStorageTokenCodec(),
    logger,
    fetchImpl: relay.fetch,
  });

  const credentialCodec = new SafeStorageTokenCodec();
  const podcastIndexKey = process.env['STATOCYST_PODCAST_INDEX_KEY'];
  const podcastIndexSecret = process.env['STATOCYST_PODCAST_INDEX_SECRET'];
  const userAgent = `${APP_NAME}/${app.getVersion()} (+https://github.com/cjrutherford/statocyst)`;
  const podcastService = new PodcastService({
    database: db,
    fetcher: new FeedFetcher({
      allowLocalNetwork: () => settings.get().podcastAllowLocalNetwork,
      userAgent,
    }),
    logger,
    artworkDirectory,
    codec: credentialCodec,
    directory: new PodcastIndexClient({ userAgent }),
    directoryCredentials:
      podcastIndexKey && podcastIndexSecret
        ? { apiKey: podcastIndexKey, secret: podcastIndexSecret }
        : null,
    appleSearchBaseUrl: process.env['STATOCYST_APPLE_SEARCH_URL'],
    fyydSearchBaseUrl: process.env['STATOCYST_FYYD_SEARCH_URL'],
    appleTopUrl: process.env['STATOCYST_APPLE_TOP_URL'],
    appleLookupBaseUrl: process.env['STATOCYST_APPLE_LOOKUP_URL'],
    allowLocalNetwork: () => settings.get().podcastAllowLocalNetwork,
    refreshOnLaunch: () => settings.get().podcastRefreshOnLaunch,
    userAgent,
    onChanged: (event) => {
      const window = getWindow();
      if (window && !window.isDestroyed()) {
        window.webContents.send(CHANNELS.podcastChanged, event);
      }
    },
  });
  podcast = podcastService;

  const library = new LibraryService({
    database: db,
    artworkDirectory,
    logger,
    onChanged: (reason) => {
      void playback?.syncLibrary(reason);
    },
  });

  playback = new PlaybackService({
    savedForm: async track => {
      const pin = await downloads?.getVerifiedDownload(track.id);
      return pin ? savedForm(pin.variant, track.mediaForm) : null;
    },
    database: db,
    settings,
    logger,
    getWindow,
    onTrackChanged: (_current, next) => {
      if (next) void cache!.prefetch(next);
    },
  });
  await playback.init();

  const resolveDirectMedia = async (track: StoredTrack) => {
    if (track.sourceKind !== 'podcast') return null;
    const checked = checkHttpUrl(track.path, {
      allowLocalNetwork: settings.get().podcastAllowLocalNetwork,
    });
    return checked.ok ? { url: checked.url.toString() } : null;
  };

  downloads = new DownloadService({
    database: db,
    downloadsDirectory,
    logger,
    identity: jellyfinIdentity,
    resolveRemoteTrack: (sourceId) => jellyfin.resolveRemoteTrack(sourceId),
    resolveDirectMedia,
    allowLocalNetwork: () => settings.get().podcastAllowLocalNetwork,
    fetchImpl: relay.fetch,
  });

  cache = new CacheManager({
    database: db,
    cacheDirectory,
    logger,
    identity: jellyfinIdentity,
    getBudgetBytes: () => settings.get().cacheBudgetBytes,
    resolveRemoteTrack: (sourceId) => jellyfin.resolveRemoteTrack(sourceId),
    resolveDirectMedia,
    fetchImpl: relay.fetch,
  });

  // Artwork, downloads and cache are created on demand.
  await mkdir(artworkDirectory, { recursive: true });
  await mkdir(downloadsDirectory, { recursive: true });
  await mkdir(cacheDirectory, { recursive: true });

  const context: IpcContext = {
    getWindow,
    onDeepLinkReady: () => deepLinks.markReady(),
    database: db,
    databasePath,
    logPath,
    dataDirectory,
    demoDirectory,
    library,
    playback,
    settings,
    jellyfin,
    relay,
    auth: new AuthStore({
      path: join(dataDirectory, 'ot-auth.json'),
      codec: strictCodec(new SafeStorageTokenCodec(), () => safeStorage.getSelectedStorageBackend?.()),
    }),
    shares: new ShareClient({
      status: () => relay.status(),
      fetch: relay.fetch,
      resolveServer: (serverId) => jellyfin.resolveServerSession(serverId),
    }),
    podcast: podcastService,
    downloads: downloads!,
    cache: cache!,
    logger,
    version: app.getVersion(),
    packaged: app.isPackaged,
  };

  const protocolMeter = registerProtocols({
    fetchImpl: relay.fetch,
    allowLocalNetwork: () => settings.get().podcastAllowLocalNetwork,
    lookupTrack: async (trackId, form) => {
      const track = await db.getTrack(trackId).catch(() => null);
      if (!track) return null;
      const episode =
        track.sourceKind === 'podcast'
          ? await db.getPodcastEpisodeByMediaItemId(trackId).catch(() => null)
          : null;
      const alternate = form
        ? episode?.alternates.find((candidate) => candidate.form === form)
        : undefined;
      const selectedPath = alternate?.url ?? track.path;
      const selectedForm = alternate?.form ?? track.mediaForm;
      const base = {
        id: track.id,
        path: selectedPath,
        artworkPath: track.artworkPath,
        mediaForm: selectedForm,
      };
      // Prefer a verified local download for any source kind, so offline and
      // pinned content play without touching the network.
      const verified = await downloads!.getVerifiedDownload(trackId);
      if (verified && (!form || !episode || savedForm(verified.variant, track.mediaForm) === form)) {
        return { id: track.id, path: verified.localPath, artworkPath: track.artworkPath };
      }
      // Then a cache hit (evictable, still local) before hitting the network.
      const cached = episode && form && form !== track.mediaForm ? null : await cache!.getCached(trackId);
      if (cached) {
        return { id: track.id, path: cached, artworkPath: track.artworkPath };
      }
      if (track.sourceKind !== 'jellyfin' && track.sourceKind !== 'podcast') return base;
      if (track.sourceKind === 'podcast') {
        const checked = checkHttpUrl(selectedPath, {
          allowLocalNetwork: settings.get().podcastAllowLocalNetwork,
        });
        if (!checked.ok) {
          logger.warn('podcast.playback.blocked', { trackId, reason: checked.code });
          return null;
        }
        return {
          ...base,
          remote: { kind: 'podcast' as const, url: checked.url.toString() },
        };
      }
      const remote = await jellyfin.resolveRemoteTrack(track.sourceId);
      if (!remote) return base;
      // Quality policy (ADR-013): direct play unless the measured throughput,
      // buffer health and the user preference justify a transcode.
      const sourceBitsPerSecond = track.bitrate ? track.bitrate * 1000 : null;
      const decision = decideQuality({
        preference: settings.get().quality,
        directPlaySupported: true,
        transcodeAvailable: true,
        sourceBitsPerSecond,
        measuredBitsPerSecond: protocolMeter.throughputBitsPerSecond(),
        bufferSeconds: playback!.bufferHealth(),
        metered: false,
      });
      const transcoding = decision.mode === 'transcode';
      if (transcoding) {
        logger.info('playback.quality.transcode', {
          trackId,
          reason: decision.reason,
          bitrate: sourceBitsPerSecond,
        });
      }
      return {
        ...base,
        remote: {
          kind: 'jellyfin' as const,
          serverUrl: remote.serverUrl,
          itemId: track.path,
          token: remote.token,
          mode: transcoding ? ('transcode' as const) : ('direct' as const),
          maxBitrateKbps: transcoding ? 192 : undefined,
        },
      };
    },
    onMediaUnavailable: (trackId) => {
      logger.warn('media.unavailable', { trackId });
      void db.markMissing(trackId, true).catch(() => undefined);
    },
    remoteIdentity: jellyfinIdentity,
    lookupFeedArtwork: async (feedId) => {
      const feed = await db.getPodcastFeed(feedId).catch(() => null);
      return feed?.artworkPath ?? null;
    },
    lookupPodcastArtwork: async (filename) => {
      if (!/^podcast-[a-f0-9]{32}\.(jpe?g|png|webp|gif)$/i.test(filename)) return null;
      return join(artworkDirectory, filename);
    },
  });

  registerIpc(context);
  servicesReady = true;
  podcast.start();

  void library.refreshMissing().catch((error) => {
    logger.warn('library.missing.refresh-failed', { error });
  });
  void library.backfillArtwork().catch((error) => {
    logger.warn('library.art-backfill.failed', { error });
  });

  return context;
}

async function shutdown(): Promise<void> {
  logger.info('app.shutting-down');
  try {
    podcast?.stop();
    await playback?.shutdown();
    await logger.flush();
    await database?.close();
  } catch (error) {
    logger.error('app.shutdown.failed', { error });
  }
}

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  // Windows and Linux hand a statocyst:// link to the running instance through argv.
  app.on('second-instance', (_event, argv) => {
    deepLinks.accept(findDeepLinkArg(argv));
    focusWindow();
  });
  // macOS delivers it as an open-url event, possibly before the app is ready.
  app.on('open-url', (event, url) => {
    event.preventDefault();
    deepLinks.accept(url);
    focusWindow();
  });
  // A packaged build registers as the statocyst:// handler; a dev run would register the bare electron binary.
  if (app.isPackaged) app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);
  deepLinks.accept(findDeepLinkArg(process.argv));

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
      callback(false);
    });
    session.defaultSession.setPermissionCheckHandler(() => false);

    try {
      await startServices();
      mainWindow = createWindow();
      logger.info('app.ready', {
        renderer: rendererUrl ?? 'file',
        demoDirectory,
      });
    } catch (error) {
      logger.error('app.startup.failed', { error });
      const message = error instanceof Error ? error.message : String(error);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('app:fatal', message);
      } else {
        dialog.showErrorBox(`${APP_NAME} could not start`, message);
      }
      await shutdown();
      app.exit(1);
    }
  });

  app.on('activate', () => {
    if (!getWindow()) {
      mainWindow = createWindow();
      if (servicesReady) {
        // A recreated window re-subscribes to the same authoritative services.
        mainWindow.webContents.once('did-finish-load', () => {
          void playback?.syncLibrary('window-recreated');
        });
      }
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', (event) => {
    if (shuttingDown || !servicesReady) return;
    event.preventDefault();
    shuttingDown = true;
    void shutdown().finally(() => app.quit());
  });
}
