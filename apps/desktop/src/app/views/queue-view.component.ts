import {
  afterEveryRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  OnDestroy,
  AfterViewInit,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { ArtworkComponent } from '../components/artwork.component';
import { IconComponent } from '../components/icon.component';
import { PlaybackStore } from '../core/playback.store';
import { NavigationStore } from '../core/navigation.store';
import { DialogService } from '../core/dialog.service';
import { shuffledPlayOrder } from '../core/up-next';
import { formatDuration, formatLongDuration, pluralize } from '../core/format';

@Component({
  selector: 'sc-queue-view',
  standalone: true,
  imports: [ArtworkComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="view" aria-labelledby="queue-heading">
      <header class="view__head">
        <div>
          @if (navigation.openedFromNow()) {
            <button type="button" class="btn btn--quiet" aria-label="Back" (click)="goBack.emit()">← Back</button>
          }
          <p class="eyebrow">Session queue</p>
          <h1 id="queue-heading">Queue</h1>
          <p class="lede">
            Your play queue. It is restored when you reopen the app.
          </p>
        </div>
        <div class="actions">
          <button
            type="button"
            class="btn"
            [class.is-active]="playback.snapshot().shuffle"
            [attr.aria-pressed]="playback.snapshot().shuffle"
            (click)="playback.toggleShuffle()"
          >
            <sc-icon name="shuffle" /> Shuffle {{ playback.snapshot().shuffle ? 'on' : 'off' }}
          </button>
          <button
            type="button"
            class="btn"
            [class.is-active]="playback.snapshot().repeat !== 'off'"
            (click)="playback.cycleRepeat()"
          >
            <sc-icon [name]="playback.snapshot().repeat === 'one' ? 'repeat-one' : 'repeat'" />
            Repeat {{ playback.snapshot().repeat }}
          </button>
          <button
            type="button"
            class="btn btn--danger"
            [disabled]="playback.queue().entries.length === 0"
            (click)="clear()"
          >
            <sc-icon name="close" /> Clear
          </button>
        </div>
      </header>

      <div class="summary">
        <span>{{ pluralize(playback.queue().entries.length, 'track') }}</span>
        <span class="dot">·</span>
        <span>{{ formatLongDuration(playback.totalDurationMs()) }}</span>
        @if (playback.snapshot().currentEntryId) {
          <span class="dot">·</span>
          <span>{{ playback.currentIndex() + 1 }} current</span>
        }
        @if (playback.snapshot().shuffle) {
          <span class="dot">·</span>
          <span class="shuffled-label">Shuffled order</span>
        }
      </div>

      @if (!active()) {
        <!-- Hidden views stay mounted; render no rows until the queue is the active destination. -->
      } @else if (rows().length === 0) {
        <div class="empty">
          <sc-icon name="queue" />
          <h2>The queue is empty</h2>
          <p>Add tracks from the library, or play one to start a new queue.</p>
          <button type="button" class="btn btn--primary" (click)="openLibrary.emit()">
            <sc-icon name="library" /> Browse library
          </button>
        </div>
      } @else {
        <ol
          #list
          class="queue"
          aria-label="Playback queue"
          [style.padding-top.px]="win().top"
          [style.padding-bottom.px]="win().bottom"
          (focusin)="onFocusIn($event)"
          (focusout)="focusIndex.set(-1)"
        >
          @for (entry of win().items; track entry.entryId; let index = $index) {
            <li
              class="queue__item"
              [class.is-current]="playback.queue().currentEntryId === entry.entryId"
              [class.is-missing]="entry.track.missing"
            >
              <span class="queue__index">
                @if (
                  playback.queue().currentEntryId === entry.entryId && playback.isPlaying()
                ) {
                  <span class="equalizer" aria-label="Playing">
                    <i></i><i></i><i></i>
                  </span>
                } @else {
                  {{ win().start + index + 1 }}
                }
              </span>

              <button
                type="button"
                class="queue__main"
                [attr.aria-label]="'Play ' + entry.track.title"
                (click)="playback.playEntry(entry.entryId)"
              >
                <sc-artwork [track]="entry.track" size="sm" />
                <span class="queue__text">
                  <span class="queue__title">{{ entry.track.title }}</span>
                  <span class="queue__artist">{{ entry.track.artist }} · {{ entry.track.album }}</span>
                </span>
              </button>

              <span class="queue__time">{{ formatDuration(entry.track.durationMs) }}</span>

              <div class="queue__actions">
                <button
                  type="button"
                  class="icon-btn"
                  [disabled]="win().start + index === 0"
                  [style.display]="shuffledOrder() ? 'none' : null"
                  [attr.aria-label]="'Move ' + entry.track.title + ' up'"
                  title="Move up"
                  (click)="move(entry.entryId, win().start + index, -1)"
                >
                  <sc-icon name="up" />
                </button>
                <button
                  type="button"
                  class="icon-btn"
                  [disabled]="win().start + index === rows().length - 1"
                  [style.display]="shuffledOrder() ? 'none' : null"
                  [attr.aria-label]="'Move ' + entry.track.title + ' down'"
                  title="Move down"
                  (click)="move(entry.entryId, win().start + index, 1)"
                >
                  <sc-icon name="down" />
                </button>
                <button
                  type="button"
                  class="icon-btn icon-btn--danger"
                  [attr.aria-label]="'Remove ' + entry.track.title + ' from queue'"
                  title="Remove from queue"
                  (click)="playback.removeEntry(entry.entryId)"
                >
                  <sc-icon name="close" />
                </button>
              </div>
            </li>
          }
        </ol>
      }
    </section>
  `,
  styles: [
    `
      .view {
        display: grid;
        gap: clamp(16px, 2vw, 24px);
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
      .actions {
        display: flex;
        gap: 8px;
        flex-wrap: wrap;
      }
      .summary {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px 8px;
        white-space: nowrap;
        font-size: 0.76rem;
        color: var(--muted);
        letter-spacing: 0.04em;
      }
      .shuffled-label {
        color: var(--cyan);
      }
      .dot {
        opacity: 0.5;
      }
      .empty {
        display: grid;
        justify-items: center;
        gap: 10px;
        text-align: center;
        padding: clamp(40px, 7vw, 84px) 20px;
        border: 1px dashed var(--line);
        border-radius: var(--radius);
        color: var(--muted);
        font-size: 2.2rem;
      }
      .empty h2 {
        margin: 4px 0 0;
        font-size: 1.4rem;
        color: var(--text);
      }
      .empty p {
        margin: 0 0 8px;
        font-size: 0.9rem;
        max-width: 42ch;
      }
      .queue {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: 6px;
      }
      .queue__item {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 8px 12px;
        border-radius: 14px;
        border: 1px solid transparent;
        background: var(--surface-3);
        transition: border-color 140ms ease, background 140ms ease;
      }
      .queue__item:hover {
        border-color: var(--line);
        background: var(--surface-2);
      }
      .queue__item.is-current {
        border-color: color-mix(in srgb, var(--cyan) 34%, transparent);
        background: linear-gradient(90deg, color-mix(in srgb, var(--cyan) 12%, transparent), var(--surface-2));
      }
      .queue__item.is-missing .queue__title {
        color: var(--muted);
        text-decoration: line-through;
        text-decoration-color: rgba(255, 107, 138, 0.5);
      }
      .queue__index {
        width: 24px;
        text-align: center;
        color: var(--muted);
        font-size: 0.72rem;
        font-variant-numeric: tabular-nums;
      }
      .queue__main {
        flex: 1;
        display: flex;
        align-items: center;
        gap: 12px;
        background: none;
        border: 0;
        padding: 0;
        color: inherit;
        text-align: left;
        cursor: pointer;
        min-width: 0;
      }
      .queue__text {
        display: grid;
        gap: 2px;
        min-width: 0;
      }
      .queue__title {
        font-weight: 600;
        font-size: 0.88rem;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .queue__artist {
        color: var(--muted);
        font-size: 0.72rem;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .queue__time {
        font-size: 0.74rem;
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      .queue__actions {
        display: flex;
        gap: 2px;
      }
      .icon-btn--danger:hover {
        color: var(--danger);
        background: color-mix(in srgb, var(--danger) 12%, transparent);
      }
      .equalizer {
        display: inline-flex;
        align-items: flex-end;
        gap: 2px;
        height: 14px;
        margin-left: -3px;
      }
      .equalizer i {
        width: 3px;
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
          height: 4px;
        }
        50% {
          height: 13px;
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
      @media (max-width: 640px) {
        /* One line per row: controls stay inline at the right as compact icon buttons. */
        .queue__item {
          gap: 8px;
          padding: 6px 8px;
        }
        .queue__index {
          width: 18px;
        }
        .queue__main {
          gap: 10px;
        }
        .queue__actions {
          flex: none;
          gap: 0;
        }
        .queue__actions .icon-btn {
          width: 32px;
          height: 32px;
          min-width: 32px;
          padding: 0;
        }
        .queue__time {
          display: none;
        }
      }
      :host-context([data-density='compact']) .queue {
        gap: 3px;
      }
      :host-context([data-density='compact']) .queue__item {
        padding: 4px 10px;
        border-radius: 10px;
      }
    `,
  ],
})
export class QueueViewComponent implements AfterViewInit, OnDestroy {
  private static readonly THRESHOLD = 60;
  private static readonly OVERSCAN = 8;
  private static readonly PROBE = 30;

  /** False while another destination is shown; the rows are then not rendered at all. */
  readonly active = input(true);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly list = viewChild<ElementRef<HTMLOListElement>>('list');
  private scrollParent: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private frame = 0;
  private readonly scrollTop = signal(0);
  private readonly viewportHeight = signal(800);
  private readonly metrics = signal<{ rowH: number; top: number } | null>(null);
  protected readonly focusIndex = signal(-1);

  /** Real play order while shuffled; null when the stored order is what plays. */
  protected readonly shuffledOrder = computed(() => shuffledPlayOrder(this.playback.queue()) !== null);
  protected readonly rows = computed(
    () => shuffledPlayOrder(this.playback.queue()) ?? this.playback.queue().entries,
  );

  protected readonly win = computed(() => {
    const entries = this.rows();
    const total = entries.length;
    if (total <= QueueViewComponent.THRESHOLD) return { items: entries, start: 0, top: 0, bottom: 0 };
    const m = this.metrics();
    if (!m) return { items: entries.slice(0, QueueViewComponent.PROBE), start: 0, top: 0, bottom: 0 };
    const over = QueueViewComponent.OVERSCAN;
    let start = Math.max(0, Math.floor((this.scrollTop() - m.top) / m.rowH) - over);
    let end = Math.min(total, start + Math.ceil(this.viewportHeight() / m.rowH) + over * 2);
    // A focused row must never be recycled away.
    const f = this.focusIndex();
    if (f >= 0 && f < total) {
      start = Math.min(start, f);
      end = Math.max(end, f + 1);
    }
    start = Math.min(start, total - 1);
    return {
      items: entries.slice(start, end),
      start,
      top: start * m.rowH,
      bottom: (total - end) * m.rowH,
    };
  });

  constructor() {
    effect(() => {
      // Metrics belong to a rendered list; drop them whenever the list goes away.
      if (!this.active()) this.metrics.set(null);
    });
    afterEveryRender(() => this.measure());
  }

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
    const list = this.list()?.nativeElement;
    const row = list?.firstElementChild as HTMLElement | null | undefined;
    if (!parent || !list || !row) return;
    const gap = parseFloat(getComputedStyle(list).rowGap) || 0;
    const rowH = row.offsetHeight + gap;
    if (rowH <= gap) return;
    const top = Math.round(list.getBoundingClientRect().top - parent.getBoundingClientRect().top + parent.scrollTop);
    const prev = this.metrics();
    if (prev && Math.abs(prev.rowH - rowH) < 0.5 && Math.abs(prev.top - top) < 1) return;
    this.metrics.set({ rowH, top });
  }

  protected onFocusIn(event: FocusEvent): void {
    const li = (event.target as HTMLElement).closest('li');
    const list = this.list()?.nativeElement;
    if (!li || !list) return;
    this.focusIndex.set(this.win().start + Array.prototype.indexOf.call(list.children, li));
  }

  protected readonly playback = inject(PlaybackStore);
  protected readonly navigation = inject(NavigationStore);
  private readonly dialogs = inject(DialogService);
  protected readonly formatDuration = formatDuration;
  protected readonly formatLongDuration = formatLongDuration;
  protected readonly pluralize = pluralize;

  readonly openLibrary = output<void>();
  readonly goBack = output<void>();

  protected move(entryId: string, index: number, delta: number): void {
    const target = index + delta;
    // Reordering is disabled while shuffled: the list shows play order, not stored order.
    if (this.shuffledOrder()) return;
    if (target < 0 || target >= this.playback.queue().entries.length) return;
    void this.playback.moveEntry(entryId, target);
  }

  protected async clear(): Promise<void> {
    if (this.playback.queue().entries.length === 0) return;
    if (
      await this.dialogs.confirm({
        title: 'Clear the queue?',
        message: 'Playback will stop.',
        confirmLabel: 'Clear queue',
        danger: true,
      })
    ) {
      void this.playback.clearQueue();
    }
  }
}
