// The in-app menu behind the app-bar button on Windows, Linux and the web (docs/ui/app-menu.md, issue #11 slice 11b).
// It renders what `resolveMenu` returns and runs commands only through `runCommand`.
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { readCommandState, runCommand, type CommandState } from '../commands/app-commands';
import { ariaKeyshortcuts, formatKeys } from '../commands/shortcuts';
import type { DocumentRuntime } from '../document/runtime';
import { MENU_BUTTON_LABEL } from '../document/strings';
import { Icon } from '../icons';
import type { OsId } from '../shell/platform';
import { DISPLAY_ONLY_HINTS, GRACE_MS } from './menu-constants';
import { MENU_BAR, resolveMenu, type MenuNode } from './menu-spec';
import { inCone, placeRoot, placeSubmenu, TYPEAHEAD_MS, typeaheadMatch, type Box, type Point } from './menu-geometry';

/** Moving the pointer over rows takes this long to open or close a submenu; the CSS token has the same value. */
const DEFAULT_OPEN_DELAY_MS = 150;
/** `--bp-duration-menu-open-delay`, read when the menu opens (a script has to wait for it, CSS can't). */
function openDelayMs(): number {
  if (typeof document === 'undefined') {
    return DEFAULT_OPEN_DELAY_MS;
  }
  const value = getComputedStyle(document.documentElement).getPropertyValue('--bp-duration-menu-open-delay').trim();
  const ms = value.endsWith('ms') ? Number.parseFloat(value) : Number.NaN;
  return Number.isFinite(ms) ? ms : DEFAULT_OPEN_DELAY_MS;
}

type Row = Extract<MenuNode, { kind: 'item' | 'submenu' }>;
const isRow = (node: MenuNode): node is Row => node.kind === 'item' || node.kind === 'submenu';
const rowsOf = (items: readonly MenuNode[]): Row[] => items.filter(isRow);

interface PanelModel {
  /** `root`, or the submenu's id. */
  id: string;
  label: string;
  items: readonly MenuNode[];
  depth: number;
  /** The row in the parent panel that opens this one. */
  parentRow: string | null;
  parentPanel: string | null;
}

const ROOT = 'root';

function sameState(a: CommandState, b: CommandState): boolean {
  return (Object.keys(a) as (keyof CommandState)[]).every((key) => a[key] === b[key]);
}

