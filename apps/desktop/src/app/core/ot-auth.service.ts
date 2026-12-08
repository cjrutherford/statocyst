import { Injectable, inject, signal } from '@angular/core';
import { DEFAULT_RELAY_API_BASE, parseAuthCallbackQuery, type AuthCallbackLink } from '@statocyst/contracts';
import { WEB_BUILD } from '../../environments/environment';
import { runAccountSetup, ConnectorsError, type SetupResult } from './account-setup';
import { bridge, bridgeAvailable, isNativePlatform, nativePlatform } from './bridge';
import { nativeFetch } from './native-fetch';
import { JellyfinStore } from './jellyfin.store';
import {
  OtAuthClient,
  OtAuthError,
  otConfig,
  type PendingSignIn,
  type PendingStore,
  type RefreshVault,
} from './ot-auth';
import { RelayStore } from './relay.store';
import { ToastStore } from './toast.store';
import { requestWebTicket, relayLoginUrl } from './relay-dashboard';

const PENDING_KEY = 'statocyst.ot.pending';
const WEB_REFRESH_KEY = 'statocyst.ot.refresh';
const RELAY_BASE_KEY = 'statocyst.relay.apiBase';

function storage(kind: 'session' | 'local'): Storage | null {
  try {
    return kind === 'session' ? sessionStorage : localStorage;
  } catch {
    return null;
  }
}

/** Relay control-plane base, overridable in dev through localStorage `statocyst.relay.apiBase` (https or localhost). */
export function relayApiBase(): string {
  try {
    const raw = storage('local')?.getItem(RELAY_BASE_KEY);
    if (raw) {
      const url = new URL(raw);
      const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
      if (url.protocol === 'https:' || (url.protocol === 'http:' && local)) return url.origin;
    }
  } catch {
    // fall through to the default
  }
  return DEFAULT_RELAY_API_BASE;
}

class SessionPending implements PendingStore {
  private memory: PendingSignIn | null = null;
  save(value: PendingSignIn): void {
    this.memory = value;
    try {
      storage('session')?.setItem(PENDING_KEY, JSON.stringify(value));
    } catch {
      // memory copy only
    }
  }
  load(): PendingSignIn | null {
    try {
      const raw = storage('session')?.getItem(PENDING_KEY);
      if (raw) return JSON.parse(raw) as PendingSignIn;
    } catch {
      // use memory
    }
    return this.memory;
  }
  clear(): void {
    this.memory = null;
    try {
      storage('session')?.removeItem(PENDING_KEY);
    } catch {
      // nothing
    }
  }
}

/** Native secure storage when the shell offers it; otherwise sessionStorage (web) or memory, and the UI says so. */
async function chooseVault(): Promise<RefreshVault> {
  try {
    const auth = bridgeAvailable() ? bridge().auth : undefined;
    if (auth && (await auth.available())) {
      return { secure: true, get: () => auth.getRefreshToken(), set: (t) => auth.setRefreshToken(t) };
    }
  } catch {
    // fall back below
  }
  let memory: string | null = null;
  return {
    secure: false,
    async get() {
      try {
        return storage('session')?.getItem(WEB_REFRESH_KEY) ?? memory;
      } catch {
        return memory;
      }
    },
    async set(token) {
      memory = token;
      try {
        if (token) storage('session')?.setItem(WEB_REFRESH_KEY, token);
        else storage('session')?.removeItem(WEB_REFRESH_KEY);
      } catch {
        // memory only
      }
    },
  };
}

export type AccountSetupState = 'idle' | 'running' | 'done' | 'error';

/** Statocyst account: sign-in, sign-out and the automatic relay server setup that follows. */
@Injectable({ providedIn: 'root' })
export class OtAuthService {
  private readonly toasts = inject(ToastStore);
  private readonly jellyfin = inject(JellyfinStore);
  private readonly relay = inject(RelayStore);

