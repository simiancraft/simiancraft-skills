/**
 * Running commands and reporting on them: the retrying shell every stage goes through, the
 * mutation wrapper that makes `--dry-run` total, and the two console writers.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Context } from './context.ts';
import { laneGitEnv } from './lane-git.ts';

export const log = (msg: string) =>
  console.log(`${new Date().toISOString().slice(11, 19)}  ${msg}`);
export const step = (msg: string) => console.log(`\n\x1b[1m${msg}\x1b[0m`);

/**
 * Copies everything the driver prints to a file of its own, stripped of colour, so a watcher has a
 * canonical place to read a run from regardless of where the operator sent stdout. Append only:
 * one file holds every run, each opened by the header line the driver prints first.
 */
export function teeConsole(file: string): void {
  let fd: number;
  try {
    mkdirSync(dirname(file), { recursive: true });
    fd = openSync(file, 'a');
  } catch (error) {
    console.error(`not teeing console to ${file}: ${(error as Error).message}`);
    return;
  }
  const plain = (args: unknown[]) =>
    // biome-ignore lint/suspicious/noControlCharactersInRegex: matches the ANSI colour escapes this file prints.
    `${args.map(String).join(' ')}\n`.replace(/\x1b\[[0-9;]*m/g, '');
  // A full disk or a vanished file must not turn logging into a driver crash after a GitHub
  // write: the first failure disables the tee and the console keeps working.
  let broken = false;
  for (const name of ['log', 'error'] as const) {
    const original = console[name].bind(console);
    console[name] = (...args: unknown[]) => {
      original(...args);
      if (broken) return;
      try {
        writeSync(fd, plain(args));
      } catch (error) {
        broken = true;
        original(`tee to ${file} stopped: ${(error as Error).message}`);
      }
    };
  }
  process.on('exit', () => {
    try {
      closeSync(fd);
    } catch {
      // already closed
    }
  });
}

/**
 * Failures that mean another lane is holding the shared `.git`, not that the command is wrong.
 * Concurrent lanes share one index and one set of refs, so both are contended by construction, and
 * a lock clears in the time of one write: `sh` asks again after 0.5, 1, and 2 seconds.
 */
export const CONTENTION = [
  'index.lock', // another lane is writing the shared index or refs
  'cannot lock ref',
  'unable to create',
  'reference already exists',
];

/**
 * What `gh` prints when GitHub refused a command for rate: the secondary limit (a burst of label
 * edits is enough to trigger one), its wording for content created too fast, and the primary one.
 * Not contention: none of them clears in seconds, and asking again sooner lengthens the refusal.
 */
export const RATE_LIMIT = ['secondary rate limit', 'was submitted too quickly', 'api rate limit'];

/** Whether what a `gh` command printed on failing says GitHub refused it for rate, in any case. */
export function rateLimitedIn(text: string): boolean {
  const lower = text.toLowerCase();
  return RATE_LIMIT.some((needle) => lower.includes(needle));
}

/**
 * Thrown by `sh` for a `gh` command GitHub refused for rate, on the first refusal: a synchronous
 * call cannot wait a minute without deafening the run to a stop. It says nothing about the work.
 * The awaitable entry points (`ghWaiting`, `apiWaiting`, `mutateWaiting`) wait it out.
 */
export class RateLimited extends Error {}

/**
 * Thrown by the awaitable entry points when GitHub still refused the command for rate after every
 * wait in `RATE_LIMIT_WAITS_MS`. Like the refusal it outlasted, it says nothing about the work.
 */
export class RateLimitWaitExhausted extends Error {}

/**
 * Failures that mean the tracker could not be reached, not that the command is wrong: a connection
 * that failed, was closed, or timed out, a network with no way to the host, or a host that did not
 * resolve. Read only in what `gh` itself printed: a hook or a test run under `git` can print any of
 * these as its own text, and a failure of the work must stay one.
 */
export const TRANSPORT: RegExp[] = [
  /error connecting to/i,
  /\bconnection (reset|refused|timed out)\b/i,
  /\b(network is unreachable|no route to host)\b/i,
  /\b(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND)\b/,
  /\bi\/o timeout\b/i,
  /TLS handshake timeout/i,
  /context deadline exceeded/i,
  /Client\.Timeout exceeded/i,
  /could not resolve host/i,
  /\bno such host\b/i,
  /"https?:\/\/[^"]+": (unexpected )?EOF\b/,
];

