import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createNode, solidPaint } from './factories';
import { sequentialIds } from './ids';
import { materializeInstance } from './symbols';
import type { BpDocument, Node } from './schema';
import type { LoadError } from './errors';
import { deserialize } from './serialize';
import { arbDocument, sampleDocument } from './testing';
import {
  checkInserted,
  checkReferences,
  createCheckContext,
  createLazyCheckContext,
  DOC_CHECKS,
  DOC_REF_FIELDS,
  MAX_ISSUES,
  PLACEMENT_CHECKS,
  REF_FIELDS,
  RESOURCE_FIELDS,
  toPointer,
  validateDocument,
} from './validate';

type Raw = any;

const OTHER_RESOURCE = 'b'.repeat(64);
const FONT_RESOURCE = 'f'.repeat(64);
const VIDEO_RESOURCE = 'd'.repeat(64);

function node(doc: Raw, id: string): Raw {
  return doc.nodes[id];
}

function addNode(doc: Raw, n: Node): void {
  doc.nodes[n.id] = n;
}

const STATE = [{ id: 's1', name: 'Default State', overrides: {} }];

/** A component instance of `masterId`, materialized into `doc` with copy ids `${id}_${original}`. */
function addInstance(doc: Raw, id: string, masterId: string): Raw {
  const instance = createNode('symbolInstance', { id, masterId, stateId: 's1' });
  const copies = materializeInstance(doc, masterId, id, (original) => `${id}_${original}`);
  Object.assign(doc.nodes, copies.nodes);
  instance.children = copies.children;
  addNode(doc, instance);
  return instance;
}

/**
 * Nested symbols on page p2: master m3 [rect m3r, text m3t] (same shape as n12), master m2 [i2, an
 * instance of n12], and instance i3 of m2, whose copy i3_i2 is itself an instance of n12.
 */
function addNestedSymbols(doc: Raw): void {
  addNode(doc, createNode('rectangle', { id: 'm3r' }));
  addNode(doc, createNode('text', { id: 'm3t' }));
  addNode(doc, createNode('symbolMaster', { id: 'm3', states: STATE, children: ['m3r', 'm3t'] }));
  addInstance(doc, 'i2', 'n12');
  addNode(doc, createNode('symbolMaster', { id: 'm2', states: STATE, children: ['i2'] }));
  addInstance(doc, 'i3', 'm2');
  node(doc, 'n11').children.push('m3', 'm2', 'i3');
}

interface Case {
  name: string;
  mutate(doc: Raw): void;
  kind: LoadError['kind'];
  /** Expected [path, code] pairs, in order. */
  issues: [string, string][];
}

