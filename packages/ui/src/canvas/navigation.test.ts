// @vitest-environment jsdom
import { WHEEL_ZOOM_RATE } from '@bp/render';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connectCanvasNavigation } from './navigation';
import { createViewStore, type ViewStore } from './viewStore';

let view: ViewStore;
let host: HTMLElement;
let canvas: HTMLCanvasElement;
let blocked: boolean;
let stop: () => void;

beforeEach(() => {
  const main = document.createElement('main');
  main.tabIndex = 0;
  host = document.createElement('div');
  host.className = 'bp-canvas-host';
  canvas = document.createElement('canvas');
  host.append(canvas);
  main.append(host);
  document.body.append(main);
  // The host's top-left corner is at client (100, 40).
  host.getBoundingClientRect = () =>
    ({ left: 100, top: 40, right: 900, bottom: 640, width: 800, height: 600 }) as DOMRect;
  Object.defineProperty(host, 'clientHeight', { value: 600, configurable: true });
  view = createViewStore();
  blocked = false;
  stop = connectCanvasNavigation(window, { view, blocked: () => blocked });
});

afterEach(() => {
  stop();
  document.body.replaceChildren();
});

const vp = () => view.getState().viewport;
const wheel = (target: Element, init: WheelEventInit) => {
  const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
};
/** jsdom may lack PointerEvent: a MouseEvent with `pointerId` added behaves the same for these listeners. */
function press(type: 'pointerdown' | 'pointermove' | 'pointerup', target: Element, init: Record<string, number>) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 });
  target.dispatchEvent(event);
  return event;
}
const key = (type: 'keydown' | 'keyup', target: EventTarget, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, code: 'Space', key: ' ', ...init });
  target.dispatchEvent(event);
  return event;
};

describe('the wheel over the canvas', () => {
  it('pans opposite to the scroll and keeps the page from scrolling', () => {
    const event = wheel(canvas, { deltaX: 10, deltaY: 30 });
    expect(event.defaultPrevented).toBe(true);
    expect(vp()).toEqual({ zoom: 1, panX: -10, panY: -30 });
  });

  it('pans sideways with Shift, and by lines in line mode', () => {
    wheel(canvas, { deltaY: 20, shiftKey: true });
    expect(vp()).toEqual({ zoom: 1, panX: -20, panY: 0 });
    wheel(canvas, { deltaY: 2, deltaMode: 1 });
    expect(vp()).toEqual({ zoom: 1, panX: -20, panY: -32 });
  });

  it('zooms at the cursor with Ctrl (a pinch) or Cmd', () => {
    wheel(canvas, { deltaY: -10, ctrlKey: true, clientX: 400, clientY: 240 }); // canvas point (300, 200)
    const z = Math.exp(10 * WHEEL_ZOOM_RATE);
    expect(vp().zoom).toBeCloseTo(z, 12);
    expect(vp().panX).toBeCloseTo(300 - 300 * z, 9);
    expect(vp().panY).toBeCloseTo(200 - 200 * z, 9);
    wheel(canvas, { deltaY: 10, metaKey: true, clientX: 400, clientY: 240 });
    expect(vp().zoom).toBeCloseTo(1, 12);
  });

  it('is left alone outside the canvas, and ignored (but still kept from the page) while blocked', () => {
    const outside = wheel(document.body, { deltaY: 30 });
    expect(outside.defaultPrevented).toBe(false);
    blocked = true;
    const over = wheel(canvas, { deltaY: 30 });
    expect(over.defaultPrevented).toBe(true);
    expect(vp()).toEqual({ zoom: 1, panX: 0, panY: 0 });
  });
});

describe('Safari’s pinch (gesture events)', () => {
  const gesture = (type: string, init: { scale?: number; clientX?: number; clientY?: number } = {}) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { scale: 1, clientX: 400, clientY: 240, ...init });
    canvas.dispatchEvent(event);
    return event;
  };

  it('scales from the zoom at the start, anchored at the pinch', () => {
    view.setViewport({ zoom: 2, panX: 0, panY: 0 });
    expect(gesture('gesturestart').defaultPrevented).toBe(true);
    gesture('gesturechange', { scale: 1.5 });
    expect(vp().zoom).toBe(3);
    gesture('gesturechange', { scale: 0.5 });
    expect(vp().zoom).toBe(1);
    // Canvas point (300, 200) stays under the pinch.
    expect(vp().panX).toBeCloseTo(300 - 150 * 1, 9);
    gesture('gestureend');
    gesture('gesturechange', { scale: 4 });
    expect(vp().zoom).toBe(1);
  });

  it('ignores gestures that start outside the canvas', () => {
    const outside = new Event('gesturestart', { bubbles: true, cancelable: true });
    document.body.dispatchEvent(outside);
    expect(outside.defaultPrevented).toBe(false);
    gesture('gesturechange', { scale: 2 });
    expect(vp().zoom).toBe(1);
  });

  it('does nothing while blocked, or for a bad scale', () => {
    blocked = true;
    gesture('gesturestart');
    gesture('gesturechange', { scale: 2 });
    expect(vp().zoom).toBe(1);
    blocked = false;
    gesture('gesturestart');
    gesture('gesturechange', { scale: Number.NaN });
    gesture('gesturechange', { scale: 0 });
    expect(vp().zoom).toBe(1);
  });
});

