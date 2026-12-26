// Added scenes for the shared-table freshness rule (the first list is table-scenes.ts, which this
// file repeats the harness of). Each scene builds a bare remote, a lane on a branch,
// and a second clone that lands on the base, then asks the checkout's own staleAgainstBase what the
// base's movement reached: before the lane merges the base (the proof at the branch head), after it
// (the same proof across the merge), and for a proof made at the merged head.
//
// Start it from the root of a checkout; it loads that checkout's staleness.ts and nothing else, so
// the same file runs at the commit before the change and at the change. Every scene's config sets
// `sharedTables` unless it says otherwise; a checkout that does not know the key ignores it.
// Nothing leaves the temporary directory.
//
//   bun <this file> [first-last]
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const { staleAgainstBase } = await import(
  join(process.cwd(), 'skills/fix-github-issue/lib/staleness.ts')
);

type Files = Record<string, string | null>;
type Project = Record<string, unknown>;
type Scene = {
  label: string;
  /** What a checkout that knows the rule should answer before the merge. */
  expect: string[] | 'every';
  /** Files added to the first commit, beside the standing tree. */
  base?: Files;
  /** The branch's own change. Default: the reader edited. */
  lane?: Files;
  /** One landing on the base after another. */
  lands: Files[];
  project?: (project: Project) => void;
  /** Runs in the lane after its commit and before anything is asked. */
  laneAfter?: (lane: string, git: (...args: string[]) => string) => void;
  /** Runs in the landing clone in place of writing files; it stages what it changes. */
  landWith?: (other: string, git: (...args: string[]) => string, laneHead: string) => void;
  /** Runs in the lane after the base is fetched: for breaking what the scan will read. */
  sabotage?: (lane: string, git: (...args: string[]) => string) => string;
  /** The lane cannot merge the base in this scene (a path stands in the way); ask before only. */
  noMerge?: boolean;
  note?: string;
};

const DECLARATION = String.raw`export const (?<symbol>\w+)\s*=\s*pgTable\(\s*['"](?<name>[^'"]+)['"]`;

const SCHEMA_GLYPHS = 'db/models/glyphs/glyphs.sql.ts';
const SCHEMA_PROMPTS = 'db/models/prompts/prompts.sql.ts';
const READER = 'db/models/glyphs/query.ts';
const WRITER = 'db/models/glyphs/mutation.ts';
const PROMPTS = 'db/models/prompts/mutation.ts';
const PLAIN = 'src/format.ts';

const STANDING: Files = {
  [SCHEMA_GLYPHS]: "import { pgTable } from '../../pg';\nexport const glyphs_table = pgTable('glyphs', {});\n",
  [SCHEMA_PROMPTS]: "import { pgTable } from '../../pg';\nexport const prompts_table = pgTable('prompts', {});\n",
  'db/pg.ts': 'export const pgTable = (name: string, columns: object) => ({ name, columns });\n',
  [READER]: "import { glyphs_table } from './glyphs.sql';\nexport const glyphs = (db) => db.select().from(glyphs_table);\n",
  [WRITER]: "import { glyphs_table } from './glyphs.sql';\nexport const updateGlyph = (db) => db.update(glyphs_table);\n",
  [PROMPTS]: "import { prompts_table } from './prompts.sql';\nexport const updatePrompt = (db) => db.update(prompts_table);\n",
  [PLAIN]: 'export const format = (value: string) => value.trim();\n',
  'docs/notes.md': 'notes\n',
  'bun.lock': 'lock 1\n',
  'package.json': '{\n  "name": "fixture",\n  "version": "1.0.0"\n}\n',
};

const READER_EDITED: Files = {
  [READER]: "import { glyphs_table } from './glyphs.sql';\nexport const glyphs = (db) => db.select().from(glyphs_table).limit(10);\n",
};
const PLAIN_EDITED: Files = { [PLAIN]: 'export const format = (value: string) => value.trim().toLowerCase();\n' };
const WRITER_EDITED: Files = {
  [WRITER]: "import { glyphs_table } from './glyphs.sql';\nexport const updateGlyph = (db) => db.update(glyphs_table).returning();\n",
};
const PROMPTS_EDITED: Files = {
  [PROMPTS]: "import { prompts_table } from './prompts.sql';\nexport const updatePrompt = (db) => db.update(prompts_table).returning();\n",
};
const TICK = '`';
const D = '$';
/** One new file on the base holding `body`. */
const adds = (file: string, body: string): Files[] => [{ [file]: body }];
const sqlFile = (body: string) => adds('db/report.ts', body);