const CASES: Case[] = [
  // --- shape (zod) ---
  {
    name: 'bad color',
    mutate: (d) => (node(d, 'n2').fills[0].stops[0].color = 'red'),
    kind: 'schema',
    issues: [['/nodes/n2/fills/0/stops/0/color', 'invalid_format']],
  },
  {
    name: 'uppercase color',
    mutate: (d) => (node(d, 'n4').fills[0].color = '#FFFFFFFF'),
    kind: 'schema',
    issues: [['/nodes/n4/fills/0/color', 'invalid_format']],
  },
  {
    name: 'unknown key',
    mutate: (d) => (node(d, 'n2').colour = '#000000ff'),
    kind: 'schema',
    issues: [['/nodes/n2/colour', 'unrecognized_keys']],
  },
  {
    name: 'unknown top-level key',
    mutate: (d) => (d.extra = true),
    kind: 'schema',
    issues: [['/extra', 'unrecognized_keys']],
  },
  {
    name: 'wrong node type',
    mutate: (d) => (node(d, 'n4').type = 'circle'),
    kind: 'schema',
    issues: [['/nodes/n4/type', 'invalid_union']],
  },
  {
    name: 'missing field',
    mutate: (d) => delete node(d, 'n2').width,
    kind: 'schema',
    issues: [['/nodes/n2/width', 'invalid_type']],
  },
  {
    name: 'wrong value type',
    mutate: (d) => (node(d, 'n2').opacity = '1'),
    kind: 'schema',
    issues: [['/nodes/n2/opacity', 'invalid_type']],
  },
  {
    name: 'opacity out of range',
    mutate: (d) => (node(d, 'n2').opacity = 2),
    kind: 'schema',
    issues: [['/nodes/n2/opacity', 'too_big']],
  },
  {
    name: 'matrix with 5 entries',
    mutate: (d) => node(d, 'n2').transform.pop(),
    kind: 'schema',
    issues: [['/nodes/n2/transform', 'too_small']],
  },
  {
    name: 'polygon with 2 sides',
    mutate: (d) => (node(d, 'n9').sides = 2),
    kind: 'schema',
    issues: [['/nodes/n9/sides', 'too_small']],
  },
  {
    name: 'non-integer polygon sides',
    mutate: (d) => (node(d, 'n9').sides = 3.5),
    kind: 'schema',
    issues: [['/nodes/n9/sides', 'invalid_type']],
  },
  {
    name: 'relative path command',
    mutate: (d) => (node(d, 'n10').d = 'M 0 0 l 10 10'),
    kind: 'schema',
    issues: [['/nodes/n10/d', 'invalid_format']],
  },
  {
    name: 'passThrough on a non-group',
    mutate: (d) => (node(d, 'n2').blendMode = 'passThrough'),
    kind: 'schema',
    issues: [['/nodes/n2/blendMode', 'invalid_value']],
  },
  {
    name: 'children on a non-container',
    mutate: (d) => (node(d, 'n2').children = []),
    kind: 'schema',
    issues: [['/nodes/n2/children', 'unrecognized_keys']],
  },
  {
    name: 'fills on text',
    mutate: (d) => (node(d, 'n5').fills = []),
    kind: 'schema',
    issues: [['/nodes/n5/fills', 'unrecognized_keys']],
  },
  {
    name: 'invalid node id key',
    mutate: (d) => (d.nodes['bad id'] = node(d, 'n7')),
    kind: 'schema',
    issues: [['/nodes/bad id', 'invalid_key']],
  },
  {
    name: 'no pages',
    mutate: (d) => (d.pages = []),
    kind: 'schema',
    issues: [['/pages', 'too_small']],
  },
  {
    name: 'zero-length text run',
    mutate: (d) => (node(d, 'n5').runs[0].length = 0),
    kind: 'schema',
    issues: [['/nodes/n5/runs/0/length', 'too_small']],
  },
  {
    name: 'JSON Pointer escaping of "/" and "~" in keys',
    mutate: (d) => (node(d, 'n2').pluginData = { 'a/b~c': { k: 1 } }),
    kind: 'schema',
    issues: [['/nodes/n2/pluginData/a~1b~0c/k', 'invalid_type']],
  },
  // --- references ---
  {
    name: 'node key differs from id',
    mutate: (d) => (node(d, 'n7').id = 'n77'),
    kind: 'reference',
    issues: [['/nodes/n7/id', 'key_mismatch']],
  },
  {
    name: 'resource key differs from id',
    mutate: (d) => (d.resources['a'.repeat(64)].id = OTHER_RESOURCE),
    kind: 'reference',
    issues: [[`/resources/${'a'.repeat(64)}/id`, 'key_mismatch']],
  },
  {
    name: 'duplicate page id',
    mutate: (d) => d.pages.splice(1, 0, { id: 'p1', name: 'Again', children: [] }),
    kind: 'reference',
    issues: [['/pages/1/id', 'duplicate_id']],
  },
  {
    name: 'duplicate interaction id',
    mutate: (d) =>
      (node(d, 'n7').interactions = [{ id: 'i1', trigger: { type: 'tap' }, action: { type: 'previous' } }]),
    kind: 'reference',
    issues: [['/nodes/n7/interactions/0/id', 'duplicate_id']],
  },
  {
    name: 'dangling child',
    mutate: (d) => node(d, 'n1').children.push('ghost'),
    kind: 'reference',
    issues: [['/nodes/n1/children/3', 'dangling_ref']],
  },
  {
    name: 'dangling page root',
    mutate: (d) => d.pages[0].children.push('ghost'),
    kind: 'reference',
    issues: [['/pages/0/children/3', 'dangling_ref']],
  },
  {
    name: 'two parents',
    mutate: (d) => d.pages[0].children.push('n2'),
    kind: 'reference',
    issues: [['/nodes/n1/children/0', 'multiple_parents']],
  },
  {
    name: 'listed twice by the same parent',
    mutate: (d) => node(d, 'n8').children.push('n9'),
    kind: 'reference',
    issues: [['/nodes/n8/children/2', 'multiple_parents']],
  },
  {
    name: 'cycle',
    mutate: (d) => {
      addNode(d, createNode('group', { id: 'c1', children: ['c2'] }));
      addNode(d, createNode('group', { id: 'c2', children: ['c1'] }));
    },
    kind: 'reference',
    issues: [
      ['/nodes/c1', 'cycle'],
      ['/nodes/c2', 'cycle'],
    ],
  },
  {
    name: 'self-cycle with an unreachable descendant',
    mutate: (d) => {
      addNode(d, createNode('group', { id: 'c1', children: ['c1', 'r1'] }));
      addNode(d, createNode('rectangle', { id: 'r1' }));
    },
    kind: 'reference',
    issues: [['/nodes/c1', 'cycle']],
  },
  {
    name: 'orphan',
    mutate: (d) => addNode(d, createNode('rectangle', { id: 'lost' })),
    kind: 'reference',
    issues: [['/nodes/lost', 'orphan']],
  },
  {
    name: 'orphan subtree reports only its root',
    mutate: (d) => {
      addNode(d, createNode('group', { id: 'og', children: ['oc'] }));
      addNode(d, createNode('ellipse', { id: 'oc' }));
    },
    kind: 'reference',
    issues: [['/nodes/og', 'orphan']],
  },
  {
    name: 'artboard inside a group',
    mutate: (d) => {
      d.pages[0].children.pop();
      node(d, 'n3').children.push('n8');
    },
    kind: 'reference',
    issues: [['/nodes/n3/children/2', 'artboard_not_root']],
  },
  {
    name: 'mask is not a child',
    mutate: (d) => (node(d, 'n3').maskId = 'n2'),
    kind: 'reference',
    issues: [['/nodes/n3/maskId', 'mask_not_child']],
  },
  {
    // Placement rows skip refs already reported as dangling (slice 2a notes), so no mask_not_child.
    name: 'dangling mask',
    mutate: (d) => (node(d, 'n3').maskId = 'ghost'),
    kind: 'reference',
    issues: [['/nodes/n3/maskId', 'dangling_ref']],
  },
  {
    name: 'gaps longer than children − 1',
    mutate: (d) => (node(d, 'n3').layout = { stack: { axis: 'vertical', spacing: 8, gaps: [1, 2, 3, 4, 5] } }),
    kind: 'reference',
    issues: [['/nodes/n3/layout/stack/gaps', 'gaps_length_mismatch']],
  },
  {
    name: 'gaps shorter than children − 1',
    mutate: (d) => (node(d, 'n3').layout = { stack: { axis: 'vertical', spacing: 8, gaps: [] } }),
    kind: 'reference',
    issues: [['/nodes/n3/layout/stack/gaps', 'gaps_length_mismatch']],
  },
  {
    name: 'transition to a non-artboard',
    mutate: (d) => (node(d, 'n2').interactions[0].action.destinationId = 'n7'),
    kind: 'reference',
    issues: [['/nodes/n2/interactions/0/action/destinationId', 'wrong_ref_type']],
  },
  {
    name: 'scrollTo a missing node',
    mutate: (d) =>
      (node(d, 'n7').interactions = [
        { id: 'i2', trigger: { type: 'tap' }, action: { type: 'scrollTo', destinationId: 'ghost' } },
      ]),
    kind: 'reference',
    issues: [['/nodes/n7/interactions/0/action/destinationId', 'dangling_ref']],
  },
  {
    name: 'run lengths differ from text length',
    mutate: (d) => (node(d, 'n5').runs[0].length = 5),
    kind: 'reference',
    issues: [['/nodes/n5/runs', 'run_length_mismatch']],
  },
  {
    name: 'text without runs',
    mutate: (d) => (node(d, 'n5').runs = []),
    kind: 'reference',
    issues: [['/nodes/n5/runs', 'run_length_mismatch']],
  },
  {
    name: 'unsorted gradient stops',
    mutate: (d) => node(d, 'n2').fills[0].stops.reverse(),
    kind: 'reference',
    issues: [['/nodes/n2/fills/0/stops/1', 'stops_unsorted']],
  },
  {
    name: 'missing image resource',
    mutate: (d) => (node(d, 'n6').resourceId = OTHER_RESOURCE),
    kind: 'reference',
    issues: [['/nodes/n6/resourceId', 'missing_resource']],
  },
  {
    name: 'missing image-fill resource',
    mutate: (d) => (node(d, 'n2').fills[1].resourceId = OTHER_RESOURCE),
    kind: 'reference',
    issues: [['/nodes/n2/fills/1/resourceId', 'missing_resource']],
  },
  {
    name: 'missing stroke-paint resource',
    mutate: (d) =>
      (node(d, 'n7').strokes[0].paint = {
        type: 'image',
        visible: true,
        resourceId: OTHER_RESOURCE,
        scaleMode: 'cover',
      }),
    kind: 'reference',
    issues: [['/nodes/n7/strokes/0/paint/resourceId', 'missing_resource']],
  },
  // --- slice 2a: shape ---
  {
    name: 'booleanGroup with no children',
    mutate: (d) => (node(d, 'n23').children = []),
    kind: 'schema',
    issues: [['/nodes/n23/children', 'too_small']],
  },
  {
    name: 'repeatGrid with two children',
    mutate: (d) => node(d, 'n18').children.push('n24'),
    kind: 'schema',
    issues: [['/nodes/n18/children', 'too_big']],
  },
  {
    name: 'repeatGrid with 0 columns',
    mutate: (d) => (node(d, 'n18').columns = 0),
    kind: 'schema',
    issues: [['/nodes/n18/columns', 'too_small']],
  },
  {
    name: 'repeatGrid with 1.5 columns',
    mutate: (d) => (node(d, 'n18').columns = 1.5),
    kind: 'schema',
    issues: [['/nodes/n18/columns', 'invalid_type']],
  },
  {
    name: 'negative repeatGrid gap',
    mutate: (d) => (node(d, 'n18').colGap = -1),
    kind: 'schema',
    issues: [['/nodes/n18/colGap', 'too_small']],
  },
  {
    name: 'malformed cell key',
    mutate: (d) => (node(d, 'n18').overrides['a,b'] = {}),
    kind: 'schema',
    issues: [['/nodes/n18/overrides/a,b', 'invalid_key']],
  },
  {
    name: 'passThrough on a booleanGroup',
    mutate: (d) => (node(d, 'n23').blendMode = 'passThrough'),
    kind: 'schema',
    issues: [['/nodes/n23/blendMode', 'invalid_value']],
  },
  {
    name: 'unknown key in a state override',
    mutate: (d) => (node(d, 'n12').states[1].overrides.n13.colour = '#000000ff'),
    kind: 'schema',
    issues: [['/nodes/n12/states/1/overrides/n13/colour', 'unrecognized_keys']],
  },
  {
    name: 'overridden value false',
    mutate: (d) => (node(d, 'n15').overridden.n17.text = false),
    kind: 'schema',
    issues: [['/nodes/n15/overridden/n17/text', 'invalid_value']],
  },
  {
    name: 'master without states',
    mutate: (d) => (node(d, 'n12').states = []),
    kind: 'schema',
    issues: [['/nodes/n12/states', 'too_small']],
  },
  // --- slice 2a: references ---
  {
    name: 'video node on an image resource',
    mutate: (d) => (node(d, 'n26').resourceId = 'a'.repeat(64)),
    kind: 'reference',
    issues: [['/nodes/n26/resourceId', 'wrong_resource_kind']],
  },
  {
    name: 'image paint on a font resource',
    mutate: (d) => {
      d.resources[FONT_RESOURCE] = { id: FONT_RESOURCE, kind: 'font', mime: 'font/woff2', byteLength: 10 };
      node(d, 'n2').fills[1].resourceId = FONT_RESOURCE;
    },
    kind: 'reference',
    issues: [['/nodes/n2/fills/1/resourceId', 'wrong_resource_kind']],
  },
  {
    name: 'cell image override on a video resource',
    mutate: (d) => (node(d, 'n18').overrides['1,0'].n20.resourceId = VIDEO_RESOURCE),
    kind: 'reference',
    issues: [['/nodes/n18/overrides/1,0/n20/resourceId', 'wrong_resource_kind']],
  },
  {
    name: 'missing cell override resource',
    mutate: (d) => (node(d, 'n18').overrides['1,0'].n20.resourceId = OTHER_RESOURCE),
    kind: 'reference',
    issues: [['/nodes/n18/overrides/1,0/n20/resourceId', 'missing_resource']],
  },
  {
    name: 'unsorted stops in a state override paint',
    mutate: (d) =>
      (node(d, 'n12').states[1].overrides.n13.fills = [
        {
          type: 'linear',
          visible: true,
          start: [0, 0],
          end: [1, 0],
          stops: [
            { offset: 1, color: '#000000ff' },
            { offset: 0, color: '#ffffffff' },
          ],
        },
      ]),
    kind: 'reference',
    issues: [['/nodes/n12/states/1/overrides/n13/fills/0/stops/1', 'stops_unsorted']],
  },
  {
    name: 'video inside a booleanGroup',
    mutate: (d) => {
      node(d, 'n22').children = ['n23', 'n27'];
      node(d, 'n23').children.push('n26');
    },
    kind: 'reference',
    issues: [['/nodes/n23/children/2', 'child_type_not_allowed']],
  },
  {
    name: 'repeatGrid with more than 10000 cells',
    mutate: (d) => Object.assign(node(d, 'n18'), { columns: 1000, rows: 11 }),
    kind: 'reference',
    issues: [['/nodes/n18', 'grid_too_large']],
  },
  {
    name: 'cell override column out of range',
    mutate: (d) => (node(d, 'n18').overrides = { '2,0': node(d, 'n18').overrides['1,0'] }),
    kind: 'reference',
    issues: [['/nodes/n18/overrides/2,0', 'cell_out_of_range']],
  },
  {
    name: 'cell override row out of range',
    mutate: (d) => (node(d, 'n18').overrides = { '0,1': node(d, 'n18').overrides['1,0'] }),
    kind: 'reference',
    issues: [['/nodes/n18/overrides/0,1', 'cell_out_of_range']],
  },
  {
    name: 'cell override on the template cell "0,0"',
    mutate: (d) => (node(d, 'n18').overrides = { '0,0': node(d, 'n18').overrides['1,0'] }),
    kind: 'reference',
    issues: [['/nodes/n18/overrides/0,0', 'cell_out_of_range']],
  },
  {
    name: 'state override target outside the master',
    mutate: (d) => (node(d, 'n12').states[1].overrides = { n24: { visible: false } }),
    kind: 'reference',
    issues: [['/nodes/n12/states/1/overrides/n24', 'override_target_outside']],
  },
  {
    name: 'overridden target outside the instance',
    mutate: (d) => (node(d, 'n15').overridden = { n13: { visible: true } }),
    kind: 'reference',
    issues: [['/nodes/n15/overridden/n13', 'override_target_outside']],
  },
  {
    name: 'cell override target outside the template',
    mutate: (d) => (node(d, 'n18').overrides['1,0'] = { n14: { text: 'x' } }),
    kind: 'reference',
    issues: [['/nodes/n18/overrides/1,0/n14', 'override_target_outside']],
  },
  {
    name: 'state override prop the target lacks',
    mutate: (d) => (node(d, 'n12').states[1].overrides.n14 = { fills: [] }),
    kind: 'reference',
    issues: [['/nodes/n12/states/1/overrides/n14/fills', 'override_not_applicable']],
  },
  {
    name: 'overridden prop the target lacks',
    mutate: (d) => (node(d, 'n15').overridden.n16 = { text: true }),
    kind: 'reference',
    issues: [['/nodes/n15/overridden/n16/text', 'override_not_applicable']],
  },
  {
    name: 'cell text override on an image',
    mutate: (d) => (node(d, 'n18').overrides['1,0'].n20 = { text: 'x' }),
    kind: 'reference',
    issues: [['/nodes/n18/overrides/1,0/n20/text', 'override_not_applicable']],
  },
  {
    name: 'unknown default state',
    mutate: (d) => (node(d, 'n12').defaultStateId = 's9'),
    kind: 'reference',
    issues: [['/nodes/n12/defaultStateId', 'unknown_state']],
  },
  {
    name: 'unknown instance state',
    mutate: (d) => (node(d, 'n15').stateId = 's9'),
    kind: 'reference',
    issues: [['/nodes/n15/stateId', 'unknown_state']],
  },
  {
    name: 'duplicate state id within a master',
    mutate: (d) => {
      Object.assign(node(d, 'n12').states[1], { id: 's1', overrides: {} });
      node(d, 'n15').stateId = 's1';
    },
    kind: 'reference',
    issues: [['/nodes/n12/states/1/id', 'duplicate_id']],
  },
  {
    name: 'default state with overrides',
    mutate: (d) => (node(d, 'n12').states[0].overrides = { n13: { visible: false } }),
    kind: 'reference',
    issues: [['/nodes/n12/states/0/overrides', 'default_state_overridden']],
  },
  {
    name: 'master inside a repeat grid',
    mutate: (d) => {
      addNode(d, createNode('symbolMaster', { id: 'm2', states: STATE }));
      node(d, 'n19').children.push('m2');
    },
    kind: 'reference',
    issues: [['/nodes/m2', 'master_nested']],
  },
  {
    name: 'instance of a non-master',
    mutate: (d) => (node(d, 'n15').masterId = 'n13'),
    kind: 'reference',
    issues: [['/nodes/n15/masterId', 'wrong_ref_type']],
  },
  {
    name: 'instance of a missing master',
    mutate: (d) => (node(d, 'n15').masterId = 'ghost'),
    kind: 'reference',
    issues: [['/nodes/n15/masterId', 'dangling_ref']],
  },
  {
    name: 'dangling overridden target',
    mutate: (d) => (node(d, 'n15').overridden.ghost = { visible: true }),
    kind: 'reference',
    issues: [['/nodes/n15/overridden/ghost', 'dangling_ref']],
  },
  {
    name: 'sourceId outside any instance',
    mutate: (d) => (node(d, 'n13').sourceId = 'n14'),
    kind: 'reference',
    issues: [['/nodes/n13/sourceId', 'source_outside_instance']],
  },
  {
    name: 'sourceId not in the instance master',
    mutate: (d) => (node(d, 'n16').sourceId = 'n24'),
    kind: 'reference',
    issues: [
      ['/nodes/n16/sourceId', 'source_not_in_master'],
      ['/nodes/n15/children', 'instance_structure_mismatch'],
    ],
  },
  {
    name: 'dangling sourceId',
    mutate: (d) => (node(d, 'n16').sourceId = 'ghost'),
    kind: 'reference',
    issues: [
      ['/nodes/n16/sourceId', 'dangling_ref'],
      ['/nodes/n15/children', 'instance_structure_mismatch'],
    ],
  },
  {
    name: 'instance missing a copy',
    mutate: (d) => {
      node(d, 'n15').children.pop();
      node(d, 'n15').overridden = {};
      delete d.nodes.n17;
    },
    kind: 'reference',
    issues: [['/nodes/n15/children', 'instance_structure_mismatch']],
  },
  {
    name: 'dangling instance copy reports only the dangling child',
    mutate: (d) => node(d, 'n15').children.push('ghost'),
    kind: 'reference',
    issues: [['/nodes/n15/children/2', 'dangling_ref']],
  },
  {
    name: 'instance with an extra copy',
    mutate: (d) => {
      addNode(d, createNode('rectangle', { id: 'x1', sourceId: 'n13' }));
      node(d, 'n15').children.push('x1');
    },
    kind: 'reference',
    issues: [['/nodes/n15/children', 'instance_structure_mismatch']],
  },
  {
    name: 'instance copies reordered',
    mutate: (d) => node(d, 'n15').children.reverse(),
    kind: 'reference',
    issues: [['/nodes/n15/children', 'instance_structure_mismatch']],
  },
  {
    name: 'instance copy of a different type',
    mutate: (d) => (d.nodes.n16 = createNode('ellipse', { id: 'n16', sourceId: 'n13' })),
    kind: 'reference',
    issues: [['/nodes/n15/children', 'instance_structure_mismatch']],
  },
  {
    name: 'instance copy without sourceId',
    mutate: (d) => delete node(d, 'n16').sourceId,
    kind: 'reference',
    issues: [['/nodes/n15/children', 'instance_structure_mismatch']],
  },
  {
    name: 'nested instance copy with a different master',
    mutate: (d) => {
      addNestedSymbols(d);
      // i3_i2 now mirrors m3 correctly, but its source i2 uses n12.
      node(d, 'i3_i2').masterId = 'm3';
      node(d, 'i3_i2_n13').sourceId = 'm3r';
      node(d, 'i3_i2_n14').sourceId = 'm3t';
    },
    kind: 'reference',
    issues: [['/nodes/i3/children', 'instance_structure_mismatch']],
  },
  {
    name: 'direct symbol cycle',
    mutate: (d) => {
      addNode(d, createNode('symbolInstance', { id: 'x1', masterId: 'n12', stateId: 's1' }));
      node(d, 'n12').children.push('x1');
    },
    kind: 'reference',
    issues: [['/nodes/n12', 'symbol_cycle']],
  },
  {
    name: 'indirect symbol cycle',
    mutate: (d) => {
      addNode(d, createNode('symbolInstance', { id: 'x2', masterId: 'n12', stateId: 's1' }));
      addNode(d, createNode('symbolMaster', { id: 'm2', states: STATE, children: ['x2'] }));
      addNode(d, createNode('symbolInstance', { id: 'x1', masterId: 'm2', stateId: 's1' }));
      node(d, 'n12').children.push('x1');
      node(d, 'n11').children.push('m2');
    },
    kind: 'reference',
    issues: [
      ['/nodes/n12', 'symbol_cycle'],
      ['/nodes/m2', 'symbol_cycle'],
    ],
  },
  // --- slice 2b: shape ---
  {
    name: 'viewportHeight 0',
    mutate: (d) => (node(d, 'n1').viewportHeight = 0),
    kind: 'schema',
    issues: [['/nodes/n1/viewportHeight', 'too_small']],
  },
  {
    name: 'guide with a diagonal orientation',
    mutate: (d) => (node(d, 'n1').guides[0].orientation = 'diagonal'),
    kind: 'schema',
    issues: [['/nodes/n1/guides/0/orientation', 'invalid_value']],
  },
  {
    name: 'unknown key in a guide',
    mutate: (d) => (d.pages[0].guides[0].angle = 45),
    kind: 'schema',
    issues: [['/pages/0/guides/0/angle', 'unrecognized_keys']],
  },
  {
    name: 'layout grid with 0 columns',
    mutate: (d) => (node(d, 'n1').grid.layout.columns = 0),
    kind: 'schema',
    issues: [['/nodes/n1/grid/layout/columns', 'too_small']],
  },
  {
    name: 'layout grid with 1.5 columns',
    mutate: (d) => (node(d, 'n1').grid.layout.columns = 1.5),
    kind: 'schema',
    issues: [['/nodes/n1/grid/layout/columns', 'invalid_type']],
  },
  {
    name: 'negative gutter',
    mutate: (d) => (d.gridDefaults.layout.gutter = -1),
    kind: 'schema',
    issues: [['/gridDefaults/layout/gutter', 'too_small']],
  },
  {
    name: 'square grid smaller than 1',
    mutate: (d) => (d.gridDefaults.square.size = 0.5),
    kind: 'schema',
    issues: [['/gridDefaults/square/size', 'too_small']],
  },
  {
    name: 'color asset with a named color',
    mutate: (d) => (d.assets.colors[0].color = 'red'),
    kind: 'schema',
    issues: [['/assets/colors/0/color', 'invalid_format']],
  },
  {
    name: 'assets without components',
    mutate: (d) => delete d.assets.components,
    kind: 'schema',
    issues: [['/assets/components', 'invalid_type']],
  },
  {
    name: 'unknown key in gridDefaults',
    mutate: (d) => (d.gridDefaults.baseline = {}),
    kind: 'schema',
    issues: [['/gridDefaults/baseline', 'unrecognized_keys']],
  },
  // --- slice 2b: references ---
  {
    name: 'dangling home artboard',
    mutate: (d) => (d.homeArtboardId = 'ghost'),
    kind: 'reference',
    issues: [['/homeArtboardId', 'dangling_ref']],
  },
  {
    name: 'dangling flow start',
    mutate: (d) => (d.flows[1].startArtboardId = 'ghost'),
    kind: 'reference',
    issues: [['/flows/1/startArtboardId', 'dangling_ref']],
  },
  {
    name: 'dangling component',
    mutate: (d) => (d.assets.components = ['ghost']),
    kind: 'reference',
    issues: [['/assets/components/0', 'dangling_ref']],
  },
  {
    name: 'home artboard is a rectangle',
    mutate: (d) => (d.homeArtboardId = 'n2'),
    kind: 'reference',
    issues: [['/homeArtboardId', 'wrong_ref_type']],
  },
  {
    name: 'flow starts at a group',
    mutate: (d) => (d.flows[1].startArtboardId = 'n3'),
    kind: 'reference',
    issues: [['/flows/1/startArtboardId', 'wrong_ref_type']],
  },
  {
    name: 'component is a group',
    mutate: (d) => (d.assets.components = ['n3']),
    kind: 'reference',
    issues: [['/assets/components/0', 'wrong_ref_type']],
  },
  {
    name: 'character style reusing a color asset id',
    mutate: (d) => (d.assets.characterStyles[0].id = 'c1'),
    kind: 'reference',
    issues: [['/assets/characterStyles/0/id', 'duplicate_id']],
  },
  {
    name: 'duplicate flow id',
    mutate: (d) => (d.flows[1].id = 'f1'),
    kind: 'reference',
    issues: [['/flows/1/id', 'duplicate_id']],
  },
  {
    name: 'component listed twice',
    mutate: (d) => (d.assets.components = ['n12', 'n12']),
    kind: 'reference',
    issues: [['/assets/components/1', 'duplicate_id']],
  },
  {
    name: 'two flows start at the same artboard',
    mutate: (d) => (d.flows[1].startArtboardId = 'n1'),
    kind: 'reference',
    issues: [['/flows/1/startArtboardId', 'duplicate_flow_start']],
  },
  {
    name: 'a dangling flow start is not also a duplicate start',
    mutate: (d) =>
      d.flows.push(
        { id: 'f3', name: 'Ghost A', startArtboardId: 'ghost' },
        { id: 'f4', name: 'Ghost B', startArtboardId: 'ghost' },
      ),
    kind: 'reference',
    issues: [
      ['/flows/2/startArtboardId', 'dangling_ref'],
      ['/flows/3/startArtboardId', 'dangling_ref'],
    ],
  },
  {
    name: 'viewportHeight equal to the height',
    mutate: (d) => (node(d, 'n1').viewportHeight = 812),
    kind: 'reference',
    issues: [['/nodes/n1/viewportHeight', 'viewport_height_out_of_range']],
  },
  {
    name: 'viewportHeight greater than the height',
    mutate: (d) => (node(d, 'n1').viewportHeight = 900),
    kind: 'reference',
    issues: [['/nodes/n1/viewportHeight', 'viewport_height_out_of_range']],
  },
];

