import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, rename, rm, stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { buildAudioStreamUrl, type ClientIdentity } from '@statocyst/jellyfin-client';
import type {
  DownloadProfile,
  DownloadProgress,
  DownloadStats,
  DownloadSummary,
  DownloadView,
  PodcastDownloadVariant,
  Result,
} from '@statocyst/contracts';
import { fail, ok } from '@statocyst/contracts';
import type { StatocystDatabase, StoredDownload, StoredTrack } from '@statocyst/persistence';
import type { Logger } from './logger';
import {
  createPublicUrlGuard,
  fetchFollowingRedirects,
  RemoteFetchError,
  remoteAuthorization,
  type UrlGuard,
} from './remote-fetch';

/** Upper bound for a single download; larger responses are aborted. */
export const MAX_DOWNLOAD_BYTES = 4 * 1024 * 1024 * 1024;
/** Abort when no bytes arrive for this long. */
export const DOWNLOAD_STALL_TIMEOUT_MS = 60_000;

export interface RemoteDownloadSource {
  url: string;
  headers?: Record<string, string>;
}

export interface DownloadServiceOptions {
  database: StatocystDatabase;
  downloadsDirectory: string;
  logger: Logger;
  identity: ClientIdentity;
  resolveRemoteTrack: (sourceId: string) => Promise<{ serverUrl: string; token: string } | null>;
  /** Direct enclosure URLs for non-Jellyfin sources (podcasts). */
  resolveDirectMedia?: (track: StoredTrack) => Promise<RemoteDownloadSource | null>;
  /** User-provided ffmpeg binary for podcast compression; defaults to PATH. */
  ffmpegPath?: string;
  /** Whether podcast hosts on the local network may be downloaded. Default: blocked. */
  allowLocalNetwork?: () => boolean;
  lookupImpl?: typeof import('node:dns/promises').lookup;
  fetchImpl?: typeof fetch;
  maxDownloadBytes?: number;
  stallTimeoutMs?: number;
  connectTimeoutMs?: number;
}

class DownloadFetchError extends Error {
  constructor(
    readonly code: 'UNAUTHORIZED' | 'MEDIA_UNAVAILABLE',
    message: string,
  ) {
    super(message);
    this.name = 'DownloadFetchError';
  }
}

function extensionFromType(value: string | null): string | null {
  const type = (value ?? '').toLowerCase();
  if (type.includes('mpeg')) return 'mp3';
  if (type.includes('mp4') || type.includes('aac') || type.includes('m4a')) return 'm4a';
  if (type.includes('ogg') || type.includes('opus')) return 'ogg';
  if (type.includes('webm')) return 'webm';
  if (type.includes('wav')) return 'wav';
  const match = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(value ?? '');
  return match ? match[1]!.toLowerCase() : null;
}

/** A Transform that hashes and counts bytes as they stream through. */
class HashTransform extends Transform {
  receivedBytes = 0;
  private readonly hash = createHash('sha256');
  constructor(
    private readonly onChunk?: (received: number) => void,
    private readonly maxBytes = Number.POSITIVE_INFINITY,
  ) {
    super();
  }
  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null, data?: Buffer) => void): void {
    this.receivedBytes += chunk.length;
    if (this.receivedBytes > this.maxBytes) {
      callback(new Error(`The download exceeds the ${this.maxBytes} byte limit`));
      return;
    }
    this.hash.update(chunk);
    this.onChunk?.(this.receivedBytes);
    callback(null, chunk);
  }
  digest(): string {
    return this.hash.digest('hex');
  }
}

export function savedForm(variant: PodcastDownloadVariant | undefined, original: 'audio' | 'video') {
  return variant === 'audio-only' ? 'audio' : variant?.startsWith('video-') ? 'video' : original;
}

export class DownloadService {
  private readonly active = new Map<string, AbortController>();
  cancel(trackId: string) { this.active.get(trackId)?.abort(); }

  constructor(private readonly options: DownloadServiceOptions) {}

  private get database(): StatocystDatabase {
    return this.options.database;
  }

