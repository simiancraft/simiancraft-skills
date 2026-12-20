/**
 * Mutation check of skills/fix-github-issue/lib/actions-refusal.test.ts.
 *
 * Run from the root of a throwaway checkout of simiancraft/simiancraft-skills at the commit under
 * test (it rewrites actions-refusal.ts in place and restores it after every mutant):
 *
 *   bun run <path to this file>
 *
 * This is the third version of the script: M01 to M28 are the mutants of the second version,
 * unchanged; M29 to M33 are new, and are written against the third cause (an Actions budget) that
 * 2771fc4 adds to the classifier. M32 and M33 loosen the match for the budget wording alone, to show
 * whether the budget negatives in the tests would catch it.
 *
 * Each mutant removes or weakens one rule of the reader. For each it runs
 * `bun test skills/fix-github-issue/lib/actions-refusal.test.ts` and prints the tests that fail.
 * A mutant no test fails on is printed as SURVIVED.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MODULE = resolve(process.cwd(), 'skills/fix-github-issue/lib/actions-refusal.ts');
const TEST = 'skills/fix-github-issue/lib/actions-refusal.test.ts';
const original = readFileSync(MODULE, 'utf8');

/** The three ways a stated cause may end, as the classifier writes them. */
const MATCH =
  'stated === wording || stated === `${wording}.` || stated.startsWith(`${wording}. `)';

