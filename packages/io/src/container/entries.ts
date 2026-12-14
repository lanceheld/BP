import type { Resource, ResourceId } from '@bp/model';
import { Inflate, zipSync, type ZipOptions } from 'fflate';
import { bpError, boundEntryName, type BpFormatError } from './errors';
import { sha256Hex } from './hash';
import type { BpLimits } from './limits';
import { DOCUMENT_PATH, MANIFEST_PATH } from './manifest';
import { matchesMime } from './mime';

/** What the central directory says about one entry. Every number here comes from the file, so is untrusted. */
export interface EntryHeader {
  name: string;
  compression: number;
  /** Compressed size. */
  size: number;
  /** Declared uncompressed size. */
  originalSize: number;
}

/** A header plus where its compressed bytes start (from the local header). */
export interface EntryRecord extends EntryHeader {
  dataStart: number;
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

const u16 = (b: Uint8Array, o: number): number => (b[o] as number) | ((b[o + 1] as number) << 8);
const u32 = (b: Uint8Array, o: number): number => (u16(b, o) | (u16(b, o + 2) << 16)) >>> 0;

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const ZIP64_MARKER = 0xffffffff;
const UTF8_FLAG = 0x800;
const ENCRYPTED_FLAG = 0x1;

function decodeName(raw: Uint8Array, utf8: boolean): string {
  if (utf8) {
    return new TextDecoder('utf-8').decode(raw); // invalid sequences become U+FFFD, which no allowed name has
  }
  let name = '';
  for (const byte of raw) {
    name += String.fromCharCode(byte);
  }
  return name;
}

/**
 * The central directory of `bytes` (ADR 0012 §3), with every offset and length checked against the file. Throws
 * `too_large` when the end record declares more than `maxEntries` entries (before reading any of them) and `corrupt`
 * for anything malformed, encrypted or zip64 (no valid `.bp` needs zip64: every limit is under 4 GiB).
 */
export function readCentralDirectory(bytes: Uint8Array, maxEntries: number): EntryRecord[] {
  const corrupt = (entry?: string) => bpError('corrupt', entry === undefined ? {} : { entry: boundEntryName(entry) });
  let eocd = bytes.length - 22;
  const lowest = Math.max(0, bytes.length - 22 - 0xffff);
  while (eocd >= lowest && u32(bytes, eocd) !== EOCD_SIGNATURE) {
    eocd -= 1;
  }
  if (eocd < lowest) {
    throw corrupt();
  }
  const count = u16(bytes, eocd + 10);
  const cdSize = u32(bytes, eocd + 12);
  const cdStart = u32(bytes, eocd + 16);
  if (count > maxEntries) {
    throw bpError('too_large', { limit: 'maxEntries', actual: count, max: maxEntries });
  }
  if (cdStart + cdSize > eocd) {
    throw corrupt();
  }
  const cdEnd = cdStart + cdSize;
  const records: EntryRecord[] = [];
  let o = cdStart;
  for (let i = 0; i < count; i += 1) {
    if (o + 46 > cdEnd || u32(bytes, o) !== CENTRAL_SIGNATURE) {
      throw corrupt();
    }
    const flags = u16(bytes, o + 8);
    const nameLength = u16(bytes, o + 28);
    const next = o + 46 + nameLength + u16(bytes, o + 30) + u16(bytes, o + 32);
    if (next > cdEnd) {
      throw corrupt();
    }
    const name = decodeName(bytes.subarray(o + 46, o + 46 + nameLength), (flags & UTF8_FLAG) !== 0);
    const size = u32(bytes, o + 20);
    const originalSize = u32(bytes, o + 24);
    const local = u32(bytes, o + 42);
    if (size === ZIP64_MARKER || originalSize === ZIP64_MARKER || local === ZIP64_MARKER) {
      throw corrupt(name);
    }
    if ((flags & ENCRYPTED_FLAG) !== 0 || local + 30 > cdStart || u32(bytes, local) !== LOCAL_SIGNATURE) {
      throw corrupt(name);
    }
    const dataStart = local + 30 + u16(bytes, local + 26) + u16(bytes, local + 28);
    if (dataStart + size > cdStart) {
      throw corrupt(name);
    }
    records.push({ name, compression: u16(bytes, o + 10), size, originalSize, dataStart });
    o = next;
  }
  return records;
}

/**
 * The largest deflate output any encoder produces for `originalSize` bytes (zlib's `deflateBound`, rounded up). A
 * deflated entry with a larger compressed size is padding or a bomb.
 */
export const deflateBound = (originalSize: number): number => originalSize + 5 * Math.ceil(originalSize / 16383) + 64;

/** Per-entry header rules: compression method, stored size, deflate bound (ADR 0012 §5 step 4). */
export function checkEntryHeader(h: EntryHeader): void {
  const entry = boundEntryName(h.name);
  if (h.compression !== STORED && h.compression !== DEFLATED) {
    throw bpError('unsupported_compression', { entry, actual: h.compression });
  }
  if (h.compression === STORED ? h.size !== h.originalSize : h.size > deflateBound(h.originalSize)) {
    throw bpError('corrupt', { entry });
  }
}

/** Compressed input is fed to the inflater in chunks this size, so one push can expand to at most ~16 MiB. */
export const INFLATE_CHUNK = 16 * 1024;

/**
 * The uncompressed bytes of an entry whose header passed `checkEntryHeader`. Deflated data is inflated in
 * `INFLATE_CHUNK` pieces and abandoned as soon as the output passes `originalSize`, so the work is bounded by the
 * declared size and not by what the stream could expand to (ADR 0012 §3). Output longer or shorter than declared
 * gives `mismatch()`; a broken deflate stream gives `corrupt`.
 */
export function readEntry(bytes: Uint8Array, rec: EntryRecord, mismatch: () => BpFormatError): Uint8Array {
  const data = bytes.subarray(rec.dataStart, rec.dataStart + rec.size);
  if (rec.compression === STORED) {
    return data.slice();
  }
  const out = new Uint8Array(rec.originalSize);
  let length = 0;
  let overflow = false;
  const inflate = new Inflate((chunk) => {
    if (length + chunk.length > out.length) {
      overflow = true;
      throw mismatch();
    }
    out.set(chunk, length);
    length += chunk.length;
  });
  try {
    for (let o = 0; o < data.length || o === 0; o += INFLATE_CHUNK) {
      const end = Math.min(o + INFLATE_CHUNK, data.length);
      inflate.push(data.subarray(o, end), end === data.length);
    }
  } catch (e) {
    throw overflow ? e : bpError('corrupt', { entry: boundEntryName(rec.name) }, e);
  }
  if (length !== out.length) {
    throw mismatch();
  }
  return out;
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
 * Checks bytes against their `Resource` (ADR 0012 §6): length, magic bytes of the declared `mime`, then SHA-256.
 * Assumes `mime` is already allowed for `kind`.
 */
export async function verifyResourceBytes(resource: Resource, bytes: Uint8Array): Promise<void> {
  const mismatch = () => bpError('resource_mismatch', { resourceId: resource.id });
  if (bytes.length !== resource.byteLength) {
    throw mismatch();
  }
  if (!matchesMime(bytes, resource.mime)) {
    throw mismatch();
  }
  if ((await sha256Hex(bytes)) !== resource.id) {
    throw mismatch();
  }
}
