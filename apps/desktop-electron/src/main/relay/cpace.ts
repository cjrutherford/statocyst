// CPace-X25519-SHA512 (draft-irtf-cfrg-cpace-20) plus the Statocyst key confirmation, per
// statocyst-relay-plugin/PROTOCOL.md section 2. node:crypto only; the Elligator2 field math is constant-time (fieldct.ts).
import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { elligator2, unpack } from './fieldct';

const DSI = Buffer.from('CPace255');
const sha512 = (b: Buffer): Buffer => createHash('sha512').update(b).digest();

export function prependLen(d: Buffer): Buffer {
  let n = d.length;
  const out: number[] = [];
  for (;;) {
    out.push(n < 128 ? n : (n & 0x7f) + 0x80);
    n >>= 7;
    if (n === 0) break;
  }
  return Buffer.concat([Buffer.from(out), d]);
}
export const lvCat = (...parts: Buffer[]): Buffer => Buffer.concat(parts.map(prependLen));

export function generatorString(prs: Buffer, ci: Buffer, sid: Buffer, sIn = 128): Buffer {
  const zpad = Math.max(0, sIn - prependLen(prs).length - prependLen(DSI).length - 1);
  return lvCat(DSI, prs, Buffer.alloc(zpad), ci, sid);
}

export function calculateGenerator(prs: Buffer, ci: Buffer, sid: Buffer): Buffer {
  const h = Buffer.from(sha512(generatorString(prs, ci, sid)).subarray(0, 32));
  h[31] = (h[31] as number) & 0x7f;
  return Buffer.from(elligator2(unpack(h)));
}

const PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const SPKI = Buffer.from('302a300506032b656e032100', 'hex');

/** X25519; throws on a low-order result (all-zero output). */
export function x25519(scalar: Buffer, u: Buffer): Buffer {
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8, scalar]), format: 'der', type: 'pkcs8' });
  const pub = createPublicKey({ key: Buffer.concat([SPKI, u]), format: 'der', type: 'spki' });
  let out: Buffer;
  try {
    out = diffieHellman({ privateKey: priv, publicKey: pub });
  } catch {
    throw new Error('low-order point'); // OpenSSL refuses an all-zero shared secret
  }
  let acc = 0;
  for (const b of out) acc |= b; // constant-time zero test
  if (acc === 0) throw new Error('low-order point');
  return out;
}

export function ciFor(cb: Buffer): Buffer {
  return lvCat(Buffer.from('statocyst-relay/pair/v1'), cb);
}

export function share(prs: Buffer, ci: Buffer, sid: Buffer, y: Buffer): Buffer {
  return x25519(y, calculateGenerator(prs, ci, sid));
}

export function derive(
  y: Buffer,
  peerY: Buffer,
  sid: Buffer,
  Ya: Buffer,
  adA: Buffer,
  Yb: Buffer,
  adB: Buffer,
): { isk: Buffer; macKey: Buffer } {
  const K = x25519(y, peerY);
  const isk = sha512(
    Buffer.concat([lvCat(Buffer.concat([DSI, Buffer.from('_ISK')]), sid, K), lvCat(Ya, adA), lvCat(Yb, adB)]),
  );
  const macKey = sha512(Buffer.concat([Buffer.from('CPaceMac'), sid, isk]));
  return { isk, macKey };
}

export const tag = (macKey: Buffer, Y: Buffer, ad: Buffer): Buffer =>
  createHmac('sha256', macKey).update(lvCat(Y, ad)).digest();

export const ctEq = (a: Buffer, b: Buffer): boolean => a.length === b.length && timingSafeEqual(a, b);

export class CpaceError extends Error {
  constructor(
    readonly kind: 'identity' | 'confirmation' | 'format',
    message: string,
  ) {
    super(message);
    this.name = 'CpaceError';
  }
}

