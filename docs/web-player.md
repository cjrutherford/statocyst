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
- Jellyfin streams use direct playback or automatic bitrate selection. The audio URL carries the
  session token because media elements cannot send authorization headers.

## Finding player features

- Open **Podcasts → Discover** to search or paste an HTTPS feed URL or Apple Podcasts show link. Subscriptions, episode progress,
  chapters, transcripts and saved episodes use the shared podcast player. If a feed blocks browser
  requests, shows selected from Apple Podcasts can fall back to Apple's episode listing after the
  show ID and feed URL are checked. Pasted RSS URLs never use that fallback. Previously opened transcripts and chapters can be read offline.
- Open **Library → Albums → Manage artwork** to review covers, filter missing covers and select an
  album to correct. **Edit artwork** is also available on each album. Changes stay in this browser.
  **Search** uses MusicBrainz and Cover Art Archive. **Search Apple** sends the artist and album
  to Apple only when selected. The editor shows which provider is busy and when to retry.
- Song radio requests Instant Mix from the track’s Jellyfin server and fills gaps with local matches.
  On supported systems, media keys control the active podcast or music queue. Video follows you
  into the compact player when leaving Now Playing.
- Import music from a file or folder picker. Open **Offline** for downloads. Keep the tab open while
  saving media. The queue retries interrupted requests and resumes unfinished items on reopen.
  Each interrupted file starts again. Settings lets you limit saved media and avoid connections
  reported as metered. Browsers without network type information continue downloading. After the first online load the service worker stores the app shell for offline startup.
  Complete original music streams can also enter a separate rolling cache when the server exposes
  the response size and, for partial responses, the full byte range. Clearing it keeps pinned media.
- **Settings** includes download quality, storage controls and a diagnostic report. Direct shares use
  HTTPS Jellyfin servers with the sharing plugin.

## Limits

- **HTTPS Jellyfin only.** The page is HTTPS, so browsers block `http://` servers (mixed content). The UI
  rejects `http://` addresses; `http://localhost` is accepted by the client but the page's own CSP
  (`connect-src 'self' ... https:`) blocks it, so local HTTP is not usable without loosening the CSP.
- **CORS.** The browser calls your Jellyfin server cross-origin, so the server (or its reverse proxy) must
  allow the player's origin and the `Authorization` header. Jellyfin's CORS hosts are configured in its
  network settings (`CorsHosts`, default `*`, i.e. any origin); I could not verify the exact dashboard
  wording offline. A restrictive reverse proxy is the usual cause: a sign-in that fails with "Could not reach
  that server" is almost always CORS.
- **Publisher access.** Browser subscriptions and downloads depend on publisher CORS support.
  A playable stream may still block downloads. The Original option saves the publisher’s file.
  Compatible browsers can also convert episodes to audio only or 480p and 720p WebM locally
  using WebCodecs. Conversion requires memory for the output and browser codec support.
- **Local storage.** Browser quotas and eviction apply. Clearing site data removes imported copies,
  artwork, subscriptions and pins. The browser cannot run native background jobs, pair a relay client
  certificate, open a data folder or provide Android Auto.
- **Tokens live in browser storage.** The Jellyfin token is kept in `localStorage`
  (`statocyst.web.sessions`) because browsers have no secure keystore; anything running on the origin can
  read it. Tokens are never logged. Serve the player on its own origin with a strict CSP.

## Build

```
pnpm run fixtures
pnpm run build:web          # nx build desktop --configuration=web
pnpm exec playwright test --config web-e2e/playwright.config.ts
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
