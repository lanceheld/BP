// User-facing text of the document dialogs, toast and app-bar name (docs/ui/document-dialogs.md). Moves to the catalog
// with i18n (#54). `{name}` is where the file name goes, rendered in a `<bdi>`.

export const APP_NAME = 'Blank Page';
export const UNTITLED = 'Untitled';
/** The browser tab's title for a document. */
export const TITLE_WITH_NAME = '{name} - Blank Page';

export const UNSAVED = {
  title: 'Save your changes?',
  body: '“{name}” has changes that haven’t been saved. If you don’t save them, they will be lost.',
  next: {
    new: 'Blank Page will then create a new document.',
    open: 'Blank Page will then open the file you chose.',
    /** On the web the tab stays open. */
    close: 'Blank Page will then close this document.',
    /** On the desktop the window closes and the app ends with it (ADR 0016 §3). */
    closeWindow: 'Blank Page will then close.',
  },
  downloadNote: 'Your browser can’t save over files, so Blank Page downloads a copy instead.',
  save: 'Save',
  download: 'Download a copy',
  discard: 'Don’t save',
  cancel: 'Cancel',
} as const;

export const REVERT = {
  title: 'Revert to the last saved version?',
  body: 'This discards all changes you’ve made to “{name}” since it was last saved.',
  warning: 'It also clears the undo history, and it can’t be undone.',
  confirm: 'Revert',
  cancel: 'Cancel',
} as const;

export const ERROR_OK = 'OK';
export const ERROR_TITLES = {
  open: 'Can’t open the file',
  save: 'Can’t save the file',
  revert: 'Can’t revert the file',
} as const;

/** The error dialog's third paragraph when a failed Open Recent entry was removed (docs/ui/open-recent.md section 5.1). */
export const ERROR_RECENT_REMOVED = 'It has been removed from Open Recent.';

/** File > Open Recent (docs/ui/open-recent.md). */
export const RECENT = {
  none: 'No Recent Files',
  /** The `title` of the empty row where the browser can't reopen files (section 7). */
  unsupportedHint: 'This browser can’t reopen files. Use Open instead.',
} as const;

/** For a bug, whatever the command was: it claims nothing about the file. */
export const INTERNAL_ERROR = {
  title: 'Something went wrong',
  message: 'Blank Page ran into a problem and couldn’t finish. Try again.',
  workState:
    'If you have unsaved changes, they may not have been saved. If you can still see your work, use Save As to keep a copy before you continue.',
} as const;

const UNSAVED_WORK = 'Your changes are still in Blank Page and haven’t been saved.';

const MAYBE_EMPTIED = 'If you chose an existing file to replace, it may now be empty.';

/** What state the user's work is in after a failure (UI spec §5.3). */
export const WORK_STATE = {
  openFailed: 'Your current document wasn’t changed.',
  revertFailed: 'Your document wasn’t changed. Your unsaved changes and undo history are still there.',
  notSaved: UNSAVED_WORK,
  notSavedInPrompt: `${UNSAVED_WORK} Nothing was opened, created or closed.`,
  notSavedInPromptMaybeEmptied: `${UNSAVED_WORK} Nothing was opened, created or closed. ${MAYBE_EMPTIED}`,
  notSavedFileIntact: `${UNSAVED_WORK} The file on disk wasn’t changed.`,
  notSavedMaybeEmptied: `${UNSAVED_WORK} ${MAYBE_EMPTIED}`,
} as const;

export const TOAST = {
  downloaded: 'Downloaded a copy of “{name}”.',
  downloadedFirst:
    'Downloaded a copy of “{name}”. Your browser saves files as downloads. Look in your Downloads folder.',
} as const;

export const DOC_TITLE = {
  label: 'Document name',
  /** Read by screen readers after the name; the marker itself is hidden from them. */
  edited: ', edited',
  tooltipEdited: ' (edited)',
} as const;

/** The app-bar menu button's name and tooltip. */
export const MENU_BUTTON_LABEL = 'Menu';
/** Shown beside Exit in the in-app menu; the window manager binds the key. */
export const EXIT_HINT = 'Alt+F4';

/** Why Delete did nothing (docs/ui/app-menu.md section 10), by the code of `node.delete`'s refusal. */
export const DELETE_REFUSED = {
  inside_instance: 'Can’t delete this layer because it is part of a component instance.',
  master_in_use: 'Can’t delete this main component because instances of it still exist.',
  other: 'Couldn’t delete the selection.',
} as const;

/** The zoom dropdown's `aria-label` (docs/ui/canvas-navigation.md section 6). */
export const ZOOM_MENU_LABEL = 'Zoom';

