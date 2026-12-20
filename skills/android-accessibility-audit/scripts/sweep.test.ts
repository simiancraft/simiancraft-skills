import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPTS = import.meta.dir;

/**
 * Stand-ins for adb and Maestro. adb records every call and, when a deep link opens, remembers it
 * as the screen on show; a link marked bad leaves the previous screen up, as a real failed link
 * does. Maestro prints the capture stored for the screen on show: `<key>.<n>.json` on its n-th
 * dump of that screen when present, else `<key>.json`, or the error stored as `<key>.err`.
 */
const ADB_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB/adb.log"
case "$*" in
  *"am start"*)
    link="\${@: -1}"; link="\${link#\\'}"; link="\${link%\\'}"
    route="\${link#*://}"; key="\${route//\\//-}"
    if [ -f "$STUB/fixtures/$key.bad-link" ]; then
      echo "Error: Activity not started, unable to resolve Intent"
    else
      printf '%s' "$key" > "$STUB/current"; echo "Starting: Intent"
    fi ;;
  *screencap*) [ -z "\${NO_SCREENCAP:-}" ] || exit 1 ;;
  *" pull "*) printf 'png' > "\${@: -1}" ;;
  devices) printf 'List of devices attached\\nemulator-5554\\tdevice\\n' ;;
