import { describe, expect, it } from 'vitest';
import { BP_ERROR_MESSAGES, boundEntryName, bpError, BpFormatError } from './errors';

const ch = (code: number) => String.fromCharCode(code);

describe('boundEntryName', () => {
  it('keeps every valid entry name whole', () => {
    const name = `resources/${'a'.repeat(64)}`;
    expect(boundEntryName(name)).toBe(name);
  });

  it('cuts long names to 80 characters plus an ellipsis, by code point', () => {
    expect(boundEntryName('x'.repeat(81))).toBe('x'.repeat(80) + ch(0x2026));
    const emoji = String.fromCodePoint(0x1f600);
    expect(boundEntryName(emoji.repeat(81))).toBe(emoji.repeat(80) + ch(0x2026));
  });

  it('writes control characters and line separators as \\uXXXX', () => {
    const name = ['a', ch(0), ch(10), ch(0x1b), ch(0x7f), ch(0x85), ch(0x2028), ch(0x2029), 'b'].join('');
    expect(boundEntryName(name)).toBe('a\\u0000\\u000a\\u001b\\u007f\\u0085\\u2028\\u2029b');
  });
});

describe('bpError', () => {
  it('uses the default message and keeps the cause', () => {
    const cause = new Error('inner');
    const error = bpError('duplicate_entry', { entry: 'document.json' }, cause);
    expect(error).toBeInstanceOf(BpFormatError);
    expect(error.name).toBe('BpFormatError');
    expect(error.message).toBe(BP_ERROR_MESSAGES.duplicate_entry);
    expect(error.cause).toBe(cause);
    expect(error.detail).toEqual({ entry: 'document.json' });
    expect('cause' in bpError('corrupt')).toBe(false);
  });

  it('accepts a custom message', () => {
    expect(new BpFormatError('corrupt', 'custom').message).toBe('custom');
  });
});