  async download(
    trackId: string,
    onProgress?: (progress: DownloadProgress) => void,
    variant: PodcastDownloadVariant = 'original',
    requestedProfile: DownloadProfile = 'original',
    quotaBytes = 0,
  ): Promise<Result<DownloadSummary>> {
    const track = await this.database.getTrack(trackId).catch(() => null);
    if (!track) return fail('TRACK_NOT_FOUND', 'The track does not exist');

    const episode =
      track.sourceKind === 'podcast'
        ? await this.database.getPodcastEpisodeByMediaItemId(trackId).catch(() => null)
        : null;
    const selection = this.selectPodcastSource(track, episode, variant);
    if (!selection) {
      return fail('UNSUPPORTED_MEDIA', 'This compression preset is not available for the episode');
    }

    const profile = track.sourceKind === 'jellyfin' ? requestedProfile : 'original';
    const container = profile !== 'original' ? 'mp3' : selection.container ?? track.format ?? track.ext ?? null;
    const ext = profile !== 'original' ? 'mp3' : selection.extension ?? (track.ext || container || 'bin').toLowerCase();
    await mkdir(this.options.downloadsDirectory, { recursive: true });
    const finalPath = join(this.options.downloadsDirectory, `${trackId}.${ext}`);
    const tmpPath = `${finalPath}.part.${ext}`;
    const sourcePath = `${finalPath}.source.${
      variant === 'video-480p' || variant === 'video-720p' ? 'mp4' : (track.ext || 'bin').toLowerCase()
    }`;

    if (this.active.has(trackId)) return fail('INVALID_ARGUMENT', 'Download already in progress.');
    const controller = new AbortController();
    this.active.set(trackId, controller);
    try {
      const remote = selection.transcode ? null : await this.resolveRemote(track, selection.url, profile);
      if (selection.transcode) {
        const source = await this.resolveRemote(
          { path: selection.url, sourceKind: 'podcast' } as StoredTrack,
          selection.url,
        );
        if (!source) throw new Error('The source URL is not allowed');
        await this.fetchToFile(trackId, source, true, sourcePath, onProgress);
        onProgress?.({ trackId, receivedBytes: 0, totalBytes: null, done: false, error: null });
        await this.transcode(sourcePath, tmpPath, variant, controller.signal);
        await rm(sourcePath, { force: true }).catch(() => undefined);
        const digest = await this.hashFile(tmpPath);
        await this.finishDownload(trackId, finalPath, tmpPath, digest, selection.container, profile, variant, quotaBytes);
      } else if (remote) {
        const digest = await this.fetchToFile(
          trackId,
          remote,
          track.sourceKind !== 'jellyfin',
          tmpPath,
          onProgress,
        );
        await this.finishDownload(trackId, finalPath, tmpPath, digest, container, profile, variant, quotaBytes);
      } else {
        // Local/demo tracks are copied verbatim.
        await copyFile(track.path, tmpPath);
        const digest = await this.hashFile(tmpPath);
        await this.finishDownload(trackId, finalPath, tmpPath, digest, container, profile, variant, quotaBytes);
      }

      const summary = await this.summary(trackId, finalPath, container);
      onProgress?.({ trackId, receivedBytes: summary.sizeBytes, totalBytes: summary.sizeBytes, done: true, error: null });
      this.options.logger.info('download.completed', {
        trackId,
        bytes: summary.sizeBytes,
        variant,
      });
      return ok(summary);
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      await rm(sourcePath, { force: true }).catch(() => undefined);
      if (error instanceof DownloadFetchError) return fail(error.code, error.message);
      const message = error instanceof Error ? error.message : String(error);
      this.options.logger.warn('download.failed', { trackId, error: message, variant });
      onProgress?.({ trackId, receivedBytes: 0, totalBytes: null, done: true, error: message });
      return fail('INTERNAL_ERROR', message);
    } finally {
      this.active.delete(trackId);
    }
  }

  private selectPodcastSource(
    track: StoredTrack,
    episode: Awaited<ReturnType<StatocystDatabase['getPodcastEpisodeByMediaItemId']>>,
    variant: PodcastDownloadVariant,
  ): {
    url: string;
    extension: string | null;
    container: string | null;
    transcode: boolean;
  } | null {
    if (variant === 'original') {
      return { url: track.path, extension: track.ext || null, container: track.format ?? null, transcode: false };
    }
    if (track.sourceKind !== 'podcast') {
      return { url: track.path, extension: track.ext || null, container: track.format ?? null, transcode: false };
    }
    if (variant === 'audio-only') {
      const audio = episode?.alternates.find((alternate) => alternate.form === 'audio');
      if (audio) {
        return {
          url: audio.url,
          extension: extensionFromType(audio.type ?? audio.url),
          container: audio.type,
          transcode: false,
        };
      }
      if (track.mediaForm === 'audio') {
        return { url: track.path, extension: track.ext || null, container: track.format ?? null, transcode: false };
      }
      return { url: track.path, extension: 'm4a', container: 'audio/mp4', transcode: true };
    }
    const video = episode?.alternates.find((alternate) => alternate.form === 'video');
    const source = video?.url ?? (track.mediaForm === 'video' ? track.path : null);
    if (!source) return null;
    return {
      url: source,
      extension: 'mp4',
      container: 'video/mp4',
      transcode: true,
    };
  }

