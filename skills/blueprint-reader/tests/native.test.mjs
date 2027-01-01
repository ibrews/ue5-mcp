import test from 'node:test';
import assert from 'node:assert/strict';
import { parseText, mergeBundles } from '../scripts/parser.mjs';
import { flow } from '../scripts/flow.mjs';
import { analyze, compactBrief } from '../scripts/analysis.mjs';
import { inputProblem } from '../assets/source-input.js';
import { fileInput } from '../assets/native-input.js';
import { BrowserReader } from '../web/engine.mjs';
import { compareNativeClipboard } from '../scripts/native-parity.mjs';

// Deliberately synthetic contract fixture, not claimed as an Unreal editor capture.
const id = n => n.toString(16).padStart(32, '0').toUpperCase();
const pin = (n, name, direction, links = [], extra = {}) => ({ pin_id: id(n), name, direction, type: 'exec', connected_to: links, ...extra });
const link = (n, p, name) => ({ node_id: id(n), pin_id: id(p), pin_name: name });
function fixture() {
  return { blueprint_path: '/Game/Test.Test', reader_schema_version: 1, package_dirty: false,
    graphs: [{ name: 'EventGraph', path: '/Game/Test.Test:EventGraph', node_count: 3, connection_count: 2, nodes: [
      { node_id: id(1), node_class: 'K2Node_Event', node_title: 'Begin Play', pins: [pin(10, 'then', 'Output', [link(2, 20, 'execute')])] },
      { node_id: id(2), node_class: 'K2Node_CallFunction', node_title: 'Print String', function_name: 'PrintString', pins: [
        pin(20, 'execute', 'Input', [link(1, 10, 'then')]), pin(21, 'then', 'Output', [link(3, 30, 'execute')]),
        pin(22, 'InString', 'Input', [], { type: 'string', default_value: '', is_hidden: true })] },
      { node_id: id(3), node_class: 'K2Node_CallFunction', node_title: 'Print String', function_name: 'PrintString', pins: [pin(30, 'execute', 'Input', [link(2, 21, 'then')])] }
    ] }] };
}
test('native graph identity, repeated titles, wires and empty hidden defaults survive', () => {
  const b = mergeBundles([parseText(JSON.stringify(fixture()))]), g = b.graphs[0];
  assert.equal(g.nodes.length, 3); assert.equal(g.edges.length, 2); assert.deepEqual(g.warnings, []);
  assert.ok(g.edges.every(e => e.reciprocal)); assert.deepEqual(g.entries, [id(1)]);
  assert.equal(g.nodes[1].pins[2].default_value, ''); assert.equal(g.nodes[1].pins[2].hidden, true);
  assert.equal(g.nodes[1].function, 'PrintString'); assert.match(compactBrief(b), /Native JSON describes loaded editor graphs/);
});
test('legacy dumps resolve internal pin names and explicitly disclose missing evidence', () => {
  const dump = fixture(); delete dump.reader_schema_version;
  for (const n of dump.graphs[0].nodes) { delete n.function_name; for (const p of n.pins) { delete p.pin_id; for (const l of p.connected_to) delete l.pin_id; } }
  const p = dump.graphs[0].nodes[0].pins[0]; p.internal_name = p.name; p.name = 'friendly display';
  const b = parseText(JSON.stringify(dump));
  assert.equal(b.graphs[0].edges.length, 2); assert.equal(b.graphs[0].nodes[1].function, null);
  assert.match(compactBrief(b), /Legacy dump: hidden pins/);
  dump.graphs[0].nodes[1].pins.push({ ...dump.graphs[0].nodes[1].pins[0] });
  assert.throws(() => parseText(JSON.stringify(dump)), /ambiguous\/duplicate pin/);
});
test('native readiness accepts full MCP envelopes and rejects errors, chunks and unknown JSON', () => {
  for (const obj of [fixture(), { structuredContent: fixture() }, { result: { content: [{ type: 'text', text: JSON.stringify(fixture()) }] } }]) {
    const text = JSON.stringify(obj); assert.equal(inputProblem({ text }), null); assert.equal(parseText(text).graphs[0].nodes.length, 3);
  }
  for (const obj of [{}, { ...fixture(), reader_schema_version: 2 }, { ...fixture(), _truncated: true },
    { ...fixture(), _meta: { continuation_token: 'chunk' } }, { isError: true, structuredContent: fixture() },
    { ...fixture(), graphs: [{ name: 'G', nodes: [], node_count: 3 }] }]) {
    assert.ok(inputProblem({ text: JSON.stringify(obj) })); assert.throws(() => parseText(JSON.stringify(obj)));
  }
  const duplicate = fixture(); duplicate.graphs[0].nodes[2].node_id = id(2);
  assert.throws(() => parseText(JSON.stringify(duplicate)), /duplicate node_id/);
});
test('JSON files are native inputs unless they identify themselves as a saved session', async () => {
  const text = JSON.stringify(fixture()), file = fileInput('native.json', text);
  assert.deepEqual(file, { name: 'native.json', text });
  const engine = new BrowserReader(), result = await engine.ingest({ files: [file] });
  assert.equal(result.analysis.stats.nodes, 3);
  assert.match(engine.inspect({ id: result.id, node: id(2) }).text, /PrintString/);
  const saved = engine.download({ id: result.id, kind: 'session' });
  const session = fileInput(saved.name, saved.text); assert.ok(session.session);
  assert.equal((await engine.ingest({ files: [session] })).brief, result.brief);
});
test('native macro paths resolve to the correct supplied body and unresolved links stay visible', () => {
  const dump = fixture();
  dump.graphs[0].nodes.push({ node_id: id(4), node_class: 'K2Node_MacroInstance', macro_path: '/Game/Test.Test:Work', pins: [] });
  dump.graphs[0].node_count++;
  dump.graphs.push({ name: 'Work', path: '/Game/Test.Test:Work', nodes: [{ node_id: id(5), node_class: 'K2Node_Tunnel', pins: [] }] });
  let b = mergeBundles([parseText(JSON.stringify(dump))]);
  assert.equal(b.graphs[0].nodes[3].macro.graph_id, 's1:g2');
  delete dump.reader_schema_version;
  const p = dump.graphs[0].nodes[0].pins[0]; p.connected_to = [{ node_id: id(2), pin_name: 'absent-hidden-pin' }];
  b = parseText(JSON.stringify(dump));
  assert.ok(b.graphs[0].warnings.some(w => w.code === 'unresolved_native_link'));
});
test('native paired comparison detects a missing wire and missing clipboard evidence', () => {
  const dump = fixture(); dump.graphs[0].nodes = dump.graphs[0].nodes.slice(0, 1);
  dump.graphs[0].nodes[0].pins[0].connected_to = []; dump.graphs[0].node_count = 1; dump.graphs[0].connection_count = 0;
  dump.graphs[0].clipboard_text = `Begin Object Class=/Script/BlueprintGraph.K2Node_Event Name="Event_0"\n NodeGuid=${id(1)}\n CustomProperties Pin (PinId=${id(10)},PinName="then",Direction="EGPD_Output",PinType.PinCategory="exec")\nEnd Object`;
  assert.equal(compareNativeClipboard(JSON.stringify(dump)).equal, true);
  dump.graphs[0].nodes[0].pins[0].connected_to = [link(9, 90, 'execute')];
  assert.equal(compareNativeClipboard(JSON.stringify(dump)).equal, false);
  delete dump.graphs[0].clipboard_text;
  assert.throws(() => compareNativeClipboard(JSON.stringify(dump)), /Missing clipboard_text/);
});

