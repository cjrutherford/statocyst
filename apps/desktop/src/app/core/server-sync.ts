import type { JellyfinResult, JellyfinServerView, JellyfinSessionExport } from '@statocyst/contracts';
import {
  autoSignIn,
  firstReachable,
  linkAccount,
  normalizeSid,
  orderAddresses,
  type AddressKind,
  type AutoSignInDeps,
  type SyncAddress,
} from './auto-signin';
import type { VaultKey } from './ot-auth';
import { sealVault } from './vault-crypto';

/**
 * Account server sync, client side. The relay (`/v1/me/servers`) keeps, per Statocyst account, which Jellyfin servers the
 * account uses (id, name, addresses, optional connector, optional sealed token vault). This engine pulls that list into the
 * local one, pushes local changes, and signs pulled servers in without a password (see auto-signin.ts). Framework-free so it
 * is unit-testable; ServerSyncService wires it to Angular and the app lifecycle.
 *
 * Conflicts are last-write-wins per entry on the relay (server clock). PUT replaces the whole entry, so a push always
 * carries the union of this device's address and the addresses last pulled, and omits `vault` unless it has a fresh one.
 */

export interface RelayEntry {
  id: string;
  name: string;
  addresses: SyncAddress[];
  connector_id: string | null;
  vault: string | null;
  updated_at: string;
  deleted: boolean;
}

export class RelayApiError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`relay ${status} ${code}`);
  }
  get transient(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export interface SyncAuth {
  signedIn(): boolean;
  accountId(): string | null;
  getAccessToken(): Promise<string>;
  refresh(): Promise<string>;
  invalidateAccessToken(): void;
  jellyfinAssertion(sid: string): Promise<string>;
  vaultKey(): Promise<VaultKey | null>;
}

export interface SyncLocal {
  servers(): readonly JellyfinServerView[];
  addServer(url: string): Promise<JellyfinResult<JellyfinServerView>>;
  removeServer(id: string): Promise<void>;
  exportSession(id: string): Promise<JellyfinSessionExport | null>;
  importSession(id: string, session: { token: string; userId: string; userName: string | null }): Promise<boolean>;
  /** Re-reads the local list after this engine changed it. */
  reload(): Promise<void>;
}

export type SyncNotice = 'server_limit';
export type ServerSyncStatus = 'signing-in' | 'signed-in' | 'needs-signin' | 'unreachable';

export interface ServerSyncDeps {
  auth: SyncAuth;
  local: SyncLocal;
  /** Window fetch for the relay (its /v1/me CORS allows any origin). */
  fetch: typeof fetch;
  apiBase: string;
  signIn: Omit<AutoSignInDeps, 'importSession' | 'vaultKey' | 'assertion'>;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  notice?(notice: SyncNotice): void;
  onStatus?(statuses: ReadonlyMap<string, ServerSyncStatus>): void;
  now?: () => number;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
  sleep?(ms: number): Promise<void>;
  debounceMs?: number;
  /** Pull and push retry delays for transient failures. */
  backoffMs?: readonly number[];
  /** Minimum gap before retrying a server that was unreachable or needs sign-in during a non-full pull. */
  retryAfterMs?: number;
}

export type LocalChange =
  | { kind: 'upsert'; server: JellyfinServerView }
  | { kind: 'signedIn'; server: JellyfinServerView }
  | { kind: 'signedOut'; server: JellyfinServerView }
  | { kind: 'remove'; server: JellyfinServerView };

interface AccountState {
  cursor: string | null;
  mirror: Record<string, RelayEntry>;
  /** Servers the user signed out of on purpose: never signed in again automatically. */
  optOut: string[];
}

type Op = { op: 'put'; vault: boolean } | { op: 'delete' };

const STATE_PREFIX = 'statocyst.sync.v1.';
const DEFAULT_BACKOFF = [1_000, 2_000, 4_000, 8_000, 16_000];

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** lan: private/loopback/link-local IPs, `.local`, single-label hosts; relay: `<id>.tunnel.<relay host>`; otherwise public. */
export function classifyAddress(url: string, apiBase: string): AddressKind {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return 'public';
  }
  try {
    const relayHost = new URL(apiBase).hostname.toLowerCase();
    if (host.endsWith(`.tunnel.${relayHost}`)) return 'relay';
  } catch {
    // fall through
  }
  const m = IPV4.exec(host);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return 'lan';
    return 'public';
  }
  if (host.includes(':')) return /^(fc|fd|fe80|::1)/.test(host) ? 'lan' : 'public';
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.home.arpa') || !host.includes('.')) return 'lan';
  return 'public';
}

