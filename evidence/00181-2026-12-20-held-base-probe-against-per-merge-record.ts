/**
 * Probe for issue #181: when the commits of the base a lane merged in do not lie on one line, does
 * the judgement a resume makes of the commits since the proved head still send the proof back
 * whenever one of those merges changed a path the proof covers?
 *
 *   bun 00181-2026-12-20-held-base-probe-against-per-merge-record.ts <checkout> [seed] [count]
 *
 * For each history it cuts a real bare remote, a lane proved at P, and a second clone that builds the
 * base: commits made straight on it, and branches cut from earlier commits of it that it then takes
 * in with a merge commit, the base or the branch as that merge's first parent. The lane then merges
 * commits of the base, one merge commit each. Two things are compared:
 *
 *   record: for every merge commit on the lane since P, `git diff --no-renames --name-only
 *           <its first parent> <it>`: the files that merge changed in the lane's own tree. This asks
 *           git for no merge base. If any of those files is one the proved change reaches (the
 *           fixture's import graph is fixed, so that set is known), a merge beneath the proof changed
 *           what it covers.
 *   resume: the checkout's own `caughtUpSinceProof(ctx, lane, P)`.
 *
 * "RECORD SHOWS A COVERED CHANGE, RESUME KEEPS" is the outcome the change must never produce.
 *
 * The lane is built in one of two ways. "tip by tip": it merges tips the base's own line had, oldest
 * first, which is what the pipeline's own catch-up leaves, here over a base that holds merge commits.
 * "apart": it merges any commits the base's tip contains, in any order, which no catch-up of the
 * pipeline's makes; this is where a lane comes to hold two commits of the base with neither
 * containing the other.
 *
 * Every fixture commit is given its own commit time, one minute after the one before, so which of
 * several merge bases git names first does not depend on how fast the fixture was cut. Nothing is
 * loaded from a test file. Base movements here never remove a file and never change an import, so
 * the removed-file rule and import shadowing stay out of it; the earlier probe
 * (00181-2026-12-20-live-versus-resume-probe-per-commit.ts) covers those against a live catch-up.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const checkout = resolve(process.argv[2] ?? '.');
const lib = join(checkout, 'skills/fix-github-issue/lib');

let clock = 0;
function attempt(cwd: string, ...args: string[]): { ok: boolean; out: string; err: string } {
  clock += 60;
  const stamp = `${clock} +0000`;
  const run = Bun.spawnSync(['git', ...args], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, GIT_AUTHOR_DATE: stamp, GIT_COMMITTER_DATE: stamp },
  });
  return { ok: run.exitCode === 0, out: run.stdout.toString().trim(), err: run.stderr.toString() };
}
function git(cwd: string, ...args: string[]): string {
  const run = attempt(cwd, ...args);
  if (!run.ok) throw new Error(`git ${args.join(' ')} in ${cwd}: ${run.err}`);
  return run.out;
}

const pipeline = await import(join(lib, 'pipeline.ts'));

const FILES: Record<string, string> = {
  'package.json': `${JSON.stringify({ name: 'fixture', version: '1.0.0', dependencies: { 'left-pad': '1.0.0' } }, null, 2)}\n`,
  'bun.lock': 'lock 1\n',
  'CHANGELOG.md': '# 1.0.0\n',
  'src/feature.ts': [
    "import { shared } from './shared';",
    "import { middle } from './middle';",
    "import { config } from './config';",
    "import { util } from '~/lib/util';",
    '',
    'export const feature = shared + middle + config + util;',
    '',
  ].join('\n'),
  'src/shared.ts': 'export const shared = 1;\n',
  'src/middle.ts': "import { deep } from './deep';\nexport const middle = deep;\n",
  'src/deep.ts': 'export const deep = 1;\n',
  'src/config/index.ts': "import { values } from './values';\nexport const config = values;\n",
  'src/config/values.ts': 'export const values = 1;\n',
  'src/lib/util.ts': 'export const util = 1;\n',
  'src/unrelated.ts': 'export const unrelated = 1;\n',
  'src/other.ts': 'export const other = 1;\n',
};

/** What the proved change reaches: itself, its import closure, and the global invalidator. */
const COVERED = new Set([
  'src/feature.ts',
  'src/shared.ts',
  'src/middle.ts',
  'src/deep.ts',
  'src/config/index.ts',
  'src/config/values.ts',
  'src/lib/util.ts',
  'bun.lock',
]);

