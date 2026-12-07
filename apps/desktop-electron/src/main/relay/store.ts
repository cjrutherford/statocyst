import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { TokenCodec } from '../credential-store';
import { RelayError } from './errors';
import type { RelayIdentity } from './pairing';

interface Envelope {
  /** 1: one identity (legacy, migrated on load). 2: a JSON array of identities. */
  v: 1 | 2;
  /** Codec ciphertext of the JSON identity (v1) or identity array (v2), or the JSON itself when `plain` (test mode only). */
  data: string;
  plain?: true;
}

export interface RelayStoreOptions {
  path: string;
  codec: TokenCodec;
  /** Plain-file fallback for test runs without a keyring; never enabled in packaged builds. */
  allowPlaintext?: boolean;
}

const valid = (identity: RelayIdentity | null | undefined): identity is RelayIdentity =>
  !!identity && !!identity.relayHost && !!identity.keyPem && !!identity.certDer && !!identity.pluginSpkiSha256;

/** Encrypted persistence for the device keys, certificates and plugin pins of every paired relay host. */
export class RelayStore {
  constructor(private readonly options: RelayStoreOptions) {}

  /** Every stored identity, most recently paired first. A legacy single-identity file loads as a one-entry list. */
  async load(): Promise<RelayIdentity[]> {
    let raw: string;
    try {
      raw = await readFile(this.options.path, 'utf8');
    } catch {
      return [];
    }
    try {
      const envelope = JSON.parse(raw) as Envelope;
      if ((envelope.v !== 1 && envelope.v !== 2) || typeof envelope.data !== 'string') return [];
      const json = envelope.plain
        ? this.options.allowPlaintext
          ? envelope.data
          : null
        : await this.options.codec.decrypt(envelope.data);
      if (json === null) return [];
      const parsed = JSON.parse(json) as RelayIdentity | RelayIdentity[];
      const list = (envelope.v === 1 ? [parsed as RelayIdentity] : Array.isArray(parsed) ? parsed : []).filter(valid);
      const seen = new Set<string>();
      return list.filter((i) => !seen.has(i.relayHost) && seen.add(i.relayHost));
    } catch {
      return [];
    }
  }

  /** Replaces the stored set. An empty set removes the file. */
  async save(identities: RelayIdentity[]): Promise<void> {
    if (identities.length === 0) return this.clear();
    const json = JSON.stringify(identities);
    let envelope: Envelope;
    if (await this.options.codec.isAvailable()) {
      envelope = { v: 2, data: await this.options.codec.encrypt(json) };
    } else if (this.options.allowPlaintext) {
      envelope = { v: 2, data: json, plain: true };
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