/** The connector id (first label) of a relay tunnel URL, or null. */
export function connectorIdOf(url: string, apiBase: string): string | null {
  if (classifyAddress(url, apiBase) !== 'relay') return null;
  try {
    return new URL(url).hostname.split('.')[0] || null;
  } catch {
    return null;
  }
}

export const serverSid = (server: JellyfinServerView): string | null => normalizeSid(server.jellyfinId);

function parseEntry(raw: unknown): RelayEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as Record<string, unknown>;
  const id = normalizeSid(typeof e['id'] === 'string' ? e['id'] : null);
  if (!id) return null;
  const addresses = Array.isArray(e['addresses'])
    ? e['addresses'].flatMap((a): SyncAddress[] => {
        const x = a as Record<string, unknown> | null;
        return x && typeof x['url'] === 'string' && (x['kind'] === 'lan' || x['kind'] === 'public' || x['kind'] === 'relay') ? [{ url: x['url'], kind: x['kind'] }] : [];
      })
    : [];
  return {
    id,
    name: typeof e['name'] === 'string' ? e['name'] : id,
    addresses,
    connector_id: typeof e['connector_id'] === 'string' ? e['connector_id'] : null,
    vault: typeof e['vault'] === 'string' ? e['vault'] : null,
    updated_at: typeof e['updated_at'] === 'string' ? e['updated_at'] : '',
    deleted: e['deleted'] === true,
  };
}

export class ServerSync {
  private state: AccountState | null = null;
  private stateKey: string | null = null;
  private readonly dirty = new Map<string, Op>();
  private timer: unknown = null;
  private attempt = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly statuses = new Map<string, ServerSyncStatus>();
  private readonly lastTried = new Map<string, number>();
  private readonly linked = new Set<string>();
  private limitNoticed = false;
  private flushing = false;

  constructor(private readonly deps: ServerSyncDeps) {}

