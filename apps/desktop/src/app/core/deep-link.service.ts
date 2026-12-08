import { Injectable, inject } from '@angular/core';
import {
  normalizeItemId,
  parseAuthCallback,
  parseDeepLink,
  validateAuthCallback,
  validateTrackDeepLink,
  type JellyfinServerView,
  type Track,
  type TrackDeepLink,
} from '@statocyst/contracts';
import { bridge, bridgeAvailable, isNativePlatform } from './bridge';
import { JellyfinStore } from './jellyfin.store';
import { LibraryStore } from './library.store';
import { isRelayDoneLink } from './relay-dashboard';
import { OtAuthService } from './ot-auth.service';
import { PlaybackStore } from './playback.store';
import { ToastStore } from './toast.store';

export type DeepLinkOutcome =
  | { kind: 'play'; trackId: string }
  | { kind: 'unknown-server' }
  | { kind: 'not-in-library'; serverName: string };

function serverHost(server: JellyfinServerView): string | null {
  try {
    return new URL(server.url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Decides what a validated link means for this device without touching the network: the link's host must equal the host of a
 * server the user already added, and the track must already be in the synced library.
 */
export function resolveDeepLink(link: TrackDeepLink, servers: readonly JellyfinServerView[], tracks: readonly Track[]): DeepLinkOutcome {
  const server = servers.find((s) => serverHost(s) === link.host.toLowerCase());
  if (!server) return { kind: 'unknown-server' };
  const track = tracks.find(
    (t) =>
      t.sourceKind === 'jellyfin' &&
      (t.jellyfinServerId === server.id || t.jellyfinServerId === server.jellyfinId) &&
      normalizeItemId(t.jellyfinItemId ?? '') === link.itemId,
  );
  return track ? { kind: 'play', trackId: track.id } : { kind: 'not-in-library', serverName: server.name };
}

export const UNKNOWN_SERVER_MESSAGE = "This track is on a server you haven't added to Statocyst.";

/** Handles statocyst://track/<itemId>?host=<relayHost> on every shell (Electron IPC, Capacitor appUrlOpen). */
@Injectable({ providedIn: 'root' })
export class DeepLinkService {
  private readonly jellyfin = inject(JellyfinStore);
  private readonly library = inject(LibraryStore);
  private readonly playback = inject(PlaybackStore);
  private readonly toasts = inject(ToastStore);
  private readonly account = inject(OtAuthService);
  private started = false;

  /** Subscribes to the platform's link source. Safe to call more than once. */
  start(): void {
    if (this.started || !bridgeAvailable()) return;
    this.started = true;
    if (isNativePlatform()) {
      void import('@capacitor/app').then(async ({ App }) => {
        void this.account.watchBrowserSheet();
        await App.addListener('appUrlOpen', (event) => void this.openUrl(event.url));
        const launch = await App.getLaunchUrl();
        if (launch?.url) void this.openUrl(launch.url);
      }).catch(() => undefined);
      return;
    }
    bridge().app.onDeepLink?.((link) => void this.open(link));
  }

  /** A raw URL from a native source: parsed strictly, anything else ignored with a log line. */
  async openUrl(raw: string): Promise<void> {
    if (isRelayDoneLink(raw)) {
      await this.account.handleRelayDone();
      return;
    }
    const callback = parseAuthCallback(raw);
    if (callback) {
      await this.account.handleCallback(callback);
      return;
    }
    const link = parseDeepLink(raw);
    if (!link) {
      if (raw.toLowerCase().startsWith('statocyst:')) console.warn('deeplink.rejected');
      return;
    }
    await this.open(link);
  }

  /** A payload from the host (re-validated here whatever sent it). */
  async open(payload: unknown): Promise<void> {
    const callback = validateAuthCallback(payload);
    if (callback) {
      await this.account.handleCallback(callback);
      return;
    }
    const link = validateTrackDeepLink(payload);
    if (!link) {
      console.warn('deeplink.rejected');
      return;
    }
    if (!this.jellyfin.loaded()) await this.jellyfin.init();
    if (!this.library.loaded()) await this.library.init();
    const outcome = resolveDeepLink(link, this.jellyfin.servers(), this.library.tracks());
    switch (outcome.kind) {
      case 'unknown-server':
        this.toasts.error(UNKNOWN_SERVER_MESSAGE);
        return;
      case 'not-in-library':
        this.toasts.error('This track is not in your library yet.', `Sync "${outcome.serverName}" and open the link again.`);
        return;
      case 'play':
        await this.playback.playTrack(outcome.trackId);
    }
  }
}
