// What the tests of a seat's scratch directory share. Each drives its caller with the fixture
// engines, the only fake agents a driver knows, and needs the same things from them: where every
// turn ran, a turn that fails on demand, and a directory left at the path the caller once built
// from its pid and deleted before every turn.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { ENGINES } from '../skills/fix-github-issue/lib/engines.ts';

type FixtureEngine = 'fixture' | 'fixture2';

/** A turn that exits non-zero having written nothing, as a crashed agent does. */
export const CRASH = ['sh', '-c', 'exit 3'];

/**
 * Runs `body` while both fixture engines record the working directory of every turn they are asked
 * to start, and returns those directories in order. `stand` may answer for a turn: the argv to run
 * in the fixture's place, or a throw, which is an engine that could not be started. Returning
 * nothing runs the fixture as usual.
 */
export async function recordTurns(
  body: () => Promise<unknown>,
  stand: (engine: FixtureEngine, cwd: string) => string[] | undefined = () => undefined,
): Promise<string[]> {
  const cwds: string[] = [];
  const originals = { fixture: ENGINES.fixture.command, fixture2: ENGINES.fixture2.command };
  for (const engine of ['fixture', 'fixture2'] as const)
    ENGINES[engine].command = (cwd, prompt, model) => {
      cwds.push(cwd);
      return stand(engine, cwd) ?? originals[engine](cwd, prompt, model);
    };
  try {
    await body();
  } finally {
    ENGINES.fixture.command = originals.fixture;
    ENGINES.fixture2.command = originals.fixture2;
  }
  return cwds;
}

const THEIRS = "not this call's\n";

/**
 * Leaves a directory holding one file at `runs/<name>-<pid>`, where a caller once put its scratch.
 * `intact` is true while the file is still there, unchanged, with nothing beside it.
 */
export function plantSentinel(runs: string, name: string): { dir: string; intact: () => boolean } {
  const dir = join(runs, `${name}-${process.pid}`);
  const file = join(dir, 'theirs.txt');
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, THEIRS);
  return {
    dir,
    intact: () =>
      existsSync(file) &&
      readFileSync(file, 'utf8') === THEIRS &&
      readdirSync(dir).join() === 'theirs.txt',
  };
}

/**
 * How a caller used the directories its turns ran in: whether no two turns shared one, which
 * directories they were made under, the names they were given short of the random suffix, and
 * which of them are still on disk.
 */
export function scratchUse(cwds: string[]) {
  return {
    distinct: new Set(cwds).size === cwds.length,
    parents: [...new Set(cwds.map((cwd) => dirname(cwd)))],
    names: [...new Set(cwds.map((cwd) => basename(cwd).replace(/-[^-]+$/, '')))].sort(),
    left: cwds.filter((cwd) => existsSync(cwd)),
  };
}
