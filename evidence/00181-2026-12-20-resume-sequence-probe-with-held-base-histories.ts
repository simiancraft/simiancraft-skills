/**
 * Probe for issue #181: what a lane resumed after a crash hands its reviewer, and what that costs.
 *
 *   bun 00181-2026-12-20-resume-sequence-probe-with-held-base-histories.ts <checkout>
 *
 * It loads the sources of the checkout it is given and nothing from a test file. For each scenario
 * it cuts a real bare remote, a lane, and a second clone that lands the base's movement, writes the
 * `loop-proof.json` a prover leaves, and then runs the checkout's own functions in this order:
 *
 *   strandedVerdict (resume.ts)  ->  resumeStranded (resume.ts)  ->  reviewAndLand (pipeline.ts)
 *
 * Real: git, the proof file on disk, `strandedVerdict`, `resumeStranded`, `reviewAndLand`,
 * `caughtUpSinceProof` (where the checkout has one), `provedBeneath`, `reviewFreshness`, `catchUp`
 * with `netChangeId`, `staleAgainstBase`, `behindBase`, `behindBeyondNoise`, `fetchBase`, and `sh`.
 * In the earlier probe this run's own catch-up was a stand-in that only confirmed the lane held the
 * base; here it is the checkout's `catchUp`, which returns null in A to K and N to P exactly where
 * the stand-in did, and merges one commit in L and M.
 *
 * Stand-ins, because they are GitHub or an agent: the claim and the live gate (always granted), the
 * tracker moves and `gh` mutations (recorded, not sent), the prover (answers `fixed` at the head the
 * lane holds, which moves the receipts there), the landing (merges on `merge`, asks for a revision
 * otherwise), `updateFromBase` (the same `git merge --no-edit` and `git push`, without the
 * lane-ownership check), and the reviewer. The reviewer stand-in is the issue's step 4 and nothing more: it is
 * given the checkout's real freshness text, and it answers `merge` when the head that text tells it
 * to judge receipts against is the head the receipts were captured at, `gather-more` otherwise.
 *
 * Scenarios A to K are those of 00181-2026-12-20-resume-sequence-probe-with-lane-histories.ts,
 * unchanged and in the same order. L to P are about which commits of the base a lane head holds.
 * In L to O the lane merged two commits of the base apart, neither containing the other: a change to
 * an imported module and its put-back down one line of the base, and a sibling branch cut from the
 * original fork that the base also took in. L and M leave the lane's head holding both; N and O
 * merge the base's tip on top, so the head holds one and only an earlier head held two. Each pair
 * differs in the parent order of the base's own merge of the sibling. P is a base that moves by
 * merge commits of branches cut from the original fork, as a base fed by pull requests does, caught
 * up tip by tip.
 *
 * The three functions are private or take module-level collaborators, so they are read out of the
 * source text and evaluated with those collaborators passed in, which is how the repository's own
 * pressure tests reach them.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const checkout = resolve(process.argv[2] ?? '.');
const lib = join(checkout, 'skills/fix-github-issue/lib');

// Every fixture commit is given its own commit time, one minute after the one before, so which of
// several merge bases git names first does not depend on how fast the fixture was cut. The commits
// the checkout's own code makes (this run's catch-up in L and M) carry the real time, which is later.
let clock = 0;
function git(cwd: string, ...args: string[]): string {
  clock += 60;
  const stamp = `${clock} +0000`;
  const run = Bun.spawnSync(['git', ...args], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, GIT_AUTHOR_DATE: stamp, GIT_COMMITTER_DATE: stamp },
  });
  if (run.exitCode !== 0)
    throw new Error(`git ${args.join(' ')} in ${cwd}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

const pipeline = await import(join(lib, 'pipeline.ts'));
const shell = await import(join(lib, 'shell.ts'));
const staleness = await import(join(lib, 'staleness.ts'));
const agent = await import(join(lib, 'agent.ts'));
const control = await import(join(lib, 'control-files.ts'));

/** A top-level function's source: from its declaration to the first closing brace in column 0. */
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

