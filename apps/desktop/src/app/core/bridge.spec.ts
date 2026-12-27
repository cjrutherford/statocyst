import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./podcast-bridge', () => ({ createCapacitorPodcastBridge: vi.fn(() => ({})) }));
vi.mock('@statocyst/playback-core', () => ({
  applyQueueCommand: vi.fn(),
  advanceAfterEnd: vi.fn(),
  createQueue: vi.fn(() => ({ entries: [], currentEntryId: null })),
  currentEntry: vi.fn(() => null),
}));

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, String(v)); }
  removeItem(k: string) { this.data.delete(k); }
}

// Hoisted, static mock whose WEB_BUILD getter reads the flag live: vitest can hand back a cached mocked module, so a
// per-test vi.doMock factory value was order-sensitive (failed in CI). load() still resets the graph so the bridge
// singleton is rebuilt per test.
const env = vi.hoisted(() => ({ web: false }));
vi.mock('../../environments/environment', () => ({
  get WEB_BUILD() {
    return env.web;
  },
}));

async function load(web: boolean) {
  env.web = web;
  vi.resetModules();
  return import('./bridge');
}

function stubWindow(extra: Record<string, unknown> = {}) {
  const win: Record<string, unknown> = {
    localStorage: new MemoryStorage(),
    location: { origin: 'https://play.example.com' },
    fetch: vi.fn(),
    ...extra,
  };
  vi.stubGlobal('window', win);
  vi.stubGlobal('localStorage', win['localStorage']);
  return win;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('bridge selection', () => {
  it('uses window.statocyst (Electron) first', async () => {
    const electron = { bridgeVersion: 1 };
    stubWindow({ statocyst: electron });
    const mod = await load(true);
    expect(mod.bridge()).toBe(electron);
  });

  it('throws outside any shell when not a web build', async () => {
    stubWindow();
    const mod = await load(false);
    expect(mod.bridgeAvailable()).toBe(false);
    expect(mod.isWebPlatform()).toBe(false);
    expect(() => mod.bridge()).toThrow(/unavailable/);
  });

  it('creates the web bridge in the web build with podcasts, direct shares and downloads', async () => {
    const win = stubWindow();
    const mod = await load(true);
    expect(mod.bridgeAvailable()).toBe(true);
    expect(mod.isWebPlatform()).toBe(true);
    expect(mod.isNativePlatform()).toBe(false);
    const b = mod.bridge();
    expect(win['statocyst']).toBe(b);
    expect(b.relay).toBeUndefined();
    expect(b.podcast).toBeDefined();
    expect(b.directShares?.createShare).toBeTypeOf('function');
    expect(b.radio).toBeUndefined();
    expect(b.downloads.supported).toBe(true);
    expect(b.downloads.enqueue).toBeUndefined();
    expect(await b.downloads.list()).toEqual([]);
    const plugins = (win['Capacitor'] as { Plugins: Record<string, Record<string, unknown>> }).Plugins;
    expect(typeof plugins['Statocyst']['playbackUrl']).toBe('function');
    expect(plugins['Statocyst']['setQueue']).toBeUndefined();
  });

  it('rejects an http server in the web bridge', async () => {
    stubWindow();
    const mod = await load(true);
    const result = await mod.bridge().jellyfin.addServer('http://jf.example.com');
    expect(result).toMatchObject({ ok: false, error: { code: 'NOT_HTTPS' } });
  });
});
