// oxlint-disable vitest/expect-expect -- many tests assert through expectRejection / expectRoundTrip
import { SCHEMA_VERSION, serialize, type BpDocument, type Resource } from '@bp/model';
import { sampleDocument } from '@bp/model/testing';
import { unzipSync } from 'fflate';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  assembleBp,
  deflateBomb,
  fakeResourceBytes,
  parseZip,
  patchEntry,
  seededBytes,
  withRealResources,
  writeRawZip,
  zipEntries,
  type ZipEntryInput,
} from '../testing/zip';
import { BpFormatError, type BpFormatErrorCode, type BpFormatErrorDetail } from './errors';
import { DEFAULT_LIMITS } from './limits';
import { readBp } from './read';
import { writeBp } from './write';

async function expectRejection(
  promise: Promise<unknown>,
  code: BpFormatErrorCode,
  detail: BpFormatErrorDetail = {},
): Promise<BpFormatError> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(BpFormatError);
  const bpError = error as BpFormatError;
  expect({ code: bpError.code, detail: bpError.detail }).toMatchObject({ code, detail });
  return bpError;
}

const MiB = 1024 * 1024;
const hex = (c: string) => c.repeat(64);

let doc: BpDocument;
let resources: Map<string, Uint8Array>;
/** A valid file written by `writeBp`: manifest, document, then image (stored), video (stored), lottie (deflated). */
let valid: Uint8Array;
let image: Resource;
let lottie: Resource;

beforeAll(async () => {
  ({ doc, resources } = await withRealResources(sampleDocument()));
  valid = await writeBp(doc, resources);
  image = Object.values(doc.resources).find((r) => r.kind === 'image') as Resource;
  lottie = Object.values(doc.resources).find((r) => r.kind === 'lottie') as Resource;
});

/** A file from parts: `document` (default: `doc`), `files` (default: `resources`), extra entries, manifest edits. */
function build(
  opts: {
    document?: BpDocument | string | Uint8Array;
    files?: ReadonlyMap<string, Uint8Array>;
    extra?: readonly ZipEntryInput[];
    manifest?: (m: Record<string, unknown>) => unknown;
  } = {},
): Promise<Uint8Array> {
  const document = opts.document ?? doc;
  return assembleBp({
    document: typeof document === 'string' || document instanceof Uint8Array ? document : serialize(document),
    resources: opts.files ?? resources,
    extra: opts.extra,
    manifest: opts.manifest,
  });
}

/** `doc` with an edit applied to a copy. */
function edited(edit: (d: BpDocument) => void): BpDocument {
  const copy = structuredClone(doc);
  edit(copy);
  return copy;
}

describe('a valid file', () => {
  it('reads what writeBp wrote', async () => {
    const result = await readBp(valid);
    expect(result.document).toStrictEqual(doc);
    expect(result.resources).toEqual(resources);
    expect(result.manifest.format).toBe('bp');
    expect('migratedFrom' in result).toBe(false);
  });

  it('reads a file assembled by another zip writer (everything deflated, ASCII names)', async () => {
    const result = await readBp(await build());
    expect(result.document).toStrictEqual(doc);
  });

  it('reads a document without resources', async () => {
    const empty = edited((d) => {
      d.pages = [{ id: 'p1', name: 'Page 1', children: [] }];
      d.nodes = {};
      d.resources = {};
      delete d.assets;
      delete d.flows;
      delete d.homeArtboardId;
    });
    const result = await readBp(await writeBp(empty, new Map()));
    expect(result.resources.size).toBe(0);
    expect(result.manifest.artboards).toEqual([]);
  });

  it('accepts a resources/ directory entry', async () => {
    const zip = await build({ extra: [{ name: 'resources/', data: new Uint8Array(0) }] });
    expect(parseZip(zip).entries.map((e) => e.name)).toContain('resources/');
    await expect(readBp(zip)).resolves.toMatchObject({ document: doc });
  });

  it('ignores a valid resource entry the document does not list', async () => {
    const stray = fakeResourceBytes('image/png', 7);
    const zip = await build({ extra: [{ name: `resources/${hex('0')}`, data: stray }] });
    const result = await readBp(zip);
    expect(result.resources.has(hex('0'))).toBe(false);
    expect([...result.resources.keys()]).toEqual(Object.keys(doc.resources).sort());
  });
});

