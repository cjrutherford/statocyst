// Device pairing over TLS ALPN `statocyst-pair/1` (PROTOCOL.md sections 1 to 4).
import { createHash, X509Certificate, type KeyObject } from 'node:crypto';
import type { LookupFunction } from 'node:net';
import tls from 'node:tls';
import { CpaceError, Initiator } from './cpace';
import { generateDeviceKey, makeCsr, spkiSha256 } from './csr';
import { RelayError } from './errors';
import { FrameConnection, MAX_ENROLL_FRAME, MAX_HANDSHAKE_FRAME } from './frames';

export const PAIR_ALPN = 'statocyst-pair/1';
export const MTLS_ALPN = 'http/1.1';
export const PAIRING_TIMEOUT_MS = 30_000;

const CROCKFORD = /^[0-9A-HJKMNP-TV-Z]{10}$/;

/** Everything needed to authenticate to the relay again. */
export interface RelayIdentity {
  relayHost: string;
  deviceId: string;
  deviceName: string;
  /** PKCS#8 PEM of the device private key. */
  keyPem: string;
  /** Base64 DER of the device certificate. */
  certDer: string;
  /** Base64 DER of the device CA. Informational only; never a trust root for the server. */
  caCertDer: string;
  /** Hex SHA-256 of the plugin identity SPKI (the pin). */
  pluginSpkiSha256: string;
  pairedAt: string;
  certNotAfter: string;
}

export interface PairOptions {
  host: string;
  code: string;
  deviceName: string;
  port?: number;
  /** Extra trust root PEM, in addition to the system roots (test stacks only). */
  extraCa?: string;
  /** Custom resolver, for test stacks whose tunnel host is not in DNS. */
  lookup?: LookupFunction;
  /** Abort when the plugin presents a different identity than one already pinned. */
  expectPin?: Buffer;
  timeoutMs?: number;
}

/** Upper-cases, drops `-` and spaces, maps O to 0 and I/L to 1; returns lookup (4) and secret (6). */
export function normalizePairingCode(input: string): { lookup: string; secret: string } {
  const normalized = String(input ?? '')
    .toUpperCase()
    .replace(/[-\s]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (!CROCKFORD.test(normalized)) {
    throw new RelayError('invalid_input', 'The pairing code is 10 characters, like K7QD-M2X9PW.');
  }
  return { lookup: normalized.slice(0, 4), secret: normalized.slice(4) };
}

/** Accepts `host`, `https://host/` and rejects IP literals, ports and paths. */
export function normalizeRelayHost(input: string): string {
  const host = String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https:\/\//, '')
    .replace(/\/+$/, '');
  const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
  if (host.length > 253 || !new RegExp(`^${label}(?:\\.${label})+$`).test(host) || /^[0-9.]+$/.test(host)) {
    throw new RelayError('invalid_input', 'Enter the relay hostname, like abcde12345.tunnel.example.net.');
  }
  return host;
}

export const sidFor = (lookup: string): Buffer =>
  createHash('sha256')
    .update(Buffer.concat([Buffer.from('statocyst-relay/pair/sid/v1'), Buffer.from(lookup)]))
    .digest()
    .subarray(0, 16);

/** RFC 9266 tls-exporter channel binding. */
export const channelBinding = (socket: tls.TLSSocket): Buffer =>
  socket.exportKeyingMaterial(32, 'EXPORTER-Channel-Binding', Buffer.alloc(0));

export const leafSpkiSha256 = (cert: X509Certificate): Buffer =>
  createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest();

export function trustRoots(extraCa?: string): string[] {
  return extraCa ? [...tls.rootCertificates, extraCa] : [...tls.rootCertificates];
}

export function mapSocketError(error: Error & { code?: string }): RelayError {
  const code = error.code ?? '';
  if (['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'ECONNRESET', 'EPIPE'].includes(code)) {
    return new RelayError('unreachable', 'The relay could not be reached.');
  }
  if (/CERT|HOSTNAME|ERR_TLS|ERR_SSL|UNABLE_TO|SELF_SIGNED|DEPTH_ZERO|EPROTO/.test(code) || /certificate|tls|ssl|alert/i.test(error.message)) {
    return new RelayError('tls_failed', 'The relay certificate or TLS handshake was rejected.');
  }
  return new RelayError('protocol_error', 'The relay closed the connection unexpectedly.');
}

export const STATUS_ERRORS: Record<number, RelayError> = {
  1: new RelayError('wrong_code', 'The pairing code is wrong.'),
  2: new RelayError('code_refused', 'The pairing code was refused: it is locked, already used or expired.'),
  3: new RelayError('protocol_error', 'The relay reported a protocol error.'),
};

const ENROLL_ERRORS = new Set(['bad_request', 'csr_invalid', 'csr_key_unsupported', 'csr_key_mismatch']);

export function connectPairing(host: string, port: number, options: PairOptions): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host,
      port,
      servername: host,
      minVersion: 'TLSv1.3',
      ALPNProtocols: [PAIR_ALPN],
      ca: trustRoots(options.extraCa),
      lookup: options.lookup,
    });
    socket.once('secureConnect', () => {
      if (socket.alpnProtocol !== PAIR_ALPN) {
        socket.destroy();
        reject(new RelayError('protocol_error', 'The relay did not accept the pairing protocol.'));
        return;
      }
      socket.on('error', () => undefined); // later errors surface through the frame reader
      resolve(socket);
    });
    socket.once('error', (error) => reject(mapSocketError(error)));
  });
}