/** The bodies a base movement sets a path to. A path absent from FILES starts absent. */
const BODIES: Record<string, string[]> = {
  'src/shared.ts': [FILES['src/shared.ts'], 'export const shared = 2;\n', 'export const shared = 3;\n'],
  'src/deep.ts': [FILES['src/deep.ts'], 'export const deep = 2;\n', 'export const deep = 3;\n'],
  'src/lib/util.ts': [FILES['src/lib/util.ts'], 'export const util = 2;\n'],
  'src/config/values.ts': [FILES['src/config/values.ts'], 'export const values = 2;\n'],
  'bun.lock': [FILES['bun.lock'], 'lock 2\n'],
  'src/unrelated.ts': [FILES['src/unrelated.ts'], 'export const unrelated = 2;\n', 'export const unrelated = 3;\n'],
  'src/other.ts': [FILES['src/other.ts'], 'export const other = 2;\n'],
  'src/fresh.ts': ['export const fresh = 1;\n', 'export const fresh = 2;\n'],
  'docs/notes.md': ['notes 1\n', 'notes 2\n'],
  'CHANGELOG.md': [FILES['CHANGELOG.md'], '# 1.0.1\n', '# 1.0.2\n'],
};
const PATHS = Object.keys(BODIES);

function put(dir: string, file: string, body: string): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), body);
}

const noop = () => {};

function fixture() {
  clock = Date.UTC(2026, 0, 1) / 1000;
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
  const fork = git(lane, 'rev-parse', 'HEAD');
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
  const proved = git(lane, 'rev-parse', 'HEAD');

  /** Short names for the commits a history makes, so a line reads the same on every run. */
  const names = new Map<string, string>([
    [fork, 'fork'],
    [proved, 'P'],
  ]);
  const called = (sha: string) => names.get(sha) ?? sha.slice(0, 12);
  const say = (text: string) => {
    let said = text;
    for (const [sha, name] of names) said = said.replaceAll(sha, name).replaceAll(sha.slice(0, 12), name);
    return said;
  };

  return {
    root,
    lane,
    other,
    ctx,
    proved,
    fork,
    names,
    called,
    say,
    /** One commit on whatever `other` has checked out, setting one path to a body. */
    commit(name: string, file: string, body: string): string {
      put(other, file, body);
      git(other, 'add', '-A');
      git(other, 'commit', '-q', '-m', `${name}: ${file}`);
      const sha = git(other, 'rev-parse', 'HEAD');
      names.set(sha, name);
      return sha;
    },
    /** The base takes a branch in. False when the merge conflicts; the base is then left as it was. */
    takeIn(name: string, branch: string, firstParent: 'base' | 'branch'): string | false {
      if (firstParent === 'base') {
        git(other, 'switch', '-q', 'main');
        if (!attempt(other, 'merge', '-q', '--no-ff', '--no-edit', branch).ok) {
          git(other, 'merge', '--abort');
          return false;
        }
      } else {
        git(other, 'switch', '-q', branch);
        if (!attempt(other, 'merge', '-q', '--no-ff', '--no-edit', 'main').ok) {
          git(other, 'merge', '--abort');
          git(other, 'switch', '-q', 'main');
          return false;
        }
        git(other, 'switch', '-q', 'main');
        git(other, 'merge', '-q', '--ff-only', branch);
      }
      const sha = git(other, 'rev-parse', 'HEAD');
      if (!names.has(sha)) names.set(sha, name);
      return sha;
    },
    publish(): void {
      git(other, 'switch', '-q', 'main');
      git(other, 'push', '-q', 'origin', 'main');
      git(lane, 'fetch', '-q', 'origin', 'main');
    },
    /** The lane merges one commit of the base. False when the merge conflicts; the lane is left as it was. */
    mergeIn(sha: string): boolean {
      if (!attempt(lane, 'merge', '-q', '--no-edit', sha).ok) {
        git(lane, 'merge', '--abort');
        return false;
      }
      const made = git(lane, 'rev-parse', 'HEAD');
      names.set(made, `L${[...names.values()].filter((name) => /^L\d+$/.test(name)).length + 1}`);
      return true;
    },
  };
}

type Fixture = ReturnType<typeof fixture>;

