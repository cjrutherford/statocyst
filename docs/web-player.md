# Web player

A static, backend-free browser build of the Statocyst UI. It signs in to your Jellyfin server over HTTPS
and streams music with an `<audio>` element. It is intended to be served at `https://play.<relay-domain>`
by nginx; the deploy config lives in the statocyst-relay repository under `deploy/prod`.

## How it works

The same Angular renderer (`apps/desktop`) runs in Electron, Capacitor and the browser. In the `web`
build configuration `environments/environment.ts` is replaced by `environment.web.ts`
(`WEB_BUILD = true`), and `bridge()` falls back to a `WebBridge` when neither `window.statocyst` (Electron)
nor Capacitor native is present.

`WebBridge` extends `CapacitorBridge` (queue, settings, library state, `<audio>` playback) and registers a
browser implementation of the native `Statocyst` and `Preferences` plugins (`core/web-plugin.ts`) built on
`libs/jellyfin-client`. Its methods and result shapes mirror `StatocystPlugin.kt`. The native player methods
(`setQueue`, `play`, ...) are intentionally absent, so the bridge never enters native playback mode.

- Sign-in, Quick Connect, catalog sync and `playbackUrl` use `fetch` against the Jellyfin server.
- The synced catalog is stored in IndexedDB (memory fallback); settings and queue in `localStorage`.
- Streams are direct (`/Audio/<id>/stream?static=true`). The token is appended as `api_key` because an
  `<audio>` element cannot send headers.

## Limits

- **HTTPS Jellyfin only.** The page is HTTPS, so browsers block `http://` servers (mixed content). The UI
  rejects `http://` addresses; `http://localhost` is accepted by the client but the page's own CSP
  (`connect-src 'self' ... https:`) blocks it, so local HTTP is not usable without loosening the CSP.
- **CORS.** The browser calls your Jellyfin server cross-origin, so the server (or its reverse proxy) must
  allow the player's origin and the `Authorization` header. Jellyfin's CORS hosts are configured in its
  network settings (`CorsHosts`, default `*`, i.e. any origin); I could not verify the exact dashboard
  wording offline. A restrictive reverse proxy is the usual cause: a sign-in that fails with "Could not reach
  that server" is almost always CORS.
- **No relay, no mTLS.** Browsers cannot present the relay client certificate, so pairing and direct share
  links are not offered (`bridge().relay` is undefined).
- **No downloads or local files.** Downloads/offline, file and folder import, demo import, support bundle,
  open data folder, quit, Android Auto, song radio and external artwork are hidden or return "not available
  in the web player". Podcasts are hidden (no podcast host in the browser).
- **Tokens live in browser storage.** The Jellyfin token is kept in `localStorage`
  (`statocyst.web.sessions`) because browsers have no secure keystore; anything running on the origin can
  read it. Tokens are never logged. Serve the player on its own origin with a strict CSP.
- Streaming quality is always "original" (no transcode selection yet).

## Build

```
npm run build:web          # nx build desktop --configuration=web
```

Output: `dist/apps/web-player/browser` (base href `/`, hashed assets). The app needs no inline scripts: the
only script is the hashed module bundle. Angular component styles are inline, so a CSP needs
`style-src 'self' 'unsafe-inline'`. A suitable policy matches the meta tag in `index.html`
(`script-src 'self'`, `img-src`/`media-src`/`connect-src` allowing `https:`; tighten the last three to your
Jellyfin origin if it is fixed).

## Release

`.github/workflows/release.yml` (`web` job) builds the player and attaches
`statocyst-web-<version>.tar.gz` (contents of `browser/` at the archive root) and its `.sha256` to the
GitHub release. Deploy by extracting the archive into the nginx web root.
