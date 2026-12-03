// Constant-time GF(2^255-19) arithmetic for the CPace Elligator2 map. The generator derivation takes the (secret)
// pairing code as input, so no branch, index or early exit may depend on it. Representation: 16 limbs of 16 bits in
// number[] (TweetNaCl layout); products stay below 2^53. All loops run over public bounds and every exponent is a
// fixed public constant. BigInt is deliberately not used (variable-time multiplication/division in V8).
// Residual assumption: V8 double and int32 arithmetic is data-independent on the supported CPUs.

type Fe = number[];

const A_CURVE = 486662;
const A_HALF = 243331;

const fe = (): Fe => new Array<number>(16).fill(0);
export const feFromInt = (v: number): Fe => {
  const o = fe();
  o[0] = v;
  return o;
};

/** Decodes 32 little-endian bytes (bit 255 ignored). */
export function unpack(b: Uint8Array): Fe {
  const o = fe();
  for (let i = 0; i < 16; i++) o[i] = (b[2 * i] as number) + (b[2 * i + 1] as number) * 256;
  o[15] = (o[15] as number) & 0x7fff;
  return o;
}

function carry(o: Fe): void {
  for (let i = 0; i < 16; i++) {
    o[i] = (o[i] as number) + 65536;
    const c = Math.floor((o[i] as number) / 65536);
    const j = i < 15 ? i + 1 : 0;
    o[j] = (o[j] as number) + (c - 1) + (i === 15 ? 37 * (c - 1) : 0);
    o[i] = (o[i] as number) - c * 65536;
  }
}

// Swap p and q when b is 1, without branching (int32 limb values after carry).
function select(p: Fe, q: Fe, b: number): void {
  const c = ~(b - 1);
  for (let i = 0; i < 16; i++) {
    const t = c & ((p[i] as number) ^ (q[i] as number));
    p[i] = (p[i] as number) ^ t;
    q[i] = (q[i] as number) ^ t;
  }
}

/** Fully reduced 32-byte little-endian encoding. */
export function pack(n: Fe): Uint8Array {
  const t = n.slice();
  const m = fe();
  carry(t);
  carry(t);
  carry(t);
  for (let j = 0; j < 2; j++) {
    m[0] = (t[0] as number) - 0xffed;
    for (let i = 1; i < 15; i++) {
      m[i] = (t[i] as number) - 0xffff - (((m[i - 1] as number) >> 16) & 1);
      m[i - 1] = (m[i - 1] as number) & 0xffff;
    }
    m[15] = (t[15] as number) - 0x7fff - (((m[14] as number) >> 16) & 1);
    const b = ((m[15] as number) >> 16) & 1;
    m[14] = (m[14] as number) & 0xffff;
    select(t, m, 1 - b);
  }
  const o = new Uint8Array(32);
  for (let i = 0; i < 16; i++) {
    o[2 * i] = (t[i] as number) & 0xff;
    o[2 * i + 1] = (t[i] as number) >> 8;
  }
  return o;
}

export const add = (a: Fe, b: Fe): Fe => a.map((v, i) => v + (b[i] as number));
export const sub = (a: Fe, b: Fe): Fe => a.map((v, i) => v - (b[i] as number));

export function mul(a: Fe, b: Fe): Fe {
  const t = new Array<number>(31).fill(0);
  for (let i = 0; i < 16; i++) {
    for (let j = 0; j < 16; j++) t[i + j] = (t[i + j] as number) + (a[i] as number) * (b[j] as number);
  }
  for (let i = 0; i < 15; i++) t[i] = (t[i] as number) + 38 * (t[i + 16] as number);
  const o = t.slice(0, 16);
  carry(o);
  carry(o);
  return o;
}
export const sqr = (a: Fe): Fe => mul(a, a);

// x to a fixed public exponent: topBit is the highest set bit, bit(a) the public exponent bits below it.
function powFixed(x: Fe, topBit: number, bit: (a: number) => boolean): Fe {
  let c = x.slice();
  for (let a = topBit - 1; a >= 0; a--) {
    c = sqr(c);
    if (bit(a)) c = mul(c, x);
  }
  return c;
}

/** x^(p-2); 0 maps to 0. */
export const inv0 = (x: Fe): Fe => powFixed(x, 254, (a) => a !== 2 && a !== 4);
/** x^((p-1)/2) = x^(2^254-10): 1 for non-zero squares, p-1 for non-squares, 0 for 0. */
export const legendre = (x: Fe): Fe => powFixed(x, 253, (a) => a >= 4 || a === 2 || a === 1);

/**
 * Elligator 2 for curve25519 (draft-irtf-cfrg-cpace-20 A.5, Z = 2) as a branch-free field expression:
 * u = e*v - (1-e)*A/2 with v = -A/(1+2r^2) and e = legendre(v^3+Av^2+v) (the draft's eps equals e mod p).
 */
export function elligator2(r: Fe): Uint8Array {
  const a = feFromInt(A_CURVE);
  const one = feFromInt(1);
  const r2 = sqr(r);
  const d = add(one, add(r2, r2));
  const v = sub(feFromInt(0), mul(inv0(d), a));
  const v2 = sqr(v);
  const w = add(add(mul(v2, v), mul(a, v2)), v);
  const e = legendre(w);
  const u = sub(mul(e, v), mul(sub(one, e), feFromInt(A_HALF)));
  return pack(u);
}
