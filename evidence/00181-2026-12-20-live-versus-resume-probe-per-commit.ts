/**
 * Probe for issue #181: does the judgement a resume makes of the commits since the proved head agree
 * with the judgement a live run made of the same merges as it made them?
 *
 *   bun 00181-2026-12-20-live-versus-resume-probe-per-commit.ts <checkout> [seed] [count]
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
 *
 * The third section draws histories of one to three catch-ups from a seeded generator and compares
 * the two judgements on each, as the first section does on its fixed rows.
 *
 * Rows 1 to 22 of the first section and 1 to 12 of the second are those of
 * 00181-2026-12-20-live-versus-resume-probe.ts, unchanged and in the same order.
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
  { title: 'two catch-ups: edits a module the change imports, then puts it back', moves: [edit('src/shared.ts', 'export const shared = 2;\n'), edit('src/shared.ts', FILES['src/shared.ts'])] },
  { title: 'three catch-ups: edits a module the change imports, puts it back, then an unreached file', moves: [edit('src/shared.ts', 'export const shared = 2;\n'), edit('src/shared.ts', FILES['src/shared.ts']), edit('src/unrelated.ts', 'export const unrelated = 2;\n')] },
  { title: 'three catch-ups: an imported module set to 2, then to 3, then to 2 again', moves: [edit('src/shared.ts', 'export const shared = 2;\n'), edit('src/shared.ts', 'export const shared = 3;\n'), edit('src/shared.ts', 'export const shared = 2;\n')] },
  { title: 'two catch-ups: edits the lockfile, then puts it back', moves: [edit('bun.lock', 'lock 2\n'), edit('bun.lock', FILES['bun.lock'])] },
  { title: 'two catch-ups: edits src/deep.ts, then stops src/middle.ts importing it and puts src/deep.ts back', moves: [edit('src/deep.ts', 'export const deep = 2;\n'), all(edit('src/middle.ts', 'export const middle = 2;\n'), edit('src/deep.ts', FILES['src/deep.ts']))] },
  { title: 'three catch-ups: adds src/config.ts, deletes it again, then an unreached file', moves: [edit('src/config.ts', 'export const config = 2;\n'), remove('src/config.ts'), edit('src/unrelated.ts', 'export const unrelated = 2;\n')] },
  { title: 'two catch-ups: adds a file the change does not reach, then deletes it again', moves: [edit('src/extra.ts', 'export const extra = 1;\n'), remove('src/extra.ts')] },
  { title: 'two catch-ups: adds a platform variant, src/button.ios.ts, then empties its export back to the plain one', moves: [edit('src/button.ios.ts', 'export const button = 2;\n'), edit('src/button.ios.ts', 'export const button = 1;\n')] },
  { title: 'three catch-ups, each of a file the change does not reach', moves: [edit('src/unrelated.ts', 'export const unrelated = 2;\n'), edit('src/other.ts', 'export const other = 2;\n'), edit('src/fresh.ts', 'export const fresh = 1;\n')] },
];

/** The base lands one movement. */
function land(other: string, move: Move): void {
  move(other);
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'base movement');
  git(other, 'push', '-q', 'origin', 'main');
}

/** The lane merges the base as `updateFromBase` does. */
function mergeBase(lane: string): void {
  git(lane, 'fetch', '-q', 'origin', 'main');
  git(lane, 'merge', '-q', '--no-edit', 'origin/main');
}

