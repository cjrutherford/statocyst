import { albumKey } from '@statocyst/contracts';
import { AlbumArtworkStore } from './album-artwork.store';
import { computed, inject, Injectable, signal } from '@angular/core';
import type { ImportProgress, ImportSummary, LibraryStats, Track } from '@statocyst/contracts';
import { bridge, bridgeAvailable } from './bridge';
import { ToastStore } from './toast.store';

const EMPTY_STATS: LibraryStats = {
  tracks: 0,
  albums: 0,
  artists: 0,
  durationMs: 0,
  missing: 0,
};

@Injectable({ providedIn: 'root' })
export class LibraryStore {
  private readonly toasts = inject(ToastStore);

  private readonly artwork = inject(AlbumArtworkStore);
  readonly automatic = this.artwork.automatic;
  private readonly sourceTracks = signal<Track[]>([]);
  readonly tracks = computed(() => this.sourceTracks().map(track => this.artwork.resolve(track)));
  readonly stats = signal<LibraryStats>({ ...EMPTY_STATS });
  readonly loading = signal(false);
  readonly importing = signal(false);
  readonly importProgress = signal<ImportProgress | null>(null);
  readonly loaded = signal(false);
  readonly lastImport = signal<ImportSummary | null>(null);

  clearLastImport(): void {
    this.lastImport.set(null);
  }

  private changeListening = false;
  private importProgressUnsubscribe: (() => void) | null = null;

  /** Hidden duplicate id -> id of the row shown in its place. */
  private readonly keeperByAlias = computed(() => {
    const map = new Map<string, string>();
    for (const track of this.tracks()) for (const alias of track.aliases ?? []) map.set(alias, track.id);
    return map;
  });

  /** The visible row for an id: itself, or the row standing in for a hidden duplicate. */
  canonicalId(trackId: string): string {
    return this.keeperByAlias().get(trackId) ?? trackId;
  }

  private readonly aliasesById = computed(() => {
    const map = new Map<string, string[]>();
    for (const track of this.tracks()) if (track.aliases?.length) map.set(track.id, track.aliases);
    return map;
  });

  aliasesOf(trackId: string): string[] {
    return this.aliasesById().get(trackId) ?? [];
  }

  readonly isEmpty = computed(() => this.loaded() && this.tracks().length === 0);
  readonly albums = computed(() => {
    const map = new Map<string, { identity: string; sourceLabel: string; year?: number | null; album: string; artist: string; artwork: string | null; tracks: number }>();
    for (const track of this.tracks()) {
      const key = albumKey(track);
      const existing = map.get(key);
      if (existing) {
        existing.tracks += 1;
        existing.artwork ??= track.artworkUrl;
      } else {
        map.set(key, {
          identity: key,
          sourceLabel: track.sourceLabel,
          year: track.year,
          album: track.album,
          artist: track.albumArtist ?? track.artist,
          artwork: track.artworkUrl,
          tracks: 1,
        });
      }
    }
    return [...map.values()].sort((a, b) => a.album.localeCompare(b.album));
  });

  async init(): Promise<void> {
    if (this.loaded()) return;
    this.loading.set(true);
    try {
      const tracks = await bridge().library.listTracks();
      this.sourceTracks.set(tracks);
      this.automatic.index(tracks);
      this.loaded.set(true);
      if (!this.changeListening && typeof window !== 'undefined') {
        this.changeListening = true;
        window.addEventListener('statocyst:library-changed', () => void this.refresh());
      }
      if (typeof performance !== 'undefined') performance.mark('statocyst:library-ready');
      // Counts are decorative and can land after the first paint.
      void bridge()
        .library.stats()
        .then((stats) => this.stats.set(stats))
        .catch(() => undefined);
    } catch (error) {
      this.toasts.error('Could not load the library', String(error));
    } finally {
      this.loading.set(false);
    }
  }

  async refresh(): Promise<void> {
    try {
      const tracks = await bridge().library.listTracks();
      this.sourceTracks.set(tracks);
      this.automatic.index(tracks);
      void bridge()
        .library.stats()
        .then((stats) => this.stats.set(stats))
        .catch(() => undefined);
    } catch (error) {
      this.toasts.error('Could not refresh the library', String(error));
    }
  }

