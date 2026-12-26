/**
 * The agent process: rendering a prompt, spawning one headless CLI run to completion, killing it
 * when it overruns, streaming its output to a log, and reading the verdict back off disk.
 */

import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { LeaseLostError, leaseLost } from '../../carve-github-issue/lib/claims.ts';
import type { Context } from './context.ts';
import {
  APPRAISAL_FILE,
  CARVING_FILE,
  CODE_FILE,
  CONFIRMATION_FILE,
  LAST_MESSAGE_FILE,
  PANEL_JUDGMENT_FILE,
  PANEL_QUESTIONS_FILE,
  PANEL_REVIEW_FILE,
  PROOF_FILE,
  REVIEW_FILE,
  VERDICT_FILE,
} from './control-files.ts';
import { ENGINES, isFixture, type Seat, seatLabel } from './engines.ts';
import { assertNotMainCheckout, inFlight } from './lane.ts';
import { makeIssueScratch } from './scratch.ts';
import { beginStop, isStopping, RunStopping, stoppableSleep, yieldToStop } from './shell.ts';

export {
  APPRAISAL_FILE,
  CONTROL_FILES,
  LAST_MESSAGE_FILE,
  REVIEW_FILE,
  VERDICT_FILE,
} from './control-files.ts';

/** Live agent processes, so a signal can take them down rather than orphaning them. */
export const children = new Set<{
  pid: number;
  kill: () => void;
  exitCode: number | null;
  scope?: string;
  issue?: number;
  repo?: string;
  ownDriver?: true;
}>();

/**
 * A child that is itself a driver of this collection needs its own stop to finish: it kills its
 * agent, waits for its lanes, and releases its claims, which takes longer than an agent's grace.
 * Killed at the agent's pace it would leave a claim standing for up to half an hour.
 */
export const DRIVER_GRACE_MS = 60_000;

/** Stops every agent this process is running on one issue: its lease is gone, so its work must stop with it. */
export function killAgentsOn(repo: string, issue: number): number {
  let killed = 0;
  for (const proc of children) {
    if (proc.issue !== issue || proc.repo !== repo) continue;
    killAgent(proc);
    killed += 1;
  }
  return killed;
}

/** How long an unattended agent may run before it is killed. A hung agent must not hold a lane. */
export const AGENT_TIMEOUT_MS = 45 * 60 * 1000;
/** The cap where the config sets none, held in an object so a test can shorten it; nothing else changes it. */
export const agentTimeout = { ms: AGENT_TIMEOUT_MS };

/** The cap for one agent run, in milliseconds: the config's for that seat, else its default, else the shipped one. */
export function agentCapMs(ctx: Context, role: string): number {
  const knob = ctx.knobs?.agentTimeoutMinutes;
  if (typeof knob === 'number') return knob * 60_000;
  // The coder and the prover sit in the worker seat: one cap for the Work lanes, never a budget per step.
  // The panel's three turns (framing, each seat's review, the judgment) share one cap, `panel`.
  const seat =
    role.startsWith('worker') || role.startsWith('coder') || role === 'prover'
      ? 'worker'
      : role.startsWith('panel')
        ? 'panel'
        : role;
  const minutes = knob?.[seat] ?? knob?.default;
  return minutes === undefined ? agentTimeout.ms : minutes * 60_000;
}
/** The exit code a run killed at the cap is given, after the shell's `timeout`: never 0, whatever the engine said on its way down. */
export const TIMED_OUT_EXIT = 124;

/**
 * Extra attempts an agent gets when the upstream refused for a reason that is not about the work.
 * A model at capacity is a different fact from a model that tried and failed: the first is worth
 * asking again, the second is not, and spending the lane on the first loses an issue for the run.
 * Bounded at one so a sustained outage costs each issue one wasted attempt, not an unbounded loop.
 */
export const AGENT_RETRIES = 1;
export const RETRY_BACKOFF_MS = 60 * 1000;

/**
 * Refusals that mean "ask again later" rather than "this work failed". Matched against the tail of
 * the agent's own log, and only ever consulted after a non-zero exit, so a phrase appearing in an
 * agent's prose costs at most one extra attempt on a run that had already failed.
 */
export const RETRYABLE_UPSTREAM = [
  'at capacity',
  'overloaded',
  'rate limit',
  'service unavailable',
  'try a different model',
];

export function retryableFailure(logPath: string): string | null {
  try {
    const tail = readFileSync(logPath, 'utf8').slice(-8000).toLowerCase();
    return RETRYABLE_UPSTREAM.find((phrase) => tail.includes(phrase)) ?? null;
  } catch {
    return null;
  }
}

