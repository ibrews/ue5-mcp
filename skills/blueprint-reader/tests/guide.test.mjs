import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildPrompt, steps } from '../web/guide/content.mjs';
import { makeSnapshot, NODE_IDS, SOURCE_SHA256, SOURCE_URL } from '../web/guide/snapshot.mjs';
import { parseText, mergeBundles } from '../scripts/parser.mjs';

const evidence = JSON.parse(await readFile(new URL('../web/guide/evidence.json', import.meta.url), 'utf8'));

test('guide evidence retains distinct execution and object-reference connections with resolvable endpoints', () => {
  assert.equal(evidence.source.sha256, SOURCE_SHA256);
  assert.equal(evidence.nodes.length, 3);
  assert.equal(evidence.stats.nodes, 30);
  assert.equal(evidence.edges.filter(e => e.kind === 'exec').length, 2);
  assert.equal(evidence.edges.filter(e => e.kind === 'data').length, 2);
  for (const edge of evidence.edges) {
    const pins = ['from', 'to'].map(end => evidence.nodes.find(n => n.id === edge[end].node)?.pins.find(p => p.id === edge[end].pin));
    assert.ok(pins.every(Boolean));
    assert.equal(pins[0].direction, 'output');
    assert.equal(pins[1].direction, 'input');
    assert.equal(edge.from.name, pins[0].name);
    assert.equal(edge.to.name, pins[1].name);
    assert.equal(edge.kind === 'exec', pins[0].type === 'exec');
    assert.equal(pins[0].type, pins[1].type);
  }
  const widget = evidence.nodes[0];
  assert.equal(widget.pins.find(p => p.name === 'Class').default_object, '/Game/Misc/UI_HIRED.UI_HIRED_C');
  assert.equal(evidence.edges.find(e => e.to.name === 'self').from.name, 'Output_Get');
  assert.ok(!JSON.stringify(evidence).includes('Begin Object'));
  assert.ok(evidence.nodes.every(n => !('raw' in n) && !('properties' in n)));
});

test('guided steps select real evidence and copied prompt preserves scope and unknowns', () => {
  assert.equal(steps.length, 5);
  for (const step of steps) if (step.node) assert.ok(evidence.nodes.some(n => n.id === step.node));
  const prompt = buildPrompt(evidence);
  assert.ok(prompt.includes(evidence.brief));
  for (const edge of evidence.edges) assert.ok(prompt.includes(`${edge.from.node}.${edge.from.name} → ${edge.to.node}.${edge.to.name}`));
  assert.match(prompt, /Only 3 of 30 nodes/);
  assert.match(prompt, /Do not claim a bug or runtime outcome/);
  assert.match(prompt, /ForEachLoop/);
  assert.match(prompt, /concrete Unreal test/);
  assert.match(prompt, /Nicola/);
});

test('snapshot generation rejects a changed or unrelated source before parsing', () => {
  assert.throws(() => makeSnapshot('Begin Object unrelated'), /Public example changed/);
});


const page = await readFile(new URL('../web/guide/index.html', import.meta.url), 'utf8');
const endpoint = end => end.node + '.' + end.name;

