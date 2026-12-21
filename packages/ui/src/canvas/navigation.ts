// Panning and zooming the canvas with the pointer (#14, slice 14b; docs/ui/canvas-navigation.md section 5). No React:
// `App` connects it once. Everything changes the runtime's view store, as the zoom commands do.
import { panBy, wheelDeltaPx, wheelPan, wheelZoom, zoomAt, type Point } from '@bp/render';
import { isTextEntry } from '../commands/shortcut-listener';
import type { ViewStore } from './viewStore';

/** The element that holds the canvas; the pan cursor is set on it as `data-bp-pan`. */
export const CANVAS_HOST_SELECTOR = '.bp-canvas-host';

/** `ready` while Space is held and focus lets it pan (on every canvas host, wherever the pointer is), `active` during a pan. */
export type PanCursor = 'ready' | 'active';

export interface CanvasNavigationOptions {
  readonly view: ViewStore;
  /** A dialog or a menu is open: the pointer and Space leave the canvas alone. */
  readonly blocked: () => boolean;
}

/** Safari's pinch events (the macOS desktop app's WebKit view), which other browsers send as Ctrl+wheel instead. */
interface GestureLike extends Event {
  readonly scale: number;
  readonly clientX: number;
  readonly clientY: number;
}

/** The canvas host under or around an event target, or `null`. */
function hostOf(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>(CANVAS_HOST_SELECTOR) : null;
}

/** A client point in the host's CSS px, where the canvas's own coordinates start. */
function local(host: HTMLElement, client: Point): Point {
  const rect = host.getBoundingClientRect();
  return { x: client.x - rect.left, y: client.y - rect.top };
}

/** Focus where Space means pan: nowhere in particular (`body`), or in the canvas area but not in a text entry. */
function spaceCanPan(target: EventTarget | null): boolean {
  const focus = target instanceof Element ? target : null;
  if (focus === null || focus === document.body || focus === document.documentElement) {
    return true;
  }
  return focus.closest('main') !== null && !isTextEntry(focus);
}

const plainSpace = (event: KeyboardEvent): boolean =>
  event.code === 'Space' && !event.ctrlKey && !event.altKey && !event.metaKey;

/**
 * Listens on `win` for the pointer navigation: the wheel and pinch over the canvas, a middle-button drag, and a left drag
 * while Space is held. Returns a function that removes every listener and ends a pan in progress.
 */
