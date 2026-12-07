import type { RelayError, RelayStatus } from './bridge';

/**
 * Statocyst account (Optimistic Tanuki OAuth) shared types. Contract: docs/linked-accounts-plan.md, "Revision 2026-12-06".
 * The refresh token is the only long-lived secret; it lives in native secure storage and goes only to OT.
 */
export const OT_CLIENT_ID = 'statocyst';
export const OT_DEFAULT_OAUTH_BASE = 'https://optimistic-tanuki.com/api/oauth';
export const DEFAULT_RELAY_API_BASE = 'https://relay.statocyst.app';
/** Desktop and mobile redirect (the app registers the `statocyst://` scheme). */
export const OT_NATIVE_REDIRECT_URI = 'statocyst://auth/callback';
/** Web build redirect. */
export const OT_WEB_REDIRECT_URI = 'https://play.statocyst.app/auth/callback';
export const OT_PAIRING_GRANT = 'urn:statocyst:params:oauth:grant-type:pairing';

/** A validated `statocyst://auth/callback?code=..&state=..` (or `?error=..&state=..`). Only this payload crosses IPC. */
export interface AuthCallbackLink {
  kind: 'auth-callback';
  state: string;
  code?: string;
  error?: string;
}

const MAX_CALLBACK_LENGTH = 2048;
const PARAM = /^[A-Za-z0-9._~+\/=-]{1,1024}$/;

function cleanParam(value: string | null): string | undefined | null {
  if (value === null) return undefined;
  return PARAM.test(value) ? value : null;
}

/** Strict parse of an OAuth callback query on any redirect URI. Returns null for anything that is not a well-formed callback. */
export function parseAuthCallbackQuery(search: string): AuthCallbackLink | null {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const state = cleanParam(params.get('state'));
  const code = cleanParam(params.get('code'));
  const error = cleanParam(params.get('error'));
  if (!state || code === null || error === null) return null;
  if (!code && !error) return null;
  const link: AuthCallbackLink = { kind: 'auth-callback', state };
  if (code) link.code = code;
  if (error) link.error = error;
  return link;
}

/** Strict parse of `statocyst://auth/callback?...`. */
export function parseAuthCallback(raw: unknown): AuthCallbackLink | null {
  if (typeof raw !== 'string' || raw.length > MAX_CALLBACK_LENGTH) return null;
  const match = /^statocyst:\/\/auth\/callback(\?[^#]*)?(?:#.*)?$/i.exec(raw.trim());
  if (!match || !match[1]) return null;
  return parseAuthCallbackQuery(match[1]);
}

/** Re-validates an auth callback payload received over IPC or from a native bridge. Returns a fresh object. */
export function validateAuthCallback(value: unknown): AuthCallbackLink | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v['kind'] !== 'auth-callback') return null;
  if (!Object.keys(v).every((k) => k === 'kind' || k === 'state' || k === 'code' || k === 'error')) return null;
  const query = new URLSearchParams();
  for (const key of ['state', 'code', 'error']) {
    const item = v[key];
    if (item === undefined) continue;
    if (typeof item !== 'string') return null;
    query.set(key, item);
  }
  return parseAuthCallbackQuery(query.toString());
}

/** Native secure storage for the OT refresh token (Electron safeStorage, Android EncryptedSharedPreferences, iOS Keychain). */
export interface AuthBridge {
  /** False when no secure storage is available; callers must then keep the token in memory only. */
  available(): Promise<boolean>;
  getRefreshToken(): Promise<string | null>;
  /** `null` deletes it. */
  setRefreshToken(token: string | null): Promise<void>;
}

/**
 * Result of an OT-mode pairing. `refreshToken` is the rotated token and is present whenever the OT pairing grant succeeded,
 * even when a later step failed, because the old token is already spent. The caller must persist it.
 */
export type RelayOtPairResult =
  | { ok: true; value: RelayStatus; refreshToken?: string }
  | { ok: false; error: RelayError; refreshToken?: string };