export interface InitiatorOptions {
  /** The 6 secret characters, ASCII. */
  prs: string | Buffer;
  /** TLS exporter channel binding (32 bytes). */
  cb: Buffer;
  sid: Buffer;
  /** SHA-256 of the device public key SPKI. */
  deviceFp: Buffer;
  /** When the app already holds a pin, abort if the plugin presents a different identity. */
  expectPlugin?: Buffer;
  /** Fixed scalar, for tests only. */
  y?: Buffer;
}

export class Initiator {
  private readonly prs: Buffer;
  private readonly ci: Buffer;
  private readonly sid: Buffer;
  private readonly adA: Buffer;
  private readonly expectPlugin?: Buffer;
  private readonly y: Buffer;
  private Ya: Buffer = Buffer.alloc(0);

  constructor(options: InitiatorOptions) {
    this.prs = Buffer.from(options.prs);
    this.ci = ciFor(options.cb);
    this.sid = options.sid;
    this.adA = options.deviceFp;
    this.expectPlugin = options.expectPlugin;
    this.y = options.y ?? randomBytes(32);
  }

  /** Message 1: `01 | Ya | ADa`. */
  msg1(): Buffer {
    this.Ya = share(this.prs, this.ci, this.sid, this.y);
    return Buffer.concat([Buffer.from([1]), this.Ya, this.adA]);
  }

  /** Verifies message 2 and returns message 3 plus the plugin identity (the pin). Throws CpaceError; send nothing then. */
  onMsg2(m: Buffer): { msg3: Buffer; pin: Buffer } {
    if (m.length !== 97 || m[0] !== 2) throw new CpaceError('format', 'bad message 2');
    const Yb = m.subarray(1, 33);
    const adB = m.subarray(33, 65);
    const Tb = m.subarray(65);
    if (this.expectPlugin && !ctEq(adB, this.expectPlugin)) {
      throw new CpaceError('identity', 'plugin identity does not match the pin');
    }
    const { macKey } = derive(this.y, Yb, this.sid, this.Ya, this.adA, Yb, adB);
    if (!ctEq(tag(macKey, Yb, adB), Tb)) {
      throw new CpaceError('confirmation', 'responder confirmation failed');
    }
    return { msg3: Buffer.concat([Buffer.from([3]), tag(macKey, this.Ya, this.adA)]), pin: Buffer.from(adB) };
  }
}

/** Responder, used by tests to exercise the initiator end to end. */
export class Responder {
  private readonly prs: Buffer;
  private readonly ci: Buffer;
  private readonly sid: Buffer;
  private readonly adB: Buffer;
  private readonly y: Buffer;
  private Ya: Buffer = Buffer.alloc(0);
  private adA: Buffer = Buffer.alloc(0);
  private macKey: Buffer = Buffer.alloc(0);

  constructor(options: { prs: string | Buffer; cb: Buffer; sid: Buffer; pluginId: Buffer; y?: Buffer }) {
    this.prs = Buffer.from(options.prs);
    this.ci = ciFor(options.cb);
    this.sid = options.sid;
    this.adB = options.pluginId;
    this.y = options.y ?? randomBytes(32);
  }

  onMsg1(m: Buffer): Buffer {
    if (m.length !== 65 || m[0] !== 1) throw new CpaceError('format', 'bad message 1');
    this.Ya = Buffer.from(m.subarray(1, 33));
    this.adA = Buffer.from(m.subarray(33));
    const Yb = share(this.prs, this.ci, this.sid, this.y);
    this.macKey = derive(this.y, this.Ya, this.sid, this.Ya, this.adA, Yb, this.adB).macKey;
    return Buffer.concat([Buffer.from([2]), Yb, this.adB, tag(this.macKey, Yb, this.adB)]);
  }

  onMsg3(m: Buffer): { deviceFp: Buffer } {
    if (m.length !== 33 || m[0] !== 3) throw new CpaceError('format', 'bad message 3');
    if (!ctEq(tag(this.macKey, this.Ya, this.adA), m.subarray(1))) {
      throw new CpaceError('confirmation', 'initiator confirmation failed');
    }
    return { deviceFp: this.adA };
  }
}
