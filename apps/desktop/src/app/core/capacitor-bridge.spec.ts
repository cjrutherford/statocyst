import { albumKey } from '@statocyst/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CapacitorBridge } from './capacitor-bridge';

// The vitest config has no workspace path aliases; the queue model is unused here.
vi.mock('./podcast-bridge', () => ({ createCapacitorPodcastBridge: vi.fn(() => ({})) }));
vi.mock('@statocyst/playback-core', () => ({
  applyQueueCommand: vi.fn(),
  advanceAfterEnd: vi.fn(),
  createQueue: vi.fn(() => ({ entries: [], currentEntryId: null })),
  currentEntry: vi.fn(() => null),
}));

class MemoryStorage {
  private data = new Map<string, string>();
  get length() { return this.data.size; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, String(v)); }
  removeItem(k: string) { this.data.delete(k); }
  keys() { return [...this.data.keys()]; }
}

interface Native { sessions: Map<string, any>; plugin: any }

function install(initial: any[] = [], failSave = false): { storage: MemoryStorage; native: Native } {
  const storage = new MemoryStorage();
  const sessions = new Map<string, any>(initial.map((s) => [s.serverId, s]));
  const plugin = {
    listSessions: vi.fn(async () => ({
      sessions: [...sessions.values()].map((s) => ({
        serverId: s.serverId, url: s.url, userId: s.userId, hasToken: !!s.token,
      })),
    })),
    saveSession: vi.fn(async (s: any) => {
      if (failSave) throw new Error('keystore down');
      sessions.set(s.serverId, s);
    }),
    removeSession: vi.fn(async ({ serverId }: any) => { sessions.delete(serverId); }),
    login: vi.fn(async () => ({ accessToken: 'tok-new', userId: 'u2', userName: 'bob', serverId: 'jf2' })),
    syncCatalog: vi.fn(async () => ({ total: 1, imported: 1 })),
  };
  (globalThis as any).localStorage = storage;
  (globalThis as any).window = { Capacitor: { Plugins: { Statocyst: plugin } } };
  return { storage, native: { sessions, plugin } };
}

const server = (over: object = {}) => ({
  id: 'jf1', jellyfinId: 'jf1', url: 'https://jf.example', name: 'JF', connected: true, userName: 'amy', ...over,
});
const tick = () => new Promise((r) => setTimeout(r, 0));

it('groups Android track artwork fallbacks by tags while preserving real Jellyfin album IDs', async () => {
  const { native } = install();
  native.plugin.listTracks = async () => ({
    tracks: ['first', 'second', 'third'].map(item => ({
      id: 'jf-' + item, sourceKind: 'jellyfin', jellyfinServerId: 'home', jellyfinItemId: item,
      artist: 'Band', album: 'Record', albumId: item === 'third' ? 'edition' : item,
      artworkUrl: 'https://localhost/art/' + item,
    })),
  });
  const [first, second, third] = await new CapacitorBridge().listTracks();
  expect(first).toMatchObject({ albumId: null, jellyfinItemId: 'first', artworkUrl: 'https://localhost/art/first' });
  expect(albumKey(first)).toBe(albumKey(second));
  expect(third.albumId).toBe('edition');
  expect(albumKey(first)).not.toBe(albumKey(third));
});

