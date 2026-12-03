import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  HostListener,
  Injector,
  afterNextRender,
  afterRenderEffect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { DialogService } from '../core/dialog.service';
import { SHORTCUTS } from '../core/shortcuts';

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

@Component({
  selector: 'sc-dialog-host',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (dialogs.active(); as dialog) {
      <div class="scrim" (mousedown)="onScrim($event)">
        <div
          #panel
          class="sc-dialog"
          role="dialog"
          aria-modal="true"
          [attr.aria-labelledby]="'sc-dialog-title'"
          [attr.aria-describedby]="dialog.kind !== 'prompt' && dialog.message ? 'sc-dialog-message' : null"
        >
          <form (submit)="submit($event)">
            <h2 id="sc-dialog-title" class="sc-dialog__title">{{ dialog.title }}</h2>
            @if (dialog.kind === 'prompt') {
              <label class="sc-dialog__label" for="sc-dialog-input">{{ dialog.label ?? dialog.title }}</label>
              <input
                #field
                id="sc-dialog-input"
                class="sc-dialog__input"
                type="text"
                autocomplete="off"
                [placeholder]="dialog.placeholder ?? ''"
                [value]="text()"
                (input)="text.set($any($event.target).value)"
              />
            } @else if (dialog.kind === 'choice') {
              @if (dialog.message) {
                <p id="sc-dialog-message" class="sc-dialog__message">{{ dialog.message }}</p>
              }
              <div class="sc-dialog__choices" role="radiogroup" [attr.aria-label]="dialog.title">
                @for (choice of dialog.choices; track choice.value) {
                  <label class="sc-dialog__choice">
                    <input type="radio" name="sc-dialog-choice" [value]="choice.value" [checked]="text() === choice.value" (change)="text.set(choice.value)" />
                    <span>{{ choice.label }}</span>
                  </label>
                }
              </div>
            } @else if (dialog.kind === 'shortcuts') {
              <dl class="sc-dialog__keys">
                @for (shortcut of shortcuts; track shortcut.label) {
                  <div>
                    <dt>
                      @for (key of shortcut.keys; track key; let i = $index) {
                        @if (i > 0 && shortcut.separator) { <span>{{ shortcut.separator }}</span> }
                        <kbd>{{ key }}</kbd>
                      }
                    </dt>
                    <dd>{{ shortcut.label }}</dd>
                  </div>
                }
              </dl>
            } @else if (dialog.message) {
              <p id="sc-dialog-message" class="sc-dialog__message">{{ dialog.message }}</p>
            }
            <div class="sc-dialog__actions">
              @if (dialog.kind !== 'alert' && dialog.kind !== 'shortcuts') {
                <button type="button" class="btn btn--quiet" data-cancel (click)="cancel()">
                  {{ dialog.kind === 'confirm' ? (dialog.cancelLabel ?? 'Cancel') : 'Cancel' }}
                </button>
              }
              <button
                type="submit"
                class="btn"
                [class.btn--primary]="!(dialog.kind === 'confirm' && dialog.danger)"
                [class.btn--danger]="dialog.kind === 'confirm' && dialog.danger"
                data-confirm
              >
                {{ confirmLabel() }}
              </button>
            </div>
          </form>
        </div>
      </div>
    }
  `,
  styles: [
    `
      .scrim {
        position: fixed;
        inset: 0;
        z-index: 1000;
        display: grid;
        place-items: center;
        padding: 16px;
        background: rgba(2, 6, 14, 0.62);
        backdrop-filter: blur(6px);
      }
      .sc-dialog {
        width: min(440px, 100%);
        max-height: 100%;
        overflow: auto;
        padding: 20px;
        border-radius: var(--radius);
        border: 1px solid var(--line-strong);
        background: var(--panel-strong);
        color: var(--text);
        box-shadow: var(--shadow);
      }
      form {
        display: grid;
        gap: 12px;
      }
      .sc-dialog__title {
        margin: 0;
        font-size: 1.1rem;
      }
      .sc-dialog__message {
        margin: 0;
        color: var(--muted);
        font-size: 0.9rem;
        line-height: 1.5;
      }
      .sc-dialog__keys {
        display: grid;
        gap: 6px;
        margin: 0;
      }
      .sc-dialog__keys > div {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 6px 0;
        border-bottom: 1px solid var(--line);
      }
      .sc-dialog__keys dt {
        display: flex;
        align-items: center;
        gap: 4px;
        flex: none;
        color: var(--muted);
      }
      .sc-dialog__keys dd {
        margin: 0;
        text-align: right;
        font-size: 0.9rem;
      }
      .sc-dialog__keys kbd {
        min-width: 26px;
        padding: 2px 8px;
        text-align: center;
        border-radius: 6px;
        border: 1px solid var(--line-strong);
        background: var(--surface-1);
        color: var(--text);
        font: 600 0.8rem/1.4 inherit;
      }
      .sc-dialog__choices {
        display: grid;
        gap: 6px;
      }
      .sc-dialog__choice {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 10px;
        border-radius: var(--radius-sm);
        border: 1px solid var(--line);
        cursor: pointer;
      }
      .sc-dialog__choice:has(input:checked) {
        border-color: var(--cyan);
      }
      .sc-dialog__label {
        color: var(--muted);
        font-size: 0.78rem;
        letter-spacing: 0.04em;
      }
      .sc-dialog__input {
        width: 100%;
        padding: 10px 12px;
        border-radius: var(--radius-sm);
        border: 1px solid var(--line-strong);
        background: var(--surface-1);
        color: var(--text);
        font: inherit;
      }
      .sc-dialog__input:focus {
        outline: none;
        border-color: var(--cyan);
        box-shadow: 0 0 0 3px var(--focus);
      }
      .sc-dialog__actions {
        display: flex;
        justify-content: flex-end;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 4px;
      }
      @media (forced-colors: active) {
        .sc-dialog {
          border: 2px solid CanvasText;
        }
        .sc-dialog__input:focus {
          outline: 3px solid Highlight;
        }
      }
    `,
  ],
})
export class DialogHostComponent {
  protected readonly dialogs = inject(DialogService);
  protected readonly text = signal('');
  protected readonly shortcuts = SHORTCUTS;
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');
  private readonly injector = inject(Injector);
  private returnFocus: HTMLElement | null = null;
  private shownFor: unknown = null;

  protected readonly confirmLabel = () => {
    const dialog = this.dialogs.active();
    if (!dialog) return '';
    if (dialog.kind === 'alert') return dialog.okLabel ?? 'OK';
    if (dialog.kind === 'shortcuts') return 'Close';
    return dialog.confirmLabel ?? (dialog.kind === 'prompt' ? 'Save' : 'Confirm');
  };

  constructor() {
    afterRenderEffect(() => {
      const dialog = this.dialogs.active();
      const panel = this.panel()?.nativeElement;
      if (!dialog) {
        this.shownFor = null;
        return;
      }
      if (!panel || this.shownFor === dialog) return;
      this.shownFor = dialog;
      if (!this.returnFocus) this.returnFocus = document.activeElement as HTMLElement | null;
      if (dialog.kind === 'choice') {
        this.text.set(dialog.value ?? dialog.choices[0]?.value ?? '');
        panel.querySelector<HTMLElement>('input[type=radio]:checked')?.focus();
      } else if (dialog.kind === 'prompt') {
        this.text.set(dialog.value ?? '');
        queueMicrotask(() => {
          const input = panel.querySelector<HTMLInputElement>('#sc-dialog-input');
          input?.focus();
          input?.select();
        });
      } else {
        const target = dialog.kind === 'confirm' && dialog.danger ? '[data-cancel]' : '[data-confirm]';
        panel.querySelector<HTMLElement>(target)?.focus();
      }
    });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    const dialog = this.dialogs.active();
    if (!dialog) return;
    if (dialog.kind === 'prompt' || dialog.kind === 'choice') dialog.resolve(this.text());
    else if (dialog.kind === 'confirm') dialog.resolve(true);
    else dialog.resolve();
    this.close();
  }

  protected cancel(): void {
    const dialog = this.dialogs.active();
    if (!dialog) return;
    if (dialog.kind === 'prompt' || dialog.kind === 'choice') dialog.resolve(null);
    else if (dialog.kind === 'confirm') dialog.resolve(false);
    else dialog.resolve();
    this.close();
  }

  protected onScrim(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.cancel();
  }

  /** Document-level so Esc and Tab still work if something else steals focus from the dialog. */
  @HostListener('document:keydown', ['$event'])
  protected onKeydown(event: KeyboardEvent): void {
    if (!this.dialogs.active()) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.cancel();
      return;
    }
    if (event.key !== 'Tab') return;
    const items = Array.from(this.panel()?.nativeElement.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (!this.panel()?.nativeElement.contains(active)) {
      event.preventDefault();
      first.focus();
    } else if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  private close(): void {
    const target = this.returnFocus;
    this.returnFocus = null;
    this.shownFor = null;
    this.dialogs.finish();
    // A queued dialog keeps focus management of its own; otherwise give focus back.
    // Wait for the dialog to leave the DOM, otherwise removing the focused input resets focus.
    if (!this.dialogs.active()) afterNextRender(() => target?.focus?.(), { injector: this.injector });
    else this.returnFocus = target;
  }
}
