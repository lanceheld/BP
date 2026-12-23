import { expect, test, type Page } from '@playwright/test';
import { DESKTOP_PORT } from './ports';
import { closeHome } from './support/home';
import { appReady } from './support/ready';

// Exit in the desktop build (issue #160; docs/ui/app-menu.md section 11). A browser has no Rust side, so a stand-in for
// `__TAURI_INTERNALS__` records the commands the page invokes; the real window close is not exercised here.
type Recorded = { commands: string[] };

async function load(
  page: Page,
  platform: string,
  startup = ['recent_list', 'recovery_claim', 'window_guard_close'],
): Promise<void> {
  await page.addInitScript((value) => {
    const commands: string[] = [];
    // The recent files list is empty (ADR 0022 §8); every other command answers null.
    const invoke = async (cmd: string) => {
      commands.push(cmd);
      return cmd === 'recent_list' ? [] : null;
    };
    // Detection reads userAgentData first (Chromium), then platform, so hide the first to pick the OS under test.
    Object.defineProperty(navigator, 'userAgentData', { get: () => undefined });
    Object.defineProperty(navigator, 'platform', { get: () => value });
    Object.assign(window, { commands, __TAURI_INTERNALS__: { invoke, transformCallback: () => 1 } });
  }, platform);
  await page.goto(`http://127.0.0.1:${DESKTOP_PORT}/`);
  await expect.poll(async () => [...(await commands(page))].sort()).toEqual(startup);
  await appReady(page);
  await closeHome(page);
}

const commands = (page: Page) => page.evaluate(() => (window as unknown as Recorded).commands);

for (const [os, platform] of [
  ['Windows', 'Win32'],
  ['Linux', 'Linux x86_64'],
] as const) {
  test(`Exit in the ${os} desktop menu closes the window`, async ({ page }) => {
    await load(page, platform);
    await page.getByTestId('app-menu-button').click();
    await page.getByTestId('app-menu-item-file').click();
    const exit = page.getByTestId('app-menu-item-app.exit');
    await expect(exit).toBeVisible();
    await expect(exit).toHaveText(/Exit/);
    await expect(exit).toHaveText(/Alt\+F4/);
    await expect(exit).not.toHaveAttribute('aria-disabled', 'true');

    await exit.click();

    // A clean document: no prompt, straight to the window close.
    await expect
      .poll(async () => [...(await commands(page))].sort())
      .toEqual(['recent_list', 'recovery_claim', 'window_close', 'window_guard_close']);
    expect((await commands(page)).at(-1)).toBe('window_close');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('app-menu-panel-root')).toHaveCount(0);
  });
}

test('the macOS desktop app has no in-app menu, so no Exit row (Quit is native)', async ({ page }) => {
  // On macOS the page also sends its menu bar (ADR 0018).
  await load(page, 'MacIntel', ['menu_set', 'recent_list', 'recovery_claim', 'window_guard_close']);
  await expect(page.getByTestId('canvas')).toBeVisible();
  await expect(page.getByTestId('app-menu-button')).toHaveCount(0);
});