describe('CapacitorBridge Jellyfin session storage', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('migrates legacy localStorage tokens to native and removes them', async () => {
    const { storage, native } = install();
    storage.setItem('statocyst.jellyfin.servers', JSON.stringify([server()]));
    storage.setItem('statocyst.jellyfin.token.jf1', 'legacy-token');
    storage.setItem('statocyst.jellyfin.userId.jf1', 'u1');
    new CapacitorBridge();
    await tick();
    expect(native.sessions.get('jf1')).toMatchObject({ token: 'legacy-token', userId: 'u1', url: 'https://jf.example' });
    expect(storage.keys().filter((k) => k.includes('.token.'))).toEqual([]);
    expect(storage.getItem('statocyst.jellyfin.userId.jf1')).toBeNull();
  });

  it('does not overwrite an existing native session and still removes the legacy token', async () => {
    const { storage, native } = install([{ serverId: 'jf1', url: 'https://jf.example', userId: 'u1', token: 'native-token' }]);
    storage.setItem('statocyst.jellyfin.servers', JSON.stringify([server()]));
    storage.setItem('statocyst.jellyfin.token.jf1', 'old');
    storage.setItem('statocyst.jellyfin.userId.jf1', 'u1');
    new CapacitorBridge();
    await tick();
    expect(native.plugin.saveSession).not.toHaveBeenCalled();
    expect(native.sessions.get('jf1').token).toBe('native-token');
    expect(storage.getItem('statocyst.jellyfin.token.jf1')).toBeNull();
  });

  it('keeps the legacy token when the native save fails so it can retry', async () => {
    const { storage } = install([], true);
    storage.setItem('statocyst.jellyfin.servers', JSON.stringify([server()]));
    storage.setItem('statocyst.jellyfin.token.jf1', 'legacy-token');
    storage.setItem('statocyst.jellyfin.userId.jf1', 'u1');
    new CapacitorBridge();
    await tick();
    expect(storage.getItem('statocyst.jellyfin.token.jf1')).toBe('legacy-token');
  });

  it('never drops a native session just because localStorage has no token', async () => {
    const { storage, native } = install([{ serverId: 'jf1', url: 'https://jf.example', userId: 'u1', token: 't' }]);
    storage.setItem('statocyst.jellyfin.servers', JSON.stringify([server()]));
    new CapacitorBridge();
    await tick();
    expect(native.plugin.removeSession).not.toHaveBeenCalled();
    expect(native.sessions.has('jf1')).toBe(true);
  });

  it('login saves to native and never writes the token to localStorage', async () => {
    const { storage, native } = install();
    storage.setItem('statocyst.jellyfin.servers', JSON.stringify([server({ id: 'tmp', jellyfinId: '', connected: false })]));
    const bridge: any = new CapacitorBridge();
    const result = await bridge.jellyfin.login('https://jf.example', 'bob', 'pw');
    expect(result.ok).toBe(true);
    expect(native.sessions.get('jf2')).toMatchObject({ token: 'tok-new', userId: 'u2' });
    for (const k of storage.keys()) expect(storage.getItem(k)).not.toContain('tok-new');
    expect(storage.keys().some((k) => k.includes('.token.'))).toBe(false);
  });

  it('a direct sign-in stays connected when the stream probe is inconclusive, and only a rejected token signs out', async () => {
    const { storage, native } = install();
    storage.setItem('statocyst.jellyfin.servers', JSON.stringify([server({ id: 'tmp', jellyfinId: '', connected: false })]));
    const bridge: any = new CapacitorBridge();
    expect((await bridge.jellyfin.login('https://jf.example', 'bob', 'pw')).ok).toBe(true);
    // Native answers null for 404/redirect/5xx on the probe item (see JellyfinClient.probeStream).
    native.plugin.validateSession = vi.fn(async () => ({ valid: null }));
    expect((await bridge.jellyfin.listServers())[0]).toMatchObject({ connected: true, userName: 'bob' });
    native.plugin.validateSession = vi.fn(async () => ({ valid: false }));
    expect((await bridge.jellyfin.listServers())[0].connected).toBe(false);
  });

  it('sync reads userId from native and sends no token from the renderer', async () => {
    const { storage, native } = install([{ serverId: 'jf1', url: 'https://jf.example', userId: 'u1', token: 't' }]);
    storage.setItem('statocyst.jellyfin.servers', JSON.stringify([server()]));
    const bridge: any = new CapacitorBridge();
    const result = await bridge.jellyfin.sync('jf1');
    expect(result.ok).toBe(true);
    const args = native.plugin.syncCatalog.mock.calls[0][0];
    expect(args.userId).toBe('u1');
    expect(args.token).toBeUndefined();
  });
});

