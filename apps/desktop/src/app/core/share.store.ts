import { Injectable, computed, signal } from '@angular/core';
import { isPublicShareHost, relayHostsOf, type JellyfinServerView, type RelayStatus, type ShareLink, type ShareMode, type ShareSummary, type Track } from '@statocyst/contracts';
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

/** A share with the server it lives on, so the list can group per server and revoke against the right one. */
export type ShareRow = ShareSummary & { serverId: string; serverName: string };

export interface ShareTarget {
  mode: ShareMode;
  serverId: string;
  itemId: string;
}

/** True when the server URL is https on a public DNS name, so direct sharing could work. */
export function isDirectCandidate(url: string): boolean {
  const host = hostOf(url);
  return host !== null && isPublicShareHost(host);
}

/**
 * The menu rule for a Jellyfin track on a connected server. Relay applies when the server is reached through any paired relay
 * host. Otherwise direct applies when the server is https on a public DNS name and its plugin said direct sharing is enabled
 * (`directEnabled` holds the host-side server ids that probed true). Relay wins when both apply. Null hides "Share link".
 */
export function shareTarget(
  track: Track,
  servers: JellyfinServerView[],
  status: RelayStatus | null,
  directEnabled: ReadonlySet<string> = new Set(),
): ShareTarget | null {
  if (track.sourceKind !== 'jellyfin' || !track.jellyfinServerId || !track.jellyfinItemId) return null;
  const server = serverForTrack(track, servers);
  if (!server || !server.connected) return null;
  const target = { serverId: track.jellyfinServerId, itemId: track.jellyfinItemId };
  const serverHost = hostOf(server.url)?.toLowerCase();
  if (status && serverHost && relayHostsOf(status).some((h) => h.relayHost === serverHost)) return { mode: 'relay', ...target };
  if (isDirectCandidate(server.url) && directEnabled.has(track.jellyfinServerId)) return { mode: 'direct', ...target };
  return null;
}

/** Sender side of relay song sharing: create, deliver, list and revoke single-use links. */
@Injectable({ providedIn: 'root' })
export class ShareStore {

  /** True when the host bridge can create share links. */
  readonly supported = computed(() => this.relay.supported() && this.relay.status() !== null && this.hasShares());
  private readonly hasShares = signal(false);
  private readonly hasDirect = signal(false);
  /** Host-side server ids whose plugin answered DirectShares/Info with enabled. Errors mean not available. */
  private readonly directIds = signal<ReadonlySet<string>>(new Set());
  private readonly probed = new Set<string>();
  readonly shares = signal<ShareRow[]>([]);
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
      this.hasDirect.set(typeof bridge().relay?.directShareInfo === 'function');
      await this.probeDirect();
    })().catch(() => undefined);
    return this.ensured;
  }

  /** Where to create a share for [track], or null when the menu item must be hidden. */
  targetFor(track: Track): ShareTarget | null {
    if (!this.supported()) return null;
    return shareTarget(track, this.jellyfin.servers(), this.relay.status(), this.directIds());
  }

  /** Asks each connected public-HTTPS server once whether its plugin can share directly. Failures are cached as not available. */
  async probeDirect(): Promise<void> {
    const info = bridge().relay?.directShareInfo;
    if (typeof info !== 'function') return;
    const pending = this.jellyfin.servers().filter((s) => s.connected && isDirectCandidate(s.url) && !this.probed.has(this.hostServerId(s)));
    if (pending.length === 0) return;
    const found = new Set(this.directIds());
    await Promise.all(
      pending.map(async (server) => {
        const id = this.hostServerId(server);
        this.probed.add(id);
        try {
          const result = await info(id);
          if (result.ok && result.value.enabled) found.add(id);
        } catch {
          // Not available.
        }
      }),
    );
    this.directIds.set(found);
  }

  /** Connected servers that can share directly, for the Shared links list. */
  readonly directServers = computed(() => {
    const ids = this.directIds();
    if (!this.hasDirect()) return [];
    return this.jellyfin.servers().filter((s) => s.connected && ids.has(this.hostServerId(s)));
  });

  /** True when the Shared links panel has anything to show: a relay server or a direct-capable one. */
  readonly sharingActive = computed(() => this.relayServers().length > 0 || (this.relay.supported() && this.directServers().length > 0));

  /** The signed-in servers reached through a paired relay host, for the settings list. */
  readonly relayServers = computed(() => {
    const status = this.relay.status();
    if (!status || !this.supported()) return [];
    const hosts = new Set(relayHostsOf(status).map((h) => h.relayHost));
    return this.jellyfin.servers().filter((s) => s.connected && hosts.has(hostOf(s.url)?.toLowerCase() ?? ''));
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
      const result =
        target.mode === 'direct'
          ? await api.createShare(target.serverId, target.itemId, Number(hours), 'direct')
          : await api.createShare(target.serverId, target.itemId, Number(hours));
      if (!result.ok) {
        const failure = relayFailure(result.error.code);
        this.toasts.error(failure.title, failure.hint);
        return false;
      }
      await this.deliver({ ...result.value, mode: target.mode }, track);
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

  /** Where each kind of share lives: the relay server for relay links, every direct-capable server for direct links. */
  private serversFor(mode: ShareMode): JellyfinServerView[] {
    return mode === 'relay' ? this.relayServers() : this.directServers();
  }

  async refresh(): Promise<void> {
    const api = bridge().relay;
    if (!api?.listShares) {
      this.shares.set([]);
      return;
    }
    await this.probeDirect();
    const jobs: Array<{ mode: ShareMode; server: JellyfinServerView }> = [
      ...this.serversFor('relay').map((server) => ({ mode: 'relay' as const, server })),
      ...this.serversFor('direct').map((server) => ({ mode: 'direct' as const, server })),
    ];
    if (jobs.length === 0) {
      this.shares.set([]);
      return;
    }
    this.loading.set(true);
    try {
      const out: ShareRow[] = [];
      let failed: { code: string } | null = null;
      for (const { mode, server } of jobs) {
        const serverId = this.hostServerId(server);
        const result = mode === 'relay' ? await api.listShares(serverId) : await api.listShares(serverId, 'direct');
        if (result.ok) {
          for (const row of result.value) {
            out.push({ ...row, mode, serverId, serverName: server.name });
          }
        } else failed ??= result.error;
      }
      this.shares.set(out);
      if (failed && failed.code !== 'missing_token') {
        const f = relayFailure(failed.code);
        this.toasts.error(f.title, f.hint);
      }
    } finally {
      this.loading.set(false);
    }
  }

  async revoke(id: string, mode: ShareMode = 'relay', serverId?: string): Promise<void> {
    const api = bridge().relay;
    const target = serverId ?? this.shares().find((r) => r.id === id && r.mode === mode)?.serverId ?? this.serversFor(mode).map((s) => this.hostServerId(s))[0];
    if (!target || !api?.deleteShare) return;
    const result = mode === 'relay' ? await api.deleteShare(target, id) : await api.deleteShare(target, id, 'direct');
    // A link that is already gone counts as revoked.
    if (result.ok || result.error.code === 'not_found') {
      this.toasts.push('Link revoked');
      await this.refresh();
    } else {
      this.toasts.error(relayFailure(result.error.code).title, relayFailure(result.error.code).hint);
    }
  }
}
