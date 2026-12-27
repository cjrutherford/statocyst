import { bridge } from './bridge';

import type { Release, LookupFailure } from '@statocyst/contracts';
export type { Release } from '@statocyst/contracts';

export class LookupError extends Error {
  constructor(readonly state: LookupFailure, message: string, readonly until = 0) {
    super(message);
  }
}

type Provider = 'MusicBrainz' | 'Cover Art Archive' | 'Apple';
const blockedUntil = new Map<Provider, number>();

function checkLimit(provider: Provider, response?: Response) {
  const now = Date.now();
  if (response?.status === 429 || response?.status === 503) {
    const header = response.headers.get('retry-after')?.trim() ?? '';
    const retryAt = /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header);
    // Retry-After isn't always exposed by CORS. Keep automatic backoff in the scheduler.
    blockedUntil.set(provider, Math.max(blockedUntil.get(provider) ?? 0, now + 1100,
      Number.isFinite(retryAt) ? retryAt : now + (response.status === 429 ? 60000 : 10000)));
  }
  const until = blockedUntil.get(provider) ?? 0;
  if (until > now) {
    const seconds = Math.ceil((until - now) / 1000);
    throw new LookupError('limited', provider + ' is busy. Retry in ' + seconds + ' seconds.', until);
  }
}

async function request(provider: Provider, url: string, signal: AbortSignal) {
  checkLimit(provider);
  try {
    const response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      credentials: 'omit', referrerPolicy: 'no-referrer',
    });
    if (!response.ok) checkLimit(provider, response);
    return response;
  } catch (error) {
    if (signal.aborted || error instanceof LookupError) throw error;
    throw new Error('Could not reach ' + provider + '. Retry or choose another artwork source.');
  }
}

export async function onlineAllowed() {
  const api = bridge();
  return !api.getExternalArtwork || (await api.getExternalArtwork()).enabled;
}

let nextSearch = 0;
export async function searchReleases(artist: string, album: string, year: string, signal: AbortSignal) {
  if (!(await onlineAllowed())) throw new Error('Enable online artwork in Settings to search.');
  checkLimit('MusicBrainz');
  while (Date.now() < nextSearch) {
    await new Promise(resolve => setTimeout(resolve, nextSearch - Date.now()));
    signal.throwIfAborted();
    checkLimit('MusicBrainz');
  }
  nextSearch = Date.now() + 1100;
  const quote = (text: string) => '"' + text.trim().replace(/["\\]/g, '\\$&') + '"';
  const query = ['release:' + quote(album), 'artist:' + quote(artist)];
  if (year) query.push('date:' + year);
  const params = new URLSearchParams({ query: query.join(' AND '), fmt: 'json', limit: '12' });
  const response = await request('MusicBrainz', 'https://musicbrainz.org/ws/2/release/?' + params, signal);
  if (!response.ok) throw new Error('MusicBrainz could not complete the search. Try again later.');
  const data: { releases: Release[] } = await response.json();
  return data.releases.filter(r => /^[a-f0-9-]{36}$/i.test(r.id));
}

export function coverUrl(id: string, size: 250 | 1200) {
  return 'https://coverartarchive.org/release/' + id + '/front-' + size;
}

export interface ArtworkResult extends Release { appleImage?: string }

function appleUrl(value: string, size: number) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !/^is\d+-ssl\.mzstatic\.com$/.test(url.host) ||
      url.username || url.password || !url.pathname.endsWith('/100x100bb.jpg')) {
    throw new Error('Invalid Apple artwork URL.');
  }
  url.pathname = url.pathname.replace(/100x100bb\.jpg$/, size + 'x' + size + 'bb.jpg');
  return url.href;
}

export async function searchApple(artist: string, album: string, year: string, signal: AbortSignal): Promise<ArtworkResult[]> {
  if (!(await onlineAllowed())) throw new Error('Enable online artwork in Settings to search.');
  const params = new URLSearchParams({ term: artist.trim() + ' ' + album.trim(), entity: 'album', limit: '12' });
  const response = await request('Apple', 'https://itunes.apple.com/search?' + params, signal);
  if (!response.ok) throw new Error('Apple could not complete the search. Try again later.');
  const data: { results: { collectionId: number; collectionName: string; artistName: string;
    releaseDate?: string; artworkUrl100?: string; trackCount?: number; country?: string }[] } = await response.json();
  return data.results.flatMap(row => {
    if (!row.artworkUrl100 || !Number.isSafeInteger(row.collectionId) || (year && !row.releaseDate?.startsWith(year))) return [];
    try {
      return [{ id: 'apple:' + row.collectionId, title: row.collectionName, date: row.releaseDate?.slice(0, 10),
        'artist-credit': [{ name: row.artistName }], 'track-count': row.trackCount, country: row.country,
        appleImage: appleUrl(row.artworkUrl100, 100) }];
    } catch { return []; }
  });
}

export async function downloadCover(id: string, signal: AbortSignal, appleImage?: string) {
  if (!(await onlineAllowed())) throw new Error('Online artwork is disabled.');
  const response = appleImage
    ? await request('Apple', appleUrl(appleImage, 1200), signal)
    : await request('Cover Art Archive', coverUrl(id, 1200), signal);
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
