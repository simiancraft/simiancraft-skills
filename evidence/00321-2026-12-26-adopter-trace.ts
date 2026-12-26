// The spike's traces (issue 222, section 4) run through the checkout's own staleAgainstBase over a
// real adopter tree: an export of the adopter's pinned commit becomes the base of a scratch
// repository, a lane edits the reader the spike named, and one base change at a time lands on a
// branch of its own. The config is the one the spike wrote down (section 6). Source only: nothing
// is installed, executed, or connected to, and nothing is written to the adopter's repository.
//
// Only the paths the spike's answer already names are printed; every other adopter path is
// replaced by a description.
//
//   bun <this file> <directory holding the exported tree>
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const { staleAgainstBase, importClosure, tablesDeclaredIn, undiscoveredTablesFault } = await import(
  join(process.cwd(), 'skills/fix-github-issue/lib/staleness.ts')
);
const tree = process.argv[2];
const DECLARATION = String.raw`export const (?<symbol>\w+)\s*=\s*pgTable\(\s*['"](?<name>[^'"]+)['"]`;
const READER = 'db/models/glyphs/query.ts';
const WRITER = 'db/models/glyphs/mutation.ts';
const CONTROL = 'db/models/prompts/mutation.ts';
const SCHEMA = 'db/models/glyphs/glyphs.sql.ts';
const NAMED = new Set([READER, WRITER, CONTROL, SCHEMA, 'db/migrations/9999_proof.sql', 'db/proof-sql-only.ts', 'db/proof-run-time.ts']);
const TICK = '`';

