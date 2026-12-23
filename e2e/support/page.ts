import { test, type Page } from '@playwright/test';
import { samplePng } from '../pixels';
import { WEB_PORT } from '../ports';
import { hooks, type Viewport } from './hooks';
import { appReady } from './ready';

/** `?home=0`: without the Home screen, which covers the canvas at launch (docs/ui/home-screen.md section 2). */
export const URL_DEFAULT = `http://127.0.0.1:${WEB_PORT}/?home=0`;
export const URL_SOFTWARE = `http://127.0.0.1:${WEB_PORT}/?bpRenderer=software&home=0`;

/** The pixel tolerance the pixel specs share. A spec with another value passes its own to `near`. */
export const TOLERANCE = 3;

/** Console errors and uncaught exceptions per page, filled from `open` on. Assert `toEqual([])` at the end of a test. */
export const pageErrors = new WeakMap<Page, string[]>();

export interface OpenOptions {
  /** `software` forces the CPU renderer (`?bpRenderer=software`); `default` lets the app choose (WebGL if it can). */
  renderer?: 'default' | 'software';
  /** Canonical JSON for `loadDocument`. Omit to leave the app's own document. */
  doc?: string;
  viewport?: Viewport;
  /** Wait for `whenIdle()` once the document and viewport are set (default true). */
  settle?: boolean;
  /** `?os=`: the OS whose keys and look the app uses. Omit to let the app detect it. */
  os?: 'windows' | 'mac' | 'linux';
}

/**
 * Opens the web build, waits for the hooks, loads the document and viewport, and starts collecting errors. Resolves to
 * the backend kind (`webgl` or `software`).
 */
export async function open(page: Page, options: OpenOptions = {}): Promise<string> {
  const { renderer = 'software', doc, viewport = { zoom: 1, panX: 0, panY: 0 }, settle = true, os } = options;
  const errors: string[] = [];
  pageErrors.set(page, errors);
  page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
  page.on('pageerror', (err) => errors.push(err.message));
  const url = new URL(renderer === 'software' ? URL_SOFTWARE : URL_DEFAULT);
  if (os !== undefined) {
    url.searchParams.set('os', os);
  }
  await page.goto(url.href);
  await appReady(page);
  // The hooks appear once CanvasKit has loaded and the renderer exists.
  await page.waitForFunction(() => Boolean(window.__bpTest?.backendKind()), undefined, { timeout: 30_000 });
  await page.evaluate(
    ({ json, vp }) => {
      if (json !== undefined) {
        window.__bpTest?.loadDocument(json);
      }
      window.__bpTest?.setViewport(vp);
    },
    { json: doc, vp: viewport },
  );
  if (settle) {
    await idle(page);
  }
  const kind = await hooks(page, (h) => h.backendKind());
  const note = await hooks(page, (h) => h.backendNote());
  test.info().annotations.push({ type: 'backend', description: note === '' ? kind : `${kind} (${note})` });
  console.log(`backend: ${kind} ${note}`);
  return kind;
}

/** Resolves once the chrome font has loaded and no frame is pending. */
export const idle = (page: Page): Promise<void> => hooks(page, (h) => h.whenIdle());

/** Sets the viewport through the hook and waits for the frame. */
export async function setViewport(page: Page, viewport: Viewport): Promise<void> {
  await page.evaluate((vp) => window.__bpTest?.setViewport(vp), viewport);
  await idle(page);
}

/** Sets the overlay's selection and hover (until the selection tool wires it) and waits for the frame. */
export async function select(page: Page, selection: string[], hoverId: string | null = null): Promise<void> {
  await page.evaluate((state) => window.__bpTest?.setOverlayState(state), { selection, hoverId });
  await idle(page);
}

/** Merges view options (guides, grids, wires) and waits for the frame. */
export async function viewOptions(
  page: Page,
  options: Parameters<NonNullable<Window['__bpTest']>['setViewOptions']>[0],
): Promise<void> {
  await page.evaluate((o) => window.__bpTest?.setViewOptions(o), options);
  await idle(page);
}

/** Screenshots the canvas and reads the RGB at each device-pixel point. */
export async function probe(page: Page, points: { x: number; y: number }[]): Promise<number[][]> {
  return samplePng(page, await page.getByTestId('canvas').screenshot(), points);
}

/** Whether an RGB triple is within `tolerance` of `want` on every channel. */
export function near(got: number[] | undefined, want: number[], tolerance = TOLERANCE): boolean {
  return (got ?? []).length === 3 && (got as number[]).every((v, i) => Math.abs(v - (want[i] as number)) <= tolerance);
}

/** Probes one device pixel at CSS px (x, y), floored to the device grid. */
export async function color(page: Page, dpr: number, x: number, y: number): Promise<number[]> {
  const [c] = await probe(page, [{ x: Math.floor(x * dpr), y: Math.floor(y * dpr) }]);
  return c as number[];
}
