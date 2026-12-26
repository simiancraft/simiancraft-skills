// mutants.ts: break the change one way at a time and see whether its tests notice.
//
//   cd <a clean checkout of the head> && bun <path to this file>
//
// For each edit: the named file is rewritten with one replacement (the text to replace must occur
// exactly once), the two test files the change adds to are run
//   bun test skills/carve-github-issue/lib/tree.rate-limit.test.ts skills/carve-github-issue/lib/claims.test.ts
// and, only when they pass, the wider tracker suites
//   bun test skills/carve-github-issue skills/fix-github-issue/lib/blockers skills/fix-github-issue/lib/shell
// then the file is restored and one line is printed: KILLED with the number of failing tests (and
// `wider` when only the wider suites noticed), or SURVIVED. A run that has not ended after 120 s
// is stopped and counted as killed (never ended). The checkout is left as it was found; the last
// line prints `git status --porcelain` to show it. ONLY=T4,B1 runs the named edits alone.
// WHOLE_SUITE=1 also runs the whole `bun test` (it needs `bun install --frozen-lockfile` in the
// checkout first; 900 s limit) for an edit both of those let through.
// RUN=<shell command> runs that command under each edit instead of the tests and prints what it
// printed: a way to show what the head does differently with an edit the tests let through.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TREE = 'skills/carve-github-issue/lib/tree.ts';
const CLAIMS = 'skills/carve-github-issue/lib/claims.ts';
const FAKE = 'skills/carve-github-issue/lib/fake-tracker.ts';
const BLOCKERS = 'skills/fix-github-issue/lib/blockers.ts';
const FOCUSED = [
  'skills/carve-github-issue/lib/tree.rate-limit.test.ts',
  'skills/carve-github-issue/lib/claims.test.ts',
];
const WIDER = [
  'skills/carve-github-issue',
  'skills/fix-github-issue/lib/blockers',
  'skills/fix-github-issue/lib/shell',
];

