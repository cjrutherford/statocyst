# Statocyst beta readiness · 25 December 2026

**72/100 for the shared beta journey.** Start with a small, supported phone or desktop cohort. Resolve the billing instructions and catalog choice before sending self-service invitations. Keep embedded cars out of the promised scope until a fresh install can play music.

## Scope and scoring

Reviewed remote main snapshots of Statocyst (0008424), statocyst-relay (5c36dbc), statocyst-relay-plugin (6de07ad) and Optimistic Tanuki (260b351ef, gateway OAuth only). Excludes unpublished work, unrelated Tanuki apps and a full security or accessibility audit. The relay checkout used for tests matched main by tree. Plugin source matched main with only the beta manifest newer on main. Scores are judgments on these flows, not coverage percentages.

Each row awards points up to the column maximum. User impact measures whether a new tester can finish the task. Correctness includes state transitions and recovery. Design measures consistency with the host product. Accessibility includes narrow layouts and assistive feedback. Verification rewards repeatable tests and observed integration. Half credit means partial support or limited proof. Full credit requires demonstrated behavior on the target surface. Overall is the equal mean of four totals.

| Surface | User impact /30 | Correctness /30 | Design /15 | Accessibility /10 | Verification /15 | Total |
|---|---:|---:|---:|---:|---:|---:|
| Statocyst clients and cars | 17 | 20 | 12 | 6 | 9 | 64 |
| Relay dashboard and billing | 22 | 18 | 13 | 8 | 11 | 72 |
| Jellyfin plugin | 19 | 23 | 11 | 6 | 11 | 70 |
| Tanuki hosted OAuth | 26 | 25 | 14 | 8 | 9 | 82 |

## Fixes in priority order

### 1. Relay · separate access from subscription state

- **Confirmed contradiction.** In controlplane/internal/web/templates/partials/billing_panel.html lines 13–19 the complimentary branch says to subscribe before expiry and offers no plans. Even the landing page form returns an entitled user to Billing in internal/web/billing.go lines 80–85. For the smallest fix, explain when checkout becomes available and show the precise UTC cutoff. If uninterrupted conversion is required, define a deferred paid start and show the first charge date before confirmation.
- **Existing subscribers.** internal/store/entitlements/entitlements.go lines 134–144 keeps the subscription when a longer grant wins. internal/billing/billing.go lines 262–279 returns before mapping its status. The template only offers the portal in the paid branch at line 66. Show renewal, cancellation and payment management independently of free access. A grant alone does not establish that Stripe stopped billing.
- **Error handling.** The checkout guard only redirects when the lookup succeeds. On lookup error, stop with a retry message before creating a checkout session. This is a potential duplicate subscription risk, with no evidence of actual duplicate charges.
- **Acceptance** — test free-only before and after expiry, paid plus longer grant, canceling and past-due overlap, suspension and failed lookup. Verify rendered actions and provider call counts. A paying tester must still see the next charge and be able to cancel.

### 2. Plugin and app · make the install path reproducible

