// The in-app menu engine (docs/ui/app-menu.md, ADR 0019 §2): open state, submenus, timers, pointer, keyboard and
// dismissal, and the panels. It renders what `resolveMenu` returns and runs commands only through `runMenuItem`. Two
// owners use it: the hamburger (`AppMenu`, slice 11b) and the canvas context menu (`CanvasContextMenu`, slice 11d).
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { RecentFile } from '@bp/platform';
import {
  readCommandState,
  RECENT_NONE_ID,
  recentPosition,
  runMenuItem,
  sameState,
  type AppCommandId,
} from '../commands/app-commands';
import { ariaKeyshortcuts, formatKeys } from '../commands/shortcuts';
import type { DocumentRuntime } from '../document/runtime';
import { RECENT } from '../document/strings';
import { Icon } from '../icons';
import type { OsId } from '../shell/platform';
import { DISPLAY_ONLY_HINTS, GRACE_MS } from './menu-constants';
import { resolveMenu, type MenuEntry, type MenuHost, type MenuNode } from './menu-spec';
import { recentTitle } from './recent-labels';
import {
  inCone,
  placeSubmenu,
  TYPEAHEAD_MS,
  typeaheadMatch,
  type Box,
  type Placement,
  type Point,
  type Size,
} from './menu-geometry';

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

const boxOf = (element: Element): Box => {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return { left, top, right, bottom };
};

export type MenuOpener = 'keyboard' | 'pointer';

export interface MenuPopupOptions {
  runtime: DocumentRuntime;
  /** The OS whose key labels are shown. A browser on a Mac shows Mac keys. */
  os: OsId;
  /** Passed to `resolveMenu`. */
  host: MenuHost;
  /** The root panel's `aria-label`. */
  label: string;
  /** `${testId}-panel-root`, `${testId}-item-edit.delete`. */
  testId: 'app-menu' | 'context-menu' | 'zoom-menu';
  /** The root panel's `data-testid`, where it isn't `${testId}-panel-root`. */
  rootTestId?: string;
  /** The role of a row that has a check: `menuitemcheckbox` (default), or `menuitemradio` for a choice of one. */
  checkRole?: 'menuitemcheckbox' | 'menuitemradio';
  /** Where focus goes when the menu closes by itself, and before a command runs. */
  focusTarget(reason: 'dismiss' | 'command', openedBy: MenuOpener): HTMLElement | null;
  /** A press here isn't outside the menu: the hamburger's button. */
  owns?(target: Element): boolean;
  /** Called synchronously when the menu opens or closes, so a key listener can read it at once. */
  onOpenChange?(open: boolean): void;
}

export interface MenuRequest {
  /** Fixed while open; only labels and `enabled` change. */
  entries: readonly MenuEntry[];
  by: MenuOpener;
  /** The row focused at once, or none (pointer-open: the panel itself has focus). */
  start: 'first' | 'last' | null;
  /** Where the root panel goes. Called once, before paint. */
  place(size: Size, viewport: Size): Placement;
}

export interface MenuPopup {
  open: boolean;
  /** The root panel's DOM id (`aria-controls`). */
  rootId: string;
  /** Whether it is open now, also between a change and the render that shows it. */
  isOpen(): boolean;
  show(request: MenuRequest): void;
  /** Closes everything. With `restoreFocus`, focus goes to `focusTarget('dismiss', …)` first. */
  close(restoreFocus: boolean): void;
  /** The portal, or null. */
  panels: ReactNode;
}

const NO_ENTRIES: readonly MenuEntry[] = [];

/**
 * The menu's behaviour. A hook in an owner that stays mounted, not a component that mounts on open: swallowing the
 * click that dismissed the menu outlives the menu (ADR 0019 §2).
 */
