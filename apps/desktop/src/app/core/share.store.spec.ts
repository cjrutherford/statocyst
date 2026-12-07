import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import type { JellyfinServerView, RelayStatus, ShareSummary, Track } from '@statocyst/contracts';
import { DIRECT_PROBE_TTL_MS, ShareStore, normalizeDirectInfo, shareTarget } from './share.store';

vi.mock('./podcast-bridge', () => ({ createCapacitorPodcastBridge: vi.fn(() => ({})) }));
vi.mock('@statocyst/playback-core', () => ({}));

const HOST = 'abcde12345.tunnel.example.org';
const hostEntry = (relayHost: string) => ({ relayHost, deviceId: 'd', deviceName: 'n', pluginSpkiSha256: 'a', pairedAt: null, certNotAfter: null });
const status = (over: Partial<RelayStatus> = {}): RelayStatus => ({
  hosts: over.paired === false ? [] : [hostEntry(HOST)],
  paired: true, relayHost: HOST, deviceId: 'd', deviceName: 'n', pluginSpkiSha256: 'a', pairedAt: null, certNotAfter: null, ...over,
});
const HOST2 = 'fghij67890.tunnel.example.org';
const two = (): RelayStatus => status({ hosts: [hostEntry(HOST), hostEntry(HOST2)] });
const server = (over: Partial<JellyfinServerView> = {}): JellyfinServerView => ({
  id: 'srv1', url: `https://${HOST}`, name: 'Home', jellyfinId: 'jf1', version: null, connected: true, userName: 'u', ...over,
});
const track = (over: Partial<Track> = {}): Track => ({
  id: 't1', title: 'Song', artist: 'Band', album: 'A', durationMs: 1, artworkUrl: null, sourceId: 'src', sourceLabel: 'Home',
  sourceKind: 'jellyfin', jellyfinServerId: 'srv1', jellyfinItemId: 'item1', missing: false, ...over,
});

describe('share menu visibility rule', () => {
  it('shows for a Jellyfin track on the paired relay server', () => {
    expect(shareTarget(track(), [server()], status())).toEqual({ mode: 'relay', serverId: 'srv1', itemId: 'item1' });
  });
  it('matches any of several paired relay hosts', () => {
    const other = server({ id: 'srv2', url: `https://${HOST2.toUpperCase()}`, jellyfinId: 'jf2' });
    expect(shareTarget(track(), [server(), other], two())).toEqual({ mode: 'relay', serverId: 'srv1', itemId: 'item1' });
    expect(shareTarget(track({ jellyfinServerId: 'srv2' }), [server(), other], two())).toEqual({ mode: 'relay', serverId: 'srv2', itemId: 'item1' });
    expect(shareTarget(track({ jellyfinServerId: 'srv2' }), [server(), other], status())).toBeNull();
  });
  it('matches the Capacitor native id (the Jellyfin id)', () => {
    expect(shareTarget(track({ jellyfinServerId: 'jf1' }), [server({ id: 'entry' })], status())).toEqual({ mode: 'relay', serverId: 'jf1', itemId: 'item1' });
  });
  it('hides when not paired, or the server is on another host, signed out or plain http', () => {
    expect(shareTarget(track(), [server()], status({ paired: false, relayHost: null }))).toBeNull();
    expect(shareTarget(track(), [server()], null)).toBeNull();
    expect(shareTarget(track(), [server({ url: 'https://jelly.home.lan' })], status())).toBeNull();
    expect(shareTarget(track(), [server({ url: `http://${HOST}` })], status())).toBeNull();
    expect(shareTarget(track(), [server({ connected: false })], status())).toBeNull();
    expect(shareTarget(track(), [], status())).toBeNull();
  });
  it('hides for local tracks and tracks without server or item ids', () => {
    expect(shareTarget(track({ sourceKind: 'local' }), [server()], status())).toBeNull();
    expect(shareTarget(track({ jellyfinServerId: null }), [server()], status())).toBeNull();
    expect(shareTarget(track({ jellyfinItemId: undefined }), [server()], status())).toBeNull();
  });
});

