import { writeBp } from '@bp/io';
import { createDocument } from '@bp/model';
import type { FileHandle, PlatformFs, PlatformWindow } from '@bp/platform';
import { describe, expect, it, vi } from 'vitest';
import type { FileCommandId } from '../document/file-shortcuts';
import { createDocumentRuntime } from '../document/runtime';
import { DELETE_REFUSED, INTERNAL_ERROR } from '../document/strings';
import { CommandError } from '@bp/commands';
import { createFakePlatform } from '../testing/fake-platform';
import { insertArtboard } from '../testing/insert-artboard';
import {
  APP_COMMANDS,
  commandLabel,
  isEnabled,
  isPlanned,
  appCommand,
  readCommandState,
  resolveLabel,
  runCommand,
  type AppCommandId,
  type CommandState,
} from './app-commands';

const landing: FileHandle = Object.freeze({ name: 'Landing.bp' });

function setup(overrides: Partial<PlatformFs> = {}) {
  const fs = {
    openFile: vi.fn<PlatformFs['openFile']>(async () => landing),
    readFile: vi.fn<PlatformFs['readFile']>(async () => writeBp(createDocument(), new Map())),
    saveFile: vi.fn<PlatformFs['saveFile']>(async (handle) => handle ?? landing),
    savesByDownload: vi.fn<PlatformFs['savesByDownload']>(() => false),
  };
  const close = vi.fn<PlatformWindow['close']>(async () => {});
  const runtime = createDocumentRuntime(createFakePlatform({ ...fs, ...overrides }, { close }));
  const edit = () => insertArtboard(runtime.editor);
  const move = () => runtime.editor.dispatch('node.move', { ids: ['a'], dx: 1, dy: 0 });
  return { runtime, fs, close, edit, move };
}

const CLEAN: CommandState = {
  dialogOpen: false,
  busy: false,
  canRevert: false,
  canUndo: false,
  undoLabel: null,
  canRedo: false,
  redoLabel: null,
  selectionCount: 0,
};
const BUILT: readonly AppCommandId[] = [
  'file.new',
  'file.open',
  'file.save',
  'file.saveAs',
  'file.revert',
  'file.close',
  'app.exit',
  'edit.undo',
  'edit.redo',
  'edit.delete',
];

describe('APP_COMMANDS', () => {
  it('builds exactly the file, Exit, undo, redo and delete commands; the rest are planned with an issue', () => {
    const ids = Object.keys(APP_COMMANDS) as AppCommandId[];
    const wrong = ids.filter((id) => {
      const command = appCommand(id);
      return BUILT.includes(id)
        ? isPlanned(command)
        : !(isPlanned(command) && Number.isInteger(command.planned) && command.planned > 0);
    });
    expect(wrong).toEqual([]);
    expect(ids.filter((id) => !isPlanned(appCommand(id)))).toEqual(ids.filter((id) => BUILT.includes(id)));
  });

  it('labels can differ per OS', () => {
    const label = { mac: 'Preferences…', other: 'Options…' };
    expect(resolveLabel(label, CLEAN, 'mac')).toBe('Preferences…');
    expect(resolveLabel(label, CLEAN, 'other')).toBe('Options…');
    expect(resolveLabel('Save', CLEAN, 'other')).toBe('Save');
  });

  it('plans the panel toggles and Design Mode for #11', () => {
    expect(appCommand('view.panel.layers')).toMatchObject({ planned: 11 });
    expect(appCommand('view.mode.design')).toMatchObject({ planned: 11 });
  });
});

