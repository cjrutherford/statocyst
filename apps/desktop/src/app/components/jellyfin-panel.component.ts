import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  OnDestroy,
  OnInit,
  signal,
} from '@angular/core';
import { IconComponent } from './icon.component';
import type { JellyfinServerView } from '@statocyst/contracts';
import { JellyfinStore } from '../core/jellyfin.store';
import { formatPairingCode } from '../core/relay-messages';
import { RelayStore } from '../core/relay.store';
import { ServerSyncService } from '../core/server-sync.service';
import { ShareStore } from '../core/share.store';
import { ToastStore } from '../core/toast.store';
import { isWebPlatform, nativePlatform } from '../core/bridge';

/**
 * Single home for all Jellyfin management (add servers, sign in, Quick Connect,
 * sync, sign out, remove). Any number of servers can be connected; their
 * libraries merge into one. Shared by the library empty state and Settings so the
 * two surfaces can never drift.
 */
@Component({
  selector: 'sc-jellyfin-panel',
  standalone: true,
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!jellyfin.encryptionAvailable()) {
      <div class="warn" role="alert">
        <sc-icon name="alert" />
        Secure credential storage is unavailable, so sign-in is disabled.
      </div>
    }

    @for (server of jellyfin.servers(); track server.id) {
      <div class="server">
        <div class="server__head">
          <div class="server__id">
            <span class="server__name">{{ server.name }}</span>
            <span class="server__url" [title]="server.url">{{ server.url }}</span>
            @if (server.version) {
              <span class="server__version">Jellyfin {{ server.version }}</span>
            }
          </div>
          @if (server.connected) {
            <span class="health health--ok"><sc-icon name="check" /> Connected</span>
          } @else if (serverSync.statusOf(server) === 'needs-signin') {
            <span class="health" title="This server came from your Statocyst account but could not sign in automatically">Needs sign-in</span>
          } @else if (serverSync.statusOf(server) === 'signing-in') {
            <span class="health">Signing in…</span>
          } @else {
            <span class="health">Not signed in</span>
          }
        </div>

        @if (server.connected) {
          <p class="server__user">
            @if (server.userName) {
              Signed in as <strong>{{ server.userName }}</strong>
            } @else {
              Signed in with a saved session
            }
          </p>
          @if (shares.directNote(server); as note) {
            <p class="panel__hint">{{ note }}</p>
          }
          <div class="server__actions">
            <button type="button" class="btn" [disabled]="jellyfin.busy()" (click)="sync(server.id)">
              <sc-icon name="refresh" /> Sync library
            </button>
            <button type="button" class="btn btn--quiet" (click)="logout(server.id)">
              <sc-icon name="close" /> Sign out
            </button>
            <button type="button" class="btn btn--danger" (click)="removeServer(server.id)">
              <sc-icon name="trash" /> Remove server
            </button>
          </div>
        } @else {
          <form class="server-form" (submit)="login(server, $event)">
            <label class="field">
              <span class="field__label">Username</span>
              <input
                type="text"
                autocomplete="username"
                [value]="draft(server.id).username"
                (input)="setDraft(server.id, 'username', $any($event.target).value)"
              />
            </label>
            <label class="field">
              <span class="field__label">Password</span>
              <input
                type="password"
                autocomplete="current-password"
                [value]="draft(server.id).password"
                (input)="setDraft(server.id, 'password', $any($event.target).value)"
              />
            </label>
            <button
              type="submit"
              class="btn btn--primary"
              [disabled]="
                jellyfin.busy() ||
                !jellyfin.encryptionAvailable() ||
                draft(server.id).username.trim().length === 0
              "
            >
              <sc-icon name="check" /> Sign in
            </button>
            <button type="button" class="btn btn--quiet" (click)="removeServer(server.id)">
              Remove
            </button>
          </form>

          @if (quickConnectCode() && quickConnectUrl() === server.url) {
            <div class="quick-connect" role="status" aria-live="polite">
              <span class="quick-connect__label">Enter this code in Jellyfin:</span>
              <span class="quick-connect__code">{{ quickConnectCode() }}</span>
              <span class="quick-connect__hint">
                Open Settings → Quick Connect, choose your user (Jellyfin 12.1+), then enter the
                code. Waiting for approval…
              </span>
              <button type="button" class="btn btn--quiet" (click)="cancelQuickConnect()">
                Cancel
              </button>
            </div>
          } @else {
            <button
              type="button"
              class="btn btn--primary"
              [disabled]="jellyfin.busy() || !jellyfin.encryptionAvailable()"
              (click)="startQuickConnect(server.url)"
            >
              <sc-icon name="external" /> Sign in with Quick Connect
            </button>
          }
        }
      </div>
    }

    @if (relay.supported()) {
      <section class="relay" aria-labelledby="relay-title">
        <div class="server__head">
          <div class="server__id">
            <span id="relay-title" class="server__name">Statocyst Relay</span>
            <span class="server__version">Reach a home server without opening ports</span>
          </div>
          @if (relay.hosts().length > 0) {
            <span class="health health--ok"><sc-icon name="check" /> {{ relay.hosts().length === 1 ? 'Paired' : relay.hosts().length + ' paired' }}</span>
          }
        </div>

        @for (paired of relay.hosts(); track paired.relayHost) {
          <dl class="relay__facts">
            <div><dt>Relay</dt><dd class="mono" [title]="paired.relayHost">{{ paired.relayHost }}</dd></div>
            <div><dt>This device</dt><dd>{{ paired.deviceName }}</dd></div>
            <div><dt>Identity pin</dt><dd class="mono" [title]="paired.pluginSpkiSha256">{{ (paired.pluginSpkiSha256 ?? '').slice(0, 16) }}…</dd></div>
            @if (paired.certNotAfter) {
              <div><dt>Certificate until</dt><dd>{{ paired.certNotAfter.slice(0, 10) }}</dd></div>
            }
          </dl>
          <div class="server__actions">
            <button type="button" class="btn btn--primary" [disabled]="jellyfin.busy()" (click)="useRelayServer(paired.relayHost)">
              <sc-icon name="plus" /> Use as server URL
            </button>
            <button type="button" class="btn btn--danger" [attr.aria-label]="'Unpair ' + paired.relayHost" (click)="unpairRelay(paired.relayHost)">
              <sc-icon name="close" /> Unpair
            </button>
          </div>
        }
        @if (relay.hosts().length > 0) {
          @if (relay.state() === 'success') {
            <p class="relay__ok" role="status">Paired. Add the relay address as a server to stream through the relay.</p>
          }
          <p class="panel__hint">
            Unpairing removes this device's key for that relay from Statocyst. Ask the server admin to revoke the device in the
            Jellyfin plugin as well.
          </p>
        }

        <p class="panel__hint">{{ relay.hosts().length > 0 ? 'Pair another relayed server' : 'Pair a relayed server' }} with a code from the Jellyfin plugin.</p>
            <form class="server-form" (submit)="pairRelay($event)">
              <label class="field relay__host">
                <span class="field__label">Relay hostname</span>
                <input
                  type="text"
                  inputmode="url"
                  autocomplete="off"
                  autocapitalize="none"
                  spellcheck="false"
                  placeholder="abcde12345.tunnel.example.net"
                  aria-describedby="relay-feedback"
                  [value]="relayHost()"
                  [attr.aria-invalid]="relay.state() === 'error' ? 'true' : null"
                  (input)="relayHost.set($any($event.target).value); relay.reset()"
                />
              </label>
              <label class="field relay__code">
                <span class="field__label">Pairing code</span>
                <input
                  class="relay__code-input"
                  type="text"
                  autocomplete="off"
                  autocapitalize="characters"
                  spellcheck="false"
                  maxlength="11"
                  placeholder="XXXX-XXXXXX"
                  aria-describedby="relay-feedback"
                  [value]="relayCode()"
                  [attr.aria-invalid]="relay.state() === 'error' ? 'true' : null"
                  (input)="onCodeInput($event)"
                />
              </label>
              <label class="field">
                <span class="field__label">Device name</span>
                <input
                  type="text"
                  autocomplete="off"
                  maxlength="64"
                  [value]="relayDevice()"
                  (input)="relayDevice.set($any($event.target).value)"
                />
              </label>
              <button
                type="submit"
                class="btn btn--primary"
                [disabled]="!canPair()"
              >
                <sc-icon name="check" /> {{ relay.state() === 'pairing' ? 'Pairing…' : 'Pair' }}
              </button>
            </form>
            <div id="relay-feedback" aria-live="polite">
              @if (relay.state() === 'pairing') {
                <p class="panel__hint" role="status">Pairing securely with the relay…</p>
              }
              @if (relay.failure(); as failure) {
                <div class="warn" role="alert">
                  <sc-icon name="alert" />
                  <span><strong>{{ failure.title }}.</strong> {{ failure.hint }}</span>
                </div>
              }
            </div>
      </section>
    }

    @if (shares.sharingActive()) {
      <div class="relay__shares" aria-labelledby="shares-title">
        <div class="server__head">
          <span id="shares-title" class="server__name">Shared links</span>
          <button type="button" class="btn" [disabled]="shares.loading()" (click)="shares.refresh()">
            <sc-icon name="refresh" /> Refresh
          </button>
        </div>
        @if (shares.shares().length === 0) {
          <p class="panel__hint">
            No links yet. Choose Share link on a track from a server that can share. A link works once, for one listener.
          </p>
        } @else {
          <ul class="relay__share-list">
            @for (share of shares.shares(); track share.serverId + share.mode + share.id) {
              <li>
                <span class="relay__share-main">
                  <strong>{{ share.title || 'Untitled' }}</strong>
                  <span class="panel__hint">{{ share.artist }}@if (share.mode === 'direct') { · Direct }@if (shares.relayServers().length + shares.directServers().length > 1) { · {{ share.serverName }} }</span>
                </span>
                <span class="relay__share-status" [attr.data-status]="share.status">{{ shareStatus(share.status) }}</span>
                <button type="button" class="btn btn--danger" [attr.aria-label]="'Revoke link for ' + share.title" (click)="shares.revoke(share.id, share.mode, share.serverId)">
                  <sc-icon name="close" /> Revoke
                </button>
              </li>
            }
          </ul>
        }
      </div>
    }

    @if (jellyfinSyncable() > 1) {
      <div class="server__actions">
        <button type="button" class="btn" [disabled]="jellyfin.busy()" (click)="syncAll()">
          <sc-icon name="refresh" /> Sync all servers
        </button>
      </div>
    }

    <form class="server-form server-form--add" (submit)="addServer($event)">
      <label class="field server-form__url">
        <span class="field__label">
          {{ jellyfin.servers().length === 0 ? 'Server URL' : 'Add another server' }}
        </span>
        <input
          type="url"
          placeholder="https://jellyfin.example.com"
          [value]="serverUrl()"
          [attr.aria-invalid]="urlError() ? 'true' : null"
          [attr.aria-describedby]="urlError() ? 'jf-url-error' : null"
          (input)="serverUrl.set($any($event.target).value); urlError.set(null)"
        />
        <span id="jf-url-error" class="field__error" aria-live="polite">
          @if (urlError(); as error) {
            <strong>{{ error.message }}</strong> {{ error.hint }}
          }
        </span>
      </label>
      <button
        type="submit"
        class="btn btn--primary"
        [disabled]="jellyfin.busy() || serverUrl().trim().length === 0"
      >
        <sc-icon name="plus" /> {{ jellyfin.servers().length === 0 ? 'Connect' : 'Add server' }}
      </button>
    </form>

    @if (isWeb) {
      <p class="panel__hint">
        The web player needs an https:// server address. If sign-in fails with a network error, check that
        your Jellyfin server (or its reverse proxy) allows requests from this site (CORS).
      </p>
    }

    @if (jellyfin.busy()) {
      <p class="panel__hint">Contacting server…</p>
    }
  `,
  styles: [
    `
      :host {
        display: grid;
        gap: 12px;
      }
      .warn {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 0.8rem;
        color: var(--danger);
        border: 1px solid rgba(255, 107, 138, 0.35);
        background: rgba(255, 107, 138, 0.08);
        border-radius: 10px;
        padding: 9px 12px;
      }
      .server-form {
        display: flex;
        align-items: flex-end;
        gap: 12px;
        flex-wrap: wrap;
      }
      .server-form .field {
        flex: 1;
        min-width: min(100%, 160px);
      }
      .server-form__url {
        min-width: 220px;
      }
      .server-form .field, .server-form input, .server-form .btn {
        max-width: 100%;
        overflow-wrap: anywhere;
      }
      .server-form input {
        min-width: 0;
        min-height: 44px;
        background: var(--surface-1);
        color: var(--text);
        border: 1px solid var(--line);
        border-radius: 10px;
        padding: 9px 12px;
        font: inherit;
        font-size: 0.86rem;
        width: 100%;
        box-sizing: border-box;
      }
      .server-form input:focus {
        outline: 2px solid var(--cyan);
        outline-offset: 2px;
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--cyan) 12%, transparent);
      }
      .field {
        display: grid;
        gap: 8px;
      }
      .field__error {
        font-size: 0.8rem;
        color: var(--danger);
      }
      .field__error:empty {
        display: none;
      }
      .server-form input[aria-invalid='true'] {
        border-color: var(--danger);
      }
      .field__label {
        font-size: 0.72rem;
        letter-spacing: 0.12em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .server {
        display: grid;
        gap: 10px;
        border: 1px solid var(--line);
        border-radius: 12px;
        padding: 14px 16px;
        background: var(--surface-2);
      }
      .server__head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 14px;
        flex-wrap: wrap;
      }
      .server__id {
        display: grid;
        gap: 2px;
        min-width: 0;
      }
      .server__name {
        font-weight: 600;
        font-size: 0.95rem;
      }
      .server__url {
        color: var(--muted);
        font-family: var(--mono);
        font-size: 0.72rem;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .server__version {
        color: var(--muted);
        font-size: 0.68rem;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }
      .server__user {
        margin: 0;
        color: var(--muted);
        font-size: 0.84rem;
      }
      .server__user strong {
        color: var(--text);
      }
      .server__actions {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
      }
      .health {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 0.7rem;
        padding: 4px 10px;
        border-radius: 999px;
        border: 1px solid var(--line);
        color: var(--muted);
      }
      .health--ok {
        color: var(--success);
        border-color: rgba(74, 222, 128, 0.35);
        background: rgba(74, 222, 128, 0.08);
      }
      .quick-connect {
        display: flex;
        align-items: center;
        gap: 12px;
        flex-wrap: wrap;
        border: 1px solid color-mix(in srgb, var(--cyan) 22%, transparent);
        background: color-mix(in srgb, var(--cyan) 5%, transparent);
        border-radius: 12px;
        padding: 12px 16px;
        margin-top: 4px;
      }
      .quick-connect__label {
        color: var(--muted);
        font-size: 0.8rem;
      }
      .quick-connect__code {
        font-family: var(--mono);
        font-size: 1.4rem;
        font-weight: 600;
        letter-spacing: 0.18em;
        color: var(--text);
      }
      .quick-connect__hint {
        color: var(--muted);
        font-size: 0.76rem;
      }
      .relay {
        display: grid;
        gap: 12px;
        border: 1px solid var(--line);
        border-radius: 12px;
        padding: 14px 16px;
        background: var(--surface-2);
      }
      .relay__shares,
      .relay__share-list {
        display: grid;
        gap: 8px;
      }
      .relay__share-list {
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .relay__share-list li {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
      }
      .relay__share-main {
        flex: 1 1 160px;
        display: grid;
        min-width: 0;
      }
      .relay__share-status {
        font-size: 0.78rem;
        color: var(--muted);
      }
      .relay__share-status[data-status='active'] {
        color: var(--cyan);
      }
      .relay__host {
        min-width: min(100%, 240px);
      }
      .relay__code {
        max-width: 190px;
        min-width: 150px;
        flex: 0 1 190px;
      }
      .relay__code-input {
        font-family: var(--mono);
        letter-spacing: 0.14em;
      }
      .relay__facts {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
        gap: 10px 16px;
        margin: 0;
      }
      .relay__facts dt {
        font-size: 0.68rem;
        letter-spacing: 0.1em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .relay__facts dd {
        margin: 2px 0 0;
        font-size: 0.86rem;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .relay__facts .mono {
        font-family: var(--mono);
        font-size: 0.78rem;
      }
      .relay__ok {
        margin: 0;
        color: var(--success);
        font-size: 0.84rem;
      }
      .relay__ok strong {
        font-family: var(--mono);
        font-weight: 600;
      }
      .relay button:focus-visible,
      .relay input:focus-visible {
        outline: 2px solid var(--accent, var(--cyan));
        outline-offset: 2px;
      }
      .relay .btn {
        min-height: 44px;
      }
      .relay input {
        min-height: 44px;
      }
      .panel__hint {
        margin: 0;
        color: var(--muted);
        font-size: 0.82rem;
      }
    `,
  ],
})
export class JellyfinPanelComponent implements OnInit, OnDestroy {
  protected readonly jellyfin = inject(JellyfinStore);
  protected readonly serverSync = inject(ServerSyncService);
  protected readonly isWeb = isWebPlatform();
  protected readonly relay = inject(RelayStore);
  protected readonly shares = inject(ShareStore);
  private readonly toasts = inject(ToastStore);

  protected readonly relayHost = signal('');
  protected readonly relayCode = signal('');
  readonly carSetup = input(false);
  protected readonly relayDevice = signal('Statocyst Desktop');
  protected readonly canPair = computed(
    () =>
      this.relay.state() !== 'pairing' &&
      this.relayHost().trim().length > 0 &&
      this.relayCode().replace('-', '').length === 10 &&
      this.relayDevice().trim().length > 0,
  );
  protected readonly serverUrl = signal('');
  protected readonly urlError = signal<{ message: string; hint: string } | null>(null);
  /** Sign-in fields per server, so typing in one card never fills another. */
  private readonly drafts = signal<Record<string, { username: string; password: string }>>({});
  protected readonly quickConnectUrl = signal<string | null>(null);
  protected readonly jellyfinSyncable = computed(
    () => this.jellyfin.servers().filter((server) => server.connected).length,
  );
  protected readonly quickConnectCode = signal<string | null>(null);
  protected readonly quickConnectSecret = signal<string | null>(null);
  private quickConnectTimer: ReturnType<typeof setInterval> | null = null;
  private quickConnectPolling = false;
  private quickConnectStartedAt = 0;

  ngOnInit(): void {
    const platform = nativePlatform();
    if (this.carSetup()) this.relayDevice.set('Statocyst Car');
    else if (platform) this.relayDevice.set(platform === 'ios' ? 'Statocyst iOS' : 'Statocyst Android');
    void this.relay.init();
    void this.shares
      .ensureLoaded()
      .then(() => this.shares.probeDirect(true))
      .then(() => this.shares.refresh());
  }

  protected onCodeInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const formatted = formatPairingCode(input.value);
    input.value = formatted;
    this.relayCode.set(formatted);
    this.relay.reset();
  }

  protected async pairRelay(event: Event): Promise<void> {
    event.preventDefault();
    if (!this.canPair()) return;
    const ok = await this.relay.pair(this.relayHost(), this.relayCode(), this.relayDevice().trim());
    // The code is single use: never keep it around once the attempt is spent.
    this.relayCode.set('');
    if (ok) this.relayHost.set('');
  }

  protected shareStatus(status: string): string {
    return status === 'active' ? 'Not played yet' : status === 'played' ? 'Played' : 'Expired';
  }

  protected async unpairRelay(host?: string): Promise<void> {
    await this.relay.unpair(host);
  }

  protected useRelayServer(host: string | null): void {
    if (host) this.serverUrl.set(`https://${host}`);
  }

  protected async addServer(event: Event): Promise<void> {
    event.preventDefault();
    const url = this.serverUrl().trim();
    if (!url) return;
    this.urlError.set(null);
    const result = await this.jellyfin.addServer(url);
    if (result.ok) {
      this.serverUrl.set('');
    } else {
      this.urlError.set({
        message: (result.error.message || 'Could not connect').replace(/[.!?]?$/, '.'),
        hint: 'Check the address and that the server is running.',
      });
    }
  }

  protected draft(serverId: string): { username: string; password: string } {
    return this.drafts()[serverId] ?? { username: '', password: '' };
  }

  protected setDraft(serverId: string, field: 'username' | 'password', value: string): void {
    this.drafts.update((all) => ({ ...all, [serverId]: { ...this.draft(serverId), [field]: value } }));
  }

  protected async login(server: JellyfinServerView, event: Event): Promise<void> {
    event.preventDefault();
    const { username, password } = this.draft(server.id);
    await this.jellyfin.login(server.url, username.trim(), password);
    this.drafts.update((all) => ({ ...all, [server.id]: { username: '', password: '' } }));
  }

  protected async syncAll(): Promise<void> {
    for (const server of this.jellyfin.servers().filter((entry) => entry.connected)) {
      await this.jellyfin.sync(server.id);
    }
  }

  protected async sync(serverId: string): Promise<void> {
    await this.jellyfin.sync(serverId);
  }

  protected async logout(serverId: string): Promise<void> {
    await this.jellyfin.logout(serverId);
  }

  protected async removeServer(serverId: string): Promise<void> {
    await this.jellyfin.removeServer(serverId);
  }

  protected async startQuickConnect(url: string): Promise<void> {
    try {
      const result = await this.jellyfin.initiateQuickConnect(url);
      if (!result.ok) {
        this.toasts.error('Quick Connect unavailable', result.error.message);
        return;
      }
      this.quickConnectSecret.set(result.value.secret);
      this.quickConnectUrl.set(url);
      this.quickConnectCode.set(result.value.code);
      this.startQuickConnectPolling(url, result.value.secret);
    } catch (error) {
      this.toasts.error('Quick Connect failed', String(error));
    }
  }

  private startQuickConnectPolling(url: string, secret: string): void {
    if (this.quickConnectTimer) clearInterval(this.quickConnectTimer);
    this.quickConnectStartedAt = Date.now();
    this.quickConnectTimer = setInterval(async () => {
      // A slow poll must not overlap the next tick, and a poll that started
      // before the user cancelled must not sign in a newer code.
      if (this.quickConnectPolling || this.quickConnectSecret() !== secret) return;
      if (Date.now() - this.quickConnectStartedAt > 10 * 60 * 1000) {
        this.cancelQuickConnect();
        this.toasts.error('Quick Connect expired', 'The code expired. Start again for a new code.');
        return;
      }
      this.quickConnectPolling = true;
      try {
        const poll = await this.jellyfin.pollQuickConnect(url, secret);
        if (this.quickConnectSecret() !== secret) return;
        if (!poll.ok) {
          this.cancelQuickConnect();
          this.toasts.error('Quick Connect failed', poll.error.message);
          return;
        }
        if (poll.value.authenticated) {
          this.cancelQuickConnect();
          await this.jellyfin.loginWithQuickConnect(url, secret);
        }
      } finally {
        this.quickConnectPolling = false;
      }
    }, 3000);
  }

  protected cancelQuickConnect(): void {
    if (this.quickConnectTimer) {
      clearInterval(this.quickConnectTimer);
      this.quickConnectTimer = null;
    }
    this.quickConnectPolling = false;
    this.quickConnectStartedAt = 0;
    this.quickConnectCode.set(null);
    this.quickConnectUrl.set(null);
    this.quickConnectSecret.set(null);
  }

  ngOnDestroy(): void {
    this.cancelQuickConnect();
  }
}
