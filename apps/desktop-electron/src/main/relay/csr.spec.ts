import { createPublicKey, createVerify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { generateDeviceKey, makeCsr, spkiDer, spkiSha256 } from './csr';

/** Reads one DER TLV at `offset`. */
function readTlv(buf: Buffer, offset: number): { tag: number; start: number; end: number } {
  const tag = buf[offset] as number;
  let length = buf[offset + 1] as number;
  let start = offset + 2;
  if (length & 0x80) {
    const n = length & 0x7f;
    length = 0;
    for (let i = 0; i < n; i++) length = (length << 8) | (buf[offset + 2 + i] as number);
    start = offset + 2 + n;
  }
  return { tag, start, end: start + length };
}

describe('CSR', () => {
  it('is a PKCS#10 whose proof-of-possession signature verifies', () => {
    const keys = generateDeviceKey();
    const csr = makeCsr(keys, 'Living room laptop');
    const outer = readTlv(csr, 0);
    expect(outer.tag).toBe(0x30);
    expect(outer.end).toBe(csr.length);
    const info = readTlv(csr, outer.start);
    const algorithm = readTlv(csr, info.end);
    const sig = readTlv(csr, algorithm.end);
    expect(csr.subarray(algorithm.start, algorithm.end).toString('hex')).toBe('06082a8648ce3d040302');
    const signature = csr.subarray(sig.start + 1, sig.end);
    const verify = createVerify('sha256').update(csr.subarray(outer.start, info.end));
    expect(verify.verify({ key: keys.publicKey, dsaEncoding: 'der' }, signature)).toBe(true);
  });

  it('embeds the device SPKI so the plugin can match it to ADa', () => {
    const keys = generateDeviceKey();
    const csr = makeCsr(keys, 'x');
    expect(csr.includes(spkiDer(keys.publicKey))).toBe(true);
    expect(spkiSha256(keys.publicKey)).toHaveLength(32);
    expect(createPublicKey({ key: spkiDer(keys.publicKey), format: "der", type: "spki" }).asymmetricKeyType).toBe("ec");
  });
});
