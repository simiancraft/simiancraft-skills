import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type CaughtUp, provedBeneath, reviewFreshness, reviewGateEnvironment } from './pipeline';

const prompt = readFileSync(join(import.meta.dir, '..', 'prompts', 'review.md'), 'utf8');

const P = 'b1f671e2c26aeead49736cd985a57ed86a0e073c';
const M = 'ebe12a6c7e18ddcda3ca93a56099545750395802';
const clean: CaughtUp = { before: P, after: M, overlap: [], netChangeIntact: true };

describe('what freshness means to the reviewer', () => {
  it('is the current head when no catch-up came before the review', () => {
    expect(reviewFreshness()).toBe(
      "freshness, for you, means the proof was captured at the pull request's current head.",
    );
  });

  it('is the proved head when a clean catch-up merged the base on top of it', () => {
    const text = reviewFreshness({ provedAt: P, head: M });
    expect(text).toContain(`captured at \`${P}\`, the head the author proved`);
    expect(text).toContain(`current head \`${M}\``);
    expect(text).toContain(
      'version-only package.json bump count only where the change imports them',
    );
    expect(text).toContain('Do not ask for them to be recaptured at the merged head');
    expect(text).not.toContain("captured at the pull request's current head");
  });

  it('reaches the prompt through one placeholder, which replaced the fixed rule', () => {
    expect(prompt.split('{{FRESHNESS}}').length).toBe(2);
    expect(prompt).not.toMatch(/captured at the pull\s+request's current head/);
  });
});

describe("which environment the reviewer's own run of the check command is in", () => {
  it("is the checkout's own when no CI environment is configured, and the review says it was a local run", () => {
    const text = reviewGateEnvironment({});
    expect(text).toContain("That run is in this checkout's own environment");
    expect(text).toContain('In your review, say it was a local run');
    expect(text).not.toContain('printenv');
  });

  it("is the CI job's when one is configured: the variables by name, checked before the run, and named in the review", () => {
    const text = reviewGateEnvironment({
      ciEnvironment: { STAGE_LINK: '{"stage":"test"}', APP_REGION: 'the CI value' },
    });
    expect(text).toContain(
      "The driver has set the CI job's environment for this turn, so that run sees what CI's will; the variables are `APP_REGION`, `STAGE_LINK`.",
    );
    expect(text).toContain(
      'each of which prints nothing and exits 0 only when its variable arrived: `printenv APP_REGION >/dev/null`, `printenv STAGE_LINK >/dev/null`.',
    );
    expect(text).not.toContain('printenv APP_REGION STAGE_LINK');
    expect(text).not.toContain('{"stage":"test"}');
    expect(text).not.toContain('the CI value');
    expect(text).not.toContain('local run');
  });

  it('reports the CI environment only when every variable arrived, and otherwise the missing one and an incomplete environment', () => {
    const text = reviewGateEnvironment({ ciEnvironment: { STAGE_LINK: 's', APP_REGION: 'r' } });
    expect(text).toContain(
      'Only if every one arrived, say in your review that the check command ran with those CI variables set, by name and never by value.',
    );
    expect(text).toContain(
      "If one did not, the run was not in CI's environment: name each missing variable in `confidence`, say there that the check command ran in an incomplete CI environment, and nowhere say it ran with the CI variables set.",
    );
    // The statement that the run had CI's variables is made once, and under the condition.
    expect(text.split('ran with those CI variables set').length).toBe(2);
    expect(text.indexOf('Only if every one arrived')).toBeLessThan(
      text.indexOf('ran with those CI variables set'),
    );
  });

  it('gives one check a variable, so a missing second one fails by itself and no value is printed', () => {
    const text = reviewGateEnvironment({ ciEnvironment: { STAGE_LINK: 's', APP_REGION: 'r' } });
    const checks = [...text.matchAll(/`(printenv [^`]+)`/g)].map((match) => match[1] ?? '');
    expect(checks).toEqual(['printenv APP_REGION >/dev/null', 'printenv STAGE_LINK >/dev/null']);
    /** Each check's exit code and output in a shell holding only the given variables. */
    const run = (held: Record<string, string>) =>
      checks.map((check) => {
        const { exitCode, stdout, stderr } = Bun.spawnSync(['sh', '-c', check], {
          env: { PATH: process.env.PATH ?? '', ...held },
        });
        return { exitCode, output: `${stdout}${stderr}` };
      });
    const value = 'a value that must not be printed';
    expect(run({ APP_REGION: value, STAGE_LINK: value })).toEqual([
      { exitCode: 0, output: '' },
      { exitCode: 0, output: '' },
    ]);
    expect(run({ APP_REGION: value })).toEqual([
      { exitCode: 0, output: '' },
      { exitCode: 1, output: '' },
    ]);
    expect(run({ STAGE_LINK: value })).toEqual([
      { exitCode: 1, output: '' },
      { exitCode: 0, output: '' },
    ]);
    // A variable set to the empty string arrived.
    expect(run({ APP_REGION: '', STAGE_LINK: '' }).map((check) => check.exitCode)).toEqual([0, 0]);
  });

  it('reaches the prompt through one placeholder, beside the instruction to run the check command', () => {
    expect(prompt.split('{{GATE_ENVIRONMENT}}').length).toBe(2);
    expect(prompt).toMatch(/Run `\{\{CHECK_COMMAND\}\}`[^\n]*\n[^\n]*\{\{GATE_ENVIRONMENT\}\}/);
  });
});

describe('which head a review may judge receipts against', () => {
  it('is the proved head when a clean catch-up started from the head this run watched a prover finish on', () => {
    expect(provedBeneath(clean, P)).toEqual({ provedAt: P, head: M });
  });

  it('is only the current head when no catch-up came first', () => {
    expect(provedBeneath(null, P)).toBeUndefined();
  });

  it('is only the current head for a lane resumed after a crash, whose proved head nobody watched', () => {
    expect(provedBeneath(clean, undefined)).toBeUndefined();
  });

  it('is only the current head when the lane moved past what was proved before the catch-up', () => {
    expect(
      provedBeneath({ ...clean, before: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, P),
    ).toBeUndefined();
  });

  it('keeps nothing when the catch-up reached what the proof covers', () => {
    expect(provedBeneath({ ...clean, overlap: ['src/shared.ts'] }, P)).toBeUndefined();
  });

  it("keeps nothing when the catch-up changed the branch's own patch id", () => {
    expect(provedBeneath({ ...clean, netChangeIntact: false }, P)).toBeUndefined();
  });
});
