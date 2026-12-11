# ADR 0002: Scene-graph schema, validation and migrations

- **Status:** Accepted
- **Date:** 2026-12-11
- **Issue:** #5
- **Deciders:** System Architect persona; final approval by Lance on merge

## Context

Every package reads the document: `commands` patches it with Immer, `render` draws it, `io` stores it in `.bp` files (#8), plugins (#53) will script it. [ARCHITECTURE.md](../ARCHITECTURE.md#document-model) already fixes the basics (plain JSON, normalized nodes, `schemaVersion`, forward migrations). This ADR pins down the concrete shape, how it is validated on load, how it is serialized and migrated, and how it is tested, so `packages/model` can be implemented without guessing. Behavior is modeled on what XD users see (#2); no XD file format or code is used.

## Decision

### 1. Document shape (normalized)

```ts
type NodeId = string; // also PageId, ResourceId, AssetId…: /^[A-Za-z0-9_-]{1,64}$/

interface BpDocument {
  // "BpDocument", not "Document", to avoid clashing with the DOM type
  schemaVersion: 1; // literal of SCHEMA_VERSION
  id: string; // stable document id (autosave/recovery key)
  pages: Page[]; // ordered; at least one
  nodes: Record<NodeId, Node>; // every node of every page; key === node.id
  resources: Record<ResourceId, Resource>; // binary metadata; bytes live in the .bp container (#8), never in the model
  pluginData?: PluginData;
  // slice 2, all optional (absent = empty/none):
  assets?: {
    colors: ColorAsset[];
    characterStyles: CharacterStyleAsset[];
    components: NodeId[]; /* symbolMaster ids, panel order */
  };
  flows?: Flow[]; // { id, name, startArtboardId }
  homeArtboardId?: NodeId;
  gridDefaults?: GridSettings; // default layout/square grid for new artboards
}
interface Page {
  id: string;
  name: string;
  children: NodeId[]; // z-ordered roots: artboards + loose pasteboard objects (bottom first)
  guides?: Guide[]; // slice 2
}
interface Resource {
  id: ResourceId; // = lowercase hex SHA-256 of the bytes (dedup)
  kind: 'image' | 'video' | 'lottie' | 'font';
  mime: string;
  byteLength: number;
  width?: number;
  height?: number;
}
type PluginData = Record<string /* plugin id */, Record<string, string>>; // reserved for #53
```

- **No parent pointers are stored.** The parent index is derived in O(n) after load and maintained by the store (#6); storing both would let them disagree.
- **Ids.** `type IdGenerator = () => string`. Every factory (`createDocument`, `createNode`…) takes an `ids?: IdGenerator`. Default: 16 random base62 chars from `globalThis.crypto.getRandomValues` (~95 bits; no dependency). Tests use `sequentialIds(prefix)` → `n1`, `n2`, … so fixtures and snapshots are deterministic. Ids are opaque; nothing parses them.
- Coordinates are document px, y down. A node's `transform` maps its local space to its parent's (page for roots).

### 2. Nodes

`Node` is a discriminated union on `type`. All nodes share `BaseProps`; "styled" nodes add fills/strokes.

```ts
type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number]; // x' = a·x + c·y + e
type Color = string; // '#rrggbbaa', lowercase (canonical, diffable)
type BlendMode =
  | 'normal'
  | 'passThrough' /* groups only */
  | 'darken'
  | 'multiply'
  | 'colorBurn'
  | 'lighten'
  | 'screen'
  | 'colorDodge'
  | 'overlay'
  | 'softLight'
  | 'hardLight'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

interface BaseProps {
  id: NodeId;
  name: string;
  visible: boolean;
  locked: boolean;
  transform: Matrix; // translate/rotate/scale/skew; the inspector decomposes it
  transform3d?: { rotateX: number; rotateY: number; z: number }; // degrees, px
  opacity: number; // 0..1
  blendMode: BlendMode;
  effects: Effect[];
  constraints?: { left: boolean; right: boolean; top: boolean; bottom: boolean; fixWidth: boolean; fixHeight: boolean }; // absent = auto
  exportMark?: boolean; // "Mark for Export"
  interactions?: Interaction[];
  pluginData?: PluginData;
}
interface Styled {
  fills: Paint[];
  strokes: Stroke[];
}
interface Container {
  children: NodeId[];
  layout?: Layout;
}

type Paint = { visible: boolean } & (
  | { type: 'solid'; color: Color }
  | { type: 'linear'; start: [number, number]; end: [number, number]; stops: GradientStop[] } // points in 0..1 of the bbox
  | { type: 'radial'; center: [number, number]; radius: [number, number]; stops: GradientStop[] }
  | { type: 'angular'; center: [number, number]; angle: number; stops: GradientStop[] }
  | { type: 'image'; resourceId: ResourceId; scaleMode: 'cover' | 'contain' | 'stretch' }
);
type GradientStop = { offset: number; color: Color }; // offset 0..1, sorted
interface Stroke {
  visible: boolean;
  paint: Paint;
  width: number;
  align: 'inside' | 'center' | 'outside';
  cap: 'butt' | 'round' | 'square';
  join: 'miter' | 'round' | 'bevel';
  miterLimit: number;
  dash: number[];
  dashOffset: number;
}
type Effect = { visible: boolean } & (
  | { type: 'dropShadow' | 'innerShadow'; color: Color; x: number; y: number; blur: number }
  | { type: 'backgroundBlur'; amount: number; brightness: number; opacity: number }
  | { type: 'objectBlur'; amount: number }
);
interface Layout {
  padding?: { enabled: boolean; top: number; right: number; bottom: number; left: number };
  stack?: {
    axis: 'horizontal' | 'vertical';
    spacing: number;
    gaps?: number[]; /* per-gap override, length = children − 1 */
  };
}
interface Interaction {
  id: string;
  trigger: {
    type: 'tap' | 'drag' | 'hover' | 'time' | 'keypress' | 'voice';
    delay?: number;
    key?: string;
    utterance?: string;
  };
  action:
    | {
        type: 'transition' | 'autoAnimate' | 'overlay';
        destinationId: NodeId;
        animation: 'none' | 'dissolve' | `${'slide' | 'push'}${'Left' | 'Right' | 'Up' | 'Down'}`;
        easing: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'snap' | 'bounce' | 'wind';
        duration: number; // seconds
      }
    | { type: 'previous' }
    | { type: 'scrollTo'; destinationId: NodeId };
}
```

| `type`            | Extends                 | Own props                                                                                                                                                                                                                              | Slice |
| ----------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `artboard`        | Base, Styled, Container | `width`, `height`, `clipContent: boolean`; slice 2 optional: `viewportHeight` (scrolling), `grid`, `guides`                                                                                                                            | 1     |
| `group`           | Base, Container         | `maskId?: NodeId` (a child used as the clip shape; "Mask with Shape")                                                                                                                                                                  | 1     |
| `rectangle`       | Base, Styled            | `width`, `height`, `cornerRadius: [tl, tr, br, bl]`                                                                                                                                                                                    | 1     |
| `ellipse`         | Base, Styled            | `width`, `height`                                                                                                                                                                                                                      | 1     |
| `polygon`         | Base, Styled            | `width`, `height`, `sides` (int 3..100), `cornerRadius`, `starRatio` (0..1, 1 = plain polygon)                                                                                                                                         | 1     |
| `line`            | Base, `strokes`         | `x1`, `y1`, `x2`, `y2` (local)                                                                                                                                                                                                         | 1     |
| `path`            | Base, Styled            | `d` (SVG path data restricted to absolute `M L C Q Z`, single spaces), `fillRule: 'nonzero' \| 'evenodd'`                                                                                                                              | 1     |
| `text`            | Base, `strokes`         | `text: string`; `runs: { length: number; style: CharacterStyle }[]` (UTF-16 lengths, sum = `text.length`); `frame: { type: 'point' } \| { type: 'area'; width; height } \| { type: 'autoHeight'; width }`; `align`, `paragraphSpacing` | 1     |
| `image`           | Base, `strokes`         | `width`, `height`, `resourceId`, `scaleMode`, `crop?: { x; y; width; height }`                                                                                                                                                         | 1     |
| `booleanGroup`    | Base, Styled, Container | `op: 'union' \| 'subtract' \| 'intersect' \| 'exclude'`                                                                                                                                                                                | 2     |
| `repeatGrid`      | Base, Container         | `width`, `height`, `columns`, `rows`, `colGap`, `rowGap`, `cellId: NodeId` (template child); `overrides: Record<string /* "col,row" */, CellOverride>` for per-cell text/image data                                                    | 2     |
| `symbolMaster`    | Base, Styled, Container | `states: { id; name; overrides: Record<NodeId, NodeOverride> }[]`, `defaultStateId`                                                                                                                                                    | 2     |
| `symbolInstance`  | Base, Container         | `masterId`, `stateId`; its children are materialized copies, each carrying `sourceId` (the master node it mirrors); an override = a prop that differs from the source, listed in `overridden: Record<NodeId, string[]>`                | 2     |
| `scrollGroup`     | Base, Container         | `axis: 'vertical' \| 'horizontal' \| 'both'`, `viewport: { x; y; width; height }`                                                                                                                                                      | 2     |
| `video`, `lottie` | Base, `strokes`         | `width`, `height`, `resourceId`, `autoplay`, `loop`                                                                                                                                                                                    | 2     |

`CharacterStyle = { fontFamily; fontStyle; fontSize; color: Color; letterSpacing /* 1/1000 em */; lineHeight?: number /* px, absent = auto */; underline; strikethrough; textTransform: 'none' | 'uppercase' | 'lowercase' | 'titlecase'; baseline: 'normal' | 'superscript' | 'subscript' }`. Text color lives in runs, so `text` has no `fills`. Required fields are always present; optional fields are **omitted, never `undefined`**, so JSON round-trips exactly. Absent optional props mean the documented default.

### 3. Validation on load: zod v4

**Chosen: `zod` 4.x** (MIT, zero dependencies; pin the exact version, Security reviews the new runtime dependency). The zod schemas in `packages/model/src/schema/` are the single source of truth:

- TS types are `z.infer<…>` (no hand-written duplicates); `Node` is `z.discriminatedUnion('type', […])`; every object is `z.strictObject` (unknown keys are errors, so typos and newer-version data fail loudly rather than being silently dropped; extension data goes in `pluginData`).
- Because nodes are normalized (children are ids), the schema has **no recursion**, which keeps zod inference and `toJSONSchema` simple and fast.
- `z.toJSONSchema(DocumentSchema)` is written to `packages/model/schema/bp-document.schema.json` by a script; a unit test fails if the committed file drifts. It documents the format for `io`, plugins and external tools.
- Rejected: hand-written validators + hand-written types + hand-written JSON Schema. No dependency, but three artifacts that drift; error-path reporting would be ours to build. ajv + JSON Schema as the source: weaker TS inference and a larger dependency.

**Referential checks** (`checkReferences(doc)`, plain O(n) code run after the shape check, since zod can't express them):

1. Every `nodes` key equals its node's `id`; page ids, interaction ids and asset ids are unique.
2. Every id in a `children`, `maskId`, `cellId`, `masterId`, `destinationId`, `homeArtboardId`, flow or asset list exists and has the allowed type.
3. Each node has exactly one parent (one page or container lists it once); no node is unlisted (orphan). With 3 and a DFS from page roots using a visited set, cycles are impossible and reported if found.
4. Placement: `artboard` only in `page.children`; only container types have `children`; `maskId` is one of the group's children.
5. Text `runs` lengths are positive and sum to `text.length`; gradient stops are sorted; every `resourceId` exists in `resources`.

**Errors.** `type ValidationIssue = { path: string; code: string; message: string }`, with `path` a JSON Pointer (RFC 6901, e.g. `/nodes/r1/fills/0/color`) built from zod's `issue.path`; messages are human-readable (`expected '#rrggbbaa' color, got "red"`). At most 50 issues are returned. Validation runs on load, in tests and (dev builds only) as an assertion after each command; never per frame.

### 4. Serialization and load pipeline

`model` owns document JSON ↔ object; `io` (#8) wraps that string plus resource bytes in the `.bp` container.

```ts
function serialize(doc: BpDocument, opts?: { pretty?: boolean }): string;
type LoadError =
  | { kind: 'json'; message: string }
  | { kind: 'versionTooNew'; found: number; supported: number } // "made with a newer Blank Page"
  | { kind: 'versionInvalid' | 'migrationMissing'; message: string }
  | { kind: 'schema' | 'reference'; issues: ValidationIssue[] };
function deserialize(
  json: string,
): { ok: true; doc: BpDocument; migratedFrom?: number } | { ok: false; error: LoadError };
```

- **Canonical JSON:** object keys sorted by code-unit order at every level, arrays kept in order, numbers via `JSON.stringify` (shortest round-tripping form), `-0` written as `0`, non-finite numbers rejected by the schema. Compact by default; `pretty` (2-space) for fixtures. Same document ⇒ byte-identical output (stable diffs, hashing, golden tests). Sorting costs O(n log k) and is covered by the #55 save benchmark.
- **deserialize = `JSON.parse` → `migrate` → shape validation → `checkReferences`.** Migration runs on untyped JSON; only the final result is validated against the current schema. Nothing is repaired silently.

### 5. Migrations

```ts
interface Migration {
  from: number;
  to: number;
  migrate(doc: Record<string, unknown>): Record<string, unknown>;
} // to = from + 1, pure, must not mutate input
const MIGRATIONS: readonly Migration[] = []; // src/migrations/index.ts; one file per step: v1-to-v2.ts …
function migrate(
  raw: unknown,
  registry = MIGRATIONS,
  target = SCHEMA_VERSION,
): { ok: true; doc: unknown; from: number } | { ok: false; error: LoadError };
```

- Reads `schemaVersion` (must be an integer ≥ 1, else `versionInvalid`); `> target` → `versionTooNew`; then applies steps `from → target` in order; a gap → `migrationMissing`. Each step sets `schemaVersion` itself.
- **Fixtures:** `packages/model/fixtures/v<N>/*.json` (pretty canonical JSON). v1 fixtures are written now and **never edited once a v2 exists**. A test loads every fixture under every `v*/` and asserts it deserializes to a valid current document (and, per step, matches `fixtures/v<N>/expected-v<N+1>/` where provided).
- **Now (current version stays 1):** the real registry is empty and is tested via the identity path (v1 fixtures load unchanged). The framework itself is tested with a **synthetic, test-only chain** passed as `registry`/`target` (`v1→v2` renames a field, `v2→v3` adds one): asserts order, purity (inputs deep-frozen), `migratedFrom`, `versionTooNew` and gap detection. No fake migration ships in the product registry.
- **Version policy:** until the first public release (#60), additive changes stay at v1 without a migration (no files exist in the wild). After it, **every** schema change bumps `SCHEMA_VERSION` with a migration and fixture, even additive ones, so older apps report `versionTooNew` instead of a strict-key error.

### 6. Slicing and forward compatibility

- **Slice 1 (this run):** ids, all shared props and paint/stroke/effect/interaction/layout types, `Document`, `Page`, `Resource`, node types `artboard`, `group`, `rectangle`, `ellipse`, `polygon`, `line`, `path`, `text`, `image`; validation, references, serialize/deserialize, migration framework, fixtures, arbitraries, tests.
- **Slice 2 (later PR):** `booleanGroup`, `repeatGrid`, `symbolMaster`, `symbolInstance`, `scrollGroup`, `video`, `lottie`; `assets`, `flows`, `homeArtboardId`, `gridDefaults`, guides, artboard grids.
- Slice 2 is **purely additive**: new members of the `type` union and new optional fields (absent = empty), so every slice-1 document stays valid and no migration is needed. Placement rules and reference checks are table-driven (`CONTAINER_TYPES`, `REF_FIELDS`, `RESOURCE_FIELDS`, `PLACEMENT_CHECKS`) so slice 2 adds rows, not new code paths. Consumers `switch` on `type` with an exhaustive `never` check, so the compiler lists every place a new type must be handled.

### 7. Package layout and API

```
packages/model/src/ids.ts            IdGenerator, randomIds, sequentialIds
packages/model/src/schema/*.ts       zod schemas + inferred types (primitives, paint, nodes, document)
packages/model/src/validate.ts       validateDocument(unknown) → { ok, doc } | { ok: false, issues }; checkReferences
packages/model/src/serialize.ts      serialize, deserialize, canonicalStringify
packages/model/src/migrate.ts        migrate(); src/migrations/ registry
packages/model/src/factories.ts      createDocument, createPage, createNode(type, props, ids)
packages/model/src/testing/          fast-check arbitraries, exported as `@bp/model/testing` (tests only)
packages/model/fixtures/v1/          version fixtures      packages/model/schema/  generated JSON Schema
```

`model` gains `zod` (dependency) and `fast-check` (devDependency); it still imports nothing from the workspace.

## Test approach (#62, Vitest)

- **Arbitraries** (`arbDocument({ maxNodes })`): generate a tree shape first (each new node picks a parent among earlier containers or a page root), then props per type; ids from `sequentialIds`; numbers from `fc.double({ noNaN: true, noDefaultInfinity: true })` with `-0` mapped to `0`; colors from 4 bytes; optional fields either omitted or set, never `undefined`.
- **Properties:** every generated document validates; `deserialize(serialize(d))` is `ok` and `toStrictEqual(d)` (the #5 acceptance criterion); `serialize` is idempotent through a round trip; key order of the input object does not change output.
- **Rejection:** table-driven malformed documents (bad color, unknown key, wrong `type`, missing field, dangling child, two parents, cycle, orphan, artboard inside group, run lengths ≠ text length, missing resource, too-new version) assert `kind`, `path` and `code`; a snapshot of messages keeps them readable.
- **Migrations:** fixtures + synthetic chain as in §5. **Schema drift:** generated JSON Schema equals the committed file.
- Fixture files sit outside `src/` (`rootDir`); tests load them with Vitest's `import.meta.glob('../fixtures/v*/*.json', { eager: true })` (add `vite/client` types to the test file).

## Implementation notes (slice 1)

Details settled while implementing slice 1; they refine the decision above without changing it.

- **Versions:** `zod` 4.6.7 (dependency) and `fast-check` 4.11.0 (devDependency), both pinned exactly.
- **Unspecified enums:** text `align` is `'left' | 'center' | 'right'`. Path data `d` is empty or starts with `M`. `passThrough` is enforced by the schema (groups use `GroupBlendMode`), not by `checkReferences`.
- **Errors:** `validateDocument` failures also carry `kind: 'schema' | 'reference'` so `deserialize` can build the `LoadError` directly. Shape issues use zod's `code` (`invalid_type`, `invalid_format`, `unrecognized_keys` (one issue per key, the key appended to `path`), `invalid_union`, `invalid_key`, `too_small`, `too_big`, `invalid_value`); reference issues use `key_mismatch`, `duplicate_id`, `dangling_ref`, `wrong_ref_type`, `multiple_parents`, `orphan`, `cycle`, `artboard_not_root`, `mask_not_child`, `gaps_length_mismatch` (`layout.stack.gaps`, when present, must have children − 1 entries), `run_length_mismatch`, `stops_unsorted`, `missing_resource`. Descendants of an orphan or a cycle are not reported again; only the root cause is. Interaction destinations of `transition`/`autoAnimate`/`overlay` must be artboards; `scrollTo` may target any node.
- **Bounded errors:** paths and messages never echo unbounded input: pointer segments are cut to 64 chars + `…`, echoed values go through `describe()` (40 chars, JSON-quoted), and control characters (C0, DEL, C1, U+2028/2029) are written as `\uXXXX`, so a hostile file can't flood the error dialog or forge log lines.
- **`__proto__`:** zod's record parsing silently drops a `"__proto__"` member, so `deserialize` rejects that key (escaped or not) as a `json` error instead of losing data.
- **Migrations:** a step whose output does not set `schemaVersion` to its `to` is reported as `versionInvalid`.
- **JSON Schema:** reusable schemas carry `.meta({ id })`, so the generated file uses named `$defs` (`Node`, `Paint`, `Artboard`…). The drift test is a Vitest file snapshot of the Prettier-formatted output; `pnpm schema:generate` rewrites it.
- **Fixtures** are written with `serialize(doc, { pretty: true })` and then formatted by Prettier (which may put short arrays on one line), so they have canonical key order but are not byte-identical to `serialize` output. Tests compare parsed values, never bytes.
- **Test helpers:** `@bp/model/testing` also exports `sampleDocument()`, a small deterministic document with every slice-1 node type, used by the rejection table and the fixtures.
- **Performance:** the unit suite checks that a 10k-node document validates but asserts no timing (it would be flaky on shared CI runners); the < 100 ms budget stays with the #55 benchmark.

## Consequences and risks

- One schema definition yields types, runtime validation and JSON Schema; adding a prop is one edit plus tests.
- Strict keys mean a file with unexpected data fails to open instead of losing data; the error names the path. Recovery tooling, if needed, can call `migrate` and show issues.
- zod adds roughly 15–20 kB gzipped to the app bundle; acceptable against #55, and `zod/mini` is a drop-in fallback if it is not.
- Load time on large documents (validation + reference pass) is O(n) and gets a #55 benchmark (target: 10k-node document validates in < 100 ms on CI hardware).
- Materialized symbol instances (slice 2) duplicate nodes, trading file size for uniform render/hit-test code; the slice-2 PR confirms this with the Engineer before implementation.
