import { writeBp } from '@bp/io';
import { createDocument } from '@bp/model';
import type { FileHandle, PlatformFs, PlatformWindow } from '@bp/platform';
import { describe, expect, it, vi } from 'vitest';
import type { FileCommandId } from '../document/file-shortcuts';
import { createDocumentRuntime } from '../document/runtime';
import { DELETE_REFUSED, INTERNAL_ERROR } from '../document/strings';
import { CommandError } from '@bp/commands';
import { createFakePlatform } from '../testing/fake-platform';
import { createMemoryRecent } from '../testing/memory-recent';
import { insertArtboard } from '../testing/insert-artboard';
import { createLeftPanelStore } from '../shell/leftPanelStore';
import { PANEL_IDS, type LeftPanelState, type PanelId } from '../shell/leftPanelState';
import {
  APP_COMMANDS,
  commandLabel,
  isEnabled,
  isPlanned,
  appCommand,
  readCommandState,
  resolveLabel,
  runCommand,
  runMenuItem,
  sameState,
  PANEL_COMMANDS,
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
  homeOpen: false,
  busy: false,
  canRevert: false,
  canUndo: false,
  undoLabel: null,
  canRedo: false,
  redoLabel: null,
  selectionCount: 0,
  openPanel: null,
  canZoomIn: true,
  canZoomOut: true,
  hasContent: false,
  zoom: 1,
  recent: [],
};
const BUILT: readonly AppCommandId[] = [
  'file.new',
  'file.newFromHome',
  'file.open',
  'file.save',
  'file.saveAs',
  'file.revert',
  'file.close',
  'file.clearRecent',
  'app.exit',
  'help.shortcuts',
  'edit.undo',
  'edit.redo',
  'edit.delete',
  'view.panel.layers',
  'view.panel.assets',
  'view.panel.plugins',
  'view.zoomIn',
  'view.zoomOut',
  'view.zoomFit',
  'view.zoomSelection',
  'view.zoom100',
  'view.zoom200',
  'view.zoom25',
  'view.zoom50',
  'view.zoom400',
];
/** Enabled away from the ends of the zoom range, whatever else holds, but not while a dialog is open (section 2). */
const ZOOMS: readonly AppCommandId[] = [
  'view.zoomIn',
  'view.zoomOut',
  'view.zoom100',
  'view.zoom200',
  'view.zoom25',
  'view.zoom50',
  'view.zoom400',
];
/** Enabled whenever no dialog is open, also while a file command runs (shell-layout.md section 11.8.1). */
const PANELS: readonly AppCommandId[] = ['view.panel.layers', 'view.panel.assets', 'view.panel.plugins'];

