import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { ClientIdentity } from '@statocyst/jellyfin-client';
import {
  checkHttpUrl,
  isAlwaysBlockedAddress,
  isPrivateAddress,
} from '@statocyst/podcast-core';

export type RemoteFetchErrorCode =
  | 'BLOCKED'
  | 'UNREACHABLE'
  | 'TIMEOUT'
  | 'TOO_MANY_REDIRECTS'
  | 'HTTP_ERROR';

export class RemoteFetchError extends Error {
  constructor(
    readonly code: RemoteFetchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RemoteFetchError';
  }
}

/** Async check that throws RemoteFetchError when a URL must not be fetched. */
export type UrlGuard = (url: string) => Promise<void>;

export interface PublicUrlGuardOptions {
  allowLocalNetwork: () => boolean;
  lookupImpl?: typeof lookup;
}

/**
 * Rejects non-HTTP(S) URLs and URLs whose host is (or resolves to) a private,
 * loopback or link-local address. Link-local/metadata/multicast stay blocked
 * even when local network access is enabled.
 */
export async function assertPublicUrl(
  url: string,
  options: { allowLocalNetwork: boolean; lookupImpl?: typeof lookup },
): Promise<void> {
  const allowLocal = options.allowLocalNetwork;
  const checked = checkHttpUrl(url, { allowLocalNetwork: allowLocal });
  if (!checked.ok) throw new RemoteFetchError('BLOCKED', checked.message);
  const host = checked.url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    if (isAlwaysBlockedAddress(host) || (!allowLocal && isPrivateAddress(host))) {
      throw new RemoteFetchError('BLOCKED', 'Private or link-local addresses are not allowed');
    }
    return;
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await (options.lookupImpl ?? lookup)(host, { all: true, verbatim: true });
  } catch {
    throw new RemoteFetchError('UNREACHABLE', 'The host could not be resolved');
  }
  if (addresses.length === 0) {
    throw new RemoteFetchError('UNREACHABLE', 'The host did not resolve');
  }
  for (const entry of addresses) {
    if (isAlwaysBlockedAddress(entry.address) || (!allowLocal && isPrivateAddress(entry.address))) {
      throw new RemoteFetchError(
        'BLOCKED',
        'The host resolves to a private or link-local address',
      );
    }
  }
}

export function createPublicUrlGuard(options: PublicUrlGuardOptions): UrlGuard {
  return (url) =>
    assertPublicUrl(url, {
      allowLocalNetwork: options.allowLocalNetwork(),
      lookupImpl: options.lookupImpl,
    });
}

export function remoteAuthorization(identity: ClientIdentity | undefined, token: string): string {
  const client = identity?.client ?? 'Statocyst';
  const device = identity?.device ?? 'Statocyst';
  const deviceId = identity?.deviceId ?? 'statocyst-protocol';
  const version = identity?.version ?? '0.1.0';
  return `MediaBrowser Client="${client}", Device="${device}", DeviceId="${deviceId}", Version="${version}", Token="${token}"`;
}

export const DEFAULT_MAX_REDIRECTS = 5;
export const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;

export interface FollowRedirectsOptions {
  method?: string;
  headers?: Record<string, string>;
  maxRedirects?: number;
  /** Time allowed until response headers arrive (per hop). */
  connectTimeoutMs?: number;
  /** Aborts the request and, afterwards, the response body. */
  signal?: AbortSignal;
  /** Checked before every hop, including the first. Omit for trusted targets. */
  guard?: UrlGuard;
  fetchImpl?: typeof fetch;
}

export interface FollowedResponse {
  response: Response;
  finalUrl: string;
}

function dropAuthorization(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== 'authorization') out[name] = value;
  }
  return out;
}

/**
 * Fetches a URL following redirects manually so that credentials never leave
 * the original origin and every hop passes the optional address guard.
 */
export async function fetchFollowingRedirects(
  url: string,
  options: FollowRedirectsOptions = {},
): Promise<FollowedResponse> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  let headers = { ...(options.headers ?? {}) };
  let current = url;
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    throw new RemoteFetchError('BLOCKED', 'The URL is not valid');
  }
  let credentialsDropped = false;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (options.guard) await options.guard(current);
    const controller = new AbortController();
    const outer = options.signal;
    const onOuterAbort = () => controller.abort(outer?.reason);
    if (outer) {
      if (outer.aborted) controller.abort(outer.reason);
      else outer.addEventListener('abort', onOuterAbort, { once: true });
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, connectTimeoutMs);
    let response: Response;
    try {
      response = await fetchImpl(current, {
        method: options.method ?? 'GET',
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (error) {
      outer?.removeEventListener('abort', onOuterAbort);
      if (timedOut) throw new RemoteFetchError('TIMEOUT', 'The source did not respond in time');
      if (error instanceof Error && error.name === 'AbortError') throw error;
      throw new RemoteFetchError('UNREACHABLE', 'The source did not respond');
    } finally {
      clearTimeout(timer);
    }

    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel().catch(() => undefined);
      outer?.removeEventListener('abort', onOuterAbort);
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        throw new RemoteFetchError('HTTP_ERROR', 'The source returned an invalid redirect');
      }
      if (!credentialsDropped && next.origin !== origin) {
        headers = dropAuthorization(headers);
        credentialsDropped = true;
      }
      current = next.toString();
      continue;
    }
    return { response, finalUrl: current };
  }
  throw new RemoteFetchError('TOO_MANY_REDIRECTS', 'The source redirected too many times');
}
