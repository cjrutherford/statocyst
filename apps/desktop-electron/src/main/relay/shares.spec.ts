import { describe, expect, it, vi } from 'vitest';
import type { RelayStatus } from '@statocyst/contracts';
import { RelayError } from './errors';
import { ShareClient } from './shares';

const paired: RelayStatus = {
  hosts: [{ relayHost: 'abcde12345.tunnel.example.org', deviceId: 'd', deviceName: 'n', pluginSpkiSha256: 'a'.repeat(64), pairedAt: null, certNotAfter: null }],
  paired: true, relayHost: 'abcde12345.tunnel.example.org', deviceId: 'd', deviceName: 'n',
  pluginSpkiSha256: 'a'.repeat(64), pairedAt: null, certNotAfter: null,
};
const unpaired: RelayStatus = { ...paired, hosts: [], paired: false, relayHost: null };
const relayServer = { serverUrl: 'https://abcde12345.tunnel.example.org', token: 'tok' };

function make(fetchImpl: ReturnType<typeof vi.fn>, opts: { status?: RelayStatus; server?: typeof relayServer | null } = {}) {
  return new ShareClient({
    status: () => opts.status ?? paired,
    fetch: fetchImpl as unknown as typeof fetch,
    resolveServer: async () => (opts.server === undefined ? relayServer : opts.server),
  });
}
const json = (status: number, body: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status });

