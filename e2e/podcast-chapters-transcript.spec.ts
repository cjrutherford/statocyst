import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '..');
const audio = readFileSync(join(root, 'resources/demo/01-sonar-bloom.mp3'));
const EPISODES = 2000;
const BIG_CUES = 20_000;

let app: ElectronApplication;
let page: Page;
let dataDir: string;
let server: Server;
let baseUrl: string;

/** The demo clip is ~12 s, so chapters and cues sit inside that. */
const chaptersJson = () => ({
  version: '1.2.0',
  chapters: [
    { startTime: 0, title: 'Cold open' },
    { startTime: 3, title: 'The deep interview', img: 'javascript:alert(1)' },
    { startTime: 6, title: 'Listener mail', url: `${baseUrl}/notes/mail` },
    { startTime: 9, title: 'Sign off' },
  ],
});

/** 20k one-millisecond cues, so the 12 s demo clip walks through them. */
function bigVtt(): string {
  const stamp = (ms: number) =>
    `00:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
  let out = 'WEBVTT\n\n';
  for (let i = 0; i < BIG_CUES; i += 1) out += `${stamp(i)} --> ${stamp(i + 1)}\nBig cue number ${i}\n\n`;
  return out;
}

const VTT =
  'WEBVTT\n\n' +
  '00:00:00.000 --> 00:00:03.000\nWelcome to the <b>deep</b> water.\n\n' +
  '00:00:03.000 --> 00:00:06.000\n<v Host>Today we dive further.</v>\n\n' +
  '00:00:06.000 --> 00:00:09.000\nLetters from listeners.\n\n' +
  '00:00:09.000 --> 00:00:12.000\nThanks for listening.\n';

function feedXml(): string {
  const item = (index: number) => {
    const date = new Date(Date.UTC(2026, 0, 1) + (EPISODES - index) * 3_600_000).toUTCString();
    const extras =
      index === 1
        ? `<podcast:chapters url="${baseUrl}/chapters.json" type="application/json+chapters" />` +
          `<podcast:transcript url="${baseUrl}/transcript.vtt" type="text/vtt" />`
        : index === 2
          ? `<psc:chapters version="1.2"><psc:chapter start="00:00:00" title="Inline intro"/>` +
            `<psc:chapter start="00:00:06.500" title="Inline middle" href="${baseUrl}/notes/inline"/></psc:chapters>` +
            `<podcast:transcript url="${baseUrl}/big.vtt" type="text/vtt" />`
          : '';
    return (
      `<item><title>Windowed Episode ${index}</title><guid>ep-${index}</guid><pubDate>${date}</pubDate>` +
      `<description>Episode ${index} notes.</description>` +
      `<enclosure url="${baseUrl}/audio.mp3" type="audio/mpeg" length="${audio.byteLength}" />` +
      `<itunes:duration>00:00:12</itunes:duration><itunes:episode>${index}</itunes:episode>${extras}</item>`
    );
  };
  let items = '';
  for (let index = 1; index <= EPISODES; index += 1) items += item(index);
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:psc="http://podlove.org/simple-chapters">` +
    `<channel><title>E2E Chapters Show</title><link>${baseUrl}/site</link>` +
    `<description>Chapters and transcripts.</description><language>en-us</language>` +
    `<itunes:author>E2E Studio</itunes:author>${items}</channel></rss>`
  );
}

