// A load call straight after a spread, and what sits beside it: is each spelling a real module
// load, and what does the walk say? Same shape as 00302-2026-12-25-real-load.ts. For each row this
// writes a small tree whose locale module prints a line when it is evaluated, runs the row with Bun
// in a child process, and then asks the checkout's walkImports about the same file. A row is a real
// load when the child prints the locale module's line. Start it from the root of a checkout that
// has walkImports; it loads that checkout's skills/fix-github-issue/lib/staleness.ts.
//
// Groups (set by hand before the first run):
//   spread     a computed load straight after three dots
//   gap        the same with something between the dots and the word, or around the call
//   literal    one literal under a spread
//   crossed    a spread crossed with the rules of the earlier commits
//   property   a property or a longer name, which is not the loader
//   text       the three dots and the word in a comment or a string
//   invalid    not valid source
//
//   bun <this file>
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const lib = await import(join(process.cwd(), 'skills/fix-github-issue/lib/staleness.ts'));
const D = '$' + '{';
const CR = '\r';
const T = '`';

const STORE =
  "const store = { import: (name: string) => name };\nconst stores = [store];\nconst importRows = (name: string) => name;\nconst reimport = (name: string) => name;\n";
const STORE_CLASS =
  'class Store {\n  #rows = 1;\n  #import(name: string) {\n    return name + this.#rows;\n  }\n  load(name: string) {\n    return this.#import(name);\n  }\n}\n';

// [group, the folder the locale sits in, lines above the loader, the expression given name = 'fr']
const rows: [string, string, string, string][] = [
  ['spread', 'locales', '', "({ ...import('./locales/' + name) })"],
  ['spread', 'locales', '', "({...import('./locales/' + name)})"],
  ['spread', 'locales', '', "({ first: 1, ...import('./locales/' + name) })"],
  ['spread', 'locales', '', "[...import('./locales/' + name)]"],
  ['spread', 'locales', '', "[0, ...import('./locales/' + name)]"],
  ['spread', 'locales', '', "Math.max(...import('./locales/' + name))"],
  ['spread', 'locales', '', "Math.max(0, ...import('./locales/' + name))"],
  ['spread', 'locales', '', "new Array(...import('./locales/' + name))"],
  ['spread', 'locales', '', "({ ...{ ...import('./locales/' + name) } })"],
  ['spread', 'locales', '', `({ ...import(${T}./locales/${D}name}.ts${T}) })`],
  ['spread', 'locales', "const path = './locales/fr.ts';\n", '({ ...import(path) })'],
  ['spread', 'locales', '', "[...import('./locales/' + name) as never]"],
  ['spread', 'locales', '', "({ ...import('./locales/' + name).then((module) => module) })"],
  ['gap', 'locales', '', "({ ...import /* locale */ ('./locales/' + name) })"],
  ['gap', 'locales', '', "({ ...import\n  ('./locales/' + name) })"],
  ['gap', 'locales', '', "({ ...import(// locale\n  './locales/' + name) })"],
  ['gap', 'locales', '', "({ ...import(/* locale */ './locales/' + name) })"],
  ['gap', 'locales', '', "({ ... import('./locales/' + name) })"],
  ['gap', 'locales', '', "({ ...\n  import('./locales/' + name) })"],
  ['gap', 'locales', '', "({ .../* locale */import('./locales/' + name) })"],
  ['gap', 'locales', '', "({ ...(import('./locales/' + name)) })"],
  ['gap', 'locales', '', "(async () => ({ ...await import('./locales/' + name) }))()"],
  ['literal', 'locales', '', "({ ...import('./locales/fr.ts') })"],
  ['literal', 'locales', '', "[...import('./locales/fr.ts')]"],
  ['literal', 'locales', '', "Math.max(...import('./locales/fr.ts'))"],
  ['literal', 'locales', '', "({ ...import(('./locales/fr.ts' as string)) })"],
  ['literal', 'locales', '', `({ ...import(${T}./locales/fr.ts${T}) })`],
  ['literal', 'locales', '', "({ ...import('./locales/fr.ts' /* the French one */) })"],
  ['crossed', "locales')", '', "({ ...import('./locales\\')/' + name) })"],
  ['crossed', 'locales', '', `({ ...import(// locale${CR}'./locales/' + name\n) })`],
  ['crossed', 'locales', '', "({ ...import('.\\u002flocales/fr.ts') })"],
  ['crossed', 'locales', '', "({ ...import(('./nowhere.ts', './locales/' + name)) })"],
  ['crossed', 'locales', '', "({ ...import('./locales/'.concat(name)) })"],
  ['crossed', 'locales', '', "({ ...require('./locales/' + name) })"],
  ['crossed', 'locales', '', "({ ...require!('./locales/' + name) })"],
  ['crossed', 'locales', '', "({ ...require?.('./locales/' + name) })"],
  ['crossed', 'locales', '', "({ ...require<any>('./locales/' + name) })"],
  ['crossed', 'locales', '', "[...module.require('./locales/' + name)]"],
  ['crossed', 'locales', '', "({ ...import.meta.require('./locales/' + name) })"],
  ['property', 'locales', STORE, 'store.import(name)'],
  ['property', 'locales', STORE, 'store?.import(name)'],
  ['property', 'locales', STORE, 'stores[0].import(name)'],
  ['property', 'locales', STORE, '({ ...store.import(name) })'],
  ['property', 'locales', STORE, '[...store.import(name)]'],
  ['property', 'locales', STORE, '({ ...store }).import(name)'],
  ['property', 'locales', STORE, '[...stores].pop()?.import(name)'],
  ['property', 'locales', STORE, '({ ...importRows(name) })'],
  ['property', 'locales', STORE, '({ ...reimport(name) })'],
  ['property', 'locales', STORE, 'store\n  .import(name)'],
  ['property', 'locales', STORE, 'store. import(name)'],
  ['property', 'locales', STORE, 'store.\n  import(name)'],
  ['property', 'locales', STORE, 'store./* rows */import(name)'],
  ['property', 'locales', '', '(1..import as unknown as (name: string) => string)?.(name)'],
  ['property', 'locales', STORE_CLASS, 'new Store().load(name)'],
  ['text', 'locales', '', 'name /* rows...import(name) */'],
  ['text', 'locales', '', 'name // rows...import(name)'],
  ['text', 'locales', '', "'loading...import(' + name + ')'"],
  ['text', 'locales', '', `${T}loading...import(${D}name})${T}`],
  ['text', 'locales', '', 'name /* wait... import (name) */'],
  ['text', 'locales', '', 'name /* rows.import(name) */'],
  ['text', 'locales', '', 'name /* import(name) */'],
  ['invalid', 'locales', '', "({ ....import('./locales/' + name) })"],
  ['invalid', 'locales', '', "1...import('./locales/' + name)"],
  ['invalid', 'locales', STORE, 'store...import(name)'],
];

