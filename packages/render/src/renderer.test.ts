import { solidPaint } from '@bp/model';
import type { CanvasKit, Surface } from 'canvaskit-wasm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fakeKit, FakeCanvas } from './canvaskit/fake-surfaces';
import { loadNodeCanvasKit, loadNodeChromeFont } from './canvaskit/node-canvaskit';
import { DEFAULT_VIEW_OPTIONS, Renderer } from './renderer';
import { fill, makeDoc, PAGE, translateM } from './test-helpers';

let real: CanvasKit;
beforeAll(async () => {
  real = await loadNodeCanvasKit();
}, 30_000);

afterEach(() => vi.restoreAllMocks());

function pixel(ck: CanvasKit, surface: Surface, x: number, y: number): number[] {
  const info = {
    width: surface.width(),
    height: surface.height(),
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  };
  const data = surface.getCanvas().readPixels(0, 0, info) as Uint8Array;
  const i = (y * info.width + x) * 4;
  return [data[i] ?? -1, data[i + 1] ?? -1, data[i + 2] ?? -1];
}

function setup(webgl = true, options = {}) {
  const kit = fakeKit(real, webgl);
  const canvas = new FakeCanvas();
  const renderer = Renderer.create(kit.ck, canvas as unknown as HTMLCanvasElement, options);
  const doc = makeDoc();
  doc.add('rectangle', 'r', { width: 20, height: 20, fills: fill(), strokes: [], transform: translateM(10, 10) });
  return { kit, canvas, renderer, doc };
}

