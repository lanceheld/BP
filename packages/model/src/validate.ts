import type { z } from 'zod';
import type { ValidationIssue } from './errors';
import {
  CELL_KEY_PATTERN,
  describe,
  DocumentSchema,
  isContainer,
  MAX_GRID_CELLS,
  NODE_KEYS,
  type BpDocument,
  type Node,
  type NodeOf,
  type NodeType,
  type Paint,
  type ResourceKind,
  type Stroke,
} from './schema';

export type { ValidationIssue } from './errors';

export type ValidationResult =
  { ok: true; doc: BpDocument } | { ok: false; kind: 'schema' | 'reference'; issues: ValidationIssue[] };

/** At most this many issues are reported. */
export const MAX_ISSUES = 50;

export type PathSegment = PropertyKey;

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

/** A reference from a node field to another node. */
export interface Ref {
  /** Path below `/nodes/<id>`. */
  path: PathSegment[];
  id: string;
  /** Node types the reference may point at; undefined = any. */
  allowed?: readonly NodeType[];
}

/**
 * What happens to a reference when its target node is deleted (ADR 0011 §2). `ref.path` (from
 * `collect`) locates the reference; the `node.delete` command applies the policy.
 *
 * - `remove`: delete the key, or remove the array element, at `ref.path.slice(0, depth)`. With
 *   `pruneEmpty`, the object holding that key is then deleted too if it is left empty.
 * - `deleteOwner`: the node holding the reference is deleted as well (with its subtree).
 * - `reject`: the delete fails with `CommandError(code)` and nothing changes.
 */
export type RefCleanup =
  | { readonly kind: 'remove'; readonly depth: number; readonly pruneEmpty?: boolean }
  | { readonly kind: 'deleteOwner' }
  | { readonly kind: 'reject'; readonly code: string };

/** One row of {@link REF_FIELDS}. */
export interface RefField {
  field: string;
  collect(node: Node): Ref[];
  /** Required, so a new reference kind can't be added without a delete policy. */
  onDelete: RefCleanup;
}

const keyRefs = (record: Record<string, unknown>, path: PathSegment[]): Ref[] =>
  Object.keys(record).map((id) => ({ path: [...path, id], id }));

/**
 * Node fields that reference other nodes; each id must exist (`dangling_ref`) and have an
 * allowed type (`wrong_ref_type`). `children` is handled separately because it also defines the
 * tree. Where an override key may point is checked by {@link PLACEMENT_CHECKS}.
 */
export const REF_FIELDS: readonly RefField[] = [
  {
    field: 'maskId',
    collect: (node) =>
      node.type === 'group' && node.maskId !== undefined ? [{ path: ['maskId'], id: node.maskId }] : [],
    onDelete: { kind: 'remove', depth: 1 }, // the group stays, unmasked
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
    onDelete: { kind: 'remove', depth: 2 }, // the whole interaction
  },
  {
    field: 'masterId',
    collect: (node) =>
      node.type === 'symbolInstance' ? [{ path: ['masterId'], id: node.masterId, allowed: ['symbolMaster'] }] : [],
    onDelete: { kind: 'reject', code: 'master_in_use' },
  },
  {
    field: 'sourceId',
    collect: (node) => (node.sourceId !== undefined ? [{ path: ['sourceId'], id: node.sourceId }] : []),
    onDelete: { kind: 'deleteOwner' }, // deleting a master's node deletes its copies in every instance
  },
  {
    field: 'states',
    collect: (node) =>
      node.type === 'symbolMaster'
        ? node.states.flatMap((state, i) => keyRefs(state.overrides, ['states', i, 'overrides']))
        : [],
    onDelete: { kind: 'remove', depth: 4 },
  },
  {
    field: 'overridden',
    collect: (node) => (node.type === 'symbolInstance' ? keyRefs(node.overridden, ['overridden']) : []),
    onDelete: { kind: 'remove', depth: 2 },
  },
  {
    field: 'overrides',
    collect: (node) =>
      node.type === 'repeatGrid'
        ? Object.entries(node.overrides).flatMap(([cell, targets]) => keyRefs(targets, ['overrides', cell]))
        : [],
    onDelete: { kind: 'remove', depth: 3, pruneEmpty: true }, // an emptied cell is dropped
  },
];

/** One row of {@link DOC_REF_FIELDS}; `Ref` paths are from the document root. */
export interface DocRefField {
  field: string;
  collect(doc: BpDocument): Ref[];
  /** Required; the document has no owner node, so `deleteOwner` is not allowed. */
  onDelete: Exclude<RefCleanup, { kind: 'deleteOwner' }>;
}

/**
 * Document-level fields that reference nodes (ADR 0002, slice 2b). Same `dangling_ref` /
 * `wrong_ref_type` logic as {@link REF_FIELDS}, but paths start at the document root.
 */
export const DOC_REF_FIELDS: readonly DocRefField[] = [
  {
    field: 'homeArtboardId',
    collect: (doc) =>
      doc.homeArtboardId === undefined
        ? []
        : [{ path: ['homeArtboardId'], id: doc.homeArtboardId, allowed: ['artboard'] }],
    onDelete: { kind: 'remove', depth: 1 }, // Preview falls back to the first artboard
  },
  {
    field: 'flows',
    collect: (doc) =>
      (doc.flows ?? []).map((flow, i) => ({
        path: ['flows', i, 'startArtboardId'],
        id: flow.startArtboardId,
        allowed: ['artboard'],
      })),
    onDelete: { kind: 'remove', depth: 2 }, // the whole flow
  },
  {
    field: 'components',
    collect: (doc) =>
      (doc.assets?.components ?? []).map((id, j) => ({
        path: ['assets', 'components', j],
        id,
        allowed: ['symbolMaster'],
      })),
    onDelete: { kind: 'remove', depth: 3 },
  },
];

