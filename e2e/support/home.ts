import { expect, type Page } from '@playwright/test';

/**
 * Closes the Home screen that shows at launch, as a user would. For the desktop entry only: its preview is a production
 * build, where `?home=0` has no effect (docs/ui/home-screen.md section 2). Web specs add `home=0` to the URL.
 */
export async function closeHome(page: Page): Promise<void> {
  await page.getByTestId('home-close').click();
  await expect(page.getByTestId('home-screen')).toHaveCount(0);
}