/** How many commits `git merge-base --all <at> origin/main` names: none when the two share no history. */
function heldAt(lane: string, at: string): number {
  const run = attempt(lane, 'merge-base', '--all', at, 'origin/main');
  return run.ok ? run.out.split('\n').filter(Boolean).length : 0;
}

/** What the lane's own history and the checkout's judgement each say, and how they relate. */
function judge(made: Fixture) {
  const { lane, ctx, proved, say } = made;
  const head = git(lane, 'rev-parse', 'HEAD');
  const merges = git(lane, 'rev-list', '--first-parent', '--reverse', `${proved}..${head}`)
    .split('\n')
    .filter(Boolean);
  const record: string[] = [];
  let covered = false;
  let earlier = 0;
  for (const merge of merges) {
    const first = git(lane, 'rev-parse', `${merge}^1`);
    const changed = git(lane, 'diff', '--no-renames', '--name-only', first, merge).split('\n').filter(Boolean);
    const hits = changed.filter((file) => COVERED.has(file));
    if (hits.length > 0) covered = true;
    record.push(`${made.called(merge)} changed ${changed.length === 0 ? 'nothing' : changed.map((file) => (COVERED.has(file) ? `${file} (COVERED)` : file)).join(', ')}`);
    earlier = Math.max(earlier, heldAt(lane, first));
  }
  const atHead = heldAt(lane, head);
  const since = pipeline.caughtUpSinceProof(ctx, lane, proved);
  // Anything but null, a clean catch-up, or a reason is not an answer the function is written to give.
  if (since !== null && typeof since !== 'object')
    return {
      merges: merges.length,
      record,
      covered,
      atHead,
      earlier,
      keeps: false,
      why: 'no answer',
      relation: 'resume gave no answer' as const,
      resume: `NO ANSWER: caughtUpSinceProof returned ${String(since)}`,
    };
  const keeps = since === null || !('reprove' in since);
  const reason = since !== null && 'reprove' in since ? (since.reprove as string) : '';
  const why = keeps
    ? ''
    : /holds \d+ commits of main/.test(reason)
      ? reason.startsWith(`the lane at ${head.slice(0, 12)} `)
        ? 'the head holds several commits of the base'
        : 'an earlier head held several commits of the base'
      : reason.includes('reached what the proof covers')
        ? 'a catch-up reached what the proof covers'
        : reason.includes('changed what the branch contributes')
          ? 'the patch id changed across a catch-up'
          : reason.includes('removed files')
            ? 'a catch-up removed a file'
            : reason.includes('does not contain')
              ? 'a merged commit is not in the base'
              : reason.includes('shares no history')
                ? 'the lane shares no history with the base'
                : `other: ${reason}`;
  const relation = covered
    ? keeps
      ? 'RECORD SHOWS A COVERED CHANGE, RESUME KEEPS'
      : 'both send the proof back'
    : keeps
      ? 'both keep the proof'
      : 'resume is stricter';
  return {
    merges: merges.length,
    record,
    covered,
    atHead,
    earlier,
    keeps,
    why,
    relation,
    resume: since === null ? 'null (the lane is at the proved head)' : keeps ? 'clean' : `reprove: ${say(reason)}`,
  };
}

console.log(`checkout HEAD: ${git(checkout, 'rev-parse', 'HEAD')}`);
console.log(`working tree changes under skills/: ${git(checkout, 'status', '--porcelain', '--', 'skills') || 'none'}`);
for (const file of ['pipeline.ts', 'staleness.ts'])
  console.log(`${file} blob: ${git(checkout, 'hash-object', join(lib, file))}`);
console.log(`git: ${git(checkout, '--version')}`);