test('FName None matches an omitted clipboard name and orphan warnings survive parity', () => {
  const dump = fixture(), g = dump.graphs[0];
  g.nodes = [g.nodes[0]]; g.node_count = 1; g.connection_count = 0;
  g.nodes[0].pins = [pin(10, 'execute', 'Input', [], { internal_name: 'None', is_orphaned: true })];
  g.clipboard_text = `Begin Object Class=/Script/BlueprintGraph.K2Node_Event Name="Event_0"\n NodeGuid=${id(1)}\n CustomProperties Pin (PinId=${id(10)},PinType.PinCategory="exec",bOrphanedPin=True)\nEnd Object`;
  const result = compareNativeClipboard(JSON.stringify(dump));
  assert.equal(result.equal, true);
  assert.ok(result.graphs[0].topology_warnings.some(w => w.code === 'orphaned_pin'));
  g.nodes[0].pins[0].is_orphaned = false;
  assert.equal(compareNativeClipboard(JSON.stringify(dump)).equal, false);
});

test('split pins retain their relationships and reject malformed lists at intake', async () => {
  const dump = fixture(), n = dump.graphs[0].nodes[1], p = n.pins[1];
  p.sub_pin_ids = [id(22)];
  n.pins[2].parent_pin_id = p.pin_id;
  const reader = new BrowserReader(), good = await reader.ingest({ text: JSON.stringify(dump) });
  const pins = reader.current.bundle.graphs[0].nodes[1].pins;
  assert.deepEqual(pins[1].sub_pins, [{ node: n.node_id, pin: id(22) }]);
  assert.deepEqual(pins[2].parent_pin, { node: n.node_id, pin: id(21) });
  for (const bad of [id(22), null, false, 0, {}, [null], [''], ['invalid-guid']]) {
    p.sub_pin_ids = bad;
    const text = JSON.stringify({ result: { structuredContent: dump } });
    const diagnostic = Array.isArray(bad) ? /sub_pin_ids entries must be a valid GUID/ : /sub_pin_ids must be an array/;
    assert.match(inputProblem({ text }), diagnostic);
    assert.throws(() => parseText(text), /Native graph JSON: .*sub_pin_ids/);
    await assert.rejects(reader.ingest({ text }), /sub_pin_ids/);
  }
  assert.equal(reader.get(good.id).brief, good.brief);
});