/** Ancestor types {@link CheckContext.nearest} tracks. */
export type TrackedAncestor = 'symbolInstance' | 'symbolMaster' | 'repeatGrid';
const TRACKED_ANCESTORS: ReadonlySet<NodeType> = new Set<TrackedAncestor>([
  'symbolInstance',
  'symbolMaster',
  'repeatGrid',
]);

/**
 * What table rows may ask about the tree. Filled by the reachability pass, so every query is
 * O(1). Unreached nodes (orphans, cycles) are never descendants and have no ancestors.
 */
export interface CheckContext {
  hasNode(id: string): boolean;
  /** The node with this id; only call it when {@link hasNode} is true. */
  nodeAt(id: string): Node;
  /** True if the node is reachable from a page root. */
  reached(id: string): boolean;
  /** True if `id` is a strict descendant of `ancestorId`. */
  isDescendant(id: string, ancestorId: string): boolean;
  /** The nearest strict ancestor of `id` with this type, if any. */
  nearest(id: string, type: TrackedAncestor): string | undefined;
}

/** A reference from a node field to an entry in `doc.resources`. */
export interface ResourceRef {
  /** Path below `/nodes/<id>`. */
  path: PathSegment[];
  id: string;
  /** The resource kind the field needs; undefined = any. */
  kind?: ResourceKind;
}

/** One row of {@link RESOURCE_FIELDS}. */
export interface ResourceField {
  field: string;
  /**
   * May only call `ctx.hasNode` and `ctx.nodeAt`: `node.insert` runs these rows before the
   * subtree is placed, with a context that has no tree queries (a test pins this).
   */
  collect(node: Node, ctx: CheckContext): ResourceRef[];
}

function paintResources(paint: Paint, path: PathSegment[]): ResourceRef[] {
  return paint.type === 'image' ? [{ path: [...path, 'resourceId'], id: paint.resourceId, kind: 'image' }] : [];
}

function paintListResources(
  fills: readonly Paint[] | undefined,
  strokes: readonly Stroke[] | undefined,
  path: PathSegment[],
) {
  return [
    ...(fills ?? []).flatMap((p, i) => paintResources(p, [...path, 'fills', i])),
    ...(strokes ?? []).flatMap((s, i) => paintResources(s.paint, [...path, 'strokes', i, 'paint'])),
  ];
}

/** The resource kind a node's own `resourceId` needs (the kind names match the node types). */
function resourceKindOf(type: NodeType): ResourceKind | undefined {
  return type === 'image' || type === 'video' || type === 'lottie' ? type : undefined;
}

/**
 * Node fields that name an entry in `doc.resources`. Each id must exist (`missing_resource`)
 * and, where `kind` is set, have that kind (`wrong_resource_kind`).
 */
export const RESOURCE_FIELDS: readonly ResourceField[] = [
  {
    field: 'resourceId',
    collect: (node) => ('resourceId' in node ? [{ path: ['resourceId'], id: node.resourceId, kind: node.type }] : []),
  },
  {
    field: 'fills',
    collect: (node) => ('fills' in node ? paintListResources(node.fills, undefined, []) : []),
  },
  {
    field: 'strokes',
    collect: (node) => ('strokes' in node ? paintListResources(undefined, node.strokes, []) : []),
  },
  {
    field: 'states',
    collect: (node, ctx) =>
      node.type === 'symbolMaster'
        ? node.states.flatMap((state, i) =>
            Object.entries(state.overrides).flatMap(([target, override]): ResourceRef[] => {
              const path = ['states', i, 'overrides', target];
              const own: ResourceRef[] =
                override.resourceId === undefined
                  ? []
                  : [
                      {
                        path: [...path, 'resourceId'],
                        id: override.resourceId,
                        kind: ctx.hasNode(target) ? resourceKindOf(ctx.nodeAt(target).type) : undefined,
                      },
                    ];
              return [...own, ...paintListResources(override.fills, override.strokes, path)];
            }),
          )
        : [],
  },
  {
    field: 'overrides',
    collect: (node) =>
      node.type === 'repeatGrid'
        ? Object.entries(node.overrides).flatMap(([cell, targets]) =>
            Object.entries(targets).flatMap(([target, override]): ResourceRef[] =>
              override.resourceId === undefined
                ? []
                : [{ path: ['overrides', cell, target, 'resourceId'], id: override.resourceId, kind: 'image' }],
            ),
          )
        : [],
  },
];

/** One problem found by a {@link PlacementCheck}. */
export interface PlacementProblem {
  /** Path below `/nodes/<id>`. */
  path: PathSegment[];
  message: string;
}

/** One row of {@link PLACEMENT_CHECKS}. */
export interface PlacementCheck {
  code: string;
  check(node: Node, ctx: CheckContext): PlacementProblem[];
}

const BOOLEAN_OPERANDS: ReadonlySet<NodeType> = new Set<NodeType>([
  'rectangle',
  'ellipse',
  'polygon',
  'path',
  'booleanGroup',
]);

/** Props a repeat-grid cell override may set, and the node type each one needs. */
const CELL_OVERRIDE_TARGETS: Readonly<Record<string, NodeType>> = { text: 'text', resourceId: 'image' };

const problem = (path: PathSegment[], message: string): PlacementProblem => ({ path, message });

/** `word` with its indefinite article ("a rectangle", "an image"). */
function a(word: string): string {
  return /^[aeiou]/.test(word) ? `an ${word}` : `a ${word}`;
}

/** Override props whose key the target's type does not have. */
function inapplicable(props: object, target: string, path: PathSegment[], ctx: CheckContext): PlacementProblem[] {
  if (!ctx.hasNode(target)) {
    return [];
  }
  const type = ctx.nodeAt(target).type;
  return Object.keys(props)
    .filter((prop) => !NODE_KEYS[type].has(prop))
    .map((prop) => problem([...path, prop], `"${prop}" does not apply to ${type} "${target}"`));
}

