import type { OsId } from '../shell/platform';

/** Also used by the menus (#11) and the keymap (#12), which replaces the table below. */
export type FileCommandId = 'file.new' | 'file.open' | 'file.save' | 'file.saveAs' | 'file.revert' | 'file.close';

/** The letter pressed with Mod; `shift` must match exactly. Revert has no shortcut. */
const SHORTCUTS: readonly { letter: string; shift: boolean; id: FileCommandId }[] = [
  { letter: 'n', shift: false, id: 'file.new' },
  { letter: 'o', shift: false, id: 'file.open' },
  { letter: 's', shift: false, id: 'file.save' },
  { letter: 's', shift: true, id: 'file.saveAs' },
  { letter: 'w', shift: false, id: 'file.close' },
];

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
  return SHORTCUTS.find((s) => s.letter === letter && s.shift === event.shiftKey)?.id ?? null;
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
