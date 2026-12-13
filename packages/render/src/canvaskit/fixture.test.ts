import { deserialize, serialize } from '@bp/model';
import { readFileSync } from 'node:fs';
import type { CanvasKit, Surface } from 'canvaskit-wasm';
import { beforeAll, describe, expect, it } from 'vitest';
import { drawScene } from '../draw/draw-scene';
import { drawOverlay } from '../draw/overlay';
import { ChromeFont } from './chrome-font';
import { CanvasKitBackend } from './ck-backend';
import { loadNodeCanvasKit, loadNodeChromeFont } from './node-canvaskit';

// The E2E fixture and its pixel samples (e2e/render.spec.ts checks the same points in a real browser). Drawing
// it on a CPU surface here keeps the samples honest without a browser.
const dir = new URL('../../../../e2e/fixtures/', import.meta.url);
const json = readFileSync(new URL('render-basic.bp', dir), 'utf8');
const spec = JSON.parse(readFileSync(new URL('render-basic.samples.json', dir), 'utf8')) as {
  viewport: { zoom: number; panX: number; panY: number };
  tolerance: number;
  samples: { name: string; x: number; y: number; rgb: number[] }[];
};

let ck: CanvasKit;
beforeAll(async () => {
  ck = await loadNodeCanvasKit();
}, 30_000);

describe('e2e fixture render-basic.bp', () => {
  const result = deserialize(json);

  it('is a valid document in canonical form', () => {
    if (!result.ok) {
      throw new Error(JSON.stringify(result.error));
    }
    expect(serialize(result.doc, { pretty: true }) + '\n').toBe(json);
  });

  for (const dpr of [1, 2]) {
    it(`draws every sample point and the artboard title correctly at ${dpr}x`, () => {
      if (!result.ok) {
        throw new Error('fixture does not load');
      }
      const width = 1440;
      const height = 900;
      const surface = ck.MakeSurface(width * dpr, height * dpr) as Surface;
      const backend = new CanvasKitBackend(ck);
      const font = ChromeFont.fromData(ck, loadNodeChromeFont());
      backend.setChromeFont(font);
      backend.begin(surface.getCanvas());
      const frame = { viewport: spec.viewport, dpr, cssWidth: width, cssHeight: height };
      const pageId = result.doc.pages[0]?.id ?? '';
      drawScene(backend, result.doc, pageId, frame);
      // The title, as in the app (the samples are all below it).
      const { titles } = drawOverlay(backend, { doc: result.doc, pageId, frame, font });
      surface.flush();
      const info = {
        width: width * dpr,
        height: height * dpr,
        colorType: ck.ColorType.RGBA_8888,
        alphaType: ck.AlphaType.Unpremul,
        colorSpace: ck.ColorSpace.SRGB,
      };
      const pixels = surface.getCanvas().readPixels(0, 0, info) as Uint8Array;
      backend.dispose();
      font?.dispose();
      surface.delete();
      const failures: string[] = [];
      for (const s of spec.samples) {
        const px = Math.floor((s.x * spec.viewport.zoom + spec.viewport.panX) * dpr);
        const py = Math.floor((s.y * spec.viewport.zoom + spec.viewport.panY) * dpr);
        const i = (py * info.width + px) * 4;
        const got = [pixels[i] ?? -1, pixels[i + 1] ?? -1, pixels[i + 2] ?? -1];
        if (got.some((v, c) => Math.abs(v - (s.rgb[c] as number)) > spec.tolerance)) {
          failures.push(`${s.name}: got ${got.join(',')}, want ${s.rgb.join(',')}`);
        }
      }
      expect(failures).toEqual([]);

      // The same title check as e2e/render.spec.ts: ink inside the title box, pasteboard 4 px left of it.
      expect(titles.map((t) => [t.text, t.x, t.baseline])).toEqual([['Artboard', 75, 59]]);
      const box = titles[0]?.box ?? { x: 0, y: 0, width: 0, height: 0 };
      const rgb = (x: number, y: number) => {
        const i = (Math.floor(y * dpr) * info.width + Math.floor(x * dpr)) * 4;
        return [pixels[i], pixels[i + 1], pixels[i + 2]];
      };
      let ink = 0;
      for (let y = box.y; y < box.y + box.height; y += 1 / dpr) {
        for (let x = box.x; x < box.x + box.width; x += 1 / dpr) {
          if ((rgb(x, y)[0] as number) < 0xe5 - 40) {
            ink += 1;
          }
        }
      }
      expect(ink).toBeGreaterThan(30 * dpr * dpr);
      expect(rgb(box.x - 4, box.y + box.height / 2)).toEqual([0xe5, 0xe5, 0xe5]);
    });
  }
});
