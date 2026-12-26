import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { refillingPool } from './pool.ts';
import { beginStop, resetStop } from './shell.ts';

afterEach(() => resetStop());

const tick = (ms = 1) => new Promise((resolve) => setTimeout(resolve, ms));

describe('refillingPool', () => {
  it('works an item a settle made eligible, in the same pool', async () => {
    const worked: string[] = [];
    let unblocked = false;
    let handed = false;
    await refillingPool(
      ['A'],
      2,
      async (item) => {
        await tick();
        worked.push(item);
        if (item === 'A') unblocked = true;
      },
      async () => {
        if (!unblocked || handed) return [];
        handed = true;
        return ['B'];
      },
    );
    expect(worked).toEqual(['A', 'B']);
  });

  it('works a chain that frees one item at a time, then ends', async () => {
    const worked: number[] = [];
    let freed = 1;
    await refillingPool(
      [1],
      2,
      async (n) => {
        await tick();
        worked.push(n);
        freed = n + 1;
      },
      async () => (freed <= 5 && !worked.includes(freed) ? [freed] : []),
    );
    expect(worked).toEqual([1, 2, 3, 4, 5]);
  });

  it('never runs more items at once than its size, refills included', async () => {
    let active = 0;
    let most = 0;
    let handed = 0;
    await refillingPool(
      [1, 2, 3],
      2,
      async () => {
        active++;
        most = Math.max(most, active);
        await tick(3);
        active--;
      },
      async () => (handed++ < 3 ? [10 + handed, 20 + handed] : []),
    );
    expect(most).toBe(2);
  });

  it('asks once more when idle, so the last settle is never missed', async () => {
    const asks: number[] = [];
    let worked = 0;
    await refillingPool(
      [1],
      1,
      async () => {
        worked++;
        await tick();
      },
      async () => {
        asks.push(worked);
        return [];
      },
    );
    // Once after the settle, once more as the idle check.
    expect(asks).toEqual([1, 1]);
  });

  it('starts nothing and asks for nothing once the run is stopping, and waits for items in flight', async () => {
    const worked: number[] = [];
    let asks = 0;
    // Each start yields to a stop first, so 1 stops the run only once 2 is in flight.
    const second = Promise.withResolvers<void>();
    await refillingPool(
      [1, 2, 3],
      2,
      async (n) => {
        if (n === 2) second.resolve();
        if (n === 1) {
          await second.promise;
          beginStop();
        }
        await tick(3);
        worked.push(n);
      },
      async () => {
        asks++;
        return [99];
      },
    );
    // 1 and 2 were already in flight when 1 stopped the run; 3 never started; nothing was asked.
    expect(worked.sort()).toEqual([1, 2]);
    expect(asks).toBe(0);
  });

  it('starts nothing a refill returned if the run began stopping while the refill was running', async () => {
    const worked: number[] = [];
    await refillingPool(
      [1],
      2,
      async (n) => {
        worked.push(n);
      },
      async () => {
        await tick();
        beginStop();
        return [2, 3];
      },
    );
    expect(worked).toEqual([1]);
  });

  it('treats a refill that throws as an empty answer and still ends', async () => {
    const worked: number[] = [];
    await refillingPool(
      [1],
      1,
      async (n) => {
        worked.push(n);
      },
      async () => {
        throw new Error('tracker unreachable');
      },
    );
    expect(worked).toEqual([1]);
  });

  it('works nothing and asks once when it starts empty', async () => {
    let asks = 0;
    await refillingPool<number>(
      [],
      2,
      async () => {},
      async () => {
        asks++;
        return [];
      },
    );
    expect(asks).toBe(1);
  });
});

