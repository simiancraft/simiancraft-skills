// mutants-v2.ts: break the change one way at a time and see whether its tests notice.
// v2 keeps every edit of the first version under its old id (E2 finds the same line in its new
// spelling) and adds E6 to E9, for the read of the stop made after the wait.
//
//   cd <a clean checkout of the head> && bun <path to this file>
//
// For each edit: the named file is rewritten with one replacement (the text to replace must occur
// exactly once), `bun test skills/fix-github-issue/lib/shell.rate-limit.test.ts` is run, the
// file is restored, and one line is printed: KILLED with the number of failing tests, or SURVIVED.
// A run that has not ended after 120 s is stopped and counted as killed (never ended). The
// checkout is left as it was found; the last line prints `git status --porcelain` to show it.
// ONLY=A8,H1 runs the named edits alone; WHOLE_SUITE=1 runs the whole `bun test` for each edit
// (it needs `bun install --frozen-lockfile` in the checkout first), with a 900 s limit.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LIB = 'skills/fix-github-issue/lib';
const SHELL = `${LIB}/shell.ts`;
const CONTEXT = `${LIB}/context.ts`;
const TEST = `${LIB}/shell.rate-limit.test.ts`;

type Edit = { name: string; file: string; find: string; put: string };
const EDITS: Edit[] = [
  // --- classification ---
  {
    name: 'A1 rate refusals are no longer a class: sh throws a plain Error',
    file: SHELL,
    find: "  if (cmd[0] === 'gh' && rateLimitedIn(lastError)) throw new RateLimited(message);\n",
    put: '',
  },
  {
    name: 'A2 the old list back: rate phrases are contention again, retried at 0.5, 1, and 2 s',
    file: SHELL,
    find: "    if (cmd[0] === 'gh' && rateLimitedIn(lastError)) break;\n    const contended = CONTENTION.some((needle) =>",
    put: '    const contended = [...CONTENTION, ...RATE_LIMIT].some((needle) =>',
  },
  {
    name: 'A3 the match is case-sensitive',
    file: SHELL,
    find: '  const lower = text.toLowerCase();\n',
    put: '  const lower = text;\n',
  },
  {
    name: "A4 'secondary rate limit' is not read",
    file: SHELL,
    find: "['secondary rate limit', 'was submitted too quickly', 'api rate limit']",
    put: "['was submitted too quickly', 'api rate limit']",
  },
  {
    name: "A5 'was submitted too quickly' is not read",
    file: SHELL,
    find: "['secondary rate limit', 'was submitted too quickly', 'api rate limit']",
    put: "['secondary rate limit', 'api rate limit']",
  },
  {
    name: "A6 'api rate limit' is not read",
    file: SHELL,
    find: "['secondary rate limit', 'was submitted too quickly', 'api rate limit']",
    put: "['secondary rate limit', 'was submitted too quickly']",
  },
  {
    name: 'A7 a rate phrase is read in any command, not gh alone',
    file: SHELL,
    find: "  if (cmd[0] === 'gh' && rateLimitedIn(lastError)) throw new RateLimited(message);",
    put: '  if (rateLimitedIn(lastError)) throw new RateLimited(message);',
  },
  {
    name: 'A8 the phrase is read in the command line too, not in stderr alone',
    file: SHELL,
    find: "  if (cmd[0] === 'gh' && rateLimitedIn(lastError)) throw new RateLimited(message);",
    put: "  if (cmd[0] === 'gh' && rateLimitedIn(message)) throw new RateLimited(message);",
  },
  {
    name: 'A9 a transport failure is checked before a rate refusal',
    file: SHELL,
    find: "  if (cmd[0] === 'gh' && rateLimitedIn(lastError)) throw new RateLimited(message);\n  if (cmd[0] === 'gh' && transportFailureIn(lastError)) throw new TransportFailure(message);",
    put: "  if (cmd[0] === 'gh' && transportFailureIn(lastError)) throw new TransportFailure(message);\n  if (cmd[0] === 'gh' && rateLimitedIn(lastError)) throw new RateLimited(message);",
  },
  // --- git contention ---
  {
    name: 'B1 git contention backs off 1, 2, and 4 s',
    file: SHELL,
    find: 'Bun.sleepSync(500 * 2 ** (attempt - 1));',
    put: 'Bun.sleepSync(1000 * 2 ** (attempt - 1));',
  },
  {
    name: 'B2 git contention is asked three times, not four',
    file: SHELL,
    find: 'export function sh(ctx: Context, cmd: string[], cwd = ctx.repoRoot, attempts = 4): string {',
    put: 'export function sh(ctx: Context, cmd: string[], cwd = ctx.repoRoot, attempts = 3): string {',
  },
  {
    name: "B3 'reference already exists' is no longer contention",
    file: SHELL,
    find: "  'unable to create',\n  'reference already exists',\n",
    put: "  'unable to create',\n",
  },
  {
    name: 'B4 git contention is not retried at all',
    file: SHELL,
    find: '    if (!contended || attempt === attempts) break;',
    put: '    break;',
  },
  // --- the schedule ---
  {
    name: 'C1 one wait only: 60 s',
    file: SHELL,
    find: 'export const RATE_LIMIT_WAITS_MS = [60_000, 120_000];',
    put: 'export const RATE_LIMIT_WAITS_MS = [60_000];',
  },
  {
    name: 'C2 a third wait: 60, 120, 240 s',
    file: SHELL,
    find: 'export const RATE_LIMIT_WAITS_MS = [60_000, 120_000];',
    put: 'export const RATE_LIMIT_WAITS_MS = [60_000, 120_000, 240_000];',
  },
  {
    name: 'C3 the first wait is 30 s',
    file: SHELL,
    find: 'export const RATE_LIMIT_WAITS_MS = [60_000, 120_000];',
    put: 'export const RATE_LIMIT_WAITS_MS = [30_000, 120_000];',
  },
  {
    name: 'C4 the waits do not grow: 60 then 60 s',
    file: SHELL,
    find: 'export const RATE_LIMIT_WAITS_MS = [60_000, 120_000];',
    put: 'export const RATE_LIMIT_WAITS_MS = [60_000, 60_000];',
  },
  {
    name: 'C5 the first wait is used every time',
    file: SHELL,
    find: '      const wait = RATE_LIMIT_WAITS_MS[waits];',
    put: '      const wait = waits < RATE_LIMIT_WAITS_MS.length ? RATE_LIMIT_WAITS_MS[0] : undefined;',
  },
  // --- the three ways out ---
  {
    name: 'D1 exhaustion throws the last RateLimited, not RateLimitWaitExhausted',
    file: SHELL,
    find: "        throw new RateLimitWaitExhausted(\n          `${error.message}\\nstill refused for rate after ${waits} waits (${waited}s)`,\n          { cause: error },\n        );",
    put: '        throw error;',
  },
  {
    name: 'D2 exhaustion carries no cause',
    file: SHELL,
    find: '          { cause: error },\n',
    put: '',
  },
  {
    name: 'D3 any failure is waited on, not a rate refusal alone',
    file: SHELL,
    find: '      if (!(error instanceof RateLimited)) throw error;',
    put: '      if (error instanceof RunStopping) throw error;',
  },
  {
    name: 'D4 a transport failure is waited on like a rate refusal',
    file: SHELL,
    find: '      if (!(error instanceof RateLimited)) throw error;',
    put: '      if (!(error instanceof RateLimited) && !(error instanceof TransportFailure)) throw error;',
  },
  // --- the stop ---
  {
    name: 'E1 the wait is one plain sleep: a stop during it is not heard',
    file: SHELL,
    find: '      await stoppableSleep(wait, ctx.sleep);',
    put: '      await (ctx.sleep ?? ((span: number) => Bun.sleep(span)))(wait);',
  },
  {
    name: 'E2 a refusal under a stop that has already begun is still waited on',
    file: SHELL,
    find: '      if (stopping) throw new RunStopping(NOT_ASKED_AGAIN);\n      // The line that names the refusal',
    put: '      // The line that names the refusal',
  },
  {
    name: 'E3 stoppableSleep does not check the stop once the wait has ended',
    file: SHELL,
    find: "    await sleep(Math.min(1000, ms - slept));\n  }\n  if (stopping) throw new RunStopping('the run is stopping; no longer waiting');",
    put: '    await sleep(Math.min(1000, ms - slept));\n  }',
  },
  {
    name: 'E4 stoppableSleep checks the stop only once the wait has ended',
    file: SHELL,
    find: "  for (let slept = 0; slept < ms; slept += 1000) {\n    if (stopping) throw new RunStopping('the run is stopping; no longer waiting');\n",
    put: '  for (let slept = 0; slept < ms; slept += 1000) {\n',
  },
  {
    name: 'E5 the wait sleeps on the real clock, whatever ctx.sleep is',
    file: SHELL,
    find: '      await stoppableSleep(wait, ctx.sleep);',
    put: '      await stoppableSleep(wait);',
  },
  {
    name: 'E6 the stop is not read again after the wait: the reviewed commit',
    file: SHELL,
    find: '      if (stopping) throw new RunStopping(NOT_ASKED_AGAIN);\n    }\n  }\n}',
    put: '    }\n  }\n}',
  },
  {
    name: 'E7 one more turn is awaited between that read and the ask',
    file: SHELL,
    find: '      if (stopping) throw new RunStopping(NOT_ASKED_AGAIN);\n    }\n  }\n}',
    put: '      if (stopping) throw new RunStopping(NOT_ASKED_AGAIN);\n      await Promise.resolve();\n    }\n  }\n}',
  },
  {
    name: 'E8 the stop is read again after the first wait only',
    file: SHELL,
    find: '      if (stopping) throw new RunStopping(NOT_ASKED_AGAIN);\n    }\n  }\n}',
    put: '      if (stopping && waits === 0) throw new RunStopping(NOT_ASKED_AGAIN);\n    }\n  }\n}',
  },
  {
    name: 'E9 the stop is read again after the second wait only',
    file: SHELL,
    find: '      if (stopping) throw new RunStopping(NOT_ASKED_AGAIN);\n    }\n  }\n}',
    put: '      if (stopping && waits === 1) throw new RunStopping(NOT_ASKED_AGAIN);\n    }\n  }\n}',
  },
  // --- the mutation wrapper ---
  {
    name: 'F1 mutateWaiting drops its options: whileStopping is ignored',
    file: SHELL,
    find: '  const write = mutation(ctx, description, cmd, options);\n  if (write) await throughRateLimit(ctx, write);',
    put: '  const write = mutation(ctx, description, cmd, {});\n  if (write) await throughRateLimit(ctx, write);',
  },
  {
    name: 'F2 mutateWaiting repeats the whole preamble on each ask (the write is logged again)',
    file: SHELL,
    find: '  const write = mutation(ctx, description, cmd, options);\n  if (write) await throughRateLimit(ctx, write);',
    put: '  await throughRateLimit(ctx, () => mutation(ctx, description, cmd, options)?.());',
  },
  {
    name: 'F3 mutateWaiting does not wait: one write, as mutate',
    file: SHELL,
    find: '  if (write) await throughRateLimit(ctx, write);',
    put: '  write?.();',
  },
  {
    name: 'F4 the stop refusal ignores finishDespiteStop',
    file: SHELL,
    find: '  if (stopping && !options.whileStopping && !isFinishing())',
    put: '  if (stopping && !options.whileStopping)',
  },
  {
    name: 'F5 a dry run is not recorded and the write is made',
    file: SHELL,
    find: '  if (ctx.dryRun) {\n    ctx.dryRunLog.push(description);',
    put: '  if (false) {\n    ctx.dryRunLog.push(description);',
  },
  {
    name: 'F6 the injected tracker is ignored: gh is run',
    file: SHELL,
    find: '  if (io) return () => io.write({ description, argv: cmd });\n',
    put: '',
  },
  // --- the read entry points ---
  {
    name: 'G1 ghWaiting returns stdout untrimmed',
    file: SHELL,
    find: "  return throughRateLimit(ctx, () => sh(ctx, ['gh', ...args], cwd));",
    put: "  return throughRateLimit(ctx, () => shUntrimmed(ctx, ['gh', ...args], cwd));",
  },
  {
    name: 'G2 ghWaiting does not wait',
    file: SHELL,
    find: "  return throughRateLimit(ctx, () => sh(ctx, ['gh', ...args], cwd));",
    put: "  return Promise.resolve().then(() => sh(ctx, ['gh', ...args], cwd));",
  },
  {
    name: 'G3 apiWaiting does not fill in the repository',
    file: SHELL,
    find: '  return throughRateLimit(ctx, () => api(ctx, path, args));',
    put: "  return throughRateLimit(ctx, () => sh(ctx, ['gh', 'api', path, ...args]));",
  },
  {
    name: 'G4 apiWaiting does not wait',
    file: SHELL,
    find: '  return throughRateLimit(ctx, () => api(ctx, path, args));',
    put: '  return Promise.resolve().then(() => api(ctx, path, args));',
  },
  // --- the context ---
  {
    name: 'H1 createContext drops the sleep it is given',
    file: CONTEXT,
    find: '    sleep: options.sleep,\n',
    put: '',
  },
];

