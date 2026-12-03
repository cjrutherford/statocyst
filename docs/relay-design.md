# Statocyst Relay: remote Jellyfin access without DNS or port forwarding

**Status:** Design, 2026-12-02. Nothing is implemented yet. The decisions below are
signed off. The [open items](#open-items) are operational details that don't block
Phase 0.

## Problem

To play a Jellyfin library away from home today, a user has to sort out port
forwarding, dynamic DNS, a TLS certificate and often a reverse proxy. Users behind
carrier-grade NAT (CGNAT), which covers most mobile-broadband and many fibre ISPs,
cannot forward ports at all. As a result, most Statocyst users only get their Jellyfin
music on the home network.

## Goal

A user installs the **Statocyst Relay plugin** on their Jellyfin server, enters a
pairing code in Statocyst, and plays their library from anywhere. They don't open
ports, touch DNS or manage certificates, and it works behind CGNAT. **The relay never
sees their traffic.** TLS runs end to end between the app and the plugin.

### Non-goals (v1)

- Video streaming. The relay is sized and priced for audio.
- Other Jellyfin clients. Planned for later behind an opt-in toggle
  ([Phase 4](#phases)).
- A free direct mode. Planned for later ([Phase 4](#phases)).

## Decisions

| Area | Decision |
| --- | --- |
| Connector | Jellyfin server plugin in C#, multi-targeted for **Jellyfin 10.10.x (.NET 8) and 12.x** (framework set by the 12.x `Jellyfin.Controller` package), tested against both |
| Encryption | **End-to-end TLS from day one.** The relay forwards encrypted bytes by SNI and cannot decrypt them. The plugin terminates TLS. |
| Edge | linuxserver.io **SWAG**, used as an nginx `stream` SNI router plus HTTPS for the relay's own API |
| Access | Statocyst only in v1, enforced with mutual TLS (device certificates issued by the plugin). An "allow any Jellyfin client" toggle comes later. |
| Pricing | Paid only: **$1/month or $10/year**. The annual plan is shown first, because Stripe's 30¢ + 2.9% takes about a third of each $1 charge. |
| Free direct mode | Later phase: UPnP/NAT-PMP port mapping, dynamic DNS and certificates, reusing the same identity and mTLS machinery |
| DNS | Cloudflare (DNS only, no proxying), used through its API for ACME DNS-01 |
| Hosting | The owner's existing VPS (provider and traffic allowance still to be recorded, see [open items](#open-items)) |
| Accounts | Email magic link (no passwords) |
| Licensing | **Plugin open source**, under a GPL-compatible licence because it links Jellyfin's GPL assemblies. Relay broker and control plane closed source. |

## Architecture

```text
 home network                                 relay VPS                                anywhere
┌───────────────────────────────┐   ┌────────────────────────────────────────┐
│ Jellyfin                      │   │ SWAG nginx :443  stream + ssl_preread   │
│  └─ Statocyst Relay plugin    │   │  SNI api./connect.<domain> → local      │
│     · identity key + cert     │   │      https (SWAG cert) → control plane  │
│       for <id>.tunnel.<domain>│   │      / broker WebSocket endpoint        │
│     · device CA (mTLS)        │wss│  SNI *.tunnel.<domain> → broker :7443   │  TLS (mTLS) ┌────────────┐
│     · TLS termination  ═══════╪═══╪═> relay-broker                          │<════════════│ Statocyst  │
│     · HTTP forward to Jellyfin│   │    pipes raw TLS bytes into the tunnel  │ end to end  │ app        │
└───────────────────────────────┘   │  control-plane: accounts, pairing,      │ to plugin   └────────────┘
                                    │    ACME via Cloudflare DNS-01, Stripe   │
                                    └────────────────────────────────────────┘
```

Hostnames:
- `api.<domain>` is the control plane.
- `connect.<domain>` is the WebSocket endpoint plugins connect to.
- `<id>.tunnel.<domain>` is a user's server. `<id>` is a random 10-character base32
  string, never derived from the server name.

### Components

1. **Statocyst Relay plugin** runs inside the Jellyfin process. It:
   - generates an **identity key** (ECDSA P-256) on first start and keeps it in the
     plugin data directory (file mode 0600); it never leaves the server;
   - sends a CSR (certificate signing request) for `<id>.tunnel.<domain>` to the
     control plane, which returns a publicly trusted certificate (see
     [Certificates](#certificates));
   - keeps one outbound WebSocket to `wss://connect.<domain>/v1/tunnel`, with
     keepalive and backoff reconnect;
   - for each inbound stream, terminates TLS with .NET `SslStream` directly on the
     tunnel stream and requires a client certificate signed by its **device CA**
     (except on the pairing endpoint);
   - forwards decrypted HTTP/1.1 requests to Jellyfin's local URL, adding
     `X-Forwarded-For` with the real client IP so Jellyfin treats the request as
     **remote** (see [threat model](#security-and-threat-model));
   - adds a dashboard page with tunnel status, the pairing code, paired devices with
     revoke, subscription state, bandwidth used, an on/off switch and later the
     "allow any client" toggle;
   - is installed from a plugin repository manifest URL.

   A plugin cannot run kernel WireGuard, because Jellyfin usually runs in Docker
   without `NET_ADMIN`, so the tunnel is a user-space WebSocket.

2. **SWAG** listens on :443 with an nginx `stream` block and `ssl_preread`. It routes
   by SNI:
   - `api.` and `connect.` go to a local SWAG `http` server that terminates TLS with
     SWAG's own certbot certificate;
   - `*.tunnel.` is passed through untouched to the broker, with `proxy_protocol on`
     so the client IP is kept.

   SWAG never holds tunnel certificates or keys.

3. **relay-broker** is written in Go. It:
   - accepts plugin WebSockets authenticated by a `connectorToken`, and only for
     connectors that are bound to an account with an active subscription;
   - accepts raw TCP from SWAG, reads the SNI from the ClientHello without decrypting
     anything, and opens a stream on the matching tunnel;
   - enforces per-tunnel limits on concurrent streams, bandwidth and monthly bytes,
     plus a per-IP connection rate;
   - exports metrics;
   - keeps no persistent state, so tunnels re-register after a restart.

4. **control-plane** is an HTTP API on Postgres. It handles:
   - accounts through magic-link email;
   - Stripe Checkout and webhooks;
   - connector registration and binding;
   - pairing lookup;
   - ACME orders through Cloudflare DNS-01;
   - entitlement checks for the broker, cached for 5 minutes;
   - CT (certificate transparency) log monitoring.

5. **Statocyst client:**
   - **Endpoints:** a new `relay` `EndpointScope` in
     [`libs/jellyfin-client/src/lib/endpoints.ts`](../libs/jellyfin-client/src/lib/endpoints.ts),
     ranked last (LAN → VPN → WAN → relay).
   - **Pinning:** the plugin's identity key is pinned after pairing.
   - **Device key and certificate storage:**
     - Android: Keystore, non-exportable.
     - iOS: Keychain (Secure Enclave where supported).
     - Electron: key encrypted with `safeStorage`.
   - **mTLS on every request path:**
     - Electron: the existing `statocyst-media:` proxy (`proxyRemoteStream`) and main
       process fetches use an undici `Agent` with the client certificate and the pin.
     - Android: OkHttp and Media3 use a `KeyManager` backed by the Keystore key.
     - iOS: `URLSession` answers the client-certificate challenge. `AVPlayer` cannot
       present client certificates, so relay audio goes through the existing
       loopback `LocalMediaServer` proxy (Phase 0 spike).
   - **Bitrate:** a lower default over the relay, Opus/AAC at about 192 kbps through
     Jellyfin transcoding, which the user can change.

## Certificates

The plugin owns its private key. The control plane only proves DNS control for the CA.

1. The plugin sends `POST api.<domain>/v1/connectors/{id}/certificate` with a CSR for
   `<id>.tunnel.<domain>`, authenticated with its `connectorToken`.
2. The control plane places an ACME order with Let's Encrypt, writes
   `_acme-challenge.<id>.tunnel.<domain>` TXT through a Cloudflare API token scoped to
   that zone's DNS, finalises the order with the plugin's CSR, and returns the chain.
3. The plugin renews using ARI (ACME Renewal Information) or at two thirds of the
   lifetime, keeping the **same identity key** so device pins survive renewal.
   Planned shorter certificate lifetimes only increase renewal frequency.

**Rate limits:** Let's Encrypt allows 50 new certificates per registered domain per
week. Mitigations, in order:
1. Submit `tunnel.<domain>` to the **Public Suffix List**, so each `<id>.tunnel.<domain>`
   counts as its own registered domain. This takes weeks to months, so it is filed in
   Phase 0.
2. Until then, request a rate-limit adjustment from Let's Encrypt.
3. Configure a second ACME CA (ZeroSSL or Google Trust Services) as fallback.
4. Set a CAA record naming only those CAs.

**Rogue certificates:** someone holding the Cloudflare token (an attacker or the
operator) could get a valid certificate for any tunnel. Two defences:
- **The app pins the plugin's identity key**, established during pairing through a
  PAKE (password-authenticated key exchange, below), so a rogue certificate is
  rejected even though a CA trusts it.
- The control plane watches CT logs for `*.tunnel.<domain>` certificates it did not
  order and alerts on them.

## Pairing

Two separate codes are involved. They do different jobs and must not be mixed up.

| Code | Shape | Where it is shown | Who sees it | Purpose |
| --- | --- | --- | --- | --- |
| **Link code** | `XXXX-XXXX` (8 Crockford base32 chars, 40 bits) | Plugin dashboard | The relay (stored hashed) | Binds a plugin to a Statocyst account |
| **Device pairing code** | `XXXX-XXXXXX` | Plugin dashboard | Only the app and plugin; the secret half never reaches the relay | PAKE password between the app and the plugin |

### Linking a plugin to an account (link code)

1. **Register.** An unlinked plugin calls `POST /v1/connectors/register` (anonymous,
   rate limited per IP, with a global cap on pending connectors). The control plane
   returns a `connectorId`, a `tunnelId` (10 lowercase base32 chars, unique), a
   `connectorToken` (32 random bytes, stored only as a SHA-256 hash) and a `linkCode`
   valid for 30 minutes. The plugin shows the link code on its dashboard. It can
   rotate it with `POST /v1/connectors/link-code` (bearer `connectorToken`).
2. **Account.** The user signs in with a magic link and subscribes through Stripe
   Checkout in a browser (a subscription is not needed to link, only to serve traffic).
3. **Link.** The signed-in user enters the link code in the dashboard's "Add server"
   form. The connector becomes bound to the account and its hostname is
   `<tunnelId>.tunnel.<domain>`. A code is single use. After 5 wrong codes an account
   is locked out of linking for 15 minutes, so a 40-bit code cannot be guessed online.
4. **Plugin learns.** The plugin polls `GET /v1/connectors/self` (bearer
   `connectorToken`) for `state: unlinked | linked`, its hostname, whether the account
   is entitled, the masked account email, this month's usage and its limits. Once
   linked and entitled it fetches its certificate
   (`POST /v1/connectors/{id}/certificate`, bearer `connectorToken`, CSR SAN must equal
   its own hostname) and opens the tunnel. The broker also tells the plugin over the
   tunnel's control stream (`bound`, `entitlement`, `goaway`).
5. **Unlink.** Unlinking in the dashboard revokes the `connectorToken`. The broker drops
   the tunnel within its auth cache window (5 minutes at most) and the plugin sees `401`
   and registers again.

The broker authenticates each tunnel by asking the control plane (internal API, shared
`INTERNAL_TOKEN`) who owns the token and whether that account is entitled. It caches the
answer for 5 minutes (30 seconds for a refusal) and re-checks when the entry expires, so
a cancelled subscription or an unlinked server stops serving within minutes.

### Pairing a device (device pairing code)

The plugin dashboard shows a 10-character code, for example `K7QD-M2X9PW`, valid for
10 minutes and single-use. The first 4 characters only identify the pending pairing
inside the plugin; the last 6 (30 bits) are the PAKE secret and **never leave the
plugin and the app**. The relay is not involved in choosing or checking this code.

1. **Connect.** The app opens TLS to `<tunnelId>.tunnel.<domain>` (server-auth only).
2. **PAKE.** It runs a **PAKE (CPace or SPAKE2) keyed with the secret part and bound to
   the TLS exporter**, against the plugin's pairing endpoint.
   - Success proves that no one is in the middle and that the user can read the
     plugin dashboard. An attacker gets one online guess per attempt.
   - The plugin allows 5 attempts per code and then rotates it.
3. **Certificates.** Inside the PAKE-confirmed channel:
   - the app sends a CSR for its device key, and the plugin signs it with its device
     CA (1-year validity, renewed silently while paired);
   - the app records the plugin's identity public key as its pin.
4. **Jellyfin sign-in.** The app signs in to Jellyfin (Quick Connect or password)
   over mTLS. From here on, every connection presents the device certificate and
   checks the pin.

Revoking a device in the plugin dashboard adds it to the plugin's revocation list and
closes its connections immediately.

## Request path

```text
app ──TLS ClientHello (SNI <id>.tunnel.<domain>)──> SWAG :443 (ssl_preread, passthrough)
   → broker :7443 (PROXY protocol: client IP) → parses SNI → stream on <id>'s tunnel
   → plugin: SslStream handshake — server cert for <id>, requires a device cert
   → decrypted HTTP/1.1 → adds X-Forwarded-For → Jellyfin local URL → response streamed back
```

Range requests pass through untouched, so seeking works. Keep-alive connections carry
many requests per TLS session, so the handshake cost is paid once.

## Tunnel protocol (v1)

The tunnel is a single WebSocket of binary frames. Data streams carry **opaque TLS
bytes**, so the broker cannot interpret them.

```text
frame = type:u8 | streamId:u32 | length:u32 | payload
```

| Type | Direction | Payload |
| --- | --- | --- |
| `HELLO` | plugin → broker | protocol version, connectorToken, plugin and Jellyfin versions |
| `OPEN` | broker → plugin | client IP and port (from PROXY protocol) |
| `DATA` | both | at most 64 KiB of raw bytes |
| `END` / `RST` | both | half-close / abort with reason code |
| `CREDIT` | both | flow-control window grant (starts at 256 KiB per stream) |
| `CTRL` | both, stream 0 | JSON control messages: bind notice, certificate ready, entitlement change, `GOAWAY` |
| `PING` / `PONG` | both | sent every 20 s; the tunnel is dropped after 3 missed |

- Credit-based flow control stops one fast download from starving the other streams,
  and lets a slow mobile client push back all the way to Jellyfin.
- There is a limit of 32 concurrent streams per tunnel.
- The plugin only forwards to its configured Jellyfin base URL and rejects
  absolute-form targets, `CONNECT`, and paths outside Jellyfin's base path.

## Security and threat model

| Threat | Mitigation |
| --- | --- |
| Relay operator or compromised relay reads tokens or audio | Impossible by design: TLS ends at the plugin, and the broker only sees SNI, byte counts and timing. |
| Relay or CA-trusted rogue certificate used to intercept (MITM) | The app pins the plugin's identity key from the PAKE-confirmed pairing. A CT monitor catches certificates the control plane didn't order. |
| Relay pairs its own device using the code it saw | It only sees the lookup part. The secret part goes only to the plugin, through a PAKE. |
| Anyone on the internet reaches `<id>.tunnel.<domain>` | The plugin requires a device certificate before any Jellyfin request (v1). Random ids, per-IP connection rate limits at the broker, and fail2ban on repeated handshake failures. |
| **Relay traffic treated as LAN by Jellyfin** | The plugin's requests reach Jellyfin from loopback, so without care Jellyfin may skip LAN-only rules or "Allow remote connections = off". The plugin sends `X-Forwarded-For: <client ip>` and documents adding loopback to Jellyfin's KnownProxies, or sends requests to Jellyfin's non-loopback address. **This is a Phase 0 exit test:** a relayed request must be classified as remote. |
| Stolen `connectorToken` | It can register the tunnel but cannot decrypt traffic or impersonate the server: it has no identity key, and pins stop a new key. It can be rotated from the dashboard. |
| Stolen device certificate | The user revokes it in the plugin dashboard. The key is non-exportable on mobile. |
| Compromised Cloudflare token | Scoped to a single zone, kept only on the control plane, and rotated on schedule. Pins and the CT monitor limit the damage. |
| Brute-forcing Jellyfin logins (once "allow any client" exists) | The plugin rate-limits `/Users/AuthenticateByName` itself, since the broker can no longer see paths. Jellyfin's own lockout still applies. |
| Abuse: proxying arbitrary content | The plugin only forwards to Jellyfin, accounts are paid, there is a monthly byte cap, and tunnels can be suspended. |
| Malicious frames sent to the plugin | Strict frame validation: lengths, stream ids, at most 16 KiB of HTTP headers, and the single-target rule. |

## Capacity and cost model

| Usage | Bitrate | Per user per month (2 h/day) |
| --- | --- | --- |
| Opus/AAC over relay (default) | 192 kbps | ~5.2 GB |
| MP3 320 | 320 kbps | ~8.6 GB |
| FLAC passthrough | ~1000 kbps | ~27 GB |

- **Rule of thumb:** each 1 TB of monthly VPS traffic supports about 110–190 typical
  users. CPU is not the bottleneck, because the broker only copies bytes; TLS work
  happens on the user's server.
- **Fair-use cap:** 50 GB/month per tunnel, shown in the plugin and app. Above the cap
  the app's default bitrate drops to 128 kbps instead of a hard stop.
- **Revenue:** about $0.67 net per monthly subscriber and about $9.41 per annual one.
  Bandwidth per user costs cents on most VPS plans, so payment fees and support time
  are the main costs.
- **Scaling trigger:** when monthly traffic reaches 70% of the VPS allowance, or
  concurrent streams exceed what a load test shows the box can handle, add a second
  node. Plugins pick a node from a list served by the control plane.

## Operations

- **Deploy:** one Docker Compose stack (SWAG, broker, control plane, Postgres) on the
  existing VPS. Postgres backups go off-box nightly.
- **Health:** Prometheus metrics (tunnels, streams, bytes, handshake failures,
  entitlement denials). Alerts on tunnel churn, ACME failures and CT anomalies.
- **Upgrades:** the broker sends `GOAWAY` to drain tunnels, and plugins reconnect
  within seconds.
- **Data kept:**
  - account email
  - Stripe customer id
  - connector ids and hostnames
  - monthly byte counters
  - CT and ACME logs

  No library metadata, request paths or traffic contents, which the relay cannot see.
- **Email:** transactional email for magic links and billing goes through a provider
  such as Postmark or SES. The choice is still open.

## Phases

| Phase | Scope | Exit criteria |
| --- | --- | --- |
| **0. Spikes (2–3 wk)** | Plugin skeleton on Jellyfin 10.10 and 12.x. `SslStream` over a tunnel stream, forwarding to Jellyfin with `X-Forwarded-For`. SWAG `stream` + `ssl_preread` + PROXY protocol. ACME DNS-01 with a plugin CSR (Pebble locally). PAKE libraries for C#, TypeScript (Electron), Kotlin and Swift. | Done locally. A relayed request is classified as remote by Jellyfin. The plugin serves a valid certificate through passthrough. Same PAKE test vectors pass on all four platforms. |
| **1. Proof of concept** | Broker and tunnel protocol, device pairing with PAKE + mTLS, Statocyst desktop `relay` endpoint with pinning | Done locally: desktop pairs, plays and seeks through the relay on Jellyfin 10.10.7 and 12.4. |
| **2. Product** | Control plane with magic links, Stripe ($1/mo, $10/yr), link codes, entitlements, plugin dashboard, Android and iOS clients, limits, plugin repo manifest and release packaging, complimentary access, production deploy bundle | Local e2e from sign-up to playback against a fixture Jellyfin, on both Jellyfin versions. | Android client done locally; iOS client written, core tested in Docker, not yet compiled in Xcode (see Phase 2 notes below).
| **3. Hardening** (done locally, 2026-12-02) | CT monitoring (against a fake log locally), fail2ban rules, abuse tooling, metrics, alert rules and dashboards, token rotation, privacy policy draft, load test, internal security review and a review packet for the external reviewer, constant-time Elligator2 | 500 concurrent streams on one node within the targets (local load test). Internal review findings closed. |
| **4. Later** | **Song sharing** (plugin side and sender UI done locally on desktop and Android, iOS native share calls written but not compiled; see [Song sharing](#song-sharing-planned)). "Allow any Jellyfin client" toggle (with plugin-side auth rate limiting). **Free direct mode:** UPnP/NAT-PMP on the plugin, `<id>.direct.<domain>` DNS updated by the control plane, a second SAN on the same certificate, same pins and mTLS, ranked above relay. Optional NAT hole-punching. | — |
| **5. Launch (manual actions)** | Everything that needs the owner, an account or the real world: choose and register the relay domain; record VPS specs and traffic; Cloudflare zone and scoped API token, then test the Cloudflare DNS provider; **file the Public Suffix List request (weeks of lead time)**; pick the email provider and set SPF/DKIM/DMARC; Stripe products, prices, webhook and portal config; create the GitHub repos (plugin public, relay private), choose the plugin licence and publish the manifest; deploy the stack to the VPS; point CT monitoring at real log URLs and keys and wire Alertmanager delivery; enable fail2ban ban actions and log shipping on the VPS; node exporter and certificate probes; run the load test on the real VPS; dry-run secret rotations against real providers (Cloudflare, Stripe, ACME account key, SMTP); iOS first Xcode build of the relay client and the device checks listed in Phase 2 notes: iOS client (AVPlayer mTLS via LocalMediaServer, Secure Enclave identity, exporter); Android relay on a real device and the Conscrypt path below API 31 (Phase 2 notes: Android client); song-share sender UI driven on real desktop and phone windows; share player on iOS Safari (live non-ranged `audio/mp4` start, the switch to ranged playback; if Safari refuses the live stream, playback waits for the full transcode); `statocyst://track` links opened on Android, iOS (cold start through SceneDelegate) and a packaged desktop build; iOS DEBUG `RelayDevProtocol` path (SNI and Range seek against a dev stack); device exporter calls (Conscrypt, Network.framework) on real phones; playback from a real CGNAT network; packet capture on the relay host; external security review and closing its findings; legal review of the privacy policy and terms | Paid sign-up to playback in under 5 minutes on the live service. External review findings closed. |

## Phase 0 findings (local spikes, 2026-12-02)

The spikes live in the closed `statocyst-relay` repo (`spikes/s1`, `s2-pake`, `s3`). The
plugin is in `statocyst-relay-plugin`.

- **Remote classification (S1 and S3).** A relayed request is classified as remote
  only when Jellyfin trusts the plugin. The default is an `IStartupFilter`
  middleware in the plugin that applies `X-Forwarded-For` only when it carries a
  per-process secret header, with the plugin connecting to 127.0.0.1. A startup
  self-test refuses to open the tunnel if classification is wrong. This works on
  Jellyfin **10.10.7 and 12.4**, with no plugin API breaks found in 12.x. 12.x serves
  an HTML 503 page while starting, which the self-test treats as "still starting".
  Setting `KnownProxies=127.0.0.1` also classifies correctly, but lets any local
  process spoof the client IP, so it is not the default.
- **PAKE (S2).** **CPace-X25519-SHA512, pinned to draft-irtf-cfrg-cpace-20.** It is
  implemented in .NET (BouncyCastle), Node (`node:crypto`), Kotlin (BouncyCastle) and
  Swift (swift-crypto + BigInt). All four reproduce the draft's test vectors and
  interoperate. Each attempt is counted before any crypto, a code locks after 5
  attempts, and it is consumed atomically. **.NET `SslStream` has no TLS exporter**,
  so the plugin's pairing endpoint uses **BouncyCastle TLS 1.3 selected by ALPN**
  for RFC 9266 channel binding, while normal traffic stays on `SslStream`. The
  Elligator2 map is variable-time and is a security review item.
- **Edge and certificates (S3).** SWAG's bundled stream module with `ssl_preread`
  and `proxy_protocol` works. SWAG needs a pre-seeded certificate when certbot is
  disabled. The broker only accepts PROXY headers from allowlisted peers. Plugin CSR,
  ACME DNS-01 and the issued chain work end to end against Pebble, and renewal keeps
  the identity key (SPKI unchanged).
- **Flow control.** Fixed 256 KiB windows gave about 21 Mbit/s at 100 ms RTT. Adaptive
  BDP-style windows (up to 4 MiB per stream, capped per tunnel) gave 115–127 Mbit/s.
- **Still needs the real endpoint:**
  - the Cloudflare DNS provider (stubbed);
  - the Public Suffix List filing;
  - iOS `AVPlayer` with mTLS through the loopback proxy;
  - Conscrypt and Network.framework exporter calls on devices.

## Song sharing (planned)

**Status:** the plugin side is done locally (the `/s/*` surface, sender API, admin list and toggle, e2e on Jellyfin 10.10.7 and 12.4; see the plugin repo's PROTOCOL.md section 7). The sender UI is done on desktop and Android: a "Share link" item in the track menu (expiry dialog: 1 day, 7 days default, 30 days; system share sheet or clipboard) and a "Shared links" list with revoke in the Jellyfin panel. The iOS `StatocystRelay` plugin implements the same `createShare`/`listShares`/`deleteShare` contract (`{ok,value|error}`, never rejecting) but has not been compiled or run yet (see Phase 2 notes: iOS client).

Follow-ups done locally (2026-12-03, plugin 45f91f1, relay fbc597a, app dee3efa): the mTLS CertificateRequest now advertises only `CN = Statocyst Relay Device CA`, so browsers holding unrelated client certificates are not prompted. Playback starts before the transcode finishes: one ffmpeg per item writes a fragmented MP4 that `/s/<token>/stream` serves live (200, no ranges, the Safari `bytes=0-1` probe answered immediately) plus the faststart cache file; once the cache is complete the player (polling `/s/<token>/status`) switches to ranged 206 playback at the same position. Time to first byte after play is about 70 ms on a 12-minute fixture, against 7–8 s for the full transcode. At most 2 concurrent transcodes, with a 15-minute hard limit, and a transcode is killed after 60 s with no reader. The player page shows "Open in Statocyst" (`statocyst://track/<itemId>?host=<tunnel host>`) only after the link is consumed; the tap page and OpenGraph never carry the item id. The apps register `statocyst://track` (Android intent filter, iOS `CFBundleURLTypes`, Electron protocol in packaged builds) and validate it strictly in `libs/contracts` deep-link parsing; a link for a configured server plays the track if it is in the synced library, otherwise a message explains it. p1 is 13/13 and `dotnet test` 167/167 on 10.10.7 and 12.4.

**Verified (2026-12-03):** unit tests (desktop, desktop-electron with a fake fetch, persistence, Android JVM, gradle `testDebugUnitTest assembleDebug lintVitalRelease`); the desktop share client against the live stack on Jellyfin 10.10.7 and 12.4 (create, list, anonymous GET of the link returns the tap page, revoke 204 then not_found). Not verified: the renderer UI driven in a real window, Android on a device.

A Statocyst user shares one track with someone who doesn't have Statocyst. The link is
single use and carries its own credential, and it opens a slim web player served by the
plugin, with links to the full Statocyst experience.

- **Link:** `https://<id>.tunnel.<domain>/s/<token>`. The token is 32 random bytes,
  stored by the plugin only as a SHA-256 hash, and bound to one track. The sender can
  set an expiry (default 7 days) and revoke the link. The relay still sees only encrypted
  bytes: the plugin's publicly trusted certificate works in any browser.
- **mTLS exception:** the plugin requests a client certificate but no longer requires it.
  A connection without a device certificate may reach only `/s/*` and the player's static
  assets. Everything else still needs a device certificate.
- **"Single use, listened at least once":** opening the link shows a "Tap to play" page.
  A plain GET never consumes the token, so chat-app link previews and mail scanners can't
  use it up. The first play (POST) consumes the token and swaps it for a short-lived
  cookie session for that track only. The session covers all the Range requests and
  seeks one listen needs and stays valid for a few hours, so the recipient can finish and
  replay within it. After that the link is dead.
- **Player:** a slim page with cover art, title, artist, play/pause and a seek bar. It
  streams a transcoded copy (about 192 kbps AAC/Opus). There is no download button and no
  library browsing. It has "Get Statocyst" and "Open in Statocyst" links.
- **Sender side:** "Share" in the track menu on desktop and mobile. It calls an mTLS
  plugin API to create the link and opens the system share sheet. The plugin config page
  lists active share links with revoke, and the Jellyfin admin can turn sharing off.
- **Limits:** a per-device rate limit on link creation, shares count toward the tunnel's
  bandwidth, and abuse reports for a hostname already reach the admin console.
- **Non-relay servers:** see Direct mode below.

### Direct mode (no relay, subscription or device certificate)

A user whose Jellyfin is already on a public HTTPS DNS name shares single-use links for
free. The plugin serves the same share page on Jellyfin's own address, under
`https://<jellyfin>/StatocystShare/<token>` (assets under `/StatocystShare/_/`). It reuses
the relay's share handler, token store (SHA-256 hash only, atomic single use) and cookie
session. A token created in one mode answers 404 on the other mode's route.

- **Sender API** (plugin, authenticated with the Jellyfin token, no device cert):
  `GET /StatocystRelay/DirectShares/Info` (`{enabled, baseUrl, reason}`),
  `POST /StatocystRelay/DirectShares`, `GET /StatocystRelay/DirectShares`,
  `DELETE /StatocystRelay/DirectShares/{id}`. Errors: 400, 401, 403, 409 `no_public_url`,
  429, 502. Shares belong to the Jellyfin user and are rate limited per user.
- **Base URL rule:** the plugin's Public URL setting (https only), else Jellyfin's
  PublishedServerUrl (https), else derived from the request when it is https on a public
  DNS name. Otherwise creation fails with `no_public_url` ("Set a public HTTPS address in
  the Statocyst plugin settings"). The plugin never does a DNS lookup; "public" is lexical
  (`isPublicShareHost` in `libs/contracts`, `PublicHost` in the plugin): no IP literals,
  localhost, single labels or `.local .lan .home.arpa .internal .localdomain`.
- **App rule** (`shareTarget`): relay when the track's server is the paired relay host
  (relay wins); otherwise direct when the server is connected, https on a public DNS
  name, and `DirectShares/Info` said enabled (probed once per server, cached, errors mean
  not available). A 404 from the direct API shows "Install or update the Statocyst plugin
  on this server".
- **Transport per platform:** Electron main uses plain fetch (no redirects, token header)
  via `relay:share-*` IPC with a `mode` argument and `relay:share-direct-info`; Android
  `RelayShares.execute(direct = true)` over `HttpURLConnection`; iOS
  `RelayShareClient.execute(direct: true)` over `URLSession.shared` (written, not
  compiled). Capacitor methods take `mode: "direct"`; the relay path is unchanged.
- **Deep link:** `statocyst://track/<id>?host=<jellyfin host>` (no port) resolves to the
  configured server with that hostname, exactly like the relay form.
- **Shared links panel** lists relay and direct shares, each revoked in its own mode.

## Alternatives considered

- **TLS terminated at SWAG.** Simpler, but the relay could read tokens and audio.
  Rejected in favour of end-to-end encryption.
- **Bearer tokens at the edge instead of mTLS.** The edge can't see headers under
  end-to-end TLS, and bearer tokens leak more easily than non-exportable keys.
  Rejected.
- **WireGuard hub with a sidecar connector.** Needs `NET_ADMIN` and a separate
  container rather than a plugin. Kept as a fallback if the plugin route fails
  Phase 0.
- **Tailscale.** Free and works well, but needs a VPN on every device. It will be
  documented as the free alternative until direct mode ships.
- **Cloudflare Tunnel or ngrok.** These terminate TLS at a third party, which breaks
  the end-to-end requirement, and ngrok's per-user cost exceeds the price.

### Phase 2 notes: Android client

Done locally: `StatocystRelay` Capacitor plugin (`pair`/`status`/`unpair`), CPace pairing over TLS 1.3 with ALPN `statocyst-pair/1` and RFC 9266 channel binding (platform exporter on API 31+, bundled Conscrypt for the pairing socket only below that), Keystore EC P-256 device key (StrongBox when available), EncryptedSharedPreferences identity, and pinned mTLS routed only for the paired relay host (HttpURLConnection and Media3 via OkHttp). Debug-only overrides come from `files/relay-dev.json`.
Verified: gradle `testDebugUnitTest assembleDebug lintVitalRelease assembleRelease` green, 37 JVM relay tests, 3 JS bridge tests.
Emulator e2e (`scripts/relay-android-e2e.sh <tag>` with `RelayEmulatorE2eTest`, a headless API 36 `Medium_Phone` AVD, the spikes stack, a TCP forwarder container at 203.0.113.53 on the edge network reached at 10.0.2.2, `relay-dev.json` with the Pebble CA and resolve map): 5 of 5 instrumented tests pass on **Jellyfin 10.10.7 and 12.4**, repeated runs. Covered: pairing with an admin-armed code (platform `SSLSockets` exporter path on API 36, returned pin equals the tunnel leaf SPKI, Keystore alias present); an authenticated `/Users/Me` call over pinned mTLS through the app's own opener; a Media3 `RelayRouting.httpDataSourceFactory()` range read (1024 bytes, `Content-Range: bytes 100-1123/...`); `RelayShares` create, then an anonymous (no client certificate) GET of the share URL returns the tap page (200, `data-mode="tap"`) while an anonymous API request gets no HTTP response; a wrong code is refused (`code_refused`) and leaves the pairing intact; unpair clears status, config and the Keystore alias. The test is skipped unless the stack arguments are passed, so the normal androidTest suite is unaffected. Bugs found and fixed: the debug port override for OkHttp read `Socket.getPort()` (0) instead of the override port, and debug `resolve` overrides now go through a small OkHttp-backed `HttpURLConnection` (`RelayDevHttp`) because `HttpsURLConnection` sent no SNI when dialling an IP (the old IP-rewrite path). Release behaviour is unchanged.
Not verified: the Conscrypt path on API < 31 (the image is API 36); the pairing/share UI flow through the WebView (no UI driving was available); a real device and playback from a real CGNAT network. The emulator run needs a fresh plugin state per run (the script clears `data/statocyst-relay`, since Pebble makes a new root on every start).
Share slice done (see Song sharing). Helpers for mTLS calls: (use `RelayRouting.open`, `RelayRouting.httpDataSourceFactory` and `RelayService.config()` for mTLS calls).

### Phase 2 notes: iOS client

Written locally (`ios/App/App/Plugin/Relay*.swift`, `StatocystRelayPlugin.swift`, shared core in `ios/RelayCore` SwiftPM): `StatocystRelay` plugin (`pair`/`status`/`unpair`/`createShare`/`listShares`/`deleteShare`), CPace pairing over Network.framework (TLS 1.3, ALPN `statocyst-pair/1`, `sec_protocol_metadata_create_secret` exporter), Secure Enclave P-256 key with a software Keychain fallback, Keychain identity store, URLSession challenge handling for the paired host only (system chain + hostname via `RelayTrust`, then leaf SPKI pin, then the device identity), AVPlayer through a `LocalMediaServer` loopback route with Range passthrough, and DEBUG-only `relay-dev.json` overrides.
Verified: `ios/RelayCore` passes 41 SwiftPM tests in Docker (`swift:6.0`): CPace vectors shared with Android, framing, code normalisation, CSR, pin and pairing exchange.
Not verified: none of the Apple-only Swift has been compiled (Linux machine, no Xcode), and `project.pbxproj` was edited by script. Manual items for Phase 5 (full list in `ios/RelayCore/README.md`): first Xcode build and project wiring; the exporter value matches Android and Node; a wrong-ALPN server is refused; Secure Enclave key + `SecIdentityCreateWithCertificate` works for URLSession mTLS; signing while locked; pinned requests and artwork, with a different leaf refused; AVPlayer seek, pause and stop over the proxy, including close-delimited transcodes; background downloads with the challenge; dev overrides (no SNI for IP literals); share error codes against a real plugin; plugin registration visible from JS; re-pairing the same relay.

## Open items

These need answers before Phase 5 but don't change the design:

1. Relay domain name. `tunnel.<domain>` goes to the Public Suffix List, so it should be
   a domain dedicated to the relay.
2. VPS provider, specs and monthly traffic allowance, to finalise the capacity numbers.
3. Transactional email provider.
4. Plugin licence: MIT or GPL-3.0. Both are compatible with Jellyfin's GPL.
5. Final pairing code format and length after the PAKE library spike, plus whether to
   add a QR code for mobile.
