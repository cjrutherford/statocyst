import type { JellyfinResult, JellyfinServerView, RelayBridge, RelayStatus } from '@statocyst/contracts';
import { OtAuthError } from './ot-auth';
import { relayFailure } from './relay-messages';

/**
 * After sign-in: list the account's relay connectors and set each one up. The access token goes only to the relay's
 * `/v1/me/connectors` API. Pairing never uses it: the native pairing code spends the refresh token at OT for an assertion that is
 * bound to the TLS session with the plugin, so a hostile relay cannot reuse anything it sees.
 */

export interface RelayConnector {
  id: string;
  name: string;
  tunnel_url: string;
  online?: boolean;
  subscription_active?: boolean;
}

export interface AuthPort {
  getAccessToken(): Promise<string>;
  refresh(): Promise<string>;
  invalidateAccessToken(): void;
  withRefreshToken<T>(task: (refreshToken: string) => Promise<{ result: T; refreshToken?: string }>): Promise<T>;
  expireSession(): Promise<void>;
}

export class ConnectorsError extends Error {
  constructor(readonly code: 'unauthorized' | 'network' | 'bad_response', message: string) {
    super(message);
  }
}

/** `GET {apiBase}/v1/me/connectors`. A 401 refreshes the access token once and retries once. */
export async function fetchConnectors(deps: { fetch: typeof fetch; apiBase: string; auth: Pick<AuthPort, 'getAccessToken' | 'refresh' | 'invalidateAccessToken'> }): Promise<RelayConnector[]> {
  const call = async (token: string): Promise<Response> => {
    try {
      return await deps.fetch(`${deps.apiBase}/v1/me/connectors`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
    } catch {
      throw new ConnectorsError('network', 'The relay could not be reached.');
    }
  };
  let response = await call(await deps.auth.getAccessToken());
  if (response.status === 401) {
    deps.auth.invalidateAccessToken();
    response = await call(await deps.auth.refresh());
  }
  if (response.status === 401) throw new ConnectorsError('unauthorized', 'The relay did not accept your Statocyst account.');
  if (!response.ok) throw new ConnectorsError('network', 'The relay had a problem. Try again shortly.');
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new ConnectorsError('bad_response', 'The relay sent an unreadable response.');
  }
  const list = (body as { connectors?: unknown })?.connectors;
  if (!Array.isArray(list)) throw new ConnectorsError('bad_response', 'The relay sent an unexpected response.');
  return list.flatMap((item): RelayConnector[] => {
    if (typeof item !== 'object' || item === null) return [];
    const c = item as Record<string, unknown>;
    if (typeof c['id'] !== 'string' || typeof c['tunnel_url'] !== 'string') return [];
    return [{ id: c['id'], name: typeof c['name'] === 'string' ? c['name'] : c['id'], tunnel_url: c['tunnel_url'], online: c['online'] === true, subscription_active: c['subscription_active'] === true }];
  });
}

/**
 * The relay is untrusted, so a tunnel URL is accepted only when it is `https://<id>.tunnel.<relay host>`: the connector id from
 * the same record under the tunnel zone of the relay this app is configured for. Returns the hostname, or null.
 */
export function tunnelHost(connector: RelayConnector, apiBase: string): string | null {
  try {
    const url = new URL(connector.tunnel_url);
    const relay = new URL(apiBase).hostname.toLowerCase();
    const host = url.hostname.toLowerCase();
    const ok =
      url.protocol === 'https:' &&
      !url.port &&
      !url.username &&
      (url.pathname === '/' || url.pathname === '') &&
      /^[a-z0-9]{4,32}$/.test(connector.id.toLowerCase()) &&
      host === `${connector.id.toLowerCase()}.tunnel.${relay}`;
    return ok ? host : null;
  } catch {
    return null;
  }
}

export type SetupStatus = 'pending' | 'working' | 'paired' | 'needs-manual' | 'skipped' | 'error';

