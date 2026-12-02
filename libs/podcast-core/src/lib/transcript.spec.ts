import { describe, expect, it } from 'vitest';
import { parseSrt, parseTranscript, parseVtt } from '../index';

describe('transcripts', () => {
  it('parses SRT and strips tags', () => {
    const t = parseSrt('1\n00:00:01,500 --> 00:00:03,000\n<i>Hello</i> &amp; welcome\n\n2\n00:01:00,000 --> 00:01:02,250\nSecond\nline\n');
    expect(t).toEqual({
      kind: 'synced',
      cues: [
        { startMs: 1500, endMs: 3000, text: 'Hello & welcome', speaker: null },
        { startMs: 60000, endMs: 62250, text: 'Second line', speaker: null },
      ],
    });
  });

  it('parses WebVTT with header, notes, short timestamps and voice tags', () => {
    const t = parseVtt('WEBVTT\n\nNOTE hi\n\nintro\n00:02.000 --> 00:04.000 align:start\n<v Ann>Hi <b>there</b></v>\n');
    expect(t).toEqual({
      kind: 'synced',
      cues: [{ startMs: 2000, endMs: 4000, text: 'Hi there', speaker: 'Ann' }],
    });
  });

  it('parses Podcasting 2.0 JSON', () => {
    const t = parseTranscript(
      JSON.stringify({ version: '1.0.0', segments: [{ startTime: 5, endTime: 6, body: 'B', speaker: 'S' }, { startTime: 1, body: 'A' }, { body: 'x' }] }),
      'application/json',
    );
    expect(t).toMatchObject({ kind: 'synced' });
    expect(t && t.kind === 'synced' && t.cues.map((c) => c.text)).toEqual(['A', 'B']);
  });

  it('turns HTML and text into plain text, never markup', () => {
    const html = parseTranscript('<p>Hello <script>x()</script><b>world</b></p>', 'text/html');
    expect(html).toEqual({ kind: 'plain', text: 'Hello world' });
    expect(parseTranscript('just words', 'text/plain')).toEqual({ kind: 'plain', text: 'just words' });
  });

  it('sniffs format and rejects empty input', () => {
    expect(parseTranscript('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nx', null)).toMatchObject({ kind: 'synced' });
    expect(parseTranscript('   ', 'text/plain')).toBeNull();
    expect(parseTranscript('{bad', 'application/json')).toBeNull();
  });
});
