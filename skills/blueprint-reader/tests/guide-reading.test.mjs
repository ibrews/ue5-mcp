import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseDocument, DomUtils } from 'htmlparser2';
import { steps, buildPrompt } from '../web/guide/content.mjs';

const read = name => readFile(new URL('../web/guide/' + name, import.meta.url), 'utf8');
const evidence = JSON.parse(await read('evidence.json'));
const doc = parseDocument(await read('index.html'));
const text = node => DomUtils.textContent(node).replace(/\s+/g, ' ').trim();
const byId = id => DomUtils.getElementById(id, doc.children);
const all = (node, key) => DomUtils.findAll(n => key in n.attribs, node.children);

test('visible pin labels identify the same endpoints as the exported names', () => {
  const cards = all(doc, 'data-node');
  const names = { ReturnValue: 'Return Value', self: 'Target (self)' };
  for (const card of cards) {
    const node = evidence.nodes[card.attribs['data-node']];
    for (const socket of all(card, 'data-pin')) {
      const key = socket.attribs['data-pin'];
      const pin = node.pins.find(p => node.id + '.' + p.name === key);
      assert.ok(pin, key + ' belongs to a different node or is missing');
      const label = pin.direction === 'output' ? socket.prev : socket.next;
      assert.equal(text(label), names[pin.name] ?? pin.name, key);
      assert.equal((socket.parent.attribs.class ?? socket.parent.parent.attribs.class).includes('exec'), pin.type === 'exec', key);
    }
  }
  const order = evidence.nodes[2].pins.find(p => p.name === 'ZOrder').default_value;
  assert.equal(text(DomUtils.getElementsByClassName('node-value', cards[2].children)[0]), 'ZOrder default · ' + order);
  assert.match(text(byId('legend')), /Exec · call order\s*Data · widget reference/);
});

test('the opening explains the diagram and gives a route when the SVG is hidden', () => {
  assert.match(text(doc), /Blueprint is a visual program/);
  assert.match(steps[0].text, /viewport is the game screen/i);
  assert.match(steps[0].takeaway, /Follow a wire/);
  assert.match(steps[0].takeaway, /EXEC.*DATA/);
  assert.match(steps[1].takeaway, /reference.*points to/i);
  assert.match(steps[2].text, /variable.*Hired/);
  assert.match(steps[3].takeaway, /UI_HIRED_C/);
  assert.match(steps[4].text, /HandleScriptFunction/);
  assert.match(text(byId('diagram-note')), /Node\.Pin/);
});

test('the loop warning describes the missing definition and the prompt qualifies defaults', () => {
  const note = text(byId('static-note'));
  assert.match(note, /one call to ForEachLoop/);
  assert.match(note, /definition/);
  assert.doesNotMatch(note, /steps inside/);
  const prompt = buildPrompt(evidence);
  assert.match(prompt, /\.Class default = \/Game\/Misc\/UI_HIRED\.UI_HIRED_C/);
  assert.match(prompt, /snapshot dated/);
  assert.doesNotMatch(prompt, /snapshot verified/);
});

// Regression anchors from the reviewed excerpt. Only a full-source comparison
// can establish the origin of these IDs. Update deliberately on a refresh.
test('retained wire IDs and brief counts agree with the reviewed example', () => {
  assert.deepEqual(evidence.edges.map(e => [e.from.pin, e.to.pin]), [
    ['C353A2784B762D13D80CADAAF986E29C', '58BAD57A4359C4E9B629FF9DC0EB35AC'],
    ['A248460146BF74C3809312A28F49A57D', '6F6C62C74401B94DAFF6C99C093C309E'],
    ['F0276FC442BDD111527F90A4B228C344', 'D754963444E981B09839B8AD3D82B1D2'],
    ['0889546F45C4E55C9AF73F8C0A4654BA', 'C42AE84A433C94B523DDE99F353EE6AF'],
  ]);
  const { graphs, nodes, pins, exec_edges, data_edges, warnings } = evidence.stats;
  assert.deepEqual([graphs, nodes, pins, exec_edges, data_edges, warnings], [1, 30, 107, 18, 20, 1]);
  assert.ok(evidence.brief.includes([graphs+' graphs', nodes+' nodes', pins+' pins', (exec_edges+data_edges)+' wires', warnings+' warnings'].join(' | ')));
  assert.ok(evidence.brief.includes(evidence.source.sha256));
  assert.ok(evidence.brief.includes(evidence.graph.id + ' ' + evidence.graph.name));
});