export interface SetupResult {
  connectorId: string;
  name: string;
  host: string | null;
  status: SetupStatus;
  message: string;
}

export interface SetupDeps {
  fetch: typeof fetch;
  apiBase: string;
  auth: AuthPort;
  servers(): readonly JellyfinServerView[];
  addServer(url: string): Promise<JellyfinResult<JellyfinServerView>>;
  relay?: Pick<RelayBridge, 'status' | 'pairOt'>;
  deviceName(): string;
  onProgress?(results: readonly SetupResult[]): void;
}

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
};

/** Runs the whole after-sign-in flow and reports per connector. Never throws for a per-server failure. */
export async function runAccountSetup(deps: SetupDeps): Promise<SetupResult[]> {
  const connectors = await fetchConnectors({ fetch: deps.fetch, apiBase: deps.apiBase, auth: deps.auth });
  const results: SetupResult[] = connectors.map((c) => ({ connectorId: c.id, name: c.name, host: tunnelHost(c, deps.apiBase), status: 'pending', message: 'Waiting' }));
  const publish = () => deps.onProgress?.(results.map((r) => ({ ...r })));
  publish();

  for (let i = 0; i < connectors.length; i++) {
    const connector = connectors[i];
    const result = results[i];
    const set = (status: SetupStatus, message: string) => {
      result.status = status;
      result.message = message;
      publish();
    };
    if (!result.host) {
      set('error', 'The relay returned an address that is not one of its tunnels, so it was ignored.');
      continue;
    }
    const host = result.host;
    const inList = deps.servers().some((s) => hostOf(s.url) === host);
    set('working', 'Setting up…');
    const url = `https://${host}`;

    if (!deps.relay?.pairOt) {
      // Web and iOS: this host cannot do OT pairing yet. Add the server (reachable only once paired) and point at the manual flow.
      // TODO(ot-contract E, iOS): implement OT pairing in RelayCore (Pake.swift neighbours); see docs/linked-accounts-plan.md.
      if (!inList) await deps.addServer(url);
      set('needs-manual', 'Pair this server with the code from the Jellyfin plugin (Settings > Jellyfin > Statocyst Relay).');
      continue;
    }

    const current: RelayStatus = await deps.relay.status().catch(() => ({ paired: false } as RelayStatus));
    if (inList && current.paired && current.relayHost?.toLowerCase() === host) {
      set('skipped', 'Already in your server list and paired.');
      continue;
    }
    if (current.paired && current.relayHost && current.relayHost.toLowerCase() !== host) {
      set('needs-manual', `This device is already paired with ${current.relayHost}. Only one relayed server can be paired at a time; unpair it first to pair this one.`);
      continue;
    }

    const pairOt = deps.relay.pairOt.bind(deps.relay);
    let outcome;
    try {
      outcome = await deps.auth.withRefreshToken(async (refreshToken) => {
        const r = await pairOt(host, connector.id, refreshToken, deps.deviceName());
        return { result: r, refreshToken: r.refreshToken };
      });
    } catch (error) {
      if (error instanceof OtAuthError) {
        set('error', error.code === 'not_signed_in' ? 'Sign in to your Statocyst account first.' : error.message);
      } else {
        set('needs-manual', 'Pairing failed unexpectedly. Pair with the code from the Jellyfin plugin instead.');
      }
      continue;
    }
    if (!outcome.ok) {
      if (outcome.error.code === 'ot_grant_failed') await deps.auth.expireSession();
      const failure = relayFailure(outcome.error.code);
      set('needs-manual', `${failure.title}. ${failure.hint}`);
      continue;
    }
    if (inList) {
      set('paired', 'Already in your server list; now paired. Sign in to Jellyfin on this server to finish.');
      continue;
    }
    const added = await deps.addServer(url);
    if (!added.ok) {
      set('error', `Paired, but the server could not be added: ${added.error.message}`);
      continue;
    }
    set('paired', 'Paired. Sign in to Jellyfin on this server to finish.');
  }
  return results;
}
