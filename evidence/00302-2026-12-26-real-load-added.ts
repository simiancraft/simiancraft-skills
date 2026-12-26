// Spellings added on 2026-12-26 to the rows of 00302-2026-12-25-real-load.ts, which this file copies
// but for the row list: is each a real module load under Bun, and does the walk report it?
// Groups:
//   sequence   a comma expression in parentheses, whose value is its last operand
//   goes-on    a quoted prefix that goes on in a way the earlier rows did not spell
//   literal    one literal the scan may or may not read as one
//   before     what stands directly before the word import
//   spread     import() behind a spread, and the spellings beside it
//
//   bun <this file>     from the root of a checkout that has walkImports
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const lib = await import(join(process.cwd(), 'skills/fix-github-issue/lib/staleness.ts'));
const D = '$' + '{';
const CR = '\r';
const LS = '\u2028';
const PS = '\u2029';

// [group, the folder the locale sits in, the expression that loads it given name = 'fr']
const rows: [string, string, string][] = [
  ['sequence', 'locales', "import(('./nowhere.ts', './locales/' + name))"],
  ['sequence', 'locales', "import(('./nowhere.ts' as string, './locales/' + name))"],
  ['sequence', 'locales', "require(('./nowhere.ts', './locales/' + name))"],
  ['goes-on', 'locales', "import('./locales/'.concat(name))"],
  ['goes-on', 'locales', "import(('./locales/') + name)"],
  ['goes-on', 'locales', "import('./locales/' as string\n  + name)"],
  ['goes-on', 'locales', "import('./locales/' as string /* then */ + name)"],
  ['goes-on', 'locales', "import('./locales/' satisfies string + name)"],
  ['goes-on', 'locales', "import('./locales/' as\n// the type\nstring + name)"],
  ['goes-on', 'locales', "import(/* a */ ( /* b */ './locales/' /* c */ ) /* d */ + /* e */ name)"],
  ['goes-on', 'locales', "import(name === 'fr' ? './locales/fr.ts' : './locales/' + name)"],
  ['goes-on', 'locales', "import('./locales/' + name, { with: {} })"],
  ['literal', 'locales', "import('./locales/fr.ts'!)"],
  ['literal', 'locales', "import('./locales/fr.ts' as string satisfies string)"],
  ['literal', 'locales', "import(('./locales/fr.ts' as string), { with: {} })"],
  ['before', 'locales', "void import('./locales/' + name)"],
  ['before', 'locales', "typeof import('./locales/' + name)"],
  ['before', 'locales', "name?import('./locales/' + name):0"],
  ['before', 'locales', "[...'ab', import('./locales/' + name)]"],
  ['spread', 'locales', "[...import('./locales/' + name)]"],
  ['spread', 'locales', "Math.max(...import('./locales/' + name))"],
  ['spread', 'locales', "({ .../* why */import('./locales/' + name) })"],
  ['spread', 'locales', "({ ... import('./locales/' + name) })"],
  ['spread', 'locales', "({ ...(import('./locales/' + name)) })"],
  ['spread', 'locales', "(async () => ({ ...(await import('./locales/' + name)) }))()"],
  ['spread', 'locales', "(async () => ({ ...await import('./locales/' + name) }))()"],
];

const show = (text: string) =>
  text.replaceAll(CR, '<CR>').replaceAll(LS, '<U+2028>').replaceAll(PS, '<U+2029>').replaceAll('\n', '<LF>');

const tally = new Map<string, number>();
const count = (key: string) => tally.set(key, (tally.get(key) ?? 0) + 1);

rows.forEach(([group, folder, expression], index) => {
  const root = mkdtempSync(join(tmpdir(), 'real-load-225-'));
  const write = (file: string, body: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), body);
  };
  const locale = `src/${folder}/fr.ts`;
  write(locale, "console.log('the locale module ran');\nexport const hello = 'bonjour';\n");
  write('src/index.ts', `export const load = (name: string) => ${expression};\n`);
  write(
    'src/run.ts',
    "import { load } from './index';\ntry {\n  await load('fr');\n} catch (error) {\n  console.log(`threw ${(error as Error).name}`);\n}\nawait new Promise((done) => setTimeout(done, 100));\n",
  );
  const run = Bun.spawnSync(['bun', join(root, 'src/run.ts')], { stdout: 'pipe', stderr: 'pipe' });
  const out = run.stdout.toString();
  const loaded = out.includes('the locale module ran');
  const ran = loaded
    ? `the child printed: ${out.trim().split('\n').join(' | ')}`
    : run.exitCode === 0
      ? `the locale module did not run${out.includes('threw') ? ` (${out.trim().split('\n').pop()})` : ''}`
      : `did not start (exit ${run.exitCode}: ${run.stderr.toString().split('\n').find((line) => /error/i.test(line))?.trim().slice(0, 90) ?? 'no error line'})`;
  const walk = lib.walkImports({ project: { pathAliases: [], sourceExtensions: ['.ts'] } }, root, ['src/index.ts']);
  const reported = walk.unresolved.includes('src/index.ts');
  const reaches = [...walk.files].includes(locale);
  const verdict = !loaded
    ? reported
      ? 'no load; reported anyway'
      : 'no load; not reported'
    : reported
      ? 'a real load, reported'
      : reaches
        ? 'a real load, followed'
        : 'A REAL LOAD THE WALK NEITHER REPORTS NOR FOLLOWS';
  count(`${group}: ${verdict}`);
  console.log(
    `row ${String(index + 1).padStart(2, '0')}  ${group.padEnd(8)} ${show(expression)}\n        run with name = 'fr': ${ran}\n        walkImports: reported as a computed load = ${reported ? 'yes' : 'no'}; reaches ${show(locale)} = ${reaches ? 'yes' : 'no'}  => ${verdict}`,
  );
  rmSync(root, { recursive: true, force: true });
});
console.log(`${rows.length} rows`);
for (const [key, n] of [...tally].sort()) console.log(`  ${String(n).padStart(2)}  ${key}`);