describe('APP_COMMANDS', () => {
  it('builds exactly the file, Clear Recent, Exit, undo, redo, delete, panel, zoom and shortcuts window commands; the rest are planned with an issue', () => {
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

  it('builds the panel toggles (#12, slice 12b) and plans Design Mode for #11', () => {
    for (const id of PANELS) {
      expect(isPlanned(appCommand(id))).toBe(false);
    }
    expect(appCommand('view.mode.design')).toMatchObject({ planned: 11 });
  });
});

describe('isEnabled', () => {
  // [name, state, enabled commands among the built ones]
  it.each<[string, Partial<CommandState>, AppCommandId[]]>([
    [
      'clean',
      {},
      [
        'file.new',
        'file.newFromHome',
        'file.open',
        'file.save',
        'file.saveAs',
        'file.close',
        'app.exit',
        'help.shortcuts',
        ...PANELS,
        ...ZOOMS,
      ],
    ],
    [
      'edited, with a file',
      { canRevert: true, canUndo: true },
      [
        'file.new',
        'file.newFromHome',
        'file.open',
        'file.save',
        'file.saveAs',
        'file.revert',
        'file.close',
        'app.exit',
        'help.shortcuts',
        'edit.undo',
        ...PANELS,
        ...ZOOMS,
      ],
    ],
    [
      'with redo',
      { canRedo: true },
      [
        'file.new',
        'file.newFromHome',
        'file.open',
        'file.save',
        'file.saveAs',
        'file.close',
        'app.exit',
        'help.shortcuts',
        'edit.redo',
        ...PANELS,
        ...ZOOMS,
      ],
    ],
    [
      'with a selection',
      { selectionCount: 2 },
      [
        'file.new',
        'file.newFromHome',
        'file.open',
        'file.save',
        'file.saveAs',
        'file.close',
        'app.exit',
        'help.shortcuts',
        'edit.delete',
        'view.zoomSelection',
        ...PANELS,
        ...ZOOMS,
      ],
    ],
    [
      'busy: file commands off, editing and panels not',
      { busy: true, canRevert: true, canUndo: true, canRedo: true, selectionCount: 1 },
      ['edit.undo', 'edit.redo', 'edit.delete', 'view.zoomSelection', ...PANELS, ...ZOOMS],
    ],
    [
      'content on the page: Zoom to Fit',
      { hasContent: true },
      [
        'file.new',
        'file.newFromHome',
        'file.open',
        'file.save',
        'file.saveAs',
        'file.close',
        'app.exit',
        'help.shortcuts',
        'view.zoomFit',
        ...PANELS,
        ...ZOOMS,
      ],
    ],
    [
      'at the highest zoom: no Zoom In',
      { canZoomIn: false },
      [
        'file.new',
        'file.newFromHome',
        'file.open',
        'file.save',
        'file.saveAs',
        'file.close',
        'app.exit',
        'help.shortcuts',
        ...PANELS,
        'view.zoomOut',
        'view.zoom100',
        'view.zoom200',
        'view.zoom25',
        'view.zoom50',
        'view.zoom400',
      ],
    ],
    [
      'at the lowest zoom: no Zoom Out',
      { canZoomOut: false },
      [
        'file.new',
        'file.newFromHome',
        'file.open',
        'file.save',
        'file.saveAs',
        'file.close',
        'app.exit',
        'help.shortcuts',
        ...PANELS,
        'view.zoomIn',
        'view.zoom100',
        'view.zoom200',
        'view.zoom25',
        'view.zoom50',
        'view.zoom400',
      ],
    ],
    [
      'a dialog is open: everything off',
      { dialogOpen: true, canRevert: true, canUndo: true, canRedo: true, selectionCount: 1, hasContent: true },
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
    expect(runCommand('view.mode.design', runtime)).toBe(false);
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

describe('panel commands (#12, slice 12b)', () => {
  /** A runtime whose left panel saves into a spy instead of `localStorage`. */
  function panelSetup(initial: LeftPanelState = { open: null, width: 240 }) {
    const save = vi.fn<(state: LeftPanelState) => void>();
    const leftPanel = createLeftPanelStore(initial, save);
    const runtime = createDocumentRuntime(createFakePlatform(), { leftPanel });
    return { runtime, leftPanel, save };
  }

  it('maps each panel to its own command', () => {
    expect(PANEL_COMMANDS).toEqual({
      assets: 'view.panel.assets',
      layers: 'view.panel.layers',
      plugins: 'view.panel.plugins',
    });
  });

  it.each(PANEL_IDS)('running %s calls togglePanel with its own id', (id) => {
    const { runtime, leftPanel } = panelSetup();
    const toggle = vi.spyOn(leftPanel, 'togglePanel');

    expect(runCommand(PANEL_COMMANDS[id], runtime)).toBe(true);
    expect(toggle).toHaveBeenCalledExactlyOnceWith(id);
  });

  it('opens, switches and closes like a click, keeps the width and saves each run once', () => {
    const { runtime, leftPanel, save } = panelSetup({ open: null, width: 320 });

    runCommand('view.panel.layers', runtime);
    expect(leftPanel.getState()).toEqual({ open: 'layers', width: 320 });
    runCommand('view.panel.assets', runtime);
    expect(leftPanel.getState()).toEqual({ open: 'assets', width: 320 });
    runCommand('view.panel.assets', runtime);
    expect(leftPanel.getState()).toEqual({ open: null, width: 320 });
    expect(save.mock.calls).toEqual([
      [{ open: 'layers', width: 320 }],
      [{ open: 'assets', width: 320 }],
      [{ open: null, width: 320 }],
    ]);
  });

  it('is enabled with no dialog, also while a file command runs, and does nothing while a dialog is open', async () => {
    let finish: (handle: FileHandle | null) => void = () => {};
    const leftPanel = createLeftPanelStore({ open: null, width: 240 }, () => {});
    const runtime = createDocumentRuntime(
      createFakePlatform({ openFile: () => new Promise((resolve) => (finish = resolve)) }),
      { leftPanel },
    );
    for (const id of PANELS) {
      expect(isEnabled(id, readCommandState(runtime))).toBe(true);
      expect(isEnabled(id, { ...CLEAN, busy: true })).toBe(true);
      expect(isEnabled(id, { ...CLEAN, dialogOpen: true })).toBe(false);
    }

    void runtime.run('file.open');
    expect(readCommandState(runtime).busy).toBe(true);
    expect(runCommand('view.panel.layers', runtime)).toBe(true);
    expect(leftPanel.getState().open).toBe('layers');
    finish(null);
    await vi.waitFor(() => expect(runtime.session.getState().busy).toBeNull());

    runtime.dialogs.showError(INTERNAL_ERROR);
    expect(runCommand('view.panel.layers', runtime)).toBe(false);
    expect(runCommand('view.panel.plugins', runtime)).toBe(false);
    expect(leftPanel.getState().open).toBe('layers');
  });

  it.each<[PanelId, string]>([
    ['layers', 'Layers'],
    ['assets', 'Assets'],
    ['plugins', 'Plugins'],
  ])('labels %s: Show when another or no panel is open, Hide when it is', (id, title) => {
    const command = PANEL_COMMANDS[id];
    expect(commandLabel(command, CLEAN, 'mac')).toBe(`Show ${title} Panel`);
    for (const other of PANEL_IDS.filter((candidate) => candidate !== id)) {
      expect(commandLabel(command, { ...CLEAN, openPanel: other }, 'other')).toBe(`Show ${title} Panel`);
    }
    expect(commandLabel(command, { ...CLEAN, openPanel: id }, 'mac')).toBe(`Hide ${title} Panel`);
    expect(commandLabel(command, { ...CLEAN, openPanel: id }, 'other')).toBe(`Hide ${title} Panel`);
    expect(appCommand(command)).not.toHaveProperty('checked');
  });

  it('reads the open panel into the state, and the comparison sees it change', () => {
    const { runtime, leftPanel } = panelSetup();
    const before = readCommandState(runtime);
    expect(before.openPanel).toBeNull();

    leftPanel.previewWidth(300);
    expect(sameState(before, readCommandState(runtime))).toBe(true); // a width change shows nowhere
    leftPanel.togglePanel('plugins');
    const after = readCommandState(runtime);
    expect(after.openPanel).toBe('plugins');
    expect(sameState(before, after)).toBe(false);
  });
});

describe('two-state labels', () => {
  const STATES: Partial<CommandState>[] = [
    {},
    { busy: true },
    { dialogOpen: true },
    { selectionCount: 1 },
    { selectionCount: 3, canUndo: true, undoLabel: 'Move', canRedo: true, redoLabel: 'Move', canRevert: true },
    { openPanel: 'layers' },
    { openPanel: 'plugins', busy: true },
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

describe('zoom commands on a real runtime (#14, slice 14a)', () => {
  const zoom = (runtime: ReturnType<typeof setup>['runtime']) => runtime.view.getState().viewport;

  it('step, set and fit through the view store, about the canvas center', () => {
    const { runtime, edit } = setup();
    runtime.view.setSize({ width: 1000, height: 600 });
    expect(runCommand('view.zoomIn', runtime)).toBe(true);
    expect(zoom(runtime)).toEqual({ zoom: 1.5, panX: -250, panY: -150 });
    expect(runCommand('view.zoomOut', runtime)).toBe(true);
    expect(zoom(runtime).zoom).toBe(1);
    expect(zoom(runtime).panX).toBeCloseTo(0, 9);
    runCommand('view.zoom200', runtime);
    expect(zoom(runtime).zoom).toBe(2);
    runCommand('view.zoom100', runtime);
    expect(zoom(runtime).zoom).toBe(1);

    expect(readCommandState(runtime).hasContent).toBe(false);
    expect(runCommand('view.zoomFit', runtime)).toBe(false);
    edit(); // a 375 x 812 artboard at the origin
    expect(readCommandState(runtime).hasContent).toBe(true);
    expect(runCommand('view.zoomFit', runtime)).toBe(true);
    expect(zoom(runtime).zoom).toBeCloseTo(520 / 812, 12);

    runtime.editor.setSelection({ ids: [] }); // `node.insert` selected the artboard
    expect(runCommand('view.zoomSelection', runtime)).toBe(false);
    runtime.editor.setSelection({ ids: ['a'] });
    runCommand('view.zoom100', runtime);
    expect(runCommand('view.zoomSelection', runtime)).toBe(true);
    expect(zoom(runtime).zoom).toBeCloseTo(520 / 812, 12);
  });

  it('set the dropdown presets 25%, 50% and 400% about the canvas center, also at the ends of the range', () => {
    const { runtime } = setup();
    runtime.view.setSize({ width: 1000, height: 600 });
    for (const [id, factor] of [
      ['view.zoom25', 0.25],
      ['view.zoom50', 0.5],
      ['view.zoom400', 4],
      ['view.zoom100', 1],
    ] as const) {
      expect(runCommand(id, runtime)).toBe(true);
      const { zoom: z, panX, panY } = zoom(runtime);
      expect(z).toBe(factor);
      // The page point at the canvas center is where it was: (500, 300) at 100% with no pan.
      expect((500 - panX) / z).toBeCloseTo(500, 9);
      expect((300 - panY) / z).toBeCloseTo(300, 9);
    }
    runtime.view.setViewport({ zoom: 64, panX: 0, panY: 0 });
    expect(runCommand('view.zoom25', runtime)).toBe(true);
    runtime.view.setViewport({ zoom: 0.025, panX: 0, panY: 0 });
    expect(runCommand('view.zoom400', runtime)).toBe(true);
  });

  it('read the zoom for the checked preset', () => {
    const { runtime } = setup();
    runtime.view.setViewport({ zoom: 2, panX: 0, panY: 0 });
    expect(readCommandState(runtime).zoom).toBe(2);
  });

  it('turn Zoom In off at the highest zoom and Zoom Out at the lowest', () => {
    const { runtime } = setup();
    runtime.view.setViewport({ zoom: 64, panX: 0, panY: 0 });
    expect(readCommandState(runtime)).toMatchObject({ canZoomIn: false, canZoomOut: true });
    expect(runCommand('view.zoomIn', runtime)).toBe(false);
    runtime.view.setViewport({ zoom: 0.025, panX: 0, panY: 0 });
    expect(readCommandState(runtime)).toMatchObject({ canZoomIn: true, canZoomOut: false });
    expect(runCommand('view.zoomOut', runtime)).toBe(false);
  });

  it('are reset to 100% by New, Open and Close, and kept by Save', async () => {
    const { runtime } = setup();
    const zoomed = { zoom: 3, panX: 40, panY: -20 };
    const after: Record<string, unknown> = {};
    for (const id of ['file.new', 'file.open', 'file.close'] as const) {
      runtime.view.setViewport(zoomed);
      await runtime.run(id);
      after[id] = zoom(runtime);
    }
    const reset = { zoom: 1, panX: 0, panY: 0 };
    expect(after).toEqual({ 'file.new': reset, 'file.open': reset, 'file.close': reset });
    runtime.view.setViewport(zoomed);
    await runtime.run('file.save');
    expect(zoom(runtime)).toEqual(zoomed);
  });

  it('do nothing while a dialog is open', () => {
    const { runtime } = setup();
    runtime.dialogs.showError(INTERNAL_ERROR);
    expect(runCommand('view.zoom200', runtime)).toBe(false);
    expect(zoom(runtime).zoom).toBe(1);
  });
});

describe('File > Open Recent (#9, slice 9c-1)', () => {
  const entries = [
    { id: 'r2', name: 'Beta.bp', openedAt: 2 },
    { id: 'r1', name: 'Alpha.bp', openedAt: 1 },
  ];

  it.each<[string, Partial<CommandState>, boolean]>([
    ['an empty list', {}, false],
    ['entries', { recent: entries }, true],
    ['entries while busy', { recent: entries, busy: true }, false],
    ['entries with a dialog open', { recent: entries, dialogOpen: true }, false],
  ])('Clear Recent with %s: enabled %s', (_name, state, enabled) => {
    expect(isEnabled('file.clearRecent', { ...CLEAN, ...state })).toBe(enabled);
  });

  it('Clear Recent reads Clear Menu in the macOS structure only', () => {
    expect(commandLabel('file.clearRecent', CLEAN, 'mac')).toBe('Clear Menu');
    expect(commandLabel('file.clearRecent', CLEAN, 'other')).toBe('Clear Recent');
  });

  it('no command id starts with file.openRecent.', () => {
    expect(Object.keys(APP_COMMANDS).filter((id) => id.startsWith('file.openRecent.'))).toEqual([]);
  });

  function recentSetup() {
    const store = createMemoryRecent();
    const runtime = createDocumentRuntime(createFakePlatform({}, {}, null, undefined, store.recent));
    const openRecent = vi.spyOn(runtime, 'openRecent').mockResolvedValue();
    return { runtime, openRecent };
  }

  it('runMenuItem opens the entry at the position, in the list it is given, synchronously', () => {
    const { runtime, openRecent } = recentSetup();

    expect(runMenuItem('file.openRecent.1', runtime, entries)).toBe(true);

    expect(openRecent).toHaveBeenCalledExactlyOnceWith('r1');
  });

  it.each(['file.openRecent.none', 'file.openRecent.2', 'file.openRecent.-1', 'file.openRecent.01'] as const)(
    'runMenuItem does nothing for %s',
    (id) => {
      const { runtime, openRecent } = recentSetup();
      expect(runMenuItem(id as never, runtime, entries)).toBe(false);
      expect(openRecent).not.toHaveBeenCalled();
    },
  );

  it('runMenuItem refuses a recent row while a dialog is open', () => {
    const { runtime, openRecent } = recentSetup();
    runtime.dialogs.showShortcuts();
    expect(runMenuItem('file.openRecent.0', runtime, entries)).toBe(false);
    expect(openRecent).not.toHaveBeenCalled();
  });

  it('runMenuItem runs any other id as runCommand does', () => {
    const { runtime, openRecent } = recentSetup();
    const toggle = vi.spyOn(runtime.leftPanel, 'togglePanel');
    expect(runMenuItem('view.panel.layers', runtime, entries)).toBe(true);
    expect(toggle).toHaveBeenCalledWith('layers');
    expect(runMenuItem('app.about', runtime, entries)).toBe(false);
    expect(openRecent).not.toHaveBeenCalled();
  });

  it("readCommandState carries the store's array, the same object until it changes", async () => {
    const { runtime } = recentSetup();
    const before = readCommandState(runtime);
    expect(before.recent).toEqual([]);
    expect(sameState(before, readCommandState(runtime))).toBe(true);

    await runtime.recent.record(landing);

    const after = readCommandState(runtime);
    expect(after.recent.map((entry) => entry.name)).toEqual(['Landing.bp']);
    expect(sameState(before, after)).toBe(false);
  });

  it('Clear Recent empties the list', async () => {
    const { runtime } = recentSetup();
    await runtime.recent.record(landing);

    expect(runCommand('file.clearRecent', runtime)).toBe(true);

    expect(runtime.recent.getEntries()).toEqual([]);
  });
});

describe('while the Home screen is open (docs/ui/home-screen.md section 6)', () => {
  const full: CommandState = {
    ...CLEAN,
    homeOpen: true,
    canRevert: true,
    canUndo: true,
    canRedo: true,
    selectionCount: 1,
    hasContent: true,
    recent: [{ id: 'a', name: 'A.bp', openedAt: 1 }],
  };

  it('enables only New, Open, Clear Recent, Close, Exit and the Help items', () => {
    const enabled = (Object.keys(APP_COMMANDS) as AppCommandId[]).filter((id) => isEnabled(id, full));
    expect(enabled.sort()).toEqual(
      ['app.exit', 'file.clearRecent', 'file.close', 'file.new', 'file.open', 'help.shortcuts'].sort(),
    );
  });

  it('New from Home is off then, while busy and under a dialog, and on otherwise', () => {
    expect(isEnabled('file.newFromHome', CLEAN)).toBe(true);
    for (const state of [{ homeOpen: true }, { busy: true }, { dialogOpen: true }]) {
      expect(isEnabled('file.newFromHome', { ...CLEAN, ...state })).toBe(false);
    }
  });

  it('New from Home opens it', () => {
    const { runtime } = setup();
    expect(readCommandState(runtime).homeOpen).toBe(false);

    expect(runCommand('file.newFromHome', runtime)).toBe(true);

    expect(runtime.home.getState()).toBe(true);
    expect(readCommandState(runtime).homeOpen).toBe(true);
  });
});
