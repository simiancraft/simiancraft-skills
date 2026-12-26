// live-state.ts <closed issue> <closed, not planned issue> <open issue>
// Run from a checkout's root. Asks the checkout's own production tracker (`trackerIo` with no
// injected tracker, which is `ghIo`) for each issue of simiancraft/simiancraft-skills and prints the
// state it answers and what the change's test (`?.state === 'CLOSED'`) makes of it. Reads only:
// every gh command line the read started is listed.
import { resolve } from 'node:path';

const { trackerIo } = await import(resolve(process.cwd(), 'skills/carve-github-issue/lib/claims.ts'));
const calls: string[] = [];
const original = Bun.spawnSync;
// biome-ignore lint/suspicious/noExplicitAny: a recorder around the spawn the tracker uses
(Bun as any).spawnSync = (args: string[], opts: unknown) => {
  if (args[0] === 'gh') {
    const line = args.join(' ');
    calls.push(line.length > 110 ? `${line.slice(0, 110)} ...` : line);
  }
  // biome-ignore lint/suspicious/noExplicitAny: passed through as given
  return original(args as any, opts as any);
};
const ctx = {
  project: { repo: 'simiancraft/simiancraft-skills' },
  repoRoot: process.cwd(),
  botLogin: 'nobody',
  dryRun: false,
  log: () => {},
};
for (const n of process.argv.slice(2).map(Number)) {
  calls.length = 0;
  const node = trackerIo(ctx).view(n);
  console.log(
    `#${n}: view().state = ${JSON.stringify(node?.state)}, stateReason = ${JSON.stringify(node?.stateReason)}; state === 'CLOSED' is ${node?.state === 'CLOSED'}`,
  );
  for (const c of calls) console.log(`    read: ${c.replace(/\s+/g, ' ')}`);
}
