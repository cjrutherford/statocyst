import { relayHostsOf, type DirectShareInfo, type RelayErrorCode, type RelayResult, type RelayStatus, type ShareLink, type ShareMode, type ShareStatus, type ShareSummary } from '@statocyst/contracts';
import { RelayError } from './relay-error';

/** What the share client needs from the relay service and the Jellyfin service. */
export interface ShareDeps {
  status(): RelayStatus;
  /** Routes relay-host URLs over pinned mTLS. */
  fetch: typeof fetch;
  /** The stored server URL and decrypted Jellyfin token for a server entry, or null when signed out. */
  resolveServer(serverId: string): Promise<{ serverUrl: string; token: string } | null>;
  /** Plain HTTPS for direct shares (Jellyfin's own public address, no relay). Defaults to global fetch. */
  directFetch?: typeof fetch;
  timeoutMs?: number;
}

const MESSAGES: Partial<Record<RelayErrorCode, string>> = {
  not_paired: 'This device is not paired with a relay.',
  not_relay_server: 'This server is not reached through the paired relay.',
  missing_token: 'Sign in to the Jellyfin server again.',
  forbidden: 'The server did not allow this action.',
  sharing_disabled: 'The server admin has turned sharing off.',
  rate_limited: 'Too many share links were created. Try again later.',
  jellyfin_unavailable: 'The Jellyfin server is not responding.',
  not_found: 'That share link no longer exists.',
  bad_request: 'The relay rejected the request.',
  no_public_url: 'Set a public HTTPS address in the Statocyst plugin settings.',
  plugin_missing: 'Install or update the Statocyst plugin on this server.',
};

const PLUGIN_CODES: Record<string, RelayErrorCode> = {
  missing_token: 'missing_token',
  forbidden: 'forbidden',
  sharing_disabled: 'sharing_disabled',
  bad_request: 'bad_request',
  rate_limited: 'rate_limited',
  jellyfin_unavailable: 'jellyfin_unavailable',
  no_public_url: 'no_public_url',
};

function fail<T>(code: RelayErrorCode, message?: string): RelayResult<T> {
  return { ok: false, error: { code, message: message ?? MESSAGES[code] ?? 'The share request failed.' } };
}

const asMode = (m: unknown): ShareMode | null => (m === 'relay' || m === 'direct' ? m : null);

/** Maps a non-success plugin response to a typed failure. Never echoes the response body. */
export function mapShareHttpError(status: number, body: unknown, mode: ShareMode = 'relay'): RelayErrorCode {
  const code = typeof (body as { error?: unknown } | null)?.error === 'string' ? (body as { error: string }).error : '';
  if (PLUGIN_CODES[code]) return PLUGIN_CODES[code];
  // A 404 on the direct API (not on a share id) means the plugin is not installed or is too old.
  if (mode === 'direct' && status === 404 && code === '') return 'plugin_missing';
  if (status === 401) return 'missing_token';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 400) return 'bad_request';
  if (status === 429) return 'rate_limited';
  if (status === 502) return 'jellyfin_unavailable';
  return 'protocol_error';
}

const STATUSES: readonly ShareStatus[] = ['active', 'played', 'expired'];
const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length < 2048;

export function parseShareLink(body: unknown): ShareLink | null {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== 'object' || !str(b['id']) || !str(b['url']) || !str(b['expiresAt'])) return null;
  try {
    if (new URL(b['url']).protocol !== 'https:') return null;
  } catch {
    return null;
  }
  return { id: b['id'], url: b['url'], expiresAt: b['expiresAt'] };
}

/** The plugin sends null for a missing title or artist. */
const optStr = (v: unknown): boolean => v === null || v === undefined || typeof v === 'string';

export function parseShareList(body: unknown): ShareSummary[] | null {
  if (!Array.isArray(body) || body.length > 5000) return null;
  const out: ShareSummary[] = [];
  for (const raw of body) {
    const r = raw as Record<string, unknown> | null;
    if (!r || typeof r !== 'object') return null;
    const consumed = r['consumedAt'];
    if (
      !str(r['id']) || !str(r['itemId']) || !optStr(r['title']) || !optStr(r['artist']) ||
      !str(r['createdAt']) || !str(r['expiresAt']) ||
      !(consumed === null || consumed === undefined || str(consumed)) ||
      !STATUSES.includes(r['status'] as ShareStatus)
    ) {
      return null;
    }
    out.push({
      id: r['id'], itemId: r['itemId'], title: (r['title'] as string | null | undefined) ?? '', artist: (r['artist'] as string | null | undefined) ?? '',
      createdAt: r['createdAt'], expiresAt: r['expiresAt'], consumedAt: (consumed as string | null | undefined) ?? null,
      status: r['status'] as ShareStatus,
    });
  }
  return out;
}

