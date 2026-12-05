import type { PodcastChapter } from '@statocyst/contracts';

export const MAX_CHAPTERS = 500;
const MAX_TITLE = 200;

function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Parses a Podcasting 2.0 JSON chapters document
 * (`{ chapters: [{ startTime, title, img?, url? }] }`). Never throws: bad
 * input yields an empty list. Output is sorted, de-duplicated by start time,
 * capped at {@link MAX_CHAPTERS}, and carries only http(s) URLs.
 */
export function parseChaptersJson(body: string): PodcastChapter[] {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return [];
  }
  const list = Array.isArray(data)
    ? data
    : data && typeof data === 'object'
      ? (data as { chapters?: unknown }).chapters
      : null;
  if (!Array.isArray(list)) return [];
  const chapters: PodcastChapter[] = [];
  for (const raw of list.slice(0, MAX_CHAPTERS * 4)) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    if (item['toc'] === false) continue;
    const start = typeof item['startTime'] === 'string' ? Number(item['startTime']) : item['startTime'];
    if (typeof start !== 'number' || !Number.isFinite(start) || start < 0) continue;
    const title = typeof item['title'] === 'string' ? item['title'].replace(/\s+/g, ' ').trim() : '';
    chapters.push({
      startMs: Math.round(start * 1000),
      title: title.slice(0, MAX_TITLE),
      imageUrl: safeHttpUrl(item['img']),
      url: safeHttpUrl(item['url']),
    });
  }
  return normalizeChapters(chapters);
}

/** Sorts, de-duplicates by start time, caps and titles chapters. */
export function normalizeChapters(chapters: PodcastChapter[]): PodcastChapter[] {
  const sorted = [...chapters].sort((a, b) => a.startMs - b.startMs);
  const out: PodcastChapter[] = [];
  for (const chapter of sorted) {
    if (out.length >= MAX_CHAPTERS) break;
    if (out.length > 0 && out[out.length - 1].startMs === chapter.startMs) continue;
    out.push({ ...chapter, title: chapter.title || `Chapter ${out.length + 1}` });
  }
  return out;
}

/**
 * Parses a Podlove Simple Chapters time: `HH:MM:SS(.mmm)`, `MM:SS(.mmm)` or
 * plain seconds. Returns milliseconds, or null when malformed.
 */
export function parseChapterTime(value: string): number | null {
  const text = value.trim();
  if (!/^\d+(?::\d+){0,2}(?:\.\d+)?$/.test(text)) return null;
  const parts = text.split(':').map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return null;
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + part;
  return Math.round(seconds * 1000);
}

export interface RawInlineChapter {
  start: string | undefined;
  title: string | undefined;
  href?: string | undefined;
  image?: string | undefined;
}

/** Builds chapters from Podlove `<psc:chapter>` attributes (already extracted). */
export function chaptersFromPodlove(items: readonly RawInlineChapter[]): PodcastChapter[] {
  const chapters: PodcastChapter[] = [];
  for (const item of items.slice(0, MAX_CHAPTERS * 4)) {
    if (item.start === undefined) continue;
    const startMs = parseChapterTime(item.start);
    if (startMs === null) continue;
    chapters.push({
      startMs,
      title: (item.title ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE),
      imageUrl: safeHttpUrl(item.image),
      url: safeHttpUrl(item.href),
    });
  }
  return normalizeChapters(chapters);
}

/** Index of the chapter playing at `positionMs`, or -1 before the first one. */
export function activeChapterIndex(chapters: readonly PodcastChapter[], positionMs: number): number {
  let low = 0;
  let high = chapters.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (chapters[mid].startMs <= positionMs) {
      found = mid;
      low = mid + 1;
    } else high = mid - 1;
  }
  return found;
}
