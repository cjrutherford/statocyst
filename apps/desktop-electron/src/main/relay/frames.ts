// Pairing message framing: `u32 big-endian length | payload` (PROTOCOL.md section 3).
import type { Duplex } from 'node:stream';

/** Limit for messages 1 to 4; messages 5 to 7 may reach MAX_ENROLL_FRAME. */
export const MAX_HANDSHAKE_FRAME = 256;
export const MAX_ENROLL_FRAME = 16384;

export class FrameError extends Error {
  constructor(
    readonly kind: 'length' | 'closed',
    message: string,
  ) {
    super(message);
    this.name = 'FrameError';
  }
}

export function encodeFrame(payload: Buffer): Buffer {
  if (payload.length < 1 || payload.length > MAX_ENROLL_FRAME) {
    throw new FrameError('length', `frame payload of ${payload.length} bytes is out of range`);
  }
  const header = Buffer.alloc(4);
  header.writeUInt32BE(payload.length);
  return Buffer.concat([header, payload]);
}

/** Incremental decoder. Returns whole payloads as they complete; throws on a length outside 1..max. */
export class FrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
  }

  /** The next complete payload, or null when more bytes are needed. */
  next(maxLength: number): Buffer | null {
    if (this.buffer.length < 4) return null;
    const length = this.buffer.readUInt32BE(0);
    if (length < 1 || length > maxLength) {
      throw new FrameError('length', `frame length ${length} is outside 1..${maxLength}`);
    }
    if (this.buffer.length < 4 + length) return null;
    const payload = Buffer.from(this.buffer.subarray(4, 4 + length));
    this.buffer = this.buffer.subarray(4 + length);
    return payload;
  }
}

interface Waiter {
  max: number;
  resolve: (payload: Buffer) => void;
  reject: (error: Error) => void;
}

/** Promise-based frame reader/writer over a TLS socket. */
export class FrameConnection {
  private readonly decoder = new FrameDecoder();
  private waiter: Waiter | null = null;
  private failure: Error | null = null;

  constructor(private readonly socket: Duplex) {
    socket.on('data', (chunk: Buffer) => {
      this.decoder.push(chunk);
      this.pump();
    });
    const closed = (error?: Error) => {
      this.failure ??= error ?? new FrameError('closed', 'The connection closed');
      this.pump();
    };
    socket.on('end', () => closed());
    socket.on('close', () => closed());
    socket.on('error', (error) => closed(error));
  }

  private pump(): void {
    const waiter = this.waiter;
    if (!waiter) return;
    try {
      const payload = this.decoder.next(waiter.max);
      if (payload) {
        this.waiter = null;
        waiter.resolve(payload);
        return;
      }
    } catch (error) {
      this.waiter = null;
      waiter.reject(error as Error);
      return;
    }
    if (this.failure) {
      this.waiter = null;
      waiter.reject(this.failure);
    }
  }

  frame(maxLength: number = MAX_HANDSHAKE_FRAME): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      this.waiter = { max: maxLength, resolve, reject };
      this.pump();
    });
  }

  send(payload: Buffer): void {
    this.socket.write(encodeFrame(payload));
  }
}