/**
 * The status of the answer the server gave, when `gh` printed one. `gh api` closes its line with it
 * (`gh: Validation Failed (HTTP 422)`); every other command leads with it
 * (`HTTP 422: Validation Failed (https://...)`), and the lines after are the server's own detail.
 */
const ANSWERED = /^gh: .*\(HTTP (\d{3})\)$|\bHTTP (\d{3})\b/m;

/**
 * Whether what a command printed on failing says the tracker could not be reached. An answer that
 * carries a status is judged by the status alone, a server error (5xx) and nothing else: the text
 * beside it is the server's, and a refusal (a 422, say) can quote an outage without being one.
 */
export function transportFailureIn(text: string): boolean {
  const answered = ANSWERED.exec(text);
  if (answered) return (answered[1] ?? answered[2]).startsWith('5');
  return TRANSPORT.some((pattern) => pattern.test(text));
}

/**
 * Thrown by `sh` for a `gh` command the tracker never answered. It says nothing about the work, so
 * a poll rides it out (`readThroughOutage`) and nothing settles it as a failure of the work.
 */
export class TransportFailure extends Error {}

export function sh(ctx: Context, cmd: string[], cwd = ctx.repoRoot, attempts = 4): string {
  return shUntrimmed(ctx, cmd, cwd, attempts).trim();
}

/**
 * `sh` with stdout exactly as the command wrote it, for output whose whitespace is data: in a
 * NUL-delimited path list a name may begin with a space, and trimming would rename the first one.
 */
export function shUntrimmed(ctx: Context, cmd: string[], cwd = ctx.repoRoot, attempts = 4): string {
  // Every gh call is pinned to the configured repository. gh otherwise acts on whatever repo it
  // resolves from the cwd's remotes or its own default, and an unattended mutator that guesses is
  // one that can comment on a downstream tracker: an adopting checkout can carry two remotes
  // pointing at two different repositories. `gh api` is the exception: it takes no -R, and its
  // callers build repository paths themselves through api() below.
  const pin = cmd[0] === 'gh' && cmd[1] !== 'api' && !cmd.includes('-R');
  const argv = pin ? [...cmd, '-R', ctx.project.repo] : cmd;
  // Every git call in a lane is bound to the lane's registration, never to what git would find
  // through the lane's own `.git`: an agent writes that file. A lane that disagrees with its
  // registration is refused here, before anything runs.
  const env = cmd[0] === 'git' ? laneGitEnv(ctx.repoRoot, cwd) : undefined;
  let lastError = '';
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const proc = Bun.spawnSync(argv, { cwd, stderr: 'pipe', ...(env && { env }) });
    if (proc.exitCode === 0) return proc.stdout.toString();

    lastError = proc.stderr.toString().trim();
    // Never asked again here: GitHub wants a minute or more, and that wait is the caller's to make.
    if (cmd[0] === 'gh' && rateLimitedIn(lastError)) break;
    const contended = CONTENTION.some((needle) =>
      lastError.toLowerCase().includes(needle.toLowerCase()),
    );
    if (!contended || attempt === attempts) break;

    // Backoff rather than a tight retry: git holds a lock for the length of another lane's write.
    Bun.sleepSync(500 * 2 ** (attempt - 1));
  }
  const message = `${cmd.join(' ')}\n${lastError}`;
  // Judged on what gh printed alone: the command line can carry a comment body that quotes one.
  if (cmd[0] === 'gh' && rateLimitedIn(lastError)) throw new RateLimited(message);
  if (cmd[0] === 'gh' && transportFailureIn(lastError)) throw new TransportFailure(message);
  throw new Error(message);
}

/** How long a poll goes on asking a tracker that cannot be reached before the failure is its answer. */
export const TRANSPORT_WINDOW_MS = 5 * 60_000;

/**
 * A read-only poll of the tracker that rides out a transport failure: the read is made again with
 * backoff (five seconds, doubling to a minute) until it answers, for `TRANSPORT_WINDOW_MS` or
 * until `deadline`, whichever is sooner. A failure that outlasts both is thrown as it came, still a
 * `TransportFailure`; any other failure is thrown at once. Only for a read: a write the tracker
 * answered with a server error may have been made, and asking again would make it twice.
 */
