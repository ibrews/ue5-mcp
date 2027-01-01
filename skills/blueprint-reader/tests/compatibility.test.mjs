import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseText, mergeBundles, extractBlocks, rawNodeFields, connectGraph } from '../scripts/parser.mjs';
import { analyze } from '../scripts/analysis.mjs';
import { inputProblem } from '../assets/source-input.js';

const hex = n => n.toString(16).toUpperCase().padStart(32, '0');
const words = id => id.match(/.{8}/g).join('-').toLowerCase();
const pin = (n, direction) => ({ name: 'P', type: 'float', direction, pin_id: hex(n) });
function pair() {
  const output = pin(10, 'Output'), input = pin(11, 'Input');
  output.connected_to = [{ node_id: hex(13), pin_id: input.pin_id }];
  input.connected_to = [{ node_id: hex(12), pin_id: output.pin_id }];
  return { reader_schema_version: 1, blueprint_path: '/Game/A.A', graphs: [
    { name: 'Main', nodes: [
      { node_id: hex(12), node_class: 'K2Node_Knot', pins: [output] },
      { node_id: hex(13), node_class: 'K2Node_Knot', pins: [input] }
    ] }
  ] };
}

test('four-word GUIDs retain their spelling and match compact wire and split references', () => {
  const doc = pair(), [a, b] = doc.graphs[0].nodes;
  a.node_id = words(a.node_id);
  a.pins[0].pin_id = words(hex(10));
  a.pins[0].connected_to[0].node_id = words(b.node_id);
  a.pins[0].connected_to[0].pin_id = words(hex(11));
  a.pins[0].parent_pin_id = words(hex(15));
  a.pins.push({ ...pin(15, 'Output'), sub_pin_ids: [hex(10)] });
  const text = JSON.stringify(doc);
  assert.equal(inputProblem({ text }), null);
  const g = parseText(text).graphs[0];
  assert.deepEqual(g.warnings, []);
  assert.deepEqual(g.edges, [{ from: { node: a.node_id, pin: words(hex(10)) },
    to: { node: b.node_id, pin: hex(11) }, kind: 'data', reciprocal: true }]);
  assert.equal(g.nodes[0].pins[1].sub_pins[0].pin, words(hex(10)));
  b.node_id = hex(12);
  assert.throws(() => parseText(JSON.stringify(doc)), /duplicate node_id/);
});

test('GUID separators must follow one supported layout at every native reference', () => {
  for (const invalid of [words(hex(0)), words(hex(10)).replace('-', '--'), hex(10) + '-',
    hex(10).slice(0, 16) + '-' + hex(10).slice(16)]) {
    const doc = pair(), p = doc.graphs[0].nodes[0].pins[0];
    for (const [object, key, value] of [[p, 'parent_pin_id', invalid], [p, 'sub_pin_ids', [invalid]],
      [p.connected_to[0], 'pin_id', invalid], [p.connected_to[0], 'node_id', invalid]]) {
      const saved = object[key];
      object[key] = value;
      assert.throws(() => parseText(JSON.stringify(doc)), new RegExp(key));
      object[key] = saved;
    }
  }
});

function nativeMacro(owner, body, source) {
  const node = { node_id: hex(1), node_class: body ? 'K2Node_Tunnel' : 'K2Node_MacroInstance',
    ...(body ? {} : { macro_path: 'Work' }), pins: [] };
  const doc = { reader_schema_version: 1, blueprint_path: owner,
    graphs: [{ name: body ? 'Work' : 'Main', nodes: [node] }] };
  return parseText(JSON.stringify(doc), { id: source });
}

test('a pathless native macro with a different known owner is not a heading-only match', () => {
  const call = () => nativeMacro('/Game/A.A', false, 'a');
  const other = nativeMacro('/Game/B.B', true, 'b');
  const local = nativeMacro('/Game/A.A', true, 'c');
  const missing = mergeBundles([call(), other]).graphs[0];
  assert.equal(missing.nodes[0].macro.graph_id, null);
  assert.ok(missing.warnings.some(w => w.code === 'external_macro'));
  const supplied = mergeBundles([call(), other, local]).graphs[0];
  assert.equal(supplied.nodes[0].macro.graph_id, 'c:g1');
});

