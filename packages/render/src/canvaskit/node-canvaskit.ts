import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { CanvasKit } from 'canvaskit-wasm';

let cached: Promise<CanvasKit> | undefined;

/** Loads the full CanvasKit build in Node for tests (CPU surfaces only). Memoized per test file. */
export function loadNodeCanvasKit(): Promise<CanvasKit> {
  cached ??= (async () => {
    const require = createRequire(import.meta.url);
    const init = require('canvaskit-wasm/full') as (opts?: unknown) => Promise<CanvasKit>;
    return init();
  })();
  return cached;
}

/** The bundled chrome font's bytes, read from disk (goldens and CanvasKit tests in Node). */
export function loadNodeChromeFont(): ArrayBuffer {
  const bytes = readFileSync(new URL('../../assets/fonts/SourceSans3-Regular.ttf.woff2', import.meta.url));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
