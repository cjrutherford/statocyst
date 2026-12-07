import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Injector, signal } from '@angular/core';
import { parseDeepLink, type JellyfinServerView, type Track } from '@statocyst/contracts';
import { DeepLinkService, resolveDeepLink, UNKNOWN_SERVER_MESSAGE } from './deep-link.service';
import { JellyfinStore } from './jellyfin.store';
import { LibraryStore } from './library.store';
import { PlaybackStore } from './playback.store';
import { ToastStore } from './toast.store';
import { OtAuthService } from './ot-auth.service';

vi.mock('./podcast-bridge', () => ({ createCapacitorPodcastBridge: vi.fn(() => ({})) }));
vi.mock('@statocyst/playback-core', () => ({}));

const HOST = 'abcde12345.tunnel.example.org';
const ID = '0123456789abcdef0123456789abcdef';
const DASHED = '01234567-89ab-cdef-0123-456789abcdef';
const server = (over: Partial<JellyfinServerView> = {}): JellyfinServerView => ({
  id: 'srv1', url: `https://${HOST}`, name: 'Home', jellyfinId: 'jf1', version: null, connected: true, userName: 'u', ...over,
});
const track = (over: Partial<Track> = {}): Track => ({
  id: 't1', title: 'Song', artist: 'Band', album: 'A', durationMs: 1, artworkUrl: null, sourceId: 'src', sourceLabel: 'Home',
  sourceKind: 'jellyfin', jellyfinServerId: 'srv1', jellyfinItemId: ID, missing: false, ...over,
});
const link = (raw: string) => parseDeepLink(raw)!;

describe('parseDeepLink', () => {
  it('accepts a valid link', () => {
    expect(parseDeepLink(`statocyst://track/${ID}?host=${HOST}`)).toEqual({ kind: 'track', itemId: ID, host: HOST });
  });
  it('normalises a dashed id, uppercase host and an encoded host', () => {
    expect(parseDeepLink(`statocyst://track/${DASHED.toUpperCase()}?host=${encodeURIComponent(HOST.toUpperCase())}`)).toEqual({ kind: 'track', itemId: ID, host: HOST });
  });
  it('rejects bad ids', () => {
    for (const id of ['abc', ID + '0', ID.slice(1), 'g'.repeat(32), '0123-456789abcdef0123456789abcdef', '../etc']) {
      expect(parseDeepLink(`statocyst://track/${id}?host=${HOST}`), id).toBeNull();
    }
  });
  it('rejects bad hosts and junk', () => {
    for (const host of ['https://a.b', 'a.b/path', 'user@a.b', 'a.b:8443', 'a b', '-a.b', 'a..b', '.a.b', 'a.b.', '', '%zz', 'a_b.c']) {
      expect(parseDeepLink(`statocyst://track/${ID}?host=${host}`), host).toBeNull();
    }
    expect(parseDeepLink(`statocyst://track/${ID}`)).toBeNull();
    expect(parseDeepLink(`statocyst://track/${ID}?host=${HOST}&x=1`)).toBeNull();
    expect(parseDeepLink(`statocyst://track/${ID}?host=${HOST}#f`)).toBeNull();
    expect(parseDeepLink(`https://track/${ID}?host=${HOST}`)).toBeNull();
    expect(parseDeepLink(`statocyst://other/${ID}?host=${HOST}`)).toBeNull();
    expect(parseDeepLink(null)).toBeNull();
  });
});