function mutated(mutate: (doc: Raw) => void): string {
  const doc = sampleDocument();
  mutate(doc);
  return JSON.stringify(doc);
}

describe('rejection of malformed documents', () => {
  it('the unmodified sample is valid', () => {
    expect(validateDocument(sampleDocument())).toStrictEqual({ ok: true, doc: sampleDocument() });
  });

  it.each(CASES)('$name', ({ mutate, kind, issues }) => {
    const result = deserialize(mutated(mutate));
    expect(result.ok).toBe(false);
    const error = (result as { error: LoadError }).error;
    expect(error.kind).toBe(kind);
    const got = 'issues' in error ? error.issues.map((i) => [i.path, i.code]) : [];
    expect(got).toEqual(issues);
  });

  it('keeps messages readable', () => {
    const messages = CASES.map(({ name, mutate }) => {
      const result = deserialize(mutated(mutate));
      const error = (result as { error: LoadError }).error;
      return [name, 'issues' in error ? error.issues.map((i) => `${i.path}: ${i.message}`) : error];
    });
    expect(Object.fromEntries(messages)).toMatchSnapshot();
  });

  it.each([
    ['a too-new version', { schemaVersion: 2 }, { kind: 'versionTooNew', found: 2, supported: 1 }],
    ['version 0', { schemaVersion: 0 }, { kind: 'versionInvalid' }],
    ['a string version', { schemaVersion: '1' }, { kind: 'versionInvalid' }],
    ['a fractional version', { schemaVersion: 1.5 }, { kind: 'versionInvalid' }],
    ['no version', { schemaVersion: undefined }, { kind: 'versionInvalid' }],
  ])('rejects %s', (_name, patch, expected) => {
    const result = deserialize(JSON.stringify({ ...sampleDocument(), ...patch }));
    expect(result.ok).toBe(false);
    expect((result as { error: LoadError }).error).toMatchObject(expected);
  });

  it.each(['[]', 'null', '42', '"doc"'])('rejects non-object JSON %s', (json) => {
    const result = deserialize(json);
    expect((result as { error: LoadError }).error.kind).toBe('versionInvalid');
  });

  it('rejects a non-object at the shape stage when called directly', () => {
    const result = validateDocument(null);
    expect(result).toMatchObject({ ok: false, kind: 'schema', issues: [{ path: '', code: 'invalid_type' }] });
  });
});

