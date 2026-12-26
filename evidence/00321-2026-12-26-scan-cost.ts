// What the shared-table scan costs, and where its caps fall. Two tables of rows:
//
//   count    the base edits N modules that each name the table (or adds N new ones); the time of one
//            staleAgainstBase call with `sharedTables` set and with it absent, and whether the scan
//            was judged. The file cap is 2,000 files a scan: the declaration files, the change's
//            files, and each incoming file once per side that holds it.
//   hostile  the base adds one file built to make the SQL reader retry; each call runs in a child
//            process under a time limit, so a stall is a row and not a hang.
//
// Start it from the root of a checkout; it loads that checkout's staleness.ts.
//
//   bun <this file> count|hostile
//   bun <this file> one <repository> <proof head> <with|without>     (the child of a hostile row)
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const STALENESS = join(process.cwd(), 'skills/fix-github-issue/lib/staleness.ts');
const DECLARATION = String.raw`export const (?<symbol>\w+)\s*=\s*pgTable\(\s*['"](?<name>[^'"]+)['"]`;
const TICK = '`';

const context = (lane: string, withKey: boolean, logged: string[]) =>
  ({
    repoRoot: lane,
    project: {
      repo: 'example/repo',
      remote: 'origin',
      baseBranch: 'development',
      alwaysInvalidates: ['bun.lock'],
      releaseArtifacts: [],
      pathAliases: [],
      sourceExtensions: ['.ts'],
      ...(withKey ? { sharedTables: { declaredIn: ['.sql.ts'], declaration: DECLARATION } } : {}),
    },
    log: (line: string) => logged.push(line),
  }) as never;

if (process.argv[2] === 'one') {
  const { staleAgainstBase } = await import(STALENESS);
  const [, , , lane, proofHead, mode] = process.argv;
  const logged: string[] = [];
  const started = performance.now();
  const answer = staleAgainstBase(context(lane, mode === 'with', logged), lane, proofHead) as string[];
  const ms = performance.now() - started;
  console.log(JSON.stringify({ ms: Math.round(ms), files: answer.length, log: logged.map((line) => line.slice(0, 110)) }));
  process.exit(0);
}