describe('direct share target', () => {
  const PUBLIC = 'jelly.example.com';
  const pub = (over: Partial<JellyfinServerView> = {}) => server({ url: `https://${PUBLIC}`, ...over });
  const on = new Set(['srv1']);
  it('applies to a connected server whose plugin said enabled, whatever its connection URL', () => {
    expect(shareTarget(track(), [pub()], null, on)).toEqual({ mode: 'direct', serverId: 'srv1', itemId: 'item1' });
    expect(shareTarget(track(), [pub()], status({ paired: false, relayHost: null }), on)).toEqual({ mode: 'direct', serverId: 'srv1', itemId: 'item1' });
  });
  it('does not judge the connection URL: http and LAN servers get direct once the plugin said enabled', () => {
    for (const url of [`http://${PUBLIC}`, 'https://192.168.1.5:8920', 'http://nas.local:8096', 'https://jellyfin']) {
      expect(shareTarget(track(), [pub({ url })], null, on), url).toEqual({ mode: 'direct', serverId: 'srv1', itemId: 'item1' });
    }
  });
  it('is hidden when not probed enabled or signed out', () => {
    expect(shareTarget(track(), [pub()], null)).toBeNull();
    expect(shareTarget(track(), [pub()], null, new Set(['other']))).toBeNull();
    expect(shareTarget(track(), [pub({ connected: false })], null, on)).toBeNull();
  });
  it('relay wins when both apply', () => {
    expect(shareTarget(track(), [server()], status(), on)).toEqual({ mode: 'relay', serverId: 'srv1', itemId: 'item1' });
    expect(shareTarget(track(), [pub()], status(), on)).toEqual({ mode: 'direct', serverId: 'srv1', itemId: 'item1' });
  });
});

