// Mutation run over skills/fix-github-issue/lib/resume.ts.
// Run from the root of a checkout: bun <this file>
// Each mutant replaces one piece of text (which must occur exactly once), runs the focused test
// file, lists the tests that fail, and restores the file's original bytes.
import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'skills/fix-github-issue/lib/resume.ts';
const TEST = 'skills/fix-github-issue/lib/resume.test.ts';
const original = readFileSync(FILE, 'utf8');

type Mutant = { id: string; rule: string; find: string; put: string };
const mutants: Mutant[] = [
  {
    id: 'M01',
    rule: 'no verdict: neither a dirty nor an off-head lane takes the answer\'s reason',
    find: "if (judgement.kind === 'dirty' || (judgement.kind === 'off-head' && pull)) {",
    put: 'if (false as boolean) {',
  },
  {
    id: 'M02',
    rule: 'no verdict: an off-head lane no longer takes the answer\'s reason',
    find: "if (judgement.kind === 'dirty' || (judgement.kind === 'off-head' && pull)) {",
    put: "if (judgement.kind === 'dirty') {",
  },
  {
    id: 'M03',
    rule: 'no verdict: a dirty lane no longer takes the answer\'s reason',
    find: "if (judgement.kind === 'dirty' || (judgement.kind === 'off-head' && pull)) {",
    put: "if (judgement.kind === 'off-head' && pull) {",
  },
  {
    id: 'M04',
    rule: 'no verdict: a clean lane with no open pull request is parked as off-head',
    find: "if (judgement.kind === 'dirty' || (judgement.kind === 'off-head' && pull)) {",
    put: "if (judgement.kind === 'dirty' || judgement.kind === 'off-head') {",
  },
  {
    id: 'M05',
    rule: 'no verdict: a failed list read falls through to the park',
    find: "        ctx.log(`#${num}  ${judgement.reason}`);\n        continue;\n      }\n      if (judgement.kind === 'dirty' ||",
    put: "        ctx.log(`#${num}  ${judgement.reason}`);\n      }\n      if (judgement.kind === 'dirty' ||",
  },
  {
    id: 'M06',
    rule: 'owner is any pull request that mentions the issue, not one that owns it',
    find: "issueRefs([candidate], 'owning')",
    put: "issueRefs([candidate], 'any')",
  },
  {
    id: 'M07',
    rule: 'the last owning pull request is taken, not the first',
    find: 'pull = openPulls().find((candidate) =>',
    put: 'pull = openPulls().findLast((candidate) =>',
  },
  {
    id: 'M08',
    rule: 'the open pull request list is read again for every lane',
    find: '    if (!pulls) {\n',
    put: '    if (true as boolean) {\n',
  },
  {
    id: 'M09',
    rule: 'a failed list read is tried again for every lane in the same walk',
    find: '    if (listFailed) throw listError;\n',
    put: '',
  },
  {
    id: 'M10',
    rule: 'usable verdict, dirty: the head comparison is skipped, so an off-head lane is returned',
    find: '        if (head !== remoteHead) {\n          parkForInspection(',
    put: '        if (false as boolean) {\n          parkForInspection(',
  },
  {
    id: 'M11',
    rule: 'usable verdict, dirty: a pull request that is not open is no longer skipped',
    find: "        if (view?.state !== 'OPEN') continue;\n",
    put: '',
  },
  {
    id: 'M12',
    rule: 'usable verdict, clean: a pull request that is not open is no longer skipped',
    find: "    if (view?.state !== 'OPEN') continue;\n    if (judgement.kind === 'off-head') {",
    put: "    if (judgement.kind === 'off-head') {",
  },
  {
    id: 'M13',
    rule: 'usable verdict, off-head: a log line instead of the dead letter (the behaviour on main)',
    find: "    if (judgement.kind === 'off-head') {\n      parkForInspection(ctx, issue.number, judgement.reason);",
    put: "    if (judgement.kind === 'off-head') {\n      ctx.log(`#${num}  stranded worktree head is not the pull request head; leaving it for a human`);",
  },
  {
    id: 'M14',
    rule: 'usable verdict, off-head: the lane is returned',
    find: "    if (judgement.kind === 'off-head') {\n      parkForInspection(ctx, issue.number, judgement.reason);\n      continue;\n    }\n",
    put: '',
  },
  {
    id: 'M15',
    rule: 'usable verdict, dirty: a stop during the head read is swallowed',
    find: '        if (error instanceof RunStopping || isStopping()) throw error;\n        ctx.log(`#${num}  stranded lane head could not be read',
    put: '        ctx.log(`#${num}  stranded lane head could not be read',
  },
  {
    id: 'M16',
    rule: 'parkForInspection swallows a stop (the behaviour on main)',
    find: '    if (error instanceof RunStopping || isStopping()) throw error;\n    ctx.log(`#${issue}  could not record the dead letter',
    put: '    ctx.log(`#${issue}  could not record the dead letter',
  },
  {
    id: 'M17',
    rule: 'usable verdict, dirty, off-head: the reason names neither commit',
    find: '            `Lane ${dir} HEAD ${head} differs from pull request head ${remoteHead}. A person',
    put: '            `Lane ${dir} is off the pull request head. A person',
  },
  {
    id: 'M18',
    rule: 'the claim guard is bypassed',
    find: '    if (holder) {\n      ctx.log(`#${num}  claimed by',
    put: '    if (false as boolean) {\n      ctx.log(`#${num}  claimed by',
  },
  {
    id: 'M19',
    rule: 'usable verdict, dirty at the head: the lane is not returned',
    find: "        continue;\n      }\n    }\n    if (view?.state !== 'OPEN') continue;\n    if (judgement.kind === 'off-head') {",
    put: "        continue;\n      }\n      continue;\n    }\n    if (view?.state !== 'OPEN') continue;\n    if (judgement.kind === 'off-head') {",
  },
  {
    id: 'M20',
    rule: "no verdict, clean at the head: the dead letter's sentence is shortened",
    find: 'left no usable verdict. A person inspects the lane and the pull request, if any.`,',
    put: 'left no usable verdict.`,',
  },
  {
    id: 'M21',
    rule: 'usable verdict: a failed pull request read is treated as a closed pull request without a log line',
    find: "    if (judgement.kind === 'unreadable') {\n      ctx.log(`#${num}  ${judgement.reason}`);\n      continue;\n    }\n    if (judgement.kind === 'no-lane') continue;",
    put: "    if (judgement.kind === 'unreadable') continue;\n    if (judgement.kind === 'no-lane') continue;",
  },
];

