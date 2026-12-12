import { describe, expect, it, vi } from 'vitest';
import { OT_NATIVE_REDIRECT_URI } from '@statocyst/contracts';
import { buildAuthorizeUrl, codeChallengeS256, decodeClaims, OtAuthClient, OtAuthError, otConfig, randomToken, type PendingSignIn } from './ot-auth';

const jwt = (claims: object) => `h.${btoa(JSON.stringify(claims)).replace(/=+$/, '')}.s`;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function harness(handler: (url: string, init: RequestInit) => Response | Promise<Response> = () => json(200, { access_token: jwt({ email: 'a@b.c' }), refresh_token: 'rt1', expires_in: 900 })) {
  let stored: string | null = null;
  let pending: PendingSignIn | null = null;
  const calls: { url: string; body: string }[] = [];
  const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), body: String(init?.body ?? '') });
    return handler(String(url), init ?? {});
  });
  const opened: string[] = [];
  const client = new OtAuthClient({
    config: { oauthBase: 'https://ot.test/api/oauth', redirectUri: OT_NATIVE_REDIRECT_URI },
    fetch: fetchMock as unknown as typeof fetch,
    vault: { secure: true, get: async () => stored, set: async (t) => void (stored = t) },
    pending: { save: (v) => void (pending = v), load: () => pending, clear: () => void (pending = null) },
    openAuthorize: (url) => void opened.push(url),
  });
  return { client, calls, opened, stored: () => stored, setStored: (t: string | null) => void (stored = t), pending: () => pending };
}

