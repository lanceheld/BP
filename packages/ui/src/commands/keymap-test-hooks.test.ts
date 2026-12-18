import { describe, expect, it } from 'vitest';
import { bindings } from './keymap';
import { keymapHooks, registerKeymap } from './keymap-test-hooks';

describe('window.__bpTest.keymap', () => {
  it('throws until registered, and again once unregistered', () => {
    expect(() => keymapHooks()).toThrow('the keymap is not ready');
    const { unregister } = registerKeymap('mac');
    expect(() => keymapHooks()).not.toThrow();
    unregister();
    expect(() => keymapHooks()).toThrow('the keymap is not ready');
  });

  it('lists every binding of the OS it was registered with, extra keys too', () => {
    const { unregister } = registerKeymap('windows');
    const list = keymapHooks().bindings();
    expect(list).toEqual(bindings('windows').map((b) => ({ ...b })));
    expect(list.filter((b) => b.id === 'edit.delete')).toEqual([
      { id: 'edit.delete', keys: 'Delete', primary: true, repeat: false, context: 'app' },
      { id: 'edit.delete', keys: 'Backspace', primary: false, repeat: false, context: 'app' },
    ]);
    unregister();
    registerKeymap('mac');
    expect(keymapHooks().bindings()[0]).toEqual(bindings('mac')[0]);
  });

  it('logs what was recorded, oldest first, until cleared', () => {
    const { record, unregister } = registerKeymap('mac');
    record({ id: 'tool.select', keys: 'V', outcome: 'planned' });
    record({ id: 'edit.undo', keys: 'Mod+Z', outcome: 'disabled' });
    const hooks = keymapHooks();
    const log = hooks.log();
    expect(log).toEqual([
      { id: 'tool.select', keys: 'V', outcome: 'planned' },
      { id: 'edit.undo', keys: 'Mod+Z', outcome: 'disabled' },
    ]);
    log.pop();
    expect(hooks.log()).toHaveLength(2); // a copy
    hooks.clear();
    expect(hooks.log()).toEqual([]);
    unregister();
  });

  it('a stale registration does not unregister a newer one', () => {
    const first = registerKeymap('mac');
    registerKeymap('windows');
    first.unregister();
    expect(keymapHooks().bindings()).toHaveLength(bindings('windows').length);
  });
});