const show = (text: string) => text.replaceAll(CR, '<CR>').replaceAll('\n', '<LF>');

const tally = new Map<string, number>();
const count = (key: string) => tally.set(key, (tally.get(key) ?? 0) + 1);

rows.forEach(([group, folder, above, expression], index) => {
  const root = mkdtempSync(join(tmpdir(), 'spread-load-225-'));
  const write = (file: string, body: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), body);
  };
  const locale = `src/${folder}/fr.ts`;
  write(locale, "console.log('the locale module ran');\nexport const hello = 'bonjour';\n");
  write('src/index.ts', `${above}export const load = (name: string) => ${expression};\n`);
  write(
    'src/run.ts',
    "import { load } from './index';\ntry {\n  await load('fr');\n} catch (error) {\n  console.log(`threw ${(error as Error).name}`);\n}\nawait new Promise((done) => setTimeout(done, 100));\n",
  );
  const run = Bun.spawnSync(['bun', join(root, 'src/run.ts')], { stdout: 'pipe', stderr: 'pipe' });
  const out = run.stdout.toString();
  const loaded = out.includes('the locale module ran');
  const ran = loaded
    ? `the locale module ran${out.includes('threw') ? ` (then ${out.trim().split('\n').pop()})` : ''}`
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
    `row ${String(index + 1).padStart(2, '0')}  ${group.padEnd(8)} ${show(above ? `[${above.split('\n')[0]} ...] ` : '')}${show(expression)}\n        run with name = 'fr': ${ran}\n        walkImports: reported as a computed load = ${reported ? 'yes' : 'no'}; reaches ${show(locale)} = ${reaches ? 'yes' : 'no'}  => ${verdict}`,
  );
  rmSync(root, { recursive: true, force: true });
});
console.log(`${rows.length} rows`);
for (const [key, n] of [...tally].sort()) console.log(`  ${String(n).padStart(2)}  ${key}`);
