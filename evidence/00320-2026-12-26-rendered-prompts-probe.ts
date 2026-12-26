// Renders every prompt a checkout ships with the checkout's own renderPrompt, as a seat's brief is
// rendered, and reports which briefs name `$TMPDIR` as the place for scratch work and which name a
// literal `/tmp` path. For a brief that carries the rule, the rendered paragraph prints in full.
//
//   bun 00320-2026-12-26-rendered-prompts-probe.ts <checkout>
import { readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const checkout = realpathSync(process.argv[2] ?? '');
const lib = join(checkout, 'skills', 'fix-github-issue', 'lib');
const { renderPrompt } = await import(join(lib, 'agent.ts'));
const { createContext } = await import(join(lib, 'context.ts'));

const project = {
  name: 'Probe', repo: 'o/probe', remote: 'origin', baseBranch: 'main', evidenceBranch: 'evidence',
  checkCommand: 'bun run gate', installCommand: 'bun install --frozen-lockfile', conventionDocs: ['CONTRIBUTING.md'],
  sizingScale: 'fib', sharedServices: ['the tracker'], portBase: 9000, portSpan: 10, pathAliases: [],
  sourceExtensions: ['.ts'], alwaysInvalidates: [], touchPaths: { migration: [], ci: [] }, worktreeRoot: '../state',
};
console.log(`rendered prompts at ${Bun.spawnSync(['git', '-C', checkout, 'rev-parse', 'HEAD']).stdout.toString().trim()}\n`);
const rows: string[] = [];
const paragraphs: string[] = [];
for (const skill of readdirSync(join(checkout, 'skills')).sort()) {
  let files: string[];
  try {
    files = readdirSync(join(checkout, 'skills', skill, 'prompts')).filter((f) => f.endsWith('.md')).sort();
  } catch {
    continue;
  }
  for (const file of files) {
    const ctx = createContext({
      project, knobs: { autoMerge: 'never', maxReviewRounds: 3, checksTimeoutMinutes: 1, smokeTimeoutMinutes: 1 },
      seats: {}, repoRoot: '/main', invokeRoot: '/main', promptsDirs: [join(checkout, 'skills', skill, 'prompts')],
      dryRun: true, runDir: '/runs', botLogin: 'loop-bot', log: () => {}, step: () => {},
    });
    const text: string = renderPrompt(ctx, file, {});
    const flat = text.replace(/\s+/g, ' ');
    const names = flat.includes('Scratch work goes under `$TMPDIR`, never under a literal `/tmp` path.');
    const literal = [...new Set(flat.match(/`?\/tmp[A-Za-z0-9_\/.<>-]*`?/g) ?? [])];
    rows.push(`  ${`${skill}/prompts/${file}`.padEnd(58)} names $TMPDIR for scratch work: ${names ? 'yes' : 'no '}   literal /tmp paths in the brief: ${literal.length ? literal.join(' ') : 'none'}`);
    if (names) {
      const at = text.search(/\**Scratch work goes under/);
      paragraphs.push(`----- ${skill}/prompts/${file}, the rendered paragraph -----\n${text.slice(at, text.indexOf('\n\n', at))}`);
    }
  }
}
console.log(rows.join('\n'));
console.log(`\n${paragraphs.join('\n\n') || '(no brief carries the rule at this commit)'}`);