/** The zoom readout's text field (section 6b). */
export const ZOOM_FIELD_LABEL = 'Zoom';
const ZOOM_MENU_BUTTON_NAME = 'Zoom menu, {percent}';
/** The readout's caret button, which carries the level; `percent` is `formatZoom`'s. */
export const zoomMenuButtonName = (percent: string): string => ZOOM_MENU_BUTTON_NAME.replace('{percent}', percent);

/** The canvas context menu's `aria-label`, the same for both trees (docs/ui/context-menus.md section 9). */
export const CONTEXT_MENU_LABEL = 'Canvas';
/** The keys that open it from the canvas area, announced on `main` (space-separated alternatives). */
export const CONTEXT_MENU_KEYS = 'Shift+F10 ContextMenu';

/**
 * The Keyboard Shortcuts window (docs/ui/keyboard-shortcuts-window.md). `groups` is keyed by command id prefix, in the
 * order the window shows them.
 */
export const SHORTCUTS_WINDOW = {
  title: 'Keyboard Shortcuts',
  close: 'Close',
  list: 'Shortcut list',
  command: 'Command',
  shortcut: 'Shortcut',
  planned: 'Not yet available',
  groups: {
    tool: 'Tools',
    file: 'File',
    edit: 'Edit',
    object: 'Object',
    view: 'View',
    window: 'Window',
    help: 'Help',
  },
  /** Labels that depend on state in the menus, or are unclear on their own, by command id. */
  labels: {
    'edit.undo': 'Undo',
    'edit.redo': 'Redo',
    'view.panel.layers': 'Show / Hide Layers Panel',
    'view.panel.assets': 'Show / Hide Assets Panel',
    'view.zoom100': 'Zoom to 100%',
    'view.zoom200': 'Zoom to 200%',
  },
  inSubmenu: '{submenu}: {label}',
} as const;

/** The key names a screen reader is given, where the key's own name (`S`, `F1`, `Enter`) doesn't do. */
export const SPOKEN_KEYS = {
  modifiers: {
    mac: { Ctrl: 'Control', Mod: 'Command', Alt: 'Option', Shift: 'Shift' },
    other: { Ctrl: 'Control', Mod: 'Control', Alt: 'Alt', Shift: 'Shift' },
  },
  keys: {
    Comma: 'Comma',
    Period: 'Period',
    Equal: 'Equals',
    Minus: 'Minus',
    Quote: 'Quote',
    Semicolon: 'Semicolon',
    BracketLeft: 'Left Bracket',
    BracketRight: 'Right Bracket',
    ArrowUp: 'Up Arrow',
    ArrowDown: 'Down Arrow',
    ArrowLeft: 'Left Arrow',
    ArrowRight: 'Right Arrow',
  },
} as const;

/** The restore prompt and recovery copies (docs/ui/recovery-prompt.md, ADR 0021). */
export const RECOVERY = {
  title: 'Restore your unsaved work?',
  body: '“{name}” had unsaved changes when Blank Page last closed or reloaded. A recovery copy was made {when}.',
  warning: 'If you discard it, the recovery copy is deleted for good. Files you saved aren’t changed.',
  restore: 'Restore',
  discard: 'Discard',
  unreadable: 'Blank Page couldn’t restore your unsaved work. The recovery copy was damaged and has been removed.',
  writeFailed: 'Blank Page can’t make recovery copies right now. Save your work to keep it.',
  when: {
    underAMinute: 'less than a minute ago',
    oneMinute: '1 minute ago',
    minutes: '{count} minutes ago',
    today: 'today at {time}',
    yesterday: 'yesterday at {time}',
    earlier: 'on {date} at {time}',
  },
} as const;

/** The Home screen (docs/ui/home-screen.md). The presets' own labels are in `home/presets.ts`. */
export const HOME = {
  heading: 'New document',
  close: 'Close Home',
  presets: 'Artboard presets',
  /** A preset tile's accessible name. */
  presetName: '{label}, {w} by {h}',
  custom: 'Custom',
  widthLetter: 'W',
  heightLetter: 'H',
  width: 'Width',
  height: 'Height',
  create: 'Create',
  openFromComputer: 'Open from computer…',
  recent: 'Recent',
  noRecent: 'No recent files.',
  errors: {
    width: {
      empty: 'Enter a width.',
      notWhole: 'Width must be a whole number.',
      outOfRange: 'Width must be between 1 and 16384.',
    },
    height: {
      empty: 'Enter a height.',
      notWhole: 'Height must be a whole number.',
      outOfRange: 'Height must be between 1 and 16384.',
    },
  },
} as const;
