// Asks the checkout's validateConfirmation about a size rejection in each mode.
// Start it from the root of a checkout: bun <path>/validator-probe.ts
import { join } from 'node:path';

const { validateConfirmation } = await import(
  join(process.cwd(), 'skills/carve-github-issue/lib/carve.ts')
);
const rows: [string, boolean, string, string][] = [];
for (const mode of ['carve', 'revisit'])
  for (const finding of ['size-mismatch', 'gap', 'cover'])
    for (const agree of [false, true])
      for (const seam of ['agree', 'higher-available']) rows.push([mode, agree, finding, seam]);
let accepted = 0;
for (const [mode, agree, finding, seam] of rows) {
  const answer = {
    issue: 10,
    mode,
    agree,
    finding,
    seam,
    seamCase: seam === 'agree' ? '' : 'tier is admissible here',
    reason: '[t] posts: proposed 2 points; independently sized at 3 points including proof.',
  };
  const out = validateConfirmation(answer, mode);
  if (out.ok) accepted++;
  console.log(
    `${mode} | agree ${agree} | ${finding} | seam ${seam} | ${out.ok ? 'returned ok' : `returned faults: ${out.faults.join('; ').replace(/ is not one of .* in /, ' is not a finding in ')}`}`,
  );
}
console.log(`${accepted} of ${rows.length} accepted`);
