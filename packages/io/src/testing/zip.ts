// Test-only helpers for building valid and hostile `.bp` zips (ADR 0012, Tests). Not exported from index.ts.
import { deserialize, SCHEMA_VERSION, serialize, type BpDocument, type ResourceId } from '@bp/model';
import { zipSync, type ZipOptions } from 'fflate';
import { sha256Hex } from '../container/hash';
import { DOCUMENT_PATH, FORMAT_VERSION, MANIFEST_PATH } from '../container/manifest';
import { isAllowedMime, RESOURCE_MIME_TYPES } from '../container/mime';

const ascii = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));
const encoder = new TextEncoder();

/** `length` pseudo-random bytes from `seed` (a small LCG; deterministic across runs). */
export function seededBytes(seed: number, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let state = (seed * 2654435761 + 1) >>> 0;
  for (let i = 0; i < length; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out[i] = state >>> 24;
  }
  return out;
}

const MAGIC: Record<string, number[]> = {
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'image/jpeg': [0xff, 0xd8, 0xff, 0xe0],
  'image/gif': ascii('GIF89a'),
  'image/webp': [...ascii('RIFF'), 0x40, 0, 0, 0, ...ascii('WEBPVP8 ')],
  'video/mp4': [0, 0, 0, 0x18, ...ascii('ftypisom')],
  'font/ttf': [0x00, 0x01, 0x00, 0x00],
  'font/otf': ascii('OTTO'),
  'font/woff': ascii('wOFF'),
  'font/woff2': ascii('wOF2'),
  'image/svg+xml': ascii('<svg xmlns="http://www.w3.org/2000/svg">'),
  'text/html': ascii('<!doctype html><html>'),
};

/** Bytes with valid magic for `mime` plus a payload seeded by `seed` (`length` bytes of payload). */
export function fakeResourceBytes(mime: string, seed = 0, length = 64): Uint8Array {
  if (mime === 'application/json') {
    const hex = Array.from(seededBytes(seed, length), (b) => b.toString(16).padStart(2, '0')).join('');
    return encoder.encode(`{"seed":${seed},"data":"${hex}"}`);
  }
  const magic = MAGIC[mime] ?? [];
  const out = new Uint8Array(magic.length + length);
  out.set(magic);
  out.set(seededBytes(seed, length), magic.length);
  return out;
}

/**
 * `doc` with real bytes for every resource: each gets an allowed `mime` (its own if allowed, else the first for its
 * kind), fake bytes and the matching `byteLength`, and every 64-hex id in the serialized JSON is renamed to the real
 * hash (ids are unique quoted 64-hex strings, so a string replace is safe).
 */
export async function withRealResources(
  doc: BpDocument,
  seed = 0,
): Promise<{ doc: BpDocument; resources: Map<ResourceId, Uint8Array> }> {
  const copy = structuredClone(doc);
  const renames = new Map<string, string>();
  const resources = new Map<ResourceId, Uint8Array>();
  let i = 0;
  for (const id of Object.keys(copy.resources).sort()) {
    const resource = copy.resources[id] as BpDocument['resources'][string];
    const mime = isAllowedMime(resource.kind, resource.mime)
      ? resource.mime
      : (RESOURCE_MIME_TYPES[resource.kind][0] as string);
    const bytes = fakeResourceBytes(mime, seed * 1000 + i, 32 + i);
    i += 1;
    const realId = await sha256Hex(bytes);
    resource.mime = mime;
    resource.byteLength = bytes.length;
    renames.set(id, realId);
    resources.set(realId, bytes);
  }
  const json = serialize(copy).replace(/"([0-9a-f]{64})"/g, (m, id: string) => {
    const renamed = renames.get(id);
    return renamed === undefined ? m : `"${renamed}"`;
  });
  const result = deserialize(json);
  if (!result.ok) {
    throw new Error(`withRealResources produced an invalid document: ${JSON.stringify(result.error)}`);
  }
  return { doc: result.doc, resources };
}

export interface ZipEntryInput {
  name: string;
  data: Uint8Array | string;
  /** 0 = stored; default 6 (deflate). */
  level?: ZipOptions['level'];
}

