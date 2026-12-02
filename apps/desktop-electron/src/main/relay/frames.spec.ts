import { describe, expect, it } from 'vitest';
import { encodeFrame, FrameDecoder, FrameError, MAX_ENROLL_FRAME, MAX_HANDSHAKE_FRAME } from './frames';

describe('frame codec', () => {
  it('prefixes a big-endian u32 length', () => {
    expect(encodeFrame(Buffer.from([1, 2, 3])).toString('hex')).toBe('00000003010203');
  });

  it('rejects empty and oversized payloads on encode', () => {
    expect(() => encodeFrame(Buffer.alloc(0))).toThrow(FrameError);
    expect(() => encodeFrame(Buffer.alloc(MAX_ENROLL_FRAME + 1))).toThrow(FrameError);
    expect(encodeFrame(Buffer.alloc(MAX_ENROLL_FRAME)).length).toBe(MAX_ENROLL_FRAME + 4);
  });

  it('reassembles frames split across chunks and returns several from one chunk', () => {
    const decoder = new FrameDecoder();
    const stream = Buffer.concat([encodeFrame(Buffer.from('ab')), encodeFrame(Buffer.from('cde'))]);
    decoder.push(stream.subarray(0, 3));
    expect(decoder.next(256)).toBeNull();
    decoder.push(stream.subarray(3, 7));
    expect(decoder.next(256)?.toString()).toBe('ab');
    expect(decoder.next(256)).toBeNull();
    decoder.push(stream.subarray(7));
    expect(decoder.next(256)?.toString()).toBe('cde');
    expect(decoder.next(256)).toBeNull();
  });

  it('closes on a zero or over-limit length', () => {
    const zero = new FrameDecoder();
    zero.push(Buffer.from('00000000', 'hex'));
    expect(() => zero.next(MAX_HANDSHAKE_FRAME)).toThrow(/outside/);
    const big = new FrameDecoder();
    const header = Buffer.alloc(4);
    header.writeUInt32BE(MAX_HANDSHAKE_FRAME + 1);
    big.push(header);
    expect(() => big.next(MAX_HANDSHAKE_FRAME)).toThrow(FrameError);
    big.push(Buffer.alloc(0));
    expect(() => big.next(MAX_ENROLL_FRAME)).not.toThrow();
  });
});
