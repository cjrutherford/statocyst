import { _electron as electron, expect, test } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('album choices persist, retry failed release downloads and restore the source cover', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'statocyst-artwork-'));
  const root = resolve(__dirname, '..');
  const app = await electron.launch({
    args: ['.', '--no-sandbox', '--disable-gpu', '--ozone-platform=headless', '--headless=new'],
    cwd: root,
    env: { ...process.env, STATOCYST_DATA_DIR: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    const image = join(root, 'apps/desktop/public/branding/statocyst-symbol.png');
    const albums = page.getByRole('tab', { name: /Albums/ });
    const card = page.locator('.album-card').first();
    const dialog = page.getByRole('dialog');
    const apply = dialog.getByText('Apply to album');
    await page.getByRole('button', { name: /load demo/i }).first().click();
    await expect(page.locator('tr.track-row')).toHaveCount(4);
    await albums.click();
    const original = await card.locator('img').getAttribute('src');
    await card.click();
    await page.getByText('Edit artwork', { exact: true }).click();
    await page.setViewportSize({ width: 360, height: 740 });
    await dialog.locator('input[type=file]').setInputFiles(image);
    const zoom = dialog.getByRole('button', { name: 'Toggle full size' });
    await zoom.click();
    await expect(zoom).toHaveAttribute('aria-pressed', 'true');
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await zoom.click();
    await apply.click();
    await expect(dialog).toHaveCount(0);
    await page.setViewportSize({ width: 1100, height: 850 });
    await page.reload();
    await albums.click();
    await expect(card.locator('img')).toHaveAttribute('src', /^blob:/);
    await expect(page.locator('.album-card').nth(1).locator('img')).not.toHaveAttribute('src', /^blob:/);
    await card.click({ button: 'right' });
    await expect(dialog.getByText(/Local image/).first()).toBeVisible();
    const headers = { 'access-control-allow-origin': '*' };
    const id = '12345678-1234-1234-1234-123456789abc';
    await page.route('https://musicbrainz.org/**', route => route.fulfill({
      headers, json: { releases: [{ id, title: 'Alternate edition', country: 'UK', date: '2000' }] },
    }));
    let attempts = 0;
    await page.route('https://coverartarchive.org/**', route => {
      if (route.request().url().endsWith('1200') && ++attempts === 1) return route.fulfill({ status: 404, headers });
      return route.fulfill({ path: image, headers, contentType: 'image/png' });
    });
    await dialog.getByLabel('Album', { exact: true }).fill('Corrected title');
    await dialog.getByRole('button', { name: 'Search', exact: true }).click();
    await dialog.getByText('Alternate edition').click();
    await expect(dialog.getByRole('alert')).toContainText('Cover unavailable');
    await dialog.getByText('Alternate edition').click();
    await apply.click();
    await card.click({ button: 'right' });
    await expect(dialog.locator('header')).toContainText('Cover Art Archive');
    await dialog.getByText('Restore automatic artwork').click();
    await expect(card.locator('img')).toHaveAttribute('src', original!);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