  readonly ready = signal(false);
  readonly signedIn = signal(false);
  readonly email = signal<string | null>(null);
  readonly secureStorage = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly setupState = signal<AccountSetupState>('idle');
  readonly setupResults = signal<readonly SetupResult[]>([]);
  readonly isWeb = WEB_BUILD;
  readonly dashboardBusy = signal(false);

  private client: OtAuthClient | null = null;
  private starting: Promise<OtAuthClient> | null = null;
  private readonly signedInListeners = new Set<() => void>();

  /** The auth client (created on first use). The server sync uses it for assertions and the vault key. */
  authClient(): Promise<OtAuthClient> {
    return this.ensure();
  }

  /** Runs after a completed sign-in and its relay-connector setup. */
  onSignedIn(listener: () => void): () => void {
    this.signedInListeners.add(listener);
    return () => this.signedInListeners.delete(listener);
  }

  private ensure(): Promise<OtAuthClient> {
    this.starting ??= (async () => {
      const vault = await chooseVault();
      const client = new OtAuthClient({
        config: otConfig(WEB_BUILD, storage('local') ?? undefined, typeof location !== 'undefined' ? location.origin : undefined),
        // Android/iOS: the WebView origin is not allowed by OT's gateway, so token calls go through native HTTP.
        fetch: !WEB_BUILD && isNativePlatform() ? nativeFetch : (...args) => fetch(...args),
        vault,
        pending: new SessionPending(),
        openAuthorize: async (url) => {
          if (WEB_BUILD) {
            window.location.assign(url);
            return;
          }
          const opened = await bridge().app.openExternal(url);
          if (!opened.ok) throw new OtAuthError('exchange_failed', 'The browser could not be opened.');
        },
      });
      client.subscribe((s) => {
        this.signedIn.set(s.signedIn);
        this.email.set(s.email);
        this.secureStorage.set(s.secureStorage);
      });
      return client;
    })();
    return this.starting;
  }

  /** Call once at startup: restores a previous sign-in and, on web, completes a redirect back from OT. */
  async init(): Promise<void> {
    if (this.ready()) return;
    try {
      const client = await this.ensure();
      await client.restore();
      if (WEB_BUILD && typeof location !== 'undefined' && location.pathname.replace(/\/+$/, '') === '/auth/callback') {
        const link = parseAuthCallbackQuery(location.search);
        history.replaceState(null, '', '/');
        if (link) await this.handleCallback(link);
      } else if (client.snapshot().signedIn && !client.snapshot().email) {
        // The email is shown from the access-token claims, so mint one quietly; a network failure keeps the session.
        await client.refresh().catch(() => undefined);
      }
    } finally {
      this.ready.set(true);
    }
  }

  async signIn(): Promise<void> {
    this.error.set(null);
    this.busy.set(true);
    try {
      await (await this.ensure()).beginSignIn();
    } catch (error) {
      this.error.set(error instanceof OtAuthError ? error.message : 'Could not start sign-in.');
    } finally {
      this.busy.set(false);
    }
  }

  /** A validated callback from `statocyst://auth/callback` (native) or the web redirect. */
  async handleCallback(link: AuthCallbackLink): Promise<void> {
    this.error.set(null);
    this.busy.set(true);
    try {
      await (await this.ensure()).completeSignIn(link);
      this.toasts.success('Signed in to your Statocyst account');
    } catch (error) {
      if (error instanceof OtAuthError && error.code === 'invalid_state') {
        // A response that did not start here: ignore it quietly, a real sign-in may still be waiting.
        console.warn('auth.callback.state-mismatch');
      } else {
        this.error.set(error instanceof OtAuthError ? error.message : 'Sign-in failed.');
      }
      this.busy.set(false);
      return;
    }
    this.busy.set(false);
    await this.setUpServers();
    for (const listener of this.signedInListeners) {
      try {
        listener();
      } catch {
        // a listener must never break sign-in
      }
    }
  }

