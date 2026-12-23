// Builds the single-file Claude artifact edition of Blueprint Reader.
// The frame it runs in blocks network requests and page-started downloads, so this
// edition has no link import and hands results over by clipboard. Output: dist-artifact/index.html
import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url)), here = join(root, 'artifact'), out = join(root, 'dist-artifact');
await mkdir(out, { recursive: true });
const common = {
  bundle: true, platform: 'browser', target: 'es2022', minify: true, write: false, legalComments: 'none', metafile: true,
  alias: { crypto: join(root, 'web/crypto-shim.mjs'), lit: join(root, 'web/lit-tags.mjs'), 'lit-html': join(root, 'node_modules/lit-html/node/lit-html.js') },
};
const leak = r => { if (Object.keys(r.metafile.inputs).some(x => x.startsWith('node:'))) throw new Error('Node dependency leaked into the build.'); };
// A missing alias target is skipped without an error, so check the result.
const shimmed = r => { if (!Object.keys(r.metafile.inputs).some(x => x.endsWith('web/crypto-shim.mjs'))) throw new Error('The crypto shim was not bundled.'); };

const worker = await build({ ...common, entryPoints: [join(root, 'web/worker.mjs')], format: 'iife' });
leak(worker); shimmed(worker);
const workerText = worker.outputFiles[0].text;

// Wording that points at file downloads is wrong here; fail loudly if the source moves.
const reword = [
  ['Ready. Save the session for follow-up questions; copy only the brief into chat.', 'Ready. Copy the brief into chat. Copy the full session when your assistant needs exact nodes.'],
  ['Clipboard access was denied. Use Save brief, or select the brief text to copy it.', 'Clipboard access was denied. Select the brief text and copy it by hand.'],
  ['Showing 100 findings; download JSON for the complete list.', 'Showing 100 findings. Copy the findings JSON for the complete list.'],
  ["Add Blueprint text, files or a BlueprintUE link to continue.", 'Add Blueprint text or files to continue.'],
];
const plugin = { name: 'artifact', setup(b) {
  b.onResolve({ filter: /^virtual:worker$/ }, () => ({ path: 'worker', namespace: 'virtual' }));
  b.onLoad({ filter: /.*/, namespace: 'virtual' }, () => ({ contents: 'export default ' + JSON.stringify(workerText), loader: 'js' }));
  b.onLoad({ filter: /assets\/(app|source-input)\.js$/ }, async a => {
    let text = await readFile(a.path, 'utf8');
    for (const r of reword) if (text.includes(r[0])) { text = text.replace(r[0], r[1]); r[2] = true; }
    if (a.path.endsWith('app.js')) {
      // The frame never grants page-started downloads; this edition copies instead (see artifact-app.mjs).
      const start = text.indexOf("for (const kind of ['brief', 'session', 'analysis']) $('download-' + kind)"), end = text.indexOf("setMode('paste');", start);
      if (start < 0 || end < 0) throw new Error('Download handler moved in assets/app.js.');
      text = text.slice(0, start) + text.slice(end);
    }
    return { contents: text, loader: 'js' };
  });
} };
const app = await build({ ...common, entryPoints: [join(here, 'app.mjs')], format: 'esm', plugins: [plugin] });
leak(app);
for (const r of reword) if (!r[2]) throw new Error('Source wording changed: ' + r[0]);

const safe = s => s.replaceAll('</script', '<\\/script').replaceAll('<!--', '<\\!--');
const icon = 'data:image/svg+xml;base64,' + (await readFile(join(root, 'assets/branding/favicon.svg'))).toString('base64');
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
let html = await readFile(join(here, 'template.html'), 'utf8');
const fill = (mark, value) => { if (!html.includes(mark)) throw new Error('Template marker missing: ' + mark); html = html.replaceAll(mark, () => value); };
fill('/*BASE_CSS*/', await readFile(join(root, 'assets/app.css'), 'utf8'));
fill('%ICON%', icon);
fill('%VERSION%', pkg.version);
fill('/*APP_JS*/', safe(app.outputFiles[0].text));
await writeFile(join(out, 'index.html'), html);
console.log('Artifact edition built:', join(out, 'index.html'), html.length, 'bytes');
