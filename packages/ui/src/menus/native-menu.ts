// The macOS menu bar's side in the page (ADR 0018 §3, §5). No React: it subscribes to the editor, the session, the
// dialogs and the left panel (whose View items say Show or Hide, shell-layout.md section 11.8.4), keeps the platform's
// bar in step with `resolveMenu`, and turns a click into `runMenuItem`. The recent files store changes the Open Recent
// rows (ADR 0022 §6), whose ids are positions: a click on one is resolved against the lists the bar may be showing.
import type { MenuNode as PlatformMenuNode, PlatformMenuBar, RecentFile } from '@bp/platform';
import {
  APP_COMMANDS,
  commandLabel,
  isRecentItemId,
  readCommandState,
  recentPosition,
  runMenuItem,
  sameState,
  type AppCommandId,
  type CommandState,
} from '../commands/app-commands';
import { isTextEntry } from '../commands/shortcut-listener';
import type { DocumentRuntime } from '../document/runtime';
import { MENU_BAR, resolveMenu, type MenuNode } from './menu-spec';

/**
 * The items that a text field takes over while it has the focus: the system can't do them for us (only Cut, Copy and
 * Paste are system roles), so choosing one runs the browser's own editing command on the field (ADR 0018 §5).
 */
const TEXT_COMMANDS = {
  'edit.undo': 'undo',
  'edit.redo': 'redo',
  'edit.delete': 'delete',
  'edit.selectAll': 'selectAll',
} as const satisfies Partial<Record<AppCommandId, string>>;
type TextCommandId = keyof typeof TEXT_COMMANDS;

const isTextCommand = (id: string): id is TextCommandId => Object.hasOwn(TEXT_COMMANDS, id);
const isAppCommand = (id: string): id is AppCommandId => Object.hasOwn(APP_COMMANDS, id);

/**
 * Undo, Redo and Delete change the document, so they wait while a file command runs. A native file panel isn't a dialog
 * of ours, and on macOS it is a sheet that leaves the menu bar live: Cmd+Z there would otherwise undo the document
 * behind the panel (ADR 0018 §4). Keys on the canvas still reach the page's own listener.
 */
const WAITS_FOR_FILE_COMMAND: readonly string[] = ['edit.undo', 'edit.redo', 'edit.delete'];

function forBusy(nodes: MenuNode[]): MenuNode[] {
  return nodes.map((node) => {
    if (node.kind === 'submenu') {
      return { ...node, items: forBusy(node.items) };
    }
    return node.kind === 'item' && WAITS_FOR_FILE_COMMAND.includes(node.id) ? { ...node, enabled: false } : node;
  });
}

/** In a text field the four items are enabled, with their plain labels, also in a dialog. */
function forTextField(nodes: MenuNode[], state: CommandState): MenuNode[] {
  const plain: CommandState = { ...state, undoLabel: null, redoLabel: null };
  return nodes.map((node) => {
    if (node.kind === 'submenu') {
      return { ...node, items: forTextField(node.items, state) };
    }
    if (node.kind === 'item' && isTextCommand(node.id)) {
      return { ...node, label: commandLabel(node.id, plain, 'mac'), enabled: true };
    }
    return node;
  });
}

/**
 * Shows the macOS bar through `bar` and keeps it current. `onFailure` is called once if the bar can't be shown, after
 * which nothing more is sent. Returns a function that stops: it removes every listener.
 */
export function connectNativeMenu(
  runtime: DocumentRuntime,
  bar: PlatformMenuBar,
  onFailure: (error: unknown) => void,
): () => void {
  let stopped = false;
  let shown: { state: CommandState; text: boolean } | null = null;
  /**
   * The recent files the bar shows for certain: those of the last `show` that resolved. Before that, the bar Rust shows
   * at launch, which has no rows.
   */
  let confirmed: readonly RecentFile[] = [];
  /** Lists sent since, oldest first: until their `show` resolves, the bar may show any of them. */
  const pending: (readonly RecentFile[])[] = [];

  /**
   * A recent row's position, or the row Rust says was clicked, is the same entry in every list the bar may be showing:
   * else the click opens nothing, since the label on the row may have been another file's (#198).
   */
  const certainRecent = (id: string): readonly RecentFile[] => {
    const position = recentPosition(id);
    const entry = position === null ? undefined : confirmed[position];
    if (position === null || entry === undefined || pending.some((list) => list[position]?.id !== entry.id)) {
      return [];
    }
    return confirmed;
  };

  const onCommand = (id: string): void => {
    if (stopped) {
      return;
    }
    // The focus is read again: it may have moved since the menu was last updated.
    if (isTextCommand(id) && isTextEntry(document.activeElement)) {
      document.execCommand(TEXT_COMMANDS[id]);
      return;
    }
    if (WAITS_FOR_FILE_COMMAND.includes(id) && readCommandState(runtime).busy) {
      return;
    }
    // Anything else from outside is not ours to run (`runCommand` throws on an id it doesn't know). A recent row is
    // resolved against the list its label came from.
    if (isRecentItemId(id)) {
      runMenuItem(id, runtime, certainRecent(id));
    } else if (isAppCommand(id)) {
      runMenuItem(id, runtime, []);
    }
  };

  const update = (text: boolean): void => {
    if (stopped) {
      return;
    }
    // The bar has no zoom-dependent row (only the zoom dropdown's presets are checked), so a new zoom is no change.
    // Nor does the bar grey out for the recovery check at launch, which would flicker: `runCommand` refuses a click
    // then, and the restore prompt is a dialog.
    const state = { ...readCommandState(runtime), zoom: 1, dialogOpen: runtime.dialogs.getState() !== null };
    if (shown !== null && shown.text === text && sameState(shown.state, state)) {
      return; // a drag notifies on every move: nothing changed that the menu shows
    }
    shown = { state, text };
    const resolved = resolveMenu(MENU_BAR, 'mac', state);
    const nodes = text ? forTextField(resolved, state) : state.busy ? forBusy(resolved) : resolved;
    const { recent } = state;
    if (recent !== (pending.at(-1) ?? confirmed)) {
      pending.push(recent);
    }
    bar.show(nodes as PlatformMenuNode[], onCommand).then(
      () => {
        // `show`s resolve in order, and one that resolves means the bar has its nodes or newer ones.
        const index = pending.indexOf(recent);
        if (index !== -1) {
          pending.splice(0, index + 1);
          confirmed = recent;
        }
      },
      (error: unknown) => {
        if (!stopped) {
          stopped = true;
          stops.forEach((stop) => stop());
          onFailure(error);
        }
      },
    );
  };

  const onStateChange = (): void => update(isTextEntry(document.activeElement));
  const onFocusIn = (event: FocusEvent): void => update(isTextEntry(event.target));
  // During focusout the old element can still be the active one, so the new one is `relatedTarget`.
  const onFocusOut = (event: FocusEvent): void => update(isTextEntry(event.relatedTarget));

  const stops = [
    runtime.editor.subscribe(onStateChange),
    runtime.session.subscribe(onStateChange),
    runtime.dialogs.subscribe(onStateChange),
    runtime.leftPanel.subscribe(onStateChange),
    runtime.view.subscribe(onStateChange),
    runtime.recent.subscribe(onStateChange),
    runtime.home.subscribe(onStateChange),
    () => document.removeEventListener('focusin', onFocusIn),
    () => document.removeEventListener('focusout', onFocusOut),
  ];
  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('focusout', onFocusOut);

  onStateChange();
  return () => {
    stopped = true;
    stops.forEach((stop) => stop());
  };
}
