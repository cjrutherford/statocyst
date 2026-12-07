import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  afterRenderEffect,
  computed,
  effect,
  HostListener,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import type { Track } from '@statocyst/contracts';
import { ArtworkComponent } from '../components/artwork.component';
import { SettingsStore } from '../core/settings.store';
import { ShareStore } from '../core/share.store';
import { DialogService } from '../core/dialog.service';
import { IconComponent } from '../components/icon.component';
import { JellyfinPanelComponent } from '../components/jellyfin-panel.component';
import { LibraryStore } from '../core/library.store';
import { DownloadsStore } from '../core/downloads.store';
import { libraryBackLabel } from './library-back-label';
import { FavoritesStore } from '../core/favorites.store';
import { PlaylistsStore } from '../core/playlists.store';
import { PlaybackStore } from '../core/playback.store';
import { NavigationStore } from '../core/navigation.store';
import { isCurrentNavigation } from '../core/back-navigation';
import { RadioStore } from '../core/radio.store';
import { ToastStore } from '../core/toast.store';
import { isNativePlatform, isWebPlatform } from '../core/bridge';
import { rankAndSortSearchEntities, rankSearchEntity } from '../core/library-search';
import {
  formatDuration,
  formatLabel,
  formatBytes,
  pluralize,
} from '../core/format';
import { isOnDeviceTrack } from './track-source';

type SortKey = 'artist' | 'title' | 'album' | 'duration';
type LibraryDetail = { kind: 'artist'; artist: string } | { kind: 'album'; album: string; artist: string };

