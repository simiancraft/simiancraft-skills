/**
 * An in-memory tracker for tests: an issue table the fake reads like GitHub and writes like the
 * knife, by interpreting the `gh` argv every mutation would have run. A test can make one write
 * throw, or interleave a second runner, and read the whole write log back.
 */

import type { Issue } from '../../fix-github-issue/lib/pipeline.ts';
import { RateLimited } from '../../fix-github-issue/lib/shell.ts';
import {
  hashText,
  latestRecord,
  type Node,
  SIZE_LABEL,
  type TrackerIo,
  type TrackerWrite,
} from './tree.ts';

export type FakeIssue = Omit<Node, 'bodyHash' | 'record'> & { parentNumber: number | null };

let nextComment = 1000;

export function fakeIssue(number: number, partial: Partial<FakeIssue> = {}): FakeIssue {
  return {
    number,
    title: `issue ${number}`,
    createdAt: '2026-09-01T00:00:00Z',
    labels: [],
    author: 'person',
    assignees: [],
    body: '',
    state: 'OPEN',
    stateReason: null,
    closedAt: null,
    subIssues: [],
    comments: [],
    parentNumber: null,
    ...partial,
  };
}

export class FakeTracker implements TrackerIo {
  readonly issues = new Map<number, FakeIssue>();
  readonly writes: TrackerWrite[] = [];
  /** The labels the repository has, as `gh label create` sees them. */
  readonly repoLabels = new Set<string>();
  /** A write whose description matches throws once; the knife must leave a finishable state. */
  throwOn: RegExp | null = null;
  /** Called before every write; a test can interleave another runner's writes here. */
  beforeWrite: ((op: TrackerWrite) => void) | null = null;
  /**
   * Asked before every read and write with what is being asked (`view 7`, `search <q>`,
   * `openPullBranches`, `sizedAt 7`, `write <description>`; a create is a write). Answering true
   * refuses it for rate the way `gh` does, with `RateLimited`: nothing is read and nothing written.
   */
  refuseForRate: ((call: string) => boolean) | null = null;
  /** Head branches of open pull requests, as `gh pr list` would report them. */
  openPulls: string[] = [];
  private nextNumber: number;

  constructor(
    readonly botLogin: string,
    issues: FakeIssue[] = [],
    public now = '2026-09-03T12:00:00Z',
  ) {
    for (const issue of issues) {
      this.issues.set(issue.number, issue);
      // A label an issue carries is one the repository has.
      for (const { name } of issue.labels) this.repoLabels.add(name);
    }
    this.nextNumber = Math.max(0, ...issues.map((i) => i.number)) + 1;
  }

  private asked(call: string): void {
    if (this.refuseForRate?.(call))
      throw new RateLimited(`fake tracker: ${call}\nGraphQL: was submitted too quickly (fake)`);
  }

  openPullBranches(): string[] {
    this.asked('openPullBranches');
    return [...this.openPulls];
  }

  view(n: number): Node | null {
    this.asked(`view ${n}`);
    const issue = this.issues.get(n);
    if (!issue) return null;
    const { parentNumber, ...rest } = issue;
    const node: Node = {
      ...rest,
      labels: issue.labels.map((l) => ({ ...l })),
      comments: issue.comments.map((c) => ({ ...c })),
      subIssues: [...issue.subIssues],
      parent: parentNumber === null ? null : { number: parentNumber },
      subIssuesSummary: {
        total: issue.subIssues.length,
        completed: issue.subIssues.filter((c) => this.issues.get(c)?.state === 'CLOSED').length,
      },
      blockedBy: {
        nodes: (issue.blockedBy?.nodes ?? []).map((b) => {
          const target = this.issues.get(b.number);
          return {
            number: b.number,
            state: target?.state ?? 'DELETED',
            stateReason: target?.stateReason ?? null,
          };
        }),
      },
      bodyHash: hashText(issue.body),
      record: null,
    };
    node.record = latestRecord(node, this.botLogin);
    return node;
  }

  search(q: string): Issue[] {
    this.asked(`search ${q}`);
    const words = q
      .replace(/\b(is|in|label|state|repo):\S+/g, '')
      .replace(/"/g, '')
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => w.toLowerCase());
    return [...this.issues.values()]
      .filter((i) => words.every((w) => `${i.title} ${i.body}`.toLowerCase().includes(w)))
      .map((i) => ({
        number: i.number,
        title: i.title,
        createdAt: i.createdAt,
        labels: i.labels,
        parent: i.parentNumber === null ? null : { number: i.parentNumber },
        subIssuesSummary: { total: i.subIssues.length, completed: 0 },
        blockedBy: { nodes: i.blockedBy?.nodes ?? [] },
      }));
  }

  /** Posts a comment as `author`, the way a person or another run would. Returns the databaseId. */
  comment(n: number, author: string, body: string, createdAt = this.now): number {
    const issue = this.must(n);
    const databaseId = nextComment++;
    issue.comments.push({ id: `IC_${databaseId}`, databaseId, author, body, createdAt });
    return databaseId;
  }

  /** When each issue's newest `size:` label was applied, as GitHub's timeline would say. */
  readonly sizedAtByIssue = new Map<number, string>();

  addLabel(n: number, name: string): void {
    const issue = this.must(n);
    if (!issue.labels.some((l) => l.name === name)) issue.labels.push({ name });
    if (SIZE_LABEL.test(name)) this.sizedAtByIssue.set(n, new Date().toISOString());
  }

  sizedAt(n: number): string | null {
    this.asked(`sizedAt ${n}`);
    return this.sizedAtByIssue.get(n) ?? null;
  }

