/**
 * An inventory, read from source text alone, of where the skills start git: who names the lane
 * binding, which processes are spawned with git as argv[0], which commands go through the shared
 * shell, and what else could start a process. Imports nothing from the checkout it reads.
 *
 *   bun 00304-2026-12-25-caller-inventory-v3.ts <checkout>
 *
 * Version 2 differs from the first in part B alone: a note says only which directory a spawn runs
 * in (the first version's notes also said 'not bound', a verdict written by hand for one commit),
 * and whether a lane row is bound is counted from the `env` the call passes.
 *
 * Version 3 differs from version 2 in one note: the row for `checkoutAt` no longer carries a
 * sentence written by hand for one commit. Its note is computed from part B2: 'a lane where a caller
 * passes one', with the callers that pass something other than ctx.repoRoot, or, when every caller
 * passes ctx.repoRoot, 'the main checkout'. Everything else is version 2 unchanged.
 *
 * Read only. Covers skills/**\/*.ts outside *.test.ts, fixtures, and node_modules.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const checkout = resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw new Error('usage: caller-inventory.ts <checkout>');

function walk(dir: string, keep: (path: string) => boolean): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (name === 'node_modules' || name === 'fixtures' || name === '.git') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path, keep));
    else if (keep(path)) out.push(path);
  }
  return out;
}

const files = walk(join(checkout, 'skills'), (p) => p.endsWith('.ts') && !p.endsWith('.test.ts'));
const rel = (path: string) => relative(checkout, path);

/**
 * The text with comments blanked (same length, same line breaks), so a call named in a comment is
 * not counted. Quoted strings end at the line break at the latest; template literals may span lines.
 */
function withoutComments(text: string): string {
  const out = text.split('');
  let i = 0;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  const skipTemplate = (start: number): number => {
    let k = start + 1;
    while (k < text.length) {
      if (text[k] === '\\') k += 2;
      else if (text[k] === '`') return k + 1;
      else if (text[k] === '$' && text[k + 1] === '{') {
        let depth = 1;
        k += 2;
        while (k < text.length && depth > 0) {
          if (text[k] === '`') k = skipTemplate(k);
          else {
            if (text[k] === '{') depth++;
            if (text[k] === '}') depth--;
            k++;
          }
        }
      } else k++;
    }
    return k;
  };
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      blank(i, stop);
      i = stop;
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      blank(i, stop);
      i = stop;
    } else if (c === "'" || c === '"') {
      let k = i + 1;
      while (k < text.length && text[k] !== c && text[k] !== '\n') k += text[k] === '\\' ? 2 : 1;
      i = k + 1;
    } else if (c === '`') {
      i = skipTemplate(i);
    } else i++;
  }
  return out.join('');
}

/** The call starting at the `(` at `open`: its whole text and its top-level arguments. */
function callAt(code: string, open: number): { text: string; args: string[] } | null {
  let depth = 0;
  let argStart = open + 1;
  const args: string[] = [];
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === "'" || c === '"') {
      let k = i + 1;
      while (k < code.length && code[k] !== c && code[k] !== '\n') k += code[k] === '\\' ? 2 : 1;
      i = k;
    } else if (c === '`') {
      let k = i + 1;
      let braces = 0;
      while (k < code.length && !(code[k] === '`' && braces === 0)) {
        if (code[k] === '\\') k++;
        else if (code[k] === '$' && code[k + 1] === '{') braces++;
        else if (code[k] === '}' && braces > 0) braces--;
        k++;
      }
      i = k;
    } else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) {
        const last = code.slice(argStart, i).trim();
        if (last) args.push(last);
        return { text: code.slice(open, i + 1), args };
      }
    } else if (c === ',' && depth === 1) {
      args.push(code.slice(argStart, i).trim());
      argStart = i + 1;
    }
  }
  return null;
}

const lineOf = (text: string, offset: number) => text.slice(0, offset).split('\n').length;
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
/** The elements of an array literal, when the argument is one; null otherwise. */
function elements(arg: string): string[] | null {
  if (!arg.startsWith('[')) return null;
  const inner = callAt(arg, 0);
  return inner ? inner.args : null;
}
const isGit = (first: string | undefined) => first === "'git'" || first === '"git"';

type Row = { file: string; line: number; text: string };