test('native optional fields reject wrong types before normalization', () => {
  const dump = fixture(), g = dump.graphs[0], n = g.nodes[0], p = n.pins[0];
  const endpoint = p.connected_to[0];
  for (const [target, keys, bad] of [
    [dump, ['compilation_status', 'package_dirty'], {}],
    [g, ['path', 'connection_count', 'child_graph_count', 'clipboard_text'], []],
    [n, ['node_title', 'function_name', 'function_owner', 'variable_name', 'variable_scope',
      'macro_path', 'comment', 'node_path'], {}],
    [n, ['x', 'y', 'is_pure'], '0'],
    [p, ['sub_type', 'sub_type_object', 'container', 'parent_pin_id', 'internal_name',
      'default_value', 'default_object', 'default_text'], 9],
    [p, ['is_const', 'is_reference', 'is_hidden', 'is_orphaned'], 'false'],
    [endpoint, ['pin_id', 'node_id'], 'invalid-guid'],
  ]) for (const key of keys) {
    const original = target[key];
    target[key] = bad;
    assert.throws(() => parseText(JSON.stringify(dump)), new RegExp('Native graph JSON: .*' + key), key);
    if (original === undefined) delete target[key]; else target[key] = original;
  }
  delete dump.reader_schema_version;
  for (const target of [p, endpoint]) {
    const original = target.pin_id;
    target.pin_id = {};
    assert.throws(() => parseText(JSON.stringify(dump)), /Native graph JSON: .*pin_id/);
    target.pin_id = original;
  }
});

test('malformed MCP content produces a validation diagnostic', () => {
  for (const content of [[null], [null, { type: 'text', text: JSON.stringify(fixture()) }],
    [{ type: 'text', text: {} }], [{ type: 'text', text: 'incomplete JSON' }]]) {
    assert.throws(() => parseText(JSON.stringify({ result: { content } })), /Native graph JSON: .*content/i);
  }
});

