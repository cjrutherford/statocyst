# Statocyst responsive design audit · 25 December 2026

## Summary

Reviewed the path from the marketing site through relay setup, account approval and Android Automotive playback. Local builds and automated checks cover the states below. No production rollout or live identity provider was involved.

## Breakpoint coverage

| Surface | Widths or device | Checks |
|---|---|---|
| Marketing | 320, 375, 390, 768, 1024, 1121, 1280, 1536 CSS pixels | Visible text and controls, focus return, reduced motion, keyboard tabs |
| Dashboard, billing, servers and admin | 320, 375, 768, 1024, 1280, 1536 CSS pixels | 48 rendered layouts across light and dark modes |
| Plugin, OAuth approval and server pairing | 320, 375, 768 CSS pixels at 100% and 200% text | Long hostnames, codes and 64-character fingerprints |
| Automotive | Android 15, 1024 × 768 emulator | Default, 150% and 200% font scale, parked and simulated driving states |

## Route-by-route findings

- **Marketing** — small screens previously hid primary navigation. The menu now supports keyboard navigation and Escape. Updated Ocean colors, icon, focus visibility and control sizing. Copy distinguishes direct playback from optional relay billing.
- **Relay** — bounded the minimum width of nested pricing and server grids and let controls and text wrap inside narrow cards. Exercised signed-in HTML rendered by Go handlers with test providers.
- **Account approval** — standalone plugin markup and hosted OAuth templates exceeded 320 pixels with long codes and enlarged text. They reflowed after the fixes. The plugin check used its HTML without the live Jellyfin host theme. OAuth tests used sample branding variables.
- **Car** — enlarged text previously split navigation labels and pushed mix titles into the play icon. The sidebar grows with the text and scrolls, and large text uses one mix per row. The car now identifies itself correctly during pairing. History stays off by default and the empty state says why.

## Library analysis

The player and embedded setup reuse the Angular Jellyfin panel. The native player uses Compose semantics and the same jellyfish icon as Relay. The hosted OAuth layout is shared by all clients. The plugin keeps Jellyfin controls. CarPlay artwork now uses Ocean tones and passed Swift syntax parsing.

## Prioritized fix list

- **High, addressed** — restore mobile navigation, fit approval codes and relay forms, and make car setup and library navigation usable with enlarged text.
- **Medium, addressed** — align brand colors and account copy, announce plugin sign-in status, and clarify the disabled listening history state.
- **Remaining checks** — screen reader walkthroughs, real vehicle restrictions, projected Android Auto and Apple CarPlay. Automotive debug driving mode verifies the restricted UI only.

## E2E test coverage

The [site regression test](../../e2e/site-responsive.spec.ts) runs with the Playwright suite. An additional axe-core scan found no violations for WCAG 2.0/2.1 A and AA rules on the offline-built site at 375 and 1280 pixels and one viewport on each of the four relay pages. This is a sample, not a conformance certification.

On the StatocystAAOS emulator a fresh test Jellyfin 12.4 server connected via loopback. Sign-in and sync imported two generated tracks. Media3 reported advancing playback, pause, resume and a switch from Big to Tone. Both tracks remained available after restarting the app. The restricted-mode debug flag hid Setup. Restored the original font scale after testing. The emulator used no audio output, so audible quality was not assessed.
