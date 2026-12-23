import { expect, test, type Page } from '@playwright/test';
import { DESKTOP_PORT } from './ports';
import { closeHome } from './support/home';
import { appReady } from './support/ready';

// The macOS menu bar's side in the page (ADR 0018). A browser has no Rust side, so a stand-in for
// `__TAURI_INTERNALS__` records what the page invokes, as in exit.spec.ts. Building a real menu is not tested here.
type Call = { cmd: string; args: Record<string, unknown> };
type Recorded = { calls: Call[] };

async function loadMac(page: Page, { rejectMenuSet = false } = {}): Promise<void> {
  await page.addInitScript((reject) => {
    const calls: Call[] = [];
    const invoke = async (cmd: string, args: Record<string, unknown>) => {
      calls.push({ cmd, args });
      if (reject && cmd === 'menu_set') {
        throw new Error('this system does not use the native menu bar');
      }
      return cmd === 'recent_list' ? [] : null; // an empty recent files list (ADR 0022 §8)
    };
    // Detection reads userAgentData first (Chromium), then platform, so hide the first to pick the OS under test.
    Object.defineProperty(navigator, 'userAgentData', { get: () => undefined });
    Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });
    Object.assign(window, { calls, __TAURI_INTERNALS__: { invoke, transformCallback: () => 1 } });
  }, rejectMenuSet);
  await page.goto(`http://127.0.0.1:${DESKTOP_PORT}/`);
  await appReady(page);
  await closeHome(page);
  if (rejectMenuSet) {
    return;
  }
  // Closing Home sends the bar its enabled document items: wait for that, and count updates from after it.
  await expect.poll(async () => (await calls(page, 'menu_update')).length).toBe(1);
  await page.evaluate(() => {
    const { calls: recorded } = window as unknown as Recorded;
    recorded.splice(
      recorded.findIndex((call) => call.cmd === 'menu_update'),
      1,
    );
  });
}

const calls = (page: Page, cmd: string) =>
  page.evaluate((name) => (window as unknown as Recorded).calls.filter((c) => c.cmd === name), cmd);

type Item = { id: string; label: string; enabled: boolean };

test('the hamburger menu replaces the native bar when menu_set is rejected', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  await loadMac(page, { rejectMenuSet: true });

  await expect(page.getByTestId('app-menu-button')).toBeVisible();
  await expect.poll(() => errors.some((text) => text.includes('menu bar could not be shown'))).toBe(true);
  // The fallback is the "other" structure, with Exit.
  await page.getByTestId('app-menu-button').click();
  await page.getByTestId('app-menu-item-file').click();
  await expect(page.getByTestId('app-menu-item-app.exit')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  await page.reload();
  await appReady(page);
  await closeHome(page);
  await expect(page.getByTestId('app-menu-button')).toBeVisible();
  expect((await calls(page, 'menu_set')).length).toBeGreaterThan(0);
});

test('focusing a text field enables Undo, Redo, Delete and Select All, and leaving it disables them again', async ({
  page,
}) => {
  await loadMac(page);
  await expect.poll(async () => (await calls(page, 'menu_set')).length).toBe(1);
  await expect(page.getByTestId('app-menu-button')).toHaveCount(0);
  const [set] = await calls(page, 'menu_set');
  const ids = JSON.stringify(set?.args.nodes);
  for (const id of ['edit.undo', 'edit.redo', 'edit.delete', 'edit.selectAll']) {
    expect(ids).toContain(`"id":"${id}"`);
  }

  await page.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'probe';
    document.body.append(input);
    input.focus();
  });
  await expect.poll(async () => (await calls(page, 'menu_update')).length).toBe(1);
  const [focused] = await calls(page, 'menu_update');
  const byId = (call: Call | undefined) =>
    Object.fromEntries(((call?.args.items ?? []) as Item[]).map((item) => [item.id, item]));
  expect(byId(focused)).toEqual({
    'edit.undo': { id: 'edit.undo', label: 'Undo', enabled: true },
    'edit.redo': { id: 'edit.redo', label: 'Redo', enabled: true },
    'edit.delete': { id: 'edit.delete', label: 'Delete', enabled: true },
    'edit.selectAll': { id: 'edit.selectAll', label: 'Select All', enabled: true },
  });

  await page.evaluate(() => (document.getElementById('probe') as HTMLInputElement).blur());
  await expect.poll(async () => (await calls(page, 'menu_update')).length).toBe(2);
  const [, blurred] = await calls(page, 'menu_update');
  expect(Object.values(byId(blurred)).map((item) => item.enabled)).toEqual([false, false, false, false]);
});