test('parity needs independent clipboard syntax and reports empty-graph discrepancies', () => {
  const dump = fixture(), g = dump.graphs[0];
  g.clipboard_text = JSON.stringify(dump);
  assert.throws(() => compareNativeClipboard(JSON.stringify(dump)), /clipboard text/i);
  Object.assign(g, { nodes: [], node_count: 0, clipboard_text: '' });
  assert.equal(compareNativeClipboard(JSON.stringify(dump)).equal, false);
  g.connection_count = 0;
  assert.equal(compareNativeClipboard(JSON.stringify(dump)).equal, true);
});

test('legacy endpoint names containing separators stay distinct in flow and analysis', () => {
  const data = (pin_id, direction, connected_to = []) => ({ pin_id, name: pin_id, type: 'float', direction, connected_to });
  const nodes = [
    { node_id: 'Source', node_class: 'K2Node_VariableGet', variable_name: 'Speed',
      pins: [data('Out', 'Output', [{ node_id: 'A/B', pin_name: 'C' }])] },
    { node_id: 'A/B', node_class: 'K2Node_CallFunction', pins: [data('C', 'Input', [{ node_id: 'Source', pin_name: 'Out' }])] },
    { node_id: 'A', node_class: 'K2Node_CallFunction', pins: [data('B/C', 'Input')] },
  ];
  const bundle = parseText(JSON.stringify({ blueprint_path: 'BP', graphs: [{ name: 'Test', nodes }] }));
  assert.match(flow(bundle), /\[A\] K2Node_CallFunction\(B\/C=<unset>\)/);
  nodes[0].node_class = 'K2Node_Event';
  for (const n of nodes) for (const p of n.pins) p.type = 'exec';
  const analysis = analyze(parseText(JSON.stringify({ blueprint_path: 'BP', graphs: [{ name: 'Test', nodes }] })));
  assert.deepEqual(analysis.findings.find(f => f.rule === 'unconnected_execution')?.nodes, ['A']);
});

test('version 1 resolves equivalent GUID spellings while preserving the original IDs', () => {
  const dump = fixture(), g = dump.graphs[0], n = g.nodes[0], p = n.pins[0];
  const format = s => s.toLowerCase().replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
  n.node_id = format(n.node_id);
  p.pin_id = format(p.pin_id);
  const graph = parseText(JSON.stringify(dump)).graphs[0];
  assert.deepEqual(graph.warnings, []);
  assert.deepEqual(graph.edges[0].from, { node: n.node_id, pin: p.pin_id });
  n.pins.push({ ...p, pin_id: id(10) });
  assert.throws(() => parseText(JSON.stringify(dump)), /duplicate pin/);
  n.pins.pop();
  g.nodes[1].node_id = id(1);
  assert.throws(() => parseText(JSON.stringify(dump)), /duplicate node_id/);
});

test('malformed GUID separators cannot create a reciprocal wire', () => {
  const dump = fixture(), nodes = dump.graphs[0].nodes;
  for (const n of nodes) for (const p of n.pins) for (const link of p.connected_to) {
    link.node_id = '--' + link.node_id;
    link.pin_id += '-';
  }
  const text = JSON.stringify(dump);
  assert.throws(() => parseText(text), /connected_to.*node_id/);
  assert.match(inputProblem({ text }), /connected_to.*node_id/);
  const split = fixture();
  split.graphs[0].nodes[1].pins[1].sub_pin_ids = [id(22) + '-'];
  assert.throws(() => parseText(JSON.stringify(split)), /sub_pin_ids/);
});

