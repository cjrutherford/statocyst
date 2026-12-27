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
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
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