const only = process.env.ONLY?.split(',');
let killed = 0;
let survived = 0;
for (const edit of EDITS) {
  if (only && !only.some((id) => edit.name.startsWith(id))) continue;
  const path = join(process.cwd(), edit.file);
  const original = readFileSync(path, 'utf8');
  const occurrences = original.split(edit.find).length - 1;
  if (occurrences !== 1) {
    console.log(`NOT APPLIED (${occurrences} occurrences)  ${edit.name}`);
    process.exitCode = 1;
    continue;
  }
  writeFileSync(path, original.replace(edit.find, edit.put));
  let verdict: string;
  try {
    const proc = Bun.spawnSync(process.env.WHOLE_SUITE ? ['bun', 'test'] : ['bun', 'test', TEST], {
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: process.env.WHOLE_SUITE ? 900_000 : 120_000,
    });
    const out = `${proc.stdout.toString()}${proc.stderr.toString()}`;
    const pass = Number(/^\s*(\d+) pass$/m.exec(out)?.[1] ?? 0);
    const fail = Number(/^\s*(\d+) fail$/m.exec(out)?.[1] ?? 0);
    if (proc.exitCode === null || proc.signalCode) verdict = 'KILLED (never ended, stopped)';
    else if (proc.exitCode === 0) verdict = `SURVIVED (${pass} pass, ${fail} fail)`;
    else if (fail > 0) verdict = `KILLED (${fail} of ${pass + fail} tests fail)`;
    else verdict = `KILLED (exit ${proc.exitCode}, the file did not load or run)`;
    if (verdict.startsWith('SURVIVED')) survived += 1;
    else killed += 1;
  } finally {
    writeFileSync(path, original);
  }
  console.log(`${verdict.padEnd(46)} ${edit.name}`);
}
console.log(`\n${killed} killed, ${survived} survived, of ${killed + survived} edits`);
const status = Bun.spawnSync(['git', 'status', '--porcelain'], { stdout: 'pipe' });
console.log(`git status --porcelain: ${JSON.stringify(status.stdout.toString())}`);