// The catch-up this run makes itself: the checkout's own `catchUp` and `netChangeId`, with the real
// `fetchBase`, `behindBase`, `behindBeyondNoise`, `staleAgainstBase`, and `sh`. Stand-ins: the stop
// and lease checks and the tracker move (no-ops), and `updateFromBase`, which runs the same
// `git merge --no-edit <base>` and `git push` without the lane-ownership check.
const { catchUp: liveCatchUp } = load('pipeline.ts', ['netChangeId', 'catchUp'], {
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

type Scenario = {
  title: string;
  /** Rounds already on the issue when the run died. */
  spent: number;
  /** What the base landed, and the dead run merged in, after the prover finished. Null: nothing. */
  landed: { file: string; body: string } | null;
  /** The `sha` the proof file records: the proved head, or nothing at all. */
  records: 'proved head' | 'nothing';
  /** The base-refresh cap this run is given; the repository's own when absent. */
  refreshCap?: number;
  /** The expression the proved change writes after `shared`; `+ 1` when absent. */
  change?: string;
  /** What else the dead run, or anyone, left on the lane after the proved head, in place of `landed`. */
  history?: { describe: string; make: (lane: string, other: string) => void };
};

async function play(scenario: Scenario) {
  const root = mkdtempSync(join(tmpdir(), 'probe-181-'));
  clock = Date.UTC(2026, 0, 1) / 1000;
  try {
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
    mkdirSync(join(lane, 'src'));
    writeFileSync(join(lane, 'src/shared.ts'), 'export const shared = 1;\n');
    writeFileSync(
      join(lane, 'src/feature.ts'),
      "import { shared } from './shared';\nexport const feature = shared;\n",
    );
    writeFileSync(join(lane, 'src/unrelated.ts'), 'export const unrelated = 1;\n');
    writeFileSync(join(lane, '.gitignore'), 'loop-proof.json\n');
    git(lane, 'add', '.');
    git(lane, 'commit', '-q', '-m', 'first');
    git(lane, 'push', '-q', '-u', 'origin', 'main');
    git(root, 'clone', '-q', remote, other);
    identify(other);

    // Step 1 of the issue: the prover proves P and leaves its verdict file in the lane.
    git(lane, 'switch', '-q', '-c', 'fix/feature-12');
    writeFileSync(
      join(lane, 'src/feature.ts'),
      `import { shared } from './shared';\nexport const feature = shared ${scenario.change ?? '+ 1'};\n`,
    );
    git(lane, 'commit', '-q', '-am', 'fix the feature');
    git(lane, 'push', '-q', '-u', 'origin', 'fix/feature-12');
    const P = git(lane, 'rev-parse', 'HEAD');
    writeFileSync(
      join(lane, control.PROOF_FILE),
      JSON.stringify({
        issue: 12,
        verdict: 'proved',
        reason: 'proved at the head',
        pr: 7,
        branch: 'fix/feature-12',
        ...(scenario.records === 'proved head' ? { sha: P } : {}),
      }),
    );

    // Still step 1: the base moves, and the driver that later dies merges it in and pushes M.
    if (scenario.landed) {
      writeFileSync(join(other, scenario.landed.file), scenario.landed.body);
      git(other, 'add', scenario.landed.file);
      git(other, 'commit', '-q', '-m', `land ${scenario.landed.file}`);
      git(other, 'push', '-q', 'origin', 'main');
      git(lane, 'fetch', '-q', 'origin', 'main');
      git(lane, 'merge', '-q', '--no-edit', 'origin/main');
      git(lane, 'push', '-q', 'origin', 'fix/feature-12');
    }
    if (scenario.history) {
      scenario.history.make(lane, other);
      git(lane, 'push', '-q', 'origin', 'fix/feature-12');
    }
    const M = git(lane, 'rev-parse', 'HEAD');
    /** Heads this run's own catch-up made on top of M. */
    const later: string[] = [];
    const name = (text: string) =>
      later
        .reduce((named, sha) => named.replaceAll(sha, 'M2').replaceAll(sha.slice(0, 12), 'M2'), text)
        .replaceAll(P, 'P')
        .replaceAll(M, P === M ? 'P' : 'M')
        .replaceAll(P.slice(0, 12), 'P')
        .replaceAll(M.slice(0, 12), P === M ? 'P' : 'M');

    // Step 2: the run dies. Step 3: the next run resumes the lane from what is on disk.
    const ctx = {
      repoRoot: lane,
      dryRun: false,
      knobs: { maxReviewRounds: 3 },
      project: {
        repo: 'example/repo',
        remote: 'origin',
        baseBranch: 'main',
        alwaysInvalidates: ['bun.lock'],
        releaseArtifacts: [],
        pathAliases: [],
        sourceExtensions: ['.ts'],
      },
      log: noop,
      step: noop,
    };

    const acts: string[] = [];
    const freshness: string[] = [];
    let receiptsAt = P;
    let rounds = scenario.spent;
    let proverTurns = 0;
    const thrown: string[] = [];

    const review = load('pipeline.ts', ['reviewAndLand'], {
      reviewCount: () => scenario.spent,
      sh: shell.sh,
      move: (_ctx: unknown, _issue: unknown, laneName: string, note?: string) =>
        acts.push(`card to ${laneName}${note ? ` (${name(note)})` : ''}`),
      mutate: (_ctx: unknown, what: string) => acts.push(`gh: ${what}`),
      MAX_BASE_REFRESHES: scenario.refreshCap ?? staleness.MAX_BASE_REFRESHES,
      // Undefined in a checkout that has no such function; nothing there refers to it.
      caughtUpSinceProof: pipeline.caughtUpSinceProof,
      provedBeneath: pipeline.provedBeneath,
      // This run's own catch-up is the checkout's own `catchUp` (see `liveCatchUp` above). Where the
      // lane holds the base it returns null; in L and M the base's merge of the sibling is one
      // commit the lane lacks, and it merges that in and pushes, as a live run does.
      catchUp: async (c: unknown, issue: unknown, cwd: string, since: string, _say: unknown, why: string, options?: unknown) => {
        const caught = await liveCatchUp(c, issue, cwd, since, noop, why, options);
        if (caught === null)
          acts.push('this run looks for a catch-up: the lane holds the base, nothing to merge');
        else if (caught === 'conflict') acts.push("this run's catch-up conflicted");
        else {
          later.push(caught.after);
          acts.push(
            `this run catches up (since ${name(since)}): the base's tip is merged in and pushed, ${name(caught.before)} to ${name(caught.after)}; overlap: ${JSON.stringify(caught.overlap)}; netChangeIntact: ${caught.netChangeIntact}; files that merge changed on the lane: ${JSON.stringify(git(lane, 'diff', '--name-only', caught.before, caught.after))}`,
          );
        }
        return caught;
      },
      review: async (...args: unknown[]) => {
        const beneath = args[6] as { provedAt: string; head: string } | undefined;
        const text: string = pipeline.reviewFreshness(beneath);
        freshness.push(name(text.split('\n')[0]));
        const judgedAt = beneath ? beneath.provedAt : git(lane, 'rev-parse', 'HEAD');
        const decision = judgedAt === receiptsAt ? 'merge' : 'gather-more';
        acts.push(
          `review: receipts are at ${name(receiptsAt)}, freshness is judged at ${name(judgedAt)}: ${decision}`,
        );
        return {
          review: {
            pr: 7,
            decision,
            adequacy: 'receipts are not at the head freshness names',
            confidence: 'freshness',
            blocking: decision === 'merge' ? [] : [`recapture the receipts at ${name(judgedAt)}`],
          },
          reviewedSha: git(lane, 'rev-parse', 'HEAD'),
        };
      },
      serializePullMaster: (_c: unknown, _i: unknown, _s: unknown, action: () => unknown) =>
        action(),
      land: async (_c: unknown, _i: unknown, _pr: unknown, _t: unknown, reviewed: unknown) =>
        (reviewed as { review: { decision: string } }).review.decision === 'merge'
          ? 'merged'
          : 'revise',
      recordReview: (_c: unknown, _i: unknown, consumed: number) => {
        rounds = consumed + 1;
        acts.push(`review round ${rounds} of 3 is spent`);
        return rounds;
      },
      deadLetter: (_c: unknown, _i: unknown, phase: string, reason: string) => {
        acts.push(`dead letter (${phase}): ${name(reason.split('\n')[0])}`);
        return { outcome: 'dlq', reason };
      },
      countFailure: (_c: unknown, _i: unknown, reason: string) => ({ outcome: 'failed', reason }),
      runWorker: async (
        _c: unknown,
        _i: unknown,
        _cwd: unknown,
        _max: unknown,
        feedback: { confidence: string; adequacy: string },
        reproof = false,
      ) => {
        proverTurns += 1;
        receiptsAt = git(lane, 'rev-parse', 'HEAD');
        acts.push(
          `prover turn (confidence: ${feedback.confidence}, reproof: ${reproof}): ${name(feedback.adequacy)}`,
        );
        return { issue: 12, verdict: 'fixed', reason: 'reproved', pr: 7, provedSha: receiptsAt };
      },
      settleTerminalVerdict: async () => null,
      holdLease: noop,
      parkIssue: (_c: unknown, _i: unknown, reason: string) => acts.push(`parked: ${reason}`),
    }).reviewAndLand;

    const resume = load('resume.ts', ['strandedVerdict', 'resumeStranded'], {
      parseJsonFile: agent.parseJsonFile,
      join,
      PROOF_FILE: control.PROOF_FILE,
      VERDICT_FILE: control.VERDICT_FILE,
      pool: async (
        issues: Array<{ number: number }>,
        _concurrency: number,
        work: (issue: { number: number }) => Promise<void>,
      ) => {
        for (const issue of issues) await work(issue);
      },
      existsSync,
      keepsOut: () => false,
      trackerIo: () => ({}),
      liveGate: () => ({ ok: true }),
      claim: async () => ({ release: noop }),
      keepClaimed: () => noop,
      killAgentsOn: () => 0,
      inFlight: new Map(),
      parkForInspection: noop,
      retireLane: noop,
      recordThrow: (_c: unknown, _i: unknown, error: Error) => {
        thrown.push(error.stack ?? error.message);
        return { keepLane: true };
      },
      reviewAndLand: async (...args: unknown[]) => {
        acts.push(
          `resumeStranded calls reviewAndLand with ${args.length} arguments; from the eighth on: ${name(JSON.stringify(args.slice(7)))}`,
        );
        const outcome = await review(...args);
        acts.push(`outcome: ${outcome.outcome}`);
      },
    });

    const verdict = resume.strandedVerdict(lane);
    await resume.resumeStranded(ctx, [{ issue: { number: 12, labels: [] }, cwd: lane, result: verdict }], 1, 2);

    console.log(`\n## ${scenario.title}`);
    console.log(
      `rounds spent before the crash: ${scenario.spent}; the base landed ${scenario.landed ? scenario.landed.file : 'nothing'}; the proof file records ${scenario.records}; lane head: ${P === M ? 'P' : scenario.history ? `M; on P sits ${scenario.history.describe}` : 'M, a merge of the base onto P'}${scenario.refreshCap === undefined ? '' : `; base-refresh cap: ${scenario.refreshCap}`}`,
    );
    console.log(`strandedVerdict: ${name(JSON.stringify(verdict))}`);
    for (const act of acts) console.log(`  - ${act}`);
    for (const line of freshness) console.log(`  reviewer was told: ${line}`);
    for (const error of thrown) console.log(`  THROWN: ${error}`);
    console.log(
      `  => review rounds spent by this resume: ${rounds - scenario.spent}; prover turns: ${proverTurns}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

console.log(`checkout HEAD: ${git(checkout, 'rev-parse', 'HEAD')}`);
console.log(`working tree changes under skills/: ${git(checkout, 'status', '--porcelain', '--', 'skills') || 'none'}`);
for (const file of ['pipeline.ts', 'resume.ts'])
  console.log(`${file} blob: ${git(checkout, 'hash-object', join(lib, file))}`);
console.log(`caughtUpSinceProof exported: ${typeof pipeline.caughtUpSinceProof === 'function'}`);

const unrelated = { file: 'src/unrelated.ts', body: 'export const unrelated = 2;\n' };
const imported = { file: 'src/shared.ts', body: 'export const shared = 2;\n' };

await play({
  title: "A. The issue's sequence, on the last round: a clean catch-up sits on the proved head",
  spent: 2,
  landed: unrelated,
  records: 'proved head',
});
await play({
  title: "B. The issue's sequence with no round spent yet",
  spent: 0,
  landed: unrelated,
  records: 'proved head',
});
await play({
  title: 'C. The base the dead run merged in reached a module the change imports, on the last round',
  spent: 2,
  landed: imported,
  records: 'proved head',
});
await play({
  title: 'D. Scenario C with the base-refresh cap at zero',
  spent: 2,
  landed: imported,
  records: 'proved head',
  refreshCap: 0,
});
await play({
  title: 'E. The lane still sits at the proved head',
  spent: 0,
  landed: null,
  records: 'proved head',
});
await play({
  title: 'F. The proof file records no head, and the lane has not moved since the proof',
  spent: 0,
  landed: null,
  records: 'nothing',
});
await play({
  title: 'G. The proof file records no head, and a clean catch-up sits on the proved head',
  spent: 2,
  landed: unrelated,
  records: 'nothing',
});

/** The base lands one file, and the lane merges it as the pipeline's catch-up does. */
function catchUpWith(lane: string, other: string, file: string, body: string): void {
  writeFileSync(join(other, file), body);
  git(other, 'add', file);
  git(other, 'commit', '-q', '-m', `land ${file}`);
  git(other, 'push', '-q', 'origin', 'main');
  git(lane, 'fetch', '-q', 'origin', 'main');
  git(lane, 'merge', '-q', '--no-edit', 'origin/main');
}

await play({
  title:
    'H. An ordinary commit sits on the proved head: it takes the space out of a string the change wrote ("a b" to "ab"), on the last round',
  spent: 2,
  landed: null,
  records: 'proved head',
  change: '+ "a b"',
  history: {
    describe: 'one ordinary commit, pushed, that rewrites the string "a b" as "ab"',
    make: (lane) => {
      writeFileSync(
        join(lane, 'src/feature.ts'),
        "import { shared } from './shared';\nexport const feature = shared + \"ab\";\n",
      );
      git(lane, 'commit', '-q', '-am', 'respace the string');
    },
  },
});
await play({
  title:
    'I. Two catch-ups sit on the proved head: the base changed a module the change imports, then put it back, on the last round',
  spent: 2,
  landed: null,
  records: 'proved head',
  history: {
    describe: 'two merges of the base; the first brought src/shared.ts changed, the second brought it back',
    make: (lane, other) => {
      catchUpWith(lane, other, 'src/shared.ts', 'export const shared = 2;\n');
      catchUpWith(lane, other, 'src/shared.ts', 'export const shared = 1;\n');
    },
  },
});
await play({
  title:
    'J. A catch-up sits on the proved head, committed with an edit of its own to a file nothing imports, on the last round',
  spent: 2,
  landed: null,
  records: 'proved head',
  history: {
    describe: 'one merge of the base that also carries an edit to src/unrelated.ts made in the merge commit',
    make: (lane, other) => {
      writeFileSync(join(other, 'src/extra.ts'), 'export const extra = 1;\n');
      git(other, 'add', 'src/extra.ts');
      git(other, 'commit', '-q', '-m', 'land src/extra.ts');
      git(other, 'push', '-q', 'origin', 'main');
      git(lane, 'fetch', '-q', 'origin', 'main');
      git(lane, 'merge', '-q', '--no-commit', 'origin/main');
      writeFileSync(join(lane, 'src/unrelated.ts'), 'export const unrelated = 9;\n');
      git(lane, 'add', '-A');
      git(lane, 'commit', '-q', '-m', 'merge with an edit of its own');
    },
  },
});
await play({
  title: 'K. Two clean catch-ups in a row sit on the proved head, on the last round',
  spent: 2,
  landed: null,
  records: 'proved head',
  history: {
    describe: 'two merges of the base, each of a file the change does not reach',
    make: (lane, other) => {
      catchUpWith(lane, other, 'src/unrelated.ts', 'export const unrelated = 2;\n');
      catchUpWith(lane, other, 'src/extra.ts', 'export const extra = 1;\n');
    },
  },
});

/** The base lands one file and says which commit that made. */
function landOn(other: string, file: string, body: string): string {
  writeFileSync(join(other, file), body);
  git(other, 'add', file);
  git(other, 'commit', '-q', '-m', `land ${file}`);
  git(other, 'push', '-q', 'origin', 'main');
  return git(other, 'rev-parse', 'HEAD');
}

/** A branch cut from `from`, beside the base, with one commit of its own. */
function cutBeside(other: string, branch: string, from: string, file: string, body: string): string {
  git(other, 'switch', '-q', '-c', branch, from);
  writeFileSync(join(other, file), body);
  git(other, 'add', file);
  git(other, 'commit', '-q', '-m', `change ${file} beside the base`);
  git(other, 'push', '-q', 'origin', branch);
  git(other, 'switch', '-q', 'main');
  return git(other, 'rev-parse', branch);
}

/** The base takes a branch in with a merge commit, the base or the branch as its first parent. */
function takeIn(other: string, branch: string, firstParent: 'the base' | 'the sibling'): string {
  if (firstParent === 'the base') git(other, 'merge', '-q', '--no-ff', '--no-edit', branch);
  else {
    git(other, 'switch', '-q', branch);
    git(other, 'merge', '-q', '--no-ff', '--no-edit', 'main');
    git(other, 'switch', '-q', 'main');
    git(other, 'merge', '-q', '--ff-only', branch);
  }
  git(other, 'push', '-q', 'origin', 'main');
  return git(other, 'rev-parse', 'HEAD');
}

/** The lane merges one commit, as no catch-up of the pipeline's does unless it is the base's tip. */
function mergeIn(lane: string, sha: string): void {
  git(lane, 'fetch', '-q', 'origin');
  git(lane, 'merge', '-q', '--no-edit', sha);
}

for (const firstParent of ['the sibling', 'the base'] as const)
  await play({
    title: `${firstParent === 'the sibling' ? 'L' : 'M'}. The lane's head holds two commits of the base apart: an imported module changed and put back, each merged in, then a sibling from the original fork that the base also took in (${firstParent} is the first parent of the base's merge), on the last round`,
    spent: 2,
    landed: null,
    records: 'proved head',
    history: {
      describe:
        'three merges: the base with src/shared.ts changed, the base with it put back, and a sibling branch cut from the original fork that edits only src/unrelated.ts; the base then merged the sibling as well',
      make: (lane, other) => {
        const fork = git(other, 'rev-parse', 'HEAD');
        catchUpWith(lane, other, 'src/shared.ts', 'export const shared = 2;\n');
        catchUpWith(lane, other, 'src/shared.ts', 'export const shared = 1;\n');
        const beside = cutBeside(other, 'sibling', fork, 'src/unrelated.ts', 'export const unrelated = 2;\n');
        mergeIn(lane, beside);
        takeIn(other, 'sibling', firstParent);
        git(lane, 'fetch', '-q', 'origin', 'main');
        console.log(
          `\n(${firstParent === 'the sibling' ? 'L' : 'M'}: git merge-base --all HEAD origin/main names ${git(lane, 'merge-base', '--all', 'HEAD', 'origin/main').split('\n').length} commits; the lane is ${git(lane, 'rev-list', '--count', 'HEAD..origin/main')} commits behind origin/main by reachability, and git diff --name-only HEAD...origin/main prints ${JSON.stringify(git(lane, 'diff', '--name-only', 'HEAD...origin/main'))})`,
        );
      },
    },
  });

for (const firstParent of ['the sibling', 'the base'] as const)
  await play({
    title: `${firstParent === 'the sibling' ? 'N' : 'O'}. The lane's head holds one commit of the base, and a head a catch-up started from held two apart (${firstParent} is the first parent of the base's merge), on the last round`,
    spent: 2,
    landed: null,
    records: 'proved head',
    history: {
      describe:
        "four merges: a sibling branch cut from the original fork that edits only src/unrelated.ts, the base with src/shared.ts changed, the base with it put back, and the base's tip, which is its merge of the sibling",
      make: (lane, other) => {
        const fork = git(other, 'rev-parse', 'HEAD');
        const reached = landOn(other, 'src/shared.ts', 'export const shared = 2;\n');
        const putBack = landOn(other, 'src/shared.ts', 'export const shared = 1;\n');
        const beside = cutBeside(other, 'sibling', fork, 'src/unrelated.ts', 'export const unrelated = 2;\n');
        const joined = takeIn(other, 'sibling', firstParent);
        mergeIn(lane, beside);
        mergeIn(lane, reached);
        mergeIn(lane, putBack);
        const apart = git(lane, 'rev-parse', 'HEAD');
        mergeIn(lane, joined);
        console.log(
          `\n(${firstParent === 'the sibling' ? 'N' : 'O'}: git merge-base --all names ${git(lane, 'merge-base', '--all', 'HEAD', 'origin/main').split('\n').length} commit for the lane's head and ${git(lane, 'merge-base', '--all', apart, 'origin/main').split('\n').length} for its first parent)`,
        );
      },
    },
  });

await play({
  title:
    'P. Two clean catch-ups of a base that moves by merge commits, each of a branch cut from the original fork, on the last round',
  spent: 2,
  landed: null,
  records: 'proved head',
  history: {
    describe:
      "two merges of the base's tip; each tip is the base's own merge commit of a branch cut from the original fork, of a file the change does not reach",
    make: (lane, other) => {
      const fork = git(other, 'rev-parse', 'HEAD');
      cutBeside(other, 'pull-1', fork, 'src/unrelated.ts', 'export const unrelated = 2;\n');
      const first = takeIn(other, 'pull-1', 'the base');
      mergeIn(lane, first);
      cutBeside(other, 'pull-2', fork, 'src/extra.ts', 'export const extra = 1;\n');
      const second = takeIn(other, 'pull-2', 'the base');
      mergeIn(lane, second);
    },
  },
});
