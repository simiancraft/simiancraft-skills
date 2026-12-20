/**
 * Probe for issue #181: does the judgement a resume makes of the commits since the proved head agree
 * with the judgement a live run made of the same merges as it made them?
 *
 *   bun 00181-2026-12-20-live-versus-resume-probe.ts <checkout>
 *
 * For each row it cuts a real bare remote, a lane proved at P, and a second clone that lands the
 * base's movement. Then:
 *
 *   live:   the checkout's own `catchUp`, once per movement, as the run that later dies would have
 *           called it: it judges the overlap on the tree before the merge and on the merged tree,
 *           compares the branch's patch id across the merge, merges, and pushes.
 *   resume: the checkout's own `caughtUpSinceProof(ctx, lane, P)`, once, on the tree the last merge
 *           left, which is all a resume has on disk.
 *
 * `catchUp` is read out of pipeline.ts and evaluated with its collaborators passed in. Real among
 * them: `fetchBase`, `behindBase`, `behindBeyondNoise`, `staleAgainstBase`, `sh`, and the private
 * `netChangeId`. Stand-ins: the stop and lease checks and the tracker move (no-ops), and
 * `updateFromBase`, which here runs the same `git merge --no-edit <base>` and `git push` without the
 * lane-ownership check. Nothing is loaded from a test file.
 *
 * The second section hands `caughtUpSinceProof` recorded heads and lane histories that are not
 * catch-ups at all.
 */
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const checkout = resolve(process.argv[2] ?? '.');
const lib = join(checkout, 'skills/fix-github-issue/lib');

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0)
    throw new Error(`git ${args.join(' ')} in ${cwd}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

const pipeline = await import(join(lib, 'pipeline.ts'));
const shell = await import(join(lib, 'shell.ts'));
const staleness = await import(join(lib, 'staleness.ts'));

function sourceOf(file: string, name: string): string {
  const source = readFileSync(join(lib, file), 'utf8');
  const start = new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, 'm').exec(source);
  if (!start) throw new Error(`${file} has no function ${name}`);
  const end = source.indexOf('\n}\n', start.index);
  return source.slice(start.index, end + 2).replace(/^export /, '');
}

// biome-ignore lint/suspicious/noExplicitAny: functions built from source text have no static type.
function load(file: string, names: string[], deps: Record<string, unknown>): any {
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(
    names.map((name) => sourceOf(file, name)).join('\n'),
  );
  return new Function(...Object.keys(deps), `${js}\nreturn {${names.join(',')}};`)(
    ...Object.values(deps),
  );
}

const noop = () => {};
const { catchUp } = load('pipeline.ts', ['netChangeId', 'catchUp'], {
  yieldToStop: async () => {},
  holdLease: noop,
  move: noop,
  sh: shell.sh,
  fetchBase: staleness.fetchBase,
  behindBase: staleness.behindBase,
  behindBeyondNoise: staleness.behindBeyondNoise,
  staleAgainstBase: staleness.staleAgainstBase,
  updateFromBase: (ctx: unknown, cwd: string, baseSha: string) => {
    try {
      shell.sh(ctx, ['git', 'merge', '--no-edit', baseSha], cwd);
    } catch {
      try {
        shell.sh(ctx, ['git', 'merge', '--abort'], cwd);
      } catch {}
      return false;
    }
    shell.sh(ctx, ['git', 'push', 'origin', 'HEAD'], cwd);
    return true;
  },
});

const FILES: Record<string, string> = {
  'package.json': `${JSON.stringify({ name: 'fixture', version: '1.0.0', dependencies: { 'left-pad': '1.0.0' } }, null, 2)}\n`,
  'bun.lock': 'lock 1\n',
  'CHANGELOG.md': '# 1.0.0\n',
  'src/feature.ts': [
    "import { shared } from './shared';",
    "import { middle } from './middle';",
    "import { config } from './config';",
    "import { button } from './button';",
    "import { util } from '~/lib/util';",
    '',
    '// one',
    '// two',
    '// three',
    '// four',
    '// five',
    '// six',
    '',
    'export const feature = shared + middle + config + button + util;',
    '',
  ].join('\n'),
  'src/shared.ts': 'export const shared = 1;\n',
  'src/middle.ts': "import { deep } from './deep';\nexport const middle = deep;\n",
  'src/deep.ts': 'export const deep = 1;\n',
  'src/config/index.ts': "import { values } from './values';\nexport const config = values;\n",
  'src/config/values.ts': 'export const values = 1;\n',
  'src/button.ts': 'export const button = 1;\n',
  'src/lib/util.ts': 'export const util = 1;\n',
  'src/unrelated.ts': 'export const unrelated = 1;\n',
  'src/other.ts': 'export const other = 1;\n',
};

function put(dir: string, file: string, body: string): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), body);
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'probe-181-'));
  const remote = join(root, 'remote.git');
  const lane = join(root, 'lane');
  const other = join(root, 'other');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(root, 'clone', '-q', remote, lane);
  const identify = (dir: string) => {
    git(dir, 'config', 'user.email', 'probe@example.com');
    git(dir, 'config', 'user.name', 'probe');
    git(dir, 'config', 'commit.gpgsign', 'false');
  };
  identify(lane);
  for (const [file, body] of Object.entries(FILES)) put(lane, file, body);
  git(lane, 'add', '.');
  git(lane, 'commit', '-q', '-m', 'first');
  git(lane, 'push', '-q', '-u', 'origin', 'main');
  git(root, 'clone', '-q', remote, other);
  identify(other);
  git(lane, 'switch', '-q', '-c', 'fix/feature-12');
  put(lane, 'src/feature.ts', FILES['src/feature.ts'].replace('+ util;', '+ util + 1;'));
  git(lane, 'commit', '-q', '-am', 'fix the feature');
  git(lane, 'push', '-q', '-u', 'origin', 'fix/feature-12');
  const ctx = {
    repoRoot: lane,
    dryRun: false,
    project: {
      repo: 'example/repo',
      remote: 'origin',
      baseBranch: 'main',
      alwaysInvalidates: ['bun.lock', 'package.json'],
      releaseArtifacts: ['CHANGELOG.md'],
      pathAliases: [{ prefix: '~/', dir: 'src/' }],
      sourceExtensions: ['.ts', '.tsx'],
      platformExtensions: ['.ios', '.android'],
    },
    log: noop,
  };
  return { root, lane, other, ctx, proved: git(lane, 'rev-parse', 'HEAD') };
}

type Move = (dir: string) => void;
const edit =
  (file: string, body: string): Move =>
  (dir) =>
    put(dir, file, body);
const remove =
  (file: string): Move =>
  (dir) =>
    rmSync(join(dir, file));
const all =
  (...moves: Move[]): Move =>
  (dir) => {
    for (const move of moves) move(dir);
  };

const manifest = (over: Record<string, unknown>) =>
  `${JSON.stringify({ name: 'fixture', version: '1.0.0', dependencies: { 'left-pad': '1.0.0' }, ...over }, null, 2)}\n`;

const ROWS: Array<{ title: string; moves: Move[] }> = [
  { title: 'edits a file the change does not reach', moves: [edit('src/unrelated.ts', 'export const unrelated = 2;\n')] },
  { title: 'adds a file the change does not reach', moves: [edit('src/fresh.ts', 'export const fresh = 1;\n')] },
  { title: 'edits a release artifact (CHANGELOG.md)', moves: [edit('CHANGELOG.md', '# 1.0.1\n')] },
  { title: 'bumps only the version in package.json', moves: [edit('package.json', manifest({ version: '1.0.1' }))] },
  { title: 'two catch-ups, each of a file the change does not reach', moves: [edit('src/unrelated.ts', 'export const unrelated = 2;\n'), edit('src/other.ts', 'export const other = 2;\n')] },
  { title: 'edits a module the change imports', moves: [edit('src/shared.ts', 'export const shared = 2;\n')] },
  { title: 'edits a module two imports deep', moves: [edit('src/deep.ts', 'export const deep = 2;\n')] },
  { title: 'edits a module reached through a path alias', moves: [edit('src/lib/util.ts', 'export const util = 2;\n')] },
  { title: 'edits the lockfile, a global invalidator', moves: [edit('bun.lock', 'lock 2\n')] },
  { title: 'changes a dependency in package.json', moves: [edit('package.json', manifest({ dependencies: { 'left-pad': '2.0.0' } }))] },
  { title: 'edits another hunk of the file the change edits (merges without conflict)', moves: [edit('src/feature.ts', `// a note from the base\n${FILES['src/feature.ts']}`)] },
  { title: 'adds src/config.ts, which takes over the import that reached src/config/index.ts', moves: [edit('src/config.ts', 'export const config = 2;\n')] },
  { title: 'adds a platform variant, src/button.ios.ts', moves: [edit('src/button.ios.ts', 'export const button = 2;\n')] },
  { title: 'adds src/config.ts and edits src/config/values.ts, which only the tree before the merge reaches', moves: [all(edit('src/config.ts', 'export const config = 2;\n'), edit('src/config/values.ts', 'export const values = 2;\n'))] },
  { title: 'stops src/middle.ts importing src/deep.ts and edits src/deep.ts', moves: [all(edit('src/middle.ts', 'export const middle = 2;\n'), edit('src/deep.ts', 'export const deep = 2;\n'))] },
  { title: 'two catch-ups: an unreached file, then a module the change imports', moves: [edit('src/unrelated.ts', 'export const unrelated = 2;\n'), edit('src/shared.ts', 'export const shared = 2;\n')] },
  { title: 'deletes a module the change imports', moves: [remove('src/shared.ts')] },
  { title: 'renames a module the change imports', moves: [(dir) => renameSync(join(dir, 'src/shared.ts'), join(dir, 'src/shared2.ts'))] },
  { title: 'deletes a module two imports deep', moves: [remove('src/deep.ts')] },
  { title: 'deletes a file the change does not reach', moves: [remove('src/unrelated.ts')] },
  { title: 'renames a file the change does not reach', moves: [(dir) => renameSync(join(dir, 'src/unrelated.ts'), join(dir, 'src/renamed.ts'))] },
  { title: 'two catch-ups: adds src/config.ts, then deletes it again', moves: [edit('src/config.ts', 'export const config = 2;\n'), remove('src/config.ts')] },
];