const boxOf = (element: Element): Box => {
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
  const baseId = useId();
  const [open, setOpenState] = useState(false);
  const [openPath, setOpenPath] = useState<readonly string[]>([]);
  const [active, setActive] = useState<{ depth: number; key: string } | null>(null);
  const [state, setState] = useState(() => readCommandState(runtime));
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelEls = useRef(new Map<string, HTMLElement>());
  const rowEls = useRef(new Map<string, HTMLElement>());
  const openRef = useRef(false);
  const pathRef = useRef<readonly string[]>([]);
  useLayoutEffect(() => {
    pathRef.current = openPath;
  }, [openPath]);
  const openedBy = useRef<'keyboard' | 'pointer'>('pointer');
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const grace = useRef<{ timer: ReturnType<typeof setTimeout>; depth: number; row: Row } | null>(null);
  const apex = useRef<Point | null>(null);
  const press = useRef<string | null>(null);
  const typed = useRef({ text: '', at: 0 });
  const delay = useRef(DEFAULT_OPEN_DELAY_MS);
  const stopSwallowing = useRef<(() => void) | null>(null);

  // Always the "other" structure: macOS's own menu is native (11c), and a Mac browser shows this one with Mac keys.
  const tree = useMemo(() => resolveMenu(MENU_BAR, os, state, { group: 'other', desktop }), [os, state, desktop]);

  const panels = useMemo(() => {
    const list: PanelModel[] = [
      { id: ROOT, label: MENU_BUTTON_LABEL, items: tree, depth: 0, parentRow: null, parentPanel: null },
    ];
    let items: readonly MenuNode[] = tree;
    let parent = ROOT;
    for (const id of openPath) {
      const node = items.find((n): n is Extract<MenuNode, { kind: 'submenu' }> => n.kind === 'submenu' && n.id === id);
      if (node === undefined) {
        break;
      }
      list.push({ id, label: node.label, items: node.items, depth: list.length, parentRow: id, parentPanel: parent });
      items = node.items;
      parent = id;
    }
    return list;
  }, [tree, openPath]);

  const setOpen = useCallback(
    (next: boolean) => {
      if (openRef.current !== next) {
        openRef.current = next;
        setOpenState(next);
        onOpenChange?.(next);
      }
    },
    [onOpenChange],
  );

  const clearTimers = useCallback(() => {
    clearTimeout(hoverTimer.current);
    if (grace.current !== null) {
      clearTimeout(grace.current.timer);
      grace.current = null;
    }
  }, []);

  /** Closes everything. `focus` is where focus goes first: the button, the canvas area, or nowhere. */
  const close = useCallback(
    (focus: 'button' | 'main' | 'none') => {
      clearTimers();
      if (focus === 'button') {
        buttonRef.current?.focus();
      } else if (focus === 'main') {
        document.querySelector<HTMLElement>('main')?.focus();
      }
      setOpen(false);
      setOpenPath([]);
      setActive(null);
    },
    [clearTimers, setOpen],
  );

  const openMenu = useCallback(
    (by: 'keyboard' | 'pointer', start: 'first' | 'last' | null) => {
      const fresh = readCommandState(runtime);
      setState(fresh);
      openedBy.current = by;
      delay.current = openDelayMs();
      const rows = rowsOf(resolveMenu(MENU_BAR, os, fresh, { group: 'other', desktop }));
      const row = start === 'last' ? rows[rows.length - 1] : rows[0];
      setOpenPath([]);
      setActive(start === null || row === undefined ? null : { depth: 0, key: row.id });
      setOpen(true);
    },
    [runtime, os, desktop, setOpen],
  );

  // The state is read when the menu opens, and the editor is subscribed to only while it is open (ADR 0017 section 2).
  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const refresh = (): void =>
      setState((previous) => {
        const next = readCommandState(runtime);
        return sameState(previous, next) ? previous : next;
      });
    refresh();
    const stops = [
      runtime.editor.subscribe(refresh),
      runtime.session.subscribe(refresh),
      runtime.dialogs.subscribe(refresh),
    ];
    return () => stops.forEach((stop) => stop());
  }, [open, runtime]);

  // A dialog that opens while the menu is open: close without moving focus.
  useEffect(() => {
    if (open && state.dialogOpen) {
      close('none');
    }
  }, [open, state.dialogOpen, close]);

  // Ways the menu closes by itself, and the dismissing pointerdown, which is consumed.
  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const inMenu = (target: EventTarget | null): boolean =>
      target instanceof Element &&
      (target.closest('[data-bp-menu-panel]') !== null || buttonRef.current?.contains(target) === true);
    const dismiss = (restoreFocus: boolean) => (): void => {
      const inside = [...panelEls.current.values()].some((panel) => panel.contains(document.activeElement));
      close(restoreFocus && inside ? 'button' : 'none');
    };
    const onPointerDown = (event: globalThis.PointerEvent): void => {
      if (inMenu(event.target)) {
        return;
      }
      // Swallow the whole click: the user clicks again once the menu is gone (native menus do the same).
      event.preventDefault();
      event.stopPropagation();
      if (event.button !== 0) {
        dismiss(true)(); // a right-click makes no click event, so there is nothing to swallow
        return;
      }
      const swallowClick = (click: Event): void => {
        stop();
        if ((click as globalThis.MouseEvent).detail === 0) {
          return; // a keyboard or script click is not the end of this pointer gesture
        }
        click.preventDefault();
        click.stopPropagation();
      };
      const stop = (): void => {
        window.removeEventListener('click', swallowClick, true);
        window.removeEventListener('pointerdown', stop, true);
        stopSwallowing.current = null;
      };
      stopSwallowing.current?.();
      stopSwallowing.current = stop;
      window.addEventListener('click', swallowClick, true);
      window.addEventListener('pointerdown', stop, true);
      dismiss(true)();
    };
    const onHidden = (): void => {
      if (document.visibilityState === 'hidden') {
        dismiss(false)();
      }
    };
    const onBlur = dismiss(false);
    const onResize = dismiss(true);
    const onPointerUp = (): void => {
      setTimeout(() => {
        press.current = null;
      });
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onResize);
    window.addEventListener('pagehide', onBlur);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pagehide', onBlur);
      document.removeEventListener('visibilitychange', onHidden);
    };
  }, [open, close]);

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
        if (!openRef.current && !event.repeat) {
          openMenu('keyboard', 'first');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [runtime, openMenu]);

  useEffect(
    () => () => {
      clearTimers();
      stopSwallowing.current?.();
    },
    [clearTimers],
  );

  // Focus follows the active row. With none (pointer-open), the root panel itself has it.
  useEffect(() => {
    if (!open) {
      return;
    }
    if (active === null) {
      const inside = [...panelEls.current.values()].some((panel) => panel.contains(document.activeElement));
      if (!inside) {
        panelEls.current.get(ROOT)?.focus({ preventScroll: true });
      }
      return;
    }
    const row = rowEls.current.get(active.key);
    if (row !== undefined) {
      if (document.activeElement !== row) {
        row.focus({ preventScroll: true });
      }
      row.scrollIntoView?.({ block: 'nearest' });
    }
  }, [open, active]);

  // ---- Opening and closing submenus --------------------------------------------------------------------------------

  // A click or a key settles what is open, so a hover still waiting on its timer is void: left running, it would reopen a
  // submenu that Escape has just closed.
  const openSubmenu = (depth: number, row: Row, focusFirst: boolean): void => {
    if (row.kind !== 'submenu') {
      return;
    }
    clearTimers();
    setOpenPath([...pathRef.current.slice(0, depth), row.id]);
    const first = rowsOf(row.items)[0];
    setActive(focusFirst && first !== undefined ? { depth: depth + 1, key: first.id } : { depth, key: row.id });
  };

  /** Closes the panels from `depth` on and puts focus on the row that opened the first of them. */
  const closeFrom = (depth: number): void => {
    clearTimers();
    const parentRow = pathRef.current[depth - 1];
    setOpenPath(pathRef.current.slice(0, depth - 1));
    if (parentRow !== undefined) {
      setActive({ depth: depth - 1, key: parentRow });
    }
  };

  const activate = (depth: number, row: Row, keyboard: boolean): void => {
    if (row.kind === 'submenu') {
      openSubmenu(depth, row, keyboard);
      return;
    }
    if (!row.enabled) {
      return; // does nothing and does not close the menu
    }
    // Focus first, so a dialog that the command opens remembers an element that still exists; then run, synchronously,
    // so a file picker still has the click's user activation.
    const target = openedBy.current === 'keyboard' ? buttonRef.current : document.querySelector<HTMLElement>('main');
    target?.focus();
    runCommand(row.id, runtime);
    close('none');
  };

  // ---- Pointer -----------------------------------------------------------------------------------------------------

  const switchTo = (depth: number, row: Row): void => {
    clearTimeout(hoverTimer.current);
    const openHere = pathRef.current[depth];
    if (row.kind === 'submenu') {
      if (openHere === row.id) {
        if (pathRef.current.length > depth + 1) {
          hoverTimer.current = setTimeout(() => setOpenPath((p) => p.slice(0, depth + 1)), delay.current);
        }
        return;
      }
      hoverTimer.current = setTimeout(() => setOpenPath((p) => [...p.slice(0, depth), row.id]), delay.current);
    } else if (pathRef.current.length > depth) {
      hoverTimer.current = setTimeout(() => setOpenPath((p) => p.slice(0, depth)), delay.current);
    }
  };

  /** The pointer is heading from the open submenu's parent row to that submenu: ignore the rows it crosses. */
  const inSafeTriangle = (depth: number, at: Point): boolean => {
    const submenuId = pathRef.current[depth];
    const submenu = submenuId === undefined ? undefined : panelEls.current.get(submenuId);
    const parent = panelEls.current.get(depth === 0 ? ROOT : (pathRef.current[depth - 1] as string));
    if (submenu === undefined || parent === undefined || apex.current === null) {
      return false;
    }
    const box = boxOf(submenu);
    const near = box.left >= boxOf(parent).left ? box.left : box.right;
    return inCone(at, apex.current, { x: near, y: box.top }, { x: near, y: box.bottom });
  };

  const hover = (depth: number, row: Row, event: PointerEvent<HTMLElement>): void => {
    if (event.pointerType === 'touch') {
      return; // a tap is a click
    }
    const here = { x: event.clientX, y: event.clientY };
    const deeperOpen = pathRef.current[depth] !== undefined && pathRef.current[depth] !== row.id;
    if (deeperOpen && inSafeTriangle(depth, here)) {
      if (grace.current !== null) {
        clearTimeout(grace.current.timer);
      }
      grace.current = {
        depth,
        row,
        timer: setTimeout(() => {
          grace.current = null;
          setActive({ depth, key: row.id });
          switchTo(depth, row);
        }, GRACE_MS),
      };
      return;
    }
    if (grace.current !== null) {
      clearTimeout(grace.current.timer);
      grace.current = null;
    }
    setActive({ depth, key: row.id });
    switchTo(depth, row);
  };

  const move = (depth: number, row: Row, event: PointerEvent<HTMLElement>): void => {
    const here = { x: event.clientX, y: event.clientY };
    if (row.id === pathRef.current[depth]) {
      apex.current = here; // the parent row of the open submenu: where the pointer set off from
    }
    const pending = grace.current;
    if (pending !== null && pending.depth === depth) {
      clearTimeout(pending.timer);
      if (inSafeTriangle(depth, here)) {
        pending.timer = setTimeout(() => {
          grace.current = null;
          setActive({ depth, key: pending.row.id });
          switchTo(depth, pending.row);
        }, GRACE_MS);
      } else {
        grace.current = null;
        setActive({ depth, key: row.id });
        switchTo(depth, row);
      }
    }
  };

  const leave = (depth: number, row: Row, event: PointerEvent<HTMLElement>): void => {
    if (event.pointerType === 'touch' || row.kind === 'submenu') {
      return;
    }
    // Leaf rows lose their highlight when the pointer goes; focus stays in the panel for the keyboard.
    setActive((current) => (current?.key === row.id ? null : current));
    panelEls.current.get(depth === 0 ? ROOT : (pathRef.current[depth - 1] as string))?.focus({ preventScroll: true });
  };

  const showFullLabel = (event: { currentTarget: HTMLElement }, label: string): void => {
    const cell = event.currentTarget.querySelector<HTMLElement>('.bp-menu-label');
    if (cell !== null && cell.scrollWidth > cell.clientWidth) {
      cell.title = label;
    }
  };

  // ---- Keyboard ----------------------------------------------------------------------------------------------------

  const onPanelKeyDown = (event: KeyboardEvent<HTMLElement>, panel: PanelModel): void => {
    const rows = rowsOf(panel.items);
    const { depth } = panel;
    const current = active?.depth === depth ? rows.findIndex((row) => row.id === active.key) : -1;
    const go = (index: number): void => {
      clearTimers();
      setActive({ depth, key: (rows[index] as Row).id });
    };
    const handled = (): void => event.preventDefault();
    const innermost = pathRef.current.length;
    if (event.key === 'Tab') {
      close('button'); // not prevented: the browser carries on from the button
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey) {
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        handled();
        go(current < 0 ? 0 : (current + 1) % rows.length);
        return;
      case 'ArrowUp':
        handled();
        go(current < 0 ? rows.length - 1 : (current - 1 + rows.length) % rows.length);
        return;
      case 'Home':
        handled();
        go(0);
        return;
      case 'End':
        handled();
        go(rows.length - 1);
        return;
      case 'ArrowRight': {
        handled();
        const row = rows[current];
        if (row?.kind === 'submenu') {
          openSubmenu(depth, row, true);
        }
        return;
      }
      case 'ArrowLeft':
        handled();
        if (depth > 0) {
          closeFrom(depth);
        }
        return;
      case 'Escape':
        handled();
        if (innermost > 0) {
          closeFrom(innermost);
        } else {
          close('button');
        }
        return;
      case 'Enter':
      case ' ': {
        const row = rows[current];
        if (event.repeat) {
          handled(); // one command per key press: a held key does nothing
          return;
        }
        if (event.key === ' ' && typed.current.text !== '' && Date.now() - typed.current.at < TYPEAHEAD_MS) {
          break; // part of a typed prefix
        }
        handled();
        if (row !== undefined) {
          activate(depth, row, true);
        }
        return;
      }
      default:
    }
    if (event.key.length === 1) {
      handled();
      const now = Date.now();
      const extended = typed.current.text !== '' && now - typed.current.at < TYPEAHEAD_MS;
      typed.current = { text: (extended ? typed.current.text : '') + event.key, at: now };
      const index = typeaheadMatch(
        rows.map((row) => row.label),
        current,
        typed.current.text,
        extended,
      );
      if (index >= 0) {
        go(index);
      }
    }
  };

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
      close('button');
    }
  };

  const onButtonClick = (event: MouseEvent<HTMLButtonElement>): void => {
    if (open) {
      close('button');
    } else if (event.detail === 0) {
      openMenu('keyboard', 'first'); // not from a pointer: assistive technology, or a script
    } else {
      openMenu('pointer', null);
    }
  };

  const rootId = `${baseId}-menu`;
  const panelDomId = (id: string): string => `${rootId}-${id}`;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={MENU_BUTTON_LABEL}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={panelDomId(ROOT)}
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
      {open &&
        createPortal(
          panels.map((panel) => (
            <MenuPanel
              key={panel.id}
              panel={panel}
              domId={panelDomId(panel.id)}
              os={os}
              desktop={desktop}
              active={active}
              openPath={openPath}
              panelEls={panelEls}
              rowEls={rowEls}
              buttonRef={buttonRef}
              panelDomId={panelDomId}
              onKeyDown={onPanelKeyDown}
              onEnter={hover}
              onMove={move}
              onLeave={leave}
              onFullLabel={showFullLabel}
              onFocusRow={(depth, row) =>
                setActive((current) => (current?.key === row.id ? current : { depth, key: row.id }))
              }
              onPress={(key) => {
                press.current = key;
              }}
              onRelease={(depth, row) => {
                // Pressed on one row and released on another: that is the one to run.
                if (press.current !== null && press.current !== row.id && row.kind === 'item') {
                  press.current = null;
                  activate(depth, row, false);
                }
              }}
              onClick={(depth, row) => {
                if (row.kind === 'submenu') {
                  openSubmenu(depth, row, false); // a click never closes a submenu
                } else {
                  activate(depth, row, false);
                }
              }}
            />
          )),
          document.body,
        )}
    </>
  );
}

