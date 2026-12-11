import { MIGRATIONS, type Migration } from './migrations';
import { describe, SCHEMA_VERSION } from './schema';
import type { LoadError } from './serialize';

export type { Migration } from './migrations';

export type MigrateResult = { ok: true; doc: unknown; from: number } | { ok: false; error: LoadError };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Brings raw (untyped) document JSON forward to `target`, one step at a time. Reads
 * `schemaVersion` (an integer ≥ 1); newer than `target` → `versionTooNew`; a missing step →
 * `migrationMissing`. Each step must set `schemaVersion` to its `to`. Does not validate the
 * result; the caller does that against the current schema.
 */
export function migrate(
  raw: unknown,
  registry: readonly Migration[] = MIGRATIONS,
  target = SCHEMA_VERSION,
): MigrateResult {
  if (!isRecord(raw)) {
    return { ok: false, error: { kind: 'versionInvalid', message: 'document must be a JSON object' } };
  }
  const found = raw.schemaVersion;
  if (typeof found !== 'number' || !Number.isInteger(found) || found < 1) {
    return {
      ok: false,
      error: { kind: 'versionInvalid', message: `schemaVersion must be an integer ≥ 1, got ${describe(found)}` },
    };
  }
  if (found > target) {
    return { ok: false, error: { kind: 'versionTooNew', found, supported: target } };
  }
  let doc: Record<string, unknown> = raw;
  for (let version = found; version < target; version++) {
    const step = registry.find((m) => m.from === version);
    if (!step || step.to !== version + 1) {
      return {
        ok: false,
        error: { kind: 'migrationMissing', message: `no migration from schema v${version} to v${version + 1}` },
      };
    }
    doc = step.migrate(doc);
    if (doc.schemaVersion !== step.to) {
      return {
        ok: false,
        error: {
          kind: 'versionInvalid',
          message: `migration v${step.from}→v${step.to} did not set schemaVersion to ${step.to}`,
        },
      };
    }
  }
  return { ok: true, doc, from: found };
}
