/**
 * Runs the real `catchUp` of `skills/fix-github-issue/lib/pipeline.ts`, from whatever checkout this
 * is started in, over temporary repositories: a base, a lane in a linked worktree whose one commit
 * edits `src/feature.ts` (the provider), and a base that then moves. It prints what `catchUp` says
 * and returns: the overlap, whether the lane's own change survived, and whether the lane's head
 * moved and reached the remote.
 *
 * Start it from the root of a checkout: `bun <this file>`. It names nothing the change adds, so the
 * same file runs at two commits. The repository, the worktree layout, the tracker stand-in, and the
 * context are the ones `stop.test.ts` drives `catchUp` with; no network and no real tracker.
 *
 * Version 2: scenes 01 to 10 are the first version's, unchanged and in the same order; scenes from
 * 11 on are new. A scene can also remove tracked files from the lane's worktree before `catchUp`
 * is called (`missing`).
 *
 * Version 3: scenes 01 to 14 are the second version's, unchanged and in the same order; scenes from
 * 15 on are new. A scene can hold symbolic links from the first commit (`symlinks`) and make them
 * in the base's movement (`baseLinks`).
 *
 * Version 4: scenes 01 to 19 are the third version's, unchanged and in the same order; scenes from
 * 20 on are new: a link to a module the lane deleted, a path beneath a directory link the lane
 * deleted, and the resolver-order control for each.
 *
 * Version 5: scenes 01 to 24 are the fourth version's, unchanged and in the same order; scenes from
 * 25 on are new: a link whose destination climbs with `..` out of another link, a file with no
 * source ending behind a link that has one, a control for each, and a link that cannot be followed
 * among the tracked files.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const here = process.cwd();
const { FakeTracker, fakeIssue } = await import(
  join(here, 'skills/carve-github-issue/lib/fake-tracker.ts')
);
const { claim } = await import(join(here, 'skills/carve-github-issue/lib/claims.ts'));
const { catchUp } = await import(join(here, 'skills/fix-github-issue/lib/pipeline.ts'));

type Files = Record<string, string | null>;
type Scene = {
  label: string;
  seed?: Files;
  lane?: Files;
  base: Files;
  releaseArtifacts?: string[];
  skipNoise?: boolean;
  /** Files the lane tracks that are removed from its worktree, uncommitted, before `catchUp`. */
  missing?: string[];
  /** Symbolic links the repository holds from the first commit: link path to link text. */
  symlinks?: Record<string, string>;
  /** Symbolic links the base's movement makes. */
  baseLinks?: Record<string, string>;
};

const DIRECT = "import { feature } from './feature';\nexport const direct = feature;\n";
const MIDDLE = "export { feature as middle } from './feature';\n";
const TRANSITIVE = "import { middle } from './middle';\nexport const transitive = middle;\n";
const CONSUMERS = {
  'src/direct.ts': DIRECT,
  'src/middle.ts': MIDDLE,
  'src/transitive.ts': TRANSITIVE,
  'src/leaving.ts': DIRECT,
};

