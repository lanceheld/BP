import { describe, expect, it } from 'vitest';
import { isCommand } from './command';

describe('isCommand', () => {
  it('accepts an object with a string type', () => {
    expect(isCommand({ type: 'node.move' })).toBe(true);
  });

  it('rejects anything else', () => {
    expect(isCommand(null)).toBe(false);
    expect(isCommand('node.move')).toBe(false);
    expect(isCommand({ type: 1 })).toBe(false);
  });
});