  removeLabel(n: number, name: string): void {
    const issue = this.must(n);
    issue.labels = issue.labels.filter((l) => l.name !== name);
  }

  close(n: number, reason: 'completed' | 'not planned' = 'completed'): void {
    const issue = this.must(n);
    issue.state = 'CLOSED';
    issue.stateReason = reason === 'completed' ? 'COMPLETED' : 'NOT_PLANNED';
    issue.closedAt = this.now;
  }

  reopen(n: number): void {
    const issue = this.must(n);
    issue.state = 'OPEN';
    issue.stateReason = null;
    issue.closedAt = null;
  }

  /** Interprets the argv a mutation would have run against gh. Unknown shapes throw, so a test sees them. */
  write(op: TrackerWrite): void {
    this.asked(`write ${op.description}`);
    this.beforeWrite?.(op);
    if (this.throwOn?.test(op.description)) {
      this.throwOn = null;
      throw new Error(`fake tracker: injected failure on "${op.description}"`);
    }
    this.writes.push(op);
    const [gh, sub, verb, ...rest] = op.argv;
    if (gh !== 'gh') throw new Error(`fake tracker: not a gh command: ${op.argv.join(' ')}`);
    const flag = (name: string): string | undefined => {
      const i = rest.indexOf(name);
      return i >= 0 ? rest[i + 1] : undefined;
    };
    const flags = (name: string): string[] =>
      rest.flatMap((v, i) => (v === name ? [rest[i + 1]] : []));
    if (sub === 'issue' && verb === 'comment') {
      this.comment(Number(rest[0]), this.botLogin, flag('--body') ?? '');
      return;
    }
    if (sub === 'issue' && verb === 'edit') {
      const n = Number(rest[0]);
      // Like GitHub: a pull request is no issue node, so it cannot be a parent, a sub-issue, or a blocker.
      const related = [String(n), flag('--parent'), ...flags('--add-blocked-by')].filter(
        (x): x is string => x !== undefined,
      );
      const relating = flag('--parent') !== undefined || flags('--add-blocked-by').length > 0;
      const pr = related.map(Number).find((x) => this.issues.get(x)?.pullRequest);
      if (relating && pr !== undefined)
        throw new Error(`fake tracker: Could not resolve to Issue node for #${pr}, a pull request`);
      for (const name of flags('--add-label')) this.addLabel(n, name);
      for (const name of flags('--remove-label')) this.removeLabel(n, name);
      const parent = flag('--parent');
      if (parent !== undefined) this.attach(Number(parent), n);
      for (const b of flags('--add-blocked-by'))
        this.must(n).blockedBy = {
          nodes: [
            ...(this.must(n).blockedBy?.nodes ?? []),
            { number: Number(b), state: 'OPEN', stateReason: null },
          ],
        };
      for (const b of flags('--remove-blocked-by'))
        this.must(n).blockedBy = {
          nodes: (this.must(n).blockedBy?.nodes ?? []).filter((x) => x.number !== Number(b)),
        };
      const body = flag('--body');
      if (body !== undefined) this.must(n).body = body;
      const title = flag('--title');
      if (title !== undefined) this.must(n).title = title;
      return;
    }
    if (sub === 'issue' && verb === 'close') {
      this.close(Number(rest[0]), flag('--reason') === 'not planned' ? 'not planned' : 'completed');
      return;
    }
    if (sub === 'issue' && verb === 'reopen') {
      this.reopen(Number(rest[0]));
      return;
    }
    if (sub === 'issue' && verb === 'create') {
      const number = this.nextNumber++;
      const issue = fakeIssue(number, {
        title: flag('--title') ?? '',
        body: flag('--body') ?? '',
        author: this.botLogin,
        createdAt: this.now,
      });
      for (const name of flags('--label')) issue.labels.push({ name });
      this.issues.set(number, issue);
      const parent = flag('--parent');
      if (parent !== undefined) this.attach(Number(parent), number);
      return;
    }
    if (sub === 'api') {
      // comment edits: gh api -X PATCH repos/{r}/issues/comments/<id> -f body=...
      const path = op.argv.find((a) => a.includes('/issues/comments/'));
      const bodyArg = op.argv.find((a) => a.startsWith('body='));
      if (path && bodyArg) {
        const id = Number(path.split('/').pop());
        for (const issue of this.issues.values()) {
          const c = issue.comments.find((x) => x.databaseId === id);
          if (c) c.body = bodyArg.slice('body='.length);
        }
        return;
      }
    }
    if (sub === 'label') {
      // Like gh: creating a label the repository already has is refused unless forced.
      if (verb === 'create' && !rest.includes('--force')) {
        if (this.repoLabels.has(rest[0]))
          throw new Error(
            `label with name "${rest[0]}" already exists; use \`--force\` to update its color and description`,
          );
        this.repoLabels.add(rest[0]);
      }
      return;
    }
    throw new Error(`fake tracker: unhandled write ${op.argv.join(' ')}`);
  }

  /** The number of the issue the last `gh issue create` made; the knife reads it from the URL gh prints. */
  lastCreated(): number {
    return this.nextNumber - 1;
  }

  create(op: TrackerWrite): number {
    this.write(op);
    return this.lastCreated();
  }

  attach(parent: number, child: number): void {
    const p = this.must(parent);
    if (!p.subIssues.includes(child)) p.subIssues.push(child);
    this.must(child).parentNumber = parent;
  }

  private must(n: number): FakeIssue {
    const issue = this.issues.get(n);
    if (!issue) throw new Error(`fake tracker: no issue #${n}`);
    return issue;
  }
}
