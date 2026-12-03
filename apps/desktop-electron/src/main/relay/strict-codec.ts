import type { TokenCodec } from '../credential-store';

/** Linux safeStorage backends that do not protect the key (hard-coded or absent keyring). */
const WEAK_BACKENDS = new Set(['basic_text', 'unknown', 'not_used']);

/**
 * Wraps a codec so it reports "unavailable" when the OS backend does not really protect the data. On Linux, Electron
 * reports async encryption as available even for the `basic_text` backend (a fixed, public key), which would let the
 * relay private key be stored effectively in the clear. The relay identity must fail closed instead.
 *
 * @param inner the real codec
 * @param backend returns the selected safeStorage backend name (Linux), or undefined on macOS/Windows
 */
export function strictCodec(inner: TokenCodec, backend: () => string | undefined): TokenCodec {
  return {
    async isAvailable(): Promise<boolean> {
      let name: string | undefined;
      try {
        name = backend();
      } catch {
        return false;
      }
      if (name !== undefined && WEAK_BACKENDS.has(name)) return false;
      return inner.isAvailable();
    },
    encrypt: (plaintext) => inner.encrypt(plaintext),
    decrypt: (ciphertext) => inner.decrypt(ciphertext),
  };
}
