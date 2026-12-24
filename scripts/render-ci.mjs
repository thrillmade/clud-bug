// Renders every templates/*.yml.tmpl into .ci-rendered/ for actionlint
// (scripts/check.sh). Every one, so a new template can't ship unlinted.
//
//   npm run build && node scripts/render-ci.mjs
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { renderFile, templateLanguage } = await import(`${ROOT}/dist/core/render.js`);
const { reviewPrompt } = await import(`${ROOT}/dist/core/prompts.js`);

await mkdir(resolve(ROOT, '.ci-rendered'), { recursive: true });
const templates = await readdir(resolve(ROOT, 'templates'));
for (const name of templates.filter((f) => f.endsWith('.yml.tmpl'))) {
  const out = await renderFile(resolve(ROOT, 'templates', name), {
    REVIEW_PROMPT: reviewPrompt({
      projectDescription: 'A test project.',
      language: templateLanguage(name),
    }),
  });
  const dest = resolve(ROOT, '.ci-rendered', basename(name).replace(/\.tmpl$/, ''));
  await writeFile(dest, out);
  console.log(`rendered ${dest}`);
}