describe('resolveDeepLink', () => {
  it('routes the direct host form (the Jellyfin host, no relay) to the matching configured server', () => {
    const jelly = 'jelly.example.com';
    const l = link(`statocyst://track/${ID}?host=${jelly}`);
    const servers = [server(), server({ id: 'srv2', url: `https://${jelly}:8920/jf`, jellyfinId: 'jf2' })];
    expect(resolveDeepLink(l, servers, [track({ id: 'other' }), track({ id: 'direct', jellyfinServerId: 'srv2' })])).toEqual({ kind: 'play', trackId: 'direct' });
    expect(resolveDeepLink(l, [server()], [track()])).toEqual({ kind: 'unknown-server' });
  });
  const l = link(`statocyst://track/${ID}?host=${HOST}`);
  it('plays a track of the matching server', () => {
    expect(resolveDeepLink(l, [server()], [track()])).toEqual({ kind: 'play', trackId: 't1' });
  });
  it('matches the host case-insensitively and a dashed library id', () => {
    expect(resolveDeepLink(l, [server({ url: `https://${HOST.toUpperCase()}:8443/jf` })], [track({ jellyfinItemId: DASHED })])).toEqual({ kind: 'play', trackId: 't1' });
  });
  it('matches the native server id', () => {
    expect(resolveDeepLink(l, [server({ id: 'entry' })], [track({ jellyfinServerId: 'jf1' })])).toEqual({ kind: 'play', trackId: 't1' });
  });
  it('reports an unknown server', () => {
    expect(resolveDeepLink(l, [server({ url: 'https://other.example.org' })], [track()])).toEqual({ kind: 'unknown-server' });
    expect(resolveDeepLink(l, [], [track()])).toEqual({ kind: 'unknown-server' });
    expect(resolveDeepLink(l, [server({ url: 'not a url' })], [track()])).toEqual({ kind: 'unknown-server' });
  });
  it('reports a matched server whose track is not synced, and ignores other servers tracks', () => {
    expect(resolveDeepLink(l, [server()], [])).toEqual({ kind: 'not-in-library', serverName: 'Home' });
    expect(resolveDeepLink(l, [server()], [track({ jellyfinServerId: 'srv2' })])).toEqual({ kind: 'not-in-library', serverName: 'Home' });
    expect(resolveDeepLink(l, [server()], [track({ sourceKind: 'local' })])).toEqual({ kind: 'not-in-library', serverName: 'Home' });
  });
});

describe('DeepLinkService', () => {
  const playTrack = vi.fn(async () => undefined);
  const error = vi.fn();
  const handleCallback = vi.fn(async () => undefined);
  const servers = signal<JellyfinServerView[]>([]);
  const tracks = signal<Track[]>([]);

  let svc: DeepLinkService;
  beforeEach(() => {
    playTrack.mockClear(); error.mockClear(); handleCallback.mockClear();
    servers.set([server()]); tracks.set([track()]);
    const injector = Injector.create({
      providers: [
        { provide: JellyfinStore, useValue: { loaded: () => true, init: vi.fn(), servers } },
        { provide: LibraryStore, useValue: { loaded: () => true, init: vi.fn(), tracks } },
        { provide: PlaybackStore, useValue: { playTrack } },
        { provide: ToastStore, useValue: { error } },
        { provide: OtAuthService, useValue: { handleCallback } },
        { provide: DeepLinkService, useClass: DeepLinkService, deps: [] },
      ],
    });
    svc = injector.get(DeepLinkService);
  });

  it('plays the matched track', async () => {
    await svc.openUrl(`statocyst://track/${DASHED}?host=${HOST}`);
    expect(playTrack).toHaveBeenCalledWith('t1');
    expect(error).not.toHaveBeenCalled();
  });
  it('shows the unknown-server message and never plays', async () => {
    servers.set([]);
    await svc.open({ kind: 'track', itemId: ID, host: HOST });
    expect(error).toHaveBeenCalledWith(UNKNOWN_SERVER_MESSAGE);
    expect(playTrack).not.toHaveBeenCalled();
  });
  it('routes an account sign-in callback to the account service, not the track flow', async () => {
    await svc.openUrl('statocyst://auth/callback?code=abc&state=xyz');
    await svc.open({ kind: 'auth-callback', state: 's2', code: 'c2' });
    expect(handleCallback).toHaveBeenCalledTimes(2);
    expect(handleCallback).toHaveBeenCalledWith({ kind: 'auth-callback', state: 'xyz', code: 'abc' });
    expect(playTrack).not.toHaveBeenCalled();
  });
  it('ignores an invalid payload or URL', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await svc.open({ kind: 'track', itemId: 'nope', host: HOST });
    await svc.open({ kind: 'track', itemId: ID, host: HOST, extra: 1 });
    await svc.openUrl(`statocyst://track/${ID}?host=https://evil`);
    expect(playTrack).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(3);
    warn.mockRestore();
  });
});
