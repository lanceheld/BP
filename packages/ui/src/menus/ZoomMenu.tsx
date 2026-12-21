// The zoom dropdown on the app bar's readout (docs/ui/canvas-navigation.md section 6, issue #14 slice 14c): a menu button
// that opens one panel of zoom commands and preset levels. The panel and its behaviour are `useMenuPopup`, as for the
// hamburger and the context menu.
import { useCallback, useEffect, useRef, useSyncExternalStore, type KeyboardEvent, type MouseEvent } from 'react';
import { formatZoom } from '../canvas/zoom';
import type { DocumentRuntime } from '../document/runtime';
import { ZOOM_MENU_LABEL } from '../document/strings';
import { Icon } from '../icons';
import type { OsId } from '../shell/platform';
import { placeRoot, type Size } from './menu-geometry';
import { useMenuPopup, type MenuOpener } from './menu-popup';
import { ZOOM_MENU } from './menu-spec';

export interface ZoomMenuProps {
  runtime: DocumentRuntime;
  /** The OS whose key labels are shown. */
  os: OsId;
  /** The desktop app, or the web build. */
  desktop: boolean;
  /** Called synchronously when the menu opens or closes, so a key listener can read it at once. */
  onOpenChange?: (open: boolean) => void;
}

/** The readout button and, while it is open, the panel. */
export function ZoomMenu({ runtime, os, desktop, onOpenChange }: ZoomMenuProps) {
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
          const button = buttonRef.current?.getBoundingClientRect();
          const bar = buttonRef.current?.closest('header')?.getBoundingClientRect();
          return placeRoot(
            button === undefined
              ? { left: 0, top: 0, right: 76, bottom: 40 }
              : { left: button.left, top: button.top, right: button.right, bottom: bar?.bottom ?? button.bottom },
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
      <button
        ref={buttonRef}
        type="button"
        aria-label={`Zoom, ${zoom}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? popup.rootId : undefined}
        className="bp-app-bar-button bp-zoom-readout"
        data-testid="zoom-readout"
        onClick={onButtonClick}
        onKeyDown={onButtonKeyDown}
        onKeyUp={(event) => {
          if (event.key === ' ') {
            event.preventDefault(); // Firefox clicks on the key's release
          }
        }}
      >
        <span>{zoom}</span>
        <Icon id="chevron-down" size="sm" />
      </button>
      {popup.panels}
    </>
  );
}
