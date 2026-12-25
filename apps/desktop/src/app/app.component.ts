import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  HostListener,
  inject,
  signal,
  untracked,
  ViewChild,
} from '@angular/core';
import type { AppInfo } from '@statocyst/contracts';
import { IconComponent, type IconName } from './components/icon.component';
import { PlayerBarComponent } from './components/player-bar.component';
import { AmbientWaterComponent } from './components/ambient-water.component';
import { TransitionFoamComponent } from './components/transition-foam.component';
import { AudioEngineService } from './core/audio-engine.service';
import { DeepLinkService } from './core/deep-link.service';
import { OtAuthService } from './core/ot-auth.service';
import { ServerSyncService } from './core/server-sync.service';
import { cancelPendingForRepeatedDestination, isCurrentNavigation } from './core/back-navigation';
import { bridge, bridgeAvailable, isNativePlatform, isWebPlatform } from './core/bridge';
import { CarSnapshotStore } from './core/car-snapshot.store';
import { LibraryStore } from './core/library.store';
import { ListeningHistoryStore } from './core/listening-history.store';
import { DownloadsStore } from './core/downloads.store';
import { DownloadStatusComponent } from './components/download-status.component';
import { PlaylistsStore } from './core/playlists.store';
import { JellyfinStore } from './core/jellyfin.store';
import { NavigationStore, type View } from './core/navigation.store';
import { PlaybackStore } from './core/playback.store';
import { PodcastPlaybackStore } from './core/podcast-playback.store';
import { PodcastsStore } from './core/podcasts.store';
import { ScreenTransitionService } from './core/screen-transition.service';
import { SettingsStore } from './core/settings.store';
import { ToastStore } from './core/toast.store';
import { DialogService } from './core/dialog.service';
import { LibraryViewComponent } from './views/library-view.component';
import { NowPlayingViewComponent } from './views/now-playing.component';
import { PodcastNowPlayingComponent } from './views/podcast-now-playing.component';
import { OfflineViewComponent } from './views/offline-view.component';
import { PlaylistsViewComponent } from './views/playlists-view.component';
import { PodcastsViewComponent } from './views/podcasts-view.component';
import { QueueViewComponent } from './views/queue-view.component';
import { JellyfinPanelComponent } from './components/jellyfin-panel.component';
import { SettingsViewComponent } from './views/settings-view.component';
import { isOnDeviceTrack } from './views/track-source';

interface NavItem {
  id: View;
  label: string;
  icon: IconName;
}

/**
 * Programmatic scroll restores must be instant: `.main` uses smooth scrolling,
 * which would otherwise animate from the previous view's offset and be cut short
 * by the focus call that follows, leaving a stray offset.
 */
function jumpTo(scroller: HTMLElement, top: number): void {
  scroller.scrollTo({ top, behavior: 'instant' as ScrollBehavior });
}