describe('newer versions (#8)', () => {
  it('rejects a newer manifest schemaVersion before parsing document.json', async () => {
    const zip = await build({
      document: 'this is not JSON',
      manifest: (m) => ({ ...m, schemaVersion: SCHEMA_VERSION + 1 }),
    });
    const error = await expectRejection(readBp(zip), 'newer_version', {
      versionOf: 'schema',
      found: SCHEMA_VERSION + 1,
      supported: SCHEMA_VERSION,
    });
    expect(error.message).toBe('This file was made with a newer version of Blank Page. Update Blank Page to open it.');
  });

  it('rejects a newer document behind a current manifest, via deserialize', async () => {
    const newer = serialize({ ...doc, schemaVersion: SCHEMA_VERSION + 1 } as unknown as BpDocument);
    await expectRejection(readBp(await build({ document: newer })), 'newer_version', {
      versionOf: 'schema',
      found: SCHEMA_VERSION + 1,
      supported: SCHEMA_VERSION,
    });
  });

  it('rejects formatVersion 2 with a different manifest shape and unknown entries', async () => {
    const zip = await build({
      manifest: () => ({ format: 'bp', formatVersion: 2, schemaVersion: 1, parts: [{ path: 'parts/a.json' }] }),
      extra: [{ name: 'parts/a.json', data: '{}' }],
    });
    await expectRejection(readBp(zip), 'newer_version', { versionOf: 'format', found: 2, supported: 1 });
  });
});

describe('not a .bp file', () => {
  it.each([
    ['empty input', () => new Uint8Array(0)],
    ['random bytes', () => seededBytes(3, 4096)],
    ['a PNG', () => fakeResourceBytes('image/png', 1, 512)],
    ['three bytes of a zip signature', () => new Uint8Array([0x50, 0x4b, 0x03])],
  ])('rejects %s', async (_, input) => {
    const error = await expectRejection(readBp(input()), 'not_a_bp_file');
    expect(error.message).toBe("This isn't a Blank Page file.");
  });

  it('rejects a zip without manifest.json', async () => {
    const zip = zipEntries([{ name: 'document.json', data: serialize(doc) }]);
    await expectRejection(readBp(zip), 'not_a_bp_file', { entry: 'manifest.json' });
  });

  it.each([
    ["format: 'xd'", (m: Record<string, unknown>) => ({ ...m, format: 'xd' })],
    ['format: null', (m: Record<string, unknown>) => ({ ...m, format: null })],
    ['a JSON array', () => '[]'],
    ['JSON null', () => 'null'],
  ])('rejects a manifest with %s', async (_, manifest) => {
    await expectRejection(readBp(await build({ manifest })), 'not_a_bp_file');
  });
});

