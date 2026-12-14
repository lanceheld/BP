# ADR 0011: `node.delete` and subtree insert (#6, slice 2a)

- **Status:** Accepted for §1, §2 and the delete half of §4, implemented in #6 slice 2a (PR #137). §3 (subtree insert) is Proposed and not implemented yet (planned for slice 2b).
- **Date:** 2026-12-14
- **Issue:** #6 (slice 2a); amends [ADR 0003](0003-commands-undo-selection.md) §2
- **Deciders:** System Architect persona; final approval by Lance on merge

## Context

The invariant from ADR 0003 §6 is that **`validateDocument` passes after every command** (the document was valid before). Slice 1 left two gaps. There is no delete, because removing a node must clean up every reference to it (`REF_FIELDS`, `DOC_REF_FIELDS` in `packages/model/src/validate.ts`). And `node.insert` rejects containers that have children, because a subtree can carry dangling, wrongly typed or multiply parented references. This ADR closes both gaps. Both commands stay plain Immer patch commands, so undo and redo need nothing new.

XD behavior (XD's published component behavior, behavior only, per #2; no text is copied): deleting an object from a main component removes it from every instance; deleting a layer inside an instance removes it from that instance only; deleting a main component leaves its instances, and XD regenerates the main component when it's needed. Anything else marked _unverified_ below is a guess for UI/UX to confirm.

## Decision

This slice implements only `node.delete` and the reference-policy tables (§1, §2, and §4 for delete). `node.insert` is unchanged until slice 2b (§3).

### 1. `node.delete`

`{ ids: NodeId[] }`, label `'Delete'`. `isArgs` requires a non-empty array of strings. In `run`, ids are de-duplicated and each one must be an own node (`ownNode`), otherwise `not_found`. Page ids are not nodes, so they give `not_found` too; deleting a page will be its own command.

**Algorithm.** It's O(n + refs) per delete: one scan (`buildIndex`) builds `parentOf` (page or container) and `refsTo`, every `REF_FIELDS`/`DOC_REF_FIELDS` reference indexed by its target (which includes the `deleteOwner` back-references, `sourceId` → its copies). Cleanup then visits only the references into `D`. That's fine for a discrete command. The #55 benchmark is `packages/commands/src/builtins/delete.bench.ts`: delete 100 nodes from a 10k-node document in under 16 ms (also "delete all 10k", no budget). Run it with `pnpm vitest bench --run packages/commands --silent=false`; it isn't in CI yet.

1. **Closure `D`.** Start with the ids plus their whole subtrees, then repeat until nothing changes:
   - **Master propagation (XD):** add every node whose `sourceId` is in `D`, with its subtree. This removes the copies in every instance, including copies inside nested instances.
   - **Cascade when empty:** add a `booleanGroup` (schema `min(1)`) or a `repeatGrid` (exactly one child; deleting its template deletes the grid) once all its children are in `D`, that is, when its last remaining child joins `D`. A container that was already empty is left alone. Plain `group` and `scrollGroup` cascade too, because XD doesn't keep empty groups (_unverified_). `artboard`, `symbolMaster` and `symbolInstance` stay when emptied.
2. **Reject after the closure, before the draft is touched:**
   - `inside_instance`: a requested id whose nearest `symbolInstance` ancestor is not in the final closure `D`. It needs `D`, so it is checked after step 1. If the nearest instance is in `D`, its whole subtree is too, so the result is the same as deleting the instance. XD allows deleting a copy (it affects one instance only), but ADR 0002 needs copies to mirror the master exactly (`instance_structure_mismatch`), so the model has no way to represent a removed copy yet. See "Needs Lance".
   - `master_in_use` (the `reject` row of §2): a node outside `D` is a `symbolInstance` whose `masterId` is in `D`. XD would keep those instances (see "Needs Lance").
3. **Clean up references** on every node outside `D` and on the document, driven by the tables (§2).
4. **Unlink:** for each surviving parent (page or container), remove the children that are in `D`. For each removed index `i`, from the highest down, when `layout.stack.gaps` exists and is non-empty, also remove `gaps[min(i, gaps.length - 1)]`. This mirrors insert, which splices at `at`, and keeps `gaps.length === children.length - 1`. The new `children` and `gaps` arrays are built in one pass from the original and assigned (one patch per array, no per-index splicing on the draft). Which neighbouring gap XD keeps is _unverified_.
5. `delete draft.nodes[id]` for every id in `D`.
6. **Resources are left in place** even if nothing references them now. The validator doesn't flag unused resources, and undo needs the bytes. Pruning them at save time is a #8 (io) decision.
7. **Selection:** `ctx.setSelection({ ids: [] })`. XD leaves nothing selected after Delete (_unverified_). If the focused group was deleted, `normalizeSelection` clears `focusedGroupId`.

### 2. Table-driven reference cleanup

Every row of `REF_FIELDS` and `DOC_REF_FIELDS` gets a **required** `onDelete` field (`RefCleanup` on node rows, see below for document rows), so a new reference kind can't be added without a policy (it's a compile error otherwise). A test also asserts that each row has a policy. `RESOURCE_FIELDS` needs none (resources are never deleted by node commands).