test('diagram sockets, reader link and source attribution resolve to the pinned example', async () => {
  const pins = [...page.matchAll(/data-pin="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(pins.sort(), evidence.edges.flatMap(e => [endpoint(e.from), endpoint(e.to)]).sort());
  assert.deepEqual(steps.filter(s => s.node).map(s => s.node), NODE_IDS);
  assert.deepEqual(evidence.nodes.map(n => n.id), NODE_IDS);
  assert.equal(evidence.source.url, SOURCE_URL);
  for (const match of page.matchAll(/href="(https:\/\/blueprintue.com[^"]+)"/g)) assert.equal(match[1], SOURCE_URL);
  assert.ok(page.includes('href="' + SOURCE_URL + '"'));
  assert.ok(page.includes(evidence.source.title + ' by ' + evidence.source.author));
  const reader = await readFile(new URL('../web/app.mjs', import.meta.url), 'utf8');
  assert.ok(page.includes('../?example=dialogue') && reader.includes("get('example') === 'dialogue'") && reader.includes(SOURCE_URL));
  assert.match(steps[1].text, /ReturnValue/);
  assert.match(steps[2].text, /Output_Get/);
  assert.match(steps[3].text, /self/);
  assert.doesNotMatch(page + steps.map(s => s.title).join(' '), /Which widget reaches|its place on screen/);
});

test('each readable node owns the correct pins, defaults and lesson', () => {
  const cards = [...page.matchAll(/data-node="(\d+)"[^>]*>([\s\S]*?)<\/button/g)];
  assert.equal(cards.length, evidence.nodes.length);
  for (const [, index, card] of cards) {
    const node = evidence.nodes[index];
    assert.equal(steps[Number(index) + 1].node, node.id);
    for (const [, socket] of card.matchAll(/data-pin="([^"]+)"/g)) {
      assert.ok(node.pins.some(p => node.id + '.' + p.name === socket), socket);
    }
  }
  const [create, store, display] = evidence.nodes;
  const widget = create.pins.find(p => p.name === 'Class').default_object.split('.').at(-1);
  assert.ok(cards[0][2].includes(widget) && steps[1].text.includes(widget));
  assert.ok(cards[1][2].includes('Set ' + store.title));
  assert.ok(steps[2].text.includes(store.title));
  assert.ok(steps[3].text.includes(display.title));
  assert.ok(cards[2][2].includes('Target') && cards[2][2].includes('self'));
  const order = display.pins.find(p => p.name === 'ZOrder').default_value;
  assert.ok(cards[2][2].includes('ZOrder default · ' + order + '</span>'));
  assert.ok(steps[3].text.includes('ZOrder has a default of ' + order));
  assert.equal(evidence.dependencies.length, 1);
  assert.equal(evidence.dependencies[0].calls, 1);
  assert.ok(page.includes(evidence.dependencies[0].path.split(':').at(-1)));
  assert.ok(page.includes('>' + evidence.nodes.length + '</b>nodes'));
  assert.ok(page.includes(evidence.edges.length + ' wires in this view'));
  assert.ok(page.includes(evidence.verified));
  for (const [, key, count] of page.matchAll(/data-stat="(\w+)">(\d+)/g)) assert.equal(Number(count), evidence.stats[key]);
});

test('prompt takes both defaults from the same pins as the evidence panel', () => {
  const changed = structuredClone(evidence);
  changed.nodes[0].pins.find(p => p.name === 'Class').default_object = '/Game/Test.Test_C';
  changed.nodes[2].pins.find(p => p.name === 'ZOrder').default_value = '17';
  const prompt = buildPrompt(changed);
  assert.match(prompt, /Class default = \/Game\/Test.Test_C/);
  assert.match(prompt, /ZOrder defaults to 17/);
  assert.doesNotMatch(prompt, /UI_HIRED_C/);
});

// The full public export stays outside the repo. Re-encode only retained pin
// facts as a minimal clipboard fixture. Assume reciprocal links within the slice.
test('production parser resolves the four taught links from the retained pin IDs', () => {
  const text = evidence.nodes.map(node => {
    const lines = ['Begin Object Class=' + node.class + ' Name="' + node.id + '"'];
    if (node.id === NODE_IDS[2]) lines.push('   FunctionReference=(MemberName="AddToViewport")');
    if (node.id === NODE_IDS[1]) lines.push('   VariableReference=(MemberName="Hired")');
    for (const pin of node.pins) {
      const attrs = ['PinId=' + pin.id, 'PinName="' + pin.name + '"', 'PinType.PinCategory="' + pin.type + '"'];
      if (pin.direction === 'output') attrs.push('Direction="EGPD_Output"');
      if (pin.default_object) attrs.push('DefaultObject="' + pin.default_object + '"');
      if (pin.default_value != null) attrs.push('DefaultValue="' + pin.default_value + '"');
      for (const edge of evidence.edges) {
        const other = edge.from.pin === pin.id ? edge.to : edge.to.pin === pin.id ? edge.from : null;
        if (other) attrs.push('LinkedTo=(' + other.node + ' ' + other.pin + ',)');
      }
      lines.push('   CustomProperties Pin (' + attrs.join(',') + ',)');
    }
    return [...lines, 'End Object'].join('\n');
  }).join('\n');
  const graph = mergeBundles([parseText(text, { id: 's1', kind: 'paste', name: 'Guide pins' })]).graphs[0];
  assert.deepEqual(graph.warnings, []);
  for (const [i, node] of graph.nodes.entries()) {
    assert.equal(node.title, evidence.nodes[i].title);
    assert.deepEqual(node.pins.map(p => [p.id, p.name, p.direction, p.type.category, p.default_object, p.default_value]),
      evidence.nodes[i].pins.map(p => [p.id, p.name, p.direction, p.type, p.default_object ?? null, p.default_value ?? null]));
  }
  const name = end => graph.nodes.find(n => n.id === end.node).pins.find(p => p.id === end.pin).name;
  const [create, store, display] = NODE_IDS;
  assert.deepEqual(graph.edges.map(e => [e.kind, e.from.node, name(e.from), e.to.node, name(e.to)]), [
    ['exec', create, 'then', store, 'execute'],
    ['data', create, 'ReturnValue', store, 'Hired'],
    ['exec', store, 'then', display, 'execute'],
    ['data', store, 'Output_Get', display, 'self'],
  ]);
});

test('guide can start from a local file with no module loader or network', async () => {
  assert.doesNotMatch(page.match(/<script [^>]+>/g).join(' '), /type="module"/);
  const { buildGuide } = await import('../web/guide/build.mjs');
  const { mkdtemp, rm, stat } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'guide-'));
  try {
    await buildGuide(dir);
    const html = await readFile(join(dir, 'index.html'), 'utf8');
    const data = JSON.parse(html.match(/<script id="guide-data" type="application\/json">([\s\S]*?)<\/script>/)[1]);
    assert.deepEqual(data.evidence, evidence);
    assert.equal(data.prompt, buildPrompt(evidence));
    assert.deepEqual(data.steps, steps);
    assert.match(html, /connect-src 'none'/);
    for (const [, asset] of html.matchAll(/(?:src|href)="(\.\/[^"]+)"/g)) {
      assert.ok((await stat(join(dir, asset))).size > 0, asset);
    }
    // The original trailer assets have .png names but contain JPEG data.
    const images = [...html.matchAll(/src="\.\/(graph-[^"]+)"/g)].map(match => match[1]);
    assert.equal(images.length, 2);
    for (const file of images) {
      const bytes = await readFile(join(dir, file));
      assert.equal(bytes.subarray(0, 3).toString('hex'), 'ffd8ff');
      assert.ok(file.endsWith('.jpg'), file + ' contains JPEG data');
    }
    assert.ok(html.includes('href="./graph-ui-chain.jpg"'));
    const app = await readFile(join(dir, 'guide.js'), 'utf8');
    assert.doesNotMatch(app, /^\s*import\b|\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(/m);
    for (const [, id] of app.matchAll(/\$\('([^']+)'\)/g)) assert.ok(html.includes('id="' + id + '"'), id);
  } finally {
    await rm(dir, { recursive: true });
  }
});
