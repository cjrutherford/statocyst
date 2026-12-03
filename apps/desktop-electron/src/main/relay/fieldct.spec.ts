import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { elligator2, feFromInt, inv0, legendre, mul, pack, sqr, unpack } from './fieldct';
import { x25519 } from './cpace';

const P = (1n << 255n) - 19n;
const mod = (x: bigint): bigint => ((x % P) + P) % P;
const le2int = (b: Uint8Array): bigint => {
  let r = 0n;
  for (let i = b.length - 1; i >= 0; i--) r = (r << 8n) | BigInt(b[i] as number);
  return r;
};
const int2le = (x: bigint): Buffer => {
  const o = Buffer.alloc(32);
  for (let i = 0; i < 32; i++) {
    o[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return o;
};
function modpow(b: bigint, e: bigint): bigint {
  let r = 1n;
  b %= P;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return r;
}
// Variable-time reference straight from the draft (test only).
function referenceElligator2(h: Buffer): Buffer {
  const inv0Ref = (x: bigint): bigint => modpow(mod(x), P - 2n);
  const r = le2int(h);
  const A = 486662n;
  const v = mod(-A * inv0Ref(1n + 2n * r * r));
  const e = modpow(mod(v ** 3n + A * v * v + v), (P - 1n) / 2n);
  const eps = e === P - 1n ? -1n : e;
  return int2le(mod(eps * v - (1n - eps) * A * inv0Ref(2n)));
}
const rand31 = (): Buffer => {
  const h = randomBytes(32);
  h[31] = (h[31] as number) & 0x7f;
  return h;
};

describe('constant-time Elligator2', () => {
  it('matches the BigInt reference on edge and random inputs', () => {
    const inputs: Buffer[] = [Buffer.alloc(32), int2le(1n), int2le(P), int2le(P + 1n), int2le((1n << 255n) - 1n)];
    for (let i = 0; i < 150; i++) inputs.push(rand31());
    for (const h of inputs) {
      expect(Buffer.from(elligator2(unpack(h))).toString('hex')).toBe(referenceElligator2(h).toString('hex'));
    }
  });

  it('field helpers: inverse, Legendre, zero', () => {
    const x = unpack(rand31());
    expect(le2int(pack(mul(x, inv0(x))))).toBe(1n);
    expect(le2int(pack(inv0(feFromInt(0))))).toBe(0n);
    expect(le2int(pack(legendre(feFromInt(0))))).toBe(0n);
    expect(le2int(pack(legendre(sqr(x))))).toBe(1n);
  });

  it('rejects a zero (low-order) X25519 output', () => {
    expect(() => x25519(randomBytes(32), Buffer.alloc(32))).toThrow(/low-order/);
  });
});

// ---- dudect-style timing smoke test (opt-in: STATOCYST_TIMING_TESTS=1) ----
const timing = process.env['STATOCYST_TIMING_TESTS'] === '1' ? describe : describe.skip;

function welchT(a: number[], b: number[]): number {
  const mean = (x: number[]): number => x.reduce((s, v) => s + v, 0) / x.length;
  const variance = (x: number[], m: number): number => x.reduce((s, v) => s + (v - m) * (v - m), 0) / (x.length - 1);
  const ma = mean(a);
  const mb = mean(b);
  return (ma - mb) / Math.sqrt(variance(a, ma) / a.length + variance(b, mb) / b.length);
}

// Fixed-class vs random-class inputs, interleaved, slowest 10% of the pooled samples cropped (as dudect does).
function measure(f: (b: Buffer) => unknown, fixed: Buffer, random: () => Buffer, n: number): number {
  let seed = 12345;
  const coin = (): boolean => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16) % 2 === 0;
  for (let i = 0; i < 100; i++) f(fixed);
  const c0: number[] = [];
  const c1: number[] = [];
  for (let i = 0; i < 2 * n; i++) {
    const c = coin();
    const input = c ? fixed : random();
    const t0 = process.hrtime.bigint();
    f(input);
    const t1 = process.hrtime.bigint();
    (c ? c0 : c1).push(Number(t1 - t0));
  }
  const pooled = [...c0, ...c1].sort((x, y) => x - y);
  const cut = pooled[Math.floor(pooled.length * 0.9)] as number;
  return welchT(
    c0.filter((v) => v <= cut),
    c1.filter((v) => v <= cut),
  );
}

timing('timing smoke (STATOCYST_TIMING_TESTS=1)', () => {
  it('Elligator2 time does not depend on the input', () => {
    let worst = Infinity;
    for (let attempt = 0; attempt < 3 && worst >= 10; attempt++) {
      worst = Math.abs(measure((h) => elligator2(unpack(h)), Buffer.alloc(32), rand31, 2000));
    }
    expect(worst).toBeLessThan(10);
  }, 120_000);

  it('the harness detects a known early-exit comparison', () => {
    const secret = Buffer.alloc(2048);
    const t = Math.abs(
      measure(
        (b) => {
          for (let i = 0; i < secret.length; i++) if (secret[i] !== b[i]) return false;
          return true;
        },
        Buffer.alloc(2048),
        () => randomBytes(2048),
        3000,
      ),
    );
    expect(t).toBeGreaterThan(10);
  });
});