```ts
/** What happens to a reference when its target node is deleted. `ref.path` (from `collect`) locates it. */
type RefCleanup =
  // Delete the key / splice the array element at ref.path.slice(0, depth). With pruneEmpty, then
  // delete the object holding that key if it's left empty.
  | { readonly kind: 'remove'; readonly depth: number; readonly pruneEmpty?: boolean }
  | { readonly kind: 'deleteOwner' } // the owner node joins D (handled in the closure, §1 step 1)
  | { readonly kind: 'reject'; readonly code: string }; // CommandError(code), before the draft is touched (§1 step 2)
```

`REF_FIELDS` rows have `onDelete: RefCleanup`. `DocRefField.onDelete` is `Exclude<RefCleanup, { kind: 'deleteOwner' }>`, because the document has no owner node.

| Row (table)              | Policy                          | Effect                                                                                                                                                                   |
| ------------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `maskId`                 | `remove`, depth 1               | The group stops masking and stays a plain group (_unverified_; XD may delete or release the group instead)                                                               |
| `destinationId`          | `remove`, depth 2               | Removes the whole `interactions[i]`, including `scrollTo`; an emptied `interactions` array stays `[]`. XD drops the wire when its target artboard is gone (_unverified_) |
| `masterId`               | `reject`, `master_in_use`       | §1 step 2                                                                                                                                                                |
| `sourceId`               | `deleteOwner`                   | Master propagation (§1 step 1)                                                                                                                                           |
| `states`                 | `remove`, depth 4               | Drops the key from `states[i].overrides`                                                                                                                                 |
| `overridden`             | `remove`, depth 2               | Drops the key from the instance's `overridden`                                                                                                                           |
| `overrides` (repeatGrid) | `remove`, depth 3, `pruneEmpty` | Drops the key from `overrides[cell]`, then drops `overrides[cell]` if it's now empty (`pruneEmpty: true`)                                                                |
| `homeArtboardId` (doc)   | `remove`, depth 1               | Unsets it; Preview falls back to the first artboard. Whether XD moves home elsewhere is _unverified_                                                                     |
| `flows` (doc)            | `remove`, depth 2               | Removes the flow that starts at the deleted artboard; an emptied `flows` array stays `[]` (_unverified_)                                                                 |
| `components` (doc)       | `remove`, depth 3               | Removes the master id from `assets.components` (panel order)                                                                                                             |

Several removals can hit one array (two interactions on the same node, for example). They are applied grouped by array: each array is rebuilt once from the original without the removed indices and assigned. Keys are deleted from objects. Owners in `D` are skipped. Rows that run after reachability (`PLACEMENT_CHECKS`) need no policy: after cleanup, `mask_not_child`, `override_target_outside`, `source_*`, `gaps_length_mismatch` and `child_type_not_allowed` hold by construction. The property and unit tests (below) check that claim.