describe('issue limits', () => {
  it(`returns at most ${MAX_ISSUES} shape issues`, () => {
    const doc: Raw = sampleDocument();
    node(doc, 'n2').fills = Array.from({ length: 80 }, () => ({ type: 'solid', visible: true, color: 'red' }));
    const result = validateDocument(doc);
    expect(!result.ok && result.issues.length).toBe(MAX_ISSUES);
  });

  it(`returns at most ${MAX_ISSUES} reference issues`, () => {
    const doc: Raw = sampleDocument();
    for (let i = 0; i < 80; i++) {
      addNode(doc, createNode('rectangle', { id: `lost${i}` }));
    }
    expect(checkReferences(doc)).toHaveLength(MAX_ISSUES);
  });
});

describe('toPointer', () => {
  it('follows RFC 6901', () => {
    expect(toPointer([])).toBe('');
    expect(toPointer(['nodes', 'a/b', 0, 'm~n'])).toBe('/nodes/a~1b/0/m~0n');
  });

  it('truncates long segments and escapes control characters', () => {
    expect(toPointer(['x'.repeat(64)])).toBe('/' + 'x'.repeat(64));
    expect(toPointer(['x'.repeat(65)])).toBe('/' + 'x'.repeat(64) + '…');
    expect(toPointer(['a\nb\u0000c\u0085d\u2028e'])).toBe('/a\\u000ab\\u0000c\\u0085d\\u2028e');
  });
});

