import { describe, expect, it } from 'vitest';
import {
  calculateGenerator,
  ciFor,
  derive,
  generatorString,
  Initiator,
  Responder,
  share,
  tag,
} from './cpace';
import vectors from './vectors.json';

const hex = (b: Buffer): string => b.toString('hex');
const unhex = (s: string): Buffer => Buffer.from(s, 'hex');

interface VectorCase {
  name: string;
  prs_hex: string;
  sid: string;
  ci: string;
  adA: string;
  adB: string;
  ya: string;
  yb: string;
  out: Record<string, string>;
  cb?: string;
}

function check(c: VectorCase, ci: Buffer): void {
  const prs = unhex(c.prs_hex);
  const sid = unhex(c.sid);
  const adA = unhex(c.adA);
  const adB = unhex(c.adB);
  expect(hex(generatorString(prs, ci, sid))).toBe(c.out['gen_str']);
  expect(hex(calculateGenerator(prs, ci, sid))).toBe(c.out['g']);
  const Ya = share(prs, ci, sid, unhex(c.ya));
  const Yb = share(prs, ci, sid, unhex(c.yb));
  expect(hex(Ya)).toBe(c.out['Ya']);
  expect(hex(Yb)).toBe(c.out['Yb']);
  const a = derive(unhex(c.ya), Yb, sid, Ya, adA, Yb, adB);
  const b = derive(unhex(c.yb), Ya, sid, Ya, adA, Yb, adB);
  expect(hex(a.isk)).toBe(c.out['isk']);
  expect(hex(b.isk)).toBe(c.out['isk']);
  expect(hex(a.macKey)).toBe(c.out['mac_key']);
  expect(hex(tag(a.macKey, Ya, adA))).toBe(c.out['Ta']);
  expect(hex(tag(a.macKey, Yb, adB))).toBe(c.out['Tb']);
}

describe('CPace vectors (draft-20 B.1 plus Statocyst cases)', () => {
  it('matches the draft appendix vector', () => {
    const v = vectors.draft_vector as unknown as VectorCase;
    check(v, unhex(v.ci));
  });

  for (const c of vectors.cases as unknown as VectorCase[]) {
    it(`matches case ${c.name}`, () => {
      if (c.cb) expect(hex(ciFor(unhex(c.cb)))).toBe(c.ci);
      check(c, unhex(c.ci));
    });
  }
});

type Side = Record<string, string | undefined>;
interface Negative {
  name: string;
  expect: string;
  a?: Side;
  b?: Side;
  tamper?: { adA?: string; adB?: string };
  replay?: boolean;
}

function scenario(n: Negative): string {
  const base = vectors.base as Record<string, string>;
  const a = { ...base, ...n.a } as Record<string, string>;
  const b = { ...base, ...n.b } as Record<string, string>;
  const ini = new Initiator({
    prs: a['prs'] as string,
    cb: unhex(a['cb'] as string),
    sid: unhex(a['sid'] as string),
    deviceFp: unhex(a['device_fp'] as string),
    expectPlugin: a['expect_plugin'] ? unhex(a['expect_plugin']) : undefined,
    y: unhex(a['ya'] as string),
  });
  const rsp = new Responder({
    prs: b['prs'] as string,
    cb: unhex(b['cb'] as string),
    sid: unhex(b['sid'] as string),
    pluginId: unhex(b['plugin_id'] as string),
    y: unhex(b['yb'] as string),
  });
  let m1 = ini.msg1();
  if (n.tamper?.adA) m1 = Buffer.concat([m1.subarray(0, 33), unhex(n.tamper.adA)]);
  if (n.replay) {
    const h = new Initiator({
      prs: base['prs'] as string,
      cb: unhex(base['cb'] as string),
      sid: unhex(base['sid'] as string),
      deviceFp: unhex(base['device_fp'] as string),
      y: unhex(base['ya'] as string),
    });
    const hr = new Responder({
      prs: base['prs'] as string,
      cb: unhex(base['cb'] as string),
      sid: unhex(base['sid'] as string),
      pluginId: unhex(base['plugin_id'] as string),
      y: unhex(base['yb'] as string),
    });
    const rec1 = h.msg1();
    const rec3 = h.onMsg2(hr.onMsg1(rec1)).msg3;
    rsp.onMsg1(rec1);
    try {
      rsp.onMsg3(rec3);
      return 'ok';
    } catch {
      return 'responder_rejects_ta';
    }
  }
  let m2 = rsp.onMsg1(m1);
  if (n.tamper?.adB) m2 = Buffer.concat([m2.subarray(0, 33), unhex(n.tamper.adB), m2.subarray(65)]);
  let m3: Buffer;
  try {
    m3 = ini.onMsg2(m2).msg3;
  } catch (error) {
    return /identity/.test((error as Error).message) ? 'initiator_rejects_identity' : 'initiator_rejects_tb';
  }
  try {
    rsp.onMsg3(m3);
    return 'ok';
  } catch {
    return 'responder_rejects_ta';
  }
}

describe('CPace negative scenarios', () => {
  for (const n of vectors.negatives as unknown as Negative[]) {
    it(n.name, () => {
      expect(scenario(n)).toBe(n.expect);
    });
  }
});
