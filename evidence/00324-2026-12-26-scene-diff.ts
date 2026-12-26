// scene-diff.ts <probe output A> <probe output B> [name of A] [name of B]
//
// Compares two outputs of tracker-probe.ts scene by scene: for every scene whose result, counted
// clock, or request list differs, prints the scene's title and both results. Ends with the count
// and B's closing tally lines.
import { readFileSync } from 'node:fs';

type Scene = { title: string; result: string; clock: string; requests: string };
function scenes(path: string): { map: Map<string, Scene>; tally: string[] } {
  const map = new Map<string, Scene>();
  const lines = readFileSync(path, 'utf8').split('\n');
  let id = '';
  for (const line of lines) {
    const head = /^([SWXYF]\d+[abc]?)\. (.*)$/.exec(line);
    if (head) {
      id = head[1];
      map.set(id, { title: head[2], result: '', clock: '', requests: '' });
      continue;
    }
    const scene = map.get(id);
    if (!scene) continue;
    if (/^ {4}(returned|THREW) /.test(line)) scene.result = line.trim();
    else if (line.startsWith('    counted clock:')) scene.clock = line.trim().split(';')[0];
    else if (line.startsWith('    requests (')) scene.requests = line.trim();
  }
  const tally = lines.filter((line) => /scenes that held|^scenes:|probe exit/.test(line));
  return { map, tally };
}
const cut = (text: string) => (text.length > 150 ? `${text.slice(0, 150)}...` : text);
const [a, b] = process.argv.slice(2, 4).map(scenes);
const [nameA = 'unedited', nameB = 'edited'] = process.argv.slice(4);
const width = Math.max(nameA.length, nameB.length) + 1;
let differing = 0;
for (const [id, scene] of a.map) {
  const other = b.map.get(id);
  if (other && other.result === scene.result && other.clock === scene.clock && other.requests === scene.requests) continue;
  differing += 1;
  console.log(`${id}. ${scene.title}`);
  console.log(`    ${`${nameA}:`.padEnd(width)} ${cut(scene.result)} (${scene.clock})`);
  console.log(`    ${`${nameB}:`.padEnd(width)} ${other ? `${cut(other.result)} (${other.clock})` : 'the scene did not run'}`);
  if (other && other.requests !== scene.requests) console.log(`    ${nameB} ${cut(other.requests)}`);
}
console.log(`scenes that differ: ${differing} of ${a.map.size}`);
for (const line of b.tally) console.log(`${nameB}: ${line}`);
