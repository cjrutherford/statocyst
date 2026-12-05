import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type PeerCertificate } from 'node:tls';
import { beforeAll, describe, expect, it } from 'vitest';
import { RelayError } from './errors';
import { createPinCheck } from './transport';

let dir: string;
let cert: PeerCertificate;
let spkiHex: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'relay-pin-'));
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
      '-subj', '/CN=abcde12345.tunnel.localtest', '-addext', 'subjectAltName=DNS:abcde12345.tunnel.localtest',
      '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')],
    { stdio: 'ignore' },
  );
  const x509 = new X509Certificate(readFileSync(join(dir, 'c.pem')));
  spkiHex = createHash('sha256').update(x509.publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
  cert = {
    raw: x509.raw,
    subject: { CN: 'abcde12345.tunnel.localtest' },
    subjectaltname: 'DNS:abcde12345.tunnel.localtest',
  } as unknown as PeerCertificate;
});

describe('relay pin check', () => {
  it('accepts a leaf whose SPKI hash equals the pin and whose name matches', () => {
    expect(createPinCheck(spkiHex)('abcde12345.tunnel.localtest', cert)).toBeUndefined();
  });

  it('rejects a different pin with pin_mismatch', () => {
    const error = createPinCheck('00'.repeat(32))('abcde12345.tunnel.localtest', cert);
    expect(error).toBeInstanceOf(RelayError);
    expect((error as RelayError).code).toBe('pin_mismatch');
  });

  it('still enforces the hostname even when the pin matches', () => {
    const error = createPinCheck(spkiHex)('other.tunnel.localtest', cert);
    expect(error).toBeDefined();
    expect(error).not.toBeInstanceOf(RelayError);
  });

  it('rejects a malformed pin', () => {
    expect(createPinCheck('abcd')('abcde12345.tunnel.localtest', cert)).toBeInstanceOf(RelayError);
  });
});
