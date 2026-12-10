import { describe, expect, it } from 'vitest';
import { isPlatformKind } from './platform';

describe('isPlatformKind', () => {
  it('accepts the known platform kinds', () => {
    expect(isPlatformKind('tauri')).toBe(true);
    expect(isPlatformKind('web')).toBe(true);
  });

  it('rejects anything else', () => {
    expect(isPlatformKind('electron')).toBe(false);
    expect(isPlatformKind(undefined)).toBe(false);
  });
});