describe('CapacitorBridge relay wiring', () => {
  it('is absent when the native StatocystRelay plugin is not registered', () => {
    install();
    const bridge: any = new CapacitorBridge();
    expect(bridge.relay).toBeUndefined();
  });

  it('forwards pair, status and unpair to the native plugin and passes RelayResult through', async () => {
    install();
    const status = { paired: true, relayHost: 'a.tunnel.example.net', deviceId: 'd', deviceName: 'Pixel', pluginSpkiSha256: 'ab', pairedAt: 'p', certNotAfter: 'n' };
    const relay = {
      pair: vi.fn(async () => ({ ok: true, value: status })),
      status: vi.fn(async () => status),
      unpair: vi.fn(async () => ({ ...status, paired: false })),
    };
    (globalThis as any).window.Capacitor.Plugins.StatocystRelay = relay;
    const bridge: any = new CapacitorBridge();
    // A single-identity native status gains `hosts` derived from the top-level fields.
    expect(await bridge.relay.pair('a.tunnel.example.net', 'K7QD-M2X9PW', 'Pixel')).toEqual({
      ok: true,
      value: { ...status, hosts: [{ relayHost: 'a.tunnel.example.net', deviceId: 'd', deviceName: 'Pixel', pluginSpkiSha256: 'ab', pairedAt: 'p', certNotAfter: 'n' }] },
    });
    expect(relay.pair).toHaveBeenCalledWith({ host: 'a.tunnel.example.net', code: 'K7QD-M2X9PW', deviceName: 'Pixel' });
    expect((await bridge.relay.status()).paired).toBe(true);
    expect((await bridge.relay.unpair()).hosts).toEqual([]);
    await bridge.relay.unpair('a.tunnel.example.net');
    expect(relay.unpair).toHaveBeenLastCalledWith({ host: 'a.tunnel.example.net' });
  });

  it('forwards share calls with the native argument names and hides them on an older plugin', async () => {
    install();
    const ok = { ok: true, value: { id: 's', url: 'https://x/s/t', expiresAt: 'e' } };
    const relay: any = {
      pair: vi.fn(), status: vi.fn(), unpair: vi.fn(),
      createShare: vi.fn(async () => ok),
      listShares: vi.fn(async () => ({ ok: true, value: [] })),
      deleteShare: vi.fn().mockRejectedValueOnce(new Error('boom')),
    };
    (globalThis as any).window.Capacitor.Plugins.StatocystRelay = relay;
    const bridge: any = new CapacitorBridge();
    expect(await bridge.relay.createShare('jf1', 'item', 24)).toEqual(ok);
    expect(relay.createShare).toHaveBeenCalledWith({ serverId: 'jf1', itemId: 'item', expiresInHours: 24 });
    expect(await bridge.relay.listShares('jf1')).toEqual({ ok: true, value: [] });
    expect(relay.listShares).toHaveBeenCalledWith({ serverId: 'jf1' });
    expect((await bridge.relay.deleteShare('jf1', 's')).error.code).toBe('internal_error');
    expect(relay.deleteShare).toHaveBeenCalledWith({ serverId: 'jf1', id: 's' });
    delete relay.createShare;
    const old: any = new CapacitorBridge();
    expect(old.relay.createShare).toBeUndefined();
    expect(typeof old.relay.pair).toBe('function');
  });

  it('maps a native rejection to an internal_error result and keeps expected failures as results', async () => {
    install();
    const relay = { pair: vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({ ok: false, error: { code: 'wrong_code', message: 'x' } }), status: vi.fn(), unpair: vi.fn() };
    (globalThis as any).window.Capacitor.Plugins.StatocystRelay = relay;
    const bridge: any = new CapacitorBridge();
    expect((await bridge.relay.pair('h.example.net', 'c', 'n')).error.code).toBe('internal_error');
    expect((await bridge.relay.pair('h.example.net', 'c', 'n')).error.code).toBe('wrong_code');
  });
});

