// judgeCase from the checkout this is run in, on declared patterns that carry state (global and
// sticky) or flags. Prints one line per call, so the output of two commits can be compared.
//   node judge-probe.mjs        (from the root of a checkout)
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const kit = resolve('skills/playwright-harness/smoke/kit.mjs');
const { judgeCase } = await import(pathToFileURL(kit).href);

const show = (value) => (value.length === 0 ? '[] (pass)' : JSON.stringify(value));
function call(id, what, pattern, observed, before) {
  if (before !== undefined) pattern.lastIndex = before;
  let returned;
  try {
    returned = show(judgeCase({ observed, expected: [pattern], screenshots: 1 }));
  } catch (error) {
    returned = `THREW ${error.message}`;
  }
  const state = pattern instanceof RegExp ? `; lastIndex afterwards: ${pattern.lastIndex}` : '';
  console.log(`${id}  ${what}\n     returned ${returned}${state}`);
}

const one = ['console: boom'];
const two = ['console: boom', 'console: boom again'];

call('j01', "the review's inputs: observed ['console: boom'], expected [/boom/g], one screenshot", /boom/g, one);
const shared = /boom/g;
call('j02', 'one /boom/g object, first verdict', shared, one);
call('j03', 'the same object, second verdict', shared, one);
call('j04', '/console: boom/y (sticky, the whole error)', /console: boom/y, one);
call('j05', '/console: boom/gy (global and sticky)', /console: boom/gy, one);
call('j06', '/boom/y (sticky, not at the start of the error)', /boom/y, one);
call('j07', '/boom/g against two errors that both match', /boom/g, two);
call('j08', '/console: boom/y against two errors that both match', /console: boom/y, two);
call('j09', '/boom/g whose lastIndex is 5 when the verdict starts', /boom/g, one, 5);
call('j10', '/console: boom/y whose lastIndex is 5 when the verdict starts', /console: boom/y, one, 5);
call('j11', '/boom/ (no flags)', /boom/, one);
call('j12', '/BOOM/i (case-insensitive)', /BOOM/i, one);
call('j13', '/^boom$/m against an error with a line break', /^boom$/m, ['console: first line\nboom']);
call('j14', '/first.boom/s against an error with a line break', /first.boom/s, ['console: first\nboom']);
call('j15', '/BOOM/dgimsu (every flag but sticky)', /BOOM/dgimsu, one);
call('j16', "the string 'boom'", 'boom', one);
call('j17', '/boom/g that no error matches', /boom/g, ['console: something else']);
call('j18', 'an object with its own test method, not a RegExp (outside the documented contract)', { test: (error) => error.includes('boom'), toString: () => '{ test }' }, one);
