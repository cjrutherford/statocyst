// mTLS transport to the relay (PROTOCOL.md section 5): client certificate, normal chain and hostname
// validation, plus the pinned plugin identity (SHA-256 of the leaf SPKI).
import { X509Certificate } from 'node:crypto';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import tls, { type PeerCertificate } from 'node:tls';
import { RelayError } from './errors';
import { leafSpkiSha256, MTLS_ALPN, trustRoots, type RelayIdentity } from './pairing';

export interface TransportOptions {
  /** Extra trust root PEM (test stacks only). */
  extraCa?: string;
  lookup?: LookupFunction;
}

/**
 * checkServerIdentity that runs the standard hostname check first and then requires the leaf SPKI hash
 * to equal the stored pin. Chain validation is done by TLS itself (rejectUnauthorized stays on).
 */
export function createPinCheck(pinHex: string): (hostname: string, cert: PeerCertificate) => Error | undefined {
  const pin = Buffer.from(pinHex, 'hex');
  return (hostname, cert) => {
    const standard = tls.checkServerIdentity(hostname, cert);
    if (standard) return standard;
    let actual: Buffer;
    try {
      actual = leafSpkiSha256(new X509Certificate(cert.raw));
    } catch {
      return new RelayError('pin_mismatch', 'The relay certificate could not be read.');
    }
    if (pin.length !== 32 || !actual.equals(pin)) {
      return new RelayError('pin_mismatch', 'The relay certificate does not match the pinned identity.');
    }
    return undefined;
  };
}

export function createRelayAgent(identity: RelayIdentity, options: TransportOptions = {}): https.Agent {
  return new https.Agent({
    keepAlive: true,
    maxSockets: 8,
    minVersion: 'TLSv1.3',
    ALPNProtocols: [MTLS_ALPN],
    key: identity.keyPem,
    cert: pemOf(identity.certDer),
    ca: trustRoots(options.extraCa),
    rejectUnauthorized: true,
    checkServerIdentity: createPinCheck(identity.pluginSpkiSha256),
    lookup: options.lookup,
  });
}

export function pemOf(derBase64: string): string {
  return `-----BEGIN CERTIFICATE-----\n${(derBase64.match(/.{1,64}/g) ?? []).join('\n')}\n-----END CERTIFICATE-----\n`;
}

function toHeaders(init: RequestInit | undefined, input: RequestInfo | URL): Record<string, string> {
  const merged = new Headers(typeof input === 'object' && 'headers' in input ? input.headers : undefined);
  if (init?.headers) new Headers(init.headers).forEach((value, name) => merged.set(name, value));
  const out: Record<string, string> = {};
  merged.forEach((value, name) => {
    out[name] = value;
  });
  return out;
}

/** Some servers (the plugin behind the broker) answer 411 to a chunked POST, so always send a Content-Length. */
function withLength<T extends Record<string, unknown>>(headers: T, body: unknown): T {
  if (typeof body !== 'string' && !(body instanceof Uint8Array)) return headers;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() !== 'content-length') out[k] = v;
  out['content-length'] = typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength;
  return out as T;
}

/**
 * A fetch that only ever talks to the relay host, over the pinned mTLS agent. Redirects are never followed
 * (callers use fetchFollowingRedirects). Any other host is refused so the client certificate cannot leak.
 */
export function createRelayFetch(identity: RelayIdentity, options: TransportOptions = {}): typeof fetch {
  const agent = createRelayAgent(identity, options);
  const relayFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.protocol !== 'https:' || url.hostname !== identity.relayHost) {
      return Promise.reject(new TypeError('The relay transport only serves its own host'));
    }
    const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
    const body = init?.body;
    if (body !== undefined && body !== null && typeof body !== 'string' && !(body instanceof Uint8Array)) {
      return Promise.reject(new TypeError('The relay transport supports string and binary bodies only'));
    }
    return new Promise<Response>((resolve, reject) => {
      const request = https.request(
        {
          agent,
          protocol: 'https:',
          hostname: url.hostname,
          port: url.port || 443,
          path: `${url.pathname}${url.search}`,
          method,
          headers: withLength(toHeaders(init, input), body),
          signal: init?.signal ?? undefined,
        },
        (response) => {
          const headers = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (Array.isArray(value)) for (const v of value) headers.append(name, v);
            else if (value !== undefined) headers.set(name, value);
          }
          const status = response.statusCode ?? 502;
          const empty = method === 'HEAD' || status === 204 || status === 205 || status === 304;
          if (empty) response.resume();
          resolve(
            new Response(empty ? null : (Readable.toWeb(response) as unknown as ReadableStream), {
              status,
              statusText: response.statusMessage ?? '',
              headers,
            }),
          );
        },
      );
      request.once('error', reject);
      if (body !== undefined && body !== null) request.write(body);
      request.end();
    });
  };
  return relayFetch as typeof fetch;
}