describe('dragging', () => {
  it('pans with the middle button, showing the grabbing cursor', () => {
    const down = press('pointerdown', canvas, { button: 1, clientX: 200, clientY: 200 });
    expect(down.defaultPrevented).toBe(true);
    expect(host.dataset.bpPan).toBe('active');
    press('pointermove', canvas, { clientX: 230, clientY: 180 });
    press('pointermove', canvas, { clientX: 250, clientY: 190 });
    expect(vp()).toEqual({ zoom: 1, panX: 50, panY: -10 });
    press('pointerup', canvas, { button: 1, clientX: 250, clientY: 190 });
    expect(host.dataset.bpPan).toBeUndefined();
    press('pointermove', canvas, { clientX: 400, clientY: 400 });
    expect(vp()).toEqual({ zoom: 1, panX: 50, panY: -10 });
  });

  it('keeps the middle button from starting autoscroll', () => {
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1 });
    canvas.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('pans with a left drag while Space is held, and stops when Space is let go', () => {
    expect(key('keydown', document.body).defaultPrevented).toBe(true);
    expect(host.dataset.bpPan).toBe('ready');
    expect(key('keydown', document.body, { repeat: true }).defaultPrevented).toBe(true);
    press('pointerdown', canvas, { button: 0, clientX: 100, clientY: 100 });
    expect(host.dataset.bpPan).toBe('active');
    press('pointermove', canvas, { clientX: 140, clientY: 130 });
    expect(vp()).toEqual({ zoom: 1, panX: 40, panY: 30 });
    key('keyup', document.body);
    expect(host.dataset.bpPan).toBeUndefined();
    press('pointermove', canvas, { clientX: 300, clientY: 300 });
    expect(vp()).toEqual({ zoom: 1, panX: 40, panY: 30 });
  });

  it('leaves a left drag alone without Space, and a middle press outside the canvas', () => {
    press('pointerdown', canvas, { button: 0, clientX: 100, clientY: 100 });
    press('pointermove', canvas, { clientX: 150, clientY: 150 });
    press('pointerdown', document.body, { button: 1, clientX: 100, clientY: 100, pointerId: 2 });
    press('pointermove', document.body, { clientX: 150, clientY: 150, pointerId: 2 });
    expect(vp()).toEqual({ zoom: 1, panX: 0, panY: 0 });
  });

  it('ends a pan when a dialog or menu opens mid-drag', () => {
    press('pointerdown', canvas, { button: 1, clientX: 0, clientY: 0 });
    press('pointermove', canvas, { clientX: 10, clientY: 0 });
    blocked = true;
    press('pointermove', canvas, { clientX: 50, clientY: 50 });
    expect(vp().panX).toBe(10);
    expect(host.dataset.bpPan).toBeUndefined();
    blocked = false;
    press('pointermove', canvas, { clientX: 90, clientY: 90 });
    expect(vp().panX).toBe(10);
  });

  it('releases the pointer capture when a pan ends', () => {
    const captured = new Set<number>();
    host.setPointerCapture = (id: number) => void captured.add(id);
    host.hasPointerCapture = (id: number) => captured.has(id);
    host.releasePointerCapture = (id: number) => void captured.delete(id);
    press('pointerdown', canvas, { button: 1, clientX: 0, clientY: 0, pointerId: 7 });
    expect(captured.has(7)).toBe(true);
    press('pointerup', canvas, { button: 1, clientX: 0, clientY: 0, pointerId: 7 });
    expect(captured.size).toBe(0);
  });

  it('ends a pan when the window loses focus', () => {
    press('pointerdown', canvas, { button: 1, clientX: 0, clientY: 0 });
    window.dispatchEvent(new Event('blur'));
    press('pointermove', canvas, { clientX: 50, clientY: 50 });
    expect(vp().panX).toBe(0);
    expect(host.dataset.bpPan).toBeUndefined();
  });

  it('does not start while blocked', () => {
    blocked = true;
    press('pointerdown', canvas, { button: 1, clientX: 0, clientY: 0 });
    press('pointermove', canvas, { clientX: 50, clientY: 50 });
    expect(vp().panX).toBe(0);
  });
});

describe('Space', () => {
  it('pans from the canvas area, but types in a text field and presses a focused button', () => {
    const main = document.querySelector('main')!;
    main.focus();
    expect(key('keydown', main).defaultPrevented).toBe(true);
    key('keyup', main);

    const input = document.createElement('input');
    document.body.append(input);
    expect(key('keydown', input).defaultPrevented).toBe(false);
    expect(host.dataset.bpPan).toBeUndefined();

    const button = document.createElement('button');
    document.body.append(button);
    expect(key('keydown', button).defaultPrevented).toBe(false);
  });

  it('ignores the release of Space it never took', () => {
    key('keydown', document.body, { ctrlKey: true });
    key('keyup', document.body);
    expect(host.dataset.bpPan).toBeUndefined();
  });

  it('ignores Space with a modifier, and while blocked', () => {
    expect(key('keydown', document.body, { ctrlKey: true }).defaultPrevented).toBe(false);
    blocked = true;
    expect(key('keydown', document.body).defaultPrevented).toBe(false);
    expect(host.dataset.bpPan).toBeUndefined();
  });
});

it('removes its listeners and the cursor when disconnected', () => {
  key('keydown', document.body);
  expect(host.dataset.bpPan).toBe('ready');
  stop();
  expect(host.dataset.bpPan).toBeUndefined();
  wheel(canvas, { deltaY: 30 });
  expect(vp()).toEqual({ zoom: 1, panX: 0, panY: 0 });
  stop = () => {};
});
