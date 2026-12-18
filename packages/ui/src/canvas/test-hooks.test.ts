// @vitest-environment jsdom
import { createDocument, serialize } from '@bp/model';
import type { Renderer } from '@bp/render';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerKeymap } from '../commands/keymap-test-hooks';
import { attachTestHooks, detachTestHooks } from './test-hooks';

function fakeRenderer(canvas: HTMLCanvasElement = document.createElement('canvas')) {
  return {
    backendKind: 'webgl',
    element: canvas,
    setDocument: vi.fn(),
    currentViewport: { zoom: 1.5, panX: -20, panY: 7 },
    setViewport: vi.fn(),
    whenIdle: vi.fn(() => Promise.resolve()),
    overlayLayout: {
      grids: [
        {
          id: 'ab',
          kind: 'square',
          color: [0, 0, 0, 0.2],
          count: 2,
          step: 1,
          axisAligned: true,
          rects: [8, 0, 1, 40, 0, 8, 40, 1],
          polygons: [],
          lineWidth: 1,
        },
      ],
      guides: [
        {
          scope: 'ab',
          index: 0,
          orientation: 'vertical',
          at: 20.2,
          rect: { x: 20, y: 0, width: 1, height: 40 },
          points: [20.2, 0, 20.2, 40],
        },
        { scope: 'rot', index: 1, orientation: 'horizontal', at: Number.NaN, rect: null, points: [1, 2, 3, 4] },
      ],
      wires: [
        {
          sourceId: 'r',
          destinationId: 'b',
          interactionId: 'i1',
          action: 'transition',
          start: { x: 50, y: 25 },
          end: { x: 200, y: 60 },
          points: [50, 25, 200, 60],
          arrow: [200, 60, 192, 56, 192, 64],
          selected: true,
          width: 3,
        },
      ],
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
    setViewOptions: vi.fn<(options: object) => void>(),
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

  it('sets view options and reports grids and guides', () => {
    const r = fakeRenderer();
    attachTestHooks(r as unknown as Renderer);
    window.__bpTest?.setViewOptions({ showGuides: false });
    expect(r.setViewOptions).toHaveBeenCalledWith({ showGuides: false });
    expect(window.__bpTest?.overlayGrids()).toEqual([
      {
        id: 'ab',
        kind: 'square',
        count: 2,
        step: 1,
        axisAligned: true,
        color: [0, 0, 0, 51],
        rects: [
          { x: 8, y: 0, width: 1, height: 40 },
          { x: 0, y: 8, width: 40, height: 1 },
        ],
      },
    ]);
    expect(window.__bpTest?.overlayGuides()).toEqual([
      {
        scope: 'ab',
        index: 0,
        orientation: 'vertical',
        at: 20.2,
        rect: { x: 20, y: 0, width: 1, height: 40 },
        points: [20.2, 0, 20.2, 40],
      },
      { scope: 'rot', index: 1, orientation: 'horizontal', at: null, rect: null, points: [1, 2, 3, 4] },
    ]);
  });

  it('reports a copy of the renderer viewport', () => {
    const r = fakeRenderer();
    attachTestHooks(r as unknown as Renderer);
    const v = window.__bpTest?.viewport();
    expect(v).toEqual({ zoom: 1.5, panX: -20, panY: 7 });
    expect(v).not.toBe(r.currentViewport);
  });

  it('reports the prototype wires the last frame drew', () => {
    attachTestHooks(fakeRenderer() as unknown as Renderer);
    expect(window.__bpTest?.overlayWires()).toEqual([
      {
        source: 'r',
        destination: 'b',
        action: 'transition',
        start: { x: 50, y: 25 },
        end: { x: 200, y: 60 },
        selected: true,
      },
    ]);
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

  it('reaches the keymap hooks once App has registered them', () => {
    attachTestHooks(fakeRenderer() as unknown as Renderer);
    const { unregister } = registerKeymap('mac');
    expect(window.__bpTest?.keymap.bindings().some((b) => b.id === 'tool.select')).toBe(true);
    unregister();
    expect(() => window.__bpTest?.keymap).toThrow('the keymap is not ready');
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
