import { computed, effect, inject, Injectable, signal } from '@angular/core';
import type { Track } from '@statocyst/contracts';
import { WEB_BUILD } from '../../environments/environment';
import { LibraryStore } from './library.store';
import { pushNativeUserState } from './native-user-state';
import { JellyfinStore } from './jellyfin.store';
import { OtAuthService } from './ot-auth.service';
import { PlaylistSync, trackIndex, type StoredPlaylist } from './playlist-sync';

@Injectable({ providedIn: 'root' })
export class PlaylistsStore {
  private readonly library = inject(LibraryStore);

  private readonly jellyfin = inject(JellyfinStore);
  private readonly account = inject(OtAuthService);
  private readonly index = computed(() => trackIndex(this.library.tracks(), this.jellyfin.servers()));
  private readonly source = signal<{ playlists: StoredPlaylist[]; synced: boolean }>({ playlists: [], synced: false });
  readonly syncFailed = signal(false);
  private readonly engine = new PlaylistSync(
    (() => {
      try {
        return localStorage;
      } catch {
        return undefined;
      }
    })(),
    (playlists, synced) => this.source.set({ playlists, synced }),
    (id) => this.index().encode(id),
    (failed) => this.syncFailed.set(failed),
    // Web sign-ins are tab-scoped, just like the refresh token.
    (() => {
      try {
        return WEB_BUILD ? sessionStorage : localStorage;
      } catch {
        return undefined;
      }
    })()
  );

  readonly all = computed(() => {
    const { playlists, synced } = this.source();
    if (!synced || !playlists.length) return playlists;
    const index = this.index();
    return playlists.map((p) => ({ ...p, trackIds: p.trackIds.map(index.resolve) }));
  });
  readonly count = computed(() => this.all().length);

  constructor() {
    effect(() => pushNativeUserState({ playlists: this.all() }));
  }

  async start(): Promise<void> {
    const client = await this.account.authClient();
    await client.restore();
    const session = () => this.engine.session(client, client.snapshot().signedIn);
    client.subscribe(session);
    session();
    const pull = () => {
      if (!document.hidden) void this.engine.sync();
    };
    document.addEventListener('visibilitychange', pull);
    window.addEventListener('online', pull);
    window.setInterval(pull, 60_000);
  }

  tracksFor(id: string): Track[] {
    const playlist = this.all().find((p) => p.id === id);
    if (!playlist) return [];
    const byId = new Map(this.library.tracks().map((track) => [track.id, track]));
    const seen = new Set<string>();
    return playlist.trackIds
      .map((trackId) => byId.get(this.library.canonicalId(trackId)))
      .filter((t): t is Track => !!t && !seen.has(t.id) && !!seen.add(t.id));
  }

  create(name: string, trackIds: string[]): string {
    const id = `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const entry: StoredPlaylist = { id, name: name.trim() || 'Untitled playlist', trackIds: [...new Set(trackIds)], createdAt: Date.now() };
    this.engine.edit({ kind: 'create', playlist: entry });
    return id;
  }

  rename(id: string, name: string): void {
    if (name.trim()) this.engine.edit({ kind: 'rename', id, name: name.trim() });
  }

  remove(id: string): void {
    this.engine.edit({ kind: 'remove', id });
  }
}