/** Agents run under setsid where available, so a kill reaches their whole process group. */
export const SETSID = Bun.which('setsid');

/**
 * A process group is left by anything that detaches: an emulator started in the background, a
 * server under its own `setsid`, a job the engine's shell puts in a group of its own. A cgroup is
 * not left that way, so where the user's systemd manager will make one, each agent runs in a
 * transient scope of its own and a kill addresses the scope as well as the group.
 */
const SYSTEMD_RUN = Bun.which('systemd-run');

/** The service a process runs in, and whether this user's own systemd manager is the one running it. */
export type OwningService = { service: string; ours: boolean };

/**
 * The service that owns a process, read from its `/proc/<pid>/cgroup`; null when it runs in none
 * (a login session, a terminal's scope, a host with no systemd). The deepest unit on the path is
 * the owner, and it is `ours` when it sits under `user@<uid>.service`: that manager is the one
 * `systemd-run --user` asks, so it is the only one that can tie a scope to the service. A cgroup is
 * not always named as its unit is: systemd puts a `_` before a name the hierarchy could take for one
 * of its own files (one that starts with `_`, `.`, `cgroup.`, or a controller's name), and that one
 * `_` is taken off again here, or the name would be of a unit that does not exist.
 */
export function owningService(cgroup: string, uid: number): OwningService | null {
  const lines = cgroup.split('\n');
  const line =
    lines.find((l) => l.startsWith('0::')) ?? lines.find((l) => /^\d+:name=systemd:/.test(l));
  if (!line) return null;
  const path = line.split(':').slice(2).join(':').split('/').filter(Boolean);
  const at = path.findLastIndex((part) => /\.(service|scope)$/.test(part));
  const unit = path[at];
  if (!unit?.endsWith('.service')) return null;
  return {
    service: unit.startsWith('_') ? unit.slice(1) : unit,
    ours: path.slice(0, at).includes(`user@${uid}.service`),
  };
}

function ownOwningService(): OwningService | null {
  try {
    return owningService(readFileSync('/proc/self/cgroup', 'utf8'), process.getuid?.() ?? -1);
  } catch {
    return null;
  }
}

/**
 * Whether agents are given a scope, the service this driver runs in, the `systemctl` that is asked
 * about a scope, and where the cgroup hierarchy is mounted, held in an object so a test can run the
 * process-group fallback, stand in for a driver no service owns, or have either read of a scope
 * fail; nothing else changes it.
 */
export const agentScope: {
  use: boolean;
  owner: OwningService | null;
  systemctl: string | null;
  cgroupfs: string;
} = {
  use: true,
  owner: ownOwningService(),
  systemctl: Bun.which('systemctl'),
  cgroupfs: '/sys/fs/cgroup',
};

/**
 * The cgroup this manager makes a scope under, as the last probe scope reported its own: an agent's
 * scope is made the same way, so its cgroup is this one's child of the unit's name. Known without
 * asking the manager again, which is what makes it worth keeping: it is read when the manager does
 * not answer. Null until a probe has said, and where the probe's answer could not be read.
 */
let scopeParent: string | null = null;

/**
 * systemd-run's own flags for a scope. Expansion is off because systemd-run otherwise rewrites
 * `${NAME}` and `$$` in the command it is given, and the command here carries a prompt. A systemd
 * too old to know the flag refuses it, which the probe below reads as no scope.
 */
const SCOPE_FLAGS = ['--user', '--scope', '--quiet', '--collect', '--expand-environment=no'];

/**
 * A driver run as a service is contained by it: when the service ends, however it ends, systemd
 * takes down what is left in its cgroup, and an agent in a scope of its own has left that cgroup.
 * `BindsTo=` gives the scope the same end: it is stopped when the service stops, exits, or is
 * killed. No `After=` beside it: with that ordering a stop of the service takes the agents down
 * first and signals the driver last, and the driver would settle each of those exits as a failure
 * before it heard that the run was stopping.
 *
 * systemd-run reads the property's value as a list of quoted words and takes a backslash for an
 * escape, so a name that holds one (`a\x2db.service`, as `systemd-escape` writes a `-`) is written
 * with each doubled. Left single, the name loses them, no such unit is found, and no scope is made.
 */
function scopeFlags(owner: OwningService | null): string[] {
  if (!owner) return SCOPE_FLAGS;
  return [...SCOPE_FLAGS, `--property=BindsTo=${owner.service.replaceAll('\\', '\\\\')}`];
}

