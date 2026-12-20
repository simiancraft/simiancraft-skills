// Probe for issue #182: asks a checkout's staleness.ts about repositories cut by real git.
//
//   bun 00182-2026-12-20-staleness-three-rows-probe.ts <checkout>
//
// Each case builds a bare remote, a lane whose branch carries the change, and a second clone that
// lands the base's movement after the proof head. It prints what the checkout answered beside what
// issue #182 expects. It always exits 0: it reports, it does not gate.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const checkout = resolve(process.argv[2] ?? '.');
const source = join(checkout, 'skills/fix-github-issue/lib/staleness.ts');

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

const staleness = await import(source);
console.log(`checkout HEAD: ${git(checkout, 'rev-parse', 'HEAD')}`);
console.log(`staleness.ts blob: ${git(checkout, 'hash-object', source)}`);
console.log(`bun ${Bun.version}`);
console.log('');

const scratch: string[] = [];

/** Files the base holds at its first commit, then a lane on a work branch and a clone that lands upstream. */
function repository(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'probe-182-'));
  scratch.push(root);
  const remote = join(root, 'remote.git');
  const lane = join(root, 'lane');
  const other = join(root, 'other');
  git(root, 'init', '-q', '--bare', '-b', 'development', remote);
  git(root, 'clone', '-q', remote, lane);
  git(lane, 'config', 'user.email', 'probe@example.com');
  git(lane, 'config', 'user.name', 'probe');
  for (const [file, body] of Object.entries(files)) write(lane, file, body);
  git(lane, 'add', '.');
  git(lane, 'commit', '-q', '-m', 'first');
  git(lane, 'push', '-q', '-u', 'origin', 'development');
  git(root, 'clone', '-q', remote, other);
  git(other, 'config', 'user.email', 'probe@example.com');
  git(other, 'config', 'user.name', 'probe');
  git(lane, 'switch', '-q', '-c', 'fix/feature-12');
  const ctx = {
    repoRoot: lane,
    project: {
      repo: 'example/repo',
      remote: 'origin',
      baseBranch: 'development',
      alwaysInvalidates: [] as string[],
      releaseArtifacts: [] as string[],
      pathAliases: [],
      sourceExtensions: ['.ts'],
    },
    log: () => {},
  };
  return { ctx, lane, other };
}

function write(cwd: string, file: string, body: string): void {
  mkdirSync(dirname(join(cwd, file)), { recursive: true });
  writeFileSync(join(cwd, file), body);
}

/** The lane commits its change; the answer is the proof head. */
function change(lane: string, files: Record<string, string>): string {
  for (const [file, body] of Object.entries(files)) write(lane, file, body);
  git(lane, 'add', '.');
  git(lane, 'commit', '-q', '-m', 'the change');
  return git(lane, 'rev-parse', 'HEAD');
}

function land(other: string, file: string, body: string): void {
  write(other, file, body);
  git(other, 'add', '.');
  git(other, 'commit', '-q', '-m', `land ${file}`);
  git(other, 'push', '-q', 'origin', 'development');
}

/** Fetch the base in the lane and name the commit it is at. */
function base(lane: string): string {
  git(lane, 'fetch', '-q', 'origin', 'development');
  return git(lane, 'rev-parse', 'origin/development');
}

const BASE_FILES = {
  'src/shared.ts': 'export const shared = 1;\n',
  'src/unrelated.ts': 'export const unrelated = 1;\n',
  'src/feature.ts': 'export const feature = 1;\n',
};

/** Row 3 shape: the change rewrites src/feature.ts (and maybe more); the base then edits src/shared.ts. */
function staleAfterSharedMoves(changed: Record<string, string>): string[] {
  const { ctx, lane, other } = repository(BASE_FILES);
  const proofHead = change(lane, changed);
  land(other, 'src/shared.ts', 'export const shared = 2;\n');
  return staleness.staleAgainstBase(ctx, lane, proofHead, base(lane));
}

type Case = { id: string; what: string; want: string[]; run: () => string[] };

