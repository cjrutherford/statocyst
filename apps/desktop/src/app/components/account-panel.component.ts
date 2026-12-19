import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { PlaylistsStore } from '../core/playlists.store';
import { OtAuthService } from '../core/ot-auth.service';

/** "Statocyst account": sign in, the signed-in email, sign out, and per-server auto-setup progress. */
@Component({
  selector: 'sc-account-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card card--wide" aria-labelledby="account-heading">
      <div class="card__head">
        <div>
          <h2 id="account-heading">Statocyst account</h2>
          <p class="card__hint">
            Signing in syncs existing and new playlists across devices. No relay or Jellyfin server is required.
          </p>
        </div>
      </div>

      @if (!account.ready()) {
        <p class="panel__hint" role="status">Checking your account…</p>
      } @else if (account.signedIn()) {
        @if (playlists.syncFailed()) {
          <p class="account__error" role="status">Playlist sync is paused. Your changes will retry automatically.</p>
        }
        <p class="account__who">
          Signed in@if (account.email(); as email) { as <strong>{{ email }}</strong> }
        </p>
        <div class="account__actions">
          <button type="button" class="btn" [disabled]="account.busy() || account.setupState() === 'running'" (click)="account.setUpServers()">
            {{ account.setupState() === 'running' ? 'Setting up…' : 'Set up my servers' }}
          </button>
          <button type="button" class="btn btn--quiet" [disabled]="account.busy()" (click)="account.signOut()">Sign out</button>
        </div>
        <div class="account__actions account__relay">
          <button type="button" class="btn" [disabled]="account.dashboardBusy()" [attr.aria-busy]="account.dashboardBusy()" (click)="account.openRelayDashboard()">
            @if (account.dashboardBusy()) { <span class="account__spinner" aria-hidden="true"></span> }
            Relay account
          </button>
          <p class="panel__hint">Manage your relay subscription and servers</p>
        </div>
      } @else {
        <div class="account__actions account__actions--signin">
          <button type="button" class="btn" [disabled]="account.busy()" (click)="account.signIn()">Sign in with Statocyst</button>
        </div>
      }

      @if (account.error(); as error) {
        <p class="account__error" role="alert">{{ error }}</p>
      }

      @if (account.setupResults().length > 0) {
        <ul class="account__results" aria-label="Server setup" aria-live="polite">
          @for (r of account.setupResults(); track r.connectorId) {
            <li [attr.data-status]="r.status">
              <strong>{{ r.name }}</strong>
              <span>{{ label(r.status) }}</span>
              <span class="panel__hint">{{ r.message }}</span>
            </li>
          }
        </ul>
      }

      @if (account.ready() && account.signedIn() && !account.secureStorage()) {
        <p class="panel__hint">
          @if (account.isWeb) {
            On the web your sign-in is kept only for this browser session (it is forgotten when you close the tab).
          } @else {
            Secure storage is not available on this device, so your sign-in is kept in memory only and is forgotten when the app closes.
          }
        </p>
      }
    </section>
  `,
  styles: [
    `
      .account__who { margin: 0 0 0.75rem; }
      .account__actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
      .account__actions .btn { min-height: 44px; }
      .account__actions--signin { margin-top: 1rem; }
      .account__relay { margin-top: 0.75rem; align-items: center; }
      .account__relay .panel__hint { margin: 0; }
      .account__spinner { display: inline-block; width: 0.9em; height: 0.9em; margin-right: 0.4em; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; vertical-align: -0.1em; animation: account-spin 0.8s linear infinite; }
      @keyframes account-spin { to { transform: rotate(360deg); } }
      .account__error { color: var(--danger, #ff6b6b); margin: 0.75rem 0 0; }
      .account__results { list-style: none; margin: 0.75rem 0 0; padding: 0; display: grid; gap: 0.5rem; }
      .account__results li { display: grid; gap: 0.15rem; }
      .panel__hint { margin: 0.5rem 0 0; color: var(--muted); font-size: 0.82rem; }
    `,
  ],
})
export class AccountPanelComponent {
  protected readonly account = inject(OtAuthService);
  protected readonly playlists = inject(PlaylistsStore);

  protected label(status: string): string {
    switch (status) {
      case 'paired': return 'Set up';
      case 'working': return 'Working…';
      case 'pending': return 'Waiting';
      case 'skipped': return 'Already added';
      case 'needs-manual': return 'Pair manually';
      default: return 'Failed';
    }
  }
}
