import { describe, expect, it } from 'vitest';
import { CommandRegistry, defineCommand } from './registry';

describe('registry', () => {
  it('registers, looks up and rejects duplicates', () => {
    const def = defineCommand({ type: 'a.b', label: 'AB', run() {} });
    const registry = new CommandRegistry();
    registry.register(def);
    expect(registry.get('a.b')).toBe(def);
    expect(registry.get('a.c')).toBeUndefined();
    expect(() => registry.register(def)).toThrow(/already registered/);
  });

  it('rejects badly formed types', () => {
    for (const type of ['move', 'Node.move', 'node..move', '']) {
      expect(() => defineCommand({ type, label: 'x', run() {} })).toThrow(TypeError);
    }
  });
});