const scenes: Scene[] = [
  // Cases that separate the branches of the template reader, and the bounds of the tag and the
  // symbol; added after the mutation pass showed that neither the tests nor the first scene list
  // told these branches apart.
  {
    label: 'a nested template that holds a closing brace, then the name',
    expect: ['db/report.ts'],
    lands: sqlFile(`export const pick = (sql, all) => sql${TICK}select ${D}{all ? sql${TICK}a } b${TICK} : sql${TICK}${TICK}} from glyphs${TICK};\n`),
  },
  {
    label: 'an interpolation holding a string with a brace and a string with a backtick, then the name',
    expect: ['db/report.ts'],
    lands: sqlFile(`export const one = (sql, f) => sql${TICK}select ${D}{f('}', '${TICK}')} from glyphs${TICK};\n`),
  },
  {
    label: 'an interpolation holding an object literal and then a nested template, then the name',
    expect: ['db/report.ts'],
    lands: sqlFile(`export const one = (sql, f) => sql${TICK}select ${D}{f({ a: 1 }, sql${TICK}x${TICK})} from glyphs${TICK};\n`),
  },
  {
    label: 'the symbol inside a longer identifier first, and whole later in the file',
    expect: ['src/later.ts'],
    lands: adds('src/later.ts', 'export const archived_glyphs_table = 1;\nexport const rows = (db) => db.select().from(glyphs_table);\n'),
  },
  {
    label: 'a tag whose name ends in sql (mysql`...glyphs`) is not the sql tag',
    expect: [],
    lands: sqlFile(`export const count = (mysql) => mysql${TICK}select count(*) from glyphs${TICK};\n`),
  },
  {
    label: 'a tag whose name begins with sql (sqlx`...glyphs`) is not the sql tag',
    expect: [],
    lands: sqlFile(`export const count = (sqlx) => sqlx${TICK}select count(*) from glyphs${TICK};\n`),
  },
  {
    label: 'a tracked file the change edited is missing from the lane (deleted, uncommitted)',
    expect: [WRITER],
    lane: { ...READER_EDITED, 'docs/notes.md': 'notes 2\n' },
    lands: [WRITER_EDITED],
    laneAfter: (lane) => unlinkSync(join(lane, 'docs/notes.md')),
    noMerge: true,
  },
];