describe('hostile input (bounded, escaped errors)', () => {
  const MB = 1024 * 1024;
  const HUGE = 'k\n\u0000\u2028\u0085'.padEnd(MB, 'x');
  // oxlint-disable-next-line no-control-regex -- detecting control chars is the point
  const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
  const LIMIT = 200;

  function withHugeNodeKey(): Raw {
    const doc: Raw = sampleDocument();
    doc.nodes[HUGE] = doc.nodes.n7;
    return doc;
  }

  it.each([
    ['a 1 MB schemaVersion string', () => ({ ...sampleDocument(), schemaVersion: HUGE })],
    ['a 1 MB schemaVersion object', () => ({ ...sampleDocument(), schemaVersion: { [HUGE]: HUGE } })],
    ['a 1 MB schemaVersion array', () => ({ ...sampleDocument(), schemaVersion: [HUGE] })],
    ['a 1 MB unknown top-level key', () => ({ ...sampleDocument(), [HUGE]: 1 })],
    [
      'a 1 MB unknown node key',
      () => {
        const doc: Raw = sampleDocument();
        doc.nodes.n2[HUGE] = HUGE;
        return doc;
      },
    ],
    ['a 1 MB nodes record key', withHugeNodeKey],
  ])('%s yields short paths and messages with control characters escaped', (_name, build) => {
    const result = deserialize(JSON.stringify(build()));
    expect(result.ok).toBe(false);
    const error = (result as { error: LoadError }).error;
    const texts = 'issues' in error ? error.issues.flatMap((i) => [i.path, i.message]) : [JSON.stringify(error)];
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) {
      expect(text.length).toBeLessThanOrEqual(LIMIT);
      expect(text).not.toMatch(CONTROL);
    }
  });
});

