import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  caseId,
  casesAt,
  discoverCases,
  expand,
  formatBytes,
  formatSavings,
  readRecipe,
  recordRow,
  resolveTools,
  runBatch,
  runCase,
} from './kit.mjs';

const temp = mkdtempSync(join(tmpdir(), 'asset-smoke-kit-'));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

// A stand-in skill directory: one executor named `demo`, whose recipe keeps the first 100 bytes of
// a 400-byte text fixture. Every command a stand-in case runs is a plain shell utility.
const root = join(temp, 'skill');
const table = join(root, 'executors', 'demo', 'expectations.md');
const TABLE = [
  '# Demo: size expectations',
  '',
  '| Source | Tool + settings | Before | After | Savings | Fidelity | Notes |',
  '|--------|-----------------|--------|-------|---------|----------|-------|',
  '| an earlier source | `earlier` | 900 | 300 | 66.7% | lossy | **measured** by hand |',
  '| _e.g. a longer text_ | `head -c 50` | _TBD_ | _TBD_ | _TBD_ | lossy | not run |',
  '| … | | | | | | |',
  '',
  'Prose below the table.',
  '',
].join('\n');
mkdirSync(join(root, 'executors', 'demo'), { recursive: true });
mkdirSync(join(root, 'fixtures'));
mkdirSync(join(root, 'smoke'));
writeFileSync(join(root, 'fixtures', 'words.txt'), 'word '.repeat(80));
writeFileSync(
  join(root, 'executors', 'demo', 'cookbook.md'),
  [
    '# Demo: cookbook',
    '',
    '### Keep the first hundred bytes (lossy)',
    '**For** the tests. **Validate** `wc -c`.',
    '```sh',
    '# a comment, not a heading',
    'head -c 100 IN.txt > OUT.txt',
    '```',
    'with a config:',
    '```js',
    'export default { keep: 100 };',
    '```',
    '',
    '### Another recipe',
    '```sh',
    'true',
    '```',
    '',
  ].join('\n'),
);
beforeEach(() => writeFileSync(table, TABLE));

const SHELL = "[{ name: 'sh', probe: ['-c', 'echo sh 1.0'], install: 'a shell' }]";
const RECIPE = "recipe('Keep the first hundred bytes (lossy)').blocks.sh[0]";
const FILL = "{ 'IN.txt': source, 'OUT.txt': output }";
let made = 0;

/**
 * Registers a stand-in case and returns its file: under a name no earlier test used, or as the
 * file `at`, whose directory is made.
 */
function register(
  parts: { kind?: string; tools?: string; run?: string; decode?: string; row?: string } = {},
  at?: string,
): string {
  made += 1;
  const file = at ?? join(root, 'smoke', `demo-${made}.case.mjs`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    [
      'export default {',
      `  kind: '${parts.kind ?? 'demo'}',`,
      "  source: 'fixtures/words.txt',",
      "  output: 'words.out.txt',",
      `  tools: ${parts.tools ?? SHELL},`,
      `  run: ({ recipe, sh, source, output }) => { ${parts.run ?? `sh(${RECIPE}, ${FILL});`} },`,
      `  decode: ({ sh, output }) => { ${
        parts.decode ??
        "return 'read ' + sh('wc -c < OUT.txt', { 'OUT.txt': output }).stdout.trim() + ' bytes back';"
      } },`,
      `  row: ({ measured, decoded }) => (${
        parts.row ??
        "{ Source: 'eighty words', 'Tool + settings': '`head -c 100`', Fidelity: 'lossy', Notes: measured + '; ' + decoded }"
      }),`,
      '};',
      '',
    ].join('\n'),
  );
  return file;
}

const judge = (file: string, record = true) =>
  runCase(file, { skillRoot: root, scratch: join(temp, 'scratch'), record });

const ROW =
  '| eighty words | `head -c 100` | 400 | 100 | 75.0% | lossy | **measured** smoke run (sh sh 1.0); read 100 bytes back |';

