import { describe, expect, it, vi } from 'vitest';
import { autoSignIn, linkAccount, normalizeSid, orderAddresses, type AutoSignInDeps, type SyncAddress } from './auto-signin';
import { sealVault, toB64url } from './vault-crypto';

const SID = 'c0ffee00c0ffee00c0ffee00c0ffee00';
const KEY = { id: 'v1', key: toB64url(new Uint8Array(32).fill(7)) };
const LAN: SyncAddress = { url: 'http://192.168.1.10:8096', kind: 'lan' };
const PUB: SyncAddress = { url: 'https://jf.example.com', kind: 'public' };
const RELAY: SyncAddress = { url: 'https://abcd1234.tunnel.relay.test', kind: 'relay' };

const reply = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status });
const dashed = '-'.toString();
const infoId = [SID.slice(0, 8), SID.slice(8, 12), SID.slice(12, 16), SID.slice(16, 20), SID.slice(20)].join(dashed).toUpperCase();

type Route = (url: URL, init: RequestInit) => Response | null | undefined;

function setup(routes: Route[], overrides: Partial<AutoSignInDeps> = {}) {
  const calls: string[] = [];
  const imported: unknown[] = [];
  const assertion = vi.fn(async () => 'assertion.jwt');
  const deps: AutoSignInDeps = {
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push(`${init?.method ?? 'GET'} ${url.origin}${url.pathname}`);
      for (const route of routes) {
        const r = route(url, init ?? {});
        if (r) return r;
      }
      return reply(404);
    }) as typeof fetch,
    web: false,
    identity: { client: 'Statocyst', device: 'Test', deviceId: 'dev1', version: '1' },
    vaultKey: async () => KEY,
    assertion,
    importSession: async (s) => (imported.push(s), true),
    ...overrides,
  };
  return { deps, calls, imported, assertion };
}

const publicInfo = (origin: string, id = infoId): Route => (u) => (u.origin === origin && u.pathname === '/System/Info/Public' ? reply(200, { Id: id }) : null);
const at = (path: string, response: () => Response, method?: string): Route => (u, i) => (u.pathname === path && (!method || i.method === method) ? response() : null);

describe('addresses', () => {
  it('normalises the server id', () => {
    expect(normalizeSid(infoId)).toBe(SID);
    expect(normalizeSid('nope')).toBeNull();
  });

  it('orders LAN, public, relay and drops duplicates and junk', () => {
    const out = orderAddresses([RELAY, PUB, { url: 'ftp://x', kind: 'public' }, LAN, { ...PUB, url: 'https://jf.example.com/' }], false);
    expect(out.map((a) => a.kind)).toEqual(['lan', 'public', 'relay']);
  });

  it('skips http addresses on the web build (mixed content)', () => {
    expect(orderAddresses([LAN, PUB, RELAY], true).map((a) => a.kind)).toEqual(['public', 'relay']);
  });
});

describe('autoSignIn ordering', () => {
  it('a: vault token valid, Quick Connect mints a device token', async () => {
    const vault = await sealVault(KEY, { token: 'vault-token', userId: 'u1', sid: SID });
    const { deps, calls, imported, assertion } = setup([
      publicInfo(LAN.url),
      at('/Users/Me', () => reply(200, { Id: 'u1', Name: 'Ann' })),
      at('/QuickConnect/Initiate', () => reply(200, { Secret: 's3', Code: '123456' })),
      at('/QuickConnect/Authorize', () => reply(200, true)),
      at('/Users/AuthenticateWithQuickConnect', () => reply(200, { AccessToken: 'device-token', User: { Id: 'u1', Name: 'Ann' } })),
    ]);
    const result = await autoSignIn({ sid: SID, addresses: [PUB, LAN], vault }, deps);
    expect(result).toEqual({ status: 'signed-in', method: 'quick-connect', base: LAN.url });
    expect(imported).toEqual([{ token: 'device-token', userId: 'u1', userName: 'Ann' }]);
    expect(calls.slice(0, 2)).toEqual([`GET ${LAN.url}/System/Info/Public`, `GET ${LAN.url}/Users/Me`]);
    expect(calls.some((c) => c.includes('StatocystRelay'))).toBe(false);
    expect(assertion).not.toHaveBeenCalled();
  });

  it('a: Quick Connect off keeps the vault token as is', async () => {
    const vault = await sealVault(KEY, { token: 'vault-token', userId: 'u1', sid: SID });
    const { deps, imported } = setup([
      publicInfo(PUB.url),
      at('/Users/Me', () => reply(200, { Id: 'u1' })),
      at('/QuickConnect/Initiate', () => reply(401, 'Quick connect is not active')),
    ]);
    const result = await autoSignIn({ sid: SID, addresses: [PUB], vault }, deps);
    expect(result).toMatchObject({ status: 'signed-in', method: 'vault' });
    expect(imported).toEqual([{ token: 'vault-token', userId: 'u1', userName: null }]);
  });

  it('b: a dead vault token falls through to the plugin sign-in', async () => {
    const vault = await sealVault(KEY, { token: 'revoked', userId: 'u1', sid: SID });
    const { deps, calls, imported, assertion } = setup([
      publicInfo(PUB.url),
      at('/Users/Me', () => reply(401)),
      at('/StatocystRelay/Account/Status', () => reply(200, { enabled: true })),
      at('/StatocystRelay/Account/SignIn', () => reply(200, { AccessToken: 'plugin-token', User: { Id: 'u9', Name: 'Bo' }, ServerId: SID }), 'POST'),
    ]);
    const result = await autoSignIn({ sid: SID, addresses: [PUB], vault }, deps);
    expect(result).toMatchObject({ status: 'signed-in', method: 'plugin' });
    expect(assertion).toHaveBeenCalledWith(SID);
    expect(imported).toEqual([{ token: 'plugin-token', userId: 'u9', userName: 'Bo' }]);
    expect(calls.indexOf(`GET ${PUB.url}/Users/Me`)).toBeLessThan(calls.indexOf(`GET ${PUB.url}/StatocystRelay/Account/Status`));
  });

  it('b: without a vault, goes straight to the plugin; a vault sealed for another server is ignored', async () => {
    const other = await sealVault(KEY, { token: 't', userId: 'u', sid: 'f'.repeat(32) });
    for (const vault of [null, other]) {
      const { deps, calls } = setup([
        publicInfo(PUB.url),
        at('/StatocystRelay/Account/Status', () => reply(200, { enabled: true })),
        at('/StatocystRelay/Account/SignIn', () => reply(200, { AccessToken: 'p', User: { Id: 'u' } }), 'POST'),
      ]);
      expect(await autoSignIn({ sid: SID, addresses: [PUB], vault }, deps)).toMatchObject({ method: 'plugin' });
      expect(calls.some((c) => c.endsWith('/Users/Me'))).toBe(false);
    }
  });

  it('c: plugin disabled, absent or not linked means needs sign-in', async () => {
    const cases: Route[][] = [
      [at('/StatocystRelay/Account/Status', () => reply(200, { enabled: false }))],
      [],
      [at('/StatocystRelay/Account/Status', () => reply(200, { enabled: true })), at('/StatocystRelay/Account/SignIn', () => reply(404, { error: 'not_linked' }), 'POST')],
    ];
    for (const routes of cases) {
      const { deps, imported } = setup([publicInfo(PUB.url), ...routes]);
      expect(await autoSignIn({ sid: SID, addresses: [PUB], vault: null }, deps)).toEqual({ status: 'needs-signin' });
      expect(imported).toEqual([]);
    }
  });

  it('no vault key (OT vault not configured) skips the vault and uses the plugin', async () => {
    const vault = await sealVault(KEY, { token: 'vt', userId: 'u1', sid: SID });
    const { deps, calls } = setup(
      [publicInfo(PUB.url), at('/StatocystRelay/Account/Status', () => reply(200, { enabled: false }))],
      { vaultKey: async () => null },
    );
    expect(await autoSignIn({ sid: SID, addresses: [PUB], vault }, deps)).toEqual({ status: 'needs-signin' });
    expect(calls.some((c) => c.endsWith('/Users/Me'))).toBe(false);
  });
});

