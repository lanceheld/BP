import type { BpFormatErrorCode } from '@bp/io';
import type { PlatformFsErrorCode, PlatformKind } from '@bp/platform';
import type { FileCommandId } from './file-shortcuts';
import { WORK_STATE } from './strings';

export type FileOperation = 'open' | 'save' | 'revert';
export type FileErrorCode = PlatformFsErrorCode | BpFormatErrorCode;

const TOO_LARGE_TO_OPEN = 'This file is too large to open.';
const DAMAGED = 'This file is damaged and can’t be opened.';
const UNEXPECTED =
  'This file has unexpected contents and can’t be opened. It may have been changed by another program.';
const NOT_FOUND = 'This file couldn’t be found. It may have been moved or deleted.';
const IN_USE = 'This file is in use by another program. Close it there and try again.';

/** Opening and reverting both read a file, so they share the texts about its contents. */
const FORMAT: Readonly<Record<BpFormatErrorCode, string>> = {
  not_a_bp_file: 'This isn’t a Blank Page file.',
  corrupt: DAMAGED,
  newer_version: 'This file was made with a newer version of Blank Page. Update Blank Page to open it.',
  too_large: TOO_LARGE_TO_OPEN,
  unexpected_entry: UNEXPECTED,
  duplicate_entry: UNEXPECTED,
  unsupported_compression: 'This file uses a format that Blank Page can’t read.',
  missing_resource: 'This file is missing an image, video, animation or font that it needs.',
  unsupported_resource: 'This file contains an image, video, animation or font in a format that Blank Page can’t read.',
  resource_mismatch: 'This file contains an image, video, animation or font that is damaged.',
  invalid_document: DAMAGED,
  read_aborted: 'Blank Page couldn’t finish opening this file. It may be too large or too complex.',
};

const OPEN_GENERIC = 'Something went wrong while opening the file. Try again, or choose another file.';
const OPEN: Readonly<Record<FileErrorCode, string>> = {
  ...FORMAT,
  not_granted: 'Blank Page can’t get access to this file. Try choosing it again.',
  not_found: NOT_FOUND,
  permission_denied: 'Blank Page doesn’t have permission to open this file.',
  no_space: OPEN_GENERIC,
  in_use: IN_USE,
  unsupported: 'Blank Page can’t open files on this system.',
  io: OPEN_GENERIC,
};

const REVERT: Readonly<Record<FileErrorCode, string>> = {
  ...FORMAT,
  not_granted: 'Blank Page no longer has access to this file. Use Save As to save your changes somewhere else.',
  not_found: `${NOT_FOUND} Use Save As to save your changes somewhere else.`,
  permission_denied: 'Blank Page doesn’t have permission to read this file.',
  no_space: 'Something went wrong while reading the file. Try again.',
  in_use: IN_USE,
  unsupported: 'Blank Page can’t read files on this system.',
  io: 'Something went wrong while reading the file. Try again. If the file was changed since you opened it, open it again instead.',
};

const SAVE_GENERIC =
  'Something went wrong while saving the file. Try again, or use Save As to choose another location.';
/** Every platform code, and the format codes `writeBp` throws. The rest can't happen on save: generic. */
const SAVE: Readonly<Record<PlatformFsErrorCode, string> & Partial<Record<BpFormatErrorCode, string>>> = {
  too_large: 'This document is too large to save. Remove some large images, videos or other items and try again.',
  missing_resource:
    'This document refers to an image, video, animation or font that Blank Page can’t find, so it can’t be saved.',
  unsupported_resource:
    'This document contains an image, video, animation or font in a format that Blank Page can’t save.',
  not_granted: 'Blank Page no longer has access to this file. Use Save As to choose where to save.',
  not_found:
    'The place you’re saving to couldn’t be found. It may have been moved or deleted. Use Save As to choose another location.',
  permission_denied:
    'Blank Page doesn’t have permission to save to this file. If your browser asked for permission, choose Allow and try again, or use Save As to choose another location.',
  no_space:
    'There isn’t enough space to save this file. Free up some space or choose another location, then try again.',
  in_use:
    'This file is in use by another program, so Blank Page can’t save to it. Close it there and try again, or use Save As.',
  unsupported: 'Blank Page can’t save files on this system.',
  io: SAVE_GENERIC,
};

/** What went wrong, in the words of UI spec §5. `io`'s own messages are worded for opening and for logs. */
export function fileErrorMessage(during: FileOperation, code: FileErrorCode): string {
  switch (during) {
    case 'open':
      return OPEN[code];
    case 'revert':
      return REVERT[code];
    case 'save':
      return SAVE[code] ?? SAVE_GENERIC;
  }
}

export interface FailureContext {
  readonly during: FileOperation;
  readonly command: FileCommandId;
  /** The document has a file. A failed save doesn't change that, so every save but Save As went to it. */
  readonly hasHandle: boolean;
  /** `savesByDownload` for where the save went. */
  readonly byDownload: boolean;
  readonly platform: PlatformKind;
}

/** What state the user's work is in (UI spec §5.3). */
export function workStateLine({ during, command, hasHandle, byDownload, platform }: FailureContext): string {
  if (during === 'open') {
    return WORK_STATE.openFailed;
  }
  if (during === 'revert') {
    return WORK_STATE.revertFailed;
  }
  const toPickedFile = command === 'file.saveAs' || !hasHandle;
  // Only the browser's Save As empties the chosen file before anything is written (ADR 0014 §5).
  const maybeEmptied = platform === 'web' && toPickedFile && !byDownload;
  if (command !== 'file.save' && command !== 'file.saveAs') {
    return maybeEmptied ? WORK_STATE.notSavedInPromptMaybeEmptied : WORK_STATE.notSavedInPrompt;
  }
  if (maybeEmptied) {
    return WORK_STATE.notSavedMaybeEmptied;
  }
  return toPickedFile || byDownload ? WORK_STATE.notSaved : WORK_STATE.notSavedFileIntact;
}
