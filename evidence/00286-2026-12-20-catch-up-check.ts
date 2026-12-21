/**
 * What a merge of the base into a pull request's head brought, read from the commits with git alone.
 *
 *   bun 00286-2026-12-20-catch-up-check.ts <old base> <old head> <new base> <new head>
 *
 * Run inside any clone that has all four commits. It prints the merge's parents, the incoming
 * files, whether the change's own hunks are the same patch on both sides of the merge, which of
 * the files the receipts run are the same blobs at the old head and the new head, and, for each
 * entry point a receipt starts from, whether its import closure at the new head holds an incoming
 * file. It closes with the lines under skills/ that give the refusal's wording, at the old head and
 * at the new head. Nothing is checked out and nothing is written.
 */
import { dirname, join, normalize } from 'node:path';

const git = (...argv: string[]) => {
  const out = Bun.spawnSync(['git', ...argv], { stdout: 'pipe', stderr: 'pipe' });
  return { ok: out.exitCode === 0, text: out.stdout.toString() };
};
const rev = (name: string) => git('rev-parse', name).text.trim();
const [OB, OH, NB, NH] = process.argv.slice(2, 6).map(rev);
if (!OB || !OH || !NB || !NH) {
  console.error('usage: bun 00286-2026-12-20-catch-up-check.ts <old base> <old head> <new base> <new head>');
  process.exit(2);
}
const yes = (b: boolean) => (b ? 'yes' : 'no');
const names = (a: string, b: string) => git('diff', '--name-only', a, b).text.trim().split('\n').filter(Boolean);

console.log(`old base ${OB}\nold head ${OH}\nnew base ${NB}\nnew head ${NH}`);
console.log(`new head's parents: ${rev(`${NH}^1`)} ${rev(`${NH}^2`)}`);
console.log(`old head is an ancestor of new head: ${yes(git('merge-base', '--is-ancestor', OH, NH).ok)}`);
console.log(`new base is an ancestor of new head: ${yes(git('merge-base', '--is-ancestor', NB, NH).ok)}`);

console.log('\n$ git diff --numstat <old head> <new head>   (what the merge brought to the head)');
process.stdout.write(git('diff', '--numstat', OH, NH).text);
console.log('\n$ git diff --numstat <old base> <new base>   (how the base moved)');
process.stdout.write(git('diff', '--numstat', OB, NB).text);
const incoming = names(OH, NH);
const config = /^(bun\.lock|bun\.lockb|package\.json|biome\.jsonc?|tsconfig.*\.json|bunfig\.toml|\.github\/)/;
console.log(`\nincoming paths among lockfile, manifest, lint, type, test, and workflow configuration: ${incoming.filter((f) => config.test(f)).length}`);

console.log('\n$ the change: git diff --numstat <base> <head>, old pair then new pair');
process.stdout.write(git('diff', '--numstat', OB, OH).text);
console.log('--');
process.stdout.write(git('diff', '--numstat', NB, NH).text);
const patchId = (a: string, b: string, path?: string) => {
  const diff = git('diff', a, b, ...(path ? ['--', path] : [])).text;
  const out = Bun.spawnSync(['git', 'patch-id', '--stable'], { stdin: Buffer.from(diff), stdout: 'pipe' });
  return out.stdout.toString().split(' ')[0];
};
console.log('\n$ git diff <base> <head> | git patch-id --stable, old pair then new pair');
const [a, b] = [patchId(OB, OH), patchId(NB, NH)];
console.log(`${a}\n${b}\nequal: ${yes(a === b)}`);
const changed = names(NB, NH);
console.log('\n$ the same, one file of the change at a time');
for (const f of changed) console.log(`${yes(patchId(OB, OH, f) === patchId(NB, NH, f)).padEnd(3)} same patch  ${f}`);

