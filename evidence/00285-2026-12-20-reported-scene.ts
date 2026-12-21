/**
 * The reported scene, driven through the floor's public surface only: `put`, `walkOnce`, `owed`.
 * No private field is set and no method is replaced. Run it from the root of a checkout; it loads
 * the floor from that checkout, so the same file runs unchanged at two commits.
 *
 *   SCENE_STATE=$(mktemp -d) PATH=<dir holding the stand-in gh and claude>:$PATH bun <this file>
 *
 * What stands in for the outside world:
 *   - the tracker: the stand-in `gh`, which answers `issue list` from a JSON file and applies
 *     `--state` and `--label` to it; closing an incident here is `state: CLOSED` with its labels
 *     left on, the way a person closes one without lifting the label
 *   - the walker: the stand-in `claude`, which writes the verdict the scene prepared; no model runs
 *   - the environment: a local HTTP server whose status the scene sets
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const at = (path: string) => join(root, path);
const { Floor } = await import(at('skills/burn-down-github-issues/lib/floor/floor.ts'));
const { resolveFloor } = await import(at('skills/burn-down-github-issues/lib/floor/config.ts'));
const { readLedger, latestByItem } = await import(
  at('skills/burn-down-github-issues/lib/floor/ledger.ts')
);
const { createContext } = await import(at('skills/fix-github-issue/lib/context.ts'));

const run = (cwd: string, ...argv: string[]) => {
  // Fixed dates, so the scene's own commits hash the same on every run.
  const env = {
    ...process.env,
    GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
    GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
  };
  const proc = Bun.spawnSync(argv, { cwd, env, stdout: 'pipe', stderr: 'pipe' });
  if (proc.exitCode !== 0) throw new Error(`${argv.join(' ')}: ${proc.stderr.toString()}`);
  return proc.stdout.toString().trim();
};

console.log(`checkout commit: ${run(root, 'git', 'rev-parse', 'HEAD')}`);
console.log(
  `floor.ts blob:   ${run(root, 'git', 'rev-parse', 'HEAD:skills/burn-down-github-issues/lib/floor/floor.ts')}`,
);

let status = 200;
const server = Bun.serve({ port: 0, fetch: () => new Response('ok', { status }) });
const scratch = mkdtempSync(join(tmpdir(), 'scene-274-'));
const state = process.env.SCENE_STATE ?? '';
if (!state || !existsSync(state)) throw new Error('start with SCENE_STATE naming an empty directory');

const PROJECT = {
  name: 'Scene',
  repo: 'o/floor',
  remote: 'origin',
  baseBranch: 'main',
  evidenceBranch: 'evidence',
  checkCommand: 'true',
  installCommand: 'true',
  conventionDocs: [],
  sizingScale: 'fib',
  sharedServices: [],
  portBase: 9000,
  portSpan: 10,
  pathAliases: [],
  sourceExtensions: ['.ts'],
  alwaysInvalidates: [],
  touchPaths: { migration: [], ci: [] },
  worktreeRoot: 'wt',
};

type Issue = { number: number; state: 'OPEN' | 'CLOSED'; title: string; labels: string[] };
type Verdict = 'present' | 'absent';

/** One scene: its own repository, floor directory, tracker file, and call record. */
function scene(title: string, incident: Issue, environment: Record<string, unknown> = {}) {
  console.log(`\n${'='.repeat(100)}\n${title}\n${'='.repeat(100)}`);
  const dir = mkdtempSync(join(scratch, 's-'));
  const repo = join(dir, 'repo');
  const remote = join(dir, 'remote.git');
  mkdirSync(repo);
  const git = (...args: string[]) =>
    run(repo, 'git', '-c', 'user.name=scene', '-c', 'user.email=scene@example.invalid', ...args);
  run(dir, 'git', 'init', '-q', '--bare', '-b', 'main', remote);
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'before the merge');
  const older = git('rev-parse', 'HEAD');
  git('commit', '-q', '--allow-empty', '-m', 'the merge of pull request 7');
  const merge = git('rev-parse', 'HEAD');
  git('remote', 'add', 'origin', remote);
  git('push', '-q', 'origin', 'main');
  git('fetch', '-q', 'origin');

  // The stand-ins read one state directory, named in the environment the scene was started with.
  const tracker = join(state, 'tracker.json');
  const calls = join(state, 'calls.log');
  const walker = join(state, 'walker-answer.json');
  writeFileSync(calls, '');

  const issue = { ...incident };
  const writeTracker = () =>
    writeFileSync(
      tracker,
      JSON.stringify([{ ...issue, labels: issue.labels.map((name) => ({ name })) }]),
    );
  writeTracker();

  const callbacksDir = join(dir, 'callbacks');
  mkdirSync(callbacksDir);
  const ctx = createContext({
    project: PROJECT,
    knobs: { autoMerge: 'never', maxReviewRounds: 3, checksTimeoutMinutes: 1, smokeTimeoutMinutes: 1 },
    seats: { worker: { engine: 'fixture' }, reviewer: { engine: 'fixture2' } },
    repoRoot: repo,
    invokeRoot: repo,
    promptsDirs: [at('skills/burn-down-github-issues/prompts')],
    dryRun: false,
    runDir: join(dir, 'runs'),
    botLogin: 'loop-bot',
    log: () => {},
    step: () => {},
  });
  const { floor: config, faults } = resolveFloor({
    environment: { kind: 'web', baseUrl: `http://localhost:${server.port}`, ...environment },
  });
  if (faults.length > 0) throw new Error(faults.join('; '));
  const printed: string[] = [];
  const floorDir = join(dir, 'floor');
  const switchFile = join(dir, 'line-switch');
  const floor = new Floor({
    ctx,
    config,
    dir: floorDir,
    switchFile,
    callbacksDir,
    seats: { walker: { engine: 'claude' }, callback: { engine: 'fixture' } },
    maxPoints: 2,
    log: () => {},
    print: (text: string) => printed.push(text),
  });

  let seen = 0;
  const say = (text: string) => console.log(`\n-- ${text}`);
  return {
    older,
    merge,
    say,
    put() {
      floor.put({
        issue: 70,
        title: 'move the page',
        pr: 7,
        sha: merge,
        mergedAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
        paths: ['src/page.ts'],
      });
      say('merge-up: pull request 7 ("move the page") is put on the floor');
    },
    tracker(change: Partial<Issue> | 'UNREACHABLE', what: string) {
      if (change === 'UNREACHABLE') writeFileSync(tracker, 'UNREACHABLE');
      else {
        Object.assign(issue, change);
        writeTracker();
      }
      say(`tracker: ${what}`);
    },
    async walk(what: string, options: { walkerSays?: Verdict; livenessOnly?: boolean } = {}) {
      if (options.walkerSays)
        writeFileSync(
          walker,
          JSON.stringify({
            entries: [
              {
                itemId: 'pull-request:7',
                rung: 'exercise',
                verdict: options.walkerSays,
                reason:
                  options.walkerSays === 'present'
                    ? 'the page answers at its new address'
                    : 'the page is not at its new address',
              },
            ],
          }),
        );
      const before = printed.length;
      const result = await floor.walkOnce({ livenessOnly: options.livenessOnly });
      say(
        `${what} (${options.livenessOnly ? 'liveness only' : 'full walk'}${
          options.walkerSays ? `; the walker will answer ${options.walkerSays}` : ''
        }; environment answers ${status})`,
      );
      if (!result) {
        console.log('   the walk returned nothing');
        return;
      }
      const lines = (result.readout as string).split('\n');
      // The header carries the wall clock; everything under it is the readout as the floor built it.
      // The probe's response time is replaced too, so two runs compare line for line.
      console.log(
        lines
          .map((line, i) => `   | ${i === 0 ? line.replace(/\d.*$/, '<clock>') : line.replace(/\b\d+ms\b/, 'Nms')}`)
          .join('\n'),
      );
      console.log(`   the floor printed this readout itself: ${printed.length > before ? 'yes' : 'no (a walk with no news prints nothing)'}`);
      const all = readFileSync(calls, 'utf8').split('\n').filter(Boolean);
      const mine = all.slice(seen);
      seen = all.length;
      console.log(`   calls during this walk: ${mine.length === 0 ? 'none' : ''}`);
      for (const call of mine) console.log(`     ${call}`);
      const newest = [...latestByItem(readLedger(floorDir)).values()]
        .map((entry: { itemId: string; verdict: string }) => `${entry.itemId}=${entry.verdict}`)
        .join(', ');
      console.log(`   newest ledger verdicts: ${newest}`);
      console.log(
        `   owed('all'): [${floor
          .owed('all')
          .map((item: { id: string }) => item.id)
          .join(', ')}]`,
      );
      console.log(
        `   line switch: ${existsSync(switchFile) ? readFileSync(switchFile, 'utf8').split('\n')[0] : 'go (never written)'}`,
      );
      const needs = lines.filter((line) => line.includes('parked for you'));
      console.log(`   RESULT "parked for you" lines in this readout: ${needs.length}`);
      appendFileSync(join(scratch, 'tally'), `${title.split(':')[0]} | ${what} | ${needs.length}\n`);
    },
  };
}

