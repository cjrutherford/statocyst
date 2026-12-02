import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '..');

test('? opens the shortcut overlay; phone Offline rows collapse actions into a More menu', async () => {
  test.setTimeout(120_000);
  const dataDir = await mkdtemp(join(tmpdir(), 'statocyst-polish-'));
  let app: ElectronApplication | null = null;
  try {
    app = await electron.launch({
      args: ['.', '--no-sandbox', '--disable-gpu', '--ozone-platform=headless', '--headless=new'],
      cwd: root,
      env: { ...process.env, STATOCYST_DATA_DIR: dataDir, STATOCYST_LOG_CONSOLE: '0', ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
    });
    const page = await app.firstWindow();
    await page.waitForSelector('sc-root .app', { timeout: 30_000 });
    await page.waitForFunction(() => !document.querySelector('.boot'), undefined, { timeout: 30_000 });
    await page.getByRole('button', { name: /load demo/i }).first().click();
    await expect.poll(() => page.locator('tr.track-row').count(), { timeout: 30_000 }).toBe(4);

    // Shortcut overlay: opens from the page body, and not while typing in a text input.
    await page.keyboard.press('?');
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.locator('.sc-dialog__keys')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.locator('#library-search').focus();
    await page.keyboard.press('?');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('#library-search')).toHaveValue('?');
    await page.locator('#library-search').fill('');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    // Phone Offline rows: one More button instead of three icon buttons.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Offline', exact: true }).locator('visible=true').first().click();
    await expect(page.locator('.row-more:visible')).toHaveCount(4);
    await expect(page.locator('.row-act:visible')).toHaveCount(0);
    await page.locator('.row-more:visible').first().click();
    const items = page.locator('.more-menu [role="menuitem"]');
    await expect(items).toHaveCount(3);
    await expect(items.first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('.more-menu')).toHaveCount(0);
  } finally {
    await app?.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