export async function readThroughOutage<T>(
  read: () => T,
  say: (message: string) => void,
  io: { sleep: (ms: number) => Promise<void>; now: () => number } = {
    sleep: (ms) => Bun.sleep(ms),
    now: () => Date.now(),
  },
  deadline = Number.POSITIVE_INFINITY,
): Promise<T> {
  let since: number | null = null;
  for (let retries = 0; ; retries++) {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof TransportFailure)) throw error;
      const now = io.now();
      since ??= now;
      const left = Math.min(since + TRANSPORT_WINDOW_MS, deadline) - now;
      if (left <= 0) throw error;
      const backoff = Math.min(5_000 * 2 ** retries, 60_000, left);
      // The line that names the failure: gh follows it with advice, and the first line is the command.
      const lines = error.message.trim().split('\n');
      const why = lines.slice(1).find(transportFailureIn) ?? lines.at(-1);
      say(
        `the tracker could not be reached (${why}); reading again in ${Math.ceil(backoff / 1000)}s`,
      );
      // Slept a second at a time, like every wait here: a stop must not wait out the backoff.
      await stoppableSleep(backoff, io.sleep);
    }
  }
}

/**
 * `gh api <path> ...` for the REST and search endpoints the subcommands do not expose. A path
 * carrying `{repo}` gets the configured repository, so a caller never spells it. A read: it never
 * routes through mutate(), so use it only for GET-shaped calls.
 */
export function api(ctx: Context, path: string, args: string[] = []): string {
  return sh(ctx, ['gh', 'api', path.replaceAll('{repo}', ctx.project.repo), ...args]);
}

/**
 * The waits between asks of a `gh` command GitHub refused for rate. `gh` shows no `retry-after`,
 * so GitHub's floor applies: at least a minute, then longer. Finite, so a limit that outlasts both
 * waits is handed back (`RateLimitWaitExhausted`) and the caller yields; it never holds a lane.
 */
export const RATE_LIMIT_WAITS_MS = [60_000, 120_000];

const NOT_ASKED_AGAIN = 'the run is stopping; a command refused for rate is not asked again';

/**
 * Makes `ask`, one command, and makes it again after each wait in `RATE_LIMIT_WAITS_MS` for as
 * long as it is refused for rate. Three ways out besides an answer, each its own class: the
 * refusal outlasted every wait (`RateLimitWaitExhausted`), the run began stopping
 * (`RunStopping`), or the command failed for any other reason (thrown as it came, at once). A
 * stop ends the wait within a second, and nothing is asked again once it has begun, whatever
 * exception let the first ask through: a release that waited a minute would land after the stop.
 * The stop is read before the wait, through it, and once more at the ask itself.
 */
async function throughRateLimit<T>(ctx: Context, ask: () => T): Promise<T> {
  for (let waits = 0; ; waits++) {
    try {
      return ask();
    } catch (error) {
      if (!(error instanceof RateLimited)) throw error;
      const wait = RATE_LIMIT_WAITS_MS[waits];
      if (wait === undefined) {
        const waited = RATE_LIMIT_WAITS_MS.reduce((sum, ms) => sum + ms, 0) / 1000;
        throw new RateLimitWaitExhausted(
          `${error.message}\nstill refused for rate after ${waits} waits (${waited}s)`,
          { cause: error },
        );
      }
      if (stopping) throw new RunStopping(NOT_ASKED_AGAIN);
      // The line that names the refusal: the first line is the command.
      const lines = error.message.trim().split('\n');
      const why = lines.slice(1).find(rateLimitedIn) ?? lines.at(-1);
      ctx.log(`  GitHub refused for rate (${why}); asking again in ${wait / 1000}s`);
      // Slept a second at a time, so a stop ends the wait.
      await stoppableSleep(wait, ctx.sleep);
      // Read here, with nothing awaited between it and the ask: the wait's own last look was
      // made before its promise settled, and a stop begun in between must still end it.
      if (stopping) throw new RunStopping(NOT_ASKED_AGAIN);
    }
  }
}

/**
 * `gh <args>` through the retrying shell, waiting out a refusal for rate (`throughRateLimit`).
 * Pinned to the configured repository and trimmed, exactly as `sh` does it.
 */
export function ghWaiting(ctx: Context, args: string[], cwd = ctx.repoRoot): Promise<string> {
  return throughRateLimit(ctx, () => sh(ctx, ['gh', ...args], cwd));
}

/** `api`, waiting out a refusal for rate (`throughRateLimit`). A read, like `api`. */
export function apiWaiting(ctx: Context, path: string, args: string[] = []): Promise<string> {
  return throughRateLimit(ctx, () => api(ctx, path, args));
}

