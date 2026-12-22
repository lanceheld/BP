// The one keydown listener (ADR 0020 §6). Every key the keymap binds goes through here.
import type { Keys } from '@bp/platform';
import type { FileCommandId } from '../document/file-shortcuts';
import type { OsId } from '../shell/platform';
import { appCommand, isPlanned, type AppCommandId } from './app-commands';
import { isMenuKey, matchShortcut, type Binding, type ShortcutEvent } from './keymap';

/**
 * What the listener did with a matched key: ran it, found it disabled or planned, left it to the browser, or prevented
 * it and ran nothing because a menu or dialog is open.
 */
export type KeyOutcome = 'ran' | 'disabled' | 'planned' | 'passthrough' | 'blocked';

export interface KeyDispatch {
  readonly id: AppCommandId;
  readonly keys: Keys;
  readonly outcome: KeyOutcome;
}

/**
 * Keys the page never prevents: preventing Mod+C cancels the DOM `copy` event and the macOS Copy role, which #26
 * needs (ADR 0018 §5).
 */
export const KEY_PASSTHROUGH: ReadonlySet<AppCommandId> = new Set<AppCommandId>([
  'edit.cut',
  'edit.copy',
  'edit.paste',
]);

/** Every file command, so that a new `FileCommandId` doesn't compile until it is here. */
const FILE_COMMANDS: Readonly<Record<FileCommandId, true>> = {
  'file.new': true,
  'file.open': true,
  'file.save': true,
  'file.saveAs': true,
  'file.revert': true,
  'file.close': true,
};
const isFileCommand = (id: AppCommandId): id is FileCommandId => Object.hasOwn(FILE_COMMANDS, id);

export interface ShortcutListenerOptions {
  readonly os: OsId;
  /** `runCommand`: checks on fresh state, runs synchronously, and says whether it ran. */
  run(id: AppCommandId): boolean;
  /** An in-app menu is open: it has the keyboard, so no page shortcut runs. */
  menuOpen(): boolean;
  dialogOpen(): boolean;
  /** Told of every key the listener resolved (e2e builds only). */
  onDispatch?(dispatch: KeyDispatch): void;
  /** Tests only: another keymap, e.g. one with `repeat`. */
  match?(event: ShortcutEvent): Binding | null;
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

/**
 * Listens on `window` in the capture phase, so no component can stop it. A file command always prevents the browser's
 * own Save or Open, also when nothing runs (a dialog or a menu open, or the session busy). Every other key is left to
 * the browser while focus is in text entry; outside it, the page prevents it whether or not its command runs, except
 * Cut, Copy and Paste. With a dialog or menu open nothing else runs, and the menu keys (`isMenuKey`) are left to it too.
 * One rule, `runsNow`, decides for both paths whether a key runs: an IME composition runs nothing, and a key repeat runs
 * nothing unless its binding has `repeat`, so one key press runs one command. Returns a function that stops.
 */
export function listenForShortcuts(target: Window, options: ShortcutListenerOptions): () => void {
  const match = options.match ?? ((event: ShortcutEvent) => matchShortcut(event, options.os));
  const onKeyDown = (event: KeyboardEvent): void => {
    const binding = match(event);
    if (binding === null) {
      return;
    }
    const { id, keys } = binding;
    const report = (outcome: KeyOutcome): void => options.onDispatch?.({ id, keys, outcome });
    const runsNow = !event.isComposing && (!event.repeat || binding.repeat);
    if (isFileCommand(id)) {
      event.preventDefault();
      if (runsNow && !options.menuOpen()) {
        report(options.run(id) ? 'ran' : 'disabled');
      }
      return;
    }
    if (isTextEntry(event.target)) {
      return;
    }
    const covered = options.dialogOpen() || options.menuOpen();
    if (KEY_PASSTHROUGH.has(id)) {
      if (!covered) {
        report('passthrough');
      }
      return;
    }
    if (covered && isMenuKey(keys)) {
      return;
    }
    event.preventDefault();
    if (!runsNow) {
      return;
    }
    if (covered) {
      report('blocked');
      return;
    }
    if (isPlanned(appCommand(id))) {
      report('planned');
      return;
    }
    report(options.run(id) ? 'ran' : 'disabled');
  };
  target.addEventListener('keydown', onKeyDown, { capture: true });
  return () => target.removeEventListener('keydown', onKeyDown, { capture: true });
}