describe('a case that runs, decodes, and comes out smaller', () => {
  it('is verified, and its measured row goes above the first placeholder row', async () => {
    const result = await judge(register());
    expect(result.status).toBe('verified');
    expect(result.reasons).toEqual([]);
    expect(readFileSync(table, 'utf8').split('\n').slice(4, 7)).toEqual([
      '| an earlier source | `earlier` | 900 | 300 | 66.7% | lossy | **measured** by hand |',
      ROW,
      '| _e.g. a longer text_ | `head -c 50` | _TBD_ | _TBD_ | _TBD_ | lossy | not run |',
    ]);
  });

  it('records the bytes of the files it left in scratch', async () => {
    const result = await judge(register());
    const bytes = result.notes.find((note) => note.startsWith('bytes: ')) ?? '';
    const output = /-> (\S+)\)$/.exec(bytes)?.[1] ?? '';
    expect(output.startsWith(join(temp, 'scratch', `${result.id}-`))).toBe(true);
    expect(statSync(join(root, 'fixtures', 'words.txt')).size).toBe(400);
    expect(statSync(output).size).toBe(100);
    expect(bytes).toBe(`bytes: 400 -> 100 (fixtures/words.txt -> ${output})`);
  });

  it('runs in a new scratch directory every time, and leaves each in place', async () => {
    const file = register();
    const scratch = join(temp, 'scratch-twice');
    const runs = [
      await runCase(file, { skillRoot: root, scratch, record: false }),
      await runCase(file, { skillRoot: root, scratch, record: false }),
    ];
    expect(runs.map((run) => run.status)).toEqual(['verified', 'verified']);
    const dirs = readdirSync(scratch);
    expect(dirs).toHaveLength(2);
    for (const dir of dirs) {
      expect(dir.startsWith(`${caseId(file)}-`)).toBe(true);
      expect(readdirSync(join(scratch, dir)).sort()).toEqual(['words.out.txt', 'words.txt']);
    }
  });

  it('replaces its own row on a rerun instead of adding a second', async () => {
    const file = register();
    await judge(file);
    const once = readFileSync(table, 'utf8');
    await judge(file);
    expect(readFileSync(table, 'utf8')).toBe(once);
    expect(once.split(ROW)).toHaveLength(2);
  });

  it('writes nothing without `record`, and still reports the row it would write', async () => {
    const result = await judge(register(), false);
    expect(result.status).toBe('verified');
    expect(readFileSync(table, 'utf8')).toBe(TABLE);
    expect(result.notes).toContain(ROW);
  });
});

