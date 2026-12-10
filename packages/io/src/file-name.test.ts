import { describe, expect, it } from 'vitest';
import { isBpFileName } from './file-name';

describe('isBpFileName', () => {
  it('accepts .bp files in any case', () => {
    expect(isBpFileName('design.bp')).toBe(true);
    expect(isBpFileName('Design.BP')).toBe(true);
  });

  it('rejects other names', () => {
    expect(isBpFileName('design.svg')).toBe(false);
    expect(isBpFileName('.bp')).toBe(false);
  });
});