describe('CapacitorBridge native state mirroring', () => {
  const nativeState = (over: object = {}) => ({
    state: 'buffering', entryId: 'e1', trackId: 'ep1', positionMs: 0, durationMs: 1000,
    shuffle: false, repeat: 'off', ...over,
  });

  it('leaves buffering when the native position ticker proves playback', () => {
    install();
    const bridge: any = new CapacitorBridge();
    const events: any[] = [];
    bridge.playback.onEvent((e: any) => events.push(e));
    bridge.adoptNativeState(nativeState());
    expect(bridge.snapshot.state).toBe('buffering');
    bridge.adoptNativePosition({ positionMs: 1500, durationMs: 1000 });
    expect(bridge.snapshot.state).toBe('playing');
    expect(events.filter((e) => e.type === 'stateChanged').pop().snapshot.state).toBe('playing');
  });

  it('tags state events with the podcast context when a podcast episode is playing', () => {
    install();
    const bridge: any = new CapacitorBridge();
    bridge.tracks.set('ep1', { id: 'ep1', title: 'Ep', mediaKind: 'podcast' });
    const events: any[] = [];
    bridge.playback.onEvent((e: any) => events.push(e));
    bridge.adoptNativeQueue({ entries: [{ entryId: 'e1', trackId: 'ep1' }], currentEntryId: 'e1' });
    bridge.adoptNativeState(nativeState({ state: 'playing' }));
    const state = events.filter((e) => e.type === 'stateChanged').pop();
    expect(state.snapshot.context).toBe('podcast');
  });
});

