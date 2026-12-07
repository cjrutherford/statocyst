import { findDeepLinkArg, parseAuthCallback, parseDeepLink, type AuthCallbackLink, type TrackDeepLink } from '@statocyst/contracts';

/** What the shell forwards to the renderer: a track link, or the OAuth callback of a Statocyst account sign-in. */
export type AppDeepLink = TrackDeepLink | AuthCallbackLink;

/** Extracts and validates a `statocyst://` link from a process argv (Windows/Linux, first and second instance). */
export function deepLinkFromArgv(argv: readonly string[]): AppDeepLink | null {
  const raw = findDeepLinkArg(argv);
  return parseDeepLink(raw) ?? parseAuthCallback(raw);
}

/**
 * Holds the most recent validated deep link until the renderer has attached its listener, then delivers it. Only a validated
 * payload is ever stored or sent; a raw URL never reaches the renderer. A newer link replaces an undelivered older one.
 */
export class DeepLinkInbox {
  private pending: AppDeepLink | null = null;
  private ready = false;

  constructor(
    private readonly send: (link: AppDeepLink) => boolean,
    private readonly log: (event: string, meta: Record<string, unknown>) => void = () => undefined,
  ) {}

  /** Accepts a raw URL from the OS. Returns the validated link, or null (and logs) when it is malformed. */
  accept(raw: string | null | undefined): AppDeepLink | null {
    if (!raw) return null;
    const link = parseDeepLink(raw) ?? parseAuthCallback(raw);
    if (!link) {
      this.log('deeplink.rejected', { length: raw.length });
      return null;
    }
    this.pending = link;
    this.flush();
    return link;
  }

  /** The renderer attached its listener. */
  markReady(): void {
    this.ready = true;
    this.flush();
  }

  /** The window went away; links wait for the next renderer. */
  markNotReady(): void {
    this.ready = false;
  }

  private flush(): void {
    if (!this.ready || !this.pending) return;
    if (this.send(this.pending)) this.pending = null;
  }
}
