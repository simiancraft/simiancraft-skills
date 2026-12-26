// What the smoke batch (run.mjs) decides with: which cases are registered, whether a case's tools
// are present, what a cookbook recipe says to run, whether a finished case is verified, and how
// its measured row goes into the executor's expectations table. The tools themselves are only
// ever reached through a case, so the gate tests all of this with stand-in commands.

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CASE_SUFFIX = '.case.mjs';

/** The columns the batch fills itself, from bytes it measured; a case never supplies them. */
const MEASURED_COLUMNS = ['Before', 'After', 'Savings'];

/** How long one command, or one version probe, may run before it counts as failed. */
const COMMAND_TIMEOUT_MS = 300_000;
const PROBE_TIMEOUT_MS = 30_000;

/**
 * A tool a case needs on the PATH.
 * @typedef {object} ToolNeed
 * @property {string} name the command, spelled as the cookbook spells it
 * @property {string[]} probe the arguments that make it print its version and exit 0
 * @property {RegExp} [pick] the part of the probe's first line to report; without it, the name and the whole line
 * @property {string} install how to get the tool, said when it is missing
 */

/**
 * One cookbook entry: its text, and its fenced blocks by language.
 * @typedef {object} Recipe
 * @property {string} text the entry below its heading
 * @property {Record<string, string[]>} blocks the body of each fenced block, keyed by its language
 */

/**
 * How a command ended, when it ended in a way the caller allowed.
 * @typedef {object} Ran
 * @property {number} status
 * @property {string} stdout
 * @property {string} stderr
 */

/**
 * What a case's `run` and `decode` are handed.
 * @typedef {object} CaseContext
 * @property {string} source a scratch copy of the fixture; the committed fixture is never handed out
 * @property {string} output the path the recipe must write
 * @property {string} scratch the scratch directory of this one run of the case, where commands run
 * @property {(heading: string) => Recipe} recipe reads an entry of the kind's cookbook by its heading
 * @property {(command: string, placeholders?: Record<string, string>, options?: { allow?: number[] }) => Ran} sh
 *   runs a command line in the scratch directory, with placeholders filled by quoted paths; any
 *   exit other than 0 or one listed in `allow` throws
 * @property {(text: string) => void} note adds a line to the case's report
 */

/**
 * What the batch measured for a verified case, handed to the case's `row`.
 * @typedef {object} Observed
 * @property {number} before the fixture's bytes
 * @property {number} after the output's bytes
 * @property {string} savings `1 - after / before`, as a percentage
 * @property {string} decoded what the case's decoder reported
 * @property {string[]} versions what each tool answered its probe with
 * @property {string} measured the `**measured**` marker with the tool versions, for a Notes cell
 */

/**
 * A registered case: one cookbook recipe run on one fixture.
 * @typedef {object} SmokeCase
 * @property {string} kind the executor; the row goes to `executors/<kind>/expectations.md`
 * @property {string} source the fixture, as a path below the skill directory
 * @property {string} output the file name the recipe writes in scratch
 * @property {ToolNeed[]} tools every tool `run` and `decode` reach for
 * @property {(context: CaseContext) => void | Promise<void>} run runs the recipe
 * @property {(context: CaseContext) => string | Promise<string>} decode
 *   proves the output decodes and says what it read; throws when it does not
 * @property {(observed: Observed) => Record<string, string>} row
 *   the cells of the kind's table, by column heading, except the three the batch measures
 */

/**
 * What became of one case. `verified`: it ran, decoded, and came out smaller. `failed`: it ran and
 * was rejected. `skipped`: it never ran, so nothing is known about its recipe.
 * @typedef {object} CaseResult
 * @property {string} id
 * @property {'verified' | 'failed' | 'skipped'} status
 * @property {string[]} reasons why it failed or was skipped
 * @property {string[]} notes the tools, the commands as run, and what was measured
 * @property {number} ms
 */

/**
 * @param {unknown} thrown
 * @returns {string}
 */
const said = (thrown) => (thrown instanceof Error ? thrown.message : String(thrown));

/**
 * The case files directly inside `dir`, in name order; none when `dir` is not a directory.
 * @param {string} dir
 * @returns {string[]}
 */
function casesIn(dir) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(CASE_SUFFIX))
    .sort()
    .map((name) => join(dir, name));
}

