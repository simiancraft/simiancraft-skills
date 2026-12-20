// Calls reportPreflight from the checkout it is run in, with real, read-only gh reads.
// Run from the checkout root:  bun <this file> [page-size] [owner/repo]
// The page size replaces per_page=100 in the check-suites request, so a head with a handful of
// suites can be read over several real pages; 100 is the request exactly as the code makes it.
const { reportPreflight } = await import(
  `${process.cwd()}/skills/burn-down-github-issues/lib/preflight.ts`
);

const pageSize = process.argv[2] ?? '100';
const repo = process.argv[3] ?? 'simiancraft/simiancraft-skills';
const ctx = {
  project: { repo, baseBranch: 'main' },
  knobs: { requiredChecks: ['Lint, Typecheck, Test'], checks: 'required', idleCheckSuiteApps: ['expo'] },
};
const read = (argv: string[]) => {
  const real = argv.map((arg) => arg.replace('per_page=100', `per_page=${pageSize}`));
  console.log(`read  ${JSON.stringify(real)}`);
  const proc = Bun.spawnSync(real, { stderr: 'pipe' });
  if (proc.exitCode !== 0) {
    console.log(`      (exit ${proc.exitCode}) ${proc.stderr.toString().trim().split('\n')[0]}`);
    throw new Error(proc.stderr.toString());
  }
  const out = proc.stdout.toString().trim();
  for (const line of out.split('\n')) console.log(`      ${line}`);
  return out;
};
reportPreflight(ctx, { read, say: (message: string) => console.log(`say   ${message}`) });
