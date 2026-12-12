import { _electron as electron, expect, test } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('large searches keep tracks and artwork grids windowed and reachable', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'statocyst-scale-'));
  const app = await electron.launch({
    args: ['.', '--no-sandbox', '--disable-gpu', '--ozone-platform=headless', '--headless=new'],
    cwd: resolve(__dirname, '..'),
    env: { ...process.env, STATOCYST_DATA_DIR: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector('.app');
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('library:list');
      ipcMain.handle('library:list', () => Array.from({ length: 10_000 }, (_, i) => ({
        id: 'song-' + i,
        title: 'Test track ' + i + ' with a very long title that should truncate on a phone',
        artist: i < 5000 ? 'A very long artist name for mobile layouts' : 'Artist ' + Math.floor(i / 20),
        album: 'Album ' + Math.floor(i / 10),
        artworkUrl: null,
        durationMs: 190000,
        sizeBytes: 3000000,
        ext: 'mp3',
        sourceId: 'local',
        sourceKind: 'local',
        format: 'mp3',
      })));
    });
    await page.setViewportSize({ width: 1250, height: 805 });
    await page.reload();
    await page.setViewportSize({ width: 320, height: 680 });
    const song = page.locator('.song').first();
    await expect(song).toBeVisible();
    const sizes = await song.evaluate((button) => {
      const row = button.closest('tr')!;
      const tabs = document.querySelector('.mode-tabs')!;
      const title = button.querySelector('.track-cell__title')!;
      const artist = button.querySelector('.track-cell__artist')!;
      return {
        rowWidth: row.offsetWidth,
        rowHeight: row.offsetHeight,
        textWidth: title.clientWidth,
        titleClipped: title.scrollWidth > title.clientWidth,
        artistClipped: artist.scrollWidth > artist.clientWidth,
        tabOverflow: tabs.scrollWidth - tabs.clientWidth,
      };
    });
    expect(sizes.rowWidth).toBeLessThanOrEqual(320);
    expect(sizes.rowHeight).toBe(61);
    expect(sizes.textWidth).toBeGreaterThan(140);
    expect(sizes.titleClipped && sizes.artistClipped).toBe(true);
    expect(sizes.tabOverflow).toBeLessThanOrEqual(1);
    await page.locator('main').evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect(page.locator('.track-row').last()).toBeInViewport();
    await expect(page.locator('.track-row').last()).toContainText('Test track 9999 ');
    await page.setViewportSize({ width: 1250, height: 805 });
    await page.locator('#library-search').fill('test track');
    await expect(page.locator('.result-count')).toHaveText('251 artists · 1000 albums · 10000 tracks');
    await expect(page.locator('tr.track-row').first()).toBeVisible();
    expect(await page.locator('tr.track-row').count()).toBeLessThan(60);
    for (const [tab, selector] of [['Albums', '.album-card'], ['Artists', '.artist-card']]) {
      await page.getByRole('tab', { name: new RegExp(tab) }).click();
      const cards = page.locator(selector);
      await expect(cards.first()).toBeVisible();
      expect(await cards.count()).toBeLessThan(80);
      const first = await cards.first().textContent();
      await page.locator('main').evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await expect(cards.first()).not.toHaveText(first!);
      await expect(cards.last()).toBeInViewport();
    }
    await page.locator('#library-search').fill('test track 9999');
    await expect(page.locator('.artist-card')).toHaveCount(1);
    await expect(page.locator('.artist-card')).toContainText('Artist 499');
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
