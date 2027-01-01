import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { steps, buildPrompt } from './content.mjs';
import evidence from './evidence.json' with { type: 'json' };

// A classic script and an inert JSON block also work when opened via file://.
// Escape markup even if a future source title or node name contains </script>.
export async function buildGuide(out) {
  const template = await readFile(new URL('index.html', import.meta.url), 'utf8');
  const data = JSON.stringify({ evidence, steps, prompt: buildPrompt(evidence) }).replaceAll('<', '\\u003c');
  const html = template.replace('<!-- guide-data -->', () => '<script id="guide-data" type="application/json">' + data + '</script>');
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'index.html'), html);
  await copyFile(new URL('app.js', import.meta.url), join(out, 'guide.js'));
  await copyFile(new URL('guide.css', import.meta.url), join(out, 'guide.css'));
  await copyFile(new URL('../../assets/branding/favicon.svg', import.meta.url), join(out, 'favicon.svg'));
  // Preserve the trailer captures byte for byte. Both are JPEGs despite their source suffix.
  for (const name of ['graph-wide', 'graph-ui-chain']) {
    await copyFile(new URL('../../../../docs/trailer/captures-v2/' + name + '.png', import.meta.url), join(out, name + '.jpg'));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Supply a destination folder for the offline guide.');
  await buildGuide(process.argv[2]);
}