console.log(`checkout HEAD: ${git(checkout, 'rev-parse', 'HEAD')}`);
console.log(`working tree changes under skills/: ${git(checkout, 'status', '--porcelain', '--', 'skills') || 'none'}`);
for (const file of ['pipeline.ts', 'staleness.ts'])
  console.log(`${file} blob: ${git(checkout, 'hash-object', join(lib, file))}`);

console.log('\n## 1. The base moves, and the run that later dies catches up');
console.log('live = what `catchUp` returned at each merge; resume = what `caughtUpSinceProof` returns afterwards.\n');
const disagreements: string[] = [];
let n = 0;
for (const row of ROWS) {
  n += 1;
  const { root, lane, other, ctx, proved } = fixture();
  try {
    const live: string[] = [];
    let liveStale = false;
    for (const move of row.moves) {
      move(other);
      git(other, 'add', '-A');
      git(other, 'commit', '-q', '-m', 'base movement');
      git(other, 'push', '-q', 'origin', 'main');
      const since = git(lane, 'rev-parse', 'HEAD');
      const caught = await catchUp(ctx, { number: 12, labels: [] }, lane, since, noop, 'before the review');
      if (caught === null) live.push('no catch-up');
      else if (caught === 'conflict') {
        live.push('conflict');
        liveStale = true;
      } else if (caught.overlap.length > 0 || !caught.netChangeIntact) {
        liveStale = true;
        live.push(`stale (${caught.overlap.join(', ') || 'patch id changed'})`);
      } else live.push('clean');
    }
    const head = git(lane, 'rev-parse', 'HEAD');
    const since = pipeline.caughtUpSinceProof(ctx, lane, proved);
    const resume =
      since === null
        ? 'null (the lane is at the proved head)'
        : 'reprove' in since
          ? `reprove: ${since.reprove.replaceAll(proved.slice(0, 12), 'P').replaceAll(head.slice(0, 12), 'M')}`
          : `clean (before: ${since.before === proved ? 'P' : since.before}, after: ${since.after === head ? 'lane head' : since.after})`;
    const resumeKeeps = since !== null && !('reprove' in since);
    const relation = liveStale
      ? resumeKeeps
        ? 'LIVE STALE, RESUME KEEPS'
        : 'both send the proof back'
      : resumeKeeps
        ? 'both keep the proof'
        : 'resume is stricter';
    if (liveStale && resumeKeeps) disagreements.push(`${n}. ${row.title}`);
    console.log(`${n}. the base: ${row.title}`);
    console.log(`   live:   ${live.join('; then ')}`);
    console.log(`   resume: ${resume}`);
    console.log(`   => ${relation}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
console.log(`\nrows where a live merge found the proof stale and the resume keeps it: ${disagreements.length}`);
for (const line of disagreements) console.log(`  ${line}`);

console.log('\n## 2. Recorded heads and lane histories that are not catch-ups');
const ODD: Array<{
  title: string;
  arrange: (f: ReturnType<typeof fixture>) => string | undefined;
}> = [
  {
    title: 'a later commit on the lane edits a file the change does not otherwise touch',
    arrange: ({ lane, proved }) => {
      put(lane, 'src/other.ts', 'export const other = 9;\n');
      git(lane, 'commit', '-q', '-am', 'something else');
      return proved;
    },
  },
  {
    title: 'the catch-up merge commit itself carries an extra edit (an evil merge)',
    arrange: ({ lane, other, proved }) => {
      put(other, 'src/unrelated.ts', 'export const unrelated = 2;\n');
      git(other, 'commit', '-q', '-am', 'base movement');
      git(other, 'push', '-q', 'origin', 'main');
      git(lane, 'fetch', '-q', 'origin', 'main');
      git(lane, 'merge', '-q', '--no-commit', 'origin/main');
      put(lane, 'src/other.ts', 'export const other = 9;\n');
      git(lane, 'add', '-A');
      git(lane, 'commit', '-q', '-m', 'merge with an extra edit');
      return proved;
    },
  },
  {
    title: 'the lane merged a branch that is not the base',
    arrange: ({ lane, proved }) => {
      git(lane, 'switch', '-q', '-c', 'side', 'main');
      put(lane, 'src/side.ts', 'export const side = 1;\n');
      git(lane, 'add', '-A');
      git(lane, 'commit', '-q', '-m', 'side work');
      git(lane, 'switch', '-q', 'fix/feature-12');
      git(lane, 'merge', '-q', '--no-edit', 'side');
      return proved;
    },
  },
  {
    title: 'a commit after the proved head is reverted by the next (the tree is the proved one again)',
    arrange: ({ lane, proved }) => {
      put(lane, 'src/other.ts', 'export const other = 9;\n');
      git(lane, 'commit', '-q', '-am', 'something else');
      git(lane, 'revert', '--no-edit', 'HEAD');
      return proved;
    },
  },
  {
    title: 'a later commit changes only the spacing inside the line the change wrote (`util + 1` to `util+1`)',
    arrange: ({ lane, proved }) => {
      put(lane, 'src/feature.ts', FILES['src/feature.ts'].replace('+ util;', '+ util+1;'));
      git(lane, 'commit', '-q', '-am', 'respace');
      return proved;
    },
  },
  {
    title: 'a later commit changes only the spacing of a line elsewhere in the file the change edits',
    arrange: ({ lane, proved }) => {
      put(
        lane,
        'src/feature.ts',
        FILES['src/feature.ts'].replace('+ util;', '+ util + 1;').replace('// one', '//  one'),
      );
      git(lane, 'commit', '-q', '-am', 'respace elsewhere');
      return proved;
    },
  },
  {
    title: "the file records the base commit the branch was cut from, which is beneath the lane's head",
    arrange: ({ lane }) => git(lane, 'rev-parse', 'main'),
  },
  {
    title: 'the file records an earlier commit of the branch, with a later commit of the change on top',
    arrange: ({ lane, proved }) => {
      put(lane, 'src/feature.ts', FILES['src/feature.ts'].replace('+ util;', '+ util + 2;'));
      git(lane, 'commit', '-q', '-am', 'revise');
      return proved;
    },
  },
  {
    title: 'the file records the proved head in upper case',
    arrange: ({ proved }) => proved.toUpperCase(),
  },
  {
    title: 'the file records the id of a tree, not a commit',
    arrange: ({ lane }) => git(lane, 'rev-parse', 'HEAD^{tree}'),
  },
  {
    title: 'the file records a branch name that resolves (fix/feature-12)',
    arrange: () => 'fix/feature-12',
  },
  {
    title: 'the file records the proved head with a revision suffix (<sha>~0)',
    arrange: ({ proved }) => `${proved}~0`,
  },
];
n = 0;
for (const odd of ODD) {
  n += 1;
  const made = fixture();
  try {
    const recorded = odd.arrange(made);
    const head = git(made.lane, 'rev-parse', 'HEAD');
    const since = pipeline.caughtUpSinceProof(made.ctx, made.lane, recorded);
    const text =
      since === null
        ? 'null (the lane is at the proved head)'
        : 'reprove' in since
          ? `reprove: ${since.reprove.replaceAll(made.proved.slice(0, 12), 'P').replaceAll(head.slice(0, 12), 'lane head')}`
          : `clean (before: ${since.before === made.proved ? 'P' : since.before}, after: ${since.after === head ? 'lane head' : since.after})`;
    console.log(`${n}. ${odd.title}`);
    console.log(`   resume: ${text}`);
  } finally {
    rmSync(made.root, { recursive: true, force: true });
  }
}
