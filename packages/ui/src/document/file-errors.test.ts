import { BP_ERROR_MESSAGES } from '@bp/io';
import { describe, expect, it } from 'vitest';
import codes from '../../../platform/src/fs-error-codes.json';
import { fileErrorMessage, workStateLine, type FailureContext, type FileErrorCode } from './file-errors';
import { WORK_STATE } from './strings';

const PLATFORM = [...codes.shared, ...codes.tsOnly] as FileErrorCode[];
const FORMAT = Object.keys(BP_ERROR_MESSAGES) as FileErrorCode[];
const ALL = [...new Set([...PLATFORM, ...FORMAT])];
const SAVE_GENERIC =
  'Something went wrong while saving the file. Try again, or use Save As to choose another location.';

describe('fileErrorMessage', () => {
  it('knows the codes it is tested with', () => {
    expect(PLATFORM).toHaveLength(8);
    expect(FORMAT).toHaveLength(12);
    expect(ALL).toHaveLength(19); // both have too_large
  });

  describe.each(['open', 'save', 'revert'] as const)('%s', (during) => {
    it.each(ALL)('%s has a text a person can read', (code) => {
      const text = fileErrorMessage(during, code);

      expect(text).toMatch(/^[A-Z].*\.$/);
      expect(text).not.toMatch(/\bBP\b|zip|entry|manifest|schema|'|"/);
      expect(text).not.toContain('_');
    });
  });

  it.each(FORMAT.filter((c) => !['too_large', 'missing_resource', 'unsupported_resource'].includes(c)))(
    'save: %s is never thrown, so the text is the generic one',
    (code) => {
      expect(fileErrorMessage('save', code)).toBe(SAVE_GENERIC);
    },
  );

  it.each(FORMAT)('open and revert say the same about the contents: %s', (code) => {
    expect(fileErrorMessage('revert', code)).toBe(fileErrorMessage('open', code));
  });

  it.each([
    ['open', 'newer_version', 'This file was made with a newer version of Blank Page. Update Blank Page to open it.'],
    ['open', 'not_a_bp_file', 'This isn’t a Blank Page file.'],
    ['open', 'too_large', 'This file is too large to open.'],
    ['open', 'read_aborted', 'Blank Page couldn’t finish opening this file. It may be too large or too complex.'],
    ['revert', 'read_aborted', 'Blank Page couldn’t finish opening this file. It may be too large or too complex.'],
    [
      'save',
      'too_large',
      'This document is too large to save. Remove some large images, videos or other items and try again.',
    ],
    [
      'save',
      'no_space',
      'There isn’t enough space to save this file. Free up some space or choose another location, then try again.',
    ],
    [
      'revert',
      'not_found',
      'This file couldn’t be found. It may have been moved or deleted. Use Save As to save your changes somewhere else.',
    ],
  ] as const)('%s, %s', (during, code, expected) => {
    expect(fileErrorMessage(during, code)).toBe(expected);
  });
});

describe('workStateLine', () => {
  const inPlace = { hasHandle: true, byDownload: false, platform: 'web' } as const;
  it.each<[string, FailureContext, string]>([
    ['open', { ...inPlace, during: 'open', command: 'file.open' }, WORK_STATE.openFailed],
    ['revert', { ...inPlace, during: 'revert', command: 'file.revert' }, WORK_STATE.revertFailed],
    ['a save before New', { ...inPlace, during: 'save', command: 'file.new' }, WORK_STATE.notSavedInPrompt],
    ['a save before Open', { ...inPlace, during: 'save', command: 'file.open' }, WORK_STATE.notSavedInPrompt],
    ['a save before Close', { ...inPlace, during: 'save', command: 'file.close' }, WORK_STATE.notSavedInPrompt],
    [
      'a save of an untitled document before New, in the browser',
      { ...inPlace, during: 'save', command: 'file.new', hasHandle: false },
      WORK_STATE.notSavedInPromptMaybeEmptied,
    ],
    [
      'a save of an untitled document before Open, in the browser',
      { ...inPlace, during: 'save', command: 'file.open', hasHandle: false },
      WORK_STATE.notSavedInPromptMaybeEmptied,
    ],
    [
      'a save of an untitled document before Close, in the browser',
      { ...inPlace, during: 'save', command: 'file.close', hasHandle: false },
      WORK_STATE.notSavedInPromptMaybeEmptied,
    ],
    [
      'a save of an untitled document before Close, by download',
      { ...inPlace, during: 'save', command: 'file.close', hasHandle: false, byDownload: true },
      WORK_STATE.notSavedInPrompt,
    ],
    [
      'a save of an untitled document before Close, on the desktop',
      { ...inPlace, during: 'save', command: 'file.close', hasHandle: false, platform: 'tauri' },
      WORK_STATE.notSavedInPrompt,
    ],
    ['Save to a file', { ...inPlace, during: 'save', command: 'file.save' }, WORK_STATE.notSavedFileIntact],
    [
      'Save to a file on the desktop',
      { ...inPlace, during: 'save', command: 'file.save', platform: 'tauri' },
      WORK_STATE.notSavedFileIntact,
    ],
    ['Save As in the browser', { ...inPlace, during: 'save', command: 'file.saveAs' }, WORK_STATE.notSavedMaybeEmptied],
    [
      'Save of an untitled document in the browser',
      { ...inPlace, during: 'save', command: 'file.save', hasHandle: false },
      WORK_STATE.notSavedMaybeEmptied,
    ],
    [
      'Save As on the desktop',
      { ...inPlace, during: 'save', command: 'file.saveAs', platform: 'tauri' },
      WORK_STATE.notSaved,
    ],
    ['a download', { ...inPlace, during: 'save', command: 'file.save', byDownload: true }, WORK_STATE.notSaved],
    [
      'Save As by download',
      { ...inPlace, during: 'save', command: 'file.saveAs', byDownload: true },
      WORK_STATE.notSaved,
    ],
  ])('%s', (_label, context, expected) => {
    expect(workStateLine(context)).toBe(expected);
  });

  it('a save from a prompt that may have emptied a file says so', () => {
    expect(WORK_STATE.notSavedInPromptMaybeEmptied).toBe(
      'Your changes are still in Blank Page and haven’t been saved. Nothing was opened, created or closed. If you chose an existing file to replace, it may now be empty.',
    );
  });
});
