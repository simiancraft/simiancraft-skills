import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewFreshness } from './pipeline';

const prompt = readFileSync(join(import.meta.dir, '..', 'prompts', 'review.md'), 'utf8');
const source = readFileSync(join(import.meta.dir, 'pipeline.ts'), 'utf8');

describe('what freshness means to the reviewer', () => {
  it('is the current head when no catch-up came before the review', () => {
    expect(reviewFreshness()).toBe("freshness, for you, means the proof was captured at the pull request's current head.");
  });

  it('is the proved head when a clean catch-up merged the base on top of it', () => {
    const text = reviewFreshness({ provedAt: 'b1f671e2c26aeead49736cd985a57ed86a0e073c', head: 'ebe12a6c7e18ddcda3ca93a56099545750395802' });
    expect(text).toContain('captured at `b1f671e2c26aeead49736cd985a57ed86a0e073c`, the head the author proved');
    expect(text).toContain('current head `ebe12a6c7e18ddcda3ca93a56099545750395802`');
    expect(text).toContain('Do not ask for them to be recaptured at the merged head');
    expect(text).not.toContain("captured at the pull request's current head");
  });

  it('reaches the prompt through one placeholder, which replaced the fixed rule', () => {
    expect(prompt.split('{{FRESHNESS}}').length).toBe(2);
    expect(prompt).not.toMatch(/captured at the pull\s+request's current head/);
  });

  it('is handed the catch-up the review loop made, before and after', () => {
    expect(source).toContain('review(ctx, issue, pr, cwd, say, consumed + 1, current ? { provedAt: current.before, head: current.after } : undefined)');
    expect(source).toContain('runReviewer(ctx, issue.number, pr, cwd, round, beneath)');
    expect(source).toContain('FRESHNESS: reviewFreshness(beneath)');
  });
});
