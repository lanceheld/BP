// The in-app menu behind the app-bar button on Windows, Linux and the web (docs/ui/app-menu.md, issue #11 slice 11b).
// The button, F10 and the menu bar's tree are here; the panels and their behaviour are `useMenuPopup` (ADR 0019 §2).
import { useCallback, useEffect, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import type { DocumentRuntime } from '../document/runtime';
import { MENU_BUTTON_LABEL } from '../document/strings';
import { Icon } from '../icons';
import type { OsId } from '../shell/platform';
import { MENU_BAR } from './menu-spec';
import { placeRoot, type Size } from './menu-geometry';
import { useMenuPopup, type MenuOpener } from './menu-popup';

const boxOf = (element: Element) => {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return { left, top, right, bottom };
};

export interface AppMenuProps {
  runtime: DocumentRuntime;
  /** The OS whose key labels are shown. A browser on a Mac shows Mac keys. */
  os: OsId;
  /** The desktop app, or the web build (which has no Exit). */
  desktop: boolean;
  /** Called synchronously when the menu opens or closes, so a key listener can read it at once. */
  onOpenChange?: (open: boolean) => void;
}

/** The app-bar button and, while it is open, the panels. Not rendered on the macOS desktop app (native menu bar, 11c). */
export function AppMenu({ runtime, os, desktop, onOpenChange }: AppMenuProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popup = useMenuPopup({
    runtime,
    os,
    // Always the "other" structure: macOS's own menu is native (11c), and a Mac browser shows this one with Mac keys.
    host: { group: 'other', desktop },
    label: MENU_BUTTON_LABEL,
    testId: 'app-menu',
    focusTarget: (reason, openedBy) =>
      reason === 'command' && openedBy === 'pointer' ? document.querySelector<HTMLElement>('main') : buttonRef.current,
    owns: (target) => buttonRef.current?.contains(target) === true,
    ...(onOpenChange && { onOpenChange }),
  });
  const { open, isOpen, show, close } = popup;

  const openMenu = useCallback(
    (by: MenuOpener, start: 'first' | 'last' | null) =>
      show({
        entries: MENU_BAR,
        by,
        start,
        place: (size: Size, viewport: Size) =>
          placeRoot(
            buttonRef.current === null ? { left: 8, top: 0, right: 48, bottom: 40 } : boxOf(buttonRef.current),
            size,
            viewport,
          ),
      }),
    [show],
  );

  // F10 anywhere opens the menu on its first row (a Windows habit). A bare Alt does not: it is a canvas modifier.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (
        event.key === 'F10' &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        !event.metaKey &&
        runtime.dialogs.getState() === null
      ) {
        event.preventDefault(); // also on repeat and while open, so the browser or WebView never acts on it
        if (!isOpen() && !event.repeat) {
          openMenu('keyboard', 'first');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [runtime, openMenu, isOpen]);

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
        aria-label={MENU_BUTTON_LABEL}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={popup.rootId}
        title={MENU_BUTTON_LABEL}
        className="bp-app-menu-button"
        data-testid="app-menu-button"
        onClick={onButtonClick}
        onKeyDown={onButtonKeyDown}
        onKeyUp={(event) => {
          if (event.key === ' ') {
            event.preventDefault(); // Firefox clicks on the key's release
          }
        }}
      >
        <Icon id="cmd-menu" />
      </button>
      {popup.panels}
    </>
  );
}
