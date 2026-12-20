
// ---------------------------------------------------------------------------------------------
// PROBE for issue #187. Not part of the change: appended to stop.test.ts in a throwaway checkout,
// to borrow its `drive` helper (a driver in a process of its own, which holds a claim on a lane that
// will not unwind). It asserts nothing; it prints what each signal exit left of the lane's git lock.
// One signal is the exit after the 30 second grace runs out; two signals is the exit at once.
// Run: bun test skills/fix-github-issue/lib/stop.test.ts -t "PROBE 187"
// ---------------------------------------------------------------------------------------------
describe('PROBE 187 stop', () => {
  for (const signals of [1, 2]) {
    it(`${signals} SIGINT(s) to a driver holding a locked lane`, async () => {
      const root = mkdtempSync(join(scratch, 'probe-'));
      const dir = join(root, 'wt', 'issue-1');
      const git = (...args: string[]) =>
        Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
          cwd: root,
        }).stdout.toString();
      git('init', '-q', '-b', 'main');
      git('commit', '-q', '--allow-empty', '-m', 'one');
      git('worktree', 'add', '-q', '--detach', dir);
      const started = Date.now();
      const run = await drive(
        `
        const { lockLane } = require(${JSON.stringify(join(HERE, 'lane.ts'))});
        lockLane({ ...ctx, repoRoot: ${JSON.stringify(root)} }, ${JSON.stringify(dir)});
        console.log('LOCK-WHILE-RUNNING ' + Bun.spawnSync(['git', 'worktree', 'list', '--porcelain'], { cwd: ${JSON.stringify(root)} }).stdout.toString().split('\\n').find((l) => l.startsWith('locked')));
        await Bun.sleep(600_000);
      `,
        signals,
      );
      const after = git('worktree', 'list', '--porcelain')
        .split('\n')
        .filter((l) => l.startsWith('locked'));
      console.log(
        [
          `=== PROBE stop: ${signals} SIGINT(s) ===`,
          `driver exit code: ${run.code}, after ${((Date.now() - started) / 1000).toFixed(1)} s`,
          '--- what the driver printed ---',
          ...run.lines,
          `--- after the driver exited: lane still registered = ${git('worktree', 'list', '--porcelain').includes(`worktree ${dir}`)}, lock lines git prints = ${JSON.stringify(after)} ---`,
          '',
        ].join('\n'),
      );
    }, 90_000);
  }
});
