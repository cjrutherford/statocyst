import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { TokenCodec } from '../credential-store';
import { RelayError } from './errors';
import type { RelayIdentity } from './pairing';

interface Envelope {
  v: 1;
  /** Codec ciphertext of the JSON identity, or the JSON itself when `plain` (test mode only). */
  data: string;
  plain?: true;
}

export interface RelayStoreOptions {
  path: string;
  codec: TokenCodec;
  /** Plain-file fallback for test runs without a keyring; never enabled in packaged builds. */
  allowPlaintext?: boolean;
}

/** Encrypted persistence for the device key, certificates and plugin pin. */
export class RelayStore {
  constructor(private readonly options: RelayStoreOptions) {}

  async load(): Promise<RelayIdentity | null> {
    let raw: string;
    try {
      raw = await readFile(this.options.path, 'utf8');
    } catch {
      return null;
    }
    try {
      const envelope = JSON.parse(raw) as Envelope;
      if (envelope.v !== 1 || typeof envelope.data !== 'string') return null;
      const json = envelope.plain
        ? this.options.allowPlaintext
          ? envelope.data
          : null
        : await this.options.codec.decrypt(envelope.data);
      if (json === null) return null;
      const identity = JSON.parse(json) as RelayIdentity;
      return identity.relayHost && identity.keyPem && identity.certDer && identity.pluginSpkiSha256 ? identity : null;
    } catch {
      return null;
    }
  }

  async save(identity: RelayIdentity): Promise<void> {
    const json = JSON.stringify(identity);
    let envelope: Envelope;
    if (await this.options.codec.isAvailable()) {
      envelope = { v: 1, data: await this.options.codec.encrypt(json) };
    } else if (this.options.allowPlaintext) {
      envelope = { v: 1, data: json, plain: true };
    } else {
      throw new RelayError('storage_unavailable', 'No secure credential storage is available, so the pairing cannot be saved.');
    }
    await mkdir(dirname(this.options.path), { recursive: true });
    const tmp = `${this.options.path}.tmp`;
    await writeFile(tmp, JSON.stringify(envelope), { mode: 0o600 });
    await chmod(tmp, 0o600).catch(() => undefined);
    await rename(tmp, this.options.path);
  }

  /** True when a pairing could be saved. Checked before pairing so a code attempt is not spent on an unsaveable result. */
  async canSave(): Promise<boolean> {
    return this.options.allowPlaintext || (await this.options.codec.isAvailable());
  }

  async clear(): Promise<void> {
    await rm(this.options.path, { force: true });
  }
}
