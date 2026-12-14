/// <reference types="vite/client" />
// oxlint-disable vitest/expect-expect -- many tests assert through expectRejection / expectRoundTrip
import { canonicalStringify, deserialize, SCHEMA_VERSION, serialize, type BpDocument, type Resource } from '@bp/model';
import { arbDocument, reverseKeyOrder, sampleDocument } from '@bp/model/testing';
import fc from 'fast-check';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { fakeResourceBytes, parseZip, withRealResources } from '../testing/zip';
import { BpFormatError, type BpFormatErrorCode, type BpFormatErrorDetail } from './errors';
import { sha256Hex } from './hash';
import { DEFAULT_LIMITS } from './limits';
import { readBp } from './read';
import { writeBp } from './write';

// Version fixtures of the model (ADR 0002 §5); every one must survive the container.
const FIXTURES = import.meta.glob<string>('../../../model/fixtures/v*/*.json', {
  eager: true,
  query: '?raw',
  import: 'default',
});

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
  expect(bpError.code).toBe(code);
  expect(bpError.detail).toMatchObject(detail);
  return bpError;
}

async function expectRoundTrip(doc: BpDocument, resources: Map<string, Uint8Array>): Promise<void> {
  const result = await readBp(await writeBp(doc, resources));
  expect(result.document).toStrictEqual(doc);
  expect(result.migratedFrom).toBeUndefined();
  expect([...result.resources.keys()]).toEqual(Object.keys(doc.resources).sort());
  for (const [id, bytes] of resources) {
    expect(result.resources.get(id)).toEqual(bytes);
  }
}

/** The sample document plus an unused font resource, so every kind is present. */
async function sampleWithAllKinds(): Promise<{ doc: BpDocument; resources: Map<string, Uint8Array> }> {
  const doc = sampleDocument();
  const fontId = 'f'.repeat(64);
  doc.resources[fontId] = { id: fontId, kind: 'font', mime: 'font/woff2', byteLength: 0 };
  return withRealResources(doc);
}

const ids = (zip: Uint8Array): string[] => parseZip(zip).entries.map((e) => e.name);

describe('writeBp → readBp round trip (#8)', () => {
  it('keeps sampleDocument and its image, video and lottie bytes', async () => {
    const { doc, resources } = await withRealResources(sampleDocument());
    expect(new Set(Object.values(doc.resources).map((r) => r.kind))).toEqual(new Set(['image', 'video', 'lottie']));
    await expectRoundTrip(doc, resources);
  });

  it('keeps a font resource', async () => {
    const { doc, resources } = await sampleWithAllKinds();
    await expectRoundTrip(doc, resources);
  });

  const fixtures = Object.entries(FIXTURES);
  it('has model fixtures to test', () => {
    expect(fixtures.length).toBeGreaterThan(0);
  });

  it.each(fixtures)('keeps fixture %s', async (_, json) => {
    const loaded = deserialize(json);
    if (!loaded.ok) {
      throw new Error(JSON.stringify(loaded.error));
    }
    const { doc, resources } = await withRealResources(loaded.doc);
    await expectRoundTrip(doc, resources);
  });

  it('keeps 50 generated documents', async () => {
    await fc.assert(
      fc.asyncProperty(arbDocument(), fc.nat(1000), async (generated, seed) => {
        const { doc, resources } = await withRealResources(generated, seed);
        await expectRoundTrip(doc, resources);
      }),
      { seed: 8012, numRuns: 50 },
    );
  });
});

