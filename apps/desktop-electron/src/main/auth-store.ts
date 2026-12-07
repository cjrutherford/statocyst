import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { TokenCodec } from './credential-store';

interface Envelope {
  v: 1;
  data: string;
}

/** Encrypted persistence for the Statocyst account (Optimistic Tanuki) refresh token. Fails closed: never written in the clear. */
export class AuthStore {
  constructor(private readonly options: { path: string; codec: TokenCodec }) {}

  available(): Promise<boolean> {
    return this.options.codec.isAvailable();
  }

  async get(): Promise<string | null> {
    try {
      const envelope = JSON.parse(await readFile(this.options.path, 'utf8')) as Envelope;
      if (envelope.v !== 1 || typeof envelope.data !== 'string') return null;
      const token = await this.options.codec.decrypt(envelope.data);
      return token || null;
    } catch {
      return null;
    }
  }

  /** `null` deletes the stored token. Throws when no secure storage is available. */
  async set(token: string | null): Promise<void> {
    if (token === null || token === '') {
      await rm(this.options.path, { force: true });
      return;
    }
    if (!(await this.options.codec.isAvailable())) throw new Error('No secure credential storage is available.');
    const envelope: Envelope = { v: 1, data: await this.options.codec.encrypt(token) };
    await mkdir(dirname(this.options.path), { recursive: true });
    const tmp = `${this.options.path}.tmp`;
    await writeFile(tmp, JSON.stringify(envelope), { mode: 0o600 });
    await chmod(tmp, 0o600).catch(() => undefined);
    await rename(tmp, this.options.path);
  }
}