describe('refillingPool with an opening', () => {
  it('starts the items while the opening runs, and works its answer when it arrives', async () => {
    const events: string[] = [];
    const opening = Promise.withResolvers<string[]>();
    const asked = Promise.withResolvers<void>();
    // A and B are held until the opening has been asked, so no timer decides the order.
    const held = Promise.withResolvers<void>();
    const bothDone = Promise.withResolvers<void>();
    const done = refillingPool(
      ['A', 'B'],
      2,
      async (item) => {
        events.push(`start ${item}`);
        await held.promise;
        events.push(`done ${item}`);
        if (item === 'B') bothDone.resolve();
      },
      async () => [],
      String,
      () => {
        events.push('opening asked');
        asked.resolve();
        return opening.promise;
      },
    );
    await asked.promise;
    held.resolve();
    await bothDone.promise;
    // Both items ran to the end beside an opening that has not answered, and the pool is still open.
    expect(events).toEqual(['start A', 'start B', 'opening asked', 'done A', 'done B']);
    opening.resolve(['C']);
    await done;
    expect(events.slice(5)).toEqual(['start C', 'done C']);
  });

  it('does not end while the opening runs, even with nothing to work', async () => {
    const worked: string[] = [];
    const opening = Promise.withResolvers<string[]>();
    let ended = false;
    const done = refillingPool<string>(
      [],
      2,
      async (item) => {
        worked.push(item);
      },
      async () => [],
      String,
      () => opening.promise,
    ).then(() => {
      ended = true;
    });
    await tick(10);
    expect(ended).toBe(false);
    opening.resolve(['A']);
    await done;
    expect(worked).toEqual(['A']);
  });

  it('asks for no refill while the opening runs, and for one after it when an item settled meanwhile', async () => {
    const asks: string[] = [];
    const worked: string[] = [];
    const opening = Promise.withResolvers<string[]>();
    const allWorked = Promise.withResolvers<void>();
    let answered = false;
    const done = refillingPool(
      ['A', 'B', 'C'],
      1,
      async (item) => {
        await tick();
        worked.push(item);
        if (item === 'C') allWorked.resolve();
      },
      async () => {
        asks.push(`${answered ? 'after' : 'during'} the opening, ${worked.length} worked`);
        return [];
      },
      String,
      () => opening.promise,
    );
    await allWorked.promise;
    await tick(5);
    // Three settles, each of which would have asked; the queue still drained behind them.
    expect(worked).toEqual(['A', 'B', 'C']);
    expect(asks).toEqual([]);
    answered = true;
    opening.resolve([]);
    await done;
    // One for the settles the opening covered, then the idle check.
    expect(asks).toEqual(['after the opening, 3 worked', 'after the opening, 3 worked']);
  });

  it("starts the opening's answer before the refill a settle is owed", async () => {
    const events: string[] = [];
    const opening = Promise.withResolvers<string[]>();
    const settled = Promise.withResolvers<void>();
    const done = refillingPool(
      ['A'],
      2,
      async (item) => {
        events.push(`start ${item}`);
        await tick();
        if (item === 'A') settled.resolve();
      },
      async () => {
        events.push('refill');
        await tick(5);
        return [];
      },
      String,
      () => opening.promise,
    );
    await settled.promise;
    await tick(5);
    opening.resolve(['B']);
    await done;
    expect(events.slice(0, 3)).toEqual(['start A', 'start B', 'refill']);
  });

  it('asks only the idle check after an opening no item settled beside', async () => {
    let asks = 0;
    const worked: string[] = [];
    await refillingPool<string>(
      [],
      2,
      async (item) => {
        worked.push(item);
      },
      async () => {
        asks++;
        return [];
      },
      String,
      async () => ['A'],
    );
    // One after A settles, one as the idle check; none on the opening's account.
    expect(worked).toEqual(['A']);
    expect(asks).toBe(2);
  });

  it('never runs more items at once than its size, the opening and its answer included', async () => {
    let active = 0;
    let most = 0;
    // The first item waits for a second beside it, so the count reaches the size on any timing.
    const paired = Promise.withResolvers<void>();
    await refillingPool(
      [1, 2, 3],
      2,
      async () => {
        active++;
        most = Math.max(most, active);
        if (active === 2) paired.resolve();
        await paired.promise;
        await tick(3);
        active--;
      },
      async () => [],
      String,
      async () => {
        await tick(4);
        return [4, 5, 6];
      },
    );
    expect(most).toBe(2);
  });

  it('treats an opening that throws as an empty answer, and goes on to the refill', async () => {
    const worked: number[] = [];
    let handed = false;
    const said = spyOn(console, 'error').mockImplementation(() => {});
    await refillingPool(
      [1],
      1,
      async (n) => {
        worked.push(n);
      },
      async () => {
        if (handed) return [];
        handed = true;
        return [2];
      },
      String,
      async () => {
        throw new Error('tracker unreachable');
      },
    );
    const reported = said.mock.calls.map(([line]) => line);
    said.mockRestore();
    expect(worked).toEqual([1, 2]);
    // Reported as the opening's, not as a refill's.
    expect(reported).toEqual(['\nopening threw: tracker unreachable']);
  });

  it('starts nothing the opening returned if the run began stopping while it ran, and asks for nothing after', async () => {
    const worked: number[] = [];
    let asks = 0;
    await refillingPool(
      [1],
      2,
      async (n) => {
        worked.push(n);
      },
      async () => {
        asks++;
        return [9];
      },
      String,
      async () => {
        await tick(5);
        beginStop();
        return [2, 3];
      },
    );
    expect(worked).toEqual([1]);
    expect(asks).toBe(0);
  });

  it('does not ask a stopping run for its opening', async () => {
    let asked = false;
    beginStop();
    await refillingPool<number>(
      [],
      2,
      async () => {},
      async () => [],
      String,
      async () => {
        asked = true;
        return [1];
      },
    );
    expect(asked).toBe(false);
  });
});