const cases: Case[] = [
  {
    id: '3a',
    what: 'issue row 3: the change uses `require ("./shared")`; the base edits src/shared.ts',
    want: ['src/shared.ts'],
    run: () =>
      staleAfterSharedMoves({
        'src/feature.ts': 'const { shared } = require ("./shared");\nexport const feature = shared;\n',
      }),
  },
  {
    id: '3b',
    what: 'a tab before the parenthesis',
    want: ['src/shared.ts'],
    run: () =>
      staleAfterSharedMoves({
        'src/feature.ts': "const { shared } = require\t('./shared');\nexport const feature = shared;\n",
      }),
  },
  {
    id: '3c',
    what: 'three spaces before the parenthesis',
    want: ['src/shared.ts'],
    run: () =>
      staleAfterSharedMoves({
        'src/feature.ts': "const { shared } = require   ('./shared');\nexport const feature = shared;\n",
      }),
  },
  {
    id: '3d',
    what: 'a line break and indentation before the parenthesis',
    want: ['src/shared.ts'],
    run: () =>
      staleAfterSharedMoves({
        'src/feature.ts': "const { shared } = require\n  ('./shared');\nexport const feature = shared;\n",
      }),
  },
  {
    id: '3e',
    what: 'spaced calls two deep: feature requires ./middle, which requires ./shared',
    want: ['src/shared.ts'],
    run: () =>
      staleAfterSharedMoves({
        'src/feature.ts': 'const { middle } = require ("./middle");\nexport const feature = middle;\n',
        'src/middle.ts': 'const { shared } = require ("./shared");\nexport const middle = shared;\n',
      }),
  },
  {
    id: '3f',
    what: 'control: the tight call `require("./shared")`',
    want: ['src/shared.ts'],
    run: () =>
      staleAfterSharedMoves({
        'src/feature.ts': 'const { shared } = require("./shared");\nexport const feature = shared;\n',
      }),
  },
  {
    id: '3g',
    what: 'control: a spaced call to another module, `require ("./unrelated")`',
    want: [],
    run: () =>
      staleAfterSharedMoves({
        'src/feature.ts':
          'const { unrelated } = require ("./unrelated");\nexport const feature = unrelated;\n',
      }),
  },
  {
    id: '3h',
    what: 'control: a longer identifier, `requires ("./shared")`, is not a require call',
    want: [],
    run: () =>
      staleAfterSharedMoves({
        'src/feature.ts':
          'const requires = (name: string) => name;\nexport const feature = requires ("./shared");\n',
      }),
  },
  {
    id: '3i',
    what: 'landing (behindBeyondNoise): `require ("./version")`; the base edits src/version.ts, a release artifact',
    want: ['src/version.ts'],
    run: () => {
      const { ctx, lane, other } = repository({
        ...BASE_FILES,
        'src/version.ts': "export const version = '1.0.0';\n",
      });
      change(lane, {
        'src/feature.ts': 'const { version } = require ("./version");\nexport const feature = version;\n',
      });
      land(other, 'src/version.ts', "export const version = '1.0.1';\n");
      ctx.project.releaseArtifacts = ['src/version.ts'];
      return staleness.behindBeyondNoise(ctx, lane, base(lane));
    },
  },
  {
    id: '1',
    what: 'issue row 1 (behindBeyondNoise): the base renames an imported src/helper.ts into generated/, a release artifact path',
    want: ['src/helper.ts'],
    run: () => {
      const { ctx, lane, other } = repository({
        ...BASE_FILES,
        'src/helper.ts': 'export const helper = 1;\n',
      });
      change(lane, {
        'src/feature.ts': "import { helper } from './helper';\nexport const feature = helper;\n",
      });
      mkdirSync(join(other, 'generated'), { recursive: true });
      git(other, 'mv', 'src/helper.ts', 'generated/helper.ts');
      git(other, 'commit', '-q', '-m', 'move helper');
      git(other, 'push', '-q', 'origin', 'development');
      ctx.project.releaseArtifacts = ['generated/'];
      return staleness.behindBeyondNoise(ctx, lane, base(lane));
    },
  },
  {
    id: '2',
    what: 'issue row 2 (staleAgainstBase): the change imports `./ shared`; the base edits the root file ` shared.ts`',
    want: [' shared.ts'],
    run: () => {
      const { ctx, lane, other } = repository({
        ' shared.ts': 'export const spaced = 1;\n',
        'feature.ts': 'export const feature = 1;\n',
      });
      const proofHead = change(lane, {
        'feature.ts': "import { spaced } from './ shared';\nexport const feature = spaced;\n",
      });
      land(other, ' shared.ts', 'export const spaced = 2;\n');
      return staleness.staleAgainstBase(ctx, lane, proofHead, base(lane));
    },
  },
];

let matching = 0;
for (const { id, what, want, run } of cases) {
  let got: string;
  try {
    got = JSON.stringify(run());
  } catch (error) {
    got = `threw: ${String(error).split('\n')[0]}`;
  }
  const same = got === JSON.stringify(want);
  if (same) matching++;
  console.log(`[${id}] ${what}`);
  console.log(`     want ${JSON.stringify(want)}  got ${got}  ${same ? 'as expected' : 'DIFFERS'}`);
}
console.log('');
console.log(`${matching} of ${cases.length} answers are what issue #182 expects`);

for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
