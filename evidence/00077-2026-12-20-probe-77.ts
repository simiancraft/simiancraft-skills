// Probe for issue 77: calls gateRunFault and strandedVerdict directly on inputs the repository's
// tests do not spell out. Save at the root of a checkout and run `bun probe-77.ts`.
// It prints every answer and exits 1 if any differs from the expectation written beside it.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeTracker, fakeIssue } from './skills/carve-github-issue/lib/fake-tracker.ts';
import type { Context } from './skills/fix-github-issue/lib/context.ts';
import { PROOF_FILE } from './skills/fix-github-issue/lib/control-files.ts';
import { strandedVerdict } from './skills/fix-github-issue/lib/resume.ts';
import { codedComment, unprovedComment } from './skills/fix-github-issue/lib/work-markers.ts';
import { gateRunFault } from './skills/prove-github-issue/lib/prove.ts';

let wrong = 0;
const row = (label: string, expected: string, actual: string, detail = '') => {
  const ok = expected === actual;
  if (!ok) wrong++;
  console.log(`${ok ? 'ok   ' : 'WRONG'}  ${label}\n         expected ${expected}; got ${actual}`);
  if (detail) console.log(`         ${detail}`);
};

const CHECK = 'bun run check';
const CI = 'bun run ci';
const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
type Project = Parameters<typeof gateRunFault>[0];
const withCi = { checkCommand: CHECK, ciCommand: CI } as Project;
const withoutCi = { checkCommand: CHECK } as Project;

console.log('== gateRunFault: which command is owed ==');
for (const [label, project, gated, record, expected] of [
  ['ciCommand set, head is the gated commit, no record', withCi, HEAD, undefined, 'fault'],
  ['ciCommand unset, head is the gated commit, no record', withoutCi, HEAD, undefined, 'null'],
  ['ciCommand unset, head is the gated commit, a failing record', withoutCi, HEAD, { command: CHECK, sha: HEAD, exitCode: 1 }, 'null'],
  ['ciCommand unset, head moved, no record', withoutCi, OTHER, undefined, 'fault'],
  ['ciCommand unset, gated unknown, no record', withoutCi, '', undefined, 'fault'],
  ['ciCommand set, a passing record of checkCommand', withCi, HEAD, { command: CHECK, sha: HEAD, exitCode: 0 }, 'fault'],
  ['ciCommand unset, head moved, a passing record of checkCommand', withoutCi, OTHER, { command: CHECK, sha: HEAD, exitCode: 0 }, 'null'],
] as const) {
  const fault = gateRunFault(project, HEAD, gated, record);
  row(label, expected, fault === null ? 'null' : 'fault', fault ?? '');
}

console.log('\n== gateRunFault: what counts as a passing record (ciCommand set, command owed is `bun run ci`) ==');
const passing = { command: CI, sha: HEAD, exitCode: 0 };
for (const [label, record, expected] of [
  ['the matching record', passing, 'null'],
  ['the matching record with an extra field', { ...passing, note: 'ran in 40s' }, 'null'],
  ['absent', undefined, 'fault'],
  ['null', null, 'fault'],
  ['a string', 'passed', 'fault'],
  ['an array', [CI, HEAD, 0], 'fault'],
  ['an empty object', {}, 'fault'],
  ['the command with a trailing space', { ...passing, command: `${CI} ` }, 'fault'],
  ['the command inside a longer one', { ...passing, command: `${CI} || true` }, 'fault'],
  ['the 12-character SHA', { ...passing, sha: HEAD.slice(0, 12) }, 'fault'],
  ['the SHA in upper case', { ...passing, sha: HEAD.toUpperCase() }, 'fault'],
  ['exit code 1', { ...passing, exitCode: 1 }, 'fault'],
  ['exit code "0"', { ...passing, exitCode: '0' }, 'fault'],
  ['exit code null', { ...passing, exitCode: null }, 'fault'],
  ['exit code false', { ...passing, exitCode: false }, 'fault'],
  ['no exit code', { command: CI, sha: HEAD }, 'fault'],
] as const) {
  const fault = gateRunFault(withCi, HEAD, HEAD, record);
  row(label, expected, fault === null ? 'null' : 'fault', fault ?? '');
}

console.log('\n== gateRunFault: the message ==');
const long = gateRunFault(withCi, HEAD, HEAD, { command: 'x'.repeat(1000), sha: HEAD, exitCode: 0 }) ?? '';
const said = long.slice(long.indexOf('gateRun is ') + 'gateRun is '.length);
row('a long record is cut at 300 characters', '300', String(said.length));
row('names the command and the 12-character head', 'true', String(long.includes(`\`${CI}\` at ${HEAD.slice(0, 12)}:`)));