test('nested native relative macros resolve only against the calling graph owner', () => {
  const dump = fixture();
  const call = path => ({ node_id: id(1), node_class: 'K2Node_MacroInstance', macro_path: path, pins: [] });
  dump.graphs = [
    { name: 'Root', path: '/Game/Test.Test:Root', nodes: [call('First')] },
    { name: 'First', path: '/Game/Test.Test:First', nodes: [call('Second')] },
    { name: 'Second', path: '/Game/Test.Test:Second', nodes: [call('First')] },
    { name: 'Second', path: '/Game/Other.Other:Second', nodes: [] },
  ];
  const { graphs } = mergeBundles([parseText(JSON.stringify(dump))]);
  assert.deepEqual(graphs.slice(0, 3).map(g => g.nodes[0].macro.graph_id), ['s1:g2', 's1:g3', 's1:g2']);
});

for (const defect of ['missing child', 'missing parent', 'one-sided child', 'one-sided parent', 'duplicate', 'cycle']) {
  test('split pin defects preserve raw references and warn on ' + defect, () => {
    const dump = fixture(), [, parent, child] = dump.graphs[0].nodes[1].pins;
    parent.sub_pin_ids = [child.pin_id];
    child.parent_pin_id = parent.pin_id;
    if (defect === 'missing child') { parent.sub_pin_ids = [id(99)]; delete child.parent_pin_id; }
    if (defect === 'missing parent') { child.parent_pin_id = id(99); delete parent.sub_pin_ids; }
    if (defect === 'one-sided child') delete child.parent_pin_id;
    if (defect === 'one-sided parent') delete parent.sub_pin_ids;
    if (defect === 'duplicate') parent.sub_pin_ids.push(child.pin_id);
    if (defect === 'cycle') { child.sub_pin_ids = [parent.pin_id]; parent.parent_pin_id = child.pin_id; }
    const g = parseText(JSON.stringify(dump)).graphs[0];
    const reasons = { 'missing child': 'missing child', 'missing parent': 'missing or inconsistent parent',
      'one-sided child': 'inconsistent child', 'one-sided parent': 'missing or inconsistent parent',
      duplicate: 'duplicate child', cycle: 'cycle' };
    assert.deepEqual(g.warnings.filter(w => w.code === 'invalid_split_pin').map(w => w.reason), [reasons[defect]]);
    assert.equal(g.edges.length, 2);
    assert.deepEqual(g.nodes[1].pins[1].sub_pins.map(p => p.pin), parent.sub_pin_ids ?? []);
    assert.equal(g.nodes[1].pins[2].parent_pin?.pin, child.parent_pin_id);
  });
}

test('legacy wire IDs cannot match an undeclared local substitute', () => {
  const sink = { name: 'Actual', type: 'float', direction: 'Input' };
  const link = { node_id: 'Sink', pin_name: 'Missing', pin_id: JSON.stringify(['Input', 'Actual']) };
  const source = { name: 'Output', type: 'float', direction: 'Output', connected_to: [link] };
  const dump = { blueprint_path: 'BP', graphs: [{ name: 'Graph', nodes: [
    { node_id: 'Source', node_class: 'K2Node_Knot', pins: [source] },
    { node_id: 'Sink', node_class: 'K2Node_Knot', pins: [sink] },
  ] }] };
  const read = () => parseText(JSON.stringify(dump)).graphs[0];
  assert.deepEqual(read().edges, []);
  assert.ok(read().warnings.some(w => w.code === 'unresolved_native_link'));
  sink.pin_id = link.pin_id;
  link.pin_name = sink.name;
  assert.equal(read().edges.length, 1);
});

test('duplicate wire declarations stay visible after GUID normalization', () => {
  const dump = fixture(), [a, b] = dump.graphs[0].nodes;
  for (const p of [a.pins[0], b.pins[0]]) {
    const [link] = p.connected_to;
    p.connected_to.push({ ...link, pin_id: link.pin_id.toLowerCase() });
  }
  for (let i = 0; i < 2; i++) {
    dump.graphs[0].nodes.reverse();
    const g = parseText(JSON.stringify(dump)).graphs[0];
    assert.equal(g.edges.length, 2);
    assert.ok(g.edges.every(e => e.reciprocal));
    assert.equal(g.warnings.filter(w => w.code === 'duplicate_link').length, 2);
  }
});
