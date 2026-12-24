import { expect, test, type Page } from '@playwright/test';
import { WEB_PORT } from './ports';
import { artboard } from './support/doc';
import { downloads } from './support/pickers';
import { appReady } from './support/ready';

// Reading a file in the worker (issue #81, slice 81a). Only a production build shows that Vite emitted the worker chunk
// and that it loads: the unit tests fake the worker. The app would otherwise open the file on the page's own thread.

const URL_APP = `http://127.0.0.1:${WEB_PORT}/?os=windows&home=0`;

async function load(page: Page): Promise<void> {
  await page.goto(URL_APP);
  await page.waitForFunction(() => {
    try {
      return window.__bpTest?.document.state() !== undefined;
    } catch {
      return false; // the app hasn't registered its runtime yet
    }
  });
  await appReady(page);
}

test('a file opens through the read worker and renders', async ({ page }, info) => {
  const problems: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.text().includes('worker_unavailable')) {
      problems.push(msg.text());
    }
  });
  page.on('pageerror', (err) => problems.push(err.message));
  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(worker.url()));

  await downloads.install(page);
  await load(page);
  await page.evaluate(
    (node) => {
      const { document: hooks } = window.__bpTest!;
      const { pages } = JSON.parse(hooks.json()) as { pages: { id: string }[] };
      hooks.dispatch('node.insert', { parentId: pages[0]!.id, node });
    },
    artboard('board', 0, 0, 200, 100, [], { name: 'Worker' }),
  );
  const saved = await page.evaluate(() => window.__bpTest!.document.json());
  const { file } = await downloads.save(page, info, () => page.keyboard.press('Control+S'));

  await load(page);
  expect(workers).toEqual([]);
  await downloads.open(page, file, () => page.keyboard.press('Control+O'));

  await expect(page.getByTestId('doc-title')).toHaveText('Untitled.bp');
  expect(await page.evaluate(() => window.__bpTest!.document.json())).toBe(saved);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        await window.__bpTest!.whenIdle();
        return window.__bpTest!.overlayTitles().map((title) => title.text);
      }),
    )
    .toEqual(['Worker']);
  expect(workers).toEqual([expect.stringMatching(/\/assets\/read\.worker-[\w-]+\.js$/)]);
  expect(problems).toEqual([]);
});
