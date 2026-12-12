# Statocyst

Statocyst is a music and podcast player for media you already own. Point it at audio files on
your device, or at a Jellyfin server you run yourself, and it plays them on desktop, tablet,
phone and Android Auto. It is named after the jellyfish’s balance organ: a small stone in a
fluid-filled sac that tells the animal which way is up.

Three words used throughout this repository:

- **Local-first** — the library index, queue and playback state live on your device. You can
  use the player without an account. Sign in under **Settings → Account & Jellyfin → Statocyst account** on each
  device to sync saved playlists, including existing local playlists. No relay or Jellyfin
  connection is required. Each device plays matching tracks from its own library. Changes
  sync on edit, on return to the app and once a minute while it is visible.
- **Jellyfin** — free, open-source media-server software that you run on your own hardware.
  Statocyst talks to a stock server with a normal login; no plugin is required. Jellyfin is
  optional, and local files work without it.
- **The queue** — the ordered list of what plays next, including the current track and position.
  Music and podcasts each keep a saved queue; exactly one is active at a time.

The water theme, the depth markers and the “every depth” tagline are explained in
`docs/marketing/copy-guide.md` and on the landing page. “Depth” is a navigation metaphor, not a
claim about audio fidelity.

This repository includes the **MVP-1 standalone desktop player** as its reference target:
import local audio, play it through Chromium's audio transport, and keep a saved queue that
survives restarts. The same workspace also contains the Jellyfin client, Android/Android Auto
media service, podcast core and the static landing page.

Reference OS for verified evidence: **Ubuntu 26.04.1 LTS under Xwayland**. macOS and Windows are not claimed.

## Stack

| Layer | Choice |
| --- | --- |
| Workspace | Nx 24, pnpm 10 |
| Renderer | Angular 22 standalone, zoneless signals |
| Host | Electron 45 (sandboxed renderer, typed preload bridge) |
| Persistence | Embedded libSQL (`@libsql/client`) with WAL + migration ledger |
| Metadata | `music-metadata` |
| Types | TypeScript 6 compiler API + `tsc-rs` for typecheck targets |
| Tests | Vitest (unit/integration), Playwright Electron (E2E) |
| Packaging | electron-builder (`dir` target on Linux) |

## Requirements

- Node 24 LTS (`fnm use lts-latest` or equivalent)
- pnpm 10 (`corepack enable`)
- `ffmpeg` on `PATH` for the landing-page screenshot update pass
- Linux with X11/Xwayland for the Electron window; the current dev script passes `--no-sandbox` because the SUID sandbox is unavailable in the reference environment

## Run

```bash
pnpm install
pnpm dev          # build renderer + host bundles, then launch Electron
pnpm start        # same via the Nx serve target
```

Data defaults to Electron's `userData` directory. Set `STATOCYST_DATA_DIR=/tmp/statocyst` to isolate a run. Other knobs: `STATOCYST_DEMO_DIR`, `STATOCYST_LOG_CONSOLE=1`, `STATOCYST_RENDERER_URL`, `STATOCYST_DEVTOOLS=1`.

## Verify

```bash
pnpm typecheck    # tsc-rs for every project
pnpm test         # contracts, playback-core, persistence, media-library, host range tests
pnpm exec nx build desktop
node tools/build-electron.mjs

# E2E (needs an X display; evidence is written under evidence/)
XAUTHORITY=... DISPLAY=:0 pnpm exec playwright test --config e2e/playwright.config.ts
```

The E2E test imports the bundled demo (4 tracks), asserts artwork decoding, byte-range media responses, real playback position advance, pause/seek/skip, queue move/remove, settings diagnostics, and restart recovery at the restored position.

## Package

```bash
pnpm package       # electron-builder --dir -> release/linux-unpacked/statocyst
XAUTHORITY=... DISPLAY=:0 node tools/smoke-packaged.mjs
```

The packaged smoke test verifies `app.asar`, the unpacked libSQL native module, demo import, artwork, and playback.

## Landing page

The static marketing page lives in `site/`. The build first runs a screenshot update
pass (the current captures in `site/captures/` → WebP, clip posters, and two
constructed Android Auto previews), then bakes the latest stable GitHub release into the
download shelf:

```bash
pnpm site:capture                     # recapture the current Electron build into site/captures/
pnpm site:screenshots                 # convert those captures and regenerate the car previews
pnpm site:og                          # rebuild the branded 1200×630 social card (Pillow)
node tools/build-site.mjs --offline   # use the checked-in release snapshot
node tools/build-site.mjs             # use the GitHub API, fall back locally
node tools/build-site.mjs --strict    # CI mode: fail if the API or an asset is missing
node tools/build-site.mjs --no-screenshots  # skip the screenshot pass
python3 -m http.server -d _site 4173  # preview at http://127.0.0.1:4173/
```

The build also stages the signed Android APK into `_site/downloads/` and checks its size and
SHA-256 against the release API. This keeps the Android download on the Pages origin:
Chrome Android can stall at 100% on a cross-origin GitHub release asset. Desktop and iOS
assets still link to GitHub. With `--offline`, the Android link stays on GitHub because no
APK is staged.

