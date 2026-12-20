/**
 * Probe for issue #183, through the command an adopter runs:
 *
 *   bun 00183-2026-12-20-closure-cli-probe.ts <checkout>
 *
 * Builds a scratch git repository in the React Native shape (one specifier, a different file on
 * each platform), writes a `burn-down-github-issues.config.ts` into it, and runs the given
 * checkout's `skills/burn-down-github-issues/loop.ts --closure src/screen.tsx` from inside it,
 * once per config variant. `--closure` reads the config through `loadProjectConfig`, prints the
 * import closure, and exits; it runs no agent and contacts no network. Nothing outside the
 * temporary directory is written.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const checkout = resolve(process.argv[2] ?? '');
if (!process.argv[2]) {
  console.error('usage: bun <probe> <checkout>');
  process.exit(2);
}

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0)
    throw new Error(`git ${args.join(' ')} in ${cwd}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

const TREE: Record<string, string> = {
  'src/screen.tsx': [
    "import { uri } from './resolve-image-uri';",
    "import { Button } from './button';",
    "import { icons } from './icons';",
    "import { theme } from '~/lib/theme';",
    "import { View } from 'react-native';",
    'export const screen = [uri, Button, icons, theme, View];',
    '',
  ].join('\n'),
  'src/resolve-image-uri.ts': "export const uri = 'native';\n",
  'src/resolve-image-uri.web.ts': "import { origin } from './origin';\nexport const uri = origin;\n",
  'src/origin.ts': "export const origin = 'web';\n",
  'src/button.ios.tsx': 'export const Button = 1;\n',
  'src/button.android.tsx': 'export const Button = 2;\n',
  'src/icons/index.ts': 'export const icons = 1;\n',
  'src/icons/index.native.ts': 'export const icons = 2;\n',
  'lib/theme.ts': 'export const theme = 1;\n',
  'lib/theme.web.ts': 'export const theme = 2;\n',
  'src/unrelated.web.ts': 'export const unrelated = 1;\n',
};

/** The config an adopter writes, with the one line under test supplied by the caller. */
const config = (platformLine: string) => `export default {
  project: {
    name: 'scratch',
    repo: 'example/scratch',
    remote: 'origin',
    baseBranch: 'main',
    evidenceBranch: '__evidence_locker__',
    checkCommand: 'true',
    installCommand: 'true',
    conventionDocs: [],
    sizingScale: 'points',
    sharedServices: [],
    portBase: 46000,
    portSpan: 1000,
    pathAliases: [{ prefix: '~/', dir: '.' }],
    sourceExtensions: ['.ts', '.tsx'],
${platformLine}    alwaysInvalidates: ['package.json'],
    touchPaths: { migration: [], ci: [] },
    worktreeRoot: '../lanes',
  },
};
`;

const variants: Array<{ name: string; line: string }> = [
  { name: 'no platformExtensions key', line: '' },
  {
    name: "platformExtensions: ['.web', '.native', '.ios', '.android']",
    line: "    platformExtensions: ['.web', '.native', '.ios', '.android'],\n",
  },
  { name: "platformExtensions: ['.web']", line: "    platformExtensions: ['.web'],\n" },
  { name: 'platformExtensions: []', line: '    platformExtensions: [],\n' },
  { name: "platformExtensions: ['web'] (no leading dot)", line: "    platformExtensions: ['web'],\n" },
  { name: "platformExtensions: '.web' (not an array)", line: "    platformExtensions: '.web',\n" },
  { name: "platformExtensions: ['.web.ts'] (two extensions)", line: "    platformExtensions: ['.web.ts'],\n" },
];

console.log(`checkout HEAD: ${git(checkout, 'rev-parse', 'HEAD')}`);
for (const file of ['skills/fix-github-issue/lib/staleness.ts', 'skills/fix-github-issue/lib/config.ts']) {
  console.log(
    `${file} blob at HEAD ${git(checkout, 'rev-parse', `HEAD:${file}`)}, on disk ${git(checkout, 'hash-object', file)}`,
  );
}
console.log(`bun ${Bun.version}`);
console.log('');
console.log('scratch tree:');
for (const path of Object.keys(TREE).sort()) console.log(`  ${path}`);

const root = mkdtempSync(join(tmpdir(), 'probe-183-cli-'));
try {
  const repo = join(root, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  for (const [path, content] of Object.entries(TREE)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  for (const variant of variants) {
    writeFileSync(join(repo, 'burn-down-github-issues.config.ts'), config(variant.line));
    const run = Bun.spawnSync(
      ['bun', join(checkout, 'skills/burn-down-github-issues/loop.ts'), '--closure', 'src/screen.tsx'],
      { cwd: repo, stdout: 'pipe', stderr: 'pipe' },
    );
    const clean = (text: string) =>
      text
        .replaceAll(repo, '<scratch>')
        .replace(/^\d\d:\d\d:\d\d {2}/gm, '')
        .trimEnd();
    console.log('');
    console.log(`== ${variant.name}`);
    console.log('$ bun <checkout>/skills/burn-down-github-issues/loop.ts --closure src/screen.tsx');
    const out = clean(run.stdout.toString());
    const err = clean(run.stderr.toString());
    if (out) console.log(out);
    if (err) console.log(err.replace(/^/gm, 'stderr: '));
    console.log(`exit ${run.exitCode}`);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