/**
 * Whether a scope can be made now. Asked by making one, before each agent: a host can have the
 * tools and no user manager to answer them (a container with no user session, say), and an agent
 * started through a systemd-run that fails would fail with it. A driver in a service that another
 * manager runs (a system service) gets none: the scope could not be tied to that service, and an
 * agent moved out of it would outlive it.
 */
export function scopeAvailable(owner: OwningService | null = agentScope.owner): boolean {
  if (!agentScope.use || !SYSTEMD_RUN || !agentScope.systemctl) return false;
  if (owner && !owner.ours) return false;
  // The probe reports the cgroup it ran in, which is where the manager puts a scope's.
  const probe = Bun.spawnSync([SYSTEMD_RUN, ...scopeFlags(owner), 'cat', '/proc/self/cgroup'], {
    stdout: 'pipe',
    stderr: 'ignore',
    timeout: 5000,
  });
  if (probe.exitCode !== 0) return false;
  scopeParent = /^0::(\/.*)\/[^/]+\.scope$/m.exec(probe.stdout.toString())?.[1] ?? null;
  return true;
}

/** A unit name for one agent run: the issue and the role for whoever lists units, and a random tail so no two runs share one. */
export function scopeUnit(issue: number, role: string): string {
  const safe = role.replace(/[^A-Za-z0-9_]/g, '_');
  return `loop-${issue}-${safe}-${randomUUID().slice(0, 8)}.scope`;
}

/**
 * The argv that runs `argv` in that scope. systemd-run joins the scope and then becomes the
 * command, so the pid the driver holds is still the agent's, and still leads its setsid group.
 */
export function inScope(
  unit: string,
  argv: string[],
  owner: OwningService | null = agentScope.owner,
): string[] {
  return [SYSTEMD_RUN ?? 'systemd-run', ...scopeFlags(owner), `--unit=${unit}`, '--', ...argv];
}

type Started = { pid: number; kill: () => void; scope?: string };

/** One signal to a scope's every process. A unit that is already gone is an error nobody needs. */
function signalScope(unit: string, sig: 'SIGTERM' | 'SIGKILL'): void {
  if (!agentScope.systemctl) return;
  Bun.spawnSync([agentScope.systemctl, '--user', 'kill', `--signal=${sig}`, unit], {
    stdout: 'ignore',
    stderr: 'ignore',
    timeout: 5000,
  });
}

/** One signal to everything the agent started that the driver can address: its scope and its group. */
function signalStarted(proc: Started, sig: 'SIGTERM' | 'SIGKILL'): void {
  if (proc.scope) signalScope(proc.scope, sig);
  try {
    process.kill(-proc.pid, sig);
  } catch {
    // no such group
  }
}

/**
 * Takes an agent down with everything it started. A bare `proc.kill()` reaches only the CLI
 * itself, and a hung check command or dev server it spawned would outlive it, holding a port into
 * the next lane. With setsid the agent leads its own group, so `-pid` addresses the whole tree;
 * without it the group kill is a no-op ESRCH and the plain kill still lands. With a scope the
 * signal also reaches what left that group.
 */
export function killAgent(proc: Started, escalateMs = 10_000): void {
  const signal = (sig: 'SIGTERM' | 'SIGKILL') => {
    signalStarted(proc, sig);
    try {
      process.kill(proc.pid, sig);
    } catch {
      // already gone
    }
  };
  signal('SIGTERM');
  // An agent that ignores SIGTERM must not keep holding its lane; escalate once, unref'd so the
  // timer never keeps the loop process alive on its own. A child that is itself a driver is given
  // its own longer grace, or this timer would kill it in the middle of releasing its claims.
  setTimeout(() => signal('SIGKILL'), escalateMs).unref();
}

/**
 * What is known of a scope's processes. `unknown` is neither of the others: nothing that was asked
 * answered, so the scope has not been shown to be empty and is not treated as if it had.
 */
type ScopeState = 'populated' | 'empty' | 'unknown';

/** A cgroup's own count of its live processes; `unknown` where the file that holds it cannot be read. */
function cgroupState(cgroup: string): ScopeState {
  try {
    const events = readFileSync(`${agentScope.cgroupfs}${cgroup}/cgroup.events`, 'utf8');
    return /^populated 1$/m.test(events) ? 'populated' : 'empty';
  } catch {
    return 'unknown';
  }
}