  /**
   * Streams a remote source into `target`, returning its sha256. Follows
   * redirects (credentials are dropped cross-origin), guards non-Jellyfin
   * hosts against private addresses, and enforces connect/stall/size limits.
   */
  private async fetchToFile(
    trackId: string,
    remote: RemoteDownloadSource,
    guarded: boolean,
    target: string,
    onProgress?: (progress: DownloadProgress) => void,
  ): Promise<string> {
    const maxBytes = this.options.maxDownloadBytes ?? MAX_DOWNLOAD_BYTES;
    const stallMs = this.options.stallTimeoutMs ?? DOWNLOAD_STALL_TIMEOUT_MS;
    const controller = this.active.get(trackId)!;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(
        () => controller.abort(new Error('The download stalled')),
        stallMs,
      );
    };
    const guard: UrlGuard | undefined = guarded
      ? createPublicUrlGuard({
          allowLocalNetwork: this.options.allowLocalNetwork ?? (() => false),
          lookupImpl: this.options.lookupImpl,
        })
      : undefined;
    try {
      let response: Response;
      try {
        ({ response } = await fetchFollowingRedirects(remote.url, {
          headers: remote.headers,
          guard,
          signal: controller.signal,
          fetchImpl: this.options.fetchImpl,
          connectTimeoutMs: this.options.connectTimeoutMs,
        }));
      } catch (error) {
        if (error instanceof RemoteFetchError) {
          throw new DownloadFetchError(
            'MEDIA_UNAVAILABLE',
            error.code === 'BLOCKED' ? 'The source URL is not allowed' : error.message,
          );
        }
        throw new DownloadFetchError('MEDIA_UNAVAILABLE', 'The source did not respond');
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => undefined);
        if (response.status === 401 || response.status === 403) {
          throw new DownloadFetchError('UNAUTHORIZED', 'The stored session was rejected');
        }
        throw new DownloadFetchError(
          'MEDIA_UNAVAILABLE',
          `The source returned HTTP ${response.status}`,
        );
      }
      const totalBytes = response.headers.get('content-length');
      const total = totalBytes ? Number(totalBytes) : null;
      if (total !== null && total > maxBytes) {
        await response.body.cancel().catch(() => undefined);
        throw new Error(`The download exceeds the ${maxBytes} byte limit`);
      }
      const transform = new HashTransform((received) => {
        arm();
        onProgress?.({ trackId, receivedBytes: received, totalBytes: total, done: false, error: null });
      }, maxBytes);
      arm();
      await pipeline(
        Readable.fromWeb(response.body as import('node:stream/web').ReadableStream),
        transform,
        createWriteStream(target),
        { signal: controller.signal },
      );
      return transform.digest();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async transcode(
    source: string,
    target: string,
    variant: PodcastDownloadVariant,
    signal: AbortSignal,
  ): Promise<void> {
    const binary = this.options.ffmpegPath ?? process.env['STATOCYST_FFMPEG'] ?? 'ffmpeg';
    const args =
      variant === 'audio-only'
        ? ['-y', '-i', source, '-vn', '-c:a', 'aac', '-b:a', '64k', '-ac', '1', target]
        : [
            '-y',
            '-i',
            source,
            '-vf',
            `scale=-2:min(ih\\,${variant === 'video-480p' ? 480 : 720})`,
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '23',
            '-c:a',
            'aac',
            '-b:a',
            '96k',
            '-movflags',
            '+faststart',
            target,
          ];
    await new Promise<void>((resolve, reject) => {
      const child = spawn(binary, args, { signal, stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = `${stderr}${chunk.toString()}`.slice(-2000);
      });
      child.on('error', () => {
        reject(
          new Error(
            'ffmpeg is required for compressed downloads. Install ffmpeg or set STATOCYST_FFMPEG.',
          ),
        );
      });
      child.on('close', (code) => {
        if (code === 0) {
          resolve();
          return;
        }
        // Do not put ffmpeg stderr in the user/log message: it can contain the
        // signed source URL. The exit code is enough for diagnostics.
        this.options.logger.warn('download.transcode.failed', {
          trackId: 'redacted',
          code,
          stderrLength: stderr.length,
        });
        reject(new Error(`ffmpeg exited with code ${code}`));
      });
    });
  }

