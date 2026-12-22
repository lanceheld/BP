import { describe, expect, it } from 'vitest';
import { createDocumentRuntime } from '../document/runtime';
import { createFakePlatform } from '../testing/fake-platform';
import { insertArtboard } from '../testing/insert-artboard';
import { createLeftPanelStore } from '../shell/leftPanelStore';
import type { OsId } from '../shell/platform';
import { APP_COMMANDS, appCommand, isPlanned, type AppCommandId } from './app-commands';
import { bindings } from './keymap';
import { shortcutGroups } from './shortcut-list';
import { formatKeys, shortcutFor } from './shortcuts';

const rowsOf = (os: OsId) => shortcutGroups(os).flatMap((group) => group.rows);
const labelOf = (os: OsId, id: AppCommandId) => rowsOf(os).find((row) => row.id === id)?.label;

describe.each<OsId>(['mac', 'windows'])('the shortcut list on %s', (os) => {
  const bound = (Object.keys(APP_COMMANDS) as AppCommandId[]).filter((id) =>
    bindings(os).some((b) => b.id === id && b.primary),
  );

  it('has exactly the commands with a primary binding, each with its primary key', () => {
    const rows = rowsOf(os);
    expect(rows.map((row) => row.id).sort()).toEqual([...bound].sort());
    expect(rows.map((row) => formatKeys(row.keys, os))).toEqual(
      rows.map((row) => formatKeys(shortcutFor(row.id, os) as NonNullable<ReturnType<typeof shortcutFor>>, os)),
    );
  });

  it('has a heading for every bound prefix, in the spec’s order, and no empty group', () => {
    const groups = shortcutGroups(os);
    expect(new Set(groups.map((group) => group.id))).toEqual(new Set(bound.map((id) => id.split('.')[0])));
    const order = ['Tools', 'File', 'Edit', 'Object', 'View', 'Window', 'Help'];
    const headings = groups.map((group) => group.heading);
    expect(headings).toEqual(order.filter((heading) => headings.includes(heading)));
    expect(groups.filter((group) => group.rows.length === 0)).toEqual([]);
  });

  it('keeps the order of APP_COMMANDS within a group', () => {
    for (const group of shortcutGroups(os)) {
      const ids = group.rows.map((row) => row.id);
      expect(ids).toEqual(bound.filter((id) => ids.includes(id)));
    }
  });

  it('has labels that are unique in their group and end in no ellipsis', () => {
    for (const group of shortcutGroups(os)) {
      const labels = group.rows.map((row) => row.label);
      expect(new Set(labels).size).toBe(labels.length);
      expect(labels.filter((label) => label.includes('…'))).toEqual([]);
    }
  });

  it.each<[AppCommandId, string]>([
    ['file.new', 'New'],
    ['file.saveAs', 'Save As'],
    ['edit.undo', 'Undo'],
    ['edit.redo', 'Redo'],
    ['view.panel.layers', 'Show / Hide Layers Panel'],
    ['view.panel.assets', 'Show / Hide Assets Panel'],
    ['view.zoom100', 'Zoom to 100%'],
    ['view.zoom200', 'Zoom to 200%'],
    ['object.align.left', 'Align: Left'],
    ['object.path.add', 'Path: Add'],
    ['object.arrange.bringToFront', 'Arrange: Bring to Front'],
    ['object.distribute.horizontal', 'Distribute: Horizontally'],
    ['object.scroll.horizontal', 'Scroll Group: Horizontal'],
    ['file.export.batch', 'Export: Batch'],
    ['view.guides.lock', 'Guides: Lock / Unlock All Guides'],
    ['tool.select', 'Select'],
  ])('labels %s "%s"', (id, label) => {
    expect(labelOf(os, id)).toBe(label);
  });

  it('marks exactly the planned commands', () => {
    const rows = rowsOf(os);
    expect(rows.filter((row) => row.planned).map((row) => row.id)).toEqual(
      rows.filter((row) => isPlanned(appCommand(row.id))).map((row) => row.id),
    );
    expect(rows.find((row) => row.id === 'file.save')?.planned).toBe(false);
    expect(rows.find((row) => row.id === 'object.group')?.planned).toBe(true);
  });

  it('is the same whatever the document, selection or open panel', () => {
    const before = shortcutGroups(os);
    const runtime = createDocumentRuntime(createFakePlatform(), { leftPanel: createLeftPanelStore() });
    insertArtboard(runtime.editor);
    runtime.editor.setSelection({ ids: ['a'] });
    runtime.leftPanel.togglePanel('layers');
    expect(shortcutGroups(os)).toEqual(before);
  });
});

it('lists Blank Page Help on Windows only, and never the window itself', () => {
  expect(rowsOf('windows').map((row) => row.id)).toContain('help.docs');
  expect(rowsOf('mac').map((row) => row.id)).not.toContain('help.docs');
  for (const os of ['mac', 'windows', 'linux'] as const) {
    expect(rowsOf(os).map((row) => row.id)).not.toContain('help.shortcuts');
  }
});
