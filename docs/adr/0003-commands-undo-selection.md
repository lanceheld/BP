# ADR 0003: Command system, undo/redo and selection model

- **Status:** Accepted; §2 amended by [ADR 0011](0011-node-delete-subtree-insert.md) (`node.delete` implemented; subtree insert planned); §3's editor API extended by [ADR 0014](0014-web-fs-document-session.md) (`savePoint()`, `markSaved(point?)`)
- **Date:** 2026-12-12
- **Issue:** #6 (slice 1)
- **Deciders:** System Architect persona; final approval by Lance on merge

## Context

[ARCHITECTURE.md](../ARCHITECTURE.md#data-flow) says every document change is a named command that produces Immer patches, and that undo/redo, dirty tracking, autosave and renderer invalidation all come from those patches. #6 adds the user-facing rules: an unlimited history with a configurable memory cap, "Undo Move" labels in the Edit menu, continuous gestures (drag, slider scrub) collapsing into one undo step, and selection (multi-select, focused group) restored on undo, as XD users expect (#2: behavior only, no XD code). This ADR fixes the concrete API of `packages/commands` so the Engineer can implement it directly. The document shape comes from [ADR 0002](0002-scene-graph-schema.md).

## Decision

### 1. Patch engine: Immer

**Chosen: `immer` 11.2.14** (MIT, zero dependencies), pinned exactly as a `dependency` of `@bp/commands`. It's a new runtime dependency, so **Security review is required** on the PR (#63).

- `enablePatches()` is called once in `src/editor.ts` at module load. Commands run through `produceWithPatches`; undo and redo use `applyPatches`. Redo **never re-runs** a command. It reapplies the stored forward patches, so ids and other generated values stay identical.
- **`autoFreeze` stays on** (Immer default). Every document the editor hands out is deeply frozen, so a stray mutation in `ui`, `render` or a plugin throws in strict mode instead of corrupting history. Immer only freezes newly produced subtrees; the initial document is frozen once in `reset()` with `freeze(doc, true)` (O(n), on load only).
- Rejected: hand-written inverse operations per command (error-prone, and no single mechanism for autosave and invalidation) and snapshot-per-step undo (memory grows with document size × steps).

### 2. Commands and the bus

```ts
/** Serializable intent; what menus, hotkeys, the inspector, plugins and __bpTest send. */
interface Command<K extends string = string> {
  readonly type: K;
  readonly args?: unknown;
}

interface CommandContext {
  readonly selection: Selection; // selection when the command started
  setSelection(next: SelectionInput): void; // becomes selectionAfter; pruned + normalized (§4)
  readonly ids: IdGenerator; // from @bp/model; sequentialIds in tests
}

interface CommandDefinition<A = void> {
  readonly type: string; // 'node.move'; dotted, lowercase, unique
  readonly label: string | ((args: A) => string); // noun phrase, Title Case: 'Move', 'Rename'
  /** Required for commands reachable from plugins (#53): rejects untrusted args before run. */
  readonly isArgs?: (args: unknown) => args is A;
  run(draft: Draft<BpDocument>, args: A, ctx: CommandContext): void;
}

function defineCommand<A>(def: CommandDefinition<A>): CommandDefinition<A>;
class CommandRegistry {
  register(...defs: CommandDefinition<any>[]): void;
  get(type: string): CommandDefinition<any> | undefined;
}
```

- `defineCommand` throws on a malformed type (dotted names with lowerCamel segments, such as `node.move`), and `CommandRegistry.register` throws on a duplicate type.
- **Typed dispatch** uses declaration merging. Each command module adds `interface CommandArgsMap { 'node.move': MoveArgs }` to `@bp/commands`, and `dispatch<K extends keyof CommandArgsMap>(type: K, args: CommandArgsMap[K])` checks arguments at compile time. `dispatchCommand(cmd: Command)` is the untyped path for plugins, menu specs and tests.
- `run` mutates the draft and may call `ctx.setSelection`. To refuse, it throws `CommandError(code, message)`. Immer discards the draft, nothing changes, and `dispatch` returns `{ ok: false, error }`. An unknown type or failed `isArgs` returns `{ ok: false, error }` with code `unknown_command` or `invalid_args`. The bus never throws for user-reachable failures.
- **Labels:** the Edit menu shows `Undo <label>` / `Redo <label>`, or a disabled plain `Undo` / `Redo` when its stack is empty. Labels are user-facing text, so the Writer reviews them and UI/UX confirms them against XD. They're plain English strings until localization exists.
- **Slice 1 ships the engine plus three real commands** that the tests and the first tools need: `node.insert` (`{ parentId: NodeId | Id; index?: number; node: Node }`, label from args, for example `'Rectangle'`), `node.move` (`{ ids: NodeId[]; dx: number; dy: number }`, adds to `transform[4]`/`[5]`, label `'Move'`). `node.insert` keeps `layout.stack.gaps` in step with `children` (one `spacing` entry per added child after the first), and rejects an inserted container that already has children (`invalid_args`), because a single-node insert must not introduce dangling or multiply-parented references; subtree insert (paste, duplicate) will be its own command that checks references. Node lookups in commands use own-property access only, so ids such as `__proto__` or `constructor` give `not_found`/`invalid_args` instead of reaching `Object.prototype`. and `node.rename` (`{ id; name }`, label `'Rename'`). `node.delete` waits for slice 2, because it has to clean up `REF_FIELDS`/`DOC_REF_FIELDS` references to keep the document valid.

### 3. Editor, history and gestures

```ts
function createEditor(opts: {
  document: BpDocument;
  registry: CommandRegistry;
  ids?: IdGenerator;
  history?: { maxEntries?: number; maxPatchOps?: number }; // defaults: Infinity, 500_000
  validate?: 'off' | 'commit' | 'every'; // default 'off'; see §6
}): Editor;

interface Editor {
  getState(): EditorState; // same object until something changes
  subscribe(listener: (state: EditorState, change: EditorChange) => void): () => void;
  dispatch<K extends keyof CommandArgsMap>(type: K, args: CommandArgsMap[K]): DispatchResult;
  dispatchCommand(command: Command): DispatchResult;
  undo(): boolean;
  redo(): boolean; // false when nothing to do
  beginGesture(label?: string): void;
  endGesture(): void;
  cancelGesture(): void;
  setSelection(next: SelectionInput): void; // selection-only change, never a history entry
  reset(document: BpDocument): void; // File > Open / New / loadFixture: clears history + selection, marks clean
  markSaved(): void;
  getLastCommand(): Command | null; // for window.__bpTest
}

interface HistoryEntry {
  readonly id: number; // monotonically increasing, used for dirty tracking
  readonly label: string;
  readonly patches: readonly Patch[];
  readonly inversePatches: readonly Patch[];
  readonly selectionBefore: Selection;
  readonly selectionAfter: Selection;
}
type DispatchResult = { ok: true; recorded: boolean } | { ok: false; error: CommandError };
```

- **Dispatch outside a gesture:** run the command and get `[next, patches, inverse]`. If `patches` is empty, nothing is recorded; if the selection changed, it's applied and listeners are notified, otherwise nothing happens at all. If there are patches, the editor pushes a `HistoryEntry` and **clears the redo stack**.
- **Undo** applies the top entry's `inversePatches`, restores `selectionBefore` and moves the entry to the redo stack. **Redo** applies `patches`, restores `selectionAfter` and moves the entry back. Both prune the selection (§4).
- **Dirty tracking:** `dirty = (top undo entry id ?? history.baseId) !== savedId`, or a gesture is open with patches. `baseId` is the id of the most recently evicted entry (0 if none), because after eviction an empty undo stack means "the state after the last evicted entry", not the initial state. `markSaved()` sets `savedId` the same way, and `reset()` sets both to 0. If the saved entry is later cleared from redo, the document stays dirty until the next save, which is the correct behavior.
- **Memory cap.** The cost of an entry is `patches.length + inversePatches.length`. Counting ops is deterministic and cheap, and patch values share structure with the frozen documents, so the count is a reasonable proxy for memory. After each push, while `undo.length > maxEntries` or the total cost of the undo and redo stacks is over `maxPatchOps`, the oldest undo entry is dropped. The entry just pushed is never dropped. "Unlimited" means `maxEntries = Infinity`, and the patch cap is a preferences setting later.
- **Gestures** (one drag = one undo step). `beginGesture(label?)` opens a pending entry. Each dispatch inside it applies to the live document right away, so canvas and panels update as usual, and then merges into the pending entry: `patches = [...pending.patches, ...new.patches]`, `inversePatches = [...new.inversePatches, ...pending.inversePatches]`. `selectionBefore` is the selection at **`beginGesture`** (so Escape and undo mid-gesture restore what the user had when the gesture started, including a selection change between pointerdown and the first move) and `selectionAfter` is the selection at `endGesture`. The label is the gesture label if one was given, otherwise the first recorded command's label.
  - The redo stack is cleared by the first dispatch in the gesture that produces patches.
  - `endGesture()` pushes the pending entry if it has patches and discards it otherwise.
  - `cancelGesture()` (Escape mid-drag) applies the pending `inversePatches`, restores `selectionBefore` and pushes nothing.
  - `undo()` during a gesture equals `cancelGesture()` and returns true. `redo()` during a gesture returns false.
  - If `endGesture` fails validation (§6), the gesture is cancelled (a `cancel` change is emitted) and then `CommandValidationError` is thrown.
  - Calling `beginGesture` while a gesture is open throws, because that's a programming error. `ui` must end the gesture on `pointerup`, `pointercancel` and window blur.
  - **Optional compaction** at `endGesture`: if every op is `replace` and no path is a strict prefix of another, keep only the last forward patch and the first inverse patch per path. This keeps a 300-event drag to a handful of ops. It must pass the same property tests as the uncompacted version.
- **Change events.** Listeners run synchronously, once per state change. `EditorChange = { source: 'command' | 'undo' | 'redo' | 'cancel' | 'selection' | 'reset' | 'meta'; patches: readonly Patch[] | null }`. `'meta'` (patches `[]`) covers `beginGesture`, an `endGesture` that records nothing, and `markSaved`: `EditorState` changed but the document didn't. An `endGesture` that records an entry emits `source: 'command'` with `patches: []`, because the patches were already sent step by step. `patches` holds the patches just applied (inverse ones for undo and cancel), `[]` for a selection-only change and `null` for reset (meaning everything changed). The helper `changedNodeIds(patches): Set<NodeId>` (patch path `['nodes', id, …]`) feeds renderer invalidation in the composition root. `render` and `io` still never import `commands`.

### 4. Selection model

```ts
interface Selection {
  readonly pageId: Id; // active page
  readonly ids: readonly NodeId[]; // ordered by selection order, unique
  readonly focusedGroupId: NodeId | null; // deep-select scope (double-click into a group); null = top level
}
type SelectionInput = Partial<Selection>; // missing fields keep their current value

interface EditorState {
  readonly document: BpDocument; // frozen
  readonly selection: Selection; // frozen
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  readonly dirty: boolean;
  readonly inGesture: boolean;
}
```

- Selection lives in the editor next to the document. It's **not saved** in `.bp`, and changing only the selection **doesn't create a history entry** (XD doesn't undo selection changes). Every entry still records `selectionBefore` and `selectionAfter`, so undo and redo restore the selection the user had around that change, including the page.
- **Normalize/prune** (`normalizeSelection(doc, sel)`, a pure exported function) runs on every `setSelection`, `ctx.setSelection`, undo, redo and reset. It drops ids missing from `doc.nodes`, duplicate ids and ids not on `pageId`. It sets `focusedGroupId` to null if that node is gone, and falls back to `pages[0].id` if the page is gone. If the result equals the current selection (shallow compare), the old object is kept so subscribers don't re-render.
- **When pruning runs:** undo, redo, reset, `setSelection` and `ctx.setSelection` always prune. After a dispatch, the page walk happens only if a patch touches `children`, a whole node, or anything outside `nodes`; a plain property change (a drag) skips it. `Id` (from `@bp/model`) is used for page ids; there is no separate `PageId` type.
- Finer scope rules (for example, that selected ids must be children of `focusedGroupId`) belong to the selection tools in `ui` (#9). The editor only guarantees the invariants above.
- `getState()` is compatible with React's `useSyncExternalStore`. `commands` takes no React or Zustand dependency. If `ui` wants selectors, it can wrap the editor in a Zustand store; that's a `ui` decision.

### 5. Package layout

```
packages/commands/src/command.ts     Command, isCommand (exists), CommandError, CommandArgsMap
packages/commands/src/registry.ts    defineCommand, CommandRegistry
packages/commands/src/selection.ts   Selection, SelectionInput, normalizeSelection, emptySelection(doc)
packages/commands/src/history.ts     HistoryEntry, push/evict/merge helpers (pure)
packages/commands/src/editor.ts      createEditor, Editor, EditorState, EditorChange, changedNodeIds
packages/commands/src/builtins/      node.insert, node.move, node.rename + coreCommands array
packages/commands/src/testing/       test-only command set + arbitraries, exported as @bp/commands/testing
```

New dependencies: `immer` (dependency, Security review). `fast-check` 4.11.0 is a devDependency (same pin as `@bp/model`), and `@bp/model/testing` provides document arbitraries.

### 6. Validation after commands

The `validate` option runs `validateDocument` from `@bp/model` on the produced document **before it is committed**. On failure, the editor throws `CommandValidationError` with the issues, and the state stays unchanged. With `'commit'`, validation runs on dispatches outside gestures and at `endGesture`; with `'every'`, it also runs on every gesture step. The composition root passes `'commit'` in dev builds and `'off'` in release builds, so the cost is zero in production. Unit tests use `'every'`. Validation never runs per frame in release.

## Test approach (#62, Vitest)

- **Property (the #6 acceptance test):** `fc.assert` over `arbDocument({ maxNodes: 15 })` × a random list of 1–30 commands from `@bp/commands/testing`: insert a rectangle into a random container or page, move random ids, rename, set a selection, and commands that are no-ops on purpose. Dispatch them all with `validate: 'every'`, then undo until `!canUndo`. Assert the document `toStrictEqual` the original and that each step validates. Then redo until `!canRedo` and assert it equals the final document and selection. The same property runs with commands wrapped in random gestures, and with interleaved undo, redo and new dispatches checked against a model (a list of snapshots), which verifies that the redo stack is cleared.
- **Gestures:** 50 `node.move` dispatches inside one gesture give one entry labeled `Move`. One undo restores the start position, and `cancelGesture` restores it without creating an entry. An empty gesture records nothing. `undo` mid-gesture equals cancel. Compaction, if implemented, gives the same results.
- **Selection:** select A, insert B (which selects B), undo: the selection is A again; redo: the selection is B. After an undo that removes selected nodes, those ids are pruned. A selection-only change records nothing.
- **History:** the `maxEntries` and `maxPatchOps` eviction order, no-op dispatches not recorded, labels (`undoLabel === 'Move'`), dirty after save/undo/redo/evict, `CommandError` and `invalid_args` leave the state unchanged, frozen state (mutating `getState().document` throws).
- **E2E** (QA, after tools exist in `ui`): draw a rectangle, Cmd/Ctrl+Z removes it, Shift+Cmd/Ctrl+Z restores it; the Edit menu reads "Undo Move" after a drag.

## Consequences and risks

- One mechanism, Immer patches, drives undo, redo, dirty tracking, autosave and invalidation. Commands stay small, synchronous and pure with respect to the draft.
- **Performance (#55):** `produceWithPatches` costs roughly the size of the touched path, which stays small thanks to the normalized document. A drag creates one produce per pointer event. Add a #55 benchmark: 100 nodes moved per event over 300 events on a 10k-node document must stay under 4 ms per dispatch. Compaction bounds gesture memory.
- `autoFreeze` costs a little per produce. If profiling shows it matters, it can be turned off in release only, with tests and dev builds keeping it on.
- Undo history is per editor (per open document) and lives in memory only. It isn't saved and doesn't survive a restart, which matches XD.
- Plugins (#53) get `dispatchCommand` only, and `isArgs` is mandatory for any command exposed to them. The plugin API design decides which commands those are.
