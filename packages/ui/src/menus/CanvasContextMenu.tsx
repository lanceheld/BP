// The canvas context menu (docs/ui/context-menus.md, ADR 0019 §3, §7, issue #11 slice 11d). A right-click on the canvas
// selects what is under the pointer, then opens one of two trees at the pointer; Shift+F10 or the ContextMenu key open it
// for the current selection. It renders nothing until it opens. Its listeners are native and on `window`: React events
// from a portal bubble to the portal's React ancestors, so a right-click on a row would reach a handler around it.
import { useEffect, useRef, type RefObject } from 'react';
import type { CanvasHandle } from '../canvas/CanvasView';
import { selectionForContextMenu } from '../canvas/pick';
import { isTextEntry } from '../commands/shortcut-listener';
import type { DocumentRuntime } from '../document/runtime';
import { CONTEXT_MENU_LABEL } from '../document/strings';
import type { OsId } from '../shell/platform';
import { CANVAS_EMPTY_MENU, CANVAS_SELECTION_MENU } from './menu-spec';
import { EDGE, placeAtPoint, type Placement, type Point, type Size } from './menu-geometry';
import { useMenuPopup } from './menu-popup';

/** A long press puts the panel this far below the finger, if there is room (UI spec §5, judgment). */
export const TOUCH_OFFSET = 16;

export interface CanvasContextMenuProps {
  runtime: DocumentRuntime;
  /** The OS whose key labels are shown. */
  os: OsId;
  /** The desktop app, or the web build. */
  desktop: boolean;
  /** The canvas's handle: hit testing and the selection box. */
  canvas: RefObject<CanvasHandle | null>;
  /** Whether a menu (this one or the hamburger) is open now. */
  isMenuOpen: () => boolean;
  /** Called synchronously when this menu opens or closes. */
  onOpenChange?: (open: boolean) => void;
}

const canvasArea = (): HTMLElement | null => document.querySelector<HTMLElement>('main');

/** Focus in the canvas area (but not in a text entry), or on `body`, where it is after loading. */
function keyboardCanOpen(target: EventTarget | null): boolean {
  const focus = target instanceof Element ? target : document.activeElement;
  if (focus === null || focus === document.body) {
    return true;
  }
  return focus.closest('main') !== null && !isTextEntry(focus);
}

const isOpenKey = (event: KeyboardEvent): boolean =>
  !event.ctrlKey &&
  !event.altKey &&
  !event.metaKey &&
  (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey));

