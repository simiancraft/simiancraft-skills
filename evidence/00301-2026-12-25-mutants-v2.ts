/**
 * A break-it pass over `skills/fix-github-issue/lib/staleness.ts`: one text edit at a time, the
 * file's own tests, then the file put back. An edit no test notices is then run through
 * `consumer-probe.ts`, and the scenes whose answers change are listed.
 *
 * Start it from the root of a scratch checkout, never one that is being proved:
 * `bun <this file> <path to consumer-probe.ts>`.
 *
 * Version 2, for the walk that takes each end of the base's change as a tree of its own: m01 to m24
 * keep the first version's numbers and meanings, rewritten where the text they edit moved; m25 on
 * are edits to what the revision added. The tests run without a type check, and a few edits
 * (m21, m22) would not pass one.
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
    what: 'the prior end is not walked',
    find: "for (const snapshot of [snapshotAt(prior, 'A'), snapshotAt(target, 'D')]) {",
    replace: "for (const snapshot of [snapshotAt(target, 'D')]) {",
  },
  {
    id: 'm03',
    what: 'the incoming end is not walked',
    find: "for (const snapshot of [snapshotAt(prior, 'A'), snapshotAt(target, 'D')]) {",
    replace: "for (const snapshot of [snapshotAt(prior, 'A')]) {",
  },
  {
    id: 'm04',
    what: 'a lane-changed candidate the snapshot does not hold is not counted',
    find: '      ...named.filter((candidate) => laneChanged.has(candidate) && !snapshot.holds(candidate)),\n',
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
    find: '    if (reaches.size > CLOSURE_CAP) return null;\n',
    replace: '',
  },
  {
    id: 'm08',
    what: 'no file a seed imports is walked',
    find: '    for (const next of found) if (!reaches.has(next)) queue.push(next);\n',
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
    find: '    return consumers;\n  } catch {\n    return null;\n  }',
    replace: '    return consumers;\n  } catch {\n    return new Set();\n  }',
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
    what: 'the prior end is read at sinceSha, not at the merge base',
    find: "const prior = sh(ctx, ['git', 'merge-base', sinceSha, target], cwd);",
    replace: 'const prior = sinceSha;',
  },
  {
    id: 'm16',
    what: 'a changed file is read as an untouched one is (disk, then HEAD), not from git at its end',
    find: 'specifiers: (file) => (statuses.has(file) ? at(rev, file) : untouchedSpecifiers(file)),',
    replace: 'specifiers: (file) => untouchedSpecifiers(file),',
  },
  {
    id: 'm17',
    what: 'the consumers found are left out of the answer',
    find: 'changed.filter((file) => closure.has(file) || consumers.has(file))',
    replace: 'changed.filter((file) => closure.has(file))',
  },
  {
    id: 'm18',
    what: 'a lane-changed candidate counts whether or not the snapshot holds it',
    find: 'laneChanged.has(candidate) && !snapshot.holds(candidate)',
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
    what: 'the incoming end holds a file the base deleted',
    find: "snapshotAt(target, 'D')]) {",
    replace: "snapshotAt(target, 'X' as 'D')]) {",
  },
  {
    id: 'm22',
    what: 'the prior end holds a file the base added',
    find: "[snapshotAt(prior, 'A'),",
    replace: "[snapshotAt(prior, 'X' as 'A'),",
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
  // From here on: edits to what the revision added.
  {
    id: 'm25',
    what: 'the two ends are joined into one walk (a changed file is held when either end holds it, with the imports of both)',
    find: "    for (const snapshot of [snapshotAt(prior, 'A'), snapshotAt(target, 'D')]) {\n",
    replace:
      "    const ends = [snapshotAt(prior, 'A'), snapshotAt(target, 'D')];\n" +
      '    const joined: Snapshot = {\n' +
      '      holds: (file) => ends.some((end) => end.holds(file)),\n' +
      '      specifiers: (file) =>\n' +
      '        ends.filter((end) => end.holds(file)).flatMap((end) => end.specifiers(file)),\n' +
      '    };\n' +
      '    for (const snapshot of [joined]) {\n',
  },
  {
    id: 'm26',
    what: 'every entry HEAD tracks is a file, a submodule included (no blob filter)',
    find: "if (tab > 0 && entry.slice(0, tab).split(' ')[1] === 'blob') tracked.add",
    replace: 'if (tab > 0) tracked.add',
  },
  {
    id: 'm27',
    what: 'a file HEAD tracks that is missing from disk is not held',
    find: 'status === undefined ? tracked.has(file) || isFileIn(cwd, file) : status !== absent',
    replace: 'status === undefined ? isFileIn(cwd, file) : status !== absent',
  },
  {
    id: 'm28',
    what: 'a file missing from disk is not read from HEAD (no imports are found in it)',
    find: "const read = isFileIn(cwd, file) ? importSpecifiers(cwd, file) : at('HEAD', file);",
    replace: 'const read = isFileIn(cwd, file) ? importSpecifiers(cwd, file) : [];',
  },
  {
    id: 'm29',
    what: 'an end whose walk could not finish is skipped',
    find: '      if (reaching === null) return null;\n',
    replace: '      if (reaching === null) continue;\n',
  },
  {
    id: 'm30',
    what: 'a seed is walked at an end that does not hold it',
    find: 'const queue = seeds.filter(snapshot.holds);',
    replace: 'const queue = [...seeds];',
  },
  {
    id: 'm31',
    what: 'each end holds exactly the files on disk (the letter and HEAD are not asked)',
    find:
      '      holds: (file) => {\n' +
      '        const status = statuses.get(file);\n' +
      '        return status === undefined ? tracked.has(file) || isFileIn(cwd, file) : status !== absent;\n' +
      '      },\n',
    replace: '      holds: (file) => isFileIn(cwd, file),\n',
  },
  {
    id: 'm32',
    what: 'an untouched file HEAD tracks is read from HEAD even when it is on disk',
    find: "const read = isFileIn(cwd, file) ? importSpecifiers(cwd, file) : at('HEAD', file);",
    replace: "const read = tracked.has(file) ? at('HEAD', file) : importSpecifiers(cwd, file);",
  },
  {
    id: 'm33',
    what: 'the letter is not asked: a changed file is held at both ends',
    find: ': status !== absent;',
    replace: ': true;',
  },
  {
    id: 'm34',
    what: 'an untracked file on disk is not held',
    find: 'status === undefined ? tracked.has(file) || isFileIn(cwd, file) : status !== absent',
    replace: 'status === undefined ? tracked.has(file) : status !== absent',
  },
  {
    id: 'm35',
    what: 'the exported resolver finds a file HEAD or disk does not hold (its predicate answers yes)',
    find: 'return resolveOnEveryPlatform(ctx, (file) => isFileIn(cwd, file), fromFile, specifier);',
    replace: 'return resolveOnEveryPlatform(ctx, () => true, fromFile, specifier);',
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