type Edit = { name: string; file: string; find: string; put: string };
const EDITS: Edit[] = [
  // --- what a failed read means ---
  {
    name: 'T1 a refusal for rate is no longer a failure that says nothing about the issue',
    file: TREE,
    find: '    error instanceof RateLimited ||\n',
    put: '',
  },
  {
    name: 'T2 exhaustion is no longer a failure that says nothing about the issue',
    file: TREE,
    find: '    error instanceof RateLimitWaitExhausted ||\n',
    put: '',
  },
  {
    name: 'T3 a stopping run is no longer a failure that says nothing about the issue',
    file: TREE,
    find: '    error instanceof RunStopping\n  );',
    put: '    false\n  );',
  },
  {
    name: 'T4 the missing-issue pattern is tried on every failure again, the command line included',
    file: TREE,
    find: '  return !saysNothing(error) && /could not resolve|not found|404/i.test((error as Error).message);',
    put: '  return /could not resolve|not found|404/i.test((error as Error).message);',
  },
  {
    name: 'T5 the synchronous comment listing wraps a refusal for rate in the plain error again',
    file: TREE,
    find: '        // Thrown as it came: whatever settles the step must still tell an outage from a failure.\n        if (saysNothing(error)) throw error;',
    put: '        // Thrown as it came: whatever settles the step must still tell an outage from a failure.\n        if (error instanceof TransportFailure) throw error;',
  },
  {
    name: 'T6 the waiting comment listing wraps every failure in the plain error',
    file: TREE,
    find: '        // about the thread is thrown as it came.\n        if (saysNothing(error)) throw error;\n',
    put: '        // about the thread is thrown as it came.\n',
  },
  // --- the production tracker that waits ---
  {
    name: 'W1 the waiting view does not wait on `gh issue view`',
    file: TREE,
    find: '        raw = JSON.parse(await ghWaiting(ctx, viewArgs(n))) as RawView;',
    put: "        raw = JSON.parse(sh(ctx, ['gh', ...viewArgs(n)])) as RawView;",
  },
  {
    name: 'W2 the waiting view does not wait on the comment listing',
    file: TREE,
    find: '        const pages = await apiWaiting(ctx, `repos/{repo}/issues/${n}/comments`, EVERY_PAGE);',
    put: '        const pages = api(ctx, `repos/{repo}/issues/${n}/comments`, EVERY_PAGE);',
  },
  {
    name: 'W3 the waiting view enriches blockers with the synchronous, swallowing read',
    file: TREE,
    find: '      return (await enrichBlockersWaiting(ctx, [toNode(raw, rest, ctx.botLogin, ctx.log)]))[0];',
    put: '      return enrichBlockers(ctx, [toNode(raw, rest, ctx.botLogin, ctx.log)])[0];',
  },
  {
    name: 'W4 the waiting timeline read does not wait',
    file: TREE,
    find: '      return sizedIn(await apiWaiting(ctx, `repos/{repo}/issues/${n}/timeline`, EVERY_PAGE));',
    put: '      return sizedIn(api(ctx, `repos/{repo}/issues/${n}/timeline`, EVERY_PAGE));',
  },
  {
    name: 'W5 the waiting pull request listing does not wait',
    file: TREE,
    find: "      return (await ghWaiting(ctx, PULL_BRANCH_ARGS)).split('\\n').filter(Boolean);",
    put: "      return sh(ctx, ['gh', ...PULL_BRANCH_ARGS]).split('\\n').filter(Boolean);",
  },
  {
    name: 'W6 the waiting search does not wait on the listing',
    file: TREE,
    find: '      const listed = JSON.parse(await ghWaiting(ctx, searchArgs(q))) as Issue[];',
    put: "      const listed = JSON.parse(sh(ctx, ['gh', ...searchArgs(q)])) as Issue[];",
  },
  {
    name: 'W7 the waiting search enriches blockers with the synchronous, swallowing read',
    file: TREE,
    find: '      return enrichBlockersWaiting(ctx, listed);',
    put: '      return enrichBlockers(ctx, listed);',
  },
  {
    name: 'W8 the waiting write does not wait',
    file: TREE,
    find: '      await ghWaiting(ctx, ghArgs(op));\n    },\n    async create',
    put: '      sh(ctx, op.argv);\n    },\n    async create',
  },
  {
    name: 'W9 the waiting create does not wait',
    file: TREE,
    find: '      return createdNumber(await ghWaiting(ctx, ghArgs(op)));',
    put: '      return createdNumber(sh(ctx, op.argv));',
  },
  {
    name: 'W10 a waiting write accepts a command that is not gh',
    file: TREE,
    find: "  if (op.argv[0] !== 'gh') throw new Error(`not a gh command: ${op.argv.join(' ')}`);\n",
    put: '',
  },
  // --- an injected tracker, waited on ---
  {
    name: 'I1 a wrapped tracker does not wait on a view',
    file: TREE,
    find: '    view: (n) => throughRateLimit(ctx, () => io.view(n)),',
    put: '    view: async (n) => io.view(n),',
  },
  {
    name: 'I2 a wrapped tracker does not wait on a search',
    file: TREE,
    find: '    search: (q) => throughRateLimit(ctx, () => io.search(q)),',
    put: '    search: async (q) => io.search(q),',
  },
  {
    name: 'I3 a wrapped tracker does not wait on the pull request listing',
    file: TREE,
    find: '    openPullBranches: () => throughRateLimit(ctx, () => io.openPullBranches()),',
    put: '    openPullBranches: async () => io.openPullBranches(),',
  },
  {
    name: 'I4 a wrapped tracker does not wait on a write',
    file: TREE,
    find: '    write: (op) => throughRateLimit(ctx, () => io.write(op)),',
    put: '    write: async (op) => io.write(op),',
  },
  {
    name: 'I5 a wrapped tracker does not wait on a create',
    file: TREE,
    find: '    create: (op) => throughRateLimit(ctx, () => io.create(op)),',
    put: '    create: async (op) => io.create(op),',
  },
  {
    name: 'I6 a wrapped tracker does not wait on the timeline read',
    file: TREE,
    find: '  if (io.sizedAt) waiting.sizedAt = (n) => throughRateLimit(ctx, () => io.sizedAt?.(n) ?? null);',
    put: '  if (io.sizedAt) waiting.sizedAt = async (n) => io.sizedAt?.(n) ?? null;',
  },
  {
    name: 'I7 a wrapped tracker has a timeline read even when the tracker has none',
    file: TREE,
    find: '  if (io.sizedAt) waiting.sizedAt =',
    put: '  waiting.sizedAt =',
  },
  // --- the shared pieces the synchronous tracker now also runs through ---
  {
    name: 'R1 the paginated reads lose --paginate',
    file: TREE,
    find: "const EVERY_PAGE = ['--paginate', '--slurp', '-X', 'GET', '-f', 'per_page=100'];",
    put: "const EVERY_PAGE = ['--slurp', '-X', 'GET', '-f', 'per_page=100'];",
  },
  {
    name: 'R2 the timeline answers the oldest size label, not the newest',
    file: TREE,
    find: '  return sized.at(-1)?.created_at ?? null;',
    put: '  return sized.at(0)?.created_at ?? null;',
  },
  {
    name: 'R3 a tree read no longer stands a deleted node in for a child that does not exist',
    file: TREE,
    find: '  for (const n of issue.subIssues) children.push((yield n) ?? deletedNode(n));',
    put: '  for (const n of issue.subIssues) {\n    const child = yield n;\n    if (child) children.push(child);\n  }',
  },
  {
    name: 'R4 a tree read views blockers before children',
    file: TREE,
    find: '  const children: Node[] = [];\n  for (const n of issue.subIssues) children.push((yield n) ?? deletedNode(n));\n  const blockers: Node[] = [];\n  for (const b of issue.blockedBy?.nodes ?? [])\n    blockers.push((yield b.number) ?? deletedNode(b.number));\n',
    put: '  const blockers: Node[] = [];\n  for (const b of issue.blockedBy?.nodes ?? [])\n    blockers.push((yield b.number) ?? deletedNode(b.number));\n  const children: Node[] = [];\n  for (const n of issue.subIssues) children.push((yield n) ?? deletedNode(n));\n',
  },
  {
    name: 'R5 blockers are read in one batch of any size, not batches of a hundred',
    file: BLOCKERS,
    find: '  for (let start = 0; start < numbers.length; start += 100)\n    batches.push(numbers.slice(start, start + 100));',
    put: '  if (numbers.length > 0) batches.push(numbers);',
  },
  // --- blocker enrichment ---
  {
    name: 'B1 the waiting enrichment swallows exhaustion',
    file: BLOCKERS,
    find: '      if (error instanceof RateLimitWaitExhausted || error instanceof RunStopping) throw error;',
    put: '      if (error instanceof RunStopping) throw error;',
  },
  {
    name: 'B2 the waiting enrichment swallows a stopping run',
    file: BLOCKERS,
    find: '      if (error instanceof RateLimitWaitExhausted || error instanceof RunStopping) throw error;',
    put: '      if (error instanceof RateLimitWaitExhausted) throw error;',
  },
  {
    name: 'B3 the waiting enrichment does not wait',
    file: BLOCKERS,
    find: "      reads.apply(await apiWaiting(ctx, 'graphql', reads.args(batch)));",
    put: "      reads.apply(sh(ctx, ['gh', 'api', 'graphql', ...reads.args(batch)]));",
  },
  {
    name: 'B4 the waiting enrichment throws any failed read: no longer best effort',
    file: BLOCKERS,
    find: '      if (error instanceof RateLimitWaitExhausted || error instanceof RunStopping) throw error;\n      reads.unread(batch, error);',
    put: '      throw error;',
  },
  {
    name: 'B5 the synchronous enrichment throws a failed read: no longer best effort',
    file: BLOCKERS,
    find: '      reads.unread(batch, error);\n    }\n  }\n  return issues;\n}\n\n/**',
    put: '      throw error;\n    }\n  }\n  return issues;\n}\n\n/**',
  },
  // --- the selector and the gate ---
  {
    name: 'C1 the waiting selector ignores an injected tracker and reads GitHub',
    file: CLAIMS,
    find: '  return injected ? waitingIo(ctx, injected) : ghIoWaiting(ctx);',
    put: '  return ghIoWaiting(ctx);',
  },
  {
    name: 'C2 the waiting selector hands back the injected tracker unwrapped: nothing waits',
    file: CLAIMS,
    find: '  return injected ? waitingIo(ctx, injected) : ghIoWaiting(ctx);',
    put: '  return injected ? (injected as unknown as WaitingTrackerIo) : ghIoWaiting(ctx);',
  },
  {
    name: 'C3 the waiting gate does not look at the lease before the read',
    file: CLAIMS,
    find: '  const lost = lostLeaseGate(ctx, issue);\n  if (lost) return lost;\n  const tree = await readTreeWaiting(ctx, issue, io);',
    put: '  const tree = await readTreeWaiting(ctx, issue, io);',
  },
  {
    name: 'C4 the waiting gate does not look at the lease again after the read',
    file: CLAIMS,
    find: '  return lostLeaseGate(ctx, issue) ?? gateOn(ctx, tree, ceiling);\n}\n\n/** A lease this process',
    put: '  return gateOn(ctx, tree, ceiling);\n}\n\n/** A lease this process',
  },
  {
    name: 'C5 the synchronous gate does not look at the lease',
    file: CLAIMS,
    find: '  return lostLeaseGate(ctx, issue) ?? gateOn(ctx, readTree(ctx, issue, io), ceiling);',
    put: '  return gateOn(ctx, readTree(ctx, issue, io), ceiling);',
  },
  {
    name: 'C6 the synchronous gate reads the tracker before it looks at the lease',
    file: CLAIMS,
    find: '  return lostLeaseGate(ctx, issue) ?? gateOn(ctx, readTree(ctx, issue, io), ceiling);',
    put: '  const tree = readTree(ctx, issue, io);\n  return lostLeaseGate(ctx, issue) ?? gateOn(ctx, tree, ceiling);',
  },
  // --- the fake ---
  {
    name: 'F1 the fake does not ask before a view',
    file: FAKE,
    find: '    this.asked(`view ${n}`);\n',
    put: '',
  },
  {
    name: 'F2 the fake does not ask before a search',
    file: FAKE,
    find: '    this.asked(`search ${q}`);\n',
    put: '',
  },
  {
    name: 'F3 the fake does not ask before the pull request listing',
    file: FAKE,
    find: "    this.asked('openPullBranches');\n",
    put: '',
  },
  {
    name: 'F4 the fake does not ask before the timeline read',
    file: FAKE,
    find: '    this.asked(`sizedAt ${n}`);\n',
    put: '',
  },
  {
    name: 'F5 the fake does not ask before a write',
    file: FAKE,
    find: '    this.asked(`write ${op.description}`);\n',
    put: '',
  },
];

