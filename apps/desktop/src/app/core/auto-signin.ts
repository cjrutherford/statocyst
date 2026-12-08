import type { VaultKey } from './ot-auth';
import { openVault } from './vault-crypto';

/**
 * Signs a device in to a synced Jellyfin server with no password, in this order:
 *  a. token vault: decrypt the sealed token, check it with /Users/Me, then mint this device its own token through Quick
 *     Connect (initiate, authorise with the vault token, authenticate); if that fails keep the vault token as is;
 *  b. Statocyst plugin: Status, then an OT assertion for `jellyfin:<sid>` posted to /StatocystRelay/Account/SignIn;
 *  c. otherwise the server "needs sign-in".
 * Addresses are tried LAN, public, relay; the web build skips `http://` addresses (mixed content).
 * No secret is logged; the vault token only ever goes to the server it was sealed for (checked through the AAD and the
 * server's own Id).
 */

export type AddressKind = 'lan' | 'public' | 'relay';
export interface SyncAddress {
  url: string;
  kind: AddressKind;
}

export interface JellyfinIdentity {
  client: string;
  device: string;
  deviceId: string;
  version: string;
}

export interface AutoSignInDeps {
  /** Window fetch on web and Electron, native HTTP on Android and iOS (CORS does not apply there). */
  fetch: typeof fetch;
  web: boolean;
  identity: JellyfinIdentity;
  vaultKey(): Promise<VaultKey | null>;
  assertion(sid: string): Promise<string>;
  /** Stores the session natively. Resolves false when it could not be saved. */
  importSession(session: { token: string; userId: string; userName: string | null }): Promise<boolean>;
  timeoutMs?: number;
}

export type AutoSignInResult =
  | { status: 'signed-in'; method: 'quick-connect' | 'vault' | 'plugin'; base: string }
  | { status: 'needs-signin' }
  | { status: 'unreachable' };

const KIND_ORDER: Record<AddressKind, number> = { lan: 0, public: 1, relay: 2 };

/** `Id` from /System/Info/Public: lowercase, no dashes. */
export function normalizeSid(id: string | null | undefined): string | null {
  const sid = (id ?? '').toLowerCase().replace(/-/g, '');
  return /^[0-9a-f]{32}$/.test(sid) ? sid : null;
}

/** Valid http(s) addresses in LAN, public, relay order (stable inside a kind). The web build drops `http://` ones. */
export function orderAddresses(addresses: readonly SyncAddress[], web: boolean): SyncAddress[] {
  const seen = new Set<string>();
  return addresses
    .map((a, index) => ({ a, index }))
    .filter(({ a }) => {
      try {
        const url = new URL(a.url);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
        if (web && url.protocol !== 'https:') return false;
      } catch {
        return false;
      }
      const key = a.url.replace(/\/+$/, '').toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return KIND_ORDER[a.kind] !== undefined;
    })
    .sort((x, y) => KIND_ORDER[x.a.kind] - KIND_ORDER[y.a.kind] || x.index - y.index)
    .map(({ a }) => ({ url: a.url.replace(/\/+$/, ''), kind: a.kind }));
}

