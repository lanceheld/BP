import { createDocument, createNode, DEFAULT_CHARACTER_STYLE, solidPaint } from '../factories';
import { sequentialIds } from '../ids';
import type { BpDocument, Node } from '../schema';

export const SAMPLE_RESOURCE_ID = 'a'.repeat(64);

/**
 * A small valid document using every slice-1 node type and most optional props. Deterministic
 * (sequential ids), so tests can mutate a fresh copy and assert exact paths.
 *
 * page p1: artboard n1 [rectangle n2, group n3 [ellipse n4 (mask), text n5], image n6], line n7
 *          artboard n8 [polygon n9, path n10]
 */
export function sampleDocument(): BpDocument {
  const ids = sequentialIds('n');
  const doc = createDocument(sequentialIds('d'));
  doc.id = 'doc1';
  const page = doc.pages[0];
  if (!page) {
    throw new Error('unreachable');
  }
  page.id = 'p1';
  const add = (node: Node) => {
    doc.nodes[node.id] = node;
    return node.id;
  };
  doc.resources[SAMPLE_RESOURCE_ID] = {
    id: SAMPLE_RESOURCE_ID,
    kind: 'image',
    mime: 'image/png',
    byteLength: 1024,
    width: 32,
    height: 32,
  };

  const artboard1 = createNode('artboard', { name: 'Home', exportMark: true }, ids);
  const artboard2Id = 'n8';
  const rect = createNode(
    'rectangle',
    {
      cornerRadius: [4, 4, 0, 0],
      transform: [1, 0, 0, 1, 20, 40],
      fills: [
        {
          type: 'linear',
          visible: true,
          start: [0, 0],
          end: [1, 1],
          stops: [
            { offset: 0, color: '#ff0000ff' },
            { offset: 1, color: '#0000ffff' },
          ],
        },
        { type: 'image', visible: true, resourceId: SAMPLE_RESOURCE_ID, scaleMode: 'cover' },
      ],
      effects: [{ type: 'dropShadow', visible: true, color: '#00000029', x: 0, y: 3, blur: 6 }],
      constraints: { left: true, right: false, top: true, bottom: false, fixWidth: true, fixHeight: true },
      interactions: [
        {
          id: 'i1',
          trigger: { type: 'tap' },
          action: {
            type: 'transition',
            destinationId: artboard2Id,
            animation: 'dissolve',
            easing: 'easeOut',
            duration: 0.3,
          },
        },
      ],
      pluginData: { 'com.example.plugin': { key: 'value' } },
    },
    ids,
  );
  const group = createNode(
    'group',
    { blendMode: 'passThrough', layout: { stack: { axis: 'vertical', spacing: 8 } } },
    ids,
  );
  const ellipse = createNode('ellipse', { transform3d: { rotateX: 10, rotateY: 0, z: 5 } }, ids);
  const text = createNode(
    'text',
    {
      text: 'Hello world',
      runs: [
        { length: 6, style: DEFAULT_CHARACTER_STYLE },
        { length: 5, style: { ...DEFAULT_CHARACTER_STYLE, fontStyle: 'Bold', lineHeight: 24, color: '#ff0000ff' } },
      ],
      frame: { type: 'autoHeight', width: 200 },
    },
    ids,
  );
  const image = createNode(
    'image',
    { resourceId: SAMPLE_RESOURCE_ID, crop: { x: 0, y: 0, width: 16, height: 16 } },
    ids,
  );
  const line = createNode('line', { opacity: 0.5, blendMode: 'multiply' }, ids);
  const artboard2 = createNode('artboard', { name: 'Details', fills: [solidPaint('#f0f0f0ff')] }, ids);
  const polygon = createNode('polygon', { sides: 5, starRatio: 0.5, cornerRadius: 2 }, ids);
  const path = createNode('path', { d: 'M 0 0 L 10 0 C 10 5 5 10 0 10 Q -5 5 0 0 Z', fillRule: 'evenodd' }, ids);

  group.children = [add(ellipse), add(text)];
  group.maskId = ellipse.id;
  artboard1.children = [add(rect), add(group), add(image)];
  artboard2.children = [add(polygon), add(path)];
  page.children = [add(artboard1), add(line), add(artboard2)];
  if (artboard2.id !== artboard2Id) {
    throw new Error(`sample ids drifted: ${artboard2.id}`);
  }
  return doc;
}
