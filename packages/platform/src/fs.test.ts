import { describe, expect, it } from 'vitest';
import { isPlatformFsErrorCode, PlatformFsError } from './fs';

describe('PlatformFsError', () => {
  it('carries code, message, detail and cause', () => {
    const cause = { code: 'no_space' };
    const error = new PlatformFsError('no_space', 'Not enough disk space', 'ENOSPC', { cause });

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(PlatformFsError);
    expect(error.name).toBe('PlatformFsError');
    expect(error.code).toBe('no_space');
    expect(error.message).toBe('Not enough disk space');
    expect(error.detail).toBe('ENOSPC');
    expect(error.cause).toBe(cause);
    expect(String(error)).toBe('PlatformFsError: Not enough disk space');
  });

  it('defaults the message to the code and omits an absent detail', () => {
    const error = new PlatformFsError('not_granted');

    expect(error.message).toBe('not_granted');
    expect('detail' in error).toBe(false);
    expect(error.cause).toBeUndefined();
  });
});

describe('isPlatformFsErrorCode', () => {
  it('accepts exactly the codes Rust and the adapters produce', () => {
    const codes = [
      'not_granted',
      'not_found',
      'permission_denied',
      'no_space',
      'in_use',
      'too_large',
      'unsupported',
      'io',
    ];
    const others = ['', 'IO', 'exploded', 1, null, undefined, {}];

    expect(codes.filter((code) => !isPlatformFsErrorCode(code))).toEqual([]);
    expect(others.filter((value) => isPlatformFsErrorCode(value))).toEqual([]);
  });
});
