import { access, mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ImportProgress, ImportRejection, ImportSummary, LibraryStats, Track, TrackLyrics } from '@statocyst/contracts';
import type { StatocystDatabase, StoredTrack } from '@statocyst/persistence';
import { pathIsInside, readLyrics, scanPaths, type ScanResult } from '@statocyst/media-library';
import type { Logger } from './logger';
import { needsArtBackfill } from './art-backfill';

export interface LibraryServiceOptions {
  database: StatocystDatabase;
  artworkDirectory: string;
  logger: Logger;
  onChanged?: (reason: string) => void;
}

export interface ImportPathsOptions {
  signal?: AbortSignal;
  onProgress?: (progress: ImportProgress) => void;
  maxConcurrency?: number;
}

async function commonRoot(paths: readonly string[]): Promise<string | null> {
  if (paths.length === 0) return null;
  const resolved: string[] = [];
  for (const path of paths) {
    const info = await stat(path).catch(() => null);
    resolved.push(info?.isDirectory() ? resolve(path) : dirname(resolve(path)));
  }
  if (resolved.length === 1) return resolved[0];
  const [first, ...rest] = resolved;
  let candidate = first;
  for (const path of rest) {
    while (!pathIsInside(candidate, path) && candidate !== dirname(candidate)) {
      candidate = dirname(candidate);
    }
    if (!pathIsInside(candidate, path)) return null;
  }
  return candidate;
}

function labelForRoot(root: string | null, fallback: string): string {
  if (!root) return fallback;
  const name = basename(root).trim();
  return name.length > 0 ? name : fallback;
}

export class LibraryService {
  constructor(private readonly options: LibraryServiceOptions) {}

  private get database(): StatocystDatabase {
    return this.options.database;
  }

  async importPaths(
    inputPaths: readonly string[],
    kind: 'local' | 'demo' = 'local',
    options: ImportPathsOptions = {},
  ): Promise<ImportSummary> {
    const rejected: ImportRejection[] = [];
    const validPaths: string[] = [];
    if (!Array.isArray(inputPaths) || inputPaths.length === 0) {
      return this.emptySummary(true, []);
    }
    for (const path of inputPaths.slice(0, 10_000)) {
      if (typeof path !== 'string' || !isAbsolute(path)) {
        rejected.push({
          path: String(path),
          code: 'INVALID_ARGUMENT',
          message: 'Only absolute filesystem paths can be imported',
        });
        continue;
      }
      validPaths.push(resolve(path));
    }
    if (validPaths.length === 0) {
      return this.emptySummary(false, rejected);
    }

    let scan: ScanResult;
    try {
      scan = await scanPaths(validPaths, {
        platform: process.platform,
        signal: options.signal,
        maxConcurrency: options.maxConcurrency,
        onProgress: (progress) =>
          options.onProgress?.({
            phase: 'scanning',
            scanned: progress.scanned,
            total: progress.total,
            imported: 0,
            currentPath: progress.path,
          }),
      });
    } catch (error) {
      this.options.logger.error('library.scan.failed', { error });
      return this.emptySummary(options.signal?.aborted ?? false, [
        ...rejected,
        { path: validPaths[0], code: 'IMPORT_FAILED', message: 'The import scan failed' },
      ]);
    }

    rejected.push(...scan.rejected.map((item) => ({ ...item })));
    const root = kind === 'demo' ? validPaths[0] : await commonRoot(validPaths);
    const source = await this.database.upsertSource({
      kind,
      label: kind === 'demo' ? 'Statocyst Demos' : labelForRoot(root, 'Local Files'),
      rootPath: root,
    });

    await mkdir(this.options.artworkDirectory, { recursive: true });
    const imported: Track[] = [];
    let duplicates = 0;
    let missing = 0;
    const total = scan.tracks.length;

    for (const scanned of scan.tracks) {
      if (options.signal?.aborted) break;
      try {
        const existing = await this.database.findTrackByPathKey(scanned.pathKey);
        const id = existing?.id ?? randomUUID();
        let artworkPath: string | null = existing?.artworkPath ?? null;

        if (scanned.artwork) {
          const nextArtwork = join(this.options.artworkDirectory, `${id}.${scanned.artwork.extension}`);
          await writeFile(nextArtwork, scanned.artwork.data);
          if (artworkPath && artworkPath !== nextArtwork) {
            await unlink(artworkPath).catch(() => undefined);
          }
          artworkPath = nextArtwork;
        } else if (artworkPath) {
          await unlink(artworkPath).catch(() => undefined);
          artworkPath = null;
        }

        const result = await this.database.upsertTrack({
          id,
          sourceId: source.id,
          path: scanned.path,
          pathKey: scanned.pathKey,
          fileName: scanned.fileName,
          ext: scanned.ext,
          sizeBytes: scanned.sizeBytes,
          mtimeMs: scanned.mtimeMs,
          title: scanned.title,
          artist: scanned.artist,
          album: scanned.album,
          albumArtist: scanned.albumArtist,
          trackNo: scanned.trackNo,
          discNo: scanned.discNo,
          year: scanned.year,
          genre: scanned.genre,
          durationMs: scanned.durationMs,
          bitrate: scanned.bitrate,
          sampleRate: scanned.sampleRate,
          channels: scanned.channels,
          codec: scanned.codec,
          format: scanned.format,
          artworkPath,
        });
        if (result.duplicate) duplicates += 1;
        if (result.track.missing) missing += 1;
        imported.push(result.track);
      } catch (error) {
        this.options.logger.error('library.track.import.failed', { path: scanned.path, error });
        rejected.push({
          path: scanned.path,
          code: 'IMPORT_FAILED',
          message: 'The track could not be written to the catalog',
        });
      }
      options.onProgress?.({
        phase: 'importing',
        scanned: total,
        total,
        imported: imported.length,
        currentPath: scanned.path,
      });
    }

    const cancelled = options.signal?.aborted ?? false;
    this.options.logger.info('library.import.completed', {
      kind,
      sourceId: source.id,
      imported: imported.length,
      duplicates,
      rejected: rejected.length,
      cancelled,
    });
    this.options.onChanged?.('import');

    return {
      sourceId: source.id,
      sourceLabel: source.label,
      imported: imported.length,
      duplicates,
      missing,
      rejected,
      tracks: imported,
      cancelled,
    };
  }

