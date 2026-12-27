import type { PodcastEpisode, PodcastFeed, PodcastFeedPatch } from '@statocyst/contracts';
import { checkHttpUrl, normalizeFeedUrl, podcastPathKey, type ParsedPodcastEpisode } from '@statocyst/podcast-core';
import type { WebPluginDeps } from './web-plugin';

interface Show { feed: PodcastFeed; episodes: (PodcastEpisode & Partial<Pick<ParsedPodcastEpisode, 'transcriptUrl' | 'chaptersUrl'>>)[] }
type Progress = Pick<PodcastEpisode, 'played' | 'completed' | 'resumePositionMs' | 'playCount' | 'lastPlayedAt'>;
const emptyProgress: Progress = { played: false, completed: false, resumePositionMs: 0, playCount: 0, lastPlayedAt: null };

function secure(url: string) {
  const result = checkHttpUrl(url);
  if (!result.ok || result.url.protocol !== 'https:') throw new Error('Use a public HTTPS podcast URL.');
  return result.url.href;
}

/** Browser implementation of the podcast plugin used by the shared feed parser and player. */
export function webPodcasts({ catalog, fetch }: WebPluginDeps,
  removePin: (input: { trackId: string }) => Promise<unknown>) {
  const showKey = (id: string) => 'show:' + id;
  const get = async (id: string) => await catalog.get(showKey(id)) as Show | undefined;
  const feeds = async () => (await catalog.keys()).filter(key => key.startsWith('show:')).map(key => key.slice(5));
  const progress = async (id: string) => (await catalog.get('progress:' + id) as Progress | undefined) ?? emptyProgress;
  async function episode(id: string) {
    const show = await get(id.split('/')[0]);
    const item = show?.episodes.find(e => e.id === id);
    return item && { ...item, ...await progress(id) };
  }

  async function fetchText({ url }: { url: string }) {
    const target = secure(url);
    const response = await fetch(target, {
      credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(new URL(target).hostname === 'api.fyyd.de' ? 4000 : 20000), cache: 'no-cache',
    }).catch(() => { throw new Error('The publisher could not be reached or blocks browser requests. Try the desktop app.'); });
    if (!response.ok) throw new Error('Podcast request failed (HTTP ' + response.status + ').');
    const finalUrl = secure(response.url || target);
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Empty podcast response');
    const decoder = new TextDecoder();
    let bytes = 0, body = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 5 * 1024 * 1024) {
        await reader.cancel();
        throw new Error('Podcast document exceeds 5 MB.');
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    return { body: body + decoder.decode(), finalUrl, status: response.status,
      contentType: response.headers.get('content-type')?.split(';')[0].trim() };
  }

  async function episodes(show: Show) {
    const keys = new Set(await catalog.keys());
    const rows = await Promise.all(show.episodes.map(async item => ({
      ...item, feedTitle: show.feed.title, album: show.feed.title, ...(keys.has('progress:' + item.id) ? await progress(item.id) : emptyProgress),
    })));
    return rows.sort((a, b) => (a.publishedAt ?? '').localeCompare(b.publishedAt ?? '') *
      (show.feed.episodeSort === 'oldest' ? 1 : -1));
  }

  return {
    async fetchPodcastText(request: { url: string; appleCollectionId?: string }) {
      try {
        return await fetchText(request);
      } catch (error) {
        // Only an explicit directory subscription gets a fallback. Never send a
        // pasted (possibly private) feed URL to a directory or an external proxy.
        const id = request.appleCollectionId;
        if (!id || !/^\d+$/.test(id)) throw error;
        const lookup = await fetchText({ url: 'https://itunes.apple.com/lookup?id=' + id + '&entity=podcastEpisode&limit=100&country=US' });
        const { results } = JSON.parse(lookup.body) as { results: Record<string, unknown>[] };
        const show = results.find(r => String(r['collectionId']) === id && r['kind'] === 'podcast');
        if (!show || normalizeFeedUrl(String(show['feedUrl'])) !== normalizeFeedUrl(request.url)) throw error;
        const items = results.filter(r => r['kind'] === 'podcast-episode' && String(r['collectionId']) === id && r['episodeUrl']);
        if (!items.length) throw error;
        // Reuse the shared RSS parser for URL checks, stable GUIDs and text sanitization.
        const xml = (value: unknown) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
        const body = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
          <channel><title>${xml(show['collectionName'])}</title><itunes:author>${xml(show['artistName'])}</itunes:author>
          ${items.map(row => `<item><guid>${xml(row['episodeGuid'] || row['trackId'])}</guid>
            <title>${xml(row['trackName'])}</title><description>${xml(row['description'])}</description>
            <pubDate>${xml(row['releaseDate'])}</pubDate><itunes:image href="${xml(row['artworkUrl600'])}"/>
            <itunes:duration>${Math.round(Number(row['trackTimeMillis'] || 0) / 1000)}</itunes:duration>
            <enclosure url="${xml(row['episodeUrl'])}" type="${row['episodeContentType'] === 'video' ? 'video/mp4' : 'audio/mpeg'}"/>
          </item>`).join('')}</channel></rss>`;
        return { body, status: 200, finalUrl: request.url, contentType: 'application/rss+xml' };
      }
    },
    async fetchPodcastSideDocument({ url }: { url: string }) {
      const key = 'side:' + secure(url);
      try {
        const result = await fetchText({ url });
        await catalog.set(key, result).catch(() => {});
        return result;
      } catch (error) {
        const cached = await catalog.get(key);
        if (cached) return cached;
        throw error;
      }
    },
    async cachePodcastArtwork({ url }: { url: string }) { return { url: secure(url), path: secure(url) }; },
    async listPodcastFeeds() {
      const result: PodcastFeed[] = [];
      for (const id of await feeds()) {
        const show = await get(id);
        if (!show) continue;
        const rows = await episodes(show);
        result.push({ ...show.feed, unplayedCount: rows.filter(e => !e.played).length });
      }
      return { feeds: result };
    },
    async savePodcastFeed({ feedJson, episodesJson }: { feedJson: string; episodesJson: string }) {
      const data = JSON.parse(feedJson) as Partial<PodcastFeed> & { feedUrl: string; artworkPath?: string };
      const id = await podcastPathKey(secure(data.feedUrl), 'feed');
      const old = await get(id);
      const feed: PodcastFeed = {
        title: data.feedUrl, author: null, siteUrl: null, descriptionText: null, imageUrl: null,
        language: null, explicit: false, categories: [], subscribed: true, refreshIntervalMinutes: 60,
        defaultSpeed: 1, skipIntroSeconds: 0, skipOutroSeconds: 0, autoQueue: false, episodeSort: 'newest',
        lastFetchedAt: null, lastSuccessAt: null, fetchError: null, unplayedCount: 0, newEpisodeCount: 0,
        ...old?.feed, ...data, id, artworkUrl: data.artworkPath ?? old?.feed.artworkUrl ?? data.imageUrl ?? null,
      };
      const items = new Map(old?.episodes.map(e => [e.guid, e]));
      const before = items.size;
      for (const row of JSON.parse(episodesJson) as ParsedPodcastEpisode[]) {
        const episodeId = id + '/' + row.pathKey;
        items.set(row.guid, {
          ...row, ...emptyProgress, id: episodeId, episodeId, feedId: id, feedTitle: feed.title,
          album: feed.title, artist: feed.author || feed.title, mediaKind: 'podcast', sourceKind: 'podcast',
          sourceId: id, sourceLabel: feed.title, artworkUrl: row.imageUrl ?? row.posterUrl ?? feed.artworkUrl,
          playbackSpeed: null, missing: false,
        });
      }
      feed.newEpisodeCount = items.size - before;
      const show = { feed, episodes: [...items.values()] };
      feed.unplayedCount = (await episodes(show)).filter(e => !e.played).length;
      await catalog.set(showKey(id), show);
      return { feed };
    },
    async updatePodcastFeed({ feedId, patchJson }: { feedId: string; patchJson: string }) {
      const show = await get(feedId);
      if (!show) return {};
      Object.assign(show.feed, JSON.parse(patchJson) as PodcastFeedPatch);
      await catalog.set(showKey(feedId), show);
      return { feed: show.feed };
    },
    async removePodcastFeed({ feedId }: { feedId: string }) {
      const show = await get(feedId);
      if (!show) return { removed: false };
      await catalog.remove(showKey(feedId));
      const keys = new Set(await catalog.keys());
      for (const item of show.episodes) {
        for (const url of [item.transcriptUrl, item.chaptersUrl]) {
          if (url && keys.has('side:' + url)) await catalog.remove('side:' + url);
        }
        if (keys.has('progress:' + item.id)) await catalog.remove('progress:' + item.id);
        if (keys.has('pin:' + item.id)) await removePin({ trackId: item.id });
      }
      return { removed: true };
    },
    async listPodcastEpisodes({ feedId }: { feedId: string }) {
      const show = await get(feedId);
      return { episodes: show ? await episodes(show) : [] };
    },
    async getPodcastEpisode({ episodeId }: { episodeId: string }) { return { episode: await episode(episodeId) }; },
    async setPodcastEpisodePlayed({ episodeId, played }: { episodeId: string; played: boolean }) {
      const item = await episode(episodeId);
      if (!item) return {};
      const next = { ...await progress(episodeId), played, completed: played, resumePositionMs: 0 };
      await catalog.set('progress:' + episodeId, next);
      return { episode: { ...item, ...next } };
    },
    async podcastProgress(id: string, position: number, completed: boolean) {
      const old = await progress(id);
      await catalog.set('progress:' + id, {
        played: old.played || completed, completed: old.completed || completed,
        resumePositionMs: completed ? 0 : Math.round(position),
        lastPlayedAt: new Date().toISOString(), playCount: old.playCount + Number(completed),
      });
    },
    async podcastUrl(id: string, form?: string) {
      const item = await episode(id);
      if (!item) return null;
      const alternate = item.alternates.find(a => a.form === form);
      return secure(alternate?.url ?? item.enclosureUrl);
    },
  };
}