console.log('\n## 1. Named histories');
const NAMED: Array<{ title: string; arrange: (made: Fixture) => void }> = [];
for (const firstParent of ['branch', 'base'] as const) {
  NAMED.push({
    title: `an imported module changed on the base, then put back, each merged into the lane; then a sibling cut from the original fork that edits only src/unrelated.ts, merged into the lane and taken in by the base (${firstParent === 'base' ? 'the base' : 'the sibling'} is the first parent of the base's merge)`,
    arrange: (made) => {
      made.commit('m1', 'src/shared.ts', 'export const shared = 2;\n');
      made.publish();
      made.mergeIn(git(made.lane, 'rev-parse', 'origin/main'));
      made.commit('m2', 'src/shared.ts', FILES['src/shared.ts']);
      made.publish();
      made.mergeIn(git(made.lane, 'rev-parse', 'origin/main'));
      git(made.other, 'switch', '-q', '-c', 'sibling', made.fork);
      const beside = made.commit('s1', 'src/unrelated.ts', 'export const unrelated = 2;\n');
      made.takeIn('J', 'sibling', firstParent);
      made.publish();
      made.mergeIn(beside);
    },
  });
}
for (const firstParent of ['branch', 'base'] as const) {
  NAMED.push({
    title: `the lane merges the sibling, the base with an imported module changed, the base with it put back, and then the base's tip, its merge of the sibling (${firstParent === 'base' ? 'the base' : 'the sibling'} is the first parent of the base's merge): the head holds one commit of the base, an earlier head held two`,
    arrange: (made) => {
      const reached = made.commit('m1', 'src/shared.ts', 'export const shared = 2;\n');
      const putBack = made.commit('m2', 'src/shared.ts', FILES['src/shared.ts']);
      git(made.other, 'switch', '-q', '-c', 'sibling', made.fork);
      const beside = made.commit('s1', 'src/unrelated.ts', 'export const unrelated = 2;\n');
      const joined = made.takeIn('J', 'sibling', firstParent) as string;
      made.publish();
      made.mergeIn(beside);
      made.mergeIn(reached);
      made.mergeIn(putBack);
      made.mergeIn(joined);
    },
  });
}
NAMED.push({
  title: 'the base moves by merge commits of two branches cut from the original fork, each of a file the change does not reach; the lane merges each tip of the base as it comes',
  arrange: (made) => {
    git(made.other, 'switch', '-q', '-c', 'pull-1', made.fork);
    made.commit('a1', 'src/unrelated.ts', 'export const unrelated = 2;\n');
    const first = made.takeIn('J1', 'pull-1', 'base') as string;
    git(made.other, 'switch', '-q', '-c', 'pull-2', made.fork);
    made.commit('b1', 'src/fresh.ts', 'export const fresh = 1;\n');
    const second = made.takeIn('J2', 'pull-2', 'base') as string;
    made.publish();
    made.mergeIn(first);
    made.mergeIn(second);
  },
});
NAMED.push({
  title: 'the same, where the second branch edits a module the change imports',
  arrange: (made) => {
    git(made.other, 'switch', '-q', '-c', 'pull-1', made.fork);
    made.commit('a1', 'src/unrelated.ts', 'export const unrelated = 2;\n');
    const first = made.takeIn('J1', 'pull-1', 'base') as string;
    git(made.other, 'switch', '-q', '-c', 'pull-2', made.fork);
    made.commit('b1', 'src/shared.ts', 'export const shared = 2;\n');
    const second = made.takeIn('J2', 'pull-2', 'base') as string;
    made.publish();
    made.mergeIn(first);
    made.mergeIn(second);
  },
});
NAMED.push({
  title: 'the lane merges a sibling cut from the original fork (an unreached file), and then the tip of the base, which took the sibling in and changed nothing else',
  arrange: (made) => {
    git(made.other, 'switch', '-q', '-c', 'sibling', made.fork);
    const beside = made.commit('s1', 'src/unrelated.ts', 'export const unrelated = 2;\n');
    const joined = made.takeIn('J', 'sibling', 'base') as string;
    made.publish();
    made.mergeIn(beside);
    made.mergeIn(joined);
  },
});
NAMED.push({
  title: 'two branches cut from the original fork, each of an unreached file, both taken in by the base; the lane merges each branch by itself and not the base (the head holds two commits of the base, and no merge changed a covered path)',
  arrange: (made) => {
    git(made.other, 'switch', '-q', '-c', 'pull-1', made.fork);
    const a = made.commit('a1', 'src/unrelated.ts', 'export const unrelated = 2;\n');
    made.takeIn('J1', 'pull-1', 'base');
    git(made.other, 'switch', '-q', '-c', 'pull-2', made.fork);
    const b = made.commit('b1', 'src/fresh.ts', 'export const fresh = 1;\n');
    made.takeIn('J2', 'pull-2', 'base');
    made.publish();
    made.mergeIn(a);
    made.mergeIn(b);
  },
});
NAMED.push({
  title: 'the lane merges the base once (an unreached file); the base is then replaced by a history that shares no commit with the lane',
  arrange: (made) => {
    const landed = made.commit('m1', 'src/unrelated.ts', 'export const unrelated = 2;\n');
    made.publish();
    made.mergeIn(landed);
    git(made.other, 'switch', '-q', '--orphan', 'elsewhere');
    made.commit('root2', 'src/unrelated.ts', 'export const unrelated = 5;\n');
    git(made.other, 'push', '-q', '--force', 'origin', 'elsewhere:main');
    git(made.lane, 'fetch', '-q', 'origin', '+main:refs/remotes/origin/main');
  },
});

