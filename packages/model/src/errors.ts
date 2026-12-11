/** One problem found while validating a document. `path` is a JSON Pointer (RFC 6901). */
export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
}

/** Why a document failed to load. Lives here so `migrate` and `serialize` need not import each other. */
export type LoadError =
  | { kind: 'json'; message: string }
  /** "Made with a newer Blank Page". */
  | { kind: 'versionTooNew'; found: number; supported: number }
  | { kind: 'versionInvalid' | 'migrationMissing'; message: string }
  | { kind: 'schema' | 'reference'; issues: ValidationIssue[] };
