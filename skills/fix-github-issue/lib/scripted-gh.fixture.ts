import { spyOn } from 'bun:test';

/** What a scripted `gh` does with one command: answers on stdout, or fails printing `stderr`. */
export type GhAnswer = { stdout: string } | { stderr: string };

/**
 * A stand-in `gh` with a clock of its own, for a test of anything that reaches the tracker through
 * the retrying shell. Every `gh` the shell spawns is answered by `script`, given the arguments
 * after `gh` (repository pin included) and which ask this is, counted from 1; every other command
 * runs for real. Put `sleep` on the context (`ctx.sleep`) and a wait for GitHub's rate limit
 * advances `elapsed` instead of the wall clock. `restore` the stand-in when the test ends.
 */
export function scriptedGh(script: (args: string[], ask: number) => GhAnswer) {
  const real = Bun.spawnSync as (...args: unknown[]) => unknown;
  const asked: string[][] = [];
  const due: Array<{ at: number; act: () => void }> = [];
  let elapsed = 0;
  const spy = spyOn(Bun, 'spawnSync').mockImplementation(((...args: unknown[]) => {
    const first = args[0] as { cmd: string[] } | string[];
    const argv = Array.isArray(first) ? first : first.cmd;
    if (argv[0] !== 'gh') return real(...args);
    asked.push(argv.slice(1));
    const answer = script(argv.slice(1), asked.length);
    return 'stderr' in answer
      ? { exitCode: 1, stdout: Buffer.from(''), stderr: Buffer.from(answer.stderr) }
      : { exitCode: 0, stdout: Buffer.from(answer.stdout), stderr: Buffer.from('') };
  }) as unknown as typeof Bun.spawnSync);
  return {
    /** The arguments of every `gh` asked, in order. */
    asked,
    /** Milliseconds slept on this clock so far. */
    get elapsed() {
      return elapsed;
    },
    sleep: async (ms: number): Promise<void> => {
      elapsed += ms;
      while (due[0] && due[0].at <= elapsed) due.shift()?.act();
    },
    /** Runs `act` once the clock reaches `ms`: a stop signalled partway through a wait, say. */
    at(ms: number, act: () => void): void {
      due.push({ at: ms, act });
      due.sort((a, b) => a.at - b.at);
    },
    restore: (): void => spy.mockRestore(),
  };
}