describe('scale', () => {
  // Correctness at scale only; the timing budget (10k nodes < 100 ms) is a #55 benchmark, not a unit test.
  it('validates a 10k-node document', () => {
    const ids = sequentialIds('n');
    const doc: BpDocument = sampleDocument();
    const artboard = createNode('artboard', {}, ids);
    artboard.id = 'big';
    for (let i = 0; i < 10_000; i++) {
      const rect = createNode('rectangle', { transform: [1, 0, 0, 1, i, i] }, ids);
      rect.id = `r${i}`;
      doc.nodes[rect.id] = rect;
      artboard.children.push(rect.id);
    }
    doc.nodes[artboard.id] = artboard;
    doc.pages[0]?.children.push(artboard.id);
    expect(validateDocument(doc).ok).toBe(true);
  });
});

describe('table-driven reference checks', () => {
  it('RESOURCE_FIELDS rejects a dangling image resourceId', () => {
    const doc = sampleDocument();
    const n6 = doc.nodes['n6'] as Extract<Node, { type: 'image' }>;
    n6.resourceId = OTHER_RESOURCE;
    expect(RESOURCE_FIELDS.flatMap((r) => r.collect(n6, createCheckContext(doc))).map((r) => r.id)).toEqual([
      OTHER_RESOURCE,
    ]);
    expect(checkReferences(doc).map((i) => [i.path, i.code])).toEqual([['/nodes/n6/resourceId', 'missing_resource']]);
  });

  it('PLACEMENT_CHECKS rejects a non-child maskId', () => {
    const doc = sampleDocument();
    const n3 = doc.nodes['n3'] as Extract<Node, { type: 'group' }>;
    n3.maskId = 'n2';
    expect(PLACEMENT_CHECKS.find((c) => c.code === 'mask_not_child')?.check(n3, createCheckContext(doc))).toHaveLength(
      1,
    );
    expect(checkReferences(doc).map((i) => [i.path, i.code])).toEqual([['/nodes/n3/maskId', 'mask_not_child']]);
  });

  it('exposes the field tables', () => {
    expect(REF_FIELDS.map((r) => r.field)).toEqual([
      'maskId',
      'destinationId',
      'masterId',
      'sourceId',
      'states',
      'overridden',
      'overrides',
    ]);
    expect(RESOURCE_FIELDS.map((r) => r.field)).toEqual(['resourceId', 'fills', 'strokes', 'states', 'overrides']);
    expect(DOC_REF_FIELDS.map((r) => r.field)).toEqual(['homeArtboardId', 'flows', 'components']);
    expect(DOC_CHECKS.map((c) => c.code)).toEqual(['duplicate_flow_start']);
  });

  it('gives every node and document reference row a delete policy (ADR 0011 §2)', () => {
    expect(Object.fromEntries([...REF_FIELDS, ...DOC_REF_FIELDS].map((r) => [r.field, r.onDelete]))).toEqual({
      maskId: { kind: 'remove', depth: 1 },
      destinationId: { kind: 'remove', depth: 2 },
      masterId: { kind: 'reject', code: 'master_in_use' },
      sourceId: { kind: 'deleteOwner' },
      states: { kind: 'remove', depth: 4 },
      overridden: { kind: 'remove', depth: 2 },
      overrides: { kind: 'remove', depth: 3, pruneEmpty: true },
      homeArtboardId: { kind: 'remove', depth: 1 },
      flows: { kind: 'remove', depth: 2 },
      components: { kind: 'remove', depth: 3 },
    });
    // A `remove` depth must fit inside every path the row collects (sampleDocument has each kind).
    const doc = sampleDocument();
    const paths = [
      ...REF_FIELDS.flatMap((r) => Object.values(doc.nodes).flatMap((n) => r.collect(n).map((ref) => [r, ref.path]))),
      ...DOC_REF_FIELDS.flatMap((r) => r.collect(doc).map((ref) => [r, ref.path])),
    ] as [{ field: string; onDelete: { kind: string; depth?: number } }, unknown[]][];
    expect(new Set(paths.map(([r]) => r.field)).size).toBe(REF_FIELDS.length + DOC_REF_FIELDS.length);
    const misfits = paths.filter(
      ([row, path]) =>
        row.onDelete.kind === 'remove' && !((row.onDelete.depth ?? 0) > 0 && (row.onDelete.depth ?? 0) <= path.length),
    );
    expect(misfits).toEqual([]);
  });

  it('RESOURCE_FIELDS gives a state resourceId override the kind of its target', () => {
    const doc = sampleDocument();
    const master = doc.nodes['n12'] as Extract<Node, { type: 'symbolMaster' }>;
    // n13 is a rectangle (no resource kind), so only existence is checked; n26 is a video.
    master.states[1] = {
      id: 's2',
      name: 'Hover',
      overrides: { n13: { resourceId: VIDEO_RESOURCE }, n26: { resourceId: VIDEO_RESOURCE } },
    };
    const refs = RESOURCE_FIELDS.flatMap((r) => r.collect(master, createCheckContext(doc)));
    expect(refs.map((r) => [r.path.join('/'), r.kind])).toEqual([
      ['states/1/overrides/n13/resourceId', undefined],
      ['states/1/overrides/n26/resourceId', 'video'],
    ]);
  });

  it('every new reference code has a rejection row', () => {
    const codes = new Set(CASES.flatMap((c) => c.issues.map(([, code]) => code)));
    const expected = [
      'wrong_resource_kind',
      'child_type_not_allowed',
      'grid_too_large',
      'cell_out_of_range',
      'override_target_outside',
      'override_not_applicable',
      'unknown_state',
      'default_state_overridden',
      'master_nested',
      'source_outside_instance',
      'source_not_in_master',
      'instance_structure_mismatch',
      'symbol_cycle',
      'duplicate_flow_start',
      ...DOC_CHECKS.map((c) => c.code),
      ...PLACEMENT_CHECKS.map((c) => c.code),
    ];
    expect(expected.filter((code) => !codes.has(code))).toEqual([]);
  });
});

