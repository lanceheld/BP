import { describe, expect, it } from 'vitest';
import { detectOs, parseOsOverride, resolveOs, resolveShowHome } from './platform';

describe('detectOs', () => {
  it.each([
    [{ platform: 'Win32' }, 'windows'],
    [{ platform: 'MacIntel' }, 'mac'],
    [{ platform: 'Linux x86_64' }, 'linux'],
    [{ userAgentData: { platform: 'Windows' }, platform: 'Linux x86_64' }, 'windows'],
    [{ userAgentData: { platform: 'macOS' }, platform: 'Win32' }, 'mac'],
    [{ userAgentData: { platform: '' }, platform: 'MacIntel' }, 'mac'],
    [{ platform: '', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, 'windows'],
    [{ platform: 'iPad' }, 'mac'],
    [{ platform: '', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' }, 'mac'],
    [{ platform: 'Android' }, 'linux'],
    [{}, 'linux'],
    [{ platform: '', userAgent: '' }, 'linux'],
  ])('%j -> %s', (nav, expected) => {
    expect(detectOs(nav)).toBe(expected);
  });
});

describe('parseOsOverride', () => {
  it('accepts the three known values', () => {
    expect(parseOsOverride('?os=windows')).toBe('windows');
    expect(parseOsOverride('?x=1&os=mac')).toBe('mac');
    expect(parseOsOverride('?os=linux')).toBe('linux');
  });
  it('ignores missing, invalid and wrongly cased values', () => {
    expect(parseOsOverride('')).toBeNull();
    expect(parseOsOverride('?os=beos')).toBeNull();
    expect(parseOsOverride('?os=')).toBeNull();
    expect(parseOsOverride('?os=Windows')).toBeNull();
  });
});

describe('resolveOs', () => {
  const linux = { platform: 'Linux x86_64' };
  it('applies the override only when allowed', () => {
    expect(resolveOs(linux, '?os=mac', true)).toBe('mac');
    expect(resolveOs(linux, '?os=mac', false)).toBe('linux');
  });
  it('falls back to detection for invalid values', () => {
    expect(resolveOs({ platform: 'Win32' }, '?os=beos', true)).toBe('windows');
  });
});

describe('resolveShowHome', () => {
  it('skips Home for ?home=0 only, and only where the override is allowed', () => {
    expect(resolveShowHome('?os=mac&home=0', true)).toBe(false);
    expect(resolveShowHome('?home=0', false)).toBe(true);
    for (const search of ['', '?home=1', '?home=', '?home=false', '?os=mac']) {
      expect(resolveShowHome(search, true)).toBe(true);
    }
  });
});
