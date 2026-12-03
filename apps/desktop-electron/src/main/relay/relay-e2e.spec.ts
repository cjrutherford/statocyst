import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import https from 'node:https';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RollingThroughput } from '@statocyst/playback-core';
import { authenticate, listAudioItems } from '@statocyst/jellyfin-client';
import type { ClientIdentity } from '@statocyst/jellyfin-client';
import type { TokenCodec } from '../credential-store';
import { proxyRemoteStream } from '../protocol';
import { RelayService, devOverrides } from './service';
import { ShareClient } from './shares';
import { RelayStore } from './store';

vi.mock('electron', () => ({ protocol: { handle: vi.fn(), registerSchemesAsPrivileged: vi.fn() }, net: {} }));

/**
 * Opt-in end-to-end harness for the relay against the spikes/s3 local stack (SWAG + Pebble +
 * the plugin, on Jellyfin 10.10.7 or 12.4). Run via scripts/relay-e2e.sh, which brings the stack
 * up and down. Gated: STATOCYST_RELAY_E2E=1. The spikes/p2 stack (real control plane, random tunnel id) is
 * targeted with STATOCYST_RELAY_E2E_HOST / _JF / _EDGE / _PEBBLE / _USER / _PASS (see spikes/p2/run.sh).
 */
const RUN = process.env['STATOCYST_RELAY_E2E'] === '1';
const JF = process.env['STATOCYST_RELAY_E2E_JF'] ?? 'http://127.0.0.1:18097';
const EDGE = process.env['STATOCYST_RELAY_E2E_EDGE'] ?? '172.29.0.10';
const PEBBLE = process.env['STATOCYST_RELAY_E2E_PEBBLE'] ?? '172.29.0.14';
const MINICA = process.env['STATOCYST_RELAY_E2E_MINICA'] ?? '';
const HOST = process.env['STATOCYST_RELAY_E2E_HOST'] ?? 'abcde12345.tunnel.localtest';
const ADMIN_USER = process.env['STATOCYST_RELAY_E2E_USER'] ?? 'admin';
const ADMIN_PASS = process.env['STATOCYST_RELAY_E2E_PASS'] ?? 's1-test-pass';
const identity: ClientIdentity = { client: 'Statocyst', device: 'relay-e2e', deviceId: 'relay-e2e-1', version: '0.0.0' };

class PlainCodec implements TokenCodec {
  isAvailable() { return Promise.resolve(true); }
  encrypt(s: string) { return Promise.resolve(`c:${Buffer.from(s).toString('base64')}`); }
  decrypt(s: string) { return Promise.resolve(Buffer.from(s.slice(2), 'base64').toString()); }
}

