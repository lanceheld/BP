import { solidPaint } from '@bp/model';
import type { CanvasKit, Surface } from 'canvaskit-wasm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fakeKit, FakeCanvas } from './canvaskit/fake-surfaces';
import { loadNodeCanvasKit } from './canvaskit/node-canvaskit';
import { Renderer } from './renderer';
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
    renderer.setViewport({ zoom: 2, panX: 0, panY: 0 });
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
});