describe('PKCE', () => {
  it('matches the RFC 7636 appendix B vector', async () => {
    expect(await codeChallengeS256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
  it('makes a 43 character verifier from 32 bytes', () => {
    expect(randomToken(32)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
  it('builds the authorize URL with S256', () => {
    const url = new URL(buildAuthorizeUrl({ oauthBase: 'https://ot.test/api/oauth', redirectUri: OT_NATIVE_REDIRECT_URI }, 'chal', 'st'));
    expect(url.pathname).toBe('/api/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ response_type: 'code', client_id: 'statocyst', code_challenge: 'chal', code_challenge_method: 'S256', state: 'st', redirect_uri: OT_NATIVE_REDIRECT_URI });
  });
  it('uses the https callback on web and honours a safe override', () => {
    expect(otConfig(true).redirectUri).toBe('https://play.statocyst.app/auth/callback');
    expect(otConfig(false, { getItem: () => 'https://staging.example/api/oauth/' }).oauthBase).toBe('https://staging.example/api/oauth');
    expect(otConfig(false, { getItem: () => 'http://evil.example/x' }).oauthBase).toBe('https://optimistic-tanuki.com/api/oauth');
  });
});

describe('decodeClaims', () => {
  it('reads the email without trusting it and survives garbage', () => {
    expect(decodeClaims(jwt({ email: 'x@y.z' })).email).toBe('x@y.z');
    expect(decodeClaims('nonsense')).toEqual({});
  });
});

describe('sign-in state', () => {
  it('stores verifier and state, then opens the browser', async () => {
    const h = harness();
    await h.client.beginSignIn();
    expect(h.pending()?.state).toBeTruthy();
    expect(new URL(h.opened[0]).searchParams.get('state')).toBe(h.pending()?.state);
  });
  it('rejects a mismatched state without consuming the pending sign-in', async () => {
    const h = harness();
    await h.client.beginSignIn();
    await expect(h.client.completeSignIn({ kind: 'auth-callback', state: 'wrong', code: 'c' })).rejects.toMatchObject({ code: 'invalid_state' });
    expect(h.pending()).not.toBeNull();
    expect(h.calls).toHaveLength(0);
  });
  it('rejects a callback with nothing pending', async () => {
    const h = harness();
    await expect(h.client.completeSignIn({ kind: 'auth-callback', state: 's', code: 'c' })).rejects.toMatchObject({ code: 'no_pending' });
  });
  it('exchanges the code once with the verifier, then refuses a replay', async () => {
    const h = harness();
    await h.client.beginSignIn();
    const state = h.pending()!.state;
    const verifier = h.pending()!.verifier;
    const snap = await h.client.completeSignIn({ kind: 'auth-callback', state, code: 'abc' });
    expect(snap).toMatchObject({ signedIn: true, email: 'a@b.c' });
    const body = new URLSearchParams(h.calls[0].body);
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code_verifier')).toBe(verifier);
    expect(h.stored()).toBe('rt1');
    await expect(h.client.completeSignIn({ kind: 'auth-callback', state, code: 'abc' })).rejects.toMatchObject({ code: 'no_pending' });
  });
  it('reports a denied sign-in', async () => {
    const h = harness();
    await h.client.beginSignIn();
    await expect(h.client.completeSignIn({ kind: 'auth-callback', state: h.pending()!.state, error: 'access_denied' })).rejects.toBeInstanceOf(OtAuthError);
  });
});

describe('refresh', () => {
  it('shares one network refresh between concurrent callers', async () => {
    const h = harness(() => json(200, { access_token: jwt({}), refresh_token: 'rt2', expires_in: 900 }));
    h.setStored('rt1');
    const tokens = await Promise.all([h.client.getAccessToken(), h.client.getAccessToken(), h.client.refresh(), h.client.getAccessToken()]);
    expect(new Set(tokens).size).toBe(1);
    expect(h.calls.filter((c) => c.url.endsWith('/token'))).toHaveLength(1);
    expect(h.stored()).toBe('rt2');
  });
  it('reuses a fresh access token without the network', async () => {
    const h = harness();
    h.setStored('rt1');
    await h.client.getAccessToken();
    await h.client.getAccessToken();
    expect(h.calls).toHaveLength(1);
  });
  it('drops the session when the refresh token is refused', async () => {
    const h = harness(() => json(400, { error: 'invalid_grant' }));
    h.setStored('rt1');
    await expect(h.client.getAccessToken()).rejects.toMatchObject({ code: 'invalid_grant' });
    expect(h.stored()).toBeNull();
    expect(h.client.snapshot().signedIn).toBe(false);
  });
  it('keeps the session on a network failure', async () => {
    const h = harness(() => json(503, {}));
    h.setStored('rt1');
    await expect(h.client.getAccessToken()).rejects.toMatchObject({ code: 'network' });
    expect(h.stored()).toBe('rt1');
  });
  it('persists a rotated token handed back by withRefreshToken', async () => {
    const h = harness();
    h.setStored('rt1');
    const out = await h.client.withRefreshToken(async (rt) => ({ result: rt, refreshToken: 'rt9' }));
    expect(out).toBe('rt1');
    expect(h.stored()).toBe('rt9');
  });
});

describe('sign out', () => {
  it('revokes at OT and clears the vault', async () => {
    const h = harness();
    h.setStored('rt1');
    await h.client.restore();
    await h.client.signOut();
    const revoke = h.calls.find((c) => c.url.endsWith('/revoke'));
    expect(new URLSearchParams(revoke!.body).get('token')).toBe('rt1');
    expect(h.stored()).toBeNull();
    expect(h.client.snapshot().signedIn).toBe(false);
  });
  it('still signs out locally when OT is unreachable', async () => {
    const h = harness(() => { throw new Error('offline'); });
    h.setStored('rt1');
    await h.client.signOut();
    expect(h.stored()).toBeNull();
  });
});

describe('jellyfin assertion and vault key grants', () => {
  const sid = 'ab'.repeat(16);
  const signedIn = async (extra: (url: string, init: RequestInit) => Response | null) => {
    const h = harness((url, init) => extra(url, init) ?? json(200, { access_token: jwt({ sub: 'u1', email: 'a@b.c' }), refresh_token: 'rt1', expires_in: 900 }));
    h.setStored('rt0');
    await h.client.restore();
    return h;
  };

  it('sends the grant with server_id and stores the rotated refresh token before returning', async () => {
    const h = await signedIn(() => json(200, { jellyfin_assertion: 'jwt.assertion.x', refresh_token: 'rt-rotated' }));
    expect(await h.client.jellyfinAssertion(sid)).toBe('jwt.assertion.x');
    const body = new URLSearchParams(h.calls[0].body);
    expect(Object.fromEntries(body)).toMatchObject({
      grant_type: 'urn:statocyst:params:oauth:grant-type:jellyfin-assertion',
      refresh_token: 'rt0',
      client_id: 'statocyst',
      server_id: sid,
    });
    expect(h.stored()).toBe('rt-rotated');
  });

  it('runs grants one at a time and uses the rotated token for the next', async () => {
    let n = 0;
    const h = await signedIn(() => json(200, { jellyfin_assertion: `a${n}`, refresh_token: `rt-${++n}` }));
    await Promise.all([h.client.jellyfinAssertion(sid), h.client.jellyfinAssertion(sid)]);
    expect(new URLSearchParams(h.calls[0].body).get('refresh_token')).toBe('rt0');
    expect(new URLSearchParams(h.calls[1].body).get('refresh_token')).toBe('rt-1');
    expect(h.stored()).toBe('rt-2');
  });

  it('caches the vault key in memory, and wipes it on sign-out', async () => {
    let issued = 0;
    const h = await signedIn((url) => (url.endsWith('/token') ? (issued++, json(200, { vault_key: 'KEY', vault_key_id: 'v1', refresh_token: `rt-${issued}` })) : null));
    expect(await h.client.vaultKey()).toEqual({ id: 'v1', key: 'KEY' });
    expect(await h.client.vaultKey()).toEqual({ id: 'v1', key: 'KEY' });
    expect(issued).toBe(1);
    expect(h.stored()).toBe('rt-1');
    await h.client.signOut();
    expect(h.stored()).toBeNull();
    await expect(h.client.vaultKey()).rejects.toMatchObject({ code: 'not_signed_in' });
  });

  it('treats 503 temporarily_unavailable as no vault, not an error', async () => {
    const h = await signedIn(() => json(503, { error: 'temporarily_unavailable' }));
    expect(await h.client.vaultKey()).toBeNull();
    expect(await h.client.vaultKey()).toBeNull();
    expect(h.calls.length).toBe(1);
    expect(h.stored()).toBe('rt0');
  });

  it('drops the session when the refresh token is refused', async () => {
    const h = await signedIn(() => json(400, { error: 'invalid_grant' }));
    await expect(h.client.jellyfinAssertion(sid)).rejects.toMatchObject({ code: 'invalid_grant' });
    expect(h.client.snapshot().signedIn).toBe(false);
  });
});

it('sends playlists directly to the configured Settings account endpoint', async () => {
  const { client, calls } = harness();
  await client.playlistRequest({method:'GET'});
  expect(calls[0].url).toBe('https://ot.test/api/oauth/playlists');
});
