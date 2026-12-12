import {
  OT_CLIENT_ID,
  OT_DEFAULT_OAUTH_BASE,
  OT_NATIVE_REDIRECT_URI,
  OT_WEB_REDIRECT_URI,
  type AuthCallbackLink,
} from '@statocyst/contracts';

/**
 * Statocyst account sign-in against Optimistic Tanuki (OAuth 2.0 authorization code + PKCE S256, public client `statocyst`).
 * Framework-free so it is unit-testable; OtAuthService wraps it for Angular.
 *
 * Secrets: the access token lives in memory only. The refresh token goes to native secure storage (or, on web, sessionStorage)
 * and is sent only to OT (/token, /revoke) and to the native pairing code, never to the relay.
 */

export interface OtConfig {
  /** `https://optimistic-tanuki.com/api/oauth`, no trailing slash. */
  oauthBase: string;
  redirectUri: string;
}

const OVERRIDE_KEY = 'statocyst.ot.oauthBase';

function safeBase(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** The OAuth base is configurable (dev and staging) through localStorage `statocyst.ot.oauthBase`; https or localhost only. */
export function otConfig(web: boolean, storage?: Pick<Storage, 'getItem'>, origin?: string): OtConfig {
  let override: string | null = null;
  try {
    override = safeBase(storage?.getItem(OVERRIDE_KEY));
  } catch {
    override = null;
  }
  const localOrigin = origin && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) ? origin : null;
  return {
    oauthBase: override ?? OT_DEFAULT_OAUTH_BASE,
    redirectUri: web ? `${localOrigin ?? OT_WEB_REDIRECT_URI.replace(/\/auth\/callback$/, '')}/auth/callback` : OT_NATIVE_REDIRECT_URI,
  };
}

function b64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** `bytes` random bytes as base64url (RFC 7636 verifiers are 43 to 128 characters; 32 bytes gives 43). */
export function randomToken(bytes = 32, random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  return b64url(random(bytes));
}

/** BASE64URL(SHA-256(verifier)) per RFC 7636 section 4.2. */
export async function codeChallengeS256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(digest));
}