test.beforeAll(async () => {
  server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', baseUrl);
    if (url.pathname === '/feed.xml') {
      response.writeHead(200, { 'Content-Type': 'application/rss+xml' });
      response.end(feedXml());
    } else if (url.pathname === '/chapters.json') {
      response.writeHead(200, { 'Content-Type': 'application/json+chapters' });
      response.end(JSON.stringify(chaptersJson()));
    } else if (url.pathname === '/transcript.vtt') {
      response.writeHead(200, { 'Content-Type': 'text/vtt' });
      response.end(VTT);
    } else if (url.pathname === '/big.vtt') {
      response.writeHead(200, { 'Content-Type': 'text/vtt' });
      response.end(bigVtt());
    } else if (url.pathname === '/audio.mp3') {
      response.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Content-Length': String(audio.byteLength),
        'Accept-Ranges': 'bytes',
      });
      response.end(audio);
    } else {
      response.writeHead(404);
      response.end('not found');
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server did not bind');
  baseUrl = `http://127.0.0.1:${address.port}`;

  dataDir = await mkdtemp(join(tmpdir(), 'statocyst-e2e-chapters-'));
  app = await electron.launch({
    args: ['.', '--no-sandbox', '--disable-gpu', '--ozone-platform=headless', '--headless=new'],
    cwd: root,
    env: {
      ...process.env,
      STATOCYST_DATA_DIR: dataDir,
      STATOCYST_LOG_CONSOLE: '1',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
    },
  });
  page = await app.firstWindow();
  await page.waitForSelector('sc-root .app', { timeout: 30_000 });
  await page.waitForFunction(() => !document.querySelector('.boot'), undefined, { timeout: 30_000 });
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await new Promise<void>((done) => server?.close(() => done()));
  await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
});

