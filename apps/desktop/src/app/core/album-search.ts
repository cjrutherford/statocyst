import { bridge } from './bridge';

import type { Release, LookupFailure } from '@statocyst/contracts';
export type { Release } from '@statocyst/contracts';

export class LookupError extends Error {
  constructor(readonly state: LookupFailure, message: string, readonly until = 0) {
    super(message);
  }
}

let blockedUntil = 0;
export function deferLookups(until: number) {
  blockedUntil = Math.max(blockedUntil, until);
}

function checkLimit(response?: Response) {
  if (response?.status === 429 || response?.status === 503) {
    const header = response.headers.get('retry-after') ?? '';
    const until = Date.parse(header);
    deferLookups(Math.max(Date.now() + 60_000,
      /^\d+$/.test(header) ? Date.now() + Number(header) * 1000 : until || 0));
  }
  if (blockedUntil > Date.now()) throw new LookupError('limited', 'Provider busy. Retry later.', blockedUntil);
}

export async function onlineAllowed() {
  const api = bridge();
  return !api.getExternalArtwork || (await api.getExternalArtwork()).enabled;
}

let nextSearch = 0;
export async function searchReleases(artist: string, album: string, year: string, signal: AbortSignal) {
  if (!(await onlineAllowed())) throw new Error('Enable online artwork in Settings to search.');
  checkLimit();
  while (Date.now() < nextSearch) {
    await new Promise(resolve => setTimeout(resolve, nextSearch - Date.now()));
    signal.throwIfAborted();
    checkLimit();
  }
  nextSearch = Date.now() + 1100;
  const quote = (text: string) => '"' + text.trim().replace(/["\\]/g, '\\$&') + '"';
  const query = ['release:' + quote(album), 'artist:' + quote(artist)];
  if (year) query.push('date:' + year);
  const params = new URLSearchParams({ query: query.join(' AND '), fmt: 'json', limit: '12' });
  const response = await fetch('https://musicbrainz.org/ws/2/release/?' + params, { signal, credentials: 'omit' });
  checkLimit(response);
  if (!response.ok) throw new Error('MusicBrainz could not complete the search. Try again later.');
  const data: { releases: Release[] } = await response.json();
  return data.releases.filter(r => /^[a-f0-9-]{36}$/i.test(r.id));
}

export function coverUrl(id: string, size: 250 | 1200) {
  return 'https://coverartarchive.org/release/' + id + '/front-' + size;
}

export async function downloadCover(id: string, signal: AbortSignal) {
  if (!(await onlineAllowed())) throw new Error('Online artwork is disabled.');
  checkLimit();
  const response = await fetch(coverUrl(id, 1200), { signal, credentials: 'omit' });
  checkLimit(response);
  if (!response.ok) throw new LookupError(response.status === 404 ? 'missing' : 'network',
    'Cover unavailable. Retry or select another release.');
  if (Number(response.headers.get('content-length')) > 16 * 1024 * 1024) {
    await response.body?.cancel();
    throw new LookupError('invalid', 'Cover exceeds 16 MB.');
  }
  return response.blob();
}

export async function prepareCover(image: Blob) {
  if (!image.size || image.size > 16 * 1024 * 1024) throw new Error('Choose an image up to 16 MB.');
  if (!/^image\/(jpeg|png|webp)$/i.test(image.type)) throw new Error('Choose a JPEG, PNG or WebP image.');
  const bitmap = await createImageBitmap(image);
  const { width, height } = bitmap;
  bitmap.close();
  if (width * height > 32000000) throw new Error('Choose an image under 32 megapixels.');
  const digest = await crypto.subtle.digest('SHA-256', await image.arrayBuffer());
  const hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
  return { image, width, height, hash };
}
