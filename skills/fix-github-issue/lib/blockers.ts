import type { Context } from './context.ts';
import { apiWaiting, RateLimitWaitExhausted, RunStopping, sh } from './shell.ts';

export type Blocker = { number: number; state: string; stateReason?: string | null; url?: string };

type Blocked = { blockedBy?: { nodes: Blocker[] } | Blocker[] };

/**
 * The reads an enrichment makes, one per batch of a hundred distinct blockers, and what each
 * answer is applied to. Shared by the synchronous enrichment and the one that waits, so both ask
 * the same queries in the same order.
 */
function reasonReads(ctx: Context, issues: Blocked[]) {
  const [owner, name] = ctx.project.repo.split('/');
  const local = (b: Blocker) =>
    b.url === undefined || b.url.toLowerCase().includes(`/${owner}/${name}/issues/`.toLowerCase());
  const blockers = issues.flatMap((issue) => {
    if (Array.isArray(issue.blockedBy)) issue.blockedBy = { nodes: issue.blockedBy };
    return issue.blockedBy?.nodes ?? [];
  });
  const numbers = [
    ...new Set(
      blockers.filter((b) => b.stateReason === undefined && local(b)).map((b) => b.number),
    ),
  ];
  const batches: number[][] = [];
  for (let start = 0; start < numbers.length; start += 100)
    batches.push(numbers.slice(start, start + 100));
  return {
    batches,
    /** The arguments after `gh api graphql` that ask for one batch. */
    args(batch: number[]): string[] {
      const fields = batch
        .map((n) => `i${n}: issue(number: ${n}) { number state stateReason }`)
        .join('\n');
      const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`;
      return ['-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`];
    },
    /** Writes what one answer resolved onto the blockers. */
    apply(answer: string): void {
      const result = JSON.parse(answer) as {
        data?: { repository: Record<string, Blocker | null> | null };
      };
      const repository = result.data?.repository;
      if (!repository) return;
      for (const blocker of blockers) {
        if (!local(blocker)) continue;
        const resolved = repository[`i${blocker.number}`];
        if (resolved) Object.assign(blocker, resolved);
      }
    },
    unread(batch: number[], error: unknown): void {
      ctx.log(
        `  could not read blocker state reasons for ${batch.map((n) => `#${n}`).join(', ')}: ${(error as Error).message}`,
      );
    },
  };
}

/**
 * gh omits blocker stateReason; resolve distinct blockers in batches before using them.
 * Only blockers in this repository are looked up by number. One that cannot be resolved keeps an
 * unknown reason, which reads as still blocking and never as closed not planned.
 */
export function enrichBlockers<T extends Blocked>(ctx: Context, issues: T[]): T[] {
  const reads = reasonReads(ctx, issues);
  for (const batch of reads.batches) {
    try {
      reads.apply(sh(ctx, ['gh', 'api', 'graphql', ...reads.args(batch)]));
    } catch (error) {
      reads.unread(batch, error);
    }
  }
  return issues;
}

/**
 * `enrichBlockers`, waiting out a refusal for rate on each batch's read (`apiWaiting`). Still best
 * effort for a read that failed, with two exceptions that say nothing about the blockers and are
 * thrown as they came: a refusal that outlasted every wait, and a stopping run.
 */
export async function enrichBlockersWaiting<T extends Blocked>(
  ctx: Context,
  issues: T[],
): Promise<T[]> {
  const reads = reasonReads(ctx, issues);
  for (const batch of reads.batches) {
    try {
      reads.apply(await apiWaiting(ctx, 'graphql', reads.args(batch)));
    } catch (error) {
      if (error instanceof RateLimitWaitExhausted || error instanceof RunStopping) throw error;
      reads.unread(batch, error);
    }
  }
  return issues;
}
