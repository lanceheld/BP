import { expect, type Page } from '@playwright/test';

/**
 * Waits until the app takes input. Call it after every load or reload, before interacting: the workspace is `inert`,
 * yet visible, while the recovery check runs (ADR 0021 §6), and focus or clicks sent to it then are lost. It reads the
 * page only, so it works in builds without test hooks too. Not for a load that offers a recovery copy.
 */
export async function appReady(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="workspace"]:not([inert])')).toBeVisible();
}
