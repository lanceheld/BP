// @vitest-environment jsdom
import { createDocument, type BpDocument } from '@bp/model';
import type { CanvasKit, Renderer, RendererOptions } from '@bp/render';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CanvasView, CONTEXT_RESTORE_TIMEOUT_MS } from './CanvasView';

// The real font loader fetches a bundled asset; tests that care pass their own `loadFont`.
vi.mock('@bp/render', async (original) => ({
  ...(await original<typeof import('@bp/render')>()),
  loadChromeFont: () => new Promise<ArrayBuffer>(() => {}),
}));

const KIT = {} as CanvasKit;
const FIRST_VIEWPORT = { zoom: 1, panX: 0, panY: 0 };
const SECOND_VIEWPORT = { zoom: 2, panX: 3, panY: 4 };

function fakeRenderer() {
  return {
    setDocument: vi.fn(),
    setViewport: vi.fn(),
    resize: vi.fn(),
    setChromeFont: vi.fn(),
    dispose: vi.fn(),
    backendKind: 'software',
  };
}

type FakeRenderer = ReturnType<typeof fakeRenderer>;

function harness() {
  const created: { renderer: FakeRenderer; options: RendererOptions }[] = [];
  const createRenderer = vi.fn((_ck: CanvasKit, _canvas: HTMLCanvasElement, options: RendererOptions) => {
    const renderer = fakeRenderer();
    created.push({ renderer, options });
    return renderer as unknown as Renderer;
  });
  return { created, createRenderer };
}

/** Lets the load promise's callbacks and React's state updates run. */
const settle = () => act(async () => {});

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('CanvasView states', () => {
  it('shows the canvas at once while CanvasKit loads, with no error', () => {
    render(<CanvasView load={() => new Promise(() => {})} />);
    expect(screen.getByTestId('canvas').tagName).toBe('CANVAS');
    expect(screen.queryByTestId('canvas-error')).toBeNull();
  });

  it('shows an error over the canvas when loading fails, and logs the cause', async () => {
    const cause = new Error('network');
    render(<CanvasView load={() => Promise.reject(cause)} />);
    await settle();
    expect(screen.getByTestId('canvas-error').textContent).toMatch(/Blank Page couldn't start the canvas/);
    expect(screen.getByTestId('canvas')).toBeTruthy();
    expect(console.error).toHaveBeenCalledWith(expect.any(String), cause);
  });

  it('shows the error when the renderer cannot be created', async () => {
    const createRenderer = vi.fn(() => {
      throw new Error('no surface');
    });
    render(<CanvasView load={() => Promise.resolve(KIT)} createRenderer={createRenderer} />);
    await settle();
    expect(screen.getByTestId('canvas-error')).toBeTruthy();
  });

  it('creates the renderer once CanvasKit is ready and disposes it on unmount', async () => {
    const { created, createRenderer } = harness();
    const { unmount } = render(<CanvasView load={() => Promise.resolve(KIT)} createRenderer={createRenderer} />);
    await settle();
    expect(created).toHaveLength(1);
    expect(createRenderer).toHaveBeenCalledWith(KIT, screen.getByTestId('canvas'), expect.any(Object));
    expect(screen.queryByTestId('canvas-error')).toBeNull();
    unmount();
    expect(created[0]?.renderer.dispose).toHaveBeenCalledOnce();
  });

  it('does not create a renderer when unmounted before CanvasKit arrives', async () => {
    const { createRenderer } = harness();
    let resolve: (ck: CanvasKit) => void = () => {};
    const { unmount } = render(
      <CanvasView load={() => new Promise((r) => (resolve = r))} createRenderer={createRenderer} />,
    );
    unmount();
    resolve(KIT);
    await settle();
    expect(createRenderer).not.toHaveBeenCalled();
  });

  it('passes the document, page and viewport to the renderer', async () => {
    const { created, createRenderer } = harness();
    const doc = createDocument(() => 'id');
    const page = doc.pages[0]?.id;
    const viewport = { zoom: 2, panX: 3, panY: 4 };
    render(
      <CanvasView load={() => Promise.resolve(KIT)} createRenderer={createRenderer} doc={doc} viewport={viewport} />,
    );
    await settle();
    expect(created[0]?.renderer.setViewport).toHaveBeenCalledWith(viewport);
    expect(created[0]?.renderer.setDocument).toHaveBeenCalledWith(doc, page);
  });

  it('a new document keeps the viewport, and a new viewport keeps the document', async () => {
    const { created, createRenderer } = harness();
    const load = () => Promise.resolve(KIT);
    const loadFont = () => new Promise<ArrayBuffer>(() => {});
    const view = (doc: BpDocument, zoom: number) => (
      <CanvasView
        load={load}
        loadFont={loadFont}
        createRenderer={createRenderer}
        doc={doc}
        viewport={zoom === 1 ? FIRST_VIEWPORT : SECOND_VIEWPORT}
      />
    );
    const first = createDocument();
    const second = createDocument();
    const { rerender } = render(view(first, 1));
    await settle();
    const renderer = created[0]?.renderer as FakeRenderer;
    renderer.setViewport.mockClear();
    renderer.setDocument.mockClear();

    rerender(view(second, 1));
    expect(renderer.setDocument).toHaveBeenCalledExactlyOnceWith(second, second.pages[0]?.id);
    expect(renderer.setViewport).not.toHaveBeenCalled();

    renderer.setDocument.mockClear();
    rerender(view(second, 2));
    expect(renderer.setViewport).toHaveBeenCalledExactlyOnceWith(SECOND_VIEWPORT);
    expect(renderer.setDocument).not.toHaveBeenCalled();
    expect(created).toHaveLength(1);
  });

  it('a rebuilt canvas gets the document and viewport again', async () => {
    const { created, createRenderer } = harness();
    const doc = createDocument();
    const loaded = Promise.resolve(KIT);
    const load = () => loaded; // settled already, like the cached CanvasKit
    render(<CanvasView load={load} createRenderer={createRenderer} doc={doc} viewport={SECOND_VIEWPORT} />);
    await settle();
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    env.IS_REACT_ACT_ENVIRONMENT = false; // act() would render 'loading' by itself; a browser batches it with 'ready'
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      created[0]?.options.onContextLost?.();
      vi.advanceTimersByTime(CONTEXT_RESTORE_TIMEOUT_MS);
      vi.useRealTimers();
      await vi.waitFor(() => expect(created[1]?.renderer.setDocument).toHaveBeenCalledWith(doc, doc.pages[0]?.id));
      expect(created[1]?.renderer.setViewport).toHaveBeenCalledWith(SECOND_VIEWPORT);
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = true;
    }
  });

  it('rebuilds the canvas when a lost context does not come back in time', async () => {
    vi.useFakeTimers();
    const { created, createRenderer } = harness();
    render(<CanvasView load={() => Promise.resolve(KIT)} createRenderer={createRenderer} />);
    await settle();
    const first = screen.getByTestId('canvas');
    act(() => created[0]?.options.onContextLost?.());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONTEXT_RESTORE_TIMEOUT_MS + 10);
    });
    expect(created).toHaveLength(2);
    expect(created[0]?.renderer.dispose).toHaveBeenCalled();
    expect(screen.getByTestId('canvas')).not.toBe(first);
  });

  it('keeps the canvas when the context is restored in time', async () => {
    vi.useFakeTimers();
    const { created, createRenderer } = harness();
    render(<CanvasView load={() => Promise.resolve(KIT)} createRenderer={createRenderer} />);
    await settle();
    act(() => created[0]?.options.onContextLost?.());
    act(() => created[0]?.options.onContextRestored?.());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONTEXT_RESTORE_TIMEOUT_MS * 2);
    });
    expect(created).toHaveLength(1);
  });
});

