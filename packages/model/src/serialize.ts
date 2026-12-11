import { migrate } from './migrate';
import { SCHEMA_VERSION, type BpDocument } from './schema';
import { validateDocument, type ValidationIssue } from './validate';

export type LoadError =
  | { kind: 'json'; message: string }
  /** "Made with a newer Blank Page". */
  | { kind: 'versionTooNew'; found: number; supported: number }
  | { kind: 'versionInvalid' | 'migrationMissing'; message: string }
  | { kind: 'schema' | 'reference'; issues: ValidationIssue[] };

export type DeserializeResult = { ok: true; doc: BpDocument; migratedFrom?: number } | { ok: false; error: LoadError };

/**
 * Canonical JSON: object keys sorted by UTF-16 code unit at every level, arrays in order,
 * numbers in `JSON.stringify`'s shortest round-tripping form (`-0` → `0`), `undefined`
 * object members omitted. Same value ⇒ byte-identical output. Throws on non-finite numbers
 * and non-JSON values.
 */
export function canonicalStringify(value: unknown, pretty = false): string {
  return write(value, pretty ? '\n' : '');
}

function write(value: unknown, newline: string): string {
  if (value === null) {
    return 'null';
  }
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) {
        throw new TypeError(`cannot serialize non-finite number ${value}`);
      }
      return JSON.stringify(value);
    case 'string':
      return JSON.stringify(value);
    case 'object':
      break;
    default:
      throw new TypeError(`cannot serialize a ${typeof value}`);
  }
  const inner = newline === '' ? '' : newline + '  ';
  const colon = newline === '' ? ':' : ': ';
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return '[]';
    }
    const items = value.map((item: unknown) => write(item === undefined ? null : item, inner));
    return `[${inner}${items.join(',' + inner)}${newline}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  if (keys.length === 0) {
    return '{}';
  }
  const members = keys.map((k) => JSON.stringify(k) + colon + write(record[k], inner));
  return `{${inner}${members.join(',' + inner)}${newline}}`;
}

/** Document → canonical JSON (compact by default; `pretty` = 2-space indent, used for fixtures). */
export function serialize(doc: BpDocument, opts: { pretty?: boolean } = {}): string {
  return canonicalStringify(doc, opts.pretty ?? false);
}

/**
 * A `"__proto__"` member would be dropped silently by zod's record parsing (and is a
 * prototype-pollution vector for any consumer), so it is rejected outright.
 */
function rejectProtoKey(key: string, value: unknown): unknown {
  if (key === '__proto__') {
    throw new SyntaxError('the key "__proto__" is not allowed');
  }
  return value;
}

/**
 * JSON → document: `JSON.parse` → `migrate` → shape validation → `checkReferences`.
 * Migration works on untyped JSON; only the result is validated. Nothing is repaired silently.
 */
export function deserialize(json: string): DeserializeResult {
  let raw: unknown;
  try {
    raw = JSON.parse(json, rejectProtoKey);
  } catch (e) {
    return { ok: false, error: { kind: 'json', message: e instanceof Error ? e.message : String(e) } };
  }
  const migrated = migrate(raw);
  if (!migrated.ok) {
    return migrated;
  }
  const result = validateDocument(migrated.doc);
  if (!result.ok) {
    return { ok: false, error: { kind: result.kind, issues: result.issues } };
  }
  return migrated.from === SCHEMA_VERSION
    ? { ok: true, doc: result.doc }
    : { ok: true, doc: result.doc, migratedFrom: migrated.from };
}
