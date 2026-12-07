import { readFileSync } from 'node:fs';
import { lookup as dnsLookup } from 'node:dns';
import type { LookupFunction } from 'node:net';
import { OT_DEFAULT_OAUTH_BASE, type RelayOtPairResult, type RelayResult, type RelayStatus } from '@statocyst/contracts';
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
  paired: false,
  relayHost: null,
  deviceId: null,
  deviceName: null,
  pluginSpkiSha256: null,
  pairedAt: null,
  certNotAfter: null,
};

export function toStatus(identity: RelayIdentity | null): RelayStatus {
  if (!identity) return EMPTY;
  return {
    paired: true,
    relayHost: identity.relayHost,
    deviceId: identity.deviceId,
    deviceName: identity.deviceName,
    pluginSpkiSha256: identity.pluginSpkiSha256,
    pairedAt: identity.pairedAt,
    certNotAfter: identity.certNotAfter,
  };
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

/** Owns the paired identity and the pinned mTLS transport. */
export class RelayService {
  private identity: RelayIdentity | null = null;
  private relayFetch: typeof fetch | null = null;
  private readonly baseFetch: typeof fetch;
  /** Routes relay-host requests through the pinned agent and everything else through the base fetch. */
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

  private apply(identity: RelayIdentity | null): void {
    this.identity = identity;
    this.relayFetch = identity ? createRelayFetch(identity, this.options.overrides) : null;
  }

  status(): RelayStatus {
    return toStatus(this.identity);
  }

  /** The relay fetch when `url` addresses the paired relay host, otherwise null. */
  fetchFor(url: string): typeof fetch | null {
    if (!this.identity || !this.relayFetch) return null;
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' && parsed.hostname === this.identity.relayHost ? this.relayFetch : null;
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
      const existing = this.identity;
      if (existing && existing.relayHost === normalizeRelayHost(host)) {
        pairOptions.expectPin = Buffer.from(existing.pluginSpkiSha256, 'hex');
      }
      const identity = await pairWithRelay(pairOptions);
      await this.options.store.save(identity);
      this.apply(identity);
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
      const existing = this.identity;
      const outcome = await pairWithRelayOt({
        host,
        connectorId,
        refreshToken,
        deviceName,
        oauthBase: this.options.oauthBase ?? OT_DEFAULT_OAUTH_BASE,
        port: this.options.overrides?.port,
        extraCa: this.options.overrides?.extraCa,
        lookup: this.options.overrides?.lookup,
        expectPin: existing && existing.relayHost === normalizeRelayHost(host) ? Buffer.from(existing.pluginSpkiSha256, 'hex') : undefined,
      });
      rotated = outcome.refreshToken;
      await this.options.store.save(outcome.identity);
      this.apply(outcome.identity);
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

  async unpair(): Promise<RelayStatus> {
    await this.options.store.clear();
    this.apply(null);
    this.options.logger?.info('relay.unpaired');
    return this.status();
  }
}