describe('CanvasView chrome font', () => {
  const FONT = new ArrayBuffer(8);

  it('loads the font alongside CanvasKit and hands it to the renderer', async () => {
    const { created, createRenderer } = harness();
    const loadFont = vi.fn<() => Promise<ArrayBuffer>>(() => Promise.resolve(FONT));
    let resolveKit: (ck: CanvasKit) => void = () => {};
    render(
      <CanvasView
        load={() => new Promise((r) => (resolveKit = r))}
        loadFont={loadFont}
        createRenderer={createRenderer}
      />,
    );
    // Started together, before CanvasKit has arrived.
    expect(loadFont).toHaveBeenCalledOnce();
    resolveKit(KIT);
    await settle();
    expect(created[0]?.renderer.setChromeFont).toHaveBeenCalledWith(FONT);
  });

  it('keeps the canvas working and warns when the font fails to load', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { created, createRenderer } = harness();
    render(
      <CanvasView
        load={() => Promise.resolve(KIT)}
        loadFont={() => Promise.reject(new Error('404'))}
        createRenderer={createRenderer}
      />,
    );
    await settle();
    expect(warn).toHaveBeenCalledOnce();
    expect(console.error).not.toHaveBeenCalled();
    expect(created[0]?.renderer.setChromeFont).not.toHaveBeenCalled();
    expect(screen.queryByTestId('canvas-error')).toBeNull();
  });

  it('does not hand a late font to a renderer that is gone', async () => {
    const { created, createRenderer } = harness();
    let resolveFont: (b: ArrayBuffer) => void = () => {};
    const { unmount } = render(
      <CanvasView
        load={() => Promise.resolve(KIT)}
        loadFont={() => new Promise((r) => (resolveFont = r))}
        createRenderer={createRenderer}
      />,
    );
    await settle();
    unmount();
    resolveFont(FONT);
    await settle();
    expect(created[0]?.renderer.setChromeFont).not.toHaveBeenCalled();
  });
});