/**
 * What directory each direct git spawn runs in, read by hand from the source (the same at 42ed9ab and 77915ff; the script
 * cannot follow a variable). Keyed by file and a piece of the argv; a row with no entry prints none.
 */
const NOTES: [string, string, string][] = [
  ['floor/probe.ts', 'merge-base', 'repoRoot: the main checkout'],
  ['code-github-issue/lib/code.ts', 'ls-remote', 'a lane: cwd is the parameter of unbelievableCoded'],
  ['fix-github-issue/lib/config.ts', '--git-common-dir', 'the invoking directory, before a context exists'],
  ['fix-github-issue/lib/config.ts', '--show-toplevel', 'the invoking directory, before a context exists'],
  ['fix-github-issue/lib/follow-base.ts', '...args', 'its six callers all pass repoRoot: the main checkout'],
  ['fix-github-issue/lib/lane-git.ts', '--git-common-dir', 'repoRoot: the main checkout'],
  ['fix-github-issue/lib/lane.ts', '...args', 'probeGit: each caller and its directory is listed in B2'],
  ['fix-github-issue/lib/lane.ts', '--show-toplevel', '@checkoutAt'],
  ['fix-github-issue/lib/panel.ts', "'-C'", 'git -C ctx.repoRoot: the main checkout'],
  ['fix-github-issue/lib/pipeline.ts', 'merge-base', 'a lane: placeWork'],
  ['fix-github-issue/lib/pipeline.ts', "'diff'", 'a lane: netChangeId'],
  ['fix-github-issue/lib/pipeline.ts', 'patch-id', 'a lane: netChangeId'],
  ['fix-github-issue/lib/skill-commit.ts', '...args', "the skill's own directory, repository overrides removed from the environment"],
  ['prove-github-issue/lib/prove.ts', 'ls-remote', 'a lane: cwd is the parameter of runProve'],
];
const noteFor = (file: string, argv: string) =>
  NOTES.find(([f, piece]) => file.endsWith(f) && argv.includes(piece))?.[2] ?? '(no note)';
const partA: Row[] = [];
const partB: (Row & { sameLine: boolean })[] = [];
const otherSpawns: Row[] = [];
const partB2: Row[] = [];
const partC: (Row & { cwd: string; file: string; sameLine: boolean; dashC: boolean })[] = [];
const notLiteral: Row[] = [];
const partD: Row[] = [];
const unaccounted: Row[] = [];
let gitArrays = 0;