describe('check context', () => {
  it('answers descendant and nearest-ancestor queries from one DFS', () => {
    const doc = sampleDocument();
    addNestedSymbols(doc);
    expect(validateDocument(doc).ok).toBe(true);
    const ctx = createCheckContext(doc);
    expect(ctx.reached('n17')).toBe(true);
    expect(ctx.isDescendant('n17', 'n15')).toBe(true);
    expect(ctx.isDescendant('n17', 'n11')).toBe(true);
    expect(ctx.isDescendant('n15', 'n15')).toBe(false);
    expect(ctx.isDescendant('n13', 'n15')).toBe(false);
    expect(ctx.isDescendant('ghost', 'n15')).toBe(false);
    expect(ctx.nearest('i3_i2_n13', 'symbolInstance')).toBe('i3_i2');
    expect(ctx.nearest('i3_i2', 'symbolInstance')).toBe('i3');
    expect(ctx.nearest('i2_n13', 'symbolMaster')).toBe('m2');
    expect(ctx.nearest('n20', 'repeatGrid')).toBe('n18');
    expect(ctx.nearest('n11', 'symbolMaster')).toBeUndefined();
  });

  it('treats unreached nodes as outside every subtree', () => {
    const doc: Raw = sampleDocument();
    addNode(doc, createNode('rectangle', { id: 'lost', fills: [solidPaint('#000000ff')] }));
    const ctx = createCheckContext(doc);
    expect(ctx.reached('lost')).toBe(false);
    expect(ctx.isDescendant('lost', 'n11')).toBe(false);
    expect(ctx.nearest('lost', 'symbolInstance')).toBeUndefined();
  });
});

