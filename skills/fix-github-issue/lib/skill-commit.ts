/** The checkout and commit holding the skill when a run starts. */
export type SkillCommit = { root: string; commit: string };

/**
 * The variables git lists as local to one repository (`git rev-parse --local-env-vars`), less the
 * two that carry `-c` configuration, which git itself keeps when it enters another repository.
 */
const REPOSITORY_OVERRIDES = new Set([
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_CONFIG',
  'GIT_OBJECT_DIRECTORY',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_GRAFT_FILE',
  'GIT_INDEX_FILE',
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_REPLACE_REF_BASE',
  'GIT_PREFIX',
  'GIT_SHALLOW_FILE',
  'GIT_COMMON_DIR',
]);

/** A run started under a git hook or `git rebase --exec` inherits another repository's overrides. */
function discoveryEnv(): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !REPOSITORY_OVERRIDES.has(name)),
  );
}

/** Run git directly: an unknowable checkout is an answer, not a command to retry. */
function git(cwd: string, args: string[]): string | null {
  try {
    const run = Bun.spawnSync(['git', ...args], {
      cwd,
      env: discoveryEnv(),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return run.exitCode === 0 ? run.stdout.toString().trim() || null : null;
  } catch {
    return null;
  }
}

/** Untracked plugin copies must not inherit the surrounding repository's commit. */
export function readSkillCommit(directory: string): SkillCommit | null {
  const root = git(directory, ['rev-parse', '--show-toplevel']);
  if (!root || !git(directory, ['ls-files', '--error-unmatch', '--', '.'])) return null;
  const commit = git(directory, ['rev-parse', '--verify', 'HEAD^{commit}']);
  return commit ? { root, commit } : null;
}
