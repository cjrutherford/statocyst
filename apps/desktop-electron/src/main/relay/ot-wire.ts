// OT-mode wire framing of `statocyst-pair/1` (statocyst-relay-plugin PROTOCOL.md section 9).
//
// Same TLS session, ALPN and u32 big-endian framing as CPace. The first frame's first byte selects the mode: 0x01 CPace,
// 0x10 OT. Request (max 16 KiB): `10 | JSON {"assertion", "name", "csr"}`. Reply `06|JSON` or `07|JSON {code,message}`;
// a plugin without OT support answers `04|03`.
import { Buffer } from 'node:buffer';

export const OT_REQUEST = 0x10;
export const MAX_OT_REQUEST = 16 * 1024;

/** Builds the app's one OT-mode message: the pairing assertion plus the enrolment data (`{"name","csr"}` JSON). */
export function encodeOtAuth(assertion: string, enrolment: Buffer): Buffer {
  const { name, csr } = JSON.parse(enrolment.toString('utf8')) as { name: string; csr: string };
  const frame = Buffer.concat([Buffer.from([OT_REQUEST]), Buffer.from(JSON.stringify({ assertion, name, csr }))]);
  if (frame.length > MAX_OT_REQUEST) throw new Error('OT pairing request is too large.');
  return frame;
}
