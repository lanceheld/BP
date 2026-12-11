export * from './schema';
export { randomIds, sequentialIds, type IdGenerator } from './ids';
export {
  checkReferences,
  MAX_ISSUES,
  PLACEMENT_CHECKS,
  REF_FIELDS,
  RESOURCE_FIELDS,
  toPointer,
  validateDocument,
  type ValidationResult,
} from './validate';
export type { LoadError, ValidationIssue } from './errors';
export { canonicalStringify, deserialize, serialize, type DeserializeResult } from './serialize';
export { migrate, type MigrateResult, type Migration } from './migrate';
export { MIGRATIONS } from './migrations';
export {
  createDocument,
  createNode,
  createPage,
  DEFAULT_CHARACTER_STYLE,
  IDENTITY,
  solidPaint,
  solidStroke,
  type NodeProps,
} from './factories';