const made: string[] = [];
const scratch = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const gitIn = (cwd: string) => (...args: string[]) => {
  const result = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString().trim()}`);
  return result.stdout.toString().trim();
};
const write = (dir: string, files: Files) => {
  const git = gitIn(dir);
  for (const [file, body] of Object.entries(files)) {
    if (body === null) {
      git('rm', '-q', '--', file);
      continue;
    }
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), body);
    git('--literal-pathspecs', 'add', '--', file);
  }
};

function run(scene: Scene): string[] {
  const root = scratch('table-scenes-306-');
  const remote = join(root, 'remote.git');
  const lane = join(root, 'lane');
  const other = join(root, 'other');
  gitIn(root)('init', '-q', '--bare', '-b', 'development', remote);
  gitIn(root)('clone', '-q', remote, lane);
  const git = gitIn(lane);
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  write(lane, { ...STANDING, ...(scene.base ?? {}) });
  git('commit', '-q', '-m', 'first');
  git('push', '-q', '-u', 'origin', 'development');
  gitIn(root)('clone', '-q', remote, other);
  const landing = gitIn(other);
  landing('config', 'user.email', 'test@example.com');
  landing('config', 'user.name', 'test');
  git('switch', '-q', '-c', 'fix/glyphs-12');
  write(lane, scene.lane ?? READER_EDITED);
  git('commit', '-q', '-m', 'the change');
  scene.laneAfter?.(lane, git);
  const proofHead = git('rev-parse', 'HEAD');

  const everything: string[] = [];
  for (const files of scene.lands) {
    write(other, files);
    landing('commit', '-q', '-m', 'land upstream');
    landing('push', '-q', 'origin', 'development');
  }
  if (scene.landWith) {
    scene.landWith(other, landing, proofHead);
    landing('commit', '-q', '-m', 'land upstream');
    landing('push', '-q', 'origin', 'development');
  }
  everything.push(
    ...landing('diff', '--no-renames', '--name-only', '-z', `${git('rev-parse', 'origin/development')}`, 'HEAD')
      .split('\0')
      .filter(Boolean),
  );

  const logged: string[] = [];
  const project: Project = {
    repo: 'example/repo',
    remote: 'origin',
    baseBranch: 'development',
    alwaysInvalidates: ['bun.lock', 'db/migrations/'],
    releaseArtifacts: [],
    pathAliases: [],
    sourceExtensions: ['.ts'],
    sharedTables: { declaredIn: ['.sql.ts'], declaration: DECLARATION },
  };
  scene.project?.(project);
  const ctx = { repoRoot: lane, project, log: (line: string) => logged.push(line) } as never;
  const lines: string[] = [];
  const sabotaged = scene.sabotage?.(lane, git);
  if (sabotaged) lines.push(`set up: ${sabotaged}`);

  const ask = (since: string, base?: string): string => {
    logged.length = 0;
    let answer: string;
    try {
      answer = JSON.stringify((staleAgainstBase(ctx, lane, since, base) as string[]).sort());
    } catch (error) {
      answer = `THREW ${(error as Error).message.split('\n')[0].slice(0, 160)}`;
    }
    return answer;
  };
  const before = ask(proofHead);
  const expected =
    scene.expect === 'every' ? JSON.stringify([...everything].sort()) : JSON.stringify([...scene.expect].sort());
  lines.push(`before the merge: ${before}`);
  for (const line of logged) lines.push(`  log: ${line.replace(/[0-9a-f]{10}(?![0-9a-f])/g, '<sha>')}`);
  lines.push(
    `expected under the rule: ${scene.expect === 'every' ? `every incoming file ${expected}` : expected}  ${before === expected ? 'AS EXPECTED' : 'DIFFERS'}`,
  );
  if (!scene.noMerge) {
    const base = git('rev-parse', 'origin/development');
    try {
      git('merge', '-q', '--no-edit', base);
      const across = ask(proofHead, base);
      const fresh = ask(git('rev-parse', 'HEAD'), base);
      lines.push(`after the merge, the same proof: ${across}  ${across === before ? 'same answer' : 'ANSWER MOVED'}`);
      lines.push(`after the merge, a proof made at the merged head: ${fresh}`);
    } catch (error) {
      lines.push(`the lane could not merge the base: ${(error as Error).message.split('\n')[0].slice(0, 120)}`);
    }
  }
  if (scene.note) lines.push(`note: ${scene.note}`);
  return [`${before === expected ? 'ok  ' : 'DIFF'}`, ...lines];
}

const [first, last] = (process.argv[2] ?? `1-${scenes.length}`).split('-').map(Number);
let asExpected = 0;
let ran = 0;
const differing: string[] = [];
for (let index = first; index <= Math.min(last, scenes.length); index++) {
  const scene = scenes[index - 1];
  const id = String(index).padStart(3, '0');
  let lines: string[];
  try {
    lines = run(scene);
  } catch (error) {
    lines = ['DIFF', `SCENE FAILED TO BUILD: ${(error as Error).message.split('\n')[0].slice(0, 200)}`];
  }
  ran++;
  if (lines[0].trim() === 'ok') asExpected++;
  else differing.push(id);
  console.log(`scene ${id}  ${scene.label}`);
  for (const line of lines.slice(1)) console.log(`      ${line}`);
}
for (const dir of made) rmSync(dir, { recursive: true, force: true });
console.log(`${ran} scenes; ${asExpected} answered as the rule expects before the merge; differing: ${differing.join(' ') || 'none'}`);