let n = 0;
const namedKept: string[] = [];
for (const row of NAMED) {
  n += 1;
  const made = fixture();
  try {
    row.arrange(made);
    const judged = judge(made);
    console.log(`${n}. ${row.title}`);
    console.log(`   record: ${judged.record.join('; ')}`);
    console.log(`   commits of the base held: ${judged.atHead} at the lane's head; at most ${judged.earlier} at a head a merge started from`);
    console.log(`   resume: ${judged.resume}`);
    console.log(`   => ${judged.relation}`);
    if (judged.relation.startsWith('RECORD')) namedKept.push(`${n}. ${row.title}`);
  } finally {
    rmSync(made.root, { recursive: true, force: true });
  }
}
console.log(`\nnamed histories where a merge changed a covered path and the resume keeps the proof: ${namedKept.length}`);
for (const line of namedKept) console.log(`  ${line}`);

console.log('\n## 2. Generated histories');
const seed = Number(process.argv[3] ?? 181);
const count = Number(process.argv[4] ?? 400);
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

console.log(`seed: ${seed}; histories: ${count}`);
type Relation = ReturnType<typeof judge>['relation'];
const blank = (): Record<Relation, number> => ({
  'resume gave no answer': 0,
  'both keep the proof': 0,
  'both send the proof back': 0,
  'resume is stricter': 0,
  'RECORD SHOWS A COVERED CHANGE, RESUME KEEPS': 0,
});
const tally = { 'tip by tip': blank(), apart: blank() };
const reasons: Record<string, Record<string, number>> = { 'tip by tip': {}, apart: {} };
const stricterReasons: Record<string, Record<string, number>> = { 'tip by tip': {}, apart: {} };
const kept: string[] = [];
let severalAtHead = 0;
let oneAtHeadSeveralEarlier = 0;
let oneAtHeadSeveralEarlierCovered = 0;
let keptAcrossTwoOrMore = 0;