/**
 * Whether a scope still holds a process, read from its cgroup. The unit's state does not say: a
 * scope systemd is itself stopping (its service was told to stop) is `deactivating`, which
 * `is-active` reports as not active, while a process that ignores SIGTERM runs on inside it. Where
 * the cgroup's own count cannot be read (an older hierarchy), a unit that is neither `inactive` nor
 * `failed` is taken to hold one.
 *
 * A manager that does not answer establishes nothing, least of all that the scope is empty. The
 * cgroup is then read without it, at the place the probe scope reported: its count, or its absence
 * from a parent that is there, which is how a removed cgroup looks. Where that cannot be read
 * either the answer is `unknown`, and every caller asks again.
 */
function scopeState(unit: string): ScopeState {
  const shown = agentScope.systemctl
    ? Bun.spawnSync(
        [
          agentScope.systemctl,
          '--user',
          'show',
          '--property=ActiveState',
          '--property=ControlGroup',
          unit,
        ],
        { stdout: 'pipe', stderr: 'ignore', timeout: 5000 },
      )
    : null;
  const property = (name: string) =>
    new RegExp(`^${name}=(.*)$`, 'm').exec(shown?.stdout.toString() ?? '')?.[1] ?? '';
  const state = shown?.exitCode === 0 ? property('ActiveState') : '';
  if (state !== '') {
    const cgroup = property('ControlGroup');
    // Unreadable here means the cgroup went between the two reads, or this hierarchy keeps no count.
    const counted = cgroup ? cgroupState(cgroup) : 'unknown';
    if (counted !== 'unknown') return counted;
    return state === 'inactive' || state === 'failed' ? 'empty' : 'populated';
  }
  if (!scopeParent || !existsSync(`${agentScope.cgroupfs}${scopeParent}/cgroup.events`))
    return 'unknown';
  const counted = cgroupState(`${scopeParent}/${unit}`);
  if (counted !== 'unknown') return counted;
  return existsSync(`${agentScope.cgroupfs}${scopeParent}/${unit}`) ? 'unknown' : 'empty';
}

/**
 * Whether anything the agent started is still running, or cannot be shown to have stopped: a member
 * of its group, or a scope that is not known to be empty. A scope whose state is unknown counts, so
 * it is signalled, asked again, escalated, and reported like one that holds a process.
 */
function leftRunning(proc: Started): boolean {
  try {
    process.kill(-proc.pid, 0);
    return true;
  } catch {
    // no such group
  }
  return proc.scope ? scopeState(proc.scope) !== 'empty' : false;
}

/**
 * After an agent's own exit, takes down what it started and left running, and waits for that: the
 * next seat gets a lane with nothing of the last one still holding a port, a device, or memory.
 * The agent's pid is never signalled here, only its scope and its group: the agent is gone, and
 * its number may already belong to something else. Resolves to whether the scope and the group
 * were shown to be empty: false when something outlived SIGKILL, and when nothing could be read
 * to say.
 */
export async function stopLeftovers(proc: Started, graceMs = 10_000): Promise<boolean> {
  if (!leftRunning(proc)) return true;
  signalStarted(proc, 'SIGTERM');
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    await Bun.sleep(50);
    if (!leftRunning(proc)) return true;
  }
  signalStarted(proc, 'SIGKILL');
  // On a clock, not a count of reads: a read of a manager that does not answer takes seconds.
  const reaped = Date.now() + 1000;
  while (leftRunning(proc)) {
    if (Date.now() >= reaped) return false;
    await Bun.sleep(50);
  }
  return true;
}

/**
 * Takes every running agent down and waits for it, so a driver's signal handler can release its
 * locks only once nothing it started is still running with its approval gates bypassed. SIGTERM
 * first; whatever is still alive after `graceMs` gets SIGKILL; whatever survives that is reported.
 * An agent's own exit is not the end of it: what it started and left in its scope or its group is
 * waited for, killed, and counted the same way. So is a scope that could not be read: the count is
 * of agents not shown to be gone, which is what a caller about to release a lock needs to know.
 */
