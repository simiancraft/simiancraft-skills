import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type CaughtUp, provedBeneath, reviewFreshness } from './pipeline';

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