const scenes: Scene[] = [
  {
    label: 'an unrelated file is edited',
    seed: CONSUMERS,
    base: { 'src/unrelated.ts': 'export const unrelated = 2;\n' },
  },
  {
    label: 'a direct consumer is edited',
    seed: CONSUMERS,
    base: { 'src/direct.ts': `${DIRECT}export const more = 1;\n` },
  },
  {
    label: 'a transitive consumer is edited',
    seed: CONSUMERS,
    base: { 'src/transitive.ts': `${TRANSITIVE}export const more = 1;\n` },
  },
  {
    label: 'a consumer drops its import of the provider',
    seed: CONSUMERS,
    base: { 'src/leaving.ts': 'export const leaving = 1;\n' },
  },
  {
    label: 'all four at once',
    seed: CONSUMERS,
    base: {
      'src/direct.ts': `${DIRECT}export const more = 1;\n`,
      'src/transitive.ts': `${TRANSITIVE}export const more = 1;\n`,
      'src/leaving.ts': 'export const leaving = 1;\n',
      'src/unrelated.ts': 'export const unrelated = 2;\n',
    },
  },
  {
    label: 'forward: the base edits a file the provider imports',
    seed: CONSUMERS,
    base: { 'src/shared.ts': 'export const shared = 2;\n' },
  },
  {
    label: 'an edited file reaches the provider only through a file the base adds',
    seed: { 'src/top.ts': 'export const top = 1;\n' },
    base: { 'src/added.ts': DIRECT, 'src/top.ts': "import './added';\nexport const top = 1;\n" },
  },
  {
    label: 'the base deletes a file that shadowed the provider, and edits its consumer',
    seed: {
      'src/thing.ts': 'export const thing = 0;\n',
      'src/thing/index.ts': 'export const thing = 1;\n',
      'src/direct.ts': "import { thing } from './thing';\nexport const d = thing;\n",
    },
    lane: { 'src/thing/index.ts': 'export const thing = 2;\n' },
    base: {
      'src/thing.ts': null,
      'src/direct.ts': "import { thing } from './thing';\nexport const d = thing + 1;\n",
    },
  },
  {
    label: 'a release artifact that imports the provider is edited (as review asks)',
    seed: CONSUMERS,
    base: { 'src/direct.ts': `${DIRECT}export const more = 1;\n` },
    releaseArtifacts: ['src/direct.ts'],
  },
  {
    label: 'a release artifact that imports the provider is edited (as a landing asks, skipNoise)',
    seed: CONSUMERS,
    base: { 'src/direct.ts': `${DIRECT}export const more = 1;\n` },
    releaseArtifacts: ['src/direct.ts'],
    skipNoise: true,
  },
  // Version 2.
  {
    label: 'the middle file drops its import of the provider as an unrelated file starts importing the middle file',
    seed: CONSUMERS,
    base: {
      'src/middle.ts': 'export const middle = 1;\n',
      'src/unrelated.ts': "import { middle } from './middle';\nexport const unrelated = middle;\n",
    },
  },
  {
    label: 'the base deletes the middle file as the transitive consumer drops its import of it',
    seed: CONSUMERS,
    base: { 'src/middle.ts': null, 'src/transitive.ts': 'export const transitive = 1;\n' },
  },
  {
    label: 'the base adds a file that shadows the provider, and edits its consumer',
    seed: {
      'src/thing/index.ts': 'export const thing = 1;\n',
      'src/direct.ts': "import { thing } from './thing';\nexport const d = thing;\n",
    },
    lane: { 'src/thing/index.ts': 'export const thing = 2;\n' },
    base: {
      'src/thing.ts': 'export const thing = 0;\n',
      'src/direct.ts': "import { thing } from './thing';\nexport const d = thing + 1;\n",
    },
  },
  {
    label: 'the middle file is tracked, unchanged, and missing from the worktree; the base edits the transitive consumer',
    seed: CONSUMERS,
    base: { 'src/transitive.ts': `${TRANSITIVE}export const more = 1;\n` },
    missing: ['src/middle.ts'],
  },
  // Version 3.
  {
    label: 'the base adds a link (src/alias.ts to direct.ts) and edits a file to import it; direct.ts imports the provider',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': 'export const user = 1;\n' },
    base: { 'src/user.ts': "import './alias';\nexport const user = 1;\n" },
    baseLinks: { 'src/alias.ts': 'direct.ts' },
  },
  {
    label: 'a tracked link to a consumer is missing from the worktree; the base edits the file that imports it',
    seed: { 'src/direct.ts': DIRECT, 'src/top.ts': "import './alias';\nexport const top = 1;\n" },
    base: { 'src/top.ts': "import './alias';\nexport const top = 2;\n" },
    symlinks: { 'src/alias.ts': 'direct.ts' },
    missing: ['src/alias.ts'],
  },
  {
    label: 'src/widget.ts and src/widget/index.ts both there; the lane deletes the index; the base edits a file that imports ./widget',
    seed: {
      'src/widget.ts': 'export const widget = 1;\n',
      'src/widget/index.ts': 'export const widget = 2;\n',
      'src/user.ts': "import './widget';\nexport const user = 1;\n",
    },
    lane: { 'src/widget/index.ts': null },
    base: { 'src/user.ts': "import './widget';\nexport const user = 2;\n" },
  },
  {
    label: 'the same, and the lane deletes src/widget.ts instead',
    seed: {
      'src/widget.ts': 'export const widget = 1;\n',
      'src/widget/index.ts': 'export const widget = 2;\n',
      'src/user.ts': "import './widget';\nexport const user = 1;\n",
    },
    lane: { 'src/widget.ts': null },
    base: { 'src/user.ts': "import './widget';\nexport const user = 2;\n" },
  },
  {
    label: 'the base adds a link with an absolute destination (alias.ts to /etc/hostname), edits a file to import it, and edits an unrelated file',
    seed: { 'src/user.ts': 'export const user = 1;\n' },
    base: { 'src/user.ts': "import './alias';\nexport const user = 1;\n", 'src/unrelated.ts': 'export const unrelated = 2;\n' },
    baseLinks: { 'src/alias.ts': '/etc/hostname' },
  },
  // Version 4.
  {
    label: 'a tracked link to the provider (src/alias.ts to feature.ts); the lane deletes the provider and leaves the link; the base edits a file that imports the link',
    seed: { 'src/top.ts': "import './alias';\nexport const top = 1;\n" },
    lane: { 'src/feature.ts': null },
    base: { 'src/top.ts': "import './alias';\nexport const top = 2;\n" },
    symlinks: { 'src/alias.ts': 'feature.ts' },
  },
  {
    label: 'the lane deletes a directory link (src/dir to real) and changes nothing else; the base edits a file that imports ./dir/index',
    seed: { 'src/real/index.ts': 'export const real = 1;\n', 'src/user.ts': "import './dir/index';\nexport const user = 1;\n" },
    lane: { 'src/dir': null },
    base: { 'src/user.ts': "import './dir/index';\nexport const user = 2;\n" },
    symlinks: { 'src/dir': 'real' },
  },
  {
    label: 'the lane deletes the provider; the base adds a link to it (alias.ts to feature.ts) and edits a file to import the link',
    seed: { 'src/top.ts': 'export const top = 1;\n' },
    lane: { 'src/feature.ts': null },
    base: { 'src/top.ts': "import './alias';\nexport const top = 2;\n" },
    baseLinks: { 'src/alias.ts': 'feature.ts' },
  },
  {
    label: 'control: src/widget.ts a file and src/widget/index.ts a link to the provider; the lane deletes the provider; the base edits a file that imports ./widget',
    seed: { 'src/widget.ts': 'export const widget = 1;\n', 'src/widget/keep.ts': 'export const keep = 1;\n', 'src/user.ts': "import './widget';\nexport const user = 1;\n" },
    lane: { 'src/feature.ts': null },
    base: { 'src/user.ts': "import './widget';\nexport const user = 2;\n" },
    symlinks: { 'src/widget/index.ts': '../feature.ts' },
  },
  {
    label: 'control: the lane deletes a directory link (src/dir) and changes nothing else; the base edits a file that imports ./dir.config, a file beside where the link was',
    seed: { 'src/real/index.ts': 'export const real = 1;\n', 'src/dir.config.ts': 'export const config = 1;\n', 'src/user.ts': "import './dir.config';\nexport const user = 1;\n" },
    lane: { 'src/dir': null },
    base: { 'src/user.ts': "import './dir.config';\nexport const user = 2;\n" },
    symlinks: { 'src/dir': 'real' },
  },
  // Version 5. The review of ec757b4.
  {
    label: 'the base adds a directory link (src/bridge to ../src), a link through it (src/alias.ts to bridge/../src/direct.ts), and makes a file import ./alias',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': 'export const user = 1;\n' },
    base: { 'src/user.ts': "import { direct } from './alias';\nexport const user = direct;\n" },
    baseLinks: { 'src/bridge': '../src', 'src/alias.ts': 'bridge/../src/direct.ts' },
  },
  {
    label: 'control: the same links to a file that does not reach the provider (src/alias.ts to bridge/../src/plain.ts)',
    seed: { 'src/plain.ts': 'export const direct = 1;\n', 'src/user.ts': 'export const user = 1;\n' },
    base: { 'src/user.ts': "import { direct } from './alias';\nexport const user = direct;\n" },
    baseLinks: { 'src/bridge': '../src', 'src/alias.ts': 'bridge/../src/plain.ts' },
  },
  {
    label: 'src/template holds a consumer\'s text under a name with no source ending; the base adds a link to it (src/alias.ts to template) and makes a file import ./alias',
    seed: { 'src/template': DIRECT, 'src/user.ts': 'export const user = 1;\n' },
    base: { 'src/user.ts': "import { direct } from './alias';\nexport const user = direct;\n" },
    baseLinks: { 'src/alias.ts': 'template' },
  },
  {
    label: 'control: the same with a template that imports nothing',
    seed: { 'src/template': 'export const direct = 1;\n', 'src/user.ts': 'export const user = 1;\n' },
    base: { 'src/user.ts': "import { direct } from './alias';\nexport const user = direct;\n" },
    baseLinks: { 'src/alias.ts': 'template' },
  },
  {
    label: 'the base adds a link that cannot be followed among the tracked files (src/alias.ts to absent/../direct.ts), makes a file import ./alias, and edits an unrelated file',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': 'export const user = 1;\n' },
    base: { 'src/user.ts': "import { direct } from './alias';\nexport const user = direct;\n", 'src/unrelated.ts': 'export const unrelated = 2;\n' },
    baseLinks: { 'src/alias.ts': 'absent/../direct.ts' },
  },
  {
    label: 'limit: the base rewrites src/template to import the provider and changes nothing else; a standing link (src/alias.ts to template) and the file that imports ./alias are untouched',
    seed: { 'src/template': 'export const direct = 1;\n', 'src/user.ts': "import { direct } from './alias';\nexport const user = direct;\n" },
    base: { 'src/template': DIRECT },
    symlinks: { 'src/alias.ts': 'template' },
  },
];

