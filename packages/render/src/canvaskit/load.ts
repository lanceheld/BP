import type { CanvasKit } from 'canvaskit-wasm';

let loading: Promise<CanvasKit> | null = null;

/**
 * Loads CanvasKit once (the full build) and returns the same promise to every caller. The `.wasm` is a hashed
 * asset of our own bundle, never a CDN. A failed load is forgotten so the next call tries again.
 * Nothing runs at import time, so importing `@bp/render` stays free of side effects.
 */
export function loadCanvasKit(): Promise<CanvasKit> {
  loading ??= (async () => {
    const [{ default: init }, { default: wasmUrl }] = await Promise.all([
      import('canvaskit-wasm/full'),
      import('canvaskit-wasm/bin/full/canvaskit.wasm?url'),
    ]);
    return init({ locateFile: () => wasmUrl });
  })().catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}