describe('corrupt files', () => {
  it('rejects a truncated zip', async () => {
    const error = await expectRejection(readBp(valid.subarray(0, Math.floor(valid.length / 2))), 'corrupt');
    expect(error.message).toBe("This file is damaged and can't be opened.");
  });

  it.each([
    ['an unknown key', (m: Record<string, unknown>) => ({ ...m, extra: true })],
    [
      'an unknown nested key',
      (m: Record<string, unknown>) => ({ ...m, document: { ...(m.document as object), x: 1 } }),
    ],
    ['invalid UTF-8', () => new Uint8Array([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d])],
    ['invalid JSON', () => '{"format":"bp",'],
    ['a __proto__ key', () => '{"__proto__":{},"format":"bp","formatVersion":1,"schemaVersion":1}'],
    ['a non-integer formatVersion', (m: Record<string, unknown>) => ({ ...m, formatVersion: 1.5 })],
    ['a string schemaVersion', (m: Record<string, unknown>) => ({ ...m, schemaVersion: '1' })],
    ['formatVersion 0', (m: Record<string, unknown>) => ({ ...m, formatVersion: 0 })],
    ['a generator over 200 characters', (m: Record<string, unknown>) => ({ ...m, generator: 'x'.repeat(201) })],
    ['a bad artboard id', (m: Record<string, unknown>) => ({ ...m, artboards: [{ id: '../x', pageId: 'p1' }] })],
  ])('rejects a manifest with %s', async (_, manifest) => {
    await expectRejection(readBp(await build({ manifest })), 'corrupt', { entry: 'manifest.json' });
  });

  it('rejects a document.json whose sha256 does not match', async () => {
    const zip = await build({
      manifest: (m) => ({ ...m, document: { ...(m.document as object), sha256: hex('0') } }),
    });
    await expectRejection(readBp(zip), 'corrupt', { entry: 'document.json' });
  });

  it('rejects a document.json whose byteLength does not match', async () => {
    const zip = await build({
      manifest: (m) => ({
        ...m,
        document: { ...(m.document as object), byteLength: (m.document as { byteLength: number }).byteLength + 1 },
      }),
    });
    await expectRejection(readBp(zip), 'corrupt', { entry: 'document.json' });
  });

  it('rejects a file without document.json', async () => {
    const files = unzipSync(valid);
    delete files['document.json'];
    const zip = zipEntries(Object.entries(files).map(([name, data]) => ({ name, data })));
    await expectRejection(readBp(zip), 'corrupt', { entry: 'document.json' });
  });

  it('rejects a document.json that is not UTF-8', async () => {
    await expectRejection(readBp(await build({ document: new Uint8Array([0x7b, 0xc3, 0x28, 0x7d]) })), 'corrupt', {
      entry: 'document.json',
    });
  });

  it('rejects a stored entry whose size and originalSize differ', async () => {
    const name = `resources/${image.id}`;
    expect(parseZip(valid).entries.find((e) => e.name === name)?.compression).toBe(0);
    const zip = patchEntry(valid, name, { originalSize: image.byteLength + 1 });
    await expectRejection(readBp(zip), 'corrupt', { entry: name });
  });

  it('rejects a stored manifest whose size and originalSize differ', async () => {
    const files = unzipSync(valid);
    const stored = zipEntries(Object.entries(files).map(([name, data]) => ({ name, data, level: 0 })));
    const size = (files['manifest.json'] as Uint8Array).length;
    await expectRejection(readBp(patchEntry(stored, 'manifest.json', { originalSize: size + 1 })), 'corrupt', {
      entry: 'manifest.json',
    });
  });

  it('rejects a deflated manifest shorter than its declared size', async () => {
    const size = (unzipSync(valid)['manifest.json'] as Uint8Array).length;
    await expectRejection(readBp(patchEntry(valid, 'manifest.json', { originalSize: size + 5 })), 'corrupt', {
      entry: 'manifest.json',
    });
  });

  it('rejects a resource whose deflate stream is broken, naming the entry', async () => {
    const name = `resources/${lottie.id}`;
    const { entries } = parseZip(valid);
    const broken = entries.map((e) => (e.name === name ? { ...e, data: new Uint8Array([0xff, 0xff]), size: 2 } : e));
    await expectRejection(readBp(writeRawZip(broken)), 'corrupt', { entry: name });
  });

  it('rejects a schema-invalid document as invalid_document with the LoadError', async () => {
    const error = await expectRejection(
      readBp(await build({ document: edited((d) => (d.pages = [])) })),
      'invalid_document',
    );
    expect(error.detail.loadError?.kind).toBe('schema');
  });

  it('rejects a document.json that is not JSON as invalid_document', async () => {
    const error = await expectRejection(readBp(await build({ document: '{"schemaVersion":' })), 'invalid_document');
    expect(error.detail.loadError?.kind).toBe('json');
  });
});