/** A sibling branch is merged into the lane, and only afterwards lands on the base. */
function sibling(lane: string, other: string, proved: string, file: string, body: string): string {
  git(other, 'switch', '-q', '-c', 'fix/sibling-13');
  put(other, file, body);
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'sibling work');
  git(other, 'push', '-q', 'origin', 'fix/sibling-13');
  git(lane, 'fetch', '-q', 'origin', 'fix/sibling-13');
  git(lane, 'merge', '-q', '--no-edit', 'FETCH_HEAD');
  git(other, 'switch', '-q', 'main');
  git(other, 'merge', '-q', '--no-ff', '--no-edit', 'fix/sibling-13');
  git(other, 'push', '-q', 'origin', 'main');
  return proved;
}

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
  {
    title: 'the proved change wrote the string "a b"; a later ordinary commit rewrites it as "ab"',
    arrange: ({ lane }) => {
      put(lane, 'src/feature.ts', FILES['src/feature.ts'].replace('+ util;', '+ util + "a b";'));
      git(lane, 'commit', '-q', '-am', 'write the string');
      const recorded = git(lane, 'rev-parse', 'HEAD');
      put(lane, 'src/feature.ts', FILES['src/feature.ts'].replace('+ util;', '+ util + "ab";'));
      git(lane, 'commit', '-q', '-am', 'respace the string');
      return recorded;
    },
  },
  {
    title: 'a clean catch-up, then an ordinary commit on top of it',
    arrange: ({ lane, other, proved }) => {
      land(other, edit('src/unrelated.ts', 'export const unrelated = 2;\n'));
      mergeBase(lane);
      put(lane, 'src/other.ts', 'export const other = 9;\n');
      git(lane, 'commit', '-q', '-am', 'something else');
      return proved;
    },
  },
  {
    title: 'an ordinary commit, then a clean catch-up on top of it',
    arrange: ({ lane, other, proved }) => {
      put(lane, 'src/other.ts', 'export const other = 9;\n');
      git(lane, 'commit', '-q', '-am', 'something else');
      land(other, edit('src/unrelated.ts', 'export const unrelated = 2;\n'));
      mergeBase(lane);
      return proved;
    },
  },
  {
    title: 'the catch-up merge commit carries a spacing-only edit to the line the change wrote (`util + 1` to `util+1`)',
    arrange: ({ lane, other, proved }) => {
      land(other, edit('src/unrelated.ts', 'export const unrelated = 2;\n'));
      git(lane, 'fetch', '-q', 'origin', 'main');
      git(lane, 'merge', '-q', '--no-commit', 'origin/main');
      put(lane, 'src/feature.ts', FILES['src/feature.ts'].replace('+ util;', '+ util+1;'));
      git(lane, 'add', '-A');
      git(lane, 'commit', '-q', '-m', 'merge with a respacing');
      return proved;
    },
  },
  {
    title: 'the base edited the line the change wrote; the catch-up conflicted and was resolved by hand to the lane\'s side',
    arrange: ({ lane, other, proved }) => {
      land(other, edit('src/feature.ts', FILES['src/feature.ts'].replace('+ util;', '+ util + 7;')));
      git(lane, 'fetch', '-q', 'origin', 'main');
      Bun.spawnSync(['git', 'merge', '--no-edit', 'origin/main'], { cwd: lane });
      git(lane, 'checkout', '--ours', 'src/feature.ts');
      git(lane, 'add', '-A');
      git(lane, 'commit', '-q', '-m', 'merge, conflict resolved by hand');
      return proved;
    },
  },
  {
    title: 'the base was merged with the `ours` strategy, which records the merge and takes nothing from it',
    arrange: ({ lane, other, proved }) => {
      land(other, edit('src/unrelated.ts', 'export const unrelated = 2;\n'));
      git(lane, 'fetch', '-q', 'origin', 'main');
      git(lane, 'merge', '-q', '--no-edit', '-s', 'ours', 'origin/main');
      return proved;
    },
  },
  {
    title: 'the proved head was merged into the base from the side: the lane head\'s first parent is the base, its second the proved head',
    arrange: ({ lane, other, proved }) => {
      land(other, edit('src/unrelated.ts', 'export const unrelated = 2;\n'));
      git(lane, 'fetch', '-q', 'origin', 'main');
      git(lane, 'switch', '-q', '--detach', 'origin/main');
      git(lane, 'merge', '-q', '--no-edit', proved);
      git(lane, 'branch', '-f', 'fix/feature-12', 'HEAD');
      git(lane, 'switch', '-q', 'fix/feature-12');
      return proved;
    },
  },
  {
    title: 'one merge commit with three parents: the lane, the base, and a side branch',
    arrange: ({ lane, other, proved }) => {
      land(other, edit('src/unrelated.ts', 'export const unrelated = 2;\n'));
      git(lane, 'fetch', '-q', 'origin', 'main');
      git(lane, 'switch', '-q', '-c', 'side', 'main');
      put(lane, 'src/side.ts', 'export const side = 1;\n');
      git(lane, 'add', '-A');
      git(lane, 'commit', '-q', '-m', 'side work');
      git(lane, 'switch', '-q', 'fix/feature-12');
      git(lane, 'merge', '-q', '--no-edit', 'origin/main', 'side');
      return proved;
    },
  },
  {
    title: 'the lane merged a sibling branch that the base has since taken in; it added a file the change does not reach',
    arrange: ({ lane, other, proved }) => sibling(lane, other, proved, 'src/side.ts', 'export const side = 1;\n'),
  },
  {
    title: 'the lane merged a sibling branch that the base has since taken in; it edited a module the change imports',
    arrange: ({ lane, other, proved }) => sibling(lane, other, proved, 'src/shared.ts', 'export const shared = 2;\n'),
  },
  {
    title: 'a catch-up of a base commit that is not the tip: the base has moved again since, into a module the change imports',
    arrange: ({ lane, other, proved }) => {
      land(other, edit('src/unrelated.ts', 'export const unrelated = 2;\n'));
      mergeBase(lane);
      land(other, edit('src/shared.ts', 'export const shared = 2;\n'));
      return proved;
    },
  },
  {
    title: 'two clean catch-ups; the file records the head between them',
    arrange: ({ lane, other }) => {
      land(other, edit('src/unrelated.ts', 'export const unrelated = 2;\n'));
      mergeBase(lane);
      const recorded = git(lane, 'rev-parse', 'HEAD');
      land(other, edit('src/other.ts', 'export const other = 2;\n'));
      mergeBase(lane);
      return recorded;
    },
  },
  {
    title: 'a catch-up that reached an imported module, a reproof recorded at that merge, then a clean catch-up',
    arrange: ({ lane, other }) => {
      land(other, edit('src/shared.ts', 'export const shared = 2;\n'));
      mergeBase(lane);
      const recorded = git(lane, 'rev-parse', 'HEAD');
      land(other, edit('src/other.ts', 'export const other = 2;\n'));
      mergeBase(lane);
      return recorded;
    },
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
          ? `reprove: ${since.reprove
              .replaceAll(made.proved.slice(0, 12), 'P')
              .replaceAll(head.slice(0, 12), 'lane head')
              .replaceAll(typeof recorded === 'string' && /^[0-9a-f]{40}$/.test(recorded) ? recorded.slice(0, 12) : 'no such text', 'the recorded head')}`
          : `clean (before: ${since.before === made.proved ? 'P' : since.before === recorded ? 'the recorded head' : since.before}, after: ${since.after === head ? 'lane head' : since.after})`;
    console.log(`${n}. ${odd.title}`);
    console.log(`   resume: ${text}`);
  } finally {
    rmSync(made.root, { recursive: true, force: true });
  }
}

