import { describe, expect, it, vi } from 'vitest';
import {
  WEB_SESSIONS_KEY,
  createWebPlugin,
  createWebPreferences,
  webServerUrlProblem,
  type CatalogStore,
  type SyncStorage,
} from './web-plugin';

class MemoryStorage implements SyncStorage {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
}

class MemoryCatalog implements CatalogStore {
  data = new Map<string, unknown>();
  async get(k: string) { return this.data.get(k); }
  async set(k: string, v: unknown) { this.data.set(k, v); }
  async remove(k: string) { this.data.delete(k); }
  async keys() { return [...this.data.keys()]; }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function setup(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const storage = new MemoryStorage();
  const catalog = new MemoryCatalog();
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init));
  const plugin = createWebPlugin({
    fetch: fetch as unknown as typeof globalThis.fetch,
    storage,
    catalog,
    origin: 'https://play.example.com',
  });
  return { plugin, storage, catalog, fetch };
}

const item = (id: string, name = `Song ${id}`) => ({
  Id: id,
  Name: name,
  Album: 'Album',
  AlbumArtist: 'Artist',
  Artists: ['Artist'],
  RunTimeTicks: 2_000_000_000,
  IndexNumber: 3,
  Genres: ['Rock'],
  ImageTags: { Primary: 'tagx' },
  MediaSources: [{ Container: 'flac', Bitrate: 900000, Size: 1234 }],
});

describe('webServerUrlProblem', () => {
  it('accepts https and localhost http, rejects other http', () => {
    expect(webServerUrlProblem('https://jf.example.com')).toBeNull();
    expect(webServerUrlProblem('http://localhost:8096')).toBeNull();
    expect(webServerUrlProblem('http://jf.example.com')).toMatch(/https/);
    expect(webServerUrlProblem('nonsense')).toMatch(/address/);
  });
});

