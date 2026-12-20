// No signal: checks what refillingPool must keep. For each pool size, 12 queued items plus three
// refill answers ([13,14], [15], [16,17,18]) and work of varied length. Measures the most workers
// in flight at once, the most refills in flight at once, how often each item ran, and whether the
// last thing the pool did was an ask, made with nothing in flight, that came back empty.
// Usage: bun invariants.ts <repo-root>
import { join } from 'node:path';

const root = process.argv[2] as string;
const { refillingPool } = await import(join(root, 'skills', 'fix-github-issue', 'lib', 'pool.ts'));

const rows = [];
for (const size of [1, 2, 3, 5, 20]) {
  for (let round = 0; round < 20; round++) {
    const answers = [[13, 14], [15], [16, 17, 18]];
    const ran = new Map<number, number>();
    let active = 0;
    let mostActive = 0;
    let refilling = 0;
    let mostRefilling = 0;
    let asks = 0;
    let last = '';
    let idleEmptyAsk = false;
    await refillingPool(
      Array.from({ length: 12 }, (_, i) => i + 1),
      size,
      async (n: number) => {
        active++;
        mostActive = Math.max(mostActive, active);
        ran.set(n, (ran.get(n) ?? 0) + 1);
        await Bun.sleep(1 + ((n * 7 + round) % 9));
        active--;
        last = 'done';
      },
      async () => {
        asks++;
        refilling++;
        mostRefilling = Math.max(mostRefilling, refilling);
        const idle = active === 0;
        await Bun.sleep(2);
        refilling--;
        // After the third settle, hand out the answers one ask at a time.
        const answer = asks >= 3 ? (answers.shift() ?? []) : [];
        last = 'ask';
        idleEmptyAsk = idle && answer.length === 0;
        return answer;
      },
    );
    rows.push({
      size,
      mostActive,
      mostRefilling,
      items: ran.size,
      everyItemOnce: ran.size === 18 && [...ran.values()].every((c) => c === 1),
      asks,
      endedOnIdleEmptyAsk: last === 'ask' && idleEmptyAsk,
    });
  }
}
for (const size of [1, 2, 3, 5, 20]) {
  const of = rows.filter((r) => r.size === size);
  console.log(
    JSON.stringify({
      size,
      rounds: of.length,
      mostInFlight: Math.max(...of.map((r) => r.mostActive)),
      mostRefillsAtOnce: Math.max(...of.map((r) => r.mostRefilling)),
      everyItemRanOnce: of.every((r) => r.everyItemOnce),
      endedOnIdleEmptyAsk: of.every((r) => r.endedOnIdleEmptyAsk),
      asks: [...new Set(of.map((r) => r.asks))].sort((a, b) => a - b),
    }),
  );
}
