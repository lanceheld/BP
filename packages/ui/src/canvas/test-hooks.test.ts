// @vitest-environment jsdom
import { createDocument, serialize } from '@bp/model';
import type { Renderer } from '@bp/render';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachTestHooks, detachTestHooks } from './test-hooks';

function fakeRenderer(canvas: HTMLCanvasElement = document.createElement('canvas')) {
  return {
    backendKind: 'webgl',
    element: canvas,
    setDocument: vi.fn(),
    setViewport: vi.fn(),
    whenIdle: vi.fn(() => Promise.resolve()),
    overlayLayout: {
      titles: [
        {
          id: 'ab',
          text: 'Artboard',
          x: 75,
          baseline: 59,
          width: 44,
          box: { x: 73, y: 45, width: 48, height: 20 },
          state: 'default',
        },
      ],
      hover: { id: 'r', shape: { rect: null, points: [] } },
      selection: {
        ids: ['r'],
        box: [
          { x: 10, y: 10 },
          { x: 50, y: 10 },
          { x: 50, y: 40 },
          { x: 10, y: 40 },
        ],
        axisAligned: true,
        locked: false,
        outline: { rect: { x: 10.5, y: 10.5, width: 40, height: 30 }, points: [] },
        items: [],
        handles: [
          {
            id: 'nw',
            center: { x: 10, y: 10 },
            rect: { x: 6, y: 6, width: 8, height: 8 },
            hit: { x: 4, y: 4, width: 12, height: 12 },
            cos: 1,
            sin: 0,
          },
        ],
      },
    },
    setOverlayState: vi.fn(),
    hitTestOverlay: (p: { x: number; y: number }) =>
      p.y < 20 ? { kind: 'handle', handle: 'nw' } : p.y < 65 ? { kind: 'artboardTitle', id: 'ab' } : null,
  };
}

afterEach(() => {
  delete window.__bpTest;
  vi.restoreAllMocks();
});

describe('window.__bpTest', () => {
  it('forwards documents, viewports and idle waits to the renderer', async () => {
    const r = fakeRenderer();
    attachTestHooks(r as unknown as Renderer);
    const doc = createDocument(() => 'x');
    window.__bpTest?.loadDocument(serialize(doc));
    expect(r.setDocument).toHaveBeenCalledWith(expect.objectContaining({ id: 'x' }), 'x');
    window.__bpTest?.setViewport({ zoom: 2, panX: 1, panY: 2 });
    expect(r.setViewport).toHaveBeenCalledWith({ zoom: 2, panX: 1, panY: 2 });
    await window.__bpTest?.whenIdle();
    expect(r.whenIdle).toHaveBeenCalled();
    expect(window.__bpTest?.backendKind()).toBe('webgl');
  });

  it('waits for the chrome font before the idle wait, and reports titles and title hits', async () => {
    const r = fakeRenderer();
    let fontDone: () => void = () => {};
    attachTestHooks(r as unknown as Renderer, new Promise<void>((resolve) => (fontDone = resolve)));
    let idle = false;
    const waiting = window.__bpTest?.whenIdle().then(() => (idle = true));
    await Promise.resolve();
    expect(r.whenIdle).not.toHaveBeenCalled();
    fontDone();
    await waiting;
    expect(idle).toBe(true);
    expect(window.__bpTest?.overlayTitles()).toEqual([
      { id: 'ab', text: 'Artboard', x: 75, baseline: 59, width: 44, box: { x: 73, y: 45, width: 48, height: 20 } },
    ]);
    expect(window.__bpTest?.hitTestOverlay(80, 50)).toBe('ab');
    expect(window.__bpTest?.hitTestOverlay(10, 10)).toBe('handle:nw');
    expect(window.__bpTest?.hitTestOverlay(80, 70)).toBeNull();
  });

  it('reports and sets the selection overlay', () => {
    const r = fakeRenderer();
    attachTestHooks(r as unknown as Renderer);
    window.__bpTest?.setOverlayState({ selection: ['r'], hoverId: null });
    expect(r.setOverlayState).toHaveBeenCalledWith({ selection: ['r'], hoverId: null });
    expect(window.__bpTest?.overlayHandles()).toEqual([
      {
        id: 'nw',
        center: { x: 10, y: 10 },
        rect: { x: 6, y: 6, width: 8, height: 8 },
        hit: { x: 4, y: 4, width: 12, height: 12 },
        cos: 1,
        sin: 0,
      },
    ]);
    expect(window.__bpTest?.overlaySelection()).toMatchObject({
      ids: ['r'],
      axisAligned: true,
      locked: false,
      outline: { x: 10.5, y: 10.5, width: 40, height: 30 },
      items: 0,
    });
    expect(window.__bpTest?.overlayHover()).toBe('r');
  });

  it('rejects documents that fail validation', () => {
    attachTestHooks(fakeRenderer() as unknown as Renderer);
    expect(() => window.__bpTest?.loadDocument('{"nope":1}')).toThrow('cannot load document');
    expect(() => window.__bpTest?.loadDocument('not json')).toThrow('cannot load document');
  });

  it('loses and restores the WebGL context', async () => {
    const canvas = document.createElement('canvas');
    const lose = {
      loseContext: vi.fn(),
      restoreContext: vi.fn(() => canvas.dispatchEvent(new Event('webglcontextrestored'))),
    };
    vi.spyOn(canvas, 'getContext').mockReturnValue({ getExtension: () => lose } as never);
    attachTestHooks(fakeRenderer(canvas) as unknown as Renderer);
    await window.__bpTest?.loseContext();
    expect(lose.loseContext).toHaveBeenCalledOnce();
    expect(lose.restoreContext).toHaveBeenCalledOnce();
  });

  it('rejects loseContext without WebGL', async () => {
    attachTestHooks(fakeRenderer() as unknown as Renderer);
    await expect(window.__bpTest?.loseContext()).rejects.toThrow('no WebGL context');
  });

  it('is removed when the renderer detaches, but not by a stale renderer', () => {
    const a = fakeRenderer() as unknown as Renderer;
    const b = fakeRenderer() as unknown as Renderer;
    attachTestHooks(a);
    attachTestHooks(b);
    detachTestHooks(a);
    expect(window.__bpTest).toBeDefined();
    detachTestHooks(b);
    expect(window.__bpTest).toBeUndefined();
  });

  it('reports an empty backend kind before a renderer exists', () => {
    const r = fakeRenderer() as unknown as Renderer;
    attachTestHooks(r);
    const hooks = window.__bpTest;
    detachTestHooks(r);
    expect(hooks?.backendKind()).toBe('');
    expect(() => hooks?.setViewport({ zoom: 1, panX: 0, panY: 0 })).toThrow('not ready');
  });
});