interface MenuPanelProps {
  panel: PanelModel;
  domId: string;
  os: OsId;
  desktop: boolean;
  active: { depth: number; key: string } | null;
  openPath: readonly string[];
  panelEls: { readonly current: Map<string, HTMLElement> };
  rowEls: { readonly current: Map<string, HTMLElement> };
  buttonRef: { readonly current: HTMLElement | null };
  panelDomId: (id: string) => string;
  onKeyDown: (event: KeyboardEvent<HTMLElement>, panel: PanelModel) => void;
  onEnter: (depth: number, row: Row, event: PointerEvent<HTMLElement>) => void;
  onMove: (depth: number, row: Row, event: PointerEvent<HTMLElement>) => void;
  onLeave: (depth: number, row: Row, event: PointerEvent<HTMLElement>) => void;
  onFullLabel: (event: { currentTarget: HTMLElement }, label: string) => void;
  onFocusRow: (depth: number, row: Row) => void;
  onPress: (key: string) => void;
  onRelease: (depth: number, row: Row) => void;
  onClick: (depth: number, row: Row) => void;
}

function MenuPanel(props: MenuPanelProps) {
  const { panel, domId, os, desktop, active, openPath, panelEls, rowEls, buttonRef } = props;
  const ref = useRef<HTMLDivElement>(null);
  const checkable = panel.items.some((node) => node.kind === 'item' && node.checked !== null);

  // Placed once, before it is painted, from the parent's real position and its own size.
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) {
      return;
    }
    element.style.maxHeight = '';
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const size = { width: element.offsetWidth, height: element.offsetHeight };
    const parent = panel.parentPanel === null ? undefined : panelEls.current.get(panel.parentPanel);
    const row = panel.parentRow === null ? undefined : rowEls.current.get(panel.parentRow);
    const placement =
      parent !== undefined && row !== undefined
        ? placeSubmenu(boxOf(parent), row.getBoundingClientRect().top, size, viewport)
        : placeRoot(
            buttonRef.current === null ? { left: 8, top: 0, right: 48, bottom: 40 } : boxOf(buttonRef.current),
            size,
            viewport,
          );
    element.style.left = `${placement.left}px`;
    element.style.top = `${placement.top}px`;
    element.style.maxHeight = `${placement.maxHeight}px`;
    // A panel is placed when it appears; the menu closes on resize and the dependencies below are fixed for a panel's life.
  }, [panel.parentPanel, panel.parentRow, panelEls, rowEls, buttonRef]);

  return (
    <div
      ref={(element) => {
        ref.current = element;
        if (element === null) {
          panelEls.current.delete(panel.id);
        } else {
          panelEls.current.set(panel.id, element);
        }
      }}
      id={domId}
      role="menu"
      aria-orientation="vertical"
      aria-label={panel.label}
      tabIndex={-1}
      className="bp-menu-panel"
      data-bp-menu-panel=""
      data-checkable={checkable ? 'true' : undefined}
      data-testid={`app-menu-panel-${panel.id}`}
      onKeyDown={(event) => props.onKeyDown(event, panel)}
    >
      {panel.items.map((node, index) => {
        if (node.kind === 'separator') {
          return <div key={`separator-${index}`} role="separator" className="bp-menu-separator" />;
        }
        if (node.kind === 'system') {
          return null; // macOS items, which this menu never has
        }
        const isActive = active?.depth === panel.depth && active.key === node.id;
        const submenu = node.kind === 'submenu';
        const keys = node.kind === 'item' ? node.keys : null;
        const hint = node.kind === 'item' && os !== 'mac' && desktop ? DISPLAY_ONLY_HINTS[node.id] : undefined;
        const shortcut = keys !== null ? formatKeys(keys, os) : hint;
        const disabled = node.kind === 'item' && !node.enabled;
        const checked = node.kind === 'item' ? node.checked : null;
        return (
          <div
            key={node.id}
            ref={(element) => {
              if (element === null) {
                rowEls.current.delete(node.id);
              } else {
                rowEls.current.set(node.id, element);
              }
            }}
            role={checked === null ? 'menuitem' : 'menuitemcheckbox'}
            tabIndex={isActive ? 0 : -1}
            aria-disabled={disabled ? 'true' : undefined}
            aria-checked={checked ?? undefined}
            aria-keyshortcuts={keys !== null ? ariaKeyshortcuts(keys, os) : undefined}
            aria-haspopup={submenu ? 'menu' : undefined}
            aria-expanded={submenu ? openPath[panel.depth] === node.id : undefined}
            aria-controls={submenu && openPath[panel.depth] === node.id ? props.panelDomId(node.id) : undefined}
            className="bp-menu-row"
            data-testid={`app-menu-item-${node.id}`}
            data-active={isActive ? 'true' : undefined}
            data-open={submenu && openPath[panel.depth] === node.id ? 'true' : undefined}
            data-leaf={submenu ? undefined : 'true'}
            onPointerEnter={(event) => {
              props.onEnter(panel.depth, node, event);
              props.onFullLabel(event, node.label);
            }}
            onPointerMove={(event) => props.onMove(panel.depth, node, event)}
            onPointerLeave={(event) => props.onLeave(panel.depth, node, event)}
            onPointerDown={(event) => {
              if (event.button === 0) {
                props.onPress(node.id);
              }
            }}
            onPointerUp={() => props.onRelease(panel.depth, node)}
            onFocus={(event) => {
              props.onFocusRow(panel.depth, node);
              props.onFullLabel(event, node.label);
            }}
            onClick={() => props.onClick(panel.depth, node)}
          >
            {checkable && (
              <span className="bp-menu-check" aria-hidden="true">
                {checked === true && <Icon id="check" size="sm" />}
              </span>
            )}
            <span className="bp-menu-label">{node.label}</span>
            <span className="bp-menu-shortcut" aria-hidden="true">
              {shortcut}
            </span>
            <span className="bp-menu-arrow" aria-hidden="true">
              {submenu && <Icon id="chevron-right" size="sm" />}
            </span>
          </div>
        );
      })}
    </div>
  );
}