@Component({
  selector: 'sc-root',
  standalone: true,
  imports: [
    DownloadStatusComponent,
    IconComponent,
    PlayerBarComponent,
    AmbientWaterComponent,
    TransitionFoamComponent,
    LibraryViewComponent,
    NowPlayingViewComponent,
    OfflineViewComponent,
    PlaylistsViewComponent,
    PodcastNowPlayingComponent,
    PodcastsViewComponent,
    QueueViewComponent,
    SettingsViewComponent,
    JellyfinPanelComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <a class="skip-link" href="#main-content" (click)="skipToContent($event)">Skip to content</a>

    @if (!bridgeAvailable()) {
      <div class="fatal">
        <img src="branding/statocyst-icon.png" alt="" />
        <h1>Desktop shell required</h1>
        <p>
          Statocyst's renderer must run inside the Electron host. Start it with
          <code>pnpm dev</code> from the repository root.
        </p>
      </div>
    } @else if (info()?.carSetup) {
      <main id="main-content" class="car-setup">
        <button type="button" class="btn" (click)="finishCarSetup()">Return to player</button>
        <h1>Connect Jellyfin</h1>
        <p>Sign in and sync your library before returning to the player.</p>
        <sc-jellyfin-panel [carSetup]="true" />
      </main>
    } @else {

      @if (!online() && !isWeb) {
        <button type="button" class="offline-chip" (click)="navigate('offline')" aria-live="polite">
          <sc-icon name="offline" />
          <span>Offline — downloaded music only</span>
        </button>
      }

      <sc-ambient-water />
      <div class="app" [class.is-offline]="!online()">
        <aside class="sidebar" aria-label="Primary">
          <div class="brand">
            <img src="branding/statocyst-symbol.png" alt="" class="brand__mark" />
            <div class="brand__text">
              <span class="brand__name">Statocyst</span>
              <span class="brand__tag">Music &amp; podcasts</span>
            </div>
          </div>

          <nav class="nav" aria-label="Views">
            @for (item of nav; track item.id) {
              <button
                type="button"
                class="nav__item"
                [class.is-active]="navigation.view() === item.id"
                [attr.aria-current]="navigation.view() === item.id ? 'page' : null"
                [attr.aria-label]="item.label"
                [attr.title]="item.label"
                (click)="navigation.markTopLevel(); navigate(item.id)"
              >
                <sc-icon [name]="item.icon" />
                <span class="nav__label">{{ item.label }}</span>
                @if (item.id === 'library' && library.tracks().length > 0) {
                  <span class="nav__badge">{{ library.tracks().length }}</span>
                }
                @if (item.id === 'offline') {
                  <span class="nav__badge">{{ offlineCount() }}</span>
                }
                @if (item.id === 'podcasts' && podcastStore.unplayedTotal() > 0) {
                  <span class="nav__badge">{{ podcastStore.unplayedTotal() }}</span>
                }
                @if (item.id === 'queue' && playback.queue().entries.length > 0) {
                  <span class="nav__badge">{{ playback.queue().entries.length }}</span>
                }
              </button>
            }
          </nav>

          <div class="sidebar__foot">
            <div class="status" [attr.data-state]="activeState()">
              <span class="status__dot" aria-hidden="true"></span>
              <span class="status__text">{{ statusLabel() }}</span>
            </div>
            <p class="sidebar__hint">Space to play · / to search</p>
            <p class="sidebar__version">
              {{ info()?.version ? 'v' + info()!.version : '—' }}
              @if (info()?.packaged) {
                · packaged
              }
            </p>
          </div>
        </aside>

        <main id="main-content" class="main" tabindex="-1">
          <div class="view-host">
            <div [hidden]="navigation.view() !== 'library'" [attr.inert]="navigation.view() !== 'library' ? '' : null" [attr.aria-hidden]="navigation.view() !== 'library'"><sc-library-view #libraryView /></div>
            <div [hidden]="navigation.view() !== 'offline'" [attr.inert]="navigation.view() !== 'offline' ? '' : null" [attr.aria-hidden]="navigation.view() !== 'offline'"><sc-offline-view [active]="navigation.view() === 'offline'" /></div>
            <div [hidden]="navigation.view() !== 'playlists'" [attr.inert]="navigation.view() !== 'playlists' ? '' : null" [attr.aria-hidden]="navigation.view() !== 'playlists'"><sc-playlists-view /></div>
            <div [hidden]="navigation.view() !== 'podcasts'" [attr.inert]="navigation.view() !== 'podcasts' ? '' : null" [attr.aria-hidden]="navigation.view() !== 'podcasts'"><sc-podcasts-view #podcastsView [active]="navigation.view() === 'podcasts'" /></div>
            <div [hidden]="navigation.view() !== 'settings'" [attr.inert]="navigation.view() !== 'settings' ? '' : null" [attr.aria-hidden]="navigation.view() !== 'settings'"><sc-settings-view /></div>
            <div [hidden]="navigation.view() !== 'now'" [attr.inert]="navigation.view() !== 'now' ? '' : null" [attr.aria-hidden]="navigation.view() !== 'now'">
              @if (podcastNow()) { <sc-podcast-now-playing [active]="navigation.view() === 'now'" (openPodcasts)="navigate('podcasts')" (requestBack)="goBack()" /> }
              @else { <sc-now-playing (openQueue)="navigate('queue')" (requestBack)="goBack()" /> }
            </div>
            <div [hidden]="navigation.view() !== 'queue'" [attr.inert]="navigation.view() !== 'queue' ? '' : null" [attr.aria-hidden]="navigation.view() !== 'queue'"><sc-queue-view [active]="navigation.view() === 'queue'" (openLibrary)="navigate('library')" (goBack)="goBack()" /></div>
          </div>
        </main>

        <sc-transition-foam class="transition-foam" />

        <sc-player-bar
          class="player-slot"
          [class.player-slot--hidden-phone]="navigation.view() === 'now'"
          (openNow)="navigate('now')"
          (openPodcast)="navigate('podcasts')"
          (openQueue)="navigate('queue')"
        />
      </div>

      <div class="sr-only" role="status" aria-live="polite" aria-atomic="true">
        @if (activeTrack(); as track) {
          {{ activeIsPlaying() ? 'Playing' : 'Paused' }}: {{ track.title }} by {{ track.artist }}
        }
      </div>

      @if (!ready()) {
        <div class="boot" role="status" aria-live="polite">
          <div class="boot__orb"></div>
          <p>Opening the deep channel…</p>
        </div>
      }
    }

    <sc-download-status />

    <div class="toasts" [class.toasts--no-player]="navigation.view() === 'now'" aria-live="polite" aria-atomic="false">
      @for (toast of toasts.toasts(); track toast.id) {
        <div
          class="toast"
          [class]="'toast toast--' + toast.kind"
          role="status"
          (mouseenter)="toasts.pause(toast.id)"
          (mouseleave)="toasts.resume(toast.id)"
          (focusin)="toasts.pause(toast.id)"
          (focusout)="toasts.resume(toast.id)"
        >
          <div class="toast__body">
            <span class="toast__message">{{ toast.message }}</span>
            @if (toast.detail) {
              <span class="toast__detail">{{ toast.detail }}</span>
            }
          </div>
          @if (toast.action; as action) {
            <button type="button" class="btn btn--quiet toast__action" (click)="toasts.dismiss(toast.id); action.run()">
              {{ action.label }}
            </button>
          }
          <button
            type="button"
            class="icon-btn toast__close"
            aria-label="Dismiss notification"
            (click)="toasts.dismiss(toast.id)"
          >
            <sc-icon name="close" />
          </button>
        </div>
      }
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        height: 100%;
      }
      .car-setup {
        height: 100%;
        overflow: auto;
        padding: 1rem clamp(1rem, 8vw, 5rem);
        overflow-wrap: anywhere;
        box-sizing: border-box;
      }
      .app {
        position: relative;
        z-index: 1;
        display: grid;
        grid-template-columns: 236px minmax(0, 1fr);
        grid-template-rows: minmax(0, 1fr) auto;
        height: 100vh;
        height: 100dvh;
        padding-top: max(env(safe-area-inset-top, 0px), var(--safe-area-inset-top, 0px));
        padding-bottom: max(env(safe-area-inset-bottom, 0px), var(--safe-area-inset-bottom, 0px));
        padding-left: env(safe-area-inset-left, 0px);
        padding-right: env(safe-area-inset-right, 0px);
        box-sizing: border-box;
      }
      .app.is-offline {
        padding-top: calc(28px + max(env(safe-area-inset-top, 0px), var(--safe-area-inset-top, 0px)));
      }
      .offline-chip {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        z-index: 95;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 7px;
        box-sizing: border-box;
        min-height: 28px;
        padding: max(env(safe-area-inset-top, 0px), var(--safe-area-inset-top, 0px)) 12px 0;
        border: 0;
        border-bottom: 1px solid rgba(255, 196, 92, 0.45);
        border-radius: 0;
        background: rgba(24, 18, 6, 0.96);
        color: var(--warning);
        font: inherit;
        font-size: 0.74rem;
        cursor: pointer;
        backdrop-filter: blur(12px);
      }
      .offline-chip:hover {
        background: rgba(38, 28, 8, 0.98);
      }
      .sidebar {
        grid-row: 1;
        display: flex;
        flex-direction: column;
        gap: 22px;
        padding: 22px 14px 18px;
        border-right: 1px solid var(--line);
        background: var(--sidebar-bg);
        min-height: 0;
      }
      .brand {
        display: flex;
        align-items: center;
        gap: 11px;
        padding: 0 8px;
      }
      .brand__mark {
        width: 40px;
        height: 40px;
        object-fit: contain;
        border-radius: 10px;
      }
      .brand__text {
        display: grid;
        gap: 1px;
        min-width: 0;
      }
      .brand__name {
        font: 700 1.28rem/1.1 var(--font-display);
        letter-spacing: -0.035em;
      }
      .brand__tag {
        font-size: 0.62rem;
        letter-spacing: 0.16em;
        text-transform: uppercase;
        color: var(--muted);
        white-space: nowrap;
      }
      .nav {
        display: grid;
        gap: 4px;
      }
      .nav__item {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        padding: 10px 12px;
        border-radius: 11px;
        border: 1px solid transparent;
        background: none;
        color: var(--muted);
        font: inherit;
        font-size: 0.86rem;
        cursor: pointer;
        text-align: left;
        transition: color 140ms ease, background 140ms ease, border-color 140ms ease;
      }
      .nav__item:hover {
        color: var(--text);
        background: color-mix(in srgb, var(--text) 6%, transparent);
      }
      .nav__item.is-active {
        font-weight: 650;
        color: var(--cyan);
        background: var(--selected);
      }
      .nav__item.is-active .nav__badge {
        color: var(--on-accent);
        background: var(--cyan);
      }
      .nav__item.is-active sc-icon {
        color: var(--cyan);
      }
      .nav__label {
        flex: 1;
      }
      .nav__badge {
        font-size: 0.64rem;
        padding: 1px 7px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--text) 12%, transparent);
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      .sidebar__foot {
        margin-top: auto;
        display: grid;
        gap: 7px;
        padding: 0 10px;
      }
      .status {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 0.68rem;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .status__dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: color-mix(in srgb, var(--text) 40%, transparent);
      }
      .status[data-state='playing'] .status__dot {
        background: var(--cyan);
        box-shadow: 0 0 10px var(--cyan);
        animation: blink 1.8s ease-in-out infinite;
      }
      .status[data-state='buffering'] .status__dot {
        background: var(--violet);
        box-shadow: 0 0 10px var(--violet);
      }
      .status[data-state='waiting-network'] .status__dot {
        background: var(--warning);
        box-shadow: 0 0 10px var(--warning);
      }
      .status[data-state='error'] .status__dot {
        background: var(--danger);
        box-shadow: 0 0 10px var(--danger);
      }
      .sidebar__hint,
      .sidebar__version {
        margin: 0;
        font-size: 0.64rem;
        color: var(--muted);
        opacity: 0.75;
      }
      .main {
        grid-column: 2;
        grid-row: 1;
        overflow: auto;
        min-width: 0;
        min-height: 0;
        outline: none;
        scroll-behavior: smooth;
      }
      .player-slot {
        grid-column: 1 / -1;
        grid-row: 2;
      }
      .transition-foam {
        grid-column: 2;
        grid-row: 1;
        min-height: 0;
      }
      .boot {
        position: fixed;
        inset: 0;
        display: grid;
        place-items: center;
        gap: 16px;
        justify-items: center;
        background: rgba(3, 7, 16, 0.86);
        backdrop-filter: blur(10px);
        z-index: 60;
        color: var(--muted);
        font-size: 0.82rem;
        letter-spacing: 0.08em;
      }
      .boot__orb {
        width: 54px;
        height: 54px;
        border-radius: 50%;
        border: 1px solid color-mix(in srgb, var(--cyan) 40%, transparent);
        box-shadow:
          0 0 30px color-mix(in srgb, var(--cyan) 20%, transparent),
          inset 0 0 20px color-mix(in srgb, var(--cyan) 16%, transparent);
        animation: pulse 1.6s ease-in-out infinite;
      }
      .fatal {
        display: grid;
        place-items: center;
        align-content: center;
        gap: 12px;
        height: 100vh;
        padding: 30px;
        text-align: center;
      }
      .fatal img {
        width: 88px;
        opacity: 0.8;
      }
      .fatal h1 {
        margin: 0;
        font-size: 1.6rem;
      }
      .fatal p {
        margin: 0;
        color: var(--muted);
        max-width: 52ch;
      }
      .fatal code {
        font-family: var(--mono);
        font-size: 0.82em;
        padding: 2px 6px;
        border-radius: 6px;
        background: color-mix(in srgb, var(--text) 10%, transparent);
      }
      .toasts {
        position: fixed;
        bottom: 118px;
        right: 18px;
        display: grid;
        gap: 8px;
        z-index: 100;
        max-width: min(380px, calc(100vw - 36px));
        pointer-events: none;
      }
      .toast {
        pointer-events: auto;
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 11px 12px 11px 14px;
        border-radius: 12px;
        border: 1px solid var(--line);
        background: var(--panel-strong);
        box-shadow: var(--shadow);
        animation: toast-in 220ms ease both;
      }
      .toast--success {
        border-color: rgba(74, 222, 128, 0.34);
      }
      .toast--error {
        border-color: rgba(255, 107, 138, 0.42);
      }
      .toast__body {
        display: grid;
        gap: 2px;
        flex: 1;
        min-width: 0;
      }
      .toast__message {
        font-size: 0.82rem;
        font-weight: 600;
      }
      .toast__detail {
        font-size: 0.72rem;
        color: var(--muted);
        overflow-wrap: anywhere;
      }
      .toast__action {
        flex: none;
        min-height: 36px;
        padding: 4px 12px;
      }
      .toast__close {
        font-size: 0.8rem;
        opacity: 0.7;
      }
      .skip-link {
        position: fixed;
        top: -60px;
        left: 16px;
        z-index: 200;
        padding: 8px 14px;
        border-radius: 8px;
        background: var(--cyan);
        color: var(--on-accent);
        font-size: 0.8rem;
        font-weight: 600;
        text-decoration: none;
        transition: top 120ms ease;
      }
      .skip-link:focus {
        top: 12px;
      }
      @keyframes pulse {
        0%,
        100% {
          transform: scale(0.94);
          opacity: 0.7;
        }
        50% {
          transform: scale(1.04);
          opacity: 1;
        }
      }
      @keyframes blink {
        0%,
        100% {
          opacity: 1;
        }
        50% {
          opacity: 0.45;
        }
      }
      @keyframes toast-in {
        from {
          opacity: 0;
          transform: translateY(-6px);
        }
        to {
          opacity: 1;
          transform: none;
        }
      }
      /* Tablet: compact icon rail (labels stay as aria-label and tooltips) so content keeps the width. */
      @media (max-width: 1100px) {
        .app {
          grid-template-columns: 76px minmax(0, 1fr);
        }
        .brand__text,
        .nav__label,
        .sidebar__foot,
        .nav__badge {
          display: none;
        }
        .brand {
          justify-content: center;
          padding: 0;
        }
        .nav__item {
          justify-content: center;
          padding: 12px;
          font-size: 1rem;
        }
      }
      @media (max-width: 720px) {
        .app {
          grid-template-columns: 1fr;
          grid-template-rows: minmax(0, 1fr) auto auto;
          /* The bottom inset is applied once, under the tab bar, so it keeps the tab bar's own background. */
          padding-bottom: 0;
        }
        .toasts {
          left: 8px;
          right: 8px;
          bottom: calc(156px + 12px + max(env(safe-area-inset-bottom, 0px), var(--safe-area-inset-bottom, 0px)));
          max-width: none;
        }
        .toast {
          padding: 5px 8px 5px 14px;
          align-items: center;
        }
        /* Now Playing hides the mini player, so toasts sit just above the tab bar. */
        .toasts--no-player {
          bottom: calc(76px + 12px + max(env(safe-area-inset-bottom, 0px), var(--safe-area-inset-bottom, 0px)));
        }
        .sidebar {
          grid-column: 1;
          grid-row: 3;
          flex-direction: row;
          align-items: stretch;
          gap: 4px;
          padding: 6px 8px calc(6px + max(env(safe-area-inset-bottom, 0px), var(--safe-area-inset-bottom, 0px)));
          border-right: 0;
          border-top: 1px solid var(--line);
        }
        .brand,
        .sidebar__foot {
          display: none;
        }
        .nav {
          display: flex;
          width: 100%;
          margin-left: 0;
          gap: 4px;
        }
        .nav__item {
          flex: 1;
          flex-direction: column;
          justify-content: center;
          gap: 3px;
          padding: 7px 2px;
          min-height: 56px;
          font-size: 1.25rem;
        }
        .nav__label {
          display: block;
          flex: none;
          font-size: 0.6rem;
          letter-spacing: 0.02em;
        }
        .main {
          grid-column: 1;
          grid-row: 1;
        }
        .player-slot {
          grid-column: 1;
          grid-row: 2;
        }
        .transition-foam {
          grid-column: 1;
          grid-row: 1;
        }
      }
      /* Now Playing already carries full transport; don't stack a mini-player over it. Its layout
         is compressed so the transport stays above the fold on short phones. */
      @media (max-width: 720px) {
        .player-slot--hidden-phone {
          display: none;
        }
      }
      /* Touch devices: never present a control smaller than 44×44 CSS pixels. */
      @media (pointer: coarse) {
        .nav__item {
          min-height: 44px;
        }
        :host ::ng-deep .icon-btn {
          min-width: 44px;
          min-height: 44px;
        }
        :host ::ng-deep .segmented button {
          min-height: 44px;
        }
      }
    `,
  ],
})
export class AppComponent {
  @ViewChild('libraryView') private libraryView?: LibraryViewComponent;
  @ViewChild('podcastsView') private podcastsView?: PodcastsViewComponent;
  private readonly destinationScroll = new Map<View, number>();
  protected readonly library = inject(LibraryStore);
  protected readonly jellyfin = inject(JellyfinStore);
  protected readonly downloads = inject(DownloadsStore);
  protected readonly playlistsStore = inject(PlaylistsStore);
  protected readonly playback = inject(PlaybackStore);
  protected readonly settingsStore = inject(SettingsStore);
  protected readonly toasts = inject(ToastStore);
  private readonly deepLinks = inject(DeepLinkService);
  private readonly account = inject(OtAuthService);
  private readonly serverSync = inject(ServerSyncService);
  private readonly dialogs = inject(DialogService);
  protected readonly navigation = inject(NavigationStore);
  protected readonly podcastStore = inject(PodcastsStore);
  protected readonly podcastPlayback = inject(PodcastPlaybackStore);
  protected readonly podcastNow = computed(() => {
    // The active track is authoritative; the podcast store's active flag can
    // lag after switching back to music.
    const track = this.playback.track();
    if (track && this.playback.snapshot().active) return track.mediaKind === 'podcast' || track.sourceKind === 'podcast';
    return this.podcastPlayback.active();
  });
  /** State of whichever source (music or podcast) currently owns playback. */
  protected readonly activeState = computed(() =>
    this.podcastNow() ? this.podcastPlayback.snapshot().state : this.playback.snapshot().state,
  );
  protected readonly activeTrack = computed(() =>
    this.podcastNow() ? (this.podcastPlayback.track() ?? this.playback.track()) : this.playback.track(),
  );
  protected readonly activeIsPlaying = computed(() =>
    this.podcastNow() ? this.podcastPlayback.isPlaying() : this.playback.isPlaying(),
  );
  private readonly transitions = inject(ScreenTransitionService);
  protected readonly bridgeAvailable = bridgeAvailable;
  private readonly audio = inject(AudioEngineService);

  readonly ready = signal(false);
  readonly info = signal<AppInfo | null>(null);
  /** Best-effort WebView connectivity, used only for the shell banner. */
  // Android's WebView can report navigator.onLine=false behind a VPN or after a
  // transient network event. Start optimistic and let the native check correct it,
  // so a false banner never flashes before the first probe.
  readonly online = signal(
    typeof navigator === 'undefined' || isNativePlatform() ? true : navigator.onLine,
  );
  protected readonly offlineCount = computed(() =>
    this.library.tracks().filter((track) => isOnDeviceTrack(track) || this.downloads.isDownloaded()(track.id)).length,
  );

  protected readonly isWeb = isWebPlatform();
  private readonly allNav: NavItem[] = [
    { id: 'library', label: 'Library', icon: 'library' },
    { id: 'playlists', label: 'Playlists', icon: 'sparkles' },
    { id: 'podcasts', label: 'Podcasts', icon: 'podcast' },
    { id: 'queue', label: 'Queue', icon: 'queue' },
    { id: 'offline', label: 'Offline', icon: 'offline' },
    { id: 'settings', label: 'Settings', icon: 'settings' },
  ];
  /** The web player has no downloads or local files, and no podcast host, so those views are hidden. */
  protected readonly nav: NavItem[] = this.isWeb
    ? this.allNav.filter((item) => item.id !== 'offline' && item.id !== 'podcasts')
    : this.allNav;
  private navigationGeneration = 0;

  constructor() {
    // Root-scoped history observer: starting the app must record plays even when
    // the Playlists view has never been opened.
    inject(ListeningHistoryStore);
    // Publish the car snapshot even when the Playlists view has never been opened.
    inject(CarSnapshotStore);
    void this.podcastStore.init();
    // Error toasts belong to the screen that raised them; drop them on navigation.
    let lastView = this.navigation.view();
    effect(() => {
      const view = this.navigation.view();
      if (view !== lastView) {
        lastView = view;
        untracked(() => this.toasts.dismissErrors());
      }
    });
    this.setupBackButton();
    this.setupConnectivity();
    void this.bootstrap();
  }

  private setupConnectivity(): void {
    // The WebView's navigator.onLine can stay false behind a VPN or after a
    // transient network event. The native ConnectivityManager is authoritative.
    const refresh = async (): Promise<void> => {
      if (!isNativePlatform()) return;
      try {
        const plugin = (window as unknown as {
          Capacitor?: { Plugins?: Record<string, { networkOnline?: () => Promise<{ online?: boolean }> }> };
        }).Capacitor?.Plugins?.['Statocyst'];
        const result = await plugin?.networkOnline?.();
        if (typeof result?.online === 'boolean') this.online.set(result.online);
      } catch {
        // Keep the browser's view when the native check is unavailable.
      }
    };
    window.addEventListener('online', () => {
      this.online.set(true);
      void refresh();
    });
    window.addEventListener('offline', () => {
      if (isNativePlatform()) void refresh();
      else this.online.set(false);
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void refresh();
    });
    void refresh();
    window.setInterval(() => void refresh(), 30_000);
  }

  /**
   * Switches views and moves focus to the main landmark so keyboard and screen
   * reader users land in the new content instead of staying on the nav button.
   */
  protected navigate(view: View): void {
    const current = this.navigation.view();
    if (cancelPendingForRepeatedDestination(current, view, () => this.transitions.cancelPendingNavigation())) {
      this.navigationGeneration++;
      return;
    }
    const generation = ++this.navigationGeneration;
    if (current === 'library' && view !== 'library') this.libraryView?.onDestinationDeparture();
    const main = document.getElementById('main-content');
    if (current !== 'now' && current !== 'queue' && main) this.destinationScroll.set(current, main.scrollTop);
    void this.transitions.go(view).then(() => {
      if (!isCurrentNavigation(view, generation, this.navigationGeneration, this.navigation.view())) return;
      if (view !== 'now' && view !== 'queue' && main) jumpTo(main, this.destinationScroll.get(view) ?? 0);
      // The scroller is shared: Now Playing and Queue must open at the top, not at the library's offset.
      else if (main) jumpTo(main, 0);
      queueMicrotask(() => {
        if (this.navigation.view() === view) document.getElementById('main-content')?.focus({ preventScroll: true });
      });
    });
  }

  protected async goBack(): Promise<boolean> {
    this.transitions.resolvePendingNavigation();
    const generation = ++this.navigationGeneration;
    const current = this.navigation.view();
    if (current === 'library' && this.libraryView?.back()) return true;
    if (current === 'podcasts' && this.podcastsView?.back()) return true;
    const target = this.navigation.peekBack();
    const main = document.getElementById('main-content');
    if (!(await this.transitions.back())) return false;
    if (!isCurrentNavigation(target, generation, this.navigationGeneration, this.navigation.view())) return true;
    if (target && target !== 'now' && target !== 'queue' && main) {
      jumpTo(main, this.destinationScroll.get(target) ?? 0);
    }
    queueMicrotask(() => {
      if (isCurrentNavigation(target, generation, this.navigationGeneration, this.navigation.view())) main?.focus({ preventScroll: true });
    });
    return true;
  }

  /**
   * Moves focus without a fragment navigation: `#main-content` on a `file://`
   * URL would be treated as a document navigation by Electron and unload the
   * app shell.
   */
  protected skipToContent(event: Event): void {
    event.preventDefault();
    const main = document.getElementById('main-content');
    if (!main) return;
    main.focus();
    main.scrollIntoView({ block: 'start' });
  }

  protected async finishCarSetup(): Promise<void> {
    const { App } = await import('@capacitor/app');
    await App.exitApp();
  }

  private setupBackButton(): void {
    if (!isNativePlatform()) return;
    void import('@capacitor/app').then(({ App }) => {
      App.addListener('backButton', () => {
        void this.goBack().then((handled) => {
          if (!handled) void App.exitApp();
        });
      });
    });
  }

  private async bootstrap(): Promise<void> {
    if (!bridgeAvailable()) return;
    performance.mark('statocyst:boot-start');
    this.audio.start();
    this.deepLinks.start();
    void this.account.init();
    // Downloads only decorate rows with an offline badge; do not hold first
    // paint for them. Settings, playback and the library are the critical path.
    void this.downloads.init();
    await Promise.all([
      this.settingsStore.init().catch(() => undefined),
      this.playback.init(),
      this.library.init(),
    ]);
    // Server health is a network probe. It updates the badge when it answers,
    // but the app has to be usable offline, so it never blocks the shell.
    void this.jellyfin.init();
    void this.playlistsStore.start().catch(() => this.playlistsStore.syncFailed.set(true));
    void this.serverSync.start().catch(() => undefined);
    this.ready.set(true);
    performance.mark('statocyst:shell-interactive');
    void bridge()
      .app.info()
      .then((info) => this.info.set(info))
      .catch(() => undefined);
  }

  protected statusLabel(): string {
    const state = this.activeState();
    switch (state) {
      case 'playing':
        return 'Playing';
      case 'buffering':
        return 'Buffering';
      case 'waiting-network':
        return 'Waiting for network';
      case 'paused':
        return 'Paused';
      case 'ended':
        return 'Queue ended';
      case 'error':
        return 'Audio error';
      default:
        return 'Idle';
    }
  }

  private activeStore(): PlaybackStore | PodcastPlaybackStore {
    return this.podcastNow() ? this.podcastPlayback : this.playback;
  }

  @HostListener('window:keydown', ['$event'])
  protected onKeydown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable="true"]')) {
      if (event.key === 'Escape') target.blur();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    switch (event.key) {
      case ' ':
        event.preventDefault();
        void this.activeStore().toggle();
        break;
      case 'ArrowRight':
        event.preventDefault();
        void this.activeStore().seekBy(5000);
        break;
      case 'ArrowLeft':
        event.preventDefault();
        void this.activeStore().seekBy(-5000);
        break;
      case 'n':
      case 'N':
        void this.activeStore().next();
        break;
      case 'p':
      case 'P':
        void this.activeStore().previous();
        break;
      case 'm':
      case 'M':
        void this.activeStore().toggleMute();
        break;
      case 's':
      case 'S':
        if (!this.podcastNow()) void this.playback.toggleShuffle();
        break;
      case 'r':
      case 'R':
        if (!this.podcastNow()) void this.playback.cycleRepeat();
        break;
      case '?':
        event.preventDefault();
        void this.dialogs.shortcuts();
        break;
      case '/':
        event.preventDefault();
        // Some layouts and synthetic keyboards report Shift+/ as '/' with shiftKey: that is '?'.
        if (event.shiftKey) {
          void this.dialogs.shortcuts();
          break;
        }
        this.navigate('library');
        setTimeout(() => document.getElementById('library-search')?.focus(), 0);
        break;
    }
  }
}
