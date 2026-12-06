import type {
  DownloadQueueSnapshot,
  DownloadView,
  JellyfinResult,
  JellyfinServerView,
  Result,
} from '@statocyst/contracts';
import { CapacitorBridge } from './capacitor-bridge';
import {
  createCatalogStore,
  createWebPlugin,
  createWebPreferences,
  webServerUrlProblem,
} from './web-plugin';

const NOT_AVAILABLE = 'This is not available in the web player.';

function emptyQueue(): DownloadQueueSnapshot {
  return {
    total: 0,
    done: 0,
    failed: 0,
    pending: 0,
    finished: true,
    receivedBytes: 0,
    totalBytes: null,
    sizesKnown: true,
    entries: [],
  };
}

const unavailable = (): Result<never> => ({
  ok: false,
  error: { code: 'UNSUPPORTED_MEDIA', message: NOT_AVAILABLE },
});

/** Registers the browser plugin shim where `CapacitorBridge` looks for the native plugins. */
export function installWebPlugins(): void {
  const storage = window.localStorage;
  const plugins = (window.Capacitor?.Plugins ?? {}) as Record<string, unknown>;
  plugins['Statocyst'] = createWebPlugin({
    fetch: (input, init) => window.fetch(input, init),
    storage,
    catalog: createCatalogStore(),
    origin: window.location.origin,
  });
  plugins['Preferences'] = createWebPreferences(storage);
  window.Capacitor = { ...window.Capacitor, Plugins: plugins, isNativePlatform: () => false, getPlatform: () => 'web' };
}

/**
 * Browser build of the Statocyst bridge. It reuses `CapacitorBridge` (queue, settings, library
 * state and the `<audio>` playback path) on top of a browser implementation of the native
 * plugin, and switches off everything a browser cannot do: relay pairing, local imports,
 * downloads and the Android-only extras. Because the shim has no native player methods
 * (`setQueue`, `play`, ...), `CapacitorBridge` never enters native playback mode.
 */
export class WebBridge extends CapacitorBridge {
  constructor() {
    installWebPlugins();
    super();
    // Android Auto, song radio (the local scorer is used instead) and external artwork.
    for (const name of ['radio', 'getBrowseAccess', 'setBrowseAllowed', 'getExternalArtwork', 'setExternalArtwork']) {
      Object.defineProperty(this, name, { value: undefined, configurable: true });
    }

    const jellyfin = this.jellyfin;
    const addServer = jellyfin.addServer.bind(this);
    this.jellyfin = {
      ...jellyfin,
      addServer: async (url: string) => {
        const problem = webServerUrlProblem(url);
        if (problem) return { ok: false, error: { code: 'NOT_HTTPS', message: problem } };
        return addServer(url) as Promise<JellyfinResult<JellyfinServerView>>;
      },
    } as typeof this.jellyfin;

    this.downloads = {
      ...this.downloads,
      supported: false as unknown as true,
      enqueue: async () => emptyQueue(),
      cancelQueue: async () => emptyQueue(),
      retryFailed: async () => emptyQueue(),
      dismissQueue: async () => emptyQueue(),
      queue: async () => emptyQueue(),
      download: async () => unavailable(),
      list: async (): Promise<DownloadView[]> => [],
    } as typeof this.downloads;

    this.library = {
      ...this.library,
      pickFiles: async () => this.library.importDemoLibrary(),
      pickFolder: async () => this.library.importDemoLibrary(),
      importPaths: async () => this.library.importDemoLibrary(),
    };

    this.app = {
      ...this.app,
      openDataFolder: async () => {},
      exportSupportBundle: async () => unavailable(),
      quit: () => {},
    } as typeof this.app;
  }
}
