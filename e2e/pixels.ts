import type { Page } from '@playwright/test';

/** Decodes a PNG inside the page (no extra dependency) and returns the RGB at each device-pixel point. */
export async function samplePng(page: Page, png: Buffer, points: { x: number; y: number }[]): Promise<number[][]> {
  return page.evaluate(
    async ({ base64, pts }) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d');
      if (ctx === null) {
        throw new Error('no 2d context');
      }
      ctx.drawImage(bitmap, 0, 0);
      return pts.map(({ x, y }) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3)));
    },
    { base64: png.toString('base64'), pts: points },
  );
}