  async listTracks(): Promise<StoredTrack[]> {
    return this.database.listTracks();
  }

  async getTrack(id: string): Promise<StoredTrack | null> {
    try {
      return await this.database.getTrack(id);
    } catch {
      return null;
    }
  }

  /**
   * Lyrics for a local track. The file path comes only from the library DB, never from the
   * renderer; remote (Jellyfin/podcast) tracks have no local file and return null.
   */
  async getLyrics(trackId: string): Promise<TrackLyrics | null> {
    const track = await this.getTrack(trackId);
    if (!track || track.missing || track.sourceKind === 'jellyfin' || track.sourceKind === 'podcast') return null;
    return readLyrics(track.path);
  }

  async stats(): Promise<LibraryStats> {
    return this.database.stats();
  }

  async removeTrack(trackId: string): Promise<boolean> {
    const track = await this.getTrack(trackId);
    if (!track) return false;
    if (track.artworkPath) {
      await unlink(track.artworkPath).catch(() => undefined);
    }
    const removed = await this.database.removeTrack(trackId);
    if (removed) {
      this.options.logger.info('library.track.removed', { trackId });
      this.options.onChanged?.('remove');
    }
    return removed;
  }

  /**
   * Marks files that disappeared from disk. Tracks are retained so a later
   * import can restore them without losing queue identity or play history.
   */
  async refreshMissing(): Promise<number> {
    const tracks = await this.database.listTracks();
    let changed = 0;
    for (const track of tracks) {
      // Jellyfin items are not local files: their path is a remote item id, so
      // they are never "missing" on the local filesystem. Podcast episodes are
      // remote enclosures for the same reason.
      if (track.sourceKind === 'jellyfin' || track.sourceKind === 'podcast') continue;
      try {
        await access(track.path);
        if (track.missing) {
          await this.database.markMissing(track.id, false);
          changed += 1;
        }
      } catch {
        if (!track.missing) {
          await this.database.markMissing(track.id, true);
          changed += 1;
        }
      }
    }
    if (changed > 0) {
      this.options.logger.info('library.missing.refreshed', { changed });
      this.options.onChanged?.('missing');
    }
    return changed;
  }

  /**
   * Fills in cover art (embedded, then folder image) for existing local tracks that were
   * catalogued without it. Each track is tried once; the tried ids persist beside the art.
   */
  async backfillArtwork(): Promise<number> {
    const triedFile = join(this.options.artworkDirectory, '.backfill-tried.json');
    const tried = new Set<string>(
      await readFile(triedFile, 'utf8').then((raw) => JSON.parse(raw) as string[], () => []),
    );
    const todo = (await this.database.listTracks()).filter((track) => needsArtBackfill(track, tried));
    if (todo.length === 0) return 0;
    await mkdir(this.options.artworkDirectory, { recursive: true });
    let updated = 0;
    for (const track of todo) {
      try {
        const scan = await scanPaths([track.path], { platform: process.platform });
        const artwork = scan.tracks[0]?.artwork;
        if (artwork) {
          const target = join(this.options.artworkDirectory, `${track.id}.${artwork.extension}`);
          await writeFile(target, artwork.data);
          await this.database.setArtworkPath(track.id, target);
          updated += 1;
        }
      } catch (error) {
        this.options.logger.warn('library.art-backfill.failed', { path: track.path, error });
      }
      tried.add(track.id);
    }
    await writeFile(triedFile, JSON.stringify([...tried]));
    if (updated > 0) {
      this.options.logger.info('library.art-backfill.done', { updated });
      this.options.onChanged?.('artwork');
    }
    return updated;
  }

  private emptySummary(cancelled: boolean, rejected: ImportRejection[]): ImportSummary {
    return {
      sourceId: null,
      sourceLabel: null,
      imported: 0,
      duplicates: 0,
      missing: 0,
      rejected,
      tracks: [],
      cancelled,
    };
  }
}