const made: string[] = [];
const gitIn = (cwd: string) => (...args: string[]) => {
  const result = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString().trim().slice(0, 300)}`);
  return result.stdout.toString().trim();
};
const put = (dir: string, files: Record<string, string>) => {
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), body);
  }
  gitIn(dir)('add', '-A');
};

/** A lane whose change edits the reader of `glyphs`, and a base that then lands `lands` over `first`. */
function build(first: Record<string, string>, lands: Record<string, string>): { lane: string; proofHead: string } {
  const root = mkdtempSync(join(tmpdir(), 'scan-cost-306-'));
  made.push(root);
  const remote = join(root, 'remote.git');
  const lane = join(root, 'lane');
  const other = join(root, 'other');
  gitIn(root)('init', '-q', '--bare', '-b', 'development', remote);
  gitIn(root)('clone', '-q', remote, lane);
  const git = gitIn(lane);
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  put(lane, {
    'db/glyphs.sql.ts': "export const glyphs_table = pgTable('glyphs', {});\n",
    'db/prompts.sql.ts': "export const prompts_table = pgTable('prompts', {});\n",
    'db/query.ts': 'export const glyphs = (db) => db.select().from(glyphs_table);\n',
    ...first,
  });
  git('commit', '-q', '-m', 'first');
  git('push', '-q', '-u', 'origin', 'development');
  gitIn(root)('clone', '-q', remote, other);
  const landing = gitIn(other);
  landing('config', 'user.email', 'test@example.com');
  landing('config', 'user.name', 'test');
  git('switch', '-q', '-c', 'fix/glyphs-12');
  put(lane, { 'db/query.ts': 'export const glyphs = (db) => db.select().from(glyphs_table).limit(10);\n' });
  git('commit', '-q', '-m', 'the change');
  put(other, lands);
  landing('commit', '-q', '-m', 'land upstream');
  landing('push', '-q', 'origin', 'development');
  git('fetch', '-q', 'origin');
  return { lane, proofHead: git('rev-parse', 'HEAD') };
}

function child(lane: string, proofHead: string, mode: 'with' | 'without', limit: number): string {
  const started = performance.now();
  const run = Bun.spawnSync(
    ['timeout', '-s', 'KILL', String(limit), process.execPath, import.meta.path, 'one', lane, proofHead, mode],
    { cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe' },
  );
  const wall = Math.round(performance.now() - started);
  if (run.exitCode !== 0)
    return run.exitCode === 137 || run.signalCode === 'SIGKILL'
      ? `no answer in ${limit} s (stopped)`
      : `exit ${run.exitCode}: ${run.stderr.toString().trim().split('\n')[0].slice(0, 120)}`;
  const result = JSON.parse(run.stdout.toString()) as { ms: number; files: number; log: string[] };
  return `${String(result.ms).padStart(6)} ms in the call (${wall} ms for the process); ${result.files} file(s) answered${result.log.length ? `; log: ${result.log.join(' | ')}` : ''}`;
}

const module = (index: number, suffix = '') => `export const rows${index} = (db) => db.select().from(glyphs_table)${suffix};\n`;
const name = (index: number) => `src/gen/m${String(index).padStart(4, '0')}.ts`;

if (process.argv[2] === 'count') {
  type Row = { label: string; count: number; kind: 'edited' | 'added' };
  const rows: Row[] = [
    { label: '10 modules edited', count: 10, kind: 'edited' },
    { label: '100 modules edited', count: 100, kind: 'edited' },
    { label: '500 modules edited', count: 500, kind: 'edited' },
    { label: '998 modules edited (2 + 1 + 1,996 = 1,999 files read)', count: 998, kind: 'edited' },
    { label: '999 modules edited (2 + 1 + 1,998 = 2,001 files read: past the cap)', count: 999, kind: 'edited' },
    { label: '1,997 modules added (2 + 1 + 1,997 = 2,000 files read: at the cap)', count: 1997, kind: 'added' },
    { label: '1,998 modules added (2 + 1 + 1,998 = 2,001 files read: past the cap)', count: 1998, kind: 'added' },
  ];
  for (const [index, row] of rows.entries()) {
    const first: Record<string, string> = {};
    const lands: Record<string, string> = {};
    for (let n = 0; n < row.count; n++) {
      if (row.kind === 'edited') first[name(n)] = module(n);
      lands[name(n)] = module(n, row.kind === 'edited' ? '.limit(1)' : '');
    }
    const { lane, proofHead } = build(first, lands);
    console.log(`row ${String(index + 1).padStart(2, '0')}  ${row.label}`);
    console.log(`      sharedTables set:    ${child(lane, proofHead, 'with', 300)}`);
    console.log(`      sharedTables absent: ${child(lane, proofHead, 'without', 300)}`);
  }
} else {
  const LIMIT = 30;
  type Shape = { label: string; body: (size: number) => string; sizes: number[] };
  const shapes: Shape[] = [
    { label: 'plain text of the same length (the control): "x" repeated', body: (n) => 'x'.repeat(n * 6), sizes: [100_000, 1_000_000] },
    { label: 'the tag with type arguments and no template after it: "sql<a>\\n" repeated', body: (n) => 'sql<a>\n'.repeat(n), sizes: [1_000, 4_000, 16_000, 64_000] },
    { label: 'the tag, then a type that never closes: "sql<a " repeated', body: (n) => 'sql<a '.repeat(n), sizes: [1_000, 4_000, 16_000, 64_000] },
    { label: 'the tag, then a comment that never closes: "sql/*" repeated', body: (n) => 'sql/*'.repeat(n), sizes: [1_000, 4_000, 16_000, 64_000] },
    { label: 'templates that open an interpolation and never close: "sql`${" repeated', body: (n) => `sql${TICK}$\{`.repeat(n), sizes: [500, 2_000, 8_000, 32_000] },
    { label: 'one template with many interpolations, each holding a nested tagged template', body: (n) => `sql${TICK}${`$\{sql${TICK}a${TICK}} `.repeat(n)}${TICK}`, sizes: [1_000, 4_000, 16_000, 64_000] },
    { label: 'templates that never close: "sql`a " repeated with no second backtick... one opening backtick each', body: (n) => `sql${TICK}a `.repeat(n), sizes: [1_000, 4_000, 16_000, 64_000] },
    { label: 'the member with an operand in deep parentheses: "sql.raw(" then "(" repeated', body: (n) => `sql.raw(${'('.repeat(n)}`, sizes: [1_000, 16_000, 64_000] },
    { label: 'the member repeated with an operand that never ends: "sql.raw(\'" repeated', body: (n) => "sql.raw('".repeat(n), sizes: [1_000, 4_000, 16_000, 64_000] },
    { label: 'the symbol repeated inside a longer word: "xglyphs_tablex " repeated', body: (n) => 'xglyphs_tablex '.repeat(n), sizes: [16_000, 64_000] },
  ];
  let row = 0;
  for (const shape of shapes) {
    console.log(`shape: ${shape.label}`);
    for (const size of shape.sizes) {
      row++;
      const body = shape.body(size);
      const { lane, proofHead } = build({}, { 'src/hostile.txt': body });
      console.log(`  row ${String(row).padStart(2, '0')}  ${String(size).padStart(7)} repeats, ${String(body.length).padStart(8)} bytes`);
      console.log(`          sharedTables set:    ${child(lane, proofHead, 'with', LIMIT)}`);
      console.log(`          sharedTables absent: ${child(lane, proofHead, 'without', LIMIT)}`);
    }
  }
}
for (const dir of made) rmSync(dir, { recursive: true, force: true });
