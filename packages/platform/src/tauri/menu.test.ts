import type { InvokeArgs } from '@tauri-apps/api/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuNode } from '../menu';
import type { Invoke } from './fs';
import { createTauriMenuBar } from './menu';

const log = vi.spyOn(console, 'error');
beforeEach(() => {
  log.mockReset();
});
afterEach(() => {
  expect(log).not.toHaveBeenCalled(); // a test that expects a log resets it
});

const item = (id: string, label = id, enabled = true): MenuNode => ({
  kind: 'item',
  id,
  label,
  keys: null,
  enabled,
  checked: null,
});
const bar = (undo: MenuNode = item('edit.undo', 'Undo', false)): MenuNode[] => [
  {
    kind: 'submenu',
    id: 'edit',
    label: 'Edit',
    items: [undo, { kind: 'separator' }, { kind: 'submenu', id: 'inner', label: 'Inner', items: [item('deep')] }],
  },
  { kind: 'submenu', id: 'app', label: 'App', items: [{ kind: 'system', role: 'quit' }, item('file.new', 'New')] },
];
const undo = (label: string, enabled: boolean) => bar(item('edit.undo', label, enabled));

type Handler = (cmd: string, args?: InvokeArgs) => unknown;

/** `invoke` that waits for `release()` when `hold` is true, so a call can stay in flight. */
function setup(handler: Handler = () => null) {
  const calls: [string, InvokeArgs | undefined][] = [];
  const gates: (() => void)[] = [];
  let hold = false;
  const invoke = (async (cmd: string, args?: InvokeArgs) => {
    calls.push([cmd, args]);
    if (hold) {
      await new Promise<void>((resolve) => gates.push(resolve));
    }
    return handler(cmd, args);
  }) as Invoke;
  let click: (id: string) => void = () => {
    throw new Error('no channel');
  };
  const channel = { toJSON: () => '__CHANNEL__:1' };
  const createChannel = vi.fn<(onMessage: (id: string) => void) => unknown>((onMessage) => {
    click = onMessage;
    return channel;
  });
  return {
    bar: createTauriMenuBar(invoke, createChannel),
    channel,
    createChannel,
    calls,
    click: (id: string) => click(id),
    hold: (on: boolean) => {
      hold = on;
    },
    release: () => gates.splice(0).forEach((open) => open()),
  };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

describe('createTauriMenuBar', () => {
  it('sends all the nodes with the first show', async () => {
    const { bar: menu, calls, channel } = setup();
    const nodes = bar();
    await menu.show(nodes, () => {});
    expect(calls).toEqual([['menu_set', { nodes, onCommand: channel }]]);
  });

  it('then sends only the items whose label or enabled changed, by id', async () => {
    const { bar: menu, calls } = setup();
    await menu.show(bar(), () => {});
    await menu.show(undo('Undo Move', true), () => {});
    await menu.show(undo('Undo Move', false), () => {});
    expect(calls.slice(1)).toEqual([
      ['menu_update', { items: [{ id: 'edit.undo', label: 'Undo Move', enabled: true }] }],
      ['menu_update', { items: [{ id: 'edit.undo', label: 'Undo Move', enabled: false }] }],
    ]);
  });

  it('finds items in nested submenus', async () => {
    const { bar: menu, calls } = setup();
    await menu.show(bar(), () => {});
    const changed = bar();
    const inner = (changed[0] as { items: MenuNode[] }).items[2] as { items: MenuNode[] };
    inner.items = [item('deep', 'Deeper')];
    await menu.show(changed, () => {});
    expect(calls[1]).toEqual(['menu_update', { items: [{ id: 'deep', label: 'Deeper', enabled: true }] }]);
  });

  it('sends nothing when nothing changed', async () => {
    const { bar: menu, calls } = setup();
    await menu.show(bar(), () => {});
    await menu.show(bar(), () => {});
    await menu.show(bar(), () => {});
    expect(calls.map(([cmd]) => cmd)).toEqual(['menu_set']);
  });

  it('sends the whole bar again for an item that the bar did not have', async () => {
    const { bar: menu, calls } = setup();
    await menu.show(bar(), () => {});
    const more: MenuNode[] = [...bar(), { kind: 'submenu', id: 'new', label: 'New', items: [item('stranger')] }];
    await menu.show(more, () => {});
    expect(calls.map(([cmd]) => cmd)).toEqual(['menu_set', 'menu_set']);
    expect(calls[1]?.[1]).toMatchObject({ nodes: more });
  });

  it('sends one update with the newest of three states that arrive during one call', async () => {
    const { bar: menu, calls, hold, release } = setup();
    await menu.show(bar(), () => {});
    hold(true);
    const first = menu.show(undo('Undo A', true), () => {});
    const second = menu.show(undo('Undo B', true), () => {});
    const third = menu.show(undo('Undo C', true), () => {});
    await settle();
    expect(calls).toHaveLength(2); // the first update is in flight
    hold(false);
    release();
    await Promise.all([first, second, third]);
    expect(calls.slice(1)).toEqual([
      ['menu_update', { items: [{ id: 'edit.undo', label: 'Undo A', enabled: true }] }],
      ['menu_update', { items: [{ id: 'edit.undo', label: 'Undo C', enabled: true }] }],
    ]);
  });

  it('compares the newest state with what was last sent: a state that is undone meanwhile sends nothing', async () => {
    const { bar: menu, calls, hold, release } = setup();
    await menu.show(bar(), () => {});
    hold(true);
    const first = menu.show(undo('Undo', false), () => {}); // same as sent: nothing to send
    const second = menu.show(undo('Undo', false), () => {});
    release();
    await Promise.all([first, second]);
    expect(calls).toHaveLength(1);
  });

  it('logs a failed update and sends the whole bar again, on a new channel', async () => {
    const {
      bar: menu,
      calls,
      createChannel,
    } = setup((cmd) => {
      if (cmd === 'menu_update') {
        throw new Error('no such item');
      }
      return null;
    });
    await menu.show(bar(), () => {});
    const nodes = undo('Undo Move', true);
    await expect(menu.show(nodes, () => {})).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledOnce();
    log.mockReset();
    expect(calls.map(([cmd]) => cmd)).toEqual(['menu_set', 'menu_update', 'menu_set']);
    expect(calls[2]?.[1]).toMatchObject({ nodes });
    expect(createChannel).toHaveBeenCalledTimes(2);

    await menu.show(undo('Undo Move', true), () => {}); // what Rust has now: nothing to send
    expect(calls).toHaveLength(3);
  });

  it('rejects show if an update and the whole bar after it both fail', async () => {
    let broken = false;
    const { bar: menu } = setup((cmd) => {
      if (cmd === 'menu_update' || broken) {
        throw new Error('broken');
      }
      return null;
    });
    await menu.show(bar(), () => {});
    broken = true;
    await expect(menu.show(undo('Undo Move', true), () => {})).rejects.toThrow('broken');
    expect(log).toHaveBeenCalledOnce();
    log.mockReset();
  });

  it('sends the whole bar again, on a new channel, when the structure changes', async () => {
    const { bar: menu, calls, createChannel, click } = setup();
    const rows = (...labels: string[]): MenuNode[] => [
      {
        kind: 'submenu',
        id: 'file',
        label: 'File',
        items: [
          ...labels.map((label, n) => item(`file.openRecent.${n}`, label)),
          { kind: 'separator' },
          item('file.clearRecent', 'Clear Menu'),
        ],
      },
      { kind: 'submenu', id: 'app', label: 'App', items: [{ kind: 'system', role: 'quit' }] },
    ];
    const first = vi.fn<(id: string) => void>();
    const second = vi.fn<(id: string) => void>();
    await menu.show(rows('A.bp'), first);
    const two = rows('B.bp', 'A.bp');
    await menu.show(two, second);
    expect(calls[1]).toEqual(['menu_set', { nodes: two, onCommand: expect.anything() }]);
    expect(createChannel).toHaveBeenCalledTimes(2);
    click('file.openRecent.1');
    expect(second.mock.calls).toEqual([['file.openRecent.1']]);
    expect(first).not.toHaveBeenCalled();

    // A reorder with the same number of rows is only a label change.
    await menu.show(rows('A.bp', 'B.bp'), second);
    expect(calls[2]).toEqual([
      'menu_update',
      {
        items: [
          { id: 'file.openRecent.0', label: 'A.bp', enabled: true },
          { id: 'file.openRecent.1', label: 'B.bp', enabled: true },
        ],
      },
    ]);
    // A separator or a system item that moves is a structure change too.
    await menu.show([...rows('A.bp', 'B.bp')].reverse(), second);
    expect(calls[3]?.[0]).toBe('menu_set');
    expect(createChannel).toHaveBeenCalledTimes(3);
  });

  it('resolves show only once the newest state has been sent', async () => {
    const { bar: menu, calls, hold, release } = setup();
    await menu.show(bar(), () => {});
    hold(true);
    let done = false;
    const shown = menu
      .show(undo('Undo A', true), () => {})
      .then(() => {
        done = true;
      });
    await settle();
    expect(done).toBe(false);
    release();
    await shown;
    expect(done).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('rejects show if menu_set fails, and tries menu_set again with the next show', async () => {
    let fail = true;
    const { bar: menu, calls } = setup(() => {
      if (fail) {
        throw new Error('this system does not use the native menu bar');
      }
      return null;
    });
    await expect(menu.show(bar(), () => {})).rejects.toThrow('native menu bar');
    fail = false;
    await menu.show(bar(), () => {});
    expect(calls.map(([cmd]) => cmd)).toEqual(['menu_set', 'menu_set']);
  });

  it('calls the newest onCommand with the id of a click, on one channel', async () => {
    const { bar: menu, click, createChannel } = setup();
    const first = vi.fn<(id: string) => void>();
    const second = vi.fn<(id: string) => void>();
    await menu.show(bar(), first);
    click('file.new');
    await menu.show(undo('Undo', true), second);
    click('edit.undo');
    expect(first.mock.calls).toEqual([['file.new']]);
    expect(second.mock.calls).toEqual([['edit.undo']]);
    expect(createChannel).toHaveBeenCalledOnce();
  });
});
