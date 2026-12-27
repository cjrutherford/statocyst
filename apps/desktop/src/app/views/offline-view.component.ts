import {
  afterEveryRender,
  afterNextRender,
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  OnDestroy,
  signal,
  viewChild,
} from '@angular/core';
import type { PodcastEpisode, Track } from '@statocyst/contracts';
import { ArtworkComponent } from '../components/artwork.component';
import { IconComponent } from '../components/icon.component';
import { LibraryStore } from '../core/library.store';
import { DownloadsStore } from '../core/downloads.store';
import { PlaybackStore } from '../core/playback.store';
import { PodcastPlaybackStore } from '../core/podcast-playback.store';
import { PodcastsStore } from '../core/podcasts.store';
import { NavigationStore } from '../core/navigation.store';
import { bridge } from '../core/bridge';
import { formatDuration, formatBytes } from '../core/format';
import { isOnDeviceTrack } from './track-source';

@Component({
  selector: 'sc-offline-view',
  standalone: true,
  imports: [ArtworkComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="view" aria-labelledby="offline-heading">
      <header class="view__head">
        <div>
          <p class="eyebrow">On this device</p>
          <h1 id="offline-heading">Offline</h1>
          <p class="lede">
            Tracks that play with no network: pinned downloads and audio imported onto this device.
          </p>
        </div>
      </header>

      @if (!active()) {
        <!-- Hidden views stay mounted; render no rows until Offline is the active destination. -->
      } @else if (tracks().length === 0 && podcastDownloads().length === 0) {
        <div class="empty">
          <sc-icon name="offline" />
          <h2>Nothing saved for offline yet</h2>
          <p>
            Download tracks from the Library, or import audio from this device, and they will
            appear here.
          </p>
          <button type="button" class="btn" (click)="navigation.navigate('library')">
            <sc-icon name="library" /> Browse library
          </button>
        </div>
      } @else {
        @if (podcastDownloads().length > 0) {
          <div class="podcast-offline">
            <div class="section-head">
              <h2>Podcast episodes</h2>
              <span class="result-count">{{ podcastDownloads().length }} pinned</span>
            </div>
            <ul>
              @for (episode of podcastDownloads(); track episode.id) {
                <li>
                  <button type="button" class="podcast-row" (click)="playPodcast(episode)">
                    <sc-artwork [src]="episode.artworkUrl" [track]="episode" size="sm" />
                    <span class="podcast-row__text">
                      <span class="podcast-row__show">{{ episode.feedTitle }}</span>
                      <span class="podcast-row__title">{{ episode.title }}</span>
                    </span>
                    <span class="podcast-row__time">{{ formatDuration(episode.durationMs) }}</span>
                  </button>
                  <button
                    type="button"
                    class="icon-btn icon-btn--danger"
                    aria-label="Remove download"
                    (click)="removePodcastDownload(episode)"
                  >
                    <sc-icon name="trash" />
                  </button>
                </li>
              }
            </ul>
          </div>
        }
        <div class="toolbar">
          <span class="result-count">{{ tracks().length }} offline track{{ tracks().length === 1 ? '' : 's' }}@if (offlineBytes() > 0) { · {{ formatBytes(offlineBytes()) }} }</span>
          @if (downloads.stats().count > 0) {
            <span class="result-count">{{ downloads.stats().count }} pinned · {{ formatBytes(downloads.stats().totalBytes) }}</span>
          }
        </div>
        <div class="table-wrap">
          <table class="track-table">
            <caption class="sr-only">Offline tracks available without a network.</caption>
            <thead>
              <tr>
                <th scope="col" class="col-index">#</th>
                <th scope="col">Title</th>
                <th scope="col" class="col-album">Album</th>
                <th scope="col" class="col-format">Source</th>
                <th scope="col" class="col-size">Size</th>
                <th scope="col" class="col-duration">Time</th>
                <th scope="col" class="col-actions"><span class="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody #body>
              @if (win().top > 0) {
                <tr class="spacer" aria-hidden="true"><td colspan="7" [style.height.px]="win().top"></td></tr>
              }
              @for (track of win().items; track track.id; let index = $index) {
                <tr [class.is-playing]="playback.track()?.id === track.id">
                  <td class="col-index">{{ win().start + index + 1 }}</td>
                  <td class="col-title">
                    <button type="button" class="title-btn" (click)="play(track)">
                      <sc-artwork [src]="track.artworkUrl" [altText]="track.title" size="sm" />
                      <span class="title-text">
                        <span class="title">{{ track.title }}</span>
                        <span class="artist">{{ track.artist }}</span>
                      </span>
                    </button>
                  </td>
                  <td class="col-album">{{ track.album }}</td>
                  <td class="col-format">
                    @if (isOnDevice(track)) {
                      <span class="badge">Imported</span>
                    } @else if (downloads.isDownloaded()(track.id)) {
                      <span class="badge badge--ok">
                        Pinned@if (downloads.profileOf()(track.id); as profile) { · {{ profile }} }
                      </span>
                    }
                  </td>
                  <td class="col-size">{{ formatBytes(track.sizeBytes ?? 0) }}</td>
                  <td class="col-duration">{{ formatDuration(track.durationMs) }}</td>
                  <td class="col-actions">
                    <button
                      type="button"
                      class="icon-btn row-more"
                      aria-haspopup="menu"
                      [attr.aria-expanded]="moreFor()?.track?.id === track.id"
                      [attr.aria-label]="'More options for ' + track.title"
                      (click)="toggleMore(track, $event)"
                    >
                      <sc-icon name="more" />
                    </button>
                    <button type="button" class="icon-btn row-act" aria-label="Play" (click)="play(track)">
                      <sc-icon name="play" />
                    </button>
                    <button type="button" class="icon-btn row-act" aria-label="Add to queue" (click)="enqueue(track)">
                      <sc-icon name="plus" />
                    </button>
                    @if (isOnDevice(track)) {
                      <button type="button" class="icon-btn icon-btn--danger row-act" aria-label="Remove from device" (click)="remove(track)">
                        <sc-icon name="trash" />
                      </button>
                    } @else if (downloads.supported && downloads.isDownloaded()(track.id)) {
                      <button type="button" class="icon-btn icon-btn--danger row-act" aria-label="Remove download" (click)="removeDownload(track)">
                        <sc-icon name="trash" />
                      </button>
                    }
                  </td>
                </tr>
              }
              @if (win().bottom > 0) {
                <tr class="spacer" aria-hidden="true"><td colspan="7" [style.height.px]="win().bottom"></td></tr>
              }
            </tbody>
          </table>
        </div>
      }
      @if (moreFor(); as menu) {
        <div class="more-backdrop" (click)="closeMore(false)"></div>
        <div
          #moreMenu
          class="more-menu"
          role="menu"
          [attr.aria-label]="'Actions for ' + menu.track.title"
          [style.left.px]="menu.x"
          [style.top.px]="menu.y"
          (keydown)="onMoreKey($event)"
        >
          <button type="button" role="menuitem" class="more-menu__item" (click)="runMore('play')">
            <sc-icon name="play" /> Play
          </button>
          <button type="button" role="menuitem" class="more-menu__item" (click)="runMore('queue')">
            <sc-icon name="plus" /> Add to queue
          </button>
          @if (isOnDevice(menu.track)) {
            <button type="button" role="menuitem" class="more-menu__item more-menu__item--danger" (click)="runMore('remove')">
              <sc-icon name="trash" /> Remove from device
            </button>
          } @else if (downloads.supported && downloads.isDownloaded()(menu.track.id)) {
            <button type="button" role="menuitem" class="more-menu__item more-menu__item--danger" (click)="runMore('removeDownload')">
              <sc-icon name="trash" /> Remove download
            </button>
          }
        </div>
      }
    </section>
  `,
  styles: [
    `
      .view { display: grid; gap: clamp(16px, 2vw, 26px); padding: clamp(20px, 3vw, 38px); max-width: var(--content-max, 1480px); margin: 0 auto; animation: rise 380ms ease both; }
      .view__head { display: flex; flex-direction: column; gap: 4px; }
      h1 { font-size: clamp(2rem, 3.4vw, 3rem); letter-spacing: -0.03em; margin: 4px 0 6px; }
      .lede { color: var(--muted); max-width: 58ch; margin: 0; font-size: 0.92rem; }
      .empty { display: grid; place-items: center; gap: 12px; padding: 60px 20px; color: var(--empty-text, var(--muted)); text-align: center; position: relative; z-index: 1; }
      .empty h2 { color: var(--empty-title, var(--text)); margin: 0; }
      .empty sc-icon { width: 48px; height: 48px; opacity: 0.5; }
      .toolbar { display: flex; gap: 16px; align-items: center; flex-wrap: wrap; }
      .result-count { color: var(--muted); font-size: 0.82rem; }
      .table-wrap { overflow: auto; border-radius: 14px; border: 1px solid var(--line); }
      .track-table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
      .track-table th, .track-table td { padding: 10px 12px; text-align: left; }
      .track-table thead th { color: var(--muted); font-weight: 600; font-size: 0.74rem; text-transform: uppercase; letter-spacing: 0.06em; border-bottom: 1px solid var(--line); }
      .track-table tbody tr { border-bottom: 1px solid rgba(255,255,255,0.04); }
      .track-table tbody tr.is-playing { background: color-mix(in srgb, var(--cyan) 6%, transparent); }
      .title-btn { display: flex; align-items: center; gap: 10px; background: none; border: none; color: inherit; cursor: pointer; padding: 0; text-align: left; }
      .title-text { display: flex; flex-direction: column; }
      .title { font-weight: 600; }
      .artist { color: var(--muted); font-size: 0.78rem; }
      .badge { font-size: 0.7rem; padding: 2px 8px; border-radius: 999px; background: rgba(255,255,255,0.08); color: var(--muted); }
      .badge--ok { background: color-mix(in srgb, var(--cyan) 12%, transparent); color: var(--cyan); }
      .icon-btn { width: 36px; height: 36px; border-radius: 10px; border: 1px solid var(--line); background: transparent; color: var(--muted); cursor: pointer; display: inline-grid; place-items: center; }
      .icon-btn--danger:hover { color: var(--danger); background: rgba(255,107,138,0.12); }
      .spacer td { padding: 0 !important; border: 0; }
      .col-index { width: 36px; color: var(--muted); }
      .col-album { color: var(--muted); }
      .col-format { color: var(--muted); font-size: 0.78rem; }
      .col-size { color: var(--muted); font-variant-numeric: tabular-nums; font-size: 0.78rem; }
      .col-duration { color: var(--muted); font-variant-numeric: tabular-nums; }
      .col-actions { text-align: right; white-space: nowrap; }
      .podcast-offline { display: grid; gap: 8px; }
      .section-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
      .podcast-offline h2 { margin: 0; font-size: 1rem; }
      .podcast-offline ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
      .podcast-offline li { display: flex; align-items: center; gap: 4px; border: 1px solid var(--line); border-radius: var(--radius-sm); background: var(--surface-1); padding: 4px; }
      .podcast-row { display: flex; align-items: center; gap: 9px; flex: 1; min-width: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; padding: 4px; cursor: pointer; }
      .podcast-row:hover { background: var(--surface-row-hover); border-radius: var(--radius-sm); }
      .podcast-row__text { display: grid; gap: 1px; min-width: 0; flex: 1; }
      .podcast-row__show { color: var(--cyan); font-size: 0.66rem; text-transform: uppercase; letter-spacing: 0.08em; }
      .podcast-row__title { font-weight: 600; font-size: 0.82rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .podcast-row__time { color: var(--muted); font-size: 0.72rem; }
      .row-more { display: none; }
      .more-backdrop { position: fixed; inset: 0; z-index: 300; }
      .more-menu { position: fixed; z-index: 301; display: grid; gap: 2px; min-width: 200px; max-width: calc(100vw - 16px); padding: 6px; border: 1px solid var(--line); border-radius: 12px; background: var(--menu-solid, #0b1224); box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45); }
      .more-menu__item { display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 8px 12px; border: 0; border-radius: 8px; background: none; color: var(--text); font: inherit; font-size: 0.9rem; text-align: left; cursor: pointer; }
      .more-menu__item:hover, .more-menu__item:focus-visible { background: var(--menu-hover, color-mix(in srgb, var(--text) 12%, transparent)); }
      .more-menu__item--danger { color: var(--danger); }
      @media (max-width: 720px) {
        .row-act { display: none; }
        .row-more { display: inline-grid; }
        .col-actions { width: 52px; }
        .col-index, .col-album, .col-format, .col-size, .col-duration { display: none; }
        .track-table th, .track-table td { padding: 10px 8px; }
        .title-btn { min-width: 0; }
      }
    `,
  ],
})
export class OfflineViewComponent implements AfterViewInit, OnDestroy {
  private static readonly THRESHOLD = 60;
  private static readonly OVERSCAN = 8;
  private static readonly PROBE = 30;

  /** False while another destination is shown; rows are then not rendered at all. */
  readonly active = input(true);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly body = viewChild<ElementRef<HTMLTableSectionElement>>('body');
  private scrollParent: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private frame = 0;
  private readonly scrollTop = signal(0);
  private readonly viewportHeight = signal(800);
  private readonly metrics = signal<{ rowH: number; top: number } | null>(null);

  protected readonly formatDuration = formatDuration;
  protected readonly library = inject(LibraryStore);
  protected readonly downloads = inject(DownloadsStore);
  protected readonly playback = inject(PlaybackStore);
  protected readonly podcasts = inject(PodcastsStore);
  protected readonly podcastPlayback = inject(PodcastPlaybackStore);
  protected readonly navigation = inject(NavigationStore);
  protected readonly podcastDownloads = signal<PodcastEpisode[]>([]);

  protected readonly moreFor = signal<{ track: Track; x: number; y: number; trigger: HTMLElement } | null>(null);
  private readonly moreMenu = viewChild<ElementRef<HTMLElement>>('moreMenu');
  private readonly injector = inject(Injector);

  protected toggleMore(track: Track, event: Event): void {
    if (this.moreFor()?.track.id === track.id) {
      this.closeMore();
      return;
    }
    const trigger = event.currentTarget as HTMLElement;
    const b = trigger.getBoundingClientRect();
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const w = 220;
    const h = 3 * 46 + 14;
    const x = Math.max(8, Math.min(b.right - w, vw - 8 - w));
    const y = b.bottom + 6 + h <= window.innerHeight - 8 ? b.bottom + 6 : Math.max(8, b.top - 6 - h);
    this.moreFor.set({ track, x, y, trigger });
    afterNextRender(
      () => this.moreMenu()?.nativeElement.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true }),
      { injector: this.injector },
    );
  }

  protected closeMore(restoreFocus = true): void {
    const trigger = this.moreFor()?.trigger;
    this.moreFor.set(null);
    if (restoreFocus) queueMicrotask(() => trigger?.focus({ preventScroll: true }));
  }

  protected runMore(action: 'play' | 'queue' | 'remove' | 'removeDownload'): void {
    const track = this.moreFor()?.track;
    this.closeMore(false);
    if (!track) return;
    if (action === 'play') this.play(track);
    else if (action === 'queue') this.enqueue(track);
    else if (action === 'remove') this.remove(track);
    else this.removeDownload(track);
  }

  protected onMoreKey(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.closeMore();
      return;
    }
    if (event.key === 'Tab') {
      this.closeMore(false);
      return;
    }
    const items = Array.from(this.moreMenu()?.nativeElement.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step && items.length) {
      event.preventDefault();
      items[(i + step + items.length) % items.length].focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  }

  constructor() {
    effect(() => {
      if (this.active() && this.podcasts.ready() && this.downloads.loaded()) {
        void this.loadPodcastDownloads();
      }
    });
    effect(() => {
      if (!this.active()) this.metrics.set(null);
    });
    afterEveryRender(() => this.measure());
  }

  protected readonly win = computed(() => {
    const rows = this.tracks();
    const total = rows.length;
    if (total <= OfflineViewComponent.THRESHOLD) return { items: rows, start: 0, top: 0, bottom: 0 };
    const m = this.metrics();
    if (!m) return { items: rows.slice(0, OfflineViewComponent.PROBE), start: 0, top: 0, bottom: 0 };
    const over = OfflineViewComponent.OVERSCAN;
    const start = Math.min(
      Math.max(0, Math.floor((this.scrollTop() - m.top) / m.rowH) - over),
      total - 1,
    );
    const end = Math.min(total, start + Math.ceil(this.viewportHeight() / m.rowH) + over * 2);
    return { items: rows.slice(start, end), start, top: start * m.rowH, bottom: (total - end) * m.rowH };
  });

  ngAfterViewInit(): void {
    this.scrollParent = this.host.nativeElement.closest('#main-content, .main') as HTMLElement | null;
    const parent = this.scrollParent;
    if (!parent) return;
    parent.addEventListener('scroll', this.onScroll, { passive: true });
    this.viewportHeight.set(parent.clientHeight);
    this.scrollTop.set(parent.scrollTop);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.viewportHeight.set(parent.clientHeight);
        this.measure();
      });
      this.resizeObserver.observe(parent);
    }
  }

  ngOnDestroy(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.scrollParent?.removeEventListener('scroll', this.onScroll);
    this.resizeObserver?.disconnect();
  }

  private readonly onScroll = (): void => {
    if (this.frame || !this.active()) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.scrollTop.set(this.scrollParent?.scrollTop ?? 0);
    });
  };

  private measure(): void {
    const parent = this.scrollParent;
    const body = this.body()?.nativeElement;
    const row = body?.querySelector<HTMLElement>('tr:not(.spacer)');
    if (!parent || !body || !row) return;
    const rowH = row.offsetHeight;
    if (rowH <= 0) return;
    // The top spacer lives inside the tbody, so its top edge is stable however the window moves.
    const top = Math.round(body.getBoundingClientRect().top - parent.getBoundingClientRect().top + parent.scrollTop);
    const prev = this.metrics();
    if (prev && Math.abs(prev.rowH - rowH) < 0.5 && Math.abs(prev.top - top) < 1) return;
    this.metrics.set({ rowH, top });
  }

  protected readonly tracks = computed<Track[]>(() => {
    const isDownloaded = this.downloads.isDownloaded();
    return this.library.tracks().filter(
      (track) => this.isOnDevice(track) || isDownloaded(track.id),
    );
  });

  protected readonly offlineBytes = computed(() =>
    this.tracks().reduce((sum, track) => sum + (track.sizeBytes ?? 0), 0),
  );

  protected play(track: Track): void {
    void this.playback.playTrack(track.id);
  }

  protected playPodcast(episode: PodcastEpisode): void {
    void this.podcastPlayback.playEpisode(episode, this.podcastDownloads());
  }

  protected removePodcastDownload(episode: PodcastEpisode): void {
    void this.downloads.remove(episode.id, episode.title);
  }

  private loadGeneration = 0;

  private async loadPodcastDownloads(): Promise<void> {
    const api = bridge().podcast;
    if (!api) return;
    const generation = ++this.loadGeneration;
    const isDownloaded = this.downloads.isDownloaded();
    const lists = await Promise.all(
      this.podcasts
        .feeds()
        .map((feed) => api.listEpisodes(feed.id, { limit: 200 }).catch(() => [])),
    );
    if (generation !== this.loadGeneration) return;
    this.podcastDownloads.set(lists.flat().filter((episode) => isDownloaded(episode.id)));
  }

  protected enqueue(track: Track): void {
    void this.playback.enqueue([track.id]);
  }

  protected isOnDevice(track: Track): boolean {
    return isOnDeviceTrack(track);
  }

  protected remove(track: Track): void {
    if (this.isOnDevice(track)) {
      void this.library.removeTrack(track);
    }
  }

  protected removeDownload(track: Track): void {
    void this.downloads.remove(track.id, track.title);
  }

  protected formatBytes = formatBytes;
}
