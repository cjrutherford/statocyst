import { _electron as electron, expect, test } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('automatic artwork requires consent, caches matches and misses, and protects manual selections', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'statocyst-auto-'));
  const root = resolve(__dirname, '..');
  const app = await electron.launch({
    args: ['.', '--no-sandbox', '--disable-gpu', '--ozone-platform=headless', '--headless=new'],
    cwd: root,
    env: { ...process.env, STATOCYST_DATA_DIR: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    await page.waitForSelector('.app');
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('library:list');
      ipcMain.handle('library:list', () => ['One', 'Two', 'Source'].map(album => ({
        id: album, title: album, album, artist: 'Band', year: 2000, durationMs: 1000,
        sourceId: 'local', sourceKind: 'local', sourceLabel: 'Music',
        artworkUrl: album === 'Source' ? 'branding/statocyst-symbol.png' : null,
      })));
    });
    const image = join(root, 'apps/desktop/public/branding/statocyst-symbol.png');
    const headers = { 'access-control-allow-origin': '*' };
    const requests: string[] = [];
    await page.clock.install();
    const release = { id: '12345678-1234-1234-1234-123456789abc', title: 'One', date: '2000',
      'artist-credit': [{ name: 'Band' }], 'track-count': 1 };
    await page.route('https://musicbrainz.org/**', route => {
      const query = new URL(route.request().url()).searchParams.get('query')!;
      if (requests.length === 0) {
        requests.push('limited');
        return route.fulfill({ status: 429, headers: { ...headers, 'retry-after': '90', 'access-control-expose-headers': 'Retry-After' } });
      }
      requests.push(query);
      const two = { ...release, title: 'Two' };
      const releases = query.includes('One') ? [release] : [two, { ...two, id: '22345678-1234-1234-1234-123456789abc' }];
      return route.fulfill({ headers, json: { releases } });
    });
    await page.route('https://coverartarchive.org/**', route => route.fulfill({ headers, path: image, contentType: 'image/png' }));
    const settings = page.locator('.nav__item').filter({ hasText: 'Settings' });
    const albums = page.getByRole('tab', { name: /Albums/ });
    const card = (name: string) => page.locator('.album-card').filter({ hasText: name });
    await page.reload();
    await expect(page.locator('tr.track-row')).toHaveCount(3);
    await settings.click();
    const toggle = page.getByRole('checkbox', { name: /Fetch missing artwork/ });
    await expect(toggle).not.toBeChecked();
    expect(requests).toHaveLength(0);
    await toggle.check();
    await expect(page.getByText(/0 cached .*1 awaiting retry/)).toBeVisible();
    await page.clock.fastForward(61000);
    expect(requests).toEqual(['limited']);
    await page.clock.fastForward(30000);
    await expect(page.getByText(/1 cached .*1 awaiting retry/)).toBeVisible();
    expect(requests).toHaveLength(3);
    await page.reload();
    await albums.click();
    await expect(card('One').locator('img')).toHaveAttribute('src', /^blob:/);
    await card('Two').click({ button: 'right' });
    await expect(page.getByText(/Needs manual review/)).toBeVisible();
    await page.locator('dialog input[type=file]').setInputFiles(image);
    await page.getByText('Apply to album').click();
    await expect(page.locator('dialog')).toHaveCount(0);
    expect(requests).toHaveLength(3);
    await settings.click();
    await toggle.uncheck();
    await page.getByRole('button', { name: 'Reanalyze artwork' }).click();
    await expect(page.getByText(/0 cached .*0 awaiting retry/)).toBeVisible();
    await page.reload();
    await albums.click();
    await expect(card('Two').locator('img')).toHaveAttribute('src', /^blob:/);
    await expect(card('One').locator('img')).not.toHaveAttribute('src', /^blob:/);
    expect(requests).toHaveLength(3);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