/**
 * Every registered case: `smoke/*.case.mjs` in the skill directory, in name order.
 * @param {string} skillRoot
 * @returns {string[]}
 */
export function discoverCases(skillRoot) {
  return casesIn(join(skillRoot, 'smoke'));
}

/**
 * The cases a path given on the command line names: the file itself, or the case files directly
 * inside a directory. A path that names neither is an error, not an empty selection.
 * @param {string} path
 * @returns {string[]}
 */
export function casesAt(path) {
  const isFile = existsSync(path) && statSync(path).isFile();
  if (isFile && path.endsWith(CASE_SUFFIX)) return [resolve(path)];
  const found = casesIn(resolve(path));
  if (found.length === 0) throw new Error(`no ${CASE_SUFFIX} case at ${path}`);
  return found;
}

/**
 * The name a case is reported under: its file name without the suffix.
 * @param {string} file
 * @returns {string}
 */
export function caseId(file) {
  return basename(file).slice(0, -CASE_SUFFIX.length);
}

/**
 * Probes each tool for its version. A tool that is not on the PATH, or does not answer its probe
 * with exit 0, is reported missing with the install that supplies it.
 * @param {ToolNeed[]} needs
 * @param {Record<string, string | undefined>} [env] the environment whose PATH is searched
 * @returns {{ found: string[], missing: string[] }}
 */
export function resolveTools(needs, env = process.env) {
  /** @type {string[]} */
  const found = [];
  /** @type {string[]} */
  const missing = [];
  for (const need of needs) {
    const probe = `${need.name} ${need.probe.join(' ')}`;
    const answer = spawnSync(need.name, need.probe, {
      encoding: 'utf8',
      env,
      timeout: PROBE_TIMEOUT_MS,
    });
    if (answer.status !== 0) {
      const why = answer.error
        ? `no ${need.name} on the PATH`
        : `\`${probe}\` exited ${answer.status}`;
      missing.push(`${why}; install: ${need.install}`);
      continue;
    }
    const line = `${answer.stdout}\n${answer.stderr}`.trim().split(/\r?\n/)[0] ?? '';
    found.push(need.pick?.exec(line)?.[0] ?? `${need.name} ${line}`.trim());
  }
  return { found, missing };
}

/**
 * The cookbook entry under `### <heading>`: everything down to the next heading, with its fenced
 * blocks collected by language. A `#` line inside a fence is a comment, not a heading.
 * @param {string} cookbook the cookbook file's text
 * @param {string} heading the entry's Task line, without the `###`
 * @param {string} where what to call the cookbook in the error
 * @returns {Recipe}
 */
