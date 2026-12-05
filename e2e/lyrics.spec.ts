import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '..');

test('Now Playing shows sidecar .lrc lyrics, follows playback and validates the IPC call', async () => {
  test.setTimeout(120_000);
  const dataDir = await mkdtemp(join(tmpdir(), 'statocyst-lyrics-data-'));
  const demoDir = await mkdtemp(join(tmpdir(), 'statocyst-lyrics-demo-'));
  await copyFile(join(root, 'fixtures/audio/01-sonar-bloom.mp3'), join(demoDir, '01-sonar-bloom.mp3'));
  await writeFile(
    join(demoDir, '01-sonar-bloom.lrc'),
    ['[ar:Test]', '[00:00.50]Down in the deep', '[00:03.00]Where the sonar blooms', '[00:30.00]Far past the end'].join('\n'),
  );
  let app: ElectronApplication | null = null;
  try {
    app = await electron.launch({
      args: ['.', '--no-sandbox', '--disable-gpu', '--ozone-platform=headless', '--headless=new'],
      cwd: root,
      env: {
        ...process.env,
        STATOCYST_DATA_DIR: dataDir,
        STATOCYST_DEMO_DIR: demoDir,
        STATOCYST_LOG_CONSOLE: '0',
        ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      },
    });
    const page = await app.firstWindow();
    await page.waitForSelector('sc-root .app', { timeout: 30_000 });
    await page.waitForFunction(() => !document.querySelector('.boot'), undefined, { timeout: 30_000 });
    await page.getByRole('button', { name: /load demo/i }).first().click();
    await expect.poll(() => page.locator('tr.track-row').count(), { timeout: 30_000 }).toBe(1);

    // The IPC contract rejects malformed ids and returns null for unknown ones.
    const invalid = await page.evaluate(() => (window as any).statocyst.library.getLyrics(''));
    expect(invalid.ok).toBe(false);
    const unknown = await page.evaluate(() => (window as any).statocyst.library.getLyrics('nope'));
    expect(unknown).toEqual({ ok: true, value: null });

    await page.locator('tr.track-row').first().locator('.icon-btn--play').click();
    await page.locator('.player__track').click();
    await page.getByRole('button', { name: 'Lyrics', exact: true }).click();

    const lines = page.locator('.lyrics__line');
    await expect(lines).toHaveCount(3);
    await expect(lines.first()).toHaveText('Down in the deep');
    // Playback is running, so the first line becomes current.
    await expect(page.locator('.lyrics__line.is-active')).toHaveText(/Down in the deep|Where the sonar blooms/);
    await lines.nth(1).click();
    await expect(page.locator('.lyrics__line.is-active')).toHaveText('Where the sonar blooms');
  } finally {
    await app?.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(demoDir, { recursive: true, force: true });
  }
});

test('bundled demo track has synced lyrics; mid-song seek highlights a line', async () => {
  test.setTimeout(120_000);
  const dataDir = await mkdtemp(join(tmpdir(), 'statocyst-lyrics-data-'));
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
    await expect.poll(() => page.locator('tr.track-row').count(), { timeout: 30_000 }).toBeGreaterThan(0);
    await page.locator('tr.track-row', { hasText: /Sonar Bloom/i }).first().locator('.icon-btn--play').click();
    await page.locator('.player__track').click();
    await page.getByRole('button', { name: 'Lyrics', exact: true }).click();
    await expect(page.locator('.lyrics__line').first()).toBeVisible();
    await page.locator('.lyrics__line').nth(3).click();
    const active = page.locator('.lyrics__line.is-active[aria-current="true"]');
    await expect(active).toHaveCount(1);
    await expect(page.locator('.lyrics__note')).toHaveCount(0);
  } finally {
    await app?.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
