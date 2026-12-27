import type { DownloadProfile, DownloadView, PodcastDownloadVariant, Track } from '@statocyst/contracts';
import type { WebPluginDeps } from './web-plugin';

interface Imported { track: Track; file: File; picture?: Blob }
interface Pin { info: DownloadView; file: Blob }

function pick(folder: boolean): Promise<File[]> {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.webkitdirectory = folder;
    if (!folder) input.accept = 'audio/*,.flac,.m4a,.opus,.ogg,.wav';
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.oncancel = () => resolve([]);
    input.click();
  });
}

async function digest(blob: Blob) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export function webMedia({ catalog, fetch }: WebPluginDeps) {
  const controllers = new Map<string, AbortController>();
  async function withDownload<T>(trackId: string, work: (controller: AbortController) => Promise<T>) {
    if (controllers.has(trackId)) throw new Error('Download already in progress.');
    const controller = new AbortController();
    controllers.set(trackId, controller);
    try { return await work(controller); }
    finally { controllers.delete(trackId); }
  }

  let report: ((data: import('@statocyst/contracts').DownloadProgress) => void) | undefined;
  const urls = new Map<string, string>();
  function objectUrl(key: string, file: Blob) {
    if (!urls.has(key)) urls.set(key, URL.createObjectURL(file));
    return urls.get(key)!;
  }
  async function remove(key: string) {
    if (!await catalog.get(key)) return { removed: false };
    await catalog.remove(key);
    for (const id of [key, key + ':art']) {
      const url = urls.get(id);
      if (url) URL.revokeObjectURL(url);
      urls.delete(id);
    }
    return { removed: true };
  }
  async function importFiles(folder: boolean) {
    const files = await pick(folder);
    const tracks: Track[] = [];
    const rejected: { path: string; message: string; code: string }[] = [];
    let duplicates = 0;
    for (const file of files) {
      if (!file.type.startsWith('audio/') && !/\.(mp3|m4a|aac|flac|ogg|opus|wav|webm)$/i.test(file.name)) continue;
      try {
        const { parseBlob } = await import('music-metadata');
        const { common, format } = await parseBlob(file, { duration: true });
        const id = 'local-' + await digest(file);
        if (await catalog.get(id)) { duplicates++; continue; }
        const pic = common.picture?.[0];
        const picture = pic && /^image\/(jpeg|png|webp)$/i.test(pic.format)
          ? new Blob([new Uint8Array(pic.data)], { type: pic.format }) : undefined;
        const track: Track = {
          id, title: common.title || file.name.replace(/\.[^.]+$/, ''), artist: common.artist || 'Unknown artist',
          albumArtist: common.albumartist || common.artist || 'Unknown artist', album: common.album || 'Unknown album',
          durationMs: Math.round((format.duration ?? 0) * 1000), sourceId: 'local', sourceLabel: 'Browser library',
          sourceKind: 'local', year: common.year, genre: common.genre?.[0], trackNo: common.track.no,
          artworkUrl: null, format: format.codec, sizeBytes: file.size, bitrate: format.bitrate, missing: false,
        };
        await catalog.set(id, { track, file, picture });
        tracks.push(track);
      } catch (error) {
        rejected.push({ path: file.name, code: 'IMPORT_FAILED', message: String(error) });
      }
    }
    return { tracks, imported: tracks.length, duplicates, rejected, cancelled: files.length === 0, sourceId: 'local', sourceLabel: 'Browser library' };
  }
  async function listDownloads() {
    const downloads: DownloadView[] = [];
    for (const key of await catalog.keys()) {
      if (!key.startsWith('pin:')) continue;
      const pin = await catalog.get(key) as Pin | undefined;
      if (pin) downloads.push(pin.info);
    }
    return { downloads };
  }
  return {
    withDownload,
    addListener(name: string, callback: typeof report) {
      if (name === 'downloadProgress') report = callback;
    },
    cancelDownload(trackId: string) { controllers.get(trackId)?.abort(); },
    pickFiles: () => importFiles(false),
    pickFolder: () => importFiles(true),
    async localTracks() {
      const tracks: Track[] = [];
      for (const key of await catalog.keys()) {
        if (!key.startsWith('local-')) continue;
        const item = await catalog.get(key) as Imported | undefined;
        if (item) tracks.push({ ...item.track, artworkUrl: item.picture ? objectUrl(key + ':art', item.picture) : null });
      }
      return tracks;
    },
    async removeTrack({ trackId }: { trackId: string }) {
      return trackId.startsWith('local-') ? remove(trackId) : { removed: false };
    },
    async localMedia(trackId: string, form?: string) {
      const key = trackId.startsWith('local-') ? trackId : 'pin:' + trackId;
      const item = await catalog.get(key) as Imported | Pin | undefined;
      if (!item || (form && 'info' in item && item.info.mediaForm !== form)) return null;
      return { url: objectUrl(key, item.file), local: true, mediaForm: 'info' in item ? item.info.mediaForm : 'audio' };
    },
    listDownloads,
    async downloadStats() {
      const { downloads } = await listDownloads();
      return { count: downloads.length, totalBytes: downloads.reduce((sum, item) => sum + item.sizeBytes, 0) };
    },
    removeDownload: ({ trackId }: { trackId: string }) => remove('pin:' + trackId),
    async pin(trackId: string, url: string, variant: PodcastDownloadVariant, form: 'audio' | 'video', profile: DownloadProfile, quotaBytes = 0,
      controller?: AbortController): Promise<DownloadView> {
      if (!controller) return withDownload(trackId, active => this.pin(trackId, url, variant, form, profile, quotaBytes, active));
      controller.signal.throwIfAborted();
      const { downloads } = await listDownloads();
      controller.signal.throwIfAborted();
      const used = downloads.reduce((sum, d) => sum + (d.trackId === trackId ? 0 : d.sizeBytes), 0);
      const storage = await globalThis.navigator?.storage?.estimate?.().catch(() => undefined);
      controller.signal.throwIfAborted();
      const free = storage?.quota ? storage.quota - (storage.usage ?? 0) : Infinity;
      const remaining = (quotaBytes || Math.min(10 * 1024 ** 3, (free + used) / 4)) - used;
      if (remaining <= 0) throw new Error('Offline limit reached. Remove downloads or raise the limit in Settings.');
      const abortStall = () => controller.abort(new Error('Download stalled'));
      let stall = setTimeout(abortStall, 45000);
      try {
        const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal });
        if (!response.ok || /^(text\/|application\/json)/i.test(response.headers.get('content-type') ?? '')) {
          throw new Error('Could not download this media file.');
        }
        const totalBytes = Number(response.headers.get('content-length')) || null;
        const converting = variant !== 'original';
        if (!converting && totalBytes && totalBytes > remaining) {
          await response.body?.cancel();
          throw new Error('This file exceeds the offline limit.');
        }
        const reader = response.body?.getReader();
        if (!reader) throw new Error('Download was empty.');
        const chunks: Blob[] = [];
        let receivedBytes = 0;
        let last = 0;
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          clearTimeout(stall);
          stall = setTimeout(abortStall, 45000);
          receivedBytes += part.value.byteLength;
          if (!converting && receivedBytes > remaining) {
            await reader.cancel();
            throw new Error('This file exceeds the offline limit.');
          }
          chunks.push(new Blob([new Uint8Array(part.value)]));
          if (Date.now() - last > 250) {
            last = Date.now();
            report?.({ trackId, receivedBytes, totalBytes, done: false, error: null });
          }
        }
        clearTimeout(stall);
        let file = new Blob(chunks, { type: response.headers.get('content-type') ?? '' });
        if (converting) {
          const { convertEpisode } = await import('./web-conversion');
          file = await convertEpisode(file, variant, controller.signal);
        }
        if (file.size > remaining) throw new Error('This file exceeds the offline limit.');
        if (!file.size) throw new Error('Download was empty.');
        const info: DownloadView = {
          trackId, localPath: 'pin:' + trackId, sizeBytes: file.size, container: file.type,
          sha256: await digest(file), verified: true, createdAt: new Date().toISOString(),
          mediaForm: form, variant, profile,
        };
        controller.signal.throwIfAborted();
        await catalog.set(info.localPath, { info, file });
        const old = urls.get(info.localPath);
        if (old) URL.revokeObjectURL(old);
        urls.delete(info.localPath);
        return info;
      } finally { clearTimeout(stall); }
    },
  };
}
