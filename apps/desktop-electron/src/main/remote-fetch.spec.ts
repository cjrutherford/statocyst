import { describe, expect, it, vi } from 'vitest';
import {
  assertPublicUrl,
  createPublicUrlGuard,
  fetchFollowingRedirects,
  RemoteFetchError,
} from './remote-fetch';

function redirect(location: string, status = 302): Response {
  return new Response(null, { status, headers: { location } });
}

describe('fetchFollowingRedirects', () => {
  it('strips Authorization on a cross-origin hop and keeps Range', async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      seen.push({ url, headers: init?.headers as Record<string, string> });
      return seen.length === 1 ? redirect('https://cdn.other.test/a.mp3') : new Response('ok');
    }) as unknown as typeof fetch;
    await fetchFollowingRedirects('https://jf.example.com/Audio/1/stream', {
      headers: { Authorization: 'MediaBrowser Token="secret"', Range: 'bytes=0-' },
      fetchImpl,
    });
    expect(seen[0]!.headers['Authorization']).toContain('secret');
    expect(seen[1]!.headers['Authorization']).toBeUndefined();
    expect(seen[1]!.headers['Range']).toBe('bytes=0-');
  });

  it('keeps Authorization on a same-origin hop', async () => {
    const seen: Array<Record<string, string>> = [];
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      seen.push(init?.headers as Record<string, string>);
      return seen.length === 1 ? redirect('/other/path') : new Response('ok');
    }) as unknown as typeof fetch;
    await fetchFollowingRedirects('https://jf.example.com/Audio/1/stream', {
      headers: { Authorization: 'secret' },
      fetchImpl,
    });
    expect(seen[1]!['Authorization']).toBe('secret');
  });

  it('bounds the number of redirects', async () => {
    const fetchImpl = (async () => redirect('https://a.test/loop')) as unknown as typeof fetch;
    await expect(
      fetchFollowingRedirects('https://a.test/loop', { fetchImpl, maxRedirects: 3 }),
    ).rejects.toMatchObject({ code: 'TOO_MANY_REDIRECTS' });
  });

  it('times out when headers never arrive', async () => {
    const fetchImpl = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        );
      })) as unknown as typeof fetch;
    await expect(
      fetchFollowingRedirects('https://a.test/x', { fetchImpl, connectTimeoutMs: 20 }),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('applies the guard to the enclosure and to every redirect hop', async () => {
    const guard = createPublicUrlGuard({
      allowLocalNetwork: () => false,
      lookupImpl: (async () => [{ address: '93.184.216.34', family: 4 }]) as never,
    });
    const fetchImpl = vi.fn(async () => redirect('http://169.254.169.254/latest/meta-data'));
    await expect(
      fetchFollowingRedirects('https://cdn.example.com/a.mp3', {
        guard,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toBeInstanceOf(RemoteFetchError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('assertPublicUrl', () => {
  const lookupImpl = (async () => [{ address: '10.0.0.5', family: 4 }]) as never;

  it.each(['http://127.0.0.1/a.mp3', 'http://169.254.169.254/x', 'http://10.1.2.3/a.mp3'])(
    'rejects %s',
    async (url) => {
      await expect(assertPublicUrl(url, { allowLocalNetwork: false })).rejects.toMatchObject({
        code: 'BLOCKED',
      });
    },
  );

  it('rejects hostnames resolving to private addresses', async () => {
    await expect(
      assertPublicUrl('https://sneaky.example.com/a', { allowLocalNetwork: false, lookupImpl }),
    ).rejects.toMatchObject({ code: 'BLOCKED' });
  });

  it('allows private addresses when allowLocalNetwork, but never link-local', async () => {
    await expect(
      assertPublicUrl('http://127.0.0.1/a.mp3', { allowLocalNetwork: true }),
    ).resolves.toBeUndefined();
    await expect(
      assertPublicUrl('http://10.1.2.3/a.mp3', { allowLocalNetwork: true }),
    ).resolves.toBeUndefined();
    await expect(
      assertPublicUrl('http://169.254.169.254/x', { allowLocalNetwork: true }),
    ).rejects.toMatchObject({ code: 'BLOCKED' });
  });
});
