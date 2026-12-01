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