### 3. Subtree insert (`node.insert`, extended): planned (slice 2b), not implemented

Everything in this section, including `insertSubtree`, `checkInserted`, the parent-context rules (`inside_instance` and `master_in_use` on insert) and the insert benchmark, is planned for slice 2b. Nothing here is implemented yet.

**Argument shape:** `{ parentId; index?; node: Node; descendants?: Node[] }`. `node` is the root and `descendants` holds every other node in the subtree, in any order. Slice 1 callers keep working unchanged. An **array** is used rather than a `Record<NodeId, Node>`, because a record would add key/id agreement checks and would carry `__proto__`-style keys from untrusted (plugin, clipboard) JSON. `isArgs` runs `NodeSchema.safeParse` on the root and on every descendant (O(subtree)). The label still comes from the root type. Paste and duplicate (later slices) will call the same exported helper `insertSubtree(draft, args, ctx)` under their own labels.

Checks, all O(subtree) plus ancestor walks, all **before** the draft is touched, in this order:

1. **Ids:** an id repeated within the subtree, or already in `doc.nodes` (own property), gives `duplicate_id`. An id that is a reserved or prototype key (`id in draft.nodes` but not own) gives `invalid_args`. Interaction ids in the subtree that collide with each other or with the document give `duplicate_id` (the validator treats interaction ids as document-wide).
2. **Tree shape:** walk `children` from the root with a visited set. A child id that isn't in the subtree gives `dangling_ref`, or `multiple_parents` if it is an existing document node, because the subtree can't adopt or share an existing node. An id listed twice, or a listing of the root, gives `multiple_parents` (this covers cycles). A descendant that isn't reached from the root gives `orphan`. An `artboard` anywhere but as a root inserted into a page gives `artboard_not_root`.
3. **References:** for every inserted node and every `REF_FIELDS` row, the target must be in the subtree or be an own node of the document (`dangling_ref`), and its type must match `allowed` (`wrong_ref_type`). Override keys (`states`, `overridden`, `overrides`) must point inside the subtree. Their scope is checked in step 5. Every `RESOURCE_FIELDS` entry must exist with the right kind (`missing_resource`, `wrong_resource_kind`). New resources are added by a separate io/import command first; insert never creates resources.
4. **Parent context** (this also applies to single-node insert; it tightens slice 1, which could already produce invalid documents here): parent inside an instance or the instance itself gives `inside_instance`. A parent that is a `symbolMaster` (or inside one) with at least one instance gives `master_in_use` until a master-edit command materializes the new copies (XD adds them to every instance). A `repeatGrid` parent gives `not_container` (it has exactly one child). An `artboard` root under a non-page parent gives `artboard_not_root`.
5. **Rows that depend on context:** after splicing into the draft, run the `PLACEMENT_CHECKS` rows and the symbol checks (`symbol_cycle`, `instance_structure_mismatch`) **on the inserted nodes and the parent only**, with a `CheckContext` for the draft. Any problem throws `CommandError(issue.code, message)`. Immer discards the draft, so nothing changes. Add `checkInserted(doc, nodeIds): ValidationIssue[]` to `@bp/model` (it reuses `createCheckContext` and the existing rows; `checkSymbols` becomes callable for a subset of instances and masters) so the commands package doesn't re-implement rules. It's O(n) for the context DFS, which is acceptable for discrete actions. The #55 benchmark (planned): insert a 1k-node subtree into a 10k-node document in under 16 ms.

After the checks, each node is deep-cloned into `draft.nodes` (as today), the root is spliced into the parent with the same `gaps` handling, and the root is selected (`ids: [root.id]`).

### 4. Undo and selection

Implemented for delete; the insert half is planned with §3. Both commands only mutate the draft, so undo applies the inverse patches: the nodes, interactions, flows, `homeArtboardId`, component order, `gaps` and cascaded containers all come back exactly. `selectionBefore` and `selectionAfter` come from the history entry. Undoing a delete re-selects what was selected before it (usually the deleted nodes). Redo leaves nothing selected.

