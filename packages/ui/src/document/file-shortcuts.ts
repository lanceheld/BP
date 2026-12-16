import { shortcutFor, type Key, type Keys } from '../commands/shortcuts';
import type { OsId } from '../shell/platform';

/** Also used by the menus (#11) and the keymap (#12). */
export type FileCommandId = 'file.new' | 'file.open' | 'file.save' | 'file.saveAs' | 'file.revert' | 'file.close';

/** Every file command, so that a new `FileCommandId` doesn't compile until it is here. Keys are `shortcutFor`'s. */
const FILE_COMMANDS: Record<FileCommandId, true> = {
  'file.new': true,
  'file.open': true,
  'file.save': true,
  'file.saveAs': true,
  'file.revert': true,
  'file.close': true,
};
const FILE_COMMAND_IDS = Object.keys(FILE_COMMANDS) as FileCommandId[];

type ShortcutEvent = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

/** ASCII characters that layouts without Latin letters type on a shortcut's key: Hebrew W, Lao Shift+S. */
const NON_LATIN_ASCII: ReadonlySet<string> = new Set(["'KeyW", ';KeyS']);

/**
 * The typed letter, or on a layout without Latin letters (Cyrillic, Greek) the one printed on that key. Other ASCII
 * characters are no letter: on Dvorak, Ctrl+comma is on the W key and isn't Close (ADR 0015 §3).
 */
function letterOf({ key, code }: ShortcutEvent): string | undefined {
  const typed = key.toLowerCase();
  if (/^[a-z]$/.test(typed)) {
    return typed;
  }
  if (/^[ -~]$/.test(key) && !NON_LATIN_ASCII.has(key + code)) {
    return undefined;
  }
  return /^Key([A-Z])$/.exec(code)?.[1]?.toLowerCase();
}

/** The mod-letter shortcut of the event as `Mod+Shift+S`, or null: no Mod, an extra modifier or no letter. */
function modLetterKeys(event: ShortcutEvent, os: OsId): Keys | null {
  const [mod, other] = os === 'mac' ? [event.metaKey, event.ctrlKey] : [event.ctrlKey, event.metaKey];
  // AltGr reports Ctrl+Alt, so Alt rules out typing a character.
  if (!mod || other || event.altKey) {
    return null;
  }
  const letter = letterOf(event);
  if (letter === undefined) {
    return null;
  }
  return `Mod+${event.shiftKey ? 'Shift+' : ''}${letter.toUpperCase() as Key}` as Keys;
}

export function matchFileShortcut(event: ShortcutEvent, os: OsId): FileCommandId | null {
  const keys = modLetterKeys(event, os);
  return keys === null ? null : (FILE_COMMAND_IDS.find((id) => shortcutFor(id, os) === keys) ?? null);
}

/** The edit commands whose keys the page handles (docs/ui/app-menu.md section 9). #12 owns the rest of the keymap. */
export type EditKeyCommandId = 'edit.undo' | 'edit.redo' | 'edit.delete';
const EDIT_KEY_COMMAND_IDS: readonly EditKeyCommandId[] = ['edit.undo', 'edit.redo', 'edit.delete'];

/** Undo, Redo or Delete, from the same table as the menu shows. Delete is a bare key: Delete, or Backspace on a Mac. */
export function matchEditShortcut(event: ShortcutEvent, os: OsId): EditKeyCommandId | null {
  let keys = modLetterKeys(event, os);
  if (keys === null && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    keys = event.key === 'Delete' ? 'Delete' : event.key === 'Backspace' ? 'Backspace' : null;
  }
  return keys === null ? null : (EDIT_KEY_COMMAND_IDS.find((id) => shortcutFor(id, os) === keys) ?? null);
}

/** Focus is where the browser's own editing keys (undo, delete a character) must keep working. */
export function isTextEntry(element: EventTarget | null): boolean {
  if (!(element instanceof Element)) {
    return false;
  }
  return (
    element.closest('input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"])') !==
    null
  );
}

export interface ShortcutHandlers {
  /** A file command. Runs also while the menu is closed or open, as before; the caller checks dialogs. */
  file(id: FileCommandId): void;
  /** Undo, Redo or Delete. Not called when it is skipped (text field, dialog, menu open). */
  edit(id: EditKeyCommandId): void;
  /** The in-app menu is open: it has the keyboard, so no page shortcut runs. */
  menuOpen(): boolean;
  dialogOpen(): boolean;
}

/**
 * Listens on `window` in the capture phase, so no component can stop it. A file shortcut always prevents the browser's
 * own Save or Open, also when nothing runs (a dialog or the menu is open, or the session is busy). Undo, Redo and
 * Delete are left to the browser when focus is in a text field, or a dialog or the menu is open. A key repeat or an IME
 * composition runs nothing, so one key press runs one command. Returns a function that stops.
 */
export function listenForShortcuts(target: Window, os: OsId, handlers: ShortcutHandlers): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    const file = matchFileShortcut(event, os);
    if (file !== null) {
      event.preventDefault();
      if (!event.repeat && !event.isComposing && !handlers.menuOpen()) {
        handlers.file(file);
      }
      return;
    }
    const edit = matchEditShortcut(event, os);
    if (edit === null || isTextEntry(event.target) || handlers.dialogOpen() || handlers.menuOpen()) {
      return;
    }
    event.preventDefault();
    if (!event.repeat && !event.isComposing) {
      handlers.edit(edit);
    }
  };
  target.addEventListener('keydown', onKeyDown, { capture: true });
  return () => target.removeEventListener('keydown', onKeyDown, { capture: true });
}
