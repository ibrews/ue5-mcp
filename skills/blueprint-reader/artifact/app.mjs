import { startApp } from '../assets/app.js';
import { BrowserClient } from '../web/client.mjs';
import { example } from '../web/example.mjs';
import workerSource from 'virtual:worker';

const $ = id => document.getElementById(id);
const workerURL = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));

// The artifact frame blocks network requests and page-started downloads, so this
// edition parses in a blob worker and hands results over by clipboard only.
class ArtifactClient extends BrowserClient {
  copies = {};
  createWorker() { return new Worker(workerURL); }
  async ingest(body) {
    const data = await super.ingest(body);
    const sample = body.text === example && !body.files.length;
    this.copies = {};
    // Fetch copy text now: a clipboard write must happen inside the click itself.
    for (const kind of ['session', 'analysis']) {
      this.request(this.worker, 'download', { id: data.id, kind }).then(file => { this.copies[kind] = file.text; }, () => {});
    }
    setTimeout(() => {
      $('result-badge').textContent = sample ? 'SAMPLE GRAPH' : 'STATIC ANALYSIS';
      if (sample) $('status').textContent = 'This is a small sample graph. Clear it and paste your own Blueprint.';
    }, 0);
    return data;
  }
}
const api = new ArtifactClient();
startApp(api);

function copyButton(id, kind, label) {
  $(id).addEventListener('click', async () => {
    const text = api.copies[kind];
    try {
      if (!text) throw new Error('not ready');
      await navigator.clipboard.writeText(text);
      $(id).textContent = 'Copied';
    } catch { $(id).textContent = text ? 'Copy was blocked' : 'Still preparing, try again'; }
    setTimeout(() => { $(id).textContent = label; }, 1800);
  });
}
copyButton('copy-session', 'session', 'Copy full session');
copyButton('copy-analysis', 'analysis', 'Copy findings JSON');

function loadSample() {
  $('source-text').value = example; $('clear-files').click();
  $('ingest-form').requestSubmit();
}
$('try-example').addEventListener('click', loadSample);
$('clear-text').addEventListener('click', () => {
  $('source-text').value = ''; $('source-text').dispatchEvent(new Event('input'));
  $('status').textContent = ''; $('source-text').focus();
});
// Open in a working state: an empty tool says nothing about what it does.
loadSample();
