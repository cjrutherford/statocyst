/**
 * Token vault blobs: a Jellyfin session sealed with the account vault key (AES-256-GCM, WebCrypto) so it can sit in the relay's
 * server entry without the relay being able to read it. Format `v1.<kid>.<b64url nonce 12>.<b64url ciphertext+tag>`; the
 * additional authenticated data is `statocyst-vault-v1|<sid>`, so a blob cannot be moved to another server's entry.
 */

export interface VaultPayload {
  token: string;
  userId: string;
  sid: string;
}

const AAD_PREFIX = 'statocyst-vault-v1|';
const NONCE_BYTES = 12;
const MAX_BLOB = 4096;

export function toB64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('bad base64url');
  const padded = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
  const binary = atob(padded);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function importKey(keyB64: string): Promise<CryptoKey> {
  const raw = fromB64url(keyB64);
  if (raw.length !== 32) throw new Error('vault key must be 32 bytes');
  return crypto.subtle.importKey('raw', raw as BufferSource, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

const aad = (sid: string): BufferSource => new TextEncoder().encode(AAD_PREFIX + sid) as BufferSource;

export async function sealVault(
  vaultKey: { id: string; key: string },
  payload: VaultPayload,
  random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n)),
): Promise<string> {
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(vaultKey.id)) throw new Error('bad vault key id');
  const key = await importKey(vaultKey.key);
  const nonce = random(NONCE_BYTES);
  const plain = new TextEncoder().encode(JSON.stringify({ token: payload.token, userId: payload.userId, sid: payload.sid }));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce as BufferSource, additionalData: aad(payload.sid) }, key, plain as BufferSource),
  );
  const blob = `v1.${vaultKey.id}.${toB64url(nonce)}.${toB64url(sealed)}`;
  if (blob.length > MAX_BLOB) throw new Error('vault blob too large');
  return blob;
}

/** The key id a blob was sealed with, or null when the blob is not a v1 blob. */
export function vaultBlobKeyId(blob: string): string | null {
  const parts = blob.split('.');
  return parts.length === 4 && parts[0] === 'v1' ? parts[1] : null;
}

/** Opens a blob for `sid`. Returns null for any failure (wrong key, wrong sid, tampering, bad format): never throws. */
export async function openVault(vaultKey: { id: string; key: string }, blob: string, sid: string): Promise<VaultPayload | null> {
  try {
    const parts = blob.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1' || parts[1] !== vaultKey.id) return null;
    const nonce = fromB64url(parts[2]);
    if (nonce.length !== NONCE_BYTES) return null;
    const key = await importKey(vaultKey.key);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: nonce as BufferSource, additionalData: aad(sid) },
      key,
      fromB64url(parts[3]) as BufferSource,
    );
    const json = JSON.parse(new TextDecoder().decode(plain)) as Record<string, unknown>;
    if (typeof json['token'] !== 'string' || typeof json['userId'] !== 'string' || json['sid'] !== sid || !json['token']) return null;
    return { token: json['token'], userId: json['userId'], sid };
  } catch {
    return null;
  }
}