/** A zip of `entries`, in order, via fflate's `zipSync` (fixed timestamps). Names must be unique. */
export function zipEntries(entries: readonly ZipEntryInput[]): Uint8Array {
  const mtime = new Date(1980, 0, 1);
  const input: Record<string, [Uint8Array, ZipOptions]> = {};
  for (const { name, data, level = 6 } of entries) {
    if (name in input) {
      throw new Error(`zipEntries: duplicate name ${name}; use patchEntry to make duplicates`);
    }
    input[name] = [typeof data === 'string' ? encoder.encode(data) : data, { level, mtime }];
  }
  return zipSync(input);
}

/** One entry as stored in a zip, read back by `parseZip`. */
export interface RawEntry {
  name: string;
  flags: number;
  compression: number;
  dosTime: number;
  dosDate: number;
  crc: number;
  /** Compressed size, as declared in the central directory. */
  size: number;
  /** Uncompressed size, as declared in the central directory. */
  originalSize: number;
  /** The compressed bytes (the real length, whatever `size` says). */
  data: Uint8Array;
  /** As read from the local header. */
  local: { flags: number; compression: number; dosTime: number; dosDate: number; extraLength: number };
  extraLength: number;
  commentLength: number;
  versionMadeBy: number;
  externalAttrs: number;
}

const u16 = (b: Uint8Array, o: number): number => (b[o] as number) | ((b[o + 1] as number) << 8);
const u32 = (b: Uint8Array, o: number): number => (u16(b, o) | (u16(b, o + 2) << 16)) >>> 0;

/** The central directory and local headers of a (non-zip64) zip. Throws on anything it doesn't understand. */
export function parseZip(zip: Uint8Array): { entries: RawEntry[]; comment: number } {
  let eocd = zip.length - 22;
  while (eocd >= 0 && u32(zip, eocd) !== 0x06054b50) {
    eocd -= 1;
  }
  if (eocd < 0) {
    throw new Error('parseZip: no end of central directory');
  }
  const count = u16(zip, eocd + 10);
  let o = u32(zip, eocd + 16);
  const entries: RawEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    if (u32(zip, o) !== 0x02014b50) {
      throw new Error('parseZip: bad central header');
    }
    const nameLength = u16(zip, o + 28);
    const extraLength = u16(zip, o + 30);
    const commentLength = u16(zip, o + 32);
    const offset = u32(zip, o + 42);
    const size = u32(zip, o + 20);
    const localNameLength = u16(zip, offset + 26);
    const localExtraLength = u16(zip, offset + 28);
    const start = offset + 30 + localNameLength + localExtraLength;
    const realSize = u32(zip, offset + 18);
    entries.push({
      name: new TextDecoder().decode(zip.subarray(o + 46, o + 46 + nameLength)),
      versionMadeBy: u16(zip, o + 4),
      flags: u16(zip, o + 8),
      compression: u16(zip, o + 10),
      dosTime: u16(zip, o + 12),
      dosDate: u16(zip, o + 14),
      crc: u32(zip, o + 16),
      size,
      originalSize: u32(zip, o + 24),
      data: zip.slice(start, start + realSize),
      local: {
        flags: u16(zip, offset + 6),
        compression: u16(zip, offset + 8),
        dosTime: u16(zip, offset + 10),
        dosDate: u16(zip, offset + 12),
        extraLength: localExtraLength,
      },
      extraLength,
      commentLength,
      externalAttrs: u32(zip, o + 38),
    });
    o += 46 + nameLength + extraLength + commentLength;
  }
  return { entries, comment: u16(zip, eocd + 20) };
}

/**
 * Writes `entries` as a zip, byte for byte as given: names (UTF-8 flag set), compression, sizes and data are not
 * checked against each other, so headers can lie. The declared `size` goes in both headers; `data` is written whole.
 */
