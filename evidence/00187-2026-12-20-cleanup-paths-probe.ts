
// ---------------------------------------------------------------------------------------------
// PROBE for issue #187, the cleanup paths. Not part of the change: appended to work-lanes.test.ts in
// a throwaway checkout, to borrow that file's real remote and real lanes. Three steps write in, or
// publish from, a lane outside the span of a fix, a redrive, or a resume: a redrive settling a
// leftover lane, the retirement of an abandoned lane, and the detaching of a dead lane that holds
// the branch. In each, a person runs `git worktree lock` on that lane at one of two moments:
//   - "during": immediately before the loop's own write there (its `git push`, or its
//     `git checkout --detach`);
//   - "after the protection read": after the loop last read the lane's protection and before it
//     reads or writes anything in the lane; that is, immediately before the loop's own
//     `git worktree lock` on that lane, or, where the loop takes none, immediately before its
//     first command in the lane;
//   - for the retirement only, "between its release and its removal": immediately before the
//     loop's `git worktree remove`.
// It asserts nothing; it prints what git answered the person and what the loop did next. The host
// name and the temporary directory are replaced by <host> and <scratch>.
// Run: bun test skills/fix-github-issue/lib/work-lanes.test.ts -t "CLEANUP 187"
// ---------------------------------------------------------------------------------------------
describe('CLEANUP 187', () => {
  const real = Bun.spawnSync;
  const HOST: string = require('node:os').hostname();
  const tidy = (text: string) => text.replaceAll(scratch, '<scratch>').replaceAll(HOST, '<host>');
  /** What git says of a lane's lock right now. */
  const lockState = (dir: string): string => {
    const block = real(['git', 'worktree', 'list', '--porcelain'], {
      cwd: repo,
      stdout: 'pipe',
      stderr: 'pipe',
    })
      .stdout.toString()
      .split('\n\n')
      .find((b) => b.split('\n')[0] === `worktree ${dir}`);
    if (!block) return 'lane not registered';
    return (
      block.split('\n').find((line) => line === 'locked' || line.startsWith('locked ')) ??
      'unlocked'
    );
  };
  type When = (args: string[], cwd?: string) => boolean;
  /**
   * Runs every command the loop asks for as it would have run. Once, immediately before the first
   * command `when` picks, a person asks git for a lock on the lane, and git's answer is kept. Every
   * command of the loop's that is not a plain read is listed beside the lane's lock as git reported
   * it just before that command.
   */
  const watch = (dir: string, when: When, timeline: string[]) => {
    let asked = false;
    return spyOn(Bun, 'spawnSync').mockImplementation(((
      args: string[],
      opts?: { cwd?: string },
    ) => {
      if (args[0] === 'gh') {
        const draft = args.includes('isDraft');
        return { exitCode: 0, stdout: Buffer.from(draft ? 'true' : '[]'), stderr: Buffer.from('') };
      }
      if (!asked && when(args, opts?.cwd)) {
        asked = true;
        const person = real(
          ['git', 'worktree', 'lock', '--reason', 'a person, mid-operation', dir],
          { cwd: repo, stdout: 'pipe', stderr: 'pipe' },
        );
        timeline.push(
          tidy(
            `(a person) git worktree lock --reason 'a person, mid-operation' ${dir}  -> exit ${person.exitCode}${person.exitCode ? `: ${person.stderr.toString().trim()}` : ''}`,
          ),
        );
      }
      const before = lockState(dir);
      const result = real(args, opts as Parameters<typeof Bun.spawnSync>[1]);
      const quiet =
        args[1] === 'rev-parse' ||
        args[1] === 'symbolic-ref' ||
        (args[1] === 'worktree' && args[2] === 'list');
      if (!quiet) {
        const shown = tidy(args.join(' '));
        const failed = result.exitCode
          ? `: ${tidy((result.stderr?.toString() ?? '').trim().split('\n').slice(-1)[0])}`
          : '';
        timeline.push(
          `(the loop) [${tidy(before)}] ${shown.length > 170 ? `${shown.slice(0, 170)}...` : shown}  -> exit ${result.exitCode}${failed}`,
        );
      }
      return result;
    }) as typeof Bun.spawnSync);
  };
  const duringThePush: When = (args) => args[0] === 'git' && args[1] === 'push';
  const afterTheProtectionRead =
    (dir: string): When =>
    (args, cwd) =>
      args[0] === 'git' &&
      ((args[1] === 'worktree' && args[2] === 'lock' && args.at(-1) === dir) ||
        (cwd === dir && args[1] !== 'rev-parse' && args[1] !== 'symbolic-ref'));
  const remoteTip = (branch: string) =>
    git(repo, 'ls-remote', 'origin', `refs/heads/${branch}`).split('\t')[0] || '(no such branch)';
  const release = (dir: string) => {
    if (lockState(dir) === 'locked a person, mid-operation')
      real(['git', 'worktree', 'unlock', dir], { cwd: repo });
  };
  const print = (lines: string[]) => console.log([...lines, ''].join('\n'));

  const MOMENTS = [
    ['during the push', (_dir: string) => duringThePush],
    ['after the protection read', (dir: string) => afterTheProtectionRead(dir)],
  ] as const;
  /** After the step has let go of the lane and before git is asked to remove it. */
  const beforeTheRemoval: When = (args) =>
    args[0] === 'git' && args[1] === 'worktree' && args[2] === 'remove';

  MOMENTS.forEach(([moment, when], index) => {
    it(`redrive: a person locks a leftover lane ${moment}`, async () => {
      const n = 9710 + index;
      const dir = lane(n);
      const branch = `fix/x-${n}`;
      // What a run stopped mid-revision leaves: the branch pushed, and one more commit that never was.
      const pushed = code(dir, branch);
      writeFileSync(join(dir, 'revision.txt'), 'committed, and never pushed\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '-q', '-m', 'fix: the revision');
      const unpushed = git(dir, 'rev-parse', 'HEAD');
      const answer = answerFile(`cleanup-${n}`, { issue: n, verdict: 'failed', reason: 'no fix' });
      const logs: string[] = [];
      const timeline: string[] = [];
      const io = new FakeTracker(BOT, [fakeIssue(n)]);
      const write = io.write.bind(io);
      io.write = (op) =>
        op.argv[1] === 'pr' ? void logs.push(`(pr write) ${op.description}`) : write(op);
      const ctx = context(io, answer);
      ctx.log = (line: string) => logs.push(line);
      const spy = watch(dir, when(dir), timeline);
      let outcome: unknown;
      try {
        outcome = await redriveIssue(
          ctx,
          { number: n, title: 't', createdAt: '2026-09-01T00:00:00Z', labels: [] },
          { number: 90000 + n, branch },
          'the objection',
        );
      } catch (error) {
        outcome = `threw: ${(error as Error).message.split('\n')[0]}`;
      } finally {
        spy.mockRestore();
      }
      print([
        `=== CLEANUP redrive, a person locks the leftover lane ${moment} (this run: ${tidy(ctx.runId)}) ===`,
        `the leftover lane: ${tidy(dir)}, on ${branch}; pushed ${pushed}, then committed and never pushed ${unpushed}`,
        `outcome: ${tidy(JSON.stringify(outcome))}`,
        `${branch} on the remote afterwards: ${remoteTip(branch)}`,
        "--- the loop's commands that are not plain reads, each beside that path's lock as git reported it just before ---",
        ...timeline,
        "--- the loop's log ---",
        ...logs.map(tidy),
        `--- afterwards: lock at that path = [${tidy(lockState(dir))}], directory exists = ${existsSync(dir)} ---`,
      ]);
      release(dir);
    }, 60_000);
  });

  [...MOMENTS, ['between its release and its removal', (_dir: string) => beforeTheRemoval] as const].forEach(([moment, when], index) => {
    it(`retirement: a person locks an abandoned lane ${moment}`, () => {
      const n = 9720 + index;
      const dir = lane(n);
      const branch = `fix/y-${n}`;
      const unpushed = code(dir, branch, false);
      const logs: string[] = [];
      const timeline: string[] = [];
      const ctx = context(new FakeTracker(BOT, [fakeIssue(n)]), 'unused');
      ctx.log = (line: string) => logs.push(line);
      const before = remoteTip(branch);
      const spy = watch(dir, when(dir), timeline);
      let removed: unknown;
      try {
        removed = retireLane(ctx, n, (line) => logs.push(`#${n}  ${line}`));
      } catch (error) {
        removed = `threw: ${(error as Error).message.split('\n')[0]}`;
      } finally {
        spy.mockRestore();
      }
      print([
        `=== CLEANUP retirement, a person locks the abandoned lane ${moment} (this run: ${tidy(ctx.runId)}) ===`,
        `the abandoned lane: ${tidy(dir)}, on ${branch}; committed and never pushed ${unpushed}`,
        `lanes removed: ${tidy(String(removed))}`,
        `${branch} on the remote before: ${before}`,
        `${branch} on the remote afterwards: ${remoteTip(branch)}`,
        "--- the loop's commands that are not plain reads, each beside the lane's lock as git reported it just before ---",
        ...timeline,
        "--- the loop's log ---",
        ...logs.map(tidy),
        `--- afterwards: lane lock = [${tidy(lockState(dir))}], lane directory exists = ${existsSync(dir)} ---`,
      ]);
      release(dir);
    });
  });

  (
    [
      ['during the checkout', (_dir: string): When => (args) => args[1] === 'checkout'],
      ['after the protection read', (dir: string) => afterTheProtectionRead(dir)],
    ] as const
  ).forEach(([moment, when], index) => {
    it(`detach: a person locks a dead lane holding the branch ${moment}`, async () => {
      const n = 9730 + index;
      const here = join(repo, 'wt', `issue-${n}`);
      const held = join(repo, 'wt', `issue-${n}-before`);
      const branch = `fix/x-${n}`;
      git(repo, 'worktree', 'add', '-q', '--detach', held, 'origin/main');
      const sha = code(held, branch);
      const logs: string[] = [];
      const timeline: string[] = [];
      const ctx = context(new FakeTracker(BOT, [fakeIssue(n)]), 'unused');
      ctx.log = (line: string) => logs.push(line);
      const { releaseBranch: detach } = await import('./lane.ts');
      const spy = watch(held, when(held), timeline);
      let outcome = 'returned';
      try {
        detach(ctx, n, branch, here);
      } catch (error) {
        outcome = `threw: ${(error as Error).message.split('\n')[0]}`;
      } finally {
        spy.mockRestore();
      }
      print([
        `=== CLEANUP detach, a person locks the dead lane ${moment} (this run: ${tidy(ctx.runId)}) ===`,
        `the dead lane: ${tidy(held)}, on ${branch} at ${sha}`,
        `outcome: ${tidy(outcome)}`,
        "--- the loop's commands that are not plain reads, each beside the lane's lock as git reported it just before ---",
        ...timeline,
        "--- the loop's log ---",
        ...logs.map(tidy),
        `--- afterwards: lane lock = [${tidy(lockState(held))}], the lane's HEAD = ${git(held, 'rev-parse', '--abbrev-ref', 'HEAD')} at ${git(held, 'rev-parse', 'HEAD')} ---`,
      ]);
      release(held);
    });
  });
});
