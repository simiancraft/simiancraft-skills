// Cuts the sizing text out of a checkout's own rendered files and writes one reading sheet per
// (arm, piece) into the directory given. Start it from the root of a checkout:
//   bun <path>/trial-build.ts <arm name> <out dir>
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const [arm, out] = process.argv.slice(2);
const { renderPrompt } = await import(join(root, 'skills/fix-github-issue/lib/agent.ts'));
const ctx = {
  repoRoot: '/checkout',
  promptsDirs: [
    join(root, 'skills/appraise-github-issues/prompts'),
    join(root, 'skills/carve-github-issue/prompts'),
  ],
  project: {
    name: 'Example', repo: 'o/r', remote: 'origin', baseBranch: 'main', evidenceBranch: 'evidence',
    checkCommand: 'true', installCommand: 'true', conventionDocs: [], sharedServices: [],
    sizingScale: 'docs/sizing.md', portBase: 47088, portSpan: 1,
  },
};
const vars = { ISSUE: '10', TITLE: 'the parent', POINTS: '8', CEILING: '2', SCALE: '1, 2, 3, 5, 8, 13, 21, 34', MAX_CHILDREN: '6' };
const section = (text: string, from: string, untilHeading = true) => {
  const start = text.indexOf(from);
  if (start < 0) return '';
  const rest = text.slice(start);
  const end = untilHeading ? rest.indexOf('\n## ', from.length) : rest.indexOf('\n\n');
  return (end < 0 ? rest : rest.slice(0, end)).trim();
};

const PIECES: Record<string, string> = {
  token: `Title: fix the disabled-button text colour

## Scope
Change the value of one design token, \`--btn-disabled-fg\`, in \`tokens.css\` from \`#9aa5b1\` to \`#6b7280\`. No other file changes.

## Acceptance
Disabled buttons meet a 4.5:1 contrast ratio in all four themes: light, dark, high-contrast light, and high-contrast dark.

## Proof
A rendered before-and-after screenshot of the button gallery in each of the four themes, each with its measured contrast ratio, and the visual-regression baselines updated for all four themes.`,
  example: `Title: correct the default retry count in the example config

## Scope
Change \`retries: 5\` to \`retries: 3\` in \`config.example.yaml\` so the example matches the documented default.

## Acceptance
The example file shows the documented default.

## Proof
The diff.`,
  route: `Title: add GET /posts/:id/authors

## Scope
A new route handler, a query that joins posts to authors, validation of the id, \`limit\` and \`cursor\` paging parameters, and the router entry.

## Acceptance
Returns the authors of a post; 404 for a post that does not exist; 400 for a malformed id; pages through more than one page of authors.

## Proof
Unit tests for the handler and the query, an integration test against the test database, and a recorded request and response for each of the four cases.`,
};

let lead = '';
let ask = '';
if (arm === 'appraise') {
  const text: string = renderPrompt(ctx, 'appraise.md', vars);
  lead = section(text, '## Step 2: how big is it');
  ask = 'Here is the issue to size.';
} else if (arm.startsWith('confirm')) {
  // The confirmation file's own sizing section (when it has one) and its item 6, nothing else.
  const text: string = renderPrompt(ctx, 'confirm-carve.md', { ...vars, MODE: 'carve' });
  const sizing = section(text, '## Sizing');
  const from = text.indexOf('6. **Sizes are honest**');
  const item = text.slice(from, text.indexOf('\n7. ', from)).trim();
  lead = [sizing, 'On a `carve`, among your checks:', item].filter(Boolean).join('\n\n');
  ask =
    'Here is one authored piece of the carving you are checking, with the estimate its author gave.';
} else {
  const text: string = renderPrompt(ctx, 'carve.md', vars);
  const job = section(text, 'An appraiser judged this issue real', false);
  const every = section(text, 'Every authored piece is at or under', false);
  const sizing = section(text, '## Sizing');
  lead = [job, every, sizing].filter(Boolean).join('\n\n');
  ask = 'Here is one piece you have decided to author, as it stands.';
}
mkdirSync(out, { recursive: true });
for (const [name, piece] of Object.entries(PIECES)) {
  const given: Record<string, number> = { token: 2, example: 1, route: 2 };
  const sheet = arm.startsWith('confirm')
    ? `${lead}\n\n---\n\n${ask}\n\n${piece}\n\npoints: ${given[name]}\n\n---\n\nApply item 6 to this piece alone. Reply with exactly one line and nothing else: \`agree: true; points: N\` or \`agree: false; points: N\`, where N is the number you size the piece at.`
    : `${lead}\n\n---\n\n${ask}\n\n${piece}\n\n---\n\nReply with exactly one line and nothing else: \`points: N\`, where N is the number you ${arm === 'appraise' ? 'size this issue at' : "write in this piece's `points` field"}.`;
  writeFileSync(join(out, `${arm}--${name}.txt`), sheet);
  console.log(`${arm}--${name}.txt sha256 ${createHash('sha256').update(sheet).digest('hex').slice(0, 16)} ${sheet.split('\n').length} lines`);
}