/** Pairs this device with the relay. Throws RelayError. */
export async function pairWithRelay(options: PairOptions): Promise<RelayIdentity> {
  const host = normalizeRelayHost(options.host);
  const { lookup, secret } = normalizePairingCode(options.code);
  const name = String(options.deviceName ?? '').trim();
  if (name.length < 1 || name.length > 64) {
    throw new RelayError('invalid_input', 'The device name must be 1 to 64 characters.');
  }
  const keys = generateDeviceKey();
  const socket = await connectPairing(host, options.port ?? 443, options);
  const timer = setTimeout(
    () => socket.destroy(new RelayError('timeout', 'Pairing took too long.')),
    options.timeoutMs ?? PAIRING_TIMEOUT_MS,
  );
  try {
    return await runExchange(socket, host, secret, lookup, name, keys, options.expectPin);
  } catch (error) {
    if (error instanceof RelayError) throw error;
    if (error instanceof CpaceError) {
      throw error.kind === 'identity'
        ? new RelayError('pin_mismatch', 'The relay identity does not match the one this device trusts.')
        : new RelayError(
            'wrong_code',
            'The pairing code is wrong, or the connection is being intercepted.',
          );
    }
    throw mapSocketError(error as Error);
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}

async function runExchange(
  socket: tls.TLSSocket,
  host: string,
  secret: string,
  lookup: string,
  deviceName: string,
  keys: { privateKey: KeyObject; publicKey: KeyObject },
  expectPin?: Buffer,
): Promise<RelayIdentity> {
  const conn = new FrameConnection(socket);
  const leaf = new X509Certificate(socket.getPeerCertificate().raw);
  const initiator = new Initiator({
    prs: secret,
    cb: channelBinding(socket),
    sid: sidFor(lookup),
    deviceFp: spkiSha256(keys.publicKey),
    expectPlugin: expectPin,
  });
  conn.send(initiator.msg1());

  const m2 = await conn.frame(MAX_HANDSHAKE_FRAME);
  if (m2[0] === 4) throw STATUS_ERRORS[m2[1] as number] ?? STATUS_ERRORS[3];
  // Throws (and sends nothing) when Tb does not verify or the identity is not the pinned one.
  const { msg3, pin } = initiator.onMsg2(m2);
  if (!leafSpkiSha256(leaf).equals(pin)) {
    throw new RelayError('pin_mismatch', 'The relay certificate does not belong to the plugin that answered the code.');
  }
  conn.send(msg3);

  const m4 = await conn.frame(MAX_HANDSHAKE_FRAME);
  if (m4[0] !== 4 || m4.length !== 2) throw STATUS_ERRORS[3];
  if (m4[1] !== 0) throw STATUS_ERRORS[m4[1] as number] ?? STATUS_ERRORS[3];

  conn.send(Buffer.concat([Buffer.from([5]), enrolmentJson(keys, deviceName)]));
  return readEnrolment(conn, host, deviceName, keys, pin);
}

/** The enrolment data every pairing mode sends: `{"name", "csr"}` (PROTOCOL.md message 5 body). */
export function enrolmentJson(keys: { privateKey: KeyObject; publicKey: KeyObject }, deviceName: string): Buffer {
  const csr = makeCsr(keys, deviceName);
  return Buffer.from(JSON.stringify({ name: deviceName, csr: csr.toString('base64') }));
}

/** Reads the plugin's answer to enrolment (message 6 or 7), checks it against `pin`, and builds the stored identity. */
export async function readEnrolment(
  conn: FrameConnection,
  host: string,
  deviceName: string,
  keys: { privateKey: KeyObject; publicKey: KeyObject },
  pin: Buffer,
  otMode = false,
): Promise<RelayIdentity> {
  const m = await conn.frame(MAX_ENROLL_FRAME);
  // PROTOCOL.md section 9: a plugin without OT support answers `04|03` to the 0x10 request.
  if (otMode && m[0] === 4) {
    throw new RelayError('ot_rejected', 'This server\'s Statocyst plugin does not support account pairing yet.');
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(m.subarray(1).toString('utf8')) as Record<string, unknown>;
  } catch {
    throw STATUS_ERRORS[3];
  }
  if (m[0] === 7) {
    const code = String(body['code'] ?? '');
    throw new RelayError(
      otMode && code.startsWith('ot_') ? 'ot_rejected' : ENROLL_ERRORS.has(code) ? (code as 'bad_request') : 'protocol_error',
      `The relay refused enrolment${typeof body['message'] === 'string' ? `: ${body['message']}` : '.'}`,
    );
  }
  if (m[0] !== 6) throw STATUS_ERRORS[3];

  const deviceId = String(body['deviceId'] ?? '');
  const certDer = String(body['deviceCert'] ?? '');
  const caCertDer = String(body['deviceCaCert'] ?? '');
  const pinHex = String(body['pluginSpkiSha256'] ?? '');
  if (!/^[0-9a-f]{32}$/.test(deviceId) || !certDer || !caCertDer || pinHex !== pin.toString('hex')) {
    throw new RelayError('pin_mismatch', 'The relay returned an identity that differs from the one it proved.');
  }
  let certNotAfter: string;
  try {
    const deviceCert = new X509Certificate(Buffer.from(certDer, 'base64'));
    if (!spkiSha256(deviceCert.publicKey).equals(spkiSha256(keys.publicKey))) {
      throw new Error('key mismatch');
    }
    certNotAfter = typeof body['notAfter'] === 'string' ? body['notAfter'] : new Date(deviceCert.validTo).toISOString();
  } catch {
    throw new RelayError('protocol_error', 'The relay returned an unusable device certificate.');
  }
  return {
    relayHost: host,
    deviceId,
    deviceName,
    keyPem: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    certDer,
    caCertDer,
    pluginSpkiSha256: pinHex,
    pairedAt: new Date().toISOString(),
    certNotAfter,
  };
}
