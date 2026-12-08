import { describe, expect, it, vi } from 'vitest';
import type { JellyfinResult, JellyfinServerView } from '@statocyst/contracts';
import { classifyAddress, connectorIdOf, ServerSync, type RelayEntry, type SyncLocal } from './server-sync';
import { openVault, toB64url } from './vault-crypto';

const API = 'https://relay.test';
const KEY = { id: 'k1', key: toB64url(new Uint8Array(32).fill(3)) };
const sidOf = (n: number) => n.toString(16).padStart(32, '0');
const A = sidOf(0xa);
const B = sidOf(0xb);
const dashed = (s: string) => `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;

const view = (sid: string, over: Partial<JellyfinServerView> = {}): JellyfinServerView => ({
  id: `local-${sid.slice(-2)}`, url: 'https://jf.example.com', name: 'Home', jellyfinId: sid, version: '10.9', connected: false, userName: null, ...over,
});
const entry = (sid: string, over: Partial<RelayEntry> = {}): RelayEntry => ({
  id: sid, name: 'Home', addresses: [{ url: 'https://jf.example.com', kind: 'public' }], connector_id: null, vault: null, updated_at: 't', deleted: false, ...over,
});
const json = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status });

function rig(opts: { signedIn?: boolean; servers?: JellyfinServerView[]; relay?: (m: string, path: string, body: any) => Response; vaultKey?: typeof KEY | null; web?: boolean } = {}) {
  const servers = opts.servers ?? [];
  const calls: { m: string; path: string; body: any }[] = [];
  const store = new Map<string, string>();
  const notices: string[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const sleeps: number[] = [];
  const signedIn = { value: opts.signedIn ?? true };
  const local: SyncLocal = {
    servers: () => servers,
    addServer: vi.fn(async (url: string): Promise<JellyfinResult<JellyfinServerView>> => {
      const sid = (rig.discover ?? ((u: string) => null))(url);
      if (!sid) return { ok: false, error: { kind: 'unreachable', message: 'x' } } as never;
      const v = view(sid, { url, connected: false });
      servers.push(v);
      return { ok: true, value: v };
    }),
    removeServer: vi.fn(async (id: string) => { const i = servers.findIndex((s) => s.id === id); if (i >= 0) servers.splice(i, 1); }),
    exportSession: vi.fn(async () => ({ url: 'https://jf.example.com', userId: 'u1', token: 'tok' })),
    importSession: vi.fn(async () => true),
    reload: vi.fn(async () => undefined),
  };
  const sync = new ServerSync({
    auth: {
      signedIn: () => signedIn.value, accountId: () => 'acct1', getAccessToken: async () => 'at', refresh: async () => 'at2',
      invalidateAccessToken: () => undefined, jellyfinAssertion: async () => 'asrt', vaultKey: async () => (opts.vaultKey === undefined ? KEY : opts.vaultKey),
    },
    local,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const path = url.slice(API.length);
      if (!url.startsWith(API)) return json(404);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ m: init?.method ?? 'GET', path, body });
      return (opts.relay ?? (() => json(404)))(init?.method ?? 'GET', path, body);
    }) as typeof fetch,
    apiBase: API,
    signIn: { fetch: (async () => json(404)) as typeof fetch, web: opts.web ?? false, identity: { client: 'S', device: 'D', deviceId: 'd', version: '1' } },
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) },
    notice: (n) => notices.push(n),
    setTimer: (fn, ms) => (timers.push({ fn, ms }), timers.length),
    clearTimer: () => undefined,
    sleep: async (ms) => void sleeps.push(ms),
    backoffMs: [10, 20, 40],
  });
  return { sync, local, calls, store, notices, timers, sleeps, servers, signedIn };
}
rig.discover = undefined as ((url: string) => string | null) | undefined;

describe('address helpers', () => {
  it('classifies lan, public and relay addresses', () => {
    expect(classifyAddress('http://192.168.1.5:8096', API)).toBe('lan');
    expect(classifyAddress('http://10.0.0.2', API)).toBe('lan');
    expect(classifyAddress('http://nas.local:8096', API)).toBe('lan');
    expect(classifyAddress('http://172.20.1.1', API)).toBe('lan');
    expect(classifyAddress('http://172.40.1.1', API)).toBe('public');
    expect(classifyAddress('https://jf.example.com', API)).toBe('public');
    expect(classifyAddress('https://abc123.tunnel.relay.test', API)).toBe('relay');
  });
  it('extracts the connector id only for relay urls', () => {
    expect(connectorIdOf('https://abc123.tunnel.relay.test', API)).toBe('abc123');
    expect(connectorIdOf('https://jf.example.com', API)).toBeNull();
  });
});

describe('pull', () => {
  it('is a no-op when signed out', async () => {
    const r = rig({ signedIn: false });
    await r.sync.pull({ full: true });
    await r.sync.onLocalChange({ kind: 'upsert', server: view(A) });
    await r.sync.flush();
    expect(r.calls).toEqual([]);
  });

  it('first pull has no cursor, stores the cursor per account, then pulls incrementally', async () => {
    let n = 0;
    const r = rig({ servers: [view(A)], relay: (m, p) => (m === 'GET' ? json(200, { servers: [entry(A)], cursor: `c${++n}` }) : json(200, entry(A))) });
    await r.sync.pull();
    expect(r.calls[0].path).toBe('/v1/me/servers');
    expect(JSON.parse(r.store.get('statocyst.sync.v1.acct1')!).cursor).toBe('c1');
    await r.sync.pull();
    expect(r.calls[1].path).toBe('/v1/me/servers?since=c1');
    await r.sync.pull({ full: true });
    expect(r.calls[2].path).toBe('/v1/me/servers');
  });

  it('merges by sid: matching local servers are not re-added, missing ones are added by address order', async () => {
    const r = rig({
      servers: [view(A)],
      relay: () => json(200, { servers: [entry(A), entry(B, { addresses: [{ url: 'http://192.168.1.9:8096', kind: 'lan' }, { url: 'https://b.example.com', kind: 'public' }] })], cursor: 'c' }),
    });
    rig.discover = (u) => (u === 'https://b.example.com' ? B : null);
    await r.sync.pull({ full: true });
    expect(r.local.addServer).toHaveBeenCalledTimes(1 + 1); // lan tried first and fails, then public
    expect((r.local.addServer as any).mock.calls.map((c: string[]) => c[0])).toEqual(['http://192.168.1.9:8096', 'https://b.example.com']);
    expect(r.servers.map((s) => s.jellyfinId)).toEqual([A, B]);
  });

  it('web build never adds an http lan address', async () => {
    const r = rig({ web: true, relay: () => json(200, { servers: [entry(B, { addresses: [{ url: 'http://192.168.1.9:8096', kind: 'lan' }] })], cursor: 'c' }) });
    await r.sync.pull({ full: true });
    expect(r.local.addServer).not.toHaveBeenCalled();
  });

  it('drops an added entry that turns out to be a different server', async () => {
    const r = rig({ relay: () => json(200, { servers: [entry(B)], cursor: 'c' }) });
    rig.discover = () => A;
    await r.sync.pull({ full: true });
    expect(r.servers).toEqual([]);
  });

  it('tombstones remove the local server unless a local push is pending', async () => {
    const r = rig({ servers: [view(A), view(B)], relay: (m) => (m === 'GET' ? json(200, { servers: [entry(A, { deleted: true }), entry(B, { deleted: true })], cursor: 'c2' }) : json(200, entry(B))) });
    await r.sync.onLocalChange({ kind: 'upsert', server: view(B) }); // pending push for B
    await r.sync.pull();
    expect(r.servers.map((s) => s.jellyfinId)).toEqual([B]);
  });

  it('full pull uploads local-only servers', async () => {
    const r = rig({ servers: [view(A)], relay: (m) => (m === 'GET' ? json(200, { servers: [], cursor: 'c' }) : json(200, entry(A))) });
    await r.sync.pull({ full: true });
    expect(r.timers.at(-1)?.ms).toBe(0);
    await r.sync.flush();
    expect(r.calls.find((c) => c.m === 'PUT')?.path).toBe(`/v1/me/servers/${A}`);
  });

  it('survives relay failure without throwing', async () => {
    const r = rig({ relay: () => json(500, { error: 'boom' }) });
    await expect(r.sync.pull()).resolves.toBeUndefined();
    expect(r.sleeps).toEqual([10, 20, 40]);
  });

  it('accepts dashed upper-case ids from the relay', async () => {
    const r = rig({ servers: [view(A)], relay: () => json(200, { servers: [entry(dashed(A).toUpperCase())], cursor: 'c' }) });
    await r.sync.pull({ full: true });
    expect(r.local.addServer).not.toHaveBeenCalled();
  });
});

describe('push', () => {
  const okPut = (m: string) => (m === 'PUT' || m === 'DELETE' ? json(m === 'PUT' ? 200 : 204, m === 'PUT' ? entry(A) : undefined) : json(404));

  it('debounces: several changes schedule once and flush as one PUT per server', async () => {
    const r = rig({ servers: [view(A)], relay: okPut });
    await r.sync.onLocalChange({ kind: 'upsert', server: view(A) });
    await r.sync.onLocalChange({ kind: 'upsert', server: view(A, { name: 'Renamed' }) });
    expect(r.calls).toEqual([]);
    expect(r.timers.every((t) => t.ms === 800)).toBe(true);
    r.timers.at(-1)!.fn();
    await r.sync.flush();
    const puts = r.calls.filter((c) => c.m === 'PUT');
    expect(puts).toHaveLength(1);
    expect(puts[0].body.name).toBe('Home'); // server list holds the name the store reports
    expect(puts[0].body.vault).toBeUndefined();
  });

  it('merges pulled addresses with the local one and sets connector id for relay urls', async () => {
    const r = rig({
      servers: [view(A, { url: 'https://abc.tunnel.relay.test/' })],
      relay: (m) => (m === 'GET' ? json(200, { servers: [entry(A, { addresses: [{ url: 'http://192.168.1.2:8096', kind: 'lan' }] })], cursor: 'c' }) : json(200, entry(A))),
    });
    await r.sync.pull({ full: true });
    await r.sync.onLocalChange({ kind: 'upsert', server: r.servers[0] });
    await r.sync.flush();
    const put = r.calls.find((c) => c.m === 'PUT')!;
    expect(put.body.addresses).toEqual([{ url: 'https://abc.tunnel.relay.test', kind: 'relay' }, { url: 'http://192.168.1.2:8096', kind: 'lan' }]);
    expect(put.body.connector_id).toBe('abc');
  });

  it('seals the session into the vault after sign-in, openable only for the same sid', async () => {
    const r = rig({ servers: [view(A, { connected: true })], relay: okPut });
    await r.sync.onLocalChange({ kind: 'signedIn', server: view(A, { connected: true }) });
    await r.sync.flush();
    const vault = r.calls.find((c) => c.m === 'PUT')!.body.vault as string;
    expect(vault.startsWith('v1.k1.')).toBe(true);
    expect(await openVault(KEY, vault, A)).toMatchObject({ token: 'tok', userId: 'u1' });
    expect(await openVault(KEY, vault, B)).toBeNull();
    expect(JSON.stringify(r.calls)).not.toContain('"tok"');
  });

  it('skips the vault (still pushes) when OT has no vault key', async () => {
    const r = rig({ servers: [view(A, { connected: true })], relay: okPut, vaultKey: null });
    await r.sync.onLocalChange({ kind: 'signedIn', server: view(A, { connected: true }) });
    await r.sync.flush();
    const put = r.calls.find((c) => c.m === 'PUT')!;
    expect(put.body.vault).toBeUndefined();
  });

  it('DELETEs when the user removes a server, and treats 404 as done', async () => {
    const r = rig({ servers: [], relay: (m) => (m === 'DELETE' ? json(404, { error: 'not_found' }) : json(404)) });
    await r.sync.onLocalChange({ kind: 'remove', server: view(A) });
    await r.sync.flush();
    expect(r.calls).toEqual([{ m: 'DELETE', path: `/v1/me/servers/${A}`, body: undefined }]);
    await r.sync.flush();
    expect(r.calls).toHaveLength(1);
  });

  it('shows the server_limit notice once and does not retry', async () => {
    const r = rig({ servers: [view(A), view(B)], relay: () => json(409, { error: 'server_limit' }) });
    await r.sync.onLocalChange({ kind: 'upsert', server: view(A) });
    await r.sync.flush();
    await r.sync.onLocalChange({ kind: 'upsert', server: view(B) });
    await r.sync.flush();
    expect(r.notices).toEqual(['server_limit']);
    expect(r.calls).toHaveLength(2);
  });

  it('re-queues on 429/5xx with growing backoff, then succeeds', async () => {
    let n = 0;
    const r = rig({ servers: [view(A)], relay: (m) => (m === 'PUT' && n++ < 2 ? json(429, { error: 'rate_limited' }) : json(200, entry(A))) });
    await r.sync.onLocalChange({ kind: 'upsert', server: view(A) });
    await r.sync.flush();
    expect(r.timers.at(-1)?.ms).toBe(10);
    await r.sync.flush();
    expect(r.timers.at(-1)?.ms).toBe(20);
    await r.sync.flush();
    expect(r.calls.filter((c) => c.m === 'PUT')).toHaveLength(3);
    await r.sync.flush();
    expect(r.calls.filter((c) => c.m === 'PUT')).toHaveLength(3);
  });

  it('refreshes the access token once on 401', async () => {
    let first = true;
    const r = rig({ servers: [view(A)], relay: (m) => (m === 'PUT' && first ? ((first = false), json(401)) : json(200, entry(A))) });
    await r.sync.onLocalChange({ kind: 'upsert', server: view(A) });
    await r.sync.flush();
    expect(r.calls.filter((c) => c.m === 'PUT')).toHaveLength(2);
  });
});

describe('sign-out and opt-out', () => {
  it('a manual sign-out stops automatic sign-in for that server until the user signs in again', async () => {
    const servers = [view(A)];
    const r = rig({ servers, relay: () => json(200, { servers: [entry(A)], cursor: 'c' }) });
    await r.sync.onLocalChange({ kind: 'signedOut', server: servers[0] });
    await r.sync.pull({ full: true });
    expect(r.sync.statusOf(A)).toBeUndefined();
    await r.sync.onLocalChange({ kind: 'signedIn', server: servers[0] });
    expect(r.sync.statusOf(A)).toBe('signed-in');
  });

  it('reset forgets in-memory state and cancels the pending push', async () => {
    const r = rig({ servers: [view(A)], relay: () => json(200, entry(A)) });
    await r.sync.onLocalChange({ kind: 'upsert', server: view(A) });
    r.sync.reset();
    await r.sync.flush();
    expect(r.calls).toEqual([]);
  });
});
