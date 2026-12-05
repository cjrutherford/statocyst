import { afterEach, describe, expect, it } from 'vitest';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MAX_LRC_BYTES, parseLrc, readLyrics } from './lyrics';

const fixture = resolve(import.meta.dirname, '../../../../fixtures/audio/01-sonar-bloom.mp3');
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('parseLrc', () => {
  it('parses minute/second/centisecond stamps and ignores metadata tags', () => {
    const lines = parseLrc('[ar:Someone]\n[ti:Song]\n[00:12.50]Hello\n[01:02.5]World');
    expect(lines).toEqual([
      { timeMs: 12500, text: 'Hello' },
      { timeMs: 62500, text: 'World' },
    ]);
  });

  it('expands multiple stamps per line and sorts by time', () => {
    const lines = parseLrc('[00:30.00][00:10.00]Chorus\n[00:20.00]Verse');
    expect(lines?.map((l) => [l.timeMs, l.text])).toEqual([
      [10000, 'Chorus'],
      [20000, 'Verse'],
      [30000, 'Chorus'],
    ]);
  });

  it('applies the offset tag in milliseconds and clamps at zero', () => {
    expect(parseLrc('[offset:+500]\n[00:01.00]A\n[00:00.20]B')).toEqual([
      { timeMs: 0, text: 'B' },
      { timeMs: 500, text: 'A' },
    ]);
    expect(parseLrc('[offset:-1000]\n[00:01.00]A')?.[0].timeMs).toBe(2000);
  });

  it('strips enhanced word tags, handles CRLF/BOM and 3-digit fractions', () => {
    const lines = parseLrc('﻿[00:05.123]<00:05.12>Hel<00:05.50>lo\r\n[00:06.000]');
    expect(lines).toEqual([
      { timeMs: 5123, text: 'Hello' },
      { timeMs: 6000, text: '' },
    ]);
  });

  it('returns null for text without timestamps', () => {
    expect(parseLrc('Just some words\nand more')).toBeNull();
    expect(parseLrc('')).toBeNull();
  });
});

describe('readLyrics', () => {
  async function stage(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'statocyst-lyrics-'));
    dirs.push(dir);
    const audio = join(dir, 'song.mp3');
    await copyFile(fixture, audio);
    return audio;
  }

  it('reads a sibling .lrc as synced lyrics', async () => {
    const audio = await stage();
    await writeFile(audio.replace(/\.mp3$/, '.lrc'), '[00:01.00]One\n[00:02.00]Two');
    const result = await readLyrics(audio);
    expect(result).toEqual({
      kind: 'synced',
      source: 'sidecar',
      lines: [
        { timeMs: 1000, text: 'One' },
        { timeMs: 2000, text: 'Two' },
      ],
    });
  });

  it('treats a sidecar without stamps as plain text', async () => {
    const audio = await stage();
    await writeFile(audio.replace(/\.mp3$/, '.lrc'), 'la la\nla');
    expect(await readLyrics(audio)).toEqual({ kind: 'plain', source: 'sidecar', text: 'la la\nla' });
  });

  it('ignores oversized sidecars and returns null when nothing is found', async () => {
    const audio = await stage();
    await writeFile(audio.replace(/\.mp3$/, '.lrc'), '[00:01.00]x'.padEnd(MAX_LRC_BYTES + 10, 'x'));
    expect(await readLyrics(audio)).toBeNull();
    expect(await readLyrics(join(tmpdir(), 'does-not-exist.mp3'))).toBeNull();
  });
});