test('windows a 2,000-episode list and shows seekable chapters and a synced transcript', async () => {
  const added = await page.evaluate(async (url) => {
    const api = (window as unknown as {
      statocyst: {
        settings: { update: (patch: unknown) => Promise<unknown> };
        podcast: { addFeed: (url: string) => Promise<{ ok: boolean }> };
      };
    }).statocyst;
    await api.settings.update({ podcastAllowLocalNetwork: true });
    return api.podcast.addFeed(`${url}/feed.xml`);
  }, baseUrl);
  expect(added.ok).toBe(true);

  await page.locator('.nav__item').filter({ hasText: 'Podcasts' }).click();
  await page.locator('.feed-card__main').filter({ hasText: 'E2E Chapters Show' }).click();
  await expect(page.getByRole('heading', { name: 'E2E Chapters Show', level: 1 })).toBeVisible({
    timeout: 30_000,
  });

  // Windowed: far fewer rows and DOM nodes than episodes.
  await expect(page.locator('.episode').first()).toBeVisible({ timeout: 30_000 });
  const rows = await page.locator('.episode').count();
  expect(rows).toBeGreaterThan(5);
  expect(rows).toBeLessThan(EPISODES / 20);
  const nodes = await page.evaluate(() => document.querySelectorAll('*').length);
  expect(nodes).toBeLessThan(8000);

  await page
    .locator('.episode')
    .filter({ hasText: 'Windowed Episode 1' })
    .first()
    .locator('.episode__play')
    .click();
  await page.locator('.player__track').click();

  const chapters = page.getByRole('region', { name: 'Chapters', exact: true });
  await expect(chapters.getByRole('button')).toHaveCount(4, { timeout: 20_000 });
  await expect(chapters.getByRole('button', { name: /Cold open/ })).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('.marks i')).toHaveCount(3);

  await chapters.getByRole('button', { name: /Listener mail/ }).click();
  await expect(chapters.getByRole('button', { name: /Listener mail/ })).toHaveAttribute('aria-current', 'true', {
    timeout: 10_000,
  });
  await expect(page.locator('.chapter-now__title')).toContainText('Listener mail');

  await page.getByRole('button', { name: 'Previous chapter' }).click();
  await expect(chapters.getByRole('button', { name: /The deep interview/ })).toHaveAttribute('aria-current', 'true', {
    timeout: 10_000,
  });

  await page.getByRole('button', { name: 'Transcript', exact: true }).click();
  const transcript = page.getByRole('region', { name: 'Transcript', exact: true });
  await expect(transcript.locator('.cue')).toHaveCount(4);
  await expect(transcript).not.toContainText('<b>');
  await transcript.locator('.cue').filter({ hasText: 'Letters from listeners' }).click();
  await expect(transcript.locator('.cue[aria-current="true"]')).toContainText('Letters from listeners', {
    timeout: 10_000,
  });

  // Search narrows the list; speed and sleep are real menus.
  await transcript.getByRole('searchbox', { name: 'Search transcript' }).fill('thanks');
  await expect(transcript.locator('.cue')).toHaveCount(1);
  const nowPlaying = page.locator('sc-podcast-now-playing');
  await nowPlaying.getByRole('button', { name: /Playback speed/ }).click();
  await page.getByRole('menuitemradio', { name: '2×' }).click();
  await expect(nowPlaying.getByRole('button', { name: 'Playback speed 2 times' })).toBeVisible();
  await nowPlaying.getByRole('button', { name: 'Sleep timer' }).click();
  await expect(page.getByRole('menuitemradio', { name: 'Off' })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('falls back to in-feed chapters and virtualises a 20,000-cue transcript', async () => {
  await page.locator('.nav__item').filter({ hasText: 'Podcasts' }).click();
  await page
    .locator('.episode')
    .filter({ hasText: /Windowed Episode 2(?!\d)/ })
    .first()
    .locator('.episode__play')
    .click();
  await page.locator('.player__track').click();

  // The sidebar status follows the podcast, not the idle music engine.
  await expect(page.locator('.sidebar__foot .status__text')).toHaveText(/Playing|Buffering/, { timeout: 15_000 });
  if (process.env['SHOTS']) {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator('.sidebar__foot').screenshot({ path: `${process.env['SHOTS']}/sidebar-podcast-1280.png` });
  }

  const chapters = page.getByRole('region', { name: 'Chapters', exact: true });
  await expect(chapters.getByRole('button')).toHaveCount(2, { timeout: 20_000 });
  await expect(chapters.getByRole('button', { name: /Inline middle/ })).toBeVisible();

  await page.getByRole('button', { name: 'Transcript', exact: true }).click();
  const transcript = page.getByRole('region', { name: 'Transcript', exact: true });
  await expect(transcript.locator('.cue').first()).toBeVisible({ timeout: 30_000 });
  const rendered = await transcript.locator('.cue').count();
  expect(rendered).toBeGreaterThan(3);
  expect(rendered).toBeLessThan(80);
  expect(await page.evaluate(() => document.querySelectorAll('*').length)).toBeLessThan(8000);

  // Playback walks through the cues; the active one stays rendered and in view.
  const activeCue = transcript.locator('.cue[aria-current="true"]');
  await expect(activeCue).toHaveCount(1, { timeout: 20_000 });
  // The virtual window updates after render. Re-resolve the moving cue while scrolling settles.
  await expect.poll(() => activeCue.evaluateAll(([el]) => {
    if (!el) return false;
    const box = el.getBoundingClientRect();
    const scroller = el.closest('.transcript__scroll')!.getBoundingClientRect();
    return box.bottom > scroller.top && box.top < scroller.bottom;
  })).toBe(true);

  if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/transcript-20k-1280.png` });

  // Search reaches a match far outside any window.
  const search = transcript.getByRole('searchbox', { name: 'Search transcript' });
  await search.fill('number 19990');
  await expect(transcript.locator('.cue')).toHaveCount(1);
  await expect(transcript.locator('.cue')).toContainText('Big cue number 19990');
  await search.fill('');
  await expect(transcript.locator('.cue').nth(1)).toBeVisible();
  await expect(transcript.locator('.cue')).not.toHaveCount(1);

  // Scrolling deep renders that region, and clicking a cue seeks to it.
  await transcript.locator('.transcript__scroll').evaluate((el, row) => {
    el.dispatchEvent(new WheelEvent('wheel'));
    el.scrollTop = 6000 * row;
  }, 64);
  const deep = transcript.locator('.cue').filter({ hasText: 'Big cue number 6003' });
  await expect(deep).toBeVisible({ timeout: 10_000 });
  expect(await transcript.locator('.cue').count()).toBeLessThan(80);
  await deep.click();
  await expect(transcript.locator('.cue[aria-current="true"]')).toContainText('Big cue number 6003', {
    timeout: 10_000,
  });
});
