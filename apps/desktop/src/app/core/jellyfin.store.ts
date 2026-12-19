import { Injectable, signal } from '@angular/core';
import type { JellyfinQuickConnectInit, JellyfinResult, JellyfinServerView, JellyfinSyncSummary } from '@statocyst/contracts';
import { bridge } from './bridge';
import { LibraryStore } from './library.store';
import { ToastStore } from './toast.store';

/** What changed in the local server list because of the user (not because of account sync). */
export type ServerChange =
  | { kind: 'upsert'; server: JellyfinServerView }
  | { kind: 'signedIn'; server: JellyfinServerView }
  | { kind: 'signedOut'; server: JellyfinServerView }
  | { kind: 'remove'; server: JellyfinServerView };

@Injectable({ providedIn: 'root' })
export class JellyfinStore {
  private readonly changeListeners = new Set<(change: ServerChange) => void>();
  readonly servers = signal<JellyfinServerView[]>([]);
  readonly busy = signal(false);
  readonly encryptionAvailable = signal(true);
  readonly loaded = signal(false);

  constructor(private readonly toasts: ToastStore, private readonly library: LibraryStore) {}

  /** Subscribes to user-driven changes (add, sign-in, sign-out, remove). Returns an unsubscribe function. */
  onChange(listener: (change: ServerChange) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  private emit(change: ServerChange): void {
    for (const listener of this.changeListeners) {
      try {
        listener(change);
      } catch {
        // a listener must never break the user's action
      }
    }
  }

  /** Re-reads the server list (used after the account sync changed it). */
  async reload(): Promise<void> {
    await this.refresh();
  }

  async init(): Promise<void> {
    try {
      const [servers, available] = await Promise.all([
        bridge().jellyfin.listServers(),
        bridge().jellyfin.encryptionAvailable(),
      ]);
      this.servers.set(servers);
      this.encryptionAvailable.set(available);
    } catch (error) {
      this.toasts.error('Could not load servers', String(error));
    } finally {
      this.loaded.set(true);
    }
  }

  async addServer(url: string): Promise<JellyfinResult<JellyfinServerView>> {
    return this.run(async () => {
      const result = await bridge().jellyfin.addServer(url);
      if (result.ok) this.toasts.success('Server connected', result.value.name);
      if (result.ok) this.emit({ kind: 'upsert', server: result.value });
      // A failed add is reported inline by the server form (single source); no toast.
      await this.refresh();
      return result;
    });
  }

  async login(url: string, username: string, password: string): Promise<JellyfinResult<JellyfinServerView>> {
    return this.run(async () => {
      // Native hosts reject the call on HTTP errors instead of returning a
      // failed result; without this the sign-in failed with no feedback.
      let result: JellyfinResult<JellyfinServerView>;
      try {
        result = await bridge().jellyfin.login(url, username, password);
      } catch (error) {
        const message = error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error);
        result = { ok: false, error: { code: 'AUTH_FAILED', message } } as JellyfinResult<JellyfinServerView>;
      }
      if (result.ok) this.toasts.success('Signed in', `Connected as ${result.value.userName}`);
      if (result.ok) this.emit({ kind: 'signedIn', server: result.value });
      else this.toasts.error('Sign-in failed', result.error.message);
      await this.refresh();
      return result;
    });
  }

  async logout(serverId: string): Promise<void> {
    const server = this.servers().find((s) => s.id === serverId);
    await this.run(async () => {
      await bridge().jellyfin.logout(serverId);
      if (server) this.emit({ kind: 'signedOut', server });
      this.toasts.push('Signed out');
      await this.refresh();
    });
  }

  async removeServer(serverId: string): Promise<void> {
    const server = this.servers().find((s) => s.id === serverId);
    await this.run(async () => {
      await bridge().jellyfin.removeServer(serverId);
      if (server) this.emit({ kind: 'remove', server });
      this.toasts.push('Server removed');
      await this.refresh();
      await this.library.refresh();
    });
  }

  async sync(serverId: string): Promise<JellyfinResult<JellyfinSyncSummary>> {
    return this.run(async () => {
      const result = await bridge().jellyfin.sync(serverId);
      if (result.ok) {
        await this.library.refresh();
        this.toasts.success(
          'Library synced',
          `${result.value.imported} new · ${result.value.updated} updated`,
        );
      } else {
        this.toasts.error('Sync failed', result.error.message);
        if (result.error.code === 'UNAUTHORIZED') await this.refresh();
      }
      return result;
    });
  }

  async initiateQuickConnect(url: string): Promise<JellyfinResult<JellyfinQuickConnectInit>> {
    return bridge().jellyfin.initiateQuickConnect(url);
  }

  async pollQuickConnect(url: string, secret: string): Promise<JellyfinResult<{ authenticated: boolean }>> {
    return bridge().jellyfin.pollQuickConnect(url, secret);
  }

  async loginWithQuickConnect(url: string, secret: string): Promise<JellyfinResult<JellyfinServerView>> {
    return this.run(async () => {
      const result = await bridge().jellyfin.loginWithQuickConnect(url, secret);
      if (result.ok) this.toasts.success('Signed in', `Connected as ${result.value.userName}`);
      if (result.ok) this.emit({ kind: 'signedIn', server: result.value });
      else this.toasts.error('Sign-in failed', result.error.message);
      await this.refresh();
      return result;
    });
  }

  private async refresh(): Promise<void> {
    try {
      this.servers.set(await bridge().jellyfin.listServers());
    } catch (error) {
      this.toasts.error('Could not refresh servers', String(error));
    }
  }

  private async run<T>(action: () => Promise<T>): Promise<T> {
    if (this.busy()) {
      throw new Error('Another operation is already in progress');
    }
    this.busy.set(true);
    try {
      return await action();
    } finally {
      this.busy.set(false);
    }
  }
}
