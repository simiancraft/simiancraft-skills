import { isStopping, RunStopping, yieldToStop } from './shell.ts';

/**
 * The worker pool: bounded concurrency over a list, where one slow item does not hold up the rest.
 */

/**
 * Runs `work` over `items` with at most `size` in flight, each lane pulling the next item as its
 * own finishes so one slow item does not hold up the rest. A thrown item does not stop the pool;
 * a stopping run does, since it starts nothing new, and an item the stop unwound is not an error.
 */
export async function pool<T>(
  items: T[],
  size: number,
  work: (item: T) => Promise<void>,
  label: (item: T) => string = (item) => String(item),
): Promise<void> {
  const queue = [...items];
  const lanes = Array.from({ length: Math.max(1, Math.min(size, queue.length)) }, async () => {
    for (;;) {
      if (isStopping()) return;
      const item = queue.shift();
      if (!item) return;
      try {
        await work(item);
      } catch (error) {
        if (error instanceof RunStopping) return;
        console.error(`\n${label(item)} threw: ${(error as Error).message}`);
      }
    }
  });
  await Promise.all(lanes);
}

/**
 * `pool` for work that grows while it runs. After each item settles, and once more when nothing is
 * queued or in flight, `refill` is asked for items that became eligible meanwhile; its answer joins
 * the queue. Refills run one at a time, so two items settling together cannot both admit the same
 * new item, and the caller's refill is the place that decides an item is new. The pool ends when
 * nothing is queued, nothing is in flight, and a refill asked after the last settle returned
 * nothing; a stopping run starts nothing new, asks for nothing, and ends when its items in flight
 * have settled. A signal that arrived during synchronous reads is not yet heard when they return, so
 * each start and each refill yields to it first. A refill that throws is reported and counts as an
 * empty answer.
 *
 * `opening` is a first refill that is not owed to a settle: it is asked once, as soon as the first
 * items have started, and runs beside them, taking no place among the `size`. Refills still run one
 * at a time, so while it runs a settle asks for nothing; its answer joins the queue when it arrives,
 * and one refill follows it if an item settled meanwhile. The pool does not end while it runs.
 */
export async function refillingPool<T>(
  items: T[],
  size: number,
  work: (item: T) => Promise<void>,
  refill: () => Promise<T[]>,
  label: (item: T) => string = (item) => String(item),
  opening?: () => Promise<T[]>,
): Promise<void> {
  const queue = [...items];
  const limit = Math.max(1, size);
  const running = new Map<symbol, Promise<symbol>>();
  const start = (item: T) => {
    const token = Symbol(label(item));
    const settled = (async () => {
      try {
        await work(item);
      } catch (error) {
        if (!(error instanceof RunStopping))
          console.error(`\n${label(item)} threw: ${(error as Error).message}`);
      }
      return token;
    })();
    running.set(token, settled);
  };
  const stopHeard = async (before: string): Promise<boolean> => {
    try {
      await yieldToStop(before);
      return false;
    } catch (error) {
      if (!(error instanceof RunStopping)) throw error;
      return true;
    }
  };
  const ask = async (source = refill, name = 'refill'): Promise<T[]> => {
    if (await stopHeard('ask for more work')) return [];
    try {
      return await source();
    } catch (error) {
      if (!(error instanceof RunStopping))
        console.error(`\n${name} threw: ${(error as Error).message}`);
      return [];
    }
  };
  // The opening while it runs: it settles to its own token, its answer set beside it.
  const opened = Symbol('opening');
  let answer: T[] = [];
  let unasked = opening;
  let open: Promise<symbol> | null = null;
  let owed = false;
  for (;;) {
    while (running.size < limit && queue.length > 0 && !(await stopHeard('start the next item')))
      start(queue.shift() as T);
    if (unasked) {
      open = ask(unasked, 'opening').then((more) => {
        answer = more;
        return opened;
      });
      unasked = undefined;
    }
    if (open) {
      const settled = await Promise.race([open, ...running.values()]);
      if (settled !== opened) {
        running.delete(settled);
        owed = true;
        continue;
      }
      open = null;
      queue.push(...answer);
      continue;
    }
    // Asked once the opening's own answer has started, so that answer does not wait on this one.
    if (owed) {
      owed = false;
      queue.push(...(await ask()));
      continue;
    }
    if (running.size > 0) {
      running.delete(await Promise.race(running.values()));
      queue.push(...(await ask()));
      continue;
    }
    if (isStopping()) return;
    if (queue.length > 0) continue;
    const more = await ask();
    if (more.length === 0) return;
    queue.push(...more);
  }
}