describe('isEnabled', () => {
  // [name, state, enabled commands among the built ones]
  it.each<[string, Partial<CommandState>, AppCommandId[]]>([
    ['clean', {}, ['file.new', 'file.open', 'file.save', 'file.saveAs', 'file.close', 'app.exit']],
    [
      'edited, with a file',
      { canRevert: true, canUndo: true },
      ['file.new', 'file.open', 'file.save', 'file.saveAs', 'file.revert', 'file.close', 'app.exit', 'edit.undo'],
    ],
    [
      'with redo',
      { canRedo: true },
      ['file.new', 'file.open', 'file.save', 'file.saveAs', 'file.close', 'app.exit', 'edit.redo'],
    ],
    [
      'with a selection',
      { selectionCount: 2 },
      ['file.new', 'file.open', 'file.save', 'file.saveAs', 'file.close', 'app.exit', 'edit.delete'],
    ],
    [
      'busy: file commands off, editing not',
      { busy: true, canRevert: true, canUndo: true, canRedo: true, selectionCount: 1 },
      ['edit.undo', 'edit.redo', 'edit.delete'],
    ],
    [
      'a dialog is open: everything off',
      { dialogOpen: true, canRevert: true, canUndo: true, canRedo: true, selectionCount: 1 },
      [],
    ],
  ])('%s', (_name, partial, expected) => {
    const state = { ...CLEAN, ...partial };
    expect(BUILT.filter((id) => isEnabled(id, state))).toEqual(BUILT.filter((id) => expected.includes(id)));
  });

  it('a planned command is never enabled', () => {
    const everything = { ...CLEAN, canRevert: true, canUndo: true, canRedo: true, selectionCount: 3 };
    const planned = (Object.keys(APP_COMMANDS) as AppCommandId[]).filter((id) => !BUILT.includes(id));
    expect(planned.length).toBeGreaterThan(50);
    expect(planned.filter((id) => isEnabled(id, everything))).toEqual([]);
  });
});

describe('labels', () => {
  it('Undo and Redo name the change', () => {
    const state = { ...CLEAN, undoLabel: 'Move', redoLabel: 'Delete' };
    expect(commandLabel('edit.undo', CLEAN, 'mac')).toBe('Undo');
    expect(commandLabel('edit.undo', state, 'mac')).toBe('Undo Move');
    expect(commandLabel('edit.redo', CLEAN, 'other')).toBe('Redo');
    expect(commandLabel('edit.redo', state, 'other')).toBe('Redo Delete');
    expect(commandLabel('file.saveAs', CLEAN, 'other')).toBe('Save As…');
  });
});

describe('readCommandState on a real runtime', () => {
  it('reads the editor, the session and the dialogs', () => {
    const { runtime, edit, move } = setup();
    expect(readCommandState(runtime)).toEqual(CLEAN);

    edit();
    expect(readCommandState(runtime)).toMatchObject({
      canUndo: true,
      undoLabel: expect.any(String),
    });
    move();
    expect(readCommandState(runtime)).toMatchObject({ undoLabel: 'Move', canRedo: false });
    runtime.editor.undo();
    expect(readCommandState(runtime)).toMatchObject({ canRedo: true, redoLabel: 'Move' });
    runtime.editor.setSelection({ ids: ['a'] });
    expect(readCommandState(runtime).selectionCount).toBe(1);

    runtime.dialogs.showError(INTERNAL_ERROR);
    expect(readCommandState(runtime).dialogOpen).toBe(true);
  });

  it('is busy while a file command runs, and can revert an edited file', async () => {
    let finish: (handle: FileHandle | null) => void = () => {};
    const { runtime, edit } = setup({ openFile: () => new Promise((resolve) => (finish = resolve)) });

    const opening = runtime.run('file.open');
    expect(readCommandState(runtime).busy).toBe(true);
    finish(landing);
    await opening;
    expect(readCommandState(runtime)).toMatchObject({ busy: false, canRevert: false });
    edit();
    expect(readCommandState(runtime).canRevert).toBe(true);
  });

  it('gives an equal state for every move of a gesture after the first', () => {
    const { runtime, edit, move } = setup();
    edit();
    runtime.editor.beginGesture();
    move();
    const first = readCommandState(runtime);
    move();
    const second = readCommandState(runtime);
    move();

    expect(second).toEqual(first);
    expect(readCommandState(runtime)).toEqual(first);
    expect(first).toMatchObject({ canUndo: true, undoLabel: 'Move' });
    runtime.editor.endGesture();
  });
});

