import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { IconComponent } from './icon.component';
import { HapticsService } from '../core/haptics.service';

export interface MenuOption {
  value: string;
  label: string;
}

/**
 * A button that opens a radio-style popover menu (sleep timer, playback speed).
 * The popover is clamped inside the scrolling main region so it never slides
 * under the mini player or tab bar, and is fully keyboard operable: Arrow
 * keys, Home/End, Escape (returns focus), Tab (dismisses).
 */
@Component({
  selector: 'sc-menu-popover',
  standalone: true,
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      type="button"
      class="btn btn--quiet trigger"
      [class.is-active]="highlighted()"
      aria-haspopup="menu"
      [attr.aria-expanded]="open()"
      [attr.aria-label]="triggerLabel()"
      #trigger
      (click)="toggle()"
      (keydown.arrowdown)="openFromKey($event)"
    >
      <ng-content />
    </button>
    @if (open()) {
      <div class="backdrop" (click)="close(false)"></div>
      <div
        #menu
        class="menu"
        role="menu"
        [attr.aria-label]="menuLabel()"
        [style.left.px]="pos().left"
        [style.top.px]="pos().top"
        [style.max-height.px]="pos().maxHeight"
        (keydown)="onKey($event)"
      >
        @for (option of options(); track option.value) {
          <button
            type="button"
            role="menuitemradio"
            class="item"
            [attr.aria-checked]="selected() === option.value"
            (click)="choose(option.value)"
          >
            {{ option.label }}
            @if (selected() === option.value) { <sc-icon name="check" /> }
          </button>
        }
      </div>
    }
  `,
  styles: [
    `
      :host {
        position: relative;
        display: inline-block;
      }
      .trigger {
        min-height: 44px;
        min-width: 44px;
      }
      .trigger.is-active {
        color: var(--np-accent, var(--cyan));
        border-color: var(--np-glow, var(--line-strong));
      }
      .backdrop {
        position: fixed;
        inset: 0;
        z-index: 300;
      }
      .menu {
        position: absolute;
        z-index: 301;
        display: grid;
        gap: 2px;
        min-width: 200px;
        max-width: calc(100vw - 16px);
        overflow-y: auto;
        padding: 6px;
        border: 1px solid var(--line);
        border-radius: 12px;
        background: var(--menu-solid, #0b1224);
        box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
        visibility: hidden;
      }
      .menu.is-placed {
        visibility: visible;
      }
      .item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        min-height: 44px;
        padding: 8px 12px;
        border: 0;
        border-radius: 8px;
        background: none;
        color: var(--text);
        font: inherit;
        font-size: 0.9rem;
        text-align: left;
        cursor: pointer;
      }
      .item:hover,
      .item:focus-visible,
      .item[aria-checked='true'] {
        background: var(--menu-hover, color-mix(in srgb, var(--text) 12%, transparent));
      }
      @media (forced-colors: active) {
        .menu {
          border: 1px solid CanvasText;
          background: Canvas;
        }
        .item[aria-checked='true'] {
          background: Highlight;
          color: HighlightText;
          forced-color-adjust: none;
        }
        .item:focus-visible {
          outline: 2px solid Highlight;
        }
        .trigger.is-active {
          border-color: Highlight;
        }
      }
    `,
  ],
})
export class MenuPopoverComponent {
  readonly options = input.required<readonly MenuOption[]>();
  readonly selected = input<string | null>(null);
  readonly menuLabel = input.required<string>();
  readonly triggerLabel = input.required<string>();
  /** Accent the trigger (a timer is running, a non-default speed is set). */
  readonly highlighted = input(false);
  readonly chosen = output<string>();

  protected readonly open = signal(false);
  protected readonly pos = signal<{ left: number; top: number | null; maxHeight: number | null }>({
    left: 0,
    top: null,
    maxHeight: null,
  });
  private readonly trigger = viewChild<ElementRef<HTMLElement>>('trigger');
  private readonly menu = viewChild<ElementRef<HTMLElement>>('menu');
  private readonly injector = inject(Injector);
  private readonly haptics = inject(HapticsService);

  protected toggle(): void {
    if (this.open()) this.close(false);
    else this.openMenu();
  }

  protected openFromKey(event: Event): void {
    if (this.open()) return;
    event.preventDefault();
    this.openMenu();
  }

  private openMenu(): void {
    this.pos.set({ left: 0, top: null, maxHeight: null });
    this.open.set(true);
    afterNextRender(
      () => {
        this.place();
        const items = this.items();
        (items.find((el) => el.getAttribute('aria-checked') === 'true') ?? items[0])?.focus({
          preventScroll: true,
        });
      },
      { injector: this.injector },
    );
  }

  close(restoreFocus = true): void {
    this.open.set(false);
    if (restoreFocus) {
      queueMicrotask(() => this.trigger()?.nativeElement.focus({ preventScroll: true }));
    }
  }

  protected choose(value: string): void {
    this.haptics.selection();
    this.chosen.emit(value);
    this.close();
  }

  private items(): HTMLElement[] {
    return Array.from(
      this.menu()?.nativeElement.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [],
    );
  }

  /** Above the trigger when it fits, else below; aligned to the trigger's edge, never off screen. */
  private place(): void {
    const btn = this.trigger()?.nativeElement;
    const menu = this.menu()?.nativeElement;
    const anchor = btn?.parentElement;
    if (!btn || !menu || !anchor) return;
    const margin = 8;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight;
    const b = btn.getBoundingClientRect();
    const a = anchor.getBoundingClientRect();
    const w = menu.offsetWidth;
    const h = menu.scrollHeight + 2;
    let x = b.left;
    if (x + w > vw - margin) x = b.right - w;
    x = Math.max(margin, Math.min(x, vw - margin - w));
    const region = (btn.closest('#main-content, .main') as HTMLElement | null)?.getBoundingClientRect();
    const minY = Math.max(margin, region?.top ?? 0) + margin;
    const maxY = Math.min(vh - margin, region?.bottom ?? vh) - margin;
    let y: number;
    let maxHeight: number | null = null;
    if (h <= b.top - 8 - minY) y = b.top - 8 - h;
    else if (h <= maxY - (b.bottom + 8)) y = b.bottom + 8;
    else if (h <= maxY - minY) y = Math.max(minY, Math.min(b.top - h + b.height, maxY - h));
    else {
      maxHeight = maxY - minY;
      y = minY;
    }
    this.pos.set({ left: x - a.left, top: y - a.top, maxHeight });
    menu.classList.add('is-placed');
  }

  protected onKey(event: KeyboardEvent): void {
    const items = this.items();
    const i = items.indexOf(document.activeElement as HTMLElement);
    const focus = (n: number): void => {
      event.preventDefault();
      items[(n + items.length) % items.length]?.focus();
    };
    if (event.key === 'ArrowDown') focus(i + 1);
    else if (event.key === 'ArrowUp') focus(i - 1);
    else if (event.key === 'Home') focus(0);
    else if (event.key === 'End') focus(items.length - 1);
    else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close();
    } else if (event.key === 'Tab') this.close(false);
  }
}
