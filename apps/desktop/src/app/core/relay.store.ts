import { Injectable, signal } from '@angular/core';
import type { RelayStatus } from '@statocyst/contracts';
import { bridge } from './bridge';
import { relayFailure, type RelayFailure } from './relay-messages';
import { ToastStore } from './toast.store';

export type RelayPairState = 'idle' | 'pairing' | 'success' | 'error';

@Injectable({ providedIn: 'root' })
export class RelayStore {
  /** False on hosts without relay support (web and browser builds; the Electron and Capacitor Android apps support it). */
  readonly supported = signal(false);
  readonly status = signal<RelayStatus | null>(null);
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
        this.toasts.success('Relay paired', result.value.relayHost ?? '');
        return true;
      }
      this.failure.set(relayFailure(result.error.code));
    } catch {
      this.failure.set(relayFailure('internal_error'));
    }
    this.state.set('error');
    return false;
  }

  async unpair(): Promise<void> {
    const relay = bridge().relay;
    if (!relay) return;
    this.status.set(await relay.unpair());
    this.state.set('idle');
    this.failure.set(null);
    this.toasts.push('Relay unpaired');
  }

  reset(): void {
    this.state.set('idle');
    this.failure.set(null);
  }
}