describe('CanvasView sizing', () => {
  class FakeObserver {
    static instances: FakeObserver[] = [];
    observed: unknown[] = [];
    disconnect = vi.fn();
    constructor(readonly callback: ResizeObserverCallback) {
      FakeObserver.instances.push(this);
    }
    observe(_target: Element, options?: ResizeObserverOptions) {
      if (FakeObserver.rejectBox && options?.box !== undefined) {
        throw new TypeError('unsupported box');
      }
      this.observed.push(options);
    }
    static rejectBox = false;
  }

  beforeEach(() => {
    FakeObserver.instances = [];
    FakeObserver.rejectBox = false;
    vi.stubGlobal('ResizeObserver', FakeObserver);
    vi.stubGlobal('devicePixelRatio', 2);
  });

  const entry = (device: boolean) =>
    ({
      contentBoxSize: [{ inlineSize: 300.5, blockSize: 150 }],
      devicePixelContentBoxSize: device ? [{ inlineSize: 601, blockSize: 300 }] : undefined,
    }) as unknown as ResizeObserverEntry;

  it('resizes with the CSS size, the pixel ratio and the exact device size', async () => {
    const { created, createRenderer } = harness();
    render(<CanvasView load={() => Promise.resolve(KIT)} createRenderer={createRenderer} />);
    await settle();
    const [observer] = FakeObserver.instances;
    expect(observer?.observed).toEqual([{ box: 'device-pixel-content-box' }]);
    observer?.callback([entry(true)], observer as unknown as ResizeObserver);
    expect(created[0]?.renderer.resize).toHaveBeenLastCalledWith(300.5, 150, 2, { width: 601, height: 300 });
  });

  it('ignores a device size that does not match the CSS size times the pixel ratio', async () => {
    const { created, createRenderer } = harness();
    render(<CanvasView load={() => Promise.resolve(KIT)} createRenderer={createRenderer} />);
    await settle();
    const [observer] = FakeObserver.instances;
    const emulated = {
      contentBoxSize: [{ inlineSize: 300, blockSize: 150 }],
      devicePixelContentBoxSize: [{ inlineSize: 300, blockSize: 150 }],
    } as unknown as ResizeObserverEntry;
    observer?.callback([emulated], observer as unknown as ResizeObserver);
    expect(created[0]?.renderer.resize).toHaveBeenLastCalledWith(300, 150, 2, undefined);
  });

  it('leaves the device size to the renderer when the browser does not report one', async () => {
    const { created, createRenderer } = harness();
    render(<CanvasView load={() => Promise.resolve(KIT)} createRenderer={createRenderer} />);
    await settle();
    const [observer] = FakeObserver.instances;
    observer?.callback([entry(false)], observer as unknown as ResizeObserver);
    expect(created[0]?.renderer.resize).toHaveBeenLastCalledWith(300.5, 150, 2, undefined);
    observer?.callback([], observer as unknown as ResizeObserver);
  });

  it('falls back to plain observation where the device-pixel box is rejected, and disconnects on unmount', async () => {
    FakeObserver.rejectBox = true;
    const { createRenderer } = harness();
    const { unmount } = render(<CanvasView load={() => Promise.resolve(KIT)} createRenderer={createRenderer} />);
    await settle();
    const [observer] = FakeObserver.instances;
    expect(observer?.observed).toEqual([undefined]);
    unmount();
    expect(observer?.disconnect).toHaveBeenCalled();
  });

  it('re-measures when the pixel ratio changes', async () => {
    let change: () => void = () => {};
    const matchMedia = vi.fn((query: string) => ({
      query,
      addEventListener: (_: string, fn: () => void) => (change = fn),
      removeEventListener: vi.fn(),
    }));
    vi.stubGlobal('matchMedia', matchMedia);
    const { created, createRenderer } = harness();
    const canvasSize = vi.spyOn(HTMLCanvasElement.prototype, 'clientWidth', 'get').mockReturnValue(200);
    vi.spyOn(HTMLCanvasElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
    render(<CanvasView load={() => Promise.resolve(KIT)} createRenderer={createRenderer} />);
    await settle();
    expect(matchMedia).toHaveBeenCalledWith('(resolution: 2dppx)');
    vi.stubGlobal('devicePixelRatio', 1);
    change();
    expect(created[0]?.renderer.resize).toHaveBeenLastCalledWith(200, 100, 1, undefined);
    expect(matchMedia).toHaveBeenLastCalledWith('(resolution: 1dppx)');
    canvasSize.mockRestore();
  });
});
