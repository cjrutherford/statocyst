import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { parseFile, TimestampFormat } from 'music-metadata';

export interface LyricLine {
  timeMs: number;
  text: string;
}

export type ResolvedLyrics =
  | { kind: 'synced'; lines: LyricLine[]; source: 'embedded' | 'sidecar' }
  | { kind: 'plain'; text: string; source: 'embedded' | 'sidecar' };

/** Sidecar `.lrc` files larger than this are ignored. */
export const MAX_LRC_BYTES = 512 * 1024;
const MAX_LINES = 5000;
const MAX_PLAIN_CHARS = 200_000;

const TIME_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/y;
const META_TAG = /^\[([A-Za-z#]+):([^\]]*)\]\s*$/;
const WORD_TAG = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;

function fractionToMs(fraction: string | undefined): number {
  if (!fraction) return 0;
  return Math.round(Number(`0.${fraction}`) * 1000);
}

/**
 * Parses LRC text. Returns synced lines (sorted by time) or null when the text carries no
 * timestamps. Supports `[mm:ss.xx]`, multiple stamps per line, and the `[offset:+/-ms]` tag
 * (a positive offset makes lyrics appear earlier, per the LRC convention).
 */
export function parseLrc(input: string): LyricLine[] | null {
  const raw = input.replace(/^﻿/, '').split(/\r\n|\r|\n/);
  let offset = 0;
  const lines: LyricLine[] = [];
  for (const row of raw) {
    const trimmed = row.trim();
    if (!trimmed) continue;
    const meta = META_TAG.exec(trimmed);
    if (meta) {
      if (meta[1].toLowerCase() === 'offset') {
        const value = Number.parseInt(meta[2].trim(), 10);
        if (Number.isFinite(value)) offset = value;
      }
      continue;
    }
    const stamps: number[] = [];
    let index = 0;
    for (;;) {
      TIME_TAG.lastIndex = index;
      const match = TIME_TAG.exec(trimmed);
      if (!match) break;
      stamps.push(Number(match[1]) * 60_000 + Number(match[2]) * 1000 + fractionToMs(match[3]));
      index = TIME_TAG.lastIndex;
    }
    if (stamps.length === 0) continue;
    const text = trimmed.slice(index).replace(WORD_TAG, '').trim();
    for (const stamp of stamps) {
      lines.push({ timeMs: Math.max(0, stamp - offset), text });
      if (lines.length >= MAX_LINES) break;
    }
    if (lines.length >= MAX_LINES) break;
  }
  if (lines.length === 0) return null;
  // Stable sort keeps same-timestamp lines (e.g. translations) in file order.
  return lines.map((line, i) => ({ line, i })).sort((a, b) => a.line.timeMs - b.line.timeMs || a.i - b.i).map((x) => x.line);
}

function fromText(text: string, source: 'embedded' | 'sidecar'): ResolvedLyrics | null {
  const synced = parseLrc(text);
  if (synced) return { kind: 'synced', lines: synced, source };
  const plain = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').trim().slice(0, MAX_PLAIN_CHARS);
  return plain ? { kind: 'plain', text: plain, source } : null;
}

async function readSidecar(audioPath: string): Promise<ResolvedLyrics | null> {
  const sidecar = join(dirname(audioPath), `${basename(audioPath, extname(audioPath))}.lrc`);
  try {
    const info = await stat(sidecar);
    if (!info.isFile() || info.size > MAX_LRC_BYTES) return null;
    return fromText(await readFile(sidecar, 'utf8'), 'sidecar');
  } catch {
    return null;
  }
}

async function readEmbedded(audioPath: string): Promise<ResolvedLyrics | null> {
  try {
    const metadata = await parseFile(audioPath, { duration: false, skipCovers: true });
    const tags = metadata.common.lyrics ?? [];
    for (const tag of tags) {
      const sync = (tag.syncText ?? []).filter(
        (entry) => typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp),
      );
      // Only millisecond timestamps are meaningful here; MPEG-frame stamps can't be mapped to time.
      if (sync.length > 0 && tag.timeStampFormat === TimestampFormat.milliseconds) {
        return {
          kind: 'synced',
          source: 'embedded',
          lines: sync
            .slice(0, MAX_LINES)
            .map((entry) => ({ timeMs: Math.max(0, entry.timestamp as number), text: entry.text.trim() }))
            .sort((a, b) => a.timeMs - b.timeMs),
        };
      }
    }
    for (const tag of tags) {
      const resolved = tag.text ? fromText(tag.text, 'embedded') : null;
      if (resolved) return resolved;
    }
  } catch {
    // Unreadable or unsupported tags simply mean no lyrics.
  }
  return null;
}

/** Resolves lyrics for a local audio file: a sibling `.lrc` wins, then embedded tags. */
export async function readLyrics(audioPath: string): Promise<ResolvedLyrics | null> {
  return (await readSidecar(audioPath)) ?? (await readEmbedded(audioPath));
}
