
// ---------------------------------------------------------------------------------------------
// PROBE for issue #187. Not part of the change: appended to work-lanes.test.ts in a throwaway
// checkout, to borrow that file's real remote, real lanes, and fixture seats. It asserts nothing;
// it prints what git reported while fixIssue, redriveIssue, and resumeStranded each ran.
// Run: bun test skills/fix-github-issue/lib/work-lanes.test.ts -t "PROBE 187"
// ---------------------------------------------------------------------------------------------
describe('PROBE 187', () => {
  const real = Bun.spawnSync;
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
  /** Every command the loop runs, each beside the lane's lock as git reported it just before. */
  const watch = (dir: string, timeline: string[], isDraft = 'true') =>
    spyOn(Bun, 'spawnSync').mockImplementation(((args: string[], opts: unknown) => {
      const shown = args.join(' ').replaceAll(scratch, '<scratch>');
      timeline.push(
        `[${lockState(dir)}] ${shown.length > 150 ? `${shown.slice(0, 150)}...` : shown}`,
      );
      if (args[0] === 'gh') {
        const draft = args.includes('isDraft');
        return { exitCode: 0, stdout: Buffer.from(draft ? isDraft : '[]'), stderr: Buffer.from('') };
      }
      return real(args, opts as Parameters<typeof Bun.spawnSync>[1]);
    }) as typeof Bun.spawnSync);
  /** An agent's turn: reads the lane's lock from inside it, then tries to lock it as a person would. */
  const agentScript = (seen: string, extra: string[] = []) =>
    [
      'here=$(pwd -P)',
      `lock() { git worktree list --porcelain | awk -v d="worktree $here" '$0==d{f=1;next} f&&/^locked/{print;exit} f&&/^$/{exit}'; }`,
      '{',
      'echo "agent turn, role $LOOP_ROLE, inside $(basename "$here")"',
      'echo "  lock git reports on this lane: [$(lock)]"',
      "out=$(git worktree lock --reason 'a person, mid-run' . 2>&1); rc=$?",
      'echo "  a person\'s git worktree lock here exits $rc: [$out]"',
      'echo "  lock git reports afterwards: [$(lock)]"',
      `} >> '${seen}'`,
      ...extra,
    ].join('\n');
  const report = (
    what: string,
    runId: string,
    outcome: unknown,
    seen: string,
    timeline: string[],
    logs: string[],
    dir: string,
  ) => {
    console.log(
      [
        `=== PROBE ${what} (this run: ${runId}) ===`,
        `outcome: ${JSON.stringify(outcome)}`,
        '--- what each agent turn saw from inside the lane ---',
        existsSync(seen) ? readFileSync(seen, 'utf8').trimEnd() : '(no agent turn ran)',
        "--- every command the loop ran, each beside the lane's lock as git reported it just before ---",
        ...timeline,
        "--- the loop's log ---",
        ...logs.map((line) => line.replaceAll(scratch, '<scratch>')),
        `--- after the run settled: lane lock = [${lockState(dir)}], lane directory exists = ${existsSync(dir)} ---`,
        '',
      ].join('\n'),
    );
  };
  const ROLES = [
    'coder',
    'coder-revise',
    'coder-conflict',
    'worker',
    'worker-revise',
    'worker-reprove',
    'prover',
    'reviewer',
  ];

  it('fix: a person locks the lane while the agent works it', async () => {
    const n = 9187;
    const dir = lane(n);
    const answer = answerFile(`probe-${n}`, { issue: n, verdict: 'failed', reason: 'no fix' });
    const seen = join(scratch, `seen-${n}`);
    // The turn leaves an edit nobody committed, so the lane is kept when the attempt settles.
    writeFileSync(
      answer.replace(/\.json$/, '.coder.sh'),
      agentScript(seen, ['echo "mid-edit" > uncommitted.txt']),
    );
    const logs: string[] = [];
    const timeline: string[] = [];
    const ctx = context(new FakeTracker(BOT, [fakeIssue(n)]), answer);
    ctx.log = (line: string) => logs.push(line);
    const spy = watch(dir, timeline);
    let outcome: unknown;
    try {
      outcome = await fixIssue(ctx, issue(n));
    } finally {
      spy.mockRestore();
    }
    report('fixIssue', ctx.runId, outcome, seen, timeline, logs, dir);
  }, 60_000);

  for (const kept of [false, true])
  it(`redrive: a person locks the lane while the revision works it; the lane is ${kept ? 'kept' : 'retired'} afterwards`, async () => {
    const n = kept ? 9288 : 9188;
    const dir = lane(n);
    const branch = `fix/x-${n}`;
    git(repo, 'push', '-q', 'origin', `origin/main:refs/heads/${branch}`);
    const answer = answerFile(`probe-${n}`, { issue: n, verdict: 'failed', reason: 'no fix' });
    const seen = join(scratch, `seen-${n}`);
    for (const role of ROLES)
      writeFileSync(
        answer.replace(/\.json$/, `.${role}.sh`),
        agentScript(seen, kept ? ['echo "mid-edit" > uncommitted.txt'] : []),
      );
    const logs: string[] = [];
    const timeline: string[] = [];
    const io = new FakeTracker(BOT, [fakeIssue(n)]);
    const write = io.write.bind(io);
    io.write = (op) => (op.argv[1] === 'pr' ? void logs.push(`(pr write) ${op.description}`) : write(op));
    const ctx = context(io, answer);
    ctx.log = (line: string) => logs.push(line);
    const spy = watch(dir, timeline);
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
    report(`redriveIssue, lane ${kept ? 'kept' : 'retired'}`, ctx.runId, outcome, seen, timeline, logs, dir);
  }, 60_000);

  for (const kept of [false, true])
  it(`resume: a dead run's lane, still under that run's lock, is resumed; the lane is ${kept ? 'kept' : 'retired'} afterwards`, async () => {
    const n = kept ? 9289 : 9189;
    const dir = lane(n);
    const branch = `fix/resume-${n}`;
    code(dir, branch);
    // What a killed run leaves: its lane, locked under its own name. The pid is a child's that has exited.
    const child = Bun.spawn(['true']);
    await child.exited;
    const { hostname } = await import('node:os');
    const dead = `${hostname()}-${child.pid}-1`;
    git(repo, 'worktree', 'lock', '--reason', `loop ${dead}`, dir);
    const seen = join(scratch, `seen-${n}`);
    const answer = answerFile(`probe-${n}`, { issue: n, verdict: 'failed', reason: 'no fix' });
    const review = answerFile(`probe-review-${n}`, {
      pr: 90000 + n,
      decision: 'block',
      adequacy: 'probe',
      confidence: 'probe',
      blocking: ['probe'],
    });
    for (const role of ROLES) {
      writeFileSync(
        answer.replace(/\.json$/, `.${role}.sh`),
        agentScript(seen, kept ? ['echo "mid-edit" > uncommitted.txt'] : []),
      );
      writeFileSync(review.replace(/\.json$/, `.${role}.sh`), agentScript(seen));
    }
    const logs: string[] = [];
    const timeline: string[] = [];
    const io = new FakeTracker(BOT, [fakeIssue(n)]);
    const write = io.write.bind(io);
    io.write = (op) => (op.argv[1] === 'pr' ? void logs.push(`(pr write) ${op.description}`) : write(op));
    const ctx = context(io, answer);
    ctx.seats.reviewer = { engine: 'fixture2', model: review };
    ctx.log = (line: string) => logs.push(line);
    const { resumeStranded } = await import('./resume.ts');
    logs.push(`(probe) before the resume, the lane's lock is [${lockState(dir)}], a dead run's`);
    // The pull request reads as ready, so the resume goes on to a review in the lane.
    const spy = watch(dir, timeline, 'false');
    try {
      await resumeStranded(
        ctx,
        [
          {
            issue: { number: n, title: 't', createdAt: '2026-09-01T00:00:00Z', labels: [] },
            cwd: dir,
            result: { issue: n, verdict: 'fixed', reason: 'done', pr: 90000 + n, branch },
          },
        ] as never,
        1,
        3,
      );
    } finally {
      spy.mockRestore();
    }
    report(`resumeStranded, lane ${kept ? 'kept' : 'retired'}`, ctx.runId, '(resumeStranded returns nothing)', seen, timeline, logs, dir);
  }, 60_000);
});
