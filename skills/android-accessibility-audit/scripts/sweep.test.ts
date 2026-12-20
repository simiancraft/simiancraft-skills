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
 * Stand-ins for adb and Maestro. adb records every call and remembers the last deep link; Maestro
 * prints the capture stored for that link under fixtures/, or the error stored beside it.
 */
const ADB_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB/adb.log"
case "$*" in
  *"am start"*)
    link="\${@: -1}"; route="\${link#*://}"; key="\${route//\\//-}"
    printf '%s' "$key" > "$STUB/current"
    if [ -f "$STUB/fixtures/$key.bad-link" ]; then echo "Error: Activity not started, unable to resolve Intent"; else echo "Starting: Intent"; fi ;;
  devices) printf 'List of devices attached\\nemulator-5554\\tdevice\\n' ;;
esac
exit 0
`;

const MAESTRO_STUB = `#!/usr/bin/env bash
key="$(cat "$STUB/current" 2>/dev/null)"
if [ -f "$STUB/fixtures/$key.err" ]; then cat "$STUB/fixtures/$key.err" >&2; exit 1; fi
[ -f "$STUB/fixtures/$key.json" ] || exit 1
echo "Running on emulator-5554"
cat "$STUB/fixtures/$key.json"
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
  writeFileSync(join(stub, 'adb'), ADB_STUB);
  writeFileSync(join(stub, 'maestro'), MAESTRO_STUB);
  chmodSync(join(stub, 'adb'), 0o755);
  chmodSync(join(stub, 'maestro'), 0o755);
});

afterEach(() => rmSync(stub, { recursive: true, force: true }));

const fixture = (key: string, ext: string, body: string) =>
  writeFileSync(join(stub, 'fixtures', `${key}.${ext}`), body);

const sweep = (routes: string[], env: Record<string, string> = {}) => {
  writeFileSync(
    join(stub, 'routes.tsv'),
    routes.map((r) => `${r}\t${r.replaceAll('/', '-')}`).join('\n'),
  );
  const out = join(stub, 'out');
  const run = Bun.spawnSync(['bash', join(SCRIPTS, 'sweep.sh'), join(stub, 'routes.tsv'), out], {
    env: {
      ...process.env,
      STUB: stub,
      APP_SCHEME: 'fixture',
      ADB: join(stub, 'adb'),
      MAESTRO: join(stub, 'maestro'),
      RUNNER: process.execPath,
      BUNDLER_PORT: '',
      SETTLE_SECONDS: '0',
      RETRY_SECONDS: '0',
      ...env,
    },
  });
  const list = (name: string) =>
    existsSync(join(out, name))
      ? readFileSync(join(out, name), 'utf8').split('\n').filter(Boolean)
      : [];
  return {
    code: run.exitCode,
    stdout: run.stdout.toString(),
    failed: list('failed.txt'),
    attempted: list('attempted.txt'),
    report: (label: string) => existsSync(join(out, 'json', `${label}.json`)),
    adbCalls: existsSync(join(stub, 'adb.log')) ? readFileSync(join(stub, 'adb.log'), 'utf8') : '',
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
    expect(run.report('home') && run.report('profile')).toBe(true);
  }, 30_000);

  it('records a route whose deep link does not open as never inspected', () => {
    fixture('home', 'json', settled('Home'));
    fixture('gone', 'bad-link', '');
    const run = sweep(['home', 'gone']);
    expect(run.failed).toEqual(['gone']);
    expect(run.report('gone')).toBe(false);
    expect(run.stdout).toContain('the deep link did not open');
  }, 30_000);

  it('does not audit the previous screen under the next route name', () => {
    fixture('home', 'json', settled('Home'));
    fixture('settings', 'json', settled('Home'));
    const run = sweep(['home', 'settings']);
    expect(run.failed).toEqual(['settings']);
    expect(run.report('settings')).toBe(false);
    expect(run.stdout).toContain('the screen did not change from home');
    expect(sweep(['home', 'settings'], { ALLOW_SAME_SCREEN: '1' }).failed).toEqual([]);
  }, 30_000);

  it('records a capture that never settles as never inspected', () => {
    fixture('slow', 'json', settled('Slow', 1));
    const run = sweep(['slow']);
    expect(run.failed).toEqual(['slow']);
    expect(run.stdout).toContain('mid-mount');
  }, 30_000);

  it('restarts the host adb server only when ADB_FLUSH is set', () => {
    fixture('home', 'err', 'No running emulator found');
    const left = sweep(['home']);
    expect(left.failed).toEqual(['home']);
    expect(left.adbCalls).not.toContain('kill-server');
    expect(left.stdout).toContain('ADB_FLUSH=1');
    rmSync(join(stub, 'adb.log'));
    const flushed = sweep(['home'], { ADB_FLUSH: '1' });
    expect(flushed.adbCalls).toContain('kill-server');
  }, 60_000);

  it('leaves report.ts counting the never-inspected routes outside the total', () => {
    fixture('home', 'json', settled('Home'));
    fixture('gone', 'bad-link', '');
    const run = sweep(['home', 'gone']);
    const report = Bun.spawnSync([
      process.execPath,
      join(SCRIPTS, 'report.ts'),
      join(run.out, 'json'),
    ]);
    const text = report.stdout.toString();
    expect(text).toContain('1/2 routes inspected');
    expect(text).toContain('1 route(s) NEVER INSPECTED');
    expect(text).toContain('   gone');
  }, 30_000);
});