export function readRecipe(cookbook, heading, where) {
  const lines = cookbook.split(/\r?\n/);
  const start = lines.indexOf(`### ${heading}`);
  if (start < 0) throw new Error(`no recipe "${heading}" in ${where}`);
  /** @type {Record<string, string[]>} */
  const blocks = {};
  /** @type {string[]} */
  const text = [];
  /** @type {{ language: string, body: string[] } | undefined} */
  let fence;
  for (const line of lines.slice(start + 1)) {
    const mark = /^```(\w*)\s*$/.exec(line);
    if (fence && mark) {
      blocks[fence.language] = [...(blocks[fence.language] ?? []), `${fence.body.join('\n')}\n`];
      fence = undefined;
    } else if (fence) fence.body.push(line);
    else if (mark) fence = { language: mark[1] || 'text', body: [] };
    else if (/^#{1,3} /.test(line)) break;
    text.push(line);
  }
  return { text: text.join('\n'), blocks };
}

/**
 * A recipe's command with each placeholder (`IN.svg`, `OUT.png`) replaced by its path in single
 * quotes. A placeholder is only filled where it stands as a bare word. One the command does not
 * contain throws: the recipe and the case that runs it have drifted apart.
 * @param {string} command
 * @param {Record<string, string>} [placeholders]
 * @returns {string}
 */
export function expand(command, placeholders = {}) {
  const names = Object.keys(placeholders).sort((a, b) => b.length - a.length);
  if (names.length === 0) return command.trim();
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const word = new RegExp(`(?<![\\w./-])(?:${escaped.join('|')})(?![\\w/-]|\\.\\w)`, 'g');
  /** @type {Set<string>} */
  const filled = new Set();
  const expanded = command.trim().replace(word, (name) => {
    filled.add(name);
    return `'${(placeholders[name] ?? '').replaceAll("'", "'\\''")}'`;
  });
  const unfilled = names.filter((name) => !filled.has(name));
  if (unfilled.length > 0)
    throw new Error(`the command has no ${unfilled.join(' or ')} to fill: ${command.trim()}`);
  return expanded;
}

/**
 * A byte count the way the expectations tables write one: `6,235,344`.
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  return bytes.toLocaleString('en-US');
}

/**
 * `1 - after / before` as a percentage with one decimal, as batch.md defines savings.
 * @param {number} before
 * @param {number} after
 * @returns {string}
 */
export function formatSavings(before, after) {
  return `${((1 - after / before) * 100).toFixed(1)}%`;
}

/**
 * @param {string} line
 * @returns {boolean}
 */
const isRow = (line) => /^\|.*\|$/.test(line.trim());

/**
 * @param {string} line a table row
 * @returns {string[]}
 */
const cellsOf = (line) =>
  line
    .trim()
    .slice(1, -1)
    .split('|')
    .map((cell) => cell.trim());

/**
 * Writes one row into the first table of an expectations file, using that table's own columns.
 * `cells` must name every column and no other. A row with the same first two cells (the source
 * and its settings) is replaced, so a rerun updates its row instead of adding another; a new row
 * goes above the first placeholder row (`_TBD_` bytes, or `…`), or last when there is none.
 * @param {string} text the expectations file
 * @param {Record<string, string>} cells the row, by column heading
 * @returns {{ text: string, line: string }} the file with the row in it, and the row as written
 */
export function recordRow(text, cells) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(eol);
  const head = lines.findIndex(
    (line, index) => isRow(line) && /^\|[\s:|-]+\|$/.test((lines[index + 1] ?? '').trim()),
  );
  if (head < 0) throw new Error('the file holds no table');
  const columns = cellsOf(lines[head] ?? '');
  const absent = MEASURED_COLUMNS.filter((column) => !columns.includes(column));
  if (absent.length > 0) throw new Error(`the table has no ${absent.join(', ')} column`);
  const unfilled = columns.filter((column) => !cells[column]?.trim());
  if (unfilled.length > 0) throw new Error(`the case left ${unfilled.join(', ')} unfilled`);
  const unknown = Object.keys(cells).filter((column) => !columns.includes(column));
  if (unknown.length > 0)
    throw new Error(
      `the table has no column named ${unknown.join(', ')}; it has ${columns.join(', ')}`,
    );
  const broken = columns.filter((column) => /[|\r\n]/.test(cells[column] ?? ''));
  if (broken.length > 0)
    throw new Error(`a cell cannot hold a pipe or a line break: ${broken.join(', ')}`);

  const line = `| ${columns.map((column) => cells[column]?.trim()).join(' | ')} |`;
  let end = head + 2;
  while (end < lines.length && isRow(lines[end] ?? '')) end += 1;
  const rows = Array.from({ length: end - head - 2 }, (_, offset) => head + 2 + offset);
  const before = columns.indexOf('Before');
  const [first, second] = cellsOf(line);
  const same = rows.find((index) => {
    const row = cellsOf(lines[index] ?? '');
    return row[0] === first && row[1] === second;
  });
  if (same !== undefined) lines[same] = line;
  else {
    const placeholder = rows.find((index) => {
      const row = cellsOf(lines[index] ?? '');
      return row[0] === '…' || row[before] === '_TBD_';
    });
    lines.splice(placeholder ?? end, 0, line);
  }
  return { text: lines.join(eol), line };
}

/**
 * The case a file registers, checked against the skill directory it runs in.
 * @param {unknown} exported the case file's default export
 * @param {string} skillRoot
 * @returns {SmokeCase}
 */
function checkCase(exported, skillRoot) {
  const spec = /** @type {Partial<SmokeCase> | undefined} */ (exported);
  const shaped =
    spec &&
    typeof spec.kind === 'string' &&
    typeof spec.source === 'string' &&
    typeof spec.output === 'string' &&
    Array.isArray(spec.tools) &&
    typeof spec.run === 'function' &&
    typeof spec.decode === 'function' &&
    typeof spec.row === 'function';
  if (!shaped)
    throw new Error('a case default-exports { kind, source, output, tools, run, decode, row }');
  const made = /** @type {SmokeCase} */ (spec);
  if (!existsSync(join(skillRoot, 'executors', made.kind, 'expectations.md')))
    throw new Error(`no executors/${made.kind}/expectations.md to record into`);
  if (!existsSync(join(skillRoot, made.source))) throw new Error(`no fixture at ${made.source}`);
  if (made.output !== basename(made.output) || made.output === basename(made.source))
    throw new Error(`output must be a bare file name other than the fixture's: ${made.output}`);
  return made;
}

/**
 * Runs one case and judges it. The case is verified only when its tools are all present, its
 * recipe exits 0 and writes the output, the source is left as it was, the decoder accepts the
 * output, the output has strictly fewer bytes than the source, and its row fits the kind's table.
 * Only then is a row written, and only when `record` is set. It never throws: an error met while
 * judging (a file the recipe left unreadable, a scratch directory that cannot be made) fails the
 * case, so the cases after it still run.
 * @param {string} file the case file
 * @param {object} options
 * @param {string} options.skillRoot the skill directory holding `executors/` and the fixtures
 * @param {string} options.scratch where each run of a case gets a new directory of its own
 * @param {boolean} options.record whether a verified case writes its row
 * @param {Record<string, string | undefined>} [options.env]
 * @returns {Promise<CaseResult>}
 */
export async function runCase(file, options) {
  const id = caseId(file);
  const started = Date.now();
  /** @type {string[]} */
  const notes = [];
  /** @type {Judged} */
  let judged;
  try {
    judged = await judgeCase(file, id, notes, options);
  } catch (error) {
    judged = { status: 'failed', reasons: [`error: ${said(error)}`] };
  }
  return { id, ...judged, notes, ms: Date.now() - started };
}

/**
 * How one run of a case was judged.
 * @typedef {Pick<CaseResult, 'status' | 'reasons'>} Judged
 */

/**
 * The judgement `runCase` reports. It adds to `notes` as it goes, and may throw.
 * @param {string} file
 * @param {string} id
 * @param {string[]} notes
 * @param {Parameters<typeof runCase>[1]} options
 * @returns {Promise<Judged>}
 */
async function judgeCase(file, id, notes, { skillRoot, scratch, record, env = process.env }) {
  /**
   * @param {CaseResult['status']} status
   * @param {string[]} reasons
   * @returns {Judged}
   */
  const done = (status, reasons) => ({ status, reasons });

  /** @type {SmokeCase} */
  let spec;
  try {
    spec = checkCase((await import(pathToFileURL(file).href)).default, skillRoot);
  } catch (error) {
    return done('failed', [said(error)]);
  }

  const tools = resolveTools(spec.tools, env);
  if (tools.found.length > 0) notes.push(`tools: ${tools.found.join(', ')}`);
  if (tools.missing.length > 0) return done('skipped', tools.missing);

  // A new directory for every run, so nothing an earlier run wrote (the same case rerun, or another
  // case file with the same name and output) can stand in for this run's output.
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, `${id}-`));
  const fixture = join(skillRoot, spec.source);
  const source = join(dir, basename(spec.source));
  const output = join(dir, spec.output);
  copyFileSync(fixture, source);
  const cookbook = join(skillRoot, 'executors', spec.kind, 'cookbook.md');

  /** @type {CaseContext} */
  const context = {
    source,
    output,
    scratch: dir,
    note: (text) => notes.push(String(text)),
    recipe: (heading) =>
      readRecipe(readFileSync(cookbook, 'utf8'), heading, `executors/${spec.kind}/cookbook.md`),
    sh(command, placeholders, options = {}) {
      const expanded = expand(command, placeholders);
      notes.push(`$ ${expanded}`);
      const ran = spawnSync('sh', ['-ec', expanded], {
        cwd: dir,
        encoding: 'utf8',
        env,
        timeout: COMMAND_TIMEOUT_MS,
        maxBuffer: 2 ** 26,
      });
      if (ran.status === 0 || (ran.status !== null && options.allow?.includes(ran.status)))
        return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr };
      const ending = ran.status === null ? `signal ${ran.signal}` : `exit ${ran.status}`;
      const tail = `${ran.stdout ?? ''}\n${ran.stderr ?? ''}`.trim().split(/\r?\n/).slice(-3);
      throw new Error(
        `\`${expanded}\` failed (${ending}): ${ran.error?.message ?? tail.join(' ')}`,
      );
    },
  };

  try {
    await spec.run(context);
  } catch (error) {
    return done('failed', [`command: ${said(error)}`]);
  }
  if (!existsSync(output) || statSync(output).size === 0)
    return done('failed', [`command: the recipe wrote nothing at ${spec.output}`]);
  if (!existsSync(source))
    return done('failed', [`command: the recipe removed its source, ${basename(spec.source)}`]);
  if (!readFileSync(source).equals(readFileSync(fixture)))
    return done('failed', [`command: the recipe changed its source, ${basename(spec.source)}`]);

  /** @type {string} */
  let decoded;
  try {
    decoded = await spec.decode(context);
  } catch (error) {
    return done('failed', [`decode: ${said(error)}`]);
  }
  if (typeof decoded !== 'string' || decoded.trim() === '')
    return done('failed', ['decode: the decoder said nothing; it must say what it decoded']);
  notes.push(`decode: ${decoded}`);

  const before = statSync(fixture).size;
  const after = statSync(output).size;
  const savings = formatSavings(before, after);
  notes.push(
    `bytes: ${formatBytes(before)} -> ${formatBytes(after)} (${spec.source} -> ${output})`,
  );
  if (after >= before)
    return done('failed', [
      `size: the output is ${formatBytes(after)} bytes and the source is ${formatBytes(before)}; a pass needs strictly fewer`,
    ]);

  const table = join(skillRoot, 'executors', spec.kind, 'expectations.md');
  try {
    const cells = spec.row({
      before,
      after,
      savings,
      decoded,
      versions: tools.found,
      measured: `**measured** smoke run (${tools.found.join(', ')})`,
    });
    const taken = MEASURED_COLUMNS.filter((column) => column in cells);
    if (taken.length > 0)
      throw new Error(
        `the case filled ${taken.join(', ')}; the batch fills those from its own measurement`,
      );
    const written = recordRow(readFileSync(table, 'utf8'), {
      ...cells,
      Before: formatBytes(before),
      After: formatBytes(after),
      Savings: savings,
    });
    if (record) writeFileSync(table, written.text);
    notes.push(
      `${record ? 'recorded in' : 'not recorded (--no-record); the row for'} executors/${spec.kind}/expectations.md:`,
      written.line,
    );
  } catch (error) {
    return done('failed', [`table: ${said(error)}`]);
  }
  return done('verified', []);
}

