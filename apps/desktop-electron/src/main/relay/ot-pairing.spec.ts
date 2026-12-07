import { Buffer } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import { OT_PAIRING_GRANT } from '@statocyst/contracts';
import { RelayError } from './errors';
import { generateDeviceKey } from './csr';
import { requestPairingAssertion } from './ot-pairing';
import { encodeOtAuth, MAX_OT_REQUEST, OT_REQUEST } from './ot-wire';
import { enrolmentJson, readEnrolment } from './pairing';
import type { FrameConnection } from './frames';
type FrameConnectionLike = FrameConnection;

const reply = (type: number, body: unknown) => Buffer.concat([Buffer.from([type]), Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]);

describe('OT request framing (PROTOCOL.md section 9)', () => {
  it('is 0x10 followed by JSON {assertion, name, csr}', () => {
    const frame = encodeOtAuth('a.b.c', Buffer.from(JSON.stringify({ name: 'Laptop', csr: 'QUJD' })));
    expect(frame[0]).toBe(OT_REQUEST);
    expect(OT_REQUEST).toBe(0x10);
    expect(JSON.parse(frame.subarray(1).toString('utf8'))).toEqual({ assertion: 'a.b.c', name: 'Laptop', csr: 'QUJD' });
  });
  it('carries a real enrolment body', () => {
    const body = JSON.parse(encodeOtAuth('jwt', enrolmentJson(generateDeviceKey(), 'Laptop')).subarray(1).toString('utf8'));
    expect(Object.keys(body).sort()).toEqual(['assertion', 'csr', 'name']);
    expect(body.csr.length).toBeGreaterThan(50);
  });
  it('refuses a request over 16 KiB', () => {
    expect(() => encodeOtAuth('jwt', Buffer.from(JSON.stringify({ name: 'x', csr: 'A'.repeat(MAX_OT_REQUEST) })))).toThrow();
  });
});

describe('requestPairingAssertion', () => {
  const base = { oauthBase: 'https://ot.test/api/oauth', refreshToken: 'rt1', connectorId: 'abcde12345', channelBindingB64: 'Yg-_' };
  it('posts the pairing grant with the binding and connector, and returns the rotated token', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ pairing_assertion: 'jwt', refresh_token: 'rt2' }), { status: 200 }));
    await expect(requestPairingAssertion({ ...base, fetchImpl: f as unknown as typeof fetch })).resolves.toEqual({ pairingAssertion: 'jwt', refreshToken: 'rt2' });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://ot.test/api/oauth/token');
    const body = new URLSearchParams(String(init.body));
    expect(Object.fromEntries(body)).toEqual({ grant_type: OT_PAIRING_GRANT, refresh_token: 'rt1', client_id: 'statocyst', connector_id: 'abcde12345', channel_binding: 'Yg-_' });
  });
  it('maps a refused grant to ot_grant_failed', async () => {
    const f = vi.fn(async () => new Response('{"error":"invalid_grant"}', { status: 400 }));
    await expect(requestPairingAssertion({ ...base, fetchImpl: f as unknown as typeof fetch })).rejects.toMatchObject({ code: 'ot_grant_failed' });
  });
  it('maps a server error and a network failure to ot_unavailable', async () => {
    await expect(requestPairingAssertion({ ...base, fetchImpl: (async () => new Response('', { status: 503 })) as unknown as typeof fetch })).rejects.toMatchObject({ code: 'ot_unavailable' });
    await expect(requestPairingAssertion({ ...base, fetchImpl: (async () => { throw new Error('down'); }) as unknown as typeof fetch })).rejects.toMatchObject({ code: 'ot_unavailable' });
  });
});

describe('OT reply handling', () => {
  const keys = generateDeviceKey();
  const conn = (frame: Buffer): FrameConnectionLike => ({ frame: async () => frame, send: () => undefined }) as never;
  it('maps an old plugin (04|03) to ot_rejected so the app falls back to CPace', async () => {
    await expect(readEnrolment(conn(Buffer.from([4, 3])), 'h.example', 'n', keys, Buffer.alloc(32), true)).rejects.toMatchObject({ code: 'ot_rejected' });
  });
  it('maps every ot_* refusal to ot_rejected, and keeps csr errors as they are', async () => {
    await expect(readEnrolment(conn(reply(7, { code: 'ot_not_linked', message: 'm' })), 'h', 'n', keys, Buffer.alloc(32), true)).rejects.toMatchObject({ code: 'ot_rejected' });
    await expect(readEnrolment(conn(reply(7, { code: 'ot_assertion_invalid', message: 'm' })), 'h', 'n', keys, Buffer.alloc(32), true)).rejects.toMatchObject({ code: 'ot_rejected' });
    await expect(readEnrolment(conn(reply(7, { code: 'csr_invalid', message: 'm' })), 'h', 'n', keys, Buffer.alloc(32), true)).rejects.toMatchObject({ code: 'csr_invalid' });
    expect(RelayError).toBeDefined();
  });
});