export function buildAuthorizeUrl(config: OtConfig, challenge: string, state: string): string {
  const url = new URL(`${config.oauthBase}/authorize`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', OT_CLIENT_ID);
  url.searchParams.set('redirect_uri', config.redirectUri);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', state);
  return url.toString();
}

export interface AccessClaims {
  sub?: string;
  email?: string;
  exp?: number;
}

/** Decodes a JWT payload WITHOUT verifying it. Display only (the signed-in email); never a basis for a decision. */
export function decodeClaims(jwt: string): AccessClaims {
  try {
    const part = jwt.split('.')[1];
    if (!part) return {};
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='));
    const raw = JSON.parse(new TextDecoder().decode(Uint8Array.from(json, (c) => c.charCodeAt(0)))) as Record<string, unknown>;
    return {
      sub: typeof raw['sub'] === 'string' ? raw['sub'] : undefined,
      email: typeof raw['email'] === 'string' ? raw['email'] : undefined,
      exp: typeof raw['exp'] === 'number' ? raw['exp'] : undefined,
    };
  } catch {
    return {};
  }
}

/** Where the refresh token is kept. `secure` is true for native secure storage. */
export interface RefreshVault {
  secure: boolean;
  get(): Promise<string | null>;
  set(token: string | null): Promise<void>;
}

/** Holds the PKCE verifier and state between leaving for the browser and coming back. */
export interface PendingStore {
  save(value: PendingSignIn): void;
  load(): PendingSignIn | null;
  clear(): void;
}

export interface PendingSignIn {
  state: string;
  verifier: string;
  redirectUri: string;
}

export const JELLYFIN_ASSERTION_GRANT = 'urn:statocyst:params:oauth:grant-type:jellyfin-assertion';
export const VAULT_KEY_GRANT = 'urn:statocyst:params:oauth:grant-type:vault-key';

/** The account's vault key (32 bytes, base64url) and its id, held in memory only. */
export interface VaultKey {
  id: string;
  key: string;
}

export type OtAuthErrorCode = 'invalid_state' | 'no_pending' | 'access_denied' | 'exchange_failed' | 'invalid_grant' | 'network' | 'not_signed_in';

export class OtAuthError extends Error {
  constructor(readonly code: OtAuthErrorCode, message: string) {
    super(message);
  }
}

export interface OtAuthDeps {
  config: OtConfig;
  fetch: typeof fetch;
  vault: RefreshVault;
  pending: PendingStore;
  /** Opens the system browser (native) or navigates the page (web). */
  openAuthorize(url: string): Promise<void> | void;
  now?: () => number;
  random?: (n: number) => Uint8Array;
}

export interface SessionSnapshot {
  signedIn: boolean;
  email: string | null;
  /** False when the refresh token is only held in memory or sessionStorage (web). */
  secureStorage: boolean;
}

const REFRESH_SKEW_MS = 30_000;

/** Serialises everything that spends the refresh token, because OT revokes the whole family when a rotated token is reused. */
export class OtAuthClient {
  private accessToken: string | null = null;
  private accessExpiresAt = 0;
  private refreshToken: string | null = null;
  private email: string | null = null;
  private sub: string | null = null;
  /** Vault key cache: memory only, wiped on sign-out. `false` means OT said the vault is not configured. */
  private vaultKeyCache: VaultKey | false | null = null;
  private loaded = false;
  private inflightRefresh: Promise<string> | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private listeners = new Set<(s: SessionSnapshot) => void>();

  constructor(private readonly deps: OtAuthDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  snapshot(): SessionSnapshot {
    return { signedIn: this.refreshToken !== null, email: this.email, secureStorage: this.deps.vault.secure };
  }

  subscribe(listener: (s: SessionSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const snap = this.snapshot();
    for (const l of this.listeners) l(snap);
  }

  /** Mutex: tasks run one at a time, in order, and a throwing task does not block the next. */
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task, task);
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  /** Loads a stored refresh token (a previous sign-in). Does not touch the network. */
  async restore(): Promise<SessionSnapshot> {
    if (!this.loaded) {
      this.loaded = true;
      try {
        this.refreshToken = (await this.deps.vault.get()) || null;
      } catch {
        this.refreshToken = null;
      }
      this.emit();
    }
    return this.snapshot();
  }

  /** Starts sign-in: stores verifier and state, then hands the authorize URL to the browser. */
  async beginSignIn(): Promise<void> {
    const verifier = randomToken(32, this.deps.random);
    const state = randomToken(16, this.deps.random);
    const challenge = await codeChallengeS256(verifier);
    this.deps.pending.save({ state, verifier, redirectUri: this.deps.config.redirectUri });
    await this.deps.openAuthorize(buildAuthorizeUrl(this.deps.config, challenge, state));
  }

  /** Finishes sign-in from a validated callback. The state must match the one this device started; it is single use. */
  async completeSignIn(link: AuthCallbackLink): Promise<SessionSnapshot> {
    const pending = this.deps.pending.load();
    if (!pending) throw new OtAuthError('no_pending', 'No sign-in is in progress.');
    if (pending.state !== link.state) {
      // A mismatched state is never accepted, and does not cancel a genuine sign-in still waiting in the browser.
      throw new OtAuthError('invalid_state', 'The sign-in response did not match this request.');
    }
    this.deps.pending.clear();
    if (link.error || !link.code) {
      throw new OtAuthError('access_denied', link.error === 'access_denied' ? 'Sign-in was cancelled.' : 'Sign-in was not completed.');
    }
    const code = link.code;
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.verifier,
      client_id: OT_CLIENT_ID,
    });
    const tokens = await this.exclusive(() => this.tokenRequest(body, 'exchange_failed'));
    await this.adopt(tokens.access_token, tokens.refresh_token, tokens.expires_in);
    return this.snapshot();
  }

  /** A valid access token, refreshing when it is missing or about to expire. Concurrent callers share one network refresh. */
  async getAccessToken(): Promise<string> {
    await this.restore();
    if (this.accessToken && this.now() < this.accessExpiresAt - REFRESH_SKEW_MS) return this.accessToken;
    return this.refresh();
  }

  /** Single-flight refresh. */
  refresh(): Promise<string> {
    if (!this.inflightRefresh) {
      this.inflightRefresh = this.exclusive(() => this.doRefresh()).finally(() => {
        this.inflightRefresh = null;
      });
    }
    return this.inflightRefresh;
  }

  /** The OT account id (`sub`) from the last access token this client saw, or null before the first refresh. */
  accountId(): string | null {
    return this.sub;
  }

  /**
   * A 60 s, single-use sign-in assertion for one Jellyfin server (`sid` = 32 lowercase hex). Spends and rotates the refresh
   * token under the same lock as pairing; the rotated token is stored before this returns.
   */
  jellyfinAssertion(sid: string): Promise<string> {
    return this.rotatingGrant(
      new URLSearchParams({ grant_type: JELLYFIN_ASSERTION_GRANT, client_id: OT_CLIENT_ID, server_id: sid }),
      (json) => (typeof json['jellyfin_assertion'] === 'string' ? json['jellyfin_assertion'] : null),
    ).then((value) => {
      if (value === null || value === undefined) throw new OtAuthError('exchange_failed', 'The Statocyst account service sent an unexpected response.');
      return value;
    });
  }

  /**
   * The account vault key, fetched once per session. Returns null when OT has no vault configured (503
   * `temporarily_unavailable`), which means "skip sealing", not an error. The key is never persisted.
   */
  async vaultKey(): Promise<VaultKey | null> {
    if (this.vaultKeyCache) return this.vaultKeyCache;
    if (this.vaultKeyCache === false) return null;
    const key = await this.rotatingGrant(
      new URLSearchParams({ grant_type: VAULT_KEY_GRANT, client_id: OT_CLIENT_ID }),
      (json) =>
        typeof json['vault_key'] === 'string' && typeof json['vault_key_id'] === 'string'
          ? ({ id: json['vault_key_id'], key: json['vault_key'] } as VaultKey)
          : null,
      true,
    );
    if (key === undefined) {
      this.vaultKeyCache = false;
      return null;
    }
    if (key === null) throw new OtAuthError('exchange_failed', 'The Statocyst account service sent an unexpected response.');
    // Signed out while the grant was in flight: do not keep the key.
    if (this.refreshToken === null) return null;
    this.vaultKeyCache = key;
    return key;
  }

  /**
   * One refresh-token grant under the shared lock. The rotated refresh token is persisted before returning. Resolves
   * `undefined` for a 503 `temporarily_unavailable` when `softUnavailable` is set.
   */
  private rotatingGrant<T>(body: URLSearchParams, pick: (json: Record<string, unknown>) => T | null, softUnavailable = false): Promise<T | null | undefined> {
    return this.exclusive(async () => {
      await this.restore();
      const refreshToken = this.refreshToken;
      if (!refreshToken) throw new OtAuthError('not_signed_in', 'Sign in to your Statocyst account first.');
      body.set('refresh_token', refreshToken);
      const { status, json } = await this.rawTokenRequest(body);
      if (softUnavailable && status === 503 && json['error'] === 'temporarily_unavailable') return undefined;
      if (status >= 500) throw new OtAuthError('network', 'The Statocyst account service had a problem. Try again.');
      if (status < 200 || status >= 300) {
        if (json['error'] === 'invalid_grant') {
          await this.clearLocal();
          throw new OtAuthError('invalid_grant', 'The Statocyst account service refused the request.');
        }
        throw new OtAuthError('exchange_failed', 'The Statocyst account service refused the request.');
      }
      const rotated = json['refresh_token'];
      if (typeof rotated === 'string' && rotated !== this.refreshToken) {
        this.refreshToken = rotated;
        await this.persist(rotated);
      }
      return pick(json);
    }) as Promise<T | null | undefined>;
  }

  /** Uses the Settings account origin and its native HTTP transport on mobile. */
  playlistRequest(init: RequestInit): Promise<Response> {
    return this.deps.fetch(`${this.deps.config.oauthBase}/playlists`, init);
  }

  /** Drops the cached access token so the next call refreshes (used after a 401 from the relay). */
  invalidateAccessToken(): void {
    this.accessToken = null;
    this.accessExpiresAt = 0;
  }

  private async doRefresh(): Promise<string> {
    await this.restore();
    // Another queued caller may already have refreshed while this one waited for the lock.
    if (this.accessToken && this.now() < this.accessExpiresAt - REFRESH_SKEW_MS) return this.accessToken;
    const refreshToken = this.refreshToken;
    if (!refreshToken) throw new OtAuthError('not_signed_in', 'Sign in to your Statocyst account first.');
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: OT_CLIENT_ID });
    try {
      const tokens = await this.tokenRequest(body, 'invalid_grant');
      await this.adopt(tokens.access_token, tokens.refresh_token, tokens.expires_in);
      return tokens.access_token;
    } catch (error) {
      if (error instanceof OtAuthError && error.code === 'invalid_grant') await this.clearLocal();
      throw error;
    }
  }

  /**
   * Runs `task` with the current refresh token while holding the same lock as refresh. The task returns the rotated token (when
   * the grant succeeded, even if it later failed); it is persisted before the lock is released.
   */
  withRefreshToken<T>(task: (refreshToken: string) => Promise<{ result: T; refreshToken?: string }>): Promise<T> {
    return this.exclusive(async () => {
      await this.restore();
      if (!this.refreshToken) throw new OtAuthError('not_signed_in', 'Sign in to your Statocyst account first.');
      const { result, refreshToken } = await task(this.refreshToken);
      if (refreshToken && refreshToken !== this.refreshToken) {
        this.refreshToken = refreshToken;
        await this.persist(refreshToken);
      }
      return result;
    });
  }

  /** The refresh token was spent and refused: the family is gone, so drop the session. */
  async expireSession(): Promise<void> {
    await this.exclusive(() => this.clearLocal());
  }

  /** Revokes the refresh token at OT (best effort) and forgets everything local. */
  async signOut(): Promise<void> {
    await this.restore();
    await this.exclusive(async () => {
      const token = this.refreshToken;
      await this.clearLocal();
      if (!token) return;
      try {
        await this.deps.fetch(`${this.deps.config.oauthBase}/revoke`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token, client_id: OT_CLIENT_ID }).toString(),
        });
      } catch {
        // Already signed out locally; the server-side family expires on its own (90 days sliding).
      }
    });
  }

  private async rawTokenRequest(body: URLSearchParams): Promise<{ status: number; json: Record<string, unknown> }> {
    let response: Response;
    try {
      response = await this.deps.fetch(`${this.deps.config.oauthBase}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: body.toString(),
      });
    } catch {
      throw new OtAuthError('network', 'The Statocyst account service could not be reached.');
    }
    let json: Record<string, unknown> = {};
    try {
      const parsed = (await response.json()) as unknown;
      if (parsed && typeof parsed === 'object') json = parsed as Record<string, unknown>;
    } catch {
      json = {};
    }
    return { status: response.status, json };
  }

  private async tokenRequest(
    body: URLSearchParams,
    failure: 'exchange_failed' | 'invalid_grant',
  ): Promise<{ access_token: string; refresh_token: string; expires_in: number }> {
    const { status, json } = await this.rawTokenRequest(body);
    if (status < 200 || status >= 300) {
      if (status >= 500) throw new OtAuthError('network', 'The Statocyst account service had a problem. Try again.');
      throw new OtAuthError(failure, 'The Statocyst account service refused the request.');
    }
    const access = json['access_token'];
    const refresh = json['refresh_token'];
    if (typeof access !== 'string' || typeof refresh !== 'string') {
      throw new OtAuthError(failure, 'The Statocyst account service sent an unexpected response.');
    }
    return { access_token: access, refresh_token: refresh, expires_in: typeof json['expires_in'] === 'number' ? json['expires_in'] : 900 };
  }

  private async adopt(access: string, refresh: string, expiresIn: number): Promise<void> {
    this.accessToken = access;
    this.accessExpiresAt = this.now() + expiresIn * 1000;
    const claims = decodeClaims(access);
    this.email = claims.email ?? null;
    if (claims.sub && this.sub && claims.sub !== this.sub) this.vaultKeyCache = null;
    this.sub = claims.sub ?? this.sub;
    this.refreshToken = refresh;
    this.loaded = true;
    await this.persist(refresh);
    this.emit();
  }

  private async persist(token: string): Promise<void> {
    try {
      await this.deps.vault.set(token);
    } catch {
      // Held in memory for this run; the next launch asks the user to sign in again.
    }
  }

  private async clearLocal(): Promise<void> {
    this.accessToken = null;
    this.accessExpiresAt = 0;
    this.refreshToken = null;
    this.email = null;
    this.sub = null;
    this.vaultKeyCache = null;
    try {
      await this.deps.vault.set(null);
    } catch {
      // nothing more to do
    }
    this.emit();
  }
}
