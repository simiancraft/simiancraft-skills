// gap-probe-under-edits.ts: what stop-gap-probe.ts (beside this file) prints once shell.ts carries
// one of three edits from mutants-v2.ts, under the ids they have there: E6 (the stop is not read
// again after the wait, a control that should give the reviewed commit's output), and the two
// edits the tests let through, E3 and E7.
//
//   cd <a clean checkout of the head> && bun <path to this file>
//
// The probe is run unedited first. For each edit the file is rewritten with one replacement (the
// text must occur exactly once), the probe is run, the file is restored, and the probe's closing
// tally is printed with every line that differs from the unedited run. The checkout is left as it
// was found; the last line prints `git status --porcelain` to show it.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const SHELL = 'skills/fix-github-issue/lib/shell.ts';
const AFTER_WAIT = '      if (stopping) throw new RunStopping(NOT_ASKED_AGAIN);\n    }\n  }\n}';
const EDITS = [
  {
    name: 'E6 the stop is not read again after the wait: the reviewed commit',
    find: AFTER_WAIT,
    put: '    }\n  }\n}',
  },
  {
    name: 'E3 stoppableSleep does not check the stop once the wait has ended',
    find: "    await sleep(Math.min(1000, ms - slept));\n  }\n  if (stopping) throw new RunStopping('the run is stopping; no longer waiting');",
    put: '    await sleep(Math.min(1000, ms - slept));\n  }',
  },
  {
    name: 'E7 one more turn is awaited between that read and the ask',
    find: AFTER_WAIT,
    put: '      if (stopping) throw new RunStopping(NOT_ASKED_AGAIN);\n      await Promise.resolve();\n    }\n  }\n}',
  },
];

// The probe, under its own name or with the evidence branch's prefix on it.
const here = dirname(Bun.main);
const probe = join(here, readdirSync(here).find((f) => f.endsWith('stop-gap-probe.ts')) as string);
const run = (): string[] => {
  const proc = Bun.spawnSync(['bun', probe], { stdout: 'pipe', stderr: 'pipe' });
  return `${proc.stdout.toString()}${proc.stderr.toString()}`.trimEnd().split('\n');
};

const path = join(process.cwd(), SHELL);
const original = readFileSync(path, 'utf8');
const unedited = run();
console.log(`unedited: ${unedited.at(-1)}`);
for (const edit of EDITS) {
  const occurrences = original.split(edit.find).length - 1;
  if (occurrences !== 1) {
    console.log(`\nNOT APPLIED (${occurrences} occurrences)  ${edit.name}`);
    process.exitCode = 1;
    continue;
  }
  writeFileSync(path, original.replace(edit.find, edit.put));
  let edited: string[];
  try {
    edited = run();
  } finally {
    writeFileSync(path, original);
  }
  console.log(`\n${edit.name}\n  ${edited.at(-1)}`);
  let heading = '';
  let differing = 0;
  for (let i = 0; i < Math.max(unedited.length, edited.length) - 1; i++) {
    if (unedited[i]?.startsWith('==')) heading = unedited[i];
    if (unedited[i] === edited[i]) continue;
    differing += 1;
    if (heading) console.log(`  ${heading}`);
    heading = '';
    console.log(`    unedited: ${unedited[i]?.trim()}\n    edited:   ${edited[i]?.trim()}`);
  }
  const scenes = unedited.filter((line) => line.startsWith('  ')).length;
  console.log(`  ${differing} of ${scenes} scene lines differ`);
}
const status = Bun.spawnSync(['git', 'status', '--porcelain'], { stdout: 'pipe' });
console.log(`\ngit status --porcelain: ${JSON.stringify(status.stdout.toString())}`);
