/**
 * One forward step of the document format. `to` = `from + 1`; `migrate` is pure, must not
 * mutate its input, and sets `schemaVersion` to `to` itself.
 */
export interface Migration {
  from: number;
  to: number;
  migrate(doc: Record<string, unknown>): Record<string, unknown>;
}

/**
 * The product registry, oldest first. One file per step (`v1-to-v2.ts`, …). Empty while the
 * schema is at v1 (ADR 0002 §5); the framework is tested with a synthetic, test-only chain.
 */
export const MIGRATIONS: readonly Migration[] = [];
