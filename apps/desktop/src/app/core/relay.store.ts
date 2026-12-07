import { Injectable, computed, signal } from '@angular/core';
import { relayHostsOf, type RelayHostStatus, type RelayStatus } from '@statocyst/contracts';
import { bridge } from './bridge';
import { relayFailure, type RelayFailure } from './relay-messages';
import { ToastStore } from './toast.store';

export type RelayPairState = 'idle' | 'pairing' | 'success' | 'error';

@Injectable({ providedIn: 'root' })
export class RelayStore {
  /** False on hosts without relay support (web and browser builds; the Electron and Capacitor Android apps support it). */
  readonly supported = signal(false);
  readonly status = signal<RelayStatus | null>(null);
  /** Every paired relay host, most recently paired first. */
  readonly hosts = computed<RelayHostStatus[]>(() => {
    const status = this.status();
    return status ? relayHostsOf(status) : [];
  });
  readonly state = signal<RelayPairState>('idle');
  readonly failure = signal<RelayFailure | null>(null);

  constructor(private readonly toasts: ToastStore) {}

  async init(): Promise<void> {
    try {
      const relay = bridge().relay;
      if (!relay) return;
      this.supported.set(true);
      this.status.set(await relay.status());
    } catch {
      this.supported.set(false);
    }
  }

  async pair(host: string, code: string, deviceName: string): Promise<boolean> {
    const relay = bridge().relay;
    if (!relay || this.state() === 'pairing') return false;
    this.state.set('pairing');
    this.failure.set(null);
    try {
      const result = await relay.pair(host, code, deviceName);
      if (result.ok) {
        this.status.set(result.value);
        this.state.set('success');
        this.toasts.success('Relay paired', host.trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/+$/, ''));
        return true;
      }
      this.failure.set(relayFailure(result.error.code));
    } catch {
      this.failure.set(relayFailure('internal_error'));
    }
    this.state.set('error');
    return false;
  }

  /** Unpairs one relay host, or every host when none is given. */
  async unpair(host?: string): Promise<void> {
    const relay = bridge().relay;
    if (!relay) return;
    this.status.set(await relay.unpair(host));
    this.state.set('idle');
    this.failure.set(null);
    this.toasts.push('Relay unpaired');
  }

  reset(): void {
    this.state.set('idle');
    this.failure.set(null);
  }
}
