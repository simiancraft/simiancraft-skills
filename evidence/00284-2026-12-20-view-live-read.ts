// view-live-read.ts <owner/repo> <a number that is no issue> <an issue number>
//
// Run from the root of a checkout. Calls the checkout's own production tracker read,
// `ghIo(ctx).view`, against the real API with the real `gh` and the session's own credentials:
// once for a number that is no issue, once for an issue that exists. Read-only: `gh issue view`,
// `gh api .../comments`, and, for an issue with blockers, one `gh api graphql` read. Prints each
// command the checkout's `sh` ran (through a recording `Bun.spawnSync`), and the shape of the
// answer, never its text.
import { resolve } from 'node:path';

const root = process.cwd();
const tree = await import(resolve(root, 'skills/carve-github-issue/lib/tree.ts'));
const [repo, missing, present] = process.argv.slice(2);
const ctx = {
  repoRoot: root,
  project: { repo, baseBranch: 'main', remote: 'origin' },
  botLogin: 'nobody',
  runId: 'probe-run',
  dryRun: false,
  dryRunLog: [],
  log: (message: string) => console.log(`  log: ${message.trim()}`),
};
const real = Bun.spawnSync.bind(Bun);
// biome-ignore lint/suspicious/noExplicitAny: a pass-through that records the argv.
(Bun as any).spawnSync = (argv: string[], options: unknown) => {
  // biome-ignore lint/suspicious/noExplicitAny: as above.
  const proc = (real as any)(argv, options);
  const shown = argv.map((word) => (word.startsWith('query=') ? 'query=<query>' : word)).join(' ');
  console.log(`  ran: ${shown}`);
  console.log(`       exit ${proc.exitCode}; stderr: ${proc.stderr.toString().trim().split('\n').join(' | ') || '(none)'}`);
  return proc;
};
console.log(`view-live-read against ${repo}`);
for (const n of [Number(missing), Number(present)]) {
  console.log(`view(${n}):`);
  try {
    const node = tree.ghIo(ctx).view(n);
    console.log(
      node === null
        ? '  returned null (a deleted or missing issue)'
        : `  returned a node: number ${node.number}, state ${node.state}, ${node.comments.length} comment(s), ${node.subIssues.length} sub-issue(s)`,
    );
  } catch (error) {
    console.log(`  THREW ${(error as Error).constructor.name}: ${(error as Error).message.split('\n').join(' | ')}`);
  }
}
