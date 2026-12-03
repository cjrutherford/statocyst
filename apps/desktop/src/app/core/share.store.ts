import { Injectable, computed, signal } from '@angular/core';
import type { JellyfinServerView, RelayStatus, ShareLink, ShareSummary, Track } from '@statocyst/contracts';
import { bridge } from './bridge';
import { DialogService } from './dialog.service';
import { JellyfinStore } from './jellyfin.store';
import { relayFailure } from './relay-messages';
import { RelayStore } from './relay.store';
import { ToastStore } from './toast.store';

export const SHARE_EXPIRIES = [
  { value: '24', label: '1 day' },
  { value: '168', label: '7 days' },
  { value: '720', label: '30 days' },
];
export const DEFAULT_SHARE_HOURS = '168';

function isNativeApp(): boolean {
  return typeof window !== 'undefined' && !!window.Capacitor?.isNativePlatform?.();
}

function hostOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.hostname : null;
  } catch {
    return null;
  }
}

/** The Jellyfin server entry for a track's host-side server id (the entry id, or the Jellyfin id on Capacitor). */
export function serverForTrack(track: Track, servers: JellyfinServerView[]): JellyfinServerView | null {
  const id = track.jellyfinServerId;
  if (!id) return null;
  return servers.find((s) => s.id === id) ?? servers.find((s) => s.jellyfinId === id) ?? null;
}

/**
 * The menu rule: a Jellyfin track whose signed-in server is reached through the paired relay host.
 * Returns the host-side server id to pass to the bridge, or null when "Share link" must be hidden.
 */
export function shareTarget(
  track: Track,
  servers: JellyfinServerView[],
  status: RelayStatus | null,
): { serverId: string; itemId: string } | null {
  if (!status?.paired || !status.relayHost) return null;
  if (track.sourceKind !== 'jellyfin' || !track.jellyfinServerId || !track.jellyfinItemId) return null;
  const server = serverForTrack(track, servers);
  if (!server || !server.connected || hostOf(server.url) !== status.relayHost) return null;
  return { serverId: track.jellyfinServerId, itemId: track.jellyfinItemId };
}

/** Sender side of relay song sharing: create, deliver, list and revoke single-use links. */
@Injectable({ providedIn: 'root' })
export class ShareStore {

  /** True when the host bridge can create share links. */
  readonly supported = computed(() => this.relay.supported() && this.relay.status() !== null && this.hasShares());
  private readonly hasShares = signal(false);
  readonly shares = signal<ShareSummary[]>([]);
  readonly loading = signal(false);
  readonly busy = signal(false);

  constructor(
    private readonly relay: RelayStore,
    private readonly jellyfin: JellyfinStore,
    private readonly dialogs: DialogService,
    private readonly toasts: ToastStore,
  ) {}
  private ensured: Promise<void> | null = null;

  /** Loads relay status and the server list once, so the context menu can decide without waiting. */
  ensureLoaded(): Promise<void> {
    this.ensured ??= (async () => {
      await Promise.all([this.relay.init(), this.jellyfin.loaded() ? Promise.resolve() : this.jellyfin.init()]);
      this.hasShares.set(typeof bridge().relay?.createShare === 'function');
    })().catch(() => undefined);
    return this.ensured;
  }

  /** Where to create a share for [track], or null when the menu item must be hidden. */
  targetFor(track: Track): { serverId: string; itemId: string } | null {
    if (!this.supported()) return null;
    return shareTarget(track, this.jellyfin.servers(), this.relay.status());
  }

  /** The signed-in server reached through the paired relay, for the settings list. */
  readonly relayServer = computed(() => {
    const host = this.relay.status()?.relayHost;
    if (!host || !this.supported()) return null;
    return this.jellyfin.servers().find((s) => s.connected && hostOf(s.url) === host) ?? null;
  });

  /** The id the host knows a server by: Capacitor's native storage uses the Jellyfin id, the desktop the entry id. */
  private hostServerId(server: JellyfinServerView): string {
    return isNativeApp() ? server.jellyfinId || server.id : server.id;
  }

  /** Asks for an expiry, creates the link and hands it to the user. Resolves true when a link was made. */
  async share(track: Track): Promise<boolean> {
    const target = this.targetFor(track);
    const api = bridge().relay;
    if (!target || !api?.createShare || this.busy()) return false;
    const hours = await this.dialogs.choose({
      title: 'Share link',
      message: `Anyone with the link can listen to "${track.title}" once, on one device. It plays a streamed copy and cannot be downloaded.`,
      choices: SHARE_EXPIRIES.map((e) => ({ value: e.value, label: `Expires in ${e.label}` })),
      value: DEFAULT_SHARE_HOURS,
      confirmLabel: 'Create link',
    });
    if (hours === null) return false;
    this.busy.set(true);
    try {
      const result = await api.createShare(target.serverId, target.itemId, Number(hours));
      if (!result.ok) {
        const failure = relayFailure(result.error.code);
        this.toasts.error(failure.title, failure.hint);
        return false;
      }
      await this.deliver(result.value, track);
      void this.refresh();
      return true;
    } catch {
      this.toasts.error('Share link failed', relayFailure('internal_error').hint);
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  /** The system share sheet on phones; the clipboard and a visible link on desktop. */
  private async deliver(link: ShareLink, track: Track): Promise<void> {
    const nav = typeof navigator === 'undefined' ? null : navigator;
    if (isNativeApp() && typeof nav?.share === 'function') {
      try {
        await nav.share({ title: track.title, text: `${track.title} · ${track.artist}`, url: link.url });
        return;
      } catch (error) {
        if ((error as { name?: string } | null)?.name === 'AbortError') {
          this.toasts.push('Link created');
          return;
        }
        // Fall through to the clipboard.
      }
    }
    let copied = false;
    try {
      await nav?.clipboard?.writeText(link.url);
      copied = true;
    } catch {
      copied = false;
    }
    if (copied) this.toasts.success('Link copied', 'Paste it to the person you are sharing with.');
    await this.dialogs.alert({
      title: copied ? 'Link copied' : 'Share link',
      message: `${link.url}\n\nIt works once, for one listener.`,
      okLabel: 'Done',
    });
  }

  async refresh(): Promise<void> {
    const server = this.relayServer();
    const api = bridge().relay;
    if (!server || !api?.listShares) {
      this.shares.set([]);
      return;
    }
    this.loading.set(true);
    try {
      const result = await api.listShares(this.hostServerId(server));
      if (result.ok) this.shares.set(result.value);
      else {
        this.shares.set([]);
        if (result.error.code !== 'missing_token') this.toasts.error(relayFailure(result.error.code).title, relayFailure(result.error.code).hint);
      }
    } finally {
      this.loading.set(false);
    }
  }

  async revoke(id: string): Promise<void> {
    const server = this.relayServer();
    const api = bridge().relay;
    if (!server || !api?.deleteShare) return;
    const result = await api.deleteShare(this.hostServerId(server), id);
    // A link that is already gone counts as revoked.
    if (result.ok || result.error.code === 'not_found') {
      this.toasts.push('Link revoked');
      await this.refresh();
    } else {
      this.toasts.error(relayFailure(result.error.code).title, relayFailure(result.error.code).hint);
    }
  }
}