export async function shutdownAgents(graceMs = 10_000): Promise<number> {
  // First, and before anything is awaited: the kills below must not be settled as failures.
  beginStop();
  const running = [...children];
  if (running.length === 0) return 0;
  // Watched, not polled: a child's `exitCode` is not updated unless something awaits its exit, so a
  // loop that reads it alone learns nothing and waits out the whole grace.
  const exited = new Set<(typeof running)[number]>();
  // A driver of this collection gets the longer grace: it is unwinding its own lanes and releasing
  // its claims, and a SIGKILL at an agent's pace would leave those standing until they expire. The
  // escalation inside killAgent runs on the same clock, or it would cut that short. Once it has
  // exited, what it left behind is owed an agent's grace and no more.
  const graceFor = (proc: (typeof running)[number]) =>
    proc.ownDriver && !exited.has(proc) ? Math.max(graceMs, DRIVER_GRACE_MS) : graceMs;
  for (const proc of running) {
    void Promise.resolve((proc as { exited?: Promise<number> }).exited).then(() =>
      exited.add(proc),
    );
    killAgent(proc, graceFor(proc));
  }
  const started = Date.now();
  let left = running;
  const stillLeft = () => {
    left = left.filter((proc) => !exited.has(proc) || leftRunning(proc));
    return left;
  };
  while (stillLeft().some((proc) => Date.now() - started < graceFor(proc))) await Bun.sleep(100);
  for (const proc of left) {
    signalStarted(proc, 'SIGKILL');
    // The pid is signalled only while the agent holds it: after its exit the number may be reused.
    if (exited.has(proc)) continue;
    try {
      process.kill(proc.pid, 'SIGKILL');
    } catch {
      // gone
    }
  }
  await Bun.sleep(200);
  // SIGKILL is not refused, but a process is not gone the moment it is sent: asked for two seconds
  // more, so what is counted is what survived the kill and not what had yet to be reaped. On a
  // clock, not a count of reads: a read of a manager that does not answer takes seconds.
  const reaped = Date.now() + 1800;
  while (stillLeft().length > 0 && Date.now() < reaped) await Bun.sleep(50);
  for (const proc of running) children.delete(proc);
  return left.length;
}

/**
 * Fills a prompt template with the project vocabulary and the caller's own variables.
 *
 * Prompt directories are searched in order, so a driver's own prompts shadow the pipeline's. Every
 * prompt gets the project vocabulary, so a prompt never names a repository directly and porting the
 * pipeline does not mean rewriting prose in three files.
 */
export function renderPrompt(ctx: Context, file: string, vars: Record<string, string>): string {
  const found = ctx.promptsDirs.map((dir) => join(dir, file)).find((path) => existsSync(path));
  if (!found) throw new Error(`no prompt ${file} in ${ctx.promptsDirs.join(', ')}`);
  let template = readFileSync(found, 'utf8');
  if (template.includes('{{SIZING_RUBRIC}}')) {
    template = template.replaceAll(
      '{{SIZING_RUBRIC}}',
      readFileSync(new URL('../references/sizing.md', import.meta.url), 'utf8').trimEnd(),
    );
  }
  return renderTemplate(ctx, template, vars);
}

/** The same rendering for prompt text that did not come from a shipped file: a producer's callback prompt, say. */
export function renderTemplate(
  ctx: Context,
  template: string,
  vars: Record<string, string>,
): string {
  let text = template;
  const withProject: Record<string, string> = {
    PROJECT: ctx.project.name,
    REMOTE: ctx.project.remote,
    SHARED_SERVICES: ctx.project.sharedServices.join(', '),
    REPO: ctx.project.repo,
    BASE_BRANCH: ctx.project.baseBranch,
    EVIDENCE_BRANCH: ctx.project.evidenceBranch,
    CHECK_COMMAND: ctx.project.checkCommand,
    INSTALL_COMMAND: ctx.project.installCommand,
    CONVENTION_DOCS: ctx.project.conventionDocs.map((d) => `\`${d}\``).join(', '),
    SIZING_SCALE: ctx.project.sizingScale,
    MAIN_CHECKOUT: ctx.repoRoot,
    PORT_BASE: String(ctx.project.portBase),
    PORT_SPAN: String(ctx.project.portSpan),
    ...vars,
  };
  // Inserted values are data. A value carrying `{{...}}` (an issue title, say) must not be
  // re-expanded by a later placeholder pass, so the braces are broken apart on the way in.
  const inert = (value: string) => value.replaceAll('{{', '{ {').replaceAll('}}', '} }');
  for (const [key, value] of Object.entries(withProject)) {
    text = text.replaceAll(`{{${key}}}`, inert(value));
  }
  return text;
}

/**
 * Streams an agent's output into its log as it arrives, and returns the whole of it.
 *
 * Buffering until the process exits means a run that is killed leaves no log at all, which is
 * exactly the run whose output you need. Appending per chunk costs nothing and makes a killed run
 * diagnosable.
 */
