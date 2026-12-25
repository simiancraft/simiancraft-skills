// Builds a real context through the checkout's own createContext, then takes the copy the floor
// is given by evaluating the expression cut from the text of the checkout's loop.ts.
//
//   bun 00123-2026-12-25-context-probe.ts         (from the root of a checkout)
//
// It imports nothing the change adds, so it runs unchanged before and after the change. The record
// handed to createContext is read with plain git here, not with the helper. Paths print by name.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const checkout = process.cwd();
const git = (...args: string[]) =>
  Bun.spawnSync(['git', ...args], { cwd: checkout, stdout: 'pipe' }).stdout.toString().trim();
const mask = (text: string) => text.split(checkout).join('<checkout>');
const show = (value: unknown) => mask(value === undefined ? 'undefined' : JSON.stringify(value));
const { createContext } = await import(join(checkout, 'skills/fix-github-issue/lib/context.ts'));
const source = readFileSync(join(checkout, 'skills/burn-down-github-issues/loop.ts'), 'utf8');

console.log(`checkout HEAD ${git('rev-parse', 'HEAD')}`);
const contextStart = source.indexOf('const ctx = createContext({');
const floorStart = source.indexOf('const FLOOR:');
const call = source.slice(contextStart, floorStart);
console.log(`loop.ts builds its context before the floor: ${contextStart > -1 && floorStart > contextStart}`);
console.log(`its createContext call sets skillCommit from readSkillCommit(HERE): ${call.includes('skillCommit: readSkillCommit(HERE),')}`);
const floorCtx = /new Floor\(\{\s*ctx: (\{[^}]*\}),/.exec(source.slice(floorStart))?.[1];
console.log(`the floor's context expression in loop.ts: ${floorCtx}`);

const options = {
  project: { worktreeRoot: 'wt' },
  knobs: { autoMerge: 'never', maxReviewRounds: 3, checksTimeoutMinutes: 1, smokeTimeoutMinutes: 1 },
  seats: { worker: { engine: 'fixture' }, reviewer: { engine: 'fixture2' } },
  repoRoot: checkout,
  invokeRoot: checkout,
  promptsDirs: [join(checkout, 'skills/burn-down-github-issues')],
  dryRun: true,
  botLogin: 'probe',
};
const record = { root: git('rev-parse', '--show-toplevel'), commit: git('rev-parse', 'HEAD') };
for (const [label, given] of [
  ['a record', { ...options, skillCommit: record }],
  ['null', { ...options, skillCommit: null }],
  ['no option', options],
] as const) {
  const ctx = createContext(given);
  const copy = new Function('ctx', `return (${floorCtx});`)(ctx);
  console.log(`createContext given ${label}:`);
  console.log(`  context.skillCommit        ${show(ctx.skillCommit)}`);
  console.log(`  floor copy's skillCommit   ${show(copy.skillCommit)}`);
  console.log(`  floor copy is another object: ${copy !== ctx}; it keeps its own landingLine: ${copy.landingLine !== ctx.landingLine}`);
}