describe('entry names', () => {
  it.each([
    '../evil',
    '/abs',
    'C:\\x',
    'a\\b',
    'resources/../manifest.json',
    `resources/${'A'.repeat(64)}`,
    `resources/${hex('a')}/x`,
    'resources/abc',
    `resources/${hex('a')}0`,
    'notes.txt',
    '__MACOSX/._document.json',
    'Manifest.json',
  ])('rejects %s', async (name) => {
    await expectRejection(readBp(await build({ extra: [{ name, data: 'x' }] })), 'unexpected_entry', { entry: name });
  });

  it('rejects a resources/ directory entry that has contents', async () => {
    await expectRejection(readBp(await build({ extra: [{ name: 'resources/', data: 'x' }] })), 'unexpected_entry');
  });

  it('bounds the entry name in the error', async () => {
    const name = 'x'.repeat(100) + String.fromCharCode(10);
    const error = await expectRejection(readBp(await build({ extra: [{ name, data: 'x' }] })), 'unexpected_entry');
    expect(error.detail.entry).toBe('x'.repeat(80) + String.fromCharCode(0x2026));
    const control = await expectRejection(
      readBp(await build({ extra: [{ name: 'a' + String.fromCharCode(10) + 'b', data: 'x' }] })),
      'unexpected_entry',
    );
    expect(control.detail.entry).toBe('a\\u000ab');
  });

  it.each(['manifest.json', 'document.json', 'resource'])('rejects a second %s', async (which) => {
    const name = which === 'resource' ? `resources/${image.id}` : which;
    const zip = patchEntry(await build({ extra: [{ name: 'placeholder', data: '{}' }] }), 'placeholder', { name });
    expect(parseZip(zip).entries.filter((e) => e.name === name)).toHaveLength(2);
    await expectRejection(readBp(zip), 'duplicate_entry', { entry: name });
  });
});

describe('limits (#81)', () => {
  const withResourceLimit = (kind: Resource['kind'], max: number) => ({
    maxResourceBytes: { ...DEFAULT_LIMITS.maxResourceBytes, [kind]: max },
  });

  it('rejects a file over maxFileBytes', async () => {
    await expectRejection(readBp(valid, { limits: { maxFileBytes: valid.length - 1 } }), 'too_large', {
      limit: 'maxFileBytes',
      actual: valid.length,
      max: valid.length - 1,
    });
    await expect(readBp(valid, { limits: { maxFileBytes: valid.length } })).resolves.toBeDefined();
  });

  it('rejects more than maxEntries entries', async () => {
    const entries = parseZip(valid).entries.length;
    await expectRejection(readBp(valid, { limits: { maxEntries: entries - 1 } }), 'too_large', {
      limit: 'maxEntries',
      max: entries - 1,
    });
  });

  it('rejects a manifest over maxManifestBytes', async () => {
    const error = await expectRejection(readBp(valid, { limits: { maxManifestBytes: 10 } }), 'too_large', {
      entry: 'manifest.json',
      limit: 'maxManifestBytes',
      max: 10,
    });
    expect(error.message).toBe('This file is too large to open.');
  });

  it('rejects a document over maxDocumentBytes', async () => {
    await expectRejection(readBp(valid, { limits: { maxDocumentBytes: 100 } }), 'too_large', {
      entry: 'document.json',
      limit: 'maxDocumentBytes',
      max: 100,
    });
  });

  it('rejects an oversized document.json that is not JSON as too_large, before JSON.parse', async () => {
    const zip = await build({ document: '{'.repeat(1000) });
    await expectRejection(readBp(zip, { limits: { maxDocumentBytes: 999 } }), 'too_large', {
      limit: 'maxDocumentBytes',
    });
    await expectRejection(readBp(zip), 'invalid_document');
  });

  it('rejects a resource over the limit of its kind', async () => {
    const video = Object.values(doc.resources).find((r) => r.kind === 'video') as Resource;
    await expectRejection(readBp(valid, { limits: withResourceLimit('video', video.byteLength - 1) }), 'too_large', {
      resourceId: video.id,
      limit: 'maxResourceBytes',
      max: video.byteLength - 1,
    });
  });

  it('rejects any resource entry over the largest per-kind limit from its header, before reading the document', async () => {
    const name = `resources/${hex('0')}`;
    const zip = await build({ files: new Map(), document: 'not JSON', extra: [{ name, data: seededBytes(1, 11) }] });
    const limits = { maxResourceBytes: { image: 10, video: 10, lottie: 10, font: 10 } };
    const error = await expectRejection(readBp(zip, { limits }), 'too_large', {
      entry: name,
      limit: 'maxResourceBytes',
    });
    expect(error.detail.resourceId).toBeUndefined();
  });

  it('rejects entries whose declared sizes add up to more than maxTotalBytes', async () => {
    await expectRejection(readBp(valid, { limits: { maxTotalBytes: 1000 } }), 'too_large', {
      limit: 'maxTotalBytes',
      max: 1000,
    });
  });

  it('rejects a deflated entry that expands more than maxRatio (2 MiB of zeros)', async () => {
    const name = `resources/${hex('0')}`;
    const zip = await build({ extra: [{ name, data: new Uint8Array(2 * MiB) }] });
    const header = parseZip(zip).entries.find((e) => e.name === name);
    expect(header?.compression).toBe(8);
    await expectRejection(readBp(zip), 'too_large', { entry: name, limit: 'maxRatio', max: 200 });
    // Under the floor, the same ratio is fine.
    await expect(readBp(zip, { limits: { ratioFloorBytes: 2 * MiB } })).resolves.toBeDefined();
  });

  it('rejects compression method 14 as unsupported_compression', async () => {
    const name = `resources/${image.id}`;
    await expectRejection(readBp(patchEntry(valid, name, { compression: 14 })), 'unsupported_compression', {
      entry: name,
      actual: 14,
    });
    await expectRejection(readBp(patchEntry(valid, 'manifest.json', { compression: 14 })), 'unsupported_compression', {
      entry: 'manifest.json',
    });
  });
});