async function adminJson(token: string, method: string, path: string): Promise<{ status: number; json: any }> {
  const res = await fetch(JF + path, {
    method,
    headers: { Authorization: `MediaBrowser Client="e2e", Device="e2e", DeviceId="e2e", Version="1", Token="${token}"` },
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

function pebbleRoot(): Promise<string> {
  const ca = readFileSync(MINICA);
  return new Promise((resolve, reject) => {
    https
      .get(`https://${PEBBLE}:15000/roots/0`, { ca, servername: 'pebble', checkServerIdentity: () => undefined }, (s) => {
        const chunks: Buffer[] = [];
        s.on('data', (c) => chunks.push(c));
        s.on('end', () => resolve(Buffer.concat(chunks).toString()));
      })
      .on('error', reject);
  });
}

describe.skipIf(!RUN)('relay end to end (real main-process modules)', () => {
  let dir: string;
  let relay: RelayService;
  let token = '';
  let rootPem = '';

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'relay-e2e-'));
    const rootPath = join(dir, 'root.pem');
    rootPem = await pebbleRoot();
    writeFileSync(rootPath, rootPem);
    const overrides = devOverrides(
      { STATOCYST_RELAY_EXTRA_CA: rootPath, STATOCYST_RELAY_RESOLVE: `${HOST}=${EDGE}` } as NodeJS.ProcessEnv,
      false,
    );
    relay = new RelayService({ store: new RelayStore({ path: join(dir, 'relay.json'), codec: new PlainCodec() }), overrides });
    await relay.init();
    const auth = await fetch(`${JF}/Users/AuthenticateByName`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: 'MediaBrowser Client="e2e", Device="e2e", DeviceId="e2e", Version="1"',
      },
      body: JSON.stringify({ Username: ADMIN_USER, Pw: ADMIN_PASS }),
    });
    token = ((await auth.json()) as { AccessToken: string }).AccessToken;
  }, 60_000);

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('pairs with the admin-issued code, lists a library item and plays with Range via the relay', async () => {
    const code = (await adminJson(token, 'GET', '/StatocystRelay/Pairing/Code')).json;
    const codeText: string = code.code ?? code.Code ?? code.pairingCode ?? code.PairingCode;
    expect(codeText).toMatch(/^[0-9A-Z]{4}-?[0-9A-Z]{6}$/i);

    // SWAG obtains its Pebble certificate asynchronously after a cold start; wait for the tunnel.
    let paired = await relay.pair(HOST, codeText, 'Relay E2E');
    for (let i = 0; i < 40 && !paired.ok && ['tls_failed', 'unreachable'].includes(paired.error.code); i++) {
      await new Promise((r) => setTimeout(r, 3000));
      paired = await relay.pair(HOST, codeText, 'Relay E2E');
    }
    expect(JSON.stringify(paired)).toContain('"ok":true');
    expect(relay.status()).toMatchObject({ paired: true, relayHost: HOST });

    const devices = (await adminJson(token, 'GET', '/StatocystRelay/Devices')).json as Array<Record<string, unknown>>;
    expect(JSON.stringify(devices)).toContain('Relay E2E');

    // Everything below goes over https://<relay host>, i.e. pinned mTLS via relay.fetch.
    const base = `https://${HOST}`;
    const auth = await authenticate(base, ADMIN_USER, ADMIN_PASS, identity, relay.fetch);
    let items: Awaited<ReturnType<typeof listAudioItems>>['items'] = [];
    for (let i = 0; i < 30 && items.length === 0; i++) {
      items = (await listAudioItems(base, auth.user.id, auth.accessToken, identity, { limit: 50 }, relay.fetch)).items;
      if (items.length === 0) await new Promise((r) => setTimeout(r, 2000));
    }
    expect(items.length).toBeGreaterThan(0);
    const item = items.find((i) => /big/i.test(i.name ?? '')) ?? items[0];

    const res = await proxyRemoteStream(
      { kind: 'jellyfin', serverUrl: base, itemId: item.id, token: auth.accessToken },
      new Request('statocyst-media://track/e2e', { headers: { range: 'bytes=1000-1999' } }),
      identity,
      new RollingThroughput(8000),
      { fetchImpl: relay.fetch },
    );
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toMatch(/^bytes 1000-1999\//);
    expect((await res.arrayBuffer()).byteLength).toBe(1000);

    // A relay-bypassing request must be refused: the tunnel enforces client certificates.
    await expect(fetch(`${base}/System/Info/Public`)).rejects.toBeDefined();
  }, 120_000);
  it('creates, lists and revokes a share link with the desktop share client; the link serves the tap page anonymously', async () => {
    expect(relay.status().paired).toBe(true);
    const base = `https://${HOST}`;
    const auth = await authenticate(base, ADMIN_USER, ADMIN_PASS, identity, relay.fetch);
    let items: Awaited<ReturnType<typeof listAudioItems>>['items'] = [];
    for (let i = 0; i < 30 && items.length === 0; i++) {
      items = (await listAudioItems(base, auth.user.id, auth.accessToken, identity, { limit: 50 }, relay.fetch)).items;
      if (items.length === 0) await new Promise((r) => setTimeout(r, 2000));
    }
    const shares = new ShareClient({
      status: () => relay.status(),
      fetch: relay.fetch,
      resolveServer: async () => ({ serverUrl: base, token: auth.accessToken }),
    });

    const created = await shares.createShare('srv', items[0].id, 24);
    expect(JSON.stringify(created)).toContain('"ok":true');
    if (!created.ok) return;
    expect(created.value.url).toMatch(new RegExp(`^https://${HOST.replace(/\./g, '\\.')}/s/`));

    const listed = await shares.listShares('srv');
    expect(listed.ok && listed.value.some((s) => s.id === created.value.id && s.status === 'active')).toBe(true);

    // Anonymous (no device certificate) GET: the tap page, which a plain GET must not consume.
    const page = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      https
        .get(
          { host: EDGE, servername: HOST, path: new URL(created.value.url).pathname, headers: { Host: HOST }, ca: rootPem, checkServerIdentity: () => undefined },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString() }));
          },
        )
        .on('error', reject);
    });
    expect(page.status).toBe(200);
    expect(page.text.toLowerCase()).toMatch(/tap|play/);
    const again = await shares.listShares('srv');
    expect(again.ok && again.value.find((s) => s.id === created.value.id)?.status).toBe('active');

    expect(await shares.deleteShare('srv', created.value.id)).toEqual({ ok: true, value: null });
    expect(await shares.deleteShare('srv', created.value.id)).toMatchObject({ ok: false, error: { code: 'not_found' } });

    // A server that is not the relay host is refused before any request is made.
    const other = new ShareClient({
      status: () => relay.status(),
      fetch: relay.fetch,
      resolveServer: async () => ({ serverUrl: 'https://jellyfin.example.invalid', token: 't' }),
    });
    expect(await other.listShares('x')).toMatchObject({ ok: false, error: { code: 'not_relay_server' } });
  }, 120_000);
});
