// What the native menu bar shows (ADR 0018 §1). Pure types, so `ui` and the adapters share them.

type Letter =
  | 'A'
  | 'B'
  | 'C'
  | 'D'
  | 'E'
  | 'F'
  | 'G'
  | 'H'
  | 'I'
  | 'J'
  | 'K'
  | 'L'
  | 'M'
  | 'N'
  | 'O'
  | 'P'
  | 'Q'
  | 'R'
  | 'S'
  | 'T'
  | 'U'
  | 'V'
  | 'W'
  | 'X'
  | 'Y'
  | 'Z';
type Digit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
type FunctionKey = 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6' | 'F7' | 'F8' | 'F9' | 'F10' | 'F11' | 'F12';
/** Named after `KeyboardEvent.code` where there is a name for the key, as muda's accelerators are. */
export type Key =
  | Letter
  | Digit
  | FunctionKey
  | 'Comma'
  | 'Period'
  | 'Equal'
  | 'Minus'
  | 'Quote'
  | 'Semicolon'
  | 'BracketLeft'
  | 'BracketRight'
  | 'ArrowUp'
  | 'ArrowDown'
  | 'ArrowLeft'
  | 'ArrowRight'
  | 'Backspace'
  | 'Delete'
  | 'Enter'
  | 'Escape'
  | 'Space'
  | 'Tab';

type Opt<M extends string> = '' | `${M}+`;
/** Modifiers in one fixed order, so equal shortcuts are equal strings. `Mod` is Cmd on macOS, Ctrl elsewhere. */
export type Keys = `${Opt<'Ctrl'>}${Opt<'Mod'>}${Opt<'Alt'>}${Opt<'Shift'>}${Key}`;

/** Items that the macOS shell supplies, with their labels and keys. */
export type SystemRole =
  | 'services'
  | 'hide'
  | 'hideOthers'
  | 'showAll'
  | 'quit'
  | 'minimize'
  | 'zoom'
  | 'fullscreen'
  | 'bringAllToFront'
  | 'cut'
  | 'copy'
  | 'paste';

/** The menu as plain JSON. `Id` is the id of a command: `ui` narrows it, the platform only passes it on. */
export type MenuNode<Id extends string = string> =
  | { kind: 'item'; id: Id; label: string; keys: Keys | null; enabled: boolean; checked: boolean | null }
  | { kind: 'submenu'; id: string; label: string; items: MenuNode<Id>[] }
  | { kind: 'separator' }
  | { kind: 'system'; role: SystemRole };

export interface PlatformMenuBar {
  /**
   * Shows `nodes` in the system's menu bar and replaces `onCommand`, which gets the id of a chosen item. Later calls
   * usually change only labels and `enabled`; a change in structure (the number of Open Recent rows, ADR 0022 §6) sends
   * the whole bar again. Resolves once the bar shows `nodes` or a newer state; rejects if it can't be shown.
   */
  show(nodes: readonly MenuNode[], onCommand: (id: string) => void): Promise<void>;
}