describe('ShareClient', () => {
  it('creates a share with the token header and returns the link', async () => {
    const f = vi.fn().mockResolvedValue(json(201, { id: 's1', url: 'https://x.example/s/abc', expiresAt: '2026-12-10T00:00:00Z' }));
    const result = await make(f).createShare('srv', 'item1', 24);
    expect(result).toEqual({ ok: true, value: { id: 's1', url: 'https://x.example/s/abc', expiresAt: '2026-12-10T00:00:00Z' } });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://abcde12345.tunnel.example.org/StatocystRelay/Shares');
    expect(init.method).toBe('POST');
    expect(init.headers['X-Emby-Token']).toBe('tok');
    expect(JSON.parse(init.body)).toEqual({ itemId: 'item1', expiresInHours: 24 });
  });

  it('omits expiry when not given and rejects out-of-range or malformed input without calling out', async () => {
    const f = vi.fn().mockResolvedValue(json(201, { id: 's1', url: 'https://x/s/a', expiresAt: 'e' }));
    await make(f).createShare('srv', 'item1');
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ itemId: 'item1' });
    for (const bad of [0, 721, 1.5, '24']) {
      expect(await make(f).createShare('srv', 'item1', bad)).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    }
    expect(await make(f).createShare('srv', '../x')).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('refuses when unpaired, signed out, or the server is not the relay host', async () => {
    const f = vi.fn();
    expect(await make(f, { status: unpaired }).listShares('srv')).toMatchObject({ ok: false, error: { code: 'not_paired' } });
    expect(await make(f, { server: null }).listShares('srv')).toMatchObject({ ok: false, error: { code: 'missing_token' } });
    expect(await make(f, { server: { serverUrl: 'https://jelly.home.lan', token: 't' } }).listShares('srv'))
      .toMatchObject({ ok: false, error: { code: 'not_relay_server' } });
    expect(await make(f, { server: { serverUrl: 'http://abcde12345.tunnel.example.org', token: 't' } }).listShares('srv'))
      .toMatchObject({ ok: false, error: { code: 'not_relay_server' } });
    expect(f).not.toHaveBeenCalled();
  });

  it('selects by server host across several paired relays and refuses unpaired ones', async () => {
    const two: RelayStatus = {
      ...paired,
      hosts: [...paired.hosts, { ...paired.hosts[0], relayHost: 'zzzzz99999.tunnel.example.org', deviceId: 'd2' }],
    };
    const f = vi.fn().mockResolvedValue(json(200, []));
    await make(f, { status: two, server: { serverUrl: 'https://ZZZZZ99999.tunnel.example.org', token: 't' } }).listShares('srv');
    expect(f.mock.calls[0][0]).toBe('https://zzzzz99999.tunnel.example.org/StatocystRelay/Shares');
    await make(f, { status: two, server: { serverUrl: 'https://abcde12345.tunnel.example.org', token: 't' } }).listShares('srv');
    expect(f.mock.calls[1][0]).toBe('https://abcde12345.tunnel.example.org/StatocystRelay/Shares');
    expect(await make(f, { status: two, server: { serverUrl: 'https://other.tunnel.example.org', token: 't' } }).listShares('srv'))
      .toMatchObject({ ok: false, error: { code: 'not_relay_server' } });
  });

  it('maps plugin errors and statuses', async () => {
    const cases: Array<[number, unknown, string]> = [
      [401, { error: 'missing_token' }, 'missing_token'],
      [403, { error: 'sharing_disabled' }, 'sharing_disabled'],
      [403, { error: 'forbidden' }, 'forbidden'],
      [400, { error: 'bad_request' }, 'bad_request'],
      [429, { error: 'rate_limited' }, 'rate_limited'],
      [502, { error: 'jellyfin_unavailable' }, 'jellyfin_unavailable'],
      [500, undefined, 'protocol_error'],
    ];
    for (const [status, body, code] of cases) {
      const r = await make(vi.fn().mockResolvedValue(json(status, body))).listShares('srv');
      expect(r).toMatchObject({ ok: false, error: { code } });
    }
  });

  it('validates the list shape strictly', async () => {
    const row = { id: 'a', itemId: 'i', title: 'T', artist: 'A', createdAt: 'c', expiresAt: 'e', consumedAt: null, status: 'active' };
    const ok = await make(vi.fn().mockResolvedValue(json(200, [row, { ...row, id: 'b', consumedAt: 'x', status: 'played' }]))).listShares('srv');
    expect(ok).toMatchObject({ ok: true });
    if (ok.ok) expect(ok.value.map((s) => s.status)).toEqual(['active', 'played']);
    const nulls = await make(vi.fn().mockResolvedValue(json(200, [{ ...row, artist: null }]))).listShares('srv');
    expect(nulls).toMatchObject({ ok: true, value: [{ artist: '' }] });
    for (const bad of [{}, [{ ...row, status: 'weird' }], [{ ...row, id: 5 }], [{ ...row, title: 5 }]]) {
      expect(await make(vi.fn().mockResolvedValue(json(200, bad))).listShares('srv')).toMatchObject({ ok: false, error: { code: 'protocol_error' } });
    }
  });

  it('rejects a create response that is not a valid https link', async () => {
    for (const bad of [{ id: 's', url: 'http://x/s/a', expiresAt: 'e' }, { id: 's', expiresAt: 'e' }, { id: 's', url: 'javascript:1', expiresAt: 'e' }]) {
      expect(await make(vi.fn().mockResolvedValue(json(201, bad))).createShare('srv', 'i')).toMatchObject({ ok: false, error: { code: 'protocol_error' } });
    }
  });

  it('deletes: 204 ok, 404 not_found', async () => {
    const f = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(json(404, { error: 'not_found' }));
    expect(await make(f).deleteShare('srv', 'abc')).toEqual({ ok: true, value: null });
    expect(f.mock.calls[0][0]).toBe('https://abcde12345.tunnel.example.org/StatocystRelay/Shares/abc');
    expect(f.mock.calls[0][1].method).toBe('DELETE');
    expect(await make(f).deleteShare('srv', 'abc')).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('maps transport failures', async () => {
    expect(await make(vi.fn().mockRejectedValue(new RelayError('pin_mismatch', 'pin'))).listShares('srv')).toMatchObject({ ok: false, error: { code: 'pin_mismatch' } });
    expect(await make(vi.fn().mockRejectedValue(Object.assign(new Error('t'), { name: 'TimeoutError' }))).listShares('srv')).toMatchObject({ ok: false, error: { code: 'timeout' } });
    expect(await make(vi.fn().mockRejectedValue(new Error('ECONNREFUSED'))).listShares('srv')).toMatchObject({ ok: false, error: { code: 'unreachable' } });
  });

  describe('direct mode', () => {
    const pub = { serverUrl: 'https://jelly.example.com', token: 'tok' };
    const makeDirect = (direct: ReturnType<typeof vi.fn>, opts: { status?: RelayStatus; server?: { serverUrl: string; token: string } | null } = {}) =>
      new ShareClient({
        status: () => opts.status ?? unpaired,
        fetch: vi.fn() as unknown as typeof fetch,
        directFetch: direct as unknown as typeof fetch,
        resolveServer: async () => (opts.server === undefined ? pub : opts.server),
      });

    it('creates on the Jellyfin address over plain fetch with no relay pairing', async () => {
      const f = vi.fn().mockResolvedValue(json(201, { id: 'd1', url: 'https://jelly.example.com/StatocystShare/abc', expiresAt: 'e', mode: 'direct' }));
      const r = await makeDirect(f).createShare('srv', 'item1', 24, 'direct');
      expect(r).toMatchObject({ ok: true, value: { id: 'd1' } });
      const [url, init] = f.mock.calls[0];
      expect(url).toBe('https://jelly.example.com/StatocystRelay/DirectShares');
      expect(init.headers['X-Emby-Token']).toBe('tok');
      expect(init.redirect).toBe('error');
    });

    it('keeps a Jellyfin base path and uses the Info, list and delete routes', async () => {
      const f = vi.fn()
        .mockResolvedValueOnce(json(200, { enabled: true, baseUrl: 'https://jelly.example.com/jf', reason: null }))
        .mockResolvedValueOnce(json(200, []))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const c = makeDirect(f, { server: { serverUrl: 'https://jelly.example.com/jf/', token: 't' } });
      expect(await c.directShareInfo('srv')).toEqual({ ok: true, value: { enabled: true, baseUrl: 'https://jelly.example.com/jf', reason: null } });
      expect(await c.listShares('srv', 'direct')).toEqual({ ok: true, value: [] });
      expect(await c.deleteShare('srv', 'abc', 'direct')).toEqual({ ok: true, value: null });
      expect(f.mock.calls.map((x) => x[0])).toEqual([
        'https://jelly.example.com/jf/StatocystRelay/DirectShares/Info',
        'https://jelly.example.com/jf/StatocystRelay/DirectShares',
        'https://jelly.example.com/jf/StatocystRelay/DirectShares/abc',
      ]);
    });

    it('probes LAN and http servers on their stored URL and trusts the plugin answer', async () => {
      for (const serverUrl of ['http://jelly.example.com', 'https://192.168.1.5:8920', 'http://nas.local:8096/jf/', 'https://jellyfin']) {
        const f = vi.fn().mockResolvedValue(json(200, { enabled: true, baseUrl: 'https://pub.example.com', reason: null }));
        const r = await makeDirect(f, { server: { serverUrl, token: 't' } }).directShareInfo('srv');
        expect(r, serverUrl).toEqual({ ok: true, value: { enabled: true, baseUrl: 'https://pub.example.com', reason: null } });
        expect(f.mock.calls[0][0]).toBe(`${new URL(serverUrl).origin}${new URL(serverUrl).pathname.replace(/\/+$/, '')}/StatocystRelay/DirectShares/Info`);
        expect(f.mock.calls[0][1].redirect).toBe('error');
      }
    });

    it('rejects an enabled answer whose public baseUrl is not https, and surfaces disabled reasons', async () => {
      const info = (body: unknown) => makeDirect(vi.fn().mockResolvedValue(json(200, body))).directShareInfo('srv');
      expect(await info({ enabled: true, baseUrl: 'http://pub.example.com', reason: null })).toMatchObject({ ok: true, value: { enabled: false, reason: 'insecure_public_url' } });
      expect(await info({ enabled: true, baseUrl: null, reason: null })).toMatchObject({ ok: true, value: { enabled: false } });
      expect(await info({ enabled: false, baseUrl: null, reason: 'no_public_url' })).toEqual({ ok: true, value: { enabled: false, baseUrl: null, reason: 'no_public_url' } });
    });

    it('refuses non-http(s) schemes and bad modes without calling out', async () => {
      const f = vi.fn();
      expect(await makeDirect(f, { server: { serverUrl: 'ftp://jelly.example.com', token: 't' } }).listShares('srv', 'direct')).toMatchObject({ ok: false });
      expect(await makeDirect(f).listShares('srv', 'bogus')).toMatchObject({ ok: false, error: { code: 'bad_request' } });
      expect(f).not.toHaveBeenCalled();
    });

    it('maps no_public_url (409) and a bare 404 to the friendly codes', async () => {
      expect(await makeDirect(vi.fn().mockResolvedValue(json(409, { error: 'no_public_url' }))).createShare('srv', 'i', undefined, 'direct'))
        .toMatchObject({ ok: false, error: { code: 'no_public_url' } });
      expect(await makeDirect(vi.fn().mockResolvedValue(new Response('', { status: 404 }))).directShareInfo('srv'))
        .toMatchObject({ ok: false, error: { code: 'plugin_missing' } });
      expect(await makeDirect(vi.fn().mockResolvedValue(json(404, { error: 'not_found' }))).deleteShare('srv', 'a', 'direct'))
        .toMatchObject({ ok: false, error: { code: 'not_found' } });
    });
  });
});