const root = mkdtempSync(join(tmpdir(), 'adopter-trace-306-'));
const gitIn = (cwd: string) => (...args: string[]) => {
  const result = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe', maxBuffer: 256 * 1024 * 1024 });
  if (result.exitCode !== 0) throw new Error(`git ${args[0]}: ${result.stderr.toString().trim().slice(0, 300)}`);
  return result.stdout.toString().trim();
};
const remote = join(root, 'remote.git');
const lane = join(root, 'lane');
const other = join(root, 'other');
gitIn(root)('init', '-q', '--bare', '-b', 'preview', remote);
const seed = gitIn(tree);
seed('init', '-q', '-b', 'preview');
seed('config', 'user.email', 'test@example.com');
seed('config', 'user.name', 'test');
seed('add', '-A');
seed('commit', '-q', '-m', 'the pinned tree');
seed('push', '-q', remote, 'preview');
gitIn(root)('clone', '-q', remote, lane);
gitIn(root)('clone', '-q', remote, other);
const git = gitIn(lane);
const landing = gitIn(other);
for (const g of [git, landing]) {
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'test');
}
const tracked = git('ls-files', '-z').split('\0').filter(Boolean);
const schemaFiles = tracked.filter((file) => file.endsWith('.sql.ts'));
const tables = schemaFiles.flatMap((file) => tablesDeclaredIn(readFileSync(join(lane, file), 'utf8'), DECLARATION));
const pgTableCalls = schemaFiles.reduce((sum, file) => sum + (readFileSync(join(lane, file), 'utf8').match(/pgTable\(/g) ?? []).length, 0);
console.log(`tracked files: ${tracked.length}; files ending .sql.ts: ${schemaFiles.length}; pgTable( calls in them: ${pgTableCalls}; tables the pattern derives: ${tables.length}`);

const sharedTables = { declaredIn: ['.sql.ts'], declaration: DECLARATION };
const started = performance.now();
console.log(`startup check on this tree: ${undiscoveredTablesFault(lane, sharedTables) ?? 'no fault'} (${Math.round(performance.now() - started)} ms)`);

git('switch', '-q', '-c', 'fix/proof');
appendFileSync(join(lane, READER), '\n// proof: the branch edits the reader\n');
git('commit', '-q', '-am', 'edit the reader');
const proofHead = git('rev-parse', 'HEAD');

const project = (baseBranch: string, withKey: boolean) => ({
  repo: 'example/repo',
  remote: 'origin',
  baseBranch,
  alwaysInvalidates: ['db/migrations/', '.sql.ts', 'bun.lock', 'package.json'],
  releaseArtifacts: [],
  pathAliases: [{ prefix: '~/', dir: '.' }],
  sourceExtensions: ['.ts', '.tsx', '.js', '.jsx'],
  ...(withKey ? { sharedTables } : {}),
});
const closure = importClosure({ project: project('preview', false) } as never, lane, [READER]) as Set<string>;
console.log(`import closure of the reader: ${closure.size} files; holds the writer: ${closure.has(WRITER)}; holds the control: ${closure.has(CONTROL)}; schema files in it: ${[...closure].filter((file) => file.endsWith('.sql.ts')).length}`);

// A module that names no table and uses no sql tag, outside the reader's closure: the second control.
const symbols = tables.map((table: { symbol: string }) => table.symbol);
const plain = tracked.find((file) => {
  if (!/^(?!db\/).*\.ts$/.test(file) || /\.(test|spec|d)\.ts$/.test(file) || closure.has(file)) return false;
  const text = readFileSync(join(lane, file), 'utf8');
  return text.length > 200 && !/\bsql\b/.test(text) && !symbols.some((symbol: string) => text.includes(symbol));
});
if (!plain) throw new Error('no module without a table was found');

type Trace = { id: string; label: string; change: () => void };
const append = (file: string) => () => appendFileSync(join(other, file), '\n// proof: a base change\n');
const add = (file: string, body: string) => () => {
  mkdirSync(dirname(join(other, file)), { recursive: true });
  writeFileSync(join(other, file), body);
};
const traces: Trace[] = [
  { id: 'A', label: `the writer (${WRITER})`, change: append(WRITER) },
  { id: 'C', label: `the control, which names another table (${CONTROL})`, change: append(CONTROL) },
  { id: 'D', label: 'a second control: a module that names no table', change: append(plain) },
  { id: 'E', label: `the declaration file (${SCHEMA})`, change: append(SCHEMA) },
  { id: 'F', label: 'a new migration whose SQL names the table', change: add('db/migrations/9999_proof.sql', 'ALTER TABLE glyphs ADD COLUMN proof text;\n') },
  { id: 'G', label: 'synthetic: a new file naming "glyphs" only inside an sql template', change: add('db/proof-sql-only.ts', `import { sql } from 'drizzle-orm';\nexport const count = sql${TICK}select count(*) from "glyphs"${TICK};\n`) },
  { id: 'H', label: 'synthetic: a new file calling sql.identifier(relation)', change: add('db/proof-run-time.ts', "import { sql } from 'drizzle-orm';\nexport const from = (relation: string) => sql.identifier(relation);\n") },
];
const show = (files: string[]) => JSON.stringify(files.map((file) => (NAMED.has(file) ? file : '<a module that names no table>')));
for (const trace of traces) {
  const branch = `base-${trace.id}`;
  landing('switch', '-q', '-C', branch, 'origin/preview');
  trace.change();
  landing('add', '-A');
  landing('commit', '-q', '-m', `land ${trace.id}`);
  landing('push', '-q', 'origin', branch);
  console.log(`trace ${trace.id}  the base changes ${trace.label}`);
  for (const withKey of [false, true]) {
    const logged: string[] = [];
    const ctx = { repoRoot: lane, project: project(branch, withKey), log: (line: string) => logged.push(line) } as never;
    const begun = performance.now();
    const answer = staleAgainstBase(ctx, lane, proofHead) as string[];
    const ms = Math.round(performance.now() - begun);
    console.log(`      sharedTables ${withKey ? 'set:   ' : 'absent:'} ${answer.length ? 'stale' : 'fresh'} ${show(answer)}  (${ms} ms)`);
    for (const line of logged) console.log(`        log: ${line.replace(plain, '<a module that names no table>')}`);
  }
}
rmSync(root, { recursive: true, force: true });
