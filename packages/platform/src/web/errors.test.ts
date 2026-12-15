import { describe, expect, it } from 'vitest';
import { PlatformFsError } from '../fs';
import { isAbortError, toFsError } from './errors';

describe('toFsError', () => {
  it.each([
    ['NotFoundError', 'not_found'],
    ['NotAllowedError', 'permission_denied'],
    ['SecurityError', 'permission_denied'],
    ['QuotaExceededError', 'no_space'],
    ['NoModificationAllowedError', 'in_use'],
    ['NotReadableError', 'io'],
    ['InvalidStateError', 'io'],
    ['AbortError', 'io'],
  ])('maps %s to %s', (name, code) => {
    const cause = new DOMException('details', name);
    const error = toFsError(cause, 'Could not write');

    expect(error).toBeInstanceOf(PlatformFsError);
    expect(error).toMatchObject({ code, message: 'Could not write', detail: `${name}: details`, cause });
  });

  it('maps by name, so an exception from another realm works', () => {
    expect(toFsError({ name: 'NotFoundError', message: 'gone' }, 'x').code).toBe('not_found');
  });

  it('maps TypeError and values that are not errors to io', () => {
    expect(toFsError(new TypeError('bad'), 'x')).toMatchObject({ code: 'io', detail: 'TypeError: bad' });
    expect(toFsError('boom', 'x')).toMatchObject({ code: 'io', detail: 'boom' });
    expect(toFsError(null, 'x')).toMatchObject({ code: 'io', detail: 'null' });
    expect(toFsError({ name: 'Odd' }, 'x')).toMatchObject({ code: 'io', detail: 'Odd: ' });
  });

  it('keeps a PlatformFsError', () => {
    const error = new PlatformFsError('too_large');
    expect(toFsError(error, 'x')).toBe(error);
  });
});

describe('isAbortError', () => {
  it('is true for AbortError only', () => {
    expect(isAbortError(new DOMException('', 'AbortError'))).toBe(true);
    expect(isAbortError(new DOMException('', 'SecurityError'))).toBe(false);
    expect(isAbortError(undefined)).toBe(false);
  });
});