export async function pump(
  stream: ReadableStream<Uint8Array> | null,
  logPath: string,
  prefix = '',
): Promise<string> {
  if (!stream) return '';
  const decoder = new TextDecoder();
  let collected = '';

  for await (const chunk of stream) {
    const text = decoder.decode(chunk, { stream: true });
    collected += text;
    appendFileSync(logPath, prefix ? text.replace(/^/gm, prefix) : text);
  }
  return collected;
}

/** The argv that runs one prompt to completion, non-interactively, on the seat's engine. */
export function agentCommand(seat: Seat, cwd: string, prompt: string): string[] {
  return ENGINES[seat.engine].command(cwd, prompt, seat.model, seat.effort);
}

/**
 * A scratch directory for one seat's turn, made fresh under the run directory with a name nobody
 * can predict, so the delete after the turn takes only what this call created, never a directory
 * someone else left at a guessable path.
 */
export function freshScratch(ctx: Context, name: string): string {
  mkdirSync(ctx.runDir, { recursive: true });
  return mkdtempSync(join(ctx.runDir, `${name}-`));
}

/**
 * Runs an agent, asking again when the upstream refused rather than the work failing.
 *
 * `onRetry` restores whatever state the next attempt needs; a worker passes a lane reset, while an
 * appraiser and a reviewer need nothing because neither leaves state a rerun would trip over. A
 * throw from it ends the run there: the next attempt is not started on state that was not restored.
 *
 * `environment` is set over what the agent inherits, for a turn that runs the project's gate where
 * the CI job's environment differs from the lane's (`project.ciEnvironment`).
 */
export async function runAgent(
  ctx: Context,
  role: string,
  issue: number,
  cwd: string,
  seat: Seat,
  prompt: string,
  onRetry?: () => void,
  environment?: Record<string, string>,
): Promise<AgentRun> {
  for (let attempt = 0; ; attempt++) {
    const run = await runAgentOnce(ctx, role, issue, cwd, seat, prompt, environment);
    // A run killed at the cap is not asked again: it spent the cap, and the lane has waited that long.
    if (run.exitCode === 0 || run.timedOut || attempt >= AGENT_RETRIES) return run;

    const reason = retryableFailure(run.logPath);
    if (!reason) return run;

    ctx.log(
      `  #${issue}  ${role} hit an upstream refusal ("${reason}"); retrying once in ${RETRY_BACKOFF_MS / 1000}s`,
    );
    onRetry?.();
    await stoppableSleep(RETRY_BACKOFF_MS);
  }
}

/**
 * What a seat's run came to. `notRun` marks a seat a dry run skipped: exit 0 there means nothing
 * ran, not that an agent succeeded, and no answer file exists to read. `timedOut` marks a run the
 * driver killed at the cap: an engine can exit 0 on its way down with an answer file half meant,
 * so its exit code is never 0 here and no seat reads what it left.
 */
export type AgentRun = { logPath: string; exitCode: number; notRun?: true; timedOut?: true };

