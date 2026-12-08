import { Injectable, inject, signal } from '@angular/core';
import type { JellyfinServerView } from '@statocyst/contracts';
import { WEB_BUILD } from '../../environments/environment';
import { normalizeSid } from './auto-signin';
import { bridge, bridgeAvailable, isNativePlatform, nativePlatform } from './bridge';
import { JellyfinStore } from './jellyfin.store';
import { LibraryStore } from './library.store';
import { nativeFetch } from './native-fetch';
import { OtAuthService, relayApiBase } from './ot-auth.service';
import { ServerSync, type ServerSyncStatus } from './server-sync';
import { ToastStore } from './toast.store';

const DEVICE_KEY = 'statocyst.sync.deviceId';
/** Minimum gap between lifecycle-triggered pulls (resume fires often on mobile). */
const PULL_THROTTLE_MS = 15_000;

function deviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = crypto.randomUUID().replace(/-/g, '');
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return 'statocyst-sync-device';
  }
}

/**
 * Angular wiring for account server sync (see server-sync.ts): pulls at sign-in, app start and resume, pushes local server
 * changes, and exposes the per-server sign-in status ("needs sign-in") to the UI.
 *
 * Resume: the Capacitor App `resume` event on Android/iOS and `visibilitychange` (visible again) everywhere, throttled.
 */
@Injectable({ providedIn: 'root' })
export class ServerSyncService {
  private readonly account = inject(OtAuthService);
  private readonly jellyfin = inject(JellyfinStore);
  private readonly library = inject(LibraryStore);
  private readonly toasts = inject(ToastStore);

  readonly statuses = signal<ReadonlyMap<string, ServerSyncStatus>>(new Map());

  private engine: ServerSync | null = null;
  private started = false;
  private lastPull = 0;

  /** The sign-in status of a local server, when the sync has one. */
  statusOf(server: JellyfinServerView): ServerSyncStatus | undefined {
    const sid = normalizeSid(server.jellyfinId);
    return sid ? this.statuses().get(sid) : undefined;
  }

  /** Call once at startup, after the account and server list have started loading. */
  async start(): Promise<void> {
    if (this.started || !bridgeAvailable()) return;
    this.started = true;
    const client = await this.account.authClient();
    let version = '1.0.0';
    try {
      version = (await bridge().app.info()).version || version;
    } catch {
      // keep the default
    }
    const native = !WEB_BUILD && isNativePlatform();
    const platform = nativePlatform();
    const engine = new ServerSync({
      auth: {
        signedIn: () => client.snapshot().signedIn,
        accountId: () => client.accountId(),
        getAccessToken: () => client.getAccessToken(),
        refresh: () => client.refresh(),
        invalidateAccessToken: () => client.invalidateAccessToken(),
        jellyfinAssertion: (sid) => client.jellyfinAssertion(sid),
        vaultKey: () => client.vaultKey(),
      },
      local: {
        servers: () => this.jellyfin.servers(),
        addServer: (url) => bridge().jellyfin.addServer(url),
        removeServer: async (id) => {
          await bridge().jellyfin.removeServer(id);
          await this.library.refresh();
        },
        exportSession: async (id) => {
          const result = await bridge().jellyfin.exportSession(id);
          return result.ok ? result.value : null;
        },
        importSession: async (id, session) => (await bridge().jellyfin.importSession(id, session)).ok,
        reload: () => this.jellyfin.reload(),
      },
      fetch: (...args) => fetch(...args),
      apiBase: relayApiBase(),
      signIn: {
        // Android/iOS: the WebView cannot call arbitrary Jellyfin servers (CORS); native HTTP can.
        fetch: native ? nativeFetch : (...args) => fetch(...args),
        web: WEB_BUILD,
        identity: {
          client: 'Statocyst',
          device: platform === 'android' ? 'Statocyst Android' : platform === 'ios' ? 'Statocyst iPhone' : WEB_BUILD ? 'Statocyst Web' : 'Statocyst Desktop',
          deviceId: deviceId(),
          version,
        },
      },
      storage: (() => {
        try {
          return localStorage;
        } catch {
          return undefined;
        }
      })(),
      notice: (notice) => {
        if (notice === 'server_limit') {
          this.toasts.error('Server limit reached', 'Your Statocyst account can sync up to 50 servers. Remove one to sync more.');
        }
      },
      onStatus: (statuses) => this.statuses.set(statuses),
    });
    this.engine = engine;

    this.jellyfin.onChange((change) => void engine.onLocalChange(change));
    this.account.onSignedIn(() => this.pull(true));
    client.subscribe((snapshot) => {
      if (!snapshot.signedIn) engine.reset();
    });

    const requestPull = () => {
      if (Date.now() - this.lastPull >= PULL_THROTTLE_MS) this.pull(false);
    };
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) requestPull();
    });
    if (native) {
      void import('@capacitor/app')
        .then(({ App }) => App.addListener('resume', requestPull))
        .catch(() => undefined);
    }

    // App start: wait for the stored account and the local list, then pull with the saved cursor.
    await client.restore();
    if (!this.jellyfin.loaded()) await this.jellyfin.init();
    if (client.snapshot().signedIn) this.pull(false);
  }

  private pull(full: boolean): void {
    this.lastPull = Date.now();
    void this.engine?.pull({ full });
  }
}