export function authHeader(identity: JellyfinIdentity, token?: string): string {
  const q = (v: string) => v.replace(/["\\]/g, '');
  const parts = [`Client="${q(identity.client)}"`, `Device="${q(identity.device)}"`, `DeviceId="${q(identity.deviceId)}"`, `Version="${q(identity.version)}"`];
  if (token) parts.push(`Token="${q(token)}"`);
  return `MediaBrowser ${parts.join(', ')}`;
}

async function request(deps: AutoSignInDeps, url: string, init: RequestInit = {}): Promise<Response | null> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), deps.timeoutMs ?? 8000) : null;
  try {
    return await deps.fetch(url, { ...init, signal: controller?.signal });
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function json(response: Response | null): Promise<Record<string, unknown> | null> {
  if (!response) return null;
  try {
    const parsed = (await response.json()) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The first address (in order) whose /System/Info/Public reports this server's own Id. */
export async function firstReachable(sid: string, addresses: readonly SyncAddress[], deps: AutoSignInDeps): Promise<string | null> {
  for (const address of orderAddresses(addresses, deps.web)) {
    const response = await request(deps, `${address.url}/System/Info/Public`, { headers: { accept: 'application/json' } });
    if (!response?.ok) continue;
    const body = await json(response);
    if (normalizeSid(typeof body?.['Id'] === 'string' ? body['Id'] : null) === sid) return address.url;
  }
  return null;
}

interface AuthResult {
  token: string;
  userId: string;
  userName: string | null;
}

function parseAuthResult(body: Record<string, unknown> | null): AuthResult | null {
  const user = body?.['User'] as Record<string, unknown> | undefined;
  const token = body?.['AccessToken'];
  const userId = user?.['Id'];
  if (typeof token !== 'string' || !token || typeof userId !== 'string' || !userId) return null;
  return { token, userId, userName: typeof user?.['Name'] === 'string' ? (user['Name'] as string) : null };
}

async function viaQuickConnect(base: string, vaultToken: string, userId: string, deps: AutoSignInDeps): Promise<AuthResult | null> {
  const init = await request(deps, `${base}/QuickConnect/Initiate`, {
    method: 'POST',
    headers: { authorization: authHeader(deps.identity), accept: 'application/json' },
  });
  if (!init?.ok) return null;
  const started = await json(init);
  const secret = started?.['Secret'];
  const code = started?.['Code'];
  if (typeof secret !== 'string' || typeof code !== 'string') return null;
  const authorize = await request(deps, `${base}/QuickConnect/Authorize?code=${encodeURIComponent(code)}&userId=${encodeURIComponent(userId)}`, {
    method: 'POST',
    headers: { authorization: authHeader(deps.identity, vaultToken), accept: 'application/json' },
  });
  if (!authorize?.ok) return null;
  const done = await request(deps, `${base}/Users/AuthenticateWithQuickConnect`, {
    method: 'POST',
    headers: { authorization: authHeader(deps.identity), 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ Secret: secret }),
  });
  return done?.ok ? parseAuthResult(await json(done)) : null;
}

async function pluginEnabled(base: string, deps: AutoSignInDeps): Promise<boolean> {
  const status = await request(deps, `${base}/StatocystRelay/Account/Status`, { headers: { accept: 'application/json' } });
  if (!status?.ok) return false;
  return (await json(status))?.['enabled'] === true;
}

export async function autoSignIn(
  input: { sid: string; addresses: readonly SyncAddress[]; vault: string | null },
  deps: AutoSignInDeps,
): Promise<AutoSignInResult> {
  const base = await firstReachable(input.sid, input.addresses, deps);
  if (!base) return { status: 'unreachable' };

  // a. token vault
  if (input.vault) {
    const key = await deps.vaultKey().catch(() => null);
    const opened = key ? await openVault(key, input.vault, input.sid) : null;
    if (opened) {
      const me = await request(deps, `${base}/Users/Me`, { headers: { authorization: authHeader(deps.identity, opened.token), accept: 'application/json' } });
      if (me?.ok) {
        const profile = await json(me);
        const userId = typeof profile?.['Id'] === 'string' ? (profile['Id'] as string) : opened.userId;
        const userName = typeof profile?.['Name'] === 'string' ? (profile['Name'] as string) : null;
        const minted = await viaQuickConnect(base, opened.token, userId, deps);
        if (minted && (await deps.importSession(minted))) return { status: 'signed-in', method: 'quick-connect', base };
        if (await deps.importSession({ token: opened.token, userId, userName })) return { status: 'signed-in', method: 'vault', base };
      }
    }
  }

  // b. Statocyst plugin
  if (await pluginEnabled(base, deps)) {
    let assertion: string | null = null;
    try {
      assertion = await deps.assertion(input.sid);
    } catch {
      assertion = null;
    }
    if (assertion) {
      const response = await request(deps, `${base}/StatocystRelay/Account/SignIn`, {
        method: 'POST',
        headers: { authorization: authHeader(deps.identity), 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ assertion }),
      });
      const result = response?.ok ? parseAuthResult(await json(response)) : null;
      if (result && (await deps.importSession(result))) return { status: 'signed-in', method: 'plugin', base };
    }
  }

  // c. nothing worked
  return { status: 'needs-signin' };
}

/** Background Link after a successful sign-in. Never throws; 404 (no plugin) and 403 (admin not allowed) are expected. */
export async function linkAccount(input: { sid: string; base: string; token: string }, deps: AutoSignInDeps): Promise<boolean> {
  try {
    if (!(await pluginEnabled(input.base, deps))) return false;
    const assertion = await deps.assertion(input.sid);
    const response = await request(deps, `${input.base}/StatocystRelay/Account/Link`, {
      method: 'POST',
      headers: { authorization: authHeader(deps.identity, input.token), 'content-type': 'application/json' },
      body: JSON.stringify({ assertion }),
    });
    return !!response && (response.status === 204 || response.ok);
  } catch {
    return false;
  }
}
