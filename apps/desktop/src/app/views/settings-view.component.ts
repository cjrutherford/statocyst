import { SHORTCUTS } from '../core/shortcuts';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';
import type {
  AppInfo,
  CacheStats,
  DiagnosticsInfo,
  DensityPreference,
  DownloadProfile,
  HealthCheck,
  QualityPreference,
  Settings,
  ThemePreference,
} from '@statocyst/contracts';
import { IconComponent, type IconName } from '../components/icon.component';
import { AccountPanelComponent } from '../components/account-panel.component';
import { JellyfinPanelComponent } from '../components/jellyfin-panel.component';
import { bridge, isNativePlatform, isWebPlatform, nativePlatform } from '../core/bridge';
import { DialogService } from '../core/dialog.service';
import { SettingsStore } from '../core/settings.store';
import { DownloadsStore } from '../core/downloads.store';
import { ScreenTransitionService } from '../core/screen-transition.service';
import { LibraryStore } from '../core/library.store';
import { ToastStore } from '../core/toast.store';
import { formatBytes } from '../core/format';

type SettingsTab = 'general' | 'jellyfin' | 'storage' | 'car' | 'diagnostics' | 'about';

@Component({
  selector: 'sc-settings-view',
  standalone: true,
  imports: [IconComponent, JellyfinPanelComponent, AccountPanelComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="view" aria-labelledby="settings-heading">
      <header class="view__head">
        <div>
          <p class="eyebrow">Preferences</p>
          <h1 id="settings-heading">Settings</h1>
          <p class="lede">
            @if (isIos()) {
              Appearance, Jellyfin, storage, AirPlay &amp; CarPlay and on-device data.
            } @else if (isNative()) {
              Appearance, Jellyfin, storage, Android Auto and on-device data.
            } @else {
              Appearance, Jellyfin, storage and on-device data.
            }
          </p>
        </div>
        @if (tab() === 'diagnostics') {
          <button type="button" class="btn btn--quiet" (click)="refresh()">
            <sc-icon name="refresh" /> Refresh diagnostics
          </button>
        }
      </header>

      <div class="tabs" role="tablist" aria-label="Settings sections">
        @for (item of tabs(); track item.id) {
          <button
            type="button"
            role="tab"
            class="tab"
            [id]="'settings-tab-' + item.id"
            [class.is-active]="tab() === item.id"
            [attr.aria-selected]="tab() === item.id"
            [attr.aria-controls]="'settings-panel'"
            [attr.tabindex]="tab() === item.id ? 0 : -1"
            (click)="selectTab(item.id)"
            (keydown)="onTabKey($event)"
          >
            <sc-icon [name]="item.icon" /> {{ item.label }}
          </button>
        }
      </div>

      <div
        class="grid"
        id="settings-panel"
        role="tabpanel"
        [attr.aria-labelledby]="'settings-tab-' + tab()"
      >
        @if (tab() === 'general') {
        <section class="card" aria-labelledby="appearance-heading">
          <h2 id="appearance-heading">Appearance</h2>
          <p class="card__hint">
            @if (isNative()) {
              The shell follows your device theme by default.
            } @else {
              The shell follows your desktop theme by default.
            }
          </p>

          <div class="field">
            <span class="field__label" id="theme-label">Theme</span>
            <div class="segmented" role="radiogroup" aria-labelledby="theme-label">
              @for (option of themes; track option.value) {
                <button
                  type="button"
                  role="radio"
                  [attr.aria-checked]="settings.settings().theme === option.value"
                  [class.is-active]="settings.settings().theme === option.value"
                  (click)="setTheme(option.value)"
                >
                  {{ option.label }}
                </button>
              }
            </div>
          </div>

          <div class="field">
            <span class="field__label" id="density-label">Density</span>
            <div class="segmented" role="radiogroup" aria-labelledby="density-label">
              @for (option of densities; track option.value) {
                <button
                  type="button"
                  role="radio"
                  [attr.aria-checked]="settings.settings().density === option.value"
                  [class.is-active]="settings.settings().density === option.value"
                  (click)="setDensity(option.value)"
                >
                  {{ option.label }}
                </button>
              }
            </div>
          </div>

          <div class="field">
            <span class="field__label" id="quality-label">Streaming quality</span>
            <div class="segmented" role="radiogroup" aria-labelledby="quality-label">
              @for (option of qualities; track option.value) {
                <button
                  type="button"
                  role="radio"
                  [attr.aria-checked]="settings.settings().quality === option.value"
                  [class.is-active]="settings.settings().quality === option.value"
                  (click)="setQuality(option.value)"
                >
                  {{ option.label }}
                </button>
              }
            </div>
            <p class="card__hint">
              {{ settings.settings().quality === 'lossless'
                ? 'Always plays the original file.'
                : 'Plays the original while the connection can carry it, and falls back to a 192 kbps stream when it cannot. Songs already downloaded or cached always play as the original.' }}
            </p>
          </div>
        </section>
        }

        @if (isNative() && tab() === 'car') {
        <section class="card" aria-labelledby="car-heading">
          @if (isIos()) {
            <h2 id="car-heading">Car, AirPlay and Lock Screen</h2>
            <p class="card__hint">
              Statocyst integrates with iOS Now Playing, Control Center, Lock Screen, AirPlay and
              Bluetooth head units so transport controls, scrubbing and artwork stay in sync.
            </p>
            <ol class="car-steps">
              <li>Start playback in Statocyst, then connect to your car via Bluetooth, USB or CarPlay Now Playing.</li>
              <li>Use your steering wheel, head unit or Lock Screen controls to play, pause, skip, scrub, shuffle and repeat.</li>
              <li>For lossless wireless playback at home or in the car, select your receiver from the iOS Control Center AirPlay route picker.</li>
            </ol>
          } @else {
            <h2 id="car-heading">Car and Android Auto</h2>
            <p class="card__hint">
              Statocyst appears in Android Auto as a media app: browse Recents, Favorites, Playlists,
              Radio, Albums, Artists and Tracks from the head unit, or ask Assistant to play something.
            </p>
            <ol class="car-steps">
              <li>Connect your phone to the car. Statocyst appears in the media app list.</li>
              <li>If it is missing, open Android Auto settings, choose <strong>Customize launcher</strong> and make sure Statocyst is ticked.</li>
              <li>
                Still missing, and installed outside Google Play? Tap the Android Auto version number ten
                times to enable developer settings, then turn on <strong>Unknown sources</strong>.
              </li>
            </ol>
            @if (browseAccess(); as access) {
              <h3 class="section-label">Head units and controllers</h3>
              @if (access.denied.length === 0 && access.allowed.length === 0) {
                <p class="card__hint">
                  None blocked. If your head unit shows an empty browse list, reconnect it and come
                  back: a blocked app will be listed here so you can allow it.
                </p>
              }
              @for (pkg of access.denied; track pkg) {
                <div class="access-row">
                  <code>{{ pkg }}</code>
                  <span class="card__hint">Blocked</span>
                  <button type="button" class="btn" (click)="setBrowseAllowed(pkg, true)">Allow</button>
                </div>
              }
              @for (pkg of access.allowed; track pkg) {
                <div class="access-row">
                  <code>{{ pkg }}</code>
                  <span class="card__hint">Allowed</span>
                  <button type="button" class="btn btn--quiet" (click)="setBrowseAllowed(pkg, false)">Remove</button>
                </div>
              }
            }
            <p class="card__hint">
              Tips: say "play radio like <em>song</em>" to start a song radio, or use the Shuffle and
              Repeat buttons on the head unit. Browse is limited to the Android Auto system and
              Google Assistant; other apps stay blocked until you allow them above.
            </p>
          }
        </section>
        }

        @if (!isNative() && tab() === 'general') {
        <section class="card" aria-labelledby="shortcuts-heading">
          <h2 id="shortcuts-heading">Keyboard</h2>
          <p class="card__hint">Shortcuts stay inside the player, never the system.</p>
          <dl class="shortcuts">
            @for (shortcut of shortcuts; track shortcut.label) {
              <div>
                <dt>
                  @for (key of shortcut.keys; track key; let i = $index) {
                    @if (i > 0 && shortcut.separator) { {{ shortcut.separator }} }
                    <kbd>{{ key }}</kbd>
                  }
                </dt>
                <dd>{{ shortcut.label }}</dd>
              </div>
            }
          </dl>
        </section>
        }

        @if (tab() === 'diagnostics') {
        <section class="card card--wide" aria-labelledby="diagnostics-heading">
          <div class="card__head">
            <div>
              <h2 id="diagnostics-heading">Local data and diagnostics</h2>
              <p class="card__hint">
                @if (isNative()) {
                  Everything below is stored on this device. Statocyst makes no network request
                  for local playback.
                } @else {
                  Everything below is stored on this machine. Statocyst makes no network request
                  for local playback.
                }
              </p>
            </div>
            <span
              class="health"
              [class.health--ok]="diagnostics()?.integrity === 'ok'"
              [class.health--bad]="diagnostics()?.integrity === 'failed'"
            >
              <sc-icon name="check" />
              {{ diagnostics()?.integrity === 'ok' ? 'Database healthy' : 'Database unknown' }}
            </span>
          </div>

          @if (diagnostics(); as data) {
            <dl class="facts">
              <div>
                <dt>Database</dt>
                <dd class="path" [title]="data.databasePath">{{ data.databasePath }}</dd>
              </div>
              @if (data.logPath) {
                <div>
                  <dt>Log file</dt>
                  <dd class="path" [title]="data.logPath">{{ data.logPath }}</dd>
                </div>
              }
              <div><dt>Database size</dt><dd>{{ formatBytes(data.databaseBytes) }}</dd></div>
              <div><dt>Cache size</dt><dd>{{ formatBytes(data.cacheBytes) }}</dd></div>
              <div><dt>Schema version</dt><dd>{{ data.schemaVersion }}</dd></div>
              <div><dt>Queue entries</dt><dd>{{ data.queueEntries }}</dd></div>
              <div><dt>Catalogued tracks</dt><dd>{{ data.trackCount }}</dd></div>
              @if (info(); as app) {
                @if (isNative()) {
                  <div><dt>WebView</dt><dd>{{ app.chrome }}</dd></div>
                  <div><dt>Version</dt><dd>{{ app.version }}</dd></div>
                } @else {
                  <div><dt>Electron</dt><dd>{{ app.electron }}</dd></div>
                  <div><dt>Chromium</dt><dd>{{ app.chrome }}</dd></div>
                  <div><dt>Node</dt><dd>{{ app.node }}</dd></div>
                }
                <div><dt>Platform</dt><dd>{{ app.platform }}</dd></div>
              }
            </dl>
          } @else {
            <p class="card__hint">Reading diagnostics…</p>
          }

          <h3 class="section-label">Local health checks</h3>
          @if (health().length > 0) {
            <ul class="checks">
              @for (check of health(); track check.id) {
                <li class="check" [attr.data-status]="check.status">
                  <sc-icon [name]="check.status === 'fail' ? 'close' : check.status === 'warn' ? 'alert' : 'check'" />
                  <span class="check__body">
                    <strong>{{ check.label }}</strong>
                    <span>{{ check.detail }}</span>
                  </span>
                </li>
              }
            </ul>
          } @else {
            <p class="card__hint">Running local checks…</p>
          }

          <div class="card__actions">
            @if (!isNative() && !isWeb) {
              <button type="button" class="btn" (click)="openDataFolder()">
                <sc-icon name="folder" /> Open data folder
              </button>
            }
            <button type="button" class="btn" (click)="exportBundle()">
              <sc-icon name="download" /> Export support bundle
            </button>
            @if (!isNative() && !isWeb) {
              <button type="button" class="btn btn--danger" (click)="quit()">
                <sc-icon name="close" /> Quit Statocyst
              </button>
            }
          </div>
        </section>
        }

        @if (tab() === 'general') {
        <section class="card card--wide" aria-labelledby="settings-podcasts-heading">
          <div class="card__head">
            <div>
              <h2 id="settings-podcasts-heading">Podcasts</h2>
              <p class="card__hint">
                Feeds are fetched on this device. Podcast Index search is optional and uses the
                key you add in the Podcasts view.
              </p>
            </div>
          </div>

          <label class="toggle-row">
            <input
              type="checkbox"
              [checked]="settings.settings().podcastRefreshOnLaunch"
              (change)="setPodcastRefreshOnLaunch($event)"
            />
            <span class="toggle-row__text">
              <strong>Refresh podcasts when Statocyst starts</strong>
              <span>Checks due feeds shortly after the app is ready. Manual refresh always works.</span>
            </span>
          </label>

          <label class="toggle-row">
            <input
              type="checkbox"
              [checked]="settings.settings().podcastAllowLocalNetwork"
              (change)="setPodcastAllowLocalNetwork($event)"
            />
            <span class="toggle-row__text">
              <strong>Allow local-network podcast feeds</strong>
              <span>
                Permits RFC1918/loopback feeds such as a self-hosted server. Link-local and
                metadata addresses stay blocked. Leave off unless you need it.
              </span>
            </span>
          </label>
        </section>
        }

        @if ((isNative() || canVibrate) && tab() === 'general') {
        <section class="card card--wide" aria-labelledby="haptics-heading">
          <div class="card__head">
            <div>
              <h2 id="haptics-heading">Feedback</h2>
            </div>
          </div>
          <label class="toggle-row">
            <input
              type="checkbox"
              [checked]="settings.settings().hapticFeedback"
              (change)="setHapticFeedback($event)"
            />
            <span class="toggle-row__text">
              <strong>Haptic feedback</strong>
              <span>A short vibration when you play or pause, favorite a track or pick a sleep timer.</span>
            </span>
          </label>
        </section>
        }

        @if (tab() === 'general') {
        <section class="card card--wide" aria-labelledby="privacy-heading">
          <div class="card__head">
            <div>
              <h2 id="privacy-heading">Privacy</h2>
              <p class="card__hint">
                Logs stay in the data folder and secrets are redacted before they are written.
                Nothing is uploaded, and there is no third-party analytics.
              </p>
            </div>
          </div>

          <label class="toggle-row">
            <input
              type="checkbox"
              [checked]="settings.settings().listeningHistory"
              (change)="setListeningHistory($event)"
            />
            <span class="toggle-row__text">
              <strong>Save local listening history</strong>
              <span>
                Records play counts and last-played dates in the local database so the Recently
                played list and local For you mixes can use them. Off by default; never sent to a
                server.
              </span>
            </span>
          </label>

          @if (automatic.error()) { <p role="alert">{{ automatic.error() }}</p> }
          @if (externalArtwork() !== null) {
            <label class="toggle-row">
              <input
                type="checkbox"
                [checked]="externalArtwork()"
                (change)="setExternalArtwork($event)"
              />
              <span class="toggle-row__text">
                <strong>Fetch missing artwork online</strong>
                <span>
                  Looks up cover art and artist photos on MusicBrainz, the Cover Art Archive and
                  Wikimedia Commons for songs that have none. This sends the artist, album and year
                  (not your files or account) to those services. Off by default; found images are
                  cached on this device.
                </span>
              </span>
            </label>
            <p class="card__hint">{{ automatic.summary() }}</p>
            <div class="artwork-refresh">
              <button
                type="button"
                class="btn"
                [disabled]="reanalyzingArtwork()"
                (click)="reanalyzeArtwork()"
              >
                <sc-icon name="refresh" />
                {{ reanalyzingArtwork() ? 'Reanalyzing…' : 'Reanalyze artwork' }}
              </button>
              <span class="card__hint">
                Clears cached covers and artist photos, then reloads them from the enabled sources.
                Manual cover choices are preserved. Open Edit artwork on an album to review a match.
              </span>
            </div>
          }

          <p class="card__hint">
            Turning this off stops new history from being written. Existing counts remain in the
            local database until you delete it.
          </p>
        </section>
        }

        @if (tab() === 'storage') {
        <section class="card card--wide" aria-labelledby="cache-heading">
          <div class="card__head">
            <div>
              <h2 id="cache-heading">Rolling cache</h2>
              <p class="card__hint">
                Recently streamed audio is kept locally up to the budget below. It is evicted
                least-recently-used first and never includes your pinned downloads.
              </p>
            </div>
            @if (cacheStats(); as cache) {
              <span class="health" [class.health--bad]="cache.pressure">
                <sc-icon [name]="cache.pressure ? 'alert' : 'check'" />
                {{ formatBytes(cache.bytes) }} of {{ formatBytes(cache.budgetBytes) }}
              </span>
            }
          </div>

          <div class="field">
            <span class="field__label" id="budget-label">Cache budget</span>
            <div class="segmented" role="radiogroup" aria-labelledby="budget-label">
              @for (option of budgets; track option.value) {
                <button
                  type="button"
                  role="radio"
                  [attr.aria-checked]="settings.settings().cacheBudgetBytes === option.value"
                  [class.is-active]="settings.settings().cacheBudgetBytes === option.value"
                  (click)="setCacheBudget(option.value)"
                >
                  {{ option.label }}
                </button>
              }
            </div>
          </div>

          @if (cacheStats(); as cache) {
            <dl class="facts">
              <div><dt>Cached tracks</dt><dd>{{ cache.entries }}</dd></div>
              <div><dt>Cache used</dt><dd>{{ formatBytes(cache.bytes) }}</dd></div>
              <div>
                <dt>Storage pressure</dt>
                <dd>{{ cache.pressure ? 'Budget reduced to protect free space' : 'None detected' }}</dd>
              </div>
            </dl>
          } @else {
            <p class="card__hint">Reading cache state…</p>
          }

          <div class="card__actions">
            <button type="button" class="btn btn--quiet" (click)="reconcileCache()">
              <sc-icon name="refresh" /> Check cache files
            </button>
            <button type="button" class="btn btn--danger" (click)="clearCache()">
              <sc-icon name="trash" /> Clear cache
            </button>
          </div>
        </section>
        }

        @if (tab() === 'storage') {
        <section class="card card--wide" aria-labelledby="downloads-heading">
          <div class="card__head">
            <div>
              <h2 id="downloads-heading">Downloads</h2>
              <p class="card__hint">
                @if (downloads.supported) {
                  Pinned tracks are kept on this device and play without a network connection.
                  They are never evicted by the cache.
                } @else {
                  This build cannot keep offline downloads, so nothing here is pinned to the
                  device.
                }
              </p>
            </div>
            @if (downloads.supported) {
              <span class="health health--ok">
                <sc-icon name="download" />
                {{ downloads.stats().count }} saved · {{ formatBytes(downloads.stats().totalBytes) }}
              </span>
            } @else {
              <span class="health">Unavailable</span>
            }
          </div>

          @if (downloads.supported && !isIos()) {
            <div class="field">
              <span class="field__label" id="dl-network-label">Download over</span>
              <div class="segmented" role="radiogroup" aria-labelledby="dl-network-label">
                <button
                  type="button"
                  role="radio"
                  [attr.aria-checked]="settings.settings().downloadWifiOnly"
                  [class.is-active]="settings.settings().downloadWifiOnly"
                  (click)="setDownloadWifiOnly(true)"
                >
                  {{ isNative() ? 'Wi-Fi only' : 'Avoid metered networks' }}
                </button>
                <button
                  type="button"
                  role="radio"
                  [attr.aria-checked]="!settings.settings().downloadWifiOnly"
                  [class.is-active]="!settings.settings().downloadWifiOnly"
                  (click)="setDownloadWifiOnly(false)"
                >
                  Any network
                </button>
              </div>
              <p class="card__hint">
                @if (isNative()) {
                  On a metered connection a Wi-Fi-only queue waits instead of spending your data.
                } @else {
                  Downloads pause between files when the device reports cellular, metered or data saver mode.
                  If the network type is unknown, downloads continue. Unfinished files restart when you reopen the player.
                }
              </p>
            </div>

            <div class="field">
              <span class="field__label" id="dl-quota-label">Offline limit</span>
              <div class="segmented" role="radiogroup" aria-labelledby="dl-quota-label">
                @for (quota of downloadQuotas; track quota.value) {
                  <button
                    type="button"
                    role="radio"
                    [attr.aria-checked]="settings.settings().downloadQuotaBytes === quota.value"
                    [class.is-active]="settings.settings().downloadQuotaBytes === quota.value"
                    (click)="setDownloadQuota(quota.value)"
                  >
                    {{ quota.label }}
                  </button>
                }
              </div>
              <p class="card__hint">
                Auto limits saved media to 10 GB or a quarter of available storage when reported, whichever is smaller.
              </p>
            </div>
          }
          @if (downloads.supported && !isIos()) {
              <div class="field">
                <span class="field__label" id="dl-quality-label">Offline quality</span>
                <div class="segmented" role="radiogroup" aria-labelledby="dl-quality-label">
                  @for (quality of downloadQualities; track quality.value) {
                    <button
                      type="button"
                      role="radio"
                      [attr.aria-checked]="settings.settings().downloadQuality === quality.value"
                      [class.is-active]="settings.settings().downloadQuality === quality.value"
                      (click)="setDownloadQuality(quality.value)"
                    >
                      {{ quality.label }}
                    </button>
                  }
                </div>
                <p class="card__hint">
                  Applies to new pins. Original keeps the file untouched; Balanced and Saver
                  store a smaller MP3 copy and can take longer because the server transcodes.
                </p>
              </div>
          }

          @if (activeDownload(); as active) {
            <div class="dl-progress" role="status" aria-live="polite">
              <span>Downloading…</span>
              <div class="dl-progress__bar">
                <span [style.width.%]="active.percent ?? 8"></span>
              </div>
              <span>{{ active.percent == null ? 'starting' : active.percent + '%' }}</span>
            </div>
          }

          @if (!downloads.supported) {
            <p class="card__hint">
              Tracks stream on demand from your Jellyfin server. The rolling cache keeps recent
              audio for reconnects, but it is evictable and never treated as a saved download.
            </p>
          } @else if (downloadedTracks().length > 0) {
            <ul class="dl-list">
              @for (track of downloadedTracks(); track track.id) {
                <li>
                  <span class="dl-list__title">{{ track.title }}</span>
                  <span class="dl-list__artist">
                    {{ track.artist }} · {{ formatBytes(track.sizeBytes ?? 0) }}@if (downloads.profileOf()(track.id); as profile) { · {{ profile }} }
                  </span>
                  <button
                    type="button"
                    class="icon-btn icon-btn--danger"
                    [attr.aria-label]="'Remove download for ' + track.title"
                    title="Remove download"
                    (click)="downloads.remove(track.id, track.title)"
                  >
                    <sc-icon name="trash" />
                  </button>
                </li>
              }
            </ul>
          } @else {
            <p class="card__hint">
              Nothing downloaded yet. Use the download action in the Library to pin tracks for
              offline listening.
            </p>
          }
        </section>
        }

        @if (tab() === 'jellyfin') {
        <sc-account-panel />
        <section class="card card--wide" aria-labelledby="server-heading">
          <div class="card__head">
            <div>
              <h2 id="server-heading">Jellyfin servers</h2>
              <p class="card__hint">
                Connect as many Jellyfin servers as you like. Their libraries appear together as one.
              </p>
            </div>
          </div>

          <sc-jellyfin-panel />
        </section>
        }

        @if (tab() === 'about') {
        <section class="card card--about" aria-labelledby="about-heading">
          <img src="branding/statocyst-icon.png" alt="" class="about__icon" />
          <div>
            <h2 id="about-heading">Statocyst</h2>
            <p class="card__hint">
              @if (isIos()) {
                Local-first, Jellyfin-oriented music for iOS. Named after the jellyfish
                orientation organ.
              } @else if (isNative()) {
                Local-first, Jellyfin-oriented music for Android. Named after the jellyfish
                orientation organ.
              } @else {
                Local-first, Jellyfin-oriented music for the desktop. Named after the jellyfish
                orientation organ.
              }
            </p>
            <p class="about__version">
              Version {{ info()?.version ?? '—' }}
              @if (info()?.packaged) {
                · packaged build
              } @else {
                · development build
              }
            </p>
          </div>
        </section>
        }
      </div>
    </section>
  `,
  styles: [
    `
      .dl-progress {
        display: flex;
        align-items: center;
        gap: 12px;
        margin: 4px 0 14px;
        font-size: 0.82rem;
        color: var(--muted);
      }
      .dl-progress__bar {
        flex: 1;
        height: 6px;
        border-radius: 999px;
        overflow: hidden;
        background: rgba(255, 255, 255, 0.1);
      }
      .dl-progress__bar span {
        display: block;
        height: 100%;
        background: linear-gradient(90deg, var(--cyan), var(--violet, #8b7bff));
        transition: width 200ms ease;
      }
      .view {
        display: grid;
        gap: clamp(16px, 2vw, 26px);
        padding: clamp(20px, 3vw, 38px);
        max-width: 1180px;
        margin: 0 auto;
        animation: rise 380ms ease both;
      }
      .view__head {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: 18px;
        flex-wrap: wrap;
      }
      h1 {
        margin: 4px 0 6px;
        font-size: clamp(2rem, 3.2vw, 2.8rem);
        letter-spacing: -0.03em;
      }
      .lede {
        margin: 0;
        color: var(--muted);
        max-width: 60ch;
        font-size: 0.9rem;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: clamp(12px, 2vw, 20px);
      }
      .card {
        border: 1px solid var(--line);
        background: var(--surface-3);
        border-radius: var(--radius);
        padding: clamp(16px, 2vw, 24px);
        display: grid;
        gap: 14px;
        align-content: start;
      }
      .card--wide {
        grid-column: 1 / -1;
      }
      .card--about {
        grid-column: 1 / -1;
        grid-template-columns: auto 1fr;
        align-items: center;
        gap: 20px;
      }
      .card h2 {
        margin: 0;
        font-size: 1.08rem;
        letter-spacing: 0.01em;
      }
      .card__hint {
        margin: 0;
        color: var(--muted);
        font-size: 0.82rem;
        line-height: 1.55;
      }
      .card__head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 16px;
        flex-wrap: wrap;
      }
      .card__actions {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
        margin-top: 4px;
      }
      .field {
        display: grid;
        gap: 8px;
      }
      .field__label {
        font-size: 0.72rem;
        letter-spacing: 0.12em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .tabs {
        display: flex;
        gap: 4px;
        padding: 4px;
        border-radius: 14px;
        border: 1px solid var(--line);
        background: var(--surface-1);
        /* One horizontally scrollable row instead of an uneven wrap on phones. */
        flex-wrap: nowrap;
        overflow-x: auto;
        scrollbar-width: none;
        overscroll-behavior-x: contain;
      }
      .tabs::-webkit-scrollbar {
        display: none;
      }
      .tab {
        flex: 1 0 auto;
        justify-content: center;
        display: inline-flex;
        align-items: center;
        gap: 7px;
        border: 0;
        background: none;
        color: var(--muted);
        font: inherit;
        font-size: 0.84rem;
        font-weight: 500;
        padding: 8px 14px;
        border-radius: 10px;
        cursor: pointer;
        white-space: nowrap;
        transition: background 140ms ease, color 140ms ease;
      }
      .tab:hover {
        color: var(--text);
      }
      .tab.is-active {
        background: linear-gradient(140deg, color-mix(in srgb, var(--cyan) 24%, transparent), color-mix(in srgb, var(--violet) 24%, transparent));
        color: var(--text);
        box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--cyan) 30%, transparent);
      }
      .segmented {
        display: inline-flex;
        padding: 3px;
        border-radius: 12px;
        border: 1px solid var(--line);
        background: var(--surface-1);
        width: fit-content;
        flex-wrap: wrap;
      }
      .segmented button {
        border: 0;
        background: none;
        color: var(--muted);
        font: inherit;
        font-size: 0.8rem;
        padding: 7px 15px;
        border-radius: 9px;
        cursor: pointer;
        transition: background 140ms ease, color 140ms ease;
      }
      .segmented button:hover {
        color: var(--text);
      }
      .segmented button.is-active {
        background: linear-gradient(140deg, color-mix(in srgb, var(--cyan) 24%, transparent), color-mix(in srgb, var(--violet) 24%, transparent));
        color: var(--text);
        box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--cyan) 30%, transparent);
      }
      .access-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px 12px;
        padding: 6px 0;
      }
      .access-row code {
        flex: 1 1 100%;
        overflow-wrap: anywhere;
      }
      .car-steps {
        margin: 12px 0;
        padding-left: 1.25rem;
        display: grid;
        gap: 8px;
        color: var(--muted);
      }
      .shortcuts {
        display: grid;
        gap: 8px;
        margin: 0;
      }
      .shortcuts div {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        font-size: 0.82rem;
        border-bottom: 1px dashed color-mix(in srgb, var(--text) 10%, transparent);
        padding-bottom: 7px;
      }
      .shortcuts div:last-child {
        border-bottom: 0;
        padding-bottom: 0;
      }
      .shortcuts dt {
        display: flex;
        gap: 4px;
      }
      .shortcuts dd {
        margin: 0;
        color: var(--muted);
      }
      kbd {
        font-family: var(--mono);
        font-size: 0.68rem;
        padding: 2px 7px;
        border-radius: 6px;
        border: 1px solid var(--line);
        background: color-mix(in srgb, var(--text) 8%, transparent);
        color: var(--text);
      }
      .health {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        font-size: 0.72rem;
        padding: 5px 11px;
        border-radius: 999px;
        border: 1px solid var(--line);
        color: var(--muted);
      }
      .health--ok {
        color: var(--success);
        border-color: rgba(74, 222, 128, 0.35);
        background: rgba(74, 222, 128, 0.08);
      }
      .health--bad {
        color: var(--danger);
        border-color: rgba(255, 107, 138, 0.4);
      }
      .facts {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: 10px 18px;
        margin: 0;
      }
      .facts div {
        display: grid;
        gap: 2px;
        padding: 8px 0;
        border-bottom: 1px dashed color-mix(in srgb, var(--text) 8%, transparent);
      }
      .facts dt {
        font-size: 0.64rem;
        letter-spacing: 0.12em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .facts dd {
        margin: 0;
        font-size: 0.84rem;
        font-variant-numeric: tabular-nums;
      }
      .facts .path {
        font-family: var(--mono);
        font-size: 0.72rem;
        color: var(--muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        direction: rtl;
        text-align: left;
      }
      .section-label {
        margin: 18px 0 8px;
        font-size: 0.64rem;
        font-weight: 600;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .checks {
        display: grid;
        gap: 6px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .check {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 9px 12px;
        border-radius: 11px;
        border: 1px solid var(--line);
        background: var(--surface-1);
        font-size: 0.78rem;
      }
      .check sc-icon {
        margin-top: 1px;
        color: var(--muted);
      }
      .check__body {
        display: grid;
        gap: 1px;
        min-width: 0;
      }
      .check__body span {
        color: var(--muted);
      }
      .check[data-status='ok'] sc-icon {
        color: var(--success);
      }
      .check[data-status='warn'] sc-icon {
        color: var(--warning);
      }
      .check[data-status='fail'] {
        border-color: rgba(255, 107, 138, 0.34);
      }
      .check[data-status='fail'] sc-icon {
        color: var(--danger);
      }
      .toggle-row {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        padding: 12px 14px;
        border-radius: 12px;
        border: 1px solid var(--line);
        background: var(--surface-1);
        cursor: pointer;
        min-height: 44px;
        box-sizing: border-box;
      }
      .artwork-refresh {
        display: flex;
        align-items: center;
        gap: 12px;
        flex-wrap: wrap;
        margin-top: 10px;
      }
      .artwork-refresh .card__hint {
        flex: 1 1 260px;
        margin: 0;
      }
      .toggle-row input {
        width: 20px;
        height: 20px;
        margin: 1px 0 0;
        accent-color: var(--cyan);
        flex: none;
      }
      .toggle-row__text {
        display: grid;
        gap: 2px;
        font-size: 0.82rem;
      }
      .toggle-row__text span {
        color: var(--muted);
        font-size: 0.76rem;
      }
      .about__icon {
        width: 84px;
        height: 84px;
        border-radius: 20px;
        border: 1px solid var(--line);
      }
      .about__version {
        margin: 4px 0 0;
        font-size: 0.74rem;
        color: var(--muted);
        letter-spacing: 0.04em;
      }
      .dl-list {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
      }
      .dl-list li {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto auto;
        align-items: center;
        gap: 12px;
        padding: 9px 0;
        border-bottom: 1px dashed color-mix(in srgb, var(--text) 10%, transparent);
      }
      .dl-list li:last-child {
        border-bottom: 0;
      }
      .dl-list__title {
        font-weight: 600;
        font-size: 0.86rem;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dl-list__artist {
        color: var(--muted);
        font-size: 0.76rem;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      @keyframes rise {
        from {
          opacity: 0;
          transform: translateY(10px) scale(0.995);
        }
        to {
          opacity: 1;
          transform: none;
        }
      }
      @media (max-width: 860px) {
        .grid {
          grid-template-columns: 1fr;
        }
      }
    `,
  ],
})
export class SettingsViewComponent {
  protected readonly settings = inject(SettingsStore);
  protected readonly isNative = isNativePlatform;
  protected readonly isWeb = isWebPlatform();
  protected readonly canVibrate = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
  protected readonly isIos = computed(
    () => (this.info()?.platform ?? nativePlatform()) === 'ios',
  );
  protected readonly downloads = inject(DownloadsStore);
  private readonly library = inject(LibraryStore);
  private readonly transitions = inject(ScreenTransitionService);

  /** In-flight download, if any, with a rounded percentage when the size is known. */
  protected readonly activeDownload = computed(() => {
    const current = this.downloads.progress();
    if (!current || current.done) return null;
    const percent = current.totalBytes
      ? Math.min(100, Math.round((current.receivedBytes / current.totalBytes) * 100))
      : null;
    return { trackId: current.trackId, percent };
  });
  private readonly toasts = inject(ToastStore);
  private readonly dialogs = inject(DialogService);

  protected readonly tab = signal<SettingsTab>('general');
  protected readonly tabs = computed<Array<{ id: SettingsTab; label: string; icon: IconName }>>(() => {
    const all: Array<{ id: SettingsTab; label: string; icon: IconName }> = [
      { id: 'general', label: 'General', icon: 'settings' },
      { id: 'jellyfin', label: 'Account & Jellyfin', icon: 'wave' },
      { id: 'storage', label: 'Storage', icon: 'download' },
      { id: 'car', label: 'Car', icon: 'volume' },
      { id: 'diagnostics', label: 'Diagnostics', icon: 'check' },
      { id: 'about', label: 'About', icon: 'sparkles' },
    ];
    return this.isNative() ? all : all.filter((item) => item.id !== 'car');
  });

  protected selectTab(id: SettingsTab): void {
    if (id === this.tab()) return;
    void this.transitions.foamChange(() => this.tab.set(id));
  }

  /** Arrow/Home/End move between tabs, as a tablist is expected to. */
  protected onTabKey(event: KeyboardEvent): void {
    const ids = this.tabs().map((item) => item.id);
    const index = ids.indexOf(this.tab());
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % ids.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + ids.length) % ids.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = ids.length - 1;
    else return;
    event.preventDefault();
    const nextId = ids[next];
    void this.transitions.foamChange(() => this.tab.set(nextId)).then(() => {
      document.getElementById(`settings-tab-${nextId}`)?.focus();
    });
  }

  protected readonly shortcuts = SHORTCUTS;
  protected readonly info = signal<AppInfo | null>(null);
  protected readonly diagnostics = signal<DiagnosticsInfo | null>(null);
  protected readonly cacheStats = signal<CacheStats | null>(null);
  protected readonly health = signal<HealthCheck[]>([]);
  protected readonly formatBytes = formatBytes;

  protected readonly downloadedTracks = computed(() => {
    const ids = this.downloads.downloadedIds();
    return this.library.tracks().filter((track) => ids.has(track.id));
  });

  protected readonly themes: Array<{ value: ThemePreference; label: string }> = [
    { value: 'system', label: 'System' },
    { value: 'dark', label: 'Dark' },
    { value: 'light', label: 'Light' },
  ];
  protected readonly densities: Array<{ value: DensityPreference; label: string }> = [
    { value: 'comfortable', label: 'Comfortable' },
    { value: 'compact', label: 'Compact' },
  ];
  protected readonly qualities: Array<{ value: QualityPreference; label: string }> = [
    { value: 'lossless', label: 'Lossless first' },
    { value: 'auto', label: 'Adaptive' },
  ];
  protected readonly budgets: Array<{ value: number; label: string }> = [
    { value: 512 * 1024 * 1024, label: '512 MB' },
    { value: 2 * 1024 * 1024 * 1024, label: '2 GB' },
    { value: 8 * 1024 * 1024 * 1024, label: '8 GB' },
    { value: 32 * 1024 * 1024 * 1024, label: '32 GB' },
  ];
  protected readonly downloadQuotas: Array<{ value: number; label: string }> = [
    { value: 0, label: 'Auto' },
    { value: 5 * 1024 * 1024 * 1024, label: '5 GB' },
    { value: 10 * 1024 * 1024 * 1024, label: '10 GB' },
    { value: 25 * 1024 * 1024 * 1024, label: '25 GB' },
    { value: 50 * 1024 * 1024 * 1024, label: '50 GB' },
  ];
  protected readonly downloadQualities: Array<{ value: DownloadProfile; label: string }> = [
    { value: 'original', label: 'Original' },
    { value: 'balanced', label: 'Balanced · 128k' },
    { value: 'saver', label: 'Saver · 96k' },
  ];

  protected readonly isPackaged = computed(() => this.info()?.packaged ?? false);

  protected readonly automatic = this.library.automatic;
  protected readonly externalArtwork = this.automatic.enabled;
  protected readonly reanalyzingArtwork = signal(false);
  protected readonly browseAccess = signal<{ allowed: string[]; denied: string[] } | null>(null);

  constructor() {
    // Settings is a dense reading surface: let the backdrop quiet its bubbles while it is open.
    const root = document.documentElement;
    root.dataset['view'] = 'settings';
    inject(DestroyRef).onDestroy(() => {
      if (root.dataset['view'] === 'settings') delete root.dataset['view'];
    });
    void this.refresh();
    void this.refreshBrowseAccess();

  }

  protected async reanalyzeArtwork(): Promise<void> {
    if (this.reanalyzingArtwork()) return;
    this.reanalyzingArtwork.set(true);
    try {
      await this.library.reanalyzeArtwork();
    } finally {
      this.reanalyzingArtwork.set(false);
    }
  }

  protected async setExternalArtwork(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    input.disabled = true;
    try {
      await this.automatic.toggle(input.checked);
      await this.library.refresh();
    } catch {
      input.checked = !!this.externalArtwork();
      this.toasts.error('Could not change the artwork preference');
    } finally {
      input.disabled = false;
    }
  }

  protected async refreshBrowseAccess(): Promise<void> {
    if (!isNativePlatform() || nativePlatform() === 'ios') return;
    try {
      const api = bridge();
      if (api.getBrowseAccess) this.browseAccess.set(await api.getBrowseAccess());
    } catch {
      this.browseAccess.set(null);
    }
  }

  protected async setBrowseAllowed(packageName: string, allowed: boolean): Promise<void> {
    const api = bridge();
    if (!api.setBrowseAllowed) return;
    this.browseAccess.set(await api.setBrowseAllowed({ packageName, allowed }));
  }

  protected async refresh(): Promise<void> {
    try {
      const [info, diagnostics, health] = await Promise.all([
        bridge().app.info(),
        bridge().app.diagnostics(),
        bridge().app.health().catch(() => [] as HealthCheck[]),
      ]);
      this.info.set(info);
      this.diagnostics.set(diagnostics);
      this.health.set(health);
    } catch (error) {
      this.toasts.error('Diagnostics unavailable', String(error));
    }
    await this.refreshCache();
  }

  protected async refreshCache(): Promise<void> {
    try {
      this.cacheStats.set(await bridge().cache.stats());
    } catch {
      // Cache stats are informational; the panel stays in its empty state.
    }
  }

  protected setQuality(quality: QualityPreference): void {
    void this.settings.update({ quality } satisfies Partial<Settings>);
  }

  protected setListeningHistory(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    void this.settings.update({ listeningHistory: target?.checked ?? false });
  }

  protected setHapticFeedback(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    void this.settings.update({ hapticFeedback: target?.checked ?? true });
  }

  protected setPodcastRefreshOnLaunch(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    void this.settings.update({ podcastRefreshOnLaunch: target?.checked ?? true });
  }

  protected setPodcastAllowLocalNetwork(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    void this.settings.update({ podcastAllowLocalNetwork: target?.checked ?? false });
  }

  protected async exportBundle(): Promise<void> {
    try {
      const result = await bridge().app.exportSupportBundle();
      if (!result.ok) {
        this.toasts.error(result.error.message, result.error.code);
        return;
      }
      if (!result.value.path) return;
      this.toasts.success('Support bundle exported', result.value.path);
    } catch (error) {
      this.toasts.error('Could not export the support bundle', String(error));
    }
  }

  protected setCacheBudget(cacheBudgetBytes: number): void {
    void this.settings.update({ cacheBudgetBytes } satisfies Partial<Settings>);
    void this.refreshCache();
  }

  protected setDownloadWifiOnly(downloadWifiOnly: boolean): void {
    void this.settings.update({ downloadWifiOnly } satisfies Partial<Settings>);
  }

  protected setDownloadQuota(downloadQuotaBytes: number): void {
    void this.settings.update({ downloadQuotaBytes } satisfies Partial<Settings>);
  }

  protected setDownloadQuality(downloadQuality: DownloadProfile): void {
    void this.settings.update({ downloadQuality } satisfies Partial<Settings>);
  }

  protected async clearCache(): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Clear the rolling cache?',
      message: 'Pinned downloads are not affected.',
      confirmLabel: 'Clear cache',
      danger: true,
    });
    if (!ok) return;
    try {
      const result = await bridge().cache.clear();
      if (!result.ok) {
        this.toasts.error(result.error.message, result.error.code);
        return;
      }
      const removed = result.value.removed;
      this.toasts.success(
        'Cache cleared',
        `${removed} cached ${removed === 1 ? 'track' : 'tracks'} removed`,
      );
      await this.refreshCache();
    } catch (error) {
      this.toasts.error('Could not clear the cache', String(error));
    }
  }

  protected async reconcileCache(): Promise<void> {
    try {
      const result = await bridge().cache.reconcile();
      if (!result.ok) {
        this.toasts.error(result.error.message, result.error.code);
        return;
      }
      const { removedEntries, removedOrphans } = result.value;
      this.toasts.success(
        'Cache checked',
        `${removedEntries} stale ${removedEntries === 1 ? 'entry' : 'entries'}, ` +
          `${removedOrphans} orphan ${removedOrphans === 1 ? 'file' : 'files'} removed`,
      );
      await this.refreshCache();
    } catch (error) {
      this.toasts.error('Could not check the cache', String(error));
    }
  }

  protected setTheme(theme: ThemePreference): void {
    void this.settings.update({ theme } satisfies Partial<Settings>);
  }

  protected setDensity(density: DensityPreference): void {
    void this.settings.update({ density } satisfies Partial<Settings>);
  }

  protected async openDataFolder(): Promise<void> {
    try {
      await bridge().app.openDataFolder();
    } catch (error) {
      this.toasts.error('Could not open the data folder', String(error));
    }
  }

  protected async quit(): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Quit Statocyst?',
      message: 'Playback state is saved first.',
      confirmLabel: 'Quit',
    });
    if (ok) {
      bridge().app.quit();
    }
  }
}