describe('Renderer', () => {
  it('reports the backend it got', () => {
    expect(setup(true).renderer.backendKind).toBe('webgl');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(setup(false).renderer.backendKind).toBe('software');
    expect(setup(true, { backend: 'software' }).renderer.backendKind).toBe('software');
  });

  it('throws when the requested backend cannot be made', () => {
    expect(() => setup(false, { backend: 'webgl' })).toThrow('WebGL2');
  });

  it('sizes the canvas in device pixels and draws the document when idle', async () => {
    const { kit, canvas, renderer, doc } = setup();
    renderer.resize(100, 50, 2);
    expect([canvas.width, canvas.height]).toEqual([200, 100]);
    renderer.setDocument(doc.doc, PAGE);
    await renderer.whenIdle();
    const surface = kit.surfaces.at(-1) as Surface;
    expect(pixel(real, surface, 40, 40)).toEqual([255, 0, 0]);
    expect(pixel(real, surface, 5, 5)).toEqual([0xe5, 0xe5, 0xe5]);
  });

  it('uses the exact device size when the browser gives one', () => {
    const { canvas, renderer } = setup();
    renderer.resize(100.4, 50.2, 1.5, { width: 151, height: 75 });
    expect([canvas.width, canvas.height]).toEqual([151, 75]);
  });

  it('draws right after a resize so the cleared canvas is not shown, and ignores a repeated size', async () => {
    const { kit, renderer, doc } = setup();
    renderer.setDocument(doc.doc, PAGE);
    renderer.resize(100, 100, 1);
    // Drawn synchronously, before any animation frame.
    expect(pixel(real, kit.surfaces.at(-1) as Surface, 20, 20)).toEqual([255, 0, 0]);
    const count = kit.surfaces.length;
    renderer.resize(100, 100, 1);
    expect(kit.surfaces).toHaveLength(count);
  });

  it('redraws when the viewport changes but not for an equal one or the same document', async () => {
    const { kit, renderer, doc } = setup();
    renderer.resize(100, 100, 1);
    renderer.setDocument(doc.doc, PAGE);
    await renderer.whenIdle();
    const surface = kit.surfaces.at(-1) as Surface;
    const draw = vi.spyOn(surface, 'flush');
    renderer.setDocument(doc.doc, PAGE);
    renderer.setViewport({ zoom: 1, panX: 0, panY: 0 });
    await renderer.whenIdle();
    expect(draw).not.toHaveBeenCalled();
    expect(renderer.currentViewport).toEqual({ zoom: 1, panX: 0, panY: 0 });
    renderer.setViewport({ zoom: 2, panX: 0, panY: 0 });
    expect(renderer.currentViewport).toEqual({ zoom: 2, panX: 0, panY: 0 });
    await renderer.whenIdle();
    // The change, plus one trailing settle frame on WebGL.
    expect(draw).toHaveBeenCalledTimes(2);
    expect(pixel(real, surface, 50, 50)).toEqual([255, 0, 0]);
    expect(pixel(real, surface, 70, 70)).toEqual([0xe5, 0xe5, 0xe5]);
  });

  it('reads back a device pixel', async () => {
    const { renderer, doc } = setup();
    renderer.resize(100, 100, 1);
    renderer.setDocument(doc.doc, PAGE);
    await renderer.whenIdle();
    expect(renderer.readPixel(20, 20)?.slice(0, 3)).toEqual([255, 0, 0]);
    renderer.dispose();
    expect(renderer.readPixel(20, 20)).toBeNull();
  });

  it('draws no settle frame on the software renderer', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { kit, renderer, doc } = setup(false);
    renderer.resize(100, 100, 1);
    renderer.setDocument(doc.doc, PAGE);
    await renderer.whenIdle();
    const flush = vi.spyOn(kit.surfaces.at(-1) as Surface, 'flush');
    renderer.setViewport({ zoom: 2, panX: 0, panY: 0 });
    await renderer.whenIdle();
    expect(flush).toHaveBeenCalledOnce();
  });

  it('draws only the pasteboard before a document is set', async () => {
    const { kit, renderer } = setup();
    renderer.resize(40, 40, 1);
    await renderer.whenIdle();
    expect(pixel(real, kit.surfaces.at(-1) as Surface, 5, 5)).toEqual([0xe5, 0xe5, 0xe5]);
  });

  it('skips frames while the context is lost and redraws on a new surface after it is restored', async () => {
    const onContextLost = vi.fn();
    const onContextRestored = vi.fn();
    const { kit, canvas, renderer, doc } = setup(true, { onContextLost, onContextRestored });
    renderer.resize(100, 100, 1);
    renderer.setDocument(doc.doc, PAGE);
    await renderer.whenIdle();
    const before = kit.surfaces.length;
    const contextsBefore = kit.deleted.grContexts;

    const lost = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(lost);
    expect(lost.defaultPrevented).toBe(true);
    expect(renderer.contextLost).toBe(true);
    expect(onContextLost).toHaveBeenCalledOnce();
    expect(kit.deleted.grContexts).toBe(contextsBefore + 1);
    renderer.setViewport({ zoom: 2, panX: 0, panY: 0 });
    await renderer.whenIdle();
    expect(kit.surfaces).toHaveLength(before);

    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(renderer.contextLost).toBe(false);
    expect(onContextRestored).toHaveBeenCalledOnce();
    await renderer.whenIdle();
    expect(kit.surfaces.length).toBeGreaterThan(before);
    // The viewport set while lost is applied on the new surface.
    expect(pixel(real, kit.surfaces.at(-1) as Surface, 50, 50)).toEqual([255, 0, 0]);
  });

  it('reports a failed restore and stays lost', () => {
    const { kit, canvas, renderer } = setup();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    kit.webgl = false;
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(error).toHaveBeenCalledOnce();
    expect(renderer.contextLost).toBe(true);
  });

  it('stops listening, draws nothing and frees the surface on dispose', async () => {
    const { kit, canvas, renderer, doc } = setup();
    renderer.resize(100, 100, 1);
    renderer.setDocument(doc.doc, PAGE);
    renderer.dispose();
    await renderer.whenIdle();
    const surface = kit.surfaces.at(-1) as Surface;
    expect(surface.isDeleted()).toBe(true);
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(renderer.contextLost).toBe(false);
    renderer.invalidate();
    renderer.resize(10, 10, 1);
  });

  it('survives drawing a document with a gradient and translucent paints', async () => {
    const { renderer, doc } = setup();
    doc.add('rectangle', 'g', { width: 20, height: 20, fills: [solidPaint('#00ff0080')], strokes: [], opacity: 0.5 });
    renderer.resize(50, 50, 1);
    renderer.setDocument(doc.doc, PAGE);
    await expect(renderer.whenIdle()).resolves.toBeUndefined();
  });

  describe('hitTestDocument', () => {
    it('is null without a document', () => {
      const { renderer } = setup();
      renderer.resize(100, 100, 1);
      expect(renderer.hitTestDocument({ x: 15, y: 15 })).toBeNull();
    });

    it('maps the point through its own viewport, panned and zoomed', () => {
      // The rectangle covers 10..30 in document units.
      const { renderer, doc } = setup();
      renderer.resize(200, 200, 2);
      renderer.setDocument(doc.doc, PAGE);
      expect(renderer.hitTestDocument({ x: 15, y: 15 })).toEqual({ id: 'r', path: ['r'], part: 'fill' });
      expect(renderer.hitTestDocument({ x: 40, y: 40 })).toBeNull();
      // Zoom 2, pan (50, 20): document 10..30 is screen 70..110 by 40..80.
      renderer.setViewport({ zoom: 2, panX: 50, panY: 20 });
      expect(renderer.hitTestDocument({ x: 15, y: 15 })).toBeNull();
      expect(renderer.hitTestDocument({ x: 105, y: 75 })?.id).toBe('r');
      expect(renderer.hitTestDocument({ x: 70 - 4, y: 60 })).toBeNull(); // past the 3px tolerance
      // The tolerance is 3 screen px whatever the zoom: 1.5 document units at zoom 2.
      expect(renderer.hitTestDocument({ x: 70 - 2, y: 60 })?.id).toBe('r');
    });

    // The right-click path: a locked object is passed through (ADR 0004, UI spec §4), so only the default of `hitTest`,
    // without `includeLocked`, is right here.
    it('passes through a locked object to the one below, and is null with nothing below', () => {
      const { renderer, doc } = setup();
      doc.add('rectangle', 'locked', {
        width: 40,
        height: 40,
        fills: fill(),
        strokes: [],
        transform: translateM(0, 0),
        locked: true,
      });
      renderer.resize(100, 100, 1);
      renderer.setDocument(doc.doc, PAGE);
      // `r` (10..30) is below `locked` (0..40).
      expect(renderer.hitTestDocument({ x: 15, y: 15 })).toEqual({ id: 'r', path: ['r'], part: 'fill' });
      expect(renderer.hitTestDocument({ x: 35, y: 35 })).toBeNull();
    });

    it('cannot hit a hidden object: the point falls through to the one below', () => {
      const { renderer, doc } = setup();
      doc.add('rectangle', 'hidden', {
        width: 40,
        height: 40,
        fills: fill(),
        strokes: [],
        transform: translateM(0, 0),
        visible: false,
      });
      renderer.resize(100, 100, 1);
      renderer.setDocument(doc.doc, PAGE);
      expect(renderer.hitTestDocument({ x: 15, y: 15 })).toEqual({ id: 'r', path: ['r'], part: 'fill' });
      expect(renderer.hitTestDocument({ x: 35, y: 35 })).toBeNull();
    });
  });

  describe('artboard titles', () => {
    function titled() {
      const kit = fakeKit(real, true);
      const canvas = new FakeCanvas();
      const renderer = Renderer.create(kit.ck, canvas as unknown as HTMLCanvasElement);
      const doc = makeDoc();
      doc.add('artboard', 'ab', { name: 'Artboard', width: 100, height: 40, transform: translateM(10, 30) });
      renderer.resize(140, 80, 1);
      renderer.setDocument(doc.doc, PAGE);
      return { kit, renderer };
    }

    /** Pixels in the title strip clearly darker than the pasteboard. */
    function inkInStrip(surface: Surface): number {
      let ink = 0;
      for (let y = 12; y < 30; y += 1) {
        for (let x = 10; x < 110; x += 1) {
          if ((pixel(real, surface, x, y)[0] as number) < 0xc0) {
            ink += 1;
          }
        }
      }
      return ink;
    }

    it('skips titles until the chrome font is set, then redraws with them', async () => {
      const { kit, renderer } = titled();
      await renderer.whenIdle();
      expect(renderer.hasChromeFont).toBe(false);
      expect(renderer.overlayLayout.titles).toEqual([]);
      expect(inkInStrip(kit.surfaces.at(-1) as Surface)).toBe(0);

      renderer.setChromeFont(loadNodeChromeFont());
      expect(renderer.hasChromeFont).toBe(true);
      await renderer.whenIdle();
      expect(renderer.overlayLayout.titles.map((t) => [t.id, t.text, t.x, t.baseline])).toEqual([
        ['ab', 'Artboard', 10, 24],
      ]);
      expect(inkInStrip(kit.surfaces.at(-1) as Surface)).toBeGreaterThan(40);
      // Nothing is drawn below the baseline's descent: the artboard's own white starts at y = 30.
      expect(pixel(real, kit.surfaces.at(-1) as Surface, 60, 31)).toEqual([255, 255, 255]);

      renderer.setChromeFont(null);
      await renderer.whenIdle();
      expect(renderer.overlayLayout.titles).toEqual([]);
      expect(inkInStrip(kit.surfaces.at(-1) as Surface)).toBe(0);
    });

    it('hit tests the title the last frame drew', async () => {
      const { renderer } = titled();
      renderer.setChromeFont(loadNodeChromeFont());
      await renderer.whenIdle();
      expect(renderer.hitTestOverlay({ x: 20, y: 20 })).toEqual({ kind: 'artboardTitle', id: 'ab' });
      expect(renderer.hitTestOverlay({ x: 20, y: 30 })).toBeNull();
      expect(renderer.hitTestOverlay({ x: 130, y: 20 })).toBeNull();
    });

    it('warns once and leaves titles off for bytes that are not a font', async () => {
      const { renderer } = titled();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      renderer.setChromeFont(new Uint8Array([1, 2, 3]).buffer);
      await renderer.whenIdle();
      expect(warn).toHaveBeenCalledOnce();
      expect(renderer.hasChromeFont).toBe(false);
      expect(renderer.overlayLayout.titles).toEqual([]);
    });

    it('keeps the font through a context loss and frees it on dispose', async () => {
      const { kit, renderer } = titled();
      renderer.setChromeFont(loadNodeChromeFont());
      await renderer.whenIdle();
      const canvas = renderer.element;
      canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      canvas.dispatchEvent(new Event('webglcontextrestored'));
      await renderer.whenIdle();
      expect(inkInStrip(kit.surfaces.at(-1) as Surface)).toBeGreaterThan(40);
      renderer.dispose();
      expect(renderer.hasChromeFont).toBe(false);
      expect(renderer.overlayLayout.titles).toEqual([]);
      renderer.setChromeFont(loadNodeChromeFont());
      expect(renderer.hasChromeFont).toBe(false);
    });
  });

  describe('selection overlay', () => {
    function selecting() {
      const kit = fakeKit(real, true);
      const canvas = new FakeCanvas();
      const renderer = Renderer.create(kit.ck, canvas as unknown as HTMLCanvasElement);
      const doc = makeDoc();
      doc.add('artboard', 'ab', { name: 'Artboard', width: 200, height: 160, transform: translateM(20, 40) });
      doc.add(
        'rectangle',
        'r',
        { width: 60, height: 40, fills: fill(), strokes: [], transform: translateM(10, 10) },
        'ab',
      );
      renderer.resize(260, 220, 1);
      renderer.setDocument(doc.doc, PAGE);
      return { kit, renderer, doc };
    }

    it('draws nothing extra until a state is set, and equal states do not redraw', async () => {
      const { kit, renderer } = selecting();
      await renderer.whenIdle();
      expect(renderer.overlayLayout.selection).toBeNull();
      expect(renderer.hitTestOverlay({ x: 30, y: 50 })).toBeNull();
      const flush = vi.spyOn(kit.surfaces.at(-1) as Surface, 'flush');
      renderer.setOverlayState({ selection: [], hoverId: null });
      await renderer.whenIdle();
      expect(flush).not.toHaveBeenCalled();
      renderer.setOverlayState({ selection: ['r'], hoverId: null });
      await renderer.whenIdle();
      const drawn = flush.mock.calls.length;
      expect(drawn).toBeGreaterThan(0);
      renderer.setOverlayState({ selection: ['r'], hoverId: null });
      renderer.setOverlayState({ selection: ['r'], hoverId: null });
      await renderer.whenIdle();
      expect(flush).toHaveBeenCalledTimes(drawn);
      renderer.setOverlayState({ selection: ['r'], hoverId: 'ab' });
      await renderer.whenIdle();
      expect(flush.mock.calls.length).toBeGreaterThan(drawn);
    });

    it('lays out the selection and hit tests handles before artboard titles', async () => {
      const { kit, renderer } = selecting();
      renderer.setChromeFont(loadNodeChromeFont());
      renderer.setOverlayState({ selection: ['ab'], hoverId: null });
      await renderer.whenIdle();
      const layout = renderer.overlayLayout;
      expect(layout.selection?.ids).toEqual(['ab']);
      expect(layout.titles[0]?.state).toBe('selected');
      // The artboard's nw handle is at (20, 40), under the title's hit region (down to y = 40).
      expect(renderer.hitTestOverlay({ x: 21, y: 38 })).toEqual({ kind: 'handle', handle: 'nw' });
      expect(renderer.hitTestOverlay({ x: 60, y: 30 })).toEqual({ kind: 'artboardTitle', id: 'ab' });
      expect(renderer.hitTestOverlay({ x: 120, y: 120 })).toBeNull();
      // The selection color is on the canvas: the artboard's top edge, outside its fill.
      const px = pixel(real, kit.surfaces.at(-1) as Surface, 100, 39);
      expect(px).toEqual([0x14, 0x73, 0xe6]);
    });

    it('survives stale ids, follows the document, and clears with an empty state', async () => {
      const { renderer, doc } = selecting();
      renderer.setOverlayState({ selection: ['gone', 'r'], hoverId: 'gone' });
      await renderer.whenIdle();
      expect(renderer.overlayLayout.selection?.ids).toEqual(['r']);
      expect(renderer.overlayLayout.hover).toBeNull();
      const moved = structuredClone(doc.doc);
      (moved.nodes.r as { transform: number[] }).transform = [1, 0, 0, 1, 30, 10];
      renderer.setDocument(moved, PAGE);
      await renderer.whenIdle();
      expect(renderer.overlayLayout.selection?.box[0]).toEqual({ x: 50, y: 50 });
      (moved.nodes.r as { visible: boolean }).visible = false;
      renderer.setDocument(structuredClone(moved), PAGE);
      await renderer.whenIdle();
      expect(renderer.overlayLayout.selection).toBeNull();
      renderer.setOverlayState({ selection: [], hoverId: null });
      await renderer.whenIdle();
      expect(renderer.overlayLayout.selection).toBeNull();
    });

    it('starts with every view option on; equal view options do not redraw, a change does', async () => {
      const { kit, renderer, doc } = selecting();
      const next = structuredClone(doc.doc);
      (next.nodes.ab as { guides?: unknown }).guides = [{ orientation: 'vertical', position: 100 }];
      (next.nodes.ab as { grid?: unknown }).grid = { square: { visible: true, size: 20, color: '#00000040' } };
      renderer.setDocument(next, PAGE);
      await renderer.whenIdle();
      expect(renderer.viewOptions).toEqual(DEFAULT_VIEW_OPTIONS);
      expect(renderer.overlayLayout.guides).toHaveLength(1);
      expect(renderer.overlayLayout.grids.map((g) => g.kind)).toEqual(['square']);
      const surface = kit.surfaces.at(-1) as Surface;
      // The guide at document x = 120 (artboard x 20 + 100), on the canvas.
      expect(pixel(real, surface, 120, 100)).toEqual([0x00, 0xb8, 0xc8]);
      const flush = vi.spyOn(surface, 'flush');
      renderer.setViewOptions({});
      renderer.setViewOptions({ showGuides: true, showSquareGrids: true });
      renderer.setViewOptions({ ...DEFAULT_VIEW_OPTIONS });
      await renderer.whenIdle();
      expect(flush).not.toHaveBeenCalled();
      renderer.setViewOptions({ showGuides: false });
      await renderer.whenIdle();
      expect(flush.mock.calls.length).toBeGreaterThan(0);
      expect(renderer.viewOptions).toEqual({
        showGuides: false,
        showLayoutGrids: true,
        showSquareGrids: true,
        prototypeWires: 'off',
      });
      expect(renderer.overlayLayout.guides).toEqual([]);
      expect(pixel(real, surface, 120, 100)).not.toEqual([0x00, 0xb8, 0xc8]);
      const drawn = flush.mock.calls.length;
      renderer.setViewOptions({ showGuides: false });
      await renderer.whenIdle();
      expect(flush).toHaveBeenCalledTimes(drawn);
      renderer.setViewOptions({ showSquareGrids: false });
      await renderer.whenIdle();
      expect(renderer.overlayLayout.grids).toEqual([]);
      expect(flush.mock.calls.length).toBeGreaterThan(drawn);
    });

    it('draws prototype wires only when asked: default off, equal options do not redraw, a change does', async () => {
      const { kit, renderer, doc } = selecting();
      const next = structuredClone(doc.doc);
      next.nodes.b = {
        ...structuredClone(next.nodes.ab),
        id: 'b',
        name: 'B',
        children: [],
        transform: [1, 0, 0, 1, 230, 40],
      } as never;
      next.pages[0]?.children.push('b');
      (next.nodes.r as { interactions?: unknown }).interactions = [
        {
          id: 'i1',
          trigger: { type: 'tap' },
          action: { type: 'transition', destinationId: 'b', animation: 'none', easing: 'linear', duration: 0 },
        },
      ];
      renderer.setDocument(next, PAGE);
      renderer.setOverlayState({ selection: ['r'], hoverId: null });
      await renderer.whenIdle();
      expect(renderer.viewOptions.prototypeWires).toBe('off');
      expect(renderer.overlayLayout.wires).toEqual([]);
      const surface = kit.surfaces.at(-1) as Surface;
      const flush = vi.spyOn(surface, 'flush');
      renderer.setViewOptions({ prototypeWires: 'off' });
      await renderer.whenIdle();
      expect(flush).not.toHaveBeenCalled();
      renderer.setViewOptions({ prototypeWires: 'selection' });
      await renderer.whenIdle();
      expect(flush.mock.calls.length).toBeGreaterThan(0);
      expect(renderer.overlayLayout.wires.map((w) => [w.sourceId, w.destinationId])).toEqual([['r', 'b']]);
      // Inside the arrowhead, a few px left of the tip on the destination's left edge.
      expect(pixel(real, surface, 226, 80)).toEqual([0x14, 0x73, 0xe6]);
      expect(renderer.hitTestOverlay({ x: 226, y: 80 })).toBeNull();
      const drawn = flush.mock.calls.length;
      renderer.setViewOptions({ prototypeWires: 'selection' });
      await renderer.whenIdle();
      expect(flush).toHaveBeenCalledTimes(drawn);
      renderer.setOverlayState({ selection: [], hoverId: null });
      renderer.setViewOptions({ prototypeWires: 'all' });
      await renderer.whenIdle();
      expect(renderer.overlayLayout.wires).toHaveLength(1);
      expect(renderer.overlayLayout.wires[0]?.selected).toBe(false);
      renderer.setViewOptions({ prototypeWires: 'off' });
      await renderer.whenIdle();
      expect(renderer.overlayLayout.wires).toEqual([]);
    });

    it('lets the hovered node draw an outline and the hover title state', async () => {
      const { renderer } = selecting();
      renderer.setChromeFont(loadNodeChromeFont());
      renderer.setOverlayState({ selection: [], hoverId: 'ab' });
      await renderer.whenIdle();
      expect(renderer.overlayLayout.hover?.id).toBe('ab');
      expect(renderer.overlayLayout.titles[0]?.state).toBe('hover');
    });
  });
});