console.log('\n== strandedVerdict: a real temporary repository and a fake tracker ==');
const scratch = mkdtempSync(join(tmpdir(), 'probe-77-'));
try {
  const git = (cwd: string, ...args: string[]) => {
    const run = Bun.spawnSync(
      ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      { cwd, stdout: 'pipe', stderr: 'pipe' },
    );
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    return run.stdout.toString().trim();
  };
  const repo = join(scratch, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'one');
  const head = git(repo, 'rev-parse', 'HEAD');
  const lane = (issue: number) => {
    const dir = join(repo, 'wt', `issue-${issue}`);
    git(repo, 'worktree', 'add', '-q', '-b', `fix/probe-${issue}`, dir, head);
    return dir;
  };
  const context = (io: FakeTracker, logs: string[], ciCommand?: string) =>
    ({
      repoRoot: repo,
      project: { worktreeRoot: 'wt', repo: 'o/r', checkCommand: CHECK, ciCommand },
      io,
      runId: 'this-run',
      botLogin: 'bot',
      dryRun: false,
      knobs: { maxReviewRounds: 3 },
      log: (m: string) => logs.push(m),
    }) as unknown as Context;
  const leave = (dir: string, issue: number, gateRun?: unknown) =>
    writeFileSync(
      join(dir, PROOF_FILE),
      JSON.stringify({ issue, verdict: 'proved', reason: 'proved', pr: 9, branch: `fix/probe-${issue}`, gateRun }),
    );
  const coded = (issue: number, gated: string) =>
    codedComment('dead-run', { branch: `fix/probe-${issue}`, sha: head, gated, touches: ['code'] }, 'the hand-off');
  const unproved = (issue: number) => unprovedComment('dead-run', `fix/probe-${issue}`, head, 'not shown');
  const answer = (io: FakeTracker, issue: number, dir: string, ciCommand?: string) => {
    const logs: string[] = [];
    let said: string;
    try {
      const verdict = strandedVerdict(context(io, logs, ciCommand), issue, dir);
      said = verdict === null ? 'null' : verdict.verdict;
    } catch (error) {
      said = `threw ${(error as Error).message.split('\n')[0]}`;
    }
    return { said, logs: logs.join(' | ').replaceAll(scratch, '<tmp>') };
  };

  // The newest loop-step marker is `unproved`, after a `coded` gated at the head; ciCommand unset.
  {
    const io = new FakeTracker('bot', [fakeIssue(50)]);
    io.comment(50, 'bot', coded(50, head));
    io.comment(50, 'bot', unproved(50));
    const dir = lane(50);
    leave(dir, 50);
    let a = answer(io, 50, dir);
    row('newest marker is unproved, no record: a record is owed', 'null', a.said, a.logs);
    leave(dir, 50, { command: CHECK, sha: head, exitCode: 0 });
    a = answer(io, 50, dir);
    row('newest marker is unproved, a passing record of checkCommand', 'fixed', a.said, a.logs);
  }
  // The newest marker is `coded` gated at the head, after an older `unproved`; ciCommand unset.
  {
    const io = new FakeTracker('bot', [fakeIssue(51)]);
    io.comment(51, 'bot', unproved(51));
    io.comment(51, 'bot', coded(51, head));
    const dir = lane(51);
    leave(dir, 51);
    const a = answer(io, 51, dir);
    row('newest marker is coded at the gated head, no record: none is owed', 'fixed', a.said, a.logs);
  }
  // A `coded` marker somebody other than the bot wrote is not an announcement.
  {
    const io = new FakeTracker('bot', [fakeIssue(52)]);
    io.comment(52, 'somebody-else', coded(52, head));
    const dir = lane(52);
    leave(dir, 52);
    const a = answer(io, 52, dir);
    row('a coded marker from another author, no record: a record is owed', 'null', a.said, a.logs);
  }
  // The lane's HEAD cannot be read: the directory holds a proved answer but is not a repository.
  {
    const io = new FakeTracker('bot', [fakeIssue(53)]);
    io.comment(53, 'bot', coded(53, head));
    const dir = join(scratch, 'not-a-repository');
    mkdirSync(dir);
    leave(dir, 53, { command: CI, sha: head, exitCode: 0 });
    const a = answer(io, 53, dir, CI);
    row('lane HEAD unreadable, a record that would match: not believed, no throw', 'null', a.said, a.logs);
  }
  // ciCommand set: the announcement's gated commit does not excuse the record.
  {
    const io = new FakeTracker('bot', [fakeIssue(54)]);
    io.comment(54, 'bot', coded(54, head));
    const dir = lane(54);
    leave(dir, 54, { command: CHECK, sha: head, exitCode: 0 });
    const a = answer(io, 54, dir, CI);
    row('ciCommand set, a passing record of checkCommand only', 'null', a.said, a.logs);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

console.log(`\n${wrong === 0 ? 'every answer is the expected one' : `${wrong} answer(s) differ from the expectation`}`);
process.exit(wrong === 0 ? 0 : 1);
