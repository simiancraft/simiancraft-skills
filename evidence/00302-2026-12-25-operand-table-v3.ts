// One spelling per row, written into src/index.ts of a small tree beside src/shared.ts and
// src/locales/fr.ts, then walked from src/index.ts. Start it from the root of a checkout; it loads
// that checkout's skills/fix-github-issue/lib/staleness.ts. `followed` is what importClosure
// returns besides the entry; `reported` is whether walkImports lists the entry as holding a
// computed load ("no walkImports" where the checkout has none).
//
// Each row carries what the spelling is, decided by hand before the run:
//   computed   a real module load whose target only the running code knows
//   literal    a real module load of one literal specifier
//   none       no module load at all
//   other      a real computed load through a loader the scan does not read as import() or require()
// The closing tally compares that with the answer. Rows 78 on (added in v2) also say whether Bun's
// own parser accepts the row as a TypeScript file, so a hand-written spelling that is no valid
// source shows.
//
//   bun <this file>
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const lib = await import(join(process.cwd(), 'skills/fix-github-issue/lib/staleness.ts'));

type Kind = 'computed' | 'literal' | 'none' | 'other';
const D = '$' + '{';
const rows: [Kind, string][] = [
  // Computed operands.
  ['computed', "import('./locales/' + name)"],
  ['computed', 'import("./locales/" + name + ".ts")'],
  ['computed', `import(\`./locales/${D}name}.ts\`)`],
  ['computed', `require(\`${D}root}/shared\`)`],
  ['computed', 'import(name)'],
  ['computed', 'require(name)'],
  ['computed', 'require (name)'],
  ['computed', 'import\n  (name)'],
  ['computed', 'import(\n  name,\n)'],
  ['computed', 'import ( name )'],
  ['computed', 'import(/* @vite-ignore */ name)'],
  ['computed', 'import(// chosen at run time\n  name)'],
  ['computed', "import('./locales/' /* then */ + name)"],
  ['computed', "import('./locales/'\n  + name)"],
  ['computed', "import('./shared'.concat(suffix))"],
  ['computed', "require(wide ? './shared' : './locales/fr')"],
  ['computed', 'import(name).then((m) => m.default)'],
  ['computed', "import(name, { with: { type: 'json' } })"],
  ['computed', 'lazy(() => import(path))'],
  ['computed', 'await import(pathToFileURL(entry).href)'],
  ['computed', 'module.require(name)'],
  ['computed', 'require.main.require(name)'],
  ['computed', 'import.meta.require(name)'],
  ['computed', 'const m = cond ? await import(a) : null'],
  ['computed', 'x = [import(a), import(b)]'],
  ['computed', "import('./shared'); import(name)"],
  ['computed', 'import(String.raw`./locales/' + D + 'name}`)'],
  ['computed', "import(('./locales/' + name))"],
  // A comment line the pattern can split many ways (see scan-growth.ts for the time it takes).
  ['computed', `import(\n  ${'/'.repeat(60)}\n  name,\n)`],
  ['computed', `import(\n  // see ${Array.from({ length: 30 }, (_, i) => `https://a.example/${i}`).join(' ')}\n  name,\n)`],
  // One literal, in the forms the scan must keep precise.
  ['literal', "import('./shared')"],
  ['literal', 'require("./shared")'],
  ['literal', 'import(`./shared`)'],
  ['literal', "import(/* webpackChunkName: \"shared\" */ './shared')"],
  ['literal', "import(\n  // the shared chunk\n  './shared',\n)"],
  ['literal', "import('./shared', { with: { type: 'json' } })"],
  ['literal', "import('./shared' /* the shared chunk */)"],
  ['literal', "import('./shared',)"],
  ['literal', "type Shared = typeof import('./shared')"],
  ['literal', "import x = require('./shared')"],
  ['literal', "import { shared } from './shared'"],
  ['literal', "export { shared } from './shared'"],
  ['literal', "import './shared'"],
  ['literal', "require('./shared').shared"],
  ['literal', `import(\n  ${'/'.repeat(60)}\n  './shared',\n)`],
  // One literal, in forms the scan does not read as one (it fails closed on them).
  ['literal', "import(('./shared'))"],
  ['literal', "import('./shared' as string)"],
  ['literal', "import('./sha' + 'red')"],
  ['literal', "require('./it\\'s')"],
  ['literal', 'import(`./shared\\' + D + 'x}`)'],
  // No load at all.
  ['none', '// a dynamic import() is followed when its specifier is a literal'],
  ['none', '// require() is how prose writes the call'],
  ['none', 'store.import(rows)'],
  ['none', 'reimport(rows)'],
  ['none', '$require(rows)'],
  ['none', 'requireAuth(user)'],
  ['none', 'require.resolve(name)'],
  ['none', 'import.meta.resolve(name)'],
  ['none', "import('')"],
  ['none', '// the fields we require (name, email)'],
  ['none', '// call import(name) to load it'],
  ['none', 'const text = "import(name)"'],
  ['none', 'class Store { import(rows) { return rows; } }'],
  ['none', 'function require(name) { return name; }'],
  ['none', 'registry.require(name)'],
  ['none', 'const pattern = /import(x)/'],
  // A real computed load through another loader.
  ['other', "import.meta.glob('./locales/*.ts')"],
  ['other', 'const load = require; load(name)'],
  ['other', 'createRequire(import.meta.url)(name)'],
  ['other', 'require?.(name)'],
  ['other', 'require.call(null, name)'],
  ['other', 'System.import(name)'],
  ['other', '__non_webpack_require__(name)'],
  ['other', 'jest.requireActual(name)'],
  ['other', 'vi.importActual(name)'],
  ['other', 'importScripts(name)'],
  ['other', 'new Worker(new URL(name, import.meta.url))'],
  // Added in v2 (rows 01 to 77 are unchanged). Comments in a load call with a computed operand.
  ['computed', "import /* locale */ ('./locales/' + name)"],
  ['computed', 'require /* locale */ (name)'],
  ['computed', "import(// locale (fr)\n  './locales/' + name)"],
  ['computed', 'import // chosen at run time\n  (name)'],
  ['computed', 'require /* a */ /* b ) */ // c (d)\n  (name)'],
  ['computed', "import(/* locale (fr) */ /* ) */ './locales/' + name)"],
  ['computed', "import('./locales/' /* ) */ + name)"],
  ['computed', "import('./locales/' // )\n  + name)"],
  ['computed', "import('./locales/' as /* ) */ string + name)"],
  // What looks like one literal and is not.
  ['computed', "import('./locales/' as string + name)"],
  ['computed', "import('./locales/' satisfies string + name)"],
  ['computed', "import(('./locales/') + name)"],
  ['computed', "import(('./shared', name))"],
  ['computed', "import('./shared' as string || name)"],
  ['computed', "import(('./shared' as string) ?? name)"],
  ['computed', "import('./shared' as unknown as string + name)"],
  ['computed', "import('./shared' as string in registry ? a : b)"],
  ['computed', "import('./locales/' as string instanceof Object ? a : b)"],
  ['computed', 'import((name))'],
  ['computed', 'import((name) as string)'],
  ['computed', "require('./it\\'s/' + name)"],
  // A quote behind a backslash, then a parenthesis or a comma, inside the literal.
  ['computed', "import('\\')' + name)"],
  ['computed', 'require("./a\\", " + name)'],
  ['computed', 'import(`./a\\`)' + D + 'name}`)'],
  // One literal with a comment, in parentheses, or under a type assertion.
  ['literal', "import /* chunk */ ('./shared')"],
  ['literal', 'require /* chunk */ ("./shared")'],
  ['literal', "import(// locale (fr)\n  './shared')"],
  ['literal', "import((('./shared')))"],
  ['literal', "import('./shared' as const)"],
  ['literal', "import('./shared' as unknown as Locales.Name)"],
  ['literal', "import('./shared' satisfies string)"],
  ['literal', "import(('./shared') as string)"],
  ['literal', "import(('./shared' as string), { with: { type: 'json' } })"],
  ['literal', "import('./shared' /* a */ as /* b ) */ string /* c */)"],
  ['literal', "require(`./shared` as string)"],
  ['literal', "import /* types */ { shared } from './shared'"],
  ['literal', "import './shared'\n(shared)(name)"],
  // One literal under a type the scan does not read (it fails closed on them).
  ['literal', "import('./shared' as Loadable<string>)"],
  ['literal', "import('./shared' as string | undefined)"],
  ['literal', "import('./shared' as string[])"],
  ['literal', "import('./shared' as './shared')"],
  ['literal', "import('./shared'!)"],
  ['literal', "import(<string>'./shared')"],
  // No load at all, with a comment between the word and a parenthesis.
  ['none', '// the modules we import\n(name, email)'],
  ['none', '// what we require /* by contract */ (name)'],
  ['none', 'import /* nothing */ ()'],
  // Other spellings of require itself.
  ['other', 'require!(name)'],
  ['other', '(require)(name)'],
  ['other', '(0, require)(name)'],
  // require called with a type argument, and a line comment ended by a line terminator other than
  // a line feed (a carriage return alone, U+2028, U+2029), each of which ends a comment in JavaScript.
  ['computed', 'require<Locale>(name)'],
  ['computed', 'import(// locale\r  name\n)'],
  ['computed', 'import(// locale\u2028  name\n)'],
  ['computed', "import('./locales/' // then\u2029  + name\n)"],
  ['literal', "require<typeof import('./shared')>('./shared')"],
  // Added in v3 (rows 001 to 131 are unchanged). require behind `!`, `?.`, and type arguments,
  // with a computed operand.
  ['computed', 'require!!(name)'],
  ['computed', 'require ?. /* a */ (name)'],
  ['computed', 'require!<Locale>(name)'],
  ['computed', 'require?.<Locale>(name)'],
  ['computed', 'require<Locale> /* a */ (name)'],
  ['computed', 'require // locale\r  (name)'],
  ['computed', 'require // locale\u2028  (name)'],
  ['computed', "import(// locale\u2029  './locales/' + name\n)"],
  ['computed', "import('./locales\\x2f' + name)"],
  // Behind a spread.
  ['computed', '({ ...import(name) })'],
  ['computed', '({ ...require(name) })'],
  ['computed', '[...(await import(name)).rows]'],
  // The same marks with one literal.
  ['literal', "require!('./shared')"],
  ['literal', "require?.('./shared')"],
  ['literal', "require!!('./shared' as string)"],
  ['literal', "require /* a */ ! /* b */ ('./shared')"],
  ['literal', "import('./shared' as string as const as any)"],
  // One literal whose text is not its value, or under type arguments (the scan fails closed).
  ['literal', "import('.\\u002fshared')"],
  ['literal', 'require("./shar\\u0065d")'],
  ['literal', 'import(`./shared\\\n`)'],
  ['literal', "require<Shared>('./shared')"],
  // No load at all, near the new marks.
  ['none', '// the fields we require! (name, email)'],
  ['none', '// usage: import <file>'],
  ['none', '// what we require <T> to extend'],
  ['none', 'if (rule.require < 3) retry()'],
  ['none', 'const size = rule.require?.length'],
  ['none', 'required!(name)'],
  ['none', "const drive = 'C:\\\\data'"],
  // require taken as a value, or spelled with an escape.
  ['other', '(require as any)(name)'],
  ['other', 'require.apply(null, [name])'],
  ['other', 'requir\\u0065(name)'],
];
const transpiler = new Bun.Transpiler({ loader: 'ts' });
/** Whether Bun's own parser accepts the row as a TypeScript file. */
const parses = (body: string): string => {
  try {
    transpiler.transformSync(body);
    return 'yes';
  } catch {
    return 'no';
  }
};

const made: string[] = [];
const tally = new Map<string, number>();
const count = (key: string) => tally.set(key, (tally.get(key) ?? 0) + 1);

rows.forEach(([kind, body], index) => {
  const root = mkdtempSync(join(tmpdir(), 'operands-225-'));
  made.push(root);
  mkdirSync(join(root, 'src/locales'), { recursive: true });
  writeFileSync(join(root, 'src/index.ts'), `${body}\n`);
  writeFileSync(join(root, 'src/shared.ts'), 'export const shared = 1;\n');
  writeFileSync(join(root, 'src/locales/fr.ts'), "export const hello = 'bonjour';\n");
  const ctx = { project: { pathAliases: [], sourceExtensions: ['.ts'] } };
  const followed = [...lib.importClosure(ctx, root, ['src/index.ts'])]
    .filter((file: string) => file !== 'src/index.ts')
    .sort();
  const reported = lib.walkImports
    ? lib.walkImports(ctx, root, ['src/index.ts']).unresolved.length > 0
      ? 'yes'
      : 'no'
    : 'no walkImports';
  let verdict = '';
  if (lib.walkImports) {
    const follows = followed.includes('src/shared.ts');
    if (kind === 'computed') verdict = reported === 'yes' ? 'fails closed' : 'MISSED';
    if (kind === 'literal')
      verdict = reported === 'yes' ? 'fails closed, though one literal' : follows ? 'followed' : 'NOT FOLLOWED';
    if (kind === 'none') verdict = reported === 'yes' ? 'counted, though no load' : 'ignored';
    if (kind === 'other') verdict = reported === 'yes' ? 'fails closed' : 'not seen';
    count(`${kind}: ${verdict}`);
  }
  const id = String(index + 1).padStart(index >= 131 ? 3 : 2, '0');
  console.log(
    `row ${id}  ${kind.padEnd(8)} ${JSON.stringify(body)}\n        followed=${JSON.stringify(followed)} reported=${reported}${verdict ? `  => ${verdict}` : ''}${index >= 77 ? `  (parses: ${parses(body)})` : ''}`,
  );
});
for (const dir of made) rmSync(dir, { recursive: true, force: true });
console.log(`${rows.length} rows`);
for (const [key, n] of [...tally].sort()) console.log(`  ${String(n).padStart(2)}  ${key}`);