const made: string[] = [];
const io = new FakeTracker('loop-bot', [fakeIssue(1)]);
const base = {
  botLogin: 'loop-bot',
  runId: 'host-1-1',
  dryRun: false,
  dryRunLog: [],
  project: { repo: 'o/r' },
  log: () => {},
  io,
};
const handle = await claim(base as never, io, 1, 'working');
if (handle === 'busy') throw new Error('busy');
const writesAtStart = io.writes.length;

function write(root: string, files: Files): void {
  for (const [file, body] of Object.entries(files)) {
    const abs = join(root, file);
    if (body === null) rmSync(abs);
    else {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, body);
    }
  }
}

async function run(scene: Scene, id: string): Promise<void> {
  const top = mkdtempSync(join(tmpdir(), 'catch-up-probe-'));
  made.push(top);
  const root = join(top, 'repo');
  mkdirSync(root);
  const cwd = join(root, 'wt', 'issue-1');
  const remote = join(top, 'remote.git');
  let at = root;
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(['git', ...args], { cwd: at, stdout: 'pipe', stderr: 'pipe' });
    if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.toString().trim();
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Probe');
  git('config', 'user.email', 'probe@example.com');
  write(root, {
    'src/shared.ts': 'export const shared = 1;\n',
    'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared;\n",
    'src/unrelated.ts': 'export const unrelated = 1;\n',
    ...scene.seed,
  });
  for (const [file, to] of Object.entries(scene.symlinks ?? {})) symlinkSync(to, join(root, file));
  git('add', '-A');
  git('commit', '-q', '-m', 'initial');
  git('init', '-q', '--bare', remote);
  git('remote', 'add', 'origin', remote);
  git('push', '-q', 'origin', 'main');
  git('switch', '-q', '-c', 'fix/test');
  write(
    root,
    scene.lane ?? {
      'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared + 1;\n",
    },
  );
  git('add', '-A');
  git('commit', '-q', '-m', 'lane');
  git('push', '-q', 'origin', 'HEAD');
  const head = git('rev-parse', 'HEAD');
  git('switch', '-q', 'main');
  write(root, scene.base);
  for (const [file, to] of Object.entries(scene.baseLinks ?? {})) symlinkSync(to, join(root, file));
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('push', '-q', 'origin', 'main');
  git('worktree', 'add', '-q', cwd, 'fix/test');
  at = cwd;
  for (const file of scene.missing ?? []) rmSync(join(cwd, file));

  const said: string[] = [];
  const lanes: string[] = [];
  const ctx = {
    ...base,
    repoRoot: root,
    project: {
      repo: 'o/r',
      remote: 'origin',
      baseBranch: 'main',
      worktreeRoot: 'wt',
      alwaysInvalidates: [],
      releaseArtifacts: scene.releaseArtifacts ?? [],
      pathAliases: [],
      sourceExtensions: ['.ts'],
    },
    onLane: (event: { lane: string }) => lanes.push(event.lane),
  };
  console.log(`${id} ${scene.label}`);
  let result: unknown;
  try {
    result = await catchUp(
      ctx as never,
      { number: 1, title: 'test', labels: [] } as never,
      cwd,
      head,
      (message: string) => said.push(message),
      'probe',
      scene.skipNoise ? { skipNoise: true } : {},
    );
  } catch (error) {
    console.log(`${id}   THREW ${(error as Error).message.split('\n')[0]}`);
    return;
  }
  for (const message of said) console.log(`${id}   said: ${message}`);
  if (result === null || typeof result !== 'object') {
    console.log(`${id}   returned: ${JSON.stringify(result)}`);
  } else {
    const caught = result as { before: string; after: string; overlap: string[]; netChangeIntact: boolean };
    console.log(`${id}   returned overlap: ${JSON.stringify(caught.overlap)}`);
    console.log(`${id}   returned netChangeIntact: ${caught.netChangeIntact}`);
    console.log(`${id}   the proved head is the returned before: ${caught.before === head}`);
  }
  const now = git('rev-parse', 'HEAD');
  console.log(`${id}   lane head moved: ${now !== head}; merged the base: ${git('rev-list', '--count', 'HEAD..origin/main') === '0'}`);
  console.log(`${id}   remote branch is the lane head: ${git('--git-dir', remote, 'rev-parse', 'refs/heads/fix/test') === now}`);
  console.log(`${id}   board lanes: ${JSON.stringify(lanes)}`);
}

console.log(`scenes: ${scenes.length}`);
try {
  for (const [at, scene] of scenes.entries()) await run(scene, String(at + 1).padStart(2, '0'));
} finally {
  console.log(`tracker writes during the scenes: ${io.writes.length - writesAtStart}`);
  handle.release();
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
}
