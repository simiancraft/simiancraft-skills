/**
 * `fix.ts --land`: a person's go-ahead to land an approved pull request the merge boundary parked.
 * It waives that boundary and nothing else, so it refuses an issue held for any other reason: a
 * dead letter, a park because the issue changed under the review, or a park with no reason found.
 */

import { parseMarker, pointsOf } from '../../carve-github-issue/lib/tree.ts';
import { ceilingFor } from './labels.ts';
import { noteText } from './note.ts';
import type { Touch } from './work-markers.ts';

/** The reason the merge boundary writes when it parks an approved change (`pipeline.ts`, land). */
export const BOUNDARY_PARK = /^autoMerge is \S+ and the change touches /;

/** How long after the park label its note may still land and be read as that park's reason. */
const NOTE_AFTER_LABEL_MS = 10 * 60 * 1000;

/**
 * Why `--land` must not act on this issue, or null when it may. `labels` are the issue's label
 * names, `comments` its comments oldest first, and `parkedAt` when `loop/parked` was last added.
 * Every park writes its reason and then the label, so the reason in force is the newest comment
 * at or before that moment; it has to be the boundary's. A boundary note within ten minutes after
 * the label is also read as its reason, since the label has been seen to land first. `ceiling` is
 * the run's point ceiling, which the live gate still holds a landing to.
 */
export function landBlocker(
  labels: string[],
  comments: Array<{ body: string; createdAt: string }>,
  parkedAt: string | null,
  ceiling: number,
): string | null {
  const dlq = labels.find((name) => name === 'loop/dlq' || name.startsWith('loop/dlq:'));
  if (dlq)
    return `it is a dead letter (${dlq}); --land waives only the merge boundary, so use --redrive`;
  if (!labels.includes('loop/parked')) return 'it is not parked; there is no boundary to land past';
  if (!parkedAt)
    return 'no record of when it was parked; --land cannot tell whether the boundary parked it';
  const parked = Date.parse(parkedAt);
  const before = comments.filter((c) => Date.parse(c.createdAt) <= parked).at(-1);
  // The label has been seen to land minutes before its note, so a boundary note written just after
  // the label is the same park's reason; only the boundary's own words are taken from that window.
  const after = comments.find(
    (c) =>
      Date.parse(c.createdAt) > parked &&
      Date.parse(c.createdAt) - parked <= NOTE_AFTER_LABEL_MS &&
      BOUNDARY_PARK.test(noteText(c.body)),
  );
  const reason = before && BOUNDARY_PARK.test(noteText(before.body)) ? before : (after ?? before);
  if (!reason || !BOUNDARY_PARK.test(noteText(reason.body))) {
    return 'its newest park was not the merge boundary; --land waives only that boundary, so use --redrive';
  }
  // A park for a missing classification is not waivable: the landing would only park it again.
  if (/categories nobody stated/.test(reason.body)) {
    return 'the boundary parked it because no classification was stated, which --land never waives; use --redrive so the change is classified';
  }
  // The live gate refuses a size over the ceiling, and it runs after the park is lifted: asked
  // here, with the gate's own comparison, a land it would refuse leaves the park in place.
  const points = pointsOf(labels.map((name) => ({ name })));
  if (points !== null && points > ceilingFor(labels, points, ceiling)) {
    return `it is sized ${points}, over the ceiling of ${ceiling}; --land does not raise the ceiling, so give --max-points ${points} with it`;
  }
  return null;
}

/**
 * Whether a person's `--land` waives the boundary for this landing: only for the issue named, and
 * only when both agents classified the change. A missing classification still fails closed.
 */
export function boundaryWaived(
  landPastBoundary: number | undefined,
  issue: number,
  touches: readonly string[] | null | undefined,
): boolean {
  return landPastBoundary === issue && touches != null && touches.length > 0;
}

const TOUCHES: Touch[] = ['code', 'data', 'migration', 'stored-string', 'ci'];

/** An approval the merge boundary parked: the pull request, the commit the reviewer read, and the classification the boundary judged. */
export type Approval = { pr: number; sha: string; touches: Touch[] };

/**
 * The record the merge boundary leaves on the issue when it parks an approved change, written
 * before the park's own note so that note stays the newest comment at the label. It is a
 * `loop-step` of a kind the Work lanes pass over (`latestStep`), and it names no branch and no
 * maker, so it places no work and records no coder. Its words must never say "parked": the
 * objection a redrive reads is the newest comment that does.
 */
export function approvedComment(approval: Approval): string {
  const { pr, sha, touches } = approval;
  return [
    `<!-- loop-step approved pr=${pr} sha=${sha} touches=${touches.join(',')} -->`,
    `**Approved** at \`${sha.slice(0, 12)}\` on pull request #${pr}; the merge boundary holds it for a person.`,
  ].join('\n');
}

/**
 * The approval `--land` may land on without proving or reviewing again, or null when there is
 * none. It stands only while it is the newest `loop-step` the bot wrote: a commit coded, or a proof
 * refused, after it is newer work the approval never judged. It must name this pull request, a
 * whole commit, and a classification of known kinds; whether that commit is still the head is the
 * caller's question.
 */
export function standingApproval(
  comments: Array<{ author: string; body: string }>,
  botLogin: string,
  pr: number,
): Approval | null {
  for (let i = comments.length - 1; i >= 0; i--) {
    const comment = comments[i];
    if (comment.author !== botLogin) continue;
    const marker = parseMarker(comment.body);
    if (marker?.name !== 'loop-step') continue;
    const kind = comment.body
      .slice(comment.body.indexOf('loop-step') + 'loop-step'.length)
      .trim()
      .split(/\s+/)[0];
    if (kind !== 'approved') return null;
    const { sha, touches } = marker.fields;
    if (marker.fields.pr !== String(pr) || !/^[0-9a-f]{40}$/.test(sha ?? '')) return null;
    const kinds = (touches ?? '').split(',');
    if (kinds.some((t) => !(TOUCHES as string[]).includes(t))) return null;
    return { pr, sha, touches: kinds as Touch[] };
  }
  return null;
}
