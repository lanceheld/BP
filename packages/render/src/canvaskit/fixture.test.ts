import { deserialize, serialize } from '@bp/model';
import { readFileSync } from 'node:fs';
import type { CanvasKit, Surface } from 'canvaskit-wasm';
import { beforeAll, describe, expect, it } from 'vitest';
import { drawScene } from '../draw/draw-scene';
import { CanvasKitBackend } from './ck-backend';
import { loadNodeCanvasKit } from './node-canvaskit';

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
    it(`draws every sample point correctly at ${dpr}x`, () => {
      if (!result.ok) {
        throw new Error('fixture does not load');
      }
      const width = 1440;
      const height = 900;
      const surface = ck.MakeSurface(width * dpr, height * dpr) as Surface;
      const backend = new CanvasKitBackend(ck);
      backend.begin(surface.getCanvas());
      drawScene(backend, result.doc, result.doc.pages[0]?.id ?? '', {
        viewport: spec.viewport,
        dpr,
        cssWidth: width,
        cssHeight: height,
      });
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
    });
  }
});
