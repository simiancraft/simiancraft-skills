
// ---------------------------------------------------------------------------------------------
// PROBE for issue #187, the race itself. Not part of the change: appended to work-lanes.test.ts in
// a throwaway checkout. A person locks the lane in the instant between the loop's last read of the
// lane's protection and the loop's own `git worktree lock`. It asserts nothing; it prints what
// fixIssue did next.
// Run: bun test skills/fix-github-issue/lib/work-lanes.test.ts -t "RACE 187"
// ---------------------------------------------------------------------------------------------
describe('RACE 187', () => {
  it("a person's lock lands just before the loop's own", async () => {
    const n = 9387;
    const dir = lane(n);
    const real = Bun.spawnSync;
    const lockState = () =>
      real(['git', 'worktree', 'list', '--porcelain'], { cwd: repo, stdout: 'pipe', stderr: 'pipe' })
        .stdout.toString()
        .split('\n\n')
        .find((b) => b.split('\n')[0] === `worktree ${dir}`)
        ?.split('\n')
        .find((line) => line === 'locked' || line.startsWith('locked ')) ?? 'unlocked';
    const answer = answerFile(`race-${n}`, { issue: n, verdict: 'failed', reason: 'no fix' });
    const seen = join(scratch, `seen-${n}`);
    writeFileSync(answer.replace(/\.json$/, '.coder.sh'), `echo "an agent turn ran in the lane" > '${seen}'`);
    const logs: string[] = [];
    const timeline: string[] = [];
    const ctx = context(new FakeTracker(BOT, [fakeIssue(n)]), answer);
    ctx.log = (line: string) => logs.push(line);
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      if (args[0] === 'gh')
        return { exitCode: 0, stdout: Buffer.from('[]'), stderr: Buffer.from('') };
      const own = args[1] === 'worktree' && args[2] === 'lock';
      if (own) {
        // The person, winning the race by one command.
        real(['git', 'worktree', 'lock', '--reason', 'a person, a moment before', dir], { cwd: repo });
        timeline.push(`(a person) git worktree lock --reason 'a person, a moment before' ${dir.replaceAll(scratch, '<scratch>')}`);
      }
      const result = real(args, opts as Parameters<typeof Bun.spawnSync>[1]);
      if (args[1] === 'worktree' && args[2] !== 'list')
        timeline.push(
          `(the loop) ${args.join(' ').replaceAll(scratch, '<scratch>')}  -> exit ${result.exitCode}${result.exitCode ? `: ${result.stderr.toString().trim().replaceAll(scratch, '<scratch>')}` : ''}`,
        );
      return result;
    }) as typeof Bun.spawnSync);
    let outcome: unknown;
    try {
      outcome = await fixIssue(ctx, issue(n));
    } finally {
      spy.mockRestore();
    }
    console.log(
      [
        `=== RACE fixIssue (this run: ${ctx.runId}) ===`,
        `outcome: ${JSON.stringify(outcome).replaceAll(scratch, '<scratch>')}`,
        `agent turns that ran in the lane: ${existsSync(seen) ? 'one' : 'none'}`,
        '--- git worktree commands, in order ---',
        ...timeline,
        "--- the loop's log ---",
        ...logs.map((line) => line.replaceAll(scratch, '<scratch>')),
        `--- after the run settled: lane lock = [${lockState()}], lane directory exists = ${existsSync(dir)} ---`,
        '',
      ].join('\n'),
    );
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------
// PROBE for issue #187, what the lock does not cover. Not part of the change: appended to
// work-lanes.test.ts in a throwaway checkout. A redrive finds a leftover lane of the issue holding
// a commit no remote has, on the pull request's branch. A person locks that leftover lane after the
// loop has read its protection and before the loop holds any lock of its own. It asserts nothing;
// it prints what the loop still did to the lane.
// Run: bun test skills/fix-github-issue/lib/work-lanes.test.ts -t "RESIDUAL 187"
// ---------------------------------------------------------------------------------------------
describe('RESIDUAL 187', () => {
  it('a person locks a leftover lane while a redrive is replacing it', async () => {
    const n = 9487;
    const dir = lane(n);
    const branch = `fix/x-${n}`;
    git(repo, 'push', '-q', 'origin', `origin/main:refs/heads/${branch}`);
    const unpushed = code(dir, branch, false);
    const real = Bun.spawnSync;
    const lockState = () =>
      real(['git', 'worktree', 'list', '--porcelain'], { cwd: repo, stdout: 'pipe', stderr: 'pipe' })
        .stdout.toString()
        .split('\n\n')
        .find((b) => b.split('\n')[0] === `worktree ${dir}`)
        ?.split('\n')
        .find((line) => line === 'locked' || line.startsWith('locked ')) ?? 'unlocked';
    const remoteTip = () => git(repo, 'ls-remote', 'origin', `refs/heads/${branch}`).split('\t')[0];
    const before = remoteTip();
    const logs: string[] = [];
    const timeline: string[] = [];
    const io = new FakeTracker(BOT, [fakeIssue(n)]);
    const write = io.write.bind(io);
    io.write = (op) => (op.argv[1] === 'pr' ? void logs.push(`(pr write) ${op.description}`) : write(op));
    const ctx = context(io, 'unused');
    ctx.log = (line: string) => logs.push(line);
    let locked = false;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      if (args[0] === 'gh')
        return { exitCode: 0, stdout: Buffer.from('[]'), stderr: Buffer.from('') };
      // The loop has just read the lane as clean and unprotected; this is its next command there.
      if (!locked && args[1] === 'rev-list') {
        locked = true;
        real(['git', 'worktree', 'lock', '--reason', 'a person, mid-operation', dir], { cwd: repo });
        timeline.push("(a person) git worktree lock --reason 'a person, mid-operation' <the leftover lane>");
      }
      const result = real(args, opts as Parameters<typeof Bun.spawnSync>[1]);
      const quiet = args[1] === 'rev-parse' || (args[1] === 'worktree' && args[2] === 'list');
      if (locked && !quiet)
        timeline.push(
          `(the loop) [${lockState()}] ${args.join(' ').replaceAll(scratch, '<scratch>')}  -> exit ${result.exitCode}${result.exitCode ? `: ${result.stderr.toString().trim().replaceAll(scratch, '<scratch>')}` : ''}`,
        );
      return result;
    }) as typeof Bun.spawnSync);
    let outcome: unknown;
    try {
      outcome = await redriveIssue(
        ctx,
        { number: n, title: 't', createdAt: '2026-09-01T00:00:00Z', labels: [] },
        { number: 90000 + n, branch },
        'the objection',
      );
    } finally {
      spy.mockRestore();
    }
    console.log(
      [
        `=== RESIDUAL redriveIssue (this run: ${ctx.runId}) ===`,
        `outcome: ${JSON.stringify(outcome).replaceAll(scratch, '<scratch>')}`,
        `${branch} on the remote before: ${before}`,
        `${branch} on the remote after:  ${remoteTip()}  (the leftover lane's unpushed commit was ${unpushed})`,
        "--- from the person's lock on: the loop's commands that are not plain reads, each beside the lane's lock ---",
        ...timeline,
        "--- the loop's log ---",
        ...logs.map((line) => line.replaceAll(scratch, '<scratch>')),
        `--- after the run settled: lane lock = [${lockState()}], lane directory exists = ${existsSync(dir)} ---`,
        '',
      ].join('\n'),
    );
  }, 60_000);

  it('a person locks an abandoned lane while cleanup is retiring it', () => {
    const n = 9587;
    const dir = lane(n);
    const branch = `fix/y-${n}`;
    const unpushed = code(dir, branch, false);
    const real = Bun.spawnSync;
    const lockState = () =>
      real(['git', 'worktree', 'list', '--porcelain'], { cwd: repo, stdout: 'pipe', stderr: 'pipe' })
        .stdout.toString()
        .split('\n\n')
        .find((b) => b.split('\n')[0] === `worktree ${dir}`)
        ?.split('\n')
        .find((line) => line === 'locked' || line.startsWith('locked ')) ?? 'unlocked';
    const remoteTip = () =>
      git(repo, 'ls-remote', 'origin', `refs/heads/${branch}`).split('\t')[0] || '(no such branch)';
    const before = remoteTip();
    const logs: string[] = [];
    const timeline: string[] = [];
    const ctx = context(new FakeTracker(BOT, [fakeIssue(n)]), 'unused');
    ctx.log = (line: string) => logs.push(line);
    let locked = false;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      // The loop has just read the lane's protection; reading whether it is dirty is its next command there.
      if (!locked && args[1] === 'status') {
        locked = true;
        real(['git', 'worktree', 'lock', '--reason', 'a person, mid-operation', dir], { cwd: repo });
        timeline.push("(a person) git worktree lock --reason 'a person, mid-operation' <the abandoned lane>");
      }
      const result = real(args, opts as Parameters<typeof Bun.spawnSync>[1]);
      const quiet = args[1] === 'rev-parse' || (args[1] === 'worktree' && args[2] === 'list');
      if (locked && !quiet)
        timeline.push(
          `(the loop) [${lockState()}] ${args.join(' ').replaceAll(scratch, '<scratch>')}  -> exit ${result.exitCode}${result.exitCode ? `: ${result.stderr.toString().trim().replaceAll(scratch, '<scratch>')}` : ''}`,
        );
      return result;
    }) as typeof Bun.spawnSync);
    let removed: unknown;
    try {
      removed = retireLane(ctx, n, (line) => logs.push(`#${n}  ${line}`));
    } finally {
      spy.mockRestore();
    }
    console.log(
      [
        `=== RESIDUAL retireLane (this run: ${ctx.runId}) ===`,
        `lanes removed: ${removed}`,
        `${branch} on the remote before: ${before}`,
        `${branch} on the remote after:  ${remoteTip()}  (the abandoned lane's unpushed commit was ${unpushed})`,
        "--- from the person's lock on: the loop's commands that are not plain reads, each beside the lane's lock ---",
        ...timeline,
        "--- the loop's log ---",
        ...logs.map((line) => line.replaceAll(scratch, '<scratch>')),
        `--- after cleanup settled: lane lock = [${lockState()}], lane directory exists = ${existsSync(dir)} ---`,
        '',
      ].join('\n'),
    );
  });
});
