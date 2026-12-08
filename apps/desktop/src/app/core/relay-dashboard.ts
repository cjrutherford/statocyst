/** Opening the relay's hosted dashboard already signed in. Framework-free; the dashboard itself lives in the private relay. */

export type DashboardClient = 'app' | 'web';

/** The relay sends the browser here after checkout (native app only). */
export const RELAY_DONE_URL = 'statocyst://relay/done';

export interface WebTicketDeps {
  fetch: typeof fetch;
  apiBase: string;
  auth: { getAccessToken(): Promise<string>; refresh(): Promise<string>; invalidateAccessToken(): void };
}

/** Plain sign-in page, used when a one-time ticket is unavailable (older relay, 401, offline). */
export function relayLoginUrl(apiBase: string, returnTo: string): string {
  return `${apiBase}/login?return_to=${encodeURIComponent(returnTo)}`;
}

/** Requests a one-time sign-in URL for the dashboard. Resolves to the fallback login URL on any failure; never throws. */
export async function requestWebTicket(deps: WebTicketDeps, returnTo: string, client: DashboardClient): Promise<{ url: string; ticket: boolean }> {
  const fallback = { url: relayLoginUrl(deps.apiBase, returnTo), ticket: false };
  const call = (token: string): Promise<Response> =>
    deps.fetch(`${deps.apiBase}/v1/me/web-ticket`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ return_to: returnTo, client }),
    });
  try {
    let response = await call(await deps.auth.getAccessToken());
    if (response.status === 401) {
      deps.auth.invalidateAccessToken();
      response = await call(await deps.auth.refresh());
    }
    if (response.status !== 200) return fallback;
    const body = (await response.json()) as { url?: unknown };
    return isRelayUrl(body?.url, deps.apiBase) ? { url: body.url as string, ticket: true } : fallback;
  } catch {
    return fallback;
  }
}

/** The ticket URL must be https on the relay's own origin (or the same http localhost origin in dev). */
function isRelayUrl(value: unknown, apiBase: string): boolean {
  if (typeof value !== 'string') return false;
  try {
    return new URL(value).origin === new URL(apiBase).origin;
  } catch {
    return false;
  }
}

/** True for the post-checkout link `statocyst://relay/done` (query and fragment ignored). */
export function isRelayDoneLink(raw: unknown): boolean {
  return typeof raw === 'string' && /^statocyst:\/\/relay\/done\/?(?:[?#].*)?$/i.test(raw.trim());
}
