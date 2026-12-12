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
