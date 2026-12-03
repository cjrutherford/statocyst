import {
  ApplicationRef,
  EnvironmentInjector,
  Injectable,
  Injector,
  createComponent,
  inject,
  signal,
  type ComponentRef,
} from '@angular/core';
import { DialogHostComponent } from '../components/dialog-host.component';

export interface PromptOptions {
  title: string;
  /** Visible label for the text field; defaults to the title. */
  label?: string;
  value?: string;
  placeholder?: string;
  confirmLabel?: string;
}

export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Styles the confirm action as destructive and starts focus on Cancel. */
  danger?: boolean;
}

export interface AlertOptions {
  title: string;
  message?: string;
  okLabel?: string;
}

export interface ChoiceOptions {
  title: string;
  message?: string;
  /** Radio options; the one whose value equals `value` starts selected (default: the first). */
  choices: Array<{ value: string; label: string }>;
  value?: string;
  confirmLabel?: string;
}

export type DialogRequest =
  | ({ kind: 'choice'; resolve: (value: string | null) => void } & ChoiceOptions)
  | ({ kind: 'prompt'; resolve: (value: string | null) => void } & PromptOptions)
  | ({ kind: 'confirm'; resolve: (value: boolean) => void } & ConfirmOptions)
  | ({ kind: 'alert'; resolve: () => void } & AlertOptions)
  | { kind: 'shortcuts'; title: string; message?: undefined; resolve: () => void };

/**
 * In-app replacements for window.prompt / confirm / alert. Electron does not
 * implement window.prompt at all, and the native versions cannot be styled,
 * labelled or driven by assistive tech consistently. Requests queue, so a
 * second dialog never replaces one that is still waiting for an answer.
 */
@Injectable({ providedIn: 'root' })
export class DialogService {
  private readonly appRef = inject(ApplicationRef);
  private readonly environmentInjector = inject(EnvironmentInjector);
  private readonly injector = inject(Injector);
  private host: ComponentRef<DialogHostComponent> | null = null;
  private readonly queue: DialogRequest[] = [];

  /** The dialog currently on screen (read by the host component). */
  readonly active = signal<DialogRequest | null>(null);

  prompt(options: PromptOptions): Promise<string | null> {
    return new Promise((resolve) => this.enqueue({ kind: 'prompt', ...options, resolve }));
  }

  confirm(options: ConfirmOptions): Promise<boolean> {
    return new Promise((resolve) => this.enqueue({ kind: 'confirm', ...options, resolve }));
  }

  /** Pick one of a few options. Resolves the chosen value, or null when cancelled. */
  choose(options: ChoiceOptions): Promise<string | null> {
    return new Promise((resolve) => this.enqueue({ kind: 'choice', ...options, resolve }));
  }

  alert(options: AlertOptions): Promise<void> {
    return new Promise((resolve) => this.enqueue({ kind: 'alert', ...options, resolve }));
  }

  /** The keyboard shortcut overlay. Ignored while any dialog is already showing. */
  shortcuts(): Promise<void> {
    if (this.active()) return Promise.resolve();
    return new Promise((resolve) =>
      this.enqueue({ kind: 'shortcuts', title: 'Keyboard shortcuts', resolve }),
    );
  }

  /** Called by the host once the active dialog has been answered or dismissed. */
  finish(): void {
    this.active.set(this.queue.shift() ?? null);
  }

  private enqueue(request: DialogRequest): void {
    this.ensureHost();
    if (this.active()) this.queue.push(request);
    else this.active.set(request);
  }

  /** Mounted once on <body>, so no view or the app shell has to host it. */
  private ensureHost(): void {
    if (this.host) return;
    this.host = createComponent(DialogHostComponent, {
      environmentInjector: this.environmentInjector,
      elementInjector: this.injector,
    });
    this.appRef.attachView(this.host.hostView);
    document.body.appendChild(this.host.location.nativeElement);
  }
}