const env = { ...process.env, NO_COLOR: '1' } as Record<string, string | undefined>;
delete env.CLAUDECODE;

function run(): { pass: number; fail: number; failed: string[] } {
  const proc = Bun.spawnSync(['bun', 'test', TEST], { env, stdout: 'pipe', stderr: 'pipe' });
  const text = `${proc.stdout.toString()}\n${proc.stderr.toString()}`;
  const failed = [...new Set([...text.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+ms\])?$/gm)].map((m) => m[1] as string))];
  const pass = Number(/^\s*(\d+) pass$/m.exec(text)?.[1] ?? -1);
  const fail = Number(/^\s*(\d+) fail$/m.exec(text)?.[1] ?? -1);
  return { pass, fail, failed };
}

console.log(`$ bun test ${TEST}   (once per mutant; the file is restored after each)`);
const clean = run();
console.log(`unmutated: ${clean.pass} pass, ${clean.fail} fail\n`);
let killed = 0;
const survivors: string[] = [];
try {
  for (const m of mutants) {
    const count = original.split(m.find).length - 1;
    if (count !== 1) {
      console.log(`${m.id}  NOT APPLIED: target text occurs ${count} times\n`);
      survivors.push(`${m.id} (not applied)`);
      continue;
    }
    writeFileSync(FILE, original.replace(m.find, m.put));
    const r = run();
    writeFileSync(FILE, original);
    const dead = r.fail > 0;
    if (dead) killed++;
    else survivors.push(m.id);
    console.log(`${m.id}  ${dead ? 'KILLED' : 'SURVIVED'}  ${m.rule}`);
    console.log(`     ${r.pass} pass, ${r.fail} fail`);
    for (const name of r.failed) console.log(`     (fail) ${name}`);
    console.log('');
  }
} finally {
  writeFileSync(FILE, original);
}
console.log(`mutants: ${mutants.length}; killed: ${killed}; survived or not applied: ${survivors.length}${survivors.length ? ` (${survivors.join(', ')})` : ''}`);
console.log(`file restored: ${readFileSync(FILE, 'utf8') === original}`);
