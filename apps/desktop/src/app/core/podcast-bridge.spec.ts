import { describe, expect, it, vi } from 'vitest';

// The vitest config has no workspace path aliases; stub the shared libs.
vi.mock('@statocyst/contracts', () => ({
  ok: (value: unknown) => ({ ok: true, value }),
  fail: (code: string, message: string) => ({ ok: false, error: { code, message } }),
}));
vi.mock('@statocyst/podcast-core', () => ({
  parseChaptersJson: vi.fn((body: string) =>
    (JSON.parse(body).chapters as Array<{ startTime: number; title: string }>).map((c) => ({
      startMs: c.startTime * 1000,
      title: c.title,
      imageUrl: null,
      url: null,
    })),
  ),
  parseTranscript: vi.fn((body: string, type: string | null) => ({ kind: 'plain', text: `${type}:${body}` })),
  parsePodcastFeed: vi.fn(async () => ({
    episodes: [{ guid: 'g1', inlineChapters: [{ startMs: 5000, title: 'Inline', imageUrl: null, url: null }] }],
  })),
}));

import { createCapacitorPodcastBridge } from './podcast-bridge';

function make(episode: object, plugin: Record<string, unknown>) {
  const native: Record<string, any> = {
    getPodcastEpisode: vi.fn(async () => ({ episode })),
    listPodcastFeeds: vi.fn(async () => ({ feeds: [{ id: 'f1', feedUrl: 'https://x.test/feed.xml' }] })),
    fetchPodcastText: vi.fn(async () => ({ body: '<rss/>', finalUrl: 'https://x.test/feed.xml' })),
    ...plugin,
  };
  const bridge = createCapacitorPodcastBridge({
    plugin: () => native,
    settings: async () => ({ podcastAllowLocalNetwork: false }) as never,
  });
  return { bridge, native };
}

describe('Capacitor podcast chapters and transcripts', () => {
  it('fetches chapters through the native side-document method', async () => {
    const { bridge, native } = make(
      { episodeId: 'e1', feedId: 'f1', guid: 'g1', chaptersUrl: 'https://x.test/c.json' },
      { fetchPodcastSideDocument: vi.fn(async () => ({ body: '{"chapters":[{"startTime":3,"title":"A"}]}' })) },
    );
    const result = await bridge.getChapters!('e1');
    expect(native["fetchPodcastSideDocument"]).toHaveBeenCalledWith({
      url: 'https://x.test/c.json',
      kind: 'chapters',
      allowLocalNetwork: false,
    });
    expect(result).toEqual({ ok: true, value: [{ startMs: 3000, title: 'A', imageUrl: null, url: null }] });
  });

  it('falls back to in-feed Podlove chapters when the document fails', async () => {
    const { bridge } = make(
      { episodeId: 'e2', feedId: 'f1', guid: 'g1', chaptersUrl: 'https://x.test/c.json' },
      { fetchPodcastSideDocument: vi.fn(async () => { throw new Error('boom'); }) },
    );
    const result = await bridge.getChapters!('e2');
    expect(result).toMatchObject({ ok: true, value: [{ startMs: 5000, title: 'Inline' }] });
  });

  it('fetches and parses transcripts, and returns null without a url', async () => {
    const { bridge, native } = make(
      { episodeId: 'e3', feedId: 'f1', guid: 'g1', transcriptUrl: 'https://x.test/t.vtt', transcriptType: 'text/vtt' },
      { fetchPodcastSideDocument: vi.fn(async () => ({ body: 'WEBVTT', contentType: 'text/vtt' })) },
    );
    expect(await bridge.getTranscript!('e3')).toEqual({ ok: true, value: { kind: 'plain', text: 'text/vtt:WEBVTT' } });
    expect(native["fetchPodcastSideDocument"]).toHaveBeenCalledWith(expect.objectContaining({ kind: 'transcript' }));
    const none = make({ episodeId: 'e4', feedId: 'f1', guid: 'g1' }, {});
    expect(await none.bridge.getTranscript!('e4')).toEqual({ ok: true, value: null });
  });

  it('reports a clear failure on older native hosts', async () => {
    const { bridge } = make({ episodeId: 'e5', feedId: 'f1', guid: 'g9', chaptersUrl: 'https://x.test/c.json' }, {});
    const result = await bridge.getChapters!('e5');
    expect(result).toMatchObject({ ok: false });
  });
});