/** Runs one headless agent process to completion, capturing its output into a per-issue log. */
export async function runAgentOnce(
  ctx: Context,
  role: string,
  issue: number,
  cwd: string,
  seat: Seat,
  prompt: string,
  environment: Record<string, string> = {},
): Promise<AgentRun> {
  await yieldToStop(`${role} not started on #${issue}`);
  // A lease can run out where no agent is running to be killed: in the backoff before a retry.
  // An agent started then would push and open pull requests on an issue another run may hold.
  if (leaseLost(ctx, issue))
    throw new LeaseLostError(`this run lost its lease on #${issue}; ${role} not started`);
  mkdirSync(ctx.runDir, { recursive: true });
  const logPath = join(ctx.runDir, `${issue}-${role}-${Date.now()}.log`);

  // A fixture seat runs in a dry run: it copies a file and mutates nothing, and a gate that drives a
  // whole flow in a dry run needs its answers.
  if (ctx.dryRun && !isFixture(seat)) {
    writeFileSync(logPath, prompt);
    ctx.log(
      `  DRY RUN  would run ${role} (${seatLabel(seat)}) on #${issue} (prompt written to ${logPath})`,
    );
    return { logPath, exitCode: 0, notRun: true };
  }
  mkdirSync(cwd, { recursive: true });

  assertNotMainCheckout(ctx, cwd, role);
  ctx.log(`  running ${role} on #${issue} via ${seatLabel(seat)} (log: ${logPath})`);

  // Clear the previous run's answer for THIS role before starting; a crashed agent must not hand
  // back its predecessor's verdict. Role-specific on purpose: clearing everything meant starting a
  // reviewer destroyed the worker verdict that findStranded resumes a crashed run from, so a crash
  // during review or merging stranded the pull request the resume path exists to save.
  const clearsByRole: Record<string, string[]> = {
    appraiser: [APPRAISAL_FILE, LAST_MESSAGE_FILE],
    confirmer: [CONFIRMATION_FILE, LAST_MESSAGE_FILE],
    worker: [VERDICT_FILE, LAST_MESSAGE_FILE],
    'worker-revise': [VERDICT_FILE, LAST_MESSAGE_FILE],
    // A coder's turn makes every earlier proof describe a tree that is about to change: its proof
    // file goes too, or a coder killed mid-revision would be resumed into review on the old proof.
    coder: [CODE_FILE, PROOF_FILE, VERDICT_FILE, LAST_MESSAGE_FILE],
    'coder-revise': [CODE_FILE, PROOF_FILE, VERDICT_FILE, LAST_MESSAGE_FILE],
    'coder-conflict': [CODE_FILE, PROOF_FILE, VERDICT_FILE, LAST_MESSAGE_FILE],
    prover: [PROOF_FILE, LAST_MESSAGE_FILE],
    reviewer: [REVIEW_FILE, LAST_MESSAGE_FILE],
    carver: [CARVING_FILE, LAST_MESSAGE_FILE],
    callback: ['loop-callback.json', LAST_MESSAGE_FILE],
    'panel-framer': [PANEL_QUESTIONS_FILE, LAST_MESSAGE_FILE],
    panelist: [PANEL_REVIEW_FILE, LAST_MESSAGE_FILE],
    'panel-judge': [PANEL_JUDGMENT_FILE, LAST_MESSAGE_FILE],
  };
  // A role the table does not name (a reproof, a diagnosis) clears every answer file there is.
  const answers = clearsByRole[role] ?? [
    VERDICT_FILE,
    CODE_FILE,
    PROOF_FILE,
    REVIEW_FILE,
    APPRAISAL_FILE,
    CONFIRMATION_FILE,
    CARVING_FILE,
    LAST_MESSAGE_FILE,
  ];
  for (const stale of answers) rmSync(join(cwd, stale), { force: true });

  // The worktree belongs to the agent until it exits. Nothing else may touch it in the meantime.
  const entry = inFlight.get(issue);
  if (entry) entry.busy = true;

  // ANTHROPIC_API_KEY takes precedence over the claude.ai login, so a key inherited from the shell
  // sends a Claude worker to an API account rather than the login the operator intended.
  // LOOP_ROLE tells a fixture which control file the seat writes; a real engine ignores it.
  // The turn's own environment goes over what is inherited: where the lane and the CI job differ on
  // a variable, a gate run for CI's sake has CI's value.
  // TMPDIR is the issue's scratch folder, made here so the first `mktemp` in it finds it there. A
  // turn on no issue keeps the temporary directory it inherits, and so does one whose folder is
  // refused (a link where the folder belongs).
  const { ANTHROPIC_API_KEY: _inheritedKey, ...inherited } = process.env;
  const scratch = makeIssueScratch(ctx, issue);
  const childEnv = {
    ...inherited,
    ...environment,
    ...(scratch ? { TMPDIR: scratch } : {}),
    LOOP_ROLE: role,
  };
  const set = Object.keys(environment).sort();

  const argv = agentCommand(seat, cwd, prompt);
  const scope = scopeAvailable() ? scopeUnit(issue, role) : undefined;
  const contained = scope ? inScope(scope, argv) : argv;
  const proc = Object.assign(
    Bun.spawn(SETSID ? [SETSID, ...contained] : contained, {
      cwd,
      env: childEnv,
      stdout: 'pipe',
      stderr: 'pipe',
    }),
    { issue, repo: ctx.project.repo, scope },
  );
  children.add(proc);
  // Drain both pipes at once. Reading stdout to EOF first deadlocks a child that fills its stderr
  // pipe in the meantime: it blocks waiting for stderr space while the parent waits for stdout EOF.
  const capMs = agentCapMs(ctx, role);
  let timedOut = false;
  const timeout = setTimeout(() => {
    // An agent that already exited answered in time; only something it left running still holds
    // its output open. That is taken down with the group, and the agent's own exit code stands.
    if (proc.exitCode === null) {
      timedOut = true;
      ctx.log(`  #${issue}  ${role} exceeded ${capMs / 60000} minutes; killing it`);
    } else {
      ctx.log(
        `  #${issue}  ${role} exited ${proc.exitCode} but left a process holding its output past ${capMs / 60000} minutes; killing that`,
      );
    }
    killAgent(proc);
  }, capMs);

  writeFileSync(
    logPath,
    `${new Date().toISOString()} ${role} on #${issue} via ${seatLabel(seat)}${scope ? ` in ${scope}` : ''}${set.length > 0 ? ` with the CI environment set (${set.join(', ')})` : ''}\n`,
  );
  // Killed or finished, once the agent is gone what it detached and left running goes with it.
  // Started on the agent's exit and not on the end of its output: a child that inherited those
  // pipes holds them open, and waiting for them first would hold the lane until the cap.
  const leftovers = proc.exited.then(() => stopLeftovers(proc));
  const [output] = await Promise.all([
    pump(proc.stdout, logPath),
    pump(proc.stderr, logPath, 'stderr: '),
  ]);
  const exited = await proc.exited;
  clearTimeout(timeout);
  if (!(await leftovers))
    ctx.log(
      `  #${issue}  ${role} left something running that SIGKILL did not end, or that could not be checked${scope ? ` (${scope})` : ''}; check ps`,
    );
  // The driver killed it, so whatever code the engine chose on its way down says nothing: every
  // seat distrusts a non-zero exit, and that is the branch a killed run belongs in.
  const exitCode = timedOut && exited === 0 ? TIMED_OUT_EXIT : exited;

  // `claude -p` prints its final message to stdout and writes no file, so without this the
  // fallback verdict channel would exist only for engines with an --output-last-message flag.
  const lastMessagePath = join(cwd, LAST_MESSAGE_FILE);
  if (!existsSync(lastMessagePath) && output.trim().length > 0)
    writeFileSync(lastMessagePath, output);

  children.delete(proc);
  appendFileSync(
    logPath,
    timedOut
      ? `\nkilled by the driver after ${capMs / 60000} minutes (the engine exited ${exited}); exit code: ${exitCode}\n`
      : `\nexit code: ${exitCode}\n`,
  );
  if (entry) entry.busy = false;
  // An agent that ended under a stop was stopped: that is no answer and no failure, so nothing
  // downstream may count it, queue it, or trust what it left behind.
  if (isStopping()) {
    ctx.log(
      `  #${issue}  ${role} was stopped with the run (exit ${exitCode}); nothing is settled from it`,
    );
    throw new RunStopping(`the run is stopping; ${role} on #${issue} was stopped, not answered`);
  }
  if (timedOut) {
    // Every seat distrusts the exit code, but the resume path reads a verdict file from a lane a
    // dead run left behind, so what a killed agent wrote does not stay on disk to be found later.
    for (const left of answers) rmSync(join(cwd, left), { force: true });
    ctx.log(
      `  #${issue}  ${role} timed out at ${capMs / 60000} minutes and was killed; its answer is not trusted`,
    );
    return { logPath, exitCode, timedOut: true };
  }
  if (exitCode !== 0) ctx.log(`  #${issue}  ${role} exited ${exitCode}; its answer is not trusted`);

  return { logPath, exitCode };
}

