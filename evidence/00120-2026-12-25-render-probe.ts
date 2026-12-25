// Renders the four sizing consumers through the checkout's own renderPrompt and prints what each
// carries. Start it from the root of a checkout: bun <path>/render-probe.ts
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const { renderPrompt } = await import(join(root, 'skills/fix-github-issue/lib/agent.ts'));
const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const count = (text: string, needle: string) => text.split(needle).length - 1;

const ctx = {
  repoRoot: '/checkout',
  promptsDirs: [
    join(root, 'skills/appraise-github-issues/prompts'),
    join(root, 'skills/carve-github-issue/prompts'),
  ],
  project: {
    name: 'Test',
    repo: 'o/r',
    remote: 'origin',
    baseBranch: 'main',
    evidenceBranch: 'evidence',
    checkCommand: 'true',
    installCommand: 'true',
    conventionDocs: [],
    sharedServices: [],
    sizingScale: 'docs/custom-sizing.md',
    portBase: 47088,
    portSpan: 1,
  },
};
const vars = { ISSUE: '88', TITLE: 'a title', CEILING: '2', SCALE: '1, 2, 3, 5, 8, 13, 21' };
const START = 'Size it against the scale on';
const END = 'as part of its size.';

console.log(`reference file skills/fix-github-issue/references/sizing.md present: ${existsSync(join(root, 'skills/fix-github-issue/references/sizing.md'))}`);
console.log('');
console.log('file | rendered sha256 (first 16) | bytes | table header | proof rule | "repository\'s scale wins" | scale path | left {{SIZING_*}} | rubric block sha256');
const blocks: Record<string, string> = {};
for (const file of ['appraise.md', 'carve.md', 'revisit.md', 'confirm-carve.md']) {
  const text: string = renderPrompt(ctx, file, vars);
  const from = text.indexOf(START);
  const to = text.indexOf(END);
  const block = from >= 0 && to > from ? text.slice(from, to + END.length) : '';
  blocks[file] = block;
  console.log(
    [
      file,
      sha(text),
      Buffer.byteLength(text),
      count(text, '| Points | Meaning |'),
      count(text, 'proof the change will owe as part of its size.'),
      count(text, "repository's scale wins"),
      count(text, 'docs/custom-sizing.md'),
      count(text, '{{SIZING_'),
      block ? sha(block) : 'none',
    ].join(' | '),
  );
}
const distinct = new Set(Object.values(blocks));
console.log('');
console.log(`distinct rubric blocks across the four files: ${distinct.size} (${[...distinct].map((b) => (b ? `${b.split('\n').length} lines` : 'none')).join(', ')})`);

console.log('');
console.log('lines that name the ceiling, the scale, or the size finding:');
for (const file of ['carve.md', 'revisit.md', 'confirm-carve.md']) {
  const text: string = renderPrompt(ctx, file, vars);
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (/ceiling|size-mismatch|Size each authored piece|Sizes are honest|Independently size/.test(line))
      console.log(`${file}:${i + 1}: ${line}`);
  });
}

console.log('');
console.log('a value that carries a placeholder (TITLE = "{{SIZING_RUBRIC}} {{CEILING}}"):');
for (const file of ['carve.md', 'confirm-carve.md']) {
  const text: string = renderPrompt(ctx, file, { ...vars, TITLE: '{{SIZING_RUBRIC}} {{CEILING}}' });
  console.log(
    `${file}: table header ${count(text, '| Points | Meaning |')}, inert "{ {SIZING_RUBRIC} } { {CEILING} }" ${count(text, '{ {SIZING_RUBRIC} } { {CEILING} }')}, left {{SIZING_RUBRIC}} ${count(text, '{{SIZING_RUBRIC}}')}`,
  );
}
