import type { DownloadProfile, DownloadQueueEntry, DownloadQueueSnapshot, PodcastDownloadVariant, StatocystBridge } from '@statocyst/contracts';

type Job = DownloadQueueEntry & { profile?: DownloadProfile; variant?: PodcastDownloadVariant; retryAt?: number; id: string };
const key = 'statocyst.download-queue.v1';
const pending = (job: Job) => job.state !== 'done' && job.state !== 'failed';

export function networkWait(wifiOnly: boolean) {
  if (!navigator.onLine) return 'Waiting for a connection';
  const link = (navigator as Navigator & { connection?: { type?: string; saveData?: boolean; metered?: boolean } }).connection;
  if (wifiOnly && (link?.type === 'cellular' || link?.metered || link?.saveData)) return 'Waiting for Wi-Fi';
  return null;
}

/** Persist only IDs and choices. Resolve sessions and signed URLs afresh on each attempt. */
export function downloadQueue(api: StatocystBridge) {
  let listener: ((snapshot: DownloadQueueSnapshot) => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let activeJob: Job | undefined;
  const read = (): Job[] => JSON.parse(localStorage.getItem(key) || '[]');
  function snapshot(jobs = read()): DownloadQueueSnapshot {
    const done = jobs.filter(j => j.state === 'done').length;
    const failed = jobs.filter(j => j.state === 'failed').length;
    const left = jobs.length - done - failed;
    return { total: jobs.length, done, failed, pending: left, finished: !left, entries: jobs,
      receivedBytes: jobs.reduce((n,j) => n + j.receivedBytes, 0),
      totalBytes: jobs.reduce((n,j) => n + (j.totalBytes ?? 0), 0) || null,
      sizesKnown: jobs.every(j => !!j.totalBytes) };
  }
  function save(jobs: Job[]) {
    localStorage.setItem(key, JSON.stringify(jobs));
    const state = snapshot(jobs);
    listener?.(state);
    return state;
  }
  function update(id: string, patch: Partial<Job>) {
    const jobs = read();
    const job = jobs.find(j => j.id === id);
    if (!job) return;
    Object.assign(job, patch);
    save(jobs);
  }
  function schedule(ms = 0) {
    clearTimeout(timer);
    timer = setTimeout(() => void run(), ms);
  }
  async function step() {
    const job = read().find(pending);
    if (!job) return;
    const settings = await api.settings.get();
    const reason = networkWait(settings.downloadWifiOnly);
    if (reason) {
      if (job.waitingReason !== reason) update(job.id, { state: 'waiting', waitingReason: reason });
      return 5000;
    }
    if (job.retryAt && job.retryAt > Date.now()) return job.retryAt - Date.now();
    if (!read().some(j => j.id === job.id)) return 0;
    activeJob = job;
    update(job.id, { state: 'active', waitingReason: null, error: null });
    const unsubscribe = api.downloads.onProgress(p => {
      if (job.trackId !== p.trackId || p.done) return;
      const jobs = read();
      const active = jobs.find(j => j.id === job.id);
      if (active) {
        active.receivedBytes = p.receivedBytes;
        active.totalBytes = p.totalBytes;
        listener?.(snapshot(jobs));
      }
    });
    try {
      const result = await api.downloads.download(job.trackId, job.profile, job.variant);
      if (!result.ok) throw new Error(result.error.message);
      const size = result.value.sizeBytes;
      update(job.id, { state: 'done', receivedBytes: size, totalBytes: size });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Download failed';
      const retry = job.attempt < 3 && !/quota|offline limit|unsupported|not available|unavailable|not found/i.test(message);
      update(job.id, { state: retry ? 'retrying' : 'failed', error: message.replace(/https?:\/\/\S+/g, '[server]'),
        attempt: job.attempt + 1, retryAt: Date.now() + 2000 * 2 ** job.attempt });
    } finally {
      activeJob = undefined;
      unsubscribe();
    }
    return 0;
  }
  async function run() {
    if (running) return;
    running = true;
    try {
      // A lock is released automatically when a tab closes, including mid-download.
      const delay = navigator.locks ? await navigator.locks.request(key, step) : await step();
      if (delay !== undefined || read().some(pending)) schedule(delay);
    } catch {
      schedule(5000);
    } finally { running = false; }
  }
  return {
    ...api.downloads,
    async enqueue(ids: string[], profile?: DownloadProfile, variant?: PodcastDownloadVariant) {
      const jobs = read().filter(j => pending(j) || (j.state === 'failed' && !ids.includes(j.trackId)));
      const seen = new Set(jobs.map(j => j.trackId));
      for (const trackId of ids) {
        if (seen.has(trackId)) continue;
        seen.add(trackId);
        jobs.push({ id: crypto.randomUUID(), trackId, profile, variant, state: 'queued', attempt: 0,
          receivedBytes: 0, totalBytes: null, error: null });
      }
      const state = save(jobs);
      schedule();
      return state;
    },
    async queue() { schedule(); return snapshot(); },
    async cancelQueue() {
      clearTimeout(timer);
      const active = read().find(j => j.state === 'active');
      const empty = save([]);
      if (active) await api.downloads.cancelDownload?.(active.trackId);
      return empty;
    },
    async dismissQueue() { return save(read().filter(pending)); },
    async retryFailed() {
      const jobs = read();
      for (const j of jobs) if (j.state === 'failed') Object.assign(j, { state: 'queued', attempt: 0, retryAt: 0, error: null });
      schedule();
      return save(jobs);
    },
    onQueue(fn: (s: DownloadQueueSnapshot) => void) {
      listener = fn;
      const sync = (event: StorageEvent) => {
        if (event.key !== key && event.key !== null) return;
        const jobs = read();
        if (activeJob && !jobs.some(j => j.id === activeJob?.id)) void api.downloads.cancelDownload?.(activeJob.trackId);
        fn(snapshot(jobs));
        schedule();
      };
      const wake = () => schedule();
      window.addEventListener('storage', sync);
      window.addEventListener('online', wake);
      return () => {
        listener = undefined;
        clearTimeout(timer);
        window.removeEventListener('storage', sync);
        window.removeEventListener('online', wake);
      };
    },
  };
}