describe('lying headers', () => {
  /** `doc` with the lottie resource's byteLength set to `byteLength`, and the entry's originalSize to match. */
  async function lyingLottie(byteLength: number): Promise<Uint8Array> {
    const lie = edited((d) => ((d.resources[lottie.id] as Resource).byteLength = byteLength));
    return patchEntry(await build({ document: lie }), `resources/${lottie.id}`, { originalSize: byteLength });
  }

  it.each([
    ['smaller', -10],
    ['larger', 10],
  ])('rejects a resource whose declared size is %s than its stream', async (_, delta) => {
    const zip = await lyingLottie(lottie.byteLength + delta);
    await expectRejection(readBp(zip), 'resource_mismatch', { resourceId: lottie.id });
  });

  it.each([
    ['smaller', -10],
    ['larger', 10],
  ])('rejects a document.json whose declared size is %s than its stream', async (_, delta) => {
    const length = new TextEncoder().encode(serialize(doc)).length + delta;
    const zip = await build({
      manifest: (m) => ({ ...m, document: { ...(m.document as object), byteLength: length } }),
    });
    const patched = patchEntry(zip, 'document.json', { originalSize: length });
    await expectRejection(readBp(patched), 'corrupt', { entry: 'document.json' });
  });
});

describe('inflate bombs (Security review of #142)', () => {
  /** `entries` of `base`, with `name` replaced by raw deflate `data` declaring `originalSize`. */
  function withRawEntry(base: Uint8Array, name: string, data: Uint8Array, originalSize: number): Uint8Array {
    const entries = parseZip(base).entries.map((e) =>
      e.name === name ? { ...e, compression: 8, data, size: data.length, originalSize } : e,
    );
    return writeRawZip(entries);
  }

  /** Rejects with `code`, well under a second (the unbounded inflate took seconds on these inputs). */
  async function expectFastRejection(zip: Uint8Array, code: BpFormatErrorCode, detail: BpFormatErrorDetail) {
    const start = performance.now();
    await expectRejection(readBp(zip), code, detail);
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(500);
    return elapsed;
  }

  it('rejects a bomb manifest.json whose compressed size is over the deflate bound for its declared size', async () => {
    const bomb = deflateBomb(500_000); // ~0.8 MB in, ~129 MB virtual out
    await expectFastRejection(withRawEntry(valid, 'manifest.json', bomb, 200), 'corrupt', { entry: 'manifest.json' });
  });

  it('stops inflating a bomb manifest.json as soon as it passes its declared size', async () => {
    const bomb = deflateBomb(600_000); // ~0.98 MB in, ~155 MB virtual out, declared as its own size
    expect(bomb.length).toBeLessThan(DEFAULT_LIMITS.maxManifestBytes);
    await expectFastRejection(withRawEntry(valid, 'manifest.json', bomb, bomb.length), 'corrupt', {
      entry: 'manifest.json',
    });
  });

  it('stops inflating a bomb document.json as soon as it passes its declared size', async () => {
    const bomb = deflateBomb(2_500_000); // ~4 MB in, ~645 MB virtual out
    const declared = bomb.length;
    const base = await build({
      manifest: (m) => ({ ...m, document: { ...(m.document as object), byteLength: declared } }),
    });
    const elapsed = await expectFastRejection(withRawEntry(base, 'document.json', bomb, declared), 'corrupt', {
      entry: 'document.json',
    });
    console.log(`document.json bomb (${(bomb.length / 1e6).toFixed(1)} MB) rejected in ${elapsed.toFixed(1)} ms`);
  });

  it('stops inflating a bomb resource as soon as it passes its declared size', async () => {
    const bomb = deflateBomb(100_000);
    const lie = edited((d) => ((d.resources[lottie.id] as Resource).byteLength = bomb.length));
    const zip = withRawEntry(await build({ document: lie }), `resources/${lottie.id}`, bomb, bomb.length);
    await expectFastRejection(zip, 'resource_mismatch', { resourceId: lottie.id });
  });

  it('rejects a deflate stream that ends without a final block', async () => {
    const bomb = deflateBomb(10); // 2,581 bytes of output, but no end-of-block code
    await expectFastRejection(withRawEntry(valid, 'manifest.json', bomb, 2581), 'corrupt', { entry: 'manifest.json' });
  });

  it('rejects any deflated entry larger than the deflate bound of its declared size', async () => {
    const name = `resources/${lottie.id}`;
    const entry = parseZip(valid).entries.find((e) => e.name === name) as { data: Uint8Array };
    const padded = new Uint8Array(entry.data.length + 200);
    padded.set(entry.data);
    await expectRejection(readBp(withRawEntry(valid, name, padded, lottie.byteLength)), 'corrupt', { entry: name });
  });
});