describe('ShareStore', () => {
  let relayApi: { createShare: ReturnType<typeof vi.fn>; listShares: ReturnType<typeof vi.fn>; deleteShare: ReturnType<typeof vi.fn> };
  let dialogs: { choose: ReturnType<typeof vi.fn>; alert: ReturnType<typeof vi.fn> };
  let toasts: { success: ReturnType<typeof vi.fn>; push: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };
  let store: ShareStore;
  const write = vi.fn();

  const row: ShareSummary = { id: 'a', itemId: 'item1', title: 'Song', artist: 'Band', createdAt: 'c', expiresAt: 'e', consumedAt: null, status: 'active' };

  beforeEach(() => {
    relayApi = { createShare: vi.fn(), listShares: vi.fn().mockResolvedValue({ ok: true, value: [row] }), deleteShare: vi.fn() };
    write.mockReset().mockResolvedValue(undefined);
    (globalThis as any).window = { statocyst: { relay: { status: vi.fn(), ...relayApi } } };
    vi.stubGlobal('navigator', { clipboard: { writeText: write } });
    dialogs = { choose: vi.fn().mockResolvedValue('168'), alert: vi.fn().mockResolvedValue(undefined) };
    toasts = { success: vi.fn(), push: vi.fn(), error: vi.fn() };
    const relay = { supported: signal(true), status: signal<RelayStatus | null>(status()), init: vi.fn() };
    const jellyfin = { servers: signal([server()]), loaded: signal(true), init: vi.fn() };
    store = new ShareStore(relay as any, jellyfin as any, dialogs as any, toasts as any);
    (store as any).hasShares.set(true);
  });

  it('creates with the chosen expiry, copies the link and shows it on desktop', async () => {
    relayApi.createShare.mockResolvedValue({ ok: true, value: { id: 'a', url: 'https://x/s/t', expiresAt: 'e' } });
    expect(await store.share(track())).toBe(true);
    expect(relayApi.createShare).toHaveBeenCalledWith('srv1', 'item1', 168);
    expect(write).toHaveBeenCalledWith('https://x/s/t');
    expect(toasts.success).toHaveBeenCalled();
    expect(dialogs.alert.mock.calls[0][0].message).toContain('https://x/s/t');
  });

  it('uses the share sheet on a native app and falls back to the clipboard when it fails', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    (globalThis as any).window.Capacitor = { isNativePlatform: () => true };
    vi.stubGlobal('navigator', { share, clipboard: { writeText: write } });
    relayApi.createShare.mockResolvedValue({ ok: true, value: { id: 'a', url: 'https://x/s/t', expiresAt: 'e' } });
    await store.share(track());
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://x/s/t' }));
    expect(write).not.toHaveBeenCalled();
    share.mockRejectedValueOnce(new Error('no target'));
    await store.share(track());
    expect(write).toHaveBeenCalledWith('https://x/s/t');
  });

  it('does nothing when cancelled, hidden, or the relay refuses', async () => {
    dialogs.choose.mockResolvedValueOnce(null);
    expect(await store.share(track())).toBe(false);
    expect(await store.share(track({ sourceKind: 'local' }))).toBe(false);
    expect(relayApi.createShare).not.toHaveBeenCalled();
    relayApi.createShare.mockResolvedValue({ ok: false, error: { code: 'sharing_disabled', message: 'x' } });
    expect(await store.share(track())).toBe(false);
    expect(toasts.error).toHaveBeenCalledWith('Sharing is turned off', expect.any(String));
  });

  it('lists shares for the relay server and revokes (a vanished link counts as revoked)', async () => {
    await store.refresh();
    expect(relayApi.listShares).toHaveBeenCalledWith('srv1');
    expect(store.shares()).toEqual([{ ...row, mode: 'relay', serverId: 'srv1', serverName: 'Home' }]);
    relayApi.deleteShare.mockResolvedValueOnce({ ok: false, error: { code: 'not_found', message: 'x' } });
    await store.revoke('a');
    expect(relayApi.deleteShare).toHaveBeenCalledWith('srv1', 'a');
    expect(toasts.push).toHaveBeenCalledWith('Link revoked');
    relayApi.deleteShare.mockResolvedValueOnce({ ok: false, error: { code: 'unreachable', message: 'x' } });
    await store.revoke('a');
    expect(toasts.error).toHaveBeenCalled();
  });

  it('lists and revokes shares per relayed server', async () => {
    const other = server({ id: 'srv2', url: `https://${HOST2}`, name: 'Cabin', jellyfinId: 'jf2' });
    (store as any).relay.status.set(two());
    (store as any).jellyfin.servers.set([server(), other]);
    relayApi.listShares.mockImplementation(async (id: string) => ({ ok: true, value: [{ ...row, id: `s-${id}` }] }));
    await store.refresh();
    expect(relayApi.listShares.mock.calls.map((c) => c[0])).toEqual(['srv1', 'srv2']);
    expect(store.shares().map((r) => [r.id, r.serverName])).toEqual([['s-srv1', 'Home'], ['s-srv2', 'Cabin']]);
    relayApi.deleteShare.mockResolvedValue({ ok: true, value: null });
    await store.revoke('s-srv2');
    expect(relayApi.deleteShare).toHaveBeenCalledWith('srv2', 's-srv2');
    expect(store.targetFor(track({ jellyfinServerId: 'srv2' }))).toMatchObject({ mode: 'relay', serverId: 'srv2' });
  });

  describe('direct mode', () => {
    const direct = { ...row, id: 'd1' };
    beforeEach(() => {
      relayApi.createShare.mockReset();
      (globalThis as any).window.statocyst.relay.directShareInfo = vi.fn().mockResolvedValue({ ok: true, value: { enabled: true, baseUrl: 'https://jelly.example.com', reason: null } });
      const relay = { supported: signal(true), status: signal<RelayStatus | null>(status({ paired: false, relayHost: null })), init: vi.fn() };
      const jellyfin = { servers: signal([server({ url: 'https://jelly.example.com' })]), loaded: signal(true), init: vi.fn() };
      store = new ShareStore(relay as any, jellyfin as any, dialogs as any, toasts as any);
      (store as any).hasShares.set(true);
      (store as any).hasDirect.set(true);
    });

    const info = () => (globalThis as any).window.statocyst.relay.directShareInfo as ReturnType<typeof vi.fn>;
    const make = (relayOver: Record<string, unknown>, servers = [server({ url: 'http://192.168.1.5:8096' })]) => {
      const relay = { supported: signal(false), status: signal<RelayStatus | null>(null), init: vi.fn(), ...relayOver };
      const jellyfin = { servers: signal(servers), loaded: signal(true), init: vi.fn() };
      const st = new ShareStore(relay as any, jellyfin as any, dialogs as any, toasts as any);
      return { st, jellyfin };
    };

    it('shares directly when relay is unsupported or its status throws', async () => {
      for (const relayOver of [{ supported: signal(false) }, { init: vi.fn().mockRejectedValue(new Error('boom')) }]) {
        const { st } = make(relayOver);
        await st.ensureLoaded();
        expect(st.supported()).toBe(true);
        expect(st.sharingActive()).toBe(true);
        expect(st.targetFor(track())).toEqual({ mode: 'direct', serverId: 'srv1', itemId: 'item1' });
        expect(st.relayServers()).toEqual([]);
      }
    });

    it('probes a LAN http server on its stored URL; an http baseUrl is rejected', async () => {
      const { st } = make({});
      await st.ensureLoaded();
      expect(info()).toHaveBeenCalledWith('srv1');
      expect(st.targetFor(track())?.mode).toBe('direct');
      info().mockResolvedValue({ ok: true, value: { enabled: true, baseUrl: 'http://pub.example.com', reason: null } });
      const { st: bad } = make({});
      await bad.ensureLoaded();
      expect(bad.targetFor(track())).toBeNull();
      expect(bad.directNote(server())).toContain('https');
      expect(normalizeDirectInfo({ enabled: true, baseUrl: 'not a url', reason: null }).enabled).toBe(false);
    });

    it('retries failed probes and only caches definitive answers', async () => {
      info().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ok: false, error: { code: 'missing_token', message: 'x' } });
      const { st } = make({});
      (st as any).hasShares.set(true);
      await st.probeDirect();
      expect(st.targetFor(track())).toBeNull();
      await st.probeDirect();
      expect(info()).toHaveBeenCalledTimes(2);
      expect(st.targetFor(track())).toBeNull();
      await st.probeDirect();
      expect(info()).toHaveBeenCalledTimes(3);
      expect(st.targetFor(track())?.mode).toBe('direct');
      await st.probeDirect();
      expect(info()).toHaveBeenCalledTimes(3);
    });

    it('re-probes after the TTL, and when forced', async () => {
      vi.useFakeTimers();
      try {
        const { st } = make({});
        await st.probeDirect();
        vi.advanceTimersByTime(DIRECT_PROBE_TTL_MS - 1000);
        await st.probeDirect();
        expect(info()).toHaveBeenCalledTimes(1);
        await st.probeDirect(true);
        expect(info()).toHaveBeenCalledTimes(2);
        vi.advanceTimersByTime(1000);
        await st.probeDirect(true);
        expect(info()).toHaveBeenCalledTimes(2);
        vi.advanceTimersByTime(DIRECT_PROBE_TTL_MS);
        await st.probeDirect();
        expect(info()).toHaveBeenCalledTimes(3);
      } finally {
        vi.useRealTimers();
      }
    });

    it('exposes the disabled reason per server', async () => {
      info().mockResolvedValue({ ok: true, value: { enabled: false, baseUrl: null, reason: 'no_public_url' } });
      const { st } = make({});
      await st.probeDirect();
      expect(st.targetFor(track())).toBeNull();
      expect(st.directNote(server())).toContain('Public URL');
      info().mockResolvedValue({ ok: true, value: { enabled: false, baseUrl: null, reason: 'sharing_disabled' } });
      await new Promise((r) => setTimeout(r, 0));
      vi.useFakeTimers();
      vi.setSystemTime(Date.now() + 6000);
      await st.probeDirect(true);
      vi.useRealTimers();
      expect(st.directNote(server())).toContain('turned off');
    });

    it('probes once per server and caches the answer', async () => {
      await store.probeDirect();
      await store.probeDirect();
      expect((globalThis as any).window.statocyst.relay.directShareInfo).toHaveBeenCalledTimes(1);
      expect(store.targetFor(track())).toEqual({ mode: 'direct', serverId: 'srv1', itemId: 'item1' });
    });

    it('treats a probe error as not available', async () => {
      (globalThis as any).window.statocyst.relay.directShareInfo.mockResolvedValue({ ok: false, error: { code: 'plugin_missing', message: 'x' } });
      await store.probeDirect();
      expect(store.targetFor(track())).toBeNull();
    });

    it('creates, lists and revokes in direct mode', async () => {
      await store.probeDirect();
      relayApi.createShare.mockResolvedValue({ ok: true, value: { id: 'd1', url: 'https://jelly.example.com/StatocystShare/t', expiresAt: 'e' } });
      expect(await store.share(track())).toBe(true);
      expect(relayApi.createShare).toHaveBeenCalledWith('srv1', 'item1', 168, 'direct');
      relayApi.listShares.mockResolvedValue({ ok: true, value: [direct] });
      await store.refresh();
      expect(relayApi.listShares).toHaveBeenCalledWith('srv1', 'direct');
      expect(store.shares()).toEqual([{ ...direct, mode: 'direct', serverId: 'srv1', serverName: 'Home' }]);
      relayApi.deleteShare.mockResolvedValue({ ok: true, value: null });
      await store.revoke('d1', 'direct');
      expect(relayApi.deleteShare).toHaveBeenCalledWith('srv1', 'd1', 'direct');
    });

    it('shows the friendly message for a missing public address', async () => {
      await store.probeDirect();
      relayApi.createShare.mockResolvedValue({ ok: false, error: { code: 'no_public_url', message: 'x' } });
      expect(await store.share(track())).toBe(false);
      expect(toasts.error).toHaveBeenCalledWith('No public address', 'Set a public HTTPS address in the Statocyst plugin settings');
    });
  });
});