describe('a case the batch rejects', () => {
  const rejected: [string, Parameters<typeof register>[0], RegExp][] = [
    [
      'a command that exits non-zero',
      { run: "sh('exit 3');" },
      /^command: `exit 3` failed \(exit 3\)/,
    ],
    [
      'a recipe that writes no output',
      { run: "sh('true');" },
      /^command: the recipe wrote nothing at words.out.txt$/,
    ],
    [
      'a recipe that edits its source in place',
      { run: `sh(${RECIPE}, ${FILL}); sh('echo more >> IN.txt', { 'IN.txt': source });` },
      /^command: the recipe changed its source, words.txt$/,
    ],
    [
      'a recipe that moves its source to the output',
      { run: `sh('mv IN.txt OUT.txt', ${FILL});` },
      /^command: the recipe removed its source, words.txt$/,
    ],
    [
      'a recipe that leaves a directory where its source was',
      { run: `sh(${RECIPE}, ${FILL}); sh('rm IN.txt && mkdir IN.txt', { 'IN.txt': source });` },
      /^error: EISDIR/,
    ],
    [
      'a case whose tool has no probe',
      { tools: "[{ name: 'sh', install: 'a shell' }]" },
      /^error: /,
    ],
    [
      'an output its decoder cannot read',
      { decode: "throw new Error('not a text file');" },
      /^decode: not a text file$/,
    ],
    [
      'a corrupt output its decoding command fails on',
      {
        run: "sh('head -c 100 /dev/urandom > OUT.txt', { 'OUT.txt': output });",
        decode: "sh('grep -q word OUT.txt', { 'OUT.txt': output }); return 'found words';",
      },
      /^decode: `grep -q word .*` failed \(exit [12]\)/,
    ],
    ['a decoder that says nothing', { decode: "return '';" }, /^decode: the decoder said nothing/],
    [
      'an output the same size as its source',
      { run: `sh('cp IN.txt OUT.txt', ${FILL});` },
      /^size: the output is 400 bytes and the source is 400; a pass needs strictly fewer$/,
    ],
    [
      'an output larger than its source',
      { run: `sh('cat IN.txt IN.txt > OUT.txt', ${FILL});` },
      /^size: the output is 800 bytes and the source is 400;/,
    ],
    [
      'a row that leaves a column of the table empty',
      { row: "{ Source: 'eighty words', 'Tool + settings': '`head`', Notes: measured }" },
      /^table: the case left Fidelity unfilled$/,
    ],
    [
      'a row with a column the table does not have',
      { row: "{ Source: 's', 'Tool + settings': 't', Fidelity: 'lossy', Notes: 'n', VMAF: '95' }" },
      /^table: the table has no column named VMAF; it has Source, Tool \+ settings, Before,/,
    ],
    [
      'a row that supplies its own byte count',
      {
        row: "{ Source: 's', 'Tool + settings': 't', Fidelity: 'lossy', Notes: 'n', Before: '1' }",
      },
      /^table: the case filled Before; the batch fills those from its own measurement$/,
    ],
    [
      'a kind with no expectations table',
      { kind: 'nowhere' },
      /^no executors\/nowhere\/expectations.md to record into$/,
    ],
  ];

  for (const [what, parts, reason] of rejected)
    it(`fails ${what} and records no row`, async () => {
      const result = await judge(register(parts));
      expect(result.status).toBe('failed');
      expect(result.reasons).toHaveLength(1);
      expect(result.reasons[0]).toMatch(reason);
      expect(readFileSync(table, 'utf8')).toBe(TABLE);
    });

  it('fails a case that wrote nothing, though an earlier case of the same name wrote that output', async () => {
    const files = [
      register({}, join(temp, 'same-name', 'first', 'twin.case.mjs')),
      register(
        {
          run: '',
          row: "{ Source: 'the second twin', 'Tool + settings': '`true`', Fidelity: 'lossy', Notes: measured }",
        },
        join(temp, 'same-name', 'second', 'twin.case.mjs'),
      ),
    ];
    const batch = await runBatch({
      skillRoot: root,
      files,
      scratch: join(temp, 'scratch-same-name'),
      record: true,
    });
    expect(batch.results.map((result) => [result.id, result.status])).toEqual([
      ['twin', 'verified'],
      ['twin', 'failed'],
    ]);
    expect(batch.results[1]?.reasons).toEqual([
      'command: the recipe wrote nothing at words.out.txt',
    ]);
    const written = readFileSync(table, 'utf8');
    expect(written).toBe(TABLE.replace('| _e.g.', `${ROW}\n| _e.g.`));
    expect(written).not.toContain('the second twin');
  });

  it('goes on to the next case after one whose recipe leaves its files unreadable', async () => {
    const files = [
      register({ run: `sh('mv IN.txt OUT.txt', ${FILL});` }),
      register({
        run: `sh(${RECIPE}, ${FILL}); sh('rm IN.txt && mkdir IN.txt', { 'IN.txt': source });`,
      }),
      register(),
    ];
    const lines: string[] = [];
    const batch = await runBatch({
      skillRoot: root,
      files,
      scratch: join(temp, 'scratch'),
      record: true,
      log: (line) => lines.push(line),
    });
    expect(batch.results.map((result) => result.status)).toEqual(['failed', 'failed', 'verified']);
    expect(lines.at(-1)).toBe('3 cases: 1 verified, 2 failed, 0 skipped');
    expect(readFileSync(table, 'utf8')).toBe(TABLE.replace('| _e.g.', `${ROW}\n| _e.g.`));
  });

  it('fails a file that does not export a case', async () => {
    const file = join(root, 'smoke', 'shapeless.case.mjs');
    writeFileSync(file, "export default { kind: 'demo' };\n");
    const result = await judge(file);
    expect(result.status).toBe('failed');
    expect(result.reasons).toEqual([
      'a case default-exports { kind, source, output, tools, run, decode, row }',
    ]);
    rmSync(file);
  });
});

describe('a case whose tool is missing', () => {
  const absent =
    "[{ name: 'sh', probe: ['-c', 'echo sh 1.0'], install: 'a shell' }, " +
    "{ name: 'no-such-optimizer-203', probe: ['--version'], install: '`apt install it`' }]";

  it('is skipped with the install that supplies the tool, and records no row', async () => {
    const result = await judge(register({ tools: absent }));
    expect(result.status).toBe('skipped');
    expect(result.reasons).toEqual([
      'no no-such-optimizer-203 on the PATH; install: `apt install it`',
    ]);
    expect(readFileSync(table, 'utf8')).toBe(TABLE);
  });

  it('is counted as skipped, never as verified, beside one that passed and one that failed', async () => {
    const files = [
      register(),
      register({ tools: absent }),
      register({ run: `sh('cp IN.txt OUT.txt', ${FILL});` }),
    ];
    const lines: string[] = [];
    const batch = await runBatch({
      skillRoot: root,
      files,
      scratch: join(temp, 'scratch'),
      record: true,
      log: (line) => lines.push(line),
    });
    expect([batch.verified, batch.failed, batch.skipped]).toEqual([1, 1, 1]);
    expect(batch.results.map((result) => result.status)).toEqual(['verified', 'skipped', 'failed']);
    expect(lines.filter((line) => !line.startsWith(' ')).map((line) => line.slice(0, 4))).toEqual([
      'ok  ',
      'SKIP',
      'FAIL',
      '3 ca',
    ]);
    expect(lines.at(-1)).toBe('3 cases: 1 verified, 1 failed, 1 skipped');
    expect(readFileSync(table, 'utf8').split(ROW)).toHaveLength(2);
  });
});