test('unresolved native calls with identical relative names retain distinct owners', () => {
  const bundle = mergeBundles([nativeMacro('/Game/A.A', false, 'a'), nativeMacro('/Game/B.B', false, 'b')]);
  assert.deepEqual(analyze(bundle).dependencies.map(d => [d.blueprint, d.path, d.calls]),
    [['/Game/A.A', 'Work', 1], ['/Game/B.B', 'Work', 1]]);
});

const header = 'Begin Object Class=/Script/BlueprintGraph.K2Node_Event Name="Real"';
test('wrapper-like text in a quoted comment does not disable readiness', () => {
  const lines = [header, ' NodeComment="start', 'BPGraph(GraphName=Fake)', 'End Object',
    'Begin Object', 'finish"', 'End Object'];
  const text = lines.join('\r\n');
  assert.equal(extractBlocks(text).blocks[0].raw, lines.join('\n'));
  assert.equal(inputProblem({ text }), null);
  assert.equal(inputProblem({ text: 'BPGraph(GraphName="Outer",NodesString=' + JSON.stringify(text) + ')' }), null);
  assert.ok(inputProblem({ text: 'BPGraph(GraphName="Broken")\n' + text }));
});

test('wrapper objects count toward the same document limit as plain blocks', () => {
  const object = header + '\nEnd Object\n';
  const wrapper = 'BPGraph(GraphName="Batch",NodesString=' + JSON.stringify(object.repeat(10001)) + ')';
  assert.throws(() => extractBlocks(wrapper + '\n' + wrapper), /20,000/);
});

test('wrapper field delimiters inside quoted values do not terminate a function early', () => {
  const text = header + '\n NodeComment="a)\nb"\nEnd Object';
  const raw = JSON.stringify(text).replaceAll('\\n', '\n');
  const wrapper = 'BPGraph(GraphName="Real",NodesString=' + raw + ')';
  assert.deepEqual(extractBlocks(wrapper).blocks.map(b => b.raw), [text]);
  assert.equal(inputProblem({ text: wrapper }), null);
});

test('quoted lines cannot overwrite a raw pin default or forge raw metadata', () => {
  const comment = '"start\nFunctionReference=(MemberName=Fake)\n CustomProperties Pin (PinId=' + hex(1) +
    ',DefaultValue=999,)\nfinish"';
  const raw = [header, ' CustomProperties Pin (PinId=' + hex(1) + ',DefaultValue="42",)',
    ' NodeComment=' + comment, ' NodePosX=10', 'End Object'].join('\n');
  const { rawPins, properties } = rawNodeFields(raw);
  assert.equal(rawPins.get(hex(1)).DefaultValue, '"42"');
  assert.equal(properties.FunctionReference, undefined);
  assert.equal(properties.NodeComment, comment);
  assert.equal(properties.NodePosX, '10');
});

test('legacy split references cannot silently match generated pin identities', () => {
  const substitute = JSON.stringify(['Input', 'X']);
  const parent = { ...pin(1, 'Input'), sub_pin_ids: [substitute] };
  const child = { name: 'X', direction: 'Input', type: 'float', parent_pin_id: parent.pin_id };
  const doc = { blueprint_path: 'BP', graphs: [{ name: 'Main', nodes: [
    { node_id: 'N', node_class: 'K2Node_CallFunction', pins: [parent, child] }
  ] }] };
  const read = () => parseText(JSON.stringify(doc)).graphs[0];
  assert.ok(read().warnings.some(w => w.code === 'invalid_split_pin'));
  child.pin_id = substitute;
  assert.deepEqual(read().warnings, []);
  delete parent.pin_id;
  child.parent_pin_id = JSON.stringify(['Input', 'P']);
  assert.ok(read().warnings.some(w => w.code === 'invalid_split_pin'));
});

