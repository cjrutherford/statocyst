# Statocyst ⇄ OT sign-in contract (slices B–E)

All four slices build against this contract. If a slice must change it, stop and report rather than diverge.
Background design: /home/cjrutherford/workspace/statocyst/docs/linked-accounts-plan.md ("Revision 2026-12-06" and "Design §1").

## B. OT (optimistic-tanuki): OAuth for one public client, `statocyst`
- **Issuer:** `https://optimistic-tanuki.com`, configurable via `OT_OAUTH_ISSUER`.
- **Endpoint base:** `https://optimistic-tanuki.com/api/oauth`, through the gateway, whose global prefix is `/api`.
- **Client:** `client_id=statocyst`. It is public: PKCE S256 is required and there is no secret.
- **Allowed redirect URIs:** exact match only.
  - `statocyst://auth/callback`
  - `https://play.statocyst.app/auth/callback`
  - `https://relay.statocyst.app/auth/callback`
  - extra URIs from env `OT_OAUTH_STATOCYST_EXTRA_REDIRECTS` (comma-separated, for local dev, e.g. `http://localhost:8080/auth/callback`)

| Endpoint | Behaviour |
|---|---|
| `GET /authorize` | Params: `response_type=code`, `client_id`, `redirect_uri`, `code_challenge`, `code_challenge_method=S256`, `state`. Shows OT's existing login (password, MFA, social, as available), then 302s to `redirect_uri?code=…&state=…`. The code is single-use, expires in 60 s, and is bound to `client_id`, `redirect_uri`, the challenge and the user. A bad client or redirect returns a 400 page and **never redirects**. |
| `POST /token` | Form-urlencoded. Two grants (below). Success is 200 JSON `{access_token, token_type:"Bearer", expires_in:900, refresh_token, scope:"statocyst"}`. Errors are 400 `{error:"invalid_request"\|"invalid_grant"\|"unsupported_grant_type"\|"invalid_client"}`. |
| `GET /jwks.json` | `{keys:[{kty:"OKP",crv:"Ed25519",x:<b64url raw pub>,kid,alg:"EdDSA",use:"sig"}]}` with `Cache-Control: public, max-age=300`. |
| `POST /revoke` | Form: `token`, `client_id`. Always returns 200. Revoking a refresh token revokes its whole family. |

`POST /token` grants:
- `authorization_code`: `code`, `redirect_uri`, `code_verifier`, `client_id`.
- `refresh_token`: `refresh_token`, `client_id`.