### New `CommandError` codes

- **Implemented (delete):** `not_found` (existing code), `inside_instance`, `master_in_use`.
- **Planned (insert, §3):** `inside_instance` and `master_in_use` on insert, and the validator codes reused as is: `duplicate_id`, `dangling_ref`, `wrong_ref_type`, `multiple_parents`, `orphan`, `artboard_not_root`, `missing_resource`, `wrong_resource_kind`, plus any `PLACEMENT_CHECKS` code from §3 step 5.

## Tests (#62, Vitest, `validate: 'every'`)

### Implemented (delete, slice 2a)

- **Property:** a `delete` step (1–3 picks from `editable()`, weight 2) in `arbStep`/`resolveStep` in `@bp/commands/testing`, plus a variant (weight 3) that picks from the strict parts of the page: masters, instances, grids, boolean groups and everything inside them, copies included. Every step validates, and undo-to-start equals the original. Rejected deletes (`inside_instance`, `master_in_use`) must leave the state unchanged. A fixed-seed check asserts that random sessions reach successful deletes and both rejections.
- **Delete, one case per cleanup row:** deleting a mask child (the group keeps its other children and has no `maskId`); an artboard that is the target of `transition` and `scrollTo` interactions, the home artboard and a flow start (interactions, home and flow are removed); a master child (copies removed in every instance, including nested ones, plus the `states` and `overridden` keys); a template descendant of a repeat grid (`overrides` keys removed, empty cells removed); an unused master (removed from `assets.components`); a master with instances (`master_in_use`); a copy inside an instance (`inside_instance`); deleting the instance itself (allowed); the last operand of a boolean group, a repeat-grid template and the last child of a group (cascade); a stack with `gaps` (first, middle and last child); a subtree whose interactions point outside it; an id given twice and a parent and its child given together; an unknown id and `__proto__` (`not_found`). Each case asserts `validateDocument(...).ok`, the selection is empty, and one undo gives back the original document `toStrictEqual`.
- **Table exhaustiveness:** every `REF_FIELDS`/`DOC_REF_FIELDS` row has `onDelete`, and a fixture with one reference of each kind (`sampleDocument()` page `p2`) survives deleting each target.
- **More delete cases:** the same ids in different orders give the same document; ids on different pages in one call; an artboard that is home, flow start and wire target deleted together with a mask that has its own interactions; two deletes in one gesture are one undo step; a node with id `doc`; and deleting every node of generated documents alone either validates and undoes exactly or fails with `master_in_use` / `inside_instance`.
- **Benchmark:** `packages/commands/src/builtins/delete.bench.ts` (delete 100 of 10k under 16 ms; delete all 10k).

### Planned (subtree insert, slice 2b)

- **Property:** an `insertSubtree` step that inserts a deep copy of a random `editable` subtree with fresh ids (via an id map, as `materializeInstance` does).
- **Subtree insert:** success with a group, mask, stack `gaps`, and an instance materialized with `materializeInstance` (selection is the root, undo restores). One rejection per code: duplicate id inside the subtree and against the document, reserved id, duplicate interaction id, unknown child, existing node as a child, child listed twice, a cycle, an orphan descendant, a nested artboard, `maskId` outside the subtree, `masterId` to a non-master, override key outside the subtree, missing resource, parent inside an instance, master with instances, a `repeatGrid` parent, a wrong operand under a `booleanGroup`, a master inside a repeat grid (`master_nested`), and an instance that doesn't mirror its master. Each one leaves the state unchanged.

## Consequences and risks

- **Divergence from XD (needs Lance):** BP rejects deleting a copy inside an instance and deleting a master that has instances. XD allows both. Matching XD needs a schema change: removed-copy records on instances, and a master that can live off-canvas or be regenerated. That's an ADR 0002 amendment with a migration, so it's deferred.
- Delete and insert scan the whole document (O(n)). If #55 benchmarks fail, keep a parent index in the editor, derived from patches.
- `RefField` gains a required field, a source-compatible change only for code that builds rows; the file format is unaffected.