test('a measurement in a heading cannot change the meaning of quoted node text', () => {
  const raw = [header, ' NodeComment="Layout for the prototype."', 'End Object'].join('\n');
  const text = '# 12" monitor\n' + raw;
  assert.equal(inputProblem({ text }), null);
  assert.equal(extractBlocks(raw).blocks[0].raw, raw);
  assert.equal(extractBlocks(text).blocks[0].raw, raw);
  assert.equal(extractBlocks(text).blocks[0].label, '12" monitor');
  assert.throws(() => extractBlocks(text.replace('NodeComment=', 'NodeComment=' + '('.repeat(129))), /Nesting exceeds/);
});

test('clipboard split GUIDs compare without case, stay local, and keep their original spelling', () => {
  const node = 'K2Node_CallFunction_0', other = 'K2Node_CallFunction_1';
  const a = hex(10), b = hex(11), absent = hex(12);
  const makePin = id => ({ id, links: [], parent_pin: null, sub_pins: [] });
  const makeNode = (id, pins) => ({ id, class: 'K2Node_CallFunction', source: { line: 1 }, pins });
  const parent = makePin(a), child = makePin(b);
  const read = () => connectGraph({ warnings: [], nodes: [
    makeNode(node, [parent, child]), makeNode(other, [makePin(absent)])
  ] });
  parent.sub_pins = [{ node, pin: b.toLowerCase() }];
  child.parent_pin = { node, pin: a.toLowerCase() };
  assert.deepEqual(read().warnings, []);
  assert.equal(parent.sub_pins[0].pin, b.toLowerCase());
  assert.equal(child.parent_pin.pin, a.toLowerCase());
  parent.sub_pins.push({ node, pin: b });
  assert.deepEqual(read().warnings.map(w => w.reason), ['duplicate child']);
  child.parent_pin = null;
  parent.sub_pins = [{ node, pin: absent }];
  assert.deepEqual(read().warnings, [{ code: 'invalid_split_pin', node, pin: a,
    target: { node, pin: absent }, reason: 'missing child' }]);
});

test('legacy split IDs remain exact even when they look like GUIDs', () => {
  const a = hex(10), b = hex(11);
  const doc = { blueprint_path: 'BP', graphs: [{ name: 'G', nodes: [
    { node_id: 'N', node_class: 'K2Node_Knot', pins: [
      { ...pin(10, 'Input'), sub_pin_ids: [b.toLowerCase()] },
      { ...pin(11, 'Input'), parent_pin_id: a }
    ] }
  ] }] };
  assert.deepEqual(parseText(JSON.stringify(doc)).graphs[0].warnings.map(w => w.reason),
    ['missing child', 'missing or inconsistent parent']);
});

test('strict CLI returns 2 for an isolated missing child and 0 after repair', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'blueprint-split-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'split.json');
  const parent = { ...pin(10, 'Input'), sub_pin_ids: [hex(11)] };
  const pins = [parent];
  const doc = { reader_schema_version: 1, blueprint_path: 'BP', graphs: [
    { name: 'G', nodes: [{ node_id: hex(1), node_class: 'K2Node_Knot', pins }] }
  ] };
  async function run(strict) {
    await writeFile(file, JSON.stringify(doc));
    const cli = new Worker(new URL('../scripts/read-blueprint.mjs', import.meta.url), {
      argv: [file, '--format', 'json', ...(strict ? ['--strict'] : [])], stdout: true
    });
    let output = '';
    cli.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
    const [status] = await once(cli, 'exit');
    const graph = JSON.parse(output).graphs[0];
    assert.deepEqual(graph.edges, []);
    assert.deepEqual(graph.nodes[0].pins[0].sub_pins, [{ node: hex(1), pin: hex(11) }]);
    return { status, warnings: graph.warnings };
  }
  const warnings = [{ code: 'invalid_split_pin', node: hex(1), pin: hex(10),
    target: { node: hex(1), pin: hex(11) }, reason: 'missing child' }];
  assert.deepEqual(await run(false), { status: 0, warnings });
  assert.deepEqual(await run(true), { status: 2, warnings });
  pins.push({ ...pin(11, 'Input'), parent_pin_id: hex(10) });
  assert.deepEqual(await run(true), { status: 0, warnings: [] });
});
