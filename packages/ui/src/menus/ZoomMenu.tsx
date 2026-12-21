// The app bar's zoom readout (docs/ui/canvas-navigation.md sections 6 and 6b, issue #14 slices 14c and 14e): the text
// field (`ZoomField`) and, on its caret, a menu button that opens one panel of zoom commands and preset levels. The panel and its behaviour are `useMenuPopup`, as for the
// hamburger and the context menu.
import { useCallback, useEffect, useRef, useSyncExternalStore, type KeyboardEvent, type MouseEvent } from 'react';
import { formatZoom } from '../canvas/zoom';
import type { DocumentRuntime } from '../document/runtime';
import { ZOOM_MENU_LABEL, zoomMenuButtonName } from '../document/strings';
import { Icon } from '../icons';
import type { OsId } from '../shell/platform';
import { placeRoot, type Size } from './menu-geometry';
import { useMenuPopup, type MenuOpener } from './menu-popup';
import { ZOOM_MENU } from './menu-spec';
import { ZoomField } from './ZoomField';

export interface ZoomMenuProps {
  runtime: DocumentRuntime;
  /** The OS whose key labels are shown. */
  os: OsId;
  /** The desktop app, or the web build. */
  desktop: boolean;
  /** Called synchronously when the menu opens or closes, so a key listener can read it at once. */
  onOpenChange?: (open: boolean) => void;
}

/** The readout's field and caret button and, while it is open, the panel. */
export function ZoomMenu({ runtime, os, desktop, onOpenChange }: ZoomMenuProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const { view } = runtime;
  const getZoom = () => view.getState().viewport.zoom;
  const zoom = formatZoom(useSyncExternalStore(view.subscribe, getZoom, getZoom));
  const popup = useMenuPopup({
    runtime,
    os,
    host: { group: 'other', desktop },
    label: ZOOM_MENU_LABEL,
    testId: 'zoom-menu',
    rootTestId: 'zoom-menu-panel',
    checkRole: 'menuitemradio',
    // The button after Escape, Tab and a keyboard-opened command (so the new level is read out); the canvas area after a
    // pointer-opened command.
    focusTarget: (reason, openedBy) =>
      reason === 'command' && openedBy === 'pointer' ? document.querySelector<HTMLElement>('main') : buttonRef.current,
    owns: (target) => buttonRef.current?.contains(target) === true,
    ...(onOpenChange && { onOpenChange }),
  });
  const { open, isOpen, show, close } = popup;

  const openMenu = useCallback(
    (by: MenuOpener, start: 'first' | 'last' | null) =>
      show({
        entries: ZOOM_MENU,
        by,
        start,
        place: (size: Size, viewport: Size) => {
          // From the whole readout's left edge, not the caret's.
          const box = boxRef.current?.getBoundingClientRect();
          const bar = boxRef.current?.closest('header')?.getBoundingClientRect();
          return placeRoot(
            box === undefined
              ? { left: 0, top: 0, right: 76, bottom: 40 }
              : { left: box.left, top: box.top, right: box.right, bottom: bar?.bottom ?? box.bottom },
            size,
            viewport,
          );
        },
      }),
    [show],
  );

  // F10 opens the hamburger: this menu closes first, so the two are never open together (the capture phase runs before
  // the hamburger's listener).
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (isOpen() && event.key === 'F10' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
        close(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, close]);

  // A wheel or pinch over the canvas while it is open closes it and moves nothing (canvas-navigation.md section 5).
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

  const onButtonKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) {
      return;
    }
    if ((event.key === 'Enter' || event.key === ' ') && event.repeat) {
      event.preventDefault(); // a held key must not open the menu, and so not run a command from it
    } else if (!open && (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown')) {
      event.preventDefault();
      openMenu('keyboard', 'first');
    } else if (!open && event.key === 'ArrowUp') {
      event.preventDefault();
      openMenu('keyboard', 'last');
    } else if (open && event.key === 'Escape') {
      event.preventDefault();
      close(true);
    }
  };

  const onButtonClick = (event: MouseEvent<HTMLButtonElement>): void => {
    if (open) {
      close(true);
    } else if (event.detail === 0) {
      openMenu('keyboard', 'first'); // not from a pointer: assistive technology, or a script
    } else {
      openMenu('pointer', null);
    }
  };

  return (
    <>
      <div ref={boxRef} className="bp-zoom-readout" data-testid="zoom-readout">
        <ZoomField runtime={runtime} os={os} />
        <button
          ref={buttonRef}
          type="button"
          aria-label={zoomMenuButtonName(zoom)}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? popup.rootId : undefined}
          className="bp-app-bar-button bp-zoom-menu-button"
          data-testid="zoom-menu-button"
          onClick={onButtonClick}
          onKeyDown={onButtonKeyDown}
          onKeyUp={(event) => {
            if (event.key === ' ') {
              event.preventDefault(); // Firefox clicks on the key's release
            }
          }}
        >
          <Icon id="chevron-down" size="sm" />
        </button>
      </div>
      {popup.panels}
    </>
  );
}
