import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { activeChapterIndex } from '@statocyst/podcast-core';
import type { PodcastTranscriptCue } from '@statocyst/contracts';
import { ArtworkComponent } from '../components/artwork.component';
import { IconComponent } from '../components/icon.component';
import { PodcastVideoStageComponent } from '../components/podcast-video-stage.component';
import { MenuPopoverComponent, type MenuOption } from '../components/menu-popover.component';
import { ArtworkAccentStore } from '../core/artwork-accent';
import { HapticsService } from '../core/haptics.service';
import { PodcastPlaybackStore } from '../core/podcast-playback.store';
import { PodcastExtrasStore } from '../core/podcast-extras.store';
import { SLEEP_OPTIONS, sleepLabel, type SleepMode } from '../core/sleep-timer';
import { formatDuration } from '../core/format';

/**
 * Full-screen player for the podcast context. The mini player opens this for
 * podcast tracks so the video stage, seek and episode controls have room;
 * music keeps its own Now Playing view.
 */
@Component({
  selector: 'sc-podcast-now-playing',
  standalone: true,
  imports: [ArtworkComponent, IconComponent, MenuPopoverComponent, PodcastVideoStageComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="view"
      aria-labelledby="podcast-now-heading"
      [style.--np-accent-d]="accent.accent()?.dark"
      [style.--np-accent-l]="accent.accent()?.light"
      [style.--np-glow-v]="accent.accent()?.glow"
      [style.--np-on-d]="accent.accent()?.onDark"
      [style.--np-on-l]="accent.accent()?.onLight"
      [class.has-accent]="!!accent.accent()"
    >
      <header class="view__head">
        <div>
          <p class="eyebrow">Now playing · Podcast</p>
          <h1 id="podcast-now-heading">{{ track()?.album || 'Podcast episode' }}</h1>
        </div>
        <div class="head-actions">
          <button type="button" class="btn btn--quiet" (click)="minimize()">
            <sc-icon name="down" /> Minimize
          </button>
          <button type="button" class="btn btn--quiet" (click)="openPodcasts.emit()">
            <sc-icon name="podcast" /> All podcasts
          </button>
        </div>
      </header>

      @if (track(); as track) {
        <sc-podcast-video-stage />

        <div class="episode" [class.episode--video]="hasVideo()">
          <div class="episode__art" [class.is-hidden]="hasVideo() && presentation() === 'video'">
            <sc-artwork [track]="track" size="hero" />
          </div>
          <div class="episode__body">
            @if (!(hasVideo() && presentation() === 'video')) {
              <p class="eyebrow">{{ track.artist }}</p>
              <h2>{{ track.title }}</h2>
            }
            @if (chapters().length > 0) {
              <div class="chapter-now">
                <button
                  type="button"
                  class="chapter-nav"
                  aria-label="Previous chapter"
                  title="Previous chapter"
                  (click)="previousChapter()"
                >
                  <sc-icon name="previous" />
                </button>
                <p class="chapter-now__title" aria-live="polite">
                  <span class="chapter-now__label">Chapter {{ Math.max(1, activeChapter() + 1) }} of {{ chapters().length }}</span>
                  {{ currentChapterTitle() }}
                </p>
                <button
                  type="button"
                  class="chapter-nav"
                  aria-label="Next chapter"
                  title="Next chapter"
                  [disabled]="activeChapter() >= chapters().length - 1"
                  (click)="nextChapter()"
                >
                  <sc-icon name="next" />
                </button>
              </div>
            }
            <div class="chips">
              @if (track.mediaForm === 'video') {
                <span class="chip">Video</span>
              }
              <span class="chip">Podcast</span>
              <span class="chip">{{ formatDuration(track.durationMs) }}</span>
              @if (queuePosition() > 0) {
                <span class="chip">
                  {{ queuePosition() }} of {{ queueLength() }} in queue
                </span>
              }
            </div>

            <div class="seek">
              <span class="time">{{ formatDuration(displayPosition()) }}</span>
              <div class="seek__track">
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
                @if (markers().length > 0) {
                  <span class="marks" aria-hidden="true">
                    @for (mark of markers(); track mark) {
                      <i [style.left.%]="mark"></i>
                    }
                  </span>
                }
              </div>
              <span class="time">{{ formatDuration(displayDuration()) }}</span>
            </div>

            <div class="controls">
              <button
                type="button"
                class="icon-btn skip"
                aria-label="Skip back 15 seconds"
                title="Skip back 15 seconds"
                (click)="skip(-15000)"
              >
                15
              </button>
              <button
                type="button"
                class="icon-btn"
                aria-label="Previous episode"
                (click)="playback.previous()"
              >
                <sc-icon name="previous" />
              </button>
              <button
                type="button"
                class="play"
                [attr.aria-label]="playing() ? 'Pause' : 'Play'"
                (click)="toggle()"
              >
                <sc-icon [name]="playing() ? 'pause' : 'play'" />
              </button>
              <button
                type="button"
                class="icon-btn"
                aria-label="Next episode"
                (click)="playback.next()"
              >
                <sc-icon name="next" />
              </button>
              <button
                type="button"
                class="icon-btn skip"
                aria-label="Skip forward 30 seconds"
                title="Skip forward 30 seconds"
                (click)="skip(30000)"
              >
                30
              </button>
            </div>
            <div class="extras">
              <sc-menu-popover
                menuLabel="Playback speed"
                [triggerLabel]="'Playback speed ' + rate() + ' times'"
                [options]="speedOptions"
                [selected]="rateKey()"
                [highlighted]="rate() !== 1"
                (chosen)="setSpeed($event)"
              >
                <span class="extras__text">{{ rate() }}×</span>
              </sc-menu-popover>
              <sc-menu-popover
                menuLabel="Sleep timer"
                [triggerLabel]="sleepIndicator()"
                [options]="sleepMenu()"
                [selected]="sleepSelected()"
                [highlighted]="playback.sleep.active()"
                (chosen)="setSleep($event)"
              >
                <sc-icon name="moon" />
                <span class="extras__text" [class.is-idle]="!playback.sleep.active()" aria-hidden="true">{{ sleepIndicator() }}</span>
              </sc-menu-popover>
              @if (hasChapters()) {
                <button
                  type="button"
                  class="btn btn--quiet extras__toggle"
                  [class.is-active]="panel() === 'chapters'"
                  [attr.aria-pressed]="panel() === 'chapters'"
                  (click)="togglePanel('chapters')"
                >
                  Chapters
                </button>
              }
              @if (hasTranscript()) {
                <button
                  type="button"
                  class="btn btn--quiet extras__toggle"
                  [class.is-active]="panel() === 'transcript'"
                  [attr.aria-pressed]="panel() === 'transcript'"
                  (click)="togglePanel('transcript')"
                >
                  Transcript
                </button>
              }
            </div>
            <p class="state">{{ stateLabel() }}</p>
          </div>
        </div>

        @if (panel() === 'chapters' && hasChapters()) {
          <section class="panel" aria-label="Chapters">
            <ol class="chapters" #chapterList>
              @for (chapter of chapters(); track $index; let i = $index) {
                <li>
                  <button
                    type="button"
                    class="chapter"
                    [class.is-active]="i === activeChapter()"
                    [attr.aria-current]="i === activeChapter() ? 'true' : null"
                    [attr.data-chapter]="i"
                    (click)="seekTo(chapter.startMs)"
                  >
                    <span class="chapter__time">{{ formatDuration(chapter.startMs) }}</span>
                    <span class="chapter__title">{{ chapter.title }}</span>
                  </button>
                </li>
              }
            </ol>
          </section>
        }

        @if (panel() === 'transcript' && hasTranscript()) {
          <section class="panel transcript" aria-label="Transcript">
            @if (extras.transcript(); as found) {
              @if (found.kind === 'synced') {
                <div class="transcript__bar">
                  <input
                    class="transcript__search"
                    type="search"
                    placeholder="Search transcript"
                    aria-label="Search transcript"
                    [value]="query()"
                    (input)="onQuery($event)"
                  />
                  @if (!following() && !query()) {
                    <button type="button" class="btn btn--quiet transcript__live" (click)="jumpToLive()">
                      Jump back to live
                    </button>
                  }
                </div>
                <div
                  class="transcript__scroll"
                  #transcriptScroll
                  tabindex="0"
                  (wheel)="pauseFollow()"
                  (touchmove)="pauseFollow()"
                  (keydown)="pauseFollow()"
                  (scroll)="onCueScroll($event)"
                >
                  @if (query()) {
                    <p class="transcript__note">
                      {{ matches().length }} {{ matches().length === 1 ? 'match' : 'matches' }}
                    </p>
                  }
                  <ol
                    class="transcript__cues"
                    [style.padding-top.px]="cueWindow().top"
                    [style.padding-bottom.px]="cueWindow().bottom"
                  >
                    @for (row of visibleCues(); track row.index) {
                      <li [style.height.px]="cueRowHeight">
                        <button
                          type="button"
                          class="cue"
                          [class.is-active]="row.index === activeCue()"
                          [attr.aria-current]="row.index === activeCue() ? 'true' : null"
                          [attr.data-cue]="row.index"
                          [attr.title]="row.cue.text"
                          (click)="seekToCue(row.cue)"
                        >
                          <span class="cue__time">{{ formatDuration(row.cue.startMs) }}</span>
                          <span class="cue__text">
                            @if (row.cue.speaker) { <strong>{{ row.cue.speaker }}: </strong> }{{ row.cue.text }}
                          </span>
                        </button>
                      </li>
                    }
                  </ol>
                </div>
              } @else {
                <p class="transcript__note">Unsynced transcript</p>
                <div class="transcript__scroll" tabindex="0">
                  <p class="transcript__plain">{{ found.text }}</p>
                </div>
              }
            } @else if (extras.transcriptStatus() === 'loading') {
              <p class="transcript__note">Loading transcript…</p>
            } @else {
              <p class="transcript__note">{{ extras.transcriptError() || 'No transcript for this episode.' }}</p>
            }
          </section>
        }

        @if (upNext().length > 0) {
          <section class="upnext" aria-labelledby="podcast-upnext-heading">
            <div class="section-head">
              <h2 id="podcast-upnext-heading">Coming up</h2>
              <span>{{ upNext().length }} queued</span>
            </div>
            <ul>
              @for (entry of upNext(); track entry.entryId) {
                <li>
                  <button type="button" class="upnext__item" (click)="playEntry(entry.entryId)">
                    <sc-artwork [track]="entry.track" size="sm" />
                    <span class="upnext__meta">
                      <span class="upnext__title">{{ entry.track.title }}</span>
                      <span class="upnext__artist">{{ entry.track.artist }}</span>
                    </span>
                    <span class="upnext__time">{{ formatDuration(entry.track.durationMs) }}</span>
                  </button>
                </li>
              }
            </ul>
          </section>
        }
      } @else {
        <div class="empty">
          <sc-icon name="wave" />
          <h2>No episode playing</h2>
          <p>Choose an episode from Podcasts to start listening or watching.</p>
        </div>
      }
    </section>
  `,
  styles: [
    `
      .view {
        --np-accent: var(--np-accent-d, var(--cyan));
        --np-glow: var(--np-glow-v, color-mix(in srgb, var(--cyan) 34%, transparent));
        display: grid;
        gap: clamp(18px, 2.4vw, 30px);
        padding: clamp(20px, 3vw, 40px);
        max-width: 980px;
        margin: 0 auto;
        animation: rise 380ms ease both;
        overflow-x: clip;
      }
      :host-context([data-resolved-theme='light']) .view {
        --np-accent: var(--np-accent-l, var(--cyan));
      }
      .view > *,
      .episode__body {
        min-width: 0;
      }
      .view__head {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        align-items: flex-end;
        gap: 16px;
      }
      .view__head h1 {
        margin: 2px 0 0;
        font-size: clamp(1.5rem, 4vw, 2.4rem);
      }
      .head-actions {
        display: flex;
        gap: 8px;
        flex-wrap: wrap;
      }
      .episode {
        display: grid;
        grid-template-columns: minmax(160px, 260px) minmax(0, 1fr);
        gap: clamp(18px, 3vw, 34px);
        align-items: center;
      }
      .episode--video {
        grid-template-columns: minmax(0, 1fr);
      }
      .episode__art {
        overflow: hidden;
        border-radius: var(--radius-lg);
        aspect-ratio: 1;
        background: var(--surface-2);
        box-shadow: var(--shadow);
      }
      .episode__art.is-hidden {
        display: none;
      }
      .episode__body h2 {
        margin: 4px 0 0;
        font-size: clamp(1.3rem, 3vw, 2rem);
        line-height: 1.15;
      }
      .chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin: 12px 0 18px;
      }
      .chip {
        padding: 5px 10px;
        border: 1px solid var(--line);
        border-radius: 999px;
        font-size: 0.66rem;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .seek {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: center;
        gap: 10px;
        margin: 8px 0 14px;
      }
      .time {
        color: var(--muted);
        font-size: 0.72rem;
        font-variant-numeric: tabular-nums;
      }
      .range {
        width: 100%;
        min-height: 44px;
        accent-color: var(--np-accent, var(--cyan));
      }
      .seek__track {
        position: relative;
        min-width: 0;
      }
      .marks {
        position: absolute;
        inset: 0 8px;
        pointer-events: none;
      }
      .marks i {
        position: absolute;
        top: 50%;
        width: 2px;
        height: 12px;
        margin: -6px 0 0 -1px;
        border-radius: 1px;
        background: var(--text);
        opacity: 0.55;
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
        display: flex;
        align-items: center;
        justify-content: center;
        gap: clamp(8px, 2vw, 18px);
        flex-wrap: wrap;
        margin: 10px 0 4px;
      }
      .icon-btn {
        min-width: 44px;
        height: 44px;
        border: 0;
        border-radius: 50%;
        background: transparent;
        color: var(--text);
        display: inline-grid;
        place-items: center;
        cursor: pointer;
      }
      .icon-btn:hover {
        background: var(--surface-2);
      }
      .skip {
        font-size: 0.7rem;
        font-weight: 700;
        border: 1px solid var(--line);
      }
      .play {
        width: 68px;
        height: 68px;
        border: 0;
        border-radius: 50%;
        background: linear-gradient(135deg, var(--cyan), var(--violet));
        color: #04101f;
        display: grid;
        place-items: center;
        cursor: pointer;
        box-shadow: 0 12px 28px color-mix(in srgb, var(--cyan) 22%, transparent);
      }
      .view.has-accent .play {
        background:
          radial-gradient(circle at 30% 22%, rgba(255, 255, 255, 0.24), transparent 42%),
          var(--np-accent);
        color: var(--np-on-d, #03121f);
        box-shadow: 0 12px 28px var(--np-glow);
      }
      :host-context([data-resolved-theme='light']) .view.has-accent .play {
        color: var(--np-on-l, #03121f);
      }
      .chapter-now {
        display: grid;
        grid-template-columns: 44px minmax(0, 1fr) 44px;
        align-items: center;
        gap: 6px;
        margin-top: 6px;
      }
      .chapter-now__title {
        margin: 0;
        min-width: 0;
        display: grid;
        font-weight: 600;
        font-size: 0.92rem;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .chapter-now__label {
        color: var(--muted);
        font-size: 0.66rem;
        font-weight: 500;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      .chapter-nav {
        width: 44px;
        height: 44px;
        border: 1px solid var(--line);
        border-radius: 50%;
        background: transparent;
        color: var(--text);
        display: grid;
        place-items: center;
        cursor: pointer;
      }
      .chapter-nav:disabled {
        opacity: 0.4;
        cursor: default;
      }
      .extras {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 8px;
        margin: 6px 0 2px;
      }
      .extras__toggle {
        min-height: 44px;
      }
      .extras__toggle.is-active {
        color: var(--np-accent, var(--cyan));
        border-color: var(--np-glow, var(--line-strong));
      }
      .panel {
        display: grid;
        gap: 10px;
        min-width: 0;
        border: 1px solid var(--line);
        border-radius: var(--radius-lg, 20px);
        background: var(--surface-2);
        padding: 12px;
      }
      .chapters {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: 2px;
        position: relative;
        max-height: min(46vh, 420px);
        overflow-y: auto;
        scrollbar-width: thin;
      }
      .chapter,
      .cue {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        gap: 12px;
        align-items: baseline;
        width: 100%;
        min-height: 44px;
        padding: 8px 10px;
        border: 0;
        border-radius: 10px;
        background: none;
        color: var(--muted);
        font: inherit;
        text-align: left;
        cursor: pointer;
      }
      .chapter:hover,
      .cue:hover {
        background: var(--surface-row-hover, color-mix(in srgb, var(--text) 8%, transparent));
        color: var(--text);
      }
      .chapter__time,
      .cue__time {
        font-size: 0.72rem;
        font-variant-numeric: tabular-nums;
        opacity: 0.8;
      }
      .chapter__title {
        overflow-wrap: anywhere;
      }
      .chapter.is-active,
      .cue.is-active {
        color: var(--np-accent, var(--cyan));
        font-weight: 700;
        background: color-mix(in srgb, var(--np-accent, var(--cyan)) 12%, transparent);
      }
      :host-context([data-resolved-theme='light']) .chapter.is-active,
      :host-context([data-resolved-theme='light']) .cue.is-active {
        color: color-mix(in srgb, var(--np-accent, var(--cyan)) 55%, #02131f);
      }
      .transcript__bar {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
      }
      .transcript__search {
        flex: 1 1 160px;
        min-width: 0;
        min-height: 44px;
        padding: 0 14px;
        border: 1px solid var(--line);
        border-radius: 999px;
        background: transparent;
        color: var(--text);
        font: inherit;
      }
      .transcript__live,
      .transcript__more {
        min-height: 44px;
      }
      .transcript__scroll {
        position: relative;
        height: min(52vh, 480px);
        overflow-y: auto;
        padding: 6px 4px 18vh;
        scrollbar-width: thin;
      }
      .transcript__cues {
        list-style: none;
        margin: 0;
        padding: 0;
        display: block;
      }
      .transcript__cues > li {
        box-sizing: border-box;
        padding-bottom: 2px;
      }
      /* Fixed-height rows keep the transcript windowable at any length; long cues clamp. */
      .transcript__cues .cue {
        height: 100%;
        min-height: 0;
        align-items: center;
        font-size: 0.95rem;
        line-height: 1.4;
      }
      .cue__text {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        overflow: hidden;
      }
      .cue.is-active {
        transform: none;
      }
      .cue__text strong {
        color: var(--text);
      }
      .transcript__note {
        margin: 0;
        color: var(--muted);
        font-size: 0.8rem;
      }
      .transcript__plain {
        margin: 0;
        white-space: pre-wrap;
        line-height: 1.6;
      }
      @media (prefers-reduced-motion: reduce) {
        .chapter,
        .cue {
          transition: none;
        }
      }
      @media (forced-colors: active) {
        .chapter.is-active,
        .cue.is-active {
          forced-color-adjust: none;
          background: Highlight;
          color: HighlightText;
        }
        .chapter:focus-visible,
        .cue:focus-visible,
        .chapter-nav:focus-visible,
        .icon-btn:focus-visible,
        .play:focus-visible {
          outline: 3px solid Highlight;
          outline-offset: 2px;
        }
        .play {
          forced-color-adjust: none;
          background: ButtonText;
          color: ButtonFace;
          border: 2px solid ButtonText;
        }
        .marks i {
          background: ButtonText;
          opacity: 1;
        }
        .panel,
        .chip {
          border-color: CanvasText;
        }
      }
      .state {
        text-align: center;
        color: var(--muted);
        font-size: 0.68rem;
        letter-spacing: 0.12em;
        text-transform: uppercase;
      }
      .upnext {
        display: grid;
        gap: 12px;
      }
      .section-head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 12px;
      }
      .section-head h2 {
        margin: 0;
        font-size: 1rem;
      }
      .section-head span {
        color: var(--muted);
        font-size: 0.7rem;
      }
      .upnext ul {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: 6px;
      }
      .upnext__item {
        width: 100%;
        display: grid;
        grid-template-columns: 44px minmax(0, 1fr) auto;
        align-items: center;
        gap: 12px;
        padding: 8px;
        border: 1px solid transparent;
        border-radius: var(--radius-md);
        background: transparent;
        color: inherit;
        text-align: left;
        cursor: pointer;
      }
      .upnext__item:hover {
        border-color: var(--line);
        background: var(--surface-2);
      }
      .upnext__meta {
        display: grid;
        min-width: 0;
      }
      .upnext__title {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 0.86rem;
      }
      .upnext__artist,
      .upnext__time {
        color: var(--muted);
        font-size: 0.72rem;
      }
      .empty {
        display: grid;
        justify-items: center;
        gap: 8px;
        padding: 48px 20px;
        text-align: center;
        color: var(--muted);
      }
      @keyframes rise {
        from {
          opacity: 0;
          transform: translateY(10px);
        }
        to {
          opacity: 1;
          transform: none;
        }
      }
      @media (max-width: 640px) {
        .view {
          padding-left: 16px;
          padding-right: 16px;
        }
        .view__head .btn {
          min-height: 44px;
        }
        .skip,
        .icon-btn {
          min-width: 44px;
          height: 44px;
        }
        .episode {
          grid-template-columns: minmax(0, 1fr);
        }
        .episode__art {
          max-width: 240px;
          margin: 0 auto;
        }
        .controls {
          gap: 4px;
        }
        .upnext__item {
          min-height: 44px;
        }
        .play {
          width: 60px;
          height: 60px;
        }
      }
    `,
  ],
})
export class PodcastNowPlayingComponent {
  protected readonly playback = inject(PodcastPlaybackStore);
  protected readonly extras = inject(PodcastExtrasStore);
  protected readonly accent = inject(ArtworkAccentStore);
  private readonly haptics = inject(HapticsService);
  /** False while another destination is shown; panels render nothing then. */
  readonly active = input(true);
  protected readonly Math = Math;
  readonly openPodcasts = output<void>();
  readonly requestBack = output<void>();

  protected readonly formatDuration = formatDuration;
  protected readonly dragging = signal(false);
  protected readonly dragValue = signal(0);

  protected readonly track = computed(() => this.playback.track());
  private readonly trackId = computed(() => this.track()?.id ?? null);
  protected readonly playing = computed(() => this.playback.isPlaying());
  protected readonly presentation = computed(() => this.playback.snapshot().presentation);
  protected readonly hasVideo = computed(
    () =>
      this.playback.snapshot().videoAvailable === true ||
      this.track()?.videoAvailable === true ||
      this.track()?.mediaForm === 'video',
  );
  protected readonly rate = computed(() => this.playback.snapshot().rate);
  protected readonly upNext = computed(() => this.playback.upNext());
  protected readonly queuePosition = computed(() => this.playback.currentIndex() + 1);
  protected readonly queueLength = computed(() => this.playback.queue().entries.length);
  protected readonly displayPosition = computed(() =>
    this.dragging() ? this.dragValue() : this.playback.positionMs(),
  );
  protected readonly displayDuration = computed(() =>
    Math.max(1, this.playback.durationMs()),
  );
  protected readonly progressPercent = computed(() =>
    Math.min(100, (this.displayPosition() / this.displayDuration()) * 100),
  );
  protected readonly stateLabel = computed(() => {
    const state = this.playback.snapshot().state;
    if (state === 'buffering') return 'Buffering';
    if (state === 'waiting-network') return 'Reconnecting…';
    if (state === 'error') return 'Playback error';
    if (state === 'ended') return 'Ended';
    if (state === 'paused') return 'Paused';
    return this.playing() ? 'Playing' : 'Ready';
  });

  protected readonly speedOptions: readonly MenuOption[] = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3].map(
    (value) => ({ value: String(value), label: `${value}×` }),
  );
  protected readonly rateKey = computed(() => {
    const current = this.rate();
    return this.speedOptions.find((o) => Math.abs(Number(o.value) - current) < 0.01)?.value ?? null;
  });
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
    if (mode === 'end') return 'Sleep: end of episode';
    return `Sleep ${formatDuration(this.playback.sleep.remainingMs() ?? mode * 60000)}`;
  });

  // Chapters ------------------------------------------------------------
  protected readonly chapters = computed(() => this.extras.chapters());
  protected readonly hasChapters = computed(() => this.chapters().length > 0);
  protected readonly activeChapter = computed(() =>
    activeChapterIndex(this.chapters(), this.playback.positionMs()),
  );
  protected readonly currentChapterTitle = computed(
    () => this.chapters()[this.activeChapter()]?.title ?? this.chapters()[0]?.title ?? '',
  );
  protected readonly markers = computed(() => {
    const duration = this.playback.durationMs();
    if (duration <= 0) return [];
    return this.chapters()
      .filter((chapter) => chapter.startMs > 0 && chapter.startMs < duration)
      .map((chapter) => (chapter.startMs / duration) * 100);
  });

  // Transcript ----------------------------------------------------------
  private readonly panelChoice = signal<'chapters' | 'transcript' | 'none' | null>(null);
  protected readonly hasTranscript = computed(() => this.extras.transcript() !== null);
  protected readonly panel = computed<'chapters' | 'transcript' | 'none'>(() => {
    if (!this.active()) return 'none';
    const choice = this.panelChoice();
    if (choice === 'chapters' && this.hasChapters()) return 'chapters';
    if (choice === 'transcript' && this.hasTranscript()) return 'transcript';
    if (choice === 'none') return 'none';
    return this.hasChapters() ? 'chapters' : this.hasTranscript() ? 'transcript' : 'none';
  });
  protected readonly query = signal('');
  protected readonly following = signal(true);
  /** Fixed row height (px); text clamps to two lines so the list can be windowed exactly. */
  protected readonly cueRowHeight = 64;
  private static readonly CUE_OVERSCAN = 6;
  private static readonly CUE_LIST_INSET = 6;
  private readonly cueScrollTop = signal(0);
  private readonly cueViewport = signal(480);
  private readonly transcriptScroll = viewChild<ElementRef<HTMLElement>>('transcriptScroll');
  private readonly chapterList = viewChild<ElementRef<HTMLElement>>('chapterList');
  private readonly cues = computed<PodcastTranscriptCue[]>(() => {
    const found = this.extras.transcript();
    return found?.kind === 'synced' ? found.cues : [];
  });
  protected readonly activeCue = computed(() => {
    const cues = this.cues();
    const position = this.playback.positionMs();
    let low = 0;
    let high = cues.length - 1;
    let found = -1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (cues[mid].startMs <= position) {
        found = mid;
        low = mid + 1;
      } else high = mid - 1;
    }
    // A cue that ended before a long silence is no longer "current".
    const cue = found >= 0 ? cues[found] : null;
    return cue && cue.endMs !== null && position > cue.endMs + 4000 ? -1 : found;
  });
  protected readonly matches = computed(() => {
    const needle = this.query().trim().toLowerCase();
    if (!needle) return [];
    const out: number[] = [];
    const cues = this.cues();
    for (let index = 0; index < cues.length; index++) {
      const cue = cues[index];
      if (cue.text.toLowerCase().includes(needle) || cue.speaker?.toLowerCase().includes(needle)) out.push(index);
    }
    return out;
  });
  private readonly cueCount = computed(() => (this.query().trim() ? this.matches().length : this.cues().length));
  protected readonly cueWindow = computed(() => {
    const total = this.cueCount();
    const row = this.cueRowHeight;
    const over = PodcastNowPlayingComponent.CUE_OVERSCAN;
    const first = Math.floor((this.cueScrollTop() - PodcastNowPlayingComponent.CUE_LIST_INSET) / row);
    const start = Math.min(Math.max(0, first - over), Math.max(0, total - 1));
    const end = Math.min(total, Math.max(start, first) + Math.ceil(this.cueViewport() / row) + over * 2);
    return { start, end, top: start * row, bottom: Math.max(0, total - end) * row };
  });
  protected readonly visibleCues = computed(() => {
    const { start, end } = this.cueWindow();
    const cues = this.cues();
    const out: Array<{ index: number; cue: PodcastTranscriptCue }> = [];
    if (this.query().trim()) {
      const matches = this.matches();
      for (let i = start; i < end; i++) out.push({ index: matches[i], cue: cues[matches[i]] });
    } else {
      for (let i = start; i < end; i++) out.push({ index: i, cue: cues[i] });
    }
    return out;
  });

  constructor() {
    void this.playback.init();

    // Load chapters/transcript only while this view is the visible destination.
    effect(() => {
      const id = this.trackId();
      const active = this.active();
      untracked(() => {
        this.extras.load(active && id ? id : null);
      });
    });
    effect(() => {
      this.trackId();
      untracked(() => {
        this.panelChoice.set(null);
        this.query.set('');
        this.following.set(true);
        this.cueScrollTop.set(0);
      });
    });
    // A new search starts from the top of its result list.
    effect(() => {
      this.query();
      untracked(() => {
        this.cueScrollTop.set(0);
        const scroller = this.transcriptScroll()?.nativeElement;
        if (scroller) scroller.scrollTop = 0;
      });
    });
    // Track the scroller's visible height.
    effect((onCleanup) => {
      const scroller = this.transcriptScroll()?.nativeElement;
      if (!scroller || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(() => this.cueViewport.set(scroller.clientHeight || 480));
      observer.observe(scroller);
      onCleanup(() => observer.disconnect());
    });
    afterRenderEffect(() => {
      const index = this.activeCue();
      const following = this.following();
      const scroller = this.transcriptScroll()?.nativeElement;
      if (!scroller || index < 0 || !following || this.query().trim()) return;
      const center =
        PodcastNowPlayingComponent.CUE_LIST_INSET + index * this.cueRowHeight + this.cueRowHeight / 2;
      const target = center - scroller.clientHeight / 2;
      // Reaching a cue far away is instant; only nearby moves animate.
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
      const near = Math.abs(target - scroller.scrollTop) < scroller.clientHeight * 2;
      scroller.scrollTo({ top: Math.max(0, target), behavior: reduced || !near ? 'auto' : 'smooth' });
    });
    afterRenderEffect(() => {
      const index = this.activeChapter();
      const list = this.chapterList()?.nativeElement;
      const row = list?.querySelector<HTMLElement>(`[data-chapter="${index}"]`);
      if (!list || !row) return;
      // Scroll only the chapter list's own scroller, never the page.
      const top = row.offsetTop;
      if (top < list.scrollTop || top + row.offsetHeight > list.scrollTop + list.clientHeight) {
        list.scrollTop = Math.max(0, top - list.clientHeight / 2 + row.offsetHeight / 2);
      }
    });
  }

  protected togglePanel(which: 'chapters' | 'transcript'): void {
    this.panelChoice.set(this.panel() === which ? 'none' : which);
  }

  protected seekTo(positionMs: number): void {
    this.haptics.selection();
    void this.playback.seek(positionMs);
  }

  protected seekToCue(cue: PodcastTranscriptCue): void {
    this.following.set(true);
    this.seekTo(cue.startMs);
  }

  protected previousChapter(): void {
    const chapters = this.chapters();
    const index = this.activeChapter();
    const current = chapters[index];
    if (current && this.playback.positionMs() - current.startMs > 3000) this.seekTo(current.startMs);
    else this.seekTo(chapters[Math.max(0, index - 1)]?.startMs ?? 0);
  }

  protected nextChapter(): void {
    const next = this.chapters()[this.activeChapter() + 1];
    if (next) this.seekTo(next.startMs);
  }

  protected pauseFollow(): void {
    this.following.set(false);
  }

  protected jumpToLive(): void {
    this.following.set(true);
  }

  protected onCueScroll(event: Event): void {
    const scroller = event.target as HTMLElement;
    this.cueScrollTop.set(scroller.scrollTop);
    this.cueViewport.set(scroller.clientHeight || 480);
  }

  protected onQuery(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
  }

  protected setSpeed(value: string): void {
    void this.playback.setRate(Number(value));
  }

  protected setSleep(value: string): void {
    this.playback.setSleepTimer(value === 'off' ? null : value === 'end' ? 'end' : (Number(value) as SleepMode));
  }

  protected minimize(): void {
    this.requestBack.emit();
  }

  protected toggle(): void {
    this.haptics.light();
    void this.playback.toggle();
  }

  protected skip(deltaMs: number): void {
    void this.playback.seekBy(deltaMs);
  }

  protected playEntry(entryId: string): void {
    void this.playback.command({ type: 'playEntry', entryId });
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
}
