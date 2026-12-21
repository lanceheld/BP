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