// ---------------------------------------------------------------------------
// The run's stop
// ---------------------------------------------------------------------------

/** Thrown where a stopping run would have dispatched, trusted an agent's exit, or written to the tracker. */
export class RunStopping extends Error {}

let stopping = false;
/**
 * The operator signalled the run. From here it dispatches nothing, takes no agent's exit for an
 * answer, and writes nothing to the tracker but the release of what it holds. Process-wide, like
 * the signal; set before anything is awaited, so no lane runs a step in between.
 */
export function beginStop(): void {
  stopping = true;
}
export const isStopping = (): boolean => stopping;
/**
 * A wait a stop can end. Slept a second at a time, so a lane that is only waiting unwinds, and
 * releases its claim, well inside the time the signal handler gives it.
 */
export async function stoppableSleep(
  ms: number,
  sleep: (ms: number) => Promise<void> = (span) => Bun.sleep(span),
): Promise<void> {
  for (let slept = 0; slept < ms; slept += 1000) {
    if (stopping) throw new RunStopping('the run is stopping; no longer waiting');
    await sleep(Math.min(1000, ms - slept));
  }
  if (stopping) throw new RunStopping('the run is stopping; no longer waiting');
}

let gateTurn: Promise<void> = Promise.resolve();
/**
 * A signal is only heard when the event loop turns, and a run of synchronous tracker reads does not
 * turn it. Before an act that cannot be taken back, let a signal that arrived meanwhile be heard.
 * Give each gate its own immediate turn: a sibling can signal during synchronous work after its
 * gate, so sharing a batch of immediates would let the next gate check before hearing that signal.
 */
export async function yieldToStop(before: string): Promise<void> {
  await Bun.sleep(0);
  const turn = gateTurn.then(() => new Promise<void>((resolve) => setImmediate(resolve)));
  gateTurn = turn;
  await turn;
  if (stopping) throw new RunStopping(`the run is stopping; not begun: ${before}`);
}

const finishing = new AsyncLocalStorage<true>();
/**
 * The one exception to a stop, scoped to the lane that earns it: a merge GitHub has confirmed is
 * a fact, and its record (the issue closed, the driver told, the card moved) is finished rather
 * than left for a person to find a merged pull request against an open issue. Only the calls made
 * inside `record` pass the stop; every other lane is refused as before.
 */
export const finishDespiteStop = <T>(record: () => Promise<T>): Promise<T> =>
  finishing.run(true, record);
export const isFinishing = (): boolean => finishing.getStore() === true;

/** For tests only: a stop ends with the process, never before. */
export function resetStop(): void {
  stopping = false;
}

/**
 * What every mutation does before it is written: refuses a stopping run, and makes `--dry-run`
 * total. Returns the write still to make, or null when a dry run was the whole of it.
 */
function mutation(
  ctx: Context,
  description: string,
  cmd: string[],
  options: { whileStopping?: boolean },
): (() => void) | null {
  if (stopping && !options.whileStopping && !isFinishing())
    throw new RunStopping(`the run is stopping; not written: ${description}`);
  if (ctx.dryRun) {
    ctx.dryRunLog.push(description);
    ctx.log(`  DRY RUN  ${description}`);
    return null;
  }
  ctx.log(`  ${description}`);
  const io = ctx.io;
  if (io) return () => io.write({ description, argv: cmd });
  return () => {
    sh(ctx, cmd);
  };
}

/**
 * A mutation the pipeline performs on GitHub. Every one routes through here so --dry-run is total,
 * and so a stopping run cannot settle the agents it killed as failures: only a write that releases
 * what the run holds (`whileStopping`) passes once the stop has begun.
 */
export function mutate(
  ctx: Context,
  description: string,
  cmd: string[],
  options: { whileStopping?: boolean } = {},
): void {
  mutation(ctx, description, cmd, options)?.();
}

/**
 * `mutate`, waiting out a refusal for rate (`throughRateLimit`): the same refusal of a stopping
 * run, the same exceptions to it for the first write, the same dry run, and the same injected
 * tracker, whose `write` is waited on the same way when it throws `RateLimited`. Only the refused
 * write is made again, so nothing a caller did before it is repeated.
 */
export async function mutateWaiting(
  ctx: Context,
  description: string,
  cmd: string[],
  options: { whileStopping?: boolean } = {},
): Promise<void> {
  const write = mutation(ctx, description, cmd, options);
  if (write) await throughRateLimit(ctx, write);
}