describe('resolveTools', () => {
  it('reports the first line of a probe, or the part of it a case picks', () => {
    const tools = resolveTools([
      { name: 'sh', probe: ['-c', 'echo 1.2.3; echo more'], install: 'a shell' },
      {
        name: 'sh',
        probe: ['-c', 'echo Version: Thing 7.1-2 Q16 >&2'],
        pick: /Thing [\w.-]+/,
        install: 'a shell',
      },
    ]);
    expect(tools).toEqual({ found: ['sh 1.2.3', 'Thing 7.1-2'], missing: [] });
  });

  it('reports a tool whose probe exits non-zero as missing, by its probe', () => {
    const tools = resolveTools([{ name: 'sh', probe: ['-c', 'exit 4'], install: 'a newer shell' }]);
    expect(tools).toEqual({
      found: [],
      missing: ['`sh -c exit 4` exited 4; install: a newer shell'],
    });
  });
});

describe('readRecipe', () => {
  const cookbook = readFileSync(join(root, 'executors', 'demo', 'cookbook.md'), 'utf8');

  it('reads an entry down to the next heading, with its fenced blocks by language', () => {
    const recipe = readRecipe(cookbook, 'Keep the first hundred bytes (lossy)', 'the cookbook');
    expect(recipe.blocks).toEqual({
      sh: ['# a comment, not a heading\nhead -c 100 IN.txt > OUT.txt\n'],
      js: ['export default { keep: 100 };\n'],
    });
    expect(recipe.text).toContain('**Validate** `wc -c`.');
    expect(recipe.text).not.toContain('Another recipe');
  });

  it('reads the same entry from a checkout with CRLF line endings', () => {
    const recipe = readRecipe(cookbook.replaceAll('\n', '\r\n'), 'Another recipe', 'the cookbook');
    expect(recipe.blocks).toEqual({ sh: ['true\n'] });
  });

  it('names the cookbook when the heading is gone', () => {
    expect(() => readRecipe(cookbook, 'Keep the first half', 'executors/demo/cookbook.md')).toThrow(
      'no recipe "Keep the first half" in executors/demo/cookbook.md',
    );
  });
});

describe('expand', () => {
  it('fills each placeholder with its path in single quotes', () => {
    expect(
      expand('tool --flag IN.svg -o OUT.svg\n', { 'IN.svg': "/a b/it's.svg", 'OUT.svg': '/o.svg' }),
    ).toBe("tool --flag '/a b/it'\\''s.svg' -o '/o.svg'");
  });

  it('fills a placeholder only where it stands as a bare word', () => {
    expect(expand('cp IN.txt MAIN.txt.bak; cat ./IN.txt IN.txt.bak', { 'IN.txt': '/x' })).toBe(
      "cp '/x' MAIN.txt.bak; cat ./IN.txt IN.txt.bak",
    );
  });

  it('never fills a placeholder inside a path it has just written', () => {
    expect(expand('mv A.txt B.txt', { 'A.txt': '/tmp/ B.txt', 'B.txt': '/b' })).toBe(
      "mv '/tmp/ B.txt' '/b'",
    );
  });

  it('throws when the command no longer holds a placeholder the case fills', () => {
    expect(() => expand('tool IN.svg', { 'IN.svg': '/a', 'OUT.svg': '/b' })).toThrow(
      'the command has no OUT.svg to fill: tool IN.svg',
    );
  });
});

describe('recordRow', () => {
  const cells = { Source: 's', 'Tool + settings': 't', Before: '9', After: '3', Savings: '66.7%' };
  const header = '| Source | Tool + settings | Before | After | Savings |\n|---|---|---|---|---|';

  it('appends to a table that has no placeholder row, and keeps what follows it', () => {
    const written = recordRow(`${header}\n| a | b | 4 | 2 | 50.0% |\n\nAfter.\n`, cells);
    expect(written.line).toBe('| s | t | 9 | 3 | 66.7% |');
    expect(written.text).toBe(
      `${header}\n| a | b | 4 | 2 | 50.0% |\n| s | t | 9 | 3 | 66.7% |\n\nAfter.\n`,
    );
  });

  it('keeps CRLF line endings', () => {
    const crlf = `${header}\n| … | | | | |\n`.replaceAll('\n', '\r\n');
    expect(recordRow(crlf, cells).text).toBe(
      `${header}\n| s | t | 9 | 3 | 66.7% |\n| … | | | | |\n`.replaceAll('\n', '\r\n'),
    );
  });

  it('refuses a table without the measured columns, a file without a table, and a pipe in a cell', () => {
    expect(() => recordRow('| Source | Notes |\n|---|---|\n', cells)).toThrow(
      'the table has no Before, After, Savings column',
    );
    expect(() => recordRow('No table here.\n', cells)).toThrow('the file holds no table');
    expect(() => recordRow(`${header}\n`, { ...cells, Source: 'a | b' })).toThrow(
      'a cell cannot hold a pipe or a line break: Source',
    );
  });
});

