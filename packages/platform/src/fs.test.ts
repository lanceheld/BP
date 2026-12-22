import { describe, expect, it } from 'vitest';
import fixture from './fs-error-codes.json';
import { isPlatformFsErrorCode, PlatformFsError, type PlatformFsErrorCode } from './fs';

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
  // Record<PlatformFsErrorCode, true> fails to compile if a code is missing or extra, so this
  // ties the TypeScript union to the fixture that bp-fs's Rust tests also read.
  const UNION: Record<PlatformFsErrorCode, true> = {
    not_granted: true,
    not_found: true,
    permission_denied: true,
    no_space: true,
    in_use: true,
    too_large: true,
    unsupported: true,
    io: true,
  };

  it('matches the shared fixture exactly', () => {
    const fromFixture = [...fixture.shared, ...(fixture.tsOnly as string[])].sort();

    expect(Object.keys(UNION).sort()).toEqual(fromFixture);
    expect(fixture.tsOnly).toEqual([]); // `unsupported` is shared since ADR 0022 §8
  });

  it('accepts every code and nothing else', () => {
    const others = ['', 'IO', 'exploded', 1, null, undefined, {}];

    expect(Object.keys(UNION).filter((code) => !isPlatformFsErrorCode(code))).toEqual([]);
    expect(others.filter((value) => isPlatformFsErrorCode(value))).toEqual([]);
  });
});
