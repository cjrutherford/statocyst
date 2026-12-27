import { execFileSync } from 'node:child_process';
import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';

const audio = resolve(__dirname, '../resources/demo/01-sonar-bloom.mp3');
const feed = `<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0"><channel><title>Sample show</title><description>Test feed</description>
  <item><title>First episode</title><guid>ep-one</guid>
    <enclosure url="https://publisher.example/audio.mp3" type="audio/mpeg" length="314000"/>
    <podcast:alternateEnclosure type="video/mp4">
      <podcast:source uri="https://publisher.example/video.mp4" contentType="video/mp4"/>
    </podcast:alternateEnclosure>
  </item></channel></rss>`;

test('imports music, subscribes, pins and plays an episode after an offline reload', async ({ page, context }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await context.route('https://**/*', route => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': '*' };
    if (url.hostname !== 'publisher.example') return route.fulfill({ headers, json: { results: [] } });
    if (url.pathname === '/audio.mp3') return route.fulfill({ headers, path: audio, contentType: 'audio/mpeg' });
    return route.fulfill({ headers, body: feed, contentType: 'application/rss+xml' });
  });
  await page.goto('/');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose files' }).click();
  await (await chooser).setFiles(audio);
  await expect(page.locator('tr.track-row')).toContainText('Sonar Bloom');
  await page.getByRole('tab', { name: /Albums/ }).click();
  await page.getByRole('button', { name: 'Manage artwork' }).click();
  await expect(page.getByLabel('Missing covers only')).toBeVisible();
  await page.locator('.album-card').first().click();
  await expect(page.getByRole('dialog', { name: 'Edit artwork' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Manage artwork' }).click();
  await page.locator('.album-card').first().click();
  await expect(page.getByText('Edit artwork', { exact: true })).toBeVisible();
  await page.locator('.nav__item').filter({ hasText: 'Podcasts' }).click();
  await page.getByRole('button', { name: 'Discover', exact: true }).click();
  await page.locator('#podcast-search').fill('https://publisher.example/rss');
  await page.locator('#podcast-search').press('Enter');
  await expect(page.getByRole('heading', { name: 'Sample show' })).toBeVisible();
  await page.getByRole('button', { name: 'Download episode' }).first().click();
  await expect(page.getByRole('button', { name: 'Remove download' }).first()).toBeVisible();
  // Activation precedes prefetch. Wait for the shell before simulating disconnection.
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await expect.poll(() => page.evaluate(async () => {
    const manifest = await (await fetch('/ngsw.json')).json();
    const urls: string[] = manifest.assetGroups[0].urls;
    const stored = await Promise.all(urls.map(url => caches.match(url, { ignoreVary: true })));
    return stored.every(Boolean);
  }), { timeout: 20000 }).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('tr.track-row')).toContainText('Sonar Bloom');
  await page.locator('.nav__item').filter({ hasText: 'Offline' }).click();
  await page.getByText('First episode', { exact: true }).first().click();
  await expect.poll(() => page.evaluate(async () => (await (window as any).statocyst.playback.getSnapshot('podcast')).positionMs)).toBeGreaterThan(0);
  expect(await page.evaluate(() => (window as any).statocyst.playback.getSnapshot('podcast'))).toMatchObject({
    localMedia: true, mediaForm: 'audio', presentation: 'audio-only', videoAvailable: true,
  });
  expect(errors).toEqual([]);
});

test('rolling cache observes a direct audio stream and clears it independently', async ({ page, context }) => {
  await context.route('https://music.example/**', route => route.fulfill({
    headers: { 'access-control-allow-origin': '*' }, path: audio, contentType: 'audio/mpeg',
  }));
  await page.goto('/');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.evaluate(async () => {
    const plugin = (window as any).Capacitor.Plugins.Statocyst;
    const url = 'https://music.example/Audio/song/stream?static=true';
    plugin.observeStream('test', url, 10000000);
    const player = new Audio(url);
    document.body.appendChild(player);
    await player.play();
  });
  const entries = () => page.evaluate(async () => (await (window as any).statocyst.cache.stats()).entries);
  await expect.poll(entries).toBe(1);
  await page.evaluate(() => (window as any).statocyst.cache.clear());
  expect(await entries()).toBe(0);
});

test('a busy MusicBrainz lookup leaves Apple search and cover selection available', async ({ page, context }) => {
  let appleRequests = 0;
  const headers = { 'access-control-allow-origin': '*' };
  await context.route('https://musicbrainz.org/**', route => route.fulfill({ status: 503, headers }));
  await context.route('https://itunes.apple.com/**', route => {
    appleRequests++;
    return route.fulfill({ headers, json: { results: [{
      collectionId: 101, collectionName: 'Test edition', artistName: 'Sample artist',
      artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/test/100x100bb.jpg',
    }] } });
  });
  await context.route('https://is1-ssl.mzstatic.com/**', route => route.fulfill({
    path: resolve(__dirname, '../apps/desktop/public/branding/statocyst-symbol.png'), contentType: 'image/png', headers,
  }));
  await page.goto('/');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose files' }).click();
  await (await chooser).setFiles(audio);
  await page.getByRole('tab', { name: /Albums/ }).click();
  await page.getByRole('button', { name: 'Manage artwork' }).click();
  await page.locator('.album-card').first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Year').fill('');
  await dialog.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('MusicBrainz is busy');
  expect(appleRequests).toBe(0);
  await dialog.getByRole('button', { name: 'Search Apple' }).click();
  await dialog.getByText('Test edition').click();
  await dialog.getByRole('button', { name: 'Apply to album' }).click();
  await expect(dialog).toBeHidden();
  await page.locator('.album-card').first().click();
  await expect(dialog.locator('header')).toContainText('Apple');
});

test('subscribes via Apple link and resumes a 480p queue after reload', async ({ page, context }, testInfo) => {
  const video = testInfo.outputPath('source.webm');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:s=960x540:r=10',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '1', '-c:v', 'libvpx', '-c:a', 'libopus', video]);
  const headers = { 'access-control-allow-origin': '*' };
  await context.route('https://itunes.apple.com/lookup*', route => route.fulfill({ headers, json: {
    results: [{ collectionId: 1234, kind: 'podcast', feedUrl: 'https://publisher.example/rss' }],
  } }));
  let attempts = 0;
  await context.route('https://publisher.example/**', route => {
    if (route.request().url().endsWith('video.mp4')) {
      if (++attempts === 1) return route.fulfill({ headers, status: 503 });
      return route.fulfill({ headers, path: video, contentType: 'video/webm' });
    }
    return route.fulfill({ headers, body: feed, contentType: 'application/rss+xml' });
  });
  await page.goto('/');
  await page.locator('.nav__item').filter({ hasText: 'Podcasts' }).click();
  await page.getByRole('button', { name: 'Discover', exact: true }).click();
  await page.locator('#podcast-search').fill('https://podcasts.apple.com/us/podcast/show/id1234');
  await page.locator('#podcast-search').press('Enter');
  await page.getByLabel('Download format for pinned episodes').selectOption('video-480p');
  await page.getByRole('button', { name: 'Download episode' }).first().click();
  await expect.poll(() => attempts).toBe(1);
  await page.reload();
  await expect.poll(() => page.evaluate(async () => (await (window as any).statocyst.downloads.list())[0]?.variant),
    { timeout: 15000 }).toBe('video-480p');
  expect(attempts).toBe(2);
  const height = await page.evaluate(async () => {
    const api = (window as any).statocyst;
    const [{ trackId }] = await api.downloads.list();
    const { url } = await (window as any).Capacitor.Plugins.Statocyst.localMedia(trackId);
    const video = document.createElement('video');
    video.src = url;
    await new Promise((resolve, reject) => { video.onloadedmetadata = resolve; video.onerror = reject; });
    return video.videoHeight;
  });
  expect(height).toBe(480);
});