const MUTANTS: Array<{ id: string; rule: string; find: string; replace: string }> = [
  {
    id: 'M01',
    rule: 'ask gh for every page (--paginate)',
    find: "read(['gh', 'api', '--paginate', path, '--jq', jq])",
    replace: "read(['gh', 'api', path, '--jq', jq])",
  },
  {
    id: 'M02',
    rule: 'a run must report the landing head as its head_sha',
    find: 'if (run.sha !== query.sha || run.app !== ACTIONS_APP) continue;',
    replace: 'if (run.app !== ACTIONS_APP) continue;',
  },
  {
    id: 'M03',
    rule: 'a run must belong to the github-actions app',
    find: 'if (run.sha !== query.sha || run.app !== ACTIONS_APP) continue;',
    replace: 'if (run.sha !== query.sha) continue;',
  },
  {
    id: 'M04',
    rule: 'a run must be named in failedChecks',
    find: "if (typeof name !== 'string' || !names.includes(name)) continue;",
    replace: "if (typeof name !== 'string') continue;",
  },
  {
    id: 'M05',
    rule: 'a passed, neutral, skipped, or cancelled run is not read',
    find: 'if (NOT_FAILED.has(conclusion.toLowerCase())) continue;',
    replace: '',
  },
  {
    id: 'M06',
    rule: 'an unfinished run (null or empty conclusion) is not read',
    find: "if (typeof conclusion !== 'string' || conclusion === '') continue;\n    if (NOT_FAILED.has(conclusion.toLowerCase())) continue;",
    replace:
      "if (typeof conclusion === 'string' && NOT_FAILED.has(conclusion.toLowerCase())) continue;",
  },
  {
    id: 'M07',
    rule: 'a check run id must be a number',
    find: "if (typeof id !== 'number' || !Number.isSafeInteger(id)) continue;",
    replace: '',
  },
  {
    id: 'M08',
    rule: 'the not-started statement must open the message',
    find: 'if (!text.startsWith(NOT_STARTED_BECAUSE)) return null;\n  const stated = text.slice(NOT_STARTED_BECAUSE.length);',
    replace:
      'const at = text.indexOf(NOT_STARTED_BECAUSE);\n  if (at < 0) return null;\n  const stated = text.slice(at + NOT_STARTED_BECAUSE.length);',
  },
  {
    id: 'M09',
    rule: 'whitespace in a message is collapsed before matching',
    find: "const text = message.replace(/\\s+/g, ' ').trim().toLowerCase();",
    replace: 'const text = message.trim().toLowerCase();',
  },
  {
    id: 'M10',
    rule: 'a line that is not a JSON object discards the whole read',
    find: 'const row: unknown = JSON.parse(line);',
    replace:
      'let row: unknown;\n        try {\n          row = JSON.parse(line);\n        } catch {\n          return {} as Row;\n        }',
  },
  {
    id: 'M11',
    rule: 'a read that throws answers no evidence instead of throwing',
    find: '  } catch {\n    return null;\n  }\n}\n\n/**\n * Reads the annotations',
    replace: '  } catch (error) {\n    throw error;\n  }\n}\n\n/**\n * Reads the annotations',
  },
  {
    id: 'M12',
    rule: 'unreadable annotations of one run do not end the whole answer',
    find: 'for (const { message } of annotations ?? []) {',
    replace: 'if (!annotations) return null;\n    for (const { message } of annotations) {',
  },
  {
    id: 'M13',
    rule: 'the listing asks for the latest run under each name (filter=latest)',
    find: 'check-runs?per_page=100&filter=latest`',
    replace: 'check-runs?per_page=100`',
  },
  {
    id: 'M14',
    rule: 'the locked-account message is its own cause',
    find: "    cause: 'account locked for a billing issue',\n    wording: 'your account is locked due to a billing issue',",
    replace:
      "    cause: 'billing or spending limit',\n    wording: 'your account is locked due to a billing issue',",
  },
  {
    id: 'M15',
    rule: 'a message that is not a string is passed over',
    find: "if (typeof message !== 'string') continue;",
    replace: "if (typeof message !== 'string') return null;",
  },
  {
    id: 'M16',
    rule: 'no repository, no head, or no failed check reads nothing',
    find: 'if (!query.repo || !query.sha || names.length === 0) return null;',
    replace: '',
  },
  {
    id: 'M17',
    rule: 'unevidenced lists the failed checks with no recognized refusal',
    find: 'unevidenced: names.filter((name) => !evidence.some((e) => e.check === name)),',
    replace: 'unevidenced: [],',
  },
  {
    id: 'M18',
    rule: 'the first matching annotation settles a run (break)',
    find: '      break; // one annotation settles a run\n',
    replace: '',
  },
  {
    id: 'M19',
    rule: 'failedChecks is de-duplicated',
    find: 'const names = [...new Set(query.failedChecks)];',
    replace: 'const names = [...query.failedChecks];',
  },
  {
    id: 'M20',
    rule: 'whitespace around a message is trimmed before matching',
    find: "const text = message.replace(/\\s+/g, ' ').trim().toLowerCase();",
    replace: "const text = message.replace(/\\s+/g, ' ').toLowerCase();",
  },
  {
    id: 'M21',
    rule: 'letter case is ignored',
    find: "const text = message.replace(/\\s+/g, ' ').trim().toLowerCase();",
    replace: "const text = message.replace(/\\s+/g, ' ').trim();",
  },
  {
    id: 'M22',
    rule: 'the cause must directly follow "because"',
    find: MATCH,
    replace:
      'stated.endsWith(wording) || stated.endsWith(`${wording}.`) || stated.includes(`${wording}. `)',
  },
  {
    id: 'M23',
    rule: 'the cause must end the sentence',
    find: MATCH,
    replace: 'stated.startsWith(wording)',
  },
  {
    id: 'M24',
    rule: 'a full stop after the cause must end the message or be followed by a space',
    find: 'stated.startsWith(`${wording}. `)',
    replace: 'stated.startsWith(`${wording}.`)',
  },
  {
    id: 'M25',
    rule: 'a cause that ends the message with no full stop is read',
    find: 'stated === wording || ',
    replace: '',
  },
  {
    id: 'M26',
    rule: 'a cause that ends the message with a full stop is read',
    find: 'stated === `${wording}.` || ',
    replace: '',
  },
  {
    id: 'M27',
    rule: 'a cause followed by a full stop and another sentence is read',
    find: ' || stated.startsWith(`${wording}. `)',
    replace: '',
  },
  {
    id: 'M28',
    rule: 'the evidence message is whitespace-collapsed and trimmed',
    find: "message: message.replace(/\\s+/g, ' ').trim(),",
    replace: 'message,',
  },
  {
    id: 'M29',
    rule: 'the Actions budget message is recognized at all',
    find: "  {\n    cause: 'Actions budget',\n    wording: 'an actions budget is preventing further use',\n  },\n",
    replace: '',
  },
  {
    id: 'M30',
    rule: 'the Actions budget message is its own cause, not the payments or spending-limit cause',
    find: "    cause: 'Actions budget',\n    wording: 'an actions budget is preventing further use',",
    replace:
      "    cause: 'billing or spending limit',\n    wording: 'an actions budget is preventing further use',",
  },
  {
    id: 'M31',
    rule: 'the Actions budget message is its own cause, not the locked-account cause',
    find: "    cause: 'Actions budget',\n    wording: 'an actions budget is preventing further use',",
    replace:
      "    cause: 'account locked for a billing issue',\n    wording: 'an actions budget is preventing further use',",
  },
  {
    id: 'M32',
    rule: 'the budget cause, like the others, must directly follow "because" and end the sentence',
    find: MATCH,
    replace: `${MATCH} || (wording.startsWith('an actions budget') && stated.includes(wording))`,
  },
  {
    id: 'M33',
    rule: 'the budget statement, like the others, must open the message',
    find: 'if (!text.startsWith(NOT_STARTED_BECAUSE)) return null;',
    replace:
      "if (!text.startsWith(NOT_STARTED_BECAUSE))\n    return text.includes(`${NOT_STARTED_BECAUSE}an actions budget is preventing further use`)\n      ? 'Actions budget'\n      : null;",
  },
];