/** The master an instance uses, if `masterId` names a symbolMaster. */
function masterOf(instance: NodeOf<'symbolInstance'>, ctx: CheckContext): NodeOf<'symbolMaster'> | undefined {
  if (!ctx.hasNode(instance.masterId)) {
    return undefined;
  }
  const master = ctx.nodeAt(instance.masterId);
  return master.type === 'symbolMaster' ? master : undefined;
}

/**
 * Rules about where a node's references may point or how its own lists must look, beyond mere
 * existence. One row per `code`. Rows run after the reachability pass, only on reached nodes;
 * problems at a path already reported as `dangling_ref`/`wrong_ref_type` are dropped.
 */
export const PLACEMENT_CHECKS: readonly PlacementCheck[] = [
  {
    code: 'viewport_height_out_of_range',
    check: (node) =>
      node.type === 'artboard' && node.viewportHeight !== undefined && node.viewportHeight >= node.height
        ? [
            problem(
              ['viewportHeight'],
              `viewportHeight ${node.viewportHeight} must be less than the artboard height ${node.height} (omit it when the artboard doesn't scroll)`,
            ),
          ]
        : [],
  },
  {
    code: 'mask_not_child',
    check: (node) =>
      node.type === 'group' && node.maskId !== undefined && !node.children.includes(node.maskId)
        ? [problem(['maskId'], `mask "${node.maskId}" must be one of the group's children`)]
        : [],
  },
  {
    code: 'gaps_length_mismatch',
    check: (node) => {
      const gaps = 'layout' in node ? node.layout?.stack?.gaps : undefined;
      if (gaps === undefined || !isContainer(node)) {
        return [];
      }
      const expected = Math.max(0, node.children.length - 1);
      return gaps.length === expected
        ? []
        : [
            problem(
              ['layout', 'stack', 'gaps'],
              `gaps has ${gaps.length} entries, but ${node.children.length} children need ${expected}`,
            ),
          ];
    },
  },
  {
    code: 'child_type_not_allowed',
    check: (node, ctx) =>
      node.type === 'booleanGroup'
        ? node.children.flatMap((id, j) =>
            ctx.hasNode(id) && !BOOLEAN_OPERANDS.has(ctx.nodeAt(id).type)
              ? [
                  problem(
                    ['children', j],
                    `a boolean group combines rectangles, ellipses, polygons, paths and boolean groups, not ${a(ctx.nodeAt(id).type)} ("${id}")`,
                  ),
                ]
              : [],
          )
        : [],
  },
  {
    code: 'grid_too_large',
    check: (node) =>
      node.type === 'repeatGrid' && node.columns * node.rows > MAX_GRID_CELLS
        ? [
            problem(
              [],
              `${node.columns} columns × ${node.rows} rows = ${node.columns * node.rows} cells, more than ${MAX_GRID_CELLS}`,
            ),
          ]
        : [],
  },
  {
    code: 'cell_out_of_range',
    check: (node) => {
      if (node.type !== 'repeatGrid') {
        return [];
      }
      return Object.keys(node.overrides).flatMap((cell) => {
        const [, col, row] = (CELL_KEY_PATTERN.exec(cell) ?? []).map(Number) as [number, number, number];
        if (col === 0 && row === 0) {
          return [problem(['overrides', cell], 'cell "0,0" is the template itself and can\'t be overridden')];
        }
        return col >= node.columns || row >= node.rows
          ? [problem(['overrides', cell], `cell "${cell}" is outside the ${node.columns} × ${node.rows} grid`)]
          : [];
      });
    },
  },
  {
    code: 'override_target_outside',
    check: (node, ctx) => {
      const outside = (path: PathSegment[], target: string, where: string) =>
        ctx.hasNode(target) ? [problem(path, `override target "${target}" is not ${where}`)] : [];
      switch (node.type) {
        case 'symbolMaster':
          return node.states.flatMap((state, i) =>
            Object.keys(state.overrides)
              .filter((t) => !ctx.isDescendant(t, node.id))
              .flatMap((t) => outside(['states', i, 'overrides', t], t, 'inside the master')),
          );
        case 'symbolInstance':
          return Object.keys(node.overridden)
            .filter((t) => !ctx.isDescendant(t, node.id))
            .flatMap((t) => outside(['overridden', t], t, 'inside the instance'));
        case 'repeatGrid': {
          const template = node.children[0] as string;
          return Object.entries(node.overrides).flatMap(([cell, targets]) =>
            Object.keys(targets)
              .filter((t) => t !== template && !ctx.isDescendant(t, template))
              .flatMap((t) => outside(['overrides', cell, t], t, 'the template cell or inside it')),
          );
        }
        default:
          return [];
      }
    },
  },
  {
    code: 'override_not_applicable',
    check: (node, ctx) => {
      switch (node.type) {
        case 'symbolMaster':
          return node.states.flatMap((state, i) =>
            Object.entries(state.overrides).flatMap(([t, override]) =>
              inapplicable(override, t, ['states', i, 'overrides', t], ctx),
            ),
          );
        case 'symbolInstance':
          return Object.entries(node.overridden).flatMap(([t, props]) =>
            inapplicable(props, t, ['overridden', t], ctx),
          );
        case 'repeatGrid':
          return Object.entries(node.overrides).flatMap(([cell, targets]) =>
            Object.entries(targets).flatMap(([t, override]) => {
              if (!ctx.hasNode(t)) {
                return [];
              }
              const type = ctx.nodeAt(t).type;
              return Object.keys(override)
                .filter((prop) => CELL_OVERRIDE_TARGETS[prop] !== type)
                .map((prop) =>
                  problem(
                    ['overrides', cell, t, prop],
                    `a cell's "${prop}" needs ${CELL_OVERRIDE_TARGETS[prop] === 'image' ? 'an image' : 'a text'} node, but "${t}" is ${a(type)}`,
                  ),
                );
            }),
          );
        default:
          return [];
      }
    },
  },
  {
    code: 'unknown_state',
    check: (node, ctx) => {
      if (node.type === 'symbolMaster') {
        return node.states.some((s) => s.id === node.defaultStateId)
          ? []
          : [problem(['defaultStateId'], `default state "${node.defaultStateId}" is not one of the master's states`)];
      }
      if (node.type === 'symbolInstance') {
        const master = masterOf(node, ctx);
        return master === undefined || master.states.some((s) => s.id === node.stateId)
          ? []
          : [problem(['stateId'], `state "${node.stateId}" is not one of the states of master "${master.id}"`)];
      }
      return [];
    },
  },
  {
    code: 'default_state_overridden',
    check: (node) =>
      node.type === 'symbolMaster'
        ? node.states.flatMap((state, i) =>
            state.id === node.defaultStateId && Object.keys(state.overrides).length > 0
              ? [
                  problem(
                    ['states', i, 'overrides'],
                    "the default state can't override anything (the master's own props are the default state)",
                  ),
                ]
              : [],
          )
        : [],
  },
  {
    code: 'master_nested',
    check: (node, ctx) => {
      if (node.type !== 'symbolMaster') {
        return [];
      }
      for (const type of ['symbolMaster', 'symbolInstance', 'repeatGrid'] as const) {
        const ancestor = ctx.nearest(node.id, type);
        if (ancestor !== undefined) {
          return [problem([], `a component master can't be inside ${a(type)} ("${ancestor}")`)];
        }
      }
      return [];
    },
  },
  {
    code: 'source_outside_instance',
    check: (node, ctx) =>
      node.sourceId !== undefined && ctx.nearest(node.id, 'symbolInstance') === undefined
        ? [problem(['sourceId'], 'only nodes inside a component instance may have a sourceId')]
        : [],
  },
  {
    code: 'source_not_in_master',
    check: (node, ctx) => {
      const instanceId = node.sourceId === undefined ? undefined : ctx.nearest(node.id, 'symbolInstance');
      if (node.sourceId === undefined || instanceId === undefined) {
        return [];
      }
      const master = masterOf(ctx.nodeAt(instanceId) as NodeOf<'symbolInstance'>, ctx);
      return master === undefined || ctx.isDescendant(node.sourceId, master.id)
        ? []
        : [
            problem(
              ['sourceId'],
              `source "${node.sourceId}" is not inside master "${master.id}" of the nearest instance "${instanceId}"`,
            ),
          ];
    },
  },
];