  async signOut(): Promise<void> {
    this.busy.set(true);
    try {
      await (await this.ensure()).signOut();
      this.setupResults.set([]);
      this.setupState.set('idle');
      this.toasts.push('Signed out of your Statocyst account');
    } finally {
      this.busy.set(false);
    }
  }

  /** Lists the account's relay connectors and sets each new one up. Safe to run again. */
  async setUpServers(): Promise<void> {
    if (this.setupState() === 'running') return;
    this.setupState.set('running');
    this.error.set(null);
    try {
      const client = await this.ensure();
      if (!this.jellyfin.loaded()) await this.jellyfin.init();
      await this.relay.init();
      const results = await runAccountSetup({
        fetch: (...args) => fetch(...args),
        apiBase: relayApiBase(),
        auth: client,
        servers: () => this.jellyfin.servers(),
        addServer: (url) => this.jellyfin.addServer(url),
        relay: bridgeAvailable() ? bridge().relay : undefined,
        deviceName: () => (nativePlatform() === 'android' ? 'Statocyst Android' : nativePlatform() === 'ios' ? 'Statocyst iPhone' : 'Statocyst Desktop'),
        onProgress: (r) => this.setupResults.set(r),
      });
      this.setupResults.set(results);
      this.setupState.set('done');
      await this.relay.init();
      await this.jellyfin.init();
    } catch (error) {
      this.setupState.set('error');
      this.error.set(
        error instanceof ConnectorsError || error instanceof OtAuthError ? error.message : 'Could not set up your servers.',
      );
    }
  }

  /**
   * Opens the relay's web dashboard signed in through a one-time ticket (falls back to the normal sign-in page).
   * Must be called straight from a click: on the web the popup is opened before the first await.
   */
  async openRelayDashboard(path = '/billing'): Promise<void> {
    if (this.dashboardBusy()) return;
    if (!this.signedIn()) {
      await this.signIn();
      return;
    }
    const native = !WEB_BUILD && isNativePlatform();
    const web = WEB_BUILD;
    // Only the native app receives statocyst://relay/done (Electron registers the scheme only when packaged and does not forward it).
    const client = native ? 'app' : 'web';
    const popup = web && typeof window !== 'undefined' ? window.open('', '_blank') : null;
    this.dashboardBusy.set(true);
    let url = relayLoginUrl(relayApiBase(), path);
    try {
      const auth = await this.ensure();
      // Window fetch: the relay's /v1/me CORS allows any origin, and it is the same fetch account setup uses.
      const ticket = await requestWebTicket({ fetch: (...args) => fetch(...args), apiBase: relayApiBase(), auth }, path, client);
      url = ticket.url;
      if (web) {
        if (popup && !popup.closed) popup.location.href = url;
        else window.location.assign(url);
      } else if (native) {
        const { Browser } = await import('@capacitor/browser');
        await Browser.open({ url });
      } else {
        const opened = await bridge().app.openExternal(url);
        if (!opened.ok) throw new Error('browser');
      }
    } catch {
      popup?.close();
      this.toasts.error('Could not open your relay account', 'Try again in a moment.');
    } finally {
      this.dashboardBusy.set(false);
    }
  }

  /** `statocyst://relay/done` or the browser sheet being dismissed: close the sheet and refresh the relayed servers. */
  async handleRelayDone(): Promise<void> {
    if (isNativePlatform()) {
      try {
        const { Browser } = await import('@capacitor/browser');
        await Browser.close();
      } catch {
        // already closed, or not supported
      }
    }
    if (this.signedIn()) await this.setUpServers();
  }

  /** Native only: refreshes the servers when the browser sheet is dismissed. Call once at startup. */
  async watchBrowserSheet(): Promise<void> {
    if (!isNativePlatform()) return;
    try {
      const { Browser } = await import('@capacitor/browser');
      await Browser.addListener('browserFinished', () => {
        if (this.signedIn()) void this.setUpServers();
      });
    } catch {
      // plugin unavailable
    }
  }
}