esac
exit 0
`;

const MAESTRO_STUB = `#!/usr/bin/env bash
key="$(cat "$STUB/current" 2>/dev/null)"
if [ -f "$STUB/fixtures/$key.hang" ]; then sleep 20; exit 1; fi
if [ -f "$STUB/fixtures/$key.err" ]; then cat "$STUB/fixtures/$key.err" >&2; exit 1; fi
n=$(( $(cat "$STUB/count-$key" 2>/dev/null || echo 0) + 1 )); printf '%s' "$n" > "$STUB/count-$key"
f="$STUB/fixtures/$key.$n.json"; [ -f "$f" ] || f="$STUB/fixtures/$key.json"
[ -f "$f" ] || exit 1
echo "Running on emulator-5554"
cat "$f"
`;

/** The analysis runner, failing the analysis (not the capture checks) of the label FAIL_LABEL names. */
const RUNNER_STUB = `#!/usr/bin/env bash
if [ -n "\${FAIL_LABEL:-}" ] && [ "$3" = "$FAIL_LABEL" ]; then exit 3; fi
exec "${process.execPath}" "$@"
`;

/** A settled screen: a title plus enough lines to clear the mid-mount floor. */
const settled = (title: string, lines = 10) =>
  JSON.stringify({
    attributes: { class: 'android.widget.FrameLayout', bounds: '[0,0][1080,2400]' },
    children: [title, ...Array.from({ length: lines }, (_, i) => `${title} line ${i}`)].map(
      (text, i) => ({
        attributes: {
          class: 'android.widget.TextView',
          text,
          bounds: `[0,${i * 50}][500,${i * 50 + 50}]`,
        },
        children: [],
      }),
    ),
  });

let stub: string;

beforeEach(() => {
  stub = mkdtempSync(join(tmpdir(), 'a11y-sweep-'));
  mkdirSync(join(stub, 'fixtures'));
  for (const [name, body] of [
    ['adb', ADB_STUB],
    ['maestro', MAESTRO_STUB],
    ['runner', RUNNER_STUB],
  ]) {
    writeFileSync(join(stub, name), body);
    chmodSync(join(stub, name), 0o755);
  }
});

afterEach(() => rmSync(stub, { recursive: true, force: true }));

const fixture = (key: string, ext: string, body: string) =>
  writeFileSync(join(stub, 'fixtures', `${key}.${ext}`), body);

/**
 * Run the sweep over routes, each a path labelled by itself with slashes made dashes, or a
 * [path, label] pair. The list has no trailing newline, so its last route also covers the read
 * of an unterminated line.
 */
const sweep = (
  routes: Array<string | [string, string]>,
  env: Record<string, string> = {},
  list = join(stub, 'routes.tsv'),
  timeout?: number,
) => {
  writeFileSync(
    join(stub, 'routes.tsv'),
    routes
      .map((r) => (typeof r === 'string' ? `${r}\t${r.replaceAll('/', '-')}` : r.join('\t')))
      .join('\n'),
  );
  rmSync(join(stub, 'current'), { force: true });
  const out = join(stub, 'out');
  const run = Bun.spawnSync(['bash', join(SCRIPTS, 'sweep.sh'), list, out], {
    timeout,
    env: {
      ...process.env,
      STUB: stub,
      APP_SCHEME: 'fixture',
      ADB: join(stub, 'adb'),
      MAESTRO: join(stub, 'maestro'),
      RUNNER: join(stub, 'runner'),
      BUNDLER_PORT: '',
      SETTLE_SECONDS: '0',
      RETRY_SECONDS: '0',
      ...env,
    },
  });
  const lines = (name: string) =>
    existsSync(join(out, name))
      ? readFileSync(join(out, name), 'utf8').split('\n').filter(Boolean)
      : [];
  const reportFile = (label: string) => join(out, 'json', `${label}.json`);
  return {
    code: run.exitCode,
    stdout: run.stdout.toString(),
    stderr: run.stderr.toString(),
    failed: lines('failed.txt'),
    attempted: lines('attempted.txt'),
    report: (label: string) =>
      existsSync(reportFile(label))
        ? (JSON.parse(readFileSync(reportFile(label), 'utf8')) as { label: string; errors: number })
        : null,
    shot: (label: string) => existsSync(join(out, 'shot', `${label}.png`)),
    adbCalls: existsSync(join(stub, 'adb.log')) ? readFileSync(join(stub, 'adb.log'), 'utf8') : '',
    summary: () =>
      Bun.spawnSync([
        process.execPath,
        join(SCRIPTS, 'report.ts'),
        join(out, 'json'),
      ]).stdout.toString(),
    out,
  };
};

describe('sweep.sh', () => {
  it('inspects every route that opens a settled, distinct screen', () => {
    fixture('home', 'json', settled('Home'));
    fixture('profile', 'json', settled('Profile'));
    const run = sweep(['home', 'profile']);
    expect(run.code).toBe(0);
    expect(run.attempted).toEqual(['home', 'profile']);
    expect(run.failed).toEqual([]);
    expect(run.report('home')).toMatchObject({ label: 'home', errors: 0 });
    expect(run.report('profile')).toMatchObject({ label: 'profile', errors: 0 });
    expect(run.shot('home')).toBe(true);
  }, 30_000);

  it('records a route whose deep link does not open as never inspected', () => {
    fixture('home', 'json', settled('Home'));
    fixture('gone', 'bad-link', '');
    const run = sweep(['home', 'gone']);
    expect(run.failed).toEqual(['gone']);
    expect(run.report('gone')).toBeNull();
    expect(run.stdout).toContain('the deep link did not open');
  }, 30_000);

  it('quotes the deep link for the device shell, so a query string arrives whole', () => {
    fixture('search?q=a&b=c', 'json', settled('Search'));
    const run = sweep([['search?q=a&b=c', 'search']]);
    expect(run.adbCalls).toContain("-d 'fixture://search?q=a&b=c'");
    expect(run.report('search')).not.toBeNull();
  }, 30_000);

  it('does not audit the previous screen under the next route name', () => {
    fixture('home', 'json', settled('Home'));
    fixture('settings', 'json', settled('Home'));
    const run = sweep(['home', 'settings']);
    expect(run.failed).toEqual(['settings']);
    expect(run.report('settings')).toBeNull();
    expect(run.stdout).toContain('the screen did not change from home');
    expect(sweep(['home', 'settings'], { ALLOW_SAME_SCREEN: '1' }).failed).toEqual([]);
  }, 30_000);

  it('records a capture that never settles as never inspected', () => {
    fixture('slow', 'json', settled('Slow', 1));
    const run = sweep(['slow']);
    expect(run.failed).toEqual(['slow']);
    expect(run.stdout).toContain('mid-mount');
  }, 30_000);

  it('inspects a route whose first capture was mid-mount once a retry settles', () => {
    fixture('slow', '1.json', settled('Slow', 1));
    fixture('slow', 'json', settled('Slow'));
    const run = sweep(['slow']);
    expect(run.failed).toEqual([]);
    expect(run.report('slow')).not.toBeNull();
  }, 30_000);

  it('records a route the analyzer fails on as never inspected, with no report left behind', () => {
    fixture('home', 'json', settled('Home'));
    const run = sweep(['home'], { FAIL_LABEL: 'home' });
    expect(run.failed).toEqual(['home']);
    expect(run.report('home')).toBeNull();
    expect(run.stdout).toContain('the analyzer failed');
  }, 30_000);

  it('still inspects a route whose screenshot fails, and leaves no picture under its name', () => {
    fixture('home', 'json', settled('Home'));
    const run = sweep(['home'], { NO_SCREENCAP: '1' });
    expect(run.failed).toEqual([]);
    expect(run.shot('home')).toBe(false);
    expect(run.stdout).toContain('screenshot failed');
  }, 30_000);

  it('restarts the host adb server only when ADB_FLUSH is set, and skips an empty bundler port', () => {
    fixture('home', 'err', 'No running emulator found');
    const left = sweep(['home']);
    expect(left.failed).toEqual(['home']);
    expect(left.adbCalls).not.toContain('kill-server');
    expect(left.stdout).toContain('ADB_FLUSH=1');
    rmSync(join(stub, 'adb.log'));
    const flushed = sweep(['home'], { ADB_FLUSH: '1' });
    expect(flushed.adbCalls).toContain('kill-server');
    expect(flushed.adbCalls).not.toContain('reverse');
  }, 60_000);

  it('refuses an unreadable route list before touching the output', () => {
    const run = sweep(['home'], {}, join(stub, 'no-such-list.tsv'));
    expect(run.code).toBe(2);
    expect(run.stderr).toContain('cannot read the route list');
    expect(existsSync(join(run.out, 'attempted.txt'))).toBe(false);
  }, 30_000);

  it('refuses labels that become the same filename, and a missing label', () => {
    const clash = sweep([
      ['/a', 'account/profile'],
      ['/b', 'account-profile'],
    ]);
    expect(clash.code).toBe(2);
    expect(clash.stderr).toContain('becomes account-profile, as line 1 does');
    expect(clash.attempted).toEqual([]);
    const unlabelled = sweep([['/a', '']]);
    expect(unlabelled.code).toBe(2);
    expect(unlabelled.stderr).toContain('has no label');
  }, 30_000);
});

describe('sweep.sh across reruns in one directory', () => {
  it('leaves no report, picture, or capture from a passing run once a rerun of that route fails', () => {
    fixture('home', 'json', settled('Home'));
    expect(sweep(['home']).report('home')).not.toBeNull();
    fixture('home', 'bad-link', '');
    const rerun = sweep(['home']);
    expect(rerun.failed).toEqual(['home']);
    expect(rerun.report('home')).toBeNull();
    expect(rerun.shot('home')).toBe(false);
    expect(existsSync(join(rerun.out, 'hier', 'home.json'))).toBe(false);
  }, 30_000);

  it('counts nothing for a route a rerun was interrupted on', () => {
    fixture('home', 'json', settled('Home'));
    sweep(['home']);
    fixture('home', 'hang', '');
    const cut = sweep(['home'], {}, join(stub, 'routes.tsv'), 3_000);
    expect(cut.report('home')).toBeNull();
    expect(cut.summary()).toContain('0/1 routes inspected');
  }, 30_000);

  it('records a capture that is not JSON as never inspected', () => {
    fixture('home', 'json', '{ not json');
    const run = sweep(['home']);
    expect(run.failed).toEqual(['home']);
    expect(run.stdout).toContain('mid-mount');
  }, 30_000);

  it('refuses a route list with no routes, or a directory given as the list', () => {
    fixture('home', 'json', settled('Home'));
    sweep(['home']);
    const empty = sweep([]);
    expect(empty.code).toBe(2);
    expect(empty.stderr).toContain('has no routes');
    expect(empty.attempted).toEqual(['home']);
    const dir = sweep(['home'], {}, join(stub, 'fixtures'));
    expect(dir.code).toBe(2);
    expect(dir.stderr).toContain('cannot read the route list');
  }, 30_000);

  it('treats numeric labels that differ as text as different', () => {
    fixture('01', 'json', settled('One'));
    fixture('1', 'json', settled('Uno'));
    const run = sweep([
      ['01', '01'],
      ['1', '1'],
    ]);
    expect(run.code).toBe(0);
    expect(run.report('01')).not.toBeNull();
    expect(run.report('1')).not.toBeNull();
  }, 30_000);

  it('refuses a MIN_TEXT_NODES that is not a whole number', () => {
    const run = sweep(['home'], { MIN_TEXT_NODES: 'eight' });
    expect(run.code).toBe(2);
    expect(run.stderr).toContain('MIN_TEXT_NODES must be a whole number');
  }, 30_000);
});

describe('report.ts after a sweep', () => {
  it('reconciles a relative json argument run from inside the sweep directory', () => {
    const out = join(stub, 'relative');
    mkdirSync(join(out, 'json'), { recursive: true });
    writeFileSync(join(out, 'attempted.txt'), 'home\n');
    const report = (label: string) =>
      JSON.stringify({
        label,
        nodes: 20,
        appNodes: 20,
        clickables: 2,
        textNodes: 10,
        suspectCapture: false,
        jsErrors: [],
        errors: 0,
        warnings: 0,
        findings: [],
      });
    writeFileSync(join(out, 'json', 'home.json'), report('home'));
    writeFileSync(join(out, 'json', 'old.json'), report('old'));
    const text = Bun.spawnSync([process.execPath, join(SCRIPTS, 'report.ts'), 'json'], {
      cwd: out,
    }).stdout.toString();
    expect(text).toContain('1/1 routes inspected');
    expect(text).toContain('1 stale report(s) from an earlier sweep, not counted');
  });

  it('counts nothing against an empty list of attempts', () => {
    const out = join(stub, 'manual');
    mkdirSync(join(out, 'json'), { recursive: true });
    writeFileSync(join(out, 'attempted.txt'), '');
    writeFileSync(join(out, 'json', 'old.json'), '{}');
    const text = Bun.spawnSync([
      process.execPath,
      join(SCRIPTS, 'report.ts'),
      join(out, 'json'),
    ]).stdout.toString();
    expect(text).toContain('0/0 routes inspected');
    expect(text).toContain('1 stale report(s) from an earlier sweep, not counted');
  });

  it('counts the never-inspected routes outside the total', () => {
    fixture('home', 'json', settled('Home'));
    fixture('gone', 'bad-link', '');
    const text = sweep(['home', 'gone']).summary();
    expect(text).toContain('1/2 routes inspected');
    expect(text).toContain('1 route(s) NEVER INSPECTED');
    expect(text).toContain('   gone');
  }, 30_000);

  it('does not count a report an earlier sweep left in a reused directory', () => {
    fixture('home', 'json', settled('Home'));
    fixture('profile', 'json', settled('Profile'));
    sweep(['home', 'profile']);
    fixture('gone', 'bad-link', '');
    const text = sweep(['home', 'gone']).summary();
    expect(text).toContain('1/2 routes inspected');
    expect(text).toContain('1 stale report(s) from an earlier sweep, not counted');
    expect(text).toContain('   profile.json');
  }, 30_000);
});
