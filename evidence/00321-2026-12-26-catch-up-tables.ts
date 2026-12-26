// The pipeline's own catchUp over a real lane whose config declares shared tables: a repository, a
// bare remote, and a linked worktree on the lane's branch, as stop.test.ts builds one. The base then
// moves, and catchUp is asked what the movement reached since the proved commit; its `overlap` is
// what the driver reads to send a proof back or let it stand. Start it from the root of a checkout;
// it loads that checkout's pipeline.ts, fake tracker, and claims, so the same file runs at the
// commit before the change (which ignores the key) and at the change. Nothing leaves the temporary
// directory: the remote is a local bare repository and the tracker is the repository's in-memory
// fake. The harness is the stored catch-up probe of pull request 302 with a database-shaped tree.
//
//   bun <this file>
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const here = (file: string) => join(process.cwd(), 'skills', file);
const { FakeTracker, fakeIssue } = await import(here('carve-github-issue/lib/fake-tracker.ts'));
const { claim } = await import(here('carve-github-issue/lib/claims.ts'));
const { catchUp } = await import(here('fix-github-issue/lib/pipeline.ts'));

const DECLARATION = String.raw`export const (?<symbol>\w+)\s*=\s*pgTable\(\s*['"](?<name>[^'"]+)['"]`;
type Files = Record<string, string>;
type Scene = { label: string; base: Files; lane: Files; lands: Files; artifacts?: string[]; skipNoise?: boolean; noKey?: boolean };

const made: string[] = [];

async function run(scene: Scene, number: number): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), 'catch-up-306-'));
  made.push(root);
  const cwd = join(root, 'wt', `issue-${number}`);
  // The remote sits outside the repository, so `git add .` there never picks it up.
  const remoteRoot = mkdtempSync(join(tmpdir(), 'catch-up-306-remote-'));
  made.push(remoteRoot);
  const remote = join(remoteRoot, 'remote.git');
  let at = root;
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(['git', ...args], { cwd: at, stdout: 'pipe', stderr: 'pipe' });
    if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`);
    return result.stdout.toString().trim();
  };
  const write = (files: Files) => {
    for (const [file, body] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), body);
    }
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  write({
    'db/glyphs.sql.ts': "export const glyphs_table = pgTable('glyphs', {});\n",
    'db/prompts.sql.ts': "export const prompts_table = pgTable('prompts', {});\n",
    'db/glyphs/query.ts': "import { glyphs_table } from '../glyphs.sql';\nexport const glyphs = (db) => db.select().from(glyphs_table);\n",
    'db/glyphs/mutation.ts': "import { glyphs_table } from '../glyphs.sql';\nexport const updateGlyph = (db) => db.update(glyphs_table);\n",
    'db/prompts/mutation.ts': "import { prompts_table } from '../prompts.sql';\nexport const updatePrompt = (db) => db.update(prompts_table);\n",
    'src/unrelated.ts': 'export const unrelated = 1;\n',
    ...scene.base,
  });
  git('add', '.');
  git('commit', '-q', '-m', 'initial');
  git('init', '-q', '--bare', remote);
  git('remote', 'add', 'origin', remote);
  git('push', '-q', 'origin', 'main');
  git('switch', '-q', '-c', 'fix/test');
  write(scene.lane);
  git('add', '.');
  git('commit', '-q', '-m', 'lane');
  git('push', '-q', 'origin', 'HEAD');
  const head = git('rev-parse', 'HEAD');
  git('switch', '-q', 'main');
  write(scene.lands);
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  git('push', '-q', 'origin', 'main');
  git('worktree', 'add', '-q', cwd, 'fix/test');
  at = cwd;

  const lines: string[] = [];
  const io = new FakeTracker('loop-bot', [fakeIssue(number)]);
  const ctx = {
    botLogin: 'loop-bot',
    runId: 'host-1-1',
    dryRun: false,
    dryRunLog: [],
    repoRoot: root,
    project: {
      repo: 'o/r',
      remote: 'origin',
      baseBranch: 'main',
      worktreeRoot: 'wt',
      alwaysInvalidates: ['bun.lock'],
      releaseArtifacts: scene.artifacts ?? [],
      pathAliases: [],
      sourceExtensions: ['.ts'],
      ...(scene.noKey ? {} : { sharedTables: { declaredIn: ['.sql.ts'], declaration: DECLARATION } }),
    },
    log: (message: string) => {
      if (message.includes('import closure') || message.includes('table')) lines.push(`log: ${message}`);
    },
    io,
  } as never;
  const handle = await claim(ctx, io, number, 'working');
  if (handle === 'busy') throw new Error('busy');
  try {
    const result = await catchUp(
      ctx,
      { number, title: 'test', labels: [] },
      cwd,
      head,
      (message: string) => lines.push(`said: ${message}`),
      'before the review',
      { skipNoise: scene.skipNoise ?? false },
    );
    if (result === null || result === 'conflict') lines.push(`catchUp returned ${result}`);
    else
      lines.push(
        `catchUp returned overlap=${JSON.stringify(result.overlap)} netChangeIntact=${result.netChangeIntact} merged=${result.before !== result.after}`,
      );
    lines.push(`lane head ${git('rev-parse', 'HEAD') === head ? 'unchanged' : 'moved by the merge'}; remote branch ${git('--git-dir', remote, 'rev-parse', 'refs/heads/fix/test') === head ? 'unchanged' : 'pushed'}`);
  } finally {
    handle.release();
  }
  return lines;
}

const TICK = '`';
const READER: Files = { 'db/glyphs/query.ts': "import { glyphs_table } from '../glyphs.sql';\nexport const glyphs = (db) => db.select().from(glyphs_table).limit(10);\n" };
const WRITER: Files = { 'db/glyphs/mutation.ts': "import { glyphs_table } from '../glyphs.sql';\nexport const updateGlyph = (db) => db.update(glyphs_table).returning();\n" };
const OTHER: Files = { 'db/prompts/mutation.ts': "import { prompts_table } from '../prompts.sql';\nexport const updatePrompt = (db) => db.update(prompts_table).returning();\n" };
const UNRELATED: Files = { 'src/unrelated.ts': 'export const unrelated = 2;\n' };
const NO_TABLE: Files = { 'src/unrelated.ts': 'export const unrelated = 3;\n' };
const CHANGELOG: Files = { 'changelog/1.0.1.md': '# 1.0.1\nglyphs_table gained a column\n' };