describe('autoSignIn reachability', () => {
  it('tries LAN, then public, then relay, and verifies the server id', async () => {
    const { deps, calls } = setup([publicInfo(PUB.url, 'ffffffffffffffffffffffffffffffff'), publicInfo(RELAY.url), at('/StatocystRelay/Account/Status', () => reply(200, { enabled: false }))]);
    const result = await autoSignIn({ sid: SID, addresses: [RELAY, PUB, LAN], vault: null }, deps);
    expect(result).toEqual({ status: 'needs-signin' });
    const probes = calls.filter((c) => c.endsWith('/System/Info/Public')).map((c) => c.replace('GET ', ''));
    expect(probes).toEqual([`${LAN.url}/System/Info/Public`, `${PUB.url}/System/Info/Public`, `${RELAY.url}/System/Info/Public`]);
    expect(calls.at(-1)).toBe(`GET ${RELAY.url}/StatocystRelay/Account/Status`);
  });

  it('reports unreachable, not needs-sign-in, when nothing answers', async () => {
    const { deps } = setup([]);
    expect(await autoSignIn({ sid: SID, addresses: [LAN, PUB], vault: null }, deps)).toEqual({ status: 'unreachable' });
  });

  it('on the web build never calls an http:// LAN address', async () => {
    const { deps, calls } = setup([publicInfo(PUB.url), at('/StatocystRelay/Account/Status', () => reply(200, { enabled: false }))], { web: true });
    await autoSignIn({ sid: SID, addresses: [LAN, PUB], vault: null }, deps);
    expect(calls.some((c) => c.includes('192.168.1.10'))).toBe(false);
    expect(calls[0]).toBe(`GET ${PUB.url}/System/Info/Public`);
  });
});

describe('linkAccount', () => {
  it('posts a fresh assertion with the Jellyfin token only when the plugin is enabled', async () => {
    let auth = '';
    const { deps, assertion } = setup([
      at('/StatocystRelay/Account/Status', () => reply(200, { enabled: true })),
      (u, i) => {
        if (u.pathname !== '/StatocystRelay/Account/Link') return null;
        auth = String((i.headers as Record<string, string>)['authorization']);
        return reply(204);
      },
    ]);
    expect(await linkAccount({ sid: SID, base: PUB.url, token: 'jf-token' }, deps)).toBe(true);
    expect(assertion).toHaveBeenCalledWith(SID);
    expect(auth).toContain('Token="jf-token"');
  });

  it('ignores 404/403 and never throws', async () => {
    const off = setup([]);
    expect(await linkAccount({ sid: SID, base: PUB.url, token: 't' }, off.deps)).toBe(false);
    expect(off.assertion).not.toHaveBeenCalled();
    const forbidden = setup([at('/StatocystRelay/Account/Status', () => reply(200, { enabled: true })), at('/StatocystRelay/Account/Link', () => reply(403))]);
    expect(await linkAccount({ sid: SID, base: PUB.url, token: 't' }, forbidden.deps)).toBe(false);
    const boom = setup([at('/StatocystRelay/Account/Status', () => reply(200, { enabled: true }))], { assertion: async () => { throw new Error('ot down'); } });
    expect(await linkAccount({ sid: SID, base: PUB.url, token: 't' }, boom.deps)).toBe(false);
  });
});
