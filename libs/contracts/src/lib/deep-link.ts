/**
 * `statocyst://track/<itemId>?host=<relayHost>`: the link the relay plugin's share player emits. Every platform parses it here and
 * only the validated payload travels further (Electron main to renderer, native to JS), never the raw URL.
 */
export const DEEP_LINK_SCHEME = 'statocyst';

export interface TrackDeepLink {
  kind: 'track';
  /** Jellyfin item id: 32 lowercase hex characters, dashes removed. */
  itemId: string;
  /** Lowercase hostname only: no scheme, port, path or userinfo. */
  host: string;
}

const MAX_URL_LENGTH = 512;
const ITEM_ID = /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Returns the normalised id (32 lowercase hex), or null when it is not a Jellyfin item id. */
export function normalizeItemId(raw: unknown): string | null {
  if (typeof raw !== 'string' || !ITEM_ID.test(raw)) return null;
  return raw.replace(/-/g, '').toLowerCase();
}

/** Returns the lowercase hostname, or null for anything that is not a plain DNS name. */
export function normalizeDeepLinkHost(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const host = raw.toLowerCase();
  if (host.length === 0 || host.length > 253) return null;
  return host.split('.').every((label) => LABEL.test(label)) ? host : null;
}

/** Strict parse of a `statocyst://track/<id>?host=<host>` URL. Anything else, including extra parameters, is null. */
export function parseDeepLink(raw: unknown): TrackDeepLink | null {
  if (typeof raw !== 'string' || raw.length > MAX_URL_LENGTH) return null;
  const match = /^statocyst:\/\/track\/([0-9a-fA-F-]+)\?host=([^&#?]+)$/i.exec(raw.trim());
  if (!match) return null;
  const itemId = normalizeItemId(match[1]);
  let decoded: string;
  try {
    decoded = decodeURIComponent(match[2]);
  } catch {
    return null;
  }
  const host = normalizeDeepLinkHost(decoded);
  return itemId && host ? { kind: 'track', itemId, host } : null;
}

/** Re-validates a payload received over IPC or from a native bridge. Returns a fresh object, never the input. */
export function validateTrackDeepLink(value: unknown): TrackDeepLink | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v);
  if (keys.length !== 3 || !keys.every((k) => k === 'kind' || k === 'itemId' || k === 'host')) return null;
  if (v['kind'] !== 'track') return null;
  const itemId = normalizeItemId(v['itemId']);
  const host = normalizeDeepLinkHost(v['host']);
  return itemId && host ? { kind: 'track', itemId, host } : null;
}

/** Finds the first `statocyst://` argument in a process argv (Windows/Linux pass the link there). */
export function findDeepLinkArg(argv: readonly string[]): string | null {
  return argv.find((a) => typeof a === 'string' && a.toLowerCase().startsWith(`${DEEP_LINK_SCHEME}://`)) ?? null;
}

const PRIVATE_SUFFIXES = ['.localhost', '.local', '.lan', '.home.arpa', '.internal', '.localdomain'];

/**
 * Whether a bare hostname (no port) could be a public DNS name. Purely lexical and the same rules as the Jellyfin plugin's
 * PublicHost.IsPublicDnsName: no IP literals, no localhost, no single labels, no private suffixes. No DNS lookup is made.
 */
export function isPublicShareHost(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const host = raw.trim().replace(/\.$/, '').toLowerCase();
  if (host.length === 0 || host.startsWith('[') || host.includes(':')) return false;
  if (host === 'localhost' || host.length > 253) return false;
  const labels = host.split('.');
  if (labels.length < 2) return false;
  if (!labels.every((l) => LABEL.test(l))) return false;
  if (/^\d+$/.test(labels[labels.length - 1])) return false; // IPv4 literals and numeric TLDs
  return !PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix));
}