describe('CapacitorBridge context ownership', () => {
  const nativeState = (over: object = {}) => ({
    state: 'playing', entryId: 'e1', trackId: 'ep1', positionMs: 0, durationMs: 1000,
    shuffle: false, repeat: 'off', ...over,
  });
  const setup = () => {
    install();
    const bridge: any = new CapacitorBridge();
    bridge.tracks.set('ep1', { id: 'ep1', title: 'Ep', mediaKind: 'podcast' });
    bridge.tracks.set('song', { id: 'song', title: 'Judith', mediaKind: 'music' });
    const events: any[] = [];
    bridge.playback.onEvent((e: any) => events.push(e));
    const states = () => events.filter((e) => e.type === 'stateChanged').map((e) => e.snapshot);
    // An external podcast start reports the native queue holding the episode.
    const podcastQueue = () =>
      bridge.adoptNativeQueue({ entries: [{ entryId: 'e1', trackId: 'ep1' }], currentEntryId: 'e1' });
    podcastQueue();
    return { bridge, events, states, podcastQueue };
  };

  it('music started while a podcast plays leaves the podcast context inactive', async () => {
    const { bridge, states } = setup();
    bridge.adoptNativeState(nativeState());
    expect(bridge.activeContext).toBe('podcast');
    bridge.pushQueueToNative = vi.fn(async () => {
      // Native still reports the outgoing podcast while the queue is swapped.
      bridge.adoptNativeState(nativeState({ state: 'paused' }));
    });
    await bridge.switchContext('music');
    bridge.adoptNativeState(nativeState({ trackId: 'song', entryId: 'm1' }));
    expect(bridge.activeContext).toBe('music');
    const last = states().pop();
    expect(last).toMatchObject({ context: 'music', active: true });
    expect(last.track?.id).toBe('song');
    const podcast = states().filter((s) => s.context === 'podcast').pop();
    expect(podcast.active).toBe(false);
  });

  it('podcast started while music is active takes over and reaches playing', async () => {
    const { bridge, states, podcastQueue } = setup();
    bridge.adoptNativeState(nativeState({ state: 'buffering', trackId: 'song', entryId: 'm1' }));
    expect(bridge.activeContext).toBe('music');
    podcastQueue();
    bridge.adoptNativeState(nativeState({ state: 'buffering' }));
    expect(bridge.activeContext).toBe('podcast');
    expect(states().find((s) => s.context === 'music' && !s.active)).toBeTruthy();
    bridge.adoptNativeState(nativeState({ state: 'playing' }));
    const last = states().pop();
    expect(last).toMatchObject({ context: 'podcast', active: true, state: 'playing' });
  });

  it('podcast to music: late podcast events after the switch do not pull the context back', async () => {
    const { bridge, states, podcastQueue } = setup();
    bridge.adoptNativeState(nativeState());
    expect(bridge.snapshot.track?.id).toBe('ep1');
    bridge.pushQueueToNative = vi.fn(async () => undefined);
    await bridge.switchContext('music');
    // Native reports the music queue it was handed.
    bridge.adoptNativeQueue({ entries: [{ entryId: 'm1', trackId: 'song' }], currentEntryId: 'm1' });
    // Native events queued before the switch land after it resolved.
    bridge.adoptNativeState(nativeState({ state: 'paused' }));
    bridge.adoptNativeState(nativeState({ state: 'buffering', trackId: 'song', entryId: 'm1' }));
    bridge.adoptNativeState(nativeState({ state: 'playing', trackId: 'song', entryId: 'm1' }));
    expect(bridge.activeContext).toBe('music');
    expect(states().pop()).toMatchObject({ context: 'music', active: true, state: 'playing' });
    expect(states().filter((s) => s.context === 'podcast').pop().active).toBe(false);
    // A late podcast event after the new music track was reported is still stale.
    bridge.adoptNativeState(nativeState({ state: 'paused' }));
    expect(bridge.activeContext).toBe('music');
    expect(states().pop()).toMatchObject({ context: 'music', active: true });
    // An external podcast start afterwards still works.
    podcastQueue();
    bridge.adoptNativeState(nativeState({ state: 'playing' }));
    expect(bridge.activeContext).toBe('podcast');
  });

  it('music playing from the queue native reported while the podcast context is active recovers to music', () => {
    const { bridge, states } = setup();
    bridge.adoptNativeState(nativeState());
    expect(bridge.activeContext).toBe('podcast');
    // A corrupted session: native plays music while the renderer thinks podcast.
    bridge.adoptNativeQueue({ entries: [{ entryId: 'm1', trackId: 'song' }], currentEntryId: 'm1' });
    bridge.adoptNativeState(nativeState({ trackId: 'song', entryId: 'm1' }));
    expect(bridge.activeContext).toBe('music');
    expect(states().pop()).toMatchObject({ context: 'music', active: true });
    expect(states().filter((s) => s.context === 'podcast').pop().active).toBe(false);
    expect(bridge.contexts.music.entries.map((e: any) => e.entryId)).toEqual(['m1']);
    expect(bridge.contexts.podcast.entries).toEqual([]);
  });

  it('a stale buffering podcast recovers to playing on a position tick', () => {
    const { bridge, states } = setup();
    bridge.adoptNativeState(nativeState({ state: 'buffering' }));
    bridge.adoptNativePosition({ positionMs: 2000, durationMs: 1000 });
    expect(states().pop()).toMatchObject({ context: 'podcast', state: 'playing' });
  });
});

describe('CapacitorBridge shuffle up-next', () => {
  it('exposes the native shuffled play order in the queue snapshot', async () => {
    install();
    const bridge: any = new CapacitorBridge();
    bridge.adoptNativeQueue({
      entries: [{ entryId: 'a', trackId: 't1' }, { entryId: 'b', trackId: 't2' }, { entryId: 'c', trackId: 't3' }],
      currentEntryId: 'a',
      upcoming: ['c', 'b'],
    });
    bridge.adoptNativeState({
      state: 'playing', entryId: 'a', trackId: 't1', positionMs: 0, durationMs: 1,
      shuffle: true, repeat: 'off', upcoming: ['c', 'b'],
    });
    expect((await bridge.playback.getQueue()).upcomingEntryIds).toEqual(['c', 'b']);
    bridge.adoptNativeState({
      state: 'playing', entryId: 'a', trackId: 't1', positionMs: 0, durationMs: 1,
      shuffle: false, repeat: 'off', upcoming: null,
    });
    expect((await bridge.playback.getQueue()).upcomingEntryIds).toBeUndefined();
  });
});