for (const path of files) {
  const raw = readFileSync(path, 'utf8');
  const code = withoutComments(raw);
  const file = rel(path);
  const rawLines = raw.split('\n');
  const codeLines = code.split('\n');

  const counted: [number, number][] = [];

  // A: who names the binding.
  rawLines.forEach((line, index) => {
    if (!/laneGitEnv|laneBinding/.test(line)) return;
    const inCode = /laneGitEnv|laneBinding/.test(codeLines[index] ?? '');
    const label = !inCode
      ? 'comment'
      : /export function (laneGitEnv|laneBinding)/.test(line)
        ? 'definition'
        : /^\s*import /.test(line)
          ? 'import'
          : /(laneGitEnv|laneBinding)\(/.test(line)
            ? 'call'
            : 'mention';
    partA.push({ file, line: index + 1, text: `${label.padEnd(10)} ${line.trim()}` });
  });

  // B: processes spawned directly.
  for (const match of code.matchAll(/\bBun\.spawn(Sync)?\(/g)) {
    const open = match.index + match[0].length - 1;
    const call = callAt(code, open);
    if (!call) continue;
    const line = lineOf(code, match.index);
    const argv = elements(call.args[0] ?? '');
    const options = call.args[1] ?? '';
    const props = options.startsWith('{') ? (callAt(options, 0)?.args ?? []) : [];
    const prop = (name: string) => {
      const found = props.find((p) => new RegExp(`^${name}\\b`).test(p));
      if (found === undefined) return null;
      return oneLine(found.replace(new RegExp(`^${name}\\s*:?\\s*`), '')) || name;
    };
    const cwd = prop('cwd') ?? '(none: the process directory)';
    const env = prop('env');
    const what = oneLine(call.args[0] ?? '').slice(0, 110);
    if (argv && isGit(argv[0])) {
      counted.push([open, open + call.text.length]);
      partB.push({
        file,
        line,
        sameLine: /Bun\.spawn(Sync)?\(\s*\[\s*['"]git['"]/.test(codeLines[line - 1] ?? ''),
        text: `${match[0]}${what}, ...)   cwd: ${cwd}   env: ${env ? `passed (${env})` : 'not passed'}\n      note: ${noteFor(file, call.args[0] ?? '')}`,
      });
    } else {
      otherSpawns.push({
        file,
        line,
        text: `${match[0]}${what}, ...)   cwd: ${cwd}   env: ${env ? `passed (${env})` : 'not passed'}`,
      });
    }
  }

  // B2: who calls the two helpers in lane.ts that spawn git directly, and in which directory.
  for (const match of code.matchAll(/(?<![.\w])(probeGit|checkoutAt)\(/g)) {
    if (/function $/.test(code.slice(Math.max(0, match.index - 9), match.index))) continue;
    const call = callAt(code, match.index + match[0].length - 1);
    if (!call) continue;
    partB2.push({
      file,
      line: lineOf(code, match.index),
      text: `${match[1]}  in: ${oneLine(call.args[0] ?? '')}${match[1] === 'probeGit' ? `   git ${oneLine(call.args[1] ?? '').slice(0, 70)}` : ''}`,
    });
  }

  // C: git through the shared shell (sh, shUntrimmed; mutate hands its command to sh).
  for (const match of code.matchAll(/(?<![.\w])(sh|shUntrimmed|mutate)\(/g)) {
    const before = code.slice(Math.max(0, match.index - 9), match.index);
    if (/function $/.test(before)) continue;
    const open = match.index + match[0].length - 1;
    const call = callAt(code, open);
    if (!call) continue;
    const name = match[1];
    const line = lineOf(code, match.index);
    const cmdArg = name === 'mutate' ? call.args[2] : call.args[1];
    const cmd = elements(cmdArg ?? '');
    if (!cmd) {
      if (name !== 'mutate' || !/^\[/.test(cmdArg ?? '['))
        notLiteral.push({ file, line, text: `${name}(${oneLine(call.args.join(', ')).slice(0, 120)})` });
      continue;
    }
    if (!isGit(cmd[0])) continue;
    counted.push([open, open + call.text.length]);
    const cwd = name === 'mutate' ? '(none: mutate passes no directory, so the main checkout)' : (call.args[2] ?? '(omitted: the main checkout)');
    partC.push({
      file,
      line,
      cwd: oneLine(cwd),
      sameLine: /\[\s*['"]git['"]/.test(codeLines[line - 1] ?? ''),
      dashC: cmd.some((element) => element === "'-C'" || element === '"-C"'),
      text: `${name}  git ${cmd
        .slice(1, 4)
        .map((e) => oneLine(e).replace(/^['"]|['"]$/g, ''))
        .join(' ')}${cmd.length > 4 ? ' ...' : ''}`,
    });
  }

  // E: every array literal that starts with 'git', and whether B or C accounted for it.
  for (const match of code.matchAll(/\[\s*['"]git['"]/g)) {
    gitArrays++;
    if (counted.some(([from, to]) => match.index >= from && match.index < to)) continue;
    const line = lineOf(code, match.index);
    unaccounted.push({ file, line, text: (codeLines[line - 1] ?? '').trim().slice(0, 130) });
  }

  // D: anything else that could start a process.
  const patterns: [RegExp, string][] = [
    [/(^|[\s(=,;])\$`|import\s*\{[^}]*\$[^}]*\}\s*from\s*['"]bun['"]/, 'a shell template'],
    [/\bexec(File)?Sync\b|\bexecFile\b|\bchild_process\b/, 'node:child_process'],
    [/(?<!Bun\.)\bspawn(Sync)?\(/, 'a spawn not called on Bun'],
    [/['"](bash|sh|zsh)['"]\s*,\s*['"]-l?c['"]/, 'a shell given a command string'],
    [/\b(smokeCommand|checkCommand|installCommand|ciCommand)\b/, 'a configured command'],
  ];
  codeLines.forEach((line, index) => {
    for (const [pattern, label] of patterns)
      if (pattern.test(line)) partD.push({ file, line: index + 1, text: `${label.padEnd(30)} ${line.trim().slice(0, 130)}` });
  });
}

const print = (rows: Row[]) => {
  for (const row of rows) console.log(`  ${row.file}:${row.line}  ${row.text}`);
};
const tallyBy = (values: string[]) => {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};

console.log(`files read: ${files.length} (skills/**/*.ts outside *.test.ts, fixtures, node_modules)`);

console.log(`\n== A. lines naming laneGitEnv or laneBinding: ${partA.length}`);
print(partA);
const calls = partA.filter((r) => r.text.startsWith('call'));
console.log(`  calls: ${calls.length} (${calls.map((r) => `${r.file}:${r.line}`).join(', ') || 'none'})`);

{
  const callers = partB2.filter((r) => /^checkoutAt /.test(r.text));
  const elsewhere = callers.filter((r) => !/in: ctx\.repoRoot/.test(r.text));
  const note =
    elsewhere.length > 0
      ? `a lane where a caller passes one: ${elsewhere.length} of the ${callers.length} callers of checkoutAt pass something other than ctx.repoRoot (${elsewhere.map((r) => `${r.file}:${r.line}`).join(', ')}; callers in B2)`
      : `ctx.repoRoot, the main checkout: all ${callers.length} callers of checkoutAt pass it (callers in B2)`;
  for (const r of partB) r.text = r.text.replace('@checkoutAt', note);
}
console.log(`\n== B. processes spawned directly with 'git' as argv[0]: ${partB.length}`);
print(partB);
console.log(`  with env passed: ${partB.filter((r) => /env: passed/.test(r.text)).length}; without: ${partB.filter((r) => /env: not passed/.test(r.text)).length}`);
const laneRows = partB.filter((r) => /note: a lane/.test(r.text));
const bound = laneRows.filter((r) => /env: passed \((laneGitEnv\(ctx\.repoRoot, cwd\)|env)\)/.test(r.text));
console.log(`  rows whose note says a lane: ${laneRows.length}; of those, env passed as laneGitEnv(ctx.repoRoot, cwd) or as the variable holding it: ${bound.length}; env not passed: ${laneRows.filter((r) => /env: not passed/.test(r.text)).length}`);
for (const r of laneRows.filter((r) => !bound.includes(r))) console.log(`    a lane row without the binding: ${r.file}:${r.line}`);
console.log(`  rows whose 'git' is on the line of the call (comparable with a one-line grep): ${partB.filter((r) => r.sameLine).length}`);

console.log(`\n  B2. callers of probeGit and checkoutAt (the helpers behind two of the rows above): ${partB2.length}`);
print(partB2);
console.log(`  of these, not in ctx.repoRoot: ${partB2.filter((r) => !/in: ctx\.repoRoot/.test(r.text)).length}`);

console.log(`\n== C. git through the shared shell (sh, shUntrimmed, mutate): ${partC.length}`);
console.log('  spawning functions exported by fix-github-issue/lib/shell.ts: shUntrimmed spawns (and asks laneGitEnv when present);');
console.log('  sh calls shUntrimmed; api and mutate call sh with no directory.');
print(partC.map((r) => ({ ...r, text: `${r.text.padEnd(52)} in: ${r.cwd}` })));
console.log(`  rows whose 'git' is on the line of the call (comparable with a one-line grep): ${partC.filter((r) => r.sameLine).length}`);
console.log('\n  C by working-directory argument:');
for (const [cwd, count] of tallyBy(partC.map((r) => r.cwd))) console.log(`    ${String(count).padStart(3)}  ${cwd}`);
console.log('\n  C by file:');
for (const [file, count] of tallyBy(partC.map((r) => r.file))) console.log(`    ${String(count).padStart(3)}  ${file}`);
const dashC = partC.filter((r) => r.dashC);
console.log(`\n  C rows that give git -C: ${dashC.length}`);
print(dashC);
console.log(`\n  sh, shUntrimmed, or mutate calls whose command is not an array literal (first element not readable here): ${notLiteral.length}`);
print(notLiteral);

console.log(`\n== D. other ways a process is started`);
console.log(`  D1. Bun.spawn or Bun.spawnSync whose argv is not a literal starting with 'git': ${otherSpawns.length}`);
print(otherSpawns);
console.log(`\n  D2. lines matching: a shell template, node:child_process, a spawn not called on Bun, a shell given a command string, a configured command: ${partD.length}`);
print(partD);

console.log(`\n== E. array literals starting with 'git' anywhere in these files: ${gitArrays}`);
console.log(`  inside a call listed in B or C: ${gitArrays - unaccounted.length}; elsewhere: ${unaccounted.length}`);
print(unaccounted);
