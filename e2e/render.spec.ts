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
      overlayTitles(): {
        id: string;
        text: string;
        x: number;
        baseline: number;
        width: number;
        box: { x: number; y: number; width: number; height: number };
      }[];
      hitTestOverlay(x: number, y: number): string | null;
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

const PASTEBOARD = [0xe5, 0xe5, 0xe5];

/**
 * The fixture's artboard title (ADR 0007): laid out where the spec puts it, drawn with ink inside its box (anti-aliased
 * text isn't sampled pixel by pixel), pasteboard just left of it, and hit-testable.
 */
async function expectTitle(page: Page, dpr: number): Promise<void> {
  await page.evaluate(() => window.__bpTest?.whenIdle());
  const titles = (await page.evaluate(() => window.__bpTest?.overlayTitles())) ?? [];
  // Artboard at document (100, 100), zoom 1.25, pan (-50, -60): top-left at (75, 65), baseline 6 px above.
  expect(titles.map((t) => [t.id, t.text, t.x, t.baseline])).toEqual([['board', 'Artboard', 75, 59]]);
  const box = titles[0]?.box ?? { x: 0, y: 0, width: 0, height: 0 };
  const points: { x: number; y: number }[] = [];
  for (let y = Math.ceil(box.y * dpr); y < Math.floor((box.y + box.height) * dpr); y += 1) {
    for (let x = Math.ceil(box.x * dpr); x < Math.floor((box.x + box.width) * dpr); x += 1) {
      points.push({ x, y });
    }
  }
  const left = { x: Math.floor((box.x - 4) * dpr), y: Math.floor((box.y + box.height / 2) * dpr) };
  const colors = await samplePng(page, await page.getByTestId('canvas').screenshot(), [...points, left]);
  const ink = colors.slice(0, -1).filter((c) => (c[0] as number) < 0xe5 - 40).length;
  expect(ink).toBeGreaterThan(30 * dpr * dpr);
  const leftColor = colors.at(-1) ?? [];
  expect(leftColor.every((v, i) => Math.abs(v - (PASTEBOARD[i] as number)) <= spec.tolerance)).toBe(true);
  expect(await page.evaluate(() => window.__bpTest?.hitTestOverlay(80, 55))).toBe('board');
  // The artboard's top edge belongs to the artboard, not the title.
  expect(await page.evaluate(() => window.__bpTest?.hitTestOverlay(80, 66))).toBeNull();
  expect(pageErrors.get(page)).toEqual([]);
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

    test('draws the artboard title (default backend)', async ({ page }) => {
      await open(page, URL_DEFAULT);
      await expectTitle(page, dpr);
    });

    test('draws the artboard title (forced software renderer)', async ({ page }) => {
      expect(await open(page, URL_SOFTWARE)).toBe('software');
      await expectTitle(page, dpr);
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
      await page.setViewportSize({ width: 1000, height: 700 });
      // The canvas fills the canvas area: the window minus the tool column (48), inspector (240) and app bar (40).
      const css = [1000 - 48 - 240, 700 - 40];
      await expect.poll(sizes).toEqual({ css, buffer: css.map((v) => v * dpr) });
      s = await sizes();
      expect(s.buffer).toEqual(css.map((v) => v * dpr));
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
