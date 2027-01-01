import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DomUtils, parseDocument } from 'htmlparser2';
import { buildGuide } from '../web/guide/build.mjs';

// Execute the shipped controller. Supply only the DOM/event boundary it uses.
// No layout, browser key activation or real clipboard access.
async function openGuide(t) {
  const dir = await mkdtemp(join(tmpdir(), 'controls-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await buildGuide(dir);
  const parsed = parseDocument(await readFile(join(dir, 'index.html'), 'utf8'));
  const elements = [];
  const preview = {};
  class Element {
    constructor(tag, attrs = {}) {
      this.tag = tag;
      this.attrs = attrs;
      this.listeners = {};
      this.children = [];
      this.dataset = {};
      for (const [key, value] of Object.entries(attrs)) {
        if (key.startsWith('data-')) this.dataset[key.slice(5)] = value;
      }
      this.classList = { toggle() {} };
      this.className = attrs.class;
      elements.push(this);
    }
    setAttribute(k, v) { this.attrs[k] = v; if (k === 'class') this.className = v; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    fire(name = 'click', key) { return this.listeners[name]({ key, preventDefault() {} }); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    focus() { document.activeElement = this; }
    getBoundingClientRect() { return { width: 0 }; }
    scrollIntoView() {}
    closest(selector) { assert.equal(selector, 'details'); return preview; }
    select() { this.selected = true; }
  }
  for (const node of DomUtils.findAll(() => true, parsed.children)) {
    new Element(node.name, node.attribs).textContent = DomUtils.textContent(node);
  }
  const all = selector => elements.filter(el => {
    if (selector.startsWith('.')) return el.className?.split(' ').includes(selector.slice(1));
    return Object.keys(el.dataset).some(key => selector === '[data-' + key + ']' ||
      selector === '[data-' + key + '="' + el.dataset[key] + '"]');
  });
  const id = key => elements.find(el => el.attrs.id === key);
  const document = {
    getElementById: id, querySelectorAll: all, querySelector: q => all(q)[0],
    createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag),
    createTextNode: text => text,
  };
  const navigator = {};
  runInNewContext(await readFile(join(dir, 'guide.js'), 'utf8'), {
    document, navigator, location: { protocol: 'file:' },
    ResizeObserver: class { observe() {} }, requestAnimationFrame: fn => fn(),
  });
  return { all, id, document, navigator, preview, ...JSON.parse(id('guide-data').textContent) };
}

test('each wire button opens its own pin, node and lesson in the offline guide', async t => {
  const { all, id, document, evidence, steps } = await openGuide(t);
  const ends = evidence.edges.flatMap(edge => [edge.from, edge.to]);
  const buttons = all('.pin-link');
  assert.equal(buttons.length, ends.length);
  for (const [i, end] of ends.entries()) {
    const node = evidence.nodes.find(n => n.id === end.node);
    const pin = node.pins.find(p => p.id === end.pin);
    const label = ['Create Widget', 'Set Hired', 'Add to Viewport'][evidence.nodes.indexOf(node)];
    assert.equal(buttons[i].textContent, label + '.' + pin.name);
    buttons[i].fire();
    assert.equal(id('step-title').textContent, steps.find(s => s.node === node.id).title);
    assert.ok(id('pin-details').open);
    const details = id('pin-text');
    assert.equal(document.activeElement, details);
    const mark = details.children[1];
    assert.equal(mark.tag, 'mark');
    assert.equal(mark.textContent, pin.name + ' (' + pin.type + ')\n  PinId: ' + pin.id);
    assert.ok(details.children[0].includes(node.id));
  }
  id('show-evidence').fire();
  for (const node of evidence.nodes) assert.ok(id('pin-text').textContent.includes(node.id));
});

test('keyboard starts at focus and a denied second copy clears stale success feedback', async t => {
  const { all, id, document, navigator, preview, prompt } = await openGuide(t);
  assert.ok(all('[data-reader]').length && all('[data-reader]').every(el => el.hidden));
  assert.ok(all('[data-brand]').every(el => !('href' in el.attrs)));
  const steps = all('[data-step]');
  steps[2].focus();
  steps[2].fire('keydown', 'ArrowRight');
  assert.equal(document.activeElement, steps[3]);
  steps[3].fire('keydown', 'End');
  assert.equal(document.activeElement, steps.at(-1));
  let copied;
  navigator.clipboard = { writeText: async text => { copied = text; } };
  await id('next').fire();
  assert.equal(copied, prompt);
  assert.equal(id('progress').textContent, 'Prompt copied');
  navigator.clipboard.writeText = async () => { throw Error('Denied'); };
  await id('next').fire();
  assert.equal(document.activeElement, id('prompt-text'));
  assert.ok(preview.open && id('prompt-text').selected);
  assert.equal(id('prompt-text').value, prompt);
  assert.match(id('copy-status').textContent, /manually/);
  assert.doesNotMatch(id('progress').textContent, /copied/i);
});
