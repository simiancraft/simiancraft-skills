import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A `systemctl` in `dir` whose reads of a unit (`show`) fail, the first `failures` of them or all
 * of them, and which is the real one for every other call: a scope can still be made and
 * signalled, only not read. `dir` goes on a PATH, or `path` where a path is asked for. `shows`
 * counts the reads it was asked for, so a test can tell the stand-in was the one in use.
 */
export function failingSystemctl(dir: string, failures: number | 'all') {
  const real = Bun.which('systemctl');
  if (!real) throw new Error('no systemctl to stand in for');
  const count = join(dir, 'shows');
  const fail =
    failures === 'all' ? 'exit 1' : `[ "$(wc -l < ${count})" -le ${failures} ] && exit 1`;
  const path = join(dir, 'systemctl');
  writeFileSync(
    path,
    `#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = show ]; then
    echo >> ${count}
    ${fail}
  fi
done
exec ${real} "$@"
`,
  );
  chmodSync(path, 0o755);
  return {
    dir,
    path,
    shows: () => (existsSync(count) ? readFileSync(count, 'utf8').length : 0),
  };
}
