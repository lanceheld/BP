import type { CanvasKit, Surface } from 'canvaskit-wasm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fakeKit, FakeCanvas } from './fake-surfaces';
import { loadNodeCanvasKit } from './node-canvaskit';
import { createSurface, disposeSurface, resetGlState, resizeSurface } from './surface';

let real: CanvasKit;
beforeAll(async () => {
  real = await loadNodeCanvasKit();
}, 30_000);

afterEach(() => vi.restoreAllMocks());

const asCanvas = (c: FakeCanvas) => c as unknown as HTMLCanvasElement;

describe('createSurface', () => {
  it('auto picks WebGL when the browser has it', () => {
    const kit = fakeKit(real, true);
    const h = createSurface(kit.ck, asCanvas(new FakeCanvas()), 'auto');
    expect(h?.kind).toBe('webgl');
    expect(h?.grContext).not.toBeNull();
  });

  it('auto falls back to software with one warning when WebGL2 is missing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const kit = fakeKit(real, false);
    const h = createSurface(kit.ck, asCanvas(new FakeCanvas()), 'auto');
    expect(h?.kind).toBe('software');
    expect(h?.grContext).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });

  it('auto falls back when the GPU context exists but its surface cannot be made', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const kit = fakeKit(real, true);
    const failing = new Proxy(kit.ck, {
      get: (t, p, r) => (p === 'MakeOnScreenGLSurface' ? () => null : Reflect.get(t, p, r)),
    });
    expect(createSurface(failing, asCanvas(new FakeCanvas()), 'auto')?.kind).toBe('software');
    expect(kit.deleted.grContexts).toBe(1);
  });

  it('treats a WebGL surface that cannot draw as unavailable', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const kit = fakeKit(real, true);
    // A surface that clears but whose draws never land, like headless WebKit's.
    const broken = new Proxy(kit.ck, {
      get: (t, p, r) => {
        if (p !== 'MakeOnScreenGLSurface') {
          return Reflect.get(t, p, r);
        }
        return (...args: unknown[]) => {
          const surface = (Reflect.get(t, p, r) as (...a: unknown[]) => Surface)(...args);
          return new Proxy(surface, {
            get: (st, sp) => {
              if (sp !== 'getCanvas') {
                const v = Reflect.get(st, sp, st);
                return typeof v === 'function' ? v.bind(st) : v;
              }
              return () =>
                new Proxy(st.getCanvas(), {
                  get: (c, cp) =>
                    typeof cp === 'string' && cp.startsWith('draw') ? () => {} : (Reflect.get(c, cp, c) as unknown),
                });
            },
          });
        };
      },
    });
    const h = createSurface(broken, asCanvas(new FakeCanvas()), 'auto');
    expect(h?.kind).toBe('software');
    expect(h?.note).toMatch(/did not draw/);
    expect(warn).toHaveBeenCalledOnce();
    expect(createSurface(broken, asCanvas(new FakeCanvas()), 'webgl')).toBeNull();
    // Both failed probes freed their context handles.
    expect(kit.handles).toEqual({ created: 2, deleted: 2 });
  });

  it('software never touches WebGL', () => {
    const kit = fakeKit(real, true);
    expect(createSurface(kit.ck, asCanvas(new FakeCanvas()), 'software')?.kind).toBe('software');
  });

  it('webgl returns null instead of falling back', () => {
    const kit = fakeKit(real, false);
    expect(createSurface(kit.ck, asCanvas(new FakeCanvas()), 'webgl')).toBeNull();
  });
});

describe('resizeSurface and disposeSurface', () => {
  it('makes a same-kind surface of the new canvas size on a fresh GPU context', () => {
    const kit = fakeKit(real, true);
    const canvas = new FakeCanvas();
    const first = createSurface(kit.ck, asCanvas(canvas), 'auto');
    canvas.width = 64;
    canvas.height = 32;
    const next = first === null ? null : resizeSurface(kit.ck, asCanvas(canvas), first);
    expect(next?.kind).toBe('webgl');
    expect(next?.grContext).not.toBe(first?.grContext);
    expect(next?.surface.width()).toBe(64);
    expect(first?.surface.isDeleted()).toBe(true);
    expect(kit.deleted.grContexts).toBe(1);
  });

  it('resizes a software surface', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const kit = fakeKit(real, false);
    const canvas = new FakeCanvas();
    const first = createSurface(kit.ck, asCanvas(canvas), 'auto');
    canvas.width = 20;
    const next = first === null ? null : resizeSurface(kit.ck, asCanvas(canvas), first);
    expect(next?.kind).toBe('software');
    expect(next?.surface.width()).toBe(20);
  });

  it('disposes the GPU context only when asked, and survives a context that is already gone', () => {
    const kit = fakeKit(real, true);
    const h = createSurface(kit.ck, asCanvas(new FakeCanvas()), 'auto');
    if (h === null) {
      throw new Error('no surface');
    }
    disposeSurface(kit.ck, h, false);
    expect(kit.deleted.grContexts).toBe(0);
    disposeSurface(kit.ck, h, true);
    expect(kit.deleted.grContexts).toBe(1);
    // Deleting twice throws inside CanvasKit; it must not escape.
    expect(() => disposeSurface(kit.ck, h, true)).not.toThrow();
  });
});

describe('GL context handles', () => {
  it('frees every context handle it makes, over many resizes, a failed probe and disposal', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const kit = fakeKit(real, true);
    const canvas = new FakeCanvas();
    let h = createSurface(kit.ck, asCanvas(canvas), 'auto');
    for (let i = 0; i < 10; i += 1) {
      canvas.width = 100 + i;
      h = h === null ? null : resizeSurface(kit.ck, asCanvas(canvas), h);
    }
    // One live context at a time: all made so far but one are freed.
    expect(kit.handles.created).toBe(11);
    expect(kit.handles.deleted).toBe(10);
    if (h === null) {
      throw new Error('no surface');
    }
    disposeSurface(kit.ck, h, true);
    expect(kit.handles.deleted).toBe(kit.handles.created);
  });

  it('frees the handle of a context whose surface cannot be made', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const kit = fakeKit(real, true);
    const failing = new Proxy(kit.ck, {
      get: (t, p, r) => (p === 'MakeOnScreenGLSurface' ? () => null : Reflect.get(t, p, r)),
    });
    createSurface(failing, asCanvas(new FakeCanvas()), 'auto');
    expect(kit.handles).toEqual({ created: 1, deleted: 1 });
  });
});

describe('resetGlState', () => {
  it('resets only WebGL surfaces and tolerates surfaces without the call', () => {
    const reset = vi.fn<() => void>();
    const surface = { _resetContext: reset } as never;
    resetGlState({ kind: 'webgl', surface, grContext: null, glHandle: null, note: null });
    expect(reset).toHaveBeenCalledOnce();
    resetGlState({ kind: 'software', surface, grContext: null, glHandle: null, note: null });
    expect(reset).toHaveBeenCalledOnce();
    expect(() =>
      resetGlState({ kind: 'webgl', surface: {} as never, grContext: null, glHandle: null, note: null }),
    ).not.toThrow();
  });
});
