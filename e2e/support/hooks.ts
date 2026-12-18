// Types for `window.__bpTest`, taken from the real hooks so that a change there fails `pnpm typecheck` here. The import
// is type-only, so it is erased and none of the app (or its test hooks) is loaded into the Playwright process. The
// `declare global` in test-hooks.ts also types `window.__bpTest` for the code in e2e/, and the `references` in
// e2e/tsconfig.json make `tsc -b` build `packages/ui` first.
import type { BpTestHooks } from '../../packages/ui/src/canvas/test-hooks';
import type { Page } from '@playwright/test';

export type {
  BpTestHooks,
  TestGrid,
  TestGuide,
  TestHandle,
  TestSelection,
  TestTitle,
  TestWire,
} from '../../packages/ui/src/canvas/test-hooks';
export type {
  BpTestKeymapHooks,
  KeyDispatch,
  KeyOutcome,
  TestBinding,
} from '../../packages/ui/src/commands/keymap-test-hooks';
/** Pan and zoom, as `setViewport` takes and `viewport()` returns them. */
export type Viewport = ReturnType<BpTestHooks['viewport']>;

/** A rectangle in CSS px, as the hooks report them. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/**
 * Runs `fn` in the page with `window.__bpTest`. `fn` is sent as source text, so it can't close over test variables:
 * write numbers and strings in it, or use `page.evaluate(arg => window.__bpTest?.…, arg)` for computed values.
 */
export const hooks = <R>(page: Page, fn: (h: BpTestHooks) => R | Promise<R>): Promise<R> =>
  page.evaluate(`(${fn.toString()})(window.__bpTest)`) as Promise<R>;
