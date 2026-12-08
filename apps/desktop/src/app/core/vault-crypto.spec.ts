import { describe, expect, it } from 'vitest';
import { fromB64url, openVault, sealVault, toB64url, vaultBlobKeyId } from './vault-crypto';

const SID = 'a'.repeat(32);
const key = { id: 'v1', key: toB64url(new Uint8Array(32).map((_, i) => i + 1)) };
const payload = { token: 'tok-123', userId: 'user-1', sid: SID };

describe('vault crypto', () => {
  it('round-trips and uses the documented format', async () => {
    const blob = await sealVault(key, payload);
    const parts = blob.split('.');
    expect(parts[0]).toBe('v1');
    expect(parts[1]).toBe('v1');
    expect(fromB64url(parts[2]).length).toBe(12);
    expect(vaultBlobKeyId(blob)).toBe('v1');
    expect(await openVault(key, blob, SID)).toEqual(payload);
  });

  it('uses a fresh nonce each time', async () => {
    expect(await sealVault(key, payload)).not.toBe(await sealVault(key, payload));
  });

  it('fails under a different sid (AAD binding)', async () => {
    const blob = await sealVault(key, payload);
    expect(await openVault(key, blob, 'b'.repeat(32))).toBeNull();
  });

  it('fails under another key or key id', async () => {
    const blob = await sealVault(key, payload);
    expect(await openVault({ id: 'v1', key: toB64url(new Uint8Array(32).fill(9)) }, blob, SID)).toBeNull();
    expect(await openVault({ ...key, id: 'v2' }, blob, SID)).toBeNull();
  });

  it('detects tampering with ciphertext, tag, nonce and format', async () => {
    const blob = await sealVault(key, payload);
    const parts = blob.split('.');
    const ct = fromB64url(parts[3]);
    for (const index of [0, ct.length - 1]) {
      const bad = ct.slice();
      bad[index] ^= 1;
      expect(await openVault(key, [...parts.slice(0, 3), toB64url(bad)].join('.'), SID)).toBeNull();
    }
    const nonce = fromB64url(parts[2]);
    nonce[0] ^= 1;
    expect(await openVault(key, [parts[0], parts[1], toB64url(nonce), parts[3]].join('.'), SID)).toBeNull();
    expect(await openVault(key, 'garbage', SID)).toBeNull();
    expect(await openVault(key, blob.replace('v1.', 'v9.'), SID)).toBeNull();
  });

  it('rejects a key that is not 32 bytes', async () => {
    await expect(sealVault({ id: 'v1', key: toB64url(new Uint8Array(16)) }, payload)).rejects.toThrow();
  });
});