  /**
   * Applies a locally observed play to the catalog row without a full library
   * round-trip. Native history remains authoritative; this keeps the recently
   * played list current in the same session. The host has already enforced the
   * listening-history opt-in before this is called.
   */
  notePlayed(trackId: string): void {
    const id = this.canonicalId(trackId);
    const playedAt = new Date().toISOString();
    this.sourceTracks.update((tracks) =>
      tracks.map((track) =>
        track.id === id
          ? { ...track, lastPlayedAt: playedAt, playCount: (track.playCount ?? 0) + 1 }
          : track,
      ),
    );
  }

  async reanalyzeArtwork(): Promise<void> {
    try {
      await this.automatic.clear();
      const result = await bridge().library.reanalyzeArtwork();
      await this.refresh();
      this.toasts.success(
        'Artwork refreshed',
        result.cleared > 0
          ? `Cleared ${result.cleared} cached image${result.cleared === 1 ? '' : 's'}`
          : 'Covers will reload from the enabled sources',
      );
    } catch (error) {
      this.toasts.error('Could not reanalyze artwork', String(error));
    }
  }

  async pickFiles(): Promise<void> {
    await this.runImport(() => bridge().library.pickFiles());
  }

  async pickFolder(): Promise<void> {
    await this.runImport(() => bridge().library.pickFolder());
  }

  async importDemo(): Promise<void> {
    await this.runImport(() => bridge().library.importDemoLibrary());
  }

  async importPaths(paths: string[]): Promise<ImportSummary | null> {
    return this.runImport(() => bridge().library.importPaths(paths));
  }

  async cancelImport(): Promise<void> {
    try {
      await bridge().library.cancelImport();
    } catch {
      // Cancellation is best-effort; the running import will resolve on its own.
    }
  }

  async removeTrack(track: Track): Promise<void> {
    try {
      const result = await bridge().library.removeTrack(track.id);
      if (!result.ok) {
        this.toasts.error(result.error.message, result.error.code);
        return;
      }
      if (result.value.removed) {
        this.toasts.success('Removed from library', track.title);
      }
      await this.refresh();
    } catch (error) {
      this.toasts.error('Could not remove the track', String(error));
    }
  }

  private async runImport(run: () => Promise<ImportSummary>): Promise<ImportSummary | null> {
    if (this.importing()) return null;
    this.importing.set(true);
    this.importProgress.set(null);
    this.ensureProgressSubscription();
    try {
      const summary = await run();
      this.lastImport.set(summary);
      await this.refresh();
      await this.announce(summary);
      return summary;
    } catch (error) {
      this.toasts.error('Import failed', String(error));
      return null;
    } finally {
      this.importing.set(false);
      this.importProgress.set(null);
    }
  }

  private ensureProgressSubscription(): void {
    if (this.importProgressUnsubscribe || !bridgeAvailable()) return;
    this.importProgressUnsubscribe = bridge().library.onImportProgress((progress) => {
      this.importProgress.set(progress);
    });
  }

  private async announce(summary: ImportSummary): Promise<void> {
    if (summary.cancelled) {
      this.toasts.push('Import cancelled');
      return;
    }
    const rejection = summary.rejected[0];
    const detailParts = [
      summary.duplicates > 0 ? `${summary.duplicates} already catalogued` : null,
      summary.missing > 0 ? `${summary.missing} missing` : null,
      summary.rejected.length > 0 ? `${summary.rejected.length} rejected` : null,
    ].filter((part): part is string => !!part);

    if (summary.imported > 0) {
      this.toasts.success(
        `Imported ${summary.imported} track${summary.imported === 1 ? '' : 's'}`,
        detailParts.join(' · ') || undefined,
      );
      // Importing never touches the queue: the user picks what to play.
      return;
    }
    if (summary.rejected.length > 0) {
      this.toasts.error(
        'No playable audio was found',
        rejection ? `${rejection.message} (${rejection.code})` : undefined,
      );
      return;
    }
    this.toasts.push('Nothing new to import', 'info', 'The selected audio is already catalogued.');
  }
}