Screenshots come from `site/captures/`; run `pnpm site:capture` after a UI change (it
requires a built Electron app). Desktop stills come from that Electron pass; the phone and
tablet stills are native Android captures (see “Android stills” below). The Android Auto
now-playing and browse previews are
generated from the app's own artwork, its real MediaLibraryService browse tree and its
shuffle/repeat/heart actions because no DHU capture exists yet. Every other screen is a
real capture. The Pages workflow (`.github/workflows/pages.yml`) uploads `_site/`. The design
direction board is `site/design-preview.html`; it is not part of the deployed site.

### Android build prerequisites

The Android build requires a **JDK 21** that includes `javac` (a JRE alone is not enough).
Android Studio's bundled JBR works. See [docs/android-toolchain.md](docs/android-toolchain.md)
for Ubuntu, macOS, Windows, Gradle and Kotlin update instructions.

### Android stills

`site/captures/phone-library-dark.png`, `phone-now-playing-dark.png` and
`tablet-library.png` come from the Android build, not the Electron renderer. The recipe
(emulator `Medium_Phone_API_36.1`, debug build, `adb` from the SDK):

```bash
node tools/generate-fixtures.mjs
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb shell monkey -p com.hopefulaspirationsindustries.statocyst -c android.intent.category.LAUNCHER 1
python3 tools/android-seed-fixtures.py --demo   # four branded tracks; omit --demo for layout tests
adb shell cmd uimode night yes                  # dark system bars behind the dark theme
```

Set the app to Settings → Appearance → Dark, then capture the library (with a track paused
so the mini player is populated) and the now-playing screen:

```bash
adb exec-out screencap -p > site/captures/phone-library-dark.png
adb exec-out screencap -p > site/captures/phone-now-playing-dark.png
```

For the tablet still, resize the display so the app lays out at 1024 × 768 dp and crop the
system bars before downscaling:

```bash
adb shell wm size 2048x1648 && adb shell wm density 320
# relaunch the app, then:
adb exec-out screencap -p > /tmp/tablet-raw.png
python3 - <<'EOF'
from PIL import Image
Image.open('/tmp/tablet-raw.png').crop((0, 48, 2048, 1584)).resize((1024, 768), Image.LANCZOS).save('site/captures/tablet-library.png')
EOF
adb shell wm size reset && adb shell wm density reset
```

Run `pnpm site:screenshots` (or the full build) afterwards.

## Beta testing

Statocyst is preparing Google Play and App Store submissions. Android and iOS testers
with real libraries, Jellyfin servers or Android Auto setups can request access through
the beta issue form:

https://github.com/cjrutherford/statocyst/issues/new?template=beta-tester.yml

## Layout

```
apps/desktop/                 Angular renderer (views, stores, audio engine)
apps/desktop-electron/        Electron main + preload
libs/contracts/               Shared playback contract, schemas, fixtures, bridge types
libs/playback-core/           Pure queue state machine and song-radio scorer
libs/recommendation/          Local recently-played and explainable recommendation model
libs/persistence/             libSQL adapter, migrations, catalog/queue storage
libs/media-library/           Bounded local scan and metadata extraction
e2e/                          Playwright acceptance test
tools/                        Build, dev, fixture generation, packaged smoke
evidence/                     Screenshots, Playwright report, verification log
statocyst-architecture-pack/  Planning pack, slice reports, roadmap
```

## Evidence

MVP-1 slice reports and the roadmap live in `statocyst-architecture-pack/evidence/S000-report.md`–`S005-report.md` and `statocyst-architecture-pack/roadmap/MILESTONES.md`. Screenshots are in `evidence/screenshots/`.

## Known limitations

- Linux is the only validated desktop target; no signed installer or auto-update.
- Local playback uses Chromium `<audio>` (MP3/FLAC/OGG/WAV demo verified), not a native media backend; gapless/crossfade are deferred.
- Custom `statocyst-media:`/`statocyst-art:` schemes must be registered before the first `BrowserWindow`; `schemes.ts` is imported first in the host entrypoint.
- Jellyfin requires a server you run; remote servers must use HTTPS. Local playback does not need
  Jellyfin or a network. Downloads play offline; streaming does not.
- Android Auto is implemented through the native Media3 service, but the landing-page head-unit
  images are constructed previews, not a Desktop Head Unit capture.
- Cross-device sync is not implemented. Recommendations are an early, explainable local mix
  from favorites, listening history and metadata; acoustic features and vector embeddings
  are not implemented. See `docs/recommendations.md`. Android Auto and CarPlay now expose
  the phone-built “For you” mixes; CarPlay still needs a macOS/Xcode entitlement build
  before release. Android Automotive OS has a full Compose surface, verified on an Android
  Automotive OS emulator; a real head unit and Play automotive review remain external
  gates. Car surfaces fall back to a native four-mix ranking when the phone snapshot is
  missing or stale. See `docs/car-surfaces.md` and `docs/car-recommender.md`.
- Chrome on Android can leave a completed sideloaded APK at 100% in its download UI. The
  landing page stages the APK on the Pages origin to avoid the cross-origin GitHub download
  path. If Chrome still stalls, the file is usually already in `Downloads`; this is a
  Chrome finalization bug, not a corrupt APK.
- Fixture audio under `fixtures/audio` is generated by `pnpm fixtures` and gitignored; the reproducible demo media lives in `resources/demo`.
