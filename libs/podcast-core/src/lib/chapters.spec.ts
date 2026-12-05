import { describe, expect, it } from 'vitest';
import { activeChapterIndex, chaptersFromPodlove, MAX_CHAPTERS, parseChapterTime, parseChaptersJson, parsePodcastFeed } from '../index';

describe('parseChaptersJson', () => {
  it('rejects bad JSON and wrong shapes', () => {
    expect(parseChaptersJson('nope')).toEqual([]);
    expect(parseChaptersJson('{"chapters":5}')).toEqual([]);
    expect(parseChaptersJson('null')).toEqual([]);
  });

  it('sorts, fills missing titles and drops invalid rows', () => {
    const out = parseChaptersJson(
      JSON.stringify({
        chapters: [
          { startTime: 60, title: 'Second' },
          { startTime: 0, title: '  Intro  ' },
          { startTime: 30 },
          { startTime: -1, title: 'neg' },
          { startTime: 'x', title: 'bad' },
          { startTime: 60, title: 'dup' },
          { startTime: 90, title: 'Hidden', toc: false },
          'junk',
        ],
      }),
    );
    expect(out.map((c) => [c.startMs, c.title])).toEqual([
      [0, 'Intro'],
      [30000, 'Chapter 2'],
      [60000, 'Second'],
    ]);
  });

  it('keeps only http(s) img/url', () => {
    const [chapter] = parseChaptersJson(
      JSON.stringify({
        chapters: [{ startTime: 1, title: 'a', img: 'javascript:alert(1)', url: 'https://x.test/p' }],
      }),
    );
    expect(chapter.imageUrl).toBeNull();
    expect(chapter.url).toBe('https://x.test/p');
  });

  it('caps huge lists', () => {
    const chapters = Array.from({ length: 5000 }, (_, i) => ({ startTime: i, title: `c${i}` }));
    expect(parseChaptersJson(JSON.stringify({ chapters }))).toHaveLength(MAX_CHAPTERS);
  });

  it('finds the active chapter', () => {
    const list = parseChaptersJson('{"chapters":[{"startTime":10,"title":"a"},{"startTime":20,"title":"b"}]}');
    expect(activeChapterIndex(list, 5000)).toBe(-1);
    expect(activeChapterIndex(list, 10000)).toBe(0);
    expect(activeChapterIndex(list, 99999)).toBe(1);
  });
});

describe('Podlove simple chapters', () => {
  it('parses time formats', () => {
    expect(parseChapterTime('00:01:02.500')).toBe(62500);
    expect(parseChapterTime('01:02')).toBe(62000);
    expect(parseChapterTime('90.25')).toBe(90250);
    expect(parseChapterTime('1:00:00')).toBe(3_600_000);
    expect(parseChapterTime('abc')).toBeNull();
    expect(parseChapterTime('-5')).toBeNull();
  });

  it('sanitises, sorts, dedupes and caps', () => {
    const out = chaptersFromPodlove([
      { start: '01:00', title: ' B  b ', href: 'javascript:x', image: 'https://i.test/a.png' },
      { start: '00:00', title: 'A', href: 'https://x.test/' },
      { start: '60', title: 'dup' },
      { start: 'bad', title: 'x' },
    ]);
    expect(out.map((c) => [c.startMs, c.title])).toEqual([[0, 'A'], [60000, 'B b']]);
    expect(out[1].url).toBeNull();
    expect(out[1].imageUrl).toBe('https://i.test/a.png');
    const many = Array.from({ length: 5000 }, (_, i) => ({ start: String(i), title: 't' }));
    expect(chaptersFromPodlove(many)).toHaveLength(MAX_CHAPTERS);
  });

  it('is read from RSS items', async () => {
    const xml = `<rss version="2.0" xmlns:psc="http://podlove.org/simple-chapters"><channel><title>S</title><link>https://e.test</link><description>d</description>
<item><title>E</title><guid>g1</guid><enclosure url="https://e.test/a.mp3" type="audio/mpeg" length="1"/>
<psc:chapters version="1.2"><psc:chapter start="00:00:00" title="Intro"/><psc:chapter start="00:01:02.500" title="Topic" href="/t" image="https://e.test/i.jpg"/></psc:chapters></item></channel></rss>`;
    const parsed = await parsePodcastFeed(xml, { feedUrl: 'https://e.test/feed.xml' });
    expect(parsed.episodes[0].inlineChapters).toEqual([
      { startMs: 0, title: 'Intro', imageUrl: null, url: null },
      { startMs: 62500, title: 'Topic', imageUrl: 'https://e.test/i.jpg', url: 'https://e.test/t' },
    ]);
  });
});
