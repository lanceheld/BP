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

let fontLoading: Promise<ArrayBuffer> | null = null;

/**
 * Fetches the bundled chrome font (Source Sans 3 Regular, ADR 0007 §2) once. Like the `.wasm` it's a hashed asset of
 * our own bundle, never a CDN, fetched from the app origin (covered by `connect-src 'self'`). A failed load is
 * forgotten so the next call tries again. Nothing runs at import time.
 */
export function loadChromeFont(): Promise<ArrayBuffer> {
  fontLoading ??= (async () => {
    const { default: url } = await import('../../assets/fonts/SourceSans3-Regular.ttf.woff2?url');
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`could not load the chrome font: HTTP ${response.status}`);
    }
    return response.arrayBuffer();
  })().catch((error: unknown) => {
    fontLoading = null;
    throw error;
  });
  return fontLoading;
}
