/**
 * A mutation pass over the lane binding: one find-and-replace edit at a time, in the checkout given
 * as the argument, each followed by the two test files that hold the change's tests (both are always
 * run, and every failing test is named) and, when both still pass, by the three skill folders whose
 * stages run git in a lane. Every file is put back after its edit.
 *
 *   bun 00304-2026-12-25-mutants-v2.ts <checkout> [slice/slices]
 *
 * Version 2 keeps the 28 edits of the first version under their ids and adds seven: the binding
 * dropped from the `ls-remote` in code.ts and in prove.ts (C01, V01), and five that keep the words
 * `laneGitEnv(ctx.repoRoot, cwd)` in place while not handing its answer to the process (C02, V02,
 * P05) or not asking at all behind the same words (C03, V03), so that a test which only counts
 * those words cannot be what fails.
 *
 * Run it only in a scratch checkout: it edits production files in place while the tests run.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const checkout = resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw new Error('usage: mutants-v2.ts <checkout> [slice/slices]');
const [slice, slices] = (process.argv[3] ?? '1/1').split('/').map(Number);

const LIB = 'skills/fix-github-issue/lib';
const LANE_GIT = `${LIB}/lane-git.ts`;
const SHELL = `${LIB}/shell.ts`;
const PIPELINE = `${LIB}/pipeline.ts`;
const LANE = `${LIB}/lane.ts`;
const CODE = 'skills/code-github-issue/lib/code.ts';
const PROVE = 'skills/prove-github-issue/lib/prove.ts';

const FOCUSED_A = ['bun', 'test', `${LIB}/lane-git.test.ts`];
const FOCUSED_B = ['bun', 'test', `${LIB}/work-lanes.test.ts`];
const WIDER = [
  'bun',
  'test',
  'skills/fix-github-issue',
  'skills/code-github-issue',
  'skills/prove-github-issue',
];
const FOCUSED_LIMIT = 120;
const WIDER_LIMIT = 600;

type Edit = { id: string; file: string; what: string; find: string; replace: string };

const EDITS: Edit[] = [
  {
    id: 'L01',
    file: LANE_GIT,
    what: 'refusal dropped: no registration names the directory',
    find: 'if (named.length === 0)',
    replace: 'if (false)',
  },
  {
    id: 'L02',
    file: LANE_GIT,
    what: 'refusal dropped: two registrations name the directory',
    find: 'if (named.length > 1)',
    replace: 'if (false)',
  },
  {
    id: 'L03',
    file: LANE_GIT,
    what: 'refusal dropped: registered through a link (stored !== worktree)',
    find: 'if (stored !== worktree)',
    replace: 'if (false)',
  },
  {
    id: 'L04',
    file: LANE_GIT,
    what: 'refusal dropped: the admin directory is a link',
    find: 'if (canonicalPath(admin) !== admin)',
    replace: 'if (false)',
  },
  {
    id: 'L05',
    file: LANE_GIT,
    what: 'refusal dropped: commondir leads to another repository or to nothing',
    find: 'if (leadsTo !== commonDir)',
    replace: 'if (false)',
  },
  {
    id: 'L06',
    file: LANE_GIT,
    what: 'the regular-file test on the lane .git dropped (anything lstat can see counts as a file)',
    find: 'isFile = lstatSync(pointer).isFile();',
    replace: 'lstatSync(pointer);\n    isFile = true;',
  },
  {
    id: 'L07',
    file: LANE_GIT,
    what: 'refusal dropped: the lane .git points somewhere other than the registration',
    find: 'if (claims !== admin)',
    replace: 'if (false)',
  },
  {
    id: 'L08',
    file: LANE_GIT,
    what: 'pointer file: the startsWith(prefix) check dropped',
    find: "if (!line.startsWith(prefix) || line.includes('\\n')) return null;",
    replace: "if (line.includes('\\n')) return null;",
  },
  {
    id: 'L09',
    file: LANE_GIT,
    what: "pointer file: the includes('\\n') check dropped (a second line is tolerated)",
    find: "if (!line.startsWith(prefix) || line.includes('\\n')) return null;",
    replace: 'if (!line.startsWith(prefix)) return null;',
  },
  {
    id: 'L10',
    file: LANE_GIT,
    what: 'GIT_DIR not passed',
    find: '    GIT_DIR: binding.gitDir,\n',
    replace: '',
  },
  {
    id: 'L11',
    file: LANE_GIT,
    what: 'GIT_COMMON_DIR not passed',
    find: '    GIT_COMMON_DIR: binding.commonDir,\n',
    replace: '',
  },
  {
    id: 'L12',
    file: LANE_GIT,
    what: 'GIT_WORK_TREE not passed',
    find: '    GIT_WORK_TREE: binding.worktree,\n',
    replace: '',
  },
  {
    id: 'L13',
    file: LANE_GIT,
    what: 'GIT_DIR given the common directory instead of the admin directory',
    find: 'GIT_DIR: binding.gitDir,',
    replace: 'GIT_DIR: binding.commonDir,',
  },
  {
    id: 'L14',
    file: LANE_GIT,
    what: 'the main common directory kept as git printed it, not made canonical',
    find: 'const common = canonicalPath(out);',
    replace: 'const common = out;',
  },
  {
    id: 'L15',
    file: LANE_GIT,
    what: 'the early return for cwd === repoRoot removed (the canonical comparison below remains)',
    find: '  if (cwd === repoRoot) return null;\n',
    replace: '',
  },
  {
    id: 'L16',
    file: LANE_GIT,
    what: 'the canonical main-checkout return removed (only the literal comparison remains)',
    find: '  if (worktree === canonicalPath(repoRoot)) return null;\n',
    replace: '',
  },
  {
    id: 'L17',
    file: LANE_GIT,
    what: 'a pointer file resolved against the process directory, not the directory holding it',
    find: 'canonicalPath(resolve(dirname(file), target))',
    replace: 'canonicalPath(resolve(target))',
  },
  {
    id: 'L18',
    file: LANE_GIT,
    what: 'the process environment not carried into a bound command (only the three variables)',
    find: '    ...process.env,\n',
    replace: '',
  },
  {
    id: 'S01',
    file: SHELL,
    what: 'sh never binds (the environment is always undefined)',
    find: "const env = cmd[0] === 'git' ? laneGitEnv(ctx.repoRoot, cwd) : undefined;",
    replace: 'const env = undefined as Record<string, string | undefined> | undefined;',
  },
  {
    id: 'S02',
    file: SHELL,
    what: 'sh computes the binding (and refuses) but does not hand it to the process',
    find: ", ...(env && { env }) });",
    replace: ' });',
  },
  {
    id: 'S03',
    file: SHELL,
    what: 'sh binds every command but git',
    find: "const env = cmd[0] === 'git' ? laneGitEnv",
    replace: "const env = cmd[0] !== 'git' ? laneGitEnv",
  },
  {
    id: 'P01',
    file: PIPELINE,
    what: 'placeWork: merge-base --is-ancestor spawned without the binding',
    find: '      env: laneGitEnv(ctx.repoRoot, cwd),\n',
    replace: '',
  },
  {
    id: 'P02',
    file: PIPELINE,
    what: 'netChangeId: git diff spawned without the binding',
    find: "const diff = Bun.spawnSync(['git', 'diff', `${baseSha}...${head}`], {\n    cwd,\n    env,\n",
    replace: "const diff = Bun.spawnSync(['git', 'diff', `${baseSha}...${head}`], {\n    cwd,\n",
  },
  {
    id: 'P03',
    file: PIPELINE,
    what: 'netChangeId: git patch-id spawned without the binding',
    find: "const id = Bun.spawnSync(['git', 'patch-id', '--stable'], {\n    cwd,\n    env,\n",
    replace: "const id = Bun.spawnSync(['git', 'patch-id', '--stable'], {\n    cwd,\n",
  },
  {
    id: 'P04',
    file: PIPELINE,
    what: 'netChangeId: the binding never asked for (no refusal, no environment)',
    find: '  const env = laneGitEnv(ctx.repoRoot, cwd);\n',
    replace: '  const env = undefined;\n',
  },
  {
    id: 'N01',
    file: LANE,
    what: "symbolicHead answers a constant ('refs/heads/never') where it answered null",
    find: "    return sh(ctx, ['git', 'symbolic-ref', '-q', 'HEAD'], dir, 1);\n  } catch {\n    return null;",
    replace:
      "    return sh(ctx, ['git', 'symbolic-ref', '-q', 'HEAD'], dir, 1);\n  } catch {\n    return 'refs/heads/never';",
  },
  {
    id: 'N02',
    file: LANE,
    what: 'releaseBranch reads HEAD with the unbound probeGit, as before the change',
    find: 'symbolicHead(ctx, holder.dir) ===',
    replace: "probeGit(holder.dir, ['symbolic-ref', '-q', 'HEAD']) ===",
  },
  {
    id: 'N03',
    file: LANE,
    what: 'symbolicHead lets a refusal or a detached HEAD throw instead of answering null',
    find: "  try {\n    return sh(ctx, ['git', 'symbolic-ref', '-q', 'HEAD'], dir, 1);\n  } catch {\n    return null;\n  }",
    replace: "  return sh(ctx, ['git', 'symbolic-ref', '-q', 'HEAD'], dir, 1);",
  },
  {
    id: 'P05',
    file: PIPELINE,
    what: 'placeWork: the binding asked for (and a refusal thrown) but not handed to merge-base',
    find: '      env: laneGitEnv(ctx.repoRoot, cwd),\n',
    replace: '      env: (laneGitEnv(ctx.repoRoot, cwd), undefined),\n',
  },
  {
    id: 'C01',
    file: CODE,
    what: 'code.ts: ls-remote spawned without the binding, as before this revision',
    find: "{ cwd, env: laneGitEnv(ctx.repoRoot, cwd), stdout: 'pipe', stderr: 'pipe' }",
    replace: "{ cwd, stdout: 'pipe', stderr: 'pipe' }",
  },
  {
    id: 'C02',
    file: CODE,
    what: 'code.ts: the binding asked for (and a refusal thrown) but not handed to ls-remote',
    find: "{ cwd, env: laneGitEnv(ctx.repoRoot, cwd), stdout: 'pipe', stderr: 'pipe' }",
    replace: "{ cwd, env: (laneGitEnv(ctx.repoRoot, cwd), undefined), stdout: 'pipe', stderr: 'pipe' }",
  },
  {
    id: 'C03',
    file: CODE,
    what: 'code.ts: the words kept, the binding never asked for (no refusal, no environment)',
    find: "{ cwd, env: laneGitEnv(ctx.repoRoot, cwd), stdout: 'pipe', stderr: 'pipe' }",
    replace:
      "{ cwd, env: (false as boolean) ? laneGitEnv(ctx.repoRoot, cwd) : undefined, stdout: 'pipe', stderr: 'pipe' }",
  },
  {
    id: 'V01',
    file: PROVE,
    what: 'prove.ts: ls-remote spawned without the binding, as before this revision',
    find: "{ cwd, env: laneGitEnv(ctx.repoRoot, cwd), stdout: 'pipe', stderr: 'pipe' }",
    replace: "{ cwd, stdout: 'pipe', stderr: 'pipe' }",
  },
  {
    id: 'V02',
    file: PROVE,
    what: 'prove.ts: the binding asked for (and a refusal thrown) but not handed to ls-remote',
    find: "{ cwd, env: laneGitEnv(ctx.repoRoot, cwd), stdout: 'pipe', stderr: 'pipe' }",
    replace: "{ cwd, env: (laneGitEnv(ctx.repoRoot, cwd), undefined), stdout: 'pipe', stderr: 'pipe' }",
  },
  {
    id: 'V03',
    file: PROVE,
    what: 'prove.ts: the words kept, the binding never asked for (no refusal, no environment)',
    find: "{ cwd, env: laneGitEnv(ctx.repoRoot, cwd), stdout: 'pipe', stderr: 'pipe' }",
    replace:
      "{ cwd, env: (false as boolean) ? laneGitEnv(ctx.repoRoot, cwd) : undefined, stdout: 'pipe', stderr: 'pipe' }",
  },
];

type Run = {
  exit: number;
  seconds: number;
  firstFail: string | null;
  fails: string[];
  totals: string;
};

function run(argv: string[], limit: number): Run {
  const started = Date.now();
  const proc = Bun.spawnSync(['timeout', '-s', 'KILL', String(limit), ...argv], {
    cwd: checkout,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, NO_COLOR: '1' },
  });
  const text = `${proc.stdout.toString()}\n${proc.stderr.toString()}`;
  const fail = /^\(fail\) (.*?)(?: \[[\d.]+m?s\])?$/m.exec(text);
  const error = /^(?:error|SyntaxError|TypeError|ReferenceError): .*$/m.exec(text);
  const fails = [
    ...new Set(
      [...text.matchAll(/^\(fail\) (.*?)(?: \[[\d.]+m?s\])?$/gm)].map((m) => m[1] as string),
    ),
  ];
  const totals = [...text.matchAll(/^\s*(\d+ (?:pass|fail|error)s?)$/gm)].map((m) => m[1]).join(', ');
  return {
    exit: proc.exitCode ?? -1,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    firstFail: fail ? (fail[1] ?? null) : error ? error[0] : null,
    fails,
    totals,
  };
}

const ended = (r: Run) => r.exit !== 137 && r.exit !== -1;

console.log(`focused command A: ${FOCUSED_A.join(' ')}   (limit ${FOCUSED_LIMIT} s)`);
console.log(`focused command B: ${FOCUSED_B.join(' ')}   (limit ${FOCUSED_LIMIT} s)`);
console.log(`slice ${slice} of ${slices}`);
console.log(`wider command    : ${WIDER.join(' ')}   (limit ${WIDER_LIMIT} s)`);
console.log('');
console.log('== the unedited tree');
const cleanFocused = run(FOCUSED_A, FOCUSED_LIMIT);
console.log(
  `  focused A: exit ${cleanFocused.exit}; ${cleanFocused.totals}; ${cleanFocused.seconds} s`,
);
const cleanFocusedB = run(FOCUSED_B, FOCUSED_LIMIT);
console.log(
  `  focused B: exit ${cleanFocusedB.exit}; ${cleanFocusedB.totals}; ${cleanFocusedB.seconds} s`,
);
const cleanWider = run(WIDER, WIDER_LIMIT);
console.log(`  wider    : exit ${cleanWider.exit}; ${cleanWider.totals}; ${cleanWider.seconds} s`);
if (cleanFocused.exit !== 0 || cleanFocusedB.exit !== 0 || cleanWider.exit !== 0) {
  console.log(
    `  THE UNEDITED TREE DOES NOT PASS (first failure: ${cleanFocused.firstFail ?? cleanFocusedB.firstFail ?? cleanWider.firstFail}); rows below are still printed`,
  );
}
console.log('');
const MINE = EDITS.filter((_, i) => i % (slices ?? 1) === (slice ?? 1) - 1);
console.log(`== ${MINE.length} of ${EDITS.length} edits, one at a time`);

const tally = { focused: 0, wider: 0, survived: 0, never: 0, notApplied: 0 };
const survivors: string[] = [];
for (const edit of MINE) {
  const path = join(checkout, edit.file);
  const original = readFileSync(path, 'utf8');
  const count = original.split(edit.find).length - 1;
  if (count !== 1) {
    tally.notApplied++;
    console.log(`${edit.id}  ${edit.file}  ${edit.what}\n      NOT APPLIED (the text to find occurs ${count} times)`);
    continue;
  }
  let outcome: string;
  try {
    writeFileSync(path, original.replace(edit.find, () => edit.replace));
    const focused = run(FOCUSED_A, FOCUSED_LIMIT);
    const focusedB = run(FOCUSED_B, FOCUSED_LIMIT);
    const named = (r: Run, file: string) =>
      r.exit === 0
        ? [`      ${file}: passes (${r.totals})`]
        : r.fails.length
          ? r.fails.map((f) => `      ${file} FAILS: ${f}`)
          : [`      ${file} FAILS: ${r.firstFail ?? `exit ${r.exit}`}`];
    if (!ended(focused) || !ended(focusedB)) {
      tally.never++;
      outcome = `never ended (a focused file, killed at ${FOCUSED_LIMIT} s)`;
    } else if (focused.exit !== 0 || focusedB.exit !== 0) {
      tally.focused++;
      outcome = `killed by the focused files\n${[...named(focused, 'lane-git.test.ts'), ...named(focusedB, 'work-lanes.test.ts')].join('\n')}`;
    } else {
      const wider = run(WIDER, WIDER_LIMIT);
      if (!ended(wider)) {
        tally.never++;
        outcome = `never ended (the wider run, killed at ${WIDER_LIMIT} s)`;
      } else if (wider.exit !== 0) {
        tally.wider++;
        outcome = `killed by the wider run (${wider.firstFail ?? `exit ${wider.exit}`}) [${wider.totals}]`;
      } else {
        tally.survived++;
        survivors.push(`${edit.id}  ${edit.file}  ${edit.what}`);
        outcome = `SURVIVED (focused ${focused.totals} and ${focusedB.totals}; wider ${wider.totals}, ${wider.seconds} s)`;
      }
    }
  } finally {
    writeFileSync(path, original);
  }
  console.log(`${edit.id}  ${edit.file}  ${edit.what}\n      ${outcome}`);
}

console.log('');
console.log('== tally');
console.log(`  edits                      : ${MINE.length}`);
console.log(`  killed by the focused files: ${tally.focused}`);
console.log(`  killed by the wider run    : ${tally.wider}`);
console.log(`  SURVIVED                   : ${tally.survived}`);
console.log(`  never ended                : ${tally.never}`);
console.log(`  NOT APPLIED                : ${tally.notApplied}`);
if (survivors.length) {
  console.log('  survivors:');
  for (const s of survivors) console.log(`    ${s}`);
}
