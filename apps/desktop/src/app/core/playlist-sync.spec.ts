import { describe, expect, it, vi } from 'vitest';
import type { Track } from '@statocyst/contracts';
import { PlaylistSync, trackIndex, type StoredPlaylist } from './playlist-sync';

function accountService() {
  const snapshots = new Map<string, { revision: number; playlists: StoredPlaylist[] }>();
  return vi.fn(async (init: RequestInit) => {
    const owner = new Headers(init.headers).get('authorization')!;
    const current = snapshots.get(owner) ?? { revision: 0, playlists: [] };
    if (init.method === 'GET') return Response.json(current);
    const data = JSON.parse(String(init.body));
    if (data.revision !== current.revision) return new Response(null, { status: 409 });
    snapshots.set(owner, { ...data, revision: data.revision + 1 });
    return Response.json({ revision: data.revision + 1 });
  });
}

const mix = (id: string): StoredPlaylist => ({ id, name: id, createdAt: 1, trackIds: ['second', 'first'] });
function device(api: ReturnType<typeof accountService>, storage = new Map<string, string>()) {
  let owner = '';
  let list: StoredPlaylist[] = [];
  let offline = false;
  const failed = vi.fn();
  const auth = {
    accountId: () => owner || null,
    getAccessToken: async () => owner,
    refresh: async () => owner,
    invalidateAccessToken: vi.fn(),
    playlistRequest: async (init: RequestInit) => {
      if (offline) throw new Error('offline');
      return api(init);
    },
  };
  const sync = new PlaylistSync(
    {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    (next) => (list = next),
    (id) => id,
    failed
  );
  return {
    sync,
    storage,
    failed,
    list: () => list,
    login: (id: string) => {
      owner = id;
      sync.session(auth, !!id);
    },
    offline: (value: boolean) => (offline = value),
    create: (id: string) => sync.edit({ kind: 'create', playlist: mix(id) }),
  };
}

describe('Settings account playlists', () => {
  it('imports existing playlists once and syncs ordered creates, renames and deletes without relay setup', async () => {
    const api = accountService();
    const a = device(api, new Map([['statocyst.playlists', JSON.stringify([mix('pl_local')])]]));
    const b = device(api);
    expect(api).not.toHaveBeenCalled();
    a.login('alice');
    await a.sync.sync();
    b.login('alice');
    await b.sync.sync();
    expect(b.list()).toEqual([mix('pl_local')]);
    b.sync.edit({ kind: 'rename', id: 'pl_local', name: 'New' });
    await b.sync.sync();
    await a.sync.sync();
    expect(a.list()[0].name).toBe('New');
    a.login('');
    expect(a.list()).toEqual([]);
    a.login('bob');
    await a.sync.sync();
    expect(a.list()).toEqual([]);
    b.sync.edit({ kind: 'remove', id: 'pl_local' });
    await b.sync.sync();
    a.login('alice');
    await a.sync.sync();
    expect(a.list()).toEqual([]);
  });

  it('rebases concurrent edits and persists pending offline deletes across restart', async () => {
    const api = accountService();
    const a = device(api),
      b = device(api);
    a.login('alice');
    b.login('alice');
    a.create('pl_a');
    b.create('pl_b');
    await Promise.all([a.sync.sync(), b.sync.sync()]);
    await a.sync.sync();
    expect(
      a
        .list()
        .map((p) => p.id)
        .sort()
    ).toEqual(['pl_a', 'pl_b']);
    a.offline(true);
    a.sync.edit({ kind: 'remove', id: 'pl_b' });
    await a.sync.sync();
    expect(a.failed).toHaveBeenLastCalledWith(true);
    b.create('pl_c');
    await b.sync.sync();
    const restored = device(api, a.storage);
    restored.login('alice');
    await restored.sync.sync();
    await b.sync.sync();
    expect(b.list().map((p) => p.id)).toEqual(['pl_c', 'pl_a']);
  });

  it('discards a delayed response after an account switch', async () => {
    const api = accountService();
    const a = device(api);
    let release!: (value: Response) => void;
    api.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    a.login('alice');
    await Promise.resolve();
    a.login('bob');
    release(Response.json({ revision: 1, playlists: [mix('pl_private')] }));
    await a.sync.sync();
    expect(a.list()).toEqual([]);
  });

  it('resolves different local IDs by recording and retains unavailable references until the library loads', () => {
    const track = { id: '/private/a.flac', title: 'A', artist: 'Artist', album: 'Album', durationMs: 15000 } as Track;
    const ref = trackIndex([track], []).encode(track.id);
    expect(ref).not.toContain('private');
    expect(trackIndex([], []).resolve(ref)).toBe(ref);
    expect(trackIndex([{ ...track, id: 'other' }], []).resolve(ref)).toBe('other');
  });
});