describe('central directory', () => {
  const u32At = (zip: Uint8Array, at: number, value: number) => {
    const copy = zip.slice();
    new DataView(copy.buffer).setUint32(at, value, true);
    return copy;
  };
  const eocdOf = (zip: Uint8Array) => zip.length - 22; // no zip comment
  const cdStartOf = (zip: Uint8Array) => new DataView(zip.buffer, zip.byteOffset).getUint32(eocdOf(zip) + 16, true);

  it('checks the declared entry count before reading any entry', async () => {
    const copy = valid.slice();
    new DataView(copy.buffer).setUint16(eocdOf(copy) + 10, 0xffff, true);
    await expectRejection(readBp(copy), 'too_large', { limit: 'maxEntries', actual: 0xffff });
  });

  it.each([
    ['a central directory past the end record', (z: Uint8Array) => u32At(z, eocdOf(z) + 16, eocdOf(z))],
    ['a bad central header signature', (z: Uint8Array) => u32At(z, cdStartOf(z), 0)],
    ['a zip64 size marker', (z: Uint8Array) => u32At(z, cdStartOf(z) + 20, 0xffffffff)],
    ['a local header offset into the central directory', (z: Uint8Array) => u32At(z, cdStartOf(z) + 42, cdStartOf(z))],
    ['a local header offset that is not a local header', (z: Uint8Array) => u32At(z, cdStartOf(z) + 42, 1)],
    ['an entry whose data runs into the central directory', (z: Uint8Array) => u32At(z, cdStartOf(z) + 20, 1 << 30)],
    [
      'an encrypted entry',
      (z: Uint8Array) => {
        const copy = z.slice();
        copy[cdStartOf(z) + 8] = (copy[cdStartOf(z) + 8] as number) | 1;
        return copy;
      },
    ],
    [
      'a name that runs past the central directory',
      (z: Uint8Array) => {
        const copy = z.slice();
        new DataView(copy.buffer).setUint16(cdStartOf(z) + 28, 0xffff, true);
        return copy;
      },
    ],
    [
      'fewer central headers than declared',
      (z: Uint8Array) => {
        const copy = z.slice();
        const view = new DataView(copy.buffer);
        view.setUint16(eocdOf(z) + 10, view.getUint16(eocdOf(z) + 10, true) + 1, true);
        return copy;
      },
    ],
  ])('rejects %s as corrupt', async (_, corruptIt) => {
    // A file whose first bytes still look like a zip, so the parser is what rejects it.
    const zip = corruptIt(valid);
    await expectRejection(readBp(zip), 'corrupt');
  });

  it('decodes names without the UTF-8 flag as Latin-1, so they never match an allowed name by accident', async () => {
    const name = 'r' + String.fromCharCode(0xe9) + 'sources/x';
    const entries = parseZip(await build({ extra: [{ name: 'placeholder', data: 'x' }] })).entries;
    const zip = writeRawZip(entries.map((e) => (e.name === 'placeholder' ? { ...e, name } : e)));
    // writeRawZip always sets the UTF-8 flag; clear it for the last central header.
    const copy = zip.slice();
    const view = new DataView(copy.buffer);
    const cdStart = view.getUint32(copy.length - 22 + 16, true);
    let o = cdStart;
    for (let i = 0; i < entries.length - 1; i += 1) {
      o += 46 + view.getUint16(o + 28, true) + view.getUint16(o + 30, true) + view.getUint16(o + 32, true);
    }
    view.setUint16(o + 8, 0, true);
    const error = await expectRejection(readBp(copy), 'unexpected_entry');
    expect(error.detail.entry).toBe('r' + String.fromCharCode(0xc3, 0xa9) + 'sources/x');
  });
});

