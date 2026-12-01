import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() }, net: {} }));

import { RollingThroughput } from '@statocyst/playback-core';
import { proxyRemoteStream } from './protocol';

const publicLookup = (async () => [{ address: '93.184.216.34', family: 4 }]) as never;
const identity = { client: 'S', device: 'D', deviceId: 'id', version: '1' };

function req(): Request {
  return new Request('statocyst-media://track/abc', { headers: { range: 'bytes=0-9' } });
}

describe('proxyRemoteStream', () => {
  it('does not leak the Jellyfin token to a cross-origin redirect target', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, headers: init?.headers as Record<string, string> });
      return calls.length === 1
        ? new Response(null, { status: 302, headers: { location: 'https://evil.test/x' } })
        : new Response('audio', { status: 200 });
    }) as unknown as typeof fetch;
    const res = await proxyRemoteStream(
      { kind: 'jellyfin', serverUrl: 'https://jf.example.com', itemId: 'i', token: 'tok' },
      req(),
      identity,
      new RollingThroughput(8000),
      { fetchImpl },
    );
    expect(res.status).toBe(200);
    expect(calls[0]!.headers['Authorization']).toContain('tok');
    expect(calls[1]!.headers['Authorization']).toBeUndefined();
    expect(calls[1]!.headers['Range']).toBe('bytes=0-9');
  });

  it('blocks podcast enclosures on private hosts and private redirect hops', async () => {
    const fetchImpl = vi.fn(async () => new Response('x')) as unknown as typeof fetch;
    const direct = await proxyRemoteStream(
      { kind: 'podcast', url: 'http://10.0.0.8/a.mp3' },
      req(),
      identity,
      new RollingThroughput(8000),
      { fetchImpl },
    );
    expect(direct.status).toBe(502);
    expect(fetchImpl).not.toHaveBeenCalled();

    const hop = vi.fn(async () =>
      new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/a' } }),
    ) as unknown as typeof fetch;
    const redirected = await proxyRemoteStream(
      { kind: 'podcast', url: 'https://cdn.example.com/a.mp3' },
      req(),
      identity,
      new RollingThroughput(8000),
      { fetchImpl: hop, lookupImpl: publicLookup },
    );
    expect(redirected.status).toBe(502);
    expect(hop).toHaveBeenCalledTimes(1);
  });

  it('allows local podcast hosts when allowLocalNetwork is on', async () => {
    const fetchImpl = vi.fn(async () => new Response('x')) as unknown as typeof fetch;
    const res = await proxyRemoteStream(
      { kind: 'podcast', url: 'http://127.0.0.1/a.mp3' },
      req(),
      identity,
      new RollingThroughput(8000),
      { fetchImpl, allowLocalNetwork: () => true },
    );
    expect(res.status).toBe(200);
  });
});
