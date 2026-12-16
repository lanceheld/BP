import { shortcutFor, type Key } from '../commands/shortcuts';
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

export function matchFileShortcut(event: ShortcutEvent, os: OsId): FileCommandId | null {
  const [mod, other] = os === 'mac' ? [event.metaKey, event.ctrlKey] : [event.ctrlKey, event.metaKey];
  // AltGr reports Ctrl+Alt, so Alt rules out typing a character.
  if (!mod || other || event.altKey) {
    return null;
  }
  const letter = letterOf(event);
  if (letter === undefined) {
    return null;
  }
  const keys = `Mod+${event.shiftKey ? 'Shift+' : ''}${letter.toUpperCase() as Key}` as const;
  return FILE_COMMAND_IDS.find((id) => shortcutFor(id, os) === keys) ?? null;
}

/**
 * Listens on `window` in the capture phase, so no component can stop it. A match always prevents the browser's own
 * Save or Open, also when `run` does nothing (a dialog is open, or the session is busy). Returns a function that stops.
 */
export function listenForFileShortcuts(target: Window, os: OsId, run: (id: FileCommandId) => void): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    const id = matchFileShortcut(event, os);
    if (id === null) {
      return;
    }
    event.preventDefault();
    if (!event.repeat && !event.isComposing) {
      run(id);
    }
  };
  target.addEventListener('keydown', onKeyDown, { capture: true });
  return () => target.removeEventListener('keydown', onKeyDown, { capture: true });
}
