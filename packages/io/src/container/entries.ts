import type { Resource, ResourceId } from '@bp/model';
import { unzipSync, zipSync, type ZipOptions } from 'fflate';
import { bpError, boundEntryName, BpFormatError } from './errors';
import { sha256Hex } from './hash';
import type { BpLimits } from './limits';
import { DOCUMENT_PATH, MANIFEST_PATH } from './manifest';
import { sniffMime } from './mime';

/** What the central directory says about one entry. Every number here comes from the file, so is untrusted. */
export interface EntryHeader {
  name: string;
  compression: number;
  /** Compressed size. */
  size: number;
  /** Declared uncompressed size. */
  originalSize: number;
}

export const RESOURCES_DIR = 'resources/';
export const RESOURCE_ENTRY = /^resources\/[0-9a-f]{64}$/;
export const STORED = 0;
export const DEFLATED = 8;

export const resourcePath = (id: ResourceId): string => RESOURCES_DIR + id;

/** Header size limits shared by the reader (step 4) and the writer (ADR 0012 §5). Ratio is `exceedsRatio`. */
export function checkEntryLimits(headers: readonly EntryHeader[], limits: BpLimits): void {
  if (headers.length > limits.maxEntries) {
    throw bpError('too_large', { limit: 'maxEntries', actual: headers.length, max: limits.maxEntries });
  }
  const maxResource = Math.max(...Object.values(limits.maxResourceBytes));
  let total = 0;
  for (const h of headers) {
    const entry = boundEntryName(h.name);
    const tooLarge = (limit: keyof BpLimits, max: number) =>
      bpError('too_large', { entry, limit, actual: h.originalSize, max });
    if (h.name === MANIFEST_PATH && h.originalSize > limits.maxManifestBytes) {
      throw tooLarge('maxManifestBytes', limits.maxManifestBytes);
    }
    if (h.name === DOCUMENT_PATH && h.originalSize > limits.maxDocumentBytes) {
      throw tooLarge('maxDocumentBytes', limits.maxDocumentBytes);
    }
    if (h.name.startsWith(RESOURCES_DIR) && h.originalSize > maxResource) {
      throw tooLarge('maxResourceBytes', maxResource);
    }
    total += h.originalSize;
    if (exceedsRatio(h, limits)) {
      throw bpError('too_large', {
        entry,
        limit: 'maxRatio',
        actual: h.size === 0 ? Infinity : h.originalSize / h.size,
        max: limits.maxRatio,
      });
    }
  }
  if (total > limits.maxTotalBytes) {
    throw bpError('too_large', { limit: 'maxTotalBytes', actual: total, max: limits.maxTotalBytes });
  }
}

/** A deflated entry above the floor that expands more than `maxRatio` times. */
export function exceedsRatio(h: EntryHeader, limits: BpLimits): boolean {
  return (
    h.compression === DEFLATED && h.originalSize > limits.ratioFloorBytes && h.originalSize > limits.maxRatio * h.size
  );
}

/** fflate's error codes for a bad deflate stream (as opposed to a bad zip structure). */
const INFLATE_ERRORS = new Set([0, 1, 2, 3]);

/**
 * `unzipSync` with `filter`, which sees every header before anything is inflated. A `BpFormatError` thrown by the
 * filter passes through; anything fflate throws becomes `corrupt` (naming the entry if its deflate stream was bad).
 */
export function unzipFiltered(bytes: Uint8Array, filter: (h: EntryHeader) => boolean): Record<string, Uint8Array> {
  let accepted: string | undefined;
  try {
    return unzipSync(bytes, {
      filter: ({ name, compression, size, originalSize }) => {
        const take = filter({ name, compression, size, originalSize });
        accepted = take ? name : undefined;
        return take;
      },
    });
  } catch (e) {
    if (e instanceof BpFormatError) {
      throw e;
    }
    const code = (e as { code?: unknown }).code;
    const inflating = accepted !== undefined && typeof code === 'number' && INFLATE_ERRORS.has(code);
    throw bpError('corrupt', inflating ? { entry: boundEntryName(accepted as string) } : {}, e);
  }
}

/** Every header in the central directory, without inflating anything. */
export function listEntries(bytes: Uint8Array): EntryHeader[] {
  const headers: EntryHeader[] = [];
  unzipFiltered(bytes, (h) => {
    headers.push(h);
    return false;
  });
  return headers;
}

export interface ZipInput {
  name: string;
  data: Uint8Array;
  /** 0 = stored, otherwise deflate at this level. */
  level: 0 | 6;
}

/**
 * Deterministic zip (ADR 0012 §1): entries in the given order, every modified time the DOS epoch (local-time
 * constructor, because fflate encodes DOS time with local-time getters), no directories, comments or extra fields.
 */
export function zipDeterministic(entries: readonly ZipInput[]): Uint8Array {
  const mtime = new Date(1980, 0, 1);
  const input: Record<string, [Uint8Array, ZipOptions]> = {};
  for (const { name, data, level } of entries) {
    input[name] = [data, { level, mtime }];
  }
  return zipSync(input);
}

/**
 * Checks bytes against their `Resource` (ADR 0012 §6): length, magic bytes for the declared `mime`, then SHA-256.
 * Assumes `mime` is already allowed for `kind`.
 */
export async function verifyResourceBytes(resource: Resource, bytes: Uint8Array): Promise<void> {
  const mismatch = () => bpError('resource_mismatch', { resourceId: resource.id });
  if (bytes.length !== resource.byteLength) {
    throw mismatch();
  }
  if (sniffMime(bytes) !== resource.mime) {
    throw mismatch();
  }
  if ((await sha256Hex(bytes)) !== resource.id) {
    throw mismatch();
  }
}
