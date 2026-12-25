/**
 * A break-it pass over `skills/fix-github-issue/lib/staleness.ts`: one text edit at a time, the
 * file's own tests, then the file put back. An edit no test notices is then run through
 * `consumer-probe.ts`, and the scenes whose answers change are listed.
 *
 * Start it from the root of a scratch checkout, never one that is being proved:
 * `bun <this file> <path to consumer-probe.ts>`.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'skills/fix-github-issue/lib/staleness.ts';
const TEST = 'skills/fix-github-issue/lib/staleness.test.ts';
const probe = process.argv[2];
if (!probe) throw new Error('usage: bun mutants.ts <path to consumer-probe.ts>');

type Edit = { id: string; what: string; find: string; replace: string };
const edits: Edit[] = [
  {
    id: 'm01',
    what: 'a walk that could not finish is read as no consumers',
    find: 'if (consumers === null) return changed;',
    replace: 'if (consumers === null) return changed.filter((file) => closure.has(file));',
  },
  {
    id: 'm02',
    what: 'the prior snapshot of a changed file is not read',
    find: "        ...(status === 'A' ? [] : snapshot(prior, file)),\n",
    replace: '',
  },
  {
    id: 'm03',
    what: 'the incoming snapshot of a changed file is not read',
    find: "        ...(status === 'D' ? [] : snapshot(target, file)),\n",
    replace: '',
  },
  {
    id: 'm04',
    what: 'a lane-changed candidate absent from the tree is not counted',
    find: '        ...named.filter((candidate) => laneChanged.has(candidate) && !isFileIn(cwd, candidate)),\n',
    replace: '',
  },
  {
    id: 'm05',
    what: 'the lane-changed set is listed with rename detection',
    find: "new Set(diffPaths(ctx, cwd, ['--no-renames', `${target}...HEAD`]))",
    replace: 'new Set(diffPaths(ctx, cwd, [`${target}...HEAD`]))',
  },
  {
    id: 'm06',
    what: 'release artifacts are seeds too (changed in place of incoming)',
    find: 'reverseConsumers(ctx, cwd, sinceSha, target, incoming, laneChanged)',
    replace: 'reverseConsumers(ctx, cwd, sinceSha, target, changed, laneChanged)',
  },
  {
    id: 'm07',
    what: 'no cap on the files walked',
    find: '      if (reaches.size > CLOSURE_CAP) return null;\n',
    replace: '',
  },
  {
    id: 'm08',
    what: 'no file a seed imports is walked',
    find: '      for (const next of found) if (!reaches.has(next)) queue.push(next);\n',
    replace: '',
  },
  {
    id: 'm09',
    what: 'the cap is one file lower (>= in place of >)',
    find: 'if (reaches.size > CLOSURE_CAP) return null;',
    replace: 'if (reaches.size >= CLOSURE_CAP) return null;',
  },
  {
    id: 'm10',
    what: 'no cap on the number of seeds',
    find: '  if (seeds.length > CLOSURE_CAP) return null;\n',
    replace: '',
  },
  {
    id: 'm11',
    what: 'a failed read is read as no consumers',
    find: '  } catch {\n    return null;\n  }\n\n  // Back from',
    replace: '  } catch {\n    return new Set();\n  }\n\n  // Back from',
  },
  {
    id: 'm12',
    what: 'a lane-changed file does not end its path',
    find: 'laneChanged.has(file) || !isSource(file)',
    replace: '!isSource(file)',
  },
  {
    id: 'm13',
    what: 'a file without a source extension is read for imports',
    find: 'laneChanged.has(file) || !isSource(file)',
    replace: 'laneChanged.has(file)',
  },
  {
    id: 'm14',
    what: 'only lane-changed files are walked beyond a seed (direct consumers only)',
    find: 'for (const next of found) if (!reaches.has(next)) queue.push(next);',
    replace: 'for (const next of found) if (!reaches.has(next) && laneChanged.has(next)) queue.push(next);',
  },
  {
    id: 'm15',
    what: 'the prior snapshot is read at sinceSha, not at the merge base',
    find: "const prior = sh(ctx, ['git', 'merge-base', sinceSha, target], cwd);",
    replace: 'const prior = sinceSha;',
  },
  {
    id: 'm16',
    what: 'a changed file is read from the working tree, not from its two snapshots',
    find: 'if (status === undefined) return importSpecifiers(cwd, file);',
    replace: 'if (status !== null) return importSpecifiers(cwd, file);',
  },
  {
    id: 'm17',
    what: 'the consumers found are left out of the answer',
    find: 'changed.filter((file) => closure.has(file) || consumers.has(file))',
    replace: 'changed.filter((file) => closure.has(file))',
  },
  {
    id: 'm18',
    what: 'a lane-changed candidate counts whether or not it is on disk',
    find: 'laneChanged.has(candidate) && !isFileIn(cwd, candidate)',
    replace: 'laneChanged.has(candidate)',
  },
  {
    id: 'm19',
    what: "the base's statuses are listed with rename detection",
    find: "['git', 'diff', '--name-status', '-z', '--no-renames', range]",
    replace: "['git', 'diff', '--name-status', '-z', range]",
  },
  {
    id: 'm20',
    what: 'the walk back from the lane stops after one step',
    find: '    frontier.push(...(consumersOf.get(file) ?? []));\n',
    replace: '    if (laneChanged.has(file)) frontier.push(...(consumersOf.get(file) ?? []));\n',
  },
  {
    id: 'm21',
    what: 'a file the base deleted is read at the incoming commit all the same',
    find: "...(status === 'D' ? [] : snapshot(target, file)),",
    replace: '...snapshot(target, file),',
  },
  {
    id: 'm22',
    what: 'a file the base added is read at the prior commit all the same',
    find: "...(status === 'A' ? [] : snapshot(prior, file)),",
    replace: '...snapshot(prior, file),',
  },
  {
    id: 'm23',
    what: 'no early answer when the lane changed nothing',
    find: 'if (seeds.length === 0 || laneChanged.size === 0) return new Set();',
    replace: 'if (seeds.length === 0) return new Set();',
  },
  {
    id: 'm24',
    what: 'seeds are every incoming file, with or without a source extension',
    find: 'const seeds = incoming.filter(isSource);',
    replace: 'const seeds = incoming;',
  },
];

const original = readFileSync(FILE, 'utf8');
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const env = { ...process.env, NO_COLOR: '1' };

function tests(): { failed: string[]; outcome: string } {
  const run = Bun.spawnSync(['timeout', '-s', 'KILL', '180', 'bun', 'test', TEST], {
    stdout: 'pipe',
    stderr: 'pipe',
    env,
  });
  const text = `${run.stdout.toString()}\n${run.stderr.toString()}`;
  const failed = [
    ...new Set(
      text
        .split('\n')
        .filter((line) => line.startsWith('(fail)'))
        .map((line) => line.replace(/ \[[0-9.]+m?s\]$/, '').replace(/^\(fail\) /, '')),
    ),
  ];
  const totals = /(\d+) pass\n\s*(\d+) fail/.exec(text);
  const outcome = totals ? `${totals[1]} pass, ${totals[2]} fail` : `no totals (exit ${run.exitCode})`;
  return { failed, outcome };
}
function probeLines(): string[] {
  const run = Bun.spawnSync(['bun', probe], { stdout: 'pipe', stderr: 'pipe', env });
  return run.stdout.toString().trim().split('\n');
}

console.log(`file: ${FILE}`);
console.log(`sha256 before: ${sha(original)}`);
const clean = tests();
console.log(`unedited: ${clean.outcome}`);
const reference = probeLines();
console.log(`probe scenes on the unedited file: ${reference[0]}`);
console.log('');

let noticed = 0;
const unnoticed: string[] = [];
try {
  for (const edit of edits) {
    const count = original.split(edit.find).length - 1;
    if (count !== 1) throw new Error(`${edit.id}: the text to replace occurs ${count} times`);
    writeFileSync(FILE, original.replace(edit.find, edit.replace));
    const { failed, outcome } = tests();
    console.log(`${edit.id} ${edit.what}`);
    console.log(`${edit.id}   tests: ${outcome}`);
    for (const name of failed) console.log(`${edit.id}   failed: ${name}`);
    if (failed.length > 0 || !/, 0 fail$/.test(outcome)) {
      noticed++;
    } else {
      unnoticed.push(edit.id);
      const now = probeLines();
      const differing = new Set<string>();
      const length = Math.max(now.length, reference.length);
      for (let at = 0; at < length; at++) {
        if (now[at] !== reference[at]) differing.add((now[at] ?? reference[at]).slice(0, 2));
      }
      console.log(
        `${edit.id}   no test failed; probe scenes whose answer changes: ${differing.size === 0 ? 'none' : [...differing].join(', ')}`,
      );
      for (let at = 0; at < length; at++) {
        if (now[at] !== reference[at]) console.log(`${edit.id}     now: ${now[at] ?? '(no line)'}`);
      }
    }
    writeFileSync(FILE, original);
  }
} finally {
  writeFileSync(FILE, original);
}
console.log('');
console.log(`edits: ${edits.length}; a test failed for ${noticed}; no test failed for ${unnoticed.length} (${unnoticed.join(', ') || 'none'})`);
console.log(`sha256 after:  ${sha(readFileSync(FILE, 'utf8'))}`);
