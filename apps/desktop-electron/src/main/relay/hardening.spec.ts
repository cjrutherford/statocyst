import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { TokenCodec } from '../credential-store';
import { devOverrides, RelayService } from './service';
import { RelayStore } from './store';
import { strictCodec } from './strict-codec';

const okCodec: TokenCodec = {
  isAvailable: async () => true,
  encrypt: async (s) => Buffer.from(s).toString('base64'),
  decrypt: async (s) => Buffer.from(s, 'base64').toString('utf8'),
};

describe('strictCodec', () => {
  it.each(['basic_text', 'unknown', 'not_used'])('treats the %s backend as unavailable', async (backend) => {
    expect(await strictCodec(okCodec, () => backend).isAvailable()).toBe(false);
  });

  it.each(['gnome_libsecret', 'kwallet5', 'kwallet6'])('accepts the %s backend', async (backend) => {
    expect(await strictCodec(okCodec, () => backend).isAvailable()).toBe(true);
  });

  it('accepts macOS and Windows, which have no backend name', async () => {
    expect(await strictCodec(okCodec, () => undefined).isAvailable()).toBe(true);
  });

  it('fails closed when the backend query throws or the inner codec is unavailable', async () => {
    expect(
      await strictCodec(okCodec, () => {
        throw new Error('boom');
      }).isAvailable(),
    ).toBe(false);
    expect(await strictCodec({ ...okCodec, isAvailable: async () => false }, () => 'gnome_libsecret').isAvailable()).toBe(false);
  });

  it('makes the store refuse to save the relay key on a weak backend', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'relay-strict-'));
    try {
      const store = new RelayStore({ path: join(dir, 'relay.json'), codec: strictCodec(okCodec, () => 'basic_text') });
      await expect(
        store.save({ relayHost: 'a.example', keyPem: 'K', certDer: 'C', pluginSpkiSha256: 'ab' } as never),
      ).rejects.toMatchObject({ code: 'storage_unavailable' });
      expect(await store.canSave()).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('RelayStore plaintext mode', () => {
  const identity = { relayHost: 'a.example', keyPem: 'KEY', certDer: 'C', pluginSpkiSha256: 'ab' } as never;

  it('is only used when explicitly allowed and the codec is unavailable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'relay-plain-'));
    try {
      const codec = { ...okCodec, isAvailable: async () => false };
      const path = join(dir, 'relay.json');
      await expect(new RelayStore({ path, codec }).save(identity)).rejects.toMatchObject({ code: 'storage_unavailable' });
      await new RelayStore({ path, codec, allowPlaintext: true }).save(identity);
      expect(await readFile(path, 'utf8')).toContain('"plain":true');
      // A plaintext file is ignored by a store that does not allow plaintext (e.g. a packaged build).
      expect(await new RelayStore({ path, codec }).load()).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('devOverrides', () => {
  it('ignores the extra CA and resolver when packaged', () => {
    const env = { STATOCYST_RELAY_EXTRA_CA: '/nonexistent', STATOCYST_RELAY_RESOLVE: 'a.example=127.0.0.1' } as NodeJS.ProcessEnv;
    expect(devOverrides(env, true)).toEqual({});
  });

  it('applies the resolver when not packaged', () => {
    const o = devOverrides({ STATOCYST_RELAY_RESOLVE: 'a.example=127.0.0.1' } as NodeJS.ProcessEnv, false);
    expect(typeof o.lookup).toBe('function');
  });
});

describe('RelayService.pair', () => {
  const unsaveable = new RelayStore({ path: '/nonexistent/relay.json', codec: { ...okCodec, isAvailable: async () => false } });

  it('does not touch the network (spend a code attempt) when the result could not be saved', async () => {
    const service = new RelayService({ store: unsaveable });
    const res = await service.pair('127.0.0.1', 'ABCD-EFGHJK', 'dev');
    expect(res).toMatchObject({ ok: false, error: { code: 'storage_unavailable' } });
  });

  it('serialises concurrent pair calls', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const store = new RelayStore({ path: '/nonexistent/relay.json', codec: okCodec });
    vi.spyOn(store, 'canSave').mockImplementation(async () => {
      await gate;
      return false;
    });
    const service = new RelayService({ store });
    const first = service.pair('h.example', 'ABCD-EFGHJK', 'dev');
    const second = await service.pair('h.example', 'ABCD-EFGHJK', 'dev');
    expect(second).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    release();
    expect(await first).toMatchObject({ ok: false, error: { code: 'storage_unavailable' } });
  });
});