/**
 * Runs every case in `files`, one after another, reporting each as it finishes and a count at the
 * end. A skipped case is counted as skipped and never as verified, and a case that fails, however
 * it fails, does not stop the ones after it.
 * @param {object} options
 * @param {string} options.skillRoot
 * @param {string[]} options.files the case files to run
 * @param {string} options.scratch
 * @param {boolean} options.record
 * @param {Record<string, string | undefined>} [options.env]
 * @param {(line: string) => void} [options.log]
 * @returns {Promise<{ results: CaseResult[], verified: number, failed: number, skipped: number }>}
 */
export async function runBatch({ skillRoot, files, scratch, record, env, log = () => {} }) {
  const label = { verified: 'ok  ', failed: 'FAIL', skipped: 'SKIP' };
  /** @type {CaseResult[]} */
  const results = [];
  for (const file of files) {
    const result = await runCase(file, { skillRoot, scratch, record, env });
    results.push(result);
    log(`${label[result.status]}  ${result.id} (${result.ms} ms)`);
    for (const line of [...result.reasons, ...result.notes]) log(`      ${line}`);
  }
  /** @param {CaseResult['status']} status */
  const count = (status) => results.filter((result) => result.status === status).length;
  const [verified, failed, skipped] = [count('verified'), count('failed'), count('skipped')];
  log(
    `${results.length} case${results.length === 1 ? '' : 's'}: ` +
      `${verified} verified, ${failed} failed, ${skipped} skipped`,
  );
  return { results, verified, failed, skipped };
}
