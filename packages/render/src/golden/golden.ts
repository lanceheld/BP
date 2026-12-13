import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CanvasKit, Surface } from 'canvaskit-wasm';
import pixelmatch from 'pixelmatch';
import { ChromeFont } from '../canvaskit/chrome-font';
import { CanvasKitBackend } from '../canvaskit/ck-backend';
import { loadNodeChromeFont } from '../canvaskit/node-canvaskit';
import { drawScene } from '../draw/draw-scene';
import { DEFAULT_VIEW_OPTIONS } from '../draw/grids';
import { drawOverlay } from '../draw/overlay';
import { PAGE } from '../test-helpers';
import type { GoldenCase } from './cases';

/** RGBA_8888, unpremultiplied sRGB, row by row. */
export interface Pixels {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export interface CompareOptions {
  /** pixelmatch color distance, 0..1. */
  readonly threshold?: number;
  /** Pixels allowed to differ. */
  readonly maxDiffPixels?: number;
}

export interface CompareResult {
  readonly ok: boolean;
  readonly diffPixels: number;
  readonly message: string;
}

export const DEFAULT_THRESHOLD = 0.05;
export const DEFAULT_MAX_DIFF_PIXELS = 0;
/** Plain git holds the goldens until LFS is decided (ADR 0006 §6). */
export const MAX_FILE_BYTES = 12 * 1024;
export const MAX_FOLDER_BYTES = 400 * 1024;

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const GOLDEN_DIR = join(packageDir, 'goldens');
export const DIFF_DIR = join(packageDir, '.golden-diff');

/** Whether this run rewrites goldens (`pnpm goldens:update`, or `UPDATE_GOLDENS=1`). */
export function updating(): boolean {
  return import.meta.env.MODE === 'update-goldens' || process.env.UPDATE_GOLDENS === '1';
}

/**
 * Renders a case through the real CanvasKit backend on a CPU surface of (width × dpr) x (height × dpr) pixels. Cases
 * with `overlay` also draw the screen-space overlay (grids, guides, artboard titles, selection) with the bundled chrome
 * font (ADR 0007-0009).
 */
export function renderCase(ck: CanvasKit, c: GoldenCase): Pixels {
  const cssWidth = c.width ?? 96;
  const cssHeight = c.height ?? 96;
  const dpr = c.dpr ?? 1;
  const width = Math.round(cssWidth * dpr);
  const height = Math.round(cssHeight * dpr);
  const surface = ck.MakeSurface(width, height) as Surface;
  const backend = new CanvasKitBackend(ck);
  const withOverlay = c.overlay === true || c.overlayState !== undefined || c.viewOptions !== undefined;
  const font = withOverlay ? ChromeFont.fromData(ck, loadNodeChromeFont()) : null;
  if (withOverlay && font === null) {
    throw new Error('the bundled chrome font does not parse');
  }
  try {
    backend.setChromeFont(font);
    backend.begin(surface.getCanvas());
    const doc = c.build();
    const frame = { viewport: c.viewport ?? { zoom: 1, panX: 0, panY: 0 }, dpr, cssWidth, cssHeight };
    drawScene(backend, doc, PAGE, frame);
    if (font !== null) {
      drawOverlay(backend, {
        doc,
        pageId: PAGE,
        frame,
        font,
        selection: c.overlayState?.selection,
        hoverId: c.overlayState?.hoverId,
        view: { ...DEFAULT_VIEW_OPTIONS, ...c.viewOptions },
      });
    }
    surface.flush();
    const data = surface.getCanvas().readPixels(0, 0, infoOf(ck, width, height)) as Uint8Array;
    return { width, height, data: Uint8Array.from(data) };
  } finally {
    backend.dispose();
    font?.dispose();
    surface.delete();
  }
}

function infoOf(ck: CanvasKit, width: number, height: number) {
  return {
    width,
    height,
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  };
}

/** PNG bytes for pixels, with CanvasKit's encoder (no PNG dependency). */
export function encodePng(ck: CanvasKit, p: Pixels): Uint8Array {
  const image = ck.MakeImage(infoOf(ck, p.width, p.height), p.data, p.width * 4);
  if (image === null) {
    throw new Error('cannot make an image from the pixels');
  }
  try {
    const bytes = image.encodeToBytes();
    if (bytes === null) {
      throw new Error('PNG encoding failed');
    }
    return bytes;
  } finally {
    image.delete();
  }
}

export function decodePng(ck: CanvasKit, bytes: Uint8Array): Pixels {
  const image = ck.MakeImageFromEncoded(bytes);
  if (image === null) {
    throw new Error('not a decodable PNG');
  }
  try {
    const width = image.width();
    const height = image.height();
    const data = image.readPixels(0, 0, infoOf(ck, width, height));
    if (!(data instanceof Uint8Array)) {
      throw new Error('cannot read the PNG pixels');
    }
    return { width, height, data: Uint8Array.from(data) };
  } finally {
    image.delete();
  }
}

export function goldenPath(name: string): string {
  return join(GOLDEN_DIR, `${name}.png`);
}

function writeFile(path: string, bytes: Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

/**
 * Compares `actual` with `goldens/<name>.png`. In update mode it writes the golden and passes. A missing golden fails
 * (nothing is created silently). On a mismatch the actual image and a diff go to `.golden-diff/`.
 */
export function compareGolden(
  ck: CanvasKit,
  name: string,
  actual: Pixels,
  options: CompareOptions = {},
): CompareResult {
  const path = goldenPath(name);
  if (updating()) {
    writeFile(path, encodePng(ck, actual));
    return { ok: true, diffPixels: 0, message: `updated ${path}` };
  }
  if (!existsSync(path)) {
    return { ok: false, diffPixels: -1, message: `${name}: no golden at ${path}; run \`pnpm goldens:update\`` };
  }
  const expected = decodePng(ck, readFileSync(path));
  if (expected.width !== actual.width || expected.height !== actual.height) {
    return {
      ok: false,
      diffPixels: -1,
      message: `${name}: size ${actual.width}x${actual.height} differs from the golden's ${expected.width}x${expected.height}`,
    };
  }
  const diff = new Uint8Array(actual.width * actual.height * 4);
  const diffPixels = pixelmatch(actual.data, expected.data, diff, actual.width, actual.height, {
    threshold: options.threshold ?? DEFAULT_THRESHOLD,
  });
  const max = options.maxDiffPixels ?? DEFAULT_MAX_DIFF_PIXELS;
  if (diffPixels <= max) {
    return { ok: true, diffPixels, message: `${name}: ${diffPixels} differing pixels (max ${max})` };
  }
  writeFile(join(DIFF_DIR, `${name}.actual.png`), encodePng(ck, actual));
  writeFile(join(DIFF_DIR, `${name}.diff.png`), encodePng(ck, { ...actual, data: diff }));
  return {
    ok: false,
    diffPixels,
    message: `${name}: ${diffPixels} pixels differ (max ${max}); see ${join(DIFF_DIR, `${name}.diff.png`)}. Intended? Run \`pnpm goldens:update\`.`,
  };
}

/** Names of the PNGs in `goldens/`. */
export function goldenFiles(): string[] {
  return existsSync(GOLDEN_DIR) ? readdirSync(GOLDEN_DIR).filter((f) => f.endsWith('.png')) : [];
}

export function deleteGolden(file: string): void {
  unlinkSync(join(GOLDEN_DIR, file));
}

export function fileBytes(file: string): number {
  return statSync(join(GOLDEN_DIR, file)).size;
}
