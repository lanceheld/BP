import { deserialize, SCHEMA_VERSION, type BpDocument, type Resource, type ResourceId } from '@bp/model';
import {
  checkEntryLimits,
  DEFLATED,
  RESOURCE_ENTRY,
  RESOURCES_DIR,
  resourcePath,
  STORED,
  unzipFiltered,
  verifyResourceBytes,
  type EntryHeader,
} from './entries';
import { bpError, boundEntryName } from './errors';
import { sha256Hex } from './hash';
import { resolveLimits, type BpLimits } from './limits';
import { DOCUMENT_PATH, FORMAT_VERSION, MANIFEST_PATH, ManifestSchema, type BpManifest } from './manifest';
import { isAllowedMime } from './mime';

export interface ReadBpOptions {
  /** Overrides of `DEFAULT_LIMITS` (tests only; the app always uses the defaults). */
  limits?: Partial<BpLimits>;
}

export interface ReadBpResult {
  document: BpDocument;
  /** Exactly the ids in `document.resources`, in id order. */
  resources: Map<ResourceId, Uint8Array>;
  manifest: BpManifest;
  /** From `deserialize`: the schema version the document was migrated from. */
  migratedFrom?: number;
}

const ZIP_LOCAL_HEADER = [0x50, 0x4b, 0x03, 0x04];

/** Same as `deserialize`: a `__proto__` member would be dropped by zod or pollute a prototype. */
function rejectProtoKey(key: string, value: unknown): unknown {
  if (key === '__proto__') {
    throw new SyntaxError('the key "__proto__" is not allowed');
  }
  return value;
}

function decodeUtf8(bytes: Uint8Array, entry: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (e) {
    throw bpError('corrupt', { entry }, e);
  }
}

const isVersion = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1;

/** Step 3: the manifest, checked in two steps so a newer manifest shape still gives `newer_version`. */
function parseManifest(bytes: Uint8Array | undefined): BpManifest {
  if (bytes === undefined) {
    throw bpError('not_a_bp_file', { entry: MANIFEST_PATH });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(decodeUtf8(bytes, MANIFEST_PATH), rejectProtoKey);
  } catch (e) {
    throw e instanceof SyntaxError ? bpError('corrupt', { entry: MANIFEST_PATH }, e) : e;
  }
  const head = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  if (head.format !== 'bp') {
    throw bpError('not_a_bp_file', { entry: MANIFEST_PATH });
  }
  const { formatVersion, schemaVersion } = head;
  if (!isVersion(formatVersion) || !isVersion(schemaVersion)) {
    throw bpError('corrupt', { entry: MANIFEST_PATH });
  }
  if (formatVersion > FORMAT_VERSION) {
    throw bpError('newer_version', { versionOf: 'format', found: formatVersion, supported: FORMAT_VERSION });
  }
  if (schemaVersion > SCHEMA_VERSION) {
    throw bpError('newer_version', { versionOf: 'schema', found: schemaVersion, supported: SCHEMA_VERSION });
  }
  const parsed = ManifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw bpError('corrupt', { entry: MANIFEST_PATH }, parsed.error);
  }
  return parsed.data;
}

/** Step 4: names, duplicates, compression and sizes, from the headers only. */
function checkEntryTable(headers: readonly EntryHeader[], limits: BpLimits): void {
  const seen = new Set<string>();
  for (const h of headers) {
    const entry = boundEntryName(h.name);
    const directory = h.name === RESOURCES_DIR && h.originalSize === 0;
    if (!directory && h.name !== MANIFEST_PATH && h.name !== DOCUMENT_PATH && !RESOURCE_ENTRY.test(h.name)) {
      throw bpError('unexpected_entry', { entry });
    }
    if (seen.has(h.name)) {
      throw bpError('duplicate_entry', { entry });
    }
    seen.add(h.name);
    if (h.compression !== STORED && h.compression !== DEFLATED) {
      throw bpError('unsupported_compression', { entry, actual: h.compression });
    }
    if (h.compression === STORED && h.size !== h.originalSize) {
      throw bpError('corrupt', { entry });
    }
  }
  checkEntryLimits(headers, limits);
}

/**
 * A `.bp` file → document, resources and manifest (ADR 0012 §5). Treats every byte as hostile: nothing is inflated
 * before the checks that bound it, and every size check happens before `JSON.parse`. Rejects only with
 * `BpFormatError`. Pure: no DOM or platform calls, so it can run in a worker.
 */
