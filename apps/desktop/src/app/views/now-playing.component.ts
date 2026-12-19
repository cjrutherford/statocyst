import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, HostListener, inject, output, signal, untracked, viewChild } from '@angular/core';
import type { TrackLyrics } from '@statocyst/contracts';
import { bridge, isNativePlatform } from '../core/bridge';
import { activeLyricIndex } from '../core/lyrics';
import { HapticsService } from '../core/haptics.service';
import { ArtworkComponent } from '../components/artwork.component';
import { IconComponent } from '../components/icon.component';
import { PlaybackStore } from '../core/playback.store';
import { NavigationStore } from '../core/navigation.store';
import { RadioStore } from '../core/radio.store';
import { LibraryStore } from '../core/library.store';
import { FavoritesStore } from '../core/favorites.store';
import { DownloadsStore } from '../core/downloads.store';
import { formatDuration, formatLabel, pluralize } from '../core/format';
import { ArtworkAccentStore } from '../core/artwork-accent';
import { MenuPopoverComponent, type MenuOption } from '../components/menu-popover.component';
import { SLEEP_OPTIONS, sleepLabel, type SleepMode } from '../core/sleep-timer';
import { isSwipeDismiss, swipeDismissOffset } from '../core/swipe-dismiss';

@Component({
  selector: 'sc-now-playing',
  standalone: true,
  imports: [ArtworkComponent, IconComponent, MenuPopoverComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="view"
      aria-labelledby="now-heading"
      [class.is-swiping]="swipeOffset() > 0"
      [style.--np-accent-d]="accent.accent()?.dark"
      [style.--np-accent-l]="accent.accent()?.light"
      [style.--np-glow-v]="accent.accent()?.glow"
      [style.--np-on-d]="accent.accent()?.onDark"
      [style.--np-on-l]="accent.accent()?.onLight"
      [class.has-accent]="!!accent.accent()"
      [style.transform]="swipeOffset() ? 'translateY(' + swipeOffset() + 'px)' : null"
      (touchstart)="onSwipeStart($event)"
      (touchmove)="onSwipeMove($event)"
      (touchend)="onSwipeEnd($event)"
      (touchcancel)="onSwipeCancel()"
    >
      <header class="view__head">
        <div>
          <p class="eyebrow">Now playing</p>
          <h1 id="now-heading">The deep channel</h1>
        </div>
        <div class="head-actions">
          <button type="button" class="btn btn--quiet head-btn" aria-label="Minimize" (click)="minimize()">
            <sc-icon name="down" /> <span class="head-btn__label">Minimize</span>
          </button>
          <button type="button" class="btn btn--quiet head-btn" aria-label="Open queue" (click)="openQueue.emit()">
            <sc-icon name="queue" /> <span class="head-btn__label">Open queue</span>
          </button>
        </div>
      </header>

      @if (playback.track(); as track) {
        <div class="stage" [class.is-live]="playback.isPlaying()">
          @if (lyricsOpen() && canLyrics) {
            <section class="lyrics" aria-label="Lyrics">
              <div
                class="lyrics__scroll"
                #lyricsScroll
                tabindex="0"
                (wheel)="noteManualScroll()"
                (touchmove)="noteManualScroll()"
                (keydown)="noteManualScroll()"
              >
                @switch (lyricsStatus()) {
                  @case ('loading') {
                    <p class="lyrics__empty">Looking for lyrics…</p>
                  }
                  @case ('ready') {
                    @if (lyrics(); as found) {
                      @if (found.kind === 'synced') {
                        <ol class="lyrics__lines">
                          @for (line of found.lines; track $index; let i = $index) {
                            <li>
                              <button
                                type="button"
                                class="lyrics__line"
                                [class.is-active]="i === activeLine()"
                                [class.is-past]="i < activeLine()"
                                [class.is-gap]="!line.text"
                                [attr.aria-current]="i === activeLine() ? 'true' : null"
                                [attr.data-line]="i"
                                [attr.aria-label]="line.text ? 'Seek to: ' + line.text : 'Seek to instrumental break'"
                                (click)="seekToLine(line.timeMs)"
                              >{{ line.text || '♪' }}</button>
                            </li>
                          }
                        </ol>
                      } @else {
                        <p class="lyrics__note">Unsynced lyrics</p>
                        <p class="lyrics__plain">{{ found.text }}</p>
                      }
                    }
                  }
                  @default {
                    <div class="lyrics__empty">
                      <sc-icon name="lyrics" />
                      <p><strong>No lyrics for this track</strong></p>
                      <p>Embedded lyrics tags or a matching <code>.lrc</code> file next to the audio are shown here.</p>
                    </div>
                  }
                }
              </div>
            </section>
          } @else {
          <div class="stage__art">
            <div class="sonar" aria-hidden="true">
              <span></span><span></span><span></span>
            </div>
            <sc-artwork [track]="track" size="hero" />
            <div class="stage__pearl" aria-hidden="true"></div>
            <div class="stage__surface" aria-hidden="true"></div>
          </div>
          }

          <div class="stage__info">
            @if (track.missing) {
              <div class="warning" role="alert">
                <sc-icon name="alert" />
                <span>This file is missing from disk. Re-import it or remove the track.</span>
              </div>
            }
            <p class="eyebrow">{{ track.album }}</p>
            <h2 class="title">{{ track.title }}</h2>
            <div class="artist-row">
              <p class="artist">{{ track.artist }}</p>
              @if (canDownload()) {
                <button
                  type="button"
                  class="dl-pill"
                  [class.is-done]="downloaded()"
                  [class.is-busy]="downloading()"
                  [disabled]="downloading()"
                  [attr.aria-label]="downloadLabel()"
                  [title]="downloaded() ? 'Remove download' : 'Download for offline'"
                  (click)="toggleDownload()"
                >
                  <sc-icon [name]="downloaded() ? 'check' : 'download'" />
                  <span>{{ downloadLabel() }}</span>
                </button>
              } @else if (isLocal()) {
                <span class="on-device"><sc-icon name="check" /> On this device</span>
              }
            </div>

            <div class="chips">
              <span class="chip">{{ formatLabel(track.format) }}</span>
              @if (track.year) {
                <span class="chip">{{ track.year }}</span>
              }
              <span class="chip">{{ track.sourceLabel }}</span>
              @if (playback.currentIndex() >= 0) {
                <span class="chip">
                  {{ playback.currentIndex() + 1 }} of {{ playback.queue().entries.length }} in queue
                </span>
              }
              @if (track.albumArtist && track.albumArtist !== track.artist) {
                <span class="chip">{{ track.albumArtist }}</span>
              }
            </div>

            <div class="seek">
              <span class="time">{{ formatDuration(displayPosition()) }}</span>
              <span class="seek-wave" [style.--progress]="progressPercent() + '%'">
                <input
                  class="range"
                  type="range"
                  min="0"
                  [max]="displayDuration()"
                  step="250"
                  [value]="displayPosition()"
                  [style.--progress]="progressPercent() + '%'"
                  aria-label="Seek position"
                  (input)="onSeekInput($event)"
                  (change)="onSeekCommit($event)"
                />
              </span>
              <span class="time">{{ formatDuration(displayDuration()) }}</span>
            </div>

            <div class="controls">
              <div class="heart-wrap">
                <button
                  type="button"
                  class="icon-btn icon-btn--lg control-favorite"
                  [class.is-active]="favorite()"
                  [class.is-bursting]="heartBursting()"
                  [attr.aria-pressed]="favorite()"
                  [attr.aria-label]="favorite() ? 'Remove from favorites' : 'Add to favorites'"
                  (click)="toggleFavorite()"
                >
                  <sc-icon [name]="favorite() ? 'heart-filled' : 'heart'" />
                </button>
                @for (bubble of heartBubbles(); track $index) {
                  <span
                    class="heart-bubble"
                    [style.--dx]="bubble.dx + 'px'"
                    [style.--delay]="bubble.delay + 'ms'"
                    [style.--s]="bubble.size + 'px'"
                  ></span>
                }
              </div>
              <button
                type="button"
                class="icon-btn icon-btn--lg"
                [class.is-active]="playback.snapshot().shuffle"
                [attr.aria-pressed]="playback.snapshot().shuffle"
                aria-label="Shuffle queue"
                (click)="playback.toggleShuffle()"
              >
                <sc-icon name="shuffle" />
              </button>
              <button
                type="button"
                class="icon-btn icon-btn--lg"
                aria-label="Previous track"
                (click)="playback.previous()"
              >
                <sc-icon name="previous" />
              </button>
              <button
                type="button"
                class="play"
                [class.is-pulsing]="pulsing()"
                [attr.aria-label]="playback.isPlaying() ? 'Pause' : 'Play'"
                (click)="togglePlay()"
              >
                <sc-icon [name]="playback.isPlaying() ? 'pause' : 'play'" />
              </button>
              <button
                type="button"
                class="icon-btn icon-btn--lg"
                aria-label="Next track"
                (click)="playback.next()"
              >
                <sc-icon name="next" />
              </button>
              <button
                type="button"
                class="icon-btn icon-btn--lg"
                [class.is-active]="playback.snapshot().repeat !== 'off'"
                [attr.aria-label]="'Repeat ' + playback.snapshot().repeat"
                (click)="playback.cycleRepeat()"
              >
                <sc-icon [name]="playback.snapshot().repeat === 'one' ? 'repeat-one' : 'repeat'" />
              </button>
              <div class="volume-slot">
                <button
                  type="button"
                  class="icon-btn icon-btn--lg"
                  [class.is-active]="volumeOpen()"
                  [attr.aria-label]="playback.snapshot().muted ? 'Volume (muted)' : 'Volume'"
                  [attr.aria-expanded]="volumeOpen()"
                  aria-haspopup="dialog"
                  (click)="volumeOpen.set(!volumeOpen())"
                >
                  <sc-icon [name]="playback.snapshot().muted ? 'mute' : 'volume'" />
                </button>
                @if (volumeOpen()) {
                  <div class="volume-backdrop" (click)="volumeOpen.set(false)"></div>
                  <div class="volume-pop" role="dialog" aria-label="Volume">
                    <button
                      type="button"
                      class="icon-btn"
                      [attr.aria-label]="playback.snapshot().muted ? 'Unmute' : 'Mute'"
                      (click)="playback.toggleMute()"
                    >
                      <sc-icon [name]="playback.snapshot().muted ? 'mute' : 'volume'" />
                    </button>
                    <input
                      class="range range--volume"
                      type="range"
                      min="0"
                      max="1"
                      step="0.01"
                      [value]="playback.snapshot().volume"
                      [style.--progress]="volumePercent() + '%'"
                      aria-label="Volume"
                      (input)="onVolume($event)"
                    />
                    <span class="volume-value">{{ volumePercent().toFixed(0) }}%</span>
                  </div>
                }
              </div>
            </div>
            <p class="stage__state">{{ stateLabel() }}</p>

            <div class="more">
              <button type="button" class="btn" (click)="radio.start(track)">Start radio</button>
              <button
                type="button"
                class="btn btn--quiet"
                aria-label="Save radio as playlist"
                (click)="radio.saveAsPlaylist(track)"
              >
                <span aria-hidden="true" class="more__long">Save radio as playlist</span>
                <span aria-hidden="true" class="more__short">Save radio</span>
              </button>
              @if (canLyrics) {
                <button
                  type="button"
                  class="btn btn--quiet lyrics-toggle"
                  [class.is-active]="lyricsOpen()"
                  [attr.aria-pressed]="lyricsOpen()"
                  aria-label="Lyrics"
                  (click)="lyricsOpen.set(!lyricsOpen())"
                >
                  <sc-icon name="lyrics" /> <span class="lyrics-toggle__label" aria-hidden="true">Lyrics</span>
                </button>
              }
              <sc-menu-popover
                class="sleep"
                menuLabel="Sleep timer"
                [triggerLabel]="sleepIndicator()"
                [options]="sleepMenu()"
                [selected]="sleepSelected()"
                [highlighted]="playback.sleep.active()"
                (chosen)="setSleep($event)"
              >
                <sc-icon name="moon" />
                <span class="sleep__label" [class.is-idle]="!playback.sleep.active()" aria-hidden="true">{{ sleepIndicator() }}</span>
              </sc-menu-popover>
            </div>
          </div>
        </div>

        <div class="upnext">
          <div class="upnext__head">
            <h2>Up next</h2>
            <span>{{ pluralize(playback.queue().entries.length, 'track') }} queued</span>
          </div>
          @if (playback.upNext().length === 0) {
            <p class="upnext__empty">
              The queue ends here. Add more from the library or enable repeat.
            </p>
          } @else {
            <ul>
              @for (entry of playback.upNext(); track entry.entryId; let index = $index) {
                <li [style.--i]="index">
                  <button type="button" class="upnext__item" (click)="playback.playEntry(entry.entryId)">
                    <sc-artwork [track]="entry.track" size="sm" />
                    <span class="upnext__text">
                      <span class="upnext__title">{{ entry.track.title }}</span>
                      <span class="upnext__artist">{{ entry.track.artist }}</span>
                    </span>
                    <span class="upnext__time">{{ formatDuration(entry.track.durationMs) }}</span>
                    <sc-icon name="play" />
                  </button>
                </li>
              }
            </ul>
          }
        </div>
      } @else {
        <div class="empty">
          <div class="empty__orb">
            <img src="branding/statocyst-symbol.png" alt="" />
          </div>
          <h2>No track selected</h2>
          <p>
            @if (library.tracks().length > 0) {
              Pick a track from your library to light up the deep channel.
            } @else {
              Import audio first, then choose a track to begin.
            }
          </p>
        </div>
      }
    </section>
  `,
  styles: [
    `
      .view.is-swiping {
        transition: none;
        animation: none;
      }
      .view {
        --np-accent: var(--np-accent-d, var(--cyan));
        --np-glow: var(--np-glow-v, color-mix(in srgb, var(--cyan) 34%, transparent));
        transition: transform 180ms ease, --np-accent 360ms ease, --np-glow 360ms ease;
        display: grid;
        gap: clamp(24px, 3vw, 40px);
        padding: clamp(20px, 3vw, 38px);
        max-width: 1320px;
        margin: 0 auto;
        animation: rise 420ms ease both;
        /* The sonar rings scale past the artwork; clip them at the padding edge
           so they never add a horizontal scrollbar (focus rings stay inside). */
        overflow-x: clip;
      }
      :host-context([data-resolved-theme='light']) .view {
        --np-accent: var(--np-accent-l, var(--cyan));
      }
      .view__head {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: 16px;
        flex-wrap: wrap;
      }
      .head-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
      h1 {
        margin: 4px 0 0;
        font-size: clamp(1.7rem, 2.8vw, 2.4rem);
        letter-spacing: -0.02em;
      }
      .stage {
        display: grid;
        grid-template-columns: minmax(280px, 0.9fr) minmax(320px, 1.1fr);
        gap: clamp(24px, 4vw, 60px);
        align-items: center;
      }
      .stage__art {
        position: relative;
        max-width: 520px;
        width: 100%;
        margin: 0 auto;
      }
      .lyrics {
        width: 100%;
        max-width: 520px;
        margin: 0 auto;
        border: 1px solid var(--line);
        border-radius: 26px;
        background: var(--surface-2);
      }
      .lyrics__scroll {
        position: relative;
        height: min(56vh, 520px);
        overflow-y: auto;
        padding: 28px 22px;
        border-radius: 26px;
        scrollbar-width: thin;
        mask-image: linear-gradient(transparent 0, #000 12%, #000 88%, transparent 100%);
      }
      .lyrics__lines {
        list-style: none;
        margin: 0;
        padding: 8px 0 22vh;
        display: grid;
        gap: 6px;
      }
      .lyrics__line {
        display: block;
        width: 100%;
        padding: 6px 4px;
        border: 0;
        border-radius: 10px;
        background: none;
        color: var(--muted);
        font: inherit;
        font-size: 1.25rem;
        font-weight: 600;
        line-height: 1.35;
        text-align: left;
        cursor: pointer;
        transition: color 220ms ease, transform 220ms ease;
        transform-origin: left center;
      }
      .lyrics__line {
        opacity: 0.55;
        transition: color 260ms ease, opacity 260ms ease, transform 260ms ease, font-weight 260ms ease;
      }
      .lyrics__line.is-past {
        opacity: 0.55;
      }
      .lyrics__line.is-active {
        color: var(--np-accent, var(--cyan));
        opacity: 1;
        font-weight: 800;
        transform: scale(1.08);
      }
      :host-context([data-resolved-theme='light']) .lyrics__line.is-active {
        color: color-mix(in srgb, var(--np-accent, var(--cyan)) 55%, #02131f);
      }
      .lyrics__line:hover {
        opacity: 0.85;
      }
      .lyrics__line.is-active:hover {
        opacity: 1;
      }
      .lyrics__line.is-gap {
        font-weight: 400;
      }
      .lyrics__note {
        margin: 0 0 10px;
        font-size: 0.72rem;
        font-weight: 600;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .lyrics__plain {
        margin: 0;
        white-space: pre-wrap;
        font-size: 1.05rem;
        line-height: 1.6;
        color: var(--text);
      }
      .lyrics__empty {
        display: grid;
        justify-items: center;
        gap: 6px;
        margin: 0;
        padding: 18% 8px 0;
        text-align: center;
        color: var(--muted);
        font-size: 0.9rem;
      }
      .lyrics__empty p {
        margin: 0;
      }
      .lyrics__empty sc-icon {
        font-size: 1.8rem;
      }
      .lyrics-toggle.is-active {
        color: var(--text);
        border-color: var(--line-strong, var(--line));
      }
      @media (prefers-reduced-motion: reduce) {
        .lyrics__line {
          transition: none;
        }
        .lyrics__line.is-active {
          transform: none;
        }
      }
      .stage__art sc-artwork {
        position: relative;
        z-index: 2;
        display: block;
        border-radius: 18px;
        box-shadow: 0 16px 40px rgba(0, 12, 18, 0.22);
      }
      /* Water surface rippling along the artwork's bottom edge. */
      .stage__surface {
        position: absolute;
        z-index: 3;
        left: 0;
        right: 0;
        bottom: 0;
        height: 14px;
        border-radius: 0 0 18px 18px;
        pointer-events: none;
        background: linear-gradient(
          180deg,
          color-mix(in srgb, var(--aqua) 10%, transparent),
          color-mix(in srgb, var(--cyan) 38%, transparent)
        );
        -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='14' viewBox='0 0 120 14' preserveAspectRatio='none'%3E%3Cpath d='M0 7 Q15 0 30 7 T60 7 T90 7 T120 7 V14 H0 Z' fill='%23000'/%3E%3C/svg%3E") 0 0 / 120px 14px repeat-x;
        mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='14' viewBox='0 0 120 14' preserveAspectRatio='none'%3E%3Cpath d='M0 7 Q15 0 30 7 T60 7 T90 7 T120 7 V14 H0 Z' fill='%23000'/%3E%3C/svg%3E") 0 0 / 120px 14px repeat-x;
        animation: surface-drift 7s linear infinite;
      }
      .stage__surface::after {
        content: '';
        position: absolute;
        inset: 0;
        background: linear-gradient(100deg, transparent 30%, var(--water-ripple) 50%, transparent 70%);
        background-size: 200% 100%;
        animation: surface-shimmer 5s ease-in-out infinite;
      }
      @keyframes surface-drift {
        to {
          -webkit-mask-position: -120px 0;
          mask-position: -120px 0;
        }
      }
      @keyframes surface-shimmer {
        0%, 100% { background-position: 100% 0; }
        50% { background-position: 0 0; }
      }
      @media (prefers-reduced-motion: reduce) {
        .stage__surface,
        .stage__surface::after {
          animation: none;
        }
      }
      .stage__pearl {
        position: absolute;
        inset: 12% 12% auto;
        height: 58%;
        border-radius: 50%;
        background: radial-gradient(circle at 50% 70%, rgba(255, 255, 255, 0.18), transparent 62%);
        z-index: 1;
        pointer-events: none;
      }
      .sonar {
        position: absolute;
        inset: -9%;
        display: grid;
        place-items: center;
        z-index: 0;
        pointer-events: none;
      }
      .sonar span {
        position: absolute;
        width: 100%;
        aspect-ratio: 1;
        border-radius: 50%;
        border: 1px solid var(--np-glow);
        opacity: 0;
      }
      .is-live .sonar span {
        opacity: 0.45;
      }
      .sonar span:nth-child(2) { width: 95%; }
      .sonar span:nth-child(3) { width: 90%; }
      .stage__info {
        display: grid;
        gap: 12px;
        min-width: 0;
      }
      .title {
        margin: 0;
        font-size: clamp(2rem, 3.6vw, 3.4rem);
        line-height: 1.02;
        letter-spacing: -0.035em;
        overflow-wrap: anywhere;
      }
      .artist-row {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
      }
      .artist {
        margin: 0;
        font-size: 1.08rem;
        color: var(--np-accent);
      }
      .on-device,
      .dl-pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: 999px;
        font: inherit;
        font-size: 0.7rem;
        font-weight: 600;
        letter-spacing: 0.04em;
        white-space: nowrap;
      }
      .on-device {
        color: var(--muted);
        border: 1px solid var(--line);
        background: var(--surface-2);
      }
      .dl-pill {
        position: relative;
        cursor: pointer;
        color: var(--cyan);
        border: 1px solid color-mix(in srgb, var(--cyan) 34%, transparent);
        background: color-mix(in srgb, var(--cyan) 8%, transparent);
        transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
      }
      .dl-pill:hover:not(:disabled) {
        border-color: color-mix(in srgb, var(--cyan) 58%, transparent);
        background: color-mix(in srgb, var(--cyan) 14%, transparent);
      }
      .dl-pill.is-done {
        color: var(--success);
        border-color: rgba(74, 222, 128, 0.34);
        background: rgba(74, 222, 128, 0.08);
      }
      .dl-pill.is-done::after {
        content: '';
        position: absolute;
        inset: -1px;
        border-radius: inherit;
        border: 1px solid rgba(74, 222, 128, 0.6);
        animation: dl-bloom 800ms var(--ease-tide) both;
        pointer-events: none;
      }
      @keyframes dl-bloom {
        0% {
          opacity: 0.8;
          transform: scale(1);
        }
        100% {
          opacity: 0;
          transform: scale(1.45);
        }
      }
      .dl-pill.is-busy {
        color: var(--muted);
        border-color: var(--line);
        background: var(--surface-2);
        cursor: progress;
      }
      .dl-pill:disabled {
        opacity: 1;
      }
      .chips {
        display: flex;
        flex-wrap: wrap;
        gap: 7px;
        margin-top: 2px;
      }
      .chip {
        padding: 4px 10px;
        border-radius: 999px;
        border: 1px solid var(--line);
        background: var(--surface-2);
        font-size: 0.68rem;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .seek {
        display: flex;
        align-items: center;
        gap: 12px;
        margin-top: 10px;
      }
      .time {
        font-variant-numeric: tabular-nums;
        font-size: 0.72rem;
        color: var(--muted);
        min-width: 36px;
        text-align: center;
      }
      .range {
        appearance: none;
        flex: 1;
        height: 20px;
        background: transparent;
        cursor: pointer;
      }

      /* Water ripple that trails the filled part of the seek bar. */
      .seek-wave {
        position: relative;
        display: flex;
        flex: 1;
        align-items: center;
      }
      .seek-wave > .range {
        width: 100%;
      }
      .seek-wave::after {
        content: '';
        position: absolute;
        top: 50%;
        left: calc(var(--progress, 0%) - 28px);
        width: 28px;
        height: 8px;
        margin-top: -4px;
        pointer-events: none;
        background: linear-gradient(90deg, transparent, var(--water-wave));
        -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='8' viewBox='0 0 24 8'%3E%3Cpath d='M0 4 Q6 0.5 12 4 T24 4' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round'/%3E%3C/svg%3E") 0 0 / 24px 8px repeat-x;
        mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='8' viewBox='0 0 24 8'%3E%3Cpath d='M0 4 Q6 0.5 12 4 T24 4' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round'/%3E%3C/svg%3E") 0 0 / 24px 8px repeat-x;
        animation: seek-wave 1.8s linear infinite;
      }
      @keyframes seek-wave {
        to {
          -webkit-mask-position: -24px 0;
          mask-position: -24px 0;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .seek-wave::after {
          animation: none;
        }
      }
      .range::-webkit-slider-runnable-track {
        height: 5px;
        border-radius: 999px;
        background: linear-gradient(
          90deg,
          var(--np-accent),
          var(--aqua) var(--progress, 0%),
          color-mix(in srgb, var(--text) 16%, transparent) var(--progress, 0%)
        );
      }
      .range::-webkit-slider-thumb {
        appearance: none;
        width: 14px;
        height: 14px;
        margin-top: -4.5px;
        border-radius: 50%;
        background: var(--pearl);
        border: 1px solid var(--np-accent);
        box-shadow: 0 0 16px var(--np-glow);
      }
      @media (forced-colors: active) {
        .range {
          forced-color-adjust: none;
        }
        .range::-webkit-slider-runnable-track {
          height: 6px;
          background: ButtonText;
          border: 1px solid ButtonText;
        }
        .range::-webkit-slider-thumb {
          width: 16px;
          height: 16px;
          margin-top: -6px;
          opacity: 1;
          background: Highlight;
          border: 2px solid ButtonText;
          box-shadow: none;
        }
        .range::-moz-range-track {
          height: 6px;
          background: ButtonText;
        }
        .range::-moz-range-thumb {
          width: 16px;
          height: 16px;
          opacity: 1;
          background: Highlight;
          border: 2px solid ButtonText;
        }
        .range:focus-visible {
          outline: 3px solid Highlight;
          outline-offset: 3px;
        }
      }
      .controls {
        position: relative;
        display: flex;
        align-items: center;
        gap: clamp(10px, 1.6vw, 20px);
        margin-top: 8px;
      }
      .heart-wrap {
        position: relative;
        display: grid;
        place-items: center;
      }
      .control-favorite.is-active {
        color: var(--danger);
        background: rgba(255, 107, 138, 0.12);
        border-color: rgba(255, 107, 138, 0.28);
      }
      .control-favorite.is-bursting {
        animation: heart-pop 480ms var(--ease-bubble);
      }
      .heart-bubble {
        position: absolute;
        left: 50%;
        top: 50%;
        width: var(--s, 7px);
        height: var(--s, 7px);
        border-radius: 50%;
        background: radial-gradient(circle at 35% 30%, #fff, var(--cyan-soft) 45%, transparent 72%);
        box-shadow: 0 0 10px var(--cyan);
        pointer-events: none;
        animation: heart-bubble-rise 760ms var(--ease-bubble) forwards;
        animation-delay: var(--delay, 0ms);
      }
      @keyframes heart-pop {
        0% {
          transform: scale(1);
        }
        32% {
          transform: scale(1.2);
        }
        100% {
          transform: scale(1);
        }
      }
      @keyframes heart-bubble-rise {
        0% {
          opacity: 0.95;
          transform: translate(-50%, -50%) scale(0.4);
        }
        100% {
          opacity: 0;
          transform: translate(calc(-50% + var(--dx, 0px)), calc(-50% - 76px)) scale(1.1);
        }
      }
      .play {
        position: relative;
        width: 72px;
        height: 72px;
        border-radius: 50%;
        display: grid;
        place-items: center;
        border: 1px solid transparent;
        background: var(--cyan);
        color: var(--on-accent);
        font-size: 1.9rem;
        cursor: pointer;
        transition: transform 90ms ease, box-shadow 180ms ease;
      }
      /* Artwork accent: a solid fill (so the icon colour chosen for it holds
         everywhere) with a soft top-left highlight. Falls back to the cyan above. */
      .view.has-accent .play {
        --np-on: var(--np-on-d, #03121f);
        border-color: var(--np-accent);
        background:
          radial-gradient(circle at 30% 22%, rgba(255, 255, 255, 0.24), transparent 42%),
          var(--np-accent);
        color: var(--np-on);
      }
      :host-context([data-resolved-theme='light']) .view.has-accent .play {
        --np-on: var(--np-on-l, #03121f);
      }
      .view.has-accent .play::before,
      .view.has-accent .play::after {
        border-color: var(--np-accent);
      }
      .play:hover {
        transform: scale(1.04);
        box-shadow: 0 0 56px var(--np-glow);
      }
      .play:active {
        transform: scale(0.97);
      }
      .play::before,
      .play::after {
        content: '';
        position: absolute;
        inset: 0;
        border-radius: 50%;
        border: 1px solid color-mix(in srgb, var(--cyan) 55%, transparent);
        opacity: 0;
        pointer-events: none;
      }
      .play.is-pulsing::before {
        animation: play-sonar 900ms var(--ease-tide) both;
      }
      .play.is-pulsing::after {
        animation: play-sonar 900ms var(--ease-tide) 160ms both;
      }
      @keyframes play-sonar {
        0% {
          opacity: 0.7;
          transform: scale(0.9);
        }
        100% {
          opacity: 0;
          transform: scale(2);
        }
      }
      .icon-btn--lg {
        font-size: 1.35rem;
      }
      .volume-slot {
        position: relative;
        display: grid;
        place-items: center;
      }
      .volume-backdrop {
        position: fixed;
        inset: 0;
        z-index: 119;
      }
      .volume-pop {
        position: absolute;
        right: 0;
        bottom: calc(100% + 8px);
        z-index: 120;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 10px;
        border: 1px solid var(--line);
        border-radius: 12px;
        background: var(--panel-strong, #0b1224);
        box-shadow: 0 12px 36px rgba(0, 0, 0, 0.42);
        backdrop-filter: blur(18px);
        max-width: calc(100vw - 24px);
      }
      .volume-pop .range--volume {
        width: 150px;
      }
      .volume-value {
        min-width: 34px;
        text-align: right;
        font-size: 0.7rem;
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      .range--volume {
        flex: none;
        width: 160px;
      }
      .stage__state {
        margin: 0;
        font-size: 0.66rem;
        letter-spacing: 0.16em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .warning {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 10px 14px;
        border-radius: 12px;
        background: rgba(255, 107, 138, 0.08);
        border: 1px solid rgba(255, 107, 138, 0.32);
        color: #ffb4c4;
        font-size: 0.82rem;
      }
      .upnext {
        border: 1px solid var(--line);
        background: var(--surface-3);
        border-radius: var(--radius);
        padding: 18px 20px;
      }
      .upnext__head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 10px;
      }
      .upnext__head h2 {
        margin: 0;
        font-size: 1rem;
        letter-spacing: 0.02em;
      }
      .upnext__head span {
        font-size: 0.72rem;
        color: var(--muted);
      }
      .upnext ul {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: 4px;
      }
      .upnext li {
        animation: upnext-in 360ms ease both;
        animation-delay: min(calc(var(--i, 0) * 30ms), 420ms);
      }
      .upnext__item {
        width: 100%;
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 7px 8px;
        border-radius: 12px;
        border: 1px solid transparent;
        background: none;
        color: inherit;
        text-align: left;
        cursor: pointer;
        font-size: 1.1rem;
      }
      .upnext__item:hover {
        background: color-mix(in srgb, var(--cyan) 6%, transparent);
        border-color: color-mix(in srgb, var(--cyan) 16%, transparent);
      }
      .upnext__text {
        display: grid;
        gap: 2px;
        min-width: 0;
        flex: 1;
      }
      .upnext__title {
        font-size: 0.86rem;
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .upnext__artist {
        font-size: 0.72rem;
        color: var(--muted);
      }
      .upnext__time {
        font-size: 0.72rem;
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      .upnext__empty {
        margin: 0;
        color: var(--muted);
        font-size: 0.84rem;
      }
      .empty {
        display: grid;
        justify-items: center;
        gap: 12px;
        text-align: center;
        padding: clamp(30px, 7vw, 80px) 20px;
      }
      .empty__orb {
        width: 160px;
        height: 160px;
        display: grid;
        place-items: center;
        border-radius: 50%;
        border: 1px solid color-mix(in srgb, var(--cyan) 20%, transparent);
        box-shadow: 0 0 60px color-mix(in srgb, var(--cyan) 12%, transparent) inset;
      }
      .empty__orb img {
        width: 96px;
        opacity: 0.75;
        filter: drop-shadow(0 0 20px color-mix(in srgb, var(--cyan) 35%, transparent));
      }
      .empty h2 {
        margin: 0;
      }
      .empty p {
        margin: 0;
        color: var(--muted);
        max-width: 46ch;
      }
      @keyframes upnext-in {
        from {
          opacity: 0;
          transform: translateX(-8px);
        }
        to {
          opacity: 1;
          transform: none;
        }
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
      @media (max-width: 900px) {
        .view {
          gap: 12px;
          padding: 10px max(14px, env(safe-area-inset-right, 0px)) 12px max(14px, env(safe-area-inset-left, 0px));
        }
        /* One compact row: title block on the left, icon-only actions on the right. */
        .view__head {
          flex-wrap: nowrap;
          align-items: center;
          gap: 8px;
        }
        .view__head .eyebrow {
          font-size: 0.6rem;
        }
        .view__head h1 {
          margin: 0;
          font-size: 1.05rem;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .view__head > div:first-child {
          min-width: 0;
        }
        .head-actions {
          flex-wrap: nowrap;
          flex: none;
          gap: 4px;
        }
        .head-btn {
          position: relative;
          width: 44px;
          min-width: 44px;
          height: 44px;
          min-height: 44px;
          padding: 0;
          justify-content: center;
        }
        .head-btn__label {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip-path: inset(50%);
          white-space: nowrap;
        }
        .stage {
          grid-template-columns: 1fr;
          gap: 12px;
        }
        .stage__art {
          max-width: min(80vw, 40vh);
        }
        .lyrics {
          max-width: 100%;
        }
        .lyrics__scroll {
          height: min(36vh, 320px);
          padding: 12px 16px;
        }
        .lyrics__lines {
          padding-bottom: 14vh;
        }
        .lyrics__line {
          font-size: 1.1rem;
        }
        .stage__info {
          gap: 8px;
        }
        /* The larger phone artwork leaves no room for rings that bleed past it. */
        .sonar {
          inset: -3%;
        }
        /* Seven symmetric cells keep the play button exactly centred while the
           favorite and volume controls sit at the outer edges. */
        .controls {
          display: grid;
          grid-template-columns: 1fr 1fr 1fr 1.4fr 1fr 1fr 1fr;
          justify-items: center;
          align-items: center;
          gap: 0;
          width: 100%;
          margin-top: 6px;
        }
        .controls .icon-btn--lg {
          font-size: 1.25rem;
        }
        .play {
          width: 64px;
          height: 64px;
          font-size: 1.7rem;
        }
        /* Long titles must not push the transport controls off a phone screen. */
        .title {
          font-size: clamp(1.3rem, 5.6vw, 2.1rem);
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }
        .artist {
          display: -webkit-box;
          -webkit-line-clamp: 1;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }
        .seek {
          margin-top: 2px;
        }
        .stage__state {
          display: none;
        }
      }
      /* Short phones: drop secondary detail so the transport stays above the fold. */
      @media (max-width: 900px) and (max-height: 760px) {
        .chips {
          display: none;
        }
      }
      @media (max-width: 360px) {
        /* Very narrow phones: keep the seven-cell transport from colliding. */
        .controls .icon-btn--lg {
          min-width: 40px;
        }
        .play {
          width: 56px;
          height: 56px;
          font-size: 1.45rem;
        }
      }
      .more__short {
        display: none;
      }
      @media (max-width: 900px) {
        /* One row on phones: short labels, and the idle sleep timer is icon-only. */
        .more {
          align-items: center;
        }
        .more .btn {
          min-height: 44px;
          min-width: 44px;
          white-space: nowrap;
        }
        .more__long {
          display: none;
        }
        .more__short {
          display: inline;
        }
        .lyrics-toggle__label {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip-path: inset(50%);
        }
        .sleep__label.is-idle {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip-path: inset(50%);
        }
      }
      .more {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 12px;
      }
    `,
  ],
})
export class NowPlayingViewComponent {
  protected readonly playback = inject(PlaybackStore);
  protected readonly navigation = inject(NavigationStore);
  protected readonly radio = inject(RadioStore);
  protected readonly library = inject(LibraryStore);
  protected readonly favorites = inject(FavoritesStore);
  protected readonly downloads = inject(DownloadsStore);
  protected readonly formatDuration = formatDuration;
  protected readonly formatLabel = formatLabel;
  protected readonly pluralize = pluralize;

  readonly openQueue = output<void>();
  readonly requestBack = output<void>();

  protected readonly dragging = signal(false);
  /** How far the screen follows a swipe-down that will minimize it. */
  protected readonly swipeOffset = signal(0);
  private swipeStart: { x: number; y: number; atTop: boolean } | null = null;
  protected readonly dragValue = signal(0);
  protected readonly volumeOpen = signal(false);
  protected readonly pulsing = signal(false);
  protected readonly accent = inject(ArtworkAccentStore);
  protected readonly sleepMenu = computed<MenuOption[]>(() => [
    ...SLEEP_OPTIONS.map((mode) => ({ value: String(mode), label: sleepLabel(mode) })),
    { value: 'off', label: 'Off' },
  ]);
  protected readonly sleepSelected = computed(() => {
    const mode = this.playback.sleep.mode();
    return mode === null ? 'off' : String(mode);
  });
  protected readonly sleepIndicator = computed(() => {
    const mode = this.playback.sleep.mode();
    if (mode === null) return 'Sleep timer';
    if (mode === 'end') return 'Sleep: end of track';
    return `Sleep ${formatDuration(this.playback.sleep.remainingMs() ?? mode * 60000)}`;
  });
  private readonly haptics = inject(HapticsService);
  protected readonly canLyrics = !isNativePlatform();
  protected readonly lyricsOpen = signal(false);
  protected readonly lyrics = signal<TrackLyrics | null>(null);
  protected readonly lyricsStatus = signal<'idle' | 'loading' | 'ready'>('idle');
  private readonly lyricsScroll = viewChild<ElementRef<HTMLElement>>('lyricsScroll');
  private lyricsRequest = 0;
  private manualScrollUntil = 0;
  protected readonly activeLine = computed(() => {
    const found = this.lyrics();
    if (!found || found.kind !== 'synced') return -1;
    return activeLyricIndex(found.lines, this.playback.positionMs());
  });
  protected readonly heartBursting = signal(false);
  protected readonly heartBubbles = signal<Array<{ dx: number; delay: number; size: number }>>([]);

  protected readonly displayPosition = computed(() =>
    this.dragging() ? this.dragValue() : this.playback.positionMs(),
  );
  protected readonly displayDuration = computed(() =>
    Math.max(1, this.playback.durationMs()),
  );
  protected readonly progressPercent = computed(() =>
    Math.min(100, (this.displayPosition() / this.displayDuration()) * 100),
  );
  protected readonly volumePercent = computed(() => this.playback.snapshot().volume * 100);
  protected readonly stateLabel = computed(() => {
    const state = this.playback.snapshot().state;
    if (state === 'buffering') return 'Buffering';
    if (state === 'waiting-network') return 'Reconnecting…';
    if (state === 'error') return 'Audio error';
    if (state === 'ended') return 'Ended';
    if (state === 'paused') return 'Paused';
    return this.playback.isPlaying() ? 'Playing' : 'Ready';
  });

  protected readonly favorite = computed(() => {
    const track = this.playback.track();
    return track ? this.favorites.isFavorite()(track.id) : false;
  });
  /** Only a remote Jellyfin item can be pinned; a local file is already here. */
  protected readonly canDownload = computed(() => {
    const track = this.playback.track();
    return (
      !!track &&
      this.downloads.supported &&
      (track.sourceKind === 'jellyfin' || track.sourceId === 'jellyfin')
    );
  });
  protected readonly isLocal = computed(() => {
    const track = this.playback.track();
    if (!track) return false;
    return (
      track.sourceKind === 'local' ||
      track.sourceKind === 'demo' ||
      (!track.sourceKind && track.sourceId === 'local')
    );
  });
  protected readonly downloaded = computed(() => {
    const track = this.playback.track();
    return track ? this.downloads.isDownloaded()(track.id) : false;
  });
  protected readonly downloading = computed(() => {
    const track = this.playback.track();
    return track ? this.downloads.isDownloading()(track.id) : false;
  });
  protected readonly downloadFraction = computed(() => {
    const track = this.playback.track();
    return track ? this.downloads.trackFraction()(track.id) : null;
  });
  protected readonly downloadLabel = computed(() => {
    if (this.downloaded()) return 'Saved offline';
    if (this.downloading()) {
      const fraction = this.downloadFraction();
      return fraction == null ? 'Downloading' : `Downloading ${Math.round(fraction * 100)}%`;
    }
    const track = this.playback.track();
    const state = track ? this.downloads.trackState()(track.id) : null;
    if (state === 'waiting') return 'Waiting for network';
    if (state === 'retrying') return 'Retrying';
    if (state === 'failed') return 'Retry download';
    return 'Download';
  });

  protected toggleFavorite(): void {
    const track = this.playback.track();
    if (!track) return;
    const wasFavorite = this.favorite();
    this.haptics.medium();
    this.favorites.toggle(track.id);
    if (wasFavorite || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    this.heartBursting.set(false);
    this.heartBubbles.set(
      Array.from({ length: 6 }, (_, i) => ({
        dx: Math.round(-30 + i * 12),
        delay: i * 35,
        size: 5 + (i % 3) * 3,
      })),
    );
    requestAnimationFrame(() => this.heartBursting.set(true));
    setTimeout(() => {
      this.heartBursting.set(false);
      this.heartBubbles.set([]);
    }, 900);
  }

  protected togglePlay(): void {
    this.haptics.light();
    void this.playback.toggle();
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    this.pulsing.set(true);
    setTimeout(() => this.pulsing.set(false), 1000);
  }

  protected toggleDownload(): void {
    const track = this.playback.track();
    if (!track) return;
    if (this.downloaded()) {
      void this.downloads.remove(track.id, track.title);
      return;
    }
    if (!this.downloading()) void this.downloads.download(track.id, track.title);
  }

  protected setSleep(value: string): void {
    this.playback.setSleepTimer(value === 'off' ? null : value === 'end' ? 'end' : (Number(value) as SleepMode));
  }

  protected minimize(): void {
    this.requestBack.emit();
  }

  /**
   * Swiping down from the top of the screen minimizes it, the same as the
   * Minimize button: back to the mini player and the screen the user came from.
   * Touch events are used because Android WebView cancels pointer events once it
   * takes over a vertical pan.
   */
  protected onSwipeStart(event: TouchEvent): void {
    const touch = event.touches[0];
    const target = event.target as HTMLElement | null;
    // Sliders and the volume popover keep their own vertical/horizontal drags.
    if (event.touches.length !== 1 || !touch || target?.closest('input, .range, .volume-pop')) {
      this.swipeStart = null;
      return;
    }
    const scroller = document.getElementById('main-content');
    this.swipeStart = { x: touch.clientX, y: touch.clientY, atTop: (scroller?.scrollTop ?? 0) <= 0 };
  }

  protected onSwipeMove(event: TouchEvent): void {
    const touch = event.touches[0];
    if (!this.swipeStart || !touch) return;
    this.swipeOffset.set(
      swipeDismissOffset(touch.clientX - this.swipeStart.x, touch.clientY - this.swipeStart.y, this.swipeStart.atTop),
    );
  }

  protected onSwipeEnd(event: TouchEvent): void {
    const start = this.swipeStart;
    const touch = event.changedTouches[0];
    this.swipeStart = null;
    this.swipeOffset.set(0);
    if (!start || !touch) return;
    if (isSwipeDismiss(touch.clientX - start.x, touch.clientY - start.y, start.atTop)) this.minimize();
  }

  protected onSwipeCancel(): void {
    this.swipeStart = null;
    this.swipeOffset.set(0);
  }

  @HostListener('document:keydown.escape')
  protected onEscape(): void {
    this.volumeOpen.set(false);
  }

  private readonly lyricsLoader = effect(() => {
    const open = this.lyricsOpen();
    const id = this.playback.track()?.id ?? null;
    if (!this.canLyrics) return;
    untracked(() => {
      const request = ++this.lyricsRequest;
      if (!open || !id) {
        this.lyricsStatus.set('idle');
        return;
      }
      this.lyrics.set(null);
      this.lyricsStatus.set('loading');
      bridge()
        .library.getLyrics(id)
        .then((result) => (result.ok ? result.value : null))
        .catch(() => null)
        .then((value) => {
          if (request !== this.lyricsRequest) return;
          this.lyrics.set(value);
          this.lyricsStatus.set('ready');
          this.manualScrollUntil = 0;
        });
    });
  });

  private readonly lyricsFollow = effect(() => {
    const index = this.activeLine();
    const scroller = this.lyricsScroll()?.nativeElement;
    if (!scroller || index < 0 || Date.now() < this.manualScrollUntil) return;
    const line = scroller.querySelector<HTMLElement>(`[data-line="${index}"]`);
    if (!line) return;
    const target = line.offsetTop - scroller.clientHeight / 2 + line.offsetHeight / 2;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    scroller.scrollTo({ top: Math.max(0, target), behavior: reduced ? 'auto' : 'smooth' });
  });

  /** A manual scroll pauses following the song for a few seconds. */
  protected noteManualScroll(): void {
    this.manualScrollUntil = Date.now() + 5000;
  }

  protected seekToLine(timeMs: number): void {
    this.manualScrollUntil = 0;
    void this.playback.seek(timeMs);
  }

  protected onSeekInput(event: Event): void {
    this.dragging.set(true);
    this.dragValue.set(Number((event.target as HTMLInputElement).value));
  }

  protected onSeekCommit(event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    this.dragging.set(false);
    void this.playback.seek(value);
  }

  protected onVolume(event: Event): void {
    void this.playback.setVolume(Number((event.target as HTMLInputElement).value));
  }
}