**Access token** (JWT):
- Header: `{alg:"EdDSA", typ:"JWT", kid}`.
- Claims: `iss` = issuer, `aud:"statocyst"`, `sub` = OT user id (string), `iat`, `exp` = iat+900, `jti`, `client_id:"statocyst"`, `email` (the user's verified email, if any).

**Refresh token:**
- Opaque, at least 256 bits, stored hashed.
- One family per sign-in (device). It rotates on every use.
- Reusing a rotated token revokes the family.
- Lifetime is 90 days sliding.

**Signing key:**
- Ed25519, from env `OT_OAUTH_ED25519_PRIVATE_KEY` (PKCS8 PEM).
- `kid` is stable, derived from the public key.
- Existing HS256 tokens and apps are **unchanged**.


### B2. Added 2026-12-06 (security revision; supersedes the relay device flow)
The relay is untrusted for pairing. It sits in the path of the app↔plugin pairing TLS, and it sees every access token sent to its API. So:
1. **Device authorization runs on OT** (RFC 8628), so the relay never sees the user_code and cannot choose which OT account owns a plugin.
   - `POST /api/oauth/device/code`, form `client_id=statocyst&client_name=<shown to the user>`, returns `{device_code, user_code:"ABCD-EFGH", verification_uri:"https://optimistic-tanuki.com/api/oauth/device", verification_uri_complete:"…/device?user_code=ABCD-EFGH", expires_in:600, interval:5}`.
   - `GET`/`POST /api/oauth/device`: login (reuse `/api/oauth/login` with a return), then a code-entry form, then a confirm page that shows client_name ("Approve Jellyfin server '<name>'?") and has Approve / Deny buttons. CSRF-protected.
   - `POST /api/oauth/token` with `grant_type=urn:ietf:params:oauth:grant-type:device_code&device_code&client_id`. Pending, `slow_down`, denied and expired are 400 `{error:"authorization_pending"|"slow_down"|"access_denied"|"expired_token"}`. Approved is 200 `{access_token, token_type, expires_in}` with **no refresh token**; the claims are the same as any access token. The approved result is returned once.
   - user_code: 8 characters, unambiguous alphabet, stored hashed. Rate-limited.
2. **Pairing assertion grant.** It is minted with the **refresh token**, which only the app holds; the relay never sees it.
   - `POST /api/oauth/token` with `grant_type=urn:statocyst:params:oauth:grant-type:pairing&refresh_token&client_id&connector_id&channel_binding=<b64url of the 32-byte TLS exporter value from the app↔plugin pairing session>`.
   - It returns 200 `{pairing_assertion, refresh_token}`. The refresh token is rotated exactly like the refresh grant, including reuse detection.
   - `pairing_assertion` is an EdDSA JWT. Header: the same kid as access tokens, `typ:"statocyst-pair+jwt"`. Claims: `{iss, aud:"statocyst-pair", sub, connector_id, cnf:{"tls-exporter":<b64url>}, iat, exp:iat+120, jti}`.

## C. Relay control plane (statocyst-relay), `https://relay.statocyst.app`
- **Env:**
  - `OT_ISSUER` (default `https://optimistic-tanuki.com`)
  - `OT_OAUTH_BASE` (default `https://optimistic-tanuki.com/api/oauth`)
  - `OT_JWKS_URL` (default `$OT_OAUTH_BASE/jwks.json`)
  - `OT_CLIENT_ID` (default `statocyst`)
- **Token verification**, shared by every OT-authenticated path:
  - EdDSA only, `iss` must equal `OT_ISSUER`, `aud` must contain `statocyst`, `exp`/`iat` checked with 60 s leeway.
  - Keys come from the JWKS, cached; an unknown `kid` triggers a refetch, at most once per 60 s.
- **Dashboard login:**
  - `GET /login` sets a short-lived signed cookie holding the PKCE verifier and state, then 302s to OT `/authorize` with `redirect_uri=https://relay.statocyst.app/auth/callback` (built from the public URL).
  - `GET /auth/callback` exchanges the code server-side, verifies the access token, upserts the account by `ot_user_id`, and sets the relay session cookie. OT tokens are not kept.
  - Migration: on first OT login, an existing account with the same email and no `ot_user_id` is linked.
- **Magic-link login is removed:** `/auth/request`, `/auth/check-email`, `/auth/verify` and the login email. The SMTP mailer stays for other transactional mail.
- **App API:** `Authorization: Bearer <OT access token>`. The account is upserted by `sub` on first use.
  - `GET /v1/me/connectors` returns `{connectors:[{id, name, tunnel_url, online, subscription_active}]}`. `tunnel_url` is `https://<id>.tunnel.relay.statocyst.app`.
- **Device authorization: REMOVED from the relay** (moved to OT, see B2). Do not build `/v1/device/*` or `/link`.
- **Connector claim (replaces the device flow):** `POST /v1/connectors/claim`.
  - Authenticated as the connector, exactly like `/v1/connectors/link-code` (connAuthed). Body: JSON `{ot_access_token}`.
  - The relay verifies the token, then upserts the account by `sub` and links the connector to it, the same effect as the manual link-code approval.
  - It returns `{account_linked:true, connector_id, tunnel_url}`.
  - If the connector is already linked to a different `sub`, it returns 409 unless that account unlinked it first.
- The manual link-code flow stays as a fallback.

## D. Plugin (statocyst-relay-plugin)
- **Config page:** "Sign in with statocyst.app" button. The plugin talks to **OT directly**, never through the relay, for:
  - **Device flow:** the B2 device code; show `user_code` with an "Open" link to `verification_uri_complete`; poll OT `/token` at `interval`.
  - **Access token:** verify it locally via the JWKS (rules as in C), then store `ot_sub`, `ot_issuer`, `ot_jwks_url` and the owner email for display.
  - **Claim:** call relay `POST /v1/connectors/claim` with the token to link the connector to that account.
  - The access token is then discarded.
- **New pairing mode inside the existing `statocyst-pair/1` protocol,** next to CPace, over the same TLS 1.3 session:
  - The app sends a pairing assertion (B2) plus the same enrolment data it sends after CPace (CSR, device name).
  - The plugin verifies:
    - EdDSA signature via the JWKS;
    - `iss`;
    - `aud == "statocyst-pair"`;
    - `typ`;
    - `exp`/`iat` with 60 s leeway;
    - `sub == stored ot_sub`;
    - `connector_id == own connector id`;
    - `cnf.tls-exporter ==` its **own** exporter value for this session, in constant time;
    - `jti` not seen before (an in-memory cache until exp).
  - On success, enrolment proceeds exactly as after CPace and returns the same response.
  - Rejected when no `ot_sub` is linked. Rate-limited like CPace.
- Define the exact wire framing (a mode byte or message type, and the field encoding) and the exporter label and context, then record them under "D result".

## E. App (statocyst)
- **Sign-in:**
  - The system browser or Capacitor Browser opens OT `/authorize` (PKCE).
  - Redirect URIs: `statocyst://auth/callback` for desktop, Android and iOS; `https://play.statocyst.app/auth/callback` for the web build.
  - The refresh token is kept in secure storage, and the access token only in memory.
- **After sign-in:**
  - Call relay `GET /v1/me/connectors` with the access token. That token is never used for pairing.
  - For each `tunnel_url` not already added, add the server and run `statocyst-pair/1` in OT mode:
    1. Open the pairing TLS session.
    2. Compute the exporter.
    3. Call the OT pairing grant (B2) with the refresh token, the `connector_id` and the exporter, and store the rotated refresh token.
    4. Send the assertion and enrolment data.
    5. Store the mTLS identity exactly as the CPace flow does.
  - The user still signs in to Jellyfin itself as usual.
- **Refresh concurrency:** refresh-token rotation must be serialized in one place (a single-flight lock), because reuse detection revokes the family.
- **Sign-out:** revoke the refresh token at OT `/revoke`.

## C result
Device authorization is NOT on the relay (no `/v1/device/*`, no `/link`). Connector claim instead:

`POST /v1/connectors/claim`
- Headers: `Authorization: Bearer <connector token (sct_...)>`, `Content-Type: application/json`. Body, max 16 KiB:
```json
{"ot_access_token":"<OT access token JWT>"}
```
- 200 (`Cache-Control: no-store`):
```json
{"account_linked":true,"connector_id":"<tunnel id, 10-char base32>","tunnel_url":"https://<tunnel id>.tunnel.relay.statocyst.app"}
```
  `connector_id` is the tunnel id, the same value as `id` in `GET /v1/me/connectors` (NOT the uuid `connectorId` returned by register). Use it as `connector_id` in the OT pairing grant. Repeating the claim with the same account is an idempotent 200.
- Errors, all `{"error":"<code>"}`:
  - 400 `bad_json` (unparseable or empty body), 400 `missing_token` (no `ot_access_token`)
  - 401 `invalid_token` (connector token missing or unknown; has `WWW-Authenticate: Bearer realm="connector"`)
  - 401 `invalid_ot_token` (bad signature, alg not EdDSA, wrong iss or aud, expired, unknown kid)
  - 409 `already_linked` (connector is already linked to a different OT sub), 409 `too_many_servers` (account at its server cap)
  - 500 `internal`
- Unlinking in the dashboard deletes the connector, so its token stops working (401 `invalid_token`); the plugin must re-register to claim again.
- Bearer API for the app is unchanged: `GET /v1/me/connectors` returns `{connectors:[{id (tunnel id), name, tunnel_url, online, subscription_active}]}`; 401 `invalid_token`/`unauthorized` with `WWW-Authenticate: Bearer`; CORS `*`.

## D result
Branch `feat/ot-signin` in statocyst-relay-plugin. Full text: PROTOCOL.md section 9.
- Mode selection: same ALPN `statocyst-pair/1`, same u32-BE framed messages. First frame type `0x01` = CPace (unchanged), `0x10` = OT. An old plugin answers `04|03`; the app should then fall back to CPace.
- Request: `10 | JSON {"assertion":"<JWT>","name":"1..64","csr":"<b64 DER PKCS#10>"}` (max 16 KiB). Reply `06|JSON` (same as CPace success) or `07|JSON {code,message}`.
- Codes: `ot_not_linked`, `ot_rate_limited`, `ot_assertion_invalid` (every verification failure), `bad_request`, `csr_invalid`, `csr_key_unsupported`. No `csr_key_mismatch` (CSR key is not bound to the assertion).
- Assertion: EdDSA, header typ `statocyst-pair+jwt` + `kid`; claims iss, aud `statocyst-pair`, sub (= plugin's ot_sub), connector_id (= plugin's tunnel id), cnf `{tls-exporter: b64url(32B)}`, iat, exp, jti. 60 s leeway. Keep exp short (about 2 min).
- Exporter: RFC 9266 tls-exporter: label `EXPORTER-Channel-Binding`, empty context, 32 bytes, from the pairing TLS 1.3 session (the same value CPace uses). The app must take it from its own end of that session (not via the relay).
- The jti is spent on successful verification even if enrolment then fails: mint a fresh assertion to retry. Max 10 attempts/min; 5 consecutive failures start a cooldown (30 s doubling, cap 1 h) shared with CPace.
- Sign-in: plugin calls OT `/api/oauth/device/code` and `/token` directly (URLs configurable), verifies the access token via the JWKS (aud `statocyst`), calls relay `POST /v1/connectors/claim`, then stores ot_sub/ot_issuer/ot_jwks_url/email. Deviation: claim happens before storing (so a relay-rejected link is never stored). Unlink is local only.
- Admin endpoints (RequiresElevation): `StatocystRelay/SignIn/{Start,Poll,Status,SignOut,Settings}`.
- Beta: tag `vX.Y.Z-beta.N` -> pre-release + manifest-beta.json; version `X.Y.Z.(100+2N+REV)`.
