import type { CanvasKit } from 'canvaskit-wasm';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadNodeCanvasKit } from '../canvaskit/node-canvaskit';
import { GOLDEN_CASES } from './cases';
import {
  compareGolden,
  decodePng,
  deleteGolden,
  encodePng,
  fileBytes,
  goldenFiles,
  MAX_FILE_BYTES,
  MAX_FOLDER_BYTES,
  renderCase,
  updating,
} from './golden';

let ck: CanvasKit;
beforeAll(async () => {
  ck = await loadNodeCanvasKit();
}, 30_000);

describe('golden images', () => {
  it('has a unique name for every case', () => {
    const names = GOLDEN_CASES.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });

  for (const c of GOLDEN_CASES) {
    it(`${c.name}`, () => {
      const pixels = renderCase(ck, c);
      const result = compareGolden(ck, c.name, pixels, { threshold: c.threshold, maxDiffPixels: c.maxDiffPixels });
      if (!result.ok) {
        throw new Error(result.message);
      }
      expect(result.diffPixels).toBeLessThanOrEqual(c.maxDiffPixels ?? 0);
    });
  }

  it('has no golden without a case (stale file)', () => {
    const known = new Set(GOLDEN_CASES.map((c) => `${c.name}.png`));
    const stale = goldenFiles().filter((f) => !known.has(f));
    if (updating()) {
      stale.forEach(deleteGolden);
      return;
    }
    // Delete the listed files, or run `pnpm goldens:update`.
    expect(stale).toEqual([]);
  });

  it('stays within the size budget', () => {
    const files = goldenFiles();
    const sizes = files.map((f) => ({ f, bytes: fileBytes(f) }));
    expect(sizes.filter((s) => s.bytes > MAX_FILE_BYTES)).toEqual([]);
    expect(sizes.reduce((sum, s) => sum + s.bytes, 0)).toBeLessThanOrEqual(MAX_FOLDER_BYTES);
  });
});

describe('golden tooling', () => {
  it('round-trips pixels through PNG exactly and deterministically', () => {
    const c = GOLDEN_CASES[0];
    if (c === undefined) {
      throw new Error('no cases');
    }
    const a = renderCase(ck, c);
    const b = renderCase(ck, c);
    expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
    const png = encodePng(ck, a);
    expect(Buffer.from(encodePng(ck, b)).equals(Buffer.from(png))).toBe(true);
    const back = decodePng(ck, png);
    expect(back.width).toBe(a.width);
    expect(Buffer.from(back.data).equals(Buffer.from(a.data))).toBe(true);
  });

  it('fails for a missing golden and for a changed image', () => {
    if (updating()) {
      return;
    }
    const c = GOLDEN_CASES[0];
    if (c === undefined) {
      throw new Error('no cases');
    }
    const pixels = renderCase(ck, c);
    expect(compareGolden(ck, 'no-such-golden', pixels)).toMatchObject({ ok: false });
    expect(compareGolden(ck, 'no-such-golden', pixels).message).toContain('pnpm goldens:update');
    const changed = { ...pixels, data: Uint8Array.from(pixels.data) };
    for (let i = 0; i < 40; i += 1) {
      changed.data[(40 * 96 + i) * 4] = 255 - (changed.data[(40 * 96 + i) * 4] as number);
    }
    const result = compareGolden(ck, c.name, changed);
    expect(result.ok).toBe(false);
    expect(result.diffPixels).toBeGreaterThan(0);
    // A larger allowance accepts the same change.
    expect(compareGolden(ck, c.name, changed, { maxDiffPixels: 1000 }).ok).toBe(true);
    expect(compareGolden(ck, c.name, { ...pixels, width: 48, height: 192 }).message).toContain('size');
  });
});
