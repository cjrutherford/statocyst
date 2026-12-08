import { describe, expect, it, vi } from 'vitest';
import { parseAuthCallback } from '@statocyst/contracts';
import { isRelayDoneLink, relayLoginUrl, requestWebTicket } from './relay-dashboard';

const BASE = 'https://relay.statocyst.app';
const auth = () => ({ getAccessToken: vi.fn(async () => 'tok'), refresh: vi.fn(async () => 'tok2'), invalidateAccessToken: vi.fn() });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe('requestWebTicket', () => {
  it('posts the documented request and returns the url', async () => {
    const f = vi.fn(async () => json(200, { url: `${BASE}/auth/ticket?t=abc`, expires_in: 60 }));
    const r = await requestWebTicket({ fetch: f as never, apiBase: BASE, auth: auth() }, '/billing', 'app');
    expect(r).toEqual({ url: `${BASE}/auth/ticket?t=abc`, ticket: true });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE}/v1/me/web-ticket`);
    expect(init.method).toBe('POST');
    const h = init.headers as Record<string, string>;
    expect(h['authorization']).toBe('Bearer tok');
    expect(h['content-type']).toBe('application/json');
    expect(JSON.parse(init.body as string)).toEqual({ return_to: '/billing', client: 'app' });
  });

  it('falls back to the login url on 404, 500, network errors and foreign urls', async () => {
    const fallback = { url: `${BASE}/login?return_to=%2Fbilling`, ticket: false };
    for (const f of [
      vi.fn(async () => json(404, {})),
      vi.fn(async () => json(500, {})),
      vi.fn(async () => { throw new TypeError('offline'); }),
      vi.fn(async () => json(200, { url: 'https://evil.example/x' })),
    ]) {
      expect(await requestWebTicket({ fetch: f as never, apiBase: BASE, auth: auth() }, '/billing', 'web')).toEqual(fallback);
    }
    expect(relayLoginUrl(BASE, '/billing')).toBe(fallback.url);
  });

  it('refreshes once on 401 then retries', async () => {
    const a = auth();
    const f = vi.fn().mockResolvedValueOnce(json(401, {})).mockResolvedValueOnce(json(200, { url: `${BASE}/auth/ticket?t=z` }));
    const r = await requestWebTicket({ fetch: f as never, apiBase: BASE, auth: a }, '/billing', 'web');
    expect(r.ticket).toBe(true);
    expect(a.invalidateAccessToken).toHaveBeenCalled();
    expect((f.mock.calls[1] as unknown as [string, RequestInit])[1].headers).toMatchObject({ authorization: 'Bearer tok2' });
  });

  it('falls back when the refreshed call is still 401', async () => {
    const f = vi.fn(async () => json(401, {}));
    expect((await requestWebTicket({ fetch: f as never, apiBase: BASE, auth: auth() }, '/billing', 'web')).ticket).toBe(false);
  });
});

describe('isRelayDoneLink', () => {
  it('recognises relay/done and not auth callbacks', () => {
    expect(isRelayDoneLink('statocyst://relay/done')).toBe(true);
    expect(isRelayDoneLink('statocyst://relay/done?x=1')).toBe(true);
    expect(isRelayDoneLink('statocyst://relay/other')).toBe(false);
    expect(isRelayDoneLink('statocyst://auth/callback?code=a&state=b')).toBe(false);
    expect(parseAuthCallback('statocyst://relay/done')).toBeNull();
  });
});
