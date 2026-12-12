import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { samplePng } from './pixels';
import { WEB_PORT } from './ports';

// Pixel-sampling gate for the CanvasKit renderer (ADR 0005 §7). The fixture and the points to check live in
// e2e/fixtures; packages/render draws the same fixture on a CPU surface in Vitest.
const fixture = readFileSync(new URL('./fixtures/render-basic.bp', import.meta.url), 'utf8');
const spec = JSON.parse(readFileSync(new URL('./fixtures/render-basic.samples.json', import.meta.url), 'utf8')) as {
  viewport: { zoom: number; panX: number; panY: number };
  tolerance: number;
  samples: { name: string; x: number; y: number; rgb: number[] }[];
};

// Mirrors packages/ui/src/canvas/test-hooks.ts, which only exists in `--mode e2e` builds.
declare global {
  interface Window {
    __bpTest?: {
      loadDocument(json: string): void;
      setViewport(viewport: { zoom: number; panX: number; panY: number }): void;
      whenIdle(): Promise<void>;
      backendKind(): string;
      backendNote(): string;
      readPixel(x: number, y: number): number[] | null;
      renderAndRead(x: number, y: number): number[] | null;
      loseContext(): Promise<void>;
    };
  }
}

const URL_DEFAULT = `http://127.0.0.1:${WEB_PORT}/`;
const URL_SOFTWARE = `http://127.0.0.1:${WEB_PORT}/?bpRenderer=software`;

const pageErrors = new WeakMap<Page, string[]>();

async function open(page: Page, url: string): Promise<string> {
  const errors: string[] = [];
  pageErrors.set(page, errors);
  page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto(url);
  // The hooks appear once CanvasKit has loaded and the renderer exists.
  await page.waitForFunction(() => Boolean(window.__bpTest?.backendKind()), undefined, { timeout: 30_000 });
  await page.evaluate(
    ({ json, viewport }) => {
      window.__bpTest?.loadDocument(json);
      window.__bpTest?.setViewport(viewport);
    },
    { json: fixture, viewport: spec.viewport },
  );
  const kind = await page.evaluate(() => window.__bpTest?.backendKind() ?? '');
  const note = await page.evaluate(() => window.__bpTest?.backendNote() ?? '');
  test.info().annotations.push({ type: 'backend', description: note === '' ? kind : `${kind} (${note})` });
  console.log(`backend: ${kind} ${note}`);
  return kind;
}

async function expectSamples(page: Page, dpr: number): Promise<void> {
  await page.evaluate(() => window.__bpTest?.whenIdle());
  const png = await page.getByTestId('canvas').screenshot();
  const { zoom, panX, panY } = spec.viewport;
  const points = spec.samples.map((s) => ({
    x: Math.floor((s.x * zoom + panX) * dpr),
    y: Math.floor((s.y * zoom + panY) * dpr),
  }));
  const colors = await samplePng(page, png, points);
  const failures = spec.samples.flatMap((s, i) => {
    const got = colors[i] ?? [];
    return got.some((v, c) => Math.abs(v - (s.rgb[c] as number)) > spec.tolerance)
      ? [`${s.name}: got ${got.join(',')}, want ${s.rgb.join(',')} at ${points[i]?.x},${points[i]?.y}`]
      : [];
  });
  let diagnostics: unknown = null;
  if (failures.length > 0) {
    // What the surface holds versus what the screenshot shows, and whether waiting for more frames helps.
    const first = points[0] ?? { x: 0, y: 0 };
    const twoFrames = () =>
      page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await twoFrames();
    const lagged = await samplePng(page, await page.getByTestId('canvas').screenshot(), [first]);
    const surface = await page.evaluate(({ x, y }) => window.__bpTest?.renderAndRead(x, y), first);
    await twoFrames();
    const later = await samplePng(page, await page.getByTestId('canvas').screenshot(), [first]);
    const frames = await page.evaluate(() => (window as unknown as { __bpFrames?: unknown[] }).__bpFrames);
    diagnostics = {
      point: first,
      frames,
      screenshotAfterTwoMoreFramesNoRedraw: lagged[0],
      surfaceAfterRedraw: surface,
      screenshotAfterRedrawAndTwoFrames: later[0],
    };
  }
  // Errors from drawing arrive after the frame, so they are checked here rather than in `open`.
  expect({ errors: pageErrors.get(page), failures, diagnostics }).toEqual({
    errors: [],
    failures: [],
    diagnostics: null,
  });
}

for (const dpr of [1, 2]) {
  test.describe(`renderer at ${dpr}x`, () => {
    test.use({ deviceScaleFactor: dpr });

    test('draws the fixture (default backend)', async ({ page, browserName }) => {
      const kind = await open(page, URL_DEFAULT);
      if (browserName === 'chromium') {
        expect(kind).toBe('webgl');
      }
      await expectSamples(page, dpr);
    });

    test('draws the fixture (forced software renderer)', async ({ page }) => {
      expect(await open(page, URL_SOFTWARE)).toBe('software');
      await expectSamples(page, dpr);
    });

    test('sizes the canvas buffer to the CSS size times the pixel ratio', async ({ page }) => {
      await open(page, URL_DEFAULT);
      const sizes = async () =>
        page.getByTestId('canvas').evaluate((el: HTMLCanvasElement) => ({
          css: [el.clientWidth, el.clientHeight],
          buffer: [el.width, el.height],
        }));
      let s = await sizes();
      expect(s.buffer).toEqual(s.css.map((v) => Math.round(v * dpr)));
      await page.setViewportSize({ width: 800, height: 600 });
      await expect.poll(sizes).toEqual({ css: [800, 600], buffer: [800 * dpr, 600 * dpr] });
      s = await sizes();
      expect(s.buffer).toEqual([800 * dpr, 600 * dpr]);
    });

    test('recovers from a lost WebGL context', async ({ page }) => {
      const kind = await open(page, URL_DEFAULT);
      test.skip(kind !== 'webgl', 'no WebGL context to lose');
      await expectSamples(page, dpr);
      await page.evaluate(() => window.__bpTest?.loseContext());
      await expectSamples(page, dpr);
    });
  });
}
