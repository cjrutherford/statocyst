import { describe, expect, it } from 'vitest';
import { JellyfinError, requestJson } from './jellyfin-client';

describe('requestJson timeout', () => {
  it('rejects with UNREACHABLE when the server never answers', async () => {
    const fetchImpl = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        );
      })) as unknown as typeof fetch;
    const started = Date.now();
    await expect(requestJson(fetchImpl, 'https://jf.test/x', {}, 30)).rejects.toBeInstanceOf(
      JellyfinError,
    );
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