export function connectCanvasNavigation(win: Window, { view, blocked }: CanvasNavigationOptions): () => void {
  const doc = win.document;
  let spaceHeld = false;
  /** The pan in progress: the pointer, its last client point and the host it started on. */
  let pan: { pointerId: number; last: Point; host: HTMLElement; bySpace: boolean } | null = null;
  /** The zoom when a Safari pinch started; `gesturechange` scales from it. */
  let gestureStart: number | null = null;

  const setCursor = (): void => {
    const state: PanCursor | null = pan !== null ? 'active' : spaceHeld ? 'ready' : null;
    for (const host of doc.querySelectorAll<HTMLElement>(CANVAS_HOST_SELECTOR)) {
      if (state === null) {
        delete host.dataset.bpPan;
      } else {
        host.dataset.bpPan = state;
      }
    }
  };

  const endPan = (): void => {
    if (pan === null) {
      return;
    }
    const { host, pointerId } = pan;
    pan = null;
    if (host.hasPointerCapture?.(pointerId)) {
      host.releasePointerCapture(pointerId);
    }
    setCursor();
  };

  const onWheel = (event: WheelEvent): void => {
    const host = hostOf(event.target);
    if (host === null) {
      return;
    }
    event.preventDefault(); // neither the page nor the browser's own zoom moves
    if (blocked()) {
      return;
    }
    const delta = wheelDeltaPx(event, host.clientHeight);
    const { viewport } = view.getState();
    if (event.ctrlKey || event.metaKey) {
      view.setViewport(wheelZoom(viewport, local(host, { x: event.clientX, y: event.clientY }), delta.y));
    } else {
      view.setViewport(wheelPan(viewport, delta, event.shiftKey));
    }
  };

  const onGestureStart = (event: Event): void => {
    if (hostOf(event.target) === null) {
      return;
    }
    event.preventDefault();
    gestureStart = blocked() ? null : view.getState().viewport.zoom;
  };

  const onGestureChange = (event: Event): void => {
    const host = hostOf(event.target);
    if (host === null || gestureStart === null) {
      return;
    }
    event.preventDefault();
    const { scale, clientX, clientY } = event as GestureLike;
    if (Number.isFinite(scale) && scale > 0) {
      const anchor = local(host, { x: clientX, y: clientY });
      view.setViewport(zoomAt(view.getState().viewport, anchor, gestureStart * scale));
    }
  };

  const onGestureEnd = (event: Event): void => {
    if (gestureStart !== null) {
      event.preventDefault();
    }
    gestureStart = null;
  };

  const onPointerDown = (event: PointerEvent): void => {
    const host = hostOf(event.target);
    const bySpace = event.button === 0 && spaceHeld;
    if (host === null || pan !== null || (event.button !== 1 && !bySpace) || blocked()) {
      return;
    }
    event.preventDefault(); // no middle-button autoscroll, no text selection
    event.stopPropagation(); // the press is the pan's, not a tool's
    pan = { pointerId: event.pointerId, last: { x: event.clientX, y: event.clientY }, host, bySpace };
    host.setPointerCapture?.(event.pointerId);
    setCursor();
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (pan === null || event.pointerId !== pan.pointerId) {
      return;
    }
    if (blocked()) {
      endPan(); // a dialog or menu opened mid-drag (a key such as Mod+O): the canvas doesn't move behind it
      return;
    }
    const dx = event.clientX - pan.last.x;
    const dy = event.clientY - pan.last.y;
    pan.last = { x: event.clientX, y: event.clientY };
    if (dx !== 0 || dy !== 0) {
      view.setViewport(panBy(view.getState().viewport, dx, dy));
    }
  };

  const onPointerUp = (event: PointerEvent): void => {
    if (pan !== null && event.pointerId === pan.pointerId) {
      endPan();
    }
  };

  // Chromium on Windows starts autoscroll on the middle button's mousedown, which `pointerdown` can't cancel.
  const onMouseDown = (event: MouseEvent): void => {
    if (event.button === 1 && hostOf(event.target) !== null) {
      event.preventDefault();
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!plainSpace(event) || !spaceCanPan(event.target) || blocked()) {
      return;
    }
    event.preventDefault(); // the page doesn't scroll, and a repeat doesn't either
    if (!spaceHeld) {
      spaceHeld = true;
      setCursor();
    }
  };

  const onKeyUp = (event: KeyboardEvent): void => {
    if (event.code !== 'Space' || !spaceHeld) {
      return;
    }
    spaceHeld = false;
    if (pan?.bySpace === true) {
      endPan(); // letting go of Space ends a Space pan
    }
    setCursor();
  };

  const onBlur = (): void => {
    spaceHeld = false;
    endPan();
    setCursor();
  };

  const listeners: [string, EventListener, AddEventListenerOptions][] = [
    // Capture, added on mount: it runs before an open context menu's own wheel listener, which closes the menu, so a
    // wheel that closes a menu only closes it (it sees the menu still open and moves nothing).
    ['wheel', onWheel as EventListener, { capture: true, passive: false }],
    ['gesturestart', onGestureStart, { passive: false }],
    ['gesturechange', onGestureChange, { passive: false }],
    ['gestureend', onGestureEnd, { passive: false }],
    ['pointerdown', onPointerDown as EventListener, { capture: true }],
    ['pointermove', onPointerMove as EventListener, { capture: true }],
    ['pointerup', onPointerUp as EventListener, { capture: true }],
    ['pointercancel', onPointerUp as EventListener, { capture: true }],
    ['mousedown', onMouseDown as EventListener, { capture: true }],
    ['keydown', onKeyDown as EventListener, {}],
    ['keyup', onKeyUp as EventListener, {}],
    ['blur', onBlur, {}],
  ];
  for (const [type, listener, options] of listeners) {
    win.addEventListener(type, listener, options);
  }
  return () => {
    for (const [type, listener, options] of listeners) {
      win.removeEventListener(type, listener, options);
    }
    spaceHeld = false;
    endPan();
    setCursor();
  };
}
