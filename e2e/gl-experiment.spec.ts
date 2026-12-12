import { test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { samplePng } from './pixels';
import { WEB_PORT } from './ports';

// Temporary diagnostics for WebKit's WebGL path: logs, never fails.
const fixture = readFileSync(new URL('./fixtures/render-basic.bp', import.meta.url), 'utf8');
const pt = { x: 150, y: 127 };
for (const v of ['', 'offscreen', 'preserve', 'both']) {
  test(`gl experiment ${v || 'default'}`, async ({ page }) => {
    await page.goto(`http://127.0.0.1:${WEB_PORT}/?bpGl=${v}`);
    await page.waitForFunction(() => Boolean((window as any).__bpTest?.backendKind()), undefined, { timeout: 30_000 });
    const inFrame = await page.evaluate(
      ({ json, pt }) => {
        const t = (window as any).__bpTest;
        t.loadDocument(json);
        t.setViewport({ zoom: 1.25, panX: -50, panY: -60 });
        return t.renderAndRead(pt.x, pt.y);
      },
      { json: fixture, pt },
    );
    await page.evaluate(() => (window as any).__bpTest.whenIdle());
    const png = await page.getByTestId('canvas').screenshot();
    const shot = await samplePng(page, png, [pt]);
    const kind = await page.evaluate(() => (window as any).__bpTest.backendKind());
    console.log(`GLEXP ${v || 'default'}: kind=${kind} inFrame=${inFrame} screenshot=${shot[0]}`);
  });
}
