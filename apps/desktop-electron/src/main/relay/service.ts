import { readFileSync } from 'node:fs';
import { lookup as dnsLookup } from 'node:dns';
import type { LookupFunction } from 'node:net';
import { OT_DEFAULT_OAUTH_BASE, type RelayHostStatus, type RelayOtPairResult, type RelayResult, type RelayStatus } from '@statocyst/contracts';
import { RelayError } from './errors';
import { normalizeRelayHost, pairWithRelay, type PairOptions, type RelayIdentity } from './pairing';
import { OtPairError, pairWithRelayOt } from './ot-pairing';
import type { RelayStore } from './store';
import { createRelayFetch, type TransportOptions } from './transport';

export interface RelayLogger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
}

export interface RelayServiceOptions {
  store: RelayStore;
  logger?: RelayLogger;
  /** Extra trust root and resolver for test stacks; see devOverrides. */
  overrides?: TransportOptions & { port?: number };
  /** Platform fetch used for every non-relay host. */
  baseFetch?: typeof fetch;
  /** Statocyst account (OT) OAuth base. Defaults to the production endpoint. */
  oauthBase?: string;
}

const EMPTY: RelayStatus = {
  hosts: [],
  paired: false,
  relayHost: null,
  deviceId: null,
  deviceName: null,
  pluginSpkiSha256: null,
  pairedAt: null,
  certNotAfter: null,
};

const toHost = (identity: RelayIdentity): RelayHostStatus => ({
  relayHost: identity.relayHost,
  deviceId: identity.deviceId,
  deviceName: identity.deviceName,
  pluginSpkiSha256: identity.pluginSpkiSha256,
  pairedAt: identity.pairedAt,
  certNotAfter: identity.certNotAfter,
});

/** Identities are ordered most recently paired first; the deprecated top-level fields mirror the first. */
export function toStatus(identities: readonly RelayIdentity[]): RelayStatus {
  const [first] = identities;
  if (!first) return EMPTY;
  return { hosts: identities.map(toHost), paired: true, ...toHost(first) };
}

/**
 * Test-stack overrides, honored only in non-packaged builds:
 *  STATOCYST_RELAY_EXTRA_CA   path to a PEM root added to the system roots (a Pebble ACME root)
 *  STATOCYST_RELAY_RESOLVE    `host=ip` pairs, comma separated, for tunnel hosts that are not in DNS
 */
export function devOverrides(
  env: NodeJS.ProcessEnv,
  packaged: boolean,
): TransportOptions & { port?: number } {
  if (packaged) return {};
  const out: TransportOptions & { port?: number } = {};
  const caPath = env['STATOCYST_RELAY_EXTRA_CA'];
  if (caPath) out.extraCa = readFileSync(caPath, 'utf8');
  const resolve = env['STATOCYST_RELAY_RESOLVE'];
  if (resolve) {
    const map = new Map(
      resolve
        .split(',')
        .map((pair) => pair.split('=') as [string, string])
        .filter(([host, ip]) => host && ip),
    );
    out.lookup = ((hostname, options, callback) => {
      const ip = map.get(hostname);
      if (!ip) return dnsLookup(hostname, options, callback);
      const family = ip.includes(':') ? 6 : 4;
      if (options && (options as { all?: boolean }).all) {
        (callback as unknown as (e: null, a: Array<{ address: string; family: number }>) => void)(null, [{ address: ip, family }]);
      } else {
        callback(null, ip, family);
      }
      return undefined;
    }) as LookupFunction;
  }
  return out;
}

/** Owns the paired identities (one per relay host) and a pinned mTLS transport for each. */
export class RelayService {
  private identities: RelayIdentity[] = [];
  private relayFetches = new Map<string, typeof fetch>();
  private readonly baseFetch: typeof fetch;
  /** Routes each relay-host request through that host's pinned agent and everything else through the base fetch. */
  readonly fetch: typeof fetch;

