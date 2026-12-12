import { createDocument, createNode, createPage, DEFAULT_CHARACTER_STYLE, solidPaint } from '../factories';
import { sequentialIds, type IdGenerator } from '../ids';
import type { BpDocument, Node } from '../schema';
import { materializeInstance } from '../symbols';

export const SAMPLE_RESOURCE_ID = 'a'.repeat(64);
export const SAMPLE_VIDEO_RESOURCE_ID = 'd'.repeat(64);
export const SAMPLE_LOTTIE_RESOURCE_ID = 'e'.repeat(64);

/**
 * A small valid document using every node type and most optional props. Deterministic
 * (sequential ids), so tests can mutate a fresh copy and assert exact paths.
 *
 * page p1: artboard n1 [rectangle n2, group n3 [ellipse n4 (mask), text n5], image n6], line n7
 *          artboard n8 [polygon n9, path n10]
 * page p2 (slice 2a): artboard n11 [
 *            symbolMaster n12 [rectangle n13 (background), text n14]  states s1 (default), s2 "Hover"
 *            symbolInstance n15 [rectangle n16, text n17]  state s2, text of n17 overridden
 *            repeatGrid n18 [group n19 [image n20, text n21]]  2 × 1, cell "1,0" overridden
 *            scrollGroup n22 [booleanGroup n23 [rectangle n24, ellipse n25], video n26, lottie n27]
 *          ]
 * slice 2b adds only document-level fields (assets, flows, home, grids, guides) and `n1`'s grid/guides/viewportHeight.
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
  addSlice2a(doc, ids, add);
  addSlice2b(doc, artboard1);
  return doc;
}

/** Document-level fields (slice 2b); adds no nodes, so every existing id and path stays the same. */
function addSlice2b(doc: BpDocument, artboard: Extract<Node, { type: 'artboard' }>): void {
  doc.assets = {
    colors: [{ id: 'c1', name: 'Brand Blue', color: '#2680ebff' }],
    characterStyles: [{ id: 'cs1', name: 'Body', style: DEFAULT_CHARACTER_STYLE }],
    components: ['n12'],
  };
  doc.flows = [
    { id: 'f1', name: 'Main', startArtboardId: 'n1' },
    { id: 'f2', name: 'Components', startArtboardId: 'n11' },
  ];
  doc.homeArtboardId = 'n1';
  doc.gridDefaults = {
    layout: {
      visible: true,
      columns: 12,
      gutter: 20,
      margins: { top: 0, right: 24, bottom: 0, left: 24 },
      color: '#ff00001a',
    },
    square: { visible: false, size: 8, color: '#0000ff1a' },
  };
  const page = doc.pages[0];
  if (page) {
    page.guides = [{ orientation: 'vertical', position: 100 }];
  }
  artboard.grid = {
    layout: {
      visible: true,
      columns: 4,
      gutter: 16,
      margins: { top: 0, right: 16, bottom: 0, left: 16 },
      color: '#ff00001a',
    },
  };
  artboard.guides = [
    { orientation: 'horizontal', position: 64 },
    { orientation: 'vertical', position: 187.5 },
  ];
  artboard.viewportHeight = 600;
}