export function CanvasContextMenu(props: CanvasContextMenuProps) {
  const { runtime, os, desktop } = props;
  const popup = useMenuPopup({
    runtime,
    os,
    host: { desktop },
    label: CONTEXT_MENU_LABEL,
    testId: 'context-menu',
    focusTarget: canvasArea, // on dismissal and before a command, however it opened
    ...(props.onOpenChange && { onOpenChange: props.onOpenChange }),
  });
  // The listeners are added once and read the latest props and popup.
  const latest = useRef({ props, popup });
  useEffect(() => {
    latest.current = { props, popup };
  });

  useEffect(() => {
    /** This press closed a menu, so the `contextmenu` that follows it opens nothing (UI spec §6). */
    let pressClosedMenu = false;
    let pressByTouch = false;

    /** Nothing opens while the canvas isn't ready, a dialog is open, a gesture runs or a menu is open. */
    const blocked = (): boolean => {
      const { props: current } = latest.current;
      return (
        current.canvas.current?.isReady() !== true ||
        runtime.dialogs.getState() !== null ||
        runtime.home.getState() ||
        runtime.editor.getState().inGesture ||
        current.isMenuOpen()
      );
    };

    const open = (by: 'keyboard' | 'pointer', place: (size: Size, viewport: Size) => Placement): void => {
      const entries = runtime.editor.getState().selection.ids.length > 0 ? CANVAS_SELECTION_MENU : CANVAS_EMPTY_MENU;
      latest.current.popup.show({ entries, by, start: by === 'keyboard' ? 'first' : null, place });
    };

    // Capture, added on mount: it runs before the open popup's own listener, which closes the menu on this press.
    const onPointerDown = (event: PointerEvent): void => {
      pressClosedMenu = latest.current.props.isMenuOpen();
      pressByTouch = event.pointerType === 'touch';
    };

    const onContextMenu = (event: MouseEvent): void => {
      const closedOne = pressClosedMenu;
      pressClosedMenu = false;
      const { target } = event;
      if (!(target instanceof Element) || target.closest('main') === null || isTextEntry(target)) {
        return; // the browser's own menu, outside the canvas area
      }
      event.preventDefault();
      if (closedOne || blocked()) {
        return;
      }
      const { editor } = runtime;
      const point = { x: event.clientX, y: event.clientY };
      const state = editor.getState();
      const next = selectionForContextMenu(
        state.document,
        latest.current.props.canvas.current?.hitAt(point) ?? null,
        state.selection,
      );
      if (next !== null) {
        editor.setSelection(next);
      }
      const touch = pressByTouch;
      open('pointer', (size, viewport) => {
        const below = { x: point.x, y: point.y + TOUCH_OFFSET };
        const room = below.y + size.height <= viewport.height - EDGE;
        return placeAtPoint(touch && room ? below : point, size, viewport);
      });
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      // A new key ends the press. Not an auto-repeat: on Windows a modifier held through a right press repeats its
      // keydown before the `contextmenu` that comes after the release.
      if (!event.repeat) {
        pressClosedMenu = false;
      }
      const { popup: current } = latest.current;
      if (
        current.isOpen() &&
        event.key === 'F10' &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey
      ) {
        current.close(false); // the hamburger's own listener opens it, and focuses its first row
        return;
      }
      if (!isOpenKey(event) || !keyboardCanOpen(event.target)) {
        return;
      }
      event.preventDefault(); // also stops Chromium's own contextmenu event, and on a repeat
      if (event.repeat || blocked()) {
        return;
      }
      const anchor = keyboardAnchor(latest.current.props.canvas.current, runtime);
      open('keyboard', (size, viewport) => placeAtPoint(anchor, size, viewport));
    };

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('contextmenu', onContextMenu);
    // Capture, so that a plain F10 closes this menu before the hamburger's listener opens that one.
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [runtime]);

  // Scrolling or zooming the canvas while it is open closes it first (UI spec §5).
  const { open, close } = popup;
  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const onWheel = (event: WheelEvent): void => {
      if (!(event.target instanceof Element) || event.target.closest('[data-bp-menu-panel]') === null) {
        close(true);
      }
    };
    window.addEventListener('wheel', onWheel, { capture: true, passive: true });
    return () => window.removeEventListener('wheel', onWheel, { capture: true });
  }, [open, close]);

  return <>{popup.panels}</>;
}

/**
 * Where the keyboard opens it: the selection's box centre, clamped to the visible canvas area; with no selection (or no
 * box drawn yet), the canvas area's centre (UI spec §5).
 */
function keyboardAnchor(canvas: CanvasHandle | null, runtime: DocumentRuntime): Point {
  const area = canvasArea()?.getBoundingClientRect();
  const areaBox =
    area === undefined
      ? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
      : { left: area.left, top: area.top, right: area.right, bottom: area.bottom };
  const centre = (box: { left: number; top: number; right: number; bottom: number }): Point => ({
    x: (box.left + box.right) / 2,
    y: (box.top + box.bottom) / 2,
  });
  const box = runtime.editor.getState().selection.ids.length > 0 ? (canvas?.selectionBox() ?? null) : null;
  if (box === null) {
    return centre(areaBox);
  }
  const { x, y } = centre(box);
  return {
    x: Math.min(Math.max(x, areaBox.left), areaBox.right),
    y: Math.min(Math.max(y, areaBox.top), areaBox.bottom),
  };
}
