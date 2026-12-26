// Scenes for the shared-table freshness rule. Each scene builds a bare remote, a lane on a branch,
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
  // --- The pair, and its controls -------------------------------------------------------------
  { label: 'the base edits the writer of the table the change reads; no import joins them', expect: [WRITER], lands: [WRITER_EDITED] },
  {
    label: 'the same pair with no sharedTables in the config',
    expect: [],
    lands: [WRITER_EDITED],
    project: (project) => delete project.sharedTables,
  },
  { label: 'the base edits a module that names another table', expect: [], lands: [PROMPTS_EDITED] },
  { label: 'the base edits a module that names no table', expect: [], lands: [PLAIN_EDITED] },
  { label: 'the change names no table; the base edits the writer', expect: [], lane: PLAIN_EDITED, lands: [WRITER_EDITED] },
  {
    label: 'a second writer of the table in another folder, added by the base',
    expect: ['src/jobs/sweep.ts'],
    lands: adds('src/jobs/sweep.ts', "import { glyphs_table } from '../../db/models/glyphs/glyphs.sql';\nexport const sweep = (db) => db.delete(glyphs_table);\n"),
  },
  {
    label: 'three base changes at once: the writer, another table, no table',
    expect: [WRITER],
    lands: [{ ...WRITER_EDITED, ...PROMPTS_EDITED, ...PLAIN_EDITED }],
  },
  {
    label: 'two landings, the writer in the first and another table in the second',
    expect: [WRITER],
    lands: [WRITER_EDITED, PROMPTS_EDITED],
  },
  {
    label: 'the table reached as a member of the schema object (schema.glyphs_table)',
    expect: ['src/resolver.ts'],
    lands: adds('src/resolver.ts', 'export const rows = (db, schema) => db.select().from(schema.glyphs_table);\n'),
  },
  {
    label: 'the table reached as a relational query key (db.query.glyphs_table)',
    expect: ['src/resolver.ts'],
    lands: adds('src/resolver.ts', 'export const rows = (db) => db.query.glyphs_table.findMany();\n'),
  },
  {
    label: 'the symbol inside longer identifiers only (archived_glyphs_table, glyphs_tables, $glyphs_table)',
    expect: [],
    lands: adds('src/longer.ts', 'export const archived_glyphs_table = 1;\nexport const glyphs_tables = 2;\nexport const $glyphs_table = 3;\n'),
  },
  {
    label: 'a changed test file that names the table (documented cost: no notion of a test)',
    expect: ['db/models/glyphs/mutation.test.ts'],
    lands: adds('db/models/glyphs/mutation.test.ts', "import { glyphs_table } from './glyphs.sql';\nit('updates', () => expect(glyphs_table).toBeDefined());\n"),
  },
  {
    label: 'a markdown file that spells the symbol (documented cost: text, not syntax)',
    expect: ['docs/notes.md'],
    lands: [{ 'docs/notes.md': 'notes: glyphs_table gained a column\n' }],
  },
  {
    label: 'a markdown file that spells only the SQL name, outside SQL',
    expect: [],
    lands: [{ 'docs/notes.md': 'notes: the glyphs are listed here\n' }],
  },
  {
    label: 'the change edits the declaration file itself; the base edits the writer',
    expect: [WRITER],
    lane: { [SCHEMA_GLYPHS]: "import { pgTable } from '../../pg';\nexport const glyphs_table = pgTable('glyphs', { label: 1 });\n" },
    lands: [WRITER_EDITED],
  },
  {
    label: 'the change declares a new table and reads it; the base edits the glyphs writer',
    expect: [],
    lane: {
      'db/models/icons/icons.sql.ts': "import { pgTable } from '../../pg';\nexport const icons_table = pgTable('icons', {});\n",
      'db/models/icons/query.ts': "import { icons_table } from './icons.sql';\nexport const icons = (db) => db.select().from(icons_table);\n",
    },
    lands: [WRITER_EDITED],
  },
  {
    label: 'the change declares a new table and reads it; the base adds SQL text naming it',
    expect: ['db/report.ts'],
    lane: {
      'db/models/icons/icons.sql.ts': "import { pgTable } from '../../pg';\nexport const icons_table = pgTable('icons', {});\n",
      'db/models/icons/query.ts': "import { icons_table } from './icons.sql';\nexport const icons = (db) => db.select().from(icons_table);\n",
    },
    lands: sqlFile(`export const count = (sql) => sql${TICK}select count(*) from icons${TICK};\n`),
  },

  // --- SQL-only access ------------------------------------------------------------------------
  { label: `sql${TICK}...glyphs${TICK}: the SQL name in a tagged template, no symbol`, expect: ['db/report.ts'], lands: sqlFile(`export const count = (sql) => sql${TICK}select count(*) from glyphs${TICK};\n`) },
  { label: 'the same template naming the other table', expect: [], lands: sqlFile(`export const count = (sql) => sql${TICK}select count(*) from prompts${TICK};\n`) },
  { label: 'a .sql file outside the migrations that names the table', expect: ['scripts/backfill.sql'], lands: adds('scripts/backfill.sql', 'UPDATE glyphs SET label = upper(label);\n') },
  { label: 'a .SQL file (upper-case ending)', expect: ['scripts/BACKFILL.SQL'], lands: adds('scripts/BACKFILL.SQL', 'UPDATE glyphs SET label = upper(label);\n') },
  { label: 'a .sql file naming the other table', expect: [], lands: adds('scripts/backfill.sql', 'UPDATE prompts SET label = upper(label);\n') },
  { label: 'the SQL name in another case (GLYPHS)', expect: ['db/report.ts'], lands: sqlFile(`export const count = (sql) => sql${TICK}SELECT COUNT(*) FROM GLYPHS${TICK};\n`) },
  { label: 'the SQL name quoted and schema-qualified ("public"."glyphs")', expect: ['db/report.ts'], lands: sqlFile(`export const count = (sql) => sql${TICK}select 1 from "public"."glyphs" g${TICK};\n`) },
  { label: 'the SQL name as a column qualifier (glyphs.id)', expect: ['db/report.ts'], lands: sqlFile(`export const ids = (sql) => sql${TICK}select glyphs.id from g${TICK};\n`) },
  { label: 'the SQL name inside a longer word only (glyphs_archive, subglyphs)', expect: [], lands: sqlFile(`export const count = (sql) => sql${TICK}select 1 from glyphs_archive, subglyphs${TICK};\n`) },
  { label: 'a typed tag: sql<number>`...glyphs`', expect: ['db/report.ts'], lands: sqlFile(`export const total = (sql) => sql<number>${TICK}select count(*) from glyphs${TICK};\n`) },
  { label: 'a typed tag with a gap and nested type arguments: sql<Row<number>> `...`', expect: ['db/report.ts'], lands: sqlFile(`export const total = (sql) => sql<Row<number>> ${TICK}select count(*) from glyphs${TICK};\n`) },
  { label: 'a member tag: db.sql`...glyphs`', expect: ['db/report.ts'], lands: sqlFile(`export const count = (db) => db.sql${TICK}select count(*) from glyphs${TICK};\n`) },
  { label: 'a line break between the tag and its template', expect: ['db/report.ts'], lands: sqlFile(`export const count = (sql) => sql\n  ${TICK}select count(*) from glyphs${TICK};\n`) },
  { label: 'a comment between the tag and its template', expect: ['db/report.ts'], lands: sqlFile(`export const count = (sql) => sql /* rows */ ${TICK}select count(*) from glyphs${TICK};\n`) },
  { label: 'a template over several lines', expect: ['db/report.ts'], lands: sqlFile(`export const count = (sql) => sql${TICK}\n  select count(*)\n  from glyphs\n  where true\n${TICK};\n`) },
  { label: 'the name after an interpolation', expect: ['db/report.ts'], lands: sqlFile(`export const one = (sql, id) => sql${TICK}select ${D}{id} from glyphs${TICK};\n`) },
  { label: 'the name after an interpolation that holds an object literal and a string with a brace', expect: ['db/report.ts'], lands: sqlFile(`export const one = (sql, f) => sql${TICK}select ${D}{f({ a: '}' })} from glyphs${TICK};\n`) },
  { label: 'the name after nested sql templates inside an interpolation', expect: ['db/report.ts'], lands: sqlFile(`export const pick = (sql, all) => sql${TICK}select ${D}{all ? sql${TICK}*${TICK} : sql${TICK}id${TICK}} from glyphs${TICK};\n`) },
  { label: 'the name inside a nested template only', expect: ['db/report.ts'], lands: sqlFile(`export const pick = (sql, all) => sql${TICK}select 1 ${D}{all ? sql${TICK}from glyphs${TICK} : sql${TICK}${TICK}}${TICK};\n`) },
  { label: 'the name after an escaped backtick in the template', expect: ['db/report.ts'], lands: sqlFile(`export const count = (sql) => sql${TICK}select '\\${TICK}' from glyphs${TICK};\n`) },
  { label: 'the word after a template that has closed (code, not SQL)', expect: [], lands: sqlFile(`export const one = (sql) => sql${TICK}select 1${TICK};\nexport const glyphs = 1;\n`) },
  { label: "sql.raw('... glyphs'), one literal", expect: ['db/report.ts'], lands: sqlFile("export const rows = (sql) => sql.raw('select id from glyphs');\n") },
  { label: 'sql.raw("... glyphs"), double quotes', expect: ['db/report.ts'], lands: sqlFile('export const rows = (sql) => sql.raw("select id from glyphs");\n') },
  { label: 'sql.raw(`... glyphs`), a template with no interpolation', expect: ['db/report.ts'], lands: sqlFile(`export const rows = (sql) => sql.raw(${TICK}select id from glyphs${TICK});\n`) },
  { label: "sql.identifier('glyphs'), one literal", expect: ['db/report.ts'], lands: sqlFile("export const name = (sql) => sql.identifier('glyphs');\n") },
  { label: "sql.identifier('prompts'), one literal naming the other table", expect: [], lands: sqlFile("export const name = (sql) => sql.identifier('prompts');\n") },
  { label: "sql . raw ( 'glyphs' ), gaps around the member", expect: ['db/report.ts'], lands: sqlFile("export const rows = (sql) => sql . raw ( 'select id from glyphs' );\n") },
  { label: 'the SQL name in a plain string, a comment, and an untagged template', expect: [], lands: sqlFile(`// glyphs\nexport const a = 'glyphs';\nexport const b = ${TICK}select 1 from glyphs${TICK};\n`) },
  { label: 'the query in a plain string handed to db.execute (documented limit)', expect: [], lands: sqlFile("export const rows = (db) => db.execute('select id from glyphs');\n") },
  { label: 'the tag under another name: import { sql as q } (documented limit)', expect: [], lands: sqlFile(`import { sql as q } from 'orm';\nexport const count = () => q${TICK}select count(*) from glyphs${TICK};\n`) },
  {
    label: 'the change names the table in SQL text alone; the base edits the writer (symbol)',
    expect: [WRITER],
    lane: { 'db/report.ts': `export const count = (sql) => sql${TICK}select count(*) from glyphs${TICK};\n` },
    lands: [{ ...WRITER_EDITED, ...PROMPTS_EDITED }],
  },
  {
    label: 'the change is a .sql file naming the table; the base adds a template naming it',
    expect: ['db/report.ts'],
    lane: { 'scripts/backfill.sql': 'UPDATE glyphs SET label = upper(label);\n' },
    lands: sqlFile(`export const count = (sql) => sql${TICK}select count(*) from glyphs${TICK};\n`),
  },

  // --- Removed references -----------------------------------------------------------------------
  { label: 'the base rewrites the writer so it no longer names the table', expect: [WRITER], lands: [{ [WRITER]: 'export const updateGlyph = () => undefined;\n' }] },
  { label: 'the base removes the writer', expect: [WRITER], lands: [{ [WRITER]: null }] },
  {
    label: 'the base moves the writer to another path (both paths are reported)',
    expect: ['db/models/glyphs/mutation.ts', 'db/models/glyphs/write.ts'],
    lands: [{ [WRITER]: null, 'db/models/glyphs/write.ts': STANDING[WRITER] }],
  },
  {
    label: 'the base takes the SQL name out of a template that held it',
    expect: ['db/report.ts'],
    base: { 'db/report.ts': `export const count = (sql) => sql${TICK}select count(*) from glyphs${TICK};\n` },
    lands: sqlFile(`export const count = (sql) => sql${TICK}select 0${TICK};\n`),
  },
  {
    label: 'the base adds the naming in one landing and removes it in the next (net: nothing names it)',
    expect: [],
    lands: [{ [PLAIN]: 'export const format = (value) => glyphs_table;\n' }, { [PLAIN]: STANDING[PLAIN] }],
    note: 'the two landings cancel, so the base did not change the file between the merge base and its tip',
  },
  {
    label: 'the change removes its own last mention of the table; the base edits the writer (documented limit)',
    expect: [],
    lane: { [READER]: 'export const glyphs = () => [];\n' },
    lands: [WRITER_EDITED],
  },
  {
    label: 'the change removes the reader file; the base edits the writer (documented limit)',
    expect: [],
    lane: { [READER]: null },
    lands: [WRITER_EDITED],
  },

  // --- Names built at run time ------------------------------------------------------------------
  { label: 'the base adds sql.identifier(relation), a variable', expect: ['db/dynamic.ts'], lands: adds('db/dynamic.ts', 'export const from = (sql, relation) => sql.identifier(relation);\n') },
  { label: 'the base adds sql.raw(query), a variable', expect: ['db/dynamic.ts'], lands: adds('db/dynamic.ts', 'export const run = (sql, query) => sql.raw(query);\n') },
  { label: "the base adds sql.raw('select ' + columns), a concatenation", expect: ['db/dynamic.ts'], lands: adds('db/dynamic.ts', "export const run = (sql, columns) => sql.raw('select ' + columns);\n") },
  { label: 'the base adds sql.raw(`... ${name}`), an interpolated template', expect: ['db/dynamic.ts'], lands: adds('db/dynamic.ts', `export const run = (sql, name) => sql.raw(${TICK}select 1 from ${D}{name}${TICK});\n`) },
  { label: 'the base adds a run-time name; the change names no table', expect: [], lane: PLAIN_EDITED, lands: adds('db/dynamic.ts', 'export const from = (sql, relation) => sql.identifier(relation);\n') },
  {
    label: 'the base takes a run-time name out of a file that held one',
    expect: ['db/dynamic.ts'],
    base: { 'db/dynamic.ts': 'export const from = (sql, relation) => sql.identifier(relation);\n' },
    lands: adds('db/dynamic.ts', 'export const from = () => null;\n'),
  },
  {
    label: 'the change builds a name at run time; the base edits a module naming the other table',
    expect: [PROMPTS],
    lane: { 'db/dynamic.ts': 'export const run = (sql, query) => sql.raw(query);\n' },
    lands: [PROMPTS_EDITED],
  },
  {
    label: 'the change builds a name at run time; the base edits a module naming no table',
    expect: [],
    lane: { 'db/dynamic.ts': 'export const run = (sql, query) => sql.raw(query);\n' },
    lands: [PLAIN_EDITED],
  },
  {
    label: 'the change builds a name at run time; so does a file the base adds, naming no table',
    expect: ['db/other-dynamic.ts'],
    lane: { 'db/dynamic.ts': 'export const run = (sql, query) => sql.raw(query);\n' },
    lands: adds('db/other-dynamic.ts', 'export const from = (sql, relation) => sql.identifier(relation);\n'),
  },
  { label: "the base adds sql['raw'](query) (documented limit: only .raw and .identifier are read)", expect: [], lands: adds('db/dynamic.ts', "export const run = (sql, query) => sql['raw'](query);\n") },
  { label: 'the base adds sql.unsafe(query), another member (documented limit)', expect: [], lands: adds('db/dynamic.ts', 'export const run = (sql, query) => sql.unsafe(query);\n') },

  // --- The global invalidators and release noise, unchanged -------------------------------------
  { label: 'the base changes the lockfile and the writer: the lockfile answers alone', expect: ['bun.lock'], lands: [{ ...WRITER_EDITED, 'bun.lock': 'lock 2\n' }] },
  {
    label: 'the base adds a migration naming the table; the change names no table',
    expect: ['db/migrations/0002.sql'],
    lane: PLAIN_EDITED,
    lands: adds('db/migrations/0002.sql', 'ALTER TABLE glyphs ADD COLUMN label text;\n'),
  },
  {
    label: 'the base changes a declaration file listed in alwaysInvalidates, and the writer',
    expect: [SCHEMA_PROMPTS],
    lands: [{ ...WRITER_EDITED, [SCHEMA_PROMPTS]: "import { pgTable } from '../../pg';\nexport const prompts_table = pgTable('prompts', { label: 1 });\n" }],
    project: (project) => {
      project.alwaysInvalidates = ['bun.lock', 'db/migrations/', '.sql.ts'];
    },
  },
  {
    label: 'a release artifact that spells the symbol',
    expect: [],
    lands: adds('changelog/next.md', 'glyphs_table gained a column\n'),
    project: (project) => {
      project.releaseArtifacts = ['changelog/'];
    },
  },
  {
    label: 'a release artifact that spells the symbol, and the writer',
    expect: [WRITER],
    lands: [{ ...WRITER_EDITED, 'changelog/next.md': 'glyphs_table gained a column\n' }],
    project: (project) => {
      project.releaseArtifacts = ['changelog/'];
    },
  },
  {
    label: 'a version-only package.json bump, and the writer',
    expect: [WRITER],
    lands: [{ ...WRITER_EDITED, 'package.json': '{\n  "name": "fixture",\n  "version": "1.0.1"\n}\n' }],
  },
  { label: 'a version-only package.json bump alone', expect: [], lands: [{ 'package.json': '{\n  "name": "fixture",\n  "version": "1.0.1"\n}\n' }] },
  {
    label: 'the closure and the tables together: the change imports a helper the base edits, and the base edits the writer',
    expect: [WRITER, 'src/limit.ts'],
    base: { 'src/limit.ts': 'export const limit = 10;\n' },
    lane: { [READER]: "import { limit } from '../../../src/limit';\nimport { glyphs_table } from './glyphs.sql';\nexport const glyphs = (db) => db.select().from(glyphs_table).limit(limit);\n" },
    lands: [{ ...WRITER_EDITED, 'src/limit.ts': 'export const limit = 20;\n' }],
  },

  // --- Scans that cannot be completed -----------------------------------------------------------
  {
    label: 'a path the change edited is a directory in the lane (uncommitted)',
    expect: 'every',
    lane: { 'db/notes.md': 'glyphs_table\n' },
    lands: [PLAIN_EDITED],
    laneAfter: (lane) => {
      unlinkSync(join(lane, 'db/notes.md'));
      mkdirSync(join(lane, 'db/notes.md'));
    },
    noMerge: true,
  },
  {
    label: 'one incoming path is a submodule',
    expect: 'every',
    lands: [],
    landWith: (other, git, laneHead) => {
      writeFileSync(join(other, PLAIN), String(PLAIN_EDITED[PLAIN]));
      git('add', PLAIN);
      git('update-index', '--add', '--cacheinfo', `160000,${laneHead},vendor/lib`);
    },
  },
  {
    label: 'the change itself moves a submodule; the base edits a module naming no table',
    expect: 'every',
    lands: [PLAIN_EDITED],
    laneAfter: (_lane, git) => {
      git('update-index', '--add', '--cacheinfo', `160000,${git('rev-parse', 'HEAD')},vendor/lib`);
      git('commit', '-q', '-m', 'add a submodule');
      // A checkout holds an uninitialised submodule as an empty directory.
      mkdirSync(join(_lane, 'vendor/lib'), { recursive: true });
    },
    note: 'a changed path that is tracked and is not a file: the scan is not judged',
  },
  {
    label: 'one incoming file is larger than the byte cap (16 MiB + 1)',
    expect: 'every',
    lands: adds('assets/large.txt', 'x'.repeat(16 * 1024 * 1024 + 1)),
  },
  {
    label: 'the same large file; the change names no table, so nothing is scanned',
    expect: [],
    lane: PLAIN_EDITED,
    lands: adds('assets/large.txt', 'x'.repeat(16 * 1024 * 1024 + 1)),
  },
  {
    label: 'the declaration pattern derives no table in the lane',
    expect: 'every',
    lands: [PLAIN_EDITED],
    project: (project) => {
      (project.sharedTables as { declaration: string }).declaration = 'model (?<symbol>\\w+) as (?<name>\\w+)';
    },
  },
  {
    label: 'declaredIn matches no file in the lane',
    expect: 'every',
    lands: [PLAIN_EDITED],
    project: (project) => {
      (project.sharedTables as { declaredIn: string[] }).declaredIn = ['schema/'];
    },
  },
  {
    label: 'an incoming blob is missing from the lane (a read that fails unexpectedly)',
    expect: 'every',
    lands: [WRITER_EDITED],
    sabotage: (lane, git) => {
      git('fetch', '-q', 'origin');
      const blob = git('rev-parse', `origin/development:${WRITER}`);
      const loose = join(lane, '.git/objects', blob.slice(0, 2), blob.slice(2));
      if (!existsSync(loose)) return 'the fetched blob is not a loose object; nothing was removed';
      unlinkSync(loose);
      return `removed the fetched blob ${blob.slice(0, 10)} from the lane's object store`;
    },
    noMerge: true,
  },
  {
    label: 'a declaration file is a directory in the lane (uncommitted)',
    expect: 'every',
    lands: [PLAIN_EDITED],
    laneAfter: (lane) => {
      unlinkSync(join(lane, SCHEMA_PROMPTS));
      mkdirSync(join(lane, SCHEMA_PROMPTS));
    },
    noMerge: true,
  },

  // --- Paths and links --------------------------------------------------------------------------
  { label: 'an incoming file whose name git would read as pathspec magic', expect: [':(top) *.ts'], lands: adds(':(top) *.ts', 'export const rows = (db) => db.select().from(glyphs_table);\n') },
  { label: 'an incoming file whose name holds a space and a non-ASCII letter', expect: ['db/gl yphs é.ts'], lands: adds('db/gl yphs é.ts', 'export const rows = (db) => db.select().from(glyphs_table);\n') },
  {
    label: 'the change adds a symbolic link to a file outside the tree that names the table',
    expect: [],
    lane: PLAIN_EDITED,
    lands: [WRITER_EDITED],
    laneAfter: (lane, git) => {
      writeFileSync(join(lane, '..', 'outside.ts'), 'export const rows = (db) => db.select().from(glyphs_table);\n');
      symlinkSync('../../outside.ts', join(lane, 'src/link.ts'));
      git('add', 'src/link.ts');
      git('commit', '-q', '-m', 'add a link');
    },
  },
  {
    label: 'the change adds a symbolic link whose target path spells the symbol',
    expect: [WRITER],
    lane: PLAIN_EDITED,
    lands: [WRITER_EDITED],
    laneAfter: (lane, git) => {
      symlinkSync('../db/glyphs_table', join(lane, 'src/link'));
      git('add', 'src/link');
      git('commit', '-q', '-m', 'add a link');
    },
    note: "a link's text is its target path, which is what git stores for it",
  },
  { label: 'a file with CRLF line ends naming the table in a template', expect: ['db/report.ts'], lands: sqlFile(`export const count = (sql) => sql${TICK}select count(*)\r\nfrom glyphs${TICK};\r\n`) },

  // --- Text the template reader may misread -----------------------------------------------------
  {
    label: 'an interpolation holding a regular expression with a brace, then the name',
    expect: ['db/report.ts'],
    lands: sqlFile(`export const one = (sql, x) => sql${TICK}select ${D}{x.replace(/}/g, '')} from glyphs${TICK};\n`),
  },
  {
    label: 'an interpolation holding a regular expression with a brace and a backtick, then the name',
    expect: ['db/report.ts'],
    lands: sqlFile(`export const one = (sql, x) => sql${TICK}select ${D}{x.replace(/}${TICK}/g, '')} from glyphs${TICK};\n`),
    note: 'the case the hand-off reasoned about and did not build',
  },
  {
    label: 'an interpolation holding a comment with a brace and a backtick, then the name',
    expect: ['db/report.ts'],
    lands: sqlFile(`export const one = (sql, x) => sql${TICK}select ${D}{x /* } ${TICK} */} from glyphs${TICK};\n`),
  },
  {
    label: 'an interpolation holding a comment with an apostrophe, then the name',
    expect: ['db/report.ts'],
    lands: sqlFile(`export const one = (sql, x) => sql${TICK}select ${D}{x /* don't */} from glyphs${TICK};\n`),
  },
  {
    label: 'an interpolation holding a line comment with a brace, then the name on the next line',
    expect: ['db/report.ts'],
    lands: sqlFile(`export const one = (sql, x) => sql${TICK}select ${D}{x // }\n} from glyphs${TICK};\n`),
  },
  {
    label: 'a template after a regular expression literal that holds a backtick',
    expect: ['db/report.ts'],
    lands: sqlFile(`export const tick = /${TICK}/;\nexport const count = (sql) => sql${TICK}select count(*) from glyphs${TICK};\n`),
  },
  {
    label: 'a comment that spells a whole tagged template naming the table',
    expect: ['db/report.ts'],
    lands: sqlFile(`// for example sql${TICK}select 1 from glyphs${TICK}\nexport const label = 1;\n`),
    note: 'documented cost: the scan reads text, so a comment that spells a template counts',
  },

  // --- Added after the first run: type arguments and operands the reader may not get past -------
  { label: 'a typed tag whose type is an object with a semicolon: sql<{ id: number; label: string }[]>`...glyphs`', expect: ['db/report.ts'], lands: sqlFile(`export const rows = (sql) => sql<{ id: number; label: string }[]>${TICK}select json_agg(g) from glyphs g${TICK};\n`) },
  { label: 'the same type written with a comma: sql<{ id: number, label: string }[]>`...glyphs`', expect: ['db/report.ts'], lands: sqlFile(`export const rows = (sql) => sql<{ id: number, label: string }[]>${TICK}select json_agg(g) from glyphs g${TICK};\n`) },
  { label: 'a typed tag whose type spans lines with semicolons', expect: ['db/report.ts'], lands: sqlFile(`export const rows = (sql) => sql<{\n  id: number;\n  label: string;\n}>${TICK}select row_to_json(g) from glyphs g${TICK};\n`) },
  { label: 'a typed tag whose type holds an arrow: sql<() => number>`...glyphs`', expect: ['db/report.ts'], lands: sqlFile(`export const rows = (sql) => sql<() => number>${TICK}select 1 from glyphs${TICK};\n`) },
  {
    label: 'the change itself names the table only under a typed tag whose type holds a semicolon; the base edits the writer',
    expect: [WRITER],
    lane: { 'db/report.ts': `export const rows = (sql) => sql<{ id: number; label: string }[]>${TICK}select json_agg(g) from glyphs g${TICK};\n` },
    lands: [WRITER_EDITED],
  },
  { label: "sql.identifier('public', 'glyphs'): the table is the second operand", expect: ['db/report.ts'], lands: sqlFile("export const name = (sql) => sql.identifier('public', 'glyphs');\n") },
  { label: "sql.raw('... \\'x\\' ... glyphs'): a literal that holds a backslash is read as built at run time", expect: ['db/report.ts'], lands: sqlFile("export const rows = (sql) => sql.raw('select \\'x\\' from glyphs');\n") },
  { label: "sql.raw('select ' + 'id from glyphs'): two literals joined are read as built at run time", expect: ['db/report.ts'], lands: sqlFile("export const rows = (sql) => sql.raw('select ' + 'id from glyphs');\n") },
  { label: 'an interpolation holding a line comment with a brace and a backtick, then the name', expect: ['db/report.ts'], lands: sqlFile(`export const one = (sql, x) => sql${TICK}select ${D}{x // } ${TICK}\n} from glyphs${TICK};\n`) },
  { label: 'sql?.raw(query), an optional member', expect: ['db/dynamic.ts'], lands: adds('db/dynamic.ts', 'export const run = (sql, query) => sql?.raw(query);\n') },
  { label: 'sql.raw?.(query), an optional call', expect: ['db/dynamic.ts'], lands: adds('db/dynamic.ts', 'export const run = (sql, query) => sql.raw?.(query);\n') },
  { label: 'sql.raw<Row>(query), a member with type arguments', expect: ['db/dynamic.ts'], lands: adds('db/dynamic.ts', 'export const run = (sql, query) => sql.raw<Row>(query);\n') },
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