const blob = (commit: string, path: string) => {
  const out = git('rev-parse', '-q', '--verify', `${commit}:${path}`);
  return out.ok ? out.text.trim() : 'absent';
};
const read = (path: string) => git('show', `${NH}:${path}`);
/** Relative imports of a file at the new head: static, re-exported, and dynamic with a literal. */
function imports(path: string): string[] {
  const src = read(path);
  if (!src.ok) return [];
  const found = new Set<string>();
  const patterns = [/\bfrom\s+['"](\.[^'"]+)['"]/g, /\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g, /\bimport\s+['"](\.[^'"]+)['"]/g];
  for (const re of patterns) for (const m of src.text.matchAll(re)) found.add(normalize(join(dirname(path), m[1])));
  return [...found];
}
function closure(entries: string[]): Set<string> {
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const f = queue.pop() as string;
    if (seen.has(f)) continue;
    seen.add(f);
    for (const next of imports(f)) queue.push(next);
  }
  return seen;
}
const lib = 'skills/fix-github-issue/lib';
const starts: Array<[string, string[]]> = [
  ['pipeline.ts alone (what the scenario scripts, the replay, and the single-edit run import)', [`${lib}/pipeline.ts`]],
  ['the two test files the focused run and the single-edit run execute', [`${lib}/pipeline.checks.test.ts`, 'skills/burn-down-github-issues/lib/pressure.test.ts']],
  ['fix.ts (what the config fault run starts)', ['skills/fix-github-issue/fix.ts']],
  ['the burndown driver, loop.ts (a file of the change that only the gate compiles and tests)', ['skills/burn-down-github-issues/loop.ts']],
];
console.log('\n$ import closure at the new head, from each starting point, against the incoming files');
const all = new Set<string>();
for (const [what, entries] of starts) {
  const files = closure(entries);
  for (const f of files) all.add(f);
  const hit = incoming.filter((f) => files.has(f));
  console.log(`${what}: ${files.size} files; incoming files among them: ${hit.length}${hit.length ? ` (${hit.join(', ')})` : ''}`);
}
/** The shortest chain of imports from a starting file to a target, breadth first. */
function chain(from: string, to: string): string[] | null {
  const parent = new Map<string, string | null>([[from, null]]);
  const queue = [from];
  while (queue.length > 0) {
    const f = queue.shift() as string;
    if (f === to) {
      const path: string[] = [];
      for (let at: string | null = f; at !== null; at = parent.get(at) ?? null) path.unshift(at);
      return path;
    }
    for (const next of imports(f)) {
      if (!parent.has(next)) {
        parent.set(next, f);
        queue.push(next);
      }
    }
  }
  return null;
}
console.log('\n$ the shortest chain of imports from each starting file to each incoming file it reaches');
const entryFiles = [...new Set(starts.flatMap(([, entries]) => entries))];
for (const from of entryFiles) {
  for (const to of incoming) {
    const path = chain(from, to);
    if (path) console.log(path.map((f) => f.replace(/^skills\//, '')).join(' -> '));
  }
}
const short = (f: string) => f.replace(/^skills\//, '');
console.log(`starting files with no chain to any incoming file: ${entryFiles.filter((from) => incoming.every((to) => chain(from, to) === null)).map(short).join(', ') || '(none)'}`);

console.log('\n$ same blob at the old head and the new head? (every file in the closures above, and the configuration)');
let same = 0;
const different: string[] = [];
for (const f of [...[...all].sort(), '.github/workflows/ci.yml', 'package.json', 'bun.lock', 'biome.jsonc', 'tsconfig.json', 'bunfig.toml']) {
  if (blob(OH, f) === blob(NH, f)) same++;
  else different.push(f);
}
console.log(`same: ${same}; different: ${different.length}`);
for (const f of different) console.log(`DIFFERENT  ${f}`);
console.log('\n$ the change\'s own files: blob at the old head, blob at the new head');
for (const f of changed) console.log(`${blob(OH, f) === blob(NH, f) ? 'same      ' : 'DIFFERENT '} ${f}`);

console.log('\n$ the files the text check reads (pipeline.md, pipeline.ts, pipeline.checks.test.ts): blob at the old head, blob at the new head');
for (const f of ['skills/fix-github-issue/references/pipeline.md', `${lib}/pipeline.ts`, `${lib}/pipeline.checks.test.ts`]) console.log(`${blob(OH, f) === blob(NH, f) ? 'same      ' : 'DIFFERENT '} ${f}  ${blob(NH, f)}`);

console.log("\n$ every line under skills/ that gives the refusal's wording or its time form, at the old head and at the new head");
const wording = (commit: string) => git('grep', '-n', '-E', 'stuck in queued|\\(<M> minutes\\)|\\(<S> seconds\\)|stuckCheckMinutes', commit, '--', 'skills').text.split('\n').filter(Boolean).map((line) => line.slice(commit.length + 1));
const [before, after] = [wording(OH), wording(NH)];
console.log(`lines at the old head: ${before.length}; lines at the new head: ${after.length}; the same lines in the same order: ${yes(before.join('\n') === after.join('\n'))}`);
const perFile = new Map<string, number>();
for (const line of after) perFile.set(line.split(':')[0], (perFile.get(line.split(':')[0]) ?? 0) + 1);
for (const [f, n] of perFile) console.log(`${String(n).padStart(4)}  ${f}`);
console.log(`incoming files among them: ${incoming.filter((f) => perFile.has(f)).length}`);
