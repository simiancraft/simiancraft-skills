// Is a load whose quoted prefix holds a quote behind a backslash a real load, and does the walk
// report it? For each expression this writes a small tree, runs the expression with Bun in a child
// process (so the module it loads prints its own export), and then asks the checkout's walkImports
// about the same file. Start it from the root of a checkout that has walkImports; it loads that
// checkout's skills/fix-github-issue/lib/staleness.ts.
//
//   bun <this file>
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const lib = await import(join(process.cwd(), 'skills/fix-github-issue/lib/staleness.ts'));
const D = '$' + '{';

// [the folder the locale sits in, the expression that loads it, given name = 'fr']
const rows: [string, string][] = [
  ['locales', "import('./locales/' + name)"],
  ["locales')", "import('./locales\\')/' + name)"],
  ['locales",', 'require("./locales\\",/" + name)'],
  ['locales`)', `import(\`./locales\\\`)/${D}name}\`)`],
  ["it's", "require('./it\\'s/' + name)"],
];

let missed = 0;
rows.forEach(([folder, expression], index) => {
  const root = mkdtempSync(join(tmpdir(), 'escaped-quote-225-'));
  const write = (file: string, body: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), body);
  };
  write(`src/${folder}/fr.ts`, "export const hello = 'bonjour';\n");
  write('src/index.ts', `export const load = (name: string) => ${expression};\n`);
  write(
    'src/run.ts',
    "import { load } from './index';\nconst loaded = await load('fr');\nconsole.log(loaded.hello);\n",
  );
  const run = Bun.spawnSync(['bun', join(root, 'src/run.ts')], { stdout: 'pipe', stderr: 'pipe' });
  const ran = run.exitCode === 0 ? `prints ${run.stdout.toString().trim()}` : `exit ${run.exitCode}`;
  const walk = lib.walkImports({ project: { pathAliases: [], sourceExtensions: ['.ts'] } }, root, ['src/index.ts']);
  const reported = walk.unresolved.includes('src/index.ts');
  const reaches = [...walk.files].includes(`src/${folder}/fr.ts`);
  if (run.exitCode === 0 && !reported && !reaches) missed += 1;
  console.log(
    `row ${index + 1}  ${expression}\n       run with name = 'fr': ${ran} (the export of src/${folder}/fr.ts)\n       walkImports: reported as a computed load = ${reported ? 'yes' : 'no'}; reaches src/${folder}/fr.ts = ${reaches ? 'yes' : 'no'}${run.exitCode === 0 && !reported && !reaches ? '  => a real load the walk neither reports nor follows' : ''}`,
  );
  rmSync(root, { recursive: true, force: true });
});
console.log(`${rows.length} rows, ${missed} real loads the walk neither reports nor follows`);