/** Page p2 with every slice 2a node type (nodes n11+, so slice-1 paths stay the same). */
function addSlice2a(doc: BpDocument, ids: IdGenerator, add: (node: Node) => string): void {
  doc.resources[SAMPLE_VIDEO_RESOURCE_ID] = {
    id: SAMPLE_VIDEO_RESOURCE_ID,
    kind: 'video',
    mime: 'video/mp4',
    byteLength: 4096,
    width: 320,
    height: 180,
  };
  doc.resources[SAMPLE_LOTTIE_RESOURCE_ID] = {
    id: SAMPLE_LOTTIE_RESOURCE_ID,
    kind: 'lottie',
    mime: 'application/json',
    byteLength: 2048,
  };
  const page = createPage('Page 2', () => 'p2');
  doc.pages.push(page);

  const artboard = createNode('artboard', { name: 'Components' }, ids);
  const master = createNode(
    'symbolMaster',
    {
      name: 'Button',
      transform: [1, 0, 0, 1, 20, 20],
      states: [
        { id: 's1', name: 'Default State', overrides: {} },
        { id: 's2', name: 'Hover', overrides: {} },
      ],
      defaultStateId: 's1',
    },
    ids,
  );
  const background = createNode(
    'rectangle',
    { name: 'Background', width: 120, height: 40, cornerRadius: [8, 8, 8, 8], fills: [solidPaint('#2680ebff')] },
    ids,
  );
  const label = createNode(
    'text',
    { name: 'Label', text: 'Button', runs: [{ length: 6, style: DEFAULT_CHARACTER_STYLE }] },
    ids,
  );
  master.children = [add(background), add(label)];
  const hover = master.states[1];
  if (hover) {
    hover.overrides[background.id] = { fills: [solidPaint('#1473e6ff')] };
  }
  add(master);

  const instance = createNode(
    'symbolInstance',
    { name: 'Button', masterId: master.id, stateId: 's2', transform: [1, 0, 0, 1, 20, 100] },
    ids,
  );
  const copies = materializeInstance(doc, master.id, instance.id, ids);
  Object.assign(doc.nodes, copies.nodes);
  instance.children = copies.children;
  const [bgCopy, labelCopy] = copies.children.map((id) => doc.nodes[id]);
  if (bgCopy?.type === 'rectangle') {
    bgCopy.fills = [solidPaint('#1473e6ff')]; // the state's override, applied
  }
  if (labelCopy?.type === 'text') {
    labelCopy.text = 'Sign up';
    labelCopy.runs = [{ length: 7, style: DEFAULT_CHARACTER_STYLE }];
    instance.overridden[labelCopy.id] = { text: true };
  }

  const grid = createNode(
    'repeatGrid',
    {
      transform: [1, 0, 0, 1, 20, 180],
      children: ['n19'],
      width: 250,
      height: 60,
      columns: 2,
      rows: 1,
      colGap: 10,
      rowGap: 10,
    },
    ids,
  );
  const cell = createNode('group', { name: 'Card' }, ids);
  const photo = createNode('image', { resourceId: SAMPLE_RESOURCE_ID, width: 40, height: 40 }, ids);
  const caption = createNode(
    'text',
    { text: 'First', runs: [{ length: 5, style: DEFAULT_CHARACTER_STYLE }], transform: [1, 0, 0, 1, 50, 10] },
    ids,
  );
  cell.children = [add(photo), add(caption)];
  grid.overrides = { '1,0': { [caption.id]: { text: 'Second' }, [photo.id]: { resourceId: SAMPLE_RESOURCE_ID } } };
  add(cell);

  const scroll = createNode(
    'scrollGroup',
    { transform: [1, 0, 0, 1, 0, 260], axis: 'vertical', viewport: { x: 0, y: 0, width: 375, height: 300 } },
    ids,
  );
  const boolean = createNode('booleanGroup', { op: 'subtract', children: ['n24', 'n25'] }, ids);
  const operandA = createNode('rectangle', { width: 80, height: 80 }, ids);
  const operandB = createNode('ellipse', { width: 40, height: 40, transform: [1, 0, 0, 1, 20, 20] }, ids);
  add(operandA);
  add(operandB);
  const video = createNode('video', { resourceId: SAMPLE_VIDEO_RESOURCE_ID, autoplay: true, loop: true }, ids);
  const lottie = createNode('lottie', { resourceId: SAMPLE_LOTTIE_RESOURCE_ID, loop: true }, ids);
  scroll.children = [add(boolean), add(video), add(lottie)];

  artboard.children = [master.id, add(instance), add(grid), add(scroll)];
  page.children = [add(artboard)];
  if (grid.children[0] !== cell.id || boolean.children.join() !== `${operandA.id},${operandB.id}`) {
    throw new Error(`sample ids drifted: ${cell.id} ${operandA.id} ${operandB.id}`);
  }
}