  // ----------------------------------------------------------------- plumbing

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
  private get backoff(): readonly number[] {
    return this.deps.backoffMs ?? DEFAULT_BACKOFF;
  }
  private sleep(ms: number): Promise<void> {
    return this.deps.sleep ? this.deps.sleep(ms) : new Promise((resolve) => setTimeout(resolve, ms));
  }
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task, task);
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  statusOf(sid: string): ServerSyncStatus | undefined {
    return this.statuses.get(sid);
  }

  private setStatus(sid: string, status: ServerSyncStatus | null): void {
    if (status === null) this.statuses.delete(sid);
    else this.statuses.set(sid, status);
    this.deps.onStatus?.(new Map(this.statuses));
  }

  /** Loads the per-account state; false when not signed in. */
  private async account(): Promise<AccountState | null> {
    if (!this.deps.auth.signedIn()) return null;
    try {
      await this.deps.auth.getAccessToken();
    } catch {
      return null;
    }
    const id = this.deps.auth.accountId();
    if (!id) return null;
    const key = `${STATE_PREFIX}${id}`;
    if (this.stateKey !== key || !this.state) {
      this.stateKey = key;
      this.state = { cursor: null, mirror: {}, optOut: [] };
      try {
        const raw = this.deps.storage?.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<AccountState>;
          this.state = {
            cursor: typeof parsed.cursor === 'string' ? parsed.cursor : null,
            mirror: parsed.mirror && typeof parsed.mirror === 'object' ? parsed.mirror : {},
            optOut: Array.isArray(parsed.optOut) ? parsed.optOut.filter((x): x is string => typeof x === 'string') : [],
          };
        }
      } catch {
        // start empty
      }
    }
    return this.state;
  }

  private save(): void {
    if (!this.state || !this.stateKey) return;
    try {
      this.deps.storage?.setItem(this.stateKey, JSON.stringify(this.state));
    } catch {
      // memory copy only
    }
  }

  /** Forget everything held for the signed-out account (the persisted cursor stays with its account for next time). */
  reset(): void {
    this.cancelTimer();
    this.dirty.clear();
    this.statuses.clear();
    this.lastTried.clear();
    this.linked.clear();
    this.state = null;
    this.stateKey = null;
    this.attempt = 0;
    this.limitNoticed = false;
    this.deps.onStatus?.(new Map());
  }

  // ---------------------------------------------------------------- relay API

  private async call(method: string, path: string, body?: unknown): Promise<unknown> {
    const send = async (token: string): Promise<Response> => {
      try {
        return await this.deps.fetch(`${this.deps.apiBase}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/json',
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch {
        throw new RelayApiError(0, 'network');
      }
    };
    let response = await send(await this.deps.auth.getAccessToken());
    if (response.status === 401) {
      this.deps.auth.invalidateAccessToken();
      response = await send(await this.deps.auth.refresh());
    }
    if (!response.ok) {
      let code = 'error';
      try {
        const parsed = (await response.json()) as { error?: unknown };
        if (typeof parsed?.error === 'string') code = parsed.error;
      } catch {
        // keep the generic code
      }
      throw new RelayApiError(response.status, code);
    }
    if (response.status === 204) return null;
    try {
      return await response.json();
    } catch {
      throw new RelayApiError(response.status, 'bad_response');
    }
  }

  private async withRetry<T>(task: () => Promise<T>): Promise<T> {
    for (let i = 0; ; i++) {
      try {
        return await task();
      } catch (error) {
        if (!(error instanceof RelayApiError) || !error.transient || i >= this.backoff.length) throw error;
        await this.sleep(this.backoff[i]);
      }
    }
  }

  // --------------------------------------------------------------------- pull

  /**
   * Pulls the account's list and applies it. `full` (sign-in) ignores the stored cursor, replaces the mirror with the live
   * list, pushes local servers the relay does not have, and retries every unsigned server.
   */
  pull(options: { full?: boolean } = {}): Promise<void> {
    return this.exclusive(() => this.doPull(options.full === true));
  }

  private async doPull(full: boolean): Promise<void> {
    const state = await this.account();
    if (!state) return;
    let body: unknown;
    try {
      const since = full ? null : state.cursor;
      body = await this.withRetry(() => this.call('GET', `/v1/me/servers${since ? `?since=${encodeURIComponent(since)}` : ''}`));
    } catch {
      return; // offline or relay trouble: the next start, resume or sign-in pulls again
    }
    const parsed = body as { servers?: unknown; cursor?: unknown } | null;
    if (!parsed || !Array.isArray(parsed.servers)) return;
    const entries = parsed.servers.map(parseEntry).filter((e): e is RelayEntry => e !== null);

    // No cursor means the relay returned live entries only: the mirror is exactly that list, and local-only servers upload.
    full = full || !state.cursor;
    if (full) state.mirror = {};
    const tombstoned: string[] = [];
    for (const entry of entries) {
      if (entry.deleted) {
        delete state.mirror[entry.id];
        tombstoned.push(entry.id);
      } else {
        state.mirror[entry.id] = entry;
      }
    }
    if (typeof parsed.cursor === 'string') state.cursor = parsed.cursor;
    this.save();

    // Removals made on another device. A pending push for the same server wins: it is newer than this tombstone.
    for (const sid of tombstoned) {
      const local = this.localBySid(sid);
      if (local && !this.dirty.has(sid)) {
        await this.deps.local.removeServer(local.id);
        this.setStatus(sid, null);
      }
    }
    if (tombstoned.length) await this.deps.local.reload();

    // Servers in the account list that this device does not have yet.
    for (const entry of Object.values(state.mirror)) {
      if (this.localBySid(entry.id) || this.dirty.get(entry.id)?.op === 'delete') continue;
      if (!full && !this.due(entry.id)) continue;
      this.lastTried.set(entry.id, this.now());
      await this.addFromEntry(entry);
    }

    // Servers this device has that the account does not: first sign-in reconciles by uploading them.
    if (full) {
      for (const server of this.deps.local.servers()) {
        const sid = serverSid(server);
        if (sid && !state.mirror[sid] && !this.dirty.has(sid) && !tombstoned.includes(sid)) {
          this.dirty.set(sid, { op: 'put', vault: server.connected });
        }
      }
      if (this.dirty.size) this.schedule(0);
    }

    await this.signInUnsigned(full);
  }

  private due(sid: string): boolean {
    const last = this.lastTried.get(sid);
    return last === undefined || this.now() - last >= (this.deps.retryAfterMs ?? 120_000);
  }

  private localBySid(sid: string): JellyfinServerView | undefined {
    return this.deps.local.servers().find((s) => serverSid(s) === sid);
  }

  private async addFromEntry(entry: RelayEntry): Promise<void> {
    for (const address of orderAddresses(entry.addresses, this.deps.signIn.web)) {
      const result = await this.deps.local.addServer(address.url).catch(() => null);
      if (!result?.ok) continue;
      if (serverSid(result.value) === entry.id) return;
      // Discovery failed or answered as another server: never keep an entry we cannot attach to this account's server.
      if (!serverSid(result.value) || serverSid(result.value) !== entry.id) await this.deps.local.removeServer(result.value.id).catch(() => undefined);
    }
  }

  // ------------------------------------------------------------ auto sign-in

  private async signInUnsigned(full: boolean): Promise<void> {
    const state = this.state;
    if (!state) return;
    for (const server of this.deps.local.servers()) {
      const sid = serverSid(server);
      const entry = sid ? state.mirror[sid] : undefined;
      if (!sid || !entry || server.connected || state.optOut.includes(sid)) continue;
      const status = this.statuses.get(sid);
      if (!full && (status === 'needs-signin' || status === 'unreachable') && !this.due(sid)) continue;
      this.lastTried.set(sid, this.now());
      await this.signInOne(server, sid, entry);
    }
  }

  private async signInOne(server: JellyfinServerView, sid: string, entry: RelayEntry): Promise<void> {
    this.setStatus(sid, 'signing-in');
    const addresses = [...entry.addresses, { url: server.url, kind: classifyAddress(server.url, this.deps.apiBase) }];
    const result = await autoSignIn(
      { sid, addresses, vault: entry.vault },
      {
        ...this.deps.signIn,
        vaultKey: () => this.deps.auth.vaultKey(),
        assertion: (id) => this.deps.auth.jellyfinAssertion(id),
        importSession: (session) => this.deps.local.importSession(server.id, session),
      },
    );
    if (result.status === 'signed-in') {
      this.setStatus(sid, 'signed-in');
      await this.deps.local.reload();
      this.afterSignIn(server);
    } else {
      this.setStatus(sid, result.status);
    }
  }

  // --------------------------------------------------------------------- push

  /** Local list changes: uploads add/rename/address/sign-in changes and removals; opt-out bookkeeping for sign-outs. */
  async onLocalChange(change: LocalChange): Promise<void> {
    const sid = serverSid(change.server);
    if (!sid) return;
    const state = await this.account();
    if (!state) return;
    if (change.kind === 'signedOut') {
      if (!state.optOut.includes(sid)) state.optOut.push(sid);
      this.setStatus(sid, null);
      this.save();
      return;
    }
    if (change.kind === 'signedIn' && state.optOut.includes(sid)) {
      state.optOut = state.optOut.filter((x) => x !== sid);
      this.save();
    }
    if (change.kind === 'remove') {
      this.dirty.set(sid, { op: 'delete' });
      delete state.mirror[sid];
      this.setStatus(sid, null);
      this.save();
    } else if (change.kind === 'signedIn') {
      this.setStatus(sid, 'signed-in');
      this.dirty.set(sid, { op: 'put', vault: true });
      this.linkInBackground(change.server);
    } else {
      const previous = this.dirty.get(sid);
      this.dirty.set(sid, { op: 'put', vault: previous?.op === 'put' ? previous.vault : false });
    }
    this.schedule();
  }

  /** After an automatic or manual sign-in: upload the sealed token and link the account in the background. */
  private afterSignIn(server: JellyfinServerView): void {
    const sid = serverSid(server);
    if (!sid) return;
    this.dirty.set(sid, { op: 'put', vault: true });
    this.schedule();
    this.linkInBackground(server);
  }

  private linkInBackground(server: JellyfinServerView): void {
    const sid = serverSid(server);
    if (!sid || this.linked.has(sid)) return;
    this.linked.add(sid);
    void (async () => {
      try {
        const session = await this.deps.local.exportSession(server.id);
        if (!session) return;
        const base = (await firstReachable(sid, [{ url: session.url, kind: classifyAddress(session.url, this.deps.apiBase) }], this.signInDeps(server))) ?? null;
        if (!base) return;
        await linkAccount({ sid, base, token: session.token }, this.signInDeps(server));
      } catch {
        // best effort
      }
    })();
  }

  private signInDeps(server: JellyfinServerView): AutoSignInDeps {
    return {
      ...this.deps.signIn,
      vaultKey: () => this.deps.auth.vaultKey(),
      assertion: (id) => this.deps.auth.jellyfinAssertion(id),
      importSession: (session) => this.deps.local.importSession(server.id, session),
    };
  }

  private cancelTimer(): void {
    if (this.timer === null) return;
    if (this.deps.clearTimer) this.deps.clearTimer(this.timer);
    else clearTimeout(this.timer as ReturnType<typeof setTimeout>);
    this.timer = null;
  }

  private schedule(ms = this.deps.debounceMs ?? 800): void {
    this.cancelTimer();
    this.timer = (this.deps.setTimer ?? ((fn, delay) => setTimeout(fn, delay)))(() => {
      this.timer = null;
      void this.flush();
    }, ms);
  }

  /** Sends pending pushes now. Transient failures stay queued and retry with backoff; 409 server_limit is dropped with a notice. */
  flush(): Promise<void> {
    return this.exclusive(() => this.doFlush());
  }

  private async doFlush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      const state = await this.account();
      if (!state) {
        this.dirty.clear();
        return;
      }
      let retry = false;
      for (const [sid, op] of [...this.dirty]) {
        this.dirty.delete(sid);
        try {
          await this.send(state, sid, op);
        } catch (error) {
          if (error instanceof RelayApiError && error.status === 409 && error.code === 'server_limit') {
            if (!this.limitNoticed) {
              this.limitNoticed = true;
              this.deps.notice?.('server_limit');
            }
          } else if (error instanceof RelayApiError && error.transient) {
            if (!this.dirty.has(sid)) this.dirty.set(sid, op);
            retry = true;
          }
          // Other 4xx: the relay refused this entry for good; do not loop on it.
        }
      }
      this.save();
      if (retry && this.attempt < this.backoff.length) {
        this.schedule(this.backoff[this.attempt++]);
      } else {
        this.attempt = 0; // anything still queued goes out with the next change or pull
      }
    } finally {
      this.flushing = false;
    }
  }

  private async send(state: AccountState, sid: string, op: Op): Promise<void> {
    if (op.op === 'delete') {
      try {
        await this.call('DELETE', `/v1/me/servers/${sid}`);
      } catch (error) {
        if (!(error instanceof RelayApiError && error.status === 404)) throw error;
      }
      return;
    }
    const server = this.localBySid(sid);
    if (!server) return; // removed again before the push went out
    const known = state.mirror[sid];
    const own: SyncAddress = { url: server.url.replace(/\/+$/, ''), kind: classifyAddress(server.url, this.deps.apiBase) };
    const addresses = [own, ...(known?.addresses ?? []).filter((a) => a.url.replace(/\/+$/, '') !== own.url)].slice(0, 10);
    const body: Record<string, unknown> = { name: server.name.slice(0, 120) || sid, addresses };
    const connector = connectorIdOf(server.url, this.deps.apiBase) ?? known?.connector_id ?? null;
    if (connector) body['connector_id'] = connector;
    if (op.vault) {
      const vault = await this.sealSession(server, sid);
      if (vault) body['vault'] = vault;
    }
    const saved = parseEntry(await this.call('PUT', `/v1/me/servers/${sid}`, body));
    if (saved) {
      state.mirror[sid] = saved;
    }
  }

  private async sealSession(server: JellyfinServerView, sid: string): Promise<string | null> {
    try {
      const key = await this.deps.auth.vaultKey();
      if (!key) return null; // no vault configured: skip sealing
      const session = await this.deps.local.exportSession(server.id);
      if (!session) return null;
      return await sealVault(key, { token: session.token, userId: session.userId, sid });
    } catch {
      return null;
    }
  }
}
