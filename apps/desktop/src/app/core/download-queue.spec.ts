import { afterEach, expect, it, vi } from 'vitest';
import type { StatocystBridge } from '@statocyst/contracts';
import { downloadQueue } from './download-queue';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('waits on cellular, retries with the chosen profile and leaves cancelled work out of the queue', async () => {
  vi.useFakeTimers();
  let data = '';
  vi.stubGlobal('localStorage', { getItem: () => data, setItem: (_: string, value: string) => { data = value; } });
  const connection = { type: 'cellular' };
  vi.stubGlobal('navigator', { onLine: true, connection });
  const download = vi.fn().mockRejectedValueOnce(new Error('Interrupted')).mockResolvedValue({ ok: true, value: { sizeBytes: 5 } });
  const api = { settings: { get: async () => ({ downloadWifiOnly: true }) },
    downloads: { download, onProgress: () => () => {} } } as unknown as StatocystBridge;
  const queue = downloadQueue(api);
  await queue.enqueue(['a', 'a'], 'saver');
  await vi.advanceTimersByTimeAsync(1);
  expect(download).not.toHaveBeenCalled();
  expect(JSON.parse(data)[0].state).toBe('waiting');
  connection.type = 'wifi';
  await vi.advanceTimersByTimeAsync(5000);
  expect(JSON.parse(data)[0].state).toBe('retrying');
  await vi.advanceTimersByTimeAsync(2001);
  expect(download).toHaveBeenCalledTimes(2);
  expect(download).toHaveBeenLastCalledWith('a', 'saver', undefined);
  expect((await queue.queue()).done).toBe(1);
  await queue.enqueue(['b']);
  await queue.cancelQueue();
  await vi.advanceTimersByTimeAsync(1000);
  expect(download).toHaveBeenCalledTimes(2);
});
