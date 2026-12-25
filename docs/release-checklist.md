# Release checklist: Statocyst 2.3.4 + Relay launch

Written 2026-12-04. Work top to bottom; within a part, steps are in order. "Owner" steps need your accounts or hands; "Claude" steps can be done locally in a session.

Repos: `statocyst` (app, branch `fix/review-hardening`, PR #22), `statocyst-relay` (control plane + broker, private, no remote yet), `statocyst-relay-plugin` (Jellyfin plugin, public, no remote yet).

---

## Part 0. Start the long-lead items today (Owner)

These take days to weeks and block the launch, so start them before anything else.

1. **Pick and register the relay domain.** Tunnels live at `<id>.tunnel.<domain>`, the dashboard at `<domain>` (or `app.<domain>`).
2. **Move the domain's DNS to Cloudflare.** Create an API token scoped to *Zone → DNS → Edit* on that one zone only. Keep it for `deploy`.
3. **File the Public Suffix List request** for `tunnel.<domain>` at github.com/publicsuffix/list. It isolates customer tunnels from each other in browsers. Review takes weeks; launch can proceed while pending, but note it.
4. **Choose an email provider** (Postmark, SES, Resend, …). Verify the domain and publish SPF, DKIM and DMARC records in Cloudflare. Get SMTP host, port, username and password.
5. **Create the Stripe products in test mode first:** one product, two prices: $1/month and $10/year. Note both price IDs. Turn on the Customer Portal (allow cancel, update payment method, switch plan).
6. **Get legal review started** on `statocyst-relay/docs/legal/privacy-policy-draft.md` and write terms of service.

## Part 1. Finish the app release 2.3.5 (Owner + Claude)

1. **Claude:** push local commit `e550854` (direct sharing) to PR #22 and rerun `release.yml` so a fresh signed APK exists (done: 2.3.5, versionCode 61).
2. **Owner:** build iOS once in Xcode (or let CI's IPA job build it). The relay Swift files have never been compiled; send Claude any compile errors. Device checklist: `ios/RelayCore/README.md`.
3. **Owner:** install the APK on your Android phone and check the existing features still work (library, playback, downloads, widgets).
4. **Decide:** ship the relay/pairing UI now, or hide it behind a flag until the relay is live? Recommendation: hide pairing until Part 5 is done, but keep direct sharing (it works without the relay).
5. **Owner:** merge PR #22 to `main`, cut the release, upload to Play internal track / TestFlight.

## Part 2. Local work still missing before deploy (Claude)

None of these needs accounts. Ask for them in one session each.

1. **Production deploy bundle** for `statocyst-relay`: compose file for the VPS (control plane, broker, Postgres, SWAG with the SNI stream config proven in spike S3, monitoring), an `.env.example` listing every variable below, and a backup cron for Postgres. Today only `deploy/dev` exists.
2. **Plugin packaging:** Jellyfin plugin `manifest.json`, release zip with checksum, GitHub Actions workflow that builds and publishes it, install instructions in the README.
3. **Direct-sharing end-to-end run** in the Docker test rig against Jellyfin 10.10.7 and 12.4 (only unit-tested so far).
4. **Open the admin console in a browser** (dev stack, `make dev`) and check every new CRM page, including phone width.
5. **Small fixes:** CSV export should reject an invalid filter instead of exporting everything; add an email opt-out field if you will ever send anything but service notices.
6. **Decide:** a subscription deleted mid-period currently keeps access until the period ends. Keep it, or cut off immediately?

## Part 3. Create the repositories (Owner)

1. Create `statocyst-relay-plugin` on GitHub as **public**; choose the licence (MIT or GPL-3.0) and add the LICENSE file.
2. Create `statocyst-relay` as **private**.
3. Tell Claude the URLs; Claude adds the remotes and pushes.

## Part 4. Deploy to the VPS (Owner, with Claude's bundle from Part 2)

1. **Record the VPS specs** (CPU, RAM, disk, monthly traffic allowance). The load test put 500 streams at ~28% of one core; bandwidth is the real limit.
2. **Prepare the host:** OS updates, Docker + compose plugin, a non-root deploy user, SSH keys only, firewall open on 22, 80, 443 only.
3. **DNS records in Cloudflare (DNS only, grey cloud, no proxy):** `<domain>` and `*.tunnel.<domain>` → VPS IP. The proxy must stay off because TLS passes through to the plugin.
4. **Fill `.env` on the VPS.** Generate fresh secrets (`openssl rand -hex 32`) for `SESSION_SECRET`, `INTERNAL_TOKEN`, `BROKER_TOKEN`. Set:
   - `PUBLIC_URL`, `RELAY_DOMAIN`, `BROKER_DOMAIN=tunnel.<domain>`
   - `DATABASE_URL` (Postgres from the compose file)
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM`, `SMTP_TLS`
   - `STRIPE_SECRET_KEY` (test key first), `STRIPE_PRICE_MONTHLY`, `STRIPE_PRICE_ANNUAL`, `STRIPE_AMOUNT_MONTHLY_CENTS=100`, `STRIPE_AMOUNT_ANNUAL_CENTS=1000`
   - `ADMIN_EMAILS` (your address), `ABUSE_NOTIFY`
   - Cloudflare token for ACME DNS-01
   - `CT_LOGS` (real CT log URLs)
5. **Start the stack** and check `https://<domain>/healthz` and `/readyz`.
6. **Stripe webhook:** add endpoint `https://<domain>/stripe/webhook` in test mode with events `checkout.session.completed`, `customer.subscription.created/updated/deleted`, `invoice.paid`, `invoice.payment_failed`. Put the signing secret in `STRIPE_WEBHOOK_SECRET`, restart.
7. **Monitoring and hardening:** Alertmanager delivery (email or phone), node exporter + certificate probe, fail2ban ban actions on, log shipping, Postgres backup tested by an actual restore (`docs/runbook.md` → Backup and restore).
8. **Run the load test** from another machine against the VPS (`docs/load-test.md`).

## Complimentary beta acceptance

1. In the staging relay admin dashboard grant access to a fresh tester email. Record the UTC cutoff. Use a different browser profile to sign in through Optimistic Tanuki with that address. Confirm **Complimentary** without providing a payment method.
2. In Jellyfin → Dashboard → Plugins → Repositories add `https://raw.githubusercontent.com/cjrutherford/statocyst-relay-plugin/main/manifest-beta.json`. Install Statocyst Relay v0.2.0-beta.1 or later and restart Jellyfin. The stable v0.1.1 catalog supports manual linking only.
3. Enable the relay and choose **Sign in with statocyst.app**. Approve the displayed code using the invited account. Verify the server appears online. For manual setup enter the plugin link code on Relay → Servers, then pair the app with a separate device code.
4. Sign in to Statocyst with that account. Check Settings → Jellyfin, authenticate to Jellyfin if prompted, sync, then stream two uncached tracks and seek on mobile data. Record time from invitation to playback.
5. Revoke the grant. Verify a new tunnel is denied. Restore it and verify streaming resumes. In a separate test let the grant expire and confirm checkout appears. For an overlapping paid subscription verify the billing portal stays available.
6. Run `scripts/beta-acceptance.sh 12.4` for the local automated checks. Install app dependencies first. The command expects sibling checkouts of statocyst-relay and statocyst-relay-plugin. For separate worktrees set STATOCYST_RELAY_REPO and STATOCYST_RELAY_PLUGIN_REPO to their absolute paths. Run with Docker on a clean test host. The provider doubles and the independent streaming stack do not replace the staging journey above.

## Part 5. Live verification in Stripe test mode (Owner)

Target from the design: paid sign-up to playback in under 5 minutes.

1. Sign in through Optimistic Tanuki using a test account without a grant.
2. Subscribe with Stripe test card `4242 4242 4242 4242`; dashboard shows Active.
3. Install the plugin on your Jellyfin (from the repo manifest), enter the link code in the dashboard; the server shows connected.
4. In the Android app: Settings → Jellyfin → Relay → pair with the code shown by the plugin, add `https://<tunnel host>` as a server, play a track, seek, download one.
5. Do the same from a phone on mobile data (real CGNAT network).
6. Long-press a track → **Share link**; open the link on another phone, including iOS Safari; check it plays once and the second open fails.
7. Direct sharing: on a Jellyfin with a public HTTPS address (no relay), check Share link appears and works.
8. **Lapse test, live:** with a Stripe test clock, fail a renewal and advance past grace; confirm the tunnel drops and the app can't connect, then pay and confirm it recovers.
9. Admin console: check revenue numbers, add a tag/note, do an extend and a refund on the test account, export CSV.
10. Packet capture on the VPS confirms the relay sees only TLS (no plaintext media).
11. Dry-run secret rotation once for Stripe, Cloudflare, SMTP and the ACME key (`docs/runbook.md` → Secret and token rotation).

## Part 6. Go live (Owner)

1. External security review (packet: `statocyst-relay-plugin/SECURITY-REVIEW.md`); close findings.
2. Legal: publish privacy policy and terms; link them from the dashboard and app.
3. Switch Stripe to live mode: create the live prices, live webhook endpoint, live portal; update `.env` keys and price IDs; restart.
4. Do one real $1 purchase with your own card, then refund it from the admin console.
5. Release the app build with relay pairing enabled (if hidden in Part 1).
6. Publish the plugin release and manifest URL; announce.