console.log('\n## 3. Generated histories of one to three catch-ups');
// A base movement here sets one path to one of a few bodies, or removes it. The line the change
// wrote is never among them, so no merge conflicts; a conflict ends a live run another way.
const BODIES: Record<string, Array<string | null>> = {
  'src/shared.ts': [FILES['src/shared.ts'], 'export const shared = 2;\n', null],
  'src/deep.ts': [FILES['src/deep.ts'], 'export const deep = 2;\n', null],
  'src/middle.ts': [FILES['src/middle.ts'], 'export const middle = 2;\n'],
  'src/lib/util.ts': [FILES['src/lib/util.ts'], 'export const util = 2;\n'],
  'src/config/index.ts': [FILES['src/config/index.ts'], 'export const config = 3;\n'],
  'src/config/values.ts': [FILES['src/config/values.ts'], 'export const values = 2;\n', null],
  'src/config.ts': [null, 'export const config = 2;\n', "import { values } from './config/values';\nexport const config = values;\n"],
  'src/button.ts': [FILES['src/button.ts'], 'export const button = 2;\n'],
  'src/button.ios.ts': [null, 'export const button = 2;\n'],
  'src/unrelated.ts': [FILES['src/unrelated.ts'], 'export const unrelated = 2;\n', null],
  'src/other.ts': [FILES['src/other.ts'], 'export const other = 2;\n', null],
  'src/fresh.ts': [null, 'export const fresh = 1;\n', 'export const fresh = 2;\n'],
  'src/feature.ts': [FILES['src/feature.ts'], `// a note from the base\n${FILES['src/feature.ts']}`],
  'bun.lock': [FILES['bun.lock'], 'lock 2\n'],
  'CHANGELOG.md': [FILES['CHANGELOG.md'], '# 1.0.1\n'],
  'package.json': [FILES['package.json'], manifest({ version: '1.0.1' }), manifest({ dependencies: { 'left-pad': '2.0.0' } })],
};
const PATHS = Object.keys(BODIES);
const seed = Number(process.argv[3] ?? 181);
const count = Number(process.argv[4] ?? 300);
let state = seed >>> 0;
// mulberry32: the same seed draws the same histories on any machine.
function random(): number {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(from: T[]): T => from[Math.floor(random() * from.length)];
const show = (body: string | null) => (body === null ? 'removed' : JSON.stringify(body.split('\n')[0].slice(0, 28)));

console.log(`seed: ${seed}; histories: ${count}`);
const tally = { 'both keep the proof': 0, 'both send the proof back': 0, 'resume is stricter': 0, 'LIVE STALE, RESUME KEEPS': 0 };
const lengths: Record<number, number> = { 1: 0, 2: 0, 3: 0 };
const liveCleanThroughout: string[] = [];
const kept: string[] = [];
for (let i = 1; i <= count; i += 1) {
  const { root, lane, other, ctx, proved } = fixture();
  try {
    const now: Record<string, string | null> = Object.fromEntries(PATHS.map((path) => [path, BODIES[path][0]]));
    const touched: string[] = [];
    const steps = 1 + Math.floor(random() * 3);
    lengths[steps] += 1;
    const told: string[] = [];
    const live: string[] = [];
    let liveStale = false;
    for (let step = 0; step < steps; step += 1) {
      const changes: string[] = [];
      for (let k = 1 + Math.floor(random() * 2); k > 0; k -= 1) {
        // Half the time, go back to a path an earlier catch-up moved: that is where a net
        // movement and a per-merge movement part ways.
        const path = touched.length > 0 && random() < 0.5 ? pick(touched) : pick(PATHS);
        const body = pick(BODIES[path].filter((candidate) => candidate !== now[path]));
        now[path] = body;
        if (body === null) rmSync(join(other, path));
        else put(other, path, body);
        if (!touched.includes(path)) touched.push(path);
        changes.push(`${path} ${show(body)}`);
      }
      if (git(other, 'status', '--porcelain') === '') {
        told.push(`(${changes.join(', ')}: no net change, nothing landed)`);
        continue;
      }
      told.push(changes.join(', '));
      git(other, 'add', '-A');
      git(other, 'commit', '-q', '-m', 'base movement');
      git(other, 'push', '-q', 'origin', 'main');
      const since = git(lane, 'rev-parse', 'HEAD');
      const caught = await catchUp(ctx, { number: 12, labels: [] }, lane, since, noop, 'before the review');
      if (caught === null) live.push('no catch-up');
      else if (caught === 'conflict') throw new Error(`history ${i} conflicted: ${told.join(' | ')}`);
      else if (caught.overlap.length > 0 || !caught.netChangeIntact) {
        liveStale = true;
        live.push('stale');
      } else live.push('clean');
    }
    const head = git(lane, 'rev-parse', 'HEAD');
    const merges = Number(git(lane, 'rev-list', '--count', '--merges', `${proved}..${head}`));
    const since = pipeline.caughtUpSinceProof(ctx, lane, proved);
    const resumeKeeps = since === null || !('reprove' in since);
    const relation = liveStale
      ? resumeKeeps
        ? 'LIVE STALE, RESUME KEEPS'
        : 'both send the proof back'
      : resumeKeeps
        ? 'both keep the proof'
        : 'resume is stricter';
    tally[relation] += 1;
    const line = `${i}. [${told.join(' | ')}] live: ${live.join('; ') || 'nothing landed'}; merges on the lane: ${merges}; resume: ${since === null ? 'null' : 'reprove' in since ? `reprove: ${since.reprove.replaceAll(proved.slice(0, 12), 'P').replaceAll(head.slice(0, 12), 'M')}` : 'clean'} => ${relation}`;
    console.log(line);
    if (relation === 'LIVE STALE, RESUME KEEPS') kept.push(line);
    if (relation === 'both keep the proof' && merges >= 2) liveCleanThroughout.push(line);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
console.log(`\nhistories by number of catch-ups drawn: ${JSON.stringify(lengths)}`);
console.log(`outcomes: ${JSON.stringify(tally)}`);
console.log(`histories of two or more merges where both keep the proof: ${liveCleanThroughout.length}`);
console.log(`histories where a live merge found the proof stale and the resume keeps it: ${kept.length}`);
for (const line of kept) console.log(`  ${line}`);
