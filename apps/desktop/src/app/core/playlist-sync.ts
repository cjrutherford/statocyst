import type { JellyfinServerView, Track } from '@statocyst/contracts';
import type { OtAuthClient } from './ot-auth';

export interface StoredPlaylist {
  id: string;
  name: string;
  trackIds: string[];
  createdAt: number;
}

type Edit = { kind: 'create'; playlist: StoredPlaylist } | { kind: 'rename'; id: string; name: string } | { kind: 'remove'; id: string };
interface State {
  playlists: StoredPlaylist[];
  pending: Edit[];
}

type Auth = Pick<OtAuthClient, 'playlistRequest' | 'accountId' | 'getAccessToken' | 'invalidateAccessToken' | 'refresh'>;
const guestKey = 'statocyst.playlists';
const ownerKey = 'statocyst.playlists.owner';

// Non-cryptographic lookup keys keep file paths and media URLs out of the account payload.
function key(value: string): string {
  let a = 2166136261,
    b = 5381;
  for (let i = 0; i < value.length; i++) {
    a = Math.imul(a ^ value.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ value.charCodeAt(i);
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

export function trackIndex(tracks: Track[], servers: JellyfinServerView[]) {
  const serverIds = new Map(servers.map((s) => [s.id, s.jellyfinId.toLowerCase()]));
  const refs = new Map<string, string>();
  const ids = new Map<string, string>();
  for (const t of tracks) {
    const sid = serverIds.get(t.jellyfinServerId ?? '');
    const item = sid && t.jellyfinItemId ? 'j' + key(sid + '/' + t.jellyfinItemId) : '';
    const recording =
      t.title && t.artist ? 'm' + key(JSON.stringify([t.title, t.artist, t.album, Math.round(t.durationMs / 1000)]).toLowerCase()) : '';
    const local = 'i' + key(t.id);
    for (const id of [t.id, ...(t.aliases ?? [])]) {
      refs.set(id, [item, local, recording].join('.'));
      ids.set('i' + key(id), t.id);
    }
    if (item) ids.set(item, t.id);
    if (recording && !ids.has(recording)) ids.set(recording, t.id);
  }
  return {
    encode: (id: string) => refs.get(id) ?? '.i' + key(id) + '.',
    resolve: (ref: string) => {
      for (const part of ref.split('.')) {
        const id = ids.get(part);
        if (id) return id;
      }
      return ref;
    },
  };
}

function validList(value: unknown): value is StoredPlaylist[] {
  return (
    Array.isArray(value) &&
    value.every(
      (p) =>
        p &&
        typeof p.id === 'string' &&
        typeof p.name === 'string' &&
        Number.isSafeInteger(p.createdAt) &&
        Array.isArray(p.trackIds) &&
        p.trackIds.every((id: unknown) => typeof id === 'string')
    )
  );
}

// Replay only explicit edits. A stale cache never resurrects a remotely deleted playlist.
function apply(list: StoredPlaylist[], edit: Edit): StoredPlaylist[] {
  if (edit.kind === 'create') return [edit.playlist, ...list.filter((p) => p.id !== edit.playlist.id)];
  if (edit.kind === 'remove') return list.filter((p) => p.id !== edit.id);
  return list.map((p) => (p.id === edit.id ? { ...p, name: edit.name } : p));
}

export class PlaylistSync {
  private owner: string | null = null;
  private state: State;
  private generation = 0;
  private revision?: number;
  private running?: Promise<void>;
  private again = false;

  constructor(
    private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined,
    private readonly publish: (list: StoredPlaylist[], synced: boolean) => void,
    private readonly encode: (id: string) => string,
    private readonly failed: (failed: boolean) => void,
    private readonly sessionStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined = storage
  ) {
    this.state = this.read(null);
    this.publish(this.state.playlists, false);
  }

  private read(owner: string | null): State {
    try {
      const data = JSON.parse(this.storage?.getItem(owner ? guestKey + '.account.' + owner : guestKey) ?? 'null');
      if (!owner && validList(data)) return { playlists: data, pending: [] };
      if (owner && validList(data?.playlists) && Array.isArray(data.pending)) return data;
    } catch {
      /* storage unavailable */
    }
    return { playlists: [], pending: [] };
  }

  private save(): boolean {
    this.publish(this.state.playlists, !!this.owner);
    try {
      if (!this.storage) return false;
      this.storage.setItem(
        this.owner ? guestKey + '.account.' + this.owner : guestKey,
        JSON.stringify(this.owner ? this.state : this.state.playlists)
      );
      return true;
    } catch {
      return false;
    }
  }

  private auth?: Auth;

  session(auth: Auth, signedIn: boolean): void {
    this.auth = auth;
    let owner = signedIn ? auth.accountId() : null;
    try {
      // A restored refresh token can be offline. Show the cached account, but never upload until its subject is verified.
      if (signedIn && !owner) owner = this.sessionStorage?.getItem(ownerKey) ?? null;
      if (owner) this.sessionStorage?.setItem(ownerKey, owner);
      else this.sessionStorage?.removeItem(ownerKey);
    } catch {
      /* memory only */
    }
    if (owner === this.owner) return;
    this.generation++;
    this.revision = undefined;
    this.failed(false);
    const guest = this.owner ? [] : this.state.playlists;
    this.owner = owner;
    this.state = this.read(owner);
    if (owner) {
      for (const playlist of [...guest].reverse()) this.record({ kind: 'create', playlist });
    }
    if (this.save() && owner && guest.length) {
      try {
        this.storage?.removeItem(guestKey);
      } catch {
        /* storage unavailable */
      }
    }
    if (owner) void this.sync();
  }

  private record(edit: Edit): void {
    if (this.owner) {
      if (edit.kind === 'create')
        edit = { kind: 'create', playlist: { ...edit.playlist, trackIds: edit.playlist.trackIds.map(this.encode) } };
      this.state.pending.push(edit);
    }
    this.state.playlists = apply(this.state.playlists, edit);
  }

  edit(edit: Edit): void {
    this.record(edit);
    this.save();
    if (this.owner) void this.sync();
  }

  sync(): Promise<void> {
    if (!this.owner) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.drain();
    return this.running;
  }

  private async drain(): Promise<void> {
    try {
      do {
        this.again = false;
        const generation = this.generation;
        try {
          if (this.auth && this.owner) await this.exchange(this.auth, this.owner, generation);
        } catch {
          if (generation === this.generation) this.failed(true);
        }
      } while (this.again);
    } finally {
      this.running = undefined;
    }
  }

  private async exchange(auth: Auth, owner: string, generation: number): Promise<void> {
    const current = () => generation === this.generation && auth.accountId() === owner;
    const request = async (body?: string) => {
      const send = (token: string) => {
        if (!current()) throw new Error('Account changed');
        return auth.playlistRequest({
          method: body ? 'PUT' : 'GET',
          headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) },
          body,
          signal: AbortSignal.timeout(20000),
        });
      };
      let response = await send(await auth.getAccessToken());
      if (response.status === 401 && current()) {
        auth.invalidateAccessToken();
        response = await send(await auth.refresh());
      }
      return response;
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await request();
      if (!response.ok) throw new Error('Playlist pull failed');
      const data = await response.json();
      if (!current()) return;
      if (!Number.isSafeInteger(data.revision) || !validList(data.playlists)) throw new Error('Invalid playlist snapshot');
      if (!this.state.pending.length && data.revision === this.revision) {
        this.failed(false);
        return;
      }
      const pending = this.state.pending.slice();
      const merged = pending.reduce(apply, data.playlists as StoredPlaylist[]);
      if (pending.length) {
        const saved = await request(JSON.stringify({ revision: data.revision, playlists: merged }));
        if (!current()) return;
        if (saved.status === 409) continue;
        if (!saved.ok) throw new Error('Playlist push failed');
      }
      this.revision = data.revision + (pending.length ? 1 : 0);
      this.state.pending.splice(0, pending.length);
      this.state.playlists = this.state.pending.reduce(apply, merged);
      this.save();
      this.failed(false);
      return;
    }
    throw new Error('Playlist revision conflict');
  }
}
