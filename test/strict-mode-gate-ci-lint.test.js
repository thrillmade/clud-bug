// #291: .github/actions/strict-mode-gate/action.yml is checked into this
// repo but was reachable by NEITHER actionlint path before this fix.
//
// Passed directly, actionlint expects a workflow (`jobs:`/`on:`) and fails
// on schema before it reads the action's own content at all — confirmed
// against actionlint v1.7.12: `actionlint
// .github/actions/strict-mode-gate/action.yml` errors `"jobs" section is
// missing`. And actionlint's own docs say it reads a local action's
// metadata (required/unknown `with:` inputs, `name`/`description`/
// `runs.using`) only when a workflow reaches it through a LOCAL
// `uses: ./...` step — a REMOTE ref (what the shipped templates use:
// `thrillmade/clud-bug/...@vX`) resolves from actionlint's bundled
// popular-actions data, never this repo's own file.
//
// scripts/check.sh's `lint_workflows` closes that by generating a throwaway
// workflow with a local `uses:` of the composite and linting it (verified by
// hand against actionlint v1.7.12: exit 0 today, and exit 1 against a
// deliberately broken `inputs:`/`description:` — a regression the old
// two-file list passed straight through). This test locks the generating step
// in place so a future edit can't silently drop it.
//
// It does NOT re-run actionlint itself (that needs the actionlint binary,
// which check.sh finds or fetches and this test suite does not) — it asserts
// the SHAPE of what check.sh generates and feeds to it, the same way
// release-discipline.test.js locks other CI shell fragments in by content
// rather than by executing them.

import { test } from 'vitest';
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const read = (path) => readFile(join(REPO_ROOT, path), 'utf8');

// The body of one shell function in scripts/check.sh.
async function checkFunction(name) {
  const body = (await read('scripts/check.sh')).match(new RegExp(`^${name}\\(\\) \\{\\n([\\s\\S]*?)^\\}`, 'm'));
  assert.ok(body, `scripts/check.sh: no ${name} function`);
  return body[1];
}

// The files the last `"$actionlint"` call in lint_workflows is given.
async function lintedWorkflows() {
  const call = (await checkFunction('lint_workflows')).split('"$actionlint"')[1];
  assert.ok(call, 'lint_workflows must call "$actionlint" on a list of files');
  return call.replace(/\\\n/g, ' ').split(/\s+/).filter(Boolean);
}

test('#291: the `ci` job runs check.sh, and check.sh runs both lint parts', async () => {
  const { jobs } = parseYaml(await read('.github/workflows/ci.yml'));
  assert.ok(jobs.ci.steps.some((s) => s.run === 'scripts/check.sh'), 'ci job must run scripts/check.sh');
  const script = await read('scripts/check.sh');
  assert.match(script, /^check lint-workflows lint_workflows$/m);
  assert.match(script, /^check lint-templates lint_templates$/m);
});

test('#291: lint_workflows generates a workflow with a LOCAL uses: of the strict-mode-gate composite', async () => {
  assert.match(
    await checkFunction('lint_workflows'),
    /uses:\s*\.\/\.github\/actions\/strict-mode-gate/,
    "the generated probe must reference the composite via a LOCAL './...' path — a remote '@vX' ref resolves from actionlint's bundled data and never reads this repo's own action.yml",
  );
});

test("#291: the generated probe supplies the composite's required github-token input", async () => {
  // Without this, actionlint's own "missing input" finding would fire on
  // every run for a reason that has nothing to do with a real regression,
  // training the job to be ignored.
  assert.match(await checkFunction('lint_workflows'), /github-token:\s*\S+/, 'probe workflow must set github-token: under with:');
});

test('#291: the generated probe is written under .ci-rendered (gitignored — this is a lint fixture, not a real workflow)', async () => {
  assert.match(
    await checkFunction('lint_workflows'),
    />\.ci-rendered\/strict-mode-gate-probe\.yml/,
    'probe must be written under .ci-rendered, matching the templates-render fixture convention',
  );
});

test('#291: actionlint is actually given the generated probe file', async () => {
  assert.ok(
    (await lintedWorkflows()).includes('.ci-rendered/strict-mode-gate-probe.yml'),
    'the generated probe path must be one of the files actionlint is invoked on',
  );
});

// ---------------------------------------------------------------------------
// CI LINT COVERAGE — the render step used to loop
// `templates/workflow*.yml.tmpl` only, so audit.yml.tmpl, fork-notice.yml.tmpl,
// and self-update.yml.tmpl shipped unlinted — excluded by NAME, not because any
// of the three needs different rendering. scripts/render-ci.mjs takes every
// `*.yml.tmpl`.
// ---------------------------------------------------------------------------

test('CI LINT COVERAGE: the render loop takes every templates/*.yml.tmpl, not just workflow*', async () => {
  const script = await read('scripts/render-ci.mjs');
  assert.match(script, /readdir\(resolve\(ROOT, 'templates'\)\)/);
  assert.match(script, /templates\.filter\(\(f\) => f\.endsWith\('\.yml\.tmpl'\)\)/);
  assert.match(await checkFunction('lint_templates'), /node scripts\/render-ci\.mjs[\s\S]*"\$actionlint" \.ci-rendered\/\*\.yml/);
});

test('CI LINT COVERAGE: every *.yml.tmpl file actually checked into templates/ matches the render loop glob', async () => {
  const templatesDir = join(REPO_ROOT, 'templates');
  const files = (await import('node:fs')).readdirSync(templatesDir).filter((f) => f.endsWith('.yml.tmpl'));
  assert.ok(files.length >= 6, `control: expected at least 6 *.yml.tmpl files under templates/, found ${files.length} — did the fixture list drift?`);
  // The render script's suffix filter takes every file directly under
  // templates/ by construction. The assertion that matters is that it says
  // exactly that (checked above), not a per-name list that a new template
  // could fall outside of the same way workflow* did.
  for (const name of ['audit.yml.tmpl', 'fork-notice.yml.tmpl', 'self-update.yml.tmpl', 'workflow.yml.tmpl', 'workflow-ts.yml.tmpl', 'workflow-py.yml.tmpl']) {
    assert.ok(files.includes(name), `control: expected ${name} under templates/ — fixture list is stale`);
  }
});

test('#291: actionlint is not given a nonexistent workflow file', async () => {
  const entries = await lintedWorkflows();
  assert.ok(entries.length > 1, 'expected our own workflows as well as the probe');
  for (const entry of entries) {
    if (entry === '.ci-rendered/strict-mode-gate-probe.yml') continue; // generated by check.sh, not tracked
    assert.ok(existsSync(join(REPO_ROOT, entry)), `lint_workflows references '${entry}', which does not exist in this repo`);
  }
});