describe('formatting', () => {
  it('writes bytes with thousands separators and savings to one decimal', () => {
    expect(formatBytes(6235344)).toBe('6,235,344');
    expect(formatSavings(6235344, 13980)).toBe('99.8%');
    expect(formatSavings(5010, 1524)).toBe('69.6%');
  });
});

describe('finding cases', () => {
  it('discovers the case files of a skill directory in name order', () => {
    const found = join(temp, 'found');
    mkdirSync(join(found, 'smoke'), { recursive: true });
    for (const name of ['b.case.mjs', 'a.case.mjs', 'kit.mjs'])
      writeFileSync(join(found, 'smoke', name), '');
    const files = discoverCases(found);
    expect(files.map(caseId)).toEqual(['a', 'b']);
    expect(casesAt(join(found, 'smoke'))).toEqual(files);
    expect(casesAt(join(found, 'smoke', 'b.case.mjs'))).toEqual([
      join(found, 'smoke', 'b.case.mjs'),
    ]);
  });

  it('refuses a path that names no case', () => {
    expect(() => casesAt(join(temp, 'nothing-here'))).toThrow('no .case.mjs case at');
  });
});

// The registered vector case, driven over the cookbook and the table as committed, with stand-in
// tools on the PATH, so a renamed heading, a lost placeholder, or a changed column fails here. It
// runs in a copy of the skill directory: a stand-in measurement must never reach the real table.
describe('the vector case', () => {
  const committed = join(import.meta.dir, '..');
  const skill = join(temp, 'skill-copy');
  cpSync(committed, skill, { recursive: true });
  const vector = join(skill, 'smoke', 'vector.case.mjs');
  const expectations = join(skill, 'executors', 'vector', 'expectations.md');
  const COMMITTED = readFileSync(expectations, 'utf8');
  beforeEach(() => writeFileSync(expectations, COMMITTED));

  /**
   * A directory of stand-in svgo, resvg, and compare. `svgo` runs before the stand-in writes its
   * output, `minified` filters the source on its way to the first 1,000 bytes of output, and
   * `compare` replaces the comparison.
   */
  function standIns(
    name: string,
    parts: { svgo?: string; minified?: string; compare?: string } = {},
  ): string {
    const bin = join(temp, name);
    mkdirSync(bin);
    const tools = {
      svgo: `[ "$1" = --version ] && { echo 9.9.9; exit 0; }
[ "$1 $2 $3 $5" = "--multipass --config svgo.config.mjs -o" ] || { echo "unexpected: $*" >&2; exit 2; }
grep -q "cleanupIds: false" svgo.config.mjs || { echo "no config" >&2; exit 2; }
${parts.svgo ?? ''}
${parts.minified ?? 'cat'} < "$4" | head -c 1000 > "$6"`,
      resvg: `[ "$1" = --version ] && { echo 0.0.1; exit 0; }
cp "$1" "$2"`,
      compare: `[ "$1" = -version ] && { echo "Version: ImageMagick 7.0.0-0 Q16 x86_64"; exit 0; }
${parts.compare ?? 'echo "0 (0)" >&2'}`,
    };
    for (const [tool, body] of Object.entries(tools)) {
      writeFileSync(join(bin, tool), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, tool), 0o755);
    }
    return bin;
  }

  const drive = (bin: string, record = false) =>
    runCase(vector, {
      skillRoot: skill,
      scratch: join(temp, `scratch-${bin.split('/').at(-1)}`),
      record,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });

  it('runs the cookbook recipe with its config, renders both files, and fits the vector table', async () => {
    const before = readFileSync(expectations, 'utf8');
    const result = await drive(standIns('tools-pass'));
    expect(result.reasons).toEqual([]);
    expect(result.status).toBe('verified');
    expect(result.notes[0]).toBe('tools: svgo 9.9.9, resvg 0.0.1, ImageMagick 7.0.0-0');
    expect(
      result.notes.filter((note) => note.startsWith('$ ')).map((note) => note.split(' ')[1]),
    ).toEqual(['svgo', 'resvg', 'resvg', 'compare']);
    expect(result.notes.at(-1)).toMatch(
      /^\| flat icon, .* \| `svgo --multipass --config svgo.config.mjs`, .* \| 5,010 \| 1,000 \| 80.0% \| \*\*measured\*\* smoke run \(svgo 9.9.9, resvg 0.0.1, ImageMagick 7.0.0-0\); .* \|$/,
    );
    expect(readFileSync(expectations, 'utf8')).toBe(before);
  });

  it('fails when the renders differ', async () => {
    const result = await drive(
      standIns('tools-differ', { compare: 'echo "3 (0.0003)" >&2; exit 1' }),
    );
    expect(result.status).toBe('failed');
    expect(result.reasons).toEqual([
      'decode: the renders differ: compare -metric AE before.png after.png diff.png counted 3 differing pixels',
    ]);
  });

  it('fails when svgo ignores part of the config', async () => {
    const warning =
      'You are trying to configure removeViewBox which is not part of preset-default.';
    const result = await drive(standIns('tools-warn', { svgo: `echo "${warning}" >&2` }));
    expect(result.status).toBe('failed');
    expect(result.reasons).toEqual([
      `command: svgo ignored part of the cookbook's config: ${warning}`,
    ]);
  });

  // What svgo 3.3.5 does with the cookbook's config. The renders cannot show it: resvg draws each
  // file at its own width and height.
  it('fails an output that lost the viewBox, and leaves the table as it was', async () => {
    const result = await drive(standIns('tools-no-viewbox', { minified: 'grep -v viewBox' }), true);
    expect(result.status).toBe('failed');
    expect(result.reasons).toEqual([
      'decode: the output has no viewBox and the source has "0 0 96 96"; ' +
        'the recipe must keep it (svgo 3 needs `removeViewBox: false` in the config)',
    ]);
    expect(result.notes.filter((note) => note.startsWith('$ '))).toHaveLength(1);
    expect(readFileSync(expectations, 'utf8')).toBe(COMMITTED);
  });

  it('fails an output whose viewBox differs from that of the source', async () => {
    const result = await drive(
      standIns('tools-other-viewbox', { minified: "sed 's/0 0 96 96/0 0 48 48/'" }),
      true,
    );
    expect(result.status).toBe('failed');
    expect(result.reasons[0]).toMatch(
      /^decode: the output has viewBox "0 0 48 48" and the source has "0 0 96 96"; /,
    );
    expect(readFileSync(expectations, 'utf8')).toBe(COMMITTED);
  });

  // The command itself, over two paths: a case for the vector table whose recipe moves its source
  // away, then the vector case. The first once stopped the batch with ENOENT before the second ran.
  it('run.mjs fails the case that removed its source, still verifies and records the vector case, and exits 1', () => {
    const moved = join(temp, 'controls', 'moved.case.mjs');
    mkdirSync(dirname(moved), { recursive: true });
    writeFileSync(
      moved,
      [
        'export default {',
        "  kind: 'vector',",
        "  source: 'fixtures/flat-icon.svg',",
        "  output: 'moved.svg',",
        `  tools: ${SHELL},`,
        "  run: ({ sh, source, output }) => { sh('mv IN.svg OUT.svg', { 'IN.svg': source, 'OUT.svg': output }); },",
        "  decode: () => 'read it back',",
        "  row: ({ measured }) => ({ Source: 'a moved source', 'Tool + settings': '`mv`', Notes: measured }),",
        '};',
        '',
      ].join('\n'),
    );
    const tmp = join(temp, 'run-tmp');
    mkdirSync(tmp);
    const ran = spawnSync(process.execPath, [join(skill, 'smoke', 'run.mjs'), moved, vector], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${standIns('tools-run')}:${process.env.PATH}`,
        TMPDIR: tmp,
      },
    });
    const lines = ran.stdout.split('\n');
    expect(lines[0]?.startsWith(`scratch: ${join(tmp, 'asset-smoke-')}`)).toBe(true);
    expect(lines.filter((line) => /^(ok|FAIL|SKIP|\d)/.test(line))).toEqual([
      expect.stringMatching(/^FAIL {2}moved \(\d+ ms\)$/),
      expect.stringMatching(/^ok {4}vector \(\d+ ms\)$/),
      '2 cases: 1 verified, 1 failed, 0 skipped',
    ]);
    expect(lines).toContain('      command: the recipe removed its source, flat-icon.svg');
    expect(ran.status).toBe(1);

    const stood = (text: string) =>
      text.split('\n').filter((line) => !line.includes('flat-icon.svg'));
    const written = readFileSync(expectations, 'utf8');
    expect(stood(written)).toEqual(stood(COMMITTED));
    expect(written).not.toContain('a moved source');
    expect(written.split('\n').filter((line) => line.includes('flat-icon.svg'))).toEqual([
      expect.stringMatching(
        /^\| flat icon, .* \| 5,010 \| 1,000 \| 80.0% \| \*\*measured\*\* smoke run \(svgo 9.9.9, /,
      ),
    ]);
  });

  it('has a committed row whose Before is the size of the fixture as committed', () => {
    const row = readFileSync(join(committed, 'executors', 'vector', 'expectations.md'), 'utf8')
      .split(/\r?\n/)
      .find((line) => line.includes('fixtures/flat-icon.svg'));
    const bytes = formatBytes(statSync(join(committed, 'fixtures', 'flat-icon.svg')).size);
    expect(row?.split('|')[3]?.trim()).toBe(bytes);
    expect(row).toContain('**measured** smoke run');
  });
});

// The registered model case, driven the same way: the cookbook and the table as committed, a copy
// of the skill directory, and stand-in gltf-transform and gltf_validator on the PATH. The stand-in
// validator writes the report the real one writes beside each file it is given.
describe('the model case', () => {
  const committed = join(import.meta.dir, '..');
  const skill = join(temp, 'skill-copy-model');
  cpSync(committed, skill, { recursive: true });
  const model = join(skill, 'smoke', 'model.case.mjs');
  const expectations = join(skill, 'executors', 'model', 'expectations.md');
  const COMMITTED = readFileSync(expectations, 'utf8');

  /**
   * A directory of stand-in gltf-transform and gltf_validator. `load` runs before the stand-in
   * load test copies its input; `shipped` and `loaded` change what the validator reports for the
   * output and for the loaded file (`used`, `width`, `vertices`, `triangles`, `errors`); `bare`
   * replaces the validator's answer when it is run with no input, which is its version probe.
   */
  function standIns(
    name: string,
    parts: { load?: string; shipped?: string; loaded?: string; bare?: string } = {},
  ): string {
    const bin = join(temp, name);
    mkdirSync(bin);
    const report =
      '{"issues":{"numErrors":%s,"numWarnings":0},"info":{"extensionsUsed":[%s],' +
      '"resources":[{"mimeType":"application/gltf-buffer"},{"mimeType":"%s","image":{"width":%s,"height":128}}],' +
      '"totalVertexCount":%s,"totalTriangleCount":%s}}';
    const tools = {
      'gltf-transform': `[ "$1" = --version ] && { echo 9.9.9; exit 0; }
case "$1" in
  optimize)
    [ "$4 $5 $6 $7" = "--compress draco --texture-compress webp" ] || { echo "unexpected: $*" >&2; exit 2; }
    head -c 1000 "$2" > "$3" ;;
  png)
    [ "$4 $5" = "--formats webp" ] || { echo "unexpected: $*" >&2; exit 2; }
    ${parts.load ?? ':'}
    cp "$2" "$3" ;;
  *) echo "unexpected: $*" >&2; exit 2 ;;
esac`,
      gltf_validator: `[ $# -eq 0 ] && { ${parts.bare ?? 'echo "glTF 2.0 Validator, version 0.0.1"; echo "Usage: gltf_validator [<options>] <input>"'}; exit 1; }
used=; mime=image/png; width=128; vertices=1261; triangles=2304; errors=0
case "$1" in
  *.opt.glb)
    used='"EXT_texture_webp","KHR_draco_mesh_compression"'; mime=image/webp
    ${parts.shipped ?? ':'} ;;
  *.loaded.glb)
    ${parts.loaded ?? ':'} ;;