export async function readBp(bytes: Uint8Array, opts: ReadBpOptions = {}): Promise<ReadBpResult> {
  const limits = resolveLimits(opts.limits);

  // 1. File size and zip signature.
  if (bytes.length > limits.maxFileBytes) {
    throw bpError('too_large', { limit: 'maxFileBytes', actual: bytes.length, max: limits.maxFileBytes });
  }
  if (!ZIP_LOCAL_HEADER.every((b, i) => bytes[i] === b)) {
    throw bpError('not_a_bp_file');
  }

  // 2. Pass 1: record every header; inflate only the manifest.
  const headers: EntryHeader[] = [];
  const pass1 = unzipFiltered(bytes, (h) => {
    headers.push(h);
    if (headers.length > limits.maxEntries) {
      throw bpError('too_large', { limit: 'maxEntries', actual: headers.length, max: limits.maxEntries });
    }
    if (h.name !== MANIFEST_PATH) {
      return false;
    }
    if (headers.some((other) => other !== h && other.name === MANIFEST_PATH)) {
      throw bpError('duplicate_entry', { entry: MANIFEST_PATH });
    }
    if (h.originalSize > limits.maxManifestBytes) {
      throw bpError('too_large', {
        entry: MANIFEST_PATH,
        limit: 'maxManifestBytes',
        actual: h.originalSize,
        max: limits.maxManifestBytes,
      });
    }
    if (h.compression !== STORED && h.compression !== DEFLATED) {
      throw bpError('unsupported_compression', { entry: MANIFEST_PATH, actual: h.compression });
    }
    if (h.compression === STORED && h.size !== h.originalSize) {
      throw bpError('corrupt', { entry: MANIFEST_PATH });
    }
    return true;
  });

  // 3. Manifest.
  const manifestBytes = pass1[MANIFEST_PATH];
  if (manifestBytes !== undefined) {
    const header = headers.find((h) => h.name === MANIFEST_PATH) as EntryHeader;
    if (manifestBytes.length !== header.originalSize) {
      throw bpError('corrupt', { entry: MANIFEST_PATH });
    }
  }
  const manifest = parseManifest(manifestBytes);

  // 4. Entry table.
  checkEntryTable(headers, limits);
  const byName = new Map(headers.map((h) => [h.name, h]));
  const docHeader = byName.get(DOCUMENT_PATH);
  if (docHeader === undefined || docHeader.originalSize !== manifest.document.byteLength) {
    throw bpError('corrupt', { entry: DOCUMENT_PATH });
  }

  // 5. Pass 2: the document.
  const docBytes = unzipFiltered(bytes, (h) => h.name === DOCUMENT_PATH)[DOCUMENT_PATH] as Uint8Array;
  if (docBytes.length !== docHeader.originalSize || (await sha256Hex(docBytes)) !== manifest.document.sha256) {
    throw bpError('corrupt', { entry: DOCUMENT_PATH });
  }
  const loaded = deserialize(decodeUtf8(docBytes, DOCUMENT_PATH));
  if (!loaded.ok) {
    if (loaded.error.kind === 'versionTooNew') {
      const { found, supported } = loaded.error;
      throw bpError('newer_version', { versionOf: 'schema', found, supported });
    }
    throw bpError('invalid_document', { entry: DOCUMENT_PATH, loadError: loaded.error });
  }
  const document = loaded.doc;
  if ((loaded.migratedFrom ?? SCHEMA_VERSION) !== manifest.schemaVersion) {
    throw bpError('corrupt', { entry: MANIFEST_PATH });
  }

  // 6. Resource metadata against the headers, before inflating any of them.
  const wanted = new Map<string, Resource>();
  for (const id of Object.keys(document.resources).sort()) {
    const resource = document.resources[id] as Resource;
    const header = byName.get(resourcePath(id));
    if (header === undefined) {
      throw bpError('missing_resource', { resourceId: id });
    }
    if (!isAllowedMime(resource.kind, resource.mime)) {
      throw bpError('unsupported_resource', { resourceId: id });
    }
    const max = limits.maxResourceBytes[resource.kind];
    if (resource.byteLength > max) {
      throw bpError('too_large', { resourceId: id, limit: 'maxResourceBytes', actual: resource.byteLength, max });
    }
    if (header.originalSize !== resource.byteLength) {
      throw bpError('resource_mismatch', { resourceId: id });
    }
    wanted.set(header.name, resource);
  }

  // 7. Pass 3: exactly the referenced resources. Unreferenced entries were counted in the limits only.
  const inflated = wanted.size === 0 ? {} : unzipFiltered(bytes, (h) => wanted.has(h.name));
  const resources = new Map<ResourceId, Uint8Array>();
  for (const [name, resource] of wanted) {
    const data = inflated[name] as Uint8Array;
    await verifyResourceBytes(resource, data);
    resources.set(resource.id, data);
  }

  return loaded.migratedFrom === undefined
    ? { document, resources, manifest }
    : { document, resources, manifest, migratedFrom: loaded.migratedFrom };
}
