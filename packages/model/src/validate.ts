import type { z } from 'zod';
import type { ValidationIssue } from './errors';
import { describe, DocumentSchema, isContainer, type BpDocument, type Node, type NodeType, type Paint } from './schema';

export type { ValidationIssue } from './errors';

export type ValidationResult =
  { ok: true; doc: BpDocument } | { ok: false; kind: 'schema' | 'reference'; issues: ValidationIssue[] };

/** At most this many issues are reported. */
export const MAX_ISSUES = 50;

type PathSegment = PropertyKey;

/** Longest path segment kept in a pointer; real ids are at most 64 chars, so valid paths are unchanged. */
export const MAX_SEGMENT_LENGTH = 64;

// C0/C1 control characters and the JS line/paragraph separators.
// oxlint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/**
 * Builds an RFC 6901 JSON Pointer from path segments. Segments come from untrusted input, so
 * each is truncated to {@link MAX_SEGMENT_LENGTH} chars (+ `…`) and control characters are
 * written as `\uXXXX`, keeping issues short and safe to show in dialogs and logs.
 */
export function toPointer(path: readonly PathSegment[]): string {
  return path.map((s) => '/' + escapeSegment(String(s))).join('');
}

function escapeSegment(segment: string): string {
  const short = segment.length > MAX_SEGMENT_LENGTH ? segment.slice(0, MAX_SEGMENT_LENGTH) + '…' : segment;
  return short
    .replaceAll('~', '~0')
    .replaceAll('/', '~1')
    .replace(CONTROL_CHARS, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

/**
 * Validates an unknown value as a current-version document: shape (zod) first, then
 * {@link checkReferences}. Never repairs anything.
 */
export function validateDocument(input: unknown): ValidationResult {
  const parsed = DocumentSchema.safeParse(input, { error: missingFieldMessage });
  if (!parsed.success) {
    return { ok: false, kind: 'schema', issues: fromZodIssues(parsed.error.issues) };
  }
  const issues = checkReferences(parsed.data);
  if (issues.length > 0) {
    return { ok: false, kind: 'reference', issues };
  }
  return { ok: true, doc: parsed.data };
}

function missingFieldMessage(iss: z.core.$ZodRawIssue): string | undefined {
  if (iss.code === 'invalid_type' && iss.input === undefined) {
    return `missing required field (expected ${iss.expected})`;
  }
  return undefined;
}

function fromZodIssues(zodIssues: readonly z.core.$ZodIssue[]): ValidationIssue[] {
  const out: ValidationIssue[] = [];
  for (const iss of zodIssues) {
    if (iss.code === 'unrecognized_keys') {
      for (const key of iss.keys) {
        out.push({ path: toPointer([...iss.path, key]), code: iss.code, message: `unknown key ${describe(key)}` });
      }
    } else if (iss.code === 'invalid_key') {
      out.push({
        path: toPointer(iss.path),
        code: iss.code,
        message: `invalid key: ${iss.issues[0]?.message ?? iss.message}`,
      });
    } else {
      out.push({ path: toPointer(iss.path), code: iss.code, message: iss.message });
    }
  }
  return out.slice(0, MAX_ISSUES);
}

// ---------------------------------------------------------------------------
// Referential checks
// ---------------------------------------------------------------------------

interface Ref {
  path: PathSegment[];
  id: string;
  /** Node types the reference may point at; undefined = any. */
  allowed?: readonly NodeType[];
}

/**
 * Node fields that reference other nodes. Table-driven so slice 2 adds rows
 * (`cellId`, `masterId`, …) rather than new code paths. `children` is handled separately
 * because it also defines the tree.
 */
export const REF_FIELDS: readonly { field: string; collect(node: Node): Ref[] }[] = [
  {
    field: 'maskId',
    collect: (node) =>
      node.type === 'group' && node.maskId !== undefined ? [{ path: ['maskId'], id: node.maskId }] : [],
  },
  {
    field: 'destinationId',
    collect: (node) =>
      (node.interactions ?? []).flatMap((it, i): Ref[] =>
        'destinationId' in it.action
          ? [
              {
                path: ['interactions', i, 'action', 'destinationId'],
                id: it.action.destinationId,
                allowed: it.action.type === 'scrollTo' ? undefined : ['artboard'],
              },
            ]
          : [],
      ),
  },
];

interface ResourceRef {
  path: PathSegment[];
  id: string;
}

function paintResources(paint: Paint, path: PathSegment[]): ResourceRef[] {
  return paint.type === 'image' ? [{ path: [...path, 'resourceId'], id: paint.resourceId }] : [];
}

/**
 * Node fields that name an entry in `doc.resources`. Table-driven so slice 2 adds rows
 * (`video`/`lottie` `resourceId`, …) rather than new code paths. Each id must exist (`missing_resource`).
 */
export const RESOURCE_FIELDS: readonly { field: string; collect(node: Node): ResourceRef[] }[] = [
  {
    field: 'resourceId',
    collect: (node) => (node.type === 'image' ? [{ path: ['resourceId'], id: node.resourceId }] : []),
  },
  {
    field: 'fills',
    collect: (node) => ('fills' in node ? node.fills.flatMap((p, i) => paintResources(p, ['fills', i])) : []),
  },
  {
    field: 'strokes',
    collect: (node) =>
      'strokes' in node ? node.strokes.flatMap((s, i) => paintResources(s.paint, ['strokes', i, 'paint'])) : [],
  },
];

interface PlacementProblem {
  path: PathSegment[];
  message: string;
}

/**
 * Rules about where a node's references may point or how its own lists must look, beyond mere
 * existence. One row per `code`; slice 2 adds rows (`cellId`, `masterId`, …) rather than code paths.
 */
export const PLACEMENT_CHECKS: readonly { code: string; check(node: Node): PlacementProblem[] }[] = [
  {
    code: 'mask_not_child',
    check: (node) =>
      node.type === 'group' && node.maskId !== undefined && !node.children.includes(node.maskId)
        ? [{ path: ['maskId'], message: `mask "${node.maskId}" must be one of the group's children` }]
        : [],
  },
  {
    code: 'gaps_length_mismatch',
    check: (node) => {
      if (!isContainer(node)) {
        return [];
      }
      const gaps = node.layout?.stack?.gaps;
      if (gaps === undefined) {
        return [];
      }
      const expected = Math.max(0, node.children.length - 1);
      return gaps.length === expected
        ? []
        : [
            {
              path: ['layout', 'stack', 'gaps'],
              message: `gaps has ${gaps.length} entries, but ${node.children.length} children need ${expected}`,
            },
          ];
    },
  },
];

class Issues {
  readonly list: ValidationIssue[] = [];
  add(path: readonly PathSegment[], code: string, message: string): void {
    if (this.list.length < MAX_ISSUES) {
      this.list.push({ path: toPointer(path), code, message });
    }
  }
}

/**
 * Checks what the shape schema can't express (ADR 0002 §3): key/id agreement, unique ids,
 * dangling and mistyped references, one parent per node, no orphans or cycles, artboard
 * placement, mask membership, text run lengths, sorted gradient stops and resource existence.
 * O(n) in the number of nodes plus references.
 */
export function checkReferences(doc: BpDocument): ValidationIssue[] {
  const issues = new Issues();
  const { nodes, resources } = doc;
  const hasNode = (id: string) => Object.hasOwn(nodes, id);
  const nodeAt = (id: string) => nodes[id] as Node;

  // 1. Keys match ids; ids are unique.
  for (const [key, resource] of Object.entries(resources)) {
    if (resource.id !== key) {
      issues.add(
        ['resources', key, 'id'],
        'key_mismatch',
        `resource id "${resource.id}" does not match its key "${key}"`,
      );
    }
  }
  for (const [key, node] of Object.entries(nodes)) {
    if (node.id !== key) {
      issues.add(['nodes', key, 'id'], 'key_mismatch', `node id "${node.id}" does not match its key "${key}"`);
    }
  }
  const pageIds = new Set<string>();
  doc.pages.forEach((page, i) => {
    if (pageIds.has(page.id)) {
      issues.add(['pages', i, 'id'], 'duplicate_id', `page id "${page.id}" is used more than once`);
    }
    pageIds.add(page.id);
  });
  const interactionIds = new Set<string>();
  for (const [key, node] of Object.entries(nodes)) {
    node.interactions?.forEach((it, i) => {
      if (interactionIds.has(it.id)) {
        issues.add(
          ['nodes', key, 'interactions', i, 'id'],
          'duplicate_id',
          `interaction id "${it.id}" is used more than once`,
        );
      }
      interactionIds.add(it.id);
    });
  }

  // 2–4. Tree: every child exists, has exactly one parent, artboards only at page level.
  const parentOf = new Map<string, string | null>(); // null = a page
  const listChild = (path: PathSegment[], id: string, parent: string | null) => {
    if (!hasNode(id)) {
      issues.add(path, 'dangling_ref', `node "${id}" does not exist`);
      return;
    }
    if (parentOf.has(id)) {
      issues.add(path, 'multiple_parents', `node "${id}" is listed by more than one parent`);
      return;
    }
    if (parent !== null && nodeAt(id).type === 'artboard') {
      issues.add(path, 'artboard_not_root', `artboard "${id}" must be a page root, not inside "${parent}"`);
    }
    parentOf.set(id, parent);
  };
  doc.pages.forEach((page, i) => {
    page.children.forEach((id, j) => listChild(['pages', i, 'children', j], id, null));
  });
  for (const [key, node] of Object.entries(nodes)) {
    if (isContainer(node)) {
      node.children.forEach((id, j) => listChild(['nodes', key, 'children', j], id, key));
    }
  }

  // Other references (table-driven).
  for (const [key, node] of Object.entries(nodes)) {
    for (const { collect } of REF_FIELDS) {
      for (const ref of collect(node)) {
        const path = ['nodes', key, ...ref.path];
        if (!hasNode(ref.id)) {
          issues.add(path, 'dangling_ref', `node "${ref.id}" does not exist`);
        } else if (ref.allowed && !ref.allowed.includes(nodeAt(ref.id).type)) {
          issues.add(
            path,
            'wrong_ref_type',
            `expected a reference to ${ref.allowed.join(' or ')}, but "${ref.id}" is a ${nodeAt(ref.id).type}`,
          );
        }
      }
    }
    for (const { code, check } of PLACEMENT_CHECKS) {
      for (const problem of check(node)) {
        issues.add(['nodes', key, ...problem.path], code, problem.message);
      }
    }
  }

  // Orphans and cycles: everything must be reachable from a page root.
  const reached = new Set<string>();
  const stack = doc.pages.flatMap((p) => p.children.filter(hasNode));
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (reached.has(id)) {
      continue;
    }
    reached.add(id);
    const node = nodeAt(id);
    if (isContainer(node)) {
      for (const child of node.children) {
        if (hasNode(child) && parentOf.get(child) === id) {
          stack.push(child);
        }
      }
    }
  }
  reportUnreachable(Object.keys(nodes), reached, parentOf, issues);

  // 5. Per-node content checks.
  for (const [key, node] of Object.entries(nodes)) {
    if (node.type === 'text') {
      const sum = node.runs.reduce((acc, run) => acc + run.length, 0);
      if (sum !== node.text.length) {
        issues.add(
          ['nodes', key, 'runs'],
          'run_length_mismatch',
          `run lengths sum to ${sum}, but the text has ${node.text.length} UTF-16 code units`,
        );
      }
    }
    for (const { collect } of RESOURCE_FIELDS) {
      for (const ref of collect(node)) {
        if (!Object.hasOwn(resources, ref.id)) {
          issues.add(['nodes', key, ...ref.path], 'missing_resource', `resource "${ref.id}" does not exist`);
        }
      }
    }
    if ('fills' in node) {
      node.fills.forEach((paint, i) => checkPaint(['nodes', key, 'fills', i], paint));
    }
    if ('strokes' in node) {
      node.strokes.forEach((stroke, i) => checkPaint(['nodes', key, 'strokes', i, 'paint'], stroke.paint));
    }
  }

  function checkPaint(path: PathSegment[], paint: Paint) {
    if (paint.type !== 'image' && paint.type !== 'solid') {
      const i = paint.stops.findIndex((stop, j) => j > 0 && stop.offset < (paint.stops[j - 1] as typeof stop).offset);
      if (i > 0) {
        issues.add([...path, 'stops', i], 'stops_unsorted', 'gradient stops must be sorted by offset');
      }
    }
  }

  return issues.list;
}

/**
 * Reports nodes not reachable from any page. A node without a parent is an orphan; a node whose
 * parent chain loops back on itself is part of a cycle. Descendants of an orphan or cycle are not
 * reported separately (the root cause already is). O(n): each node's status is resolved once.
 */
function reportUnreachable(
  ids: readonly string[],
  reached: ReadonlySet<string>,
  parentOf: ReadonlyMap<string, string | null>,
  issues: Issues,
): void {
  const resolved = new Set<string>(reached);
  for (const start of ids) {
    if (resolved.has(start)) {
      continue;
    }
    const chain: string[] = [];
    const onChain = new Map<string, number>();
    let id: string | null | undefined = start;
    while (id !== undefined && id !== null && !resolved.has(id) && !onChain.has(id)) {
      onChain.set(id, chain.length);
      chain.push(id);
      id = parentOf.get(id);
    }
    if (id === undefined) {
      const orphan = chain[chain.length - 1] as string;
      issues.add(['nodes', orphan], 'orphan', `node "${orphan}" is not listed by any page or container`);
    } else if (id !== null && onChain.has(id)) {
      for (const member of chain.slice(onChain.get(id))) {
        issues.add(['nodes', member], 'cycle', `node "${member}" is part of a parent/child cycle`);
      }
    }
    for (const member of chain) {
      resolved.add(member);
    }
  }
}
