import { test as base, type BrowserContext } from '@playwright/test';

/**
 * `test` with a persistent context (a user data folder of its own, fresh for each test) in Chromium, for the specs whose
 * File System Access handles end up in IndexedDB: document, recovery and recent. In the unmodified
 * chrome-headless-shell that CI runs, reading an origin-private file handle back from IndexedDB in a normal
 * (incognito-like) context disconnects the browser; in a persistent context it works (ADR 0022, "As built (9c-1)").
 * WebKit and Firefox have no pickers, store no handles and keep the default context.
 */
export const test = base.extend({
  context: async ({ context, browserName, playwright, launchOptions, headless, viewport }, provide, info) => {
    if (browserName !== 'chromium') {
      await provide(context);
      return;
    }
    const persistent: BrowserContext = await playwright.chromium.launchPersistentContext(info.outputPath('user-data'), {
      ...launchOptions,
      headless,
      viewport,
      acceptDownloads: true,
    });
    try {
      await provide(persistent);
    } finally {
      await persistent.close();
    }
  },
  page: async ({ context }, provide) => {
    // The persistent context opens with one page: use it, so the test has the only tab.
    await provide(context.pages()[0] ?? (await context.newPage()));
  },
});

export { expect } from '@playwright/test';
