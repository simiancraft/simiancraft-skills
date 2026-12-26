// What the config loader does with a `sharedTables` value at startup. Each row writes a config file
// into a small git repository that tracks two schema files, then runs the checkout's own
// loadProjectConfig in a child process, as a driver's entry script does, and prints the child's
// exit code and the fault lines it wrote.
//
// Start it from the root of a checkout; it loads that checkout's config.ts, so the same file runs
// at the commit before the change (where the key is unknown) and at the change.
//
//   bun <this file>
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const CONFIG = join(process.cwd(), 'skills/fix-github-issue/lib/config.ts');
const DECLARATION = String.raw`export const (?<symbol>\w+)\s*=\s*pgTable\(\s*['"](?<name>[^'"]+)['"]`;

const made: string[] = [];
const scratch = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const gitIn = (cwd: string) => (...args: string[]) => {
  const result = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString().trim()}`);
  return result.stdout.toString().trim();
};

/** A repository tracking two table declarations, an enum-only schema file, and one module. */
function repository(extra?: (root: string, git: (...args: string[]) => string) => void): string {
  const root = scratch('startup-306-');
  const git = gitIn(root);
  git('init', '-q', '-b', 'development');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  const files: Record<string, string> = {
    'db/glyphs.sql.ts': "export const glyphs_table = pgTable('glyphs', {});\n",
    'db/prompts.sql.ts': "export const prompts_table =\n  pgTable(\n    \"prompts\", {});\n",
    'db/kinds.sql.ts': "export const kind = pgEnum('kind', ['a', 'b']);\n",
    'src/format.ts': 'export const format = 1;\n',
  };
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), body);
  }
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  extra?.(root, git);
  return root;
}

function start(root: string, sharedTables: unknown, omit = false): { exitCode: number; lines: string[] } {
  const project: Record<string, unknown> = {
    name: 'x',
    repo: 'example/repo',
    remote: 'origin',
    baseBranch: 'development',
    evidenceBranch: 'evidence',
    checkCommand: 'true',
    installCommand: 'true',
    conventionDocs: [],
    sizingScale: 'none',
    sharedServices: [],
    portBase: 41000,
    portSpan: 1000,
    pathAliases: [],
    sourceExtensions: ['.ts'],
    alwaysInvalidates: [],
    touchPaths: { migration: [], ci: [] },
    worktreeRoot: '../loop-lanes',
  };
  if (!omit) project.sharedTables = sharedTables;
  // A regular expression object cannot pass through JSON; write it as source.
  const body = JSON.stringify(project).replace('"__REGEXP__"', '/pgTable/');
  writeFileSync(join(root, 'loop.config.ts'), `export default { project: ${body} };\n`);
  const options = { invokeRoot: root, repoRoot: root, fileName: 'loop.config.ts', positiveIntegers: [], help: [] };
  const run = Bun.spawnSync(
    [
      process.execPath,
      '-e',
      `import { loadProjectConfig, PIPELINE_DEFAULTS } from ${JSON.stringify(CONFIG)};
       const loaded = await loadProjectConfig({ ...${JSON.stringify(options)}, defaults: PIPELINE_DEFAULTS });
       console.log('started; project.sharedTables is ' + (loaded.project.sharedTables === undefined ? 'absent' : 'set'));`,
    ],
    { stdout: 'pipe', stderr: 'pipe', cwd: root },
  );
  const lines = (run.stdout.toString() + run.stderr.toString())
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.includes('sharedTables') || line.startsWith('started'))
    .map((line) => line.replaceAll(root, '<repository>'));
  return { exitCode: run.exitCode, lines };
}

type Row = { label: string; expect: 'starts' | 'refuses'; value?: unknown; omit?: boolean; root?: () => string };
const good = { declaredIn: ['.sql.ts'], declaration: DECLARATION };
const rows: Row[] = [
  { label: 'the key omitted', expect: 'starts', omit: true },
  { label: "declaredIn ['.sql.ts'] and the pgTable pattern (2 tables in 3 matched files)", expect: 'starts', value: good },
  { label: "declaredIn ['db/'], a prefix: one declaring file among those matched is enough", expect: 'starts', value: { ...good, declaredIn: ['db/'] } },
  { label: "declaredIn ['db/kinds.sql.ts', 'db/glyphs.sql.ts']: an enum-only file beside a declaring one", expect: 'starts', value: { ...good, declaredIn: ['db/kinds.sql.ts', 'db/glyphs.sql.ts'] } },
  { label: 'null', expect: 'refuses', value: null },
  { label: 'an array', expect: 'refuses', value: [] },
  { label: "a string ('db/')", expect: 'refuses', value: 'db/' },
  { label: 'an empty object', expect: 'refuses', value: {} },
  { label: 'declaredIn alone', expect: 'refuses', value: { declaredIn: ['.sql.ts'] } },
  { label: 'declaration alone', expect: 'refuses', value: { declaration: DECLARATION } },
  { label: 'declaredIn empty', expect: 'refuses', value: { ...good, declaredIn: [] } },
  { label: 'declaredIn a string, not an array', expect: 'refuses', value: { ...good, declaredIn: '.sql.ts' } },
  { label: 'declaredIn holding an empty pattern', expect: 'refuses', value: { ...good, declaredIn: ['.sql.ts', ''] } },
  { label: 'declaredIn holding a number', expect: 'refuses', value: { ...good, declaredIn: [1] } },
  { label: 'declaration empty', expect: 'refuses', value: { ...good, declaration: '' } },
  { label: 'declaration a regular expression object, not its source', expect: 'refuses', value: { ...good, declaration: '__REGEXP__' } },
  { label: "declaration that is not a regular expression ('pgTable(')", expect: 'refuses', value: { ...good, declaration: 'pgTable(' } },
  { label: 'declaration with no named group', expect: 'refuses', value: { ...good, declaration: 'pgTable' } },
  { label: 'declaration with the symbol group only', expect: 'refuses', value: { ...good, declaration: '(?<symbol>\\w+) = pgTable' } },
  { label: 'declaration with the name group only', expect: 'refuses', value: { ...good, declaration: "pgTable\\('(?<name>\\w+)'" } },
  { label: "declaredIn that matches no tracked file ('schema/')", expect: 'refuses', value: { ...good, declaredIn: ['schema/'] } },
  {
    label: 'declaredIn that matches only a file nobody tracks',
    expect: 'refuses',
    value: { ...good, declaredIn: ['.schema.ts'] },
    root: () =>
      repository((root) => writeFileSync(join(root, 'draft.schema.ts'), "export const drafts_table = pgTable('drafts', {});\n")),
  },
  { label: 'a pattern that derives no table from the files matched', expect: 'refuses', value: { ...good, declaration: 'model (?<symbol>\\w+) as (?<name>\\w+)' } },
  { label: "declaredIn that matches the enum-only file alone ('db/kinds.sql.ts')", expect: 'refuses', value: { ...good, declaredIn: ['db/kinds.sql.ts'] } },
  {
    label: 'a matched declaration path that is a directory in the checkout',
    expect: 'refuses',
    value: good,
    root: () =>
      repository((root) => {
        rmSync(join(root, 'db/kinds.sql.ts'));
        mkdirSync(join(root, 'db/kinds.sql.ts'));
      }),
  },
  {
    label: 'a tracked symbolic link among the matched files, pointing at a declaring file outside the tree',
    expect: 'starts',
    value: good,
    root: () =>
      repository((root, git) => {
        writeFileSync(join(root, '..', 'outside-306.sql.ts'), "export const outside_table = pgTable('outside', {});\n");
        symlinkSync('../outside-306.sql.ts', join(root, 'db/link.sql.ts'));
        git('add', 'db/link.sql.ts');
        git('commit', '-q', '-m', 'link');
      }),
  },
  {
    label: 'the config directory is not a git repository',
    expect: 'refuses',
    value: good,
    root: () => {
      const root = scratch('startup-306-plain-');
      mkdirSync(join(root, 'db'));
      writeFileSync(join(root, 'db/glyphs.sql.ts'), "export const glyphs_table = pgTable('glyphs', {});\n");
      return root;
    },
  },
];

const shared = repository();
let asExpected = 0;
rows.forEach((row, index) => {
  const result = start(row.root ? row.root() : shared, row.value, row.omit);
  const outcome = result.exitCode === 0 ? 'starts' : 'refuses';
  if (outcome === row.expect) asExpected++;
  console.log(`row ${String(index + 1).padStart(2, '0')}  ${row.label}`);
  console.log(`      exit ${result.exitCode}: ${outcome}; expected under the change: ${row.expect}  ${outcome === row.expect ? 'AS EXPECTED' : 'DIFFERS'}`);
  for (const line of result.lines) console.log(`      ${line.trim()}`);
});
for (const dir of made) rmSync(dir, { recursive: true, force: true });
try {
  rmSync(join(tmpdir(), 'outside-306.sql.ts'), { force: true });
} catch {}
console.log(`${rows.length} rows; ${asExpected} as expected under the change`);
