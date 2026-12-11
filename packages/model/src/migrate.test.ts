import { describe, expect, it, vi } from 'vitest';
import { migrate, type Migration } from './migrate';
import { MIGRATIONS } from './migrations';
import { SCHEMA_VERSION } from './schema';

// Synthetic, test-only chain (ADR 0002 §5). Nothing here ships in the product registry.
const v1ToV2: Migration = {
  from: 1,
  to: 2,
  migrate: ({ title, ...rest }) => ({ ...rest, name: title, schemaVersion: 2 }),
};
const v2ToV3: Migration = {
  from: 2,
  to: 3,
  migrate: (doc) => ({ ...doc, tags: [], schemaVersion: 3 }),
};
// Deliberately out of order: migrate must pick steps by `from`, not by array position.
const CHAIN = [v2ToV3, v1ToV2];

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

describe('migrate', () => {
  it('the product registry is empty at v1', () => {
    expect(SCHEMA_VERSION).toBe(1);
    expect(MIGRATIONS).toEqual([]);
  });

  it('is the identity for a current-version document', () => {
    const raw = { schemaVersion: 1, x: 1 };
    expect(migrate(raw)).toStrictEqual({ ok: true, doc: raw, from: 1 });
  });

  it('applies every step in order from the found version to the target', () => {
    const raw = deepFreeze({ schemaVersion: 1, title: 'Old', nested: { a: [1] } });
    const result = migrate(raw, CHAIN, 3);
    expect(result).toStrictEqual({
      ok: true,
      doc: { schemaVersion: 3, name: 'Old', nested: { a: [1] }, tags: [] },
      from: 1,
    });
  });

  it('starts from an intermediate version', () => {
    const spy = vi.spyOn(v1ToV2, 'migrate');
    const result = migrate(deepFreeze({ schemaVersion: 2, name: 'Mid' }), CHAIN, 3);
    expect(result).toStrictEqual({ ok: true, doc: { schemaVersion: 3, name: 'Mid', tags: [] }, from: 2 });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('does not mutate its input (steps run on deep-frozen input)', () => {
    const raw = deepFreeze({ schemaVersion: 1, title: 'T' });
    const before = JSON.stringify(raw);
    migrate(raw, CHAIN, 3);
    expect(JSON.stringify(raw)).toBe(before);
  });

  it('reports a version newer than the target', () => {
    expect(migrate({ schemaVersion: 4 }, CHAIN, 3)).toStrictEqual({
      ok: false,
      error: { kind: 'versionTooNew', found: 4, supported: 3 },
    });
  });

  it('reports a gap in the chain', () => {
    const result = migrate({ schemaVersion: 1 }, [v2ToV3], 3);
    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'migrationMissing', message: 'no migration from schema v1 to v2' },
    });
  });

  it('reports a step that skips a version', () => {
    const skip: Migration = { from: 1, to: 3, migrate: (d) => ({ ...d, schemaVersion: 3 }) };
    expect(migrate({ schemaVersion: 1 }, [skip], 3)).toMatchObject({ ok: false, error: { kind: 'migrationMissing' } });
  });

  it('reports a step that forgets to set schemaVersion', () => {
    const lazy: Migration = { from: 1, to: 2, migrate: (d) => ({ ...d }) };
    expect(migrate({ schemaVersion: 1 }, [lazy], 2)).toMatchObject({ ok: false, error: { kind: 'versionInvalid' } });
  });

  it.each([
    [null],
    [[]],
    ['x'],
    [{}],
    [{ schemaVersion: 0 }],
    [{ schemaVersion: -1 }],
    [{ schemaVersion: 1.5 }],
    [{ schemaVersion: '1' }],
  ])('reports an invalid version for %j', (raw) => {
    expect(migrate(raw, CHAIN, 3)).toMatchObject({ ok: false, error: { kind: 'versionInvalid' } });
  });
});