@Component({
  selector: 'sc-library-view',
  standalone: true,
  imports: [ArtworkComponent, IconComponent, JellyfinPanelComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="view" aria-labelledby="library-heading">
      <header class="view__head">
        <div>
          <p class="eyebrow">Local collection</p>
          <h1 id="library-heading">Library</h1>
          <p class="lede">
            Your imported audio and Jellyfin catalog live on this device. Nothing is uploaded.
          </p>
        </div>
        @if (!library.isEmpty()) {
          <div class="actions">
            @if (!isWeb) {
              <button
                type="button"
                class="btn btn--primary"
                [disabled]="library.importing()"
                (click)="library.pickFiles()"
              >
                <sc-icon name="file-plus" />
                Import files
              </button>
              <button
                type="button"
                class="btn"
                [disabled]="library.importing()"
                (click)="library.pickFolder()"
              >
                <sc-icon name="folder" />
                Import folder
              </button>
            }
            @if (!isNative() && !isWeb) {
              <button
                type="button"
                class="btn btn--quiet"
                [disabled]="library.importing()"
                (click)="library.importDemo()"
              >
                <sc-icon name="sparkles" />
                Load demo
              </button>
            }
            <button
              type="button"
              class="btn"
              [disabled]="filtered().length === 0"
              (click)="shuffleAll()"
            >
              <sc-icon name="shuffle" />
              Shuffle all
            </button>
          </div>
        }
      </header>

      @if (library.importing()) {
        <div class="import-progress" role="status" aria-live="polite">
          <div class="import-progress__text">
            <sc-icon name="folder" />
            <span>{{ progressLabel() }}</span>
            @if (library.importProgress()?.currentPath; as current) {
              <span class="import-progress__path" [title]="current">{{ current }}</span>
            }
          </div>
          <div class="import-progress__track" aria-hidden="true">
            <div
              class="import-progress__fill"
              [class.is-indeterminate]="progressPercent() === null"
              [style.width.%]="progressPercent() ?? 100"
            ></div>
          </div>
          <button type="button" class="btn btn--quiet" (click)="library.cancelImport()">
            Cancel
          </button>
        </div>
      }

      @if (library.lastImport(); as summary) {
        @if (!summary.cancelled && (summary.imported > 0 || summary.rejected.length > 0)) {
          <div class="import-panel" role="status">
            <div class="import-panel__summary">
              <sc-icon [name]="summary.imported > 0 ? 'check' : 'alert'" />
              <span>
                {{ summary.imported }} imported
                @if (summary.duplicates > 0) {
                  · {{ summary.duplicates }} already catalogued
                }
                @if (summary.rejected.length > 0) {
                  · {{ pluralize(summary.rejected.length, 'file') }} rejected
                }
              </span>
              <button
                type="button"
                class="icon-btn"
                aria-label="Dismiss import summary"
                title="Dismiss"
                (click)="library.clearLastImport()"
              >
                <sc-icon name="close" />
              </button>
            </div>
            @if (summary.rejected.length > 0) {
              <details class="import-panel__details">
                <summary>Review rejected files</summary>
                <ul>
                  @for (rejection of summary.rejected.slice(0, 25); track rejection.path) {
                    <li>
                      <span class="code">{{ rejection.code }}</span>
                      <span class="path">{{ rejection.path }}</span>
                      <span class="reason">{{ rejection.message }}</span>
                    </li>
                  }
                </ul>
              </details>
            }
          </div>
        }
      }

      @if (!library.loaded() || (library.importing() && library.tracks().length === 0)) {
        <div class="skeleton" role="status" aria-live="polite" aria-label="Loading your library">
          <span class="sr-only">Loading your library</span>
          @for (row of skeletonRows; track row) {
            <div class="skeleton__row" aria-hidden="true">
              <span class="skeleton__art"></span>
              <span class="skeleton__lines"><i></i><i></i></span>
            </div>
          }
        </div>
      } @else if (library.isEmpty()) {
        <div class="empty">
          <img src="branding/statocyst-icon.png" alt="" class="empty__mark" />
          <h2>Your library is silent</h2>
          <p>
            Stream from a Jellyfin server to start listening, or import audio from this device.
          </p>
          <div class="empty__setup">
            <p class="empty__setup-hint">Have a Jellyfin server?</p>
            <button type="button" class="btn btn--primary" (click)="showJellyfinSetup.set(true)">
              <sc-icon name="external" /> Connect to Jellyfin
            </button>
            <p class="empty__setup-hint empty__setup-hint--fine">
              Sign in with a password or Quick Connect. Use an https:// server address.
            </p>
          </div>
          <div class="empty__actions">
            @if (!isWeb) {
              <button type="button" class="btn" (click)="library.pickFiles()">
                <sc-icon name="file-plus" /> Choose files
              </button>
              <button type="button" class="btn" (click)="library.pickFolder()">
                <sc-icon name="folder" /> Choose a folder
              </button>
            }
            @if (!isNative() && !isWeb) {
              <button type="button" class="btn" (click)="library.importDemo()">
                <sc-icon name="sparkles" /> Load demo library
              </button>
            }
          </div>
          @if (showJellyfinSetup()) {
            <div class="empty__jellyfin">
              <sc-jellyfin-panel />
            </div>
          }
        </div>
      } @else {
        <div class="browser" (touchstart)="onBrowseTouchStart($event)" (touchmove)="onBrowseTouchMove($event)" (touchend)="onBrowseTouchEnd($event)">
          <div class="browser__bar">
          <div class="toolbar">
            <label class="search">
              <sc-icon name="search" />
              <span class="sr-only">Search the library</span>
              <input
                id="library-search"
                type="search"
                [placeholder]="narrow() ? 'Search' : 'Search library'"
                [value]="search()"
                (input)="onSearchInput($event)"
              />
            </label>
            @if (downloads.supported) {
              <button type="button" class="chip-toggle" [class.is-active]="offlineOnly()" [attr.aria-pressed]="offlineOnly()" (click)="offlineOnly.set(!offlineOnly())">
                <sc-icon name="download" /> <span class="chip-label">Offline</span>
              </button>
            }
            @if (mode() === 'tracks' && !detail()) {
              <label class="sort sort--inline">
                <span class="sr-only">Sort tracks by</span>
                <select [value]="sort()" (change)="onSortChange($event)">
                  <option value="artist">Artist</option>
                  <option value="title">Title</option>
                  <option value="album">Album</option>
                  <option value="duration">Duration</option>
                </select>
              </label>
            }
            @if (search().trim()) {
              <span class="result-count">{{ searchArtists().length }} artists · {{ searchAlbums().length }} albums · {{ filtered().length }} tracks</span>
            }
          </div>
          <div class="mode-tabs" role="tablist" aria-label="Browse library">
            <button
              type="button"
              role="tab"
              [attr.tabindex]="mode() === 'tracks' ? 0 : -1"
              [attr.aria-selected]="mode() === 'tracks'"
              [class.is-active]="mode() === 'tracks'"
              (click)="setMode('tracks')"
              (keydown)="onModeTabKeydown($event)"
            >
              Tracks
              <span>{{ library.tracks().length }}</span>
            </button>
            <button
              type="button"
              role="tab"
              [attr.tabindex]="mode() === 'albums' ? 0 : -1"
              [attr.aria-selected]="mode() === 'albums'"
              [class.is-active]="mode() === 'albums'"
              (click)="setMode('albums')"
              (keydown)="onModeTabKeydown($event)"
            >
              Albums
              <span>{{ library.albums().length }}</span>
            </button>
            <button
              type="button"
              role="tab"
              [attr.tabindex]="mode() === 'artists' ? 0 : -1"
              [attr.aria-selected]="mode() === 'artists'"
              [class.is-active]="mode() === 'artists'"
              (click)="setMode('artists')"
              (keydown)="onModeTabKeydown($event)"
            >
              Artists
              <span>{{ artists().length }}</span>
            </button>
          </div>
          </div>

          @if (mode() !== 'tracks' && search().trim() && !detail()) {
            <div class="search-results" aria-label="Library search results">
              @if (mode() === 'albums') {
                @if (searchAlbums().length) {
                  <div class="album-grid">
                    @for (album of searchAlbums(); track album.identity; let index = $index) {
                      <button type="button" class="album-card" [style.--i]="index" (click)="openAlbum(album.album, album.artist)">
                        <span class="album-card__art"><sc-artwork [src]="album.artwork" [altText]="album.album" size="hero" /></span>
                        <span class="album-card__name">{{ album.album }}</span>
                        <span class="album-card__artist">{{ album.artist }}</span>
                        <span class="album-card__count">{{ album.tracks }} track{{ album.tracks === 1 ? '' : 's' }}</span>
                      </button>
                    }
                  </div>
                } @else {
                  <p class="empty__text">No albums match. Try another search.</p>
                }
              } @else {
                @if (searchArtists().length) {
                  <div class="artist-grid">
                    @for (artist of searchArtists(); track artist.identity; let index = $index) {
                      <button type="button" class="artist-card" [style.--i]="index" (click)="openArtist(artist.identity)">
                        <span class="artist-card__avatar">
                          @if (artist.artwork) {
                            <sc-artwork [src]="artist.artwork" [altText]="artist.identity" size="hero" />
                          } @else {
                            <span class="artist-card__initial">{{ artist.identity.charAt(0).toUpperCase() }}</span>
                          }
                        </span>
                        <span class="artist-card__name">{{ artist.identity }}</span>
                        <span class="artist-card__count">{{ artist.albums }} album{{ artist.albums === 1 ? '' : 's' }} · {{ artist.tracks }} tracks</span>
                      </button>
                    }
                  </div>
                } @else {
                  <p class="empty__text">No artists match. Try another search.</p>
                }
              }
            </div>
          } @else if (mode() === 'tracks' && !detail()) {
          <div class="toolbar">
            @if (selectMode()) {
              <span class="select-hint">Tap tracks to select · long-press to start</span>
            }
            <label class="sort sort--row">
              <span>Sort</span>
              <select [value]="sort()" (change)="onSortChange($event)">
                <option value="artist">Artist</option>
                <option value="title">Title</option>
                <option value="album">Album</option>
                <option value="duration">Duration</option>
              </select>
            </label>
            <span class="result-count">{{ filtered().length }} of {{ library.tracks().length }}</span>
          </div>

            @if (selectMode()) {
              <div class="selection-bar" role="toolbar" aria-label="Selection actions">
                <label class="select-all">
                  <input
                    type="checkbox"
                    [checked]="allVisibleSelected()"
                    (change)="toggleSelectAll()"
                  />
                  <span>Select all ({{ selectedCount() }} of {{ filtered().length }})@if (selectedBytes() > 0) { · {{ formatBytes(selectedBytes()) }} }</span>
                </label>
                <button type="button" class="btn btn--quiet" [disabled]="selectedCount() === 0" (click)="downloadSelected()">
                  <sc-icon name="download" /> Download
                </button>
                <button type="button" class="btn btn--quiet" [disabled]="selectedCount() === 0" (click)="favoriteSelected()">
                  <sc-icon name="sparkles" /> Favorite
                </button>
                <button type="button" class="btn btn--quiet" [disabled]="selectedCount() === 0" (click)="saveSelectionAsPlaylist()">
                  <sc-icon name="plus" /> Save as playlist
                </button>
                <button type="button" class="btn btn--quiet" (click)="clearSelectionAndExit()">
                  <sc-icon name="close" /> Cancel
                </button>
              </div>
            }

            @if (downloads.isBatchRunning() && !downloads.queue()) {
              <div class="dl-progress" role="status" aria-live="polite">
                <span>Downloading… {{ downloads.batchPercent() ?? 0 }}%</span>
                <div class="dl-progress__bar">
                  <span [style.width.%]="downloads.batchPercent() ?? 8"></span>
                </div>
                <span>{{ downloads.batch()?.done }} / {{ downloads.batch()?.total }}</span>
              </div>
            }

            @if (filtered().length === 0) {
              <div class="no-results">
                <sc-icon name="search" />
                <p>No tracks match.</p>
                <button type="button" class="btn btn--quiet" (click)="clearFilters()">Clear filters</button>
              </div>
            } @else {
            <div class="table-wrap">
              <table class="track-table">
                <caption class="sr-only">
                  Imported tracks. Use the row actions to play, queue or remove a track.
                </caption>
                <thead>
                  <tr>
                    @if (selectMode()) {
                      <th scope="col" class="col-select"><span class="sr-only">Select</span></th>
                    }
                    <th scope="col" class="col-index">#</th>
                    <th scope="col">Title</th>
                    <th scope="col" class="col-album">Album</th>
                    <th scope="col" class="col-format">Format</th>
                    <th scope="col" class="col-duration">Time</th>
                    <th scope="col" class="col-actions"><span class="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody #tbody>
                  @if (topSpacer() > 0) {
                    <tr class="row-spacer" aria-hidden="true">
                      <td [attr.colspan]="selectMode() ? 7 : 6" [style.height.px]="topSpacer()"></td>
                    </tr>
                  }
                  @for (track of visibleTracks(); track track.id; let index = $index) {
                    <tr
                      class="track-row"
                      [class.is-current]="playback.track()?.id === track.id"
                      [class.is-missing]="track.missing"
                      [class.is-selected]="selected().has(track.id)"
                      (click)="onRowClick(track, $event)"
                      (dblclick)="play(track)"
                      (pointerdown)="onRowPointerDown(track, $event)"
                      (pointerup)="onRowPointerUp()"
                      (pointercancel)="onRowPointerUp()"
                      (pointermove)="onRowPointerMove($event)"
                      (pointerleave)="onRowPointerUp()"
                      (contextmenu)="openContextMenu(track, $event)"
                    >
                      @if (selectMode()) {
                        <td class="col-select">
                          <input
                            type="checkbox"
                            [checked]="selected().has(track.id)"
                            (change)="toggleSelect(track.id)"
                            [attr.aria-label]="'Select ' + track.title"
                          />
                        </td>
                      }
                      <td class="col-index">
                        @if (playback.track()?.id === track.id && playback.isPlaying()) {
                          <span class="equalizer" aria-label="Now playing">
                            <i></i><i></i><i></i>
                          </span>
                        } @else {
                          <span class="index">{{ startIndex() + index + 1 }}</span>
                        }
                      </td>
                      <td>
                        <div class="track-cell">
                          <sc-artwork [track]="track" size="sm" />
                          <div class="track-cell__text">
                            <span class="track-cell__title">
                              {{ track.title }}
                              @if (downloads.isDownloaded()(track.id)) {
                                <span class="dl-badge" title="Available offline">
                                  <sc-icon name="download" />
                                </span>
                              }
                            </span>
                            <span class="track-cell__artist">
                              {{ track.artist }}
                              @if (track.year) {
                                <span class="dot">·</span> {{ track.year }}
                              }
                              @if (track.sizeBytes) {
                                <span class="dot">·</span> {{ formatBytes(track.sizeBytes) }}
                              }
                            </span>
                          </div>
                        </div>
                      </td>
                      <td class="col-album">
                        <span class="album-name">{{ track.album }}</span>
                        <span class="source">{{ track.sourceLabel }}</span>
                      </td>
                      <td class="col-format">
                        <span class="format">{{ formatLabel(track.format) }}@if (track.sizeBytes) { · {{ formatBytes(track.sizeBytes) }} }</span>
                      </td>
                      <td class="col-duration">{{ formatDuration(track.durationMs) }}</td>
                      <td class="col-actions">
                        <div class="row-actions">
                          <button
                            type="button"
                            class="icon-btn icon-btn--play"
                            [attr.aria-label]="'Play ' + track.title"
                            (click)="play(track)"
                          >
                            <sc-icon name="play" />
                          </button>
                          <button
                            type="button"
                            class="icon-btn"
                            [attr.aria-label]="'More actions for ' + track.title"
                            title="More"
                            (click)="openContextMenu(track, $event); $event.stopPropagation()"
                          >
                            <sc-icon name="down" />
                          </button>
                          @if (downloads.supported && track.sourceId !== 'local' && downloads.isDownloading()(track.id)) {
                            <span class="dl-ring" [style.--progress]="downloadPercent(track.id)"></span>
                          }
                        </div>
                      </td>
                    </tr>
                  }
                  @if (bottomSpacer() > 0) {
                    <tr class="row-spacer" aria-hidden="true">
                      <td [attr.colspan]="selectMode() ? 7 : 6" [style.height.px]="bottomSpacer()"></td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
          } @else if (detail(); as d) {
            <div class="detail">
              <button type="button" class="btn btn--quiet detail__back" (click)="back()">← {{ backLabel() }}</button>
              @if (d.kind === 'artist') {
                <header class="detail__head">
                  <span class="detail__avatar">
                    @if (detailArtwork()) {
                      <sc-artwork [src]="detailArtwork()" [altText]="d.artist" size="hero" />
                    } @else {
                      <span class="artist-card__initial">{{ d.artist.charAt(0).toUpperCase() }}</span>
                    }
                  </span>
                  <div class="detail__text">
                    <span class="eyebrow">Artist</span>
                    <h2>{{ d.artist }}</h2>
                    <p class="detail__meta">{{ detailMeta() }}</p>
                  </div>
                  <div class="detail__actions">
                    <button type="button" class="btn" (click)="playDetail(false)"><sc-icon name="play" /> Play</button>
                    <button type="button" class="btn" (click)="playDetail(true)"><sc-icon name="shuffle" /> Shuffle</button>
                    @if (downloads.supported) {
                      <button type="button" class="btn btn--quiet" [disabled]="downloads.isBatchRunning()" (click)="downloadDetail()">
                        <sc-icon name="download" /> Download all
                      </button>
                    }
                  </div>
                </header>
                <div class="album-grid">
                  @for (album of detailAlbums(); track album.album; let index = $index) {
                    <button type="button" class="album-card" [style.--i]="index" (click)="openAlbum(album.album, album.artist)">
                      <span class="album-card__art">
                        <sc-artwork [src]="album.artwork" [altText]="album.album" size="hero" />
                      </span>
                      <span class="album-card__name">{{ album.album }}</span>
                      <span class="album-card__count">{{ album.tracks }} track{{ album.tracks === 1 ? '' : 's' }}</span>
                    </button>
                  }
                </div>
              } @else {
                <header class="detail__head">
                  <span class="detail__cover">
                    <sc-artwork [src]="detailArtwork()" [altText]="d.album" size="hero" />
                  </span>
                  <div class="detail__text">
                    <span class="eyebrow">Album</span>
                    <h2>{{ d.album }}</h2>
                    <p class="detail__meta">
                      <button type="button" class="link" (click)="openArtist(d.artist)">{{ d.artist }}</button>
                      · {{ detailMeta() }}
                    </p>
                  </div>
                  <div class="detail__actions">
                    <button type="button" class="btn" (click)="playDetail(false)"><sc-icon name="play" /> Play</button>
                    <button type="button" class="btn" (click)="playDetail(true)"><sc-icon name="shuffle" /> Shuffle</button>
                    @if (downloads.supported) {
                      <button type="button" class="btn btn--quiet" [disabled]="downloads.isBatchRunning()" (click)="downloadDetail()">
                        <sc-icon name="download" /> Download
                      </button>
                    }
                  </div>
                </header>
                <ol class="detail-tracks">
                  @for (track of detailTracks(); track track.id; let index = $index) {
                    <li
                      class="detail-track"
                      [class.is-current]="playback.track()?.id === track.id"
                      [class.is-missing]="track.missing"
                      (click)="play(track, detailTracks())"
                      (contextmenu)="openContextMenu(track, $event, detailTracks())"
                    >
                      <span class="detail-track__no">
                        @if (playback.track()?.id === track.id && playback.isPlaying()) {
                          <span class="equalizer" aria-label="Now playing"><i></i><i></i><i></i></span>
                        } @else {
                          {{ track.trackNo ?? index + 1 }}
                        }
                      </span>
                      <span class="detail-track__title">
                        {{ track.title }}
                        @if (downloads.isDownloaded()(track.id)) {
                          <span class="dl-badge" title="Available offline"><sc-icon name="download" /></span>
                        }
                        @if (track.artist !== d.artist) {
                          <span class="detail-track__artist">{{ track.artist }}</span>
                        }
                      </span>
                      <span class="detail-track__time">{{ formatDuration(track.durationMs) }}</span>
                      <button
                        type="button"
                        class="icon-btn"
                        [attr.aria-label]="'More actions for ' + track.title"
                        title="More"
                        (click)="openContextMenu(track, $event, detailTracks()); $event.stopPropagation()"
                      >
                        <sc-icon name="down" />
                      </button>
                    </li>
                  }
                </ol>
              }
            </div>
          } @else if (mode() === 'albums') {
            @let aw = albumWindow();
            <div
              class="album-grid"
              #browseGrid
              [class.grid--virtual]="aw.virtual"
              [style.padding-top.px]="aw.top"
              [style.padding-bottom.px]="aw.bottom"
              (focusin)="onGridFocusIn($event)"
              (focusout)="onGridFocusOut()"
            >
              @for (album of aw.items; track album.album + album.artist; let index = $index) {
                  <button type="button" class="album-card" [style.--i]="index" (click)="openAlbum(album.album, album.artist)">
                  <span class="album-card__art">
                    <sc-artwork [src]="album.artwork" [altText]="album.album" size="hero" />
                  </span>
                  <span class="album-card__name">{{ album.album }}</span>
                  <span class="album-card__artist">{{ album.artist }}</span>
                  <span class="album-card__count">{{ album.tracks }} track{{ album.tracks === 1 ? '' : 's' }}</span>
                </button>
              }
            </div>
          } @else {
            @let rw = artistWindow();
            <div
              class="artist-grid"
              #browseGrid
              [class.grid--virtual]="rw.virtual"
              [style.padding-top.px]="rw.top"
              [style.padding-bottom.px]="rw.bottom"
              (focusin)="onGridFocusIn($event)"
              (focusout)="onGridFocusOut()"
            >
              @for (artist of rw.items; track artist.artist; let index = $index) {
                <button type="button" class="artist-card" [style.--i]="index" (click)="openArtist(artist.artist)">
                  <span class="artist-card__avatar">
                    @if (artist.artwork) {
                      <sc-artwork [src]="artist.artwork" [altText]="artist.artist" size="hero" />
                    } @else {
                      <span class="artist-card__initial">{{ artist.artist.charAt(0).toUpperCase() }}</span>
                    }
                  </span>
                  <span class="artist-card__name">{{ artist.artist }}</span>
                  <span class="artist-card__count">{{ artist.albums }} album{{ artist.albums === 1 ? '' : 's' }} · {{ artist.tracks }} tracks</span>
                </button>
              }
            </div>
          }
        </div>
      }

      <div class="context-layer" #contextLayer>
      @if (contextMenu(); as menu) {
        <div class="context-backdrop" (click)="closeContextMenu()" (contextmenu)="$event.preventDefault()"></div>
        <div class="context-menu" [style.left.px]="menu.x" [style.top.px]="menu.y" role="menu" aria-label="Track actions">
          <div class="context-head">
            <span class="context-title">{{ menu.track.title }}</span>
            <button type="button" class="icon-btn context-close" aria-label="Close actions" (click)="closeContextMenu()">
              <sc-icon name="close" />
            </button>
          </div>
          <div class="context-sep" aria-hidden="true"></div>
          <button type="button" role="menuitem" (click)="play(menu.track, menu.queue); closeContextMenu()">Play</button>
          <button type="button" role="menuitem" (click)="playNext(menu.track); closeContextMenu()">Play next</button>
          <button type="button" role="menuitem" (click)="enqueue(menu.track); closeContextMenu()">Add to queue</button>
          <div class="context-sep" aria-hidden="true"></div>
          <button type="button" role="menuitem" (click)="startRadio(menu.track); closeContextMenu()">Start radio</button>
          <button type="button" role="menuitem" (click)="saveRadio(menu.track); closeContextMenu()">Save radio as playlist</button>
          <div class="context-sep" aria-hidden="true"></div>
          <button type="button" role="menuitem" (click)="favorites.toggle(menu.track.id); closeContextMenu()">
            {{ favorites.isFavorite()(menu.track.id) ? 'Unfavorite' : 'Favorite' }}
          </button>
          @if (shares.targetFor(menu.track)) {
            <div class="context-sep" aria-hidden="true"></div>
            <button type="button" role="menuitem" (click)="shareLink(menu.track); closeContextMenu()">Share link</button>
          }
          @if (downloads.supported && menu.track.sourceId !== 'local') {
            <div class="context-sep" aria-hidden="true"></div>
            <button type="button" role="menuitem" (click)="toggleDownload(menu.track); closeContextMenu()">
              {{ downloads.isDownloaded()(menu.track.id) ? 'Remove download' : 'Download for offline' }}
            </button>
            @if (!downloads.isDownloaded()(menu.track.id)) {
              <button type="button" role="menuitem" (click)="downloadWithProfile(menu.track, 'saver'); closeContextMenu()">
                Download data saver · ~96 kbps
              </button>
              <button type="button" role="menuitem" (click)="downloadWithProfile(menu.track, 'balanced'); closeContextMenu()">
                Download balanced · ~128 kbps
              </button>
            }
          }
          @if (isOnDeviceTrack(menu.track)) {
            <div class="context-sep" aria-hidden="true"></div>
            <button type="button" role="menuitem" class="danger" (click)="remove(menu.track); closeContextMenu()">Remove from library</button>
          }
        </div>
      }
      </div>
    </section>
  `,
  styles: [
    `
      .view {
        display: grid;
        gap: clamp(16px, 2vw, 26px);
        padding: clamp(20px, 3vw, 38px);
        max-width: var(--content-max, 1480px);
        margin: 0 auto;
        animation: rise 380ms ease both;
      }
      .view__head {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: 20px;
        flex-wrap: wrap;
      }
      h1 {
        font-size: clamp(2rem, 3.4vw, 3rem);
        letter-spacing: -0.03em;
        margin: 4px 0 6px;
      }
      @media (max-width: 720px) {
        .eyebrow,
        .lede {
          display: none;
        }
      }
      .lede {
        color: var(--muted);
        max-width: 58ch;
        margin: 0;
        font-size: 0.92rem;
      }
      .actions {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
      }
      .import-progress {
        display: flex;
        align-items: center;
        gap: 14px;
        padding: 12px 16px;
        border-radius: 14px;
        border: 1px solid rgba(56, 225, 255, 0.22);
        background: rgba(56, 225, 255, 0.05);
        font-size: 0.84rem;
      }
      .import-progress__text {
        display: flex;
        align-items: center;
        gap: 10px;
        color: var(--text);
        min-width: 0;
        flex: 1;
      }
      .import-progress__path {
        color: var(--muted);
        font-size: 0.74rem;
        font-family: var(--mono);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .import-progress__track {
        flex: 1;
        min-width: 120px;
        height: 6px;
        border-radius: 999px;
        background: var(--surface-1);
        overflow: hidden;
      }
      .import-progress__fill {
        height: 100%;
        border-radius: 999px;
        background: linear-gradient(90deg, var(--cyan), #7fd4ff);
        transition: width 180ms ease;
      }
      .import-progress__fill.is-indeterminate {
        width: 40% !important;
        animation: import-slide 1.1s ease-in-out infinite;
      }
      @keyframes import-slide {
        0% {
          transform: translateX(-120%);
        }
        100% {
          transform: translateX(360%);
        }
      }
      .import-panel {
        border: 1px solid rgba(56, 225, 255, 0.22);
        background: rgba(56, 225, 255, 0.05);
        border-radius: var(--radius);
        padding: 12px 16px;
        font-size: 0.86rem;
      }
      .import-panel__summary {
        display: flex;
        align-items: center;
        gap: 10px;
        color: var(--text);
      }
      .import-panel__summary .icon-btn {
        margin-left: auto;
      }
      .import-panel__details {
        margin-top: 8px;
        color: var(--muted);
      }
      .import-panel__details summary {
        cursor: pointer;
        font-size: 0.78rem;
        letter-spacing: 0.04em;
      }
      .import-panel__details ul {
        margin: 10px 0 0;
        padding: 0;
        list-style: none;
        display: grid;
        gap: 6px;
        max-height: 180px;
        overflow: auto;
      }
      .import-panel__details li {
        display: grid;
        grid-template-columns: 130px minmax(160px, 1fr) minmax(140px, 1fr);
        gap: 10px;
        font-size: 0.74rem;
        align-items: baseline;
      }
      .code {
        font-family: var(--mono);
        color: var(--danger);
        font-size: 0.68rem;
        letter-spacing: 0.04em;
      }
      .path {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--muted);
      }
      .reason {
        color: var(--muted);
      }
      .empty {
        display: grid;
        justify-items: center;
        text-align: center;
        gap: 12px;
        padding: clamp(30px, 6vw, 70px) 20px;
        border-radius: 28px;
        border: 1px dashed rgba(148, 197, 255, 0.18);
        background:
          radial-gradient(circle at 50% 0%, rgba(56, 225, 255, 0.07), transparent 62%),
          var(--surface-3);
      }
      .empty__mark {
        width: 96px;
        height: 96px;
        object-fit: cover;
        border-radius: 22px;
        filter: drop-shadow(0 0 22px rgba(56, 225, 255, 0.3));
      }
      .empty h2 {
        margin: 0;
        font-size: 1.5rem;
      }
      .empty p {
        margin: 0;
        color: var(--muted);
        max-width: 52ch;
      }
      .empty__actions {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
        justify-content: center;
        margin-top: 6px;
      }
      .empty__setup {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
        justify-content: center;
        margin-top: 10px;
      }
      .empty__setup-hint {
        color: var(--muted);
        font-size: 0.82rem;
        margin: 0;
      }
      .empty__setup-hint--fine {
        flex-basis: 100%;
        margin-top: 8px;
        font-size: 0.78rem;
        opacity: 0.8;
      }
      .empty__jellyfin {
        display: grid;
        gap: 12px;
        width: 100%;
        max-width: 520px;
        margin-top: 14px;
        padding: 16px;
        border: 1px solid var(--line);
        border-radius: var(--radius);
        background: var(--surface-3);
      }
      .browser {
        display: grid;
        gap: 14px;
      }
      .browser__bar {
        display: grid;
        gap: 14px;
      }
      .skeleton {
        display: grid;
        gap: 10px;
        padding: 12px;
        border-radius: var(--radius);
        border: 1px solid var(--line);
        background: var(--surface-3);
      }
      .skeleton__row {
        display: flex;
        align-items: center;
        gap: 12px;
        height: 49px;
      }
      .skeleton__art,
      .skeleton__lines i {
        display: block;
        border-radius: 8px;
        background: linear-gradient(
          100deg,
          rgba(148, 197, 255, 0.08) 30%,
          rgba(148, 197, 255, 0.2) 50%,
          rgba(148, 197, 255, 0.08) 70%
        );
        background-size: 220% 100%;
        animation: skeleton-shimmer 1.4s linear infinite;
      }
      .skeleton__art {
        width: 40px;
        height: 40px;
        flex: none;
      }
      .skeleton__lines {
        display: grid;
        gap: 8px;
        flex: 1;
      }
      .skeleton__lines i {
        height: 10px;
      }
      .skeleton__lines i:first-child {
        width: 55%;
      }
      .skeleton__lines i:last-child {
        width: 32%;
      }
      @keyframes skeleton-shimmer {
        from {
          background-position: 110% 0;
        }
        to {
          background-position: -110% 0;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .skeleton__art,
        .skeleton__lines i {
          animation: none;
          background: rgba(148, 197, 255, 0.14);
        }
      }
      :host-context([data-resolved-theme='light']) .skeleton__art,
      :host-context([data-resolved-theme='light']) .skeleton__lines i {
        background-color: rgba(16, 54, 92, 0.1);
      }
      .row-actions {
        gap: 12px;
      }
      .mode-tabs {
        display: flex;
        gap: 4px;
        padding: 4px;
        border-radius: 14px;
        background: var(--surface-1);
        border: 1px solid var(--line);
        width: fit-content;
        max-width: 100%;
        overflow-x: auto;
      }
      .mode-tabs button {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        border: 0;
        background: none;
        color: var(--muted);
        font: inherit;
        font-size: 0.84rem;
        padding: 8px 16px;
        border-radius: 10px;
        cursor: pointer;
        white-space: nowrap;
        transition: color 140ms ease, background 140ms ease;
      }
      .mode-tabs button span {
        font-size: 0.66rem;
        color: var(--muted);
        background: rgba(148, 197, 255, 0.1);
        padding: 1px 7px;
        border-radius: 999px;
      }
      .mode-tabs button.is-active {
        color: var(--on-accent);
        /* Solid fallback keeps the text legible for audits that cannot
           resolve a gradient; the gradient is the visible surface. */
        background-color: var(--cyan);
        background-image: linear-gradient(120deg, var(--cyan), var(--cyan-soft));
        font-weight: 600;
        box-shadow: 0 4px 16px rgba(56, 225, 255, 0.32);
      }
      .mode-tabs button.is-active span {
        /* A light pill reads clearly on both the bright dark-theme accent and
           the deeper light-theme accent. */
        color: #04202e;
        background: rgba(255, 255, 255, 0.92);
      }
      .detail {
        display: grid;
        gap: 20px;
      }
      .detail__back {
        justify-self: start;
      }
      .detail__head {
        display: flex;
        align-items: flex-end;
        gap: clamp(14px, 2.4vw, 28px);
        flex-wrap: wrap;
      }
      .detail__cover,
      .detail__avatar {
        display: block;
        flex: none;
        width: clamp(96px, 16vw, 160px);
        border-radius: 16px;
        overflow: hidden;
        box-shadow: 0 18px 44px rgba(0, 6, 20, 0.45);
      }
      .detail__avatar {
        display: grid;
        place-items: center;
        aspect-ratio: 1;
        border-radius: 50%;
        background: linear-gradient(140deg, rgba(56, 225, 255, 0.24), rgba(167, 139, 250, 0.24));
      }
      .detail__text {
        flex: 1;
        min-width: 180px;
      }
      .detail__text h2 {
        font-size: clamp(1.5rem, 3vw, 2.4rem);
        letter-spacing: -0.02em;
        margin: 2px 0 6px;
      }
      .detail__meta {
        color: var(--muted);
        margin: 0;
        font-size: 0.86rem;
      }
      .detail__meta .link {
        background: none;
        border: 0;
        padding: 0;
        color: inherit;
        font: inherit;
        text-decoration: underline;
        text-underline-offset: 3px;
        cursor: pointer;
      }
      .detail__actions {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
      }
      /* Tablet two-pane: album/artist summary stays in a left column, the tracks or albums
         fill the right. Same markup, so the back stack and gestures are unchanged. */
      @media (min-width: 721px) and (max-width: 1100px) {
        .detail {
          grid-template-columns: minmax(220px, 280px) minmax(0, 1fr);
          column-gap: clamp(20px, 3vw, 32px);
          align-items: start;
        }
        .detail__back {
          grid-column: 1 / -1;
        }
        .detail__head {
          flex-direction: column;
          align-items: stretch;
          flex-wrap: nowrap;
          position: sticky;
          top: 12px;
        }
        .detail__cover,
        .detail__avatar {
          width: min(100%, 200px);
        }
        .detail__text {
          min-width: 0;
          flex: none;
        }
      }
      .detail-tracks {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
      }
      .detail-track {
        display: grid;
        grid-template-columns: 36px 1fr auto auto;
        align-items: center;
        gap: 12px;
        padding: 10px 8px;
        border-bottom: 1px solid var(--line);
        border-radius: 8px;
        cursor: pointer;
      }
      .detail-track:hover {
        background: var(--surface-2);
      }
      .detail-track.is-current .detail-track__title {
        color: var(--accent, #38e1ff);
      }
      .detail-track.is-missing {
        opacity: 0.5;
      }
      .detail-track__no,
      .detail-track__time {
        color: var(--muted);
        font-variant-numeric: tabular-nums;
        font-size: 0.82rem;
        text-align: right;
      }
      .detail-track__title {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-weight: 500;
      }
      .detail-track__artist {
        margin-left: 8px;
        color: var(--muted);
        font-weight: 400;
        font-size: 0.78rem;
      }
      .filter-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 8px 14px;
        border-radius: 12px;
        border: 1px solid rgba(56, 225, 255, 0.22);
        background: rgba(56, 225, 255, 0.05);
        font-size: 0.82rem;
      }
      .filter-bar__label {
        color: var(--muted);
      }
      .album-grid,
      .artist-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
        gap: 16px;
      }
      .grid--virtual {
        overflow-anchor: none;
      }
      .grid--virtual .album-card,
      .grid--virtual .artist-card {
        animation: none;
      }
      .search-results {
        display: grid;
        gap: 24px;
      }
      .search-group {
        display: grid;
        justify-items: start;
        gap: 12px;
      }
      .search-group > .eyebrow {
        margin: 0;
      }
      .search-song-list {
        display: grid;
        width: 100%;
        gap: 6px;
      }
      .search-song {
        display: grid;
        grid-template-columns: 44px minmax(0, 1fr) auto;
        align-items: center;
        gap: 12px;
        width: 100%;
        padding: 8px;
        border: 1px solid var(--line);
        border-radius: 12px;
        background: var(--surface-1);
        color: var(--text);
        text-align: left;
        cursor: pointer;
      }
      .search-song > span {
        display: grid;
        gap: 3px;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .search-song small {
        color: var(--muted);
      }
      .album-card {
        display: grid;
        gap: 6px;
        text-align: left;
        background: none;
        border: 0;
        padding: 0;
        color: inherit;
        cursor: pointer;
        min-width: 0;
        animation: card-in 460ms cubic-bezier(0.2, 0.7, 0.2, 1) both;
        animation-delay: min(calc(var(--i, 0) * 24ms), 480ms);
      }
      .album-card__art {
        display: block;
        border-radius: 14px;
        overflow: hidden;
        box-shadow: 0 12px 30px rgba(0, 6, 20, 0.35);
        transition: box-shadow 300ms ease;
      }
      .album-card__art sc-artwork {
        display: block;
        transition: transform 560ms cubic-bezier(0.2, 0.7, 0.2, 1);
      }
      .album-card:hover .album-card__art {
        box-shadow: 0 22px 48px rgba(0, 8, 26, 0.55);
      }
      .album-card:hover .album-card__art sc-artwork {
        transform: scale(1.055);
      }
      .album-card__name {
        font-weight: 600;
        font-size: 0.86rem;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .album-card__artist,
      .album-card__count {
        color: var(--muted);
        font-size: 0.76rem;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .album-card__count {
        font-size: 0.66rem;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }
      .artist-card {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
        text-align: center;
        background: var(--surface-2);
        border: 1px solid var(--line);
        border-radius: 14px;
        padding: 20px 12px;
        color: inherit;
        cursor: pointer;
        transition: border-color 160ms ease, background 160ms ease, transform 200ms ease, box-shadow 200ms ease;
        animation: card-in 460ms cubic-bezier(0.2, 0.7, 0.2, 1) both;
        animation-delay: min(calc(var(--i, 0) * 24ms), 480ms);
      }
      .artist-card:hover {
        border-color: rgba(56, 225, 255, 0.4);
        background: var(--surface-3);
        transform: translateY(-3px);
        box-shadow: 0 18px 42px rgba(0, 8, 26, 0.42);
      }
      .artist-card__avatar {
        position: relative;
        display: grid;
        place-items: center;
        width: 64px;
        height: 64px;
        border-radius: 50%;
        overflow: hidden;
        background: linear-gradient(140deg, rgba(56, 225, 255, 0.24), rgba(167, 139, 250, 0.24));
      }
      .artist-card__avatar sc-artwork {
        width: 100%;
        height: 100%;
      }
      .artist-card__initial {
        font-size: 1.4rem;
        font-weight: 600;
        color: var(--text);
      }
      .artist-card__name {
        font-weight: 600;
        font-size: 0.86rem;
        max-width: 100%;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .artist-card__count {
        color: var(--muted);
        font-size: 0.68rem;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }
      .toolbar {
        display: flex;
        align-items: center;
        gap: 12px;
        flex-wrap: wrap;
      }
      .search {
        flex: 1;
        min-width: 220px;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 9px 14px;
        border-radius: 12px;
        background: var(--surface-1);
        border: 1px solid var(--line);
        color: var(--muted);
      }
      .search:focus-within {
        border-color: var(--cyan);
        box-shadow: 0 0 0 3px var(--focus);
        color: var(--text);
      }
      .search input {
        flex: 1;
        min-width: 0;
        background: none;
        border: 0;
        outline: none;
        color: var(--text);
        font: inherit;
        font-size: 0.86rem;
      }
      .sort--inline {
        display: none;
      }
      .sort {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 0.74rem;
        color: var(--muted);
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }
      .sort select {
        background: var(--surface-1);
        color: var(--text);
        border: 1px solid var(--line);
        border-radius: 10px;
        padding: 7px 10px;
        font: inherit;
        font-size: 0.8rem;
        text-transform: none;
        letter-spacing: normal;
      }
      .result-count {
        font-size: 0.74rem;
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      .table-wrap {
        border-radius: var(--radius);
        border: 1px solid var(--line);
        background: var(--surface-3);
        overflow: hidden;
      }
      .track-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 0.86rem;
      }
      .track-table th {
        text-align: left;
        font-weight: 600;
        font-size: 0.66rem;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        color: var(--muted);
        padding: 12px 12px;
        border-bottom: 1px solid var(--line);
        background: var(--surface-1);
        position: sticky;
        top: 0;
        z-index: 1;
      }
      .track-row {
        height: 61px;
        transition: background 120ms ease;
        /* Long libraries (2k+ rows) render only what is near the viewport. */
        content-visibility: auto;
        contain-intrinsic-size: auto 61px;
      }
      .row-spacer td {
        padding: 0;
        border: 0;
        line-height: 0;
      }
      .track-row:hover {
        background: var(--surface-row-hover);
      }
      .track-row.is-current {
        background: rgba(56, 225, 255, 0.12);
      }
      .track-row.is-missing .track-cell__title {
        color: var(--muted);
        text-decoration: line-through;
        text-decoration-color: rgba(255, 107, 138, 0.5);
      }
      .track-row td {
        padding: 8px 12px;
        border-bottom: 1px solid rgba(148, 197, 255, 0.07);
        vertical-align: middle;
      }
      .track-row:last-child td {
        border-bottom: 0;
      }
      .col-index {
        width: 44px;
        color: var(--muted);
        font-variant-numeric: tabular-nums;
        text-align: center;
      }
      .col-duration {
        width: 72px;
        font-variant-numeric: tabular-nums;
        color: var(--muted);
      }
      .col-format {
        width: 150px;
        white-space: nowrap;
      }
      .col-format .format {
        white-space: nowrap;
      }
      .col-actions {
        width: 168px;
      }
      .track-cell {
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 0;
      }
      .track-cell__text {
        display: grid;
        gap: 2px;
        min-width: 0;
      }
      .track-cell__title {
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .track-cell__artist {
        color: var(--muted);
        font-size: 0.76rem;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .dot {
        opacity: 0.5;
        margin: 0 2px;
      }
      .album-name {
        display: block;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 230px;
      }
      .source {
        display: block;
        color: var(--muted);
        font-size: 0.68rem;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }
      .format {
        font-size: 0.64rem;
        letter-spacing: 0.1em;
        color: var(--cyan);
        border: 1px solid rgba(56, 225, 255, 0.28);
        border-radius: 6px;
        padding: 2px 6px;
      }
      .row-actions {
        display: flex;
        justify-content: flex-end;
        gap: 2px;
        opacity: 0;
        transition: opacity 120ms ease;
      }
      .track-row:hover .row-actions,
      .track-row:focus-within .row-actions,
      .track-row.is-current .row-actions {
        opacity: 1;
      }
      .icon-btn--play {
        color: var(--cyan);
      }
      .icon-btn--active {
        color: var(--cyan);
        background: rgba(56, 225, 255, 0.14);
      }
      .icon-btn--danger:hover {
        color: var(--danger);
        background: rgba(255, 107, 138, 0.12);
      }
      .icon-btn--busy {
        cursor: progress;
        opacity: 1;
        color: var(--cyan);
      }
      /* Conic ring filled to the reported fraction of the download. */
      .dl-ring {
        --progress: 0%;
        width: 15px;
        height: 15px;
        border-radius: 50%;
        background:
          conic-gradient(var(--cyan) var(--progress), rgba(255, 255, 255, 0.16) var(--progress));
        mask: radial-gradient(circle, transparent 4px, #000 4.5px);
        -webkit-mask: radial-gradient(circle, transparent 4px, #000 4.5px);
      }
      .dl-badge {
        display: inline-flex;
        align-items: center;
        vertical-align: -2px;
        margin-left: 6px;
        color: var(--cyan);
        font-size: 0.72em;
      }
      .chip-toggle {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        border: 1px solid var(--line);
        background: var(--surface-1);
        color: var(--muted);
        font: inherit;
        font-size: 0.8rem;
        padding: 7px 13px;
        border-radius: 999px;
        cursor: pointer;
        transition: color 140ms ease, background 140ms ease, border-color 140ms ease;
      }
      .chip-toggle:hover {
        color: var(--text);
      }
      .chip-toggle.is-active {
        color: #04131f;
        background: linear-gradient(120deg, var(--cyan), #7fd4ff);
        border-color: transparent;
        font-weight: 600;
      }
      :host-context([data-resolved-theme='light']) .chip-toggle.is-active {
        /* Dark ink on the darker light-theme cyan is only ~3.6:1; white is 5.2:1. */
        color: #fff;
        background: var(--cyan);
      }
      .no-results {
        display: grid;
        justify-items: center;
        gap: 10px;
        padding: 42px;
        color: var(--muted);
        border: 1px dashed var(--line);
        border-radius: var(--radius);
        font-size: 0.9rem;
      }
      .equalizer {
        display: inline-flex;
        align-items: flex-end;
        gap: 2px;
        height: 14px;
      }
      .equalizer i {
        width: 3px;
        height: 13px;
        transform-origin: bottom;
        transform: scaleY(0.31);
        background: var(--cyan);
        border-radius: 2px;
        animation: eq 900ms ease-in-out infinite;
      }
      .equalizer i:nth-child(2) {
        animation-delay: 180ms;
      }
      .equalizer i:nth-child(3) {
        animation-delay: 340ms;
      }
      @keyframes eq {
        0%,
        100% {
          transform: scaleY(0.31);
        }
        50% {
          transform: scaleY(1);
        }
      }
      .selection-bar {
        position: sticky;
        top: 0;
        z-index: 20;
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
        padding: 10px 12px;
        border-radius: 12px;
        border: 1px solid rgba(56, 225, 255, 0.22);
        background: rgba(11, 18, 36, 0.92);
        backdrop-filter: blur(8px);
      }
      .select-all {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 0.84rem;
        color: var(--text);
      }
      .col-select {
        width: 36px;
        text-align: center;
      }
      .col-select input {
        width: 16px;
        height: 16px;
        accent-color: var(--cyan);
      }
      .track-row.is-selected {
        background: rgba(56, 225, 255, 0.06);
      }
      .context-backdrop {
        position: fixed;
        inset: 0;
        z-index: 300;
      }
      .context-menu {
        position: fixed;
        z-index: 301;
        min-width: 180px;
        max-width: calc(100vw - 16px);
        max-height: calc(100vh - 16px);
        overflow-y: auto;
        padding: 6px;
        border-radius: 12px;
        border: 1px solid var(--line);
        background: var(--panel-strong, #0b1224);
        backdrop-filter: blur(18px);
        box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
        display: grid;
        gap: 2px;
      }
      .context-head {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 2px 2px 2px 10px;
      }
      .context-title {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 0.78rem;
        font-weight: 600;
        color: var(--muted);
      }
      .context-close {
        flex: none;
        width: 32px;
        height: 32px;
      }
      .context-sep {
        height: 1px;
        margin: 3px 6px;
        background: var(--line);
      }
      @media (max-width: 640px) {
        .context-backdrop {
          background: rgba(0, 0, 0, 0.35);
        }
        .context-menu {
          left: 0 !important;
          right: 0;
          top: auto !important;
          bottom: 0;
          max-height: 80vh;
          max-height: 80dvh;
          border-radius: 16px 16px 0 0;
          border-bottom: 0;
          padding-bottom: calc(10px + env(safe-area-inset-bottom, 0px));
        }
      }
      @media (pointer: coarse) {
        .context-menu button {
          min-height: 44px;
        }
      }

      .context-menu button {
        text-align: left;
        padding: 8px 12px;
        border: none;
        border-radius: 8px;
        background: transparent;
        color: var(--text);
        cursor: pointer;
        font-size: 0.86rem;
      }
      .context-menu button:hover {
        background: rgba(255, 255, 255, 0.06);
      }
      .context-menu button.danger {
        color: var(--danger);
      }
      .track-row {
        touch-action: pan-y;
        -webkit-user-select: none;
        user-select: none;
        -webkit-touch-callout: none;
      }
      /* Compact density: shorter rows and tighter grids. Row height must match COMPACT_ROW_HEIGHT. */
      :host-context([data-density='compact']) .view {
        gap: 12px;
      }
      :host-context([data-density='compact']) .track-row {
        height: 48px;
        contain-intrinsic-size: auto 48px;
      }
      :host-context([data-density='compact']) .track-row td {
        padding-top: 4px;
        padding-bottom: 4px;
      }
      :host-context([data-density='compact']) .album-grid,
      :host-context([data-density='compact']) .artist-grid {
        grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
        gap: 10px;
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
      @keyframes card-in {
        from {
          opacity: 0;
          transform: translateY(14px) scale(0.98);
        }
        to {
          opacity: 1;
          transform: none;
        }
      }
      @media (max-width: 900px) {
        .col-album {
          display: none;
        }
      }
      @media (max-width: 1100px) {
        .col-format {
          display: none;
        }
        .col-actions {
          width: 140px;
        }
        .row-actions {
          opacity: 1;
        }
      }
      @media (max-width: 420px) {
        .chip-toggle .chip-label {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip: rect(0 0 0 0);
        }
        .chip-toggle {
          padding-left: 0;
          padding-right: 0;
          justify-content: center;
        }
      }
      @media (max-width: 760px) {
        .view {
          padding: 12px 14px 18px;
          gap: 10px;
          grid-template-columns: minmax(0, 1fr);
        }
        .view__head {
          display: grid;
          grid-template-columns: minmax(0, 1fr);
          gap: 6px;
          align-items: start;
        }
        h1 {
          font-size: 1.5rem;
          margin: 0;
        }
        /* One horizontally scrolling action row instead of a wrapped stack of buttons. */
        .actions {
          flex-wrap: nowrap;
          overflow-x: auto;
          gap: 8px;
          margin: 0 -14px;
          padding: 2px 14px;
          scrollbar-width: none;
        }
        .actions::-webkit-scrollbar {
          display: none;
        }
        .actions .btn {
          flex: none;
          white-space: nowrap;
        }
      }
      @media (max-width: 360px) {
        /* Too narrow for a scrolling row with no cue: two wrapped rows, everything visible. */
        .actions {
          flex-wrap: wrap;
          overflow-x: visible;
          margin: 0;
          padding: 0;
        }
        .actions .btn {
          flex: 1 1 auto;
          min-height: 44px;
          justify-content: center;
        }
        /* Search sits above the filters instead of sharing one cramped row. */
        .browser__bar .toolbar {
          flex-wrap: wrap;
        }
        .browser__bar .toolbar .search {
          flex: 1 1 100%;
        }
        .import-panel,
        .import-progress {
          padding: 4px 10px;
          font-size: 0.78rem;
          gap: 8px;
        }
        .import-progress__path,
        .import-progress__track {
          display: none;
        }
        /* Search and the Tracks/Albums/Artists switch stay reachable while the list scrolls. */
        .browser__bar {
          position: sticky;
          top: 0;
          z-index: 5;
          gap: 6px;
          margin: 0 -14px;
          padding: 6px 14px;
          background: var(--bg);
          border-bottom: 1px solid var(--line);
        }
        .toolbar {
          flex-wrap: nowrap;
          gap: 8px;
        }
        .browser,
        .browser__bar {
          grid-template-columns: minmax(0, 1fr);
        }
        .browser {
          gap: 4px;
        }
        /* Sort joins the sticky search row so the list starts right under the tabs. */
        .sort--inline {
          display: flex;
          flex: none;
        }
        .sort--row {
          display: none;
        }
        .sort--inline select {
          max-width: 104px;
        }
        .search {
          min-width: 0;
          min-height: 44px;
          padding: 0 12px;
        }
        .search input {
          min-height: 44px;
          height: 44px;
        }
        .result-count {
          display: none;
        }
        .mode-tabs {
          width: 100%;
          padding: 2px;
        }
        .mode-tabs button {
          flex: 1;
          justify-content: center;
          gap: 4px;
          padding: 4px 6px;
          font-size: 0.8rem;
        }
        .track-table thead {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip: rect(0 0 0 0);
        }
        .track-table th,
        .track-row td {
          padding-left: 8px;
          padding-right: 8px;
        }
        .col-index,
        .col-duration {
          display: none;
        }
        .import-panel__details li {
          grid-template-columns: 1fr;
        }
      }
    `,
  ],
})
export class LibraryViewComponent implements AfterViewInit, OnDestroy {
  protected readonly isOnDeviceTrack = isOnDeviceTrack;
  /** At phone widths of 360px and below the search placeholder is shortened. */
  protected readonly narrow = signal(
    typeof matchMedia === 'function' && matchMedia('(max-width: 360px)').matches,
  );
  protected readonly skeletonRows = [0, 1, 2, 3, 4, 5, 6, 7];
  private static readonly VIRTUAL_THRESHOLD = 200;
  private static readonly OVERSCAN = 10;
  /** Must match `.track-row` (comfortable / compact) in the component styles; used for spacer math. */
  private static readonly ROW_HEIGHT = 61;
  private static readonly COMPACT_ROW_HEIGHT = 48;
  private readonly contextLayer = viewChild.required<ElementRef<HTMLElement>>('contextLayer');
  private readonly tbody = viewChild<ElementRef<HTMLTableSectionElement>>('tbody');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly navigation = inject(NavigationStore);
  private navigationGeneration = 0;
  private scrollParent: HTMLElement | null = null;
  private scrollFrame = 0;
  private browseTouchStart: { x: number; y: number } | null = null;
  private browseSwipeClickTimeout: number | null = null;
  private suppressBrowseSwipeClick = false;
  private resizeObserver: ResizeObserver | null = null;
  private tbodyObserver: ResizeObserver | null = null;
  private observedTbody: HTMLElement | null = null;
  private readonly scrollTop = signal(0);
  private readonly viewportHeight = signal(0);
  private readonly tbodyTop = signal(0);
  private static readonly GRID_THRESHOLD = 60;
  private static readonly GRID_INITIAL = 48;
  private static readonly GRID_OVERSCAN_ROWS = 3;
  private readonly browseGrid = viewChild<ElementRef<HTMLElement>>('browseGrid');
  private readonly gridMetrics = signal<Record<string, { cols: number; rowH: number; top: number }>>({});
  private readonly gridFocusIndex = signal(-1);
  private gridObserver: ResizeObserver | null = null;
  private observedGrid: HTMLElement | null = null;
  private readonly measureEffect = afterRenderEffect(() => {
    // Measure after the DOM has settled whenever the row set or view changes.
    this.filtered();
    this.mode();
    this.detail();
    this.syncTableObserver();
    this.syncGridObserver();
    this.measureAfterPaint();
  });

  // The menu is position:fixed, but an animated ancestor makes it relative to (and clipped by)
  // the scroll area, hiding it behind the mini-player. Hosting it on <body> avoids that.
  ngAfterViewInit(): void {
    if (typeof matchMedia === 'function') {
      const query = matchMedia('(max-width: 360px)');
      const onChange = (): void => this.narrow.set(query.matches);
      query.addEventListener?.('change', onChange);
    }
    document.body.appendChild(this.contextLayer().nativeElement);
    document.addEventListener('click', this.onBrowseSwipeClick, true);
    document.addEventListener('touchstart', this.clearBrowseSwipeClick, true);
    this.scrollParent = this.host.nativeElement.closest('.main') as HTMLElement | null;
    if (this.scrollParent) {
      this.scrollParent.addEventListener('scroll', this.onScroll, { passive: true });
      this.viewportHeight.set(this.scrollParent.clientHeight);
      this.scrollTop.set(this.scrollParent.scrollTop);
      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(() => {
          if (!this.scrollParent) return;
          this.viewportHeight.set(this.scrollParent.clientHeight);
          this.measure();
        });
        this.resizeObserver.observe(this.scrollParent);
      }
    }
    this.measure();
  }

  ngOnDestroy(): void {
    if (this.scrollFrame) cancelAnimationFrame(this.scrollFrame);
    this.scrollParent?.removeEventListener('scroll', this.onScroll);
    document.removeEventListener('click', this.onBrowseSwipeClick, true);
    document.removeEventListener('touchstart', this.clearBrowseSwipeClick, true);
    if (this.browseSwipeClickTimeout !== null) window.clearTimeout(this.browseSwipeClickTimeout);
    this.resizeObserver?.disconnect();
    this.tbodyObserver?.disconnect();
    this.gridObserver?.disconnect();
    this.contextLayer().nativeElement.remove();
  }

  private readonly onScroll = (): void => {
    if (this.scrollFrame) return;
    this.scrollFrame = requestAnimationFrame(() => {
      this.scrollFrame = 0;
      // Re-measuring here also corrects a table offset that settled after the
      // first render (fonts, header, an async library load).
      this.measure();
      this.scrollTop.set(this.scrollParent?.scrollTop ?? 0);
    });
  };

  private measureAfterPaint(): void {
    requestAnimationFrame(() => {
      this.measure();
      // One more frame catches a layout swap that needs a paint to settle, such
      // as the empty state being replaced by the track table.
      requestAnimationFrame(() => this.measure());
    });
  }

  /**
   * The table is inserted after the library loads, long after ngAfterViewInit.
   * Observing it lets the offset be re-measured when that layout swap lands
   * instead of trusting a value captured while the empty state was on screen.
   */
  private syncTableObserver(): void {
    const tbody = this.tbody()?.nativeElement ?? null;
    if (!tbody || tbody === this.observedTbody) return;
    this.tbodyObserver?.disconnect();
    this.observedTbody = tbody;
    if (typeof ResizeObserver !== 'undefined') {
      this.tbodyObserver = new ResizeObserver(() => this.measure());
      this.tbodyObserver.observe(tbody);
    }
    this.measure();
  }

  private measure(): void {
    const parent = this.scrollParent;
    this.measureGrid();
    const tbody = this.tbody()?.nativeElement;
    if (!parent || !tbody) return;
    const parentRect = parent.getBoundingClientRect();
    const tbodyRect = tbody.getBoundingClientRect();
    this.viewportHeight.set(parent.clientHeight);
    this.tbodyTop.set(tbodyRect.top - parentRect.top + parent.scrollTop);
  }

  private syncGridObserver(): void {
    const grid = this.browseGrid()?.nativeElement ?? null;
    if (grid === this.observedGrid) return;
    this.gridObserver?.disconnect();
    this.observedGrid = grid;
    if (grid && typeof ResizeObserver !== 'undefined') {
      this.gridObserver ??= new ResizeObserver(() => this.measureGrid());
      this.gridObserver.observe(grid);
    }
  }

  /** Reads column count, row pitch and offset of the Albums/Artists grid. */
  private measureGrid(): void {
    const parent = this.scrollParent;
    const grid = this.browseGrid()?.nativeElement;
    const card = grid?.firstElementChild as HTMLElement | null | undefined;
    if (!parent || !grid || !card) return;
    const style = getComputedStyle(grid);
    const cols = Math.max(1, style.gridTemplateColumns.split(' ').filter(Boolean).length);
    const gap = parseFloat(style.rowGap) || 0;
    const rowH = card.offsetHeight + gap;
    if (rowH <= gap) return;
    const top = Math.round(grid.getBoundingClientRect().top - parent.getBoundingClientRect().top + parent.scrollTop);
    const kind = this.mode();
    const prev = this.gridMetrics()[kind];
    if (prev && prev.cols === cols && Math.abs(prev.rowH - rowH) < 0.5 && Math.abs(prev.top - top) < 1) return;
    this.gridMetrics.update((m) => ({ ...m, [kind]: { cols, rowH, top } }));
  }

  private windowGrid<T>(items: readonly T[]): { items: readonly T[]; virtual: boolean; top: number; bottom: number } {
    const total = items.length;
    const metrics = this.gridMetrics()[this.mode()];
    if (total <= LibraryViewComponent.GRID_THRESHOLD) return { items, virtual: false, top: 0, bottom: 0 };
    // Until the first card has been measured, render a small probe batch.
    if (!metrics) return { items: items.slice(0, LibraryViewComponent.GRID_INITIAL), virtual: true, top: 0, bottom: 0 };
    const { cols, rowH, top } = metrics;
    const rows = Math.ceil(total / cols);
    const overscan = LibraryViewComponent.GRID_OVERSCAN_ROWS;
    const visibleRows = Math.ceil(this.viewportHeight() / rowH) + 1;
    let startRow = Math.max(0, Math.floor((this.scrollTop() - top) / rowH) - overscan);
    let endRow = Math.min(rows, startRow + visibleRows + overscan * 2);
    // A focused card must never be recycled away.
    const focused = this.gridFocusIndex();
    if (focused >= 0 && focused < total) {
      const focusRow = Math.floor(focused / cols);
      startRow = Math.min(startRow, focusRow);
      endRow = Math.max(endRow, focusRow + 1);
    }
    startRow = Math.min(startRow, Math.max(0, rows - 1));
    return {
      items: items.slice(startRow * cols, endRow * cols),
      virtual: true,
      top: startRow * rowH,
      bottom: (rows - endRow) * rowH,
    };
  }

  protected readonly albumWindow = computed(() => this.windowGrid(this.library.albums()));
  protected readonly artistWindow = computed(() => this.windowGrid(this.artists()));

  protected onGridFocusIn(event: FocusEvent): void {
    const grid = event.currentTarget as HTMLElement;
    const card = (event.target as HTMLElement).closest('.album-card, .artist-card');
    const index = card ? Array.prototype.indexOf.call(grid.children, card) : -1;
    if (index < 0) return;
    const start = this.gridStartIndex(grid);
    this.gridFocusIndex.set(start + index);
  }

  protected onGridFocusOut(): void {
    this.gridFocusIndex.set(-1);
  }

  /** Absolute index of the first rendered card, derived from the top spacer. */
  private gridStartIndex(grid: HTMLElement): number {
    const metrics = this.gridMetrics()[this.mode()];
    if (!metrics) return 0;
    const padTop = parseFloat(getComputedStyle(grid).paddingTop) || 0;
    return Math.round(padTop / metrics.rowH) * metrics.cols;
  }

  private resetScroll(): void {
    this.scrollTop.set(0);
    this.scrollParent?.scrollTo({ top: 0, behavior: 'auto' });
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const menu = this.contextMenu();
    if (!menu) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('.context-menu')) return;
    this.closeContextMenu();
  }
  protected readonly library = inject(LibraryStore);
  /** A clean import summary is only a confirmation; clear it once it has been seen. */
  private readonly autoDismissImport = effect((onCleanup) => {
    const summary = this.library.lastImport();
    if (!summary || summary.rejected.length > 0) return;
    const timer = window.setTimeout(() => this.library.clearLastImport(), 6000);
    onCleanup(() => window.clearTimeout(timer));
  });
  private readonly settingsStore = inject(SettingsStore);
  private readonly rowHeight = computed(() =>
    this.settingsStore.settings().density === 'compact'
      ? LibraryViewComponent.COMPACT_ROW_HEIGHT
      : LibraryViewComponent.ROW_HEIGHT,
  );
  protected readonly downloads = inject(DownloadsStore);
  protected readonly favorites = inject(FavoritesStore);
  protected readonly playlists = inject(PlaylistsStore);
  protected readonly playback = inject(PlaybackStore);
  protected readonly radio = inject(RadioStore);
  protected readonly shares = inject(ShareStore);
  protected readonly toasts = inject(ToastStore);
  private readonly dialogs = inject(DialogService);
  protected readonly isNative = isNativePlatform;
  protected readonly isWeb = isWebPlatform();
  protected readonly formatDuration = formatDuration;
  protected readonly formatLabel = formatLabel;
  protected readonly formatBytes = formatBytes;
  protected readonly pluralize = pluralize;

  protected readonly search = signal('');
  protected readonly detail = signal<LibraryDetail | null>(null);
  private readonly detailHistory = signal<Array<{ mode: 'tracks' | 'albums' | 'artists'; detail: LibraryDetail | null; scrollTop: number }>>([]);
  protected readonly sort = signal<SortKey>('artist');
  protected readonly mode = signal<'tracks' | 'albums' | 'artists'>('tracks');
  protected readonly showJellyfinSetup = signal(false);
  protected readonly offlineOnly = signal(false);
  protected readonly selectMode = signal(false);
  protected readonly selected = signal<Set<string>>(new Set());
  protected readonly selectedCount = computed(() => this.selected().size);
  protected readonly selectedBytes = computed(() => {
    const selected = this.selected();
    if (selected.size === 0) return 0;
    return this.library
      .tracks()
      .reduce((sum, track) => (selected.has(track.id) ? sum + (track.sizeBytes ?? 0) : sum), 0);
  });
  protected readonly contextMenu = signal<{ x: number; y: number; track: Track; queue?: Track[] } | null>(null);
  private contextTrigger: HTMLElement | null = null;
  private longPressTimer: ReturnType<typeof setTimeout> | null = null;
  private longPressMoved = false;
  private longPressStart: { x: number; y: number } | null = null;
  protected readonly allVisibleSelected = computed(() => {
    const visible = this.filtered().map((t) => t.id);
    if (visible.length === 0) return false;
    const sel = this.selected();
    return visible.every((id) => sel.has(id));
  });

  protected readonly progressLabel = computed(() => {
    const progress = this.library.importProgress();
    if (!progress) return 'Preparing…';
    if (progress.phase === 'scanning') {
      return progress.total ? `Reading ${progress.scanned} of ${progress.total} files` : `Reading ${progress.scanned} files`;
    }
    return `Importing ${progress.imported} of ${progress.total ?? progress.imported}`;
  });

  protected readonly progressPercent = computed(() => {
    const progress = this.library.importProgress();
    if (!progress || !progress.total) return null;
    const done = progress.phase === 'scanning' ? progress.scanned : progress.imported;
    return Math.min(100, Math.round((done / progress.total) * 100));
  });

  protected readonly filtered = computed(() => {
    const term = this.search().trim();
    const offlineOnly = this.offlineOnly();
    const isDownloaded = this.downloads.isDownloaded();
    const rows = this.library.tracks().filter((track) => {
      // "Offline" means it plays with no network: a pinned download or a file
      // imported onto this device.
      if (offlineOnly && !isDownloaded(track.id) && track.sourceId !== 'local') return false;
      return true;
    });
    if (term) {
      return rankAndSortSearchEntities(term, rows.map((track) => ({
        track,
        identity: track.id,
        primary: track.title,
        secondary: [track.albumArtist ?? track.artist, track.album, track.artist],
      }))).map(({ track }) => track);
    }
    const sorted = [...rows];
    switch (this.sort()) {
      case 'title':
        sorted.sort((a, b) => a.title.localeCompare(b.title));
        break;
      case 'album':
        sorted.sort(
          (a, b) =>
            a.album.localeCompare(b.album) ||
            (a.trackNo ?? 0) - (b.trackNo ?? 0) ||
            a.title.localeCompare(b.title),
        );
        break;
      case 'duration':
        sorted.sort((a, b) => b.durationMs - a.durationMs);
        break;
      default:
        sorted.sort(
          (a, b) =>
            a.artist.localeCompare(b.artist) ||
            a.album.localeCompare(b.album) ||
            (a.trackNo ?? 0) - (b.trackNo ?? 0),
        );
    }
    return sorted;
  });

  /** True when the track table is large enough to window its rows. */
  protected readonly virtualized = computed(
    () => this.filtered().length > LibraryViewComponent.VIRTUAL_THRESHOLD,
  );

  /** First row that should exist in the DOM, with overscan above the viewport. */
  protected readonly startIndex = computed(() => {
    const total = this.filtered().length;
    if (total <= LibraryViewComponent.VIRTUAL_THRESHOLD) return 0;
    const relative = this.scrollTop() - this.tbodyTop();
    if (relative <= 0) return 0;
    const first = Math.floor(relative / Math.max(1, this.rowHeight()));
    return Math.max(0, Math.min(total - 1, first - LibraryViewComponent.OVERSCAN));
  });

  /** Exclusive end of the window: viewport plus overscan below. */
  protected readonly endIndex = computed(() => {
    const total = this.filtered().length;
    if (total <= LibraryViewComponent.VIRTUAL_THRESHOLD) return total;
    const visible = Math.ceil(this.viewportHeight() / Math.max(1, this.rowHeight()));
    return Math.min(
      total,
      this.startIndex() + visible + LibraryViewComponent.OVERSCAN * 2,
    );
  });

  protected readonly visibleTracks = computed(() => {
    const all = this.filtered();
    if (all.length <= LibraryViewComponent.VIRTUAL_THRESHOLD) return all;
    return all.slice(this.startIndex(), this.endIndex());
  });

  protected readonly topSpacer = computed(() =>
    this.virtualized() ? this.startIndex() * this.rowHeight() : 0,
  );

  protected readonly bottomSpacer = computed(() =>
    this.virtualized()
      ? Math.max(0, (this.filtered().length - this.endIndex()) * this.rowHeight())
      : 0,
  );

  protected readonly artists = computed(() => {
    const map = new Map<string, { albums: Set<string>; tracks: number; artwork: string | null; photo: string | null }>();
    for (const track of this.library.tracks()) {
      const key = track.albumArtist ?? track.artist;
      const entry = map.get(key) ?? { albums: new Set<string>(), tracks: 0, artwork: null, photo: null };
      entry.albums.add(track.album);
      entry.tracks += 1;
      entry.artwork ??= track.artworkUrl;
      entry.photo ??= track.artistArtworkUrl ?? null;
      map.set(key, entry);
    }
    return [...map.entries()]
      .map(([artist, entry]) => ({
        artist,
        albums: entry.albums.size,
        tracks: entry.tracks,
        artwork: entry.photo ?? entry.artwork,
      }))
      .sort((a, b) => a.artist.localeCompare(b.artist));
  });

  protected readonly searchArtists = computed(() => {
    const tracks = this.library.tracks().filter((track) => !this.offlineOnly() || this.downloads.isDownloaded()(track.id) || isOnDeviceTrack(track));
    const grouped = new Map<string, Track[]>();
    for (const track of tracks) {
      const identity = track.albumArtist ?? track.artist;
      grouped.set(identity, [...(grouped.get(identity) ?? []), track]);
    }
    return rankAndSortSearchEntities(this.search(), [...grouped].map(([identity, rows]) => ({
      identity,
      primary: identity,
      secondary: rows.flatMap((track) => [track.artist, track.album, track.title]),
      albums: new Set(rows.map((track) => track.album)).size,
      tracks: rows.length,
      artwork: rows.find((track) => track.artistArtworkUrl)?.artistArtworkUrl ?? rows.find((track) => track.artworkUrl)?.artworkUrl ?? null,
    })));
  });

  protected readonly searchAlbums = computed(() => {
    const grouped = new Map<string, Track[]>();
    for (const track of this.library.tracks()) {
      if (this.offlineOnly() && !this.downloads.isDownloaded()(track.id) && track.sourceId !== 'local') continue;
      const artist = track.albumArtist ?? track.artist;
      const identity = `${artist}\u0000${track.album}`;
      grouped.set(identity, [...(grouped.get(identity) ?? []), track]);
    }
    return rankAndSortSearchEntities(this.search(), [...grouped].map(([identity, rows]) => ({
      identity,
      album: rows[0].album,
      artist: rows[0].albumArtist ?? rows[0].artist,
      artwork: rows.find((track) => track.artworkUrl)?.artworkUrl ?? null,
      tracks: rows.length,
      primary: rows[0].album,
      secondary: [rows[0].albumArtist ?? rows[0].artist, ...rows.map((track) => track.title)],
    })));
  });

  /** Tracks on the open page, in play order: an album by track number, an artist by album then track. */
  protected readonly detailTracks = computed(() => {
    const d = this.detail();
    if (!d) return [] as Track[];
    const rows = this.library.tracks().filter((t) => (t.albumArtist ?? t.artist) === d.artist && (d.kind === 'artist' || t.album === d.album));
    return rows.sort(
      (a, b) =>
        (d.kind === 'artist' ? a.album.localeCompare(b.album) : 0) ||
        (a.trackNo ?? 0) - (b.trackNo ?? 0) ||
        a.title.localeCompare(b.title),
    );
  });

  protected readonly detailAlbums = computed(() => {
    const d = this.detail();
    return d?.kind === 'artist' ? this.library.albums().filter((a) => a.artist === d.artist) : [];
  });

  protected readonly detailArtwork = computed(() => {
    const d = this.detail();
    if (!d) return null;
    if (d.kind === 'artist') return this.artists().find((a) => a.artist === d.artist)?.artwork ?? null;
    return this.library.albums().find((a) => a.album === d.album && a.artist === d.artist)?.artwork ?? null;
  });

  protected readonly detailMeta = computed(() => {
    const d = this.detail();
    const tracks = this.detailTracks();
    const minutes = Math.max(1, Math.round(tracks.reduce((sum, t) => sum + t.durationMs, 0) / 60000));
    const bytes = tracks.reduce((sum, t) => sum + (t.sizeBytes ?? 0), 0);
    const size = bytes > 0 ? ` · ${formatBytes(bytes)}` : '';
    const isDownloaded = this.downloads.isDownloaded();
    const offline = tracks.filter((t) => isOnDeviceTrack(t) || isDownloaded(t.id)).length;
    const coverage = tracks.length > 0 ? ` · ${offline} of ${tracks.length} offline` : '';
    const base = `${tracks.length} track${tracks.length === 1 ? '' : 's'} · ${minutes} min${size}${coverage}`;
    if (d?.kind === 'artist') {
      const albums = this.detailAlbums().length;
      return `${albums} album${albums === 1 ? '' : 's'} · ${base}`;
    }
    const year = tracks.find((t) => t.year)?.year;
    return year ? `${year} · ${base}` : base;
  });

  protected readonly backLabel = computed(() => {
    return libraryBackLabel(this.detailHistory(), this.search());
  });

  protected setMode(mode: 'tracks' | 'albums' | 'artists'): void {
    this.detailHistory.set([]);
    this.mode.set(mode);
    this.detail.set(null);
    this.resetScroll();
  }

  protected onModeTabKeydown(event: KeyboardEvent): void {
    const keys = ['tracks', 'albums', 'artists'] as const;
    const current = keys.indexOf(this.mode());
    const next = event.key === 'ArrowRight' ? (current + 1) % keys.length
      : event.key === 'ArrowLeft' ? (current + keys.length - 1) % keys.length
        : event.key === 'Home' ? 0
          : event.key === 'End' ? keys.length - 1
            : -1;
    if (next < 0) return;
    event.preventDefault();
    this.setMode(keys[next]);
    (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  }

  protected onBrowseTouchStart(event: TouchEvent): void {
    const touch = event.touches[0];
    if (!touch || event.touches.length !== 1) {
      this.browseTouchStart = null;
      return;
    }
    const target = event.target as HTMLElement | null;
    const excluded = target?.closest('a, input, select, textarea, [role="button"], [role="slider"], .row-actions, .col-actions, .detail-track, .toolbar, .selection-bar, .mode-tabs');
    if (excluded || touch.clientX < 28 || touch.clientX > window.innerWidth - 28 || this.selectMode() || this.detail()) {
      this.browseTouchStart = null;
      return;
    }
    this.browseTouchStart = { x: touch.clientX, y: touch.clientY };
  }

  protected onBrowseTouchMove(event: TouchEvent): void {
    const start = this.browseTouchStart;
    const touch = event.touches[0];
    if (!start || !touch || event.touches.length !== 1 || this.selectMode() || this.detail()) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    // Once horizontal intent is clear, stop the browser's synthetic click from
    // activating a card or track row after the swipe changes tabs.
    if (Math.abs(dx) >= 12 && Math.abs(dx) > Math.abs(dy) * 1.2) event.preventDefault();
  }

  protected onBrowseTouchEnd(event: TouchEvent): void {
    const start = this.browseTouchStart;
    this.browseTouchStart = null;
    const touch = event.changedTouches[0];
    if (!start || !touch || event.changedTouches.length !== 1 || this.selectMode() || this.detail()) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.35) return;
    this.suppressBrowseSwipeClick = true;
    if (this.browseSwipeClickTimeout !== null) window.clearTimeout(this.browseSwipeClickTimeout);
    this.browseSwipeClickTimeout = window.setTimeout(() => {
      this.suppressBrowseSwipeClick = false;
      this.browseSwipeClickTimeout = null;
    }, 400);
    const next = dx < 0
      ? this.mode() === 'tracks' ? 'albums' : this.mode() === 'albums' ? 'artists' : null
      : this.mode() === 'artists' ? 'albums' : this.mode() === 'albums' ? 'tracks' : null;
    if (next) this.setMode(next);
  }

  private readonly clearBrowseSwipeClick = (): void => {
    this.suppressBrowseSwipeClick = false;
    if (this.browseSwipeClickTimeout !== null) window.clearTimeout(this.browseSwipeClickTimeout);
    this.browseSwipeClickTimeout = null;
  };

  private readonly onBrowseSwipeClick = (event: MouseEvent): void => {
    if (!this.suppressBrowseSwipeClick) return;
    this.clearBrowseSwipeClick();
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  protected onSearchInput(event: Event): void {
    this.search.set((event.target as HTMLInputElement).value);
    this.resetScroll();
  }

  protected onSortChange(event: Event): void {
    this.sort.set((event.target as HTMLSelectElement).value as SortKey);
    this.resetScroll();
  }

  protected openAlbum(album: string, artist: string): void {
    this.pushDetailOrigin();
    this.detail.set({ kind: 'album', album, artist });
    this.scrollToTop();
  }

  protected openArtist(artist: string): void {
    this.pushDetailOrigin();
    this.detail.set({ kind: 'artist', artist });
    this.scrollToTop();
  }

  /** Shared by the visible Back button and the app's system Back dispatcher. */
  back(): boolean {
    if (this.contextMenu()) {
      this.closeContextMenu();
      return true;
    }
    if (!this.detail()) return false;
    let previous: { mode: 'tracks' | 'albums' | 'artists'; detail: LibraryDetail | null; scrollTop: number } | undefined;
    this.detailHistory.update((history) => {
      const next = [...history];
      previous = next.pop();
      return next;
    });
    const generation = ++this.navigationGeneration;
    // Seed the window with the saved offset so a virtualized grid renders full-height spacers
    // before the scroll position is restored (otherwise the restore is clamped).
    if (previous) this.scrollTop.set(previous.scrollTop);
    this.mode.set(previous?.mode ?? this.mode());
    this.detail.set(previous?.detail ?? null);
    setTimeout(() => {
      if (!isCurrentNavigation('library', generation, this.navigationGeneration, this.navigation.view())) return;
      if (this.scrollParent && previous) this.restoreScroll(previous.scrollTop, generation);
      this.measure();
    });
    return true;
  }

  /** Re-applies a scroll offset until layout is tall enough to honour it (virtual grids render late). */
  private restoreScroll(target: number, generation: number, attempt = 0): void {
    const parent = this.scrollParent;
    if (!parent || generation !== this.navigationGeneration) return;
    parent.scrollTop = target;
    if (Math.abs(parent.scrollTop - target) > 1 && attempt < 12) {
      requestAnimationFrame(() => this.restoreScroll(target, generation, attempt + 1));
    }
  }

  private pushDetailOrigin(): void {
    this.detailHistory.update((history) => [...history, { mode: this.mode(), detail: this.detail(), scrollTop: this.scrollParent?.scrollTop ?? 0 }]);
  }

  /** Hide the body-mounted menu as soon as another root destination is requested. */
  onDestinationDeparture(): void {
    this.navigationGeneration++;
    this.closeContextMenu();
  }

  protected clearFilters(): void {
    this.search.set('');
    this.resetScroll();
  }

  private scrollToTop(): void {
    setTimeout(() => this.host.nativeElement.scrollIntoView?.({ block: 'start' }));
  }

  protected async playDetail(shuffle: boolean): Promise<void> {
    const ids = this.detailTracks().map((t) => t.id);
    if (ids.length === 0) return;
    if (!shuffle) {
      await this.playback.playTrack(ids[0], ids);
      return;
    }
    if (!this.playback.snapshot().shuffle) await this.playback.toggleShuffle();
    await this.playback.playTrack(ids[Math.floor(Math.random() * ids.length)], ids);
  }

  protected downloadDetail(): void {
    this.downloadTracks(this.detailTracks());
  }

  protected play(track: Track, queue: Track[] = this.filtered()): void {
    void this.playback.playTrack(track.id, queue.map((t) => t.id));
  }

  protected async shuffleAll(): Promise<void> {
    const ids = this.filtered().map((t) => t.id);
    if (ids.length === 0) return;
    if (!this.playback.snapshot().shuffle) await this.playback.toggleShuffle();
    const start = ids[Math.floor(Math.random() * ids.length)];
    await this.playback.playTrack(start, ids);
  }

  protected playNext(track: Track): void {
    void this.playback.playNext(track.id);
  }

  protected startRadio(track: Track): void {
    void this.radio.start(track);
  }

  protected saveRadio(track: Track): void {
    void this.radio.saveAsPlaylist(track);
  }

  protected enqueue(track: Track): void {
    void this.playback.enqueue([track.id]);
  }

  protected async remove(track: Track): Promise<void> {
    // Imported Android tracks are a copy Statocyst owns, so removing one frees
    // the storage it occupies. Desktop imports point at the original file and
    // only drop the index entry.
    const message =
      this.isNative() && isOnDeviceTrack(track)
        ? `Remove “${track.title}” from the device? The imported copy is deleted.`
        : `Remove “${track.title}” from the library? The audio file itself is not deleted.`;
    const ok = await this.dialogs.confirm({
      title: 'Remove track?',
      message,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) void this.library.removeTrack(track);
  }

  /**
   * Progress-ring fill for an in-flight download. The reported size can be
   * unknown for the first moment, in which case the ring stays empty rather
   * than being handed an invalid custom-property value.
   */
  protected downloadPercent(trackId: string): string {
    if (!this.downloads.isDownloading()(trackId)) return '0%';
    const fraction = this.downloads.trackFraction()(trackId) ?? this.downloads.activePercent();
    return fraction == null ? '0%' : `${Math.round(fraction * 100)}%`;
  }

  private downloadTracks(tracks: Track[]): void {
    void this.downloads.downloadMany(
      tracks.map((track) => track.id),
      (id) => tracks.find((track) => track.id === id)?.title ?? '',
    );
  }

  protected onRowPointerDown(track: Track, event: PointerEvent): void {
    if (this.selectMode()) return;
    this.longPressMoved = false;
    this.longPressStart = { x: event.clientX, y: event.clientY };
    this.longPressTimer = setTimeout(() => {
      if (this.longPressMoved) return;
      this.selectMode.set(true);
      this.toggleSelect(track.id);
      // haptic-ish feedback via vibration if available
      try { (navigator as any).vibrate?.(15); } catch { /* ignore */ }
    }, 450);
  }

  protected onRowPointerMove(event: PointerEvent): void {
    if (!this.longPressStart) return;
    const dx = Math.abs(event.clientX - this.longPressStart.x);
    const dy = Math.abs(event.clientY - this.longPressStart.y);
    if (dx > 10 || dy > 10) this.longPressMoved = true;
  }

  protected onRowPointerUp(): void {
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
    this.longPressStart = null;
  }

  protected onRowClick(track: Track, event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, input, a')) return;
    if (!this.selectMode()) return;
    event.preventDefault();
    this.toggleSelect(track.id);
  }

  protected openContextMenu(track: Track, event: MouseEvent, queue?: Track[]): void {
    event.preventDefault();
    this.contextTrigger = event.currentTarget as HTMLElement | null;
    // Keep the menu on-screen: phones are narrower/shorter than the menu.
    const margin = 8;
    const width = 260;
    const height = 420;
    const x = Math.max(margin, Math.min(event.clientX, window.innerWidth - width - margin));
    const y = Math.max(margin, Math.min(event.clientY, window.innerHeight - height - margin));
    this.contextMenu.set({ x, y, track, queue });
    // The "Share link" item needs relay status and the server list; both load once and the menu updates.
    void this.shares.ensureLoaded();
    // `role="menu"` promises keyboard operation; put the user inside it.
    queueMicrotask(() => {
      const first = document.querySelector<HTMLButtonElement>('.context-menu button:not(.context-close)');
      first?.focus({ preventScroll: true });
    });
  }

  protected shareLink(track: Track): void {
    void this.shares.share(track);
  }

  protected closeContextMenu(): void {
    this.contextMenu.set(null);
    const trigger = this.contextTrigger;
    this.contextTrigger = null;
    queueMicrotask(() => trigger?.focus({ preventScroll: true }));
  }

  @HostListener('document:keydown.escape')
  protected onEscape(): void {
    if (this.contextMenu()) this.closeContextMenu();
  }

  protected toggleSelectMode(): void {
    this.selectMode.update((v) => !v);
    if (!this.selectMode()) this.selected.set(new Set());
  }

  protected toggleSelect(trackId: string): void {
    this.selected.update((set) => {
      const next = new Set(set);
      if (next.has(trackId)) next.delete(trackId);
      else next.add(trackId);
      return next;
    });
  }

  protected toggleSelectAll(): void {
    if (this.allVisibleSelected()) {
      this.selected.update((set) => {
        const next = new Set(set);
        for (const id of this.filtered().map((t) => t.id)) next.delete(id);
        return next;
      });
    } else {
      this.selected.update((set) => {
        const next = new Set(set);
        for (const id of this.filtered().map((t) => t.id)) next.add(id);
        return next;
      });
    }
  }

  protected clearSelectionAndExit(): void {
    this.selected.set(new Set());
    this.selectMode.set(false);
  }

  protected downloadSelected(): void {
    const ids = [...this.selected()];
    const tracks = this.library.tracks().filter((t) => ids.includes(t.id));
    void this.downloads.downloadMany(ids, (id) => tracks.find((t) => t.id === id)?.title ?? '');
  }

  protected favoriteSelected(): void {
    for (const id of this.selected()) this.favorites.toggle(id);
    this.toasts?.success('Favorites updated', `${this.selected().size} track(s).`);
    this.clearSelectionAndExit();
  }

  protected async saveSelectionAsPlaylist(): Promise<void> {
    const ids = [...this.selected()];
    const name = await this.dialogs.prompt({
      title: 'Save selection as playlist',
      label: 'Playlist name',
      value: `Selection (${ids.length})`,
    });
    if (!name?.trim()) return;
    this.playlists.create(name, ids);
    this.toasts?.success('Playlist saved', name);
    this.clearSelectionAndExit();
  }

  protected async toggleDownload(track: Track): Promise<void> {
    if (this.downloads.isDownloaded()(track.id)) {
      if (
        await this.dialogs.confirm({
          title: 'Remove downloaded copy?',
          message: `“${track.title}” will no longer be available offline.`,
          confirmLabel: 'Remove',
          danger: true,
        })
      ) {
        void this.downloads.remove(track.id, track.title);
      }
    } else {
      void this.downloads.download(track.id, track.title);
    }
  }

  protected downloadWithProfile(track: Track, profile: 'original' | 'balanced' | 'saver'): void {
    void this.downloads.download(track.id, track.title, { profile });
  }
}