const run = (paths: string[], timeout = 120_000) => {
  const proc = Bun.spawnSync(['bun', 'test', ...paths], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout,
  });
  const out = `${proc.stdout.toString()}${proc.stderr.toString()}`;
  const pass = Number(/^\s*(\d+) pass$/m.exec(out)?.[1] ?? 0);
  const fail = Number(/^\s*(\d+) fail$/m.exec(out)?.[1] ?? 0);
  if (proc.exitCode === null || proc.signalCode) return { passed: false, said: 'never ended, stopped' };
  if (proc.exitCode === 0) return { passed: true, said: `${pass} pass, ${fail} fail` };
  const names = [...new Set([...out.matchAll(/^\(fail\) (.*?)(?: \[[\d.]+m?s\])?$/gm)].map((m) => m[1]))];
  if (fail > 0)
    return { passed: false, said: `${fail} of ${pass + fail} tests fail`, names };
  return { passed: false, said: `exit ${proc.exitCode}, the file did not load or run` };
};

const only = process.env.ONLY?.split(',');
let killed = 0;
let wider = 0;
let wholeKilled = 0;
let survived = 0;
for (const edit of EDITS) {
  if (only && !only.some((id) => edit.name.startsWith(`${id} `))) continue;
  const path = join(process.cwd(), edit.file);
  const original = readFileSync(path, 'utf8');
  const occurrences = original.split(edit.find).length - 1;
  if (occurrences !== 1) {
    console.log(`NOT APPLIED (${occurrences} occurrences)  ${edit.name}`);
    process.exitCode = 1;
    continue;
  }
  writeFileSync(path, original.replace(edit.find, () => edit.put));
  if (process.env.RUN) {
    try {
      const proc = Bun.spawnSync(['bash', '-c', process.env.RUN], { stdout: 'pipe', stderr: 'pipe' });
      console.log(`== under the edit: ${edit.name}`);
      console.log(proc.stdout.toString().trimEnd());
      console.log();
    } finally {
      writeFileSync(path, original);
    }
    continue;
  }
  let verdict: string;
  try {
    const focused = run(FOCUSED);
    if (!focused.passed) {
      verdict = `KILLED (${focused.said})`;
      killed += 1;
    } else {
      const rest = run(WIDER);
      if (!rest.passed) {
        verdict = `KILLED wider (${rest.said})`;
        wider += 1;
      } else if (process.env.WHOLE_SUITE) {
        const whole = run([], 900_000);
        if (!whole.passed) {
          verdict = `KILLED whole suite (${whole.said}): ${(whole.names ?? []).join(' | ')}`;
          wholeKilled += 1;
        } else {
          verdict = `SURVIVED (${focused.said}; wider ${rest.said}; whole suite ${whole.said})`;
          survived += 1;
        }
      } else {
        verdict = `SURVIVED (${focused.said}; wider ${rest.said})`;
        survived += 1;
      }
    }
  } finally {
    writeFileSync(path, original);
  }
  console.log(`${verdict.padEnd(52)} ${edit.name}`);
}
if (!process.env.RUN)
  console.log(
  `\n${killed} killed by the two test files, ${wider} more by the wider suites, ${process.env.WHOLE_SUITE ? `${wholeKilled} more by the whole suite, ` : ''}${survived} survived, of ${killed + wider + wholeKilled + survived} edits`,
);
const status = Bun.spawnSync(['git', 'status', '--porcelain'], { stdout: 'pipe' });
console.log(`git status --porcelain: ${JSON.stringify(status.stdout.toString())}`);
