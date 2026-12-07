/**
 * Build-time flag. The `web` configuration swaps this file for `environment.web.ts`.
 * A plain exported boolean (not an object) so the bundler can drop the web-only code from the
 * Electron and Android builds.
 */
export const WEB_BUILD = false as boolean;
