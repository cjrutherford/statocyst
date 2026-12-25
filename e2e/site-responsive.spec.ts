import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

test('Ocean site keeps navigation, downloads and car tabs usable at each width', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(pathToFileURL(resolve(__dirname, '../site/index.html')).href);
  await page.evaluate(() => document.fonts.ready);
  const nav = page.getByRole('navigation', { name: 'Primary', includeHidden: true });
  const menu = page.locator('.menu-toggle');
  for (const width of [320, 375, 390, 768, 1024, 1121, 1280, 1536]) {
    await page.setViewportSize({ width, height: 800 });
    if (width <= 1120) {
      await menu.focus();
      await page.keyboard.press('Enter');
      await expect(nav).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(nav.locator('a').first()).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(menu).toBeFocused();
      await expect(nav).toBeHidden();
    } else {
      await expect(nav).toBeVisible();
    }
    const outside = await page.locator('a, button, h1, h2, h3, p, summary').evaluateAll(elements =>
      elements.filter(el => {
        const rect = el.getBoundingClientRect();
        return rect.width && (rect.left < -1 || rect.right > innerWidth + 1);
      }).map(el => el.textContent?.trim().slice(0, 38)));
    expect.soft(outside, String(width)).toEqual([]);
  }
  await page.getByRole('tab', { name: 'Now playing' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Browse' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('html')).toHaveCSS('scroll-behavior', 'auto');
});
