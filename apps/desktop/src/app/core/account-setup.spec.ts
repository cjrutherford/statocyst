import { describe, expect, it, vi } from 'vitest';
import type { JellyfinServerView } from '@statocyst/contracts';
import { fetchConnectors, runAccountSetup, tunnelHost, type AuthPort } from './account-setup';
import { OtAuthError } from './ot-auth';

const API = 'https://relay.statocyst.app';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const connector = (id: string) => ({ id, name: `Server ${id}`, tunnel_url: `https://${id}.tunnel.relay.statocyst.app`, online: true, subscription_active: true });

function auth(overrides: Partial<AuthPort> = {}): AuthPort & { expired: number } {
  const state = { expired: 0 };
  const port: AuthPort = {
    getAccessToken: vi.fn(async () => 'at1'),
    refresh: vi.fn(async () => 'at2'),
    invalidateAccessToken: vi.fn(),
    withRefreshToken: async (task) => (await task('rt1')).result,
    expireSession: async () => void state.expired++,
    ...overrides,
  };
  return Object.defineProperty(port, 'expired', { get: () => state.expired }) as AuthPort & { expired: number };
}

const server = (url: string) => ({ id: url, url } as unknown as JellyfinServerView);

describe('fetchConnectors', () => {
  it('sends the access token only to the relay API', async () => {
    const f = vi.fn(async (_url: string, _init?: RequestInit) => json(200, { connectors: [connector('abcde12345')] }));
    const list = await fetchConnectors({ fetch: f as unknown as typeof fetch, apiBase: API, auth: auth() });
    expect(list).toHaveLength(1);
    expect(f.mock.calls[0][0]).toBe(`${API}/v1/me/connectors`);
    expect((f.mock.calls[0][1] as RequestInit).headers).toMatchObject({ authorization: 'Bearer at1' });
  });
  it('refreshes once on 401 and retries once', async () => {
    const a = auth();
    const f = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>().mockResolvedValueOnce(json(401, {})).mockResolvedValueOnce(json(200, { connectors: [] }));
    await expect(fetchConnectors({ fetch: f as unknown as typeof fetch, apiBase: API, auth: a })).resolves.toEqual([]);
    expect(a.refresh).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledTimes(2);
    expect((f.mock.calls[1][1] as RequestInit).headers).toMatchObject({ authorization: 'Bearer at2' });
  });
  it('gives up after a second 401', async () => {
    const a = auth();
    const f = vi.fn(async () => json(401, {}));
    await expect(fetchConnectors({ fetch: f as unknown as typeof fetch, apiBase: API, auth: a })).rejects.toMatchObject({ code: 'unauthorized' });
    expect(f).toHaveBeenCalledTimes(2);
    expect(a.refresh).toHaveBeenCalledTimes(1);
  });
});

describe('tunnelHost', () => {
  it('accepts only the relay tunnel zone for the same id', () => {
    expect(tunnelHost(connector('abcde12345'), API)).toBe('abcde12345.tunnel.relay.statocyst.app');
    expect(tunnelHost({ ...connector('abcde12345'), tunnel_url: 'https://evil.example' }, API)).toBeNull();
    expect(tunnelHost({ ...connector('abcde12345'), tunnel_url: 'https://other11111.tunnel.relay.statocyst.app' }, API)).toBeNull();
    expect(tunnelHost({ ...connector('abcde12345'), tunnel_url: 'http://abcde12345.tunnel.relay.statocyst.app' }, API)).toBeNull();
  });
});

function deps(over: Record<string, unknown> = {}) {
  const added: string[] = [];
  const pairOt = vi.fn(async (_h: string, _c: string, _r: string, _n: string) => ({ ok: true as const, value: { paired: true } as never, refreshToken: 'rt2' }));
  const base = {
    fetch: (async () => json(200, { connectors: [connector('abcde12345'), connector('fghij67890')] })) as unknown as typeof fetch,
    apiBase: API,
    auth: auth(),
    servers: () => [] as JellyfinServerView[],
    addServer: async (url: string) => { added.push(url); return { ok: true as const, value: server(url) }; },
    relay: { status: async () => ({ paired: false }) as never, pairOt },
    deviceName: () => 'Test',
    ...over,
  };
  return { base, added, pairOt };
}