describe('web plugin: discovery and login', () => {
  it('discovers a server', async () => {
    const { plugin } = setup(() => json({ Id: 'srv1', ServerName: 'Home', Version: '10.10.0', ProductName: 'Jellyfin Server' }));
    const info = await plugin.discoverServer({ url: 'https://jf.example.com/' });
    expect(info).toMatchObject({ id: 'srv1', name: 'Home', url: 'https://jf.example.com' });
  });

  it('refuses plain http without calling the network', async () => {
    const { plugin, fetch } = setup(() => json({}));
    await expect(plugin.login({ url: 'http://jf.example.com', username: 'a', password: 'b' })).rejects.toThrow(/https/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('logs in and returns the native auth shape', async () => {
    const { plugin, fetch } = setup(() => json({ AccessToken: 'tok', ServerId: 'srv1', User: { Id: 'u1', Name: 'ann' } }));
    const auth = await plugin.login({ url: 'https://jf.example.com', username: 'ann', password: 'pw' });
    expect(auth).toEqual({ serverId: 'srv1', userId: 'u1', userName: 'ann', accessToken: 'tok' });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://jf.example.com/Users/AuthenticateByName');
    expect(String((init.headers as Record<string, string>)['Authorization'])).toContain('Client="Statocyst"');
  });

  it('explains a network failure as a CORS/reachability problem', async () => {
    const { plugin } = setup(() => { throw new TypeError('Failed to fetch'); });
    await expect(plugin.discoverServer({ url: 'https://jf.example.com' })).rejects.toMatchObject({
      code: 'UNREACHABLE',
      message: expect.stringContaining('CORS'),
    });
  });
});

describe('web plugin: sessions', () => {
  it('stores sessions, lists them without tokens, and removes them', async () => {
    const { plugin, storage } = setup(() => json({}));
    await plugin.saveSession({ url: 'https://jf.example.com', userId: 'u1', token: 'secret', serverId: 'srv1' });
    expect(storage.getItem(WEB_SESSIONS_KEY)).toContain('secret');
    const listed = await plugin.listSessions();
    expect(listed.sessions).toEqual([{ serverId: 'srv1', url: 'https://jf.example.com', userId: 'u1', hasToken: true }]);
    expect(JSON.stringify(listed)).not.toContain('secret');
    await plugin.removeSession({ serverId: 'srv1' });
    expect((await plugin.listSessions()).sessions).toEqual([]);
  });

  it('validates a session: true, false on 401, null when unreachable', async () => {
    let mode: 'ok' | '401' | 'down' = 'ok';
    const { plugin } = setup(() => {
      if (mode === 'down') throw new TypeError('Failed to fetch');
      return mode === '401' ? json({}, 401) : json({ Id: 'u1', Name: 'ann' });
    });
    await plugin.saveSession({ url: 'https://jf.example.com', userId: 'u1', token: 't', serverId: 'srv1' });
    expect(await plugin.validateSession({ serverId: 'srv1' })).toEqual({ valid: true });
    mode = '401';
    expect(await plugin.validateSession({ serverId: 'srv1' })).toEqual({ valid: false });
    mode = 'down';
    expect(await plugin.validateSession({ serverId: 'srv1' })).toEqual({ valid: null });
  });
});

describe('web plugin: catalog and streaming', () => {
  async function synced() {
    const ctx = setup((url) =>
      json({ Items: url.includes('StartIndex=0') ? [item('a'), item('b')] : [item('c')], TotalRecordCount: 3 }),
    );
    await ctx.plugin.saveSession({ url: 'https://jf.example.com', userId: 'u1', token: 'tok en', serverId: 'srv1' });
    const result = await ctx.plugin.syncCatalog({
      url: 'https://jf.example.com',
      userId: 'u1',
      serverId: 'srv1',
      serverName: 'Home',
    });
    return { ...ctx, result };
  }

  it('syncs pages into a catalog and lists native-shaped tracks', async () => {
    const { plugin, result } = await synced();
    expect(result).toMatchObject({ imported: 3, total: 3 });
    const { tracks } = await plugin.listTracks();
    expect(tracks).toHaveLength(3);
    expect(tracks[0]).toMatchObject({
      id: 'jf-a',
      title: 'Song a',
      durationMs: 200000,
      sourceKind: 'jellyfin',
      sourceLabel: 'Home',
      jellyfinServerId: 'srv1',
      jellyfinItemId: 'a',
      format: 'flac',
      mediaKind: 'music',
    });
    expect(String(tracks[0]['artworkUrl'])).toContain('/Items/a/Images/Primary?tag=tagx');
    expect(String(tracks[0]['artworkUrl'])).not.toContain('tok');
    expect(await plugin.libraryStats()).toMatchObject({ tracks: 3, albums: 1, artists: 1 });
  });

  it('builds a direct stream URL carrying the session token', async () => {
    const { plugin } = await synced();
    const resolved = await plugin.playbackUrl({ trackId: 'jf-b' });
    expect(resolved.url).toBe('https://jf.example.com/Audio/b/stream?static=true&api_key=tok%20en');
    expect(resolved.local).toBe(false);
    expect((await plugin.playbackUrl({ trackId: 'jf-missing' })).url).toBeNull();
  });

  it('removes a server catalog', async () => {
    const { plugin } = await synced();
    await plugin.removeServerData({ serverId: 'srv1' });
    expect((await plugin.listTracks()).tracks).toEqual([]);
  });

  it('reports 401 during sync so the bridge signs the server out', async () => {
    const { plugin } = setup(() => json({}, 401));
    await plugin.saveSession({ url: 'https://jf.example.com', userId: 'u1', token: 't', serverId: 'srv1' });
    await expect(plugin.syncCatalog({ url: 'https://jf.example.com', serverId: 'srv1' })).rejects.toThrow(/401/);
  });

  it('uses browser imports and pins without a native playback or background queue', () => {
    const { plugin } = setup(() => json({}));
    expect(plugin.pickFiles).toBeTypeOf('function');
    expect(plugin.downloadTrack).toBeTypeOf('function');
    for (const name of ['setQueue', 'play', 'getPlaybackState', 'enqueueDownloads']) {
      expect((plugin as Record<string, unknown>)[name]).toBeUndefined();
    }
  });
});

describe('web preferences', () => {
  it('round-trips values', async () => {
    const prefs = createWebPreferences(new MemoryStorage());
    expect((await prefs.get({ key: 'theme' })).value).toBeNull();
    await prefs.set({ key: 'theme', value: 'dark' });
    expect((await prefs.get({ key: 'theme' })).value).toBe('dark');
  });
});

describe('browser media', () => {
  it('keeps a verified Jellyfin pin across reloads and removes it with its server', async () => {
    const ctx = setup(url => url.includes('/Audio/') ? new Response('media', { headers: { 'Content-Type': 'audio/mpeg' } }) :
      json({ Items: [item('song')], TotalRecordCount: 1 }));
    const server = { url: 'https://jf.example.com', userId: 'a', token: 'test', serverId: 'home' };
    await ctx.plugin.saveSession(server);
    await ctx.plugin.syncCatalog(server);
    const info = await ctx.plugin.downloadTrack({ trackId: 'jf-song', profile: 'balanced' });
    expect(info).toMatchObject({ verified: true, profile: 'balanced', sizeBytes: 5 });
    expect(ctx.fetch.mock.calls.at(-1)?.[0]).toContain('MaxStreamingBitrate=128000');
    const plugin = createWebPlugin({ ...ctx, origin: 'https://play.example.com' });
    expect(await plugin.playbackUrl({ trackId: 'jf-song' })).toMatchObject({ local: true });
    await plugin.removeServerData({ serverId: 'home' });
    expect((await plugin.listDownloads()).downloads).toEqual([]);
  });

  it('keeps completed and manually played episodes out of unplayed lists during replay', async () => {
    const { plugin } = setup(() => json({}));
    const { feed } = await plugin.savePodcastFeed({
      feedJson: JSON.stringify({ feedUrl: 'https://example.com/show' }),
      episodesJson: JSON.stringify([{ guid: 'one', pathKey: 'podcast:one' }]),
    });
    const episodeId = feed.id + '/podcast:one';
    await plugin.podcastProgress(episodeId, 90000, true);
    await plugin.podcastProgress(episodeId, 5000, false);
    expect((await plugin.getPodcastEpisode({ episodeId })).episode).toMatchObject({
      played: true, completed: true, resumePositionMs: 5000, playCount: 1,
    });
    await plugin.setPodcastEpisodePlayed({ episodeId, played: false });
    expect((await plugin.listPodcastFeeds()).feeds[0].unplayedCount).toBe(1);
    await plugin.setPodcastEpisodePlayed({ episodeId, played: true });
    await plugin.podcastProgress(episodeId, 7000, false);
    expect((await plugin.listPodcastFeeds()).feeds[0].unplayedCount).toBe(0);
  });

  it('limits directory recovery to the selected public show and shields pasted URLs', async () => {
    const url = 'https://example.com/feed';
    const ctx = setup(target => {
      if (target === url) throw new TypeError('CORS');
      return json({ results: [
        { kind: 'podcast', collectionId: 99, feedUrl: url, collectionName: 'Science & Nature' },
        { kind: 'podcast-episode', collectionId: 99, episodeGuid: 'abc', trackName: 'One', episodeUrl: 'https://example.com/media.mp3' },
      ] });
    });
    await expect(ctx.plugin.fetchPodcastText({ url })).rejects.toThrow(/publisher/);
    expect(ctx.fetch).toHaveBeenCalledTimes(1);
    await expect(ctx.plugin.fetchPodcastText({ url, appleCollectionId: '42' })).rejects.toThrow(/publisher/);
    const result = await ctx.plugin.fetchPodcastText({ url, appleCollectionId: '99' });
    expect(result.body).toContain('Science &amp; Nature');
    expect(result.body).toContain('https://example.com/media.mp3');
  });
});

it('uses the selected Jellyfin session for Instant Mix without putting its token in the URL', async () => {
  const ctx = setup(() => json({ Items: [{ Id: 'b' }, {}, { Id: 'a' }] }));
  await ctx.plugin.saveSession({ serverId: 'one', userId: 'user', token: 'secret', url: 'https://jf.example.com' });
  expect(await ctx.plugin.instantMix('two', 'a')).toEqual([]);
  expect(ctx.fetch).not.toHaveBeenCalled();
  expect(await ctx.plugin.instantMix('one', 'a')).toEqual(['b', 'a']);
  const [url, init] = ctx.fetch.mock.calls[0];
  expect(url).toBe('https://jf.example.com/Items/a/InstantMix?userId=user&limit=100');
  expect(new Headers(init?.headers).get('authorization')).toContain('Token="secret"');
});

it.each(['settings', 'URL', 'catalog', 'storage'])('cancels before fetching while awaiting %s', async stage => {
  const { plugin, catalog, fetch } = setup(() => new Response('media', { headers: { 'Content-Type': 'audio/mpeg' } }));
  const trackId = 'jf-cancel';
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let reached!: () => void;
  const ready = new Promise<void>(resolve => { reached = resolve; });
  const delay = async () => { reached(); await gate; };
  const url = 'https://jf.example.com/media';
  if (stage === 'URL') vi.spyOn(plugin, 'remoteUrl').mockImplementationOnce(async () => {
    await delay();
    return { url, local: false };
  });
  if (stage === 'catalog') vi.spyOn(catalog, 'keys').mockImplementationOnce(async () => {
    await delay();
    return [];
  });
  if (stage === 'storage') vi.stubGlobal('navigator', { storage: { estimate: delay } });
  try {
    const request = stage === 'settings' || stage === 'URL'
      ? plugin.downloadTrack({ trackId }, async () => {
          if (stage === 'settings') await delay();
          return { downloadQuality: 'original', downloadQuotaBytes: 0 };
        })
      : plugin.pin(trackId, url, 'original', 'audio', 'original');
    await ready;
    plugin.cancelDownload(trackId);
    release();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();
    expect(await catalog.get('pin:' + trackId)).toBeUndefined();
    // A cancelled attempt must release its registration for an explicit retry.
    await expect(plugin.pin(trackId, url, 'original', 'audio', 'original')).resolves.toMatchObject({ verified: true });
  } finally {
    vi.unstubAllGlobals();
  }
});
