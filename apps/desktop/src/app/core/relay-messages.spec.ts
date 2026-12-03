import { describe, expect, it } from 'vitest';
import type { RelayErrorCode } from '@statocyst/contracts';
import { formatPairingCode, relayFailure } from './relay-messages';

describe('pairing code input', () => {
  it('formats as XXXX-XXXXXX while typing', () => {
    expect(formatPairingCode('k7q')).toBe('K7Q');
    expect(formatPairingCode('k7qd')).toBe('K7QD');
    expect(formatPairingCode('k7qdm2')).toBe('K7QD-M2');
    expect(formatPairingCode('k7qd-m2x9pw')).toBe('K7QD-M2X9PW');
  });

  it('maps look-alikes, drops invalid characters and truncates', () => {
    expect(formatPairingCode('oilo oil oil')).toBe('0110-011011');
    expect(formatPairingCode('K7QD-M2X9PWZZZ')).toBe('K7QD-M2X9PW');
    expect(formatPairingCode('K7!U D')).toBe('K7D');
  });
});

describe('relay failure messages', () => {
  const codes: RelayErrorCode[] = [
    'invalid_input', 'wrong_code', 'code_refused', 'pin_mismatch', 'bad_request', 'csr_invalid',
    'csr_key_unsupported', 'csr_key_mismatch', 'tls_failed', 'unreachable', 'timeout', 'protocol_error',
    'storage_unavailable', 'internal_error', 'not_paired', 'not_relay_server', 'missing_token', 'forbidden',
    'sharing_disabled', 'rate_limited', 'jellyfin_unavailable', 'not_found',
  ];

  it.each(codes)('has readable copy for %s', (code) => {
    const failure = relayFailure(code);
    expect(failure.title.length).toBeGreaterThan(3);
    expect(failure.hint.endsWith('.')).toBe(true);
    expect(failure.title).not.toMatch(/_/);
  });

  it('falls back for unknown codes', () => {
    expect(relayFailure('nope').title).toBe(relayFailure('internal_error').title);
  });
});