describe('checkInserted (ADR 0011 §3 step 5)', () => {
  const codes = (doc: BpDocument, ids: string[]) => checkInserted(doc, ids).map((i) => `${i.code} ${i.path}`);

  it('finds nothing in a valid document, whatever the ids (unknown and prototype keys are skipped)', () => {
    const doc = sampleDocument();
    expect(codes(doc, [...Object.keys(doc.nodes), 'ghost', '__proto__', 'constructor'])).toEqual([]);
  });

  it('runs the placement rows and content checks on the given nodes only', () => {
    const doc: Raw = sampleDocument();
    node(doc, 'n3').maskId = 'n2';
    node(doc, 'n5').runs[0].length = 1;
    expect(codes(doc, ['n2', 'n4'])).toEqual([]);
    expect(codes(doc, ['n3', 'n5'])).toEqual(['mask_not_child /nodes/n3/maskId', 'run_length_mismatch /nodes/n5/runs']);
  });

  it('reports a given node that is not reached from a page as orphan', () => {
    const doc: Raw = sampleDocument();
    addNode(
      doc,
      createNode('rectangle', { id: 'loose' }, () => 'loose'),
    );
    expect(codes(doc, ['loose'])).toEqual(['orphan /nodes/loose']);
  });

  it('checks the instances a change can affect: given, around a given node, or of an affected master', () => {
    const doc: Raw = sampleDocument();
    node(doc, 'n15').children = ['n16']; // n17 dropped from the instance
    node(doc, 'n15').overridden = {};
    node(doc, 'n8').children.push('n17');
    delete node(doc, 'n17').sourceId;
    const mismatch = 'instance_structure_mismatch /nodes/n15/children';
    expect(codes(doc, ['n2', 'n17'])).toEqual([]);
    expect(codes(doc, ['n15'])).toEqual([mismatch]);
    expect(codes(doc, ['n16'])).toEqual([mismatch]); // its nearest instance
    expect(codes(doc, ['n13'])).toEqual([mismatch]); // inside its master
    expect(codes(doc, ['n12'])).toEqual([mismatch]); // the master
  });

  it('reports symbol_cycle for an affected master only', () => {
    const doc: Raw = sampleDocument();
    const inner = addInstance(doc, 'loop', 'n12');
    node(doc, 'n12').children.push(inner.id);
    expect(codes(doc, ['n2'])).toEqual([]);
    expect(codes(doc, [inner.id])).toContain('symbol_cycle /nodes/n12');
  });
});

describe('createLazyCheckContext', () => {
  const TRACKED = ['symbolInstance', 'symbolMaster', 'repeatGrid'] as const;

  /** Every query of the lazy context matches the DFS context, for every node and pair of nodes. */
  function expectSameAnswers(doc: BpDocument): void {
    const dfs = createCheckContext(doc);
    const lazy = createLazyCheckContext(doc);
    const ids = [...Object.keys(doc.nodes), 'ghost'];
    for (const id of ids) {
      expect(lazy.reached(id)).toBe(dfs.reached(id));
      for (const type of TRACKED) {
        expect(lazy.nearest(id, type)).toBe(dfs.nearest(id, type));
      }
      for (const other of ids) {
        expect(lazy.isDescendant(id, other)).toBe(dfs.isDescendant(id, other));
      }
    }
  }

  it('answers like createCheckContext on generated documents', () => {
    fc.assert(fc.property(arbDocument({ maxNodes: 15 }), expectSameAnswers), { numRuns: 50 });
  });

  it('answers like createCheckContext with orphans, cycles, dangling children and two parents', () => {
    const doc: Raw = sampleDocument();
    addNode(doc, createNode('group', { id: 'o1', children: ['o2'] }));
    addNode(doc, createNode('rectangle', { id: 'o2' }));
    addNode(doc, createNode('group', { id: 'c1', children: ['c2'] }));
    addNode(doc, createNode('group', { id: 'c2', children: ['c1', 'ghost'] }));
    node(doc, 'n8').children.push('n5'); // listed by n3 too: the first listing wins
    expectSameAnswers(doc);
    const lazy = createLazyCheckContext(doc);
    expect(['o1', 'o2', 'c1', 'c2'].map(lazy.reached)).toEqual([false, false, false, false]);
    expect(lazy.isDescendant('n5', 'n3')).toBe(true);
    expect(lazy.nearest('n17', 'symbolInstance')).toBe('n15');
  });
});

describe('RESOURCE_FIELDS rows', () => {
  it('only use hasNode and nodeAt (node.insert runs them before the subtree is placed)', () => {
    const doc: Raw = sampleDocument();
    node(doc, 'n12').states[1].overrides.n13.resourceId = 'a'.repeat(64);
    node(doc, 'n12').states[1].overrides.n14 = {
      fills: [{ type: 'image', visible: true, resourceId: 'a'.repeat(64), scaleMode: 'cover' }],
    };
    const full = createCheckContext(doc);
    const noTree = () => {
      throw new Error('tree query');
    };
    const lookupOnly = {
      hasNode: full.hasNode,
      nodeAt: full.nodeAt,
      reached: noTree,
      isDescendant: noTree,
      nearest: noTree,
    };
    const refs = Object.values(doc.nodes as Record<string, Node>).flatMap((n) =>
      RESOURCE_FIELDS.flatMap((row) => row.collect(n, lookupOnly)),
    );
    expect(refs.length).toBeGreaterThan(5);
  });
});