const PARKED: Issue = {
  number: 41,
  state: 'OPEN',
  title: 'floor: pull-request:7 is absent',
  labels: ['floor/incident', 'loop/parked'],
};

{
  const s = scene('S1: the incident is closed with its label left on, and the next walk verifies the merge', PARKED);
  s.put();
  await s.walk('walk 1', { walkerSays: 'absent' });
  s.tracker({ state: 'CLOSED' }, 'a person closes incident #41; its loop/parked label stays on');
  await s.walk('walk 2', { walkerSays: 'present' });
  await s.walk('walk 3', { livenessOnly: true });
  await s.walk('walk 4');
}
{
  const s = scene('S2: the next walk verifies the merge while the incident is still open and parked', PARKED);
  s.put();
  await s.walk('walk 1', { walkerSays: 'absent' });
  await s.walk('walk 2', { walkerSays: 'present' });
}
{
  const s = scene('S3: the incident is closed with its label left on; the item is not walked again yet', PARKED);
  s.put();
  await s.walk('walk 1', { walkerSays: 'absent' });
  s.tracker({ state: 'CLOSED' }, 'a person closes incident #41; its loop/parked label stays on');
  await s.walk('walk 2', { livenessOnly: true });
}
{
  const s = scene('S4: still wrong and the incident is still open and parked', PARKED);
  s.put();
  await s.walk('walk 1', { walkerSays: 'absent' });
  await s.walk('walk 2', { walkerSays: 'absent' });
  await s.walk('walk 3', { livenessOnly: true });
}
{
  const s = scene('S5: still wrong, and the tracker cannot be reached', PARKED);
  s.put();
  await s.walk('walk 1', { walkerSays: 'absent' });
  s.tracker('UNREACHABLE', 'every issue list now fails with "error connecting to api.github.com"');
  await s.walk('walk 2', { livenessOnly: true });
}
{
  const s = scene('S6: still wrong; the incident stays open and a person lifts loop/parked to hand it back', PARKED);
  s.put();
  await s.walk('walk 1', { walkerSays: 'absent' });
  s.tracker({ labels: ['floor/incident'] }, 'a person lifts loop/parked from incident #41; it stays open');
  await s.walk('walk 2', { livenessOnly: true });
}
{
  const s = scene('S7: the environment is down with its incident parked, then answers again', {
    ...PARKED,
    title: 'floor: liveness is down',
  });
  status = 503;
  await s.walk('walk 1');
  status = 200;
  await s.walk('walk 2');
}
{
  const dir = mkdtempSync(join(scratch, 'rev-'));
  const file = join(dir, 'deployed');
  const s = scene(
    'S8: parked while absent, then the environment rolls back to before the merge (a pending verdict)',
    PARKED,
    { revisionCommand: `cat '${file}'` },
  );
  writeFileSync(file, `${s.merge}\n`);
  s.put();
  await s.walk('walk 1', { walkerSays: 'absent' });
  writeFileSync(file, `${s.older}\n`);
  s.say('environment: the deployed revision is now the commit before the merge');
  await s.walk('walk 2', { walkerSays: 'absent' });
}
{
  const s = scene('S9: still wrong; the incident stays open and parked, and a person edits its title', PARKED);
  s.put();
  await s.walk('walk 1', { walkerSays: 'absent' });
  s.tracker({ title: 'the page did not move' }, 'a person retitles incident #41; it stays open with loop/parked on');
  await s.walk('walk 2', { livenessOnly: true });
}

console.log(`\n${'='.repeat(100)}\nTALLY: scene | walk | "parked for you" lines\n${'='.repeat(100)}`);
console.log(readFileSync(join(scratch, 'tally'), 'utf8').trimEnd());
server.stop(true);
process.exit(0);