describe('zip layout (#8)', () => {
  it('writes manifest.json, document.json, then resources sorted by id, with the compression of §1', async () => {
    const { doc, resources } = await sampleWithAllKinds();
    const zip = await writeBp(doc, resources);
    const { entries, comment } = parseZip(zip);
    const resourceIds = Object.keys(doc.resources).sort();
    expect(entries.map((e) => e.name)).toEqual([
      'manifest.json',
      'document.json',
      ...resourceIds.map((id) => `resources/${id}`),
    ]);
    const kindOf = (name: string) => doc.resources[name.slice('resources/'.length)]?.kind;
    for (const e of entries) {
      const expected = { image: 0, video: 0, lottie: 8, font: 8 }[kindOf(e.name) ?? 'lottie'];
      expect([e.name, e.compression, e.local.compression]).toEqual([e.name, expected, expected]);
      // DOS date 1980-01-01 (0x0021) and time 00:00 in both headers, whatever the time zone.
      expect([e.dosDate, e.dosTime, e.local.dosDate, e.local.dosTime]).toEqual([0x0021, 0, 0x0021, 0]);
      expect(e.name.endsWith('/')).toBe(false);
      expect([e.extraLength, e.local.extraLength, e.commentLength, e.externalAttrs]).toEqual([0, 0, 0, 0]);
    }
    expect(comment).toBe(0);
  });

  it('writes the expected manifest and the canonical document', async () => {
    const { doc, resources } = await withRealResources(sampleDocument());
    const files = unzipSync(await writeBp(doc, resources));
    const docBytes = new TextEncoder().encode(serialize(doc));
    expect(files['document.json']).toEqual(docBytes);
    const manifestJson = new TextDecoder().decode(files['manifest.json']);
    const manifest: unknown = JSON.parse(manifestJson);
    expect(manifest).toEqual({
      format: 'bp',
      formatVersion: 1,
      schemaVersion: SCHEMA_VERSION,
      generator: 'Blank Page',
      document: { path: 'document.json', byteLength: docBytes.length, sha256: await sha256Hex(docBytes) },
      artboards: [
        { id: 'n1', pageId: 'p1' },
        { id: 'n8', pageId: 'p1' },
        { id: 'n11', pageId: 'p2' },
      ],
    });
    expect(manifestJson).toBe(canonicalStringify(manifest, true));
  });

  it('lists artboards in page order, then z-order, skipping loose objects', async () => {
    const { doc, resources } = await withRealResources(sampleDocument());
    const p1 = doc.pages[0] as BpDocument['pages'][number];
    p1.children = [...p1.children].reverse();
    doc.pages.reverse();
    const { manifest } = await readBp(await writeBp(doc, resources, { generator: 'Blank Page 0.1 test' }));
    expect(manifest.artboards).toEqual([
      { id: 'n11', pageId: 'p2' },
      { id: 'n8', pageId: 'p1' },
      { id: 'n1', pageId: 'p1' },
    ]);
    expect(manifest.generator).toBe('Blank Page 0.1 test');
  });

  it('rejects a generator over 200 characters as a caller bug', async () => {
    const { doc, resources } = await withRealResources(sampleDocument());
    await expect(writeBp(doc, resources, { generator: 'x'.repeat(201) })).rejects.toThrow(RangeError);
  });
});

describe('deterministic bytes', () => {
  it('gives identical bytes for the same document, whatever the key or map order', async () => {
    const { doc, resources } = await sampleWithAllKinds();
    const first = await writeBp(doc, resources);
    expect(await writeBp(doc, resources)).toEqual(first);
    const reordered = new Map([...resources].reverse());
    expect(await writeBp(reverseKeyOrder(doc), reordered)).toEqual(first);
  });
});

describe('resource de-duplication (#8)', () => {
  it('writes one entry for a resource used by two image nodes and an image fill', async () => {
    const { doc, resources } = await withRealResources(sampleDocument());
    const imageId = Object.values(doc.resources).find((r) => r.kind === 'image')?.id as string;
    const json = serialize(doc);
    // The sample uses the image in a fill (n2), in image nodes n6 and n20, and in a repeat-grid override.
    expect(json.split(`"resourceId":"${imageId}"`).length - 1).toBeGreaterThanOrEqual(3);
    const names = ids(await writeBp(doc, resources));
    expect(names.filter((n) => n === `resources/${imageId}`)).toHaveLength(1);
    expect(names.filter((n) => n.startsWith('resources/'))).toHaveLength(Object.keys(doc.resources).length);
  });

  it('ignores bytes for ids that are not in doc.resources', async () => {
    const { doc, resources } = await withRealResources(sampleDocument());
    const stray = fakeResourceBytes('image/png', 99);
    const strayId = await sha256Hex(stray);
    const names = ids(await writeBp(doc, new Map([...resources, [strayId, stray]])));
    expect(names).not.toContain(`resources/${strayId}`);
  });

  it('writes an unused resource that is still in doc.resources (no pruning)', async () => {
    const { doc, resources } = await sampleWithAllKinds();
    const font = Object.values(doc.resources).find((r) => r.kind === 'font') as Resource;
    expect(serialize(doc).split(`"${font.id}"`).length - 1).toBe(2); // the key and its `id`: no node uses it
    expect(ids(await writeBp(doc, resources))).toContain(`resources/${font.id}`);
  });

  it('stores an entry that deflates past maxRatio, so the reader accepts it', async () => {
    const lottie = new TextEncoder().encode(`{"pad":"${'x'.repeat(2 * 1024 * 1024)}"}`);
    const id = await sha256Hex(lottie);
    const { doc, resources } = await withRealResources(sampleDocument());
    doc.resources[id] = { id, kind: 'lottie', mime: 'application/json', byteLength: lottie.length };
    const zip = await writeBp(doc, new Map([...resources, [id, lottie]]));
    const entry = parseZip(zip).entries.find((e) => e.name === `resources/${id}`);
    expect(entry?.compression).toBe(0);
    expect(entry?.size).toBe(lottie.length);
    const result = await readBp(zip);
    expect(result.resources.get(id)).toEqual(lottie);
  });
});

