import type { RelayErrorCode } from '@statocyst/contracts';

export interface RelayFailure {
  title: string;
  hint: string;
}

/** Readable messages for every PROTOCOL.md failure plus wrong code, locked and pin mismatch. */
const FAILURES: Record<RelayErrorCode, RelayFailure> = {
  invalid_input: {
    title: 'Check the details',
    hint: 'Enter the relay hostname and the 10 character code shown in the Jellyfin plugin.',
  },
  wrong_code: {
    title: 'That code is not right',
    hint: 'Check the code in the Jellyfin plugin and try again. Each wrong attempt counts, and the code locks after five. If the code is right, someone may be intercepting the connection.',
  },
  code_refused: {
    title: 'The code was refused',
    hint: 'It is locked after too many attempts, already used or expired. Ask the server admin for a new code.',
  },
  pin_mismatch: {
    title: 'Relay identity mismatch',
    hint: 'This relay is not the one this device trusts. Unpair first if the server was reinstalled; otherwise do not continue.',
  },
  bad_request: {
    title: 'The relay rejected the request',
    hint: 'Update Statocyst and the Jellyfin plugin to matching versions, then try again.',
  },
  csr_invalid: {
    title: 'Device enrolment failed',
    hint: 'The relay could not read this device request. Get a new code and try again.',
  },
  csr_key_unsupported: {
    title: 'Device key not accepted',
    hint: 'The relay does not accept this device key type. Update the Jellyfin plugin.',
  },
  csr_key_mismatch: {
    title: 'Device key mismatch',
    hint: 'The device key changed during pairing. Get a new code and try again.',
  },
  tls_failed: {
    title: 'Secure connection failed',
    hint: 'The relay certificate was not accepted. Check the hostname and that the server has a valid certificate.',
  },
  unreachable: {
    title: 'Relay not reachable',
    hint: 'Check the hostname, your connection and that the Jellyfin server is online.',
  },
  timeout: {
    title: 'Pairing timed out',
    hint: 'The relay took too long to answer. Get a new code and try again.',
  },
  protocol_error: {
    title: 'Unexpected relay response',
    hint: 'The relay did not follow the pairing protocol. Update Statocyst and the plugin.',
  },
  storage_unavailable: {
    title: 'Cannot save the pairing',
    hint: 'No secure credential storage is available on this device.',
  },
  internal_error: {
    title: 'Pairing failed',
    hint: 'Something went wrong. Please try again.',
  },
  not_paired: {
    title: 'Relay not paired',
    hint: 'Pair this device with the relay in the Jellyfin settings first.',
  },
  not_relay_server: {
    title: 'Not a relay server',
    hint: 'Share links work only for servers you reach through the paired relay.',
  },
  missing_token: {
    title: 'Sign in again',
    hint: 'The Jellyfin session for this server is missing or expired. Sign in again, then retry.',
  },
  forbidden: {
    title: 'The server refused',
    hint: 'This account is not allowed to share from the server.',
  },
  sharing_disabled: {
    title: 'Sharing is turned off',
    hint: 'The server admin has disabled share links in the Jellyfin plugin.',
  },
  rate_limited: {
    title: 'Too many links',
    hint: 'Wait a little while before creating another share link.',
  },
  jellyfin_unavailable: {
    title: 'Jellyfin is not responding',
    hint: 'The relay is reachable but the Jellyfin server did not answer. Try again shortly.',
  },
  not_found: {
    title: 'Link not found',
    hint: 'This share link no longer exists. Refresh the list.',
  },
  no_public_url: {
    title: 'No public address',
    hint: 'Set a public HTTPS address in the Statocyst plugin settings',
  },
  plugin_missing: {
    title: 'Plugin not available',
    hint: 'Install or update the Statocyst plugin on this server',
  },
  ot_grant_failed: {
    title: 'Statocyst account sign-in expired',
    hint: 'Sign in to your Statocyst account again, or pair this server with a code from the Jellyfin plugin.',
  },
  ot_rejected: {
    title: 'The server did not accept your account',
    hint: 'This server is linked to a different Statocyst account, or the plugin is too old. Pair with a code from the Jellyfin plugin instead.',
  },
  ot_unavailable: {
    title: 'Statocyst account service unreachable',
    hint: 'Check your connection and try again, or pair with a code from the Jellyfin plugin.',
  },
};

export function relayFailure(code: RelayErrorCode | string): RelayFailure {
  return FAILURES[code as RelayErrorCode] ?? FAILURES.internal_error;
}

/**
 * Formats typed pairing code input as `XXXX-XXXXXX`: upper-case, separators and
 * characters outside the Crockford alphabet dropped (O, I and L map to 0, 1, 1),
 * truncated to 10 characters.
 */
export function formatPairingCode(raw: string): string {
  const cleaned = raw
    .toUpperCase()
    .replace(/[-\s]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/[^0-9A-HJKMNP-TV-Z]/g, '')
    .slice(0, 10);
  return cleaned.length > 4 ? `${cleaned.slice(0, 4)}-${cleaned.slice(4)}` : cleaned;
}


/** Per-server sentence for a plugin's DirectShares/Info `reason` when direct sharing is not enabled. */
export function directShareNote(reason: string | null): string {
  switch (reason) {
    case 'no_public_url':
      return 'Song sharing: set a Public URL in the Statocyst Relay plugin settings.';
    case 'sharing_disabled':
      return 'Song sharing is turned off in the plugin.';
    case 'insecure_public_url':
      return 'Song sharing: the plugin Public URL must be https.';
    default:
      return 'Song sharing is not available on this server.';
  }
}
