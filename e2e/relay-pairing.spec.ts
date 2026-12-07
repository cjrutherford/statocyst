import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(__dirname, '..');

async function launch(dataDir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', '--no-sandbox', '--disable-gpu', '--ozone-platform=headless', '--headless=new'],
    cwd: root,
    env: {
      ...process.env,
      STATOCYST_DATA_DIR: dataDir,
      STATOCYST_LOG_CONSOLE: '0',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
    },
  });
  const page = await app.firstWindow();
  await page.waitForSelector('sc-root .app', { timeout: 30_000 });
  await page.waitForFunction(() => !document.querySelector('.boot'), undefined, { timeout: 30_000 });
  return { app, page };
}

// The renderer talks to the real preload; only the main-process relay IPC handlers are replaced, so the
// pairing UI is exercised end to end without a relay.
test('relay pairing UI: input formatting, errors, success and unpair', async () => {
  test.setTimeout(120_000);
  const dataDir = await mkdtemp(join(tmpdir(), 'statocyst-relay-ui-'));
  let app: ElectronApplication | null = null;
  try {
    const launched = await launch(dataDir);
    app = launched.app;
    const page = launched.page;

    await app.evaluate(({ ipcMain }) => {
      const empty = {
        hosts: [], paired: false, relayHost: null, deviceId: null, deviceName: null,
        pluginSpkiSha256: null, pairedAt: null, certNotAfter: null,
      };
      const entry = {
        relayHost: 'abcde12345.tunnel.localtest', deviceId: '0123456789abcdef0123456789abcdef',
        deviceName: 'Statocyst Desktop', pluginSpkiSha256: 'ab'.repeat(32),
        pairedAt: '2026-12-02T00:00:00.000Z', certNotAfter: '2027-12-02T00:00:00.000Z',
      };
      const paired = { hosts: [entry], paired: true, ...entry };
      const g = globalThis as unknown as { __relayCalls: Array<Record<string, string>>; __relayState: unknown; __unpairArgs?: unknown };
      g.__relayCalls = [];
      g.__relayState = empty;
      for (const channel of ['relay:pair', 'relay:status', 'relay:unpair']) ipcMain.removeHandler(channel);
      ipcMain.handle('relay:status', () => g.__relayState);
      ipcMain.handle('relay:pair', async (_event, args: Record<string, string>) => {
        g.__relayCalls.push(args);
        await new Promise((r) => setTimeout(r, 400));
        if (g.__relayCalls.length === 1) return { ok: false, error: { code: 'wrong_code', message: 'x' } };
        if (g.__relayCalls.length === 2) return { ok: false, error: { code: 'code_refused', message: 'x' } };
        g.__relayState = paired;
        return { ok: true, value: paired };
      });
      ipcMain.handle('relay:unpair', (_event, args?: unknown) => {
        g.__unpairArgs = args;
        g.__relayState = empty;
        return empty;
      });
    });

    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'Jellyfin' }).click();
    await expect(page.getByText('Statocyst Relay')).toBeVisible();

    const host = page.getByLabel('Relay hostname');
    const code = page.getByLabel('Pairing code');
    const pair = page.getByRole('button', { name: 'Pair', exact: true });
    await expect(pair).toBeDisabled();

    // Input formatting and the 44px hit areas.
    await host.fill('abcde12345.tunnel.localtest');
    await code.pressSequentially('k7qdm2x9pw');
    await expect(code).toHaveValue('K7QD-M2X9PW');
    for (const control of [host, code, pair]) {
      const box = await control.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
    await code.focus();
    await expect(code).toBeFocused();

    // Wrong code.
    await expect(pair).toBeEnabled();
    await pair.click();
    await expect(page.getByRole('status').filter({ hasText: 'Pairing securely' })).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: 'That code is not right' })).toBeVisible();

    // Locked or expired code.
    await code.fill('');
    await code.pressSequentially('zzzzzzzzzz');
    await pair.click();
    await expect(page.getByRole('alert').filter({ hasText: 'The code was refused' })).toBeVisible();

    // Success.
    await code.fill('');
    await code.pressSequentially('k7qd-m2x9pw');
    await pair.click();
    await expect(page.getByText('Paired', { exact: true })).toBeVisible();
    await expect(page.getByText('abcde12345.tunnel.localtest').first()).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'Add the relay address' })).toBeVisible();
    const calls = await app.evaluate(() => (globalThis as unknown as { __relayCalls: unknown }).__relayCalls);
    expect(calls).toEqual([
      { host: 'abcde12345.tunnel.localtest', code: 'K7QD-M2X9PW', deviceName: 'Statocyst Desktop' },
      expect.objectContaining({ code: 'ZZZZ-ZZZZZZ' }),
      expect.objectContaining({ code: 'K7QD-M2X9PW' }),
    ]);

    await page.getByRole('button', { name: 'Use as server URL' }).click();
    await expect(page.getByLabel('Server URL')).toHaveValue('https://abcde12345.tunnel.localtest');

    // Unpair returns to the form.
    await page.getByRole('button', { name: 'Unpair abcde12345.tunnel.localtest' }).click();
    await expect(page.getByRole('button', { name: /^Unpair / })).toHaveCount(0);
    await expect(page.getByText('Paired', { exact: true })).toHaveCount(0);
    expect(await app.evaluate(() => (globalThis as unknown as { __unpairArgs: unknown }).__unpairArgs)).toEqual({ host: 'abcde12345.tunnel.localtest' });
    await expect(page.getByLabel('Pairing code')).toBeVisible();
  } finally {
    await app?.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
