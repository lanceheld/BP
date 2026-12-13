import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { CanvasKit, Surface } from 'canvaskit-wasm';
import { beforeAll, describe, expect, it } from 'vitest';
import { ARTBOARD_TITLE_FONT_SIZE } from '../draw/theme';
import { ChromeFont } from './chrome-font';
import { CanvasKitBackend } from './ck-backend';
import { loadNodeCanvasKit, loadNodeChromeFont } from './node-canvaskit';

/** The vendored file's hash (assets/fonts/README.md). A changed font must update this, the README and the goldens. */
const FONT_SHA256 = '53492fb3a0def77354f166a55d09b63a10855e91c206c7620a81cf56e97f8ec3';
const fontsDir = new URL('../../assets/fonts/', import.meta.url);

let ck: CanvasKit;
beforeAll(async () => {
  ck = await loadNodeCanvasKit();
}, 30_000);

function make(size?: number): ChromeFont {
  const font = ChromeFont.fromData(ck, loadNodeChromeFont(), size);
  if (font === null) {
    throw new Error('font did not parse');
  }
  return font;
}

function pixels(surface: Surface): Uint8Array {
  const info = {
    width: surface.width(),
    height: surface.height(),
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  };
  return Uint8Array.from(surface.getCanvas().readPixels(0, 0, info) as Uint8Array);
}

describe('the bundled chrome font', () => {
  it('is the reviewed file, with its license beside it', () => {
    const bytes = readFileSync(new URL('SourceSans3-Regular.ttf.woff2', fontsDir));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(FONT_SHA256);
    expect(bytes.byteLength).toBe(109_632);
    expect(readFileSync(new URL('OFL.txt', fontsDir), 'utf8')).toContain('SIL Open Font License, Version 1.1');
    expect(existsSync(new URL('README.md', fontsDir))).toBe(true);
  });

  it('parses, maps the supported scripts to real glyphs and the rest to .notdef', () => {
    const font = make();
    expect(Array.from(font.glyphs('Artboard')).every((g) => g > 0)).toBe(true);
    for (const text of [
      '\u0141\u00F3d\u017A',
      '\u0413\u043B\u0430\u0432\u043D\u0430\u044F',
      '\u0395\u03BB\u03BB\u03AC\u03B4\u03B1',
      'Ti\u1EBFng Vi\u1EC7t',
    ]) {
      expect(Array.from(font.glyphs(text)).every((g) => g > 0)).toBe(true);
    }
    expect(Array.from(font.glyphs('\u4E2D\u{1F600}'))).toEqual([0, 0]);
    // One advance per code point.
    expect(font.advances('a\u{1F600}b')).toHaveLength(3);
    font.dispose();
  });

  it('rejects bytes that are not a font', () => {
    expect(ChromeFont.fromData(ck, new Uint8Array([1, 2, 3, 4]).buffer)).toBeNull();
  });

  it('has advances linear in the size, at the title size by default', () => {
    const small = make();
    const big = make(ARTBOARD_TITLE_FONT_SIZE * 2);
    const text = 'Artboard 1 \u2013 Home \u0416';
    const a = small.advances(text);
    const b = big.advances(text);
    a.forEach((w, i) => expect(Math.abs(2 * w - (b[i] as number))).toBeLessThan(0.01));
    // About half an em per Latin letter.
    expect(a[0]).toBeGreaterThan(ARTBOARD_TITLE_FONT_SIZE * 0.3);
    expect(a[0]).toBeLessThan(ARTBOARD_TITLE_FONT_SIZE * 0.8);
    // Cached: the same array comes back.
    expect(small.advances(text)).toBe(a);
    small.dispose();
    big.dispose();
  });
});

describe('CanvasKitBackend.drawText', () => {
  function draw(backend: CanvasKitBackend, text: string, surface: Surface): void {
    surface.getCanvas().clear(ck.WHITE);
    backend.begin(surface.getCanvas());
    backend.drawText({ text, x: 4, baseline: 20, color: [0, 0, 0, 1] });
    surface.flush();
    backend.end();
  }

  it('draws the measured glyphs: the same pixels as CanvasKit text, within the measured width', () => {
    const font = make();
    const backend = new CanvasKitBackend(ck);
    backend.setChromeFont(font);
    const surface = ck.MakeSurface(120, 28) as Surface;
    draw(backend, 'Artboard', surface);
    const ours = pixels(surface);

    surface.getCanvas().clear(ck.WHITE);
    const paint = new ck.Paint();
    paint.setColor(ck.BLACK);
    paint.setAntiAlias(true);
    surface.getCanvas().drawText('Artboard', 4, 20, paint, font.font);
    surface.flush();
    expect(Buffer.from(pixels(surface)).equals(Buffer.from(ours))).toBe(true);

    const width = Array.from(font.advances('Artboard')).reduce((s, w) => s + w, 0);
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < ours.length; i += 4) {
      if ((ours[i] as number) < 200) {
        const x = (i / 4) % 120;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
      }
    }
    expect(minX).toBeGreaterThanOrEqual(4);
    expect(maxX).toBeLessThanOrEqual(4 + width + 1);
    expect(maxX).toBeGreaterThan(4 + width - 4);
    paint.delete();
    surface.delete();
    backend.dispose();
    font.dispose();
  });

  it('does nothing without a chrome font', () => {
    const backend = new CanvasKitBackend(ck);
    const surface = ck.MakeSurface(120, 28) as Surface;
    draw(backend, 'Artboard', surface);
    expect(pixels(surface).every((v) => v === 255)).toBe(true);
    expect(backend.liveObjects).toBe(0);
    surface.delete();
    backend.dispose();
  });

  it('caches blobs, sweeps unused ones past the limit and deletes everything on dispose', () => {
    const font = make();
    const backend = new CanvasKitBackend(ck);
    backend.setChromeFont(font);
    const surface = ck.MakeSurface(120, 28) as Surface;
    const canvas = surface.getCanvas();
    backend.begin(canvas);
    for (let i = 0; i < 300; i += 1) {
      backend.drawText({ text: `Artboard ${i}`, x: 0, baseline: 20, color: [0, 0, 0, 1] });
    }
    backend.end();
    expect(backend.liveObjects).toBe(300);
    backend.begin(canvas);
    backend.drawText({ text: 'Artboard 7', x: 0, baseline: 20, color: [0, 0, 0, 1] });
    backend.end();
    expect(backend.liveObjects).toBe(1);
    // A new font drops the blobs made with the old one.
    const other = make();
    backend.setChromeFont(other);
    expect(backend.liveObjects).toBe(0);
    draw(backend, 'Artboard', surface);
    expect(backend.liveObjects).toBe(1);
    backend.dispose();
    expect(backend.liveObjects).toBe(0);
    surface.delete();
    font.dispose();
    other.dispose();
    other.dispose(); // twice is harmless
  });
});
