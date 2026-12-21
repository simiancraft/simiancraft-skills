/**
 * gate-agreement.ts: run from the root of a checkout, `bun <this file>`.
 *
 * For every combination of size labels, `loop/work-whole`, and ceiling below, asks two functions
 * the same question and compares the answers:
 *   - `landBlocker` (skills/fix-github-issue/lib/land.ts), given a boundary park with those labels;
 *   - `refusal` (skills/carve-github-issue/lib/claims.ts), the live gate's rule, given the same
 *     issue after the park is lifted, at the ceiling `redriveIssue` hands the gate
 *     (`ceilingFor(labels, points, ceiling)`, skills/fix-github-issue/lib/pipeline.ts).
 * They agree when both pass, or when both refuse and the land's words open with the gate's.
 * Where the land refuses, its hint is tried too: both must pass at `--max-points <the size>`.
 * Imports only from the checkout; reads no network and writes nothing.
 */
import { join } from 'node:path';

const at = (file: string) => join(process.cwd(), file);
const { landBlocker } = await import(at('skills/fix-github-issue/lib/land.ts'));
const { refusal } = await import(at('skills/carve-github-issue/lib/claims.ts'));
const { ceilingFor } = await import(at('skills/fix-github-issue/lib/labels.ts'));
const { pointsOf } = await import(at('skills/carve-github-issue/lib/tree.ts'));

const BOUNDARY = 'autoMerge is code-only and the change touches code, stored-string';
const PARKED_AT = '2026-12-02T09:00:05Z';
const note = [{ body: `<!-- loop-note -->\n${BOUNDARY}`, createdAt: '2026-12-02T09:00:00Z' }];

const SIZES: string[][] = [
  [],
  ['size: 1'],
  ['size: 2'],
  ['size: 3'],
  ['size: 5'],
  ['size: 8'],
  ['size: 13'],
  ['size:3'],
  ['size: 1', 'size: 3'],
  ['size: 5', 'size: 2'],
  ['size: large'],
];
const CEILINGS = [1, 2, 3, 5, 8];

/** The live gate's answer for an open leaf with these labels, no parent, no blocker, no record. */
function gate(labels: string[], ceiling: number): string | null {
  const points = pointsOf(labels.map((name) => ({ name })));
  const tree = {
    issue: { number: 7, state: 'OPEN', labels: labels.map((name) => ({ name })) },
    children: [],
    blockers: [],
    ancestors: [],
    recordBlockers: [],
    record: null,
  };
  return refusal(tree, ceilingFor(labels, points, ceiling));
}

let cases = 0;
let refused = 0;
let disagreements = 0;
let hintFailures = 0;
for (const sizes of SIZES) {
  for (const whole of [false, true]) {
    for (const ceiling of CEILINGS) {
      cases++;
      const labels = [...sizes, ...(whole ? ['loop/work-whole'] : [])];
      const land: string | null = landBlocker(['loop/parked', ...labels], note, PARKED_AT, ceiling);
      const live = gate(labels, ceiling);
      const agree = live === null ? land === null : land?.startsWith(`${live};`) === true;
      if (!agree) disagreements++;
      let hint = '';
      if (land !== null) {
        refused++;
        const raised = Number(/--max-points (\d+)/.exec(land)?.[1]);
        const ok =
          landBlocker(['loop/parked', ...labels], note, PARKED_AT, raised) === null &&
          gate(labels, raised) === null;
        if (!ok) hintFailures++;
        hint = `  hint --max-points ${raised}: ${ok ? 'both pass' : 'STILL REFUSED'}`;
      }
      console.log(
        `${agree ? 'agree   ' : 'DISAGREE'}  labels ${JSON.stringify(labels)} ceiling ${ceiling}  land: ${land === null ? 'passes' : JSON.stringify(land)}  gate: ${live === null ? 'passes' : JSON.stringify(live)}${hint}`,
      );
    }
  }
}
console.log('');
console.log(
  `${cases} cases, ${refused} refused by the land, ${disagreements} disagreements, ${hintFailures} hints that did not pass`,
);
process.exit(disagreements === 0 && hintFailures === 0 ? 0 : 1);