describe('Lottie that looks like MP4 (System Architect review of #142)', () => {
  it('writes and reads a Lottie resource whose bytes 4-7 are ftyp', async () => {
    const { doc, resources } = await withRealResources(sampleDocument());
    const lottie = Object.values(doc.resources).find((r) => r.kind === 'lottie') as Resource;
    const bytes = new TextEncoder().encode('{"abftyp":1,"v":"5.7.0"}');
    const id = await sha256Hex(bytes);
    const json = serialize(doc)
      .replaceAll(lottie.id, id)
      .replace(`"byteLength":${lottie.byteLength},"id":"${id}"`, `"byteLength":${bytes.length},"id":"${id}"`);
    const loaded = deserialize(json);
    if (!loaded.ok) {
      throw new Error(JSON.stringify(loaded.error));
    }
    resources.delete(lottie.id);
    resources.set(id, bytes);
    const result = await readBp(await writeBp(loaded.doc, resources));
    expect(result.resources.get(id)).toEqual(bytes);
    expect(result.document.resources[id]?.byteLength).toBe(bytes.length);
  });
});

describe('writer errors', () => {
  async function sample() {
    const { doc, resources } = await withRealResources(sampleDocument());
    const image = Object.values(doc.resources).find((r) => r.kind === 'image') as Resource;
    return { doc, resources, image, bytes: resources.get(image.id) as Uint8Array };
  }

  it('rejects referenced bytes that are missing (missing_resource)', async () => {
    const { doc, resources, image } = await sample();
    resources.delete(image.id);
    await expectRejection(writeBp(doc, resources), 'missing_resource', { resourceId: image.id });
  });

  it('rejects bytes of the wrong length (resource_mismatch)', async () => {
    const { doc, resources, image, bytes } = await sample();
    resources.set(image.id, new Uint8Array([...bytes, 0]));
    await expectRejection(writeBp(doc, resources), 'resource_mismatch', { resourceId: image.id });
  });

  it('rejects bytes with the wrong hash (resource_mismatch)', async () => {
    const { doc, resources, image, bytes } = await sample();
    const changed = bytes.slice();
    changed[changed.length - 1] = ((changed[changed.length - 1] as number) + 1) % 256;
    resources.set(image.id, changed);
    await expectRejection(writeBp(doc, resources), 'resource_mismatch', { resourceId: image.id });
  });

  it('rejects bytes whose magic does not match the mime (resource_mismatch)', async () => {
    const { doc, resources, image } = await sample();
    (doc.resources[image.id] as Resource).mime = 'image/jpeg';
    await expectRejection(writeBp(doc, resources), 'resource_mismatch', { resourceId: image.id });
  });

  it('rejects image/svg+xml (unsupported_resource)', async () => {
    const { doc, resources, image } = await sample();
    (doc.resources[image.id] as Resource).mime = 'image/svg+xml';
    await expectRejection(writeBp(doc, resources), 'unsupported_resource', { resourceId: image.id });
  });

  it("rejects a resource over its kind's limit (too_large)", async () => {
    const { doc, resources, image } = await sample();
    const limits = { maxResourceBytes: { ...DEFAULT_LIMITS.maxResourceBytes, image: image.byteLength - 1 } };
    await expectRejection(writeBp(doc, resources, { limits }), 'too_large', {
      resourceId: image.id,
      limit: 'maxResourceBytes',
      actual: image.byteLength,
      max: image.byteLength - 1,
    });
    // The same file is fine for a kind whose limit it fits.
    const videoOnly = { maxResourceBytes: { ...DEFAULT_LIMITS.maxResourceBytes, video: 10_000 } };
    await expect(writeBp(doc, resources, { limits: videoOnly })).resolves.toBeInstanceOf(Uint8Array);
  });

  it.each([
    ['maxManifestBytes', { maxManifestBytes: 100 }],
    ['maxDocumentBytes', { maxDocumentBytes: 100 }],
    ['maxTotalBytes', { maxTotalBytes: 1000 }],
    ['maxEntries', { maxEntries: 3 }],
    ['maxFileBytes', { maxFileBytes: 1000 }],
  ] as const)('never writes a file the reader refuses: %s', async (limit, limits) => {
    const { doc, resources } = await sample();
    await expectRejection(writeBp(doc, resources, { limits }), 'too_large', { limit });
  });

  it('rejects only with BpFormatError (an image declared as a font mime)', async () => {
    const { doc, resources, image } = await sample();
    (doc.resources[image.id] as Resource).mime = 'font/ttf';
    const error = await expectRejection(writeBp(doc, resources), 'unsupported_resource');
    expect(error.message).toBe("This file is damaged and can't be opened.");
    expect(error.name).toBe('BpFormatError');
  });
});