  constructor(private readonly options: RelayServiceOptions) {
    this.baseFetch = options.baseFetch ?? ((...args) => fetch(...args));
    this.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const relay = this.fetchFor(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      return (relay ?? this.baseFetch)(input, init);
    }) as typeof fetch;
  }

  async init(): Promise<void> {
    this.apply(await this.options.store.load());
  }

  private apply(identities: RelayIdentity[]): void {
    this.identities = identities;
    this.relayFetches = new Map(identities.map((i) => [i.relayHost, createRelayFetch(i, this.options.overrides)]));
  }

  /** The identities with `identity` added or replacing its host's entry, first. */
  private with(identity: RelayIdentity): RelayIdentity[] {
    return [identity, ...this.identities.filter((i) => i.relayHost !== identity.relayHost)];
  }

  status(): RelayStatus {
    return toStatus(this.identities);
  }

  /** The pinned relay fetch when `url` addresses a paired relay host, otherwise null. */
  fetchFor(url: string): typeof fetch | null {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' ? (this.relayFetches.get(parsed.hostname.toLowerCase()) ?? null) : null;
    } catch {
      return null;
    }
  }

  private pairing = false;

  async pair(host: string, code: string, deviceName: string): Promise<RelayResult<RelayStatus>> {
    if (this.pairing) {
      return { ok: false, error: { code: 'invalid_input', message: 'A pairing is already in progress.' } };
    }
    this.pairing = true;
    try {
      if (!(await this.options.store.canSave())) {
        throw new RelayError('storage_unavailable', 'No secure credential storage is available, so the pairing cannot be saved.');
      }
      const pairOptions: PairOptions = {
        host,
        code,
        deviceName,
        port: this.options.overrides?.port,
        extraCa: this.options.overrides?.extraCa,
        lookup: this.options.overrides?.lookup,
      };
      // Re-pairing the same relay must prove the identity this device already trusts.
      const existing = this.identities.find((i) => i.relayHost === normalizeRelayHost(host));
      if (existing) pairOptions.expectPin = Buffer.from(existing.pluginSpkiSha256, 'hex');
      const identity = await pairWithRelay(pairOptions);
      const next = this.with(identity);
      await this.options.store.save(next);
      this.apply(next);
      this.options.logger?.info('relay.paired', { host: identity.relayHost, deviceId: identity.deviceId });
      return { ok: true, value: this.status() };
    } catch (error) {
      const failure =
        error instanceof RelayError ? error : new RelayError('internal_error', 'Pairing failed unexpectedly.');
      this.options.logger?.warn('relay.pair.failed', { code: failure.code });
      return { ok: false, error: { code: failure.code, message: failure.message } };
    } finally {
      this.pairing = false;
    }
  }

  /**
   * Pairs through the signed-in Statocyst account. The caller (the renderer's single-flight lock) passes the refresh token in and
   * persists the rotated one that comes back, including on failure after the grant succeeded.
   */
  async pairOt(host: string, connectorId: string, refreshToken: string, deviceName: string): Promise<RelayOtPairResult> {
    if (this.pairing) {
      return { ok: false, error: { code: 'invalid_input', message: 'A pairing is already in progress.' } };
    }
    this.pairing = true;
    let rotated: string | undefined;
    try {
      if (!(await this.options.store.canSave())) {
        throw new RelayError('storage_unavailable', 'No secure credential storage is available, so the pairing cannot be saved.');
      }
      const existing = this.identities.find((i) => i.relayHost === normalizeRelayHost(host));
      const outcome = await pairWithRelayOt({
        host,
        connectorId,
        refreshToken,
        deviceName,
        oauthBase: this.options.oauthBase ?? OT_DEFAULT_OAUTH_BASE,
        port: this.options.overrides?.port,
        extraCa: this.options.overrides?.extraCa,
        lookup: this.options.overrides?.lookup,
        expectPin: existing ? Buffer.from(existing.pluginSpkiSha256, 'hex') : undefined,
      });
      rotated = outcome.refreshToken;
      const next = this.with(outcome.identity);
      await this.options.store.save(next);
      this.apply(next);
      this.options.logger?.info('relay.paired', { host: outcome.identity.relayHost, deviceId: outcome.identity.deviceId, mode: 'ot' });
      return { ok: true, value: this.status(), refreshToken: rotated };
    } catch (error) {
      if (error instanceof OtPairError && error.refreshToken) rotated = error.refreshToken;
      const failure = error instanceof RelayError ? error : new RelayError('internal_error', 'Pairing failed unexpectedly.');
      this.options.logger?.warn('relay.pair.failed', { code: failure.code, mode: 'ot' });
      return { ok: false, error: { code: failure.code, message: failure.message }, ...(rotated ? { refreshToken: rotated } : {}) };
    } finally {
      this.pairing = false;
    }
  }

  /**
   * Removes the pairing for `host`, or every pairing when no host is given (the single-identity behavior callers
   * relied on before multi-host support). An unknown host is a no-op.
   */
  async unpair(host?: string): Promise<RelayStatus> {
    let next: RelayIdentity[] = [];
    if (host !== undefined) {
      let key: string;
      try {
        key = normalizeRelayHost(host);
      } catch {
        return this.status();
      }
      next = this.identities.filter((i) => i.relayHost !== key);
      if (next.length === this.identities.length) return this.status();
    }
    await this.options.store.save(next);
    this.apply(next);
    this.options.logger?.info('relay.unpaired', host !== undefined ? { host } : undefined);
    return this.status();
  }
}