/** One row of {@link DOC_CHECKS}; problem paths are from the document root. */
export interface DocCheck {
  code: string;
  check(doc: BpDocument, ctx: CheckContext): PlacementProblem[];
}

/** Document-level rules beyond existence and type. One row per `code`. */
export const DOC_CHECKS: readonly DocCheck[] = [
  {
    code: 'duplicate_flow_start',
    check: (doc) => {
      const seen = new Set<string>();
      return (doc.flows ?? []).flatMap((flow, i) => {
        if (seen.has(flow.startArtboardId)) {
          return [
            problem(['flows', i, 'startArtboardId'], `artboard "${flow.startArtboardId}" already starts another flow`),
          ];
        }
        seen.add(flow.startArtboardId);
        return [];
      });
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
 * Checks what the shape schema can't express (ADR 0002 §3 and slice 2a notes): key/id agreement,
 * unique ids, dangling and mistyped references, one parent per node, no orphans or cycles,
 * placement rules, text run lengths, sorted gradient stops, resource existence and kind, and
 * symbol structure. O(n) in the number of nodes plus references.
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

  const assetIds = new Set<string>();
  (['colors', 'characterStyles'] as const).forEach((list) => {
    doc.assets?.[list].forEach((asset, i) => {
      if (assetIds.has(asset.id)) {
        issues.add(
          ['assets', list, i, 'id'],
          'duplicate_id',
          `asset id "${asset.id}" is used more than once (colors and character styles share one namespace)`,
        );
      }
      assetIds.add(asset.id);
    });
  });
  const flowIds = new Set<string>();
  doc.flows?.forEach((flow, i) => {
    if (flowIds.has(flow.id)) {
      issues.add(['flows', i, 'id'], 'duplicate_id', `flow id "${flow.id}" is used more than once`);
    }
    flowIds.add(flow.id);
  });
  const componentIds = new Set<string>();
  doc.assets?.components.forEach((id, j) => {
    if (componentIds.has(id)) {
      issues.add(['assets', 'components', j], 'duplicate_id', `component "${id}" is listed more than once`);
    }
    componentIds.add(id);
  });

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

  // Other references (table-driven). Remember bad ones so later rows don't report them again.
  const badRefs = new Set<string>();
  const checkRef = (path: PathSegment[], ref: Ref) => {
    if (!hasNode(ref.id)) {
      issues.add(path, 'dangling_ref', `node "${ref.id}" does not exist`);
      badRefs.add(toPointer(path));
    } else if (ref.allowed && !ref.allowed.includes(nodeAt(ref.id).type)) {
      issues.add(
        path,
        'wrong_ref_type',
        `expected a reference to ${ref.allowed.join(' or ')}, but "${ref.id}" is ${a(nodeAt(ref.id).type)}`,
      );
      badRefs.add(toPointer(path));
    }
  };
  for (const [key, node] of Object.entries(nodes)) {
    for (const { collect } of REF_FIELDS) {
      for (const ref of collect(node)) {
        checkRef(['nodes', key, ...ref.path], ref);
      }
    }
  }
  for (const { collect } of DOC_REF_FIELDS) {
    for (const ref of collect(doc)) {
      checkRef(ref.path, ref);
    }
  }

  // Reachability from the page roots: one DFS fills the check context (pre/post-order numbers
  // for O(1) descendant tests, nearest tracked ancestors passed down).
  const ctx = buildContext(doc, hasNode, nodeAt, parentOf);
  reportUnreachable(Object.keys(nodes), ctx.reachedSet, parentOf, issues);

  // Placement rules (table-driven), on reached nodes only; their orphan/cycle is the root cause.
  for (const [key, node] of Object.entries(nodes)) {
    if (node.id !== key || !ctx.reached(key)) {
      continue;
    }
    for (const { code, check } of PLACEMENT_CHECKS) {
      for (const p of check(node, ctx)) {
        const path = ['nodes', key, ...p.path];
        if (!badRefs.has(toPointer(path))) {
          issues.add(path, code, p.message);
        }
      }
    }
  }

  for (const { code, check } of DOC_CHECKS) {
    for (const p of check(doc, ctx)) {
      if (!badRefs.has(toPointer(p.path))) {
        issues.add(p.path, code, p.message);
      }
    }
  }

  // 5. Per-node content checks.
  for (const [key, node] of Object.entries(nodes)) {
    for (const { collect } of RESOURCE_FIELDS) {
      for (const ref of collect(node, ctx)) {
        const resource = Object.hasOwn(resources, ref.id) ? resources[ref.id] : undefined;
        if (resource === undefined) {
          issues.add(['nodes', key, ...ref.path], 'missing_resource', `resource "${ref.id}" does not exist`);
        } else if (ref.kind !== undefined && resource.kind !== ref.kind) {
          issues.add(
            ['nodes', key, ...ref.path],
            'wrong_resource_kind',
            `expected ${a(ref.kind)} resource, but "${ref.id}" is ${a(resource.kind)}`,
          );
        }
      }
    }
    checkContent(key, node, issues);
  }

  checkSymbols(nodes, ctx, issues);
  return issues.list;
}

/**
 * Rules about one node's own values, shared by {@link checkReferences} and {@link checkInserted}:
 * unique state ids within a master, text run lengths and gradient stop order. A new per-node rule
 * goes here so inserts check it too.
 */
function checkContent(key: string, node: Node, issues: Issues): void {
  if (node.type === 'symbolMaster') {
    const stateIds = new Set<string>();
    node.states.forEach((state, i) => {
      if (stateIds.has(state.id)) {
        issues.add(
          ['nodes', key, 'states', i, 'id'],
          'duplicate_id',
          `state id "${state.id}" is used more than once in this master`,
        );
      }
      stateIds.add(state.id);
    });
  }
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
  checkPaints(['nodes', key], 'fills' in node ? node.fills : undefined, 'strokes' in node ? node.strokes : undefined);
  if (node.type === 'symbolMaster') {
    node.states.forEach((state, i) => {
      for (const [target, override] of Object.entries(state.overrides)) {
        checkPaints(['nodes', key, 'states', i, 'overrides', target], override.fills, override.strokes);
      }
    });
  }

  function checkPaints(
    path: PathSegment[],
    fills: readonly Paint[] | undefined,
    strokes: readonly Stroke[] | undefined,
  ) {
    fills?.forEach((paint, i) => checkPaint([...path, 'fills', i], paint));
    strokes?.forEach((stroke, i) => checkPaint([...path, 'strokes', i, 'paint'], stroke.paint));
  }

  function checkPaint(path: PathSegment[], paint: Paint) {
    if (paint.type !== 'image' && paint.type !== 'solid') {
      const i = paint.stops.findIndex((stop, j) => j > 0 && stop.offset < (paint.stops[j - 1] as typeof stop).offset);
      if (i > 0) {
        issues.add([...path, 'stops', i], 'stops_unsorted', 'gradient stops must be sorted by offset');
      }
    }
  }
}

/** Answers the caller of {@link checkInserted} already has, so it can skip O(n) scans. */
export interface CheckInsertedHints {
  /** Each node's parent in `doc`; built in one O(n) scan if omitted. */
  parentOf?: ParentLookup;
  /**
   * Every instance in `doc` of a master that is an inserted node or the nearest master of one
   * (for an insert: the inserted instances of it, since a master with other instances can't take
   * an insert). Found with one O(n) scan of `doc.nodes` if omitted.
   */
  instancesOf?: (masterId: string) => Iterable<string>;
}

/**
 * The context-dependent rules for nodes just added to a document that was valid before (ADR 0011
 * §3 step 5): {@link PLACEMENT_CHECKS} and the per-node content rules (state ids, text runs,
 * gradient stops) on `nodeIds` (pass the
 * inserted nodes and their parent), then `symbol_cycle` and `instance_structure_mismatch` for the
 * masters and instances they can affect: inserted ones, the nearest master of each node and every
 * instance around it. A node in `nodeIds` that is not reachable from a page is reported as
 * `orphan`; unknown ids are skipped. Existence and type of references are not checked here (the
 * caller checks them first).
 *
 * Same answers as {@link createCheckContext}, but the context is lazy
 * ({@link createLazyCheckContext}): one O(n) scan for each node's first-listed parent (skipped
 * with `hints.parentOf`), then memoized walks up the ancestors. The symbol checks walk only the
 * affected masters, plus one O(n) scan for their instances when a master is affected (skipped
 * with `hints.instancesOf`). No full DFS.
 */
export function checkInserted(
  doc: BpDocument,
  nodeIds: Iterable<string>,
  hints: CheckInsertedHints = {},
): ValidationIssue[] {
  const issues = new Issues();
  const parentOf = hints.parentOf ?? firstParents(doc);
  const ctx = createLazyCheckContext(doc, parentOf);
  const masters = new Set<string>();
  const instances = new Set<string>();
  for (const key of new Set(nodeIds)) {
    if (!ctx.hasNode(key)) {
      continue;
    }
    if (!ctx.reached(key)) {
      issues.add(['nodes', key], 'orphan', `node "${key}" is not listed by any page or container`);
      continue;
    }
    const node = ctx.nodeAt(key);
    for (const { code, check } of PLACEMENT_CHECKS) {
      for (const p of check(node, ctx)) {
        issues.add(['nodes', key, ...p.path], code, p.message);
      }
    }
    checkContent(key, node, issues);
    if (node.type === 'symbolMaster') {
      masters.add(key);
    }
    const master = ctx.nearest(key, 'symbolMaster');
    if (master !== undefined) {
      masters.add(master);
    }
    if (node.type === 'symbolInstance') {
      instances.add(key);
    }
    for (
      let i = ctx.nearest(key, 'symbolInstance');
      i !== undefined && !instances.has(i);
      i = ctx.nearest(i, 'symbolInstance')
    ) {
      instances.add(i);
    }
  }
  checkSymbols(doc.nodes, ctx, issues, { masters, instances, parentOf, instancesOf: hints.instancesOf });
  return issues.list;
}

type Nearest = Partial<Record<TrackedAncestor, string>>;

/**
 * The {@link CheckContext} that {@link checkReferences} builds for `doc`, for calling table rows
 * directly (tests, tools). Each node's first listing is taken as its parent.
 */
export function createCheckContext(doc: BpDocument): CheckContext {
  return buildContext(
    doc,
    (id) => Object.hasOwn(doc.nodes, id),
    (id) => doc.nodes[id] as Node,
    firstParents(doc),
  );
}

/** Each listed id's first parent (`null`: a page), pages first, then containers in key order. O(n). */
function firstParents(doc: BpDocument): Map<string, string | null> {
  const parentOf = new Map<string, string | null>();
  for (const page of doc.pages) {
    for (const id of page.children) {
      if (!parentOf.has(id)) {
        parentOf.set(id, null);
      }
    }
  }
  for (const key of Object.keys(doc.nodes)) {
    const node = doc.nodes[key] as Node;
    if (isContainer(node)) {
      for (const id of node.children) {
        if (!parentOf.has(id)) {
          parentOf.set(id, key);
        }
      }
    }
  }
  return parentOf;
}

/**
 * A {@link CheckContext} with the same answers as {@link createCheckContext} (each node's
 * first-listed parent; unreached nodes have no ancestors), without the DFS. `parentOf` (each
 * listed node's first parent, `null` for a page root) is built in one O(n) scan unless given.
 * Each node's reachability and nearest tracked ancestors are computed on first use from its
 * parent's and memoized, so a query costs O(1) amortized; `isDescendant` walks up (O(depth)).
 * Used by {@link checkInserted}; not part of the package API.
 */
export function createLazyCheckContext(doc: BpDocument, parentOf: ParentLookup = firstParents(doc)): CheckContext {
  const hasNode = (id: string) => Object.hasOwn(doc.nodes, id);
  const nodeAt = (id: string) => doc.nodes[id] as Node;
  /** Nearest tracked strict ancestors of a node; `null`: not reached from a page. */
  const memo = new Map<string, Nearest | null>();
  const ROOT: Nearest = {};
  const nearestOf = (id: string): Nearest | null => {
    const cached = memo.get(id);
    if (cached !== undefined) {
      return cached;
    }
    const chain: string[] = []; // id, its parent, ... (all unknown yet)
    const onChain = new Set<string>();
    let at: string | null | undefined = id;
    let above: Nearest | null; // what the last node of `chain` inherits from its parent
    for (;;) {
      const known: Nearest | null | undefined = typeof at === 'string' ? memo.get(at) : undefined;
      if (known !== undefined) {
        above = known === null ? null : extend(known, at as string); // `at` is the parent of the chain's end
        break;
      }
      if (at === null) {
        above = ROOT; // the last node of `chain` is a page root
        break;
      }
      if (at === undefined || !hasNode(at) || onChain.has(at)) {
        above = null; // orphan, missing, or a cycle
        break;
      }
      chain.push(at);
      onChain.add(at);
      at = parentOf.get(at);
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      const member = chain[i] as string;
      memo.set(member, above);
      if (i > 0) {
        above = above === null ? null : extend(above, member);
      }
    }
    return memo.get(id) ?? null;
  };
  const extend = (inherited: Nearest, id: string): Nearest => {
    const type = nodeAt(id).type;
    return TRACKED_ANCESTORS.has(type) ? { ...inherited, [type]: id } : inherited;
  };
  const reached = (id: string) => nearestOf(id) !== null;
  return {
    hasNode,
    nodeAt,
    reached,
    isDescendant: (id, ancestorId) => {
      if (!reached(id) || !reached(ancestorId)) {
        return false;
      }
      for (let p = parentOf.get(id); typeof p === 'string'; p = parentOf.get(p)) {
        if (p === ancestorId) {
          return true;
        }
      }
      return false;
    },
    nearest: (id, type) => nearestOf(id)?.[type],
  };
}

/** One iterative DFS from the page roots, following each node's first-listed parent only. O(n). */
function buildContext(
  doc: BpDocument,
  hasNode: (id: string) => boolean,
  nodeAt: (id: string) => Node,
  parentOf: ReadonlyMap<string, string | null>,
): CheckContext & { reachedSet: ReadonlySet<string> } {
  const pre = new Map<string, number>();
  const post = new Map<string, number>();
  const nearestOf = new Map<string, Nearest>();
  let clock = 0;
  const NONE: Nearest = {};
  const stack: { id: string; nearest: Nearest; exit: boolean }[] = doc.pages
    .flatMap((p) => p.children.filter(hasNode))
    .reverse()
    .map((id) => ({ id, nearest: NONE, exit: false }));
  while (stack.length > 0) {
    const { id, nearest, exit } = stack.pop() as (typeof stack)[number];
    if (exit) {
      post.set(id, clock++);
      continue;
    }
    if (pre.has(id)) {
      continue;
    }
    pre.set(id, clock++);
    nearestOf.set(id, nearest);
    stack.push({ id, nearest, exit: true });
    const node = nodeAt(id);
    if (isContainer(node)) {
      const inner = TRACKED_ANCESTORS.has(node.type) ? { ...nearest, [node.type]: id } : nearest;
      for (let j = node.children.length - 1; j >= 0; j--) {
        const child = node.children[j] as string;
        if (hasNode(child) && parentOf.get(child) === id && !pre.has(child)) {
          stack.push({ id: child, nearest: inner, exit: false });
        }
      }
    }
  }
  const reachedSet = new Set(pre.keys());
  return {
    reachedSet,
    hasNode,
    nodeAt,
    reached: (id) => pre.has(id),
    isDescendant: (id, ancestorId) => {
      const [a, b, c, d] = [pre.get(ancestorId), pre.get(id), post.get(id), post.get(ancestorId)];
      return a !== undefined && b !== undefined && c !== undefined && d !== undefined && a < b && c < d;
    },
    nearest: (id, type) => nearestOf.get(id)?.[type],
  };
}

/**
 * Each listed node's first parent (pages first, then containers in key order); `null` for a page
 * root, undefined for a node no page or container lists. A `Map` works; callers may fill it lazily.
 * A lookup that returns any listing parent (not necessarily the first) is only equivalent when
 * every node has one parent, that is, for a document that was valid before the change.
 */
export interface ParentLookup {
  get(id: string): string | null | undefined;
}

/** Limits {@link checkSymbols} to the masters and instances a change can affect. */
interface SymbolScope {
  /** `symbol_cycle` is reported only for these masters; their instances are compared too. */
  masters: ReadonlySet<string>;
  /** Instances compared with their masters (besides the instances of {@link masters}). */
  instances: ReadonlySet<string>;
  /** Each node's first parent, the map the context was built from. */
  parentOf: ParentLookup;
  /** The instances of a master in {@link masters}; a scan of every node if omitted. */
  instancesOf?: (masterId: string) => Iterable<string>;
}

/**
 * Document-level symbol checks; runs last. `symbol_cycle`: masters reachable from themselves
 * through the masters of the instances they contain. `instance_structure_mismatch`: an instance
 * whose copies don't mirror its master (first mismatch per instance). Instances whose master is
 * dangling, of the wrong type or on a cycle are skipped (already reported). With a `scope`, only
 * the masters and instances in it are reported (the cycle search still sees the whole document).
 */
function checkSymbols(nodes: BpDocument['nodes'], ctx: CheckContext, issues: Issues, scope?: SymbolScope): void {
  const masterIdOf = (node: Node): string | undefined =>
    node.type === 'symbolInstance' && ctx.hasNode(node.masterId) && ctx.nodeAt(node.masterId).type === 'symbolMaster'
      ? node.masterId
      : undefined;

  const edges =
    scope === undefined
      ? allSymbolEdges(nodes, ctx, masterIdOf)
      : symbolEdgesFrom(scope.masters, ctx, scope.parentOf, masterIdOf);
  const onCycle = nodesOnCycles(edges);
  for (const key of scope === undefined ? Object.keys(nodes) : scope.masters) {
    if (onCycle.has(key)) {
      issues.add(
        ['nodes', key],
        'symbol_cycle',
        `master "${key}" contains an instance of itself, directly or through other masters`,
      );
    }
  }

  const visited = new Set<string>();
  for (const key of scope === undefined ? Object.keys(nodes) : scopedInstances(nodes, scope)) {
    const node = nodes[key] as Node;
    const masterId = masterIdOf(node);
    if (masterId === undefined || !ctx.reached(key) || onCycle.has(masterId)) {
      continue;
    }
    const mismatch = compareInstance(key, masterId, ctx, visited);
    if (mismatch !== undefined) {
      issues.add(['nodes', mismatch.copyId, 'children'], 'instance_structure_mismatch', mismatch.message);
    }
  }
}

/** Master → masters of the instances inside it, for every reached instance. O(n). */
function allSymbolEdges(
  nodes: BpDocument['nodes'],
  ctx: CheckContext,
  masterIdOf: (node: Node) => string | undefined,
): Map<string, string[]> {
  const edges = new Map<string, string[]>();
  for (const key of Object.keys(nodes)) {
    const target = masterIdOf(nodes[key] as Node);
    const owner = target !== undefined && ctx.reached(key) ? ctx.nearest(key, 'symbolMaster') : undefined;
    if (target !== undefined && owner !== undefined) {
      const list = edges.get(owner);
      if (list === undefined) {
        edges.set(owner, [target]);
      } else {
        list.push(target);
      }
    }
  }
  return edges;
}

/**
 * The part of {@link allSymbolEdges} reachable from `masters`: each master's subtree is walked
 * once. Every cycle through one of `masters` is in it. O(size of the masters reached).
 */
function symbolEdgesFrom(
  masters: Iterable<string>,
  ctx: CheckContext,
  parentOf: ParentLookup,
  masterIdOf: (node: Node) => string | undefined,
): Map<string, string[]> {
  const edges = new Map<string, string[]>();
  const work = [...masters];
  while (work.length > 0) {
    const master = work.pop() as string;
    if (edges.has(master) || !ctx.hasNode(master) || !ctx.reached(master)) {
      continue;
    }
    const targets: string[] = [];
    edges.set(master, targets);
    const seen = new Set<string>([master]);
    const stack = [master];
    while (stack.length > 0) {
      const at = stack.pop() as string;
      const node = ctx.nodeAt(at);
      if (!isContainer(node)) {
        continue;
      }
      for (const id of node.children) {
        // Walking down from a reached master: a child is in its subtree when this is its first parent.
        if (seen.has(id) || !ctx.hasNode(id) || parentOf.get(id) !== at) {
          continue;
        }
        seen.add(id);
        stack.push(id);
        const target = masterIdOf(ctx.nodeAt(id));
        if (target !== undefined && ctx.nearest(id, 'symbolMaster') === master) {
          targets.push(target);
          work.push(target);
        }
      }
    }
  }
  return edges;
}

/**
 * `scope.instances` plus every instance of `scope.masters`: from `scope.instancesOf`, or one O(n)
 * scan (only if there are masters).
 */
function scopedInstances(nodes: BpDocument['nodes'], scope: SymbolScope): string[] {
  const out = new Set(scope.instances);
  if (scope.instancesOf !== undefined) {
    for (const master of scope.masters) {
      for (const id of scope.instancesOf(master)) {
        out.add(id);
      }
    }
  } else if (scope.masters.size > 0) {
    for (const key of Object.keys(nodes)) {
      const node = nodes[key] as Node;
      if (node.type === 'symbolInstance' && scope.masters.has(node.masterId)) {
        out.add(key);
      }
    }
  }
  return [...out].filter((id) => Object.hasOwn(nodes, id));
}

/** Walks an instance and its master side by side; returns the first place they differ. */
function compareInstance(
  instanceId: string,
  masterId: string,
  ctx: CheckContext,
  visited: Set<string>,
): { copyId: string; message: string } | undefined {
  const work: [string, string][] = [[instanceId, masterId]];
  while (work.length > 0) {
    const [copyId, sourceId] = work.pop() as [string, string];
    visited.add(copyId);
    const copies = (ctx.nodeAt(copyId) as Extract<Node, { children: string[] }>).children;
    const sources = (ctx.nodeAt(sourceId) as Extract<Node, { children: string[] }>).children;
    if (!copies.every(ctx.hasNode)) {
      return undefined; // dangling child, already reported
    }
    const fail = (message: string) => ({ copyId, message });
    const missing = copies.find((c) => ctx.nodeAt(c).sourceId === undefined);
    if (missing !== undefined) {
      return fail(`copy "${missing}" has no sourceId`);
    }
    if (copies.length !== sources.length) {
      return fail(
        `"${copyId}" has ${copies.length} ${copies.length === 1 ? 'copy' : 'copies'}, but its source "${sourceId}" has ${sources.length} ${sources.length === 1 ? 'child' : 'children'}`,
      );
    }
    const j = copies.findIndex((c, k) => ctx.nodeAt(c).sourceId !== sources[k]);
    if (j >= 0) {
      return fail(
        `copy ${j} of "${copyId}" mirrors "${ctx.nodeAt(copies[j] as string).sourceId}", but child ${j} of "${sourceId}" is "${sources[j]}"`,
      );
    }
    for (let k = copies.length - 1; k >= 0; k--) {
      const c = copies[k] as string;
      const s = sources[k] as string;
      if (!ctx.hasNode(s)) {
        continue; // dangling sourceId, already reported
      }
      const copy = ctx.nodeAt(c);
      const source = ctx.nodeAt(s);
      if (copy.type !== source.type) {
        return fail(`copy "${c}" is ${a(copy.type)}, but its source "${s}" is ${a(source.type)}`);
      }
      if (copy.type === 'symbolInstance') {
        const sourceMaster = (source as NodeOf<'symbolInstance'>).masterId;
        if (copy.masterId !== sourceMaster) {
          return fail(`copy "${c}" uses master "${copy.masterId}", but its source "${s}" uses "${sourceMaster}"`);
        }
      } else if (isContainer(copy) && !visited.has(c)) {
        work.push([c, s]);
      }
    }
  }
  return undefined;
}

/** Every vertex on a cycle (Tarjan's SCC, iterative). O(V + E). */
function nodesOnCycles(edges: ReadonlyMap<string, readonly string[]>): Set<string> {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const result = new Set<string>();
  let next = 0;
  const visit = (v: string) => {
    index.set(v, next);
    low.set(v, next);
    next++;
    stack.push(v);
    onStack.add(v);
  };
  for (const start of edges.keys()) {
    if (index.has(start)) {
      continue;
    }
    visit(start);
    const work: { v: string; i: number }[] = [{ v: start, i: 0 }];
    while (work.length > 0) {
      const frame = work[work.length - 1] as (typeof work)[number];
      const successors = edges.get(frame.v) ?? [];
      if (frame.i < successors.length) {
        const w = successors[frame.i++] as string;
        if (!index.has(w)) {
          visit(w);
          work.push({ v: w, i: 0 });
        } else if (onStack.has(w)) {
          low.set(frame.v, Math.min(low.get(frame.v) as number, index.get(w) as number));
        }
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent !== undefined) {
        low.set(parent.v, Math.min(low.get(parent.v) as number, low.get(frame.v) as number));
      }
      if (low.get(frame.v) === index.get(frame.v)) {
        const component: string[] = [];
        let w: string;
        do {
          w = stack.pop() as string;
          onStack.delete(w);
          component.push(w);
        } while (w !== frame.v);
        if (component.length > 1 || successors.includes(frame.v)) {
          component.forEach((m) => result.add(m));
        }
      }
    }
  }
  return result;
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
