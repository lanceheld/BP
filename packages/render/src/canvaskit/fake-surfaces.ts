import type { CanvasKit, Surface } from 'canvaskit-wasm';

/** A canvas element stand-in: a size and an event target, enough for the surface and renderer code. */
export class FakeCanvas extends EventTarget {
  width = 300;
  height = 150;
}

export interface FakeKit {
  readonly ck: CanvasKit;
  /** Every surface handed out, in order (CPU surfaces standing in for WebGL and software ones). */
  readonly surfaces: Surface[];
  webgl: boolean;
  readonly deleted: { grContexts: number };
}

/**
 * Wraps a real (Node) CanvasKit so the surface calls the browser would serve are answered with CPU surfaces:
 * `GetWebGLContext` succeeds or returns 0 as `webgl` says, and the on-screen and software surface makers return
 * `MakeSurface` results sized like the canvas.
 */
export function fakeKit(real: CanvasKit, webgl = true): FakeKit {
  const surfaces: Surface[] = [];
  const state: FakeKit = { ck: undefined as never, surfaces, webgl, deleted: { grContexts: 0 } };
  const make = (w: number, h: number): Surface | null => {
    const s = real.MakeSurface(w, h);
    if (s !== null) {
      // A CPU surface has no GL state to reset (and CanvasKit's call would wipe it).
      (s as unknown as { _resetContext: () => void })._resetContext = () => {};
      surfaces.push(s);
    }
    return s;
  };
  const overrides = {
    GetWebGLContext: () => (state.webgl ? 7 : 0),
    MakeWebGLContext: () => ({ delete: () => void (state.deleted.grContexts += 1) }),
    MakeOnScreenGLSurface: (_ctx: unknown, w: number, h: number) => make(w, h),
    MakeSWCanvasSurface: (canvas: FakeCanvas) => make(canvas.width, canvas.height),
  };
  (state as { ck: CanvasKit }).ck = new Proxy(real, {
    get: (target, prop, receiver) =>
      prop in overrides ? overrides[prop as keyof typeof overrides] : Reflect.get(target, prop, receiver),
  });
  return state;
}