const env = { ...process.env, NO_COLOR: '1' };

function runTests(): { pass: number; fail: number; failed: string[]; exitCode: number } {
  const proc = Bun.spawnSync(['bun', 'test', TEST], { env, stdout: 'pipe', stderr: 'pipe' });
  const out = `${proc.stdout.toString()}\n${proc.stderr.toString()}`;
  const count = (label: string) => Number(out.match(new RegExp(`^\\s*(\\d+) ${label}$`, 'm'))?.[1]);
  // bun prints each failure where it happens and again in its closing summary.
  const failed = [
    ...new Set([...out.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+ms\])?$/gm)].map((m) => m[1])),
  ];
  return { pass: count('pass'), fail: count('fail'), failed, exitCode: proc.exitCode ?? -1 };
}

let killed = 0;
const survived: string[] = [];
try {
  const base = runTests();
  console.log(
    `unmutated: ${base.pass} pass, ${base.fail} fail, exit ${base.exitCode} (bun test ${TEST})\n`,
  );
  if (base.exitCode !== 0) throw new Error('the unmutated tests do not pass; nothing to compare');

  for (const { id, rule, find, replace } of MUTANTS) {
    if (original.split(find).length !== 2)
      throw new Error(`${id}: the text to mutate was not found exactly once`);
    writeFileSync(MODULE, original.replace(find, replace));
    const result = runTests();
    writeFileSync(MODULE, original);
    if (result.exitCode === 0) {
      survived.push(id);
      console.log(`${id} SURVIVED  rule removed: ${rule}`);
      console.log(`    ${result.pass} pass, ${result.fail} fail, exit 0\n`);
      continue;
    }
    killed++;
    console.log(`${id} killed    rule removed: ${rule}`);
    console.log(`    ${result.pass} pass, ${result.fail} fail, exit ${result.exitCode}`);
    for (const name of result.failed) console.log(`    (fail) ${name}`);
    console.log('');
  }
} finally {
  writeFileSync(MODULE, original);
}
console.log(
  `${MUTANTS.length} mutant(s): ${killed} killed, ${survived.length} survived${survived.length ? ` (${survived.join(', ')})` : ''}`,
);
console.log(
  `module restored: ${readFileSync(MODULE, 'utf8') === original ? 'byte-identical' : 'DIFFERS'}`,
);