/** The last few meaningful lines of a log, so a failure explains itself without opening a file. */
export function logTail(logPath: string, lines = 4): string {
  if (!existsSync(logPath)) return 'no log written';
  return readFileSync(logPath, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-lines)
    .join(' | ');
}

/**
 * Reads the verdict the agent produced. Preferred channel is the file it was asked to write; the
 * fallback is the last message, since an agent that answers in chat rather than on disk has still
 * done the thinking and throwing that away costs a whole run.
 */
export function readResult<T>(cwd: string, file: string): T | null {
  const fromFile = parseJsonFile<T>(join(cwd, file));
  if (fromFile) return fromFile;

  const lastMessage = join(cwd, LAST_MESSAGE_FILE);
  if (!existsSync(lastMessage)) return null;

  const text = readFileSync(lastMessage, 'utf8');
  const fenced = /```(?:json)?\s*(\{[\s\S]*?\})\s*```/.exec(text);
  const bare = /\{[\s\S]*\}/.exec(text);
  for (const candidate of [fenced?.[1], bare?.[0]]) {
    if (!candidate) continue;
    try {
      return JSON.parse(candidate) as T;
    } catch {
      // fall through to the next candidate
    }
  }
  return null;
}

export function parseJsonFile<T>(resultPath: string): T | null {
  if (!existsSync(resultPath)) return null;
  try {
    return JSON.parse(readFileSync(resultPath, 'utf8')) as T;
  } catch {
    return null;
  }
}
