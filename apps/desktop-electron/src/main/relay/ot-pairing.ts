// Pairing through the signed-in Statocyst account (OT mode of `statocyst-pair/1`). Contract: docs/linked-accounts-plan.md
// (Revision 2026-12-06) and the Jellyfin plugin's PROTOCOL.md.
//
// The relay is untrusted: it sits in the path of the pairing TLS and sees every access token. So pairing does not use an access
// token. The app spends its REFRESH token at OT for a short-lived pairing assertion bound to the TLS exporter of this very
// session, and the plugin checks that binding against its own exporter value. Nothing a relay sees can be replayed elsewhere.
import { OT_CLIENT_ID, OT_PAIRING_GRANT } from '@statocyst/contracts';
import { generateDeviceKey } from './csr';
import { RelayError } from './errors';
import { FrameConnection } from './frames';
import {
  channelBinding,
  connectPairing,
  enrolmentJson,
  leafSpkiSha256,
  mapSocketError,
  normalizeRelayHost,
  PAIRING_TIMEOUT_MS,
  readEnrolment,
  type PairOptions,
  type RelayIdentity,
} from './pairing';
import { encodeOtAuth } from './ot-wire';
import { X509Certificate } from 'node:crypto';

export interface OtPairOptions extends Omit<PairOptions, 'code'> {
  connectorId: string;
  refreshToken: string;
  oauthBase: string;
  fetchImpl?: typeof fetch;
}

export interface OtPairOutcome {
  identity: RelayIdentity;
  /** The rotated refresh token. Always persist it: the one passed in is spent. */
  refreshToken: string;
}

/** A failure that still carries the rotated refresh token, because the grant had already succeeded. */
export class OtPairError extends RelayError {
  constructor(error: RelayError, readonly refreshToken?: string) {
    super(error.code, error.message);
  }
}

const b64url = (buf: Buffer): string => buf.toString('base64url');

/** The pairing grant (OT slice B2): spends the refresh token, returns an assertion bound to `channelBindingB64` and a rotated token. */
export async function requestPairingAssertion(options: {
  fetchImpl: typeof fetch;
  oauthBase: string;
  refreshToken: string;
  connectorId: string;
  channelBindingB64: string;
}): Promise<{ pairingAssertion: string; refreshToken: string }> {
  let response: Response;
  try {
    response = await options.fetchImpl(`${options.oauthBase}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: OT_PAIRING_GRANT,
        refresh_token: options.refreshToken,
        client_id: OT_CLIENT_ID,
        connector_id: options.connectorId,
        channel_binding: options.channelBindingB64,
      }).toString(),
    });
  } catch {
    throw new RelayError('ot_unavailable', 'The Statocyst account service could not be reached.');
  }
  if (response.status >= 500) throw new RelayError('ot_unavailable', 'The Statocyst account service had a problem.');
  let json: Record<string, unknown> = {};
  try {
    json = (await response.json()) as Record<string, unknown>;
  } catch {
    json = {};
  }
  const assertion = json['pairing_assertion'];
  const refresh = json['refresh_token'];
  if (!response.ok || typeof assertion !== 'string' || typeof refresh !== 'string') {
    throw new RelayError('ot_grant_failed', 'The Statocyst account service refused to authorise this pairing.');
  }
  return { pairingAssertion: assertion, refreshToken: refresh };
}

/** Pairs this device through the signed-in account. Throws OtPairError (a RelayError that may carry the rotated token). */
export async function pairWithRelayOt(options: OtPairOptions): Promise<OtPairOutcome> {
  const host = normalizeRelayHost(options.host);
  const name = String(options.deviceName ?? '').trim();
  if (name.length < 1 || name.length > 64) {
    throw new OtPairError(new RelayError('invalid_input', 'The device name must be 1 to 64 characters.'));
  }
  if (!/^[a-z0-9]{4,32}$/i.test(options.connectorId) || !host.startsWith(`${options.connectorId.toLowerCase()}.`)) {
    throw new OtPairError(new RelayError('invalid_input', 'The connector does not match the server address.'));
  }
  const fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const keys = generateDeviceKey();
  let rotated: string | undefined;
  let socket;
  try {
    socket = await connectPairing(host, options.port ?? 443, { ...options, code: '' } as PairOptions);
  } catch (error) {
    throw new OtPairError(error instanceof RelayError ? error : mapSocketError(error as Error));
  }
  const timer = setTimeout(
    () => socket.destroy(new RelayError('timeout', 'Pairing took too long.')),
    options.timeoutMs ?? PAIRING_TIMEOUT_MS,
  );
  try {
    const leaf = new X509Certificate(socket.getPeerCertificate().raw);
    // The assertion authenticates the session end to end (the plugin compares its own exporter value), so the identity it
    // enrols is the key behind the TLS certificate we are talking to. A first pairing pins it; a repeat must match, and that
    // is checked before the refresh token is spent.
    const pin = leafSpkiSha256(leaf);
    if (options.expectPin && !options.expectPin.equals(pin)) {
      throw new RelayError('pin_mismatch', 'The relay identity does not match the one this device trusts.');
    }
    const grant = await requestPairingAssertion({
      fetchImpl,
      oauthBase: options.oauthBase,
      refreshToken: options.refreshToken,
      connectorId: options.connectorId,
      channelBindingB64: b64url(channelBinding(socket)),
    });
    rotated = grant.refreshToken;

    const conn = new FrameConnection(socket);
    conn.send(encodeOtAuth(grant.pairingAssertion, enrolmentJson(keys, name)));
    const identity = await readEnrolment(conn, host, name, keys, pin, true);
    return { identity, refreshToken: rotated };
  } catch (error) {
    const failure = error instanceof RelayError ? error : mapSocketError(error as Error);
    throw new OtPairError(failure, rotated);
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}
