import { ShareClient } from '@statocyst/jellyfin-client';
import type {
  JellyfinResult,
  JellyfinServerView,
} from '@statocyst/contracts';
import { CapacitorBridge } from './capacitor-bridge';
import {
  createCatalogStore,
  createWebPlugin,
  createWebPreferences,
  webServerUrlProblem,
} from './web-plugin';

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
 * plugin, without native relay pairing or Android Auto. Because the shim has no native player methods
 * (`setQueue`, `play`, ...), `CapacitorBridge` never enters native playback mode.
 */
export class WebBridge extends CapacitorBridge {
  private readonly shares = new ShareClient({
    status: () => ({ paired: false, hosts: [], relayHost: null, deviceId: null, deviceName: null,
      pluginSpkiSha256: null, pairedAt: null, certNotAfter: null }),
    fetch: window.fetch.bind(window),
    directFetch: (url, init) => window.fetch(url, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer' }),
    resolveServer: async serverId => {
      const plugin = window.Capacitor?.Plugins?.['Statocyst'] as ReturnType<typeof createWebPlugin>;
      const session = await plugin.getSession({ serverId }).catch(() => null);
      return session?.url.startsWith('https://') ? { serverUrl: session.url, token: session.token } : null;
    },
  });
  readonly directShares = {
    directShareInfo: this.shares.directShareInfo.bind(this.shares),
    createShare: this.shares.createShare.bind(this.shares),
    listShares: this.shares.listShares.bind(this.shares),
    deleteShare: this.shares.deleteShare.bind(this.shares),
  };

  constructor() {
    installWebPlugins();
    super();
    // Browser radio and artwork use the shared client implementations.
    for (const name of ['radio', 'getBrowseAccess', 'setBrowseAllowed', 'getExternalArtwork', 'setExternalArtwork']) {
      Object.defineProperty(this, name, { value: undefined, configurable: true });
    }

    const jellyfin = this.jellyfin;
    const addServer = jellyfin.addServer.bind(this);
    this.jellyfin = {
      ...jellyfin,
      instantMix: (serverId: string, itemId: string) =>
        (window.Capacitor?.Plugins?.['Statocyst'] as ReturnType<typeof createWebPlugin>).instantMix(serverId, itemId),
      addServer: async (url: string) => {
        const problem = webServerUrlProblem(url);
        if (problem) return { ok: false, error: { code: 'NOT_HTTPS', message: problem } };
        return addServer(url) as Promise<JellyfinResult<JellyfinServerView>>;
      },
    } as typeof this.jellyfin;

    // The renderer persists the queue and can abort the active fetch or conversion.
    const plugin = window.Capacitor?.Plugins?.['Statocyst'] as ReturnType<typeof createWebPlugin>;
    this.downloads.download = async (trackId, profile, variant) => {
      try {
        const pin = await plugin.downloadTrack({ trackId, profile, variant }, () => this.settings.get());
        return { ok: true, value: { trackId, sizeBytes: pin.sizeBytes, sha256: pin.sha256, verified: pin.verified } };
      } catch (error) {
        return { ok: false, error: { code: 'INTERNAL_ERROR', message: String(error) } };
      }
    };
    Object.defineProperty(this.downloads, 'cancelDownload', { value: async (trackId: string) => plugin.cancelDownload(trackId) });
    for (const name of ['enqueue', 'cancelQueue', 'retryFailed', 'dismissQueue', 'queue', 'onQueue']) {
      Object.defineProperty(this.downloads, name, { value: undefined });
    }

    this.app = {
      ...this.app,
      openDataFolder: async () => {},
      exportSupportBundle: async () => {
        try {
          const report = {
            generatedAt: new Date().toISOString(),
            platform: 'web',
            online: navigator.onLine,
            offlineReady: !!navigator.serviceWorker?.controller,
            library: await this.library.stats(),
            downloads: await this.downloads.stats(),
          };
          const file = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
          const link = document.createElement('a');
          link.href = URL.createObjectURL(file);
          link.download = 'statocyst-diagnostics.json';
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
          return { ok: true as const, value: { path: link.download, bytes: file.size } };
        } catch {
          return { ok: false as const, error: { code: 'INTERNAL_ERROR' as const, message: 'Could not export browser diagnostics.' } };
        }
      },
      quit: () => {},
    } as typeof this.app;
  }
}