export function parseDirectInfo(body: unknown): DirectShareInfo | null {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== 'object' || typeof b['enabled'] !== 'boolean') return null;
  const baseUrl = typeof b['baseUrl'] === 'string' ? b['baseUrl'] : null;
  const reason = typeof b['reason'] === 'string' ? b['reason'] : null;
  // The link recipients open must be https. The connection URL is not judged: the plugin decides the public address.
  if (b['enabled'] && !isHttps(baseUrl)) return { enabled: false, baseUrl, reason: 'insecure_public_url' };
  return { enabled: b['enabled'], baseUrl, reason };
}

function isHttps(url: string | null): boolean {
  try {
    return !!url && new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/** Sender side of relay song sharing: calls the plugin's /StatocystRelay/Shares API over the pinned relay connection. */
export class ShareClient {
  constructor(private readonly deps: ShareDeps) {}

  createShare(serverId: unknown, itemId: unknown, expiresInHours?: unknown, mode: unknown = 'relay'): Promise<RelayResult<ShareLink>> {
    const m = asMode(mode);
    if (!m) return Promise.resolve(fail('bad_request'));
    if (typeof itemId !== 'string' || !/^[0-9a-zA-Z-]{1,64}$/.test(itemId)) return Promise.resolve(fail('bad_request'));
    const body: { itemId: string; expiresInHours?: number } = { itemId };
    if (expiresInHours !== undefined && expiresInHours !== null) {
      if (typeof expiresInHours !== 'number' || !Number.isInteger(expiresInHours) || expiresInHours < 1 || expiresInHours > 720) {
        return Promise.resolve(fail('bad_request'));
      }
      body.expiresInHours = expiresInHours;
    }
    return this.call(m, serverId, 'POST', '', 201, JSON.stringify(body), parseShareLink);
  }

  listShares(serverId: unknown, mode: unknown = 'relay'): Promise<RelayResult<ShareSummary[]>> {
    const m = asMode(mode);
    return m ? this.call(m, serverId, 'GET', '', 200, undefined, parseShareList) : Promise.resolve(fail('bad_request'));
  }

  deleteShare(serverId: unknown, id: unknown, mode: unknown = 'relay'): Promise<RelayResult<null>> {
    const m = asMode(mode);
    if (!m || typeof id !== 'string' || !/^[0-9a-zA-Z_-]{1,128}$/.test(id)) return Promise.resolve(fail('bad_request'));
    return this.call(m, serverId, 'DELETE', `/${encodeURIComponent(id)}`, 204, undefined, () => null);
  }

  /** Asks the server's plugin whether direct sharing works there. Needs no relay pairing. */
  directShareInfo(serverId: unknown): Promise<RelayResult<DirectShareInfo>> {
    return this.call('direct', serverId, 'GET', '/Info', 200, undefined, parseDirectInfo);
  }

  private async call<T>(
    mode: ShareMode,
    serverId: unknown,
    method: string,
    suffix: string,
    okStatus: number,
    body: string | undefined,
    parse: (json: unknown) => T | null,
  ): Promise<RelayResult<T>> {
    if (typeof serverId !== 'string' || !serverId) return fail('bad_request');
    const direct = mode === 'direct';
    const pairedHosts = new Set(relayHostsOf(this.deps.status()).map((h) => h.relayHost));
    if (!direct && pairedHosts.size === 0) return fail('not_paired');
    const session = await this.deps.resolveServer(serverId);
    if (!session) return fail('missing_token');
    let base: URL;
    try {
      base = new URL(session.serverUrl);
    } catch {
      return fail('not_relay_server');
    }
    // Direct: the stored server URL may be http, LAN or .local; the plugin reports the public https address links use.
    if (direct ? base.protocol !== 'https:' && base.protocol !== 'http:' : base.protocol !== 'https:' || !pairedHosts.has(base.hostname.toLowerCase())) return fail('not_relay_server');
    // Direct: Jellyfin may sit under a base path, so keep it. Relay: the relay host is always the origin.
    const root = direct ? `${base.origin}${base.pathname.replace(/\/+$/, '')}/StatocystRelay/DirectShares` : `${base.origin}/StatocystRelay/Shares`;
    const url = `${root}${suffix}`;
    const doFetch = direct ? (this.deps.directFetch ?? fetch) : this.deps.fetch;
    try {
      const response = await doFetch(url, {
        method,
        headers: {
          'X-Emby-Token': session.token,
          accept: 'application/json',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body,
        ...(direct ? { redirect: 'error' as const } : {}),
        signal: AbortSignal.timeout(this.deps.timeoutMs ?? 20_000),
      });
      let json: unknown = null;
      const text = await response.text();
      if (text) {
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      }
      if (response.status !== okStatus) return fail(mapShareHttpError(response.status, json, mode));
      const value = parse(json);
      return value === null && okStatus !== 204 ? fail('protocol_error', 'The relay sent an unexpected response.') : { ok: true, value: value as T };
    } catch (error) {
      if (error instanceof RelayError) return fail(error.code, error.message);
      const name = (error as { name?: string } | null)?.name;
      if (name === 'TimeoutError' || name === 'AbortError') return fail('timeout', 'The relay took too long to answer.');
      return fail('unreachable', 'The relay could not be reached.');
    }
  }
}