export function writeRawZip(entries: readonly Omit<RawEntry, 'local'>[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = encoder.encode(e.name);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x800, true);
    lv.setUint16(8, e.compression, true);
    lv.setUint16(10, e.dosTime, true);
    lv.setUint16(12, e.dosDate, true);
    lv.setUint32(14, e.crc, true);
    lv.setUint32(18, e.size, true);
    lv.setUint32(22, e.originalSize, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const header = new Uint8Array(46 + name.length);
    const cv = new DataView(header.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x800, true);
    cv.setUint16(10, e.compression, true);
    cv.setUint16(12, e.dosTime, true);
    cv.setUint16(14, e.dosDate, true);
    cv.setUint32(16, e.crc, true);
    cv.setUint32(20, e.size, true);
    cv.setUint32(24, e.originalSize, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    header.set(name, 46);
    parts.push(local, e.data);
    central.push(header);
    offset += local.length + e.data.length;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  return concat([...parts, ...central, end]);
}

export function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export interface EntryPatch {
  name?: string;
  size?: number;
  originalSize?: number;
  compression?: number;
}

/**
 * Rewrites the local and central headers of the first entry called `name`: for duplicate names, lying sizes and
 * unknown compression methods. Everything else is copied as is.
 */
export function patchEntry(zip: Uint8Array, name: string, patch: EntryPatch): Uint8Array {
  const { entries } = parseZip(zip);
  const index = entries.findIndex((e) => e.name === name);
  if (index < 0) {
    throw new Error(`patchEntry: no entry ${name}`);
  }
  entries[index] = { ...(entries[index] as RawEntry), ...patch };
  return writeRawZip(entries);
}

export interface AssembleOptions {
  /** `document.json` contents. */
  document: string | Uint8Array;
  /** Edits the default manifest; may return a replacement object, or a string/bytes for the raw file. */
  manifest?: (m: Record<string, unknown>) => unknown;
  /** `resources/<id>` entries, in map order. */
  resources?: ReadonlyMap<string, Uint8Array>;
  /** Extra entries after the resources. */
  extra?: readonly ZipEntryInput[];
}

/** A `.bp` zip from parts, with a correct manifest (hash, length) unless `manifest` edits it. */
export async function assembleBp(opts: AssembleOptions): Promise<Uint8Array> {
  const docBytes = typeof opts.document === 'string' ? encoder.encode(opts.document) : opts.document;
  const base: Record<string, unknown> = {
    format: 'bp',
    formatVersion: FORMAT_VERSION,
    schemaVersion: SCHEMA_VERSION,
    generator: 'test',
    document: { path: DOCUMENT_PATH, byteLength: docBytes.length, sha256: await sha256Hex(docBytes) },
    artboards: [],
  };
  const edited = opts.manifest ? opts.manifest(base) : base;
  const manifest = typeof edited === 'string' || edited instanceof Uint8Array ? edited : JSON.stringify(edited);
  return zipEntries([
    { name: MANIFEST_PATH, data: manifest },
    { name: DOCUMENT_PATH, data: docBytes },
    ...[...(opts.resources ?? new Map<string, Uint8Array>())].map(([id, data]) => ({
      name: `resources/${id}`,
      data,
    })),
    ...(opts.extra ?? []),
  ]);
}

/**
 * A deflate "CPU bomb" (ADR 0012 §3): one fixed-Huffman block holding the literal `a`, then `repeats` copies of
 * (length 258, distance 1), 13 bits each, and no end-of-block code. `repeats × 258` bytes of output from about
 * `repeats × 13 / 8` bytes of input; the stream never ends properly.
 */
export function deflateBomb(repeats: number): Uint8Array {
  const out = new Uint8Array(Math.ceil((3 + 8 + repeats * 13) / 8) + 1);
  let bit = 0;
  const write = (value: number, count: number) => {
    for (let i = 0; i < count; i += 1, bit += 1) {
      if ((value >> i) & 1) {
        out[bit >> 3] = (out[bit >> 3] as number) | (1 << (bit & 7));
      }
    }
  };
  /** Huffman codes go most significant bit first. */
  const code = (value: number, count: number) => {
    let reversed = 0;
    for (let i = 0; i < count; i += 1) {
      reversed |= ((value >> i) & 1) << (count - 1 - i);
    }
    write(reversed, count);
  };
  write(1, 1); // BFINAL
  write(1, 2); // BTYPE = 01, fixed Huffman
  code(0x30 + 0x61, 8); // literal 'a'
  for (let i = 0; i < repeats; i += 1) {
    code(0xc5, 8); // length symbol 285 = 258, no extra bits
    code(0, 5); // distance symbol 0 = 1
  }
  return out;
}
