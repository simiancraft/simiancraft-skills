// A side observation from the hand-off, checked at two commits: a path the change edited, with a
// source ending, that is a directory in the lane's working tree. Start it from the root of a
// checkout; it loads that checkout's staleness.ts.
//
//   bun <this file>
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { staleAgainstBase } = await import(join(process.cwd(), 'skills/fix-github-issue/lib/staleness.ts'));
const root = mkdtempSync(join(tmpdir(), 'directory-306-'));
const gitIn = (cwd: string) => (...args: string[]) => {
  const result = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString().trim()}`);
  return result.stdout.toString().trim();
};
const remote = join(root, 'remote.git');
const lane = join(root, 'lane');
const other = join(root, 'other');
gitIn(root)('init', '-q', '--bare', '-b', 'development', remote);
gitIn(root)('clone', '-q', remote, lane);
const git = gitIn(lane);
git('config', 'user.email', 'test@example.com');
git('config', 'user.name', 'test');
mkdirSync(join(lane, 'src'));
writeFileSync(join(lane, 'src/format.ts'), 'export const format = 1;\n');
writeFileSync(join(lane, 'src/other.ts'), 'export const other = 1;\n');
git('add', '.');
git('commit', '-q', '-m', 'first');
git('push', '-q', '-u', 'origin', 'development');
gitIn(root)('clone', '-q', remote, other);
const landing = gitIn(other);
landing('config', 'user.email', 'test@example.com');
landing('config', 'user.name', 'test');
git('switch', '-q', '-c', 'fix/format-12');
writeFileSync(join(lane, 'src/format.ts'), 'export const format = 2;\n');
git('commit', '-q', '-am', 'the change');
const proofHead = git('rev-parse', 'HEAD');
unlinkSync(join(lane, 'src/format.ts'));
mkdirSync(join(lane, 'src/format.ts'));
writeFileSync(join(other, 'src/other.ts'), 'export const other = 2;\n');
landing('commit', '-q', '-am', 'land upstream');
landing('push', '-q', 'origin', 'development');
for (const withKey of [false, true]) {
  const ctx = {
    repoRoot: lane,
    project: {
      repo: 'example/repo', remote: 'origin', baseBranch: 'development', alwaysInvalidates: [], releaseArtifacts: [], pathAliases: [], sourceExtensions: ['.ts'],
      ...(withKey ? { sharedTables: { declaredIn: ['.sql.ts'], declaration: "(?<symbol>\\w+) = pgTable\\('(?<name>\\w+)'" } } : {}),
    },
    log: () => {},
  } as never;
  let answer: string;
  try {
    answer = JSON.stringify(staleAgainstBase(ctx, lane, proofHead));
  } catch (error) {
    answer = `THREW ${(error as Error).message.split('\n')[0].replaceAll(root, '<scratch>')}`;
  }
  console.log(`sharedTables ${withKey ? 'set:   ' : 'absent:'} ${answer}`);
}
rmSync(root, { recursive: true, force: true });
