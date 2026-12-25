/**
 * Compares two outputs of `history-replay.ts`, one per commit of `staleness.ts`:
 * `bun <this file> <output at the base> <output at the head>`. Reads the two files and nothing else.
 */
import { readFileSync } from 'node:fs';

function parse(file: string): Map<string, string[]> {
  const events = new Map<string, string[]>();
  for (const row of readFileSync(file, 'utf8').split('\n')) {
    const header = /^([0-9a-f]{12}) lane /.exec(row);
    const entry = /^([0-9a-f]{12}) {3}(.+)$/.exec(row);
    if (header) events.set(header[1], []);
    else if (entry) events.get(entry[1])?.push(entry[2]);
  }
  return events;
}
const [baseFile, headFile] = process.argv.slice(2);
const base = parse(baseFile);
const head = parse(headFile);
let same = 0;
let lost = 0;
let grew = 0;
let flipped = 0;
let added = 0;
const kinds = { test: 0, other: 0 };
for (const [event, was] of base) {
  const now = head.get(event);
  if (!now) throw new Error(`${event} is missing from the second output`);
  const missing = was.filter((file) => !now.includes(file));
  const extra = now.filter((file) => !was.includes(file));
  if (missing.length > 0) {
    lost++;
    console.log(`${event} the head no longer names: ${missing.join(', ')}`);
  }
  if (extra.length === 0 && missing.length === 0) same++;
  if (extra.length > 0) {
    grew++;
    added += extra.length;
    if (was.length === 0) flipped++;
    for (const file of extra) kinds[file.endsWith('.test.ts') ? 'test' : 'other']++;
    console.log(`${event} ${was.length === 0 ? 'nothing stale' : `${was.length} stale`} at the base commit; the head adds ${extra.length}: ${extra.join(', ')}`);
  }
}
console.log('');
console.log(`catch-ups in both outputs: ${base.size} and ${head.size}`);
console.log(`same answer at both commits: ${same}`);
console.log(`the head names every file the base commit named, and more: ${grew} (files added: ${added}; ${kinds.test} are test files, ${kinds.other} are not)`);
console.log(`of those, nothing stale at the base commit and something stale at the head: ${flipped}`);
console.log(`a file the base commit named that the head does not: ${lost}`);
