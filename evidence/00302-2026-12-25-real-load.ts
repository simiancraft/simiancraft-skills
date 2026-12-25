// Is each spelling a real module load, and does the walk report it? For each row this writes a
// small tree whose locale module prints a line when it is evaluated, runs the row with Bun in a
// child process, and then asks the checkout's walkImports about the same file. A row is a real
// load when the child prints the locale module's line. Start it from the root of a checkout that
// has walkImports; it loads that checkout's skills/fix-github-issue/lib/staleness.ts.
//
// Groups:
//   revision   the spellings the commit under proof adds to the scan
//   value      `require` taken as a value, or spelled with an escape (stated as not seen)
//   probe      spellings tried in this proof
//
//   bun <this file>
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
  ['revision', 'locales', "require<any>('./locales/' + name)"],
  ['revision', 'locales', "require!('./locales/' + name)"],
  ['revision', 'locales', "require!!('./locales/' + name)"],
  ['revision', 'locales', "require?.('./locales/' + name)"],
  ['revision', 'locales', "require!<any>('./locales/' + name)"],
  ['revision', 'locales', "require /* a */ ?. /* b */ ('./locales/' + name)"],
  ['revision', 'locales', "require?.<any>('./locales/' + name)"],
  ['revision', 'locales', `import(// pick${CR}'./locales/' + name\n)`],
  ['revision', 'locales', `import(// pick${LS}'./locales/' + name\n)`],
  ['revision', 'locales', `import(// pick${PS}'./locales/' + name\n)`],
  ['revision', 'locales', `require // pick${CR}('./locales/' + name)`],
  ['revision', 'locales', `require // pick${LS}('./locales/' + name)`],
  ['revision', 'locales\n', `import(\`./locales${CR}/fr.ts\`)`],
  ['revision', 'locales\n', `import(\`./locales${CR}\n/fr.ts\`)`],
  ['revision', 'locales', "import('.\\u002flocales/fr.ts')"],
  ['revision', 'locales', "require('./locales\\x2ffr.ts')"],
  ['value', 'locales', "(require)('./locales/' + name)"],
  ['value', 'locales', "(0, require)('./locales/' + name)"],
  ['value', 'locales', "(require as any)('./locales/' + name)"],
  ['value', 'locales', "require.call(null, './locales/' + name)"],
  ['value', 'locales', "require.apply(null, ['./locales/' + name])"],
  ['value', 'locales', "requir\\u0065('./locales/' + name)"],
  ['value', 'locales', "((load: typeof require) => load('./locales/' + name))(require)"],
  ['probe', 'locales', "({ ...import('./locales/' + name) })"],
  ['probe', 'locales', "({ ...require('./locales/' + name) })"],
  ['probe', 'locales', "[...[import('./locales/' + name)]]"],
  ['probe', 'locales', "import.defer('./locales/' + name)"],
  ['probe', 'locales', "import.source('./locales/' + name)"],
  ['probe', 'locales', "import.meta.require('./locales/' + name)"],
  ['probe', 'locales', "module.require('./locales/' + name)"],
  ['probe', 'locales', "require\n!\n?.\n('./locales/' + name)"],
  ['probe', 'locales', "require?.<any>!('./locales/' + name)"],
  ['probe', 'locales', "import('./locales/' as string + name)"],
  ['probe', 'locales', "import(<string>('./locales/' + name))"],
  ['probe', 'locales', "import('./locales/fr.ts' as string as const as any)"],
  ['probe', 'locales', `import(\`./locales/\` + name)`],
  ['probe', 'locales', `import(\`./locales/${D}name}\`)`],
  ['probe', 'locales', "new Function('name', 'return import(\"./locales/\" + name)')(name)"],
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
    `row ${String(index + 1).padStart(2, '0')}  ${group.padEnd(8)} ${show(expression)}\n        run with name = 'fr': ${ran}\n        walkImports: reported as a computed load = ${reported ? 'yes' : 'no'}; reaches ${show(locale)} = ${reaches ? 'yes' : 'no'}  => ${verdict}`,
  );
  rmSync(root, { recursive: true, force: true });
});
console.log(`${rows.length} rows`);
for (const [key, n] of [...tally].sort()) console.log(`  ${String(n).padStart(2)}  ${key}`);
