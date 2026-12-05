import type { PodcastTranscript, PodcastTranscriptCue } from '@statocyst/contracts';
import { decodeEntities, stripHtml } from './text';

export const MAX_TRANSCRIPT_CUES = 20_000;
export const MAX_PLAIN_TRANSCRIPT_CHARS = 500_000;

function cueText(raw: string): string {
  return decodeEntities(raw.replace(/<[^>]*>/g, ''))
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, ' ')
    .trim();
}

/** `hh:mm:ss.mmm`, `mm:ss.mmm` or with a comma separator. Null when invalid. */
function parseTimestamp(value: string): number | null {
  const match = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millis = Number((match[4] ?? '0').padEnd(3, '0'));
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;
}

function parseCueBlocks(body: string, vtt: boolean): PodcastTranscriptCue[] {
  const text = body.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const blocks = text.split(/\n{2,}/);
  const cues: PodcastTranscriptCue[] = [];
  for (const block of blocks) {
    if (cues.length >= MAX_TRANSCRIPT_CUES) break;
    const lines = block.split('\n');
    const timing = lines.findIndex((line) => line.includes('-->'));
    if (timing < 0) continue;
    const [from, rest] = lines[timing].split('-->');
    const start = parseTimestamp(from ?? '');
    const end = parseTimestamp((rest ?? '').trim().split(/\s+/)[0] ?? '');
    if (start === null) continue;
    const raw = lines.slice(timing + 1).join('\n');
    // WebVTT voice tags carry the speaker: <v Name>text</v>.
    const voice = vtt ? /^<v(?:\.[^\s>]*)?\s+([^>]+)>/.exec(raw.trim()) : null;
    const content = cueText(raw);
    if (!content) continue;
    cues.push({
      startMs: start,
      endMs: end,
      text: content,
      speaker: voice ? cueText(voice[1] ?? '') || null : null,
    });
  }
  return cues;
}

function finalise(cues: PodcastTranscriptCue[]): PodcastTranscript | null {
  if (cues.length === 0) return null;
  cues.sort((a, b) => a.startMs - b.startMs);
  return { kind: 'synced', cues };
}

export function parseSrt(body: string): PodcastTranscript | null {
  return finalise(parseCueBlocks(body, false));
}

export function parseVtt(body: string): PodcastTranscript | null {
  return finalise(parseCueBlocks(body, true).filter((cue) => cue.text !== 'WEBVTT'));
}

/** Podcasting 2.0 JSON transcript: `{ segments: [{ startTime, endTime, body, speaker? }] }`. */
export function parseTranscriptJson(body: string): PodcastTranscript | null {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return null;
  }
  const list = Array.isArray(data)
    ? data
    : data && typeof data === 'object'
      ? (data as { segments?: unknown }).segments
      : null;
  if (!Array.isArray(list)) return null;
  const cues: PodcastTranscriptCue[] = [];
  for (const raw of list) {
    if (cues.length >= MAX_TRANSCRIPT_CUES) break;
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const start = Number(item['startTime']);
    if (!Number.isFinite(start) || start < 0 || typeof item['body'] !== 'string') continue;
    const end = Number(item['endTime']);
    const text = cueText(item['body']);
    if (!text) continue;
    cues.push({
      startMs: Math.round(start * 1000),
      endMs: Number.isFinite(end) && end >= start ? Math.round(end * 1000) : null,
      text,
      speaker: typeof item['speaker'] === 'string' ? cueText(item['speaker']).slice(0, 80) || null : null,
    });
  }
  return finalise(cues);
}

/** Plain text or HTML transcripts: text only, never markup. */
export function parsePlainTranscript(body: string, html: boolean): PodcastTranscript | null {
  const text = (html ? stripHtml(body) : body.replace(/\r\n?/g, '\n').replace(/<[^>]*>/g, ''))
    .trim()
    .slice(0, MAX_PLAIN_TRANSCRIPT_CHARS);
  return text ? { kind: 'plain', text } : null;
}

/**
 * Parses a transcript body, choosing the format from the declared MIME type
 * and falling back to content sniffing. Returns null when nothing usable.
 */
export function parseTranscript(body: string, declaredType: string | null): PodcastTranscript | null {
  const type = (declaredType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const head = body.replace(/^﻿/, '').trimStart();
  if (type.includes('json') || head.startsWith('{') || head.startsWith('[')) {
    const parsed = parseTranscriptJson(body);
    if (parsed) return parsed;
    if (type.includes('json')) return null;
  }
  if (type.includes('vtt') || head.startsWith('WEBVTT')) return parseVtt(body);
  if (type.includes('srt') || type.includes('subrip')) return parseSrt(body);
  if (head.includes('-->')) {
    const synced = parseVtt(body);
    if (synced) return synced;
  }
  const html = type.includes('html') || /^<(?:!doctype|html|body|p|div)\b/i.test(head);
  return parsePlainTranscript(body, html);
}