for (let i = 1; i <= count; i += 1) {
  const made = fixture();
  const { other, lane, fork } = made;
  try {
    // The base: two to five events, each a commit made straight on it or a branch it takes in.
    const told: string[] = [];
    const touched: string[] = [];
    const line: string[] = [fork];
    const change = (name: string): string => {
      // Half the time, go back to a path an earlier commit moved, and prefer putting it back.
      const path = touched.length > 0 && random() < 0.5 ? pick(touched) : pick(PATHS);
      const now = existsSync(join(other, path)) ? readFileSync(join(other, path), 'utf8') : null;
      const choices = BODIES[path].filter((body) => body !== now);
      const original = FILES[path];
      const body = original !== undefined && now !== original && random() < 0.5 ? original : pick(choices);
      if (!touched.includes(path)) touched.push(path);
      const sha = made.commit(name, path, body);
      told.push(`${name} sets ${path} to ${JSON.stringify(body.trim())}`);
      return sha;
    };
    let commits = 0;
    let branches = 0;
    for (let event = 2 + Math.floor(random() * 4); event > 0; event -= 1) {
      if (random() < 0.5) {
        git(other, 'switch', '-q', 'main');
        commits += 1;
        line.push(change(`m${commits}`));
      } else {
        branches += 1;
        const from = random() < 0.5 ? fork : pick(line);
        const branch = `b${branches}`;
        git(other, 'switch', '-q', '-c', branch, from);
        told.push(`branch ${branch} is cut from ${made.called(from)}`);
        for (let k = 1 + Math.floor(random() * 2), step = 1; k > 0; k -= 1, step += 1) change(`${branch}.${step}`);
        const firstParent = random() < 0.5 ? 'base' : 'branch';
        const joined = made.takeIn(`J${branches}`, branch, firstParent);
        if (joined === false) told.push(`the base cannot take ${branch} in (conflict), and leaves it out`);
        else {
          line.push(joined);
          told.push(`the base takes ${branch} in as ${made.called(joined)} (first parent: ${firstParent === 'base' ? 'the base' : branch})`);
        }
      }
    }
    made.publish();
    const tip = git(lane, 'rev-parse', 'origin/main');

    // The lane.
    const mode = random() < 0.4 ? 'tip by tip' : 'apart';
    const merged: string[] = [];
    if (mode === 'tip by tip') {
      const tips = git(lane, 'rev-list', '--first-parent', '--reverse', `${fork}..${tip}`).split('\n').filter(Boolean);
      const chosen = tips.filter(() => random() < 0.6);
      if (chosen.length === 0 && tips.length > 0) chosen.push(tips[tips.length - 1]);
      for (const sha of chosen) {
        if (attempt(lane, 'merge-base', '--is-ancestor', sha, 'HEAD').ok) continue;
        merged.push(made.mergeIn(sha) ? made.called(sha) : `${made.called(sha)} (conflict, left out)`);
      }
    } else {
      for (let k = 1 + Math.floor(random() * 4); k > 0; k -= 1) {
        const lacking = git(lane, 'rev-list', tip, '--not', 'HEAD').split('\n').filter(Boolean).sort();
        if (lacking.length === 0) break;
        // Sorted by the name this history gave each commit, so the draw is the same on every machine.
        const sha = pick(lacking.sort((a, b) => made.called(a).localeCompare(made.called(b))));
        merged.push(made.mergeIn(sha) ? made.called(sha) : `${made.called(sha)} (conflict, left out)`);
      }
      if (random() < 0.5 && !attempt(lane, 'merge-base', '--is-ancestor', tip, 'HEAD').ok)
        merged.push(made.mergeIn(tip) ? `${made.called(tip)} (the tip)` : `${made.called(tip)} (the tip; conflict, left out)`);
    }

    const judged = judge(made);
    tally[mode][judged.relation] += 1;
    if (!judged.keeps) {
      reasons[mode][judged.why] = (reasons[mode][judged.why] ?? 0) + 1;
      if (!judged.covered) stricterReasons[mode][judged.why] = (stricterReasons[mode][judged.why] ?? 0) + 1;
    }
    if (judged.atHead > 1) severalAtHead += 1;
    if (judged.atHead === 1 && judged.earlier > 1) {
      oneAtHeadSeveralEarlier += 1;
      if (judged.covered) oneAtHeadSeveralEarlierCovered += 1;
    }
    if (judged.relation === 'both keep the proof' && judged.merges >= 2) keptAcrossTwoOrMore += 1;
    const text = `${i}. [${mode}] base: ${told.join('; ') || 'nothing'} | lane merges ${merged.join(', ') || 'nothing'} | record: ${judged.record.join('; ') || 'no merge'} | held: ${judged.atHead} at the head, at most ${judged.earlier} earlier | resume: ${judged.resume} => ${judged.relation}`;
    console.log(text);
    if (judged.relation.startsWith('RECORD')) kept.push(text);
  } finally {
    rmSync(made.root, { recursive: true, force: true });
  }
}

console.log(`\noutcomes, lanes built tip by tip: ${JSON.stringify(tally['tip by tip'])}`);
console.log(`outcomes, lanes that merged commits of the base apart: ${JSON.stringify(tally.apart)}`);
console.log(`why the resume sent the proof back, tip by tip: ${JSON.stringify(reasons['tip by tip'])}`);
console.log(`why the resume sent the proof back, apart: ${JSON.stringify(reasons.apart)}`);
console.log(`why, where no merge changed a covered path (resume is stricter), tip by tip: ${JSON.stringify(stricterReasons['tip by tip'])}`);
console.log(`why, where no merge changed a covered path (resume is stricter), apart: ${JSON.stringify(stricterReasons.apart)}`);
console.log(`histories whose head holds several commits of the base: ${severalAtHead}`);
console.log(`histories whose head holds one commit of the base while an earlier head held several: ${oneAtHeadSeveralEarlier}; of those, a merge changed a covered path in ${oneAtHeadSeveralEarlierCovered}`);
console.log(`histories of two or more merges where both keep the proof: ${keptAcrossTwoOrMore}`);
console.log(`histories where a merge changed a covered path and the resume keeps the proof: ${kept.length}`);
for (const line of kept) console.log(`  ${line}`);
