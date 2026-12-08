import { CapacitorHttp } from '@capacitor/core';

/**
 * A `fetch` for the Optimistic Tanuki token endpoints on Android and iOS.
 *
 * The Capacitor WebView's origin (`https://localhost`, `capacitor://localhost`) is not a Statocyst web origin, so OT's
 * gateway refuses a WebView `fetch` to /api/oauth/token (CORS preflight fails, then "cross-site browser mutation").
 * CapacitorHttp sends the request from native code, which sends no Origin header, the same way the native pairing
 * code already calls /token.
 *
 * Only string bodies are supported (the OAuth calls send form-encoded strings). Network failures reject, like `fetch`.
 */
/** JSON bodies go as an object so CapacitorHttp serialises them once (a string would be sent double-encoded). */
function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

export const nativeFetch: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((value, key) => (headers[key] = value));
  const body = init?.body;
  if (body != null && typeof body !== 'string') throw new TypeError('nativeFetch only sends string bodies.');
  const form = (headers['content-type'] ?? '').includes('application/x-www-form-urlencoded');
  const json = (headers['content-type'] ?? '').includes('application/json');
  const result = await CapacitorHttp.request({
    url,
    method: init?.method ?? 'GET',
    headers,
    // Form bodies go as an object: CapacitorHttp form-encodes each field natively on Android and iOS.
    data: body == null ? undefined : form ? Object.fromEntries(new URLSearchParams(body)) : json ? parseJson(body) : body,
    responseType: 'text',
  });
  const text = typeof result.data === 'string' ? result.data : JSON.stringify(result.data ?? null);
  const status = result.status;
  // Response forbids a body on these statuses.
  const nullBody = status === 204 || status === 205 || status === 304;
  return new Response(nullBody ? null : text, { status, headers: result.headers });
};