const scenes: Scene[] = [
  { label: 'the change edits the reader; the base edits the writer of the same table', base: {}, lane: READER, lands: WRITER },
  { label: 'the same pair with no sharedTables in the config', base: {}, lane: READER, lands: WRITER, noKey: true },
  { label: 'the change edits the reader; the base edits a module naming another table', base: {}, lane: READER, lands: OTHER },
  { label: 'the change edits the reader; the base edits a module naming no table', base: {}, lane: READER, lands: UNRELATED },
  { label: 'the change names no table; the base edits the writer', base: {}, lane: { 'src/other.ts': 'export const other = 1;\n' }, lands: WRITER },
  { label: 'the change edits the reader; the base adds SQL text naming the table', base: {}, lane: READER, lands: { 'db/report.ts': `export const count = (sql) => sql${TICK}select count(*) from glyphs${TICK};\n` } },
  { label: 'the change edits the reader; the base empties the writer, which no longer names the table', base: {}, lane: READER, lands: { 'db/glyphs/mutation.ts': '' } },
  { label: 'the change edits the reader; the base adds a name built at run time', base: {}, lane: READER, lands: { 'db/dynamic.ts': 'export const from = (sql, relation) => sql.identifier(relation);\n' } },
  { label: 'the change builds a name at run time; the base edits a module naming another table', base: {}, lane: { 'db/dynamic.ts': 'export const run = (sql, query) => sql.raw(query);\n' }, lands: OTHER },
  { label: 'the change edits the reader; the base changes the lockfile and the writer', base: { 'bun.lock': 'lock 1\n' }, lane: READER, lands: { ...WRITER, 'bun.lock': 'lock 2\n' } },
  { label: 'landing, release noise only, and the noise spells the symbol', base: {}, lane: READER, lands: CHANGELOG, artifacts: ['changelog/'], skipNoise: true },
  { label: 'landing, release noise and the writer', base: {}, lane: READER, lands: { ...CHANGELOG, ...WRITER }, artifacts: ['changelog/'], skipNoise: true },
  { label: 'landing; the base edits a module naming no table', base: {}, lane: READER, lands: NO_TABLE, skipNoise: true },
];

let index = 0;
for (const scene of scenes) {
  index++;
  const id = String(index).padStart(2, '0');
  let lines: string[];
  try {
    lines = await run(scene, index);
  } catch (error) {
    lines = [`THREW ${(error as Error).message.split('\n')[0]}`];
  }
  console.log(`scene ${id}  ${scene.label}`);
  for (const line of lines) console.log(`      ${line}`);
}
for (const dir of made) rmSync(dir, { recursive: true, force: true });
console.log(`${scenes.length} scenes`);