export function useMenuPopup(options: MenuPopupOptions): MenuPopup {
  const { runtime, os, host, label, testId } = options;
  const group = host.group;
  const desktop = host.desktop ?? true;
  const baseId = useId();
  const [open, setOpenState] = useState(false);
  const [entries, setEntries] = useState<readonly MenuEntry[]>(NO_ENTRIES);
  // Each opening remounts the panels, so that the root is placed again.
  const [generation, setGeneration] = useState(0);
  const [openPath, setOpenPath] = useState<readonly string[]>([]);
  const [active, setActive] = useState<{ depth: number; key: string } | null>(null);
  const [state, setState] = useState(() => readCommandState(runtime));
  const panelEls = useRef(new Map<string, HTMLElement>());
  const rowEls = useRef(new Map<string, HTMLElement>());
  const placeRef = useRef<MenuRequest['place'] | null>(null);
  const openRef = useRef(false);
  const pathRef = useRef<readonly string[]>([]);
  useLayoutEffect(() => {
    pathRef.current = openPath;
  }, [openPath]);
  // The callbacks may be new functions on every render; the listeners read the latest ones.
  const callbacks = useRef(options);
  useLayoutEffect(() => {
    callbacks.current = options;
  });
  const openedBy = useRef<MenuOpener>('pointer');
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const grace = useRef<{ timer: ReturnType<typeof setTimeout>; depth: number; row: Row } | null>(null);
  const apex = useRef<Point | null>(null);
  const press = useRef<string | null>(null);
  const typed = useRef({ text: '', at: 0 });
  const delay = useRef(DEFAULT_OPEN_DELAY_MS);
  const stopSwallowing = useRef<(() => void) | null>(null);

  const tree = useMemo(
    () => resolveMenu(entries, os, state, { ...(group && { group }), desktop }),
    [entries, os, state, group, desktop],
  );

  const panels = useMemo(() => {
    const list: PanelModel[] = [{ id: ROOT, label, items: tree, depth: 0, parentRow: null, parentPanel: null }];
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
  }, [tree, openPath, label]);

  const setOpen = useCallback((next: boolean) => {
    if (openRef.current !== next) {
      openRef.current = next;
      setOpenState(next);
      callbacks.current.onOpenChange?.(next);
    }
  }, []);

  const clearTimers = useCallback(() => {
    clearTimeout(hoverTimer.current);
    if (grace.current !== null) {
      clearTimeout(grace.current.timer);
      grace.current = null;
    }
  }, []);

  /** Closes everything. With `restoreFocus`, focus first goes where the owner says (the button, or the canvas area). */
  const close = useCallback(
    (restoreFocus: boolean) => {
      clearTimers();
      if (restoreFocus) {
        callbacks.current.focusTarget('dismiss', openedBy.current)?.focus();
      }
      setOpen(false);
      setOpenPath([]);
      setActive(null);
    },
    [clearTimers, setOpen],
  );

  const show = useCallback(
    ({ entries: next, by, start, place }: MenuRequest) => {
      const fresh = readCommandState(runtime);
      setState(fresh);
      setEntries(next);
      setGeneration((g) => g + 1);
      placeRef.current = place;
      openedBy.current = by;
      delay.current = openDelayMs();
      const rows = rowsOf(resolveMenu(next, os, fresh, { ...(group && { group }), desktop }));
      const row = start === 'last' ? rows[rows.length - 1] : rows[0];
      setOpenPath([]);
      setActive(start === null || row === undefined ? null : { depth: 0, key: row.id });
      setOpen(true);
    },
    [runtime, os, group, desktop, setOpen],
  );

  // The state is read when the menu opens, and the editor is subscribed to only while it is open (ADR 0017 section 2).
  useEffect(() => {
    if (!open) {
      return undefined;
    }
    // The recent files are kept as they were when the menu opened, so no row moves under the pointer and a click
    // opens the file whose name it showed (docs/ui/open-recent.md section 3).
    const refresh = (): void =>
      setState((previous) => {
        const next = { ...readCommandState(runtime), recent: previous.recent };
        return sameState(previous, next) ? previous : next;
      });
    refresh();
    const stops = [
      runtime.editor.subscribe(refresh),
      runtime.session.subscribe(refresh),
      runtime.dialogs.subscribe(refresh),
      runtime.leftPanel.subscribe(refresh),
      runtime.view.subscribe(refresh),
    ];
    return () => stops.forEach((stop) => stop());
  }, [open, runtime]);

  // A dialog that opens while the menu is open: close without moving focus.
  useEffect(() => {
    if (open && state.dialogOpen) {
      close(false);
    }
  }, [open, state.dialogOpen, close]);

  // Ways the menu closes by itself, and the dismissing pointerdown, which is consumed.
  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const inMenu = (target: EventTarget | null): boolean =>
      target instanceof Element &&
      (target.closest('[data-bp-menu-panel]') !== null || callbacks.current.owns?.(target) === true);
    const dismiss = (restoreFocus: boolean) => (): void => {
      const inside = [...panelEls.current.values()].some((panel) => panel.contains(document.activeElement));
      close(restoreFocus && inside);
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
    callbacks.current.focusTarget('command', openedBy.current)?.focus();
    runMenuItem(row.id, runtime, state.recent);
    close(false);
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

  const showFullLabel = (event: { currentTarget: HTMLElement }, text: string): void => {
    const cell = event.currentTarget.querySelector<HTMLElement>('.bp-menu-label');
    if (cell !== null && cell.scrollWidth > cell.clientWidth) {
      cell.title = text;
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
      close(true); // not prevented: the browser carries on from where focus went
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
          close(true);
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

  const panelDomId = (id: string): string => `${baseId}-menu-${id}`;
  const isOpen = useCallback(() => openRef.current, []);

  const portal = open
    ? createPortal(
        panels.map((panel) => (
          <MenuPanel
            key={`${generation}-${panel.id}`}
            panel={panel}
            domId={panelDomId(panel.id)}
            testId={testId}
            rootTestId={options.rootTestId}
            checkRole={options.checkRole ?? 'menuitemcheckbox'}
            os={os}
            desktop={desktop}
            emptyRecentHint={runtime.recent.supported ? undefined : RECENT.unsupportedHint}
            recent={state.recent}
            active={active}
            openPath={openPath}
            panelEls={panelEls}
            rowEls={rowEls}
            placeRoot={placeRef}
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
      )
    : null;

  return { open, rootId: panelDomId(ROOT), isOpen, show, close, panels: portal };
}

interface MenuPanelProps {
  panel: PanelModel;
  domId: string;
  testId: string;
  rootTestId: string | undefined;
  checkRole: 'menuitemcheckbox' | 'menuitemradio';
  os: OsId;
  desktop: boolean;
  /** The `title` of No Recent Files, where the browser can't reopen files (open-recent.md section 7). */
  emptyRecentHint: string | undefined;
  /** The recent files the rows were made from, for their tooltips: the full path on desktop (open-recent.md section 2). */
  recent: readonly RecentFile[];
  active: { depth: number; key: string } | null;
  openPath: readonly string[];
  panelEls: { readonly current: Map<string, HTMLElement> };
  rowEls: { readonly current: Map<string, HTMLElement> };
  placeRoot: { readonly current: MenuRequest['place'] | null };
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

/** One panel: the root or an open submenu. */
function MenuPanel(props: MenuPanelProps) {
  const { panel, domId, testId, rootTestId, checkRole, os, desktop, active, openPath, panelEls, rowEls, placeRoot } =
    props;
  const { emptyRecentHint, recent } = props;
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
        : (placeRoot.current?.(size, viewport) ?? { left: 0, top: 0, maxHeight: viewport.height });
    element.style.left = `${placement.left}px`;
    element.style.top = `${placement.top}px`;
    element.style.maxHeight = `${placement.maxHeight}px`;
    // A panel is placed when it appears; the menu closes on resize and the dependencies below are fixed for a panel's life.
  }, [panel.parentPanel, panel.parentRow, panelEls, rowEls, placeRoot]);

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
      data-testid={panel.id === ROOT && rootTestId !== undefined ? rootTestId : `${testId}-panel-${panel.id}`}
      onKeyDown={(event) => props.onKeyDown(event, panel)}
      // Our menu, not text: no browser menu on a right-click here (docs/ui/context-menus.md section 6).
      onContextMenu={(event) => event.preventDefault()}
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
        const hint =
          node.kind === 'item' && os !== 'mac' && desktop ? DISPLAY_ONLY_HINTS[node.id as AppCommandId] : undefined;
        const shortcut = keys !== null ? formatKeys(keys, os) : hint;
        const disabled = node.kind === 'item' && !node.enabled;
        const checked = node.kind === 'item' ? node.checked : null;
        const position = recentPosition(node.id);
        const recentEntry = position === null ? undefined : recent[position];
        const title =
          node.id === RECENT_NONE_ID ? emptyRecentHint : recentEntry ? recentTitle(recentEntry, os) : undefined;
        // A row with its own tooltip keeps it over the clipped label's.
        const fullLabel = (event: { currentTarget: HTMLElement }): void => {
          if (title === undefined) {
            props.onFullLabel(event, node.label);
          }
        };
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
            role={checked === null ? 'menuitem' : checkRole}
            tabIndex={isActive ? 0 : -1}
            aria-disabled={disabled ? 'true' : undefined}
            aria-checked={checked ?? undefined}
            aria-keyshortcuts={keys !== null ? ariaKeyshortcuts(keys, os) : undefined}
            aria-haspopup={submenu ? 'menu' : undefined}
            aria-expanded={submenu ? openPath[panel.depth] === node.id : undefined}
            aria-controls={submenu && openPath[panel.depth] === node.id ? props.panelDomId(node.id) : undefined}
            title={title}
            className="bp-menu-row"
            data-testid={`${testId}-item-${node.id}`}
            data-active={isActive ? 'true' : undefined}
            data-open={submenu && openPath[panel.depth] === node.id ? 'true' : undefined}
            data-leaf={submenu ? undefined : 'true'}
            onPointerEnter={(event) => {
              props.onEnter(panel.depth, node, event);
              fullLabel(event);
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
              fullLabel(event);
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