describe('runAccountSetup', () => {
  const H = 'abcde12345.tunnel.relay.statocyst.app';
  const one = { fetch: (async () => json(200, { connectors: [connector('abcde12345')] })) as unknown as typeof fetch };
  it('skips servers already in the list and already paired (case-insensitive host)', async () => {
    const d = deps({ ...one, servers: () => [server(`https://${H}/`)], relay: { status: async () => ({ paired: true, relayHost: H.toUpperCase() }) as never, pairOt: vi.fn() } });
    const results = await runAccountSetup(d.base as never);
    expect(results[0].status).toBe('skipped');
    expect(d.added).toHaveLength(0);
    expect((d.base.relay as { pairOt: ReturnType<typeof vi.fn> }).pairOt).not.toHaveBeenCalled();
  });
  it('pairs a listed but unpaired server without adding it again', async () => {
    const d = deps({ ...one, servers: () => [server(`https://${H}/`)] });
    const results = await runAccountSetup(d.base as never);
    expect(results[0].status).toBe('paired');
    expect(d.pairOt).toHaveBeenCalledTimes(1);
    expect(d.pairOt.mock.calls[0][0]).toBe(H);
    expect(d.added).toHaveLength(0);
  });
  it('reports needs-manual for a listed server when OT pairing is unavailable, without re-adding', async () => {
    const d = deps({ ...one, relay: undefined, servers: () => [server(`https://${H}/`)] });
    const results = await runAccountSetup(d.base as never);
    expect(results[0].status).toBe('needs-manual');
    expect(d.added).toHaveLength(0);
  });
  it('pairs a new server then adds it, passing the connector id and the refresh token', async () => {
    const d = deps({ fetch: (async () => json(200, { connectors: [connector('abcde12345')] })) as unknown as typeof fetch });
    const results = await runAccountSetup(d.base as never);
    expect(d.pairOt).toHaveBeenCalledWith('abcde12345.tunnel.relay.statocyst.app', 'abcde12345', 'rt1', 'Test');
    expect(d.added).toEqual(['https://abcde12345.tunnel.relay.statocyst.app']);
    expect(results[0].status).toBe('paired');
  });
  it('falls back to manual pairing when the grant is refused, and expires the session', async () => {
    const a = auth();
    const d = deps({ auth: a, fetch: (async () => json(200, { connectors: [connector('abcde12345')] })) as unknown as typeof fetch });
    d.pairOt.mockResolvedValueOnce({ ok: false, error: { code: 'ot_grant_failed', message: 'x' } } as never);
    const results = await runAccountSetup(d.base as never);
    expect(results[0].status).toBe('needs-manual');
    expect(a.expired).toBe(1);
    expect(d.added).toEqual([]);
  });
  it('ignores a tunnel address outside the relay zone', async () => {
    const d = deps({ fetch: (async () => json(200, { connectors: [{ ...connector('abcde12345'), tunnel_url: 'https://evil.example' }] })) as unknown as typeof fetch });
    const results = await runAccountSetup(d.base as never);
    expect(results[0].status).toBe('error');
    expect(d.pairOt).not.toHaveBeenCalled();
  });
  it('pairs every connector even when the device is already paired with another host', async () => {
    const d = deps({ relay: { status: async () => ({ paired: true, relayHost: 'zzzzz00000.tunnel.relay.statocyst.app', hosts: [{ relayHost: 'zzzzz00000.tunnel.relay.statocyst.app' }] }) as never, pairOt: undefined } });
    (d.base.relay as any).pairOt = d.pairOt;
    const results = await runAccountSetup(d.base as never);
    expect(results.map((r) => r.status)).toEqual(['paired', 'paired']);
    expect(d.pairOt.mock.calls.map((c) => c[0])).toEqual(['abcde12345.tunnel.relay.statocyst.app', 'fghij67890.tunnel.relay.statocyst.app']);
    expect(d.added).toHaveLength(2);
  });
  it('skips a listed server whose host is one of several paired hosts', async () => {
    const hosts = ['abcde12345', 'fghij67890'].map((id) => ({ relayHost: `${id}.tunnel.relay.statocyst.app` }));
    const d = deps({
      servers: () => hosts.map((h) => server(`https://${h.relayHost}/`)),
      relay: { status: async () => ({ paired: true, relayHost: hosts[1].relayHost, hosts }) as never, pairOt: vi.fn() },
    });
    const results = await runAccountSetup(d.base as never);
    expect(results.map((r) => r.status)).toEqual(['skipped', 'skipped']);
  });
  it('adds the server and asks for manual pairing where OT pairing is unavailable (web, iOS)', async () => {
    const d = deps({ relay: undefined });
    const results = await runAccountSetup(d.base as never);
    expect(results.every((r) => r.status === 'needs-manual')).toBe(true);
    expect(d.added).toHaveLength(2);
  });
  it('reports not-signed-in without throwing', async () => {
    const a = auth({ withRefreshToken: async () => { throw new OtAuthError('not_signed_in', 'x'); } });
    const d = deps({ auth: a, fetch: (async () => json(200, { connectors: [connector('abcde12345')] })) as unknown as typeof fetch });
    const results = await runAccountSetup(d.base as never);
    expect(results[0].status).toBe('error');
  });
});