esac
printf '${report}\\n' "$errors" "$used" "$mime" "$width" "$vertices" "$triangles" > "$1.report.json"
echo "Errors: $errors, Warnings: 0, Infos: 0, Hints: 0" >&2
[ "$errors" = 0 ]`,
    };
    for (const [tool, body] of Object.entries(tools)) {
      writeFileSync(join(bin, tool), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, tool), 0o755);
    }
    return bin;
  }

  const drive = (bin: string) =>
    runCase(model, {
      skillRoot: skill,
      scratch: join(temp, `scratch-${bin.split('/').at(-1)}`),
      record: false,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });

  it('runs the cookbook recipe, validates, loads, validates the loaded file, and fits the model table', async () => {
    const result = await drive(standIns('model-tools-pass'));
    expect(result.reasons).toEqual([]);
    expect(result.status).toBe('verified');
    expect(result.notes[0]).toBe('tools: gltf-transform 9.9.9, gltf_validator 0.0.1');
    // Each command as run, with every quoted scratch path cut down to its file name.
    expect(
      result.notes
        .filter((note) => note.startsWith('$ '))
        .map((note) => note.slice(2).replace(/'[^']*\/([^'/]+)'/g, '$1')),
    ).toEqual([
      'gltf-transform optimize torus-knot.glb torus-knot.opt.glb --compress draco --texture-compress webp',
      'gltf_validator torus-knot.glb',
      'gltf_validator torus-knot.opt.glb',
      'gltf-transform png torus-knot.opt.glb torus-knot.loaded.glb --formats webp',
      'gltf_validator torus-knot.loaded.glb',
    ]);
    expect(result.notes.at(-1)).toMatch(
      /^\| generated torus knot: .* \| `gltf-transform optimize --compress draco --texture-compress webp` \| 97,396 \| 1,000 \| 99\.0% \| yes: the output validates \(0 errors, 0 warnings\); .* with 1,261 vertices, 2,304 of the source's 2,304 triangles, and the 128x128 texture \| \*\*measured\*\* smoke run \(gltf-transform 9\.9\.9, gltf_validator 0\.0\.1\); .* \|$/,
    );
    expect(readFileSync(expectations, 'utf8')).toBe(COMMITTED);
  });

  it('fails when the validator finds an error in the output', async () => {
    const result = await drive(standIns('model-tools-invalid', { shipped: 'errors=1' }));
    expect(result.status).toBe('failed');
    expect(result.reasons).toEqual([
      expect.stringMatching(
        /^decode: `gltf_validator '.*torus-knot\.opt\.glb'` failed \(exit 1\): Errors: 1, /,
      ),
    ]);
  });

  it('fails an output the recipe left without Draco or without WebP', async () => {
    const plain = await drive(
      standIns('model-tools-no-draco', { shipped: `used='"EXT_texture_webp"'` }),
    );
    expect(plain.status).toBe('failed');
    expect(plain.reasons).toEqual([
      "decode: the output does not use KHR_draco_mesh_compression; the recipe's compression was not applied",
    ]);
    const neither = await drive(standIns('model-tools-no-compression', { shipped: 'used=' }));
    expect(neither.reasons).toEqual([
      "decode: the output does not use KHR_draco_mesh_compression or EXT_texture_webp; the recipe's compression was not applied",
    ]);
  });

  // What gltf-transform 4.5.1 answers for a GLB whose Draco payload was overwritten; the validator
  // had passed that file with 0 errors.
  it('fails when the load test cannot decode the output', async () => {
    const error = 'error: [KHR_draco_mesh_compression] Unknown geometry type.';
    const result = await drive(
      standIns('model-tools-undecodable', { load: `echo "${error}" >&2; exit 1` }),
    );
    expect(result.status).toBe('failed');
    expect(result.reasons).toEqual([
      expect.stringMatching(
        /^decode: `gltf-transform png .*` failed \(exit 1\): error: \[KHR_draco_mesh_compression\] Unknown geometry type\.$/,
      ),
    ]);
  });

  it('fails a loaded file that still needs a decoder', async () => {
    const result = await drive(
      standIns('model-tools-still-draco', { loaded: `used='"KHR_draco_mesh_compression"'` }),
    );
    expect(result.status).toBe('failed');
    expect(result.reasons).toEqual([
      'decode: the loaded GLB still needs KHR_draco_mesh_compression decoded',
    ]);
  });

  it('fails an output that decodes to no triangles, or to more than the source has', async () => {
    const none = await drive(standIns('model-tools-empty', { loaded: 'triangles=0' }));
    expect(none.status).toBe('failed');
    expect(none.reasons).toEqual(['decode: the output decoded to 1,261 vertices and 0 triangles']);
    const more = await drive(standIns('model-tools-more', { loaded: 'triangles=2305' }));
    expect(more.status).toBe('failed');
    expect(more.reasons).toEqual([
      'decode: the output decoded to 2,305 triangles and the source has 2,304',
    ]);
  });

  it('fails an output whose texture decodes to another size', async () => {
    const result = await drive(standIns('model-tools-resized', { loaded: 'width=64' }));
    expect(result.status).toBe('failed');
    expect(result.reasons).toEqual([
      "decode: the output's textures decoded to [image/png 64x128] and the source has [image/png 128x128]",
    ]);
  });

  it('is skipped when gltf_validator does not answer with its version', async () => {
    const result = await drive(
      standIns('model-tools-no-validator', { bare: 'echo "gltf_validator: not found" >&2' }),
    );
    expect(result.status).toBe('skipped');
    expect(result.reasons).toEqual([
      expect.stringMatching(
        /^`sh -c gltf_validator .*` exited 1; install: the `gltf_validator` release binary from github\.com\/KhronosGroup\/glTF-Validator$/,
      ),
    ]);
    expect(result.notes).toEqual(['tools: gltf-transform 9.9.9']);
  });

  it('has a committed row whose Before is the size of the fixture as committed', () => {
    const row = COMMITTED.split(/\r?\n/).find((line) => line.includes('fixtures/torus-knot.glb'));
    const bytes = formatBytes(statSync(join(committed, 'fixtures', 'torus-knot.glb')).size);
    expect(row?.split('|')[3]?.trim()).toBe(bytes);
    expect(row).toContain('**measured** smoke run');
  });
});
