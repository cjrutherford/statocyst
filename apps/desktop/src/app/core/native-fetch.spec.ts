import { beforeEach, describe, expect, it, vi } from 'vitest';

const request = vi.fn();
vi.mock('@capacitor/core', () => ({ CapacitorHttp: { request: (...args: unknown[]) => request(...args) } }));

import { nativeFetch } from './native-fetch';

describe('nativeFetch', () => {
  beforeEach(() => request.mockReset());

  it('sends a form body as fields and returns a fetch Response', async () => {
    request.mockResolvedValue({ status: 200, headers: { 'content-type': 'application/json' }, data: '{"access_token":"a"}' });
    const response = await nativeFetch('https://ot.example/api/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'r&=x' }).toString(),
    });
    expect(request).toHaveBeenCalledWith({
      url: 'https://ot.example/api/oauth/token',
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      data: { grant_type: 'refresh_token', refresh_token: 'r&=x' },
      responseType: 'text',
    });
    expect(response.ok).toBe(true);
    expect(await response.json()).toEqual({ access_token: 'a' });
  });

  it('keeps error statuses and re-serializes parsed bodies', async () => {
    request.mockResolvedValue({ status: 400, headers: {}, data: { error: 'invalid_grant' } });
    const response = await nativeFetch('https://ot.example/api/oauth/token', { method: 'POST', body: 'x=1' });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_grant' });
    expect(request.mock.calls[0][0].data).toBe('x=1');
  });

  it('sends a JSON body as an object so it is serialised once', async () => {
    request.mockResolvedValue({ status: 200, headers: {}, data: '{}' });
    await nativeFetch('https://jf.example/StatocystRelay/Account/SignIn', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ assertion: 'a.b.c' }),
    });
    expect(request.mock.calls[0][0].data).toEqual({ assertion: 'a.b.c' });
  });

  it('handles empty responses and rejects on network failure', async () => {
    request.mockResolvedValueOnce({ status: 204, headers: {}, data: '' });
    expect((await nativeFetch('https://ot.example/api/oauth/revoke', { method: 'POST' })).status).toBe(204);
    request.mockRejectedValueOnce(new Error('offline'));
    await expect(nativeFetch('https://ot.example/api/oauth/token')).rejects.toThrow('offline');
  });
});
