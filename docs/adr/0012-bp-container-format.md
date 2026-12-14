# ADR 0012: The `.bp` container format (#8, slice 8a)

- **Status:** Proposed
- **Date:** 2026-12-14
- **Issue:** #8 (slice 8a); also covers #84 and the container half of #81
- **Deciders:** System Architect persona; final approval by Lance on merge

## Context

`model` turns a document into canonical JSON and back (`serialize`/`deserialize`, ADR 0002 §4). Resource metadata (`Resource`: `id` = lowercase hex SHA-256 of the bytes, `kind`, `mime`, `byteLength`) lives in the model; the bytes do not. Something has to put the JSON and the bytes into one file, and read that file back safely. A `.bp` file comes from disk, from a download or from another user, so the reader treats every byte as hostile. The security review of #80 asked for checks in exactly this place: MIME, length and hash checks on resources (#84), and size limits applied before `JSON.parse` (#81).

Slice 8a is only the pure container codec in `packages/io`: bytes in, bytes out, no file access (ARCHITECTURE.md: `io` is "pure transforms over bytes and models"). **Out of scope (later slices):** atomic write (temp file + rename) and the Tauri Open/Save dialogs in `packages/platform` (8b); File > New/Open/Save/Save As/Revert/Close, File System Access API with a download fallback, the unsaved-changes prompt, the title-bar edited marker and the E2E tests (8c); running the load in a Web Worker with a timeout, and zod `.max()` limits (the rest of #81).

#8 says the container layout follows the general shape of XD's package (a zip with a manifest and a resources folder), so `.xd` import (#51) maps cleanly. A zip with a JSON manifest is a generic technique (ODF, EPUB and OOXML all use one). Nothing here copies XD code, documentation or file contents (#2).

## Decision

### 1. Layout

A `.bp` file is a plain zip archive with exactly these entries, in this order:

| Entry                    | Contents                                                      | Compression                                                                       |
| ------------------------ | ------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `manifest.json`          | §2, canonical JSON (`canonicalStringify(m, true)`), UTF-8     | deflate, level 6                                                                  |
| `document.json`          | `serialize(doc)` (compact canonical JSON, ADR 0002 §4), UTF-8 | deflate, level 6                                                                  |
| `resources/<sha256-hex>` | the raw bytes of one resource, one entry per id, sorted by id | `image`, `video`: stored (already compressed); `lottie`, `font`: deflate, level 6 |

- **A single `document.json`.** #8 offers "one JSON file per artboard so large files load lazily". Not now: the model is one normalized node map, `deserialize` validates the whole document at once (references cross artboards: symbols, wires, flows), and nothing loads lazily yet. Splitting would need partial validation and a partial store. The manifest names the document part (§2), so a later `formatVersion` can add parts without changing how today's files are read.
- **Resources are named by their id**, which is the SHA-256 of their bytes, so de-duplication is automatic: the writer's input is a map keyed by id, and ten nodes using one image give one entry.
- **The writer writes every resource in `doc.resources` and nothing else.** Bytes passed in for an id that isn't in `doc.resources` are ignored. Unused resources (still listed, but no node refers to them) are **not pruned** on save, because pruning would change the document and break `readBp(writeBp(d))` equality and undo (ADR 0011 §1 step 6 left this to #8). Removing unused resources becomes an explicit command later.
- **Deterministic bytes:** fixed entry order, every entry's modified time `new Date(1980, 0, 1)` (the DOS epoch; built with the _local-time_ constructor because fflate encodes DOS time with local-time getters, so a UTC timestamp would vary with the time zone), no directory entries, no comments, no extra fields, default `os`/`attrs`, and a pinned zip library. The same document and bytes always give the same file, which keeps tests and golden comparisons simple.

### 2. Manifest and versioning

```ts
interface BpManifest {
  format: 'bp'; // identifies the file; anything else is not_a_bp_file
  formatVersion: 1; // container version, FORMAT_VERSION; independent of the model's schema
  schemaVersion: number; // = the schemaVersion of document.json (SCHEMA_VERSION at write time)
  generator: string; // 'Blank Page' by default; ≤ 200 chars; informational only
  document: { path: 'document.json'; byteLength: number; sha256: string }; // of the UTF-8 bytes
  artboards: { id: NodeId; pageId: string }[]; // index in page order, then z-order; informational
}
```

- **Two versions, two owners.** `formatVersion` (the constant `FORMAT_VERSION = 1` in `io`) covers the zip layout and manifest shape. `schemaVersion` is the model's `SCHEMA_VERSION` (ADR 0002 §5), copied into the manifest so the reader can reject a too-new document **before** inflating and parsing a large `document.json`.
- **Policy:** any change to the layout or manifest bumps `formatVersion`. The reader supports every `formatVersion` up to its own (old files always open). A newer `formatVersion`, or a `schemaVersion > SCHEMA_VERSION`, gives `BpFormatError('newer_version')` (§5). The manifest is parsed in two steps: first only `format`, `formatVersion` and `schemaVersion` (so a v2 manifest with a different shape still gives `newer_version`), then the whole manifest with a strict zod schema (unknown keys are errors, as in ADR 0002).
- **Per-artboard split later:** a future `formatVersion: 2` can add, for example, `parts: { artboardId; path; byteLength; sha256 }[]` and `artboards/<id>.json` entries. The v1 reader rejects such a file clearly, and the v2 reader keeps reading v1 files.
- **`document.sha256` and `byteLength`** give `document.json` an integrity check. fflate doesn't verify zip CRC-32s, and resources already have their own hash.
- **`artboards`** is the index #8 asks for. The writer derives it from the document; the reader checks its shape but doesn't use it, because `document.json` is the only source of truth. It is there for later lazy loading and for tools that read the manifest only.
- **Zod in `io`:** the manifest schema uses zod (`zod: 4.6.7`, the same pinned version as `model`), for the same reasons as ADR 0002 §3.

### 3. Zip library: `fflate`, pinned to `0.8.4`

| Option             | Licence        | Deps             | Notes                                                                                                            |
| ------------------ | -------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| **fflate 0.8.4**   | MIT            | 0                | Pure JS, tree-shakeable (a few kB gzipped for zip + unzip), synchronous API, works in browsers, Node and workers |
| @zip.js/zip.js 2.x | BSD-3-Clause   | 0                | Good streaming, but larger, async-only and built around its own Web Workers                                      |
| JSZip 3.x          | MIT or GPL-3.0 | 4 (pako, lie, …) | Async-only, heavier, dependencies we don't want                                                                  |
| yauzl / yazl, pako | MIT            | —                | yauzl/yazl need Node; pako is only deflate, with no zip container                                                |

Add to `packages/io/package.json` with an **exact** version: `"fflate": "0.8.4"` (and `"zod": "4.6.7"`). Only the synchronous `zipSync` and `unzipSync` are used. fflate's async API starts its own blob-URL workers, which the Tauri CSP may block; moving the whole load off the UI thread is #81's job, with our own worker.

What fflate gives us, from reading the 0.8.4 source:

- `unzipSync(data, { filter })` walks the **central directory** and calls `filter({ name, compression, size, originalSize })` for every entry **before** inflating it. Only entries for which `filter` returns `true` are inflated. Throwing from `filter` aborts the read.
- **Header sizes come from the attacker.** fflate inflates into `new Uint8Array(originalSize)` (the declared size), so the real output can't be larger than the declared size: extra output is cut off, and a short stream gives a shorter array. Therefore: (1) declared sizes are checked against the limits inside `filter`, before anything is inflated, which bounds memory; (2) every inflated entry's length must equal its declared `originalSize`; (3) the SHA-256 check (resources, `document.json`) catches a stream that was cut off. fflate already rejects a deflated entry with `originalSize > 1032 × size`.
- fflate's result is a null-prototype object keyed by name, so a **duplicate name silently overwrites** the earlier entry. Duplicates are therefore detected in `filter` (a `Set` of names), never from the result.
- fflate does not check CRC-32. Integrity comes from the SHA-256 checks instead (§2, §6).
- Stored entries are sliced by the compressed `size`; the declared `originalSize` is ignored. The reader requires `size === originalSize` for stored entries.

### 4. Writer

```ts
function writeBp(
  doc: BpDocument,
  resources: ReadonlyMap<ResourceId, Uint8Array>,
  opts?: { generator?: string; limits?: Partial<BpLimits> }, // limits: tests only, as in readBp
): Promise<Uint8Array>;
```

1. `json = serialize(doc)`, `docBytes = new TextEncoder().encode(json)`.
2. For each resource in `doc.resources` (sorted by id): the bytes must be in `resources` (`missing_resource`); `mime` must be allowed for its `kind` (`unsupported_resource`, §6); `bytes.length === byteLength`, `sha256Hex(bytes) === id` and the magic bytes match `mime` (`resource_mismatch`). The writer applies the reader's per-kind and total limits (`too_large`), so **BP never writes a file it refuses to open.**
3. Build the manifest (`document.sha256 = sha256Hex(docBytes)`), check the entry limits of §5 step 4 (`too_large`), then `zipSync` with the order, compression and timestamps of §1.
4. A deflated entry above `ratioFloorBytes` that compressed better than `maxRatio` (a very repetitive document or Lottie file) would be refused on read, so the writer zips again with that entry **stored**. This is still deterministic. Finally the file must fit `maxFileBytes` (`too_large`).

A `generator` over 200 characters is a caller bug and throws `RangeError`. The writer assumes `doc` is valid (the store keeps it valid after every command, ADR 0003 §6) and doesn't call `validateDocument`. It is async only because WebCrypto's `digest` is. Hashing on every save costs about 1 s per GB of resources; if the #55 save benchmark needs it, cache verified ids in a `WeakMap<Uint8Array, ResourceId>` (the bytes are immutable by contract).

### 5. Reader pipeline and limits

```ts
function readBp(bytes: Uint8Array, opts?: { limits?: Partial<BpLimits> }): Promise<ReadBpResult>;
interface ReadBpResult {
  document: BpDocument;
  resources: Map<ResourceId, Uint8Array>; // exactly the ids in document.resources
  manifest: BpManifest;
  migratedFrom?: number; // from deserialize
}
```

```ts
interface BpLimits {
  maxFileBytes: number; //            1 GiB   the .bp file itself
  maxEntries: number; //              10_000  all entries, including ignored ones
  maxManifestBytes: number; //        1 MiB   manifest.json, uncompressed
  maxDocumentBytes: number; //        128 MiB document.json, uncompressed (#55's 20k-layer file is ~20 MB)
  maxResourceBytes: Record<ResourceKind, number>; // image 64 MiB, video 512 MiB, lottie 32 MiB, font 32 MiB
  maxTotalBytes: number; //           1 GiB   sum of declared uncompressed sizes of all entries
  maxRatio: number; //                200     originalSize / size, deflated entries larger than ratioFloorBytes
  ratioFloorBytes: number; //         1 MiB   small entries are exempt from maxRatio
}
export const DEFAULT_LIMITS: Readonly<BpLimits>;
```

Tests pass small limits instead of building gigabyte buffers. The app always uses `DEFAULT_LIMITS`. Steps, in order; nothing is inflated before the checks that bound it:

1. `bytes.length > maxFileBytes` gives `too_large`. If the file doesn't start with the local-header signature `PK\x03\x04`, it's `not_a_bp_file`.
2. **Pass 1** (`unzipSync` + `filter`): count entries (`> maxEntries` gives `too_large`) and record `{ name, compression, size, originalSize }` for each. Inflate only `manifest.json`: a second `manifest.json` gives `duplicate_entry`; `originalSize > maxManifestBytes` gives `too_large`. Any error thrown by fflate itself becomes `corrupt`.
3. **Manifest:** if it's missing, it's `not_a_bp_file`. Decode with `new TextDecoder('utf-8', { fatal: true })` and `JSON.parse` (invalid gives `corrupt`; a `__proto__` key is invalid, as in `deserialize`). If `format !== 'bp'`, it's `not_a_bp_file`. If `formatVersion` or `schemaVersion` isn't an integer ≥ 1, it's `corrupt`. Then newer versions give `newer_version` (§2), and the strict schema gives `corrupt`.
4. **Entry table**, using only the recorded headers:
   - Allowed names are exactly `manifest.json`, `document.json`, `resources/` (a directory entry with size 0, which other zip tools add; ignored), and `resources/` followed by 64 lowercase hex characters (`/^resources\/[0-9a-f]{64}$/`). Anything else gives `unexpected_entry`. This one allow-list also rejects path traversal (`../`, `resources/../x`), absolute names (`/x`, `C:\x`), backslashes, upper-case hex and nested paths. **Entries are only ever looked up by a validated id; no entry name is ever used as a path.**
   - A name that appears twice gives `duplicate_entry`. A `compression` other than 0 or 8 gives `unsupported_compression`. A stored entry with `size !== originalSize` gives `corrupt`.
   - Limits (`too_large`): `document.json ≤ maxDocumentBytes`; each resource `≤ max(maxResourceBytes)` (the per-kind check is in step 6); the sum of every `originalSize ≤ maxTotalBytes` (this also bounds "overlapping entry" zip bombs, whose entries share compressed data); for deflated entries with `originalSize > ratioFloorBytes`, `originalSize ≤ maxRatio × size`.
5. **Pass 2:** a missing `document.json` is `corrupt`. Inflate `document.json` only. Its length must equal `originalSize` and `manifest.document.byteLength`, and its SHA-256 must equal `manifest.document.sha256` (otherwise `corrupt`). Decode it (fatal UTF-8) and run `deserialize`. `versionTooNew` maps to `newer_version`; any other `LoadError` gives `invalid_document`, carrying that `LoadError`. The version found in the document (`migratedFrom ?? SCHEMA_VERSION`) must equal `manifest.schemaVersion` (otherwise `corrupt`). **All size checks happen before `JSON.parse` (#81).**
6. **Resources, before pass 3:** for each `Resource` in the document, the entry `resources/<id>` must exist (`missing_resource`), `mime` must be allowed for `kind` (`unsupported_resource`), `byteLength ≤ maxResourceBytes[kind]` (`too_large`), and the entry's `originalSize === byteLength` (`resource_mismatch`).
7. **Pass 3:** inflate exactly the referenced resource entries. Entries with valid names that the document doesn't list are counted in the limits but never inflated or returned. Each resource is checked as in §6.

Three passes over the central directory read only headers, so the extra cost is O(entries) and small next to inflating. `readBp` is a pure function of its input: no DOM, no platform calls, and the input and output can be transferred to a worker. #81 can therefore run it in a Web Worker with a timeout without changing it.

### 6. Resource checks (#84)

| `kind`   | Allowed `mime`                                       | Magic bytes (sniffed from the first bytes)                                          |
| -------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `image`  | `image/png`, `image/jpeg`, `image/gif`, `image/webp` | `89 50 4E 47 0D 0A 1A 0A`; `FF D8 FF`; `GIF87a`/`GIF89a`; `RIFF` + 4 bytes + `WEBP` |
| `video`  | `video/mp4`                                          | `ftyp` at offset 4                                                                  |
| `lottie` | `application/json`                                   | first non-whitespace byte is `{` (the renderer does the full parse)                 |
| `font`   | `font/ttf`, `font/otf`, `font/woff`, `font/woff2`    | `00 01 00 00` or `true`; `OTTO`; `wOFF`; `wOF2`                                     |

- A MIME type that isn't in its kind's row (including `image/svg+xml`, which needs sanitizing that doesn't exist yet) gives `unsupported_resource`. Bytes whose magic doesn't match the declared `mime`, or whose length or SHA-256 doesn't match, give `resource_mismatch`.
- `RESOURCE_MIME_TYPES`, `sniffMime(bytes): string | undefined` and `sha256Hex(bytes): Promise<string>` (`globalThis.crypto.subtle.digest('SHA-256', …)`, available in secure browser contexts, the Tauri webview and Node 22) are exported, so the future image-import command uses the same rules and produces ids the reader accepts.
- `width`/`height` in `Resource` are not checked against the image (that would need decoding). The renderer uses the decoded size.
- The model schema keeps `mime: string`: the allow-list is a file-format rule, enforced on write and on read. This needs no schema change or migration.

With this, slice 8a closes **#84** (all four items and its tests) and the first item of **#81** (size and ratio caps before `JSON.parse`). The worker with a timeout and the zod `.max()` limits stay in #81.

### 7. Errors

```ts
type BpFormatErrorCode =
  | 'not_a_bp_file' | 'corrupt' | 'newer_version' | 'too_large'
  | 'unexpected_entry' | 'duplicate_entry' | 'unsupported_compression'
  | 'missing_resource' | 'unsupported_resource' | 'resource_mismatch' | 'invalid_document';

class BpFormatError extends Error {
  readonly name = 'BpFormatError';
  constructor(
    readonly code: BpFormatErrorCode,
    message: string = BP_ERROR_MESSAGES[code], // short, user-facing; no file contents
    readonly detail: {
      entry?: string; // ≤ 80 chars + '…' (longer than any valid name, 74), control characters as \uXXXX (ADR 0002 "Bounded errors")
      limit?: keyof BpLimits; actual?: number; max?: number;
      versionOf?: 'format' | 'schema'; found?: number; supported?: number;
      resourceId?: ResourceId;
      loadError?: LoadError; // invalid_document only
    } = {},
    options?: ErrorOptions, // cause: the fflate or TextDecoder error
  );
}
```

`readBp` and `writeBp` reject only with `BpFormatError`; any other exception is a bug. Draft messages (the Tech Writer reviews the wording in 8c, where they reach the UI): `newer_version`: "This file was made with a newer version of Blank Page. Update Blank Page to open it." `too_large`: "This file is too large to open." `not_a_bp_file`: "This isn't a Blank Page file." Every other code: "This file is damaged and can't be opened." The `code` is the stable contract; messages may change.

### 8. Files

```
packages/io/src/container/limits.ts     BpLimits, DEFAULT_LIMITS
packages/io/src/container/errors.ts     BpFormatError, BpFormatErrorCode, bounded entry-name formatting
packages/io/src/container/manifest.ts   FORMAT_VERSION, BpManifest, ManifestSchema, buildManifest(doc, docBytes, sha, generator)
packages/io/src/container/mime.ts       RESOURCE_MIME_TYPES, sniffMime, compressionFor(kind)
packages/io/src/container/hash.ts       sha256Hex
packages/io/src/container/write.ts      writeBp
packages/io/src/container/read.ts       readBp, ReadBpResult
packages/io/src/container/entries.ts    shared header limits, fflate wrapper (errors → corrupt), deterministic zip, resource byte checks
packages/io/src/testing/zip.ts          test-only helpers for hostile zips (not exported from index.ts)
packages/io/src/index.ts                re-exports everything above except testing/
```

`io` depends only on `model`, `fflate` and `zod`: no platform code and no DOM-only APIs (`crypto.subtle` and `TextEncoder`/`TextDecoder` exist everywhere BP runs). The io package's `tsconfig.json` may need `lib: ["ES2023", "DOM"]` (or `@types/node`) for the `crypto` types. `writeBp`/`readBp` live in `io` so `platform` (8b) only moves bytes.

## Tests (#62, Vitest, `packages/io`, Node environment)

Helpers in `src/testing/zip.ts`: `fakeResourceBytes(mime, seed)` (valid magic plus a seeded payload); `withRealResources(doc)`, which gives each resource real bytes and renames every 64-hex id in the serialized JSON to the real hash (ids are unique 64-hex strings, so a string replace is safe), returning `{ doc, resources }`; `zipEntries([{ name, data, level }])` over `zipSync`; and `patchEntry(zip, name, { name?, size?, originalSize?, compression? })`, which rewrites the local and central headers for duplicate names, lying sizes and unknown methods.

**Write (`write.test.ts`)**

- **Round trip (#8):** `readBp(await writeBp(d, r))` gives `document` `toStrictEqual(d)` and byte-equal resources, for `sampleDocument()` (all node types, image/video/lottie resources), every `packages/model/fixtures/v1` file and 50 `arbDocument` samples (fast-check, fixed seed), all through `withRealResources`.
- **Zip layout (#8):** entry names in order `manifest.json`, `document.json`, `resources/<ids sorted>`; compression methods per §1; DOS date `0x0021` and time `0x0000` in every local and central header; no directory entries; the manifest equals the expected object (including `artboards` in page and z-order, `generator: 'Blank Page'`).
- **Deterministic:** two writes give identical bytes, and so does the same document built with a different key order.
- **De-duplication (#8):** two image nodes and an image fill using one resource give one `resources/` entry; bytes in the map for an id not in `doc.resources` are not written; an unused resource that is in `doc.resources` is written.
- **Writer errors:** referenced bytes missing (`missing_resource`); wrong length, wrong hash and wrong magic (`resource_mismatch`); `image/svg+xml` (`unsupported_resource`); a resource over its kind's limit (`too_large`).

**Read (`read.test.ts`)**, each case asserting `code` and the relevant `detail` field:

- **Newer versions (#8):** manifest `schemaVersion: SCHEMA_VERSION + 1` with a `document.json` that isn't JSON gives `newer_version`/`versionOf: 'schema'` (so the document was never parsed). A document with a newer `schemaVersion` behind a current manifest gives `newer_version` via `deserialize`. `formatVersion: 2` with a different manifest shape and an unknown `parts/` entry gives `newer_version`/`versionOf: 'format'`.
- **Not BP:** empty input, random bytes, a PNG, a zip without `manifest.json`, and `format: 'xd'` give `not_a_bp_file`.
- **Corrupt:** truncated zip; manifest with an unknown key, invalid UTF-8 or non-integer `formatVersion`; `document.json` with a wrong `sha256` or `byteLength`; manifest and document `schemaVersion` disagree (while `SCHEMA_VERSION` is 1 no real document can disagree, so `read-migrated.test.ts` wraps `deserialize` with `vi.mock`); a stored entry with `size ≠ originalSize`. A schema-invalid document gives `invalid_document` with `loadError.kind === 'schema'`.
- **Entry names:** `../evil`, `/abs`, `C:\x`, `a\b`, `resources/../manifest.json`, `resources/<upper-case hex>`, `resources/<hex>/x`, `resources/abc` and `notes.txt` give `unexpected_entry`. A second `manifest.json`, `document.json` or `resources/<id>` gives `duplicate_entry`. A `resources/` directory entry is accepted.
- **Limits (#81), with small overrides:** file size, entry count, manifest, document, resource per kind, total, and ratio (2 MiB of zeros as a deflated entry) each give `too_large` with `detail.limit` set. An oversized `document.json` that isn't valid JSON gives `too_large`, not `corrupt`, proving the cap is applied before `JSON.parse`. A compression method of 14 gives `unsupported_compression`.
- **Lying headers:** a central directory that claims a smaller `originalSize` than the real stream gives `resource_mismatch` (resource) or `corrupt` (`document.json`), and the returned resource is never longer than declared; a larger claim gives the same codes (length mismatch).
- **Resources (#84):** missing entry (`missing_resource`); wrong length, wrong hash, PNG bytes declared `image/jpeg` (`resource_mismatch`); `image/svg+xml`, `text/html` and `video/mp4` on an `image` resource (`unsupported_resource`). An unreferenced valid entry is ignored and isn't in `resources`.

**MIME (`mime.test.ts`):** `sniffMime` recognizes every allowed type and returns `undefined` for HTML, SVG, empty and 3-byte inputs.

**Benchmark (`container.bench.ts`, not in CI, like ADR 0011):** write and read of a 20k-node generated document with 100 small images; target under 300 ms for the container overhead (inflate, hashing, checks, excluding `deserialize`) toward #55's 3 s open budget. Record measurements in the PR.

## Consequences and risks

- **Everything is in memory.** A file up to 1 GiB plus its inflated contents (up to 1 GiB) can be held at once; the limits make that the ceiling. Streaming reads (fflate's `Unzip` with per-chunk counting) would allow lazy resources later, behind a new `formatVersion` only if the layout changes.
- **The reader is strict.** A `.bp` file that another zip tool has rewritten (extra entries such as `__MACOSX/`) won't open. That is on purpose; the only allowance is a `resources/` directory entry.
- **fflate's cut-off behavior is load-bearing** (output limited to the declared size). The lying-header tests pin it, so a version bump that changes it fails CI. The version is pinned exactly; Renovate or manual updates must pass this suite.
- **Pre-release:** `formatVersion` stays 1 for layout tweaks until the first public release (#60), the same rule as `SCHEMA_VERSION` (ADR 0002 §5). After that, every container change bumps it.
- **Save hashes every resource** (§4). If the #55 save benchmark fails, add the `WeakMap` cache; the file format doesn't change.
