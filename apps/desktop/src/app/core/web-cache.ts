import type { CatalogStore } from './web-plugin';

interface Entry { file: Blob; used: number }

export function rollingCache(catalog: CatalogStore) {
  let port: MessagePort | undefined;
  let budget = 2 * 1024 ** 3;
  let activeUrl = '';
  const key = (id: string) => 'stream:' + id;
  const get = async (name: string) => await catalog.get(name) as Entry | undefined;
  async function prune(limit: number) {
    const keys = (await catalog.keys()).filter(name => name.startsWith('stream:'));
    const entries = [];
    let bytes = 0;
    for (const name of keys) {
      const entry = await get(name);
      if (!entry) continue;
      entries.push({ name, used: entry.used, size: entry.file.size });
      bytes += entry.file.size;
    }
    let removed = 0;
    for (const entry of entries.sort((a, b) => a.used - b.used)) {
      if (bytes <= limit) break;
      await catalog.remove(entry.name);
      bytes -= entry.size;
      removed++;
    }
    return { bytes, removed, entries: entries.length - removed };
  }
  return {
    async cacheStats({ budgetBytes }: { budgetBytes: number }) {
      budget = budgetBytes;
      const { bytes, entries } = await prune(budget);
      return { bytes, entries, budgetBytes, pressure: bytes >= budget };
    },
    async cacheClear() {
      port?.close();
      port = undefined;
      return { removed: (await prune(0)).removed };
    },
    async cacheReconcile() {
      return { removedEntries: (await prune(budget)).removed, removedOrphans: 0 };
    },
    async forgetStreams(ids: Set<string>) {
      port?.close();
      port = undefined;
      for (const name of await catalog.keys()) {
        if (name.startsWith('stream:') && ids.has(name.slice(7))) await catalog.remove(name);
      }
    },
    async cachedStream(id: string) {
      const item = await get(key(id));
      if (!item) return null;
      await catalog.set(key(id), { file: item.file, used: Date.now() }).catch(() => {});
      if (activeUrl) URL.revokeObjectURL(activeUrl);
      activeUrl = URL.createObjectURL(item.file);
      return { url: activeUrl, local: true };
    },
    observeStream(id: string, url: string, budgetBytes: number) {
      const worker = globalThis.navigator?.serviceWorker?.controller;
      if (!worker) return;
      budget = budgetBytes;
      port?.close();
      const { port1, port2 } = new MessageChannel();
      port = port1;
      port1.onmessage = ({ data }) => {
        port1.close();
        if (port !== port1 || !(data instanceof Blob) || data.size > budget) return;
        void prune(budget - data.size).then(async () => {
          if (port === port1) await catalog.set(key(id), { file: data, used: Date.now() });
        }).catch(() => {}); // Quota pressure must never interrupt playback.
      };
      worker.postMessage({ type: 'cache-play', url, limit: budget }, [port2]);
    },
  };
}