describe('runCommand on a real runtime', () => {
  it.each<[FileCommandId, 'openFile' | 'saveFile']>([
    ['file.open', 'openFile'],
    ['file.save', 'saveFile'],
    ['file.saveAs', 'saveFile'],
  ])("%s reaches the platform synchronously, for the click's user activation", async (id, method) => {
    const { runtime, fs } = setup();

    expect(runCommand(id, runtime)).toBe(true);

    expect(fs[method]).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(runtime.session.getState().busy).toBeNull());
  });

  it('New, Close and Revert ask about unsaved edits', async () => {
    const { runtime, edit } = setup();
    runCommand('file.open', runtime);
    await vi.waitFor(() => expect(runtime.session.getState().name).toBe('Landing.bp'));
    edit();

    for (const id of ['file.new', 'file.close', 'file.revert'] as const) {
      expect(runCommand(id, runtime)).toBe(true);
      expect(runtime.dialogs.getState()).not.toBeNull();
      runtime.dialogs.answer(runtime.dialogs.getState()?.id as number, 'cancel');
      await vi.waitFor(() => expect(runtime.session.getState().busy).toBeNull());
    }
  });

  it('Exit on a clean document closes the window, without a prompt', async () => {
    const { runtime, close } = setup();

    expect(runCommand('app.exit', runtime)).toBe(true);

    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(runtime.dialogs.getState()).toBeNull();
  });

  it('Exit on an edited document asks first: Cancel keeps the window, Discard closes it', async () => {
    const { runtime, close, edit } = setup();
    edit();

    expect(runCommand('app.exit', runtime)).toBe(true);
    expect(runtime.dialogs.getState()).toMatchObject({ kind: 'unsaved', before: 'close' });
    runtime.dialogs.answer(runtime.dialogs.getState()?.id as number, 'cancel');
    await vi.waitFor(() => expect(runtime.session.getState().busy).toBeNull());
    expect(close).not.toHaveBeenCalled();
    expect(runtime.session.getState().edited).toBe(true);

    expect(runCommand('app.exit', runtime)).toBe(true);
    runtime.dialogs.answer(runtime.dialogs.getState()?.id as number, 'discard');
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  });

  it('Exit does nothing while a file command runs', async () => {
    let finish: (handle: FileHandle | null) => void = () => {};
    const { runtime, close } = setup({ openFile: () => new Promise((resolve) => (finish = resolve)) });
    runCommand('file.open', runtime);

    expect(runCommand('app.exit', runtime)).toBe(false);
    finish(null);
    await vi.waitFor(() => expect(runtime.session.getState().busy).toBeNull());
    expect(close).not.toHaveBeenCalled();
  });

  it('Undo and Redo go through the editor', () => {
    const { runtime, edit, move } = setup();
    edit();
    move();

    expect(runCommand('edit.undo', runtime)).toBe(true);
    expect(runtime.editor.getState().document.nodes['a']?.transform[4]).toBe(0);
    expect(runCommand('edit.redo', runtime)).toBe(true);
    expect(runtime.editor.getState().document.nodes['a']?.transform[4]).toBe(1);
  });

  it('Delete removes the selection as one undoable step', () => {
    const { runtime, edit } = setup();
    edit();
    runtime.editor.setSelection({ ids: ['a'] });

    expect(runCommand('edit.delete', runtime)).toBe(true);

    expect(runtime.editor.getState().document.nodes['a']).toBeUndefined();
    expect(readCommandState(runtime)).toMatchObject({ undoLabel: 'Delete', selectionCount: 0 });
    expect(runCommand('edit.delete', runtime)).toBe(false); // nothing selected now
  });

  it.each([
    ['inside_instance', DELETE_REFUSED.inside_instance],
    ['master_in_use', DELETE_REFUSED.master_in_use],
    ['not_found', DELETE_REFUSED.other],
    ['anything_else', DELETE_REFUSED.other],
  ])('Delete refused with %s shows its message and changes nothing', (code, message) => {
    const { runtime, edit } = setup();
    edit();
    const before = runtime.editor.getState().document;
    vi.spyOn(runtime.editor, 'dispatch').mockReturnValue({ ok: false, error: new CommandError(code, 'refused') });

    expect(runCommand('edit.delete', runtime)).toBe(true);

    expect(runtime.status.getState()).toEqual({ id: 1, message });
    expect(runtime.editor.getState().document).toBe(before);
    expect(runtime.editor.getState().selection.ids).toEqual(['a']);
  });

  it('a refusal replaces the download message in the one toast slot, and the newer message the older', () => {
    const { runtime, edit } = setup();
    edit();
    runtime.showMessage('first');
    vi.spyOn(runtime.editor, 'dispatch').mockReturnValue({ ok: false, error: new CommandError('x', 'refused') });
    runCommand('edit.delete', runtime);
    runCommand('edit.delete', runtime);
    expect(runtime.status.getState()).toEqual({ id: 3, message: DELETE_REFUSED.other });
  });

  it('does nothing when the command is disabled', () => {
    const { runtime, fs } = setup();

    expect(runCommand('edit.undo', runtime)).toBe(false);
    expect(runCommand('edit.redo', runtime)).toBe(false);
    expect(runCommand('edit.delete', runtime)).toBe(false);
    expect(runCommand('file.revert', runtime)).toBe(false);
    expect(fs.saveFile).not.toHaveBeenCalled();
    expect(runtime.dialogs.getState()).toBeNull();
  });

  it('does nothing for a planned command', () => {
    const { runtime, fs } = setup();
    runtime.editor.setSelection({ ids: [] });

    expect(runCommand('edit.copy', runtime)).toBe(false);
    expect(runCommand('view.panel.layers', runtime)).toBe(false);
    expect(fs.openFile).not.toHaveBeenCalled();
  });

  it('does nothing while a dialog is open, on fresh state', () => {
    const { runtime, fs, edit } = setup();
    edit();
    runtime.dialogs.showError(INTERNAL_ERROR);

    expect(runCommand('file.save', runtime)).toBe(false);
    expect(runCommand('edit.undo', runtime)).toBe(false);
    expect(fs.saveFile).not.toHaveBeenCalled();
    expect(runtime.editor.getState().canUndo).toBe(true);
  });

  it('does nothing while a file command runs', async () => {
    let finish: (handle: FileHandle | null) => void = () => {};
    const { runtime, fs } = setup({ openFile: () => new Promise((resolve) => (finish = resolve)) });
    runCommand('file.open', runtime);

    expect(runCommand('file.save', runtime)).toBe(false);
    expect(fs.saveFile).not.toHaveBeenCalled();
    finish(null);
    await vi.waitFor(() => expect(runtime.session.getState().busy).toBeNull());
  });
});

describe('two-state labels', () => {
  const STATES: Partial<CommandState>[] = [
    {},
    { busy: true },
    { dialogOpen: true },
    { selectionCount: 1 },
    { selectionCount: 3, canUndo: true, undoLabel: 'Move', canRedo: true, redoLabel: 'Move', canRevert: true },
  ];

  it('no enabled item shows an "A / B" label: a built one names only the verb it will perform', () => {
    const slashed = (Object.keys(APP_COMMANDS) as AppCommandId[]).flatMap((id) =>
      STATES.flatMap((partial) => {
        const state = { ...CLEAN, ...partial };
        return isEnabled(id, state) && commandLabel(id, state, 'other').includes('/')
          ? [`${id}: ${JSON.stringify(partial)}`]
          : [];
      }),
    );
    expect(slashed).toEqual([]);
  });

  it('a planned item may, and is disabled', () => {
    expect(commandLabel('object.lock', CLEAN, 'other')).toBe('Lock / Unlock');
    expect(isEnabled('object.lock', { ...CLEAN, selectionCount: 1 })).toBe(false);
  });
});
