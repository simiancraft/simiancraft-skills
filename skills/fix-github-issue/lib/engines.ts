/**
 * The engine registry and the seat spec: which CLIs the pipeline can drive, how an
 * `engine[:model]` string resolves against them, and who made the model a seat runs.
 */

import { join } from 'node:path';
import { LAST_MESSAGE_FILE } from './control-files.ts';

const FIXTURE_RUNNER = join(import.meta.dir, 'fixture-runner.ts');

/**
 * Every CLI the loop can drive: how to run one prompt to completion, non-interactively, with the
 * approval gate bypassed, and the maker of the models it runs by default. Adding an engine is one
 * entry here and nothing else.
 *
 * Headless runs cannot answer a permission prompt, and the worker needs git, gh, and the network,
 * so every entry carries its CLI's bypass flag. The confinement is the throwaway worktree, not the
 * sandbox; read those flags as the loop's real risk surface rather than as boilerplate.
 *
 * `agy` is the Antigravity CLI; it prints its final message to stdout as `claude -p` does, and it
 * runs other makers' models too, which is why a seat's maker is read from its model first.
 *
 * `fixture` and `fixture2` are not models: `fixture:<path>` copies the file at `<path>` into the
 * control file for the role and exits 0, so a gate can drive a flow to an exact verdict. Two names,
 * each its own maker, so a worker and its confirmer can both be fixtures and still check each other.
 */
export const ENGINES = {
  claude: {
    maker: 'anthropic',
    command: (_cwd: string, prompt: string, model?: string, effort?: string) => [
      'claude',
      '-p',
      prompt,
      ...(model ? ['--model', model] : []),
      ...(effort ? ['--effort', effort] : []),
      '--dangerously-skip-permissions',
    ],
  },
  codex: {
    maker: 'openai',
    command: (cwd: string, prompt: string, model?: string, effort?: string) => [
      'codex',
      'exec',
      '--cd',
      cwd,
      ...(model ? ['--model', model] : []),
      ...(effort ? ['-c', `model_reasoning_effort=${effort}`] : []),
      '--dangerously-bypass-approvals-and-sandbox',
      '--output-last-message',
      join(cwd, LAST_MESSAGE_FILE),
      prompt,
    ],
  },
  agy: {
    maker: 'google',
    command: (_cwd: string, prompt: string, model?: string, effort?: string) => [
      'agy',
      '-p',
      prompt,
      ...(model ? ['--model', model] : []),
      ...(effort ? ['--effort', effort] : []),
      '--dangerously-skip-permissions',
    ],
  },
  fixture: {
    maker: 'fixture',
    command: (cwd: string, _prompt: string, model?: string) => ['bun', FIXTURE_RUNNER, cwd, model ?? ''],
  },
  fixture2: {
    maker: 'fixture2',
    command: (cwd: string, _prompt: string, model?: string) => ['bun', FIXTURE_RUNNER, cwd, model ?? ''],
  },
} satisfies Record<string, { maker: string; command: (cwd: string, prompt: string, model?: string, effort?: string) => string[] }>;

/**
 * `effort` is the engine's reasoning level for this seat's turns; unset leaves the engine's own
 * default. `maker` is set only when a roster entry declares it; otherwise `seatMaker` derives it.
 */
export type Seat = { engine: keyof typeof ENGINES; model?: string; effort?: string; maker?: string };

/** Parses `engine` or `engine:model`, refusing an engine the registry does not know. */
export function parseSeat(spec: string, source: string): Seat {
  const [engine, ...rest] = spec.split(':');
  if (!(engine in ENGINES)) {
    throw new Error(`${source}: unknown engine '${engine}'; known engines: ${Object.keys(ENGINES).join(', ')}`);
  }
  return { engine: engine as keyof typeof ENGINES, model: rest.join(':') || undefined };
}

export function seatLabel(seat: Seat): string {
  return seat.model ? `${seat.engine}:${seat.model}` : seat.engine;
}

/** True for a seat that answers from a file rather than a model. Runs even in a dry run: it mutates nothing. */
export function isFixture(seat: Seat): boolean {
  return seat.engine === 'fixture' || seat.engine === 'fixture2';
}

/**
 * Model-id families by maker, for a model run through another maker's CLI. These name families,
 * never versions, so a new release needs no entry; an id matching none takes its engine's maker.
 */
const MODEL_FAMILIES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^claude/i, 'anthropic'],
  [/^(gpt|o\d|codex)/i, 'openai'],
  [/^gemini/i, 'google'],
];

/** Who made the model a seat runs: the maker a roster entry declares, else its model's family, else its engine's. */
export function seatMaker(seat: Seat): string {
  if (seat.maker) return seat.maker;
  if (isFixture(seat) || !seat.model) return ENGINES[seat.engine].maker;
  const model = seat.model;
  return MODEL_FAMILIES.find(([family]) => family.test(model))?.[1] ?? ENGINES[seat.engine].maker;
}

/** True when the seat's CLI can be run on this machine; a fixture always can. */
export function isInstalled(seat: Seat): boolean {
  if (isFixture(seat)) return true;
  const command = ENGINES[seat.engine].command('.', '', seat.model)[0];
  return Bun.which(command) !== null;
}

/**
 * A second opinion is only a second opinion from a different maker: models from one company share
 * blind spots whichever CLI runs them. Throws when a checking seat shares the maker of the seat
 * whose work it checks; `what` names the two roles in the error.
 */
export function assertDistinctMakers(author: Seat, checker: Seat, what: string): void {
  const maker = seatMaker(author);
  if (maker === seatMaker(checker)) {
    throw new Error(`${what} must come from different makers; ${seatLabel(author)} and ${seatLabel(checker)} are both ${maker}`);
  }
}