- Plugin README.md lines 5–16 describes an early spike and uses OWNER in a stable feed URL. The stable manifest advertises v0.1.1. Account sign-in landed after that release in 81ff6c3 and is in [the beta feed](https://raw.githubusercontent.com/cjrutherford/statocyst-relay-plugin/main/manifest-beta.json) at v0.2.0-beta.1. Free relay access and installing beta plugin software are separate decisions.
- Statocyst docs/release-checklist.md lines 67–70 starts with magic link and paid checkout. Add a separate account-based walkthrough using the invited email, the beta feed for account discovery and the manual code fallback. Preserve the existing paid test.
- **Acceptance** — on clean supported Jellyfin installations verify the selected plugin version, sign in, approve the device, discover the server, stream and seek over mobile data, then revoke and restore the grant. Record time to first playback. The plugin uses Jellyfin controls and a status region in src/Jellyfin.Plugin.StatocystRelay/Configuration/configPage.html lines 21–40. Check that a screen reader announces the pending code and expiry.

### 3. Clients · separate embedded cars from projection

- Android MainActivity.java lines 54–60 routes embedded devices directly to AutomotiveActivity. In automotive/AutomotiveScreen.kt lines 317, 350–351 and 431 the empty states point to phone activity. Earlier emulator testing found no first-run path. Provide parked setup or device approval and explicit signed-out recovery. Confirm the embedded device receives a library after approval.
- **Acceptance** — cold start with no credentials, connect while parked, play two tracks, advance, expire the session and recover without repeated skips. Independently exercise projected Android Auto with the desktop head unit and iOS with CarPlay. A phone rendering the Compose screen proves neither. ios/App/App/Info.plist lines 72–76 and App.entitlements line 5 establish configuration only. Verify recently played after completion before classifying its earlier empty state as a defect.

### 4. Tanuki and relay · preserve the handoff across releases

- Public relay login followed redirects to HTML titled “Sign in to Statocyst” with an embedded WebP and reduced-motion CSS. This supersedes the older assumption that the old branding is still served. It identifies neither the deployed commit nor successful authentication.
- apps/gateway/src/controllers/oauth-server/oauth-server-pages.ts lines 15–41 uses personality tokens, focus styles, reduced motion and narrow-screen spacing. The controller spec covers pelagic and logo fallback at lines 774–810. Add a browser check at 320 CSS pixels and 200% zoom for long server names and fingerprints, keyboard focus, error recovery and both listing choices on applicable pairing pages. Verify the chosen value persists. Keep fallback fonts under the existing content policy.
- Relay internal/web/admin_beta.go logs tag-write failures and redirects to success. Access can work while the tester is missing from the beta list. Show a partial-success warning and support retrying just the tag. Exercise a failed tag write and verify access remains intact.

## Evidence and limits

Fresh checks passed in this review

- Statocyst desktop Vitest relay-messages.spec.ts, 25 cases for code formatting and error copy.
- Relay Go web TestAdminBetaInvite and entitlement TestComplimentaryAccessTable and TestForAccountSuspensionAndComp selections. These prove grant behavior separately from rendered checkout.
- Plugin .NET 10 AccountSignInTests, 19 passed. No running Jellyfin instance used.
- Public login HTML retrieval only. Tanuki tests were inspected, not rerun.

The Electron pairing spec replaces relay IPC handlers (e2e/relay-pairing.spec.ts line 25). Retain it for UI coverage and add a separate staging run joining invite, OAuth, plugin, playback and expiry. No authenticated production session, payment, visual accessibility pass, vehicle session or deployment was performed here.

## Implementation follow-up · 25 December 2026

The scores above describe the baseline before local changes. No deployment or vehicle sign-off is implied.

- Billing now separates active grants from Stripe status and controls, gives a UTC cutoff, and rejects checkout on suspension or lookup failure. Free-only accounts can start checkout at expiry. Grant overlap, failure, suspension, admin and checkout tests passed.
- Updated both catalog paths, the plugin README and the [release checklist](../release-checklist.md). The new [acceptance runner](../../scripts/beta-acceptance.sh) passed with Jellyfin 12.4. It covers the invited browser journey with test providers, real broker expiry, 19 plugin account tests, and separate Docker pairing, ranged streaming and share checks. The Docker stack uses a development connector. One continuous staging run with real OAuth and the released plugin remains open.
- Added parked Jellyfin setup and session recovery. The web build, Android debug APK and 41 Android browse, failure and failover tests passed. The Swift browse checks passed on Linux. The Apple scene files passed syntax parsing only.
- [Vehicle acceptance](../car-surfaces.md#beta-vehicle-checks) remains open. The Android device panel failed to start AgentDevice. No linked macOS host was available for Xcode. Retain the baseline until the staging journey and actual vehicle surfaces are verified.