  private async resolveRemote(
    track: StoredTrack,
    url: string,
    profile: DownloadProfile = 'original',
  ): Promise<RemoteDownloadSource | null> {
    const direct = this.options.resolveDirectMedia
      ? await this.options.resolveDirectMedia(track).catch(() => null)
      : null;
    if (direct && direct.url === url) return direct;
    if (/^https?:\/\//i.test(url)) return { url };
    if (track.sourceKind !== 'jellyfin') return null;
    const remote = await this.options.resolveRemoteTrack(track.sourceId);
    if (!remote) return null;
    return {
      url: buildAudioStreamUrl({
        baseUrl: remote.serverUrl,
        itemId: track.path,
        mode: profile === 'original' ? 'direct' : 'transcode',
        maxBitrateKbps: profile === 'saver' ? 96 : 128,
      }),
      headers: { Authorization: remoteAuthorization(this.options.identity, remote.token) },
    };
  }

  async remove(trackId: string): Promise<Result<{ removed: boolean }>> {
    const record = await this.database.getDownload(trackId);
    if (!record) return ok({ removed: false });
    await rm(record.localPath, { force: true }).catch(() => undefined);
    const removed = await this.database.removeDownload(trackId);
    this.options.logger.info('download.removed', { trackId });
    return ok({ removed });
  }

  async list(): Promise<DownloadView[]> {
    const records = await this.database.listDownloads();
    return Promise.all(records.map((record) => this.toView(record)));
  }

  async stats(): Promise<DownloadStats> {
    const records = await this.database.listDownloads();
    let totalBytes = 0;
    for (const record of records) {
      const view = await this.toView(record);
      if (view.verified) totalBytes += view.sizeBytes;
    }
    return { count: records.length, totalBytes };
  }

  /**
   * Returns the download record only when its file still exists on disk with
   * the recorded size, so playback never treats a missing/corrupt download as
   * available offline.
   */
  async getVerifiedDownload(trackId: string): Promise<StoredDownload | null> {
    const record = await this.database.getDownload(trackId);
    if (!record || !record.verified) return null;
    try {
      const info = await stat(record.localPath);
      if (!info.isFile() || info.size !== record.sizeBytes) return null;
      return record;
    } catch {
      return null;
    }
  }

  private async finishDownload(
    trackId: string,
    finalPath: string,
    tmpPath: string,
    digest: string,
    container: string | null,
    profile: DownloadProfile,
    variant: PodcastDownloadVariant,
    quotaBytes: number,
  ): Promise<void> {
    const info = await stat(tmpPath);
    const records = await this.database.listDownloads();
    const used = records.reduce((total, row) => total + (row.trackId === trackId ? 0 : row.sizeBytes), 0);
    const disk = await statfs(this.options.downloadsDirectory);
    const limit = quotaBytes || Math.min(10 * 1024 ** 3, (disk.bavail * disk.bsize + used + info.size) / 4);
    if (used + info.size > limit) throw new Error('Offline limit reached. Remove downloads or raise the limit in Settings.');
    this.active.get(trackId)?.signal.throwIfAborted();
    await rename(tmpPath, finalPath);
    await this.database.saveDownload({
      trackId,
      localPath: finalPath,
      sizeBytes: info.size,
      sha256: digest,
      container,
      profile,
      variant,
      verified: true,
    });
  }

  private async summary(trackId: string, localPath: string, container: string | null): Promise<DownloadSummary> {
    const record = await this.database.getDownload(trackId);
    if (!record) throw new Error('Download record missing after write');
    return {
      trackId,
      sizeBytes: record.sizeBytes,
      sha256: record.sha256,
      verified: record.verified,
    };
  }

  private async hashFile(path: string): Promise<string> {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    for await (const chunk of stream) hash.update(chunk as Buffer);
    return hash.digest('hex');
  }

  private async toView(record: StoredDownload): Promise<DownloadView> {
    let sizeBytes = record.sizeBytes;
    let verified = record.verified;
    try {
      const info = await stat(record.localPath);
      if (!info.isFile()) {
        verified = false;
      } else {
        sizeBytes = info.size;
        verified = record.verified && info.size === record.sizeBytes;
      }
    } catch {
      verified = false;
    }
    const track = await this.database.getTrack(record.trackId).catch(() => null);
    return {
      trackId: record.trackId,
      localPath: record.localPath,
      sizeBytes,
      sha256: record.sha256,
      container: record.container,
      verified,
      createdAt: record.createdAt,
      mediaForm: savedForm(record.variant, track?.mediaForm ?? 'audio'),
      profile: record.profile,
      variant: record.variant,
    };
  }
}
