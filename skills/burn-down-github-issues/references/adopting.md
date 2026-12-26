# Adopting burn-down-github-issues

Instructions for bringing this loop to another repository, written for an agent doing the
adoption. Examples below contrast two invented repositories of different shapes, a web monorepo
and a mobile app, because almost every field that bites bites them differently. Neither column is
a real project; both are the kind of answer the field wants.

## What you are adopting

A headless loop that appraises recent issues, fixes the small ones, proves the work on a pull
request, and lets a second agent with no shared context decide whether it can merge. The roles and
the reasoning behind them are in `architecture.md`.

Read `architecture.md` first. It describes the shape and the reasoning; this file is only the
adoption.

## What you write: one config file, nothing copied

The loop ships with this skill and stays here. The repository carries exactly one thing:
`burn-down-github-issues.config.ts` at its root, exporting `{ project, ...knobOverrides }` as
default. The sibling fix skill reads the same file when the repository has no config of its own, so
adopting the loop also adopts its one-issue command.

The loop refuses to start without the file, and refuses again when a required `project` field is
missing, naming what it lacks. A template with placeholder values:

```ts
// Optional, and worth having: the type lives with the fix skill, so a config that drifts from the
// contract fails at type-check rather than at the first run. The path is wherever the collection
// is checked out.
import type { ProjectConfig } from '<skills-dir>/fix-github-issue/lib/config.ts';

export default {
  project: {
    name: 'YourApp',
    repo: 'your-org/your-app',
    remote: 'origin',
    baseBranch: 'main',
    evidenceBranch: '__evidence_locker__',
    checkCommand: 'bun run verify',
    installCommand: 'bun install --frozen-lockfile',
    conventionDocs: ['AGENTS.md', 'CLAUDE.md'],
    sizingScale: 'where your point scale is documented',
    sharedServices: ['the local database', 'the shared staging environment'],
    portBase: 41000, // any band your own dev servers do not use
    portSpan: 1000,
    pathAliases: [{ prefix: '~/', dir: '.' }],
    sourceExtensions: ['.ts', '.tsx', '.js', '.jsx'],
    platformExtensions: ['.web', '.native', '.ios', '.android'] /* optional; only where files have platform variants; see below */,
    alwaysInvalidates: ['package.json', 'bun.lock', '.github/workflows/' /* and more; see below */],
    releaseArtifacts: [] /* optional string[]; same pattern rules as alwaysInvalidates; see below */,
    sharedTables: {
      declaredIn: ['.sql.ts'],
      declaration: String.raw`export const (?<symbol>\w+)\s*=\s*pgTable\(\s*['"](?<name>[^'"]+)['"]`,
    } /* optional; only where there is a database; how your source declares a table; see below */,
    ciCommand: 'bun run test:ci' /* optional; CI's deciding command when different from checkCommand; the prover always runs it */,
    ciEnvironment: { APP_STAGE_LINK: '{"stage":"test"}' } /* optional; variables the CI job has and a lane lacks, set for the prover's and the reviewer's gate runs */,
    smokeCommand: 'bun run smoke' /* optional; boots the landing head before the merge; see "The line" below */,
    followBase: false /* optional; true fast-forwards the main checkout after every merge; see "The line" below */,
    touchPaths: {
      migration: ['db/migrations/'],
      ci: ['.github/workflows/'],
    },
    worktreeRoot: '../.your-app-loop',
  } satisfies ProjectConfig,
  // Optionally override any loop knob here: ageDays, maxPoints, autoMerge, maxReviewRounds,
  // checksTimeoutMinutes (how long the pull master waits on checks), checks ('required', the default,
  // or 'none' for a repository that runs no checks on a pull request), requiredChecks (the
  // names a landing must show green; needed unless the base branch's protection requires status
  // checks, because a landing with no written list of checks is refused), idleCheckSuiteApps (the
  // slugs of installed GitHub Apps that open a check suite on every push and may run nothing in it;
  // without it such a suite holds every landing until checksTimeoutMinutes; a check named in
  // requiredChecks or by branch protection must have PASSED on the landing head: one that was only
  // skipped or cancelled is waited on, so never list a job that is skipped on pull requests by
  // design; a cancelled check is waited on under any name, until a run passes or a person reruns
  // it), stuckCheckMinutes (how long a check run may sit queued, never started by its provider,
  // before a landing names it as stuck and dead-letters at once instead of waiting out
  // checksTimeoutMinutes; 30 by default, counted from the landing's first sight of it queued),
  // agentTimeoutMinutes
  // (how long an agent may run before the driver kills it: a number for every seat, or a map by
  // seat; 45 by default. Hitting the cap means the turn is doing too much, and the answer is a
  // smaller turn, not a longer cap; raise this only where one run of your own gate honestly
  // exceeds the default),
  // smokeTimeoutMinutes (how long smokeCommand may run; 10 by default),
  // pointScale (your point scale, ascending; the Fibonacci rungs [1, 2, 3, 5, 8, 13, 21, 34] by
  // default; every size the appraiser or the knife writes is on it),
  // maxWorkerAttempts (worker or confirmer failures an issue absorbs before loop/dlq: work; 3),
  // maxAppraiseAttempts (failed appraisals before loop/dlq: appraisal; 3),
  // sizeCallbackTimeoutMinutes (how long a size callback may run; 0, the default, means no timer,
  // since the knife it starts runs agents of its own),
  // reconciliationDays (how far back merged pull requests are checked against open issues on
  // start), limit, concurrency, appraiserConcurrency, appraiseLimit, skipLabels, and
  // callbacksDir (where the loop writes its size callbacks for the appraiser; see the appraise skill's
  // references/callbacks.md), and
  // roster: the agents this repository can seat, each in a tier you name, best first; a seat is
  // 'tier:<name>' or an explicit 'engine[:model]'. Authors seat first, and a checking seat never
  // shares the maker of the work it checks; the confirmer's spec confirms the appraiser's closes
  // and the worker's, each with a maker other than that author's. A model id run through agy that
  // names no known family needs { maker: '...' } on its entry. See references/architecture.md,
  // "The roster and its tiers". In this example, with every CLI installed: appraiser, callback,
  // walker, and the worker's-close confirmer agy; worker and carver codex; appraisal confirmer the
  // workhorse codex; reviewer and carve confirmer the premium claude. Without agy, the workhorse
  // codex appraises and the workhorse claude confirms.
  // roster: [{ seat: 'codex:<model>', tier: 'premium' }, { seat: 'claude:<model>', tier: 'premium' }, { seat: 'agy', tier: 'workhorse' }, { seat: 'codex:<smaller model>', tier: 'workhorse' }, { seat: 'claude:<smaller model>', tier: 'workhorse' }],
  // seats: { appraiser: 'tier:workhorse', confirmer: 'tier:workhorse', callback: 'tier:workhorse', worker: 'tier:premium', reviewer: 'tier:premium', walker: 'tier:workhorse', carver: 'tier:premium', carveConfirmer: 'tier:premium' },
  // The knife's seats resolve after the merge: unnamed, carver takes the worker's spec and
  // carveConfirmer the confirmer's, then the reviewer's; name them, as here, to keep the cut and its
  // confirmation in the tier that authors code.
  // The knife's knobs; every one a positive integer. See carve-github-issue/references/adopting.md.
  // carve: { maxDepth: 3, maxChildren: 8, maxCarveRounds: 5, maxCarveAttempts: 3, maxGenerations: 5, maxRevisitsPerGeneration: 10 },
  // and confirmCloses (default true): a close proposed by the appraiser needs the confirmer's agreement.
  // The decision panel that weighs a seat's needs-decision before it parks. seats: the candidates
  // for the two seats beside the raising seat's, best first, each a tier (its agents in roster
  // order) or an explicit seat: the most advanced models you have access to, as different as
  // possible (ideally from different makers); empty means every seat above, then the rest of the
  // roster. It seats the pair that adds two distinct models (never one model id through two CLIs,
  // or a CLI's default beside a pinned model of its maker) from the most makers, then from the
  // raiser's tier, then in this order. It sits only when three distinct models from two makers are
  // reachable.
  // panel: { seats: ['claude:<model>', 'codex:<model>'], maxPanels: 2, effort: 'high' },
  // A command-line flag beats the config for limit, maxPoints, appraiseLimit, and the seats.
  // floor: { every: 10, drainMinutes: 60, environment: { kind: 'web', baseUrl: '...' }, walks: [] }
  // walks the deployed base after every merge and pauses the line when it is wrong; see references/floor.md.
};
```

**If adopting makes you edit a function in `loop.ts`, that value belongs in the config contract
and the change belongs in this skill.** Say so rather than working around it.

The prompts never name a repository. They are rendered with the `project` vocabulary at each
invocation, so `{{REPO}}`, `{{CHECK_COMMAND}}`, `{{EVIDENCE_BRANCH}}`, and the rest resolve from
config. Do not hand-edit prose in `prompts/` to say your project's name.

## Fill this in

| Field | What it is | Web monorepo (invented) | Mobile app (invented) |
|---|---|---|---|
| `name` | banner only | the product name | the product name |
| `repo` | `owner/repo`, builds evidence links | the repository where development happens | the same, even when a second remote exists (see below) |
| `remote` | **check this**, not every checkout says `origin` | `origin` | `origin`, beside a second remote (see below) |
| `baseBranch` | cut from and merged into | `main` | `develop` |
| `evidenceBranch` | long-lived, append only | `__evidence_locker__` | create one |
| `checkCommand` | the local gate | `bun run lint && bun run test` | `bun run verify` (a script fanning out to many checks) |
| `ciCommand` | optional non-empty string; the prover always runs it and records command, full SHA, and exit code in `gateRun`. If unset, it records `checkCommand` only when the head moved or the gated commit is unknown; otherwise no rerun. A moved or unknown head still owes `checkCommand` first. | `bun run test:ci` | omit when `checkCommand` is also CI's deciding command |
| `ciEnvironment` | optional non-empty map of environment variable names to string values: what the CI job's environment holds and a lane's does not, or a documented stub of it. The driver sets them for the prover's and the reviewer's turns on a change, over any inherited value, so the gate each runs sees what CI's run will; the coder's turn and a proof-only turn keep the lane's environment. Set, the prover always owes the deciding command, and `gateRun.environment` must list the names; the pull request's receipt and the review name them too, never the values. Unset, each says the run was local. The variables reach everything those turns start, so name only what the gate reads; `ANTHROPIC_API_KEY` and `LOOP_ROLE` are refused. | the platform's linked-resource variables as CI resolves them | omit when the gate reads nothing CI sets |
| `installCommand` | frozen-lockfile install | `bun install --frozen-lockfile` | the same |
| `conventionDocs` | what a prescribed remedy is read against | `CONTRIBUTING.md` | `AGENTS.md` |
| `sizingScale` | where the point scale is written | a docs page | an issue template |
| `pathAliases` | **check this**, alias to directory | `@/` to `src` | `~/` to `.` |
| `sourceExtensions` | closure walk candidates | ts, tsx, js, jsx | same |
| `platformExtensions` | optional; platform variants the closure walk follows | omit | `.web`, `.native`, `.ios`, `.android` |
| `alwaysInvalidates` | see below | ORM schema and bundler config | app config and native build files |
| `sharedTables` | optional; where tables are declared and how a declaration spells one, so a base change to a module that shares a table with the work invalidates its proof; see below | the schema files' suffix and the ORM's declaration call | omit without a database |
| `touchPaths` | mechanical merge-boundary classification | schema directory + workflows | migrations directory + workflows |
| `sharedServices` | what an agent must not reset | database, message queue | database, a shared staging tenant |
| `portBase` / `portSpan` | `portBase + (issue % portSpan)` | 41000 / 1000 | chosen to avoid the dev server's own port |

Also set `worktreeRoot`, which is a sibling directory outside the repository root so no tool that
walks the working tree has to be told to ignore it.

### The two that actually bite

**`remote`, and it is worse than a rename.** A checkout can carry **two** remotes pointing at
**two different repositories**, a fork and its upstream, or a working repository and a mirror:

```
mirror   https://github.com/other-org/the-app.git
origin   git@github.com:your-org/the-app.git
```

The loop must work the repository where development actually happens, which is not always the
remote whose name looks most official. `remote` and `repo` must name the same repository, because
`repo` builds the evidence links and `gh` resolves pull requests against a repository of its own
choosing; a mismatch means the loop pushes branches to one repository and opens pull requests
against another, and the failure is confusing rather than loud.

Before the first run, confirm `gh repo set-default` matches `repo`. Every fetch, push, and
`git diff base...HEAD` goes through `remote`. Run `git remote -v` and read it; do not assume
`origin`, and do not assume the obvious-looking remote is the workspace.

**`pathAliases`.** One repository maps `@/*` to `./src/*`; another maps `~/*` to `./*`. Get this
wrong and the import-closure walk silently resolves nothing, which does not error. It degrades to
filename comparison, so proofs stop being invalidated when they should be and a stale approval can
merge. Read `tsconfig.json` `compilerOptions.paths` and transcribe it.
Specifiers written with the extension tsc emits (`./web.js` for `web.ts`, as NodeNext requires)
resolve to their TypeScript source on their own; no alias is needed for them.

**`platformExtensions`, where one specifier names a different file on each platform.** Metro
resolves `./resolve-image-uri` to `resolve-image-uri.web.ts` on web and to `resolve-image-uri.ts`
on native. Without this key the walk reaches the plain file alone, so a base change to the web
variant leaves a proof captured on web standing. List the platform extensions the bundler reads,
each with its leading dot, and the walk follows an import to every variant on disk: a file with
one of them set before its own extension, whether or not a plain file exists beside it. A
repository without platform variants omits the key and the walk tries nothing extra.

### `alwaysInvalidates` deserves thought, not copying

These are paths whose change invalidates any proof in flight, whatever the pull request touched,
because import scanning cannot reach them. Ask: what does everything depend on that nothing
imports by a module path? Lockfile, package manifest, type and lint config, build config,
generated output, schema and migrations, CI workflows.

A web monorepo's list might name its ORM schema directory and its bundler config. Neither exists
in a mobile app, whose list names its app config, its native build files, and its generated API
types instead. Copying either list verbatim into a third repository gives you a list that matches
nothing.

The same reasoning applies to `touchPaths`, which mechanically classifies a diff as `migration` or
`ci` for the merge boundary: point it at your schema, migration, and workflow directories. The
worker and reviewer also self-report those categories, but the path scan is what makes the
boundary independent of anyone's say-so.

### `sharedTables`: modules that meet only in the database

One module updates the rows another selects, and neither imports the other. The closure walk
cannot link them: in a server whose modules all import the schema, the import closure of the
reader holds every schema file and still does not hold the writer. `alwaysInvalidates` catches a
change to the schema or a migration, for every queued proof at once, and says nothing about a
change to the writer. `sharedTables` is the narrower instrument for that pair. It takes two values:

- `declaredIn`: the files that declare tables, with the pattern rules of `alwaysInvalidates`
  (`'.sql.ts'` as a suffix, `'db/schema/'` as a prefix).
- `declaration`: the source of a regular expression that matches one table declaration, with two
  named groups: `symbol`, the token your code names the table by, and `name`, the name SQL names it
  by. It is matched over each declaration file's whole text, as often as it occurs, with `^` and
  `$` at line ends. For a schema that writes `export const glyphs_table = pgTable('glyphs', {`, the
  pattern in the template above reads `glyphs_table` and `glyphs`.

With the key set, a base change is stale for a proof when a file the base changed names a table
that a file the branch changed names too. A file names a table by the symbol as a whole word
anywhere in its text, or by the SQL name, in any case, inside SQL: a `.sql` file, a template tagged
`sql` (with or without type arguments), or a literal handed to `sql.raw` or `sql.identifier`. A file
that uses either of those two in any other way (an operand that is not a literal, the member passed
along uncalled) builds its relation's name at run time, and counts as naming every table; so does
a file whose `sql` templates or type arguments the scan cannot read to their end.
The base's file is read before and after the base's movement, so a change that stops naming a table
counts. A hit costs what a hit inside the closure costs: the proof goes back to be reacquired, or
the approval to a re-review, spending no review round.

The loop refuses to start when the key is malformed, when `declaredIn` matches no tracked file, or
when the pattern derives no table from the files it matches: a key that silently found nothing
would leave the rule off while the config said it was on. One declaring file among those matched
is enough, so a schema file that holds only an enum is not a fault. That check proves the pattern
finds a table, not that it finds every one: a declaration the pattern does not match (a second
declaration helper, a spelling it does not allow for) is a table the rule never sees, and nothing
reports it. Read the pattern against each way your schema declares a table.

Keep the schema files and the migrations in `alwaysInvalidates`. The key adds a verdict for
ordinary modules; it does not make a schema change narrower, and a view or a table that only a
migration creates is matched by nothing else. Its limits are in the pipeline reference's
[known gaps](../../fix-github-issue/references/pipeline.md#known-gaps); the two to weigh before
adopting are that a module which reads a table through a loader one import away, naming no table
itself, is not linked to that table's writers, and that a changed test which names a table counts
like any other file.

### `releaseArtifacts`: carve the machine's own noise out of staleness

List every file your release automation rewrites on each merge to the base: a deploy-constants
file, a generated changelog. Movement in these stops invalidating approvals. Only list a file whose
every landing-time change is machine-produced; a file humans also edit does not belong here.
`package.json` needs no entry: a base change that only bumps its `"version"` field is recognized
as release noise automatically, while a dependency change still invalidates. Without this key,
each landing rewrites paths that `alwaysInvalidates` matches, so every queued pull request loses
its approval and is re-reviewed for noise the machine produced. A landing whose base moved only in these
files does not catch up at all, so its checks are not re-run for a changelog commit. It still catches
up when the work imports one of them, on a version-only `package.json` bump, and whenever the base's
protection requires an up-to-date branch or cannot be read.

## The line: a switch, and the floor that flips it

The loop reads `<worktreeRoot>/runs/line-switch` at a few seams, the merge among them; which ones,
and what runs on a paused line regardless, is listed once in `operating.md`, "When the line is
paused". The file's first line is
`go` or `pause`; anything after it is the reason; an absent file means go, and an unknown word
means pause. A paused seam holds and polls every thirty seconds, logging once, until the file says
go. Anyone can flip it:

```bash
echo pause > <worktreeRoot>/runs/line-switch     # hold every seam
echo go > <worktreeRoot>/runs/line-switch        # release
```

With a `floor` block in the config, every merge the loop makes goes up onto
`<worktreeRoot>/floor/`, and the loop walks the deployed base on a cadence. A walk that finds it
wrong pauses the line with a reason beginning `floor:`; once nothing on the floor is wrong the
floor releases its own pause, and never one a person set. At the end of a run the loop keeps
walking until its merges are verified there, up to `floor.drainMinutes`. The block, the walk, the
callbacks, and the first-run order are in `references/floor.md`.

`project.smokeCommand` is the other half: it runs in the lane after the checks are green and
before the merge, so a change that builds but does not boot is a landing dead letter
(`loop/dlq: landing`) instead of a merge. See the
`fix-github-issue` skill's `references/pipeline.md`.

`project.followBase: true` keeps the main checkout on the merged base: after each merge the loop
fast-forwards it, so the dev server you are watching there shows the fix without a pull. It only
ever fast-forwards a clean checkout that has the base branch out; anything else is left alone and
said so in the log.

## Preconditions

- `gh` authenticated with push and merge rights on the repository, and with the `project` scope
  (`gh auth refresh -h github.com -s project`), which `board.ts` needs to create the run board.
  `gh auth status` lists the scopes; `read:project` is not enough.
- The agent CLIs you intend to seat, on `PATH`; a roster agent whose CLI is missing is skipped.
  Each role is a seat, `tier:<name>` from `CONFIG.roster` or an explicit `engine[:model]`: defaults
  live in `CONFIG.seats`, and any run can override them with `--worker`, `--reviewer`,
  `--confirmer`, `--appraiser`, `--carver`, `--carve-confirmer`, `--callback-seat`, and `--walker`.
  The known engines are the `ENGINES` registry in `fix-github-issue/lib/engines.ts`; a CLI the
  loop does not yet know is one registry entry (how to run one prompt to completion,
  non-interactively, with its approval gate bypassed, and the maker of its own models), not a
  refactor. **A checking seat never shares the maker of the seat it checks** (why:
  `architecture.md`); the driver refuses to start when one would.
- The sibling `prove-work-on-github` skill available to both worker and reviewer. This is a hard
  dependency: both prompts load it by name, and the merge gate's freshness rule implements its
  `references/freshness-and-reproof.md`. It ships in the same collection as this loop, so
  installing the simiancraft-skills plugin (`/plugin marketplace add simiancraft/simiancraft-skills`,
  then `/plugin install simiancraft-skills@simiancraft-skills`) brings both; for an engine with no
  skill loader, keep a checkout of the repo readable from the worktrees so "load the skill"
  resolves to files on disk.
- A CI workflow that **skips drafts**. The loop opens pull requests as drafts and marks them ready
  once, to protect the CI budget. Without the draft guard every intermediate push spends a run. A
  typical guard is `types: [..., ready_for_review]` plus
  `if: github.event.pull_request.draft == false`. Verify it before a batch run: open one draft pull
  request by hand and confirm nothing queues.
- An issue tracker where issues carry `size: N` labels, or an appraiser run to create them; a fresh
  repository has none of them, and the appraiser creates each size label the first time it uses it. The
  driver creates every label it uses (`size: N`, `needs-decision`, `needs-human`, `loop/*`, including `loop/deliberating` and `loop/panels: N`) on
  start and applies the appraiser's verdict itself; nothing needs pre-creating.

## Order of work

1. Write `burn-down-github-issues.config.ts` from the template above. Copy nothing else.
2. `bun run <skill-dir>/board.ts`. It finds or creates the operator's board, verifies it by a
   second read, and prints its number and URL; `--dry-run` only reports. See "The board" below.
3. Before the first real run, run the preflight from the repository root:
   `bun run <skill-dir>/loop.ts --dry-run --limit 2`. It reports the required landing checks;
   resolve an empty required-check list before proceeding. This mutates
   nothing and starts no agent. It prints what it would select and writes each rendered prompt to
   `<worktreeRoot>/runs/<issue>-<role>-<timestamp>.log`.
4. **Read one rendered prompt.** `grep -oE "\{\{[A-Z_]+\}\}"` against it must return nothing; an
   unresolved placeholder means a field you did not set. Confirm the prose names your repository,
   your commands, and your branches.
5. Verify the closure walk resolves:
   `bun run <skill-dir>/loop.ts --closure <file-with-an-aliased-import>` prints every module
   the walk reaches and exits without touching anything. A result of one module (only the entry
   itself) means the aliases resolve nothing, which is the silent failure described above.
6. One real issue, alone, with the single-issue command, since the loop takes no `--issue`:
   `bun run <fix-github-issue-dir>/fix.ts --issue <n> --dry-run` first, then the same without
   `--dry-run`. Watch it end to end; `fix.ts --help` lists its flags, and Ctrl+C stops it cleanly
   (see Stopping a run).
7. Then a small batch. `--limit 3` before `--limit 5`.

Changing config requires restarting a running loop; it does not reread the file.
Set `checksTimeoutMinutes` to cover the slowest required workflow plus runner queue time.
The default 45 minutes assumes healthy CI. Set `stuckCheckMinutes` above the longest a healthy
check waits in its provider's queue before it starts; the default is 30 minutes.

## The board

The durable state of a burndown is a GitHub Projects (v2) board, one per operator per repository,
titled `<project>_burndown_<operator>`: the config's `project.name` lower-cased, then the GitHub
login `gh` is authenticated as (`--operator <login>` overrides it). It is owned by the owner in
`project.repo`, an organization or a user, and linked to the repository so it shows on the
repository's Projects tab. Scoping the board to the operator is deliberate: a person who stops a
burndown and returns days later resumes from their own board, and two operators working the same
repository do not share one.

`board.ts` is idempotent. An open board with the title is reused, never duplicated; a closed board
with the title is named in the output and left alone, since closing is how a board is retired. The
board it finds or creates is read back by a second call before it is trusted, and the result is
written to `<worktreeRoot>/runs/board.json` as `{ owner, number, id, title, url }`. That file is a
pointer, not the state: delete it and the next `board.ts` finds the board again by title.

```bash
bun run <skill-dir>/board.ts             # find or create, verify, write the pointer
bun run <skill-dir>/board.ts --dry-run   # find and report; creates nothing
```

### Getting the scope, and proving you have it

Creating a board, and adding or renaming its lanes, needs the `project` OAuth scope on the `gh`
token. The token `gh auth login` issues carries `read:project`, which lists boards but cannot
create or change one; `board.ts` checks the scope first and prints the refresh command rather than
failing inside GraphQL. The refresh is a device flow, and it went wrong twice on the first
adoption, so here is the procedure that worked and the checks that tell the difference.

1. Ask for the scope from the **same `gh` the loop will run under**:
   `gh auth refresh -h github.com -s project`. It prints a one-time code and waits; enter the code
   at https://github.com/login/device and continue to the success page. A machine with more than
   one `gh` (Windows and WSL, two distros, a second `GH_CONFIG_DIR`) has one token file per
   install, and a refresh completed in the wrong terminal succeeds against the wrong file. That
   is what happened twice: the browser said connected, and this install's token never changed.
2. The refresh needs an interactive terminal. Under a harness that runs shell commands without a
   TTY, start it detached with stdin from `/dev/null` and its output to a file, read the code from
   the file, and enter it by hand; the process polls GitHub until the code is used and then
   rewrites the token. `board.ts` cannot do this for you, since the browser step is a person's.
3. Prove the scope landed with two reads that must agree:
   `gh auth status` lists the stored token's scopes, and `gh api -i user` returns the live
   `X-Oauth-Scopes` header for the token actually sent. Both must name `project`. If `gh auth
   status` still shows `read:project` after a success page, the modification time of
   `~/.config/gh/hosts.yml` tells you whether anything wrote to this install at all.
4. Then `bun run <skill-dir>/board.ts`, and run it a second time: the second run must print
   `exists` and the same number, which is the idempotence check.
5. Then `bun run <skill-dir>/lanes.ts`, which writes the lane set onto Status and creates the
   Phase field, and reads both back; a second run prints `already in place` for each. The lanes
   and what they mean are `state-machine.md`.

Lanes are options on the board's `Status` single-select field, changed with the
`updateProjectV2Field` GraphQL mutation. That mutation replaces the whole option set and assigns
fresh option ids, even to options whose names did not change (observed on the first board: `Todo`
went from one id to another when a fourth lane was appended). So a script that manages lanes
always sends the complete set, matches by name, and never stores an option id anywhere that
outlives the call.

## Let an agent operate it without approval stalls

Every operation on a run is `bun run <skill-dir>/<script>.ts ...`: `loop.ts` to start (or, with
`--floor`, to walk the floor alone) and `watch.ts` to follow. That is deliberate, so a harness that gates shell commands
has one shape to allow. If the agent driving the loop runs under such a harness, allow that shape
up front in the adopting repository's settings rather than approving each invocation; in Claude
Code that is a `Bash(bun run *burn-down-github-issues/*.ts*)` entry in `.claude/settings.json`. An agent that reaches for `tail -F`, `kill`, `pgrep`, or
`nohup` around the loop is missing a script, and the fix is to add the script here, not to widen
the allowlist.

## Boundaries to set deliberately

`autoMerge` defaults to `code-only`: merge code, park anything touching production data, a
migration, a stored string, or CI. `maxPoints: 2` keeps the loop to work small enough that a bad merge
is cheap. `ageDays: 30` keeps it to issues whose context is still true. Widen after a run has gone
well, not before.

`maxReviewRounds` is a **per-issue high-water mark**, not a per-run allowance; the count lives on
the issue as `loop/reviews: N`. At the cap the issue goes to the review dead-letter queue
(`loop/dlq: review`) with the reason that put it there; there is one queue per phase, and removing
the label or running `fix.ts --redrive` is the redrive, counted as `loop/redrives: N`.

## What will surprise you

- **The appraisers can be the highest-yield role.** A stale backlog can shrink before anything is
  coded, as issues close as already-fixed or obsolete with re-checkable receipts.
- **The loop executes the tracker, not your intent.** An issue that is internally coherent and
  points the wrong way will be implemented competently in the wrong direction; every stage judges
  the diff against the issue. The guard is `conventionDocs`, which is why those files must actually
  state your conventions.
- **Reviews take as long as CI does**, since the reviewer waits on the checks inside its single
  turn. That is expected, not a hang.
- **A merge taxes the queue behind it.** If your pipeline writes follow-up commits to the base
  after every merge (a generated-constants write, a release version bump), each lands in
  `alwaysInvalidates` and each discards the approval of every pull request still queued, at the
  cost of a full re-review per discard. Safe, visible in the log, and worth knowing before you
  interpret it as a hang.
- **Every valid appraisal posts a stamp comment**, a re-appraisal at an unchanged size included.
  It records what the size judged, so the knife's pre-carve guard can tell whether it still holds;
  expect one per appraisal in the issue's notifications. When stamping began is recorded in
  `<worktreeRoot>/runs/stamping-since` on the machine that appraised, so a run on another machine,
  or after that directory is cleared, reports a missing stamp's cause as `stamp-unaccounted`.

## Stopping a run

Ctrl+C, or SIGTERM to the pid in `<worktreeRoot>/runs/loop.lock`, stops the loop politely. From the signal on the run is stopping: it starts no agent, selects and
dispatches nothing, begins no merge, and writes nothing to the tracker or the board except the
release of the claims it holds. Agents are killed with their process groups, and an agent that ends
under the stop was stopped, which is neither an answer nor a failure: no comment, label, counter, or
dead letter is written for it. The run then waits up to thirty seconds for its lanes to release their
claims, names any it has to abandon (they expire on their own), and releases the lock. Everything
durable is already on GitHub, so after a stop, check three places: open drafts (work finished but never marked ready), issues labelled
`loop/parked`, and `<worktreeRoot>/runs/*.log` for the lanes that were in flight. Worktrees left behind are
reclaimed by `reconcile` on the next start; nothing needs hand-cleanup, and `--dry-run` is always
safe to run while deciding what to do next.

## When the adoption needs a skill change

Two things are deliberately not config:

- The verdict schema in each prompt (`loop-code.json`, `loop-proof.json`, `loop-appraisal.json`,
  `loop-review.json`) assumes GitHub issues and pull requests via `gh`. Another forge means a real
  port of the skill, not a config change.
- The Conventional Commits and no-em-dash house rules are written into the prompts as prose. They
  are house style rather than project config; if your house differs, that is a conversation with
  this skill, not a local edit to shared prompts.