describe('error contract (System Architect review of #142)', () => {
  it('rejects a deeply nested manifest as corrupt, not with a RangeError', async () => {
    const depth = 200_000;
    const manifest = '{"format":"bp","x":' + '['.repeat(depth) + ']'.repeat(depth) + '}';
    expect(manifest.length).toBeLessThan(DEFAULT_LIMITS.maxManifestBytes);
    const error = await expectRejection(readBp(await build({ manifest: () => manifest })), 'corrupt', {
      entry: 'manifest.json',
    });
    expect(error.cause).toBeInstanceOf(Error);
  });

  it('rejects a deeply nested document.json with a BpFormatError', async () => {
    const depth = 200_000;
    const error: unknown = await readBp(await build({ document: '['.repeat(depth) + ']'.repeat(depth) })).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(BpFormatError);
  });
});

describe('resources (#84)', () => {
  it('rejects a listed resource without an entry', async () => {
    const files = new Map(resources);
    files.delete(image.id);
    await expectRejection(readBp(await build({ files })), 'missing_resource', { resourceId: image.id });
  });

  it('rejects a resource whose byteLength does not match', async () => {
    const lie = edited((d) => ((d.resources[image.id] as Resource).byteLength += 1));
    await expectRejection(readBp(await build({ document: lie })), 'resource_mismatch', { resourceId: image.id });
  });

  it('rejects bytes whose hash is not the id', async () => {
    const bytes = (resources.get(image.id) as Uint8Array).slice();
    bytes[bytes.length - 1] = ((bytes[bytes.length - 1] as number) + 1) % 256;
    const files = new Map(resources).set(image.id, bytes);
    await expectRejection(readBp(await build({ files })), 'resource_mismatch', { resourceId: image.id });
  });

  it('rejects PNG bytes declared as image/jpeg', async () => {
    const lie = edited((d) => ((d.resources[image.id] as Resource).mime = 'image/jpeg'));
    await expectRejection(readBp(await build({ document: lie })), 'resource_mismatch', { resourceId: image.id });
  });

  it.each(['image/svg+xml', 'text/html', 'video/mp4', ''])('rejects %j on an image resource', async (mime) => {
    const lie = edited((d) => ((d.resources[image.id] as Resource).mime = mime));
    await expectRejection(readBp(await build({ document: lie })), 'unsupported_resource', { resourceId: image.id });
  });
});

describe('BpFormatError', () => {
  it('has a default message per code and keeps its detail', () => {
    const error = new BpFormatError('too_large', undefined, { limit: 'maxEntries' });
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('This file is too large to open.');
    expect(error.detail).toEqual({ limit: 'maxEntries' });
    expect(new BpFormatError('corrupt').detail).toEqual({});
  });
});
