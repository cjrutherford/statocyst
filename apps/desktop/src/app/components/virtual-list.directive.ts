import {
  afterEveryRender,
  computed,
  Directive,
  effect,
  ElementRef,
  inject,
  input,
  type OnDestroy,
  signal,
  type AfterViewInit,
} from '@angular/core';

/**
 * Windowing for a long, uniform-row `<ul>` that scrolls inside the app's
 * main region. Rows must carry `data-vl-row`; at most one row (the one at
 * `expandedIndex`) may be taller than the rest. The host renders spacer
 * heights from `top()`/`bottom()` and the `[start, end)` slice from `range()`.
 * Nothing is windowed below THRESHOLD rows, and nothing is measured while
 * `active` is false (hidden views stay mounted).
 */
@Directive({
  selector: '[scVirtualList]',
  standalone: true,
  exportAs: 'scVirtualList',
})
export class VirtualListDirective implements AfterViewInit, OnDestroy {
  static readonly THRESHOLD = 60;
  private static readonly OVERSCAN = 8;
  private static readonly PROBE = 30;

  readonly count = input.required<number>();
  readonly expandedIndex = input(-1);
  readonly active = input(true);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private scrollParent: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private frame = 0;
  private readonly scrollTop = signal(0);
  private readonly viewportHeight = signal(800);
  private readonly metrics = signal<{ pitch: number; gap: number; top: number; extra: number } | null>(null);

  constructor() {
    effect(() => {
      if (!this.active()) this.metrics.set(null);
    });
    afterEveryRender(() => this.measure());
  }

  /** Rows to render, plus the spacer heights standing in for the rest. */
  readonly window = computed(() => {
    const total = this.count();
    if (total <= VirtualListDirective.THRESHOLD) return { start: 0, end: total, top: 0, bottom: 0 };
    const m = this.metrics();
    if (!m) return { start: 0, end: Math.min(total, VirtualListDirective.PROBE), top: 0, bottom: 0 };
    const over = VirtualListDirective.OVERSCAN;
    const exp = this.expandedIndex();
    const rel = this.scrollTop() - m.top;
    const adjusted =
      exp < 0
        ? rel
        : rel > (exp + 1) * m.pitch + m.extra
          ? rel - m.extra
          : Math.min(rel, (exp + 1) * m.pitch);
    const start = Math.min(Math.max(0, Math.floor(adjusted / m.pitch) - over), total - 1);
    const end = Math.min(total, start + Math.ceil(this.viewportHeight() / m.pitch) + over * 2);
    const topPx = start * m.pitch + (exp >= 0 && exp < start ? m.extra : 0);
    const bottomPx = (total - end) * m.pitch + (exp >= end ? m.extra : 0);
    // The grid gap already separates a spacer from its neighbouring row.
    return {
      start,
      end,
      top: start > 0 ? Math.max(0, topPx - m.gap) : 0,
      bottom: end < total ? Math.max(0, bottomPx - m.gap) : 0,
    };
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
    const list = this.host.nativeElement;
    if (!parent || !this.active() || this.count() <= VirtualListDirective.THRESHOLD) return;
    const rows = Array.from(list.querySelectorAll<HTMLElement>(':scope > [data-vl-row]'));
    const plain = rows.filter((row) => row.dataset['vlExpanded'] !== 'true');
    const first = plain[0];
    if (!first) return;
    const gap = Number.parseFloat(getComputedStyle(list).rowGap) || 0;
    const second = plain[1];
    const adjacent = second && second.previousElementSibling === first;
    const pitch = adjacent ? second.offsetTop - first.offsetTop : first.offsetHeight + gap;
    if (pitch <= 0) return;
    const expandedRow = rows.find((row) => row.dataset['vlExpanded'] === 'true');
    const prev = this.metrics();
    const extra = expandedRow ? Math.max(0, expandedRow.offsetHeight + gap - pitch) : (prev?.extra ?? 0);
    // Anchor on the list's own top edge; spacers live inside it so it never moves.
    const top = Math.round(list.getBoundingClientRect().top - parent.getBoundingClientRect().top + parent.scrollTop);
    if (
      prev &&
      Math.abs(prev.pitch - pitch) < 0.5 &&
      Math.abs(prev.top - top) < 1 &&
      Math.abs(prev.extra - extra) < 1
    ) {
      return;
    }
    this.metrics.set({ pitch, gap, top, extra });
  }
}
