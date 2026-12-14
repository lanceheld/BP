import { serialize, type BpDocument, type ResourceId } from '@bp/model';
import {
  checkEntryLimits,
  exceedsRatio,
  readCentralDirectory,
  resourcePath,
  verifyResourceBytes,
  zipDeterministic,
  type ZipInput,
} from './entries';
import { bpError } from './errors';
import { sha256Hex } from './hash';
import { resolveLimits, type BpLimits } from './limits';
import {
  buildManifest,
  DEFAULT_GENERATOR,
  DOCUMENT_PATH,
  MANIFEST_PATH,
  MAX_GENERATOR_LENGTH,
  stringifyManifest,
} from './manifest';
import { compressionFor, isAllowedMime } from './mime';

export interface WriteBpOptions {
  /** Informational; `'Blank Page'` by default, at most 200 characters. */
  generator?: string;
  /** The reader's limits to stay within (tests only; the app always uses `DEFAULT_LIMITS`). */
  limits?: Partial<BpLimits>;
}

/**
 * `doc` and the bytes of its resources → a `.bp` file (ADR 0012 §4). Only the ids in `doc.resources` are written;
 * every one must have bytes that match its metadata. Rejects only with `BpFormatError`, except for a `generator`
 * over 200 characters, which is a caller bug (`RangeError`). Assumes `doc` is valid. Same input, same bytes.
 */
export async function writeBp(
  doc: BpDocument,
  resources: ReadonlyMap<ResourceId, Uint8Array>,
  opts: WriteBpOptions = {},
): Promise<Uint8Array> {
  const limits = resolveLimits(opts.limits);
  const generator = opts.generator ?? DEFAULT_GENERATOR;
  if (generator.length > MAX_GENERATOR_LENGTH) {
    throw new RangeError(`generator is longer than ${MAX_GENERATOR_LENGTH} characters`);
  }
  const encoder = new TextEncoder();
  const docBytes = encoder.encode(serialize(doc));

  const resourceEntries: ZipInput[] = [];
  for (const id of Object.keys(doc.resources).sort()) {
    const resource = doc.resources[id] as BpDocument['resources'][string];
    const bytes = resources.get(id);
    if (bytes === undefined) {
      throw bpError('missing_resource', { resourceId: id });
    }
    if (!isAllowedMime(resource.kind, resource.mime)) {
      throw bpError('unsupported_resource', { resourceId: id });
    }
    const max = limits.maxResourceBytes[resource.kind];
    if (resource.byteLength > max || bytes.length > max) {
      throw bpError('too_large', {
        resourceId: id,
        limit: 'maxResourceBytes',
        actual: Math.max(resource.byteLength, bytes.length),
        max,
      });
    }
    await verifyResourceBytes(resource, bytes);
    resourceEntries.push({ name: resourcePath(id), data: bytes, level: compressionFor(resource.kind) });
  }

  const manifest = buildManifest(doc, docBytes, await sha256Hex(docBytes), generator);
  const entries: ZipInput[] = [
    { name: MANIFEST_PATH, data: encoder.encode(stringifyManifest(manifest)), level: 6 },
    { name: DOCUMENT_PATH, data: docBytes, level: 6 },
    ...resourceEntries,
  ];
  checkEntryLimits(
    entries.map(({ name, data }) => ({ name, compression: 0, size: data.length, originalSize: data.length })),
    limits,
  );

  let zip = zipDeterministic(entries);
  // An entry that deflates better than `maxRatio` would be refused on read, so it is stored instead.
  const tooDense = new Set(
    readCentralDirectory(zip, Infinity)
      .filter((h) => exceedsRatio(h, limits))
      .map((h) => h.name),
  );
  if (tooDense.size > 0) {
    zip = zipDeterministic(entries.map((e) => (tooDense.has(e.name) ? { ...e, level: 0 } : e)));
  }
  if (zip.length > limits.maxFileBytes) {
    throw bpError('too_large', { limit: 'maxFileBytes', actual: zip.length, max: limits.maxFileBytes });
  }
  return zip;
}
